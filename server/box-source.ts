import { parseBoxList } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import { BOX_LIST_ARGV, type BoxCommand, type RunLimits } from "./box-command";
import { logLine, outside, type LogText } from "./log-text";
import { SharedRead } from "./shared-read";
import { wallMs } from "./time";

/** How long a run may take; then its process group is killed. After a normal end nothing is killed. */
export const BOX_TIMEOUT_MS = 5_000;
/** The most output read from one run; more and the run fails. */
export const MAX_BOX_OUTPUT_BYTES = 1 << 20;

export interface BoxSourceOptions {
  /** The one runner of Podman, shared with the actions; it holds the stop check. */
  command: BoxCommand;
  log: (text: LogText) => void;
  now?: () => number;
  /** Replaces the 5 s limit of a run, for tests. */
  timeoutMs?: number;
}

/**
 * The box list: runs Podman's list through the one runner (`server/box-command.ts`, `server/podman-boxes.ts`), reading
 * at most 1 MiB of its output and not its error output, for at most 5 s. A failure is one log line with the reason on
 * each read and no list. Podman's output never reaches the log or the answer, only the checked fields of the list.
 */
export class BoxSource {
  private readonly shared = new SharedRead(() => this.run());
  private readonly now: () => number;

  constructor(private readonly options: BoxSourceOptions) {
    this.now = options.now ?? wallMs;
  }

  /** A fresh list: calls at the same time share a run, never one that began before they asked. */
  read(): Promise<Omit<BoxesResult, "jobs" | "starter" | "image" | "attachmentsOld">> {
    return this.shared.latest();
  }

  private async run(): Promise<Omit<BoxesResult, "jobs" | "starter" | "image" | "attachmentsOld">> {
    const checkedAt = new Date(this.now()).toISOString();
    const { command, log } = this.options;
    const previewBase = command.previewBase();
    const none = { available: false, boxes: [], skipped: 0, checkedAt, previewBase };
    const limits: RunLimits = {
      timeoutMs: this.options.timeoutMs ?? BOX_TIMEOUT_MS,
      maxBytes: MAX_BOX_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: false,
    };
    // Through the one runner, so the stop ends it and starts none once it has begun.
    const outcome = await command.run(BOX_LIST_ARGV, limits);
    // No Podman on the PATH: the overview is off, which is no fault worth a log line on every look.
    if (!outcome.ok && outcome.kind === "unavailable") return none;
    if (!outcome.ok) {
      // One line, also for a refused program (B26).
      log(logLine`box list: ${outcome.reason}`);
      return none;
    }
    if (outcome.code !== 0) {
      log(logLine`box list: exit ${outside(outcome.code)}`);
      return none;
    }
    const list = parseBoxList(outcome.stdout, previewBase);
    if (!list.ok) {
      log(logLine`box list: ${outside(list.reason)}`);
      return none;
    }
    return {
      available: true,
      boxes: list.boxes,
      skipped: list.skipped,
      checkedAt,
      previewBase,
    };
  }

}
