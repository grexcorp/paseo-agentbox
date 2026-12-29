// The start of a chat for an entry of the queue (`server/queue/start.ts`): each step cut off, unanswered or answered
// late, and what Paseo says no to (Q9 to Q12). Random sequences of the same:
// test/queue-start.properties.test.ts. That the fake refuses as Paseo does: test/paseo-receipts.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry } from "../server/queue/format";
import { QUEUE_LABEL, START_LIMITS, START_TEXTS, taskText } from "../server/queue/start";
import { answer, prompt, type FakeAgent } from "./fake-host";
import { queueOf, ROOM, type Fate as WriteFate } from "./queue-fixtures";
import {
  again,
  broughtHome,
  chatsOf,
  ELSEWHERE,
  FATES,
  next,
  oneWaiting,
  ORDER,
  outcomeOf,
  tasksOf,
  type Fate,
  type Stage,
} from "./queue-start-stage";

const TASK = "Build A.";
const never = () => new Promise<void>(() => undefined);
const startOf = (entry: Entry | undefined) => {
  assert.ok(entry !== undefined && entry.state !== "waiting");
  return entry.start;
};
/** The entry's agent at Paseo. */
const agentOf = async (on: Stage) => on.host.agents.get(startOf(await on.entry()).agentId)!;

/** One chat in the entry's project with one task, and the entry works. */
async function assertHome(on: Stage, what: string): Promise<void> {
  assert.equal((await on.entry())?.state, "working", what);
  assert.equal(chatsOf(on, "A").length, 1, `one chat: ${what}`);
  assert.equal(tasksOf(on, TASK), 1, `one task: ${what}`);
}

test("the stage: a process that ended does nothing more, neither at Paseo nor on the disk", async () => {
  for (const cut of ["cutAfter", "cutBefore"] as const) {
    const on = await oneWaiting();
    // The create, the look at its chat, then the task.
    on.fates.push("comes", "comes", cut);
    assert.equal(await on.start(next(1)), null, "the process ended in its send");
    // Its reservation, that a send begins, and what was written before: no more, also once its time limits have passed.
    const { length } = on.calls;
    const { writes } = on.on;
    await on.look();
    assert.deepEqual(on.calls.slice(length), ["refresh", "history"], `only the look of the next process (${cut})`);
    assert.equal(on.on.writes, writes + 1, `only what that look noted (${cut})`);
    assert.equal(on.calls[length - 1], "send", `nothing came after the cut (${cut})`);
  }
});

test("Q9: a start creates the chat without its task, looks where it is and sends the task; the entry works", async () => {
  const on = await oneWaiting();
  on.calls.length = 0;
  assert.equal(outcomeOf(await on.start(next(1))), "works");
  assert.deepEqual(on.calls, ["create", "refresh", "send"]);
  await assertHome(on, "a plain start");
  const { agentId, key } = startOf(await on.entry());
  const [create, , send] = on.host.calls;
  assert.deepEqual(create?.arg, {
    agentId,
    idempotencyKey: key,
    cwd: ORDER.folder,
    title: "A",
    config: { provider: `claude/${ORDER.model}`, modeId: ORDER.mode },
    labels: QUEUE_LABEL,
  });
  assert.deepEqual(send?.arg, {
    text: taskText(TASK),
    options: { messageId: key, activeTurnBehavior: "queue" },
  });
});

test("Q9: what a start came to is written though the queue changed meanwhile", async () => {
  const on = await oneWaiting();
  await on.run(async ({ store, starter }) => {
    const made = await starter.start((await queueOf(store)).revision, next(1), () => ROOM);
    assert.ok(made.is === "begun");
    // Another change lands between the look at the queue and the write on it.
    const read = store.read.bind(store);
    store.read = async () => {
      const held = await read();
      store.read = read;
      assert.ok(held.is === "read");
      await store.change(held.queue.revision, { do: "add", title: "B", text: "Build B.", waits: "none" });
      return held;
    };
    await made.settled;
  });
  const { entries } = await on.queue();
  assert.deepEqual(
    entries.map((e) => [e.title, e.state]),
    [
      ["A", "working"],
      ["B", "waiting"],
    ],
  );
});

