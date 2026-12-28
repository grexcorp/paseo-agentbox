// The calls of the Queue tab inside the whole plugin (server/queue/calls.ts): each change passes the five checks, each of
// which is lacking here once and alone, and what may only be read says no more than it has to. The rules of a change
// themselves: test/queue-rules.test.ts.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { holderOf } from "../server/lock-reader.mjs";
import { refusedCaller } from "../server/queue/calls";
import { MAX_ENTRIES, TEXT_MAX, TITLE_MAX } from "../server/queue/format";
import { QueueSettingsStore } from "../server/queue/settings";
import { QueueStore } from "../server/queue/store";
import { SetupChecklist } from "../server/setup-checklist";
import {
  queueChangeRpc,
  queueRpc,
  queueSettingSchema,
  queueSettingsRpc,
  queueStepSchema,
  queueTextRpc,
  QUEUE_RIGHT,
  TASK_SHOWN,
  type QueueAnswer,
  type QueueRead,
  type QueueSetting,
  type QueueStep,
} from "../shared/queue-rpc";
import { APP_CALLER } from "./fake-host";
import { until } from "./harness";
import { add } from "./queue-fixtures";
import { ON, plugin, type Options } from "./queue-plugin-stage";

type Caller = { account?: unknown; origin?: unknown };
const { account, origin } = APP_CALLER;

async function stage(t: TestContext, options: Options = {}) {
  const on = await plugin(t, { settings: { ...ON, on: false }, made: [add("a"), add("b")], ...options });
  const { h } = on;
  const read = async (asked: Partial<{ look: boolean; again: boolean }> = {}): Promise<QueueRead> =>
    queueRpc.output.parse(await h.rpc(queueRpc.name, { look: false, again: false, ...asked }));
  return {
    ...on,
    read,
    as: (caller: Caller) => h.callsComeFrom(caller),
    /** Both files as they are, to see that nothing changed. */
    files: () => ["queue.json", "settings.json"].map((name) => readFileSync(join(on.data, "queue", name), "utf8")),
    change: async (step: QueueStep, revision?: number): Promise<QueueAnswer> =>
      queueChangeRpc.output.parse(
        await h.rpc(
          queueChangeRpc.name,
          queueChangeRpc.input.parse({ revision: revision ?? on.queue().revision, step }),
        ),
      ),
    set: async (change: QueueSetting, revision?: string): Promise<QueueAnswer> => {
      const settings = revision === undefined ? (await read()).settings : null;
      const seen = revision ?? (settings !== null && settings.is !== "unread" ? settings.revision : "none");
      return queueSettingsRpc.output.parse(
        await h.rpc(queueSettingsRpc.name, queueSettingsRpc.input.parse({ revision: seen, change })),
      );
    },
  };
}
type Stage = Awaited<ReturnType<typeof stage>>;

/** One of each change, all on a queue of two waiting entries. Those the entries' state refuses are told so last. */
const STEPS: { [D in QueueStep["do"]]: Extract<QueueStep, { do: D }> } = {
  add: { do: "add", title: "c", text: "Build c.", waits: "above" },
  edit: { do: "edit", number: 1, title: "other" },
  move: { do: "move", number: 2, before: 1 },
  remove: { do: "remove", number: 1 },
  pause: { do: "pause", paused: true },
  close: { do: "close", number: 1, how: "merged" },
  skip: { do: "skip", number: 1, others: "stay" },
  tryAgain: { do: "tryAgain", number: 1 },
  goOn: { do: "goOn", number: 1 },
  saveAgain: { do: "saveAgain" },
};
const SETTINGS: { [D in QueueSetting["do"]]: Extract<QueueSetting, { do: D }> } = {
  project: { do: "project", projectId: "prj-a" },
  model: { do: "model", model: "claude-sonnet-5" },
  mode: { do: "mode", mode: "bypassPermissions" },
  chats: { do: "chats", chats: 5 },
  memoryGb: { do: "memoryGb", memoryGb: 2 },
  on: { do: "on", on: true },
  defaults: { do: "defaults" },
};

