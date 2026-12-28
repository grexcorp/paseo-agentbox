// The stage of the planner's tests (`server/queue/planner.ts`): the whole of it, with its store on a real folder, its
// start, its room and its watch, between the fake Paseo host and a world a test changes (memory, account, setup, the
// settings). Processes of the plugin come and go on what the ones before left; a test says what becomes of a call or a
// write (`fates`): answered, late, never, with an error, or cut off by the end of the process.
//
// Each process has a clock of its own that moves only when a test says so (`passes`) or while a call has no answer, to
// the time limit it waits for. The file's reads and writes are real and take real time, so their limits run on another
// clock, which moves only while a test lets a write hang: no limit is ever reached because the test's disk was slow.
import assert from "node:assert/strict";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { parseQueue, type Entry, type Queue } from "../server/queue/format";
import { QueuePlanner, type PlannerDeps } from "../server/queue/planner";
import { START_LIMITS, taskText } from "../server/queue/start";
import type { QueueStatus } from "../server/queue/status";
import { WRITE_LIMIT_MS, type Outcome } from "../server/queue/store";
import type { OwnerStep } from "../server/queue/rules";
import type { PaseoCalls } from "../server/stop";
import { GB } from "../shared/box-memory";
import { queueSettingsSchema, type QueueSettings } from "../shared/queue-settings";
import type { SetupLine } from "../shared/setup-checklist";
import { createHost, ended, prompt, type FakeAgent } from "./fake-host";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { disk, ORDER } from "./queue-fixtures";

/** As in `queue-start-stage.ts`: `slow` answers right before the time limit, `late` right after it, `lost` never. */
export const FATES = ["comes", "slow", "late", "lost", "breaks", "deaf", "cutBefore", "cutAfter"] as const;
export type Fate = (typeof FATES)[number];

/** How long the planner waits for each call at most. */
const LIMITS: Record<string, number> = {
  create: START_LIMITS.createMs,
  send: START_LIMITS.sendMs,
  setup: 15_000,
  settings: 15_000,
  projects: 15_000,
  account: 15_000,
  box: 15_000,
  notify: 15_000,
};
const CALL_MS = 10_000;

const never = <T>() => new Promise<T>(() => undefined);
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
/** The real time after which a step of a test is stuck: it waits for the queue's file alone. */
const STUCK_MS = 30_000;
const WALL = Date.parse("2026-01-01T00:00:00.000Z");

export const ON: Partial<QueueSettings> = {
  on: true,
  projectId: ORDER.projectId,
  model: ORDER.model,
  mode: ORDER.mode,
};

/** A line of the setup checklist that closes starts, for a reason the plugin knows or because Podman is late. */
export const closes = (late = false): SetupLine => ({
  check: "podman",
  light: "red",
  reason: late ? "podmanLate" : "podmanMissing",
  closes: true,
});

/** What a test changes of the world outside the plugin and Paseo. */
function newWorld() {
  return {
    setup: [] as SetupLine[],
    box: { is: "atRest" } as Awaited<ReturnType<PlannerDeps["boxes"]["memoryNow"]>>,
    account: { answer: "room", account: "a" } as Awaited<ReturnType<PlannerDeps["accounts"]["roomForStart"]>>,
    memory: { free: 9 * GB, all: 20 * GB },
    gateway: true as boolean | null,
    /** The chats the Claude accounts part sees to. */
    seesTo: new Map<string, "waits" | "decides">(),
  };
}

/** What the daemon of a process is like: in box mode. */
interface Daemon {
  boxMode?: boolean;
}