// ---- A cut, a lost and a late answer after every single step ----

interface Scene {
  name: string;
  /** What comes before the event. */
  before(on: Stage): Promise<void>;
  event(on: Stage): Promise<unknown>;
  /** Its calls to Paseo and its writes when all goes well. */
  calls: string[];
  writes: number;
}
const start = (on: Stage) => on.start(next(1));
const tryAgain = (on: Stage) => on.start(again(1));
const SCENES: Scene[] = [
  { name: "a first start", before: async () => {}, event: start, calls: ["create", "refresh", "send"], writes: 3 },
  {
    name: "Try Again after a create Paseo never got",
    before: async (on) => {
      on.fates.push("deaf");
      assert.equal(outcomeOf(await start(on)), "unclear");
    },
    event: tryAgain,
    calls: ["refresh", "history", "create", "refresh", "history", "send"],
    writes: 3,
  },
  {
    name: "Try Again after a create whose answer was lost",
    before: async (on) => {
      on.fates.push("lost");
      assert.equal(outcomeOf(await start(on)), "unclear");
    },
    event: tryAgain,
    calls: ["refresh", "history", "create", "send"],
    writes: 3,
  },
  {
    name: "Try Again after a send Paseo never got",
    before: async (on) => {
      on.fates.push("comes", "comes", "deaf");
      assert.equal(outcomeOf(await start(on)), "unclear");
    },
    event: tryAgain,
    calls: ["refresh", "history", "create", "send"],
    writes: 2,
  },
  {
    name: "Try Again after a creation that broke off once its chat was there",
    before: async (on) => {
      on.host.creating.after = () => Promise.reject(new Error("went wrong after it"));
      assert.equal(outcomeOf(await start(on)), "unclear");
    },
    event: tryAgain,
    calls: ["refresh", "history", "create", "send"],
    writes: 3,
  },
  {
    name: "Try Again after a send whose answer was lost and whose chat could not be read then",
    before: async (on) => {
      on.fates.push("comes", "comes", "lost", "deaf");
      assert.equal(outcomeOf(await start(on)), "unclear");
    },
    event: tryAgain,
    calls: ["refresh", "history"],
    writes: 2,
  },
  {
    name: "Try Again with new IDs after a no for good from Paseo",
    before: async (on) => {
      on.host.creating.before = () => Promise.reject(new Error("not now"));
      assert.equal(outcomeOf(await start(on)), "spent");
      on.host.creating.before = () => Promise.resolve();
    },
    event: tryAgain,
    calls: ["refresh", "history", "create", "refresh", "history", "send"],
    writes: 3,
  },
  {
    name: "the look after the process ended in its create",
    before: async (on) => {
      on.fates.push("cutAfter");
      assert.equal(await start(on), null);
    },
    event: (on) => on.look(),
    calls: ["refresh", "history"],
    writes: 1,
  },
];
const WRITE_FATES: WriteFate[] = ["fails", "cutBefore", "cutAfter", "landsAndFails"];

