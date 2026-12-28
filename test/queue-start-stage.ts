// The stage of the tests of a start (`server/queue/start.ts`): the fake Paseo host with what it keeps of creates and
// sends (`paseo-receipts.ts`), the queue's file, and one process of the plugin at a time between them. A test says
// what becomes of a call to Paseo or of a write (`fates`): answered, answered too late, never, with an error though it
// was done, or cut off by the end of the process. Each process has a clock of its own, moved on only while its newest
// call has no answer, to the time limit it waits for: so no real time passes and a process that ended does nothing more.
import assert from "node:assert/strict";
import { Deadline } from "../server/deadline";
import type { Order } from "../server/queue/format";
import type { SeenStep, StartStep, Step } from "../server/queue/rules";
import { QueueStarter, taskText, type Settled } from "../server/queue/start";
import type { QueueStore } from "../server/queue/store";
import type { PaseoCalls } from "../server/stop";
import { createHost, type FakeAgent } from "./fake-host";
import { manualClock } from "./manual-clock";
import { again, disk, next, ORDER, queueOf, ROOM } from "./queue-fixtures";

/**
 * What becomes of a call: Paseo does it and answers (`comes`), just before the time limit (`slow`), after it (`late`), never (`lost`) or with an
 * error (`breaks`), or does nothing and never answers (`deaf`), or the process ends before it or right after it.
 */
export const FATES = ["comes", "slow", "late", "lost", "breaks", "deaf", "cutBefore", "cutAfter"] as const;
export type Fate = (typeof FATES)[number];

const never = <T>() => new Promise<T>(() => undefined);
const turn = () => new Promise<"turn">((resolve) => setImmediate(() => resolve("turn")));
/** The turns after which a call the fake answers has been answered: it waits for nothing outside the process. */
const ANSWERED = 3;
/** The real time after which one start or look is stuck: it waits for the queue's file alone, a few writes of it. */
const STUCK_MS = 20_000;

export const ELSEWHERE = { projectId: "prj_2", name: "B", rootPath: "/srv/project-b" };

export function stage() {
  const host = createHost();
  host.projects.set(ORDER.projectId, { projectId: ORDER.projectId, name: "A", rootPath: ORDER.folder });
  const on = disk();
  /** The fates of the calls to come, in order; then every one is answered. */
  const fates: Fate[] = [];
  /** The calls asked for since `calls` was emptied. */
  const calls: string[] = [];
  /** Answers that came too late, given to who asked once the time limit has passed. */
  let tooLate: (() => void)[] = [];
  /** Answers given right before the time limit. */
  let justInTime: (() => void)[] = [];
  /** The model the accounts part goes by for the first open of each chat, as it was told. */
  const toCome = new Map<string, string>();
  let cutOff = () => {};
  /** The chats the owner deleted, as they were then. */
  const deleted: FakeAgent[] = [];

  /** A process of the plugin, on what the one before left. */
  function open() {
    const { clock, advance, dueIn } = manualClock();
    /** Whether its newest call has been answered. */
    let answered = true;
    let newest = 0;
    /** The process has ended: whatever of it still runs here, as a time limit reached, asks and writes nothing. */
    let gone = false;
    const wired = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
      if (gone) return never<T>();
      calls.push(name);
      const fate = fates.shift() ?? "comes";
      // Of the run it was asked in: Paseo may answer once that is long over, and must not end a later one.
      const end = cutOff;
      if (fate === "cutBefore") return (end(), never<T>());
      const mine = ++newest;
      answered = false;
      if (fate === "deaf") return never<T>();
      // An answer that is an error counts like any other here: it is lost or comes late as one.
      const done = await work().then(
        (value) => () => value,
        (error: unknown) => () => {
          throw error;
        },
      );
      if (fate === "cutAfter") return (end(), never<T>());
      if (fate === "lost") return never<T>();
      if (fate === "slow") await new Promise<void>((resolve) => justInTime.push(resolve));
      if (fate === "late") await new Promise<void>((resolve) => tooLate.push(resolve));
      // A late answer comes once the next call may have begun, and says nothing about that one.
      if (mine === newest) answered = true;
      if (fate === "breaks") throw new Error("Daemon client closed");
      return done();
    };
    const paseo = host.paseo as unknown as PaseoCalls;
    const agents = {
      create: (options: Parameters<PaseoCalls["agents"]["create"]>[0]) =>
        wired("create", () => paseo.agents.create(options)),
      ref: (id: string) => {
        const agent = paseo.agents.ref(id);
        return {
          refresh: () => wired("refresh", () => agent.refresh()),
          send: (...args: Parameters<typeof agent.send>) => wired("send", () => agent.send(...args)),
          archive: () => wired("archive", () => agent.archive()),
          timeline: {
            refetch: (...args: Parameters<typeof agent.timeline.refetch>) =>
              wired("history", () => agent.timeline.refetch(...args)),
          },
        };
      },
    } as unknown as PaseoCalls["agents"];
    const store = on.open(undefined, undefined, () => gone);
    const starter = new QueueStarter({
      store,
      paseo: () => ({ agents }),
      time: { deadline: (ms) => Deadline.start(ms, clock) },
      accounts: { chatToCome: (id, model) => void (model === null ? toCome.delete(id) : toCome.set(id, model)) },
    });
    return {
      store,
      starter,
      clock,
      ends: () => (gone = true),
      /** Moves the clock to the next time limit once the newest call has gone without an answer. */
      async moveOn(): Promise<void> {
        for (let i = 0; i < ANSWERED; i++) {
          await turn();
          if (answered) return;
        }
        const due = dueIn();
        if (due.length === 0) return;
        const limit = Math.max(0, Math.min(...due));
        if (justInTime.length > 0) {
          // With a millisecond left, there is no time before the limit.
          advance(limit > 1 ? limit - 1 : limit);
          for (const give of justInTime.splice(0)) give();
          return;
        }
        advance(limit);
        for (const give of tooLate.splice(0)) give();
      },
    };
  }
  let running = open();

  /** `work` to its end, or null when the process ended in it: then a new one runs. */
  async function run<T>(
    work: (process: { store: QueueStore; starter: QueueStarter }) => Promise<T>,
  ): Promise<T | null> {
    const process = running;
    let ended = false;
    const cut = new Promise<null>((resolve) => {
      cutOff = on.cut = () => {
        // A call of this run that Paseo ends only after it: the process has gone on without it.
        if (ended) return;
        process.ends();
        resolve(null);
      };
    });
    const end = Promise.race([work(process), cut]).finally(() => (ended = true));
    end.catch(() => undefined);
    const began = Date.now();
    while (!ended) {
      assert.ok(Date.now() - began < STUCK_MS, `it never ends; its last calls: ${calls.slice(-10).join(", ")}`);
      await process.moveOn();
    }
    const answer = await end;
    if (answer === null) restart();
    fates.length = 0;
    on.fates.length = 0;
    return answer;
  }
  function restart(): void {
    running.ends();
    tooLate = [];
    justInTime = [];
    running = open();
  }

  return {
    host,
    on,
    fates,
    calls,
    toCome,
    deleted,
    run,
    restart,
    /** The owner deletes a chat in Paseo, whatever is under way for it. */
    deletes(id: string): void {
      deleted.push(host.agents.get(id)!);
      host.agents.delete(id);
      host.receipts.withdraw(id);
    },
    /** The owner archives a chat in Paseo, which stops it. */
    archives(id: string): void {
      const agent = host.agents.get(id)!;
      agent.archivedAt ??= "2026-12-04T09:00:00.000Z";
      agent.running = false;
      host.receipts.withdraw(id);
    },
    /** The time of the running process, in ms since it began. */
    now: () => running.clock.now(),
    queue: () => queueOf(running.store),
    /** The one entry between its reservation and a known start, else the newest one. */
    async entry() {
      const { entries } = await queueOf(running.store);
      return entries.find((e) => e.state === "starting" || e.state === "notStarted") ?? entries.at(-1);
    },
    change: (step: Step) =>
      run(async ({ store }) => {
        const { revision } = await queueOf(store);
        return store.change(revision, step);
      }),
    /** The queue can be saved again and nothing holds it: after a write that failed, a start waits for one that lands. */
    async saves(): Promise<void> {
      for (const paused of [true, false]) assert.equal((await this.change({ do: "pause", paused }))?.is, "saved");
    },
    /** Starts by `step` and waits for what it came to; null when the process ended, `refused` when it did not begin. */
    start: (step: StartStep) =>
      run(async ({ store, starter }): Promise<Settled | "refused"> => {
        const { revision } = await queueOf(store);
        const made = await starter.start(revision, step, () => ROOM);
        return made.is === "begun" ? made.settled : "refused";
      }),
    look: () => run(({ starter }) => starter.look().then((settled) => settled ?? "nothing")),
    skip: (number: number) =>
      run(async ({ store, starter }) => {
        const { revision } = await queueOf(store);
        const { made, tidied } = await starter.skip(revision, number, "stay");
        return { made, tidied: await tidied };
      }),
  };
}

