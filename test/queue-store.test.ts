// The one owner of the queue's file (server/queue/store.ts): what a file that cannot be read, a write that fails, two
// changes at once and a start between its reservation and its hand-out come to. The same over random sequences with cuts:
// test/queue-store.properties.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EMPTY, MAX_FILE_BYTES } from "../server/queue/format";
import { placesHeld, type Answers } from "../server/queue/rules";
import { WRITE_LIMIT_MS, type Held, type Outcome } from "../server/queue/store";
import { manualClock } from "./manual-clock";
import { add, again, begin, disk, line, make, next, noStart, ORDER, queueOf, ROOM, type Disk } from "./queue-fixtures";

const codeOf = (held: Held) => (held.is === "unreadable" ? (held.error as { code?: string }).code : held.is);

/** The mode bits of `path`. */
const mode = (path: string) => lstatSync(path).mode & 0o777;

test("Q1: no file is an empty queue; the first change makes the folder and the file for the plugin's user alone", async () => {
  const on = disk();
  const store = on.open();
  assert.deepEqual(await store.read(), { is: "read", queue: EMPTY, unsaved: false });
  assert.equal(on.text(), null, "a read writes nothing");
  const queue = await make(store, add("a"));
  assert.equal(queue.revision, 1);
  assert.deepEqual(on.queue(), queue);
  assert.deepEqual([mode(on.path), mode(dirname(on.path))], [0o600, 0o700]);
  assert.deepEqual(await queueOf(on.open()), queue, "the next process reads it");
  assert.equal(JSON.stringify(store), "{}");
});

/** Ways a file is there and cannot be read, each with the code it is refused with. */
const BREAKS: Record<string, [string, (on: Disk) => void]> = {
  "cut off": ["STORE_MALFORMED", (on) => writeFileSync(on.path, on.text()!.slice(0, -5))],
  empty: ["STORE_MALFORMED", (on) => writeFileSync(on.path, "")],
  "too large": ["STORE_MALFORMED", (on) => writeFileSync(on.path, on.text()! + " ".repeat(MAX_FILE_BYTES))],
  "open to others": ["STORE_OPEN_TO_OTHERS", (on) => chmodSync(on.path, 0o644)],
  "its folder open to others": ["STORE_OPEN_TO_OTHERS", (on) => chmodSync(dirname(on.path), 0o755)],
  "a link": [
    "STORE_SYMLINK",
    (on) => {
      renameSync(on.path, `${on.path}.real`);
      symlinkSync(`${on.path}.real`, on.path);
    },
  ],
  "a folder": [
    "STORE_NOT_A_FILE",
    (on) => {
      renameSync(on.path, join(on.dir, "aside"));
      mkdirSync(on.path, { mode: 0o700 });
    },
  ],
};

test("Q1: a file that cannot be read is never an empty queue: nothing is changed or started, and the file stays as it is", async () => {
  for (const [what, [code, breaks]] of Object.entries(BREAKS)) {
    const on = disk();
    await make(on.open(), add("a"));
    breaks(on);
    const before = what === "a folder" ? null : on.text();
    const store = on.open();
    const { writes } = on;
    assert.equal(codeOf(await store.read()), code, what);
    for (const revision of [0, 1]) {
      assert.equal((await store.change(revision, add("b"))).is, "unreadable", what);
      const begun = await store.start(revision, next(1), () => ROOM, noStart);
      assert.equal(begun.is, "unreadable", what);
    }
    assert.equal(codeOf(await store.readAgain()), code, what);
    assert.equal(on.writes, writes, what);
    if (what !== "a folder") assert.equal(on.text(), before, what);
  }
});

test("Q1: once the file can be read again, the queue goes on with it, on being asked to read it again", async () => {
  const on = disk();
  const queue = await make(on.open(), add("a"));
  chmodSync(on.path, 0o644);
  const store = on.open();
  assert.equal((await store.read()).is, "unreadable");
  chmodSync(on.path, 0o600);
  assert.equal((await store.read()).is, "unreadable", "not by itself");
  assert.deepEqual(await store.readAgain(), { is: "read", queue, unsaved: false });
  assert.equal((await make(store, add("b"))).revision, 2);
});