export function stage(settings: Partial<QueueSettings> = ON, daemon: Daemon = {}) {
  const host = createHost();
  host.projects.set(ORDER.projectId, { projectId: ORDER.projectId, name: "Alpha", rootPath: ORDER.folder });
  const on = disk();
  const fates: Fate[] = [];
  const world = newWorld();
  const logs: string[] = [];
  /** The pushes, by their titles. */
  const pushes: string[] = [];
  /** The chats asked for, with the wall clock, at the moment they are. */
  const creates: { id: string; at: number }[] = [];
  const doc = {
    values: queueSettingsSchema.parse(settings),
    status: "ready" as "ready" | "invalid",
    tellers: new Set<() => void>(),
    /** Until when a write of them is under way, as their store tells who closes it. */
    written: Promise.resolve(),
  };
  let wall = WALL;
  let jumped = 0;
  /** The calls of Paseo and the plugin's other parts, since a test emptied it. */
  const calls: string[] = [];
  let checked = (_id: string) => {};
  let told = (_title: string, _process: number) => {};
  /** How many processes there were so far. */
  let opened = 0;

  function open() {
    const { boxMode = true } = daemon;
    const main = manualClock();
    const file = manualClock();
    const began = wall;
    const nth = ++opened;
    let gone = false;
    let cut = () => {};
    /** The calls without an answer yet, by when their time is up. */
    const open_ = new Set<{ until: number }>();
    const now = () => began + jumped + main.clock.now();
    const wired = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
      if (gone) return never<T>();
      calls.push(name);
      const fate = fates.shift() ?? "comes";
      const limit = LIMITS[name] ?? CALL_MS;
      if (fate === "cutBefore") return (cut(), never<T>());
      const mine = { until: main.clock.now() + limit };
      const waits = (ms: number) => new Promise<void>((resolve) => void main.clock.timer(ms, resolve));
      open_.add(mine);
      if (fate === "deaf") return never<T>();
      const done = await work().then(
        (value) => () => value,
        (error: unknown) => () => {
          throw error;
        },
      );
      if (fate === "cutAfter") return (cut(), never<T>());
      if (fate === "lost" || gone) return never<T>();
      if (fate === "slow") await waits(Math.max(0, mine.until - 1 - main.clock.now()));
      if (fate === "late") await waits(Math.max(0, mine.until + 1 - main.clock.now()));
      open_.delete(mine);
      if (gone) return never<T>();
      if (fate === "breaks") throw new Error("Daemon client closed");
      return done();
    };
    const paseo = host.paseo as unknown as PaseoCalls;
    const calls_ = {
      agents: {
        create: (options: Parameters<PaseoCalls["agents"]["create"]>[0]) => {
          if (!gone) {
            creates.push({ id: options.agentId!, at: now() });
            checked(options.agentId!);
          }
          return wired("create", () => paseo.agents.create(options));
        },
        list: (...args: Parameters<PaseoCalls["agents"]["list"]>) => wired("list", () => paseo.agents.list(...args)),
        ref: (id: string) => {
          const agent = paseo.agents.ref(id);
          return {
            refresh: () => wired("refresh", () => agent.refresh()),
            send: (...args: Parameters<typeof agent.send>) =>
              wired("send", () => delivering(() => agent.send(...args))),
            archive: () => wired("archive", () => agent.archive()),
            timeline: {
              refetch: (...args: Parameters<typeof agent.timeline.refetch>) =>
                wired("history", () => agent.timeline.refetch(...args)),
            },
          };
        },
      },
      projects: { list: () => wired("projects", () => paseo.projects.list()) },
    } as unknown as PaseoCalls;
    const lifetime = new Lifetime({ clock: main.clock });
    const store = on.open(file.clock, now, () => gone);
    const planner = new QueuePlanner({
      boxMode,
      host: {
        whenOwnPaseo: (told) => told(calls_),
        notify: (input) =>
          wired("notify", async () => {
            pushes.push(input.title);
            told(input.title, nth);
            logs.push(JSON.stringify(input));
            return undefined;
          }),
      },
      lifetime,
      data: new DataFolder(on.dir, lifetime),
      settings: {
        read: () =>
          wired("settings", async () => {
            const revision = JSON.stringify(doc.values);
            if (doc.status === "invalid") return { status: "invalid", revision };
            return { status: "ready", values: structuredClone(doc.values), revision };
          }),
        subscribe: (told) => void doc.tellers.add(told),
        close: () => doc.written,
      },
      setup: () => wired("setup", async () => structuredClone(world.setup)),
      boxes: { memoryNow: () => wired("box", async () => world.box) },
      accounts: {
        roomForStart: () => wired("account", async () => world.account),
        chatToCome: () => undefined,
        seesTo: (id) => world.seesTo.get(id) ?? null,
        gatewaySet: () => world.gateway,
        label: (name) => `Account ${name}`,
      },
      log: (line) => logs.push(line),
      now,
      store,
      memory: () => world.memory,
    });
    const process = {
      planner,
      store,
      lifetime,
      now,
      pending: main.pending,
      get gone() {
        return gone;
      },
      /** The process ends here and now: nothing of it is heard again. */
      kill(): void {
        gone = true;
        wall = Math.max(wall, now() - jumped);
      },
      onCut: (fn: () => void) => (cut = fn),
      advance: main.advance,
      /** Moves on whatever nothing but time moves on: a write that hangs, or a call without an answer. */
      moveOn(): void {
        for (const call of open_) if (call.until <= main.clock.now()) open_.delete(call);
        if (on.hanging() > 0) file.advance(WRITE_LIMIT_MS);
        // Also while a write hangs, which may be one the store gave up on: it hangs on, and holds up no call.
        if (open_.size > 0 && main.pending() > 0) main.advance(Math.max(0, Math.min(...main.dueIn())));
      },
      nextDue: () => Math.min(Infinity, ...main.dueIn()),
    };
    on.cut = () => process.kill();
    process.onCut(() => process.kill());
    return process;
  }
  type Process = ReturnType<typeof open>;
  let running = open();

  /** `work`, after which each chat that was given a message begins its turn; Paseo opens one whose process has ended. */
  async function delivering<T>(work: () => Promise<T>): Promise<T> {
    const messages = ({ timeline }: FakeAgent) =>
      timeline === "unreadable" ? 0 : timeline.filter(({ item }) => item.type === "user_message").length;
    const before = new Map([...host.agents.values()].map((agent) => [agent, messages(agent)]));
    try {
      return await work();
    } finally {
      for (const [agent, count] of before)
        if (messages(agent) > count)
          Object.assign(agent, { running: true, lifecycle: undefined, lastError: undefined });
    }
  }

  /** Until nothing of `process` is under way any more, or it ended. */
  async function quiet(process: Process = running): Promise<void> {
    const began = Date.now();
    for (;;) {
      let idle = false;
      void process.lifetime.idle().then(() => (idle = true));
      for (let i = 0; i < 4 && !idle; i++) await turn();
      if (idle || process.gone) break;
      assert.ok(Date.now() - began < STUCK_MS, `it never ends; its last calls: ${calls.slice(-10).join(", ")}`);
      process.moveOn();
    }
    if (process.gone && process === running) restart();
  }

  /** `work` of the process that runs, to its end and all that came of it; null when the process ended in it. */
  async function run<T>(work: (planner: QueuePlanner) => Promise<T>): Promise<T | null> {
    const process = running;
    let answer: { is: T } | null = null;
    let failed: { error: unknown } | null = null;
    void work(process.planner).then(
      (value) => (answer = { is: value }),
      (error: unknown) => (failed = { error }),
    );
    const began = Date.now();
    while (answer === null && failed === null && !process.gone) {
      await turn();
      if (answer !== null || failed !== null) break;
      assert.ok(Date.now() - began < STUCK_MS, `it never answers; its last calls: ${calls.slice(-10).join(", ")}`);
      await turn();
      await turn();
      process.moveOn();
    }
    if (process === running) await quiet();
    fates.length = 0;
    on.fates.length = 0;
    if (failed !== null) throw (failed as { error: unknown }).error;
    return answer === null ? null : (answer as { is: T }).is;
  }

  function restart(): void {
    if (!running.gone) running.kill();
    doc.tellers.clear();
    fates.length = 0;
    on.fates.length = 0;
    on.letGo();
    running = open();
  }

  const self = {
    host,
    on,
    fates,
    world,
    logs,
    pushes,
    creates,
    calls,
    quiet,
    run,
    restart,
    get process() {
      return running;
    },
    get planner() {
      return running.planner;
    },
    /** Called at each creation of a chat, with its ID. */
    onCreate: (check: (id: string) => void) => (checked = check),
    /** Called at each push, with its title and which process sends it. */
    onPush: (check: (title: string, process: number) => void) => (told = check),
    /** The wall clock, in ms. */
    now: () => running.now(),
    /** The wall clock jumps by `ms`, as nothing waits for it: for what lasts hours. */
    jump: (ms: number) => void (jumped += ms),
    /** `ms` pass, and all that comes of them. */
    async passes(ms: number): Promise<void> {
      let left = ms;
      while (left > 0) {
        await quiet();
        const step = Math.min(left, running.nextDue());
        running.advance(step);
        left -= step;
      }
      await quiet();
    },
    /** Lets the writes that hang go on, to their end and what comes of it. */
    async letsGo(): Promise<void> {
      on.letGo();
      await turn();
      await on.landed();
      await turn();
      await running.store.read();
    },
    /** Changes the settings, as the app does, and lets the planner look. */
    async set(values: Partial<QueueSettings> | "invalid"): Promise<void> {
      if (values === "invalid") doc.status = "invalid";
      else {
        doc.status = "ready";
        doc.values = { ...doc.values, ...values };
      }
      for (const tell of doc.tellers) tell();
      await quiet();
    },
    settings: () => doc.values,
    /** A write of the settings is under way, until what this gives is called. */
    settingsHang(): () => void {
      let go = () => {};
      doc.written = new Promise((resolve) => (go = resolve));
      return () => go();
    },
    /** A new process beside the one that runs, which goes on: as Paseo loads the plugin again. Gives the old one. */
    beside(): Process {
      on.together = true;
      const old = running;
      running = open();
      on.together = false;
      return old;
    },
    /** The plugin's stop, to its end. */
    async stop(process: Process = running): Promise<void> {
      let stopped = false;
      const { lifetime } = process;
      void lifetime.stopWithin(lifetime.deadline(1_800)).then(() => (stopped = true));
      // Its budget runs on the clock, and what it waits for is the file: time passes only once that takes no longer.
      const inTime = () =>
        until(() => stopped, "the stop ends", { timeoutMs: 60 }).then(
          () => true,
          () => false,
        );
      for (let steps = 0; !(await inTime()); steps++) {
        assert.ok(steps < 100, "the stop never ends");
        process.advance(Math.min(1_000, process.nextDue()));
      }
    },
    /** What the file holds. */
    queue(): Queue {
      const text = on.text();
      const queue = text === null ? null : parseQueue(text);
      assert.ok(queue !== null, "the file holds a queue");
      return queue;
    },
    entry: (number: number): Entry | undefined => self.queue().entries.find((e) => e.number === number),
    /** Each open entry in short: its number, its state and why. */
    line: (): string[] =>
      self
        .queue()
        .entries.map((e) => [e.number, e.state, "why" in e ? e.why : "outcome" in e ? e.outcome : ""].join(" ").trim()),
    status: async (): Promise<QueueStatus> => (await run((planner) => planner.status()))!,
    /** A press of the owner on the queue as it is now. */
    async press(step: OwnerStep): Promise<Outcome | { is: string } | null> {
      const text = on.text();
      return run((planner) => planner.press(text === null ? 0 : self.queue().revision, step));
    },
    async add(...titles: string[]): Promise<void> {
      for (const title of titles)
        assert.equal((await self.press({ do: "add", title, text: `Build ${title}.`, waits: "above" }))?.is, "saved");
    },
    /** The chat of the entry `number`. */
    chat(number: number): FakeAgent {
      const entry = self.entry(number);
      assert.ok(entry !== undefined && entry.state !== "waiting", `entry ${number} was started`);
      return host.agents.get(entry.start.agentId) ?? assert.fail(`entry ${number} has a chat`);
    },
    /** The turn of a chat ends: by itself, with an error, or stopped by someone. The planner hears of it. */
    async turnEnds(agent: FakeAgent, how: "ended" | "failed" | "stopped" = "ended"): Promise<void> {
      agent.running = false;
      agent.lastError = how === "failed" ? "no such model" : undefined;
      if (how === "ended" && agent.timeline !== "unreadable") agent.timeline.push(ended("Done."));
      await delivering(() => host.receipts.deliver(agent.id));
      await self.hears();
    },
    /** Something happened at Paseo, the planner is told, and looks. */
    async hears(): Promise<void> {
      running.planner.soon();
      await self.passes(1_000);
    },
    /** The daemon dies and starts again, and the plugin with it: every turn is cut off, every process of a chat gone. */
    async daemonDies(): Promise<void> {
      if (!running.gone) running.kill();
      for (const agent of host.agents.values()) {
        agent.running = false;
        agent.pendingPermissions = [];
        agent.backgroundWork = undefined;
        agent.lifecycle = "closed";
      }
      await delivering(() => host.receipts.daemonDies());
      restart();
      await quiet();
    },
    /** A chat the owner started himself. */
    byHand(id: string): FakeAgent {
      host.workspaces.set("ws-own", {
        id: "ws-own",
        projectId: ORDER.projectId,
        projectName: "Alpha",
        cwd: ORDER.folder,
        archivedAt: null,
      });
      const agent: FakeAgent = {
        id,
        workspaceId: "ws-own",
        cwd: ORDER.folder,
        provider: "claude",
        title: null,
        labels: {},
        metadata: {},
        archivedAt: null,
        pendingPermissions: [],
        background: false,
        running: true,
        timeline: [prompt("Hello")],
      };
      host.agents.set(id, agent);
      return agent;
    },
  };
  return self;
}
export type Stage = ReturnType<typeof stage>;

/** How often the task of the entry titled `title` was given to any chat. */
export const tasksOf = ({ host }: Stage, title: string): number => {
  const text = taskText(`Build ${title}.`);
  const given = [...host.agents.values()].flatMap((a) => (a.timeline === "unreadable" ? [] : a.timeline));
  const waits = host.receipts.waiting().filter((m) => m.text === text).length;
  return given.filter(({ item }) => item.type === "user_message" && item.text === text).length + waits;
};
