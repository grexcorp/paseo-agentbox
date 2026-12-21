import { parseProfiles, type BoxProfile } from "../shared/box-profiles";
import { parseBoxList } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import {
  BOX_LIST_ARGV,
  NOT_ABSOLUTE,
  PROFILES_ARGV,
  type BoxCommand,
  type RunLimits,
  type RunResult,
} from "./box-command";
import { logLine, outside, type LogText } from "./log-text";
import { SharedRead } from "./shared-read";
import { wallMs } from "./time";

/** How long a run may take; then its process group is killed. After a normal end nothing is killed. */
export const BOX_TIMEOUT_MS = 5_000;
/** The most output read from one run; more and the run fails. */
export const MAX_BOX_OUTPUT_BYTES = 1 << 20;

export interface BoxSourceOptions {
  /** The one runner of the box command, shared with the actions; it holds the stop check. */
  command: BoxCommand;
  log: (text: LogText) => void;
  now?: () => number;
  /** Replaces the 5 s limit of a run, for tests. */
  timeoutMs?: number;
}

/**
 * The box list: runs the box command (`server/box-command.ts`, or without one the built-in Podman way behind it,
 * `server/podman-boxes.ts`) with `ls --json` and, at the same
 * time, with `profiles --json`, each reading at most 1 MiB of its output and not its error output,
 * for at most 5 s. A failure of the list is one log line with the reason on each read and no list
 * (the profiles are then not looked at); a failure of the profiles alone gives no profiles and one
 * log line when its reason is new: a box command without `profiles` fails the same way on every
 * read (every 2 s while a job runs), so the line is not written again until the reason changes or
 * the profiles worked in between. The program's output never reaches the log or the answer, only
 * the checked fields of the two lists.
 */
export class BoxSource {
  private readonly shared = new SharedRead(() => this.run());
  private readonly now: () => number;
  /** The reason of the last profiles failure logged; null after a read whose profiles worked. */
  private profilesFailure: string | null = null;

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
    const none = { available: false, boxes: [], skipped: 0, profiles: null, checkedAt, previewBase };
    const program = command.program();
    if (!program.ok) {
      log(logLine`box command: ${outside(NOT_ABSOLUTE)}`);
      return none;
    }
    const limits: RunLimits = {
      timeoutMs: this.options.timeoutMs ?? BOX_TIMEOUT_MS,
      maxBytes: MAX_BOX_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: false,
    };
    // Both through the one runner, so the stop ends both and starts neither once it has begun.
    const [outcome, profilesOutcome] = await Promise.all([
      command.run(BOX_LIST_ARGV, limits),
      command.run(PROFILES_ARGV, limits),
    ]);
    // No box command and no Podman on the PATH: the overview is off, which is no fault worth a log line on every look.
    if (!outcome.ok && outcome.kind === "unavailable") return none;
    if (!outcome.ok) {
      // One line, also for a refused program (B26): its profiles run, refused the same way, is not looked at.
      log(logLine`box command: ${outcome.reason}`);
      return none;
    }
    if (outcome.code !== 0) {
      log(logLine`box command: exit ${outside(outcome.code)}`);
      return none;
    }
    const list = parseBoxList(outcome.stdout, previewBase);
    if (!list.ok) {
      log(logLine`box command: ${outside(list.reason)}`);
      return none;
    }
    return {
      available: true,
      boxes: list.boxes,
      skipped: list.skipped,
      profiles: this.profiles(profilesOutcome),
      checkedAt,
      previewBase,
    };
  }

  /** The checked profiles of a run, or null, with a log line naming why there are none when that reason is new. */
  private profiles(outcome: RunResult): BoxProfile[] | null {
    // The built-in way offers no profiles: no profile and memory block, and nothing worth a log line.
    if (!outcome.ok && outcome.kind === "notOffered") return null;
    const list = !outcome.ok
      ? { ok: false as const, reason: outcome.reason }
      : outcome.code !== 0
        ? { ok: false as const, reason: `exit ${outcome.code}` }
        : parseProfiles(outcome.stdout);
    if (list.ok) {
      this.profilesFailure = null;
      return list.profiles;
    }
    if (list.reason !== this.profilesFailure) this.options.log(logLine`box command: profiles: ${outside(list.reason)}`);
    this.profilesFailure = list.reason;
    return null;
  }
}