export type Stage = ReturnType<typeof stage>;

/** The chats there are of the entry titled `title` in its own project, archived ones too. */
export const chatsOf = ({ host }: Stage, title: string, projectId: string = ORDER.projectId): string[] =>
  [...host.agents.values()]
    .filter((a) => a.title === title && host.workspaces.get(a.workspaceId ?? "")?.projectId === projectId)
    .map((a) => a.id);

/** How often the task `text` was given to any chat, delivered or still waiting at Paseo, also to one deleted since. */
export function tasksOf({ host, deleted }: Stage, text: string): number {
  const given = [...host.agents.values(), ...deleted].flatMap((a) => (a.timeline === "unreadable" ? [] : a.timeline));
  const waits = host.receipts.waiting().filter((m) => m.text === taskText(text));
  return given.filter(({ item }) => item.type === "user_message" && item.text === taskText(text)).length + waits.length;
}

/** Nothing is cut off or lost any more: looks, then *Try Again* as long as the entry needs it. How often that was. */
export async function broughtHome(on: Stage, order: Order = ORDER): Promise<number> {
  return (await triedHome(on, order)) ?? assert.fail("five times Try Again, and still no chat with its task");
}

/** As `broughtHome`, but null when the entry is still not started after five presses. */
export async function triedHome(on: Stage, order: Order = ORDER): Promise<number | null> {
  for (let presses = 0; presses < 5; presses++) {
    await on.look();
    const entry = await on.entry();
    assert.ok(entry !== undefined && entry.state !== "starting", "a look never leaves an entry at its start");
    if (entry.state !== "notStarted") return presses;
    await on.start(again(entry.number, order));
  }
  return null;
}

/** The step a start or a look came to, for an assertion. */
export const outcomeOf = (settled: Settled | "refused" | "nothing" | null): string => {
  if (settled === null || typeof settled === "string") return settled ?? "cut off";
  const { step }: { step: SeenStep } = settled;
  return step.do === "notStarted" ? step.outcome : step.do;
};

/** A stage with one entry waiting, titled `A`. */
export async function oneWaiting(): Promise<Stage> {
  const on = stage();
  const made = await on.change({ do: "add", title: "A", text: "Build A.", waits: "none" });
  assert.equal(made?.is, "saved");
  return on;
}

export { again, next, ORDER };
