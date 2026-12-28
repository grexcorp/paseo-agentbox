// The queue inside the whole plugin (server/plugin.ts): with box mode, a client of the plugin's own and the queue turned
// on an entry of the file starts and is watched, and a turn that ends, a question and an archived chat are looked at a
// moment after Paseo tells of them. Without room in one of the questions, asked of the plugin's real parts, nothing
// starts, nor by a queue whose entry waits, stands open or was cut off. Without box mode, the client or the setting users
// notice nothing of it. The planner itself: test/queue-planner.test.ts.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { BOX_HOMES_VAR, DATA_ROOTS_VAR } from "../server/host-profile";
import { EMPTY, parseQueue, queueText, type Entry, type Queue } from "../server/queue/format";
import { containerName } from "../server/podman-boxes";
import { BEAT_MS, REST_MS, SOON_MS } from "../server/queue/planner";
import { applyStart, applyStep, type Step } from "../server/queue/rules";
import { taskText } from "../server/queue/start";
import { OWN_CLIENT_AFTER_MS } from "../server/stop";
import { GB } from "../shared/box-memory";
import { queueSettingsDefinition, queueSettingsSchema, type QueueSettings } from "../shared/queue-settings";
import { cgroupOf, putCgroup } from "./box-cgroups";
import { ended, prompt, workspace, type FakeAgent } from "./fake-host";
import { boundChecked, builtInEnv, createHarness, netGuardFixture, until } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { add, next, ORDER, ROOM } from "./queue-fixtures";
import { tempDir } from "./temp-dir";

const ON: Partial<QueueSettings> = {
  on: true,
  projectId: "prj-a",
  model: "claude-opus-5",
  mode: "acceptEdits",
  memoryGb: 1,
};

/** The chat of the entry `Made` started, and what it was asked with. */
const CHAT = "00000000-0000-4000-8000-000000000001";
const IDS = { agentId: CHAT, key: "00000000-0000-4000-8000-000000001001" };
type Made = Step | "start";

/** What the world outside the plugin says, changed by a test while the plugin runs. */
interface World {
  memory: { free: number; all: number };
  /** How much of the Claude account's limits is used, `none` for an answer without a number of them. */
  used: string | null;
}

interface Options {
  settings?: Partial<QueueSettings>;
  boxMode?: boolean;
  own?: boolean;
  /** How the queue in the file came to be: `start` reserves the first entry's start. */
  made?: readonly Made[];
  /** Before the plugin starts. */
  first?: (on: Outside) => void;
}
type Outside = {
  h: ReturnType<typeof createHarness>;
  world: World;
  /** Where the box's memory is, and Podman's list of the boxes. */
  run: string;
  guard: ReturnType<typeof netGuardFixture>;
  /** The chat of the first entry at Paseo, once it is put there. */
  chat: FakeAgent;
};

