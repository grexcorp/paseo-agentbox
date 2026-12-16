// The Switchboard part's keys, and every signature made with them: this module alone reads and writes the
// secret and the SHA-256 hash of the service token, and makes and checks badges, thread MACs and schedule
// marks. Inputs and outputs are byte-identical to Switchboard's (`server/badge.ts`, `server/thread.ts`,
// `server/agent-schedules.ts`), so agents that run during the switch keep working; `test/sb-keys.test.ts`
// holds the vectors.
//
// The files sit in `<data dir>/switchboard/`: `secret` and `token-sha256` (64 hex digits each, as Switchboard
// keeps them; no `token-sha256` while no token is set) and `fingerprint`, a SHA-256 of the two, written with
// every change in one `writeTogether` and checked on every open, so a set whose change was cut off between
// its files is refused rather than used. They are written only through `DataFolder` (folder 0700, files
// 0600). They are read once at the start, so the hooks can compute badges without waiting. Every change but a
// first start's carries the decision it rests on (`KeyCheck`) and runs it when its turn in the queue comes, right
// before its files (`writeSet`).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { REPLY_LIMIT, THREAD_DAYS } from "../../shared/switchboard/rpc";
import type { DataFolder, FileWrite } from "../data-dir";
import { checkFolder, readPrivateFile } from "./private-file";
import { storeError } from "./texts";

const FOLDER = "switchboard";
const SECRET_FILE = "secret";
const TOKEN_HASH_FILE = "token-sha256";
const FINGERPRINT_FILE = "fingerprint";
const HEX_32 = /^[0-9a-f]{64}$/;
/** What a key file may hold at most; anything larger is malformed and not read further. */
const MAX_FILE_BYTES = 64;

/** A key file of `uid` (`readPrivateFile`), null when it does not exist; content that is not 64 lower-case hex digits is refused. */
async function readKeyFile(path: string, uid: number | undefined): Promise<string | null> {
  const content = await readPrivateFile(path, uid, MAX_FILE_BYTES);
  if (content !== null && !HEX_32.test(content)) throw storeError.malformed(path);
  return content;
}

// ---- Badges and the service token ----

/** The environment variable that carries an agent's badge. */
export const BADGE_VARIABLE = "SWITCHBOARD_BADGE";

export interface BadgeKey {
  readonly secret: Buffer;
}

export function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

/**
 * `HMAC-SHA256(secret, JSON.stringify(["badge", agentId]))`, hex. Synchronous. The tag `"badge"` keeps
 * badges apart from the other signatures made with the secret.
 */
export function badgeFor(key: BadgeKey, agentId: string): string {
  return createHmac("sha256", key.secret).update(JSON.stringify(["badge", agentId]), "utf8").digest("hex");
}

/** Whether `presented` is `expected`, compared in constant time over their digests, so any lengths compare. */
function sameText(presented: string, expected: string): boolean {
  return timingSafeEqual(sha256(presented), sha256(expected));
}

/** Whether `presented` is the badge of `agentId`. */
export function badgeMatches(key: BadgeKey, agentId: string, presented: string): boolean {
  return sameText(presented, badgeFor(key, agentId));
}

/** Whether the presented token hashes to the stored hash. False when no hash is stored. */
export function tokenMatches(storedHash: Buffer | null, presented: string): boolean {
  if (storedHash === null || storedHash.length !== 32) return false;
  return timingSafeEqual(sha256(presented), storedHash);
}

// ---- Thread records ----

/** The metadata key a thread record is kept under. */
export const THREAD_KEY = "switchboard/thread";

/** How long a thread takes replies, from the message. */
export const THREAD_LIFETIME_MS = THREAD_DAYS * 24 * 60 * 60 * 1000;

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