for (const { name, before, event, calls, writes } of SCENES)
  test(`Q10: ${name}: cut, unanswered or late after every step, there is one chat and one task at the end`, async () => {
    /** The scene with `fates` for its calls or `disk` for its writes, then either end an entry can come to. */
    const play = async (what: string, fates: Fate[], disk: WriteFate[]) => {
      for (const end of ["Try Again", "Skip"]) {
        const on = await oneWaiting();
        await before(on);
        on.calls.length = 0;
        on.fates.push(...fates);
        on.on.fates.push(...disk);
        await event(on);
        if (fates.length + disk.length === 0) assert.deepEqual(on.calls, calls, "the steps of the scene");
        const story = `${what}, then ${end}`;
        assert.ok(chatsOf(on, "A").length <= 1 && tasksOf(on, TASK) <= 1, story);
        if (end === "Try Again") {
          if ((await on.entry())?.state === "waiting") {
            await on.saves();
            await start(on);
          }
          await broughtHome(on);
          await assertHome(on, story);
        } else {
          await on.look();
          const entry = (await on.entry())!;
          if (entry.state === "waiting") continue;
          const skipped = await on.skip(entry.number);
          if (entry.state === "working") {
            assert.equal(skipped?.made.is, "refused", story);
            continue;
          }
          assert.equal(skipped?.made.is, "saved", `Skip is a way out: ${story}`);
          const open = chatsOf(on, "A").filter((id) => !on.host.agents.get(id)!.archivedAt);
          assert.equal(open.length, tasksOf(on, TASK), `only a chat with its task stays open: ${story}`);
        }
      }
    };
    await play("nothing goes wrong", [], []);
    for (let step = 0; step < calls.length; step++)
      for (const fate of FATES)
        await play(
          `${fate} at call ${step} (${calls[step]})`,
          [...calls.slice(0, step).map(() => "comes" as const), fate],
          [],
        );
    for (let step = 0; step < writes; step++)
      for (const fate of WRITE_FATES)
        await play(`${fate} at write ${step}`, [], [...Array<WriteFate>(step).fill("lands"), fate]);
  });

test("Q10: an answer after its deadline is put away: the late chat gets no task by itself, and the next look finds it", async () => {
  const on = await oneWaiting();
  let made = () => {};
  on.host.creating.before = () => new Promise((resolve) => (made = resolve));
  assert.equal(outcomeOf(await start(on)), "unclear");
  assert.deepEqual(chatsOf(on, "A"), [], "Paseo still makes it");
  made();
  assert.equal(await on.look(), "nothing", "a chat without its task is no news");
  assert.deepEqual([chatsOf(on, "A").length, tasksOf(on, TASK)], [1, 0]);
  assert.equal(outcomeOf(await tryAgain(on)), "works");
  await assertHome(on, "the late chat");
});

test("Q10: Try Again joins a create that is still under way instead of making a second chat", async () => {
  const on = await oneWaiting();
  const waiting: (() => void)[] = [];
  on.host.creating.before = () => new Promise((resolve) => waiting.push(resolve));
  assert.equal(outcomeOf(await start(on)), "unclear");
  const more = tryAgain(on);
  // The second create is there once the fake was asked twice; only then does the first one end.
  while (on.host.calls.filter((c) => c.op === "agents.create").length < 2)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(waiting.length, 1, "Paseo makes it once");
  waiting[0]!();
  assert.equal(outcomeOf(await more), "works");
  await assertHome(on, "joined");
});

test("Q10: a task Paseo kept is found by the next look once it is delivered, also by the daemon's next start", async () => {
  const on = await oneWaiting();
  // The process ends once Paseo made the chat; then the owner writes to it first.
  on.fates.push("cutAfter");
  await start(on);
  assert.equal(outcomeOf(await on.look()), "unclear");
  const agent = await agentOf(on);
  agent.running = true;
  on.fates.push("comes", "comes", "comes", "lost");
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  assert.equal(await on.look(), "nothing", "it still waits behind the turn");
  assert.equal(outcomeOf(await tryAgain(on)), "works", "Paseo knows it again, and it is still to come");
  assert.equal(tasksOf(on, TASK), 1);
  agent.running = false;
  await on.host.receipts.daemonDies();
  await assertHome(on, "delivered by the next daemon");
});

test("Q10: the whole of a start ends by its deadline, whatever Paseo leaves unanswered; Skip is refused until then and works from then on", async () => {
  for (const fate of ["deaf", "lost"] as const) {
    const on = await oneWaiting();
    for (const step of [next(1), again(1)]) {
      const from = on.now();
      on.fates.push(...Array<Fate>(20).fill(fate));
      const settled = await on.run(async ({ store, starter }) => {
        const { revision } = await queueOf(store);
        const made = await starter.start(revision, step, () => ROOM);
        assert.ok(made.is === "begun");
        const skipped = await starter.skip((await queueOf(store)).revision, 1, "stay");
        assert.deepEqual(skipped.made.is === "refused" && skipped.made.refusal, {
          why: "wrongState",
          state: "starting",
        });
        return made.settled;
      });
      assert.equal(outcomeOf(settled), "unclear");
      assert.ok(on.now() - from <= START_LIMITS.startMs, `ended after ${on.now() - from} ms`);
    }
    assert.equal((await on.skip(1))?.made.is, "saved");
  }
});

