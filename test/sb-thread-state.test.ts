// The thread record and the part's count of its replies (`server/switchboard/thread-state.ts`), the one module that
// reads and writes the record in an agent's metadata: read verified and as fresh as the part counted it, written sealed
// and counted, removed. The fixed vectors below were computed once with Switchboard's own code (`server/thread.ts`) and
// are the compatibility contract: agents that run during the switch keep their records. Never change a vector to match
// the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DataFolder } from "../server/data-dir";
import {
  THREAD_KEY,
  ThreadState,
  sealThread,
  verifyThread,
  type MetadataWrite,
  type ThreadFields,
} from "../server/switchboard/thread-state";
import { tempDir } from "./temp-dir";

const SECRET_A = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
const SECRET_B = Buffer.from("7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7fa5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5", "hex");

// ---- Compatibility vectors (computed with Switchboard's code) ----

const THREAD: ThreadFields = {
  v: 1,
  fromAgent: "agent-from",
  fromProject: "prj_0123456789abcdef",
  toProject: "prj_fedcba9876543210",
  created: "2026-12-13T10:00:00.000Z",
  replies: 2,
};
const SEALED_OPEN =
  '{"v":1,"fromAgent":"agent-from","fromProject":"prj_0123456789abcdef","toProject":"prj_fedcba9876543210",' +
  '"created":"2026-12-13T10:00:00.000Z","replies":2,"mac":"23887618425ed431eb3a4e866aad13876278af89628ad328c6f9e8010c98cd43"}';
const SEALED_DONE =
  '{"v":1,"fromAgent":"agent-from","fromProject":"prj_0123456789abcdef","toProject":"prj_fedcba9876543210",' +
  '"created":"2026-12-13T10:00:00.000Z","replies":2,"done":true,"mac":"b890330bc7f7bb6622994df83abb999613dd9feb9a1e27874aec8098177e9901"}';
const SEALED_ZERO =
  '{"v":1,"fromAgent":"agent-from","fromProject":"prj_0123456789abcdef","toProject":"prj_fedcba9876543210",' +
  '"created":"2026-12-13T10:00:00.000Z","replies":0,"mac":"8cb81496f4ddd76a99bf84ac07f7297958c3e9e01709760752a22e48d913aa9e"}';

test("the record sits under Switchboard's metadata key", () => {
  assert.equal(THREAD_KEY, "switchboard/thread");
});

test("a thread record is sealed as Switchboard sealed it: same keys in the same order, same MAC, done appended", () => {
  assert.equal(JSON.stringify(sealThread(SECRET_A, "agent-holder", THREAD)), SEALED_OPEN);
  assert.equal(JSON.stringify(sealThread(SECRET_A, "agent-holder", { ...THREAD, done: true })), SEALED_DONE);
  assert.equal(JSON.stringify(sealThread(SECRET_B, "agent-holder", { ...THREAD, replies: 0 })), SEALED_ZERO);
  // Fields beyond the record's, or in another order, change nothing.
  const reordered = {
    replies: 2,
    created: THREAD.created,
    toProject: THREAD.toProject,
    fromProject: THREAD.fromProject,
    fromAgent: "agent-from",
    v: 1,
    extra: "x",
  };
  assert.equal(JSON.stringify(sealThread(SECRET_A, "agent-holder", reordered as ThreadFields)), SEALED_OPEN);
});

