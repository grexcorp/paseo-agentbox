// The queue of tasks as its one file holds it: the entries still open in the order the owner gave them, each with its
// state, and the newest closed ones. The types come from the schema, so what `rules.ts` works on is what a file may
// hold. Only the store (`store.ts`) reads and writes the file. What the schema cannot say of a queue as a whole
// (`fits`) is checked on every read too: a file that breaks it is refused, never repaired or taken for an empty queue.
//
// An entry that waits says for what (`Waits`), by the number of an open entry above it: so no two wait for each other,
// and none waits for one that is no longer there. What a chat is known by, and all its start needs, is written before
// Paseo is asked for it (`Start`): only with the same values does Paseo know a second try for the first one.
import { z } from "zod";
import { QUEUE_LIMITS } from "../../shared/queue-status";

export const MAX_ENTRIES = QUEUE_LIMITS.entries;
export const TITLE_MAX = QUEUE_LIMITS.title;
export const TEXT_MAX = QUEUE_LIMITS.text;
/** The closed entries kept, the newest. */
export const CLOSED_KEPT = 100;
/** The most characters kept of what Paseo or the plugin said of a failure. */
export const DETAIL_MAX = 500;
/** The largest file read. The largest queue `parseQueue` takes stays under it: a character takes at most 6 bytes in JSON. */
export const MAX_FILE_BYTES = 24 * 1024 * 1024;

const number = z.number().int().positive();
const at = z.number().int().nonnegative();
const detail = z.string().max(DETAIL_MAX).nullable();
/**
 * What the owner was told of an entry in the state it is in: that it holds the queue up or was interrupted (`now`), and
 * that it waits for him for so long. Written before he is told, so he is told nothing twice.
 */
export const TOLD = ["now", "2h", "24h"] as const;
const told = z
  .array(z.enum(TOLD))
  .max(TOLD.length)
  .refine((all) => new Set(all).size === all.length);

/** What a chat's start is asked with, from the settings as they were then. */
export const orderSchema = z
  .object({
    projectId: z.string().min(1).max(512),
    folder: z.string().min(1).max(4096),
    model: z.string().min(1).max(200),
    mode: z.string().min(1).max(200),
  })
  .strict();

/**
 * What a chat is known by and asked with. `sent`: a send of the task into this chat has begun, so it may have the task,
 * whatever became of the send. It goes with the IDs: only new ones are without it.
 */
const startSchema = orderSchema.extend({ agentId: z.uuid(), key: z.uuid(), sent: z.boolean() }).strict();

const waitsSchema = z.discriminatedUnion("on", [
  /** For nothing, as the owner said (*Doesn't wait*). */
  z.object({ on: z.literal("none") }).strict(),
  /** For nothing any more, or yet: the one before it is done, or none was above it. */
  z.object({ on: z.literal("settled") }).strict(),
  /** For the open entry `number`, above it in the list. */
  z.object({ on: z.literal("entry"), number }).strict(),
  /** For the owner: the entry before it was skipped, and it was not to start all the same. */
  z.object({ on: z.literal("skipped"), number }).strict(),
]);

const task = { number, title: z.string().min(1).max(TITLE_MAX), text: z.string().min(1).max(TEXT_MAX), since: at };
const started = { ...task, start: startSchema };

const entrySchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("waiting"), ...task, waits: waitsSchema }).strict(),
  /** Reserved: Paseo may have been asked for the chat, or not yet. */
  z.object({ state: z.literal("starting"), ...started }).strict(),
  z.object({ state: z.literal("working"), ...started }).strict(),
  /**
   * `unclear`: after a restart nothing shows whether the chat's last turn finished. `continued`: its chat, interrupted by
   * a restart, is about to be told to go on (*Continue*), so it may have been, whatever became of the send.
   */
  z
    .object({
      state: z.literal("needsYou"),
      ...started,
      why: z.enum(["question", "failed", "interrupted", "unclear"]),
      detail,
      told,
      continued: z.literal(true).optional(),
    })
    .strict(),
  /** The chat rests (done, or it asks in its text), or the owner archived it, or deleted it (`gone`). */
  z.object({ state: z.literal("yourTurn"), ...started, why: z.enum(["rests", "archived", "gone"]), told }).strict(),
  /**
   * `chat`: Paseo had the chat when it was asked last. `failed`: Paseo said no and has no chat with the ID. `spent`: as failed, and no chat with the task can come of this ID
   * and key any more, so *Try Again* takes new ones and the settings of then (`spentOutcome` in `rules.ts`). `unclear`: anything else, so there may be a chat, also one that has its task.
   */
  z
    .object({
      state: z.literal("notStarted"),
      ...started,
      outcome: z.enum(["failed", "spent", "unclear"]),
      chat: z.boolean(),
      detail,
      told,
    })
    .strict(),
]);