/** The record for the agent `holder`, with its MAC, its keys in the spec's order. */
export function sealThread(secret: Buffer, holder: string, fields: ThreadFields): ThreadRecord {
  const { v, fromAgent, fromProject, toProject, created, replies, done } = fields;
  const plain: ThreadFields = { v, fromAgent, fromProject, toProject, created, replies, ...(done === true ? { done } : {}) };
  return { ...plain, mac: macOf(secret, holder, plain) };
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * The record `value` if it is a thread record the plugin sealed for the agent `holder`, else null:
 * the fields with their types, `replies` a whole number from 0 to 5, `done` absent or true, and a MAC that
 * verifies (constant-time). A record edited, or copied from another agent, is null. The MAC says nothing of
 * freshness: an older record sealed for the same holder (fewer replies, no `done`) verifies too, so a decision
 * takes the record through `ThreadState.fresh` (`thread-state.ts`), which counts it for no more than the part did.
 */
export function verifyThread(secret: Buffer, holder: string, value: unknown): ThreadRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.v !== 1 || !isText(r.fromAgent) || !isText(r.fromProject) || !isText(r.toProject) || !isText(r.created)) return null;
  if (typeof r.replies !== "number" || !Number.isInteger(r.replies) || r.replies < 0 || r.replies > REPLY_LIMIT) return null;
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

// ---- Schedule marks ----

/** A project ID as a mark can carry it: ASCII digits, lower-case letters and `_` (Paseo's are `prj_` and 16 hex digits). */
const MARK_PROJECT = /^[0-9a-z_]{1,64}$/;

/**
 * A mark at the end of a schedule's name, after " #": the project ID, a random value (16 hex digits),
 * the requested expiry (ms since 1970, decimal) and the signature (16 hex digits), separated by full
 * stops. Only ASCII digits, lower-case letters, `_`, `#` and `.`, ending in a hex digit, so trimming
 * and encoding cannot change it. A mark without the project does not match.
 */
export const MARK_IN_NAME = / #([0-9a-z_]{1,64})\.([0-9a-f]{16})\.([1-9][0-9]{0,15})\.([0-9a-f]{16})$/;

/** Whether a mark can carry `projectId`; a create for any other project is refused, as its schedule would be no agent schedule. */
export function canMark(projectId: string): boolean {
  return MARK_PROJECT.test(projectId);
}

/** The signature of a mark: HMAC-SHA256 with the secret over the project, the random value and the expiry, 16 hex digits. */
export function signature(secret: Buffer, projectId: string, random: string, expiry: string): string {
  return createHmac("sha256", secret).update(JSON.stringify(["schedule-mark", projectId, random, expiry]), "utf8").digest("hex").slice(0, 16);
}

/**
 * A new mark for one create in `projectId` that expires at `expiresAt`:
 * `<project ID>.<random>.<expiry in ms>.<signature>`. Only for a project `canMark` accepts.
 */
export function newMark(secret: Buffer, projectId: string, expiresAt: Date): { mark: string; random: string } {
  const random = randomBytes(8).toString("hex");
  const expiry = String(expiresAt.getTime());
  return { mark: `${projectId}.${random}.${expiry}.${signature(secret, projectId, random, expiry)}`, random };
}

/** A schedule whose mark verifies: Paseo's row, the project the mark names, its random value and its expiry. */
export interface MarkedSchedule<Listed> {
  listed: Listed;
  /** The project the mark names and was signed for: the project the schedule belongs to. */
  projectId: string;
  random: string;
  /** ISO time of the requested expiry, on the plugin's clock; Paseo's own is a few seconds later. */
  expiresAt: string;
}

/**
 * The schedule as an agent schedule, whatever its status: its name ends in a mark whose signature
 * verifies for the project the mark names. Null for any other name.
 */
