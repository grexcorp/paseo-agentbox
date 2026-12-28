// The queue's settings in their own file (server/queue/settings.ts): nothing but the plugin writes them, a change names
// the settings it was decided on, and a file that cannot be read, is not valid or whose write hangs is said to be so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DataFolder } from "../server/data-dir";
import { Deadline } from "../server/deadline";
import { QueueSettingsStore, SETTINGS_WRITE_MS } from "../server/queue/settings";
import { queueSettingsSchema, type QueueSettings } from "../shared/queue-settings";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";

const OFF = queueSettingsSchema.parse({});
const ON: QueueSettings = { ...OFF, on: true, projectId: "prj_1", model: "claude-opus-5", mode: "default" };

type Write = () => Promise<unknown>;

function stage(land: (write: Write) => Promise<unknown> = (write) => write()) {
  const dir = join(tempDir("queue-settings-"), "agentbox");
  const path = join(dir, "queue", "settings.json");
  const { clock, advance } = manualClock();
  const time = { deadline: (ms: number) => Deadline.start(ms, clock) };
  const open = () => new QueueSettingsStore(new DataFolder(dir, { land: land as never }), time);
  const put = (text: string) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o600 });
  };
  return { dir, path, open, put, advance, store: open() };
}

const revisionNow = async (store: QueueSettingsStore) => (await store.read()).revision;

test("Q23: without a file the queue is off and nothing is chosen; a change writes one for the plugin's user alone, and is told", async () => {
  const { store, path, open } = stage();
  const none = await store.read();
  assert.deepEqual(none.status === "ready" && none.values, OFF);
  assert.equal(existsSync(path), false, "a read writes nothing");
  let told = 0;
  store.subscribe(() => told++);
  assert.deepEqual(await store.change(none.revision, ON), { is: "saved" });
  assert.equal(told, 1);
  assert.deepEqual([lstatSync(path).mode & 0o777, lstatSync(dirname(path)).mode & 0o777], [0o600, 0o700]);
  const next = await open().read();
  assert.deepEqual(next.status === "ready" && next.values, ON, "the next process reads it");
});

test("Q23: of two changes decided on the same settings the first counts, and the second is refused and writes nothing", async () => {
  const { store } = stage();
  const revision = await revisionNow(store);
  const both = await Promise.all([store.change(revision, ON), store.change(revision, { ...ON, mode: "bypass" })]);
  assert.deepEqual(both, [{ is: "saved" }, { is: "stale" }]);
  const now = await store.read();
  assert.equal(now.status === "ready" && now.values.mode, "default");
});

test("Q23: a file that is no settings is told as not valid, never as the defaults, and can be put back to them", async () => {
  for (const text of ["", "{", "[]", '{"on":"yes"}', '{"on":true,"chats":99}', '{"on":true,"more":1}']) {
    const { store, put, path } = stage();
    put(text);
    const read = await store.read();
    assert.equal(read.status, "invalid", text);
    assert.deepEqual(await store.change("none", OFF), { is: "stale" }, "seen as no file, it is not touched");
    assert.equal(readFileSync(path, "utf8"), text);
    assert.deepEqual(await store.change(read.revision, OFF), { is: "saved" }, text);
    assert.equal((await store.read()).status, "ready");
  }
});

test("Q23: a file others can open, or that is a link, is refused as unreadable and nothing is written over it", async () => {
  for (const spoil of [
    (path: string) => chmodSync(path, 0o644),
    (path: string) => {
      const real = `${path}.real`;
      writeFileSync(real, JSON.stringify(ON), { mode: 0o600 });
      rmSync(path);
      symlinkSync(real, path);
    },
  ]) {
    const { store, put, path } = stage();
    put(JSON.stringify(ON));
    const { revision } = await store.read();
    spoil(path);
    await assert.rejects(store.read());
    assert.equal((await store.change(revision, OFF)).is, "unreadable");
    assert.equal(readFileSync(path, "utf8"), JSON.stringify(ON));
  }
});

test("Q23: a write that fails leaves the old settings and says so; one that failed after it landed is saved", async () => {
  let fails: "before" | "after" = "before";
  const { store } = stage(async (write) => {
    if (fails === "after") await write();
    throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
  });
  const revision = await revisionNow(store);
  assert.equal((await store.change(revision, ON)).is, "unsaved");
  assert.equal(await revisionNow(store), revision);
  fails = "after";
  assert.equal((await store.change(revision, ON)).is, "saved");
});

test("Q23: a write without an answer in time is not known, no other begins before it has ended, and its end is told", async () => {
  let go = () => {};
  let writes = 0;
  const { store, advance } = stage(async (write) => {
    writes++;
    await new Promise<void>((resolve) => (go = resolve));
    return write();
  });
  const revision = await revisionNow(store);
  let told = 0;
  store.subscribe(() => told++);
  const changed = store.change(revision, ON);
  await until(() => writes === 1, "the write begins");
  advance(SETTINGS_WRITE_MS);
  assert.equal((await changed).is, "unknown");
  assert.equal((await store.change(revision, { ...ON, on: false })).is, "unsaved");
  assert.equal(writes, 1);
  go();
  await until(() => told === 1, "its end is told");
  const now = await store.read();
  assert.equal(now.status === "ready" && now.values.on, true);
});

test("Q17: the settings' store is done only once its last write has ended, and changes nothing from then on", async () => {
  for (const late of [false, true]) {
    let go = () => {};
    let writes = 0;
    const { store, path, advance } = stage(async (write) => {
      writes++;
      await new Promise<void>((resolve) => (go = resolve));
      return write();
    });
    const revision = await revisionNow(store);
    const changed = store.change(revision, ON);
    await until(() => writes === 1, "the write begins");
    const waiting = late ? null : store.change(revision, { ...ON, chats: 5 });
    if (late) {
      advance(SETTINGS_WRITE_MS);
      assert.equal((await changed).is, "unknown");
    }
    let closed = false;
    const closing = store.close().then(() => (closed = true));
    await store.read();
    assert.equal(closed, false, "the write is still under way");
    go();
    await closing;
    const text = readFileSync(path, "utf8");
    assert.deepEqual(JSON.parse(text), ON);
    if (waiting !== null) assert.deepEqual(await waiting, { is: "elsewhere" }, "its turn had not come");
    assert.deepEqual(await store.change(await revisionNow(store), OFF), { is: "elsewhere" });
    assert.deepEqual([readFileSync(path, "utf8"), writes], [text, 1]);
  }
});