/** The plugin with a queue in its file, on a daemon that is in box mode or not and gives a client or not. */
async function plugin(t: TestContext, options: Options = {}) {
  const { settings = ON, boxMode = true, own = true, made: how = [add("a")], first = () => {} } = options;
  const root = realpathSync(tempDir("av-queue-"));
  const project = join(root, "projects", "a");
  for (const dir of [project, join(root, "homes")]) mkdirSync(dir, { recursive: true });
  const h = createHarness(
    { projectId: "" },
    {
      gatewayUrl: "https://gateway.example.com/{account}",
      probe: false,
      accounts: [{ name: "a", label: "", tokenCreated: "", autoSelect: true }],
      activeAccount: "a",
    },
  );
  h.projects.set("prj-a", { projectId: "prj-a", name: "Alpha", rootPath: project });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: project }));
  h.setQueueSettings(queueSettingsSchema.parse(settings));
  if (own) h.giveOwnClient();
  /** How often the plugin has read the queue's settings. */
  let reads = 0;
  const register = h.server.registerSettings.bind(h.server);
  h.server.registerSettings = ((definition: { id: string }) => {
    const handle = register(definition as Parameters<typeof register>[0]);
    if (definition.id !== queueSettingsDefinition.id) return handle;
    return { ...handle, read: () => handle.read().finally(() => reads++) };
  }) as typeof h.server.registerSettings;

  const data = join(h.dir, "data");
  const file = join(data, "queue", "queue.json");
  const { clock, advance } = manualClock();
  const at = clock.wall().getTime();
  // Long enough ago that the queue rests no more after a start.
  const before = at - 2 * REST_MS;
  const filled = how.reduce<Queue>((queue, step) => {
    const order = { ...ORDER, projectId: "prj-a", folder: project };
    const done =
      step === "start"
        ? applyStart(queue, false, ROOM, { ...next(1), order }, IDS, before)
        : applyStep(queue, step, before);
    assert.ok(done.ok, JSON.stringify(step));
    return done.queue;
  }, EMPTY);
  mkdirSync(join(data, "queue"), { recursive: true, mode: 0o700 });
  writeFileSync(file, queueText({ ...filled, revision: 1 }), { mode: 0o600 });
  const seeded = readFileSync(file, "utf8");
  const logs: string[] = [];
  const env = builtInEnv();
  const run = env.XDG_RUNTIME_DIR!;
  const world: World = { memory: { free: 9 * GB, all: 20 * GB }, used: "0.1" };
  const guard = netGuardFixture(true);
  const chat: FakeAgent = {
    id: CHAT,
    workspaceId: "ws-a",
    cwd: project,
    provider: "claude",
    title: null,
    labels: {},
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [],
  };
  first({ h, world, run, guard, chat });
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: {
      ...env,
      ...(boxMode ? { [DATA_ROOTS_VAR]: `${join(root, "projects")}\n`, [BOX_HOMES_VAR]: join(root, "homes") } : {}),
    },
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000_000,
    dataDir: data,
    time: clock,
    hostMemory: () => world.memory,
    boxCgroups: join(run, "cgroup"),
    netGuardPaths: guard,
    claudeProbe: async () => {
      const reset = String(Math.round(clock.wall().getTime() / 1000) + 7_200);
      const { used } = world;
      return {
        status: 200,
        headers: {
          "anthropic-ratelimit-unified-status": "allowed",
          ...(used !== null && {
            "anthropic-ratelimit-unified-5h-utilization": used,
            "anthropic-ratelimit-unified-5h-reset": reset,
            "anthropic-ratelimit-unified-7d-utilization": used,
            "anthropic-ratelimit-unified-7d-reset": reset,
          }),
        },
      };
    },
  });
  t.after(() => stopOnManualClock(stop, advance));
  // The setup closes all starts until the box image is there.
  if (boxMode) await until(() => logs.includes("box image: build: done"), "the box image is built");
  advance(OWN_CLIENT_AFTER_MS);
  const entry = (): Entry | undefined => parseQueue(readFileSync(file, "utf8"))?.entries[0];
  const state = () => {
    const now = entry();
    return now && "why" in now ? `${now.state} ${now.why}` : now?.state;
  };
  const queue = (): Queue => parseQueue(readFileSync(file, "utf8"))!;
  const callsOf = (op: string) => h.calls.filter((call) => call.op === op).length;
  /**
   * The next beat comes, and its look, up to its last question: `room` for one that asks for a start's room and then for
   * the settings once more, `chat` for one that asks for chats alone, `projects` for one with nothing to ask of them.
   * Waited for before more time passes, as what a look asks of the host takes real time.
   */
  const look = async (last: "room" | "chat" | "projects"): Promise<void> => {
    const asked = () => (last === "room" ? reads / 2 : callsOf(last === "chat" ? "agent.refresh" : "projects.list"));
    const before = asked();
    advance(BEAT_MS);
    await until(() => asked() >= before + 1, "the next look");
  };
  return { h, file, data, seeded, logs, advance, entry, state, queue, look, reads: () => reads };
}
type On = Awaited<ReturnType<typeof plugin>>;

/** Podman's word for the box of the project: running, with `free` bytes left of its 6 GB, or without its numbers (null). */
function boxHas({ run }: Pick<Outside, "run">, free: number | null): void {
  const name = containerName("a");
  const box = { Names: [name], Labels: { "paseo-agentbox.box": "a" }, State: "running", ImageID: "x", Id: "0123abc" };
  writeFileSync(join(run, "podman-ps.json"), JSON.stringify([box]));
  writeFileSync(join(run, "podman-cgroups"), free === null ? "" : `${name} ${cgroupOf(name)}\n`);
  putCgroup(join(run, "cgroup"), name, { own: 6 * GB - (free ?? 0), limit: 6 * GB });
}

/** What Paseo was asked for that makes a chat or gives it a task. */
const made = ({ h }: On): string[] =>
  h.calls.map(({ op }) => op).filter((op) => op === "agents.create" || op === "agent.send");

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
  const { h, advance, entry, state, logs } = await plugin(t);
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

test("Q19: turned off, outside box mode or without a client of its own the whole plugin leaves the queue's file, Paseo and its questions alone", async (t) => {
  for (const [what, options, reads, here] of [
    ["off", { settings: { ...ON, on: false } }, 1, true],
    ["outside box mode", { boxMode: false }, 0, false],
    ["without a client of its own", { own: false }, 0, false],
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
