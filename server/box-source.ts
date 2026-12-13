import { parseProfiles, type BoxProfile } from "../shared/box-profiles";
import { parseBoxList } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import { BOX_LIST_ARGV, NOT_ABSOLUTE, PROFILES_ARGV, type BoxCommand, type RunLimits, type RunResult } from "./box-command";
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
 * The box list: runs the box command (`server/box-command.ts`) with `ls --json` and, at the same
 * time, with `profiles --json`, each reading at most 1 MiB of its output and not its error output,
 * for at most 5 s. A failure of the list is one log line with the reason and no list (the profiles
 * are then not looked at); a failure of the profiles alone is one log line and no profiles. The
 * program's output never reaches the log or the answer, only the checked fields of the two lists.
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
    const none = { available: false, boxes: [], skipped: 0, profiles: null, checkedAt };
    const { command, log } = this.options;
    const program = command.program();
    // Not set: the overview is off, which is no fault worth a log line on every look.
    if (!program.ok && program.reason === "unset") return none;
    if (!program.ok) {
      log(`box command: ${NOT_ABSOLUTE}`);
      return none;
    }
    const limits: RunLimits = {
      timeoutMs: this.options.timeoutMs ?? BOX_TIMEOUT_MS,
      maxBytes: MAX_BOX_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: false,
    };
    // Both through the one runner, so the stop ends both and starts neither once it has begun.
    const [outcome, profilesOutcome] = await Promise.all([command.run(BOX_LIST_ARGV, limits), command.run(PROFILES_ARGV, limits)]);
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
    return { available: true, boxes: list.boxes, skipped: list.skipped, profiles: this.profiles(profilesOutcome), checkedAt };
  }

  /** The checked profiles of a run, or null with one log line naming why there are none. */
  private profiles(outcome: RunResult): BoxProfile[] | null {
    const list = !outcome.ok
      ? { ok: false as const, reason: outcome.reason }
      : outcome.code !== 0
        ? { ok: false as const, reason: `exit ${outcome.code}` }
        : parseProfiles(outcome.stdout);
    if (list.ok) return list.profiles;
    this.options.log(`box command: profiles: ${list.reason}`);
    return null;
  }
}
