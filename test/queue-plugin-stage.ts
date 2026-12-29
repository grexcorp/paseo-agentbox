// The stage of the tests that run the queue inside the whole plugin (server/plugin.ts): a daemon in box mode or not, a
// project with a box, a Claude account, and a queue and settings in their files.
import { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { BOX_HOMES_VAR, DATA_ROOTS_VAR } from "../server/host-profile";
import { EMPTY, parseQueue, queueText, type Entry, type Queue } from "../server/queue/format";
import { containerName } from "../server/podman-boxes";
import { BEAT_MS, REST_MS } from "../server/queue/planner";
import { applyStart, applyStep, type Step } from "../server/queue/rules";
import { QueueSettingsStore } from "../server/queue/settings";
import { OWN_CLIENT_AFTER_MS } from "../server/stop";
import { GB } from "../shared/box-memory";
import { queueSettingsSchema, type QueueSettings } from "../shared/queue-settings";
import { cgroupOf, putCgroup } from "./box-cgroups";
import { workspace, type FakeAgent } from "./fake-host";
import { boundChecked, builtInEnv, createHarness, netGuardFixture, until } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { add, next, ORDER, ROOM } from "./queue-fixtures";
import { tempDir } from "./temp-dir";

export const ON: Partial<QueueSettings> = {
  on: true,
  projectId: "prj-a",
  model: "claude-opus-5",
  mode: "acceptEdits",
  memoryGb: 1,
};

/** The chat of the entry `Made` started, and what it was asked with. */
export const CHAT = "00000000-0000-4000-8000-000000000001";
export const IDS = { agentId: CHAT, key: "00000000-0000-4000-8000-000000001001" };
type Made = Step | "start";

/** What the world outside the plugin says, changed by a test while the plugin runs. */
interface World {
  memory: { free: number; all: number };
  /** How much of the Claude account's limits is used, `none` for an answer without a number of them. */
  used: string | null;
  /** Whether the account at `url` is at its limit for a check with `model`. */
  refuses: (url: string, model: string | undefined) => boolean;
}

export interface Options {
  settings?: Partial<QueueSettings>;
  boxMode?: boolean;
  /** The Claude accounts, the first one in use, and whether agents are switched between them. */
  claude?: { accounts: readonly string[]; autoSwitch: boolean };
  /** How the queue in the file came to be: `start` reserves the first entry's start. */
  made?: readonly Made[];
  /** Before the plugin starts. */
  first?: (on: Outside) => void;
}
export type Outside = {
  h: ReturnType<typeof createHarness>;
  world: World;
  /** Where the box's memory is, and Podman's list of the boxes. */
  run: string;
  guard: ReturnType<typeof netGuardFixture>;
  /** The chat of the first entry at Paseo, once it is put there. */
  chat: FakeAgent;
};

/** The plugin with a queue in its file, on a daemon that is in box mode or not. */
export async function plugin(t: TestContext, options: Options = {}) {
  const { settings = ON, boxMode = true, made: how = [add("a")], first = () => {} } = options;
  const { accounts, autoSwitch } = options.claude ?? { accounts: ["a"], autoSwitch: false };
  const root = realpathSync(tempDir("av-queue-"));
  const project = join(root, "projects", "a");
  for (const dir of [project, join(root, "homes")]) mkdirSync(dir, { recursive: true });
  const h = createHarness(
    { projectId: "" },
    {
      gatewayUrl: "https://gateway.example.com/{account}",
      probe: false,
      accounts: accounts.map((name) => ({ name, label: "", tokenCreated: "", autoSelect: true })),
      activeAccount: "a",
      autoSwitch,
    },
  );
  h.projects.set("prj-a", { projectId: "prj-a", name: "Alpha", rootPath: project });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: project }));
  /** How often the plugin has read the queue's settings. */
  let reads = 0;
  const read = QueueSettingsStore.prototype.read;
  t.mock.method(QueueSettingsStore.prototype, "read", function (this: QueueSettingsStore) {
    return read.call(this).finally(() => reads++);
  });

  const data = join(h.dir, "data");
  const file = join(data, "queue", "queue.json");
  const { clock, advance, dueIn } = manualClock();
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
  writeFileSync(join(data, "queue", "settings.json"), JSON.stringify(queueSettingsSchema.parse(settings)), {
    mode: 0o600,
  });
  const seeded = readFileSync(file, "utf8");
  const logs: string[] = [];
  const env = builtInEnv();
  const run = env.XDG_RUNTIME_DIR!;
  const world: World = { memory: { free: 9 * GB, all: 20 * GB }, used: "0.1", refuses: () => false };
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
    claudeProbe: async (url, _signal, model) => {
      const reset = String(Math.round(clock.wall().getTime() / 1000) + 7_200);
      const full = world.refuses(url, model);
      const used = full ? "1" : world.used;
      return {
        status: full ? 429 : 200,
        headers: {
          "anthropic-ratelimit-unified-status": full ? "rejected" : "allowed",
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
  return { h, world, file, data, seeded, logs, advance, dueIn, entry, state, queue, look, reads: () => reads };
}
export type On = Awaited<ReturnType<typeof plugin>>;

/** Podman's word for the box of the project: running, with `free` bytes left of its 6 GB, or without its numbers (null). */
export function boxHas({ run }: Pick<Outside, "run">, free: number | null): void {
  const name = containerName("a");
  const box = { Names: [name], Labels: { "paseo-agentbox.box": "a" }, State: "running", ImageID: "x", Id: "0123abc" };
  writeFileSync(join(run, "podman-ps.json"), JSON.stringify([box]));
  writeFileSync(join(run, "podman-cgroups"), free === null ? "" : `${name} ${cgroupOf(name)}\n`);
  putCgroup(join(run, "cgroup"), name, { own: 6 * GB - (free ?? 0), limit: 6 * GB });
}

/** What Paseo was asked for that makes a chat or gives it a task. */
export const made = ({ h }: On): string[] =>
  h.calls.map(({ op }) => op).filter((op) => op === "agents.create" || op === "agent.send");
