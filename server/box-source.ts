import type { BoxesResult } from "../shared/rpc";
import type { BoxCommand, RunLimits } from "./box-command";
import { CONTAINERFILE_UNREAD, type CurrentImage } from "./box-image";
import { logLine, outside, type LogText } from "./log-text";
import { boxListFromPodman, PODMAN_LIST_ARGV } from "./podman-boxes";
import { podmanExit } from "./podman-exit";
import { SharedRead } from "./shared-read";
import { wallMs } from "./time";

/** How long a run may take; then its process group is killed. After a normal end nothing is killed. */
export const BOX_TIMEOUT_MS = 5_000;
/** The most output read from one run; more and the run fails. */
export const MAX_BOX_OUTPUT_BYTES = 1 << 20;

export interface BoxSourceOptions {
  /** The one runner of Podman, shared with the actions; it holds the stop check. */
  command: BoxCommand;
  /**
   * The id of the image a box has to run from to be up to date (`BoxImage.currentId`); null when no box is, as
   * without this. With why to `failed`: undefined when Podman did not say, and then there is no list either;
   * `CONTAINERFILE_UNREAD` when only that is not known, and then the list calls no box out of date.
   */
  currentImage?: (failed: (why: LogText) => void) => Promise<CurrentImage>;
  /** The path a box has the proxy's CA at when it is made now (`BuiltInBoxes.caPath`); null when it would get none. */
  caPath?: () => Promise<string | null>;
  log: (text: LogText) => void;
  now?: () => number;
  /** Replaces the 5 s limit of a run, for tests. */
  timeoutMs?: number;
}

/**
 * The box list: runs Podman's list through the one runner (`server/box-command.ts`, `server/podman-boxes.ts`), reading
 * at most 1 MiB of its output, for at most 5 s. A failure is no list and one log line with the reason, Podman's own from
 * its error output for an exit other than 0 (`podmanExit`); the same line again only once a list came in between. What
 * the list holds reaches the answer only as its checked fields, and never the log.
 */
export class BoxSource {
  private readonly shared = new SharedRead(() => this.run());
  private readonly now: () => number;
  /** The log line of the last read, when that failed. */
  private failed: LogText | null = null;

  constructor(private readonly options: BoxSourceOptions) {
    this.now = options.now ?? wallMs;
  }

  /** A fresh list: calls at the same time share a run, never one that began before they asked. */
  read(): Promise<
    Omit<
      BoxesResult,
      | "jobs"
      | "starter"
      | "image"
      | "attachmentsOld"
      | "homesWithoutRecord"
      | "updates"
      | "weekly"
      | "memory"
      | "idleStopped"
      | "projectOwners"
    >
  > {
    return this.shared.latest();
  }

  private async run(): Promise<
    Omit<
      BoxesResult,
      | "jobs"
      | "starter"
      | "image"
      | "attachmentsOld"
      | "homesWithoutRecord"
      | "updates"
      | "weekly"
      | "memory"
      | "idleStopped"
      | "projectOwners"
    >
  > {
    const checkedAt = new Date(this.now()).toISOString();
    const { command } = this.options;
    const log = (line: LogText) => {
      // A list is read every minute: a failure that lasts is said once. A stop comes once, and each read says it.
      if (line !== this.failed || command.stopping) this.options.log(line);
      this.failed = line;
    };
    const previewBase = command.previewBase();
    const none = { available: false, boxes: [], skipped: 0, caMissing: [], checkedAt, previewBase };
    const limits: RunLimits = {
      timeoutMs: this.options.timeoutMs ?? BOX_TIMEOUT_MS,
      maxBytes: MAX_BOX_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: true,
    };
    // Through the one runner, so the stop ends it and starts none once it has begun.
    const outcome = await command.podman(PODMAN_LIST_ARGV, limits);
    // No Podman on the PATH: the overview is off, which is no fault worth a log line on every look.
    if (!outcome.ok && outcome.kind === "unavailable") return none;
    if (!outcome.ok) {
      // One line, also for a refused program (B26).
      log(logLine`box list: ${outcome.reason}`);
      return none;
    }
    if (outcome.code !== 0) {
      log(logLine`box list: ${podmanExit(outcome)}`);
      return none;
    }
    let unread = logLine`box list: the box image could not be read`;
    const image =
      this.options.currentImage === undefined
        ? null
        : await this.options.currentImage((why) => (unread = logLine`${unread} (${why})`));
    if (image === undefined) {
      // Not known is not out of date: without it every box would ask to be set up again.
      if (!command.stopping) log(unread);
      return none;
    }
    const containerfileUnread = image === CONTAINERFILE_UNREAD;
    const ca = (await this.options.caPath?.()) ?? null;
    const list = boxListFromPodman(outcome.stdout, previewBase, containerfileUnread ? undefined : image, ca);
    if (!list.ok) {
      log(logLine`box list: ${outside(list.reason)}`);
      return none;
    }
    // The file may be unreadable for long: the boxes are listed all the same, and the log says so once.
    if (containerfileUnread) log(unread);
    else this.failed = null;
    return {
      available: true,
      boxes: list.boxes,
      skipped: list.skipped,
      caMissing: list.caMissing,
      checkedAt,
      previewBase,
    };
  }
}
