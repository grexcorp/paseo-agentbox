// The Switchboard part's keys, and the signatures made with them: this module alone reads and writes the
// secret and the SHA-256 hash of the service token, and makes and checks badges and schedule marks (thread MACs are
// `thread-state.ts`'s, which holds the thread record). Inputs and outputs are byte-identical to Switchboard's
// (`server/badge.ts`, `server/agent-schedules.ts`), so agents that run during the switch keep working;
// `test/sb-keys.test.ts` holds the vectors.
//
// The files sit in `<data dir>/switchboard/` and are read and written only through `KeyFolder` (`key-folder.ts`),
// which writes them only for a first start's secret or after the change's `KeyCheck`. They are read once at the
// start, so the hooks can compute badges without waiting. Every change but a first start's carries the decision it
// rests on (`KeyCheck`), which the folder runs when the change's turn in the queue comes, right before its files.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { THREAD_DAYS } from "../../shared/switchboard/rpc";
import { type KeyCheck, type KeyFolder } from "./key-folder";
import { storeError } from "./texts";

export type { KeyCheck } from "./key-folder";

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
  return createHmac("sha256", key.secret)
    .update(JSON.stringify(["badge", agentId]), "utf8")
    .digest("hex");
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

/** How long a thread takes replies, from the message. */
export const THREAD_LIFETIME_MS = THREAD_DAYS * 24 * 60 * 60 * 1000;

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
  return createHmac("sha256", secret)
    .update(JSON.stringify(["schedule-mark", projectId, random, expiry]), "utf8")
    .digest("hex")
    .slice(0, 16);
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
export function agentScheduleOf<Listed extends { readonly name: string | null }>(
  secret: Buffer,
  listed: Listed,
): MarkedSchedule<Listed> | null {
  const found = MARK_IN_NAME.exec(listed.name ?? "");
  if (found === null) return null;
  const [, projectId, random, expiry, signed] = found as unknown as [string, string, string, string, string];
  const expected = Buffer.from(signature(secret, projectId, random, expiry), "utf8");
  if (!timingSafeEqual(expected, Buffer.from(signed, "utf8"))) return null;
  const expiresAt = new Date(Number(expiry));
  if (Number.isNaN(expiresAt.getTime())) return null;
  return { listed, projectId, random, expiresAt: expiresAt.toISOString() };
}

// ---- The keys ----

/**
 * The secret and the token hash, held in memory once read. Neither shows when the keys are logged,
 * inspected or turned into JSON; what they hand out is a copy. Changes run one after another, so the
 * files of one never interleave with another's, and the values held change only once the files landed.
 */
export class SwitchboardKeys implements BadgeKey {
  #secretHex: string;
  #tokenHashHex: string | null;
  #queue: Promise<void> = Promise.resolve();
  readonly #folder: KeyFolder;

  private constructor(folder: KeyFolder, secretHex: string, tokenHashHex: string | null) {
    this.#folder = folder;
    this.#secretHex = secretHex;
    this.#tokenHashHex = tokenHashHex;
  }

  /**
   * Opens the keys in `folder` (`KeyFolder.open`), creating the secret on first start, as the files of `options.uid`
   * (default: the process's).
   */
  static async open(folder: KeyFolder, options: { uid?: number } = {}): Promise<SwitchboardKeys> {
    const { secretHex, tokenHashHex } = await folder.open(options.uid ?? process.getuid?.());
    return new SwitchboardKeys(folder, secretHex, tokenHashHex);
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
      await this.#folder.write(check, { secretHex: this.#secretHex, tokenHashHex: hex }, { secret: false });
      this.#tokenHashHex = hex;
    });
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
