// What the tests of the queue of tasks share: its store on a folder of its own, whose writes a test holds, fails or
// cuts, and the steps that bring an entry into a state.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DataFolder } from "../server/data-dir";
import { Deadline } from "../server/deadline";
import type { Entry, Order, Queue } from "../server/queue/format";
import { QueueHolder } from "../server/queue/holder";
import type { Answers, StartStep, Step } from "../server/queue/rules";
import { QueueStore, type StartOrder } from "../server/queue/store";
import type { Clock } from "../server/time";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";

export const ROOM: Answers = {
  on: "room",
  setup: "room",
  chats: "room",
  hostMemory: "room",
  boxMemory: "room",
  account: "room",
};

export const ORDER: Order = { projectId: "prj_1", folder: "/srv/project-a", model: "claude-opus-5", mode: "default" };

/**
 * What happens to a write: `cutBefore` and `cutAfter` end the process there, so nothing of it is heard again; one that
 * `hangs` goes on only once it is let go (`letGo`), after which it `lands` or, `hangsAndFails`, fails.
 */
export type Fate = "lands" | "fails" | "cutBefore" | "cutAfter" | "landsAndFails" | "hangs" | "hangsAndFails";

/** Never settles: what a process that ended answers. */
const never = <T>() => new Promise<T>(() => undefined);

/** A folder on the disk, with the fates of the writes to come (`fates`, then `lands`) and what runs right before each. */
export function disk(root = tempDir("queue-")) {
  const fates: Fate[] = [];
  const held: (() => void)[] = [];
  const landing: Promise<unknown>[] = [];
  /** The process opened last, by the name its file carries: all before it have ended, unless they run `together`. */
  let opened = 0;
  let live = new Map<string, () => boolean>();
  const self = {
    dir: join(root, "agentbox"),
    path: join(root, "agentbox", "queue", "queue.json"),
    fates,
    writes: 0,
    /** Awaited before a write, once it is under way. */
    before: () => Promise.resolve(),
    /** Whether the processes opened from now on run beside the ones before. */
    together: false,
    /** How many writes hang. */
    hanging: () => held.length,
    /** Lets the writes that hang go on, but for those of a process that has ended. How many there were. */
    letGo: () => held.splice(0).map((go) => go()).length,
    /** Resolves once the writes let go have ended. */
    landed: () => Promise.all(landing.splice(0)),
    /** Called when the process ends in a write. */
    cut: () => {},
    /** What the file holds, null for none. */
    text: () => (existsSync(self.path) ? readFileSync(self.path, "utf8") : null),
    queue: () => JSON.parse(self.text() ?? "null") as Queue | null,
    /** A store of a new process on this folder; once that has `ended`, no write of it begins. */
    open(clock: Clock = manualClock().clock, now = () => 1_000, ended = () => false) {
      const land = async <T>(write: () => Promise<T>): Promise<T> => {
        if (ended()) return never<T>();
        self.writes++;
        await self.before();
        const fate = fates.shift() ?? "lands";
        if (fate === "hangs" || fate === "hangsAndFails") {
          await new Promise<void>((go) => held.push(go));
          if (ended()) return never<T>();
        }
        if (fate === "fails" || fate === "hangsAndFails")
          throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
        const writing = fate === "cutBefore" ? undefined : write();
        if (fate === "hangs") landing.push(writing!.catch(() => undefined));
        const answer = await writing;
        if (fate === "landsAndFails") throw Object.assign(new Error("the disk went away"), { code: "EIO" });
        if (fate === "lands" || fate === "hangs") return answer as T;
        self.cut();
        return never<T>();
      };
      const time = { deadline: (ms: number) => Deadline.start(ms, clock) };
      const name = `process ${++opened}`;
      live = new Map([...(self.together ? live : []), [name, ended]]);
      const holder = new QueueHolder(new DataFolder(self.dir, { land: (write) => write() }), {
        me: () => name,
        alive: (text) => live.get(text)?.() === false,
      });
      return new QueueStore(new DataFolder(self.dir, { land }), time, { now, holder });
    },
  };
  return self;
}

export type Disk = ReturnType<typeof disk>;

/** The queue of `store`, which can be read. */
export async function queueOf(store: QueueStore): Promise<Queue> {
  const held = await store.read();
  assert.ok(held.is === "read", "the queue can be read");
  return held.queue;
}

/** Makes each step one after another, each on the newest queue, and each must be saved. Gives the last queue. */
export async function make(store: QueueStore, ...steps: Step[]): Promise<Queue> {
  let queue = await queueOf(store);
  for (const step of steps) {
    const made = await store.change(queue.revision, step);
    assert.equal(made.is, "saved", `${JSON.stringify(step)}: ${JSON.stringify(made)}`);
    if (made.is === "saved") queue = made.queue;
  }
  return queue;
}

export const add = (title: string, waits: "none" | "above" = "above"): Step => ({
  do: "add",
  title,
  text: `Build ${title}.`,
  waits,
});

/** Starts by `step` with room for it, on the newest queue: the order handed out. */
export async function begin(store: QueueStore, step: StartStep): Promise<StartOrder> {
  const { revision } = await queueOf(store);
  const made = await store.start(
    revision,
    step,
    () => ROOM,
    (order) => order,
  );
  assert.ok(made.is === "begun", JSON.stringify(made));
  return made.answer;
}

export const next = (number: number): StartStep => ({ do: "next", number, order: ORDER });

/** *Try Again*, with what the settings say by then. */
export const again = (number: number, order: Order = ORDER): StartStep => ({ do: "again", number, order });

/** What a start that must not begin is handed. */
export const noStart = (): never => assert.fail("a start was handed out");

/** What each open entry waits for, by its number: `1 none`, `2 entry 1`, or its state once started. */
export const line = (queue: Queue): string[] =>
  queue.entries.map((e: Entry) =>
    e.state !== "waiting"
      ? `${e.number} ${e.state}`
      : `${e.number} ${e.waits.on}${"number" in e.waits ? ` ${e.waits.number}` : ""}`,
  );