export function agentScheduleOf<Listed extends { readonly name: string | null }>(secret: Buffer, listed: Listed): MarkedSchedule<Listed> | null {
  const found = MARK_IN_NAME.exec(listed.name ?? "");
  if (found === null) return null;
  const [, projectId, random, expiry, signed] = found as unknown as [string, string, string, string, string];
  const expected = Buffer.from(signature(secret, projectId, random, expiry), "utf8");
  if (!timingSafeEqual(expected, Buffer.from(signed, "utf8"))) return null;
  const expiresAt = new Date(Number(expiry));
  if (Number.isNaN(expiresAt.getTime())) return null;
  return { listed, projectId, random, expiresAt: expiresAt.toISOString() };
}

// ---- The files ----

/** The fingerprint of a set: a SHA-256 of the secret and the token hash, or the word `none` while no hash is set. */
function fingerprintOf(secretHex: string, tokenHashHex: string | null): string {
  return createHash("sha256").update(`${secretHex}\n${tokenHashHex ?? "none"}`, "utf8").digest("hex");
}

/**
 * The decision a change of the keys rests on: it reads what the change needs (the settings) and throws to refuse
 * it. A change runs it when its turn comes, right before its files are written, so a wait for the changes queued
 * before it counts as a wait like any other (docs/invariants/switchboard-keys.md SK7).
 */
export type KeyCheck = () => Promise<void>;

/**
 * The secret and the token hash, held in memory once read. Neither shows when the keys are logged,
 * inspected or turned into JSON; what they hand out is a copy. Changes run one after another, so the
 * files of one never interleave with another's, and the values held change only once the files landed.
 */
export class SwitchboardKeys implements BadgeKey {
  #secretHex: string;
  #tokenHashHex: string | null;
  #queue: Promise<void> = Promise.resolve();
  readonly #data: DataFolder;
  readonly #dir: string;

  private constructor(data: DataFolder, secretHex: string, tokenHashHex: string | null) {
    this.#data = data;
    this.#dir = join(data.dir, FOLDER);
    this.#secretHex = secretHex;
    this.#tokenHashHex = tokenHashHex;
  }

  /**
   * Opens the keys in `data`'s folder `switchboard/`, creating the secret (32 random bytes) on first start.
   * Refuses, with an error of `storeError` or one from the file system, a symlink, a folder or file of
   * another user than `options.uid` (default: the process's), a malformed file, and a secret whose
   * fingerprint is missing or does not match. A missing secret starts afresh: a token hash left without it
   * is removed first, so no token set for another secret counts.
   */
  static async open(data: DataFolder, options: { uid?: number } = {}): Promise<SwitchboardKeys> {
    const uid = options.uid ?? process.getuid?.();
    const dir = join(data.dir, FOLDER);
    const exists = (await checkFolder(data.dir, uid, false)) && (await checkFolder(dir, uid, true));
    const read = (name: string) => (exists ? readKeyFile(join(dir, name), uid) : Promise.resolve(null));
    const secret = await read(SECRET_FILE);
    const tokenHash = await read(TOKEN_HASH_FILE);
    const fingerprint = await read(FINGERPRINT_FILE);
    if (secret === null) {
      if (tokenHash !== null) await data.remove(join(dir, TOKEN_HASH_FILE));
      const fresh = randomBytes(32).toString("hex");
      await data.writeTogether(filesOf(dir, fresh, null));
      return new SwitchboardKeys(data, fresh, null);
    }
    if (fingerprint !== fingerprintOf(secret, tokenHash)) throw storeError.mismatch(dir);
    return new SwitchboardKeys(data, secret, tokenHash);
  }

  /** 32 random bytes; the key for badges, thread records and marks. Never logged. */
  get secret(): Buffer {
    return Buffer.from(this.#secretHex, "hex");
  }

  /** The stored SHA-256 of the service token, or null when none is set. */
  tokenHash(): Buffer | null {
    return this.#tokenHashHex === null ? null : Buffer.from(this.#tokenHashHex, "hex");
  }

  /** Stores the hash of a new service token, replacing the old one, once `check` allows it when its turn comes. */
  setTokenHash(hash: Buffer, check: KeyCheck): Promise<void> {
    if (hash.length !== 32) return Promise.reject(storeError.notStorable("token hash"));
    const hex = hash.toString("hex");
    return this.#change(async () => {
      await writeSet(this.#data, this.#dir, check, this.#secretHex, hex, { secret: false });
      this.#tokenHashHex = hex;
    });
  }

