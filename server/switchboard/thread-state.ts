// The thread record and the part's own count of each thread's replies: this module alone reads, writes and removes
// the record in an agent's metadata (`THREAD_KEY`), seals and verifies it, and holds the secret it does so with.
// A thread record sits in the metadata of the agent a message started (the holder), which that agent can write itself:
// it cannot forge a record, but it could put back an older one the part sealed for it, with fewer replies or without
// `done`. Every reply's count is therefore also kept here, in `<data dir>/switchboard/threads.json`, and every record
// read (`held`) comes out as fresh as the part knows it: the higher count of the two, and done once either says so.
// A reply is counted in one step (`countReply`): sealed into the record, written, then counted. That a reply said the
// work is done is noted after it was sent (`markDone`), here alone; the record says it from the next count on. It keeps
// Switchboard's format, byte for byte (`server/thread.ts`; `test/sb-thread-state.test.ts` holds the vectors). What
// holds without exception: the part itself sends at most `REPLY_LIMIT` replies per thread, also when the job is
// turned off and on again, since its count only grows (invariant SN4). No other module imports `verifyThread`,
// `sealThread` or `THREAD_KEY`, or names the key: `test/thread-record-owner.test.ts` holds that.
//
// The file is written only through `DataFolder` and read once, when the part starts, as the keys are. A thread past
// its lifetime takes no replies, so its count is dropped with the next write.
import { createHmac, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { sameData } from "../../shared/same-data";
import { REPLY_LIMIT } from "../../shared/switchboard/rpc";
import type { DataFolder } from "../data-dir";
import { HEX_32 } from "./key-folder";
import { THREAD_LIFETIME_MS, type BadgeKey } from "./keys";
import { checkFolder, readPrivateFile } from "./private-file";
import { storeError, threadStateError } from "./texts";

// ---- The record ----

/** The metadata key a thread record is kept under. Only this module and the tests' one helper name it. */
export const THREAD_KEY = "switchboard/thread";

/**
 * A thread record's fields: kept in the metadata of the agent a message started, not in a store of the
 * plugin. The holder is not stored: it is the agent the record sits on.
 */
export interface ThreadFields {
  v: 1;
  /** The agent that sent the message; replies go there. */
  fromAgent: string;
  /** Paseo project IDs. */
  fromProject: string;
  toProject: string;
  /** ISO time. */
  created: string;
  /** Replies accepted so far, 0..5. */
  replies: number;
  /** Set once a reply of the holder said its work is done; absent until then, and never removed again. */
  done?: true;
}

export type ThreadRecord = ThreadFields & { mac: string };

/** What a new thread's record says beyond its version and count. */
export type NewThread = Pick<ThreadFields, "fromAgent" | "fromProject" | "toProject" | "created">;

/**
 * The one write of an agent's metadata: Paseo merges `patch` into it, a key set to null is removed. The caller puts
 * its time limit and late handling around it; the patch is this module's. The record as a plain object type (`Pick`),
 * which Paseo's JSON values take.
 */
export type MetadataWrite = (patch: Record<string, Pick<ThreadRecord, keyof ThreadRecord> | null>) => Promise<void>;

/**
 * HMAC-SHA256(secret, JSON of [v, holder, fromAgent, fromProject, toProject, created, replies]), hex; with
 * `true` appended to the array once the record is done, so a record sealed before done existed still verifies
 * and done can be neither added nor removed by anyone but the plugin.
 */
function macOf(secret: Buffer, holder: string, f: ThreadFields): string {
  const fields: unknown[] = [f.v, holder, f.fromAgent, f.fromProject, f.toProject, f.created, f.replies];
  const input = JSON.stringify(f.done === true ? [...fields, true] : fields);
  return createHmac("sha256", secret).update(input, "utf8").digest("hex");
}

/**
 * The record for the agent `holder`, with its MAC, its keys in the spec's order. Exported for this module's test and
 * the tests' one helper only (`test/thread-record-owner.test.ts`); the part writes records through `ThreadState`.
 */
export function sealThread(secret: Buffer, holder: string, fields: ThreadFields): ThreadRecord {
  const { v, fromAgent, fromProject, toProject, created, replies, done } = fields;
  const plain: ThreadFields = {
    v,
    fromAgent,
    fromProject,
    toProject,
    created,
    replies,
    ...(done === true ? { done } : {}),
  };
  return { ...plain, mac: macOf(secret, holder, plain) };
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * The record `value` if it is a thread record the plugin sealed for the agent `holder`, else null:
 * the fields with their types, `replies` a whole number from 0 to 5, `done` absent or true, and a MAC that
 * verifies (constant-time). A record edited, or copied from another agent, is null. The MAC says nothing of
 * freshness: an older record sealed for the same holder (fewer replies, no `done`) verifies too, so the part reads a
 * record only through `ThreadState.held`, which counts it for no more than the part did. Exported for this module's
 * test and the tests' one helper only.
 */
export function verifyThread(secret: Buffer, holder: string, value: unknown): ThreadRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.v !== 1 || !isText(r.fromAgent) || !isText(r.fromProject) || !isText(r.toProject) || !isText(r.created))
    return null;
  if (typeof r.replies !== "number" || !Number.isInteger(r.replies) || r.replies < 0 || r.replies > REPLY_LIMIT)
    return null;
  if (r.done !== undefined && r.done !== true) return null;
  if (typeof r.mac !== "string" || !HEX_32.test(r.mac)) return null;
  const fields: ThreadFields = {
    v: 1,
    fromAgent: r.fromAgent,
    fromProject: r.fromProject,
    toProject: r.toProject,
    created: r.created,
    replies: r.replies,
    ...(r.done === true ? { done: true as const } : {}),
  };
  const expected = Buffer.from(macOf(secret, holder, fields), "hex");
  if (!timingSafeEqual(expected, Buffer.from(r.mac, "hex"))) return null;
  return { ...fields, mac: r.mac };
}

