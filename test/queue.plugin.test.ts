// The queue inside the whole plugin (server/plugin.ts): with box mode and the queue turned
// on an entry of the file starts and is watched, and a turn that ends, a question and an archived chat are looked at a
// moment after Paseo tells of them. Without room in one of the questions, asked of the plugin's real parts, nothing
// starts, nor by a queue whose entry waits, stands open or was cut off. Without box mode or the setting users
// notice nothing of it. The planner itself: test/queue-planner.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BEAT_MS, SOON_MS } from "../server/queue/planner";
import { type Step } from "../server/queue/rules";
import { taskText } from "../server/queue/start";
import { GB } from "../shared/box-memory";
import type { ClaudeSettings } from "../shared/claude-settings";
import { queueChangeRpc, queueRpc } from "../shared/queue-rpc";
import { type QueueSettings } from "../shared/queue-settings";
import { ended, prompt } from "./fake-host";
import { netGuardFixture, until } from "./harness";
import { add } from "./queue-fixtures";
import { boxHas, CHAT, made, ON, plugin, type On, type Outside } from "./queue-plugin-stage";

test("Q19: in the whole plugin each question without room or an answer, asked of the part that knows it, holds the start alone", async (t) => {
  const cases: [string, (on: Outside) => void, ((on: Outside) => void) | null, Partial<QueueSettings>?][] = [
    [
      "the setup closes starts",
      ({ guard }) => rmSync(guard.rules),
      ({ guard }) => writeFileSync(guard.rules, readFileSync(netGuardFixture(true).rules)),
    ],
    // Asked again only after ten minutes; that this alone holds it is what the next test shows.
    ["the account runs low", ({ world }) => (world.used = "0.8"), null],
    ["the account has no numbers", ({ world }) => (world.used = null), null],
    ["the box is full", (on) => boxHas(on, GB / 2), (on) => boxHas(on, 2 * GB)],
    ["the box has no numbers", (on) => boxHas(on, null), (on) => boxHas(on, 2 * GB)],
    [
      "the host is full",
      ({ world }) => (world.memory = { free: GB / 2, all: 20 * GB }),
      ({ world }) => (world.memory = { free: 2 * GB, all: 20 * GB }),
    ],
    [
      "the host's memory can't be read",
      ({ world }) => (world.memory = { free: 0, all: 0 }),
      ({ world }) => (world.memory = { free: 2 * GB, all: 20 * GB }),
    ],
    [
      "as many chats as may be are at work",
      ({ h, chat }) => h.agents.set("by-hand", { ...chat, id: "by-hand", running: true }),
      ({ h }) => h.agents.delete("by-hand"),
      { chats: 1 },
    ],
    [
      "Paseo's list of agents fails",
      ({ h }) => (h.fail["agents.list"] = true),
      ({ h }) => (h.fail["agents.list"] = false),
    ],
  ];
  for (const [what, breaks, mends, more = {}] of cases) {
    let outside: Outside | undefined;
    const on = await plugin(t, {
      settings: { ...ON, ...more },
      first: (at) => breaks((outside = at)),
    });
    await until(() => on.reads() >= 2, `${what}: the first look`);
    for (let i = 0; i < 2; i++) await on.look("room");
    assert.deepEqual(made(on), [], what);
    assert.equal(readFileSync(on.file, "utf8"), on.seeded, `${what}: nothing was reserved`);
    if (mends === null) continue;
    mends(outside!);
    on.advance(BEAT_MS);
    await until(() => on.state() === "working", `${what}: with room it starts`);
    assert.deepEqual(made(on), ["agents.create", "agent.send"], what);
  }
});