/** Every change there is gets `answer`, or with `one` one of each call, and neither file changes. */
async function allGet(s: Stage, answer: QueueAnswer, what: string, one = false): Promise<void> {
  const before = s.files();
  for (const step of one ? [STEPS.add] : Object.values(STEPS))
    assert.deepEqual(await s.change(step), answer, `${what}: ${step.do}`);
  for (const change of one ? [SETTINGS.on] : Object.values(SETTINGS))
    assert.deepEqual(await s.set(change, "none"), answer, `${what}: ${change.do}`);
  assert.deepEqual(s.files(), before, what);
}

test("Q24: with all five checks passed each change goes through, or is refused for what the queue itself says", async (t) => {
  assert.deepEqual(Object.keys(STEPS).sort(), queueStepSchema.options.map((o) => o.shape.do.value).sort());
  assert.deepEqual(Object.keys(SETTINGS).sort(), queueSettingSchema.options.map((o) => o.shape.do.value).sort());
  const s = await stage(t);
  const done = { is: "done" };
  const wrongState = { is: "refused", why: "wrongState" };
  assert.deepEqual(await s.change(STEPS.edit), done);
  assert.equal(s.queue().entries[0]!.title, "other");
  for (const name of ["close", "skip", "tryAgain", "goOn"] as const)
    assert.deepEqual(await s.change(STEPS[name]), wrongState, name);
  for (const name of ["add", "move", "remove", "pause", "saveAgain"] as const)
    assert.deepEqual(await s.change(STEPS[name]), done, name);
  assert.deepEqual([s.queue().paused, s.queue().entries.map((e) => e.title)], [true, ["b", "c"]]);

  for (const name of ["project", "model", "mode", "chats", "memoryGb", "on"] as const)
    assert.deepEqual(await s.set(SETTINGS[name]), done, name);
  const { settings } = await s.read();
  assert.deepEqual(settings.is === "read" && settings.values, {
    on: true,
    projectId: "prj-a",
    model: "claude-sonnet-5",
    mode: "bypassPermissions",
    chats: 5,
    memoryGb: 2,
  });
  assert.deepEqual(await s.set(SETTINGS.defaults), done);
  assert.deepEqual((await s.read()).missing, ["project", "model", "mode"]);
});

test("Q24: without box mode no change goes through", async (t) => {
  const off = await stage(t, { boxMode: false });
  await allGet(off, { is: "refused", why: "boxMode" }, "box mode is off");
  // It is told first, and to every caller: there is no task in it.
  off.as({});
  await allGet(off, { is: "refused", why: "boxMode" }, "box mode is off, for a caller nobody names");
  const read = await off.read();
  assert.deepEqual([read.state, read.first[0], read.entries], ["notHere", "boxMode", null]);
});

test("Q24: while the setup closes starts, or doesn't say whether it does, no change goes through", async (t) => {
  const closed = await stage(t, { first: ({ guard }) => rmSync(guard.rules) });
  await allGet(closed, { is: "refused", why: "setup" }, "the network guard is missing");
  const silent = await stage(t);
  t.mock.method(SetupChecklist.prototype, "lines", () => Promise.reject(new Error("no answer")));
  await allGet(silent, { is: "refused", why: "setupUnknown" }, "the setup can't be read");
});

/** Callers that lack one thing alone against an owner's app, by what they are. */
const OTHERS: [string, Caller][] = [
  ["an agent in a box, or a chat, whose agent Paseo names", { account, origin: { ...origin, agentId: "agent-1" } }],
  ["a schedule", { account, origin: { ...origin, scheduleId: "schedule-1" } }],
  ["another plugin by its own client", { account: { ...account, id: "plugin:other", service: true }, origin }],
  ["a plugin's connection", { account, origin: { ...origin, transport: "plugin" } }],
  ["the hub", { account, origin: { ...origin, transport: "hub" } }],
  ["a way not known here", { account, origin: { ...origin, transport: "pigeon" } }],
  ["an account Paseo doesn't know", { account: { ...account, id: "system" }, origin }],
  ["a program's account", { account: { ...account, service: true }, origin }],
  ["no account", { origin }],
  ["no origin", { account }],
  ["an empty origin", { account, origin: {} }],
  ["an origin without a session", { account, origin: { transport: origin.transport } }],
  ["an origin without its way", { account, origin: { sessionId: origin.sessionId } }],
  ["an account in another form", { account: { ...account, service: undefined }, origin }],
];
const { permissions } = account;
const NO_RIGHT: Caller = { account: { ...account, permissions: permissions.filter((p) => p !== QUEUE_RIGHT) }, origin };