// ---- The count ----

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
  if (
    typeof file !== "object" ||
    file === null ||
    file.v !== 1 ||
    typeof file.threads !== "object" ||
    file.threads === null ||
    Array.isArray(file.threads)
  ) {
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
const kept = (entry: Counted, now: Date): boolean =>
  !(now.getTime() - Date.parse(entry.created) >= THREAD_LIFETIME_MS + KEEP_MARGIN_MS);

/** A counted reply: the record as written, or the step that failed (`record`: nothing counted; `count`: the file). */
export type CountedReply =
  { ok: true; counted: ThreadRecord } | { ok: false; step: "record" | "count"; error: unknown };

export class ThreadState {
  #threads: Map<string, Counted>;
  #queue: Promise<void> = Promise.resolve();
  readonly #data: DataFolder;
  readonly #path: string;
  readonly #key: BadgeKey;

  private constructor(data: DataFolder, key: BadgeKey, threads: Map<string, Counted>) {
    this.#data = data;
    this.#key = key;
    this.#path = join(data.dir, FOLDER, FILE);
    this.#threads = threads;
  }

  /**
   * Opens the counts in `data`'s folder `switchboard/`, with `key`'s secret for the records; none while the file does
   * not exist. Refuses, with an error of `storeError` or one from the file system, a folder or file `readPrivateFile`
   * refuses and a file that is not the counts as this module writes them.
   */
  static async open(data: DataFolder, key: BadgeKey, options: { uid?: number } = {}): Promise<ThreadState> {
    const uid = options.uid ?? process.getuid?.();
    const dir = join(data.dir, FOLDER);
    const exists = (await checkFolder(data.dir, uid, false)) && (await checkFolder(dir, uid, true));
    const path = join(dir, FILE);
    const text = exists ? await readPrivateFile(path, uid, MAX_FILE_BYTES) : null;
    return new ThreadState(data, key, text === null ? new Map() : parse(text, path));
  }

  /**
   * The thread record `metadata` (an agent's, as Paseo has it) holds for the agent `holder`, verified with the secret
   * and as fresh as the part knows it: with the higher of its replies and the part's count, and done once either says
   * so, sealed again when that differs. Null when it holds none that verifies for `holder`. A count for another thread
   * (another `created`) does not count.
   */
  held(holder: string, metadata: Readonly<Record<string, unknown>> | null | undefined): ThreadRecord | null {
    const secret = this.#key.secret;
    const record = verifyThread(secret, holder, metadata?.[THREAD_KEY]);
    if (record === null) return null;
    const counted = this.#threads.get(holder);
    if (counted === undefined || counted.created !== record.created) return record;
    const { mac: _mac, ...fields } = record;
    const done = record.done === true || counted.done;
    const merged: ThreadFields = {
      ...fields,
      replies: Math.max(record.replies, counted.replies),
      ...(done ? { done: true as const } : {}),
    };
    const sealed = sealThread(secret, holder, merged);
    return sameData(sealed, record) ? record : sealed;
  }

  /** Writes a new thread's record, sealed for the agent `holder` with no reply yet, through `write`. */
  async start(holder: string, thread: NewThread, write: MetadataWrite): Promise<void> {
    const { fromAgent, fromProject, toProject, created } = thread;
    const record = sealThread(this.#key.secret, holder, {
      v: 1,
      fromAgent,
      fromProject,
      toProject,
      created,
      replies: 0,
    });
    await write({ [THREAD_KEY]: { ...record } });
  }

  /**
   * Counts a reply of `holder` on its record `record` (as `held` read it): sealed again with one reply more, written
   * through `write`, then counted here (`#count`) at `clock()`, read once the write is done. A failure after the write
   * costs a reply but can never let one more through, and a record the agent puts back later counts for no more than
   * this count. A record write that fails counts nothing (`record`); a count whose file write fails still counts in
   * memory (`count`).
   */
  async countReply(
    holder: string,
    record: ThreadRecord,
    write: MetadataWrite,
    clock: () => Date,
  ): Promise<CountedReply> {
    const { mac: _mac, ...fields } = record;
    const counted = sealThread(this.#key.secret, holder, {
      ...fields,
      replies: record.replies + 1,
    });
    try {
      await write({ [THREAD_KEY]: { ...counted } });
    } catch (error) {
      return { ok: false, step: "record", error };
    }
    try {
      await this.#count(holder, counted, clock());
    } catch (error) {
      return { ok: false, step: "count", error };
    }
    return { ok: true, counted };
  }

  /**
   * Notes that `holder`'s work on its thread `record` (as counted) is done, at `clock()`: no write in Paseo, as every
   * reader of the record goes through `held`. Rejects when the file can't be written; it holds in memory then, as a count.
   */
  markDone(holder: string, record: ThreadRecord, clock: () => Date): Promise<void> {
    return this.#count(holder, { ...record, done: true }, clock());
  }

  /** Removes the record from an agent's metadata through `write` (that agent's); without it the agent can never reply. */
  async remove(write: MetadataWrite): Promise<void> {
    await write({ [THREAD_KEY]: null });
  }

  /**
   * Counts `fields` for `holder` once its record went into Paseo: its replies, and done once it says so. Counts never
   * go down: a lower one keeps the part's. Counts past their thread's lifetime at `now` are dropped; one more thread
   * than `MAX_THREADS` is refused. Changes run one after another. The count in memory changes before the file is
   * written, so a write that fails still counts until the plugin starts again; the next write that lands holds it.
   */
  #count(holder: string, fields: ThreadFields, now: Date): Promise<void> {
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