test("Q10: the whole of a start ends by its deadline though every call answers just in time", async () => {
  const on = await oneWaiting();
  on.fates.push("lost");
  await start(on);
  const agent = await agentOf(on);
  agent.timeline = Array.from({ length: 1_000 }, (_, i) => answer(`Step ${i}`));
  const from = on.now();
  on.fates.push(...Array<Fate>(40).fill("slow"));
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  assert.equal(on.now() - from, START_LIMITS.startMs);
  assert.equal(tasksOf(on, TASK), 0);
});

// ---- What Paseo says no to ----

test("Q11: a no for good from Paseo is spent: Try Again takes new IDs and the settings of now", async () => {
  const on = await oneWaiting();
  on.host.creating.before = () => Promise.reject(new Error("Invalid mode 'default' for provider 'claude'."));
  assert.equal(outcomeOf(await start(on)), "spent");
  const refused = await on.entry();
  assert.ok(refused?.state === "notStarted");
  assert.equal(refused.detail, "Invalid mode 'default' for provider 'claude'.");
  assert.equal(on.toCome.size, 0, "nothing came of the chat, so no model is kept for it");
  on.host.creating.before = () => Promise.resolve();
  assert.equal(outcomeOf(await on.start(again(1, { ...ORDER, mode: "acceptEdits" }))), "works");
  const { agentId, mode } = startOf(await on.entry());
  assert.deepEqual([...on.toCome], [[agentId, ORDER.model]]);
  assert.notEqual(agentId, refused.start.agentId);
  assert.equal(mode, "acceptEdits");
  await assertHome(on, "after the no");
});

test("Q11: a no whose answer came late or was lost is asked for again, and only then spent", async () => {
  for (const fate of ["late", "lost", "breaks"] as const) {
    const on = await oneWaiting();
    on.host.creating.before = () => Promise.reject(new Error("no such mode"));
    on.fates.push(fate);
    assert.equal(outcomeOf(await start(on)), fate === "breaks" ? "spent" : "unclear", fate);
    const { agentId } = startOf(await on.entry());
    if (fate !== "breaks") {
      assert.equal(outcomeOf(await tryAgain(on)), "spent");
      assert.equal(startOf(await on.entry()).agentId, agentId, "the same chat was asked for");
    }
    on.host.creating.before = () => Promise.resolve();
    assert.equal(outcomeOf(await tryAgain(on)), "works");
    await assertHome(on, fate);
  }
});

test("Q11: a no is not spent while Paseo can't be asked for the chat, or has one after all", async () => {
  const on = await oneWaiting();
  on.host.creating.before = () => Promise.reject(new Error("no such mode"));
  on.fates.push("comes", "deaf");
  assert.equal(outcomeOf(await start(on)), "unclear");
  on.host.creating.before = () => Promise.resolve();
  // It fails once the chat is there: the creation is open, and its chat is the one.
  on.host.creating.after = () => Promise.reject(new Error("went wrong after it"));
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  assert.equal(outcomeOf(await tryAgain(on)), "works");
  await assertHome(on, "the chat of the open creation");
});

test("Q11: a create the daemon died in is spent once Paseo says that nothing came of it", async () => {
  const on = await oneWaiting();
  on.host.creating.before = never;
  assert.equal(outcomeOf(await start(on)), "unclear");
  await on.host.receipts.daemonDies();
  on.host.creating.before = () => Promise.resolve();
  on.restart();
  assert.equal(await on.look(), "nothing", "no chat is no proof that none comes");
  assert.equal(outcomeOf(await tryAgain(on)), "spent");
  const entry = await on.entry();
  assert.ok(entry?.state === "notStarted");
  assert.equal(entry.detail, START_TEXTS.cutOff);
  assert.equal(outcomeOf(await tryAgain(on)), "works");
  await assertHome(on, "a new chat for one that never came");
});

