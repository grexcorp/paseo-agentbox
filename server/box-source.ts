import { parseBoxList } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import { BOX_LIST_ARGV, NOT_ABSOLUTE, type BoxCommand } from "./box-command";
import { SharedRead } from "./shared-read";

/** How long a run may take; then the program and everything it started are killed. */
export const BOX_TIMEOUT_MS = 5_000;
/** The most output read from one run; more and the run fails. */
export const MAX_BOX_OUTPUT_BYTES = 1 << 20;

export interface BoxSourceOptions {
  /** The one runner of the box command, shared with the actions; it holds the stop check. */
  command: BoxCommand;
  log: (message: string) => void;
  now?: () => number;
  /** Replaces the 5 s limit of a run, for tests. */
  timeoutMs?: number;
}

/**
 * The box list: runs the box command (`server/box-command.ts`) with `ls --json`, reading at most
 * 1 MiB of its output and not its error output, for at most 5 s. A failure is one log line with
 * the reason; the program's output never reaches the log or the answer.
 */
export class BoxSource {
  private readonly shared = new SharedRead(() => this.run());
  private readonly now: () => number;

  constructor(private readonly options: BoxSourceOptions) {
    this.now = options.now ?? Date.now;
  }

  /** A fresh list: calls at the same time share a run, never one that began before they asked. */
  read(): Promise<Omit<BoxesResult, "jobs">> {
    return this.shared.latest();
  }

  private async run(): Promise<Omit<BoxesResult, "jobs">> {
    const checkedAt = new Date(this.now()).toISOString();
    const none = { available: false, boxes: [], skipped: 0, checkedAt };
    const { command, log } = this.options;
    const program = command.program();
    // Not set: the overview is off, which is no fault worth a log line on every look.
    if (!program.ok && program.reason === "unset") return none;
    if (!program.ok) {
      log(`box command: ${NOT_ABSOLUTE}`);
      return none;
    }
    const outcome = await command.run(BOX_LIST_ARGV, {
      timeoutMs: this.options.timeoutMs ?? BOX_TIMEOUT_MS,
      maxBytes: MAX_BOX_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: false,
    });
    if (!outcome.ok) {
      log(`box command: ${outcome.reason}`);
      return none;
    }
    if (outcome.code !== 0) {
      log(`box command: exit ${outcome.code}`);
      return none;
    }
    const list = parseBoxList(outcome.stdout);
    if (!list.ok) {
      log(`box command: ${list.reason}`);
      return none;
    }
    return { available: true, boxes: list.boxes, skipped: list.skipped, checkedAt };
  }
}