test("Q1: a read without an answer in time counts as failed, and its late answer for nothing", async () => {
  const on = disk();
  await make(on.open(), add("a"));
  const { clock, advance } = manualClock();
  const store = on.open(clock);
  const held = store.read();
  const change = store.change(1, add("b"));
  // The read has begun once its turn came; no answer of the disk gets in between two microtasks.
  await Promise.resolve();
  await Promise.resolve();
  advance(10_000);
  const late = await held;
  assert.ok(late.is === "unreadable");
  assert.equal((late.error as Error).name, "DeadlineError");
  assert.equal((await change).is, "unreadable");
  assert.equal((await store.read()).is, "unreadable");
  assert.deepEqual(line(((await store.readAgain()) as { queue: typeof EMPTY }).queue), ["1 settled"]);
});

test("Q2: of two changes decided on one queue the first counts; the second is refused and changes nothing", async () => {
  const on = disk();
  const store = on.open();
  await make(store, add("a"), add("b"));
  const { agentId } = (await begin(store, next(1))).entry.start;
  const { revision } = await make(store, { do: "works", agentId }, { do: "yourTurn", agentId, why: "rests" });
  // Merged pressed in two windows, or seen on GitHub at the same time.
  const press = { do: "close", number: 1, how: "merged" } as const;
  const [first, second] = await Promise.all([store.change(revision, press), store.change(revision, press)]);
  assert.equal(first.is, "saved");
  assert.ok(second.is === "refused" && second.refusal.why === "stale");
  assert.deepEqual([second.queue.revision, line(second.queue)], [revision + 1, ["2 settled"]], "the queue there now");
  assert.deepEqual(on.queue(), second.queue);
});

test("Q2: a write that fails changes nothing, is told, and holds all starts up until one lands", async () => {
  const on = disk();
  const store = on.open();
  const queue = await make(store, add("a"));
  on.fates.push("fails");
  const failed = await store.change(1, add("b"));
  assert.ok(failed.is === "unsaved");
  assert.equal((failed.error as { code?: string }).code, "ENOSPC");
  assert.deepEqual(failed.queue, queue);
  assert.deepEqual(await store.read(), { is: "read", queue, unsaved: true });
  const begun = await store.start(1, next(1), () => ROOM, noStart);
  assert.ok(begun.is === "refused");
  assert.deepEqual(begun.refusal, { why: "held", holds: [{ by: "unsaved" }] });
  assert.equal((await make(store, add("b"))).revision, 2);
  await begin(store, next(1));
});

test("Q2: a write that failed after it landed is saved; with a file nobody can read then, it is not known", async () => {
  const on = disk();
  const store = on.open();
  await make(store, add("a"));
  on.fates.push("landsAndFails");
  const landed = await store.change(1, add("b"));
  assert.ok(landed.is === "saved");
  assert.deepEqual(line(landed.queue), ["1 settled", "2 entry 1"]);
  assert.deepEqual(await store.read(), { is: "read", queue: landed.queue, unsaved: true });

  on.fates.push("fails");
  on.before = async () => chmodSync(on.path, 0o644);
  assert.equal((await store.change(2, add("c"))).is, "unknown");
  assert.equal((await store.read()).is, "unreadable");
  assert.equal((await store.change(2, add("c"))).is, "unreadable");
});

test("Q2: after a failed write, a file that went missing or is an older one is not the queue: it is unreadable, not empty", async () => {
  for (const back of [null, 1]) {
    const on = disk();
    const store = on.open();
    await make(store, add("a"));
    const old = on.text()!;
    await make(store, add("b"));
    on.fates.push("fails");
    on.before = async () => (back === null ? rmSync(on.path) : writeFileSync(on.path, old));
    assert.equal((await store.change(2, add("c"))).is, "unknown");
    assert.equal(codeOf(await store.readAgain()), "STORE_MALFORMED");
  }
});

test("Q3: a start is in the file before it is handed out, once; its answer keeps no change waiting", async () => {
  const on = disk();
  const store = on.open();
  await make(store, add("a"));
  let calls = 0;
  const never = new Promise(() => {});
  const begun = await store.start(
    1,
    next(1),
    () => ROOM,
    (order) => {
      calls++;
      assert.deepEqual(on.queue()?.entries, [order.entry]);
      assert.deepEqual([order.again, order.entry.start.folder], [false, ORDER.folder]);
      return never;
    },
  );
  assert.ok(begun.is === "begun" && begun.answer === never);
  assert.equal((await make(store, { do: "pause", paused: true })).paused, true);
  assert.equal(calls, 1);
  // A restart hands it out to nobody: who finds it asks Paseo.
  const after = on.open();
  const { revision } = await make(after, { do: "pause", paused: false });
  const more = await after.start(revision, next(1), () => ROOM, noStart);
  assert.ok(more.is === "refused" && more.refusal.why === "wrongState");
});

