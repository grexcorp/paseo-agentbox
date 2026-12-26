import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DataFolder } from "./data-dir";
import type { Registrar } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";
import { errorText, RpcError } from "./stop";

/**
 * Workspaces that get no session until someone allows them, such as ones created from a fork.
 * Paseo reports this only when the workspace is created, so the plugin keeps its own record next
 * to the workspace metadata: if one of the two writes fails, the other still holds after a restart.
 */
export class UntrustedStore {
  private readonly path: string;
  private readonly ids = new Set<string>();
  /** The workspace the record is being written without: still listed until that write landed. */
  private allowing: string | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  /** Why the record could not be read; null once it was read or found missing. */
  private loadError: LogText | null = logLine`not read yet`;

  /**
   * `owners`: the plugin's lifetime, where the store registers to have the stop wait, in its write phase (which begins
   * once the calls under way have ended), for every write they handed in, so the next start reads them.
   */
  constructor(
    private readonly folder: DataFolder,
    owners: Registrar,
  ) {
    this.path = join(folder.dir, "untrusted.json");
    owners.own("write", () => this.idle());
  }

  /** Reads the record. A record that exists but cannot be read is kept as an error, see `ready`. */
  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as unknown;
      if (!Array.isArray(raw) || raw.some((id) => typeof id !== "string"))
        throw new RpcError(logLine`not a list of workspace IDs`);
      for (const id of raw as string[]) this.ids.add(id);
      this.loadError = null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") this.loadError = null;
      else this.loadError = errorText(error);
    }
  }

  /**
   * Throws an `RpcError` that says so while the record cannot be read: a workspace it may list must not get a
   * session. Each call tries to read it again, so a passing error clears by itself.
   */
  async ready(): Promise<void> {
    if (this.loadError !== null) await this.load();
    if (this.loadError !== null) {
      throw new RpcError(
        logLine`Cannot read the list of untrusted workspaces (${outside(this.path)}: ${this.loadError}); no workspace gets a session until it can be read`,
      );
    }
  }

  has(id: string): boolean {
    return this.ids.has(id) || this.allowing === id;
  }

  add(id: string): Promise<void> {
    this.ids.add(id);
    return this.save();
  }

  /** Writes the record as it is listed here, so the file holds also what an earlier write that failed left out. */
  rewrite(): Promise<void> {
    return this.save();
  }

  async delete(id: string): Promise<void> {
    // Read first, so a later read does not bring the workspace back.
    await this.ready();
    await this.save(id);
  }

  /** Resolves once every write handed in so far has ended. */
  async idle(): Promise<void> {
    await this.chain;
  }

  /** Writes the record; without the workspace `allowed`, if listed, which stays listed here when that fails. */
  private save(allowed?: string): Promise<void> {
    const next = this.chain.then(async () => {
      // Writing before the record was read would drop the workspaces it holds.
      await this.ready();
      if (allowed !== undefined) {
        if (!this.ids.delete(allowed)) return;
        this.allowing = allowed;
      }
      try {
        await this.folder.write(this.path, JSON.stringify([...this.ids].sort()) + "\n", 0o600);
      } catch (error) {
        if (allowed !== undefined) this.ids.add(allowed);
        throw error;
      } finally {
        this.allowing = null;
      }
    });
    this.chain = next.catch(() => undefined);
    return next;
  }
}