/**
 * A closed entry. `text` is null once its chat had the task, as the chat holds it then; one closed as `notStarted` keeps
 * it, as nothing shows that a chat has it, and it may be the owner's only copy.
 */
const closedSchema = z
  .object({
    number,
    title: task.title,
    text: task.text.nullable(),
    how: z.enum(["merged", "done", "skipped"]),
    at,
    agentId: z.uuid(),
  })
  .strict();

const queueSchema = z
  .object({
    version: z.literal(1),
    /** Goes up by one with each change: what a change names to say which queue it was decided on. */
    revision: z.number().int().nonnegative(),
    /** The number the next entry gets; none is given twice. */
    next: number,
    paused: z.boolean(),
    entries: z.array(entrySchema).max(MAX_ENTRIES),
    closed: z.array(closedSchema).max(CLOSED_KEPT),
  })
  .strict();

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

export type Order = DeepReadonly<z.output<typeof orderSchema>>;
export type Start = DeepReadonly<z.output<typeof startSchema>>;
export type Waits = DeepReadonly<z.output<typeof waitsSchema>>;
export type Entry = DeepReadonly<z.output<typeof entrySchema>>;
export type WaitingEntry = Extract<Entry, { state: "waiting" }>;
/** An entry with a chat of its own, or one on its way. */
export type StartedEntry = Exclude<Entry, WaitingEntry>;
/** An entry that waits for the owner. */
export type StuckEntry = Extract<Entry, { told: readonly unknown[] }>;
export type Told = (typeof TOLD)[number];
export type Closed = DeepReadonly<z.output<typeof closedSchema>>;
export type Queue = DeepReadonly<z.output<typeof queueSchema>>;

export const EMPTY: Queue = { version: 1, revision: 0, next: 1, paused: false, entries: [], closed: [] };

const unique = (values: readonly unknown[]): boolean => new Set(values).size === values.length;

/**
 * Whether `queue` holds together as a whole: each number and each chat's ID once, every number given out already, each
 * entry waiting only for an open one above it or for a skipped one no longer open, and at most one entry between its
 * reservation and a known start, as no other starts meanwhile.
 */
function fits({ entries, closed, next }: Queue): boolean {
  const numbers = [...entries, ...closed].map((e) => e.number);
  const starts = entries.flatMap((e) => (e.state === "waiting" ? [] : [e.start]));
  const between = entries.filter((e) => e.state === "starting" || e.state === "notStarted");
  const open = new Set(entries.map((e) => e.number));
  const above = new Set<number>();
  for (const entry of entries) {
    if (entry.state === "waiting") {
      const { waits } = entry;
      if (waits.on === "entry" && !above.has(waits.number)) return false;
      if (waits.on === "skipped" && (open.has(waits.number) || waits.number >= next)) return false;
    }
    above.add(entry.number);
  }
  return (
    unique(numbers) &&
    numbers.every((n) => n < next) &&
    unique([...starts, ...closed].map((s) => s.agentId)) &&
    unique(starts.map((s) => s.key)) &&
    between.length <= 1
  );
}

/** The queue a file's content holds, or null when it holds none. */
export function parseQueue(content: string): Queue | null {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return null;
  }
  const read = queueSchema.safeParse(value);
  return read.success && fits(read.data) ? read.data : null;
}

/** The file's content for `queue`. */
export const queueText = (queue: Queue): string => JSON.stringify(queue);
