// The queue's one owner: it alone reads and writes `<data dir>/queue/queue.json` (`format.ts`), through `DataFolder`
// (folder 0700, file 0600, the old file or the new one, never half of one), and reads it as the Switchboard part reads
// its files (`private-file.ts`: a real folder and file of the plugin's user that no one else can open). No box sees that
// folder (docs/security.md, "Files"), so nothing an agent can write decides here.
//
// Everything runs one after another, in turns: the first read, each change, each start. A change names the `revision`
// it was decided on, is refused when the queue is another one by its turn, and is decided there, right before the
// write (`rules.ts`). The file is looked at by the first turn and after a write that failed; in between the queue held
// here counts. One that cannot be read then stays as it is and the queue stands still (`unreadable`), until it is read
// again on request: it is never taken for an empty one, and nothing is written over it.
//
// A start (`start`) is reserved in the file first. Then, in the same run of code, the store looks once more at what may
// have changed meanwhile and hands the start out: so each reservation is handed out once at most, and none that a cut
// left in the file ever is. Who finds an entry `starting` after a restart asks Paseo for its ID.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DataFolder } from "../data-dir";
import { DeadlineError } from "../deadline";
import { SerialQueue } from "../host-lock";
import type { Lifetime } from "../lifetime";
import { checkFolder, readPrivateFile } from "../switchboard/private-file";
import { storeError } from "../switchboard/texts";
import { wallMs } from "../time";
import { EMPTY, MAX_FILE_BYTES, parseQueue, queueText, type Entry, type Queue } from "./format";
import {
  applyStart,
  applyStep,
  noRoom,
  type Answers,
  type Hold,
  type NewIds,
  type Refusal,
  type StartStep,
  type Step,
} from "./rules";

const FOLDER = "queue";
const FILE = "queue.json";
/** How long a read of the file may take; one without an answer by then counts as failed. */
const READ_LIMIT_MS = 10_000;

/** The queue as the store knows it. */
export type Held =
  /** `unsaved`: the last write failed, so nothing starts until one lands. */
  | { is: "read"; queue: Queue; unsaved: boolean }
  /** The file is there and cannot be read, or not in time, or it is no queue: it stays as it is. */
  | { is: "unreadable"; error: unknown };

/** What came of a change or a start that did not begin. */
export type Outcome =
  /** `error`: the write failed after it landed; nothing starts by it then. */
  | { is: "saved"; queue: Queue; error?: unknown }
  /** There was nothing to change, so nothing was written. */
  | { is: "same"; queue: Queue }
  | { is: "refused"; refusal: Refusal; queue: Queue }
  /** The write failed; `queue` is what the file holds: the queue from before the write. */
  | { is: "unsaved"; error: unknown; queue: Queue }
  /** The write failed, and what the file holds now cannot be read: not known whether it was saved. */
  | { is: "unknown"; error: unknown }
  /** The file could not be read, so nothing was decided. */
  | { is: "unreadable"; error: unknown };

/** What the store hands out for a start: the entry as reserved, and whether it was handed out before (*Try Again*). */
export interface StartOrder {
  entry: Extract<Entry, { state: "starting" }>;
  again: boolean;
}

const NOTHING_KNOWN: Answers = {
  on: "unknown",
  setup: "unknown",
  chats: "unknown",
  hostMemory: "unknown",
  boxMemory: "unknown",
  account: "unknown",
};

export interface StoreOptions {
  uid?: number;
  /** The wall clock in ms. */
  now?: () => number;
  /** Makes the IDs of a reservation. */
  ids?: () => NewIds;
}

export class QueueStore {
  readonly #data: DataFolder;
  readonly #time: Pick<Lifetime, "deadline">;
  readonly #uid: number | undefined;
  readonly #now: () => number;
  readonly #ids: () => NewIds;
  readonly #turns = new SerialQueue();
  /** Null until the first read. */
  #held: Held | null = null;
  /** Whether the last write failed, so the next one may too. */
  #unsaved = false;
  /** The revision the file holds at least, as this store read or wrote it: an older file is not the queue it knows. */
  #least = 0;
  /** The changes and starts asked for whose turn has not come. */
  #waiting = 0;

  /** The queue in `data`, on `time` (the plugin's lifetime). Reads nothing yet: the first turn does. */
  constructor(data: DataFolder, time: Pick<Lifetime, "deadline">, options: StoreOptions = {}) {
    this.#data = data;
    this.#time = time;
    this.#uid = options.uid ?? process.getuid?.();
    this.#now = options.now ?? wallMs;
    this.#ids = options.ids ?? (() => ({ agentId: randomUUID(), key: randomUUID() }));
  }

  /** The queue once all asked for so far is done. */
  read(): Promise<Held> {
    return this.#turns.run(() => this.#known());
  }