test("Q11: a chat Paseo hides is not one it doesn't have: nothing new is made", async () => {
  const on = await oneWaiting();
  on.host.placement.created = () => ({ projectId: null as unknown as string, name: "", rootPath: ORDER.folder });
  assert.equal(outcomeOf(await start(on)), "unclear");
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  assert.equal(on.host.agents.size, 1);
  assert.equal(tasksOf(on, TASK), 0);
  assert.equal((await on.skip(1))?.made.is, "saved");
});

test("Q11: only Paseo's own sentence for this chat says that there's none; any other error of a hidden one is unknown", async () => {
  const errors = (id: string) => [
    "Claude Code executable not found",
    "Workspace not found: ws-1",
    `Agent is archived: ${id}`,
    `Agent not found in storage after detach: ${id}`,
    "Agent not found: another",
    "unknown agent",
  ];
  for (const nth of errors("").keys()) {
    const on = await oneWaiting();
    on.host.placement.created = () => ({ projectId: null as unknown as string, name: "", rootPath: ORDER.folder });
    // The creation ends as one Paseo doesn't know the outcome of, and its chat is hidden.
    on.host.creating.after = async () => {
      on.host.fail["agentTimeline.refetch"] = new Error(errors([...on.host.agents.keys()][0]!)[nth]);
      throw new Error("went wrong after it");
    };
    assert.equal(outcomeOf(await start(on)), "unclear", errors("")[nth]);
    assert.equal(outcomeOf(await tryAgain(on)), "unclear", errors("")[nth]);
    assert.equal(on.host.agents.size, 1);
  }
});

test("Q11: a chat Paseo names no project for is not one in another project: it gets no task and stays", async () => {
  const on = await oneWaiting();
  on.fates.push("lost");
  await start(on);
  const agent = await agentOf(on);
  const { workspaces } = on.host;
  const workspace = workspaces.get(agent.workspaceId!)!;
  workspaces.delete(workspace.id);
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  assert.equal(agent.archivedAt, null);
  assert.equal(tasksOf(on, TASK), 0);
  workspaces.set(workspace.id, workspace);
  assert.equal(outcomeOf(await tryAgain(on)), "works");
  await assertHome(on, "named again");
});

test("Q11: a chat the owner deleted is not made again, as nobody can tell whether it had its task; Skip is the way out", async () => {
  // The answer to the send is lost, or the one to the create: then no send had begun, and Paseo refuses the create.
  for (const fates of [["comes", "comes", "lost", "deaf"], ["lost"]] as const) {
    const on = await oneWaiting();
    on.fates.push(...fates);
    assert.equal(outcomeOf(await start(on)), "unclear");
    on.host.agents.clear();
    for (let i = 0; i < 2; i++) assert.equal(outcomeOf(await tryAgain(on)), "unclear");
    assert.equal(on.host.agents.size, 0);
    assert.equal((await on.skip(1))?.made.is, "saved");
    const [closed] = (await on.queue()).closed;
    assert.equal(closed?.text, TASK, "the text is kept");
  }
});

/** A chat Paseo made and whose creation it never closed, with a task whose answer was lost and that nobody has seen. */
const OPEN_CREATIONS: [string, (on: Stage) => Promise<unknown>][] = [
  [
    "the creation failed after the chat was saved",
    (on) => {
      on.host.creating.after = () => Promise.reject(new Error("went wrong after it"));
      return start(on);
    },
  ],
  [
    "the daemon died after the chat was saved",
    async (on) => {
      on.host.creating.after = never;
      await start(on);
      await on.host.receipts.daemonDies();
      on.restart();
      await on.look();
    },
  ],
];

