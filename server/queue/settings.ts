// The queue's settings: on or off, the project, the model and the mode of its chats, its limits. They are in a file of
// the plugin's own beside the queue's (`<data dir>/queue/settings.json`, folder 0700, file 0600), read and refused as
// that one is. Not in a settings document of Paseo's: a document is written by Paseo's own call, which asks nothing of
// the plugin, so whoever reaches it could turn the queue on, or set it to a mode that asks for nothing, past the checks
// each change of the queue has to pass (`calls.ts`). What reaches this file all the same: docs/security.md, "Queue of
// tasks".
//
// Read anew each time it is asked for; only changes run one after another. A change names the `revision` it was decided
// on, a hash of the file's text, so one that isn't valid can be named too and put back to the defaults.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { queueSettingsSchema, type QueueSettings } from "../../shared/queue-settings";
import { sameData } from "../../shared/same-data";
import type { DataFolder } from "../data-dir";
import { DeadlineError } from "../deadline";
import { SerialQueue } from "../host-lock";
import type { Lifetime } from "../lifetime";
import { checkFolder, readPrivateFile } from "../switchboard/private-file";
import { QUEUE_FILES } from "./holder";

const { folder: FOLDER, settings: FILE } = QUEUE_FILES;
const MAX_BYTES = 64 * 1024;
export const SETTINGS_READ_MS = 10_000;
export const SETTINGS_WRITE_MS = 10_000;

/** The settings as the file holds them; the defaults while there is none. */
export type SettingsRead =
  { status: "ready"; values: QueueSettings; revision: string } | { status: "invalid"; revision: string };

export type SettingsOutcome =
  | { is: "saved" }
  /** Decided on other settings than those there now. */
  | { is: "stale" }
  /** The write failed, or none begins while an earlier one has not ended; the old settings hold. */
  | { is: "unsaved"; error: unknown }
  /** Not known which settings hold. */
  | { is: "unknown"; error: unknown }
  | { is: "unreadable"; error: unknown }
  /** This process gives the queue up, so another one may change them. */
  | { is: "elsewhere" };

/** The names a change of the settings goes by. */
const revisionOf = (text: string | null): string =>
  text === null ? "none" : createHash("sha256").update(text, "utf8").digest("hex");

export class QueueSettingsStore {
  readonly #data: DataFolder;
  readonly #time: Pick<Lifetime, "deadline">;
  readonly #uid: number | undefined;
  readonly #turns = new SerialQueue();
  readonly #told = new Set<() => void>();
  /** The write that has not ended in time, to its end: no other one begins before it has. */
  #late: Promise<void> | null = null;
  #closed = false;

  constructor(data: DataFolder, time: Pick<Lifetime, "deadline">, uid = process.getuid?.()) {
    this.#data = data;
    this.#time = time;
    this.#uid = uid;
  }

  /** Rejects when the file is there and can't be read, or not in time. */
  async read(): Promise<SettingsRead> {
    const text = await this.#text();
    const revision = revisionOf(text);
    let value: unknown;
    try {
      value = text === null ? {} : JSON.parse(text);
    } catch {
      return { status: "invalid", revision };
    }
    const read = queueSettingsSchema.strict().safeParse(value);
    return read.success ? { status: "ready", values: read.data, revision } : { status: "invalid", revision };
  }

  /** Calls `told` after each change, also one that landed late. */
  subscribe(told: () => void): void {
    this.#told.add(told);
  }

  /**
   * Writes `next`, if the settings are still those of `revision`. Decided at its turn, so of two changes at once the
   * second is refused.
   */
  change(revision: string, next: QueueSettings): Promise<SettingsOutcome> {
    return this.#turns.run(async () => {
      if (this.#closed) return { is: "elsewhere" };
      if (this.#late !== null) return { is: "unsaved", error: new DeadlineError(SETTINGS_WRITE_MS) };
      let now: SettingsRead;
      try {
        now = await this.read();
      } catch (error) {
        return { is: "unreadable", error };
      }
      if (now.revision !== revision) return { is: "stale" };
      if (now.status === "ready" && sameData(now.values, next)) return { is: "saved" };
      return this.#write(revision, JSON.stringify(next));
    });
  }

  /** Changes nothing from the next turn on. Answers once no write is under way, one that takes too long included. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.#turns.idle();
    await this.#late;
  }

  async #write(before: string, text: string): Promise<SettingsOutcome> {
    const write = this.#data.write(join(this.#data.dir, FOLDER, FILE), text, 0o600).then(
      () => ({ is: "landed" as const }),
      (error: unknown) => ({ is: "failed" as const, error }),
    );
    const ended = await this.#time.deadline(SETTINGS_WRITE_MS).waitOnce(write, { resolve: { is: "late" as const } });
    if (ended.is === "late") {
      this.#late = write.then(() => {
        this.#late = null;
        this.#tell();
      });
      return { is: "unknown", error: new DeadlineError(SETTINGS_WRITE_MS) };
    }
    if (ended.is === "landed") {
      this.#tell();
      return { is: "saved" };
    }
    // It may have landed all the same: the file says which settings hold.
    const { error } = ended;
    this.#tell();
    const now = await this.#text().then(revisionOf, () => null);
    if (now === revisionOf(text)) return { is: "saved" };
    return now === before ? { is: "unsaved", error } : { is: "unknown", error };
  }

  #tell(): void {
    for (const told of this.#told) told();
  }

  #text(): Promise<string | null> {
    return this.#time.deadline(SETTINGS_READ_MS).waitOnce(
      async () => {
        const { dir } = this.#data;
        const folder = join(dir, FOLDER);
        const exists = (await checkFolder(dir, this.#uid, false)) && (await checkFolder(folder, this.#uid, true));
        return exists ? readPrivateFile(join(folder, FILE), this.#uid, MAX_BYTES) : null;
      },
      { reject: () => new DeadlineError(SETTINGS_READ_MS) },
    );
  }
}
