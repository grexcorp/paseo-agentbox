// Whether there is room for one more chat (server/queue/room.ts): each question has three answers, and what fails, comes
// late or makes no sense is unknown, never room. Paseo is the fake host, whose list comes in pages of two.
// What a box says of its memory is tested in test/box-memory.test.ts, the account's own rule in test/claude-room.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { BoxMemoryNow } from "../server/box-memory";
import type { AccountRoom } from "../server/claude-accounts";
import { Deadline } from "../server/deadline";
import { logLine } from "../server/log-text";
import { openAgents } from "../server/open-agents";
import { EMPTY, type Entry, type Queue } from "../server/queue/format";
import { QueueRoom, ROOM_LIMITS, type RoomDeps, type RoomLimits } from "../server/queue/room";
import type { StartStep } from "../server/queue/rules";
import type { PaseoCalls } from "../server/stop";
import { GB } from "../shared/box-memory";
import { createHost, workspace, type FakeAgent } from "./fake-host";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { again, next, ORDER } from "./queue-fixtures";

const LIMITS: RoomLimits = { chats: 3, memoryGb: 3 };

/** The questions on a host with room everywhere and nothing at work; a test changes what they read. */
function stage() {
  const host = createHost();
  host.workspaces.set("ws-a", workspace("ws-a", "prj_1", "Alpha"));
  const time = manualClock();
  const now = {
    queue: EMPTY as Queue,
    box: async (_name: string): Promise<BoxMemoryNow> => ({ is: "running", has: 6 * GB, uses: GB }),
    account: async (..._asked: unknown[]): Promise<AccountRoom> => ({ answer: "room", account: "a" }),
    host: { free: 9 * GB, all: 20 * GB },
    paseo: () => host.paseo as unknown as Pick<PaseoCalls, "agents">,
  };
  const room = new QueueRoom({
    time: { deadline: (ms) => Deadline.start(ms, time.clock) },
    paseo: () => now.paseo(),
    boxes: { memoryNow: (name) => now.box(name) },
    accounts: { roomForStart: (...asked) => now.account(...asked) },
    host: () => now.host,
  });
  const chat = (id: string, over: Partial<FakeAgent> = {}): string => {
    host.agents.set(id, {
      id,
      workspaceId: "ws-a",
      cwd: "/srv/project-a",
      provider: "claude",
      title: null,
      labels: {},
      metadata: {},
      archivedAt: null,
      pendingPermissions: [],
      background: false,
      timeline: [],
      ...over,
    });
    return id;
  };
  const ask = (step: StartStep = next(9), limits = LIMITS) => room.ask(step, () => now.queue, limits);
  return { host, time, now, room, chat, ask };
}

/** An entry that was started, `number`, in the state `state`, with its chat's ID. */
const started = (number: number, state: "working" | "yourTurn" | "notStarted", over: object = {}): Entry => {
  const base = { number, title: "t", text: "x", since: 1 };
  const start = { ...ORDER, agentId: randomUUID(), key: randomUUID(), sent: true };
  if (state === "working") return { ...base, start, state, ...over };
  if (state === "yourTurn") return { ...base, start, state, why: "rests", told: [], ...over };
  return { ...base, start, state, outcome: "unclear", chat: false, detail: null, told: [], ...over };
};
const queueWith = (...entries: Entry[]): Queue => ({ ...EMPTY, next: 100, entries });
const chatOf = (entry: Entry): string => ("start" in entry ? entry.start.agentId : assert.fail("not started"));

