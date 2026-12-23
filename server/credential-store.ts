import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Settings } from "../shared/settings";
import { readCredentialFiles, type CredentialPair } from "./credentials";
import type { DataFolder } from "./data-dir";
import { logLine, outside } from "./log-text";
import { RpcError } from "./stop";
import { wallMs } from "./time";

/** Printable ASCII without spaces: what Infisical hands out as client ID and secret. */
const VALUE = /^[\x21-\x7e]+$/;

export interface StoredCredentials {
  clientIdFile: string;
  clientSecretFile: string;
  storedAt: string;
}

/**
 * Keeps the identity's client ID and secret that were entered in the app, as two files only the
 * daemon user can read. Values go in and never come back out; callers get paths and a date.
 */
export class CredentialStore {
  readonly dir: string;
  readonly clientIdFile: string;
  readonly clientSecretFile: string;
  /** A hash of the pair as stored together, never the values themselves. */
  readonly fingerprintFile: string;

  /** `now`: the wall clock the time a pair was stored is read from (the plugin's, `wallMs` by default). */
  constructor(
    private readonly folder: DataFolder,
    private readonly now: () => number = wallMs,
  ) {
    this.dir = join(folder.dir, "credentials");
    this.clientIdFile = join(this.dir, "client-id");
    this.clientSecretFile = join(this.dir, "client-secret");
    this.fingerprintFile = join(this.dir, "fingerprint");
  }

  /** The settings point at these files. */
  inUse(settings: Settings): boolean {
    return settings.clientIdFile === this.clientIdFile && settings.clientSecretFile === this.clientSecretFile;
  }

  /** Credential paths were set by hand: files the user manages, which *Store* never writes; new ones are stored beside them. */
  setByHand(settings: Settings): boolean {
    return (!!settings.clientIdFile || !!settings.clientSecretFile) && !this.inUse(settings);
  }

  /** When both files were last written, or null when one is missing. */
  async storedAt(): Promise<string | null> {
    try {
      const [a, b] = await Promise.all([stat(this.clientIdFile), stat(this.clientSecretFile)]);
      return new Date(Math.max(a.mtimeMs, b.mtimeMs)).toISOString();
    } catch {
      return null;
    }
  }

  /**
   * The values as they would be stored, trimmed; throws an `RpcError` that says so when one looks wrong. Run before
   * anything is changed, so a refused save changes nothing.
   */
  check(clientId: string, clientSecret: string): CredentialPair {
    const id = clientId.trim();
    const secret = clientSecret.trim();
    // Messages never repeat what was entered.
    if (!id || id.length > 256 || !VALUE.test(id))
      throw new RpcError(logLine`The client ID looks wrong: paste it without spaces or line breaks`);
    if (!secret || secret.length > 1024 || !VALUE.test(secret)) {
      throw new RpcError(logLine`The client secret looks wrong: paste it without spaces or line breaks`);
    }
    return { id, secret };
  }

  async save(clientId: string, clientSecret: string): Promise<StoredCredentials> {
    const { id, secret } = this.check(clientId, clientSecret);
    // The files are written first and then moved into place right after one another. A stop that
    // ends the process in between leaves a new file next to an old one; the fingerprint goes first,
    // so such a pair never matches it and is refused (`read`), as is the old pair once the new
    // fingerprint is in place.
    await this.folder.writeTogether([
      { path: this.fingerprintFile, content: fingerprint(id, secret) + "\n", mode: 0o600 },
      { path: this.clientSecretFile, content: secret + "\n", mode: 0o600 },
      { path: this.clientIdFile, content: id + "\n", mode: 0o600 },
    ]);
    return {
      clientIdFile: this.clientIdFile,
      clientSecretFile: this.clientSecretFile,
      storedAt: (await this.storedAt()) ?? new Date(this.now()).toISOString(),
    };
  }

  /**
   * Deletes both files, the fingerprint last, so a deletion cut off in between leaves a pair with
   * a file missing. Returns whether there was anything to delete.
   */
  async remove(): Promise<boolean> {
    const had = (await this.storedAt()) !== null;
    await this.folder.remove(this.clientSecretFile, this.clientIdFile, this.fingerprintFile);
    return had;
  }

  /**
   * Reads the client ID and secret the settings name. For the files stored here, refuses a pair
   * that does not match its fingerprint: one whose save or deletion was cut off. A pair without a
   * fingerprint is refused the same way: a save writes it first and a deletion removes it last, so
   * such a pair comes only from data of the old package.
   */
  async read(settings: Settings): Promise<CredentialPair> {
    const { id, secret } = await readCredentialFiles(settings);
    if (!this.inUse(settings)) return { id, secret };
    let stored: string | null;
    try {
      stored = (await readFile(this.fingerprintFile, "utf8")).trim();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
      if (code !== "ENOENT") {
        throw new RpcError(
          logLine`Cannot read the credential fingerprint file ${outside(this.fingerprintFile)} (${outside(code)})`,
        );
      }
      stored = null;
    }
    if (stored !== fingerprint(id, secret)) {
      throw new RpcError(logLine`The stored client ID and secret do not belong together; store them again`);
    }
    return { id, secret };
  }
}

function fingerprint(id: string, secret: string): string {
  return createHash("sha256").update(`${id}\n${secret}`).digest("hex");
}