test("Q11: a chat whose creation Paseo never closed, deleted once it had the task, is not made again", async () => {
  for (const [what, make] of OPEN_CREATIONS) {
    const on = await oneWaiting();
    await make(on);
    const { agentId } = startOf(await on.entry());
    // The task is sent, but neither its answer nor the look at the history after it comes.
    on.fates.push("comes", "comes", "comes", "lost", "deaf");
    assert.equal(outcomeOf(await tryAgain(on)), "unclear", what);
    assert.equal(tasksOf(on, TASK), 1, what);
    on.deletes(agentId);
    for (let i = 0; i < 3; i++) assert.equal(outcomeOf(await tryAgain(on)), "unclear", what);
    assert.equal(startOf(await on.entry()).agentId, agentId, what);
    assert.equal(tasksOf(on, TASK), 1, `the task once: ${what}`);
    assert.equal(on.host.agents.size, 0, what);
    assert.equal((await on.skip(1))?.made.is, "saved", what);
  }
});

test("Q11: a chat whose creation Paseo never closed, deleted before a send began, is spent: Try Again makes one anew", async () => {
  for (const [what, make] of OPEN_CREATIONS) {
    const on = await oneWaiting();
    await make(on);
    on.deletes(startOf(await on.entry()).agentId);
    on.host.creating.after = () => Promise.resolve();
    assert.equal(outcomeOf(await tryAgain(on)), "spent", what);
    assert.equal(outcomeOf(await tryAgain(on)), "works", what);
    await assertHome(on, what);
  }
});

test("Q11: a chat that may have had its task and is gone is not asked for again, also when Paseo has forgotten its creation", async () => {
  const on = await oneWaiting();
  on.fates.push("comes", "comes", "lost", "deaf");
  assert.equal(outcomeOf(await start(on)), "unclear");
  on.host.receipts.forget();
  on.deletes(startOf(await on.entry()).agentId);
  on.calls.length = 0;
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  assert.deepEqual(on.calls, ["refresh", "history"]);
  const entry = await on.entry();
  assert.ok(entry?.state === "notStarted");
  assert.equal(entry.detail, START_TEXTS.chatGone);
  assert.equal(on.host.agents.size, 0);
  assert.equal((await on.skip(1))?.made.is, "saved");
});

test("Q11: Try Again sends into a chat that's there only once Paseo says again that the chat is made", async () => {
  const cases: [string, (on: Stage) => void][] = [
    ["no answer", (on) => on.fates.push("comes", "comes", "deaf")],
    ["the answer is lost", (on) => on.fates.push("comes", "comes", "lost")],
    ["an error", (on) => on.fates.push("comes", "comes", "breaks")],
    ["refused, as Paseo has forgotten the creation", (on) => on.host.receipts.forget()],
  ];
  for (const [what, prepare] of cases) {
    const on = await oneWaiting();
    on.fates.push("lost");
    assert.equal(outcomeOf(await start(on)), "unclear");
    prepare(on);
    on.calls.length = 0;
    assert.equal(outcomeOf(await tryAgain(on)), "unclear", what);
    assert.deepEqual(on.calls, ["refresh", "history", "create"], what);
    const entry = await on.entry();
    assert.ok(entry?.state === "notStarted");
    assert.equal(entry.detail, START_TEXTS.noTask);
    assert.equal(tasksOf(on, TASK), 0, what);
    assert.equal(chatsOf(on, "A").length, 1, what);
    assert.equal((await on.skip(1))?.tidied, "archived", what);
  }
});

test("Q11: that a send begins is in the file before Paseo is asked, and nothing is sent when it can't be written", async () => {
  const on = await oneWaiting();
  // The mark is the second write of a start; the queue can't be saved.
  on.on.fates.push("lands", "fails");
  on.calls.length = 0;
  assert.equal(outcomeOf(await start(on)), "unclear");
  assert.deepEqual(on.calls, ["create", "refresh"]);
  const entry = await on.entry();
  assert.ok(entry?.state === "notStarted");
  assert.equal(entry.detail, START_TEXTS.notSaved);
  assert.equal(entry.start.sent, false);
  on.fates.push("comes", "comes", "comes", "cutBefore");
  assert.equal(await tryAgain(on), null, "the process ends right before the send");
  assert.equal(startOf(await on.entry()).sent, true);
  assert.equal(tasksOf(on, TASK), 0);
  await broughtHome(on);
  await assertHome(on, "sent in the end");
});