test("Q13: what counts as a chat at work: one that works, starts, waits for an answer, has a turn to come or something in the background; none that rests, is closed or archived", async () => {
  const cases: [what: string, over: Partial<FakeAgent>, counts: boolean][] = [
    ["a turn runs", { running: true }, true],
    ["it starts", { lifecycle: "initializing" }, true],
    ["it waits for an answer", { pendingPermissions: [{}] }, true],
    ["another turn comes by itself", { nextTurnPending: true }, true],
    ["a command runs in the background", { backgroundWork: { count: 1 } }, true],
    ["a command beside a heartbeat", { backgroundWork: { count: 2, heartbeatCount: 1 } }, true],
    ["one of the background agents works", { background: true, running: true }, true],
    ["it rests", {}, false],
    ["its last turn failed", { lifecycle: "error" }, false],
    ["it has no process", { lifecycle: "closed" }, false],
    ["only a heartbeat waits for its time", { backgroundWork: { count: 1, heartbeatCount: 1 } }, false],
    ["it is archived, whatever it did", { archivedAt: "2026-12-28T00:00:00.000Z", running: true }, false],
    ["a background agent rests", { background: true }, false],
  ];
  const { ask, now } = stage();
  const archived = { id: "one", status: "running", pendingPermissions: [], archivedAt: "2026-12-28T00:00:00.000Z" };
  const list = async () => ({ entries: [{ agent: archived }], pageInfo: { hasMore: false, nextCursor: null } });
  now.paseo = () => ({ agents: { list } }) as never;
  assert.deepEqual(
    (await ask(next(9), { ...LIMITS, chats: 1 })).chats,
    { answer: "room", chats: 0, others: 0, most: 1 },
    "also where Paseo lists it",
  );
  for (const [what, over, counts] of cases) {
    const { ask, chat } = stage();
    chat("one", over);
    const { chats } = await ask(next(9), { ...LIMITS, chats: 1 });
    assert.deepEqual(chats, { answer: counts ? "none" : "room", chats: +counts, others: +counts, most: 1 }, what);
  }
});

test("Q13: the chats are counted over all pages of the list, each once with the places the queue holds", async () => {
  const { ask, chat, now } = stage();
  const working = started(1, "working");
  const resting = started(2, "yourTurn");
  now.queue = queueWith(working, resting);
  chat(chatOf(working), { running: true });
  chat(chatOf(resting));
  for (let i = 0; i < 4; i++) chat(`rests-${i}`);
  const counted = async () => {
    const { chats } = await ask();
    return chats.answer === "unknown" ? chats : [chats.answer, chats.chats, chats.others, chats.most];
  };
  assert.deepEqual(await counted(), ["room", 2, 0, 3], "two, though one works and holds a place");
  chat("by-hand", { running: true });
  assert.deepEqual(await counted(), ["none", 3, 1, 3], "the last page has a third");
  chat("another", { running: true });
  assert.deepEqual(await counted(), ["none", 4, 2, 3], "over the limit");
});

test("Q13: an entry tried again counts neither with its place nor with its chat, so Try Again works at the limit", async () => {
  const { ask, chat, now } = stage();
  const failed = started(1, "notStarted");
  now.queue = queueWith(failed);
  chat(chatOf(failed), { running: true });
  chat("b", { running: true });
  const one = { ...LIMITS, chats: 2 };
  assert.deepEqual((await ask(again(1), one)).chats, { answer: "room", chats: 1, others: 1, most: 2 });
  const full = { answer: "none", chats: 2, others: 1, most: 2 };
  assert.deepEqual((await ask(next(9), one)).chats, full, "another entry's start");
  chat("c", { running: true });
  assert.deepEqual((await ask(again(1), one)).chats, { ...full, others: 2 }, "the others count");
});

test("Q13: the places are those the queue holds once the list is read, not before", async () => {
  const { ask, host, now } = stage();
  now.queue = queueWith(started(1, "working"), started(2, "working"), started(3, "working"));
  host.late["agents.list"] = true;
  const asked = ask();
  await until(() => host.ops("agents.list").length === 1, "Paseo is asked");
  now.queue = queueWith(started(1, "working"));
  host.late["agents.list"] = false;
  host.release("agents.list");
  const left = { answer: "room", chats: 1, others: 0, most: 3 };
  assert.deepEqual((await asked).chats, left, "two were closed while Paseo answered");
});