test("Q3: a pause, a change or a deletion while the start is reserved comes first: nothing starts, and it is decided on the queue its caller saw", async () => {
  for (const [step, left] of [
    [{ do: "pause", paused: true }, ["1 settled"]],
    [{ do: "edit", number: 1, text: "Another." }, ["1 settled"]],
    [{ do: "remove", number: 1 }, []],
  ] as const) {
    const on = disk();
    const store = on.open();
    const seen = await make(store, add("a"));
    let press: Promise<unknown> | undefined;
    on.before = async () => void (press ??= store.change(seen.revision, step));
    const begun = await store.start(seen.revision, next(1), () => ROOM, noStart);
    assert.ok(begun.is === "refused");
    assert.deepEqual(begun.refusal, { why: "held", holds: [{ by: "changed" }] });
    assert.deepEqual(begun.queue, seen);
    assert.equal(((await press) as { is: string }).is, "saved", step.do);
    const queue = await queueOf(store);
    assert.deepEqual([queue.revision, line(queue)], [2, left]);
    assert.deepEqual(on.queue(), queue);
  }
});

test("Q3: room that is gone, unknown or cannot be told once the start is reserved takes it back", async () => {
  const later: [() => Answers, string][] = [
    [() => ({ ...ROOM, hostMemory: "none" }), "none"],
    [() => ({ ...ROOM, hostMemory: "unknown" }), "unknown"],
    [
      () => {
        throw new Error("no answer");
      },
      "unknown",
    ],
  ];
  for (const [then, answer] of later) {
    const on = disk();
    const store = on.open();
    const seen = await make(store, add("a"));
    const asked = [() => ROOM, then];
    const begun = await store.start(1, next(1), () => asked.shift()!(), noStart);
    assert.ok(begun.is === "refused" && begun.refusal.why === "held");
    assert.ok(begun.refusal.holds.some((h) => h.by === "hostMemory" && h.answer === answer));
    assert.deepEqual(on.queue(), seen, "back as it was, revision and all");
    const { entry } = await begin(store, next(1));
    assert.equal(entry.number, 1);
  }
});

test("Q3: a reservation that could not be written, or not be taken back, is handed out to nobody", async () => {
  const on = disk();
  const store = on.open();
  const seen = await make(store, add("a"));
  on.fates.push("fails");
  const first = await store.start(1, next(1), () => ROOM, noStart);
  assert.ok(first.is === "unsaved");
  assert.deepEqual(first.queue, seen, "it still waits");

  await make(store, { do: "pause", paused: true }, { do: "pause", paused: false });
  on.fates.push("landsAndFails");
  const failed = await store.start(3, next(1), () => ROOM, noStart);
  assert.ok(failed.is === "refused", "a write that failed after it landed is taken back");
  assert.deepEqual(failed.refusal, { why: "held", holds: [{ by: "unsaved" }] });

  on.fates.push("lands", "fails");
  const asked: Answers[] = [ROOM, { ...ROOM, on: "none" }];
  const second = await store.start(3, next(1), () => asked.shift()!, noStart);
  assert.ok(second.is === "unsaved");
  assert.deepEqual(line(second.queue), ["1 starting"], "as the file says: who looks at it asks Paseo for its ID");
  assert.deepEqual(on.queue(), second.queue);
});

test("Q3: a start that throws as it is handed out stays reserved, and the queue goes on", async () => {
  const store = disk().open();
  await make(store, add("a"));
  const thrown = store.start(
    1,
    next(1),
    () => ROOM,
    () => {
      throw new Error("no Paseo");
    },
  );
  await assert.rejects(thrown, /no Paseo/);
  assert.deepEqual(line(await queueOf(store)), ["1 starting"]);
});

test("Q5: at a limit of one chat an entry's own place refuses neither its start nor Try Again", async () => {
  const on = disk();
  const store = on.open();
  await make(store, add("a"), add("b", "none"));
  /** What counts the places as they are in the file, before the reservation and after it. */
  const counted = (number: number) => (): Answers => ({
    ...ROOM,
    chats: placesHeld(on.queue()!, number).length < 1 ? "room" : "none",
  });
  const first = await store.start(2, next(1), counted(1), ({ entry }) => entry.start.agentId);
  assert.ok(first.is === "begun", JSON.stringify(first));
  const failed = { do: "notStarted", agentId: first.answer, outcome: "failed", detail: null } as const;
  const { revision } = await make(store, failed);
  const more = await store.start(revision, again(1), counted(1), ({ entry }) => entry.number);
  assert.ok(more.is === "begun", JSON.stringify(more));
  const works = await make(store, { do: "works", agentId: first.answer });
  const other = await store.start(works.revision, next(2), counted(2), noStart);
  assert.ok(other.is === "refused", "another's place counts");
  assert.deepEqual(other.refusal, { why: "held", holds: [{ by: "chats", answer: "none" }] });
});