test("Q11: a chat in another project gets no task and is archived; Try Again makes one anew", async () => {
  for (const fate of ["comes", "breaks", "deaf"] as const) {
    const on = await oneWaiting();
    on.host.placement.created = () => ELSEWHERE;
    on.fates.push("comes", "comes", "comes", fate);
    assert.equal(outcomeOf(await start(on)), fate === "comes" ? "spent" : "unclear");
    if (fate !== "comes") assert.equal(outcomeOf(await tryAgain(on)), "spent", "archived by then");
    const [away] = chatsOf(on, "A", ELSEWHERE.projectId);
    assert.ok(on.host.agents.get(away!)?.archivedAt);
    assert.equal(tasksOf(on, TASK), 0);
    on.host.placement.created = null;
    assert.equal(outcomeOf(await tryAgain(on)), "works");
    await assertHome(on, `archive ${fate}`);
  }
});

test("Q12: a chat in another project is archived only when nobody ever wrote to it, all of it was read and nothing runs in it; else it stays, and Skip is the way out", async () => {
  const cases: [string, (agent: FakeAgent) => unknown][] = [
    ["the owner wrote", (agent) => (agent.timeline = [prompt("Hello?"), answer("Hello.")])],
    ["at work", (agent) => (agent.running = true)],
    ["unreadable", (agent) => (agent.timeline = "unreadable")],
  ];
  for (const [what, change] of cases)
    for (const when of ["at the first start", "before Try Again"]) {
      const on = await oneWaiting();
      on.host.placement.created = () => ELSEWHERE;
      const now = () => void change([...on.host.agents.values()][0]!);
      if (when === "at the first start") on.host.creating.after = async () => now();
      else on.fates.push("lost");
      assert.equal(outcomeOf(await start(on)), "unclear", `${what} ${when}`);
      const { agentId } = startOf(await on.entry());
      if (when !== "at the first start") now();
      assert.equal(outcomeOf(await tryAgain(on)), "unclear", `${what} ${when}`);
      assert.equal(startOf(await on.entry()).agentId, agentId);
      assert.equal((await on.skip(1))?.tidied, "left", `${what} ${when}`);
      assert.equal(on.host.agents.get(agentId)?.archivedAt, null, `${what} ${when}`);
      assert.equal(on.host.agents.size, 1);
      assert.equal(tasksOf(on, TASK), 0);
    }
});

// ---- Whether the task is there ----

test("Q12: a task Paseo has forgotten is not sent again while the history shows it, by its ID or by its text", async () => {
  for (const shown of ["its ID", "its text", "behind a long history"]) {
    const on = await oneWaiting();
    on.fates.push("comes", "comes", "lost", "deaf");
    assert.equal(outcomeOf(await start(on)), "unclear");
    on.host.receipts.forget();
    const { timeline } = await agentOf(on);
    assert.ok(timeline !== "unreadable");
    if (shown === "its text")
      for (const { item } of timeline) delete (item as { clientMessageId?: string }).clientMessageId;
    if (shown === "behind a long history")
      for (let i = 0; i < 120; i++) timeline.push(i % 3 === 0 ? prompt(`More ${i}`) : answer(`Yes ${i}`));
    const { item } = timeline[0]!;
    if (shown === "its ID" && item.type === "user_message") item.text = `[from the queue] ${item.text}`;
    assert.equal(outcomeOf(await on.look()), "works", shown);
    if (item.type === "user_message") item.text = taskText(TASK);
    await assertHome(on, shown);
  }
});

