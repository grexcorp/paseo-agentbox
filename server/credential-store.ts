import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { infisicalUrlProblem, type Settings } from "../shared/settings";
import {
  expandPath,
  readCredentialFiles,
  readOwnCredentialFiles,
  type CredentialFiles,
  type CredentialPair,
} from "./credentials";
import { CUT_OFF_AFTER_MS, type DataFolder } from "./data-dir";
import { logLine, outside } from "./log-text";
import { RpcError } from "./stop";
import { wallMs } from "./time";

/** Printable ASCII without spaces: what Infisical hands out as client ID and secret. */
const VALUE = /^[\x21-\x7e]+$/;

/** In the fingerprint file, for a pair of an earlier version that belongs to no address known. */
const NO_ADDRESS = "none";

/** Scheme, host and port of an Infisical URL, spelled one way: what a stored pair belongs to. */
const addressOf = (infisicalUrl: string): string => new URL(infisicalUrl).origin;

/** The stored pair was entered for another Infisical address than the settings name, so it is not sent there. */
export class OtherAddressError extends RpcError {
  constructor() {
    super(
      logLine`The stored client ID and secret were entered for another Infisical address than the one set now; enter both again`,
    );
  }
}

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
  /**
   * Its first line is a hash of the pair as stored together, never the values themselves; its second the address the
   * pair was entered for (`addressOf`, or `NO_ADDRESS`), missing after an earlier version stored it.
   */
  readonly fingerprintFile: string;
  /** What `bindOnce` decided for a pair of an earlier version, also while it could not be written; null before. */
  private first: string | null = null;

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

  /**
   * A save or a deletion here changes the pair `settings` name: one of their paths ends at the place of a stored file,
   * by whatever link or mount of its folder. A hard link keeps its file when the one here is replaced, so it is none; a
   * path the daemon can't follow gives a login no file.
   */
  async changes(settings: Settings): Promise<boolean> {
    if (this.inUse(settings)) return true;
    for (const path of [settings.clientIdFile, settings.clientSecretFile])
      if (path !== "" && (await this.endsHere(path))) return true;
    return false;
  }

  private async endsHere(path: string): Promise<boolean> {
    try {
      const real = await realpath(expandPath(path));
      if (![this.clientIdFile, this.clientSecretFile].some((own) => basename(own) === basename(real))) return false;
      const [folder, own] = await Promise.all([dirname(real), this.dir].map((dir) => stat(dir, { bigint: true })));
      return folder!.dev === own!.dev && folder!.ino === own!.ino;
    } catch {
      return false;
    }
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

  /** The address a pair entered for `infisicalUrl` belongs to; throws an `RpcError` where that is no usable URL. */
  checkAddress(infisicalUrl: string): string {
    const problem = infisicalUrlProblem(infisicalUrl);
    if (problem !== null) throw new RpcError(logLine`The Infisical URL can't be used: ${outside(problem)}`);
    return addressOf(infisicalUrl);
  }

  /** Stores the pair for the Infisical at `infisicalUrl`, the only one it is sent to. */
  async save(clientId: string, clientSecret: string, infisicalUrl: string): Promise<StoredCredentials> {
    const { id, secret } = this.check(clientId, clientSecret);
    const address = this.checkAddress(infisicalUrl);
    // The files are written first and then moved into place right after one another. A stop that
    // ends the process in between leaves a new file next to an old one; the fingerprint goes first,
    // so such a pair never matches it and is refused (`read`), as is the old pair once the new
    // fingerprint is in place. The secret goes last, so it never has its place without the client ID it belongs to.
    await this.folder.writeTogether([
      { path: this.fingerprintFile, content: `${fingerprint(id, secret)}\n${address}\n`, mode: 0o600 },
      { path: this.clientIdFile, content: id + "\n", mode: 0o600 },
      { path: this.clientSecretFile, content: secret + "\n", mode: 0o600 },
    ]);
    // What an earlier save cut off by the end of the process left holds a secret too; a deletion tries again.
    await this.folder
      .removeCutOff([this.clientSecretFile, this.clientIdFile, this.fingerprintFile])
      .catch(() => undefined);
    return {
      clientIdFile: this.clientIdFile,
      clientSecretFile: this.clientSecretFile,
      storedAt: (await this.storedAt()) ?? new Date(this.now()).toISOString(),
    };
  }

  /**
   * Deletes what a save cut off by the end of the process left beside the files; never a file a login reads. Returns how
   * many it deleted, and how many it left because a save of another process may still be writing them.
   */
  removeCutOff(): Promise<{ removed: number; left: number }> {
    const files = [this.clientSecretFile, this.clientIdFile, this.fingerprintFile];
    return this.folder.removeCutOff(files, this.now() - CUT_OFF_AFTER_MS);
  }

  /**
   * A pair is stored and `settings` lead to neither of its files. A path that cannot be followed for another reason than
   * that nothing is there may lead to them, so it counts as one that does.
   */
  async unused(settings: CredentialFiles): Promise<boolean> {
    if ((await this.storedAt()) === null) return false;
    for (const path of [settings.clientIdFile, settings.clientSecretFile])
      if (path !== "" && (await this.mayLeadHere(path))) return false;
    return true;
  }

  /** By the file itself, not its path: a link, a hard link or a mount leads to it too. */
  private async mayLeadHere(path: string): Promise<boolean> {
    let expanded: string;
    try {
      expanded = expandPath(path);
    } catch {
      return false; // `$CREDENTIALS_DIRECTORY` is not set for the daemon: a login refuses such a path too.
    }
    try {
      const file = await stat(expanded, { bigint: true });
      for (const own of [this.clientIdFile, this.clientSecretFile]) {
        const stored = await stat(own, { bigint: true });
        if (stored.dev === file.dev && stored.ino === file.ino) return true;
      }
      return false;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      return code !== "ENOENT" && code !== "ENOTDIR";
    }
  }

  /**
   * Deletes both files, each with what a save cut off by the end of the process left beside it, and the fingerprint
   * last, so a deletion cut off in between leaves a pair with a file missing. Returns whether there was anything to delete.
   */
  async remove(): Promise<boolean> {
    const had = (await this.storedAt()) !== null;
    await this.folder.remove(this.clientSecretFile, this.clientIdFile, this.fingerprintFile);
    return had;
  }

  /**
   * Binds a pair of an earlier version, stored without an address, to the one in `settings`, the first ones read after
   * the update: until then the pair went there. Where that read failed (null) or the settings do not use the pair, its
   * address is not known, and it gets none for good; else a later change of the settings could choose it. Called with
   * every read of the settings, but only the first one decides; the later ones write what could not be written then.
   */
  async bindOnce(settings: Settings | null): Promise<void> {
    if (this.first === null) {
      const known =
        settings !== null && infisicalUrlProblem(settings.infisicalUrl) === null && (await this.named(settings));
      this.first = known ? addressOf(settings.infisicalUrl) : NO_ADDRESS;
    }
    const record = await this.record();
    if (record === null || record.address !== null) return;
    await this.folder.write(this.fingerprintFile, `${record.pair}\n${this.first}\n`, 0o600);
  }

  /** The settings name these files, also by another path to them, such as a linked home of Paseo. */
  private async named(settings: Settings): Promise<boolean> {
    if (this.inUse(settings)) return true;
    const same = async (path: string, stored: string) =>
      path !== "" && (await realpath(expandPath(path))) === (await realpath(stored));
    try {
      return (
        (await same(settings.clientIdFile, this.clientIdFile)) &&
        (await same(settings.clientSecretFile, this.clientSecretFile))
      );
    } catch {
      return false;
    }
  }

  /** The fingerprint file as read, null when there is none; `address` is null when an earlier version wrote it. */
  private async record(): Promise<{ pair: string; address: string | null } | null> {
    try {
      const [pair = "", address = ""] = (await readFile(this.fingerprintFile, "utf8")).split("\n");
      return { pair: pair.trim(), address: address.trim() || null };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
      if (code === "ENOENT") return null;
      throw new RpcError(
        logLine`Cannot read the credential fingerprint file ${outside(this.fingerprintFile)} (${outside(code)})`,
      );
    }
  }

  /**
   * Reads the client ID and secret the settings name, to be sent to the Infisical they name. Files of the user's own go
   * by `readOwnCredentialFiles`. For the files stored here, refuses a pair entered for another address, and one
   * that does not match its fingerprint: one whose save or deletion was cut off. A pair without a
   * fingerprint is refused the same way: a save writes it first and a deletion removes it last, so
   * such a pair comes only from data of the old package.
   */
  async read(settings: Settings): Promise<CredentialPair> {
    if (!(await this.named(settings))) return readOwnCredentialFiles(settings, this.folder.dir);
    const { id, secret } = await readCredentialFiles(this);
    const record = await this.record();
    if (record?.pair !== fingerprint(id, secret)) {
      throw new RpcError(logLine`The stored client ID and secret do not belong together; store them again`);
    }
    if ((record.address ?? this.first) !== addressOf(settings.infisicalUrl)) throw new OtherAddressError();
    return { id, secret };
  }
}

function fingerprint(id: string, secret: string): string {
  return createHash("sha256").update(`${id}\n${secret}`).digest("hex");
}