test("Q6: Try Again hands the same start out once more, and says so", async () => {
  const store = disk().open();
  await make(store, add("a"));
  const first = await begin(store, next(1));
  const { agentId } = first.entry.start;
  await make(store, { do: "notStarted", agentId, outcome: "unclear", detail: null });
  const second = await begin(store, again(1));
  assert.deepEqual([second.again, second.entry.start], [true, first.entry.start]);
  await make(store, { do: "notStarted", agentId, outcome: "spent", detail: null });
  const third = await begin(store, again(1));
  assert.notEqual(third.entry.start.agentId, agentId);
  assert.notEqual(third.entry.start.key, first.entry.start.key);
});

/** Turns of the event loop until `done`: the files of a test need real ones. */
async function until(done: () => boolean, what: string): Promise<void> {
  const began = performance.now();
  while (!done()) {
    assert.ok(performance.now() - began < 20_000, what);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("Q2: the queue as it is can be saved once more after a write that failed, and starts go on", async () => {
  const on = disk();
  const store = on.open();
  const queue = await make(store, add("a"));
  const { writes } = on;
  assert.deepEqual(await store.saveAgain(), { is: "same", queue });
  assert.equal(on.writes, writes, "nothing is written while nothing failed");
  for (const fate of ["fails", "landsAndFails"] as const) {
    on.fates.push("fails", fate);
    assert.equal((await store.change(1, add("b"))).is, "unsaved");
    assert.equal((await store.saveAgain()).is, "unsaved");
    assert.deepEqual(store.held, { is: "read", queue, unsaved: true });
    assert.deepEqual(await store.saveAgain(), { is: "saved", queue }, "revision and all");
    assert.deepEqual([store.held, on.queue()], [{ is: "read", queue, unsaved: false }, queue]);
  }
  await begin(store, next(1));
});

test("Q16: a write that never answers holds nobody up: who asked hears it in time, no other begins, and its end counts", async () => {
  for (const [fate, left] of [
    ["hangs", ["1 settled", "2 entry 1"]],
    ["hangsAndFails", ["1 settled"]],
  ] as const) {
    const on = disk();
    const { clock, advance, pending } = manualClock();
    const store = on.open(clock);
    const queue = await make(store, add("a"));
    on.fates.push(fate);
    let made: Outcome | undefined;
    void store.change(1, add("b")).then((outcome) => (made = outcome));
    await until(() => on.writes === 2 && pending() === 1, "the write is under way");
    advance(WRITE_LIMIT_MS);
    await until(() => made !== undefined, "the change is answered");
    assert.equal(made?.is, "unknown");
    assert.deepEqual(await store.read(), { is: "read", queue, unsaved: true });
    assert.equal((await store.change(1, add("c"))).is, "unsaved");
    assert.equal((await store.saveAgain()).is, "unsaved");
    const refused = await store.start(1, next(1), () => ROOM, noStart);
    assert.ok(refused.is === "refused" && refused.refusal.why === "held");
    assert.equal(on.writes, 2, "none begins beside it, as it could land after a newer one");

    assert.equal(on.letGo(), 1);
    await until(() => store.held === null, "its end is heard");
    const held = await store.read();
    assert.ok(held.is === "read");
    assert.deepEqual([line(held.queue), held.unsaved], [left, fate === "hangsAndFails"]);
    if (held.unsaved) assert.equal((await store.saveAgain()).is, "saved");
    await begin(store, next(1));
  }
});

test("Q16: a start whose write ends too late is handed out to nobody and taken back once it lands", async () => {
  const on = disk();
  const { clock, advance, pending } = manualClock();
  const store = on.open(clock);
  await make(store, add("a"));
  on.fates.push("hangs");
  const start = store.start(1, next(1), () => ROOM, noStart);
  await until(() => on.writes === 2 && pending() === 1, "the write is under way");
  advance(WRITE_LIMIT_MS);
  assert.equal((await start).is, "unknown");
  assert.deepEqual(line(await queueOf(store)), ["1 settled"]);
  on.letGo();
  await until(() => on.writes === 3, "it is taken back");
  const { revision, entries } = await queueOf(store);
  assert.deepEqual([revision, entries[0]?.state], [3, "waiting"], "no revision comes twice with another queue");
  assert.deepEqual(on.queue(), await queueOf(store));
  await begin(store, next(1));
});

test("Q17: of two processes on one folder only the first reads and writes the queue, until it has ended or given it up", async () => {
  for (const how of ["gives up", "killed"] as const) {
    const on = disk();
    const old = on.open();
    const { revision } = await make(old, add("a"));
    on.together = true;
    const young = on.open();
    const { writes } = on;
    assert.deepEqual(await young.read(), { is: "elsewhere" });
    assert.deepEqual(await young.readAgain(), { is: "elsewhere" });
    assert.deepEqual(await young.change(revision, add("b")), { is: "elsewhere" });
    assert.deepEqual(await young.saveAgain(), { is: "elsewhere" });
    assert.deepEqual(await young.start(revision, next(1), () => ROOM, noStart), { is: "elsewhere" });
    assert.equal(on.writes, writes);
    await begin(old, next(1));

    if (how === "gives up") {
      await old.close();
      assert.deepEqual(line(await queueOf(young)), ["1 starting"]);
      assert.deepEqual(await old.read(), { is: "elsewhere" }, "for good");
      assert.deepEqual(await old.start(2, again(1), () => ROOM, noStart), { is: "elsewhere" });
    } else {
      on.together = false;
      assert.deepEqual(line(await queueOf(on.open())), ["1 starting"]);
    }
  }
});

test("Q17: the file is given up only once a write that takes too long has ended", async () => {
  const on = disk();
  const { clock, advance, pending } = manualClock();
  const old = on.open(clock);
  await make(old, add("a"));
  on.fates.push("hangs");
  const change = old.change(1, add("b"));
  await until(() => on.writes === 2 && pending() === 1, "the write is under way");
  advance(WRITE_LIMIT_MS);
  await change;
  const closed = old.close();
  on.together = true;
  const young = on.open();
  assert.equal((await young.read()).is, "elsewhere");
  on.letGo();
  await closed;
  assert.deepEqual(line(await queueOf(young)), ["1 settled", "2 entry 1"]);
});

test("Q17: the file is given up only once what takes a late start back has ended too", async () => {
  const on = disk();
  const { clock, advance, pending } = manualClock();
  const old = on.open(clock);
  await make(old, add("a"));
  on.fates.push("hangs", "hangs");
  const start = old.start(1, next(1), () => ROOM, noStart);
  await until(() => on.writes === 2 && pending() === 1, "the reservation is under way");
  advance(WRITE_LIMIT_MS);
  assert.equal((await start).is, "unknown");
  let closed = false;
  const closing = old.close().then(() => (closed = true));
  on.letGo();
  await until(() => on.writes === 3 && on.hanging() === 1 && pending() === 1, "it landed and is taken back");
  advance(WRITE_LIMIT_MS);
  on.together = true;
  const young = on.open();
  for (let i = 0; i < 5; i++) assert.equal((await young.read()).is, "elsewhere", "the old one still writes");
  assert.equal(closed, false);
  on.letGo();
  await closing;
  assert.deepEqual(line(await queueOf(young)), ["1 settled"]);
});

test("Q17: what a write cut off by the end of the process left beside the queue's files is gone once the next one has them", async () => {
  const on = disk();
  await make(on.open(), add("a"));
  const folder = dirname(on.path);
  const names = [".queue.json.0123456789ab.tmp", ".settings.json.0123456789ab.tmp", "notes.txt"];
  for (const name of names) writeFileSync(join(folder, name), "Build a.", { mode: 0o600 });
  on.together = true;
  assert.equal((await on.open().read()).is, "elsewhere");
  assert.equal(readdirSync(folder).length, 4, "the other one may be at a write");
  on.together = false;
  assert.deepEqual(line(await queueOf(on.open())), ["1 settled"]);
  assert.deepEqual(readdirSync(folder), ["notes.txt", "queue.json"]);
});

test("Q17: of processes that ask at the same time one at most has the file, and one of them comes to it", async () => {
  for (let round = 0; round < 20; round++) {
    const on = disk();
    on.together = true;
    const stores = [on.open(), on.open(), on.open()];
    const first = await Promise.all(stores.map((store) => store.read()));
    assert.ok(first.filter((held) => held.is === "read").length <= 1);
    const then = [];
    for (const store of stores) then.push((await store.read()).is);
    assert.equal(then.filter((is) => is === "read").length, 1, then.join(", "));
  }
});