test("a record Switchboard sealed verifies; edited, copied to another agent or signed with another secret it does not", () => {
  for (const sealed of [SEALED_OPEN, SEALED_DONE])
    assert.deepEqual(verifyThread(SECRET_A, "agent-holder", JSON.parse(sealed)), JSON.parse(sealed));
  assert.deepEqual(verifyThread(SECRET_B, "agent-holder", JSON.parse(SEALED_ZERO)), JSON.parse(SEALED_ZERO));
  const open = JSON.parse(SEALED_OPEN) as Record<string, unknown>;
  const refused: Array<[string, unknown, Buffer, string]> = [
    ["another holder", open, SECRET_A, "agent-other"],
    ["another secret", open, SECRET_B, "agent-holder"],
    ["replies changed", { ...open, replies: 3 }, SECRET_A, "agent-holder"],
    ["done added", { ...open, done: true }, SECRET_A, "agent-holder"],
    ["done removed", { ...(JSON.parse(SEALED_DONE) as object), done: undefined }, SECRET_A, "agent-holder"],
    ["done false", { ...(JSON.parse(SEALED_DONE) as object), done: false }, SECRET_A, "agent-holder"],
    ["replies past the limit", { ...open, replies: 6 }, SECRET_A, "agent-holder"],
    ["replies not whole", { ...open, replies: 1.5 }, SECRET_A, "agent-holder"],
    ["MAC in upper case", { ...open, mac: String(open.mac).toUpperCase() }, SECRET_A, "agent-holder"],
    ["MAC too short", { ...open, mac: String(open.mac).slice(2) }, SECRET_A, "agent-holder"],
    ["MAC too long", { ...open, mac: `${String(open.mac)}00` }, SECRET_A, "agent-holder"],
    ["other version", { ...open, v: 2 }, SECRET_A, "agent-holder"],
    ["empty sender", { ...open, fromAgent: "" }, SECRET_A, "agent-holder"],
    ["an array", [open], SECRET_A, "agent-holder"],
    ["null", null, SECRET_A, "agent-holder"],
    ["a string", SEALED_OPEN, SECRET_A, "agent-holder"],
  ];
  for (const [what, value, secret, holder] of refused) assert.equal(verifyThread(secret, holder, value), null, what);
});

test("a thread MAC is compared in constant time", () => {
  const original = crypto.timingSafeEqual;
  const compared: Array<[number, number]> = [];
  crypto.timingSafeEqual = ((a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
    compared.push([a.byteLength, b.byteLength]);
    return original(a, b);
  }) as typeof crypto.timingSafeEqual;
  syncBuiltinESMExports();
  try {
    assert.notEqual(verifyThread(SECRET_A, "agent-holder", JSON.parse(SEALED_OPEN)), null);
    assert.deepEqual(compared, [[32, 32]], "thread MAC compared through timingSafeEqual");
  } finally {
    crypto.timingSafeEqual = original;
    syncBuiltinESMExports();
  }
});

// ---- The record through the part's state: read fresh, written counted ----

const NOW = new Date("2026-12-13T12:00:00.000Z");
const HOLDER = "agent-holder";

/** A data folder of its own, and the state opened in it with SECRET_A. */
async function opened() {
  const dir = join(tempDir("av-sb-thread-state-"), "data");
  const landing = { refused: null as Error | null };
  const data = new DataFolder(dir, {
    land: (write) => (landing.refused === null ? write() : Promise.reject(landing.refused)),
  });
  return { dir, landing, state: await ThreadState.open(data, { secret: SECRET_A }) };
}

/** An agent's metadata as Paseo keeps it, and the write that changes it (Paseo merges a patch, null removes). */
function agentMetadata() {
  const metadata: Record<string, unknown> = {};
  const patches: Array<Parameters<MetadataWrite>[0]> = [];
  const write: MetadataWrite = async (patch) => {
    patches.push(structuredClone(patch));
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete metadata[key];
      else metadata[key] = JSON.parse(JSON.stringify(value));
    }
  };
  return { metadata, patches, write };
}

const STARTED = {
  fromAgent: THREAD.fromAgent,
  fromProject: THREAD.fromProject,
  toProject: THREAD.toProject,
  created: THREAD.created,
};

test("a new thread's record is written sealed for its holder under the key, with no reply counted", async () => {
  const { state } = await opened();
  const agent = agentMetadata();
  await state.start(HOLDER, STARTED, agent.write);
  assert.deepEqual(Object.keys(agent.patches[0]!), [THREAD_KEY]);
  assert.equal(
    JSON.stringify(agent.metadata[THREAD_KEY]),
    JSON.stringify(sealThread(SECRET_A, HOLDER, { ...THREAD, replies: 0 })),
  );
  assert.deepEqual(state.held(HOLDER, agent.metadata), sealThread(SECRET_A, HOLDER, { ...THREAD, replies: 0 }));
});

