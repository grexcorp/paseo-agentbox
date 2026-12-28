// What a look at the chat of a started entry says of it (server/queue/watch.ts): how its last turn ended decides, not
// that the chat works or rests, and what Paseo doesn't say is unknown, never done. Paseo is the fake host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Deadline } from "../server/deadline";
import type { Queue, StartedEntry } from "../server/queue/format";
import { applyStep, type SeenStep } from "../server/queue/rules";
import { QueueWatch, WATCH_LIMITS, type Sight } from "../server/queue/watch";
import type { PaseoCalls } from "../server/stop";
import { answer, createHost, ended, prompt, toolCall, workspace, type FakeAgent } from "./fake-host";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { ORDER } from "./queue-fixtures";

const AGENT = "00000000-0000-4000-8000-000000000001";
/** Long after the entry began to work. */
const LATER = 10 * WATCH_LIMITS.beginsMs;

type As = Record<string, unknown>;
const entryAs = (as: As = { state: "working" }) =>
  ({
    number: 1,
    title: "a",
    text: "Build a.",
    since: 0,
    start: { ...ORDER, agentId: AGENT, key: "00000000-0000-4000-8000-000000001001", sent: true },
    ...as,
  }) as unknown as StartedEntry;

function stage(over: Partial<FakeAgent> | null = {}) {
  const host = createHost();
  host.workspaces.set("ws-a", workspace("ws-a", "prj_1", "Alpha"));
  const time = manualClock();
  const now = { seesTo: null as "waits" | "decides" | null };
  const watch = new QueueWatch({
    paseo: () => host.paseo as unknown as Pick<PaseoCalls, "agents">,
    time: { deadline: (ms) => Deadline.start(ms, time.clock) },
    accounts: { seesTo: (id) => (id === AGENT ? now.seesTo : assert.fail(id)) },
  });
  const chat: FakeAgent = {
    id: AGENT,
    workspaceId: "ws-a",
    cwd: ORDER.folder,
    provider: "claude",
    title: "a",
    labels: {},
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [prompt("Build a."), ended("Done.")],
    ...over,
  };
  if (over !== null) host.agents.set(AGENT, chat);
  const look = (as?: As, { first = false, at = LATER } = {}) => watch.look(entryAs(as), first, at);
  return { host, time, now, watch, chat, look };
}

/** What a look says in short: the state it puts the entry in, and why. */
function said(sight: Sight): string {
  if (sight.is === "unknown") return `unknown${sight.chat ? ", of its last turn" : ""}`;
  const { step } = sight;
  return step.do === "works" ? `works: ${sight.doing}` : `${step.do}: ${step.why}`;
}

const CUT = [prompt("Build a."), answer("I look at")];

test("Q18: a chat at rest is judged by how its last turn ended, whatever its entry says", async () => {
  const cases: [what: string, chat: Partial<FakeAgent>, says: string][] = [
    ["its last turn came to its end", {}, "yourTurn: rests"],
    ["it has no process any more", { lifecycle: "closed" }, "yourTurn: rests"],
    ["its first turn failed", { timeline: [prompt("Build a.")], lastError: "no such model" }, "needsYou: failed"],
    ["a later turn failed", { timeline: [ended("One."), ...CUT], lastError: "no route" }, "needsYou: failed"],
    ["someone stopped its turn", { timeline: CUT }, "yourTurn: rests"],
    ["it asks", { pendingPermissions: [{}], running: true, timeline: CUT }, "needsYou: question"],
    ["it was archived", { archivedAt: "2026-12-28T00:00:00.000Z" }, "yourTurn: archived"],
    ["it has no history", { timeline: [] }, "needsYou: unclear"],
    ["its history can't be read", { timeline: "unreadable" }, "unknown, of its last turn"],
    ["a turn runs", { running: true, timeline: CUT }, "works: turn"],
    ["another turn comes by itself", { nextTurnPending: true }, "works: turn"],
    ["a command runs in the background", { backgroundWork: { count: 1 } }, "works: background"],
  ];
  for (const [what, chat, says] of cases) assert.equal(said(await stage(chat).look()), says, what);
  assert.equal(said(await stage(null).look()), "yourTurn: gone", "it was deleted");
  const failed = await stage({ timeline: CUT, lastError: "no route" }).look();
  assert.ok(failed.is === "seen" && failed.step.do === "needsYou");
  assert.equal(failed.step.detail, "no route");
});