test("Q13: a list that fails, does not end, says there is more without saying where, or comes late is unknown, never room", async () => {
  const page = (over: object) => async () => ({ entries: [], pageInfo: { hasMore: true, nextCursor: "1", ...over } });
  const list = (answer: () => Promise<unknown>) => () => ({ agents: { list: answer } }) as never;
  const cases: [string, () => Pick<PaseoCalls, "agents">][] = [
    ["fails", list(() => Promise.reject(new Error("no")))],
    ["never ends", list(page({}))],
    ["does not say where more is", list(page({ nextCursor: null }))],
    ["is no list", list(async () => ({}))],
    [
      "there is no client yet",
      () => {
        throw new Error("no client");
      },
    ],
  ];
  for (const [what, paseo] of cases) {
    const { ask, now } = stage();
    now.paseo = paseo;
    const { chats, boxMemory } = await ask();
    assert.equal(chats.answer, "unknown", what);
    assert.equal(boxMemory.answer, "room", "the others are answered all the same");
  }
  const { ask, host, chat } = stage();
  for (let i = 0; i < 3; i++) chat(`rests-${i}`);
  let pages = 0;
  host.paced.by = async () => {
    if (++pages === 2) throw new Error("the second page fails");
  };
  assert.equal((await ask()).chats.answer, "unknown", "one page alone is no answer");
});

test("Q13: a chat that does something between two pages is in the list all the same", async () => {
  // Paseo's list by its last activity, the newest first, or by its creation, with a cursor that names the last one read.
  const agents = Array.from({ length: 4 }, (_, i) => ({ id: `a${i}`, createdAt: i, updatedAt: i }));
  const list = async ({ sort, page }: Parameters<PaseoCalls["agents"]["list"]>[0] & object) => {
    const key = sort?.[0]?.key === "created_at" ? "createdAt" : "updatedAt";
    const up = sort?.[0]?.direction === "asc" ? 1 : -1;
    const after = page!.cursor === undefined ? -Infinity : Number(page!.cursor);
    const rest = agents.sort((x, y) => up * (x[key] - y[key])).filter((a) => up * a[key] > after);
    const entries = rest.slice(0, 2).map(({ id }) => ({ agent: { id } }));
    const cursor = String(up * (rest[1]?.[key] ?? 0));
    // The one that was idle for longest works now.
    agents.find((a) => a.id === "a0")!.updatedAt = 10;
    return { entries, pageInfo: { hasMore: rest.length > 2, nextCursor: cursor } };
  };
  const found = await openAgents({ agents: { list } } as never, true, (ask) => ask());
  assert.deepEqual(found?.map(({ agent }) => agent.id).sort(), ["a0", "a1", "a2", "a3"]);
});

test("Q14: the host has room from the memory asked for on, by its number of now; a number that makes no sense is unknown", () => {
  const { room, now } = stage();
  const at = (free: number, all = 20 * GB) => {
    now.host = { free, all };
    return room.hostMemory(LIMITS);
  };
  assert.deepEqual(at(3 * GB), { answer: "room", free: 3 * GB, needs: 3 * GB });
  assert.deepEqual(at(3 * GB - 1), { answer: "none", free: 3 * GB - 1, needs: 3 * GB });
  for (const [free, all] of [
    [0, 20 * GB],
    [-1, 20 * GB],
    [NaN, 20 * GB],
    [21 * GB, 20 * GB],
    [9 * GB, 0],
    [9 * GB, NaN],
    [Infinity, Infinity],
  ] as const)
    assert.equal(at(free, all).answer, "unknown", `${free} of ${all}`);
});

test("Q14: without a stand-in the host's own number is read", () => {
  const real = new QueueRoom({} as RoomDeps);
  assert.notEqual(real.hostMemory({ chats: 1, memoryGb: 0 }).answer, "unknown");
  assert.equal(real.hostMemory({ chats: 1, memoryGb: 1e9 }).answer, "none");
});