test("Q19: in the whole plugin an entry starts by itself, and a turn's end, a question and an archived chat are looked at a moment later", async (t) => {
  const { h, advance, dueIn, entry, state, logs } = await plugin(t);
  await until(() => state() === "working", `the entry works: ${logs.join("\n")}`);
  const started = entry();
  assert.ok(started !== undefined && "start" in started);
  const chat = h.agents.get(started.start.agentId)!;
  assert.deepEqual(chat.timeline, [
    {
      item: { type: "user_message", text: taskText("Build a."), clientMessageId: started.start.key },
    },
  ]);
  const hook = async (name: string, more: Record<string, unknown> = {}) => {
    await h.runHook(name, { agent: { id: chat.id, provider: "claude", workspaceId: chat.workspaceId }, ...more });
    advance(SOON_MS);
  };

  // The look after the start first, so that only the question itself can bring the next one.
  const looks = () => h.calls.filter(({ op, id }) => op === "agent.refresh" && id === chat.id).length;
  const before = looks();
  // The file says that the entry works a moment before the planner has heard so and sets that look.
  await until(() => dueIn().includes(SOON_MS), "the look after the start is set");
  advance(SOON_MS);
  await until(() => looks() > before, "the look after the start");
  chat.pendingPermissions = [{}];
  await hook("agent.permission.before", { request: { id: "r", kind: "question" } });
  await until(() => state() === "needsYou question", "the question is seen");

  chat.pendingPermissions = [];
  (chat.timeline as unknown[]).push(ended("Done."));
  await hook("agent.turn.after", { turnId: "turn-1", outcome: { kind: "completed" } });
  await until(() => state() === "yourTurn rests", "the turn's end is seen");

  chat.archivedAt = "2026-01-01T00:00:00.000Z";
  await hook("agent.archive.after", { archivedAt: chat.archivedAt });
  await until(() => state() === "yourTurn archived", "the archived chat is seen");
});