test("Q12: a task Paseo has forgotten is not sent while its history can't be read whole", async () => {
  const on = await oneWaiting();
  on.fates.push("comes", "comes", "lost", "deaf");
  await start(on);
  on.host.receipts.forget();
  const agent = await agentOf(on);
  const { timeline } = agent;
  agent.timeline = "unreadable";
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  const entry = await on.entry();
  assert.ok(entry?.state === "notStarted");
  assert.equal(entry.detail, START_TEXTS.taskUnknown);
  assert.equal(tasksOf(on, TASK), 0, "nothing was sent");
  assert.equal(await on.look(), "nothing");
  agent.timeline = timeline;
  assert.equal(outcomeOf(await on.look()), "works");
  await assertHome(on, "read again");
});

test("Q12: a history that changed while it was read is not read whole", async () => {
  const on = await oneWaiting();
  on.fates.push("lost");
  await start(on);
  const agent = await agentOf(on);
  const steps = Array.from({ length: 60 }, (_, i) => answer(`Step ${i}`));
  // Paseo reads the history anew after each page, so the next cursor is of one that is no more.
  let reads = 0;
  agent.timeline = steps;
  Object.defineProperty(agent, "epoch", { configurable: true, get: () => `e${++reads}` });
  assert.equal(outcomeOf(await tryAgain(on)), "unclear");
  assert.equal(tasksOf(on, TASK), 0);
  Object.defineProperty(agent, "epoch", { value: undefined });
  assert.equal(outcomeOf(await tryAgain(on)), "works");
  await assertHome(on, "read whole");
});

test("Q12: the owner's own messages are no task: the task is sent behind them", async () => {
  const on = await oneWaiting();
  on.fates.push("lost");
  await start(on);
  const agent = await agentOf(on);
  assert.ok(agent.timeline !== "unreadable");
  agent.timeline.push(prompt("Hello?"), answer("Hello."));
  assert.equal(outcomeOf(await tryAgain(on)), "works");
  await assertHome(on, "behind the owner's");
});

test("Q12: Skip archives the chat only when nobody ever wrote to it, all of it was read and nothing runs in it", async () => {
  const cases: [string, (on: Stage) => Promise<void>, string][] = [
    ["empty", async () => {}, "archived"],
    ["the owner wrote", async (on) => void ((await agentOf(on)).timeline = [prompt("Hello?")]), "left"],
    ["unreadable", async (on) => void ((await agentOf(on)).timeline = "unreadable"), "left"],
    ["at work", async (on) => void ((await agentOf(on)).running = true), "left"],
    ["not asked", async (on) => void on.fates.push("deaf"), "left"],
  ];
  for (const [what, prepare, tidied] of cases) {
    const on = await oneWaiting();
    on.fates.push("lost");
    assert.equal(outcomeOf(await start(on)), "unclear");
    const agent = await agentOf(on);
    await prepare(on);
    const skipped = await on.skip(1);
    assert.equal(skipped?.made.is, "saved", what);
    assert.equal(skipped?.tidied, tidied, what);
    assert.equal(agent.archivedAt !== null, tidied === "archived", what);
  }
});

test("Q9: starts and looks run one after another: a look asked for during a start finds it done", async () => {
  const on = await oneWaiting();
  await on.run(async ({ store, starter }) => {
    const { revision } = await queueOf(store);
    const first = starter.start(revision, next(1), () => ROOM);
    const second = starter.start(revision, next(1), () => ROOM);
    const made = await first;
    assert.ok(made.is === "begun");
    assert.equal((await on.entry())?.state, "starting");
    const look = starter.look();
    assert.equal(outcomeOf(await made.settled), "works");
    assert.equal((await second).is, "refused");
    assert.equal(await look, null);
  });
  await assertHome(on, "one of two");
});

test("Q10: a look that Paseo doesn't answer says so: not known is not no", async () => {
  const on = await oneWaiting();
  on.fates.push("cutBefore");
  await start(on);
  on.fates.push("deaf");
  assert.equal(outcomeOf(await on.look()), "unclear");
  const entry = await on.entry();
  assert.ok(entry?.state === "notStarted");
  assert.equal(entry.detail, START_TEXTS.noAnswer);
});
