import { isAbsolute } from "node:path";
import { STOPPED_WITH_PLUGIN, type BoxActionArgv } from "../shared/box-actions";
import { allowedVariables, runInGroup, type GroupRunEnd } from "./child-run";
import { Lifetime } from "./lifetime";

/** The daemon variable naming the box command; read from the daemon's environment only. */
export const BOX_COMMAND_VAR = "AGENT_VAULT_BOX_COMMAND";

/** The arguments of the box list, always these. */
export const BOX_LIST_ARGV = Object.freeze(["ls", "--json"] as const);
/** The arguments of the profile list, read with each box list; always these. */
export const PROFILES_ARGV = Object.freeze(["profiles", "--json"] as const);

/** The only argv the box command gets: the box list's, the profile list's, or one the action builder made. */
export type BoxCommandArgv = typeof BOX_LIST_ARGV | typeof PROFILES_ARGV | BoxActionArgv;

/** The variables the box command gets, when the daemon has them. Rootless Podman needs the last two. */
const ALLOWED_ENV = ["PATH", "LANG", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] as const;

/** The box command's environment: only the allowed variables the daemon has set, nothing else. */
export function boxCommandEnv(daemonEnv: NodeJS.ProcessEnv): Record<string, string> {
  return allowedVariables(daemonEnv, ALLOWED_ENV);
}

/** Why the variable names no program to run, when it is set. */
export const NOT_ABSOLUTE = `${BOX_COMMAND_VAR} is not an absolute path`;

/** The program the variable names, or why there is none. */
export type BoxProgram = { ok: true; path: string } | { ok: false; reason: "unset" | "notAbsolute" };

/** What a run may take and read. */
export interface RunLimits {
  /** The run's time limit: the run's deadline on the plugin's clock starts with it. */
  timeoutMs: number;
  /** The most bytes kept of each output read. */
  maxBytes: number;
  /** More output than `maxBytes`: `fail` ends the run, `cut` reads on and drops the rest. */
  whenOver: "fail" | "cut";
  /** Whether the error output is read too; otherwise it is not even opened. */
  stderr: boolean;
}

/** Why a run gave no exit code. */
export type RunFailure = "unavailable" | "cannotStart" | "timeout" | "signal" | "tooMuchOutput" | "stopped";

/**
 * A run's outcome. The output is for the caller to read, never to pass on; a failure's `reason`
 * is made here, from an exit code, a signal name or an error code, and names no part of the output.
 */
export type RunResult =
  { ok: true; code: number; stdout: string; stderr: string } | { ok: false; kind: RunFailure; reason: string };

export interface BoxCommandOptions {
  daemonEnv: NodeJS.ProcessEnv;
  /**
   * The plugin's lifetime: each run's deadline is one of its own, and once its stop begins, runs under way are killed
   * and no run starts. A lifetime of its own on the real clock, which never stops, by default.
   */
  lifetime?: Lifetime;
}

/**
 * The one place that starts the box command, for the list and the actions alike. The program is
 * named by `AGENT_VAULT_BOX_COMMAND` in the daemon's environment, never by a setting, and has to be
 * an absolute path. It runs without a shell, with an argv only the two lists or the action builder
 * make, in `/`, with only the allowed variables, in a process group of its own. A run ends by its
 * deadline whatever the program does: then the group is killed (SIGKILL), also what the program started
 * in it and left holding its output; so it is when the output runs past its limit. Once the stop has
 * begun, no run starts and the group of each run under way is killed. After a normal end the group is
 * not killed, as Podman's containers and their helpers must keep running; what left the group is never
 * killed here.
 */
export class BoxCommand {
  private readonly running = new Set<() => void>();
  private stopped = false;
  private readonly lifetime: Lifetime;

  constructor(private readonly options: BoxCommandOptions) {
    this.lifetime = options.lifetime ?? new Lifetime();
    const { signal } = this.lifetime;
    if (signal.aborted) this.stop();
    else signal.addEventListener("abort", () => this.stop(), { once: true });
  }

  /** The stop has begun: nothing starts any more. */
  get stopping(): boolean {
    return this.stopped;
  }

  /** The program the daemon's environment names, if it is one to run. */
  program(): BoxProgram {
    const path = this.options.daemonEnv[BOX_COMMAND_VAR];
    if (!path) return { ok: false, reason: "unset" };
    if (!isAbsolute(path)) return { ok: false, reason: "notAbsolute" };
    return { ok: true, path };
  }

  /** Kills the process group of every run under way; no run starts after it. */
  stop(): void {
    this.stopped = true;
    for (const end of [...this.running]) end();
  }

  /** Runs the program with `argv`; never after the stop, never throws. */
  run(argv: BoxCommandArgv, limits: RunLimits): Promise<RunResult> {
    // Checked where the program starts: a run detached from the daemon must not begin once it stops.
    if (this.stopped) return Promise.resolve({ ok: false, kind: "stopped", reason: STOPPED_WITH_PLUGIN });
    const program = this.program();
    if (!program.ok) {
      return Promise.resolve({
        ok: false,
        kind: "unavailable",
        reason: program.reason === "unset" ? `${BOX_COMMAND_VAR} is not set` : NOT_ABSOLUTE,
      });
    }
    // The run itself, its group and its pipes: server/child-run.ts. The group is killed at the deadline, at the
    // stop, at too much output of a list and at an error of the run, never after a normal end (B23).
    const deadline = this.lifetime.deadline(limits.timeoutMs);
    const run = runInGroup({
      program: program.path,
      argv,
      daemonEnv: this.options.daemonEnv,
      allowedEnv: ALLOWED_ENV,
      stderr: limits.stderr,
      deadline,
      maxBytes: limits.maxBytes,
      whenOver: limits.whenOver,
      killGroup: "abnormal",
    });
    this.running.add(run.cancel);
    return run.result.then((end) => {
      this.running.delete(run.cancel);
      deadline.release();
      return runResult(end, limits);
    });
  }
}

/** A run's outcome from how it ended; a failure's reason names no part of the output. */
function runResult(end: GroupRunEnd, limits: RunLimits): RunResult {
  switch (end.kind) {
    case "exit":
      if (end.signal) return { ok: false, kind: "signal", reason: `ended by ${end.signal}` };
      return { ok: true, code: end.code ?? -1, stdout: end.stdout, stderr: end.stderr };
    case "cannotStart":
      return { ok: false, kind: "cannotStart", reason: `cannot start (${end.code ?? "error"})` };
    case "timeout":
      return { ok: false, kind: "timeout", reason: `timeout after ${limits.timeoutMs} ms` };
    case "tooMuchOutput":
      return { ok: false, kind: "tooMuchOutput", reason: tooMuchOutput(limits.maxBytes) };
    case "cancelled":
      return { ok: false, kind: "stopped", reason: STOPPED_WITH_PLUGIN };
  }
}

/** The reason of a run that printed more than its limit. */
function tooMuchOutput(maxBytes: number): string {
  const mib = maxBytes / (1 << 20);
  return Number.isInteger(mib) ? `output over ${mib} MiB` : `output over ${maxBytes / 1024} KiB`;
}