test("Q19: turned off or outside box mode the whole plugin leaves the queue's file, Paseo and its questions alone", async (t) => {
  for (const [what, options, reads, here] of [
    ["off", { settings: { ...ON, on: false } }, 1, true],
    ["outside box mode", { boxMode: false }, 0, false],
  ] as const) {
    const s = await plugin(t, options);
    await s.h.rpc("agentbox.boxes", {});
    await until(() => s.reads() === reads, `${what}: the settings are read ${reads} times`);
    for (let i = 0; i < 5; i++) {
      s.advance(60_000);
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(s.reads(), reads, what);
    assert.equal(readFileSync(s.file, "utf8"), s.seeded, what);
    assert.ok(!existsSync(join(s.data, "queue-holders")), what);
    assert.equal(s.h.agents.size, 0, what);
    const asked = s.h.hookHandlers().some(([name]) => name === "agent.permission.before");
    assert.equal(asked, here, `${what}: the hook of a question`);
  }
});

test("Q19: in the whole plugin what waits for an open entry doesn't start, whatever its chat does, and a paused queue starts nothing", async (t) => {
  const behind = await plugin(t, {
    made: [add("a"), add("b"), "start", { do: "works", agentId: CHAT }],
    first: ({ h, chat }) => h.agents.set(CHAT, { ...chat, timeline: [prompt(taskText("Build a.")), ended("Merged.")] }),
  });
  await until(() => behind.state() === "yourTurn rests", "its chat is done");
  for (let i = 0; i < 5; i++) await behind.look("chat");
  assert.deepEqual(
    behind.queue().entries.map((e) => e.state),
    ["yourTurn", "waiting"],
  );
  assert.deepEqual(made(behind), []);

  const paused = await plugin(t, { made: [add("a"), { do: "pause", paused: true }] });
  await until(() => paused.reads() > 0, "it looks");
  for (let i = 0; i < 5; i++) await paused.look("projects");
  assert.deepEqual([made(paused), readFileSync(paused.file, "utf8")], [[], paused.seeded]);
});

test("Q20: in the whole plugin a start that was cut off makes no second chat and sends no second task, and neither a push nor a log line holds a title or a text", async (t) => {
  const secret: Step = { do: "add", title: "Secret title", text: "Secret text.", waits: "none" };
  const cut = [secret, "start", { ...secret, title: "Secret two" }] as const;
  const silent = ({ h, logs }: On) =>
    assert.ok(!/secret/i.test(JSON.stringify([h.notifications, logs])), "no title and no text");

  const none = await plugin(t, { made: cut });
  await until(() => none.h.notifications.length > 0, "its owner is told");
  for (let i = 0; i < 5; i++) await none.look("chat");
  assert.deepEqual(
    none.queue().entries.map((e) => ("outcome" in e ? e.outcome : e.state)),
    ["unclear", "waiting"],
  );
  assert.deepEqual([made(none), none.h.notifications.length], [[], 1]);
  assert.match(JSON.stringify(none.h.notifications), /Alpha: the queue has stopped at entry 1/);
  silent(none);

  const there = await plugin(t, {
    made: cut,
    first: ({ h, chat }) =>
      h.agents.set(CHAT, { ...chat, running: true, timeline: [prompt(taskText("Secret text."))] }),
  });
  await until(() => there.queue().entries.every((e) => e.state === "working"), "the first one works, so the next");
  assert.deepEqual(made(there), ["agents.create", "agent.send"], "the second entry's alone");
  assert.equal(there.h.agents.size, 2);
  silent(there);
});

test("C17: a chat of the queue opens with the account that was found to have room for it", async (t) => {
  // Account a has room, but not for the queue's model.
  const on = await plugin(t, {
    claude: { accounts: ["a", "b"], autoSwitch: true },
    first: ({ world }) => (world.refuses = (url, model) => url.includes("/a/") && model === ON.model),
  });
  await until(() => on.state() === "working", "the entry started");
  const [chat] = on.h.agents.values();
  assert.equal(chat?.env?.CLAUDE_GATEWAY_ACCOUNT, "b");
});

/** The entry's state once a look asked for by the tab has ended; no time passes for it. */
async function lookedAt(on: On) {
  await on.h.rpc(queueRpc.name, { look: true, again: false });
  const ended = async () => !(await on.h.rpc(queueRpc.name, { look: false, again: false })).looking;
  await until(ended, "the look ends");
  return on.state();
}

test("Q18: in the whole plugin a chat that waits for a Claude account needs its owner once automatic switching is off, and waits again once it is on", async (t) => {
  let full = false;
  const on = await plugin(t, {
    claude: { accounts: ["a", "b"], autoSwitch: true },
    first: ({ world }) => (world.refuses = (url) => full || url.includes("/b/")),
  });
  await until(() => on.state() === "working", "the entry started");
  const looked = () => lookedAt(on);
  const [chat] = on.h.agents.values();
  assert.ok(chat !== undefined);
  full = true;
  Object.assign(chat, { running: false, lastError: "usage limit reached" });
  await on.h.runHook("agent.turn.after", {
    outcome: { kind: "failed" },
    agent: { id: chat.id, provider: "claude", background: false },
  });
  assert.equal(await looked(), "working", "it goes on by itself");
  on.h.setClaudeSettings({ autoSwitch: false });
  await until(async () => (await looked()) === "needsYou failed", "nothing has it go on: its owner can close it");
  on.h.setClaudeSettings({ autoSwitch: true });
  await until(async () => (await looked()) === "working", "it goes on by itself again");
});

test("Q18: in the whole plugin a chat that waits for a Claude account needs its owner once the gateway or every account is gone, and its entry can be closed", async (t) => {
  const cases: [string, Partial<ClaudeSettings>][] = [
    ["the gateway", { gatewayUrl: "" }],
    ["every account", { accounts: [], activeAccount: "" }],
  ];
  for (const [what, gone] of cases) {
    let full = false;
    const on = await plugin(t, {
      claude: { accounts: ["a", "b"], autoSwitch: true },
      first: ({ world }) => (world.refuses = () => full),
    });
    await until(() => on.state() === "working", "the entry started");
    const [chat] = on.h.agents.values();
    assert.ok(chat !== undefined);
    full = true;
    Object.assign(chat, { running: false, lastError: "usage limit reached" });
    await on.h.runHook("agent.turn.after", {
      outcome: { kind: "failed" },
      agent: { id: chat.id, provider: "claude", background: false },
    });
    assert.equal(await lookedAt(on), "working", "it goes on by itself");
    on.h.setClaudeSettings(gone);
    await until(async () => (await lookedAt(on)) === "needsYou failed", `without ${what} nothing has it go on`);
    const { revision, entries } = on.queue();
    const step = { do: "close", number: entries[0]!.number, how: "done" };
    assert.deepEqual(await on.h.rpc(queueChangeRpc.name, { revision, step }), { is: "done" }, what);
  }
});