  /** As `read`, but a file that could not be read is read again. */
  readAgain(): Promise<Held> {
    return this.#turns.run(async () => {
      const held = await this.#known();
      return held.is === "read" ? held : this.#load();
    });
  }

  /** Changes the queue by `step`, decided at its turn, if it is still the one of `revision`. */
  change(revision: number, step: Step): Promise<Outcome> {
    return this.#turn(revision, async (queue) => {
      const decided = applyStep(queue, step, this.#now());
      if (!decided.ok) return { is: "refused", refusal: decided.refusal, queue };
      if (decided.queue === queue) return { is: "same", queue };
      return this.#save(queue, decided.queue);
    });
  }

  /**
   * Starts the entry of `step`, if the queue is still the one of `revision` and nothing holds it up: reserves it in the
   * file, then calls `begin` with it, once. `answers` gives what is known of the room at the moment it is asked, from
   * memory, without waiting: it is asked right before the write and again right after it. Says one of them no then, or
   * is a change waiting for its turn, the queue goes back to what it was, revision and all, before anyone read it
   * otherwise, so that change is decided on the queue its caller saw; `begin` is not called. A `begin` that throws
   * leaves the entry `starting` and rejects. What it answers is handed on, never waited for: a chat takes its time, and a
   * *Pause* meanwhile must not.
   */
  start<T>(
    revision: number,
    step: StartStep,
    answers: () => Answers,
    begin: (order: StartOrder) => T,
  ): Promise<Outcome | { is: "begun"; answer: T }> {
    const ask = (): Answers => {
      try {
        return answers();
      } catch {
        return NOTHING_KNOWN;
      }
    };
    return this.#turn<{ is: "begun"; answer: T }>(revision, async (queue, unsaved) => {
      const decided = applyStart(queue, unsaved, ask(), step, this.#ids(), this.#now());
      if (!decided.ok) return { is: "refused", refusal: decided.refusal, queue };
      const saved = await this.#save(queue, decided.queue);
      if (saved.is !== "saved") return saved;
      const holds = this.#holdsNow(ask());
      // Nothing is awaited from here to `begin`.
      if (holds.length === 0)
        return { is: "begun", answer: begin({ entry: decided.entry, again: step.do === "again" }) };
      const back = await this.#write(saved.queue, queue);
      return back.is === "saved" ? { is: "refused", refusal: { why: "held", holds }, queue } : back;
    });
  }

  /** Nothing of the queue, whatever turns the store into text. */
  toJSON(): Record<string, never> {
    return {};
  }

  /**
   * What holds up a start just reserved: a change that waits for its turn, a write that failed though it landed, or an
   * answer that is no longer yes.
   */
  #holdsNow(answers: Answers): Hold[] {
    return [
      ...(this.#waiting > 0 ? [{ by: "changed" } as const] : []),
      ...(this.#unsaved ? [{ by: "unsaved" } as const] : []),
      ...noRoom(answers),
    ];
  }

  async #turn<T = never>(
    revision: number,
    work: (queue: Queue, unsaved: boolean) => Promise<Outcome | T>,
  ): Promise<Outcome | T> {
    this.#waiting++;
    return this.#turns.run(async () => {
      this.#waiting--;
      const held = await this.#known();
      if (held.is === "unreadable") return held;
      if (held.queue.revision !== revision)
        return { is: "refused", refusal: { why: "stale" }, queue: held.queue } satisfies Outcome;
      return work(held.queue, held.unsaved);
    });
  }

  #known(): Promise<Held> {
    return this.#held === null ? this.#load() : Promise.resolve(this.#held);
  }

  /** Writes `next` in the place of `queue`, one revision on. */
  #save(queue: Queue, next: Queue): Promise<Outcome> {
    return this.#write(queue, { ...next, revision: queue.revision + 1 });
  }

  /**
   * Writes `next` in the place of `queue`. After a write that failed the file says what holds, so it is read again, and
   * whatever it says, the store is `unsaved` until a write lands.
   */
  async #write(queue: Queue, next: Queue): Promise<Outcome> {
    this.#least = Math.min(queue.revision, next.revision);
    try {
      await this.#data.write(join(this.#data.dir, FOLDER, FILE), queueText(next), 0o600);
    } catch (error) {
      this.#unsaved = true;
      const held = await this.#load();
      if (held.is === "unreadable") return { is: "unknown", error };
      return { is: held.queue.revision === next.revision ? "saved" : "unsaved", error, queue: held.queue };
    }
    this.#unsaved = false;
    this.#least = next.revision;
    this.#held = { is: "read", queue: next, unsaved: false };
    return { is: "saved", queue: next };
  }

  /** Reads the file: an empty queue only while there is none. */
  async #load(): Promise<Held> {
    const read = this.#time.deadline(READ_LIMIT_MS).waitOnce(() => this.#readFile(), {
      reject: () => new DeadlineError(READ_LIMIT_MS),
    });
    this.#held = await read.then(
      (queue) => ({ is: "read" as const, queue, unsaved: this.#unsaved }),
      (error: unknown) => ({ is: "unreadable" as const, error }),
    );
    if (this.#held.is === "read") this.#least = this.#held.queue.revision;
    return this.#held;
  }

  async #readFile(): Promise<Queue> {
    const { dir } = this.#data;
    const folder = join(dir, FOLDER);
    const path = join(folder, FILE);
    const exists = (await checkFolder(dir, this.#uid, false)) && (await checkFolder(folder, this.#uid, true));
    const text = exists ? await readPrivateFile(path, this.#uid, MAX_FILE_BYTES) : null;
    const queue = text === null ? EMPTY : parseQueue(text);
    if (queue === null || queue.revision < this.#least) throw storeError.malformed(path);
    return queue;
  }
}
