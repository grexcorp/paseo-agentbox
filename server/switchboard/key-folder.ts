// The files of the Switchboard part's keys, in `<data dir>/switchboard/`: `secret` and `token-sha256` (64 hex digits
// each, as Switchboard keeps them; no `token-sha256` while no token is set) and `fingerprint`, a SHA-256 of the two,
// written with every change in one `writeTogether` and checked on every open, so a set whose change was cut off
// between its files is refused rather than used. They are written only through `DataFolder` (folder 0700, files 0600).
//
// Beside them lies `hosts.json`, the keys of the paired hosts (`host-keys.ts`): one file of its own, so each change is
// one write, whole or not at all, and an unreadable one leaves the keys above in use.
//
// `KeyFolder` writes the keys only in two ways: a first start's secret (`open`), and a change that awaits the check it
// is handed (`KeyCheck`) right before its files (`write`, and `writeHosts` for `hosts.json`). So `keys.ts`, which gets only a `KeyFolder`, writes the keys
// only after a check: a write past `write` is a type error there. That the check is the change's own, asked at its
// turn, the tests hold; invariant SK7 names them and the gap a module with the `DataFolder` leaves.
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { DataFolder, FileWrite } from "../data-dir";
import { checkFolder, readPrivateFile } from "./private-file";
import { storeError } from "./texts";

const FOLDER = "switchboard";
const SECRET_FILE = "secret";
const TOKEN_HASH_FILE = "token-sha256";
const FINGERPRINT_FILE = "fingerprint";
const HOSTS_FILE = "hosts.json";
/** 64 lower-case hex digits: the form of each key file. */
export const HEX_32 = /^[0-9a-f]{64}$/;
/** What a key file may hold at most; anything larger is malformed and not read further. */
const MAX_FILE_BYTES = 64;
/** The largest `hosts.json` read: more than `MAX_HOSTS` entries at their longest take (`host-keys.ts`). */
const MAX_HOSTS_FILE_BYTES = 256 * 1024;

/**
 * The decision a change of the keys rests on: it reads what the change needs (the settings) and throws to refuse
 * it. A change runs it when its turn comes, right before its files are written, so a wait for the changes queued
 * before it counts as a wait like any other (invariant SK7).
 */
export type KeyCheck = () => Promise<void>;

/** The values of a set of keys: the secret and the token hash (null: none), 64 lower-case hex digits each. */
export interface KeySet {
  secretHex: string;
  tokenHashHex: string | null;
}

/** A key file of `uid` (`readPrivateFile`), null when it does not exist; content that is not 64 lower-case hex digits is refused. */
async function readKeyFile(path: string, uid: number | undefined): Promise<string | null> {
  const content = await readPrivateFile(path, uid, MAX_FILE_BYTES);
  if (content !== null && !HEX_32.test(content)) throw storeError.malformed(path);
  return content;
}

/** The fingerprint of a set: a SHA-256 of the secret and the token hash, or the word `none` while no hash is set. */
function fingerprintOf(secretHex: string, tokenHashHex: string | null): string {
  return createHash("sha256")
    .update(`${secretHex}\n${tokenHashHex ?? "none"}`, "utf8")
    .digest("hex");
}

/** The keys' folder `switchboard/` in the plugin's data folder; the only way to write the key files. */
export class KeyFolder {
  readonly #data: DataFolder;
  readonly #dir: string;

  private constructor(data: DataFolder) {
    this.#data = data;
    this.#dir = join(data.dir, FOLDER);
  }

  /** The keys' folder in `data`. Writes nothing. */
  static in(data: DataFolder): KeyFolder {
    return new KeyFolder(data);
  }

