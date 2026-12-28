// Which process of the plugin has the queue's file: one alone, also while a reload starts the new process before the
// old one has ended (invariant Q17). Each writes a file of its own into `<data dir>/queue-holders/`
// that names its process as the lock files of the boxes do (`lock-reader.mjs`: pid and start time), and only then
// reads the others. So of two at the same time at least one sees the other, and who sees a live one gives way: it
// takes its own file back and tries again later. A process that was killed holds nothing, whatever it left there.
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { DataFolder } from "../data-dir";
import { holderOf, holds } from "../lock-reader.mjs";
import { checkFolder, readPrivateFile } from "../switchboard/private-file";

const FOLDER = "queue-holders";
/** The files only the process that has the queue writes. */
export const QUEUE_FILES = { folder: "queue", queue: "queue.json", settings: "settings.json" } as const;
/** A file of a process; one cut off while it was written has another name. */
const NAME = /^[0-9a-f-]{36}$/;
const MAX_BYTES = 200;

export interface HolderOptions {
  uid?: number;
  /** This process as its file names it, null when the system doesn't say. */
  me?: () => string | null;
  /** Whether the content of a file names a live process. */
  alive?: (text: string) => boolean;
}

export class QueueHolder {
  readonly #data: DataFolder;
  readonly #uid: number | undefined;
  readonly #me: () => string | null;
  readonly #alive: (text: string) => boolean;
  readonly #name = randomUUID();
  #held = false;
  #released = false;
  #taking: Promise<boolean> | null = null;

  constructor(data: DataFolder, options: HolderOptions = {}) {
    this.#data = data;
    this.#uid = options.uid ?? process.getuid?.();
    this.#me = options.me ?? (() => holderOf(process.pid));
    this.#alive = options.alive ?? holds;
  }

  /** Whether this process has the queue's file now, without asking for it. */
  get held(): boolean {
    return this.#held;
  }

  /**
   * Whether this process has the queue's file, from now until `release`. Asked again while a try is under way it
   * joins that one, so one that takes long counts once it is done.
   */
  take(): Promise<boolean> {
    if (this.#released) return Promise.resolve(false);
    if (this.#held) return Promise.resolve(true);
    this.#taking ??= this.#take().finally(() => (this.#taking = null));
    return this.#taking;
  }

  /** Gives the file up, for good. Called once nothing of this process writes it or the settings any more. */
  async release(): Promise<void> {
    this.#released = true;
    await this.#taking?.catch(() => false);
    if (!this.#held) return;
    this.#held = false;
    await this.#data.remove(this.#path(this.#name));
  }

  #path(name: string): string {
    return join(this.#data.dir, FOLDER, name);
  }

  async #take(): Promise<boolean> {
    const me = this.#me();
    if (me === null) throw new Error("the system doesn't say which process this is");
    await this.#data.write(this.#path(this.#name), me, 0o600);
    const dead: string[] = [];
    for (const path of await this.#others()) {
      const text = await readPrivateFile(path, this.#uid, MAX_BYTES);
      if (text !== null && this.#alive(text)) {
        await this.#data.remove(this.#path(this.#name));
        return false;
      }
      dead.push(path);
    }
    this.#held = true;
    // What is left there names no live process, now or later.
    if (dead.length > 0) await this.#data.remove(...dead).catch(() => undefined);
    // Nor is any other process at a write of the queue's files: what one cut off left beside them, the tasks' texts in
    // it, goes.
    const { folder, queue, settings } = QUEUE_FILES;
    const files = [queue, settings].map((name) => join(this.#data.dir, folder, name));
    await this.#data.removeCutOff(files).catch(() => undefined);
    return true;
  }

  async #others(): Promise<string[]> {
    const folder = join(this.#data.dir, FOLDER);
    await checkFolder(folder, this.#uid, true);
    const names = await readdir(folder);
    return names.filter((name) => NAME.test(name) && name !== this.#name).map((name) => this.#path(name));
  }
}