test("a record read is verified for its holder: none, another's or an edited one is no record", async () => {
  const { state } = await opened();
  const sealed = JSON.parse(SEALED_OPEN) as Record<string, unknown>;
  assert.equal(state.held(HOLDER, undefined), null);
  assert.equal(state.held(HOLDER, {}), null);
  assert.equal(state.held("agent-other", { [THREAD_KEY]: sealed }), null);
  assert.equal(state.held(HOLDER, { [THREAD_KEY]: { ...sealed, replies: 3 } }), null);
  assert.deepEqual(state.held(HOLDER, { [THREAD_KEY]: sealed }), sealed);
});

test("a counted reply is written into the record and the count, done into the count; an older record put back is read only as fresh as the count", async () => {
  const { state, dir } = await opened();
  const agent = agentMetadata();
  await state.start(HOLDER, STARTED, agent.write);
  const first = structuredClone(agent.metadata[THREAD_KEY]);
  let record = state.held(HOLDER, agent.metadata)!;
  for (let n = 1; n <= 2; n++) {
    const counted = await state.countReply(HOLDER, record, agent.write, () => NOW);
    assert.ok(counted.ok);
    assert.equal(counted.counted.replies, n);
    assert.deepEqual(agent.metadata[THREAD_KEY], counted.counted);
    record = counted.counted;
  }
  assert.match(readFileSync(join(dir, "switchboard", "threads.json"), "utf8"), /"replies":2,"done":false/);
  await state.markDone(HOLDER, record, () => NOW);
  assert.match(readFileSync(join(dir, "switchboard", "threads.json"), "utf8"), /"replies":2,"done":true/);
  // The agent puts back its first record: fewer replies, no done. It verifies, but reads as the part counted it.
  agent.metadata[THREAD_KEY] = first;
  assert.deepEqual(state.held(HOLDER, agent.metadata), sealThread(SECRET_A, HOLDER, { ...THREAD, done: true }));
  // Also after a restart.
  const again = await ThreadState.open(new DataFolder(dir, { land: (write) => write() }), { secret: SECRET_A });
  assert.deepEqual(again.held(HOLDER, agent.metadata), sealThread(SECRET_A, HOLDER, { ...THREAD, done: true }));
});

test("a count for another thread of the same holder does not count", async () => {
  const { state } = await opened();
  const agent = agentMetadata();
  await state.start(HOLDER, STARTED, agent.write);
  await state.countReply(HOLDER, state.held(HOLDER, agent.metadata)!, agent.write, () => NOW);
  await state.markDone(HOLDER, state.held(HOLDER, agent.metadata)!, () => NOW);
  const other = sealThread(SECRET_A, HOLDER, { ...THREAD, created: "2026-12-13T11:00:00.000Z", replies: 0 });
  assert.deepEqual(state.held(HOLDER, { [THREAD_KEY]: JSON.parse(JSON.stringify(other)) }), other);
});

test("a counted reply whose record write fails is not counted", async () => {
  const { state } = await opened();
  const agent = agentMetadata();
  await state.start(HOLDER, STARTED, agent.write);
  const record = state.held(HOLDER, agent.metadata)!;
  const failure = new Error("canary-write");
  const failed = await state.countReply(
    HOLDER,
    record,
    () => Promise.reject(failure),
    () => NOW,
  );
  assert.deepEqual(failed, { ok: false, step: "record", error: failure });
  assert.deepEqual(state.held(HOLDER, agent.metadata), record, "nothing counted");
});

test("a counted reply whose count file cannot be written says so, and still counts in memory", async () => {
  const { state, landing } = await opened();
  const agent = agentMetadata();
  await state.start(HOLDER, STARTED, agent.write);
  const first = structuredClone(agent.metadata[THREAD_KEY]);
  landing.refused = new Error("canary-file");
  const failed = await state.countReply(HOLDER, state.held(HOLDER, agent.metadata)!, agent.write, () => NOW);
  assert.deepEqual(failed, { ok: false, step: "count", error: landing.refused });
  agent.metadata[THREAD_KEY] = first;
  assert.equal(state.held(HOLDER, agent.metadata)!.replies, 1);
});

test("a removed record leaves no record under the key", async () => {
  const { state } = await opened();
  const agent = agentMetadata();
  await state.start(HOLDER, STARTED, agent.write);
  await state.remove(agent.write);
  assert.deepEqual(agent.patches.at(-1), { [THREAD_KEY]: null });
  assert.equal(state.held(HOLDER, agent.metadata), null);
});