  /**
   * Replaces both values with Switchboard's (task 10's takeover): the secret and the token hash (null: none)
   * as 64 lower-case hex digits each, once `check` allows it when its turn comes. Allowed only while the part is
   * inactive; `check` asks.
   */
  importFrom(secretHex: string, tokenHashHex: string | null, check: KeyCheck): Promise<void> {
    const refused = notImportable(secretHex, tokenHashHex);
    if (refused !== null) return Promise.reject(refused);
    return this.#change(async () => {
      await writeSet(this.#data, this.#dir, check, secretHex, tokenHashHex);
      this.#secretHex = secretHex;
      this.#tokenHashHex = tokenHashHex;
    });
  }

  /**
   * Writes Switchboard's values over keys `open` refused (task 10's way back, for keys that do not belong
   * together), once `check` allows it, and returns them, held: the same files and checks as `importFrom`, without
   * opening what is there. Allowed only while the part is inactive and holds no keys; `check` asks.
   */
  static async replace(data: DataFolder, secretHex: string, tokenHashHex: string | null, check: KeyCheck): Promise<SwitchboardKeys> {
    const refused = notImportable(secretHex, tokenHashHex);
    if (refused !== null) throw refused;
    await writeSet(data, join(data.dir, FOLDER), check, secretHex, tokenHashHex);
    return new SwitchboardKeys(data, secretHex, tokenHashHex);
  }

  /** Nothing of the values, whatever turns the keys into text. */
  toJSON(): Record<string, never> {
    return {};
  }

  toString(): string {
    return "SwitchboardKeys";
  }

  #change(work: () => Promise<void>): Promise<void> {
    const done = this.#queue.then(work);
    this.#queue = done.catch(() => undefined);
    return done;
  }
}

/** Why the values cannot be taken over (each 64 lower-case hex digits, the token hash or null), or null. */
function notImportable(secretHex: string, tokenHashHex: string | null): Error | null {
  if (!HEX_32.test(secretHex)) return storeError.notStorable("secret");
  if (tokenHashHex !== null && !HEX_32.test(tokenHashHex)) return storeError.notStorable("token hash");
  return null;
}

/**
 * Writes a set into `dir` once `check` allowed it, with nothing else awaited between the check's end and the write:
 * a token hash left from before removed first when there is none; the secret's file left as it is without `secret`.
 * Every change of the keys but a first start's (`open`) writes through here.
 */
async function writeSet(
  data: DataFolder,
  dir: string,
  check: KeyCheck,
  secretHex: string,
  tokenHashHex: string | null,
  { secret = true } = {},
): Promise<void> {
  await check();
  if (tokenHashHex === null) await data.remove(join(dir, TOKEN_HASH_FILE));
  await data.writeTogether(filesOf(dir, secretHex, tokenHashHex, { secret }));
}

/**
 * The files of a set (without the secret's when `secret` is false, as it stays), the fingerprint first: a
 * change cut off after it leaves a set that does not match it.
 */
function filesOf(dir: string, secretHex: string, tokenHashHex: string | null, { secret = true } = {}): FileWrite[] {
  return [
    { path: join(dir, FINGERPRINT_FILE), content: fingerprintOf(secretHex, tokenHashHex), mode: 0o600 },
    ...(secret ? [{ path: join(dir, SECRET_FILE), content: secretHex, mode: 0o600 }] : []),
    ...(tokenHashHex === null ? [] : [{ path: join(dir, TOKEN_HASH_FILE), content: tokenHashHex, mode: 0o600 }]),
  ];
}