  /**
   * The keys in the folder, creating the secret (32 random bytes) on first start. Refuses, with an error of
   * `storeError` or one from the file system, a symlink, a folder or file of another user than `uid`, a malformed
   * file, and a secret whose fingerprint is missing or does not match. A missing secret starts afresh: a token hash
   * left without it is removed first, so no token set for another secret counts.
   */
  async open(uid: number | undefined): Promise<KeySet> {
    const dir = this.#dir;
    const exists = (await checkFolder(this.#data.dir, uid, false)) && (await checkFolder(dir, uid, true));
    const read = (name: string) => (exists ? readKeyFile(join(dir, name), uid) : Promise.resolve(null));
    const secret = await read(SECRET_FILE);
    const tokenHash = await read(TOKEN_HASH_FILE);
    const fingerprint = await read(FINGERPRINT_FILE);
    if (secret === null) {
      if (tokenHash !== null) await this.#data.remove(join(dir, TOKEN_HASH_FILE));
      const fresh = { secretHex: randomBytes(32).toString("hex"), tokenHashHex: null };
      await this.#data.writeTogether(this.#files(fresh, true));
      return fresh;
    }
    if (fingerprint !== fingerprintOf(secret, tokenHash)) throw storeError.mismatch(dir);
    return { secretHex: secret, tokenHashHex: tokenHash };
  }

  /**
   * Writes `set` once `check` allowed it, with nothing else awaited between the check's end and the write: a token
   * hash left from before removed first when there is none; the secret's file left as it is without `secret`. Every
   * change of the keys but a first start's (`open`) writes through here.
   */
  async write(check: KeyCheck, set: KeySet, { secret = true } = {}): Promise<void> {
    await check();
    if (set.tokenHashHex === null) await this.#data.remove(join(this.#dir, TOKEN_HASH_FILE));
    await this.#data.writeTogether(this.#files(set, secret));
  }

  /**
   * Deletes what a write of the keys cut off by the end of the process left beside them, last written before `before`
   * (epoch ms), as a newer one may be a write another process is still at. Refuses what `open` refuses of the folder.
   * Returns how many newer ones it left.
   */
  async removeCutOff(before: number): Promise<number> {
    const uid = process.getuid?.();
    if (!((await checkFolder(this.#data.dir, uid, false)) && (await checkFolder(this.#dir, uid, true)))) return 0;
    const files = [SECRET_FILE, TOKEN_HASH_FILE, FINGERPRINT_FILE].map((name) => join(this.#dir, name));
    return (await this.#data.removeCutOff(files, before)).left;
  }

  /**
   * What `parse` makes of `hosts.json`, null while there is none. Refuses what `open` refuses of the folder and its
   * files, and content `parse` answers null for, and leaves the file as it is. What a write cut off in the middle left
   * beside it goes first, as it holds private keys; what cannot be removed now is tried again at the next start.
   */
  async readHosts<T>(uid: number | undefined, parse: (text: string) => T | null): Promise<T | null> {
    const path = join(this.#dir, HOSTS_FILE);
    if (!((await checkFolder(this.#data.dir, uid, false)) && (await checkFolder(this.#dir, uid, true)))) return null;
    await this.#data.removeCutOff([path]).catch(() => undefined);
    const text = await readPrivateFile(path, uid, MAX_HOSTS_FILE_BYTES);
    if (text === null) return null;
    const hosts = parse(text);
    if (hosts === null) throw storeError.malformed(path);
    return hosts;
  }

  /** Writes `hosts.json` whole, in one move into place, once `check` allowed it, with nothing else awaited between. */
  async writeHosts(check: KeyCheck, content: string): Promise<void> {
    await check();
    await this.#data.write(join(this.#dir, HOSTS_FILE), content, 0o600);
  }

  /**
   * The files of a set (without the secret's when `secret` is false, as it stays), the fingerprint first: a
   * change cut off after it leaves a set that does not match it.
   */
  #files({ secretHex, tokenHashHex }: KeySet, secret: boolean): FileWrite[] {
    const dir = this.#dir;
    return [
      { path: join(dir, FINGERPRINT_FILE), content: fingerprintOf(secretHex, tokenHashHex), mode: 0o600 },
      ...(secret ? [{ path: join(dir, SECRET_FILE), content: secretHex, mode: 0o600 }] : []),
      ...(tokenHashHex === null ? [] : [{ path: join(dir, TOKEN_HASH_FILE), content: tokenHashHex, mode: 0o600 }]),
    ];
  }

  /** Nothing of the folder's data, whatever turns it into text. */
  toJSON(): Record<string, never> {
    return {};
  }
}