test("Q18: a turn without an end is interrupted when this process sees the chat for the first time, and was stopped by its owner after that", async () => {
  const cut = { timeline: CUT, lifecycle: "closed" } as const;
  const asked = { state: "needsYou", why: "question", detail: null };
  for (const as of [{ state: "working" }, asked]) {
    assert.equal(said(await stage(cut).look(as, { first: true })), "needsYou: interrupted");
    assert.equal(said(await stage(cut).look(as)), "yourTurn: rests");
    assert.equal(said(await stage({ lifecycle: "closed" }).look(as, { first: true })), "yourTurn: rests", "it ended");
  }
  for (const why of ["interrupted", "unclear", "failed"])
    for (const first of [true, false])
      assert.equal(said(await stage(cut).look({ state: "needsYou", why, detail: "x" }, { first })), `needsYou: ${why}`);
  const marked = { timeline: [prompt("Build a.", "t"), ended("Done.", "t"), toolCall("wait", "t")] };
  assert.equal(
    said(await stage(marked).look(undefined, { first: true })),
    "yourTurn: rests",
    "its end is any row of it",
  );
  const rests = { state: "yourTurn", why: "rests" };
  assert.equal(said(await stage(cut).look(rests, { first: true })), "yourTurn: rests", "it rested before");
});

test("Q18: a chat that has yet to begin its turn works, for two minutes at most, and that is no sight of it", async () => {
  for (const timeline of [[], [prompt("Build a.")]]) {
    const { look } = stage({ timeline });
    const early = await look(undefined, { first: true, at: WATCH_LIMITS.beginsMs - 1 });
    assert.equal(said(early), "works: turn");
    assert.ok(early.is === "seen" && !early.sure);
    assert.equal(
      said(await look(undefined, { first: true, at: WATCH_LIMITS.beginsMs })),
      timeline.length === 0 ? "needsYou: unclear" : "needsYou: interrupted",
    );
  }
  const failed = await stage({ timeline: [prompt("Build a.")], lastError: "no such model" }).look({}, { at: 1 });
  assert.equal(said(failed), "needsYou: failed", "no need to wait");
});

test("Q18: a chat the Claude accounts see to after a failed turn works on, waiting", async () => {
  const { look, now } = stage({ timeline: CUT, lastError: "at its limit" });
  for (const seesTo of ["waits", "decides"] as const) {
    now.seesTo = seesTo;
    assert.equal(said(await look()), "works: account");
  }
  now.seesTo = null;
  assert.equal(said(await look()), "needsYou: failed");
});

test("Q18: no answer, a late one or an error is unknown, and a chat Paseo hides is judged by its history", async () => {
  for (const op of ["agent.refresh", "agentTimeline.refetch"] as const) {
    const broken = stage();
    broken.host.fail[op] = true;
    const what = op === "agent.refresh" ? "unknown" : "unknown, of its last turn";
    assert.equal(said(await broken.look()), what);

    const silent = stage();
    silent.host.hang[op] = true;
    let sight: Sight | undefined;
    void silent.look().then((it) => (sight = it));
    await until(() => silent.host.ops(op).length === 1, "Paseo is asked");
    silent.time.advance(WATCH_LIMITS.callMs);
    await until(() => sight !== undefined, "the look ends");
    assert.equal(said(sight!), what);
    assert.equal(silent.time.pending(), 0);
  }
  const hidden = stage();
  hidden.host.workspaces.get("ws-a")!.projectId = null;
  assert.equal(said(await hidden.look()), "yourTurn: rests");
  hidden.host.fail["agentTimeline.refetch"] = true;
  assert.equal(said(await hidden.look()), "unknown");
});

test("Q18: a history is read once for a turn that ended, and again once the chat changed", async () => {
  const { look, host, chat, watch } = stage();
  const reads = () => host.ops("agentTimeline.refetch").length;
  for (let i = 0; i < 3; i++) assert.equal(said(await look()), "yourTurn: rests");
  assert.equal(reads(), 1);
  chat.timeline = [ended("Done."), ...CUT];
  assert.equal(said(await look()), "yourTurn: rests");
  chat.lastError = "no route";
  assert.equal(said(await look()), "needsYou: failed");
  assert.equal(reads(), 3);
  chat.lastError = undefined;
  chat.timeline = [ended("Done.")];
  await look();
  watch.keep(new Set());
  await look();
  assert.equal(reads(), 5, "forgotten with its entry");
});

test("Q18: every sight of a chat is a step the queue takes in the state it was made in", async () => {
  const states: As[] = [
    { state: "working" },
    ...["question", "failed", "interrupted", "unclear"].map((why) => ({
      state: "needsYou",
      why,
      detail: null,
      told: [],
    })),
    ...["rests", "archived", "gone"].map((why) => ({ state: "yourTurn", why, told: [] })),
  ];
  const chats: (Partial<FakeAgent> | null)[] = [
    null,
    {},
    { running: true },
    { timeline: CUT },
    { timeline: [] },
    { timeline: CUT, lastError: "x" },
    { pendingPermissions: [{}] },
    { archivedAt: "2026-12-28T00:00:00.000Z" },
  ];
  for (const as of states)
    for (const chat of chats)
      for (const first of [true, false]) {
        const sight = await stage(chat).look(as, { first });
        assert.ok(sight.is === "seen");
        const queue = { version: 1, revision: 0, next: 2, paused: false, entries: [entryAs(as)], closed: [] } as Queue;
        const step: SeenStep = sight.step;
        assert.ok(applyStep(queue, step, LATER).ok, JSON.stringify([as, step]));
      }
});