test("Q14: a box that runs needs the memory asked for free, a small one half of what it may use; one at rest has room", async () => {
  const { ask, now } = stage();
  const using = async (has: number, uses: number) => {
    now.box = async (name) => (assert.equal(name, "project-a"), { is: "running", has, uses });
    return (await ask()).boxMemory;
  };
  assert.deepEqual(await using(16 * GB, 13 * GB), { answer: "room", free: 3 * GB, needs: 3 * GB });
  assert.deepEqual(await using(16 * GB, 13 * GB + 1), { answer: "none", free: 3 * GB - 1, needs: 3 * GB });
  const half = { answer: "room", free: 2 * GB, needs: 2 * GB };
  assert.deepEqual(await using(4 * GB, 2 * GB), half, "half of a small one");
  assert.deepEqual(await using(4 * GB, 2 * GB + 1), { answer: "none", free: 2 * GB - 1, needs: 2 * GB });
  assert.deepEqual(await using(4 * GB, 5 * GB), { answer: "none", free: 0, needs: 2 * GB }, "swapped out over it");
  now.box = async () => ({ is: "atRest" });
  const asleep = { answer: "room", free: null, needs: 3 * GB };
  assert.deepEqual((await ask()).boxMemory, asleep, "no number of it is told");
});

test("Q14: a box whose numbers are not known is unknown, with why, never one at rest", async () => {
  const { ask, now } = stage();
  now.box = async () => ({ is: "unknown", why: logLine`no numbers` });
  assert.deepEqual((await ask()).boxMemory, { answer: "unknown", why: "no numbers" });
  now.box = () => Promise.reject(new Error("no"));
  assert.equal((await ask()).boxMemory.answer, "unknown", "a failure");
  now.box = () => assert.fail("not asked");
  const step = { ...next(9), order: { ...ORDER, folder: "/srv/no box name" } };
  assert.equal((await ask(step)).boxMemory.answer, "unknown", "a folder without a box name");
});

test("Q15: the account is asked for the project, the model and the chat the start is made with", async () => {
  const { ask, now } = stage();
  const asked: unknown[] = [];
  now.account = async (...of) => (asked.push(of), { answer: "room", account: "a" });
  const unclear = started(1, "notStarted");
  const spent = started(2, "notStarted", { outcome: "spent" });
  now.queue = queueWith(unclear, spent);
  const newer = { ...ORDER, projectId: "prj_2", model: "claude-sonnet-5" };
  await ask(next(9));
  await ask(again(1, newer));
  await ask(again(2, newer));
  assert.deepEqual(asked, [
    ["prj_1", ORDER.model, null],
    // Tried again with the values and the ID it had, whatever the settings say now.
    ["prj_1", ORDER.model, chatOf(unclear)],
    ["prj_2", "claude-sonnet-5", null],
  ]);
});

test("Q13 to Q15: a question that gets no answer is unknown once its time is up, and the others keep theirs", async () => {
  const never = () => new Promise<never>(() => undefined);
  const cases = [
    ["chats", ({ host }: ReturnType<typeof stage>) => void (host.hang["agents.list"] = true)],
    ["boxMemory", ({ now }: ReturnType<typeof stage>) => void (now.box = never)],
    ["account", ({ now }: ReturnType<typeof stage>) => void (now.account = never)],
  ] as const;
  for (const [question, hang] of cases) {
    const on = stage();
    hang(on);
    const asked = on.ask();
    // The other two have let go of their timers.
    await until(() => on.time.pending() === (question === "chats" ? 2 : 1), "only this one still waits");
    on.time.advance(ROOM_LIMITS.answerMs);
    const answers = await asked;
    for (const by of ["chats", "boxMemory", "account"] as const)
      assert.equal(answers[by].answer, by === question ? "unknown" : "room", `${by} while ${question} hangs`);
    assert.equal(on.time.pending(), 0, "no timer is left");
  }
});