test("Q24: a call that is not from a person's app, or that Paseo doesn't say it is, changes nothing and reads nothing", async (t) => {
  const s = await stage(t);
  for (const [i, [what, caller]] of OTHERS.entries()) {
    s.as(caller);
    await allGet(s, { is: "refused", why: "caller" }, what, i > 0);
    await assert.rejects(s.read(), /can be read only in Paseo's app/, what);
    await assert.rejects(s.h.rpc(queueTextRpc.name, { number: 1 }), /can be read only in Paseo's app/, what);
  }
  // Paseo refuses who lacks the right before the plugin hears of the call; the plugin would refuse it too.
  const files = s.files();
  s.as(NO_RIGHT);
  const unheard = /not authorized for plugin RPC/;
  for (const step of Object.values(STEPS)) await assert.rejects(s.change(step, 1), unheard, step.do);
  for (const change of Object.values(SETTINGS)) await assert.rejects(s.set(change, "none"), unheard, change.do);
  await assert.rejects(s.read(), unheard);
  await assert.rejects(s.h.rpc(queueTextRpc.name, { number: 1 }), unheard);
  assert.deepEqual(s.files(), files);
  assert.equal(refusedCaller(NO_RIGHT as Parameters<typeof refusedCaller>[0]), "right");
  // The ways a person's app comes by.
  for (const transport of ["direct", "local_ipc", "relay"])
    assert.equal(refusedCaller({ account, origin: { ...origin, transport } }), null, transport);
  // Each contract names the right for Paseo.
  for (const contract of [queueRpc, queueTextRpc, queueChangeRpc, queueSettingsRpc])
    assert.deepEqual((contract as { permissions?: unknown }).permissions, [QUEUE_RIGHT], contract.name);
});

test("Q24: a change decided on an older queue, or on older settings, is refused and changes nothing", async (t) => {
  const s = await stage(t);
  const { revision } = s.queue();
  const { settings } = await s.read();
  assert.ok(settings.is === "read");
  // Another window was first.
  assert.deepEqual(await s.change(STEPS.pause), { is: "done" });
  assert.deepEqual(await s.set(SETTINGS.chats), { is: "done" });
  const before = s.files();
  const stale = { is: "refused", why: "stale" };
  for (const step of Object.values(STEPS)) assert.deepEqual(await s.change(step, revision), stale, step.do);
  for (const change of Object.values(SETTINGS))
    assert.deepEqual(await s.set(change, settings.revision), stale, change.do);
  assert.deepEqual(s.files(), before);
});

test("Q17: while another process has the queue, or nobody can say which one, no change goes through, of its settings neither, also when they are not valid", async (t) => {
  for (const is of ["elsewhere", "unreadable"] as const)
    for (const valid of [true, false]) {
      const s = await stage(t, {
        first: ({ h }) => {
          const data = join(h.dir, "data");
          const holder = join(data, "queue-holders", "00000000-0000-4000-8000-0000000000aa");
          mkdirSync(dirname(holder), { mode: 0o700 });
          writeFileSync(holder, holderOf(process.pid)!, { mode: 0o600 });
          // Open to others, it says nothing.
          if (is === "unreadable") chmodSync(holder, 0o644);
          if (!valid) writeFileSync(join(data, "queue", "settings.json"), '{"on":"yes"}', { mode: 0o600 });
        },
      });
      const before = s.files();
      assert.deepEqual(await s.change(STEPS.add), { is });
      for (const change of Object.values(SETTINGS))
        assert.deepEqual(await s.set(change), { is }, `${change.do}, valid: ${valid}`);
      assert.deepEqual(s.files(), before);
    }
});

test("Q17: once it can be said who has the queue its settings can be changed again, without a press on Read Again", async (t) => {
  let holder = "";
  const s = await stage(t, {
    first: ({ h }) => {
      holder = join(h.dir, "data", "queue-holders", "00000000-0000-4000-8000-0000000000aa");
      mkdirSync(dirname(holder), { mode: 0o700 });
      writeFileSync(holder, holderOf(process.pid)!, { mode: 0o600 });
      chmodSync(holder, 0o644);
    },
  });
  assert.deepEqual(await s.set(SETTINGS.chats), { is: "unreadable" });
  rmSync(holder);
  assert.deepEqual(await s.set(SETTINGS.chats), { is: "done" });
  assert.deepEqual(await s.change(STEPS.add), { is: "done" });
});

test("Q17: the process that has the queue changes its settings also while the queue itself can't be read", async (t) => {
  const s = await stage(t, { first: ({ h }) => chmodSync(join(h.dir, "data", "queue", "queue.json"), 0o644) });
  assert.equal((await s.read()).cause?.why, "unreadable");
  assert.deepEqual(await s.change(STEPS.add), { is: "unreadable" });
  assert.deepEqual(await s.set(SETTINGS.chats), { is: "done" });
});

test("Q24: a title or a task that is empty or too long, and one entry too many, are refused in the answer", async (t) => {
  const s = await stage(t);
  const add_ = (title: string, text: string) => s.change({ do: "add", title, text, waits: "none" });
  const before = s.files();
  for (const title of ["", "  ", "x".repeat(TITLE_MAX + 1)])
    assert.deepEqual(await add_(title, "Build."), { is: "refused", why: "badTitle" });
  for (const text of ["", "\n", "x".repeat(TEXT_MAX + 1)]) {
    assert.deepEqual(await add_("c", text), { is: "refused", why: "badText" });
    assert.deepEqual(await s.change({ do: "edit", number: 1, text }), { is: "refused", why: "badText" });
  }
  assert.deepEqual(s.files(), before);
  assert.deepEqual(await add_("x".repeat(TITLE_MAX), "y".repeat(TEXT_MAX)), { is: "done" });
  const many = Array.from({ length: MAX_ENTRIES }, (_, i) => add(`e${i}`));
  const full = await stage(t, { made: many });
  assert.deepEqual(await full.change(STEPS.add), { is: "refused", why: "full" });
});

test("Q25: settings changed while they are read for the tab are read once more, never told as ones that can't be read", async (t) => {
  const s = await stage(t);
  const read = QueueSettingsStore.prototype.read;
  /** Holds the next read that finds so many `chats` back, until `go`. */
  let hold: { chats: number; go: Promise<void>; has: () => void } | null = null;
  t.mock.method(QueueSettingsStore.prototype, "read", async function (this: QueueSettingsStore) {
    const got = await read.call(this);
    const held = hold;
    if (held === null || got.status !== "ready" || got.values.chats !== held.chats) return got;
    hold = null;
    held.has();
    await held.go;
    return got;
  });
  const holdNext = (chats: number) => {
    let go = (): void => {};
    const gone = new Promise<void>((resolve) => (go = resolve));
    const has = new Promise<void>((resolve) => (hold = { chats, go: gone, has: resolve }));
    return { has, go: () => go() };
  };
  const told = ({ settings }: QueueRead) => (settings.is === "read" ? settings.values.chats : settings.is);

  const first = holdNext(3);
  const status = s.read();
  await first.has;
  assert.deepEqual(await s.set({ do: "chats", chats: 5 }), { is: "done" });
  first.go();
  assert.equal(told(await status), 5);

  // The planner's own read, held over a change, ends right after the one for the tab: it is no newer.
  const own = holdNext(4);
  assert.deepEqual(await s.set({ do: "chats", chats: 4 }), { is: "done" });
  await own.has;
  assert.deepEqual(await s.set({ do: "chats", chats: 2 }), { is: "done" });
  const queueRead = QueueStore.prototype.read;
  const { mock } = t.mock.method(QueueStore.prototype, "read", async function (this: QueueStore) {
    own.go();
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    return queueRead.call(this);
  });
  assert.equal(told(await s.read()), 2);
  mock.restore();
});

test("Q25: the queue takes only a project Paseo has, and is turned on only with a project, a model, a mode and a gateway", async (t) => {
  const s = await stage(t, { settings: {} });
  const no = (why: string) => ({ is: "refused", why });
  assert.deepEqual(await s.set({ do: "project", projectId: "prj-gone" }), no("project"));
  s.h.fail["projects.list"] = true;
  assert.deepEqual(await s.set(SETTINGS.project), no("projectUnknown"));
  s.h.fail["projects.list"] = false;
  for (const name of ["project", "model", "mode"] as const) {
    assert.deepEqual(await s.set(SETTINGS.on), no("choices"), `without a ${name}`);
    assert.deepEqual(await s.set(SETTINGS[name]), { is: "done" });
  }
  s.h.setClaudeSettings({ gatewayUrl: "" });
  await until(async () => (await s.read()).first.includes("gateway"), "the gateway is gone");
  assert.deepEqual(await s.set(SETTINGS.on), no("gateway"));
  s.h.setClaudeSettings({ gatewayUrl: "https://gateway.example.com/{account}" });
  await until(async () => !(await s.read()).first.includes("gateway"), "the gateway is set");
  s.h.workspaces.delete("ws-a");
  s.h.projects.delete("prj-a");
  assert.deepEqual(await s.set(SETTINGS.on), no("project"));
  s.h.projects.set("prj-a", { projectId: "prj-a", name: "Alpha", rootPath: "/srv/project-a" });
  assert.deepEqual(await s.set({ do: "on", on: true, model: "claude-haiku-5" }), { is: "done" });
  const { settings } = await s.read();
  const { model } = settings.is === "read" ? settings.values : assert.fail("the settings are read");
  assert.equal(model, "claude-sonnet-5", "a model shown as Paseo's default never takes the place of a saved one");
  // Turning it off never needs them.
  assert.deepEqual(await s.set({ do: "on", on: false }), { is: "done" });
});

test("Q25: the list carries the start of a long task alone, and the whole one is read by its number", async (t) => {
  const s = await stage(t);
  const text = "word ".repeat(1_000).trim();
  assert.deepEqual(await s.change({ do: "add", title: "long", text, waits: "none" }), { is: "done" });
  const entry = (await s.read()).entries!.find((e) => e.title === "long")!;
  assert.ok(entry.text.endsWith("…") && entry.text.length <= TASK_SHOWN + 1);
  assert.deepEqual(await s.h.rpc(queueTextRpc.name, { number: entry.number }), { text });
  assert.deepEqual(await s.h.rpc(queueTextRpc.name, { number: 99 }), { text: null });
});

test("Q25: a look for the tab measures in the background, with the queue off and nothing chosen too, and what it lacks is told without one", async (t) => {
  const s = await stage(t, { settings: {} });
  assert.equal((await s.read()).setup, "notAsked");
  assert.equal((await s.read({ look: true })).looking, true, "it answers at once");
  await until(async () => !(await s.read()).looking, "the look ends");
  assert.equal((await s.read()).setup, "room");
  assert.deepEqual(await s.set(SETTINGS.project), { is: "done" });
  assert.deepEqual(await s.set(SETTINGS.model), { is: "done" });
  assert.deepEqual(await s.set(SETTINGS.mode), { is: "done" });
  await s.read({ look: true });
  await until(async () => !(await s.read()).looking, "the look ends");
  const status = await s.read();
  assert.deepEqual([status.hostMemory.is, status.project?.name], ["known", "Alpha"]);

  const none = await stage(t, { boxMode: false });
  const lacks = await none.read({ look: true, again: true });
  assert.deepEqual([lacks.state, lacks.first[0], lacks.entries, lacks.looking], ["notHere", "boxMode", null, false]);
});

test("Q24: neither a title nor a text of an entry gets into a log line, an error or an answer to a change", async (t) => {
  const s = await stage(t);
  const secret = "Lorem-ipsum-7261";
  const said: unknown[] = [];
  const step = { do: "add", title: secret, text: `${secret} text`, waits: "none" } as const;
  said.push(await s.change(step), await s.change(step, 0), await s.change({ ...step, title: secret.repeat(20) }));
  // One the plugin itself refuses: it hears of it, unlike of one Paseo refuses.
  s.as({ account, origin: { ...origin, agentId: "agent-1" } });
  said.push(await s.change(step, 0), await s.read().catch((error: unknown) => (error as Error).message));
  assert.ok(![...said.map((one) => JSON.stringify(one)), ...s.logs].some((line) => line.includes(secret)));
  assert.equal(s.queue().entries.at(-1)!.title, secret);
});
