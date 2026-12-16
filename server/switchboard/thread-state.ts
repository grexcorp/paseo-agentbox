// The part's own count of each thread's replies, so a thread record put back into an agent's metadata counts for no
// more than the part last counted. A thread record (`keys.ts`) sits in the message agent's metadata, which that
// agent can write itself: it cannot forge a record, but it could put back an older one the part sealed for it, with
// fewer replies or without `done`. Every reply's count is therefore also kept here, in
// `<data dir>/switchboard/threads.json`, and every decision takes the record as fresh as the part knows it: the higher
// count of the two, and done once either says so (`fresh`). The record in the metadata keeps Switchboard's format, so
// Switchboard reads it as before. What holds without exception: the part itself sends at most `REPLY_LIMIT` replies
// per thread, over all switches, since its count only grows; replies Switchboard sent do not count against it.
// Neither plugin knows the other's count, so while the job moves between the two within a thread's lifetime, its
// agent can put back an older record (one Switchboard sealed, or one the part sealed before Switchboard counted on),
// and the thread can get at most `REPLY_LIMIT` replies beyond its limit from this plugin, plus whatever Switchboard
// allowed (the rest window, docs/invariants/messages-replies.md SN4).
//
// The file is written only through `DataFolder` and read once, when the part starts, as the keys are. A thread past
// its lifetime takes no replies, so its count is dropped with the next write.
import { join } from "node:path";
import { sameData } from "../../shared/same-data";
import { REPLY_LIMIT } from "../../shared/switchboard/rpc";
import type { DataFolder } from "../data-dir";
import { THREAD_LIFETIME_MS, sealThread, type ThreadFields, type ThreadRecord } from "./keys";
import { checkFolder, readPrivateFile } from "./private-file";
import { storeError, threadStateError } from "./texts";

const FOLDER = "switchboard";
const FILE = "threads.json";
/** The most threads counted at once; a count for one more is refused (fail closed). */
export const MAX_THREADS = 10_000;
/** The largest file read; a thread's count takes about 150 bytes. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** How long after its lifetime a thread's count is kept, for a clock set back a little. */
const KEEP_MARGIN_MS = 24 * 60 * 60 * 1000;

/** What the part counted for one thread, keyed by the agent that holds its record. */
interface Counted {
  /** The record's `created`: the thread the count belongs to. */
  created: string;
  replies: number;
  done: boolean;
}

/** The file's content: `{ "v": 1, "threads": { "<holder>": { created, replies, done } } }`. */
function parse(text: string, path: string): Map<string, Counted> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw storeError.malformed(path);
  }
  const file = value as { v?: unknown; threads?: unknown } | null;
  if (typeof file !== "object" || file === null || file.v !== 1 || typeof file.threads !== "object" || file.threads === null || Array.isArray(file.threads)) {
    throw storeError.malformed(path);
  }
  const threads = new Map<string, Counted>();
  for (const [holder, entry] of Object.entries(file.threads as Record<string, unknown>)) {
    const e = entry as Partial<Counted> | null;
    const valid =
      holder !== "" &&
      typeof e === "object" &&
      e !== null &&
      typeof e.created === "string" &&
      Number.isInteger(e.replies) &&
      (e.replies as number) >= 0 &&
      (e.replies as number) <= REPLY_LIMIT &&
      typeof e.done === "boolean";
    if (!valid) throw storeError.malformed(path);
    threads.set(holder, { created: e.created as string, replies: e.replies as number, done: e.done as boolean });
  }
  if (threads.size > MAX_THREADS) throw storeError.malformed(path);
  return threads;
}

/** Whether a count still matters at `now`: its thread is within its lifetime and the margin. */
const kept = (entry: Counted, now: Date): boolean => !(now.getTime() - Date.parse(entry.created) >= THREAD_LIFETIME_MS + KEEP_MARGIN_MS);

export class ThreadState {
  #threads: Map<string, Counted>;
  #queue: Promise<void> = Promise.resolve();
  readonly #data: DataFolder;
  readonly #path: string;

  private constructor(data: DataFolder, threads: Map<string, Counted>) {
    this.#data = data;
    this.#path = join(data.dir, FOLDER, FILE);
    this.#threads = threads;
  }

  /**
   * Opens the counts in `data`'s folder `switchboard/`; none while the file does not exist. Refuses, with an error
   * of `storeError` or one from the file system, a folder or file `readPrivateFile` refuses and a file that is not
   * the counts as this module writes them.
   */
  static async open(data: DataFolder, options: { uid?: number } = {}): Promise<ThreadState> {
    const uid = options.uid ?? process.getuid?.();
    const dir = join(data.dir, FOLDER);
    const exists = (await checkFolder(data.dir, uid, false)) && (await checkFolder(dir, uid, true));
    const path = join(dir, FILE);
    const text = exists ? await readPrivateFile(path, uid, MAX_FILE_BYTES) : null;
    return new ThreadState(data, text === null ? new Map() : parse(text, path));
  }

  /**
   * The thread record `record`, which verified for `holder`, as fresh as the part knows it: with the higher of its
   * replies and the part's count, and done once either says so, sealed again with `secret` when that differs. A
   * count for another thread (another `created`) does not count.
   */
  fresh(secret: Buffer, holder: string, record: ThreadRecord): ThreadRecord {
    const counted = this.#threads.get(holder);
    if (counted === undefined || counted.created !== record.created) return record;
    const { mac: _mac, ...fields } = record;
    const done = record.done === true || counted.done;
    const merged: ThreadFields = { ...fields, replies: Math.max(record.replies, counted.replies), ...(done ? { done: true as const } : {}) };
    const sealed = sealThread(secret, holder, merged);
    return sameData(sealed, record) ? record : sealed;
  }

  /**
   * Counts `fields` for `holder` once its record went into Paseo: its replies, and done once it says so. Counts never
   * go down: a lower one keeps the part's. Counts past their thread's lifetime at `now` are dropped; one more thread
   * than `MAX_THREADS` is refused. Changes run one after another. The count in memory changes before the file is
   * written, so a write that fails still counts until the plugin starts again; the next write that lands holds it.
   */
  count(holder: string, fields: ThreadFields, now: Date): Promise<void> {
    return this.#change(async () => {
      const next = new Map([...this.#threads].filter(([, entry]) => kept(entry, now)));
      const before = next.get(holder);
      const same = before !== undefined && before.created === fields.created;
      next.set(holder, {
        created: fields.created,
        replies: same ? Math.max(before.replies, fields.replies) : fields.replies,
        done: fields.done === true || (same && before.done),
      });
      if (next.size > MAX_THREADS) throw threadStateError.full();
      this.#threads = next;
      await this.#data.write(this.#path, JSON.stringify({ v: 1, threads: Object.fromEntries(next) }), 0o600);
    });
  }

  /** Nothing of the counts, whatever turns the state into text. */
  toJSON(): Record<string, never> {
    return {};
  }

  #change(work: () => Promise<void>): Promise<void> {
    const done = this.#queue.then(work);
    this.#queue = done.catch(() => undefined);
    return done;
  }
}
