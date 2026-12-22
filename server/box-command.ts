import { STOPPED_WITH_PLUGIN, type BoxActionArgv } from "../shared/box-actions";
import type { PreviewBase } from "../shared/preview-base";
import type { IMAGE_EXISTS_ARGV, ImageBuildArgv } from "./box-image";
import { allowedVariables, runInGroup, type GroupRunEnd } from "./child-run";
import type { Deadline } from "./deadline";
import type { Registration, Registrar } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";
import { type HostProfile, podmanVariablesOf } from "./host-profile";
import { boxListFromPodman, PODMAN, podmanArgv, podmanOnPath, type PodmanArgv } from "./podman-boxes";

/** The arguments of the box list, always these. */
export const BOX_LIST_ARGV = Object.freeze(["ls", "--json"] as const);

/**
 * The only argv a run takes: the box list's, one the action builder made, or the image check's and build's
 * (`server/box-image.ts`). Each becomes Podman's argv in `server/podman-boxes.ts` (`podmanArgv`).
 */
export type BoxCommandArgv = typeof BOX_LIST_ARGV | BoxActionArgv | typeof IMAGE_EXISTS_ARGV | ImageBuildArgv;

/** Whether `argv` is the image check's or build's. */
function forImage(argv: BoxCommandArgv): argv is typeof IMAGE_EXISTS_ARGV | ImageBuildArgv {
  return argv[0] === "image-exists" || argv[0] === "image-build";
}

/**
 * The variables Podman gets, when the daemon has them, also from the own starter (`server/own-starter.ts`). Rootless
 * Podman needs the last two.
 */
export const BOX_COMMAND_ENV = Object.freeze(["PATH", "LANG", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] as const);
const ALLOWED_ENV = BOX_COMMAND_ENV;

/** What Git gets to read the daemon user's own configuration: where it lives, and the PATH it was found on. */
const GIT_ENV = ["PATH", "HOME", "XDG_CONFIG_HOME", "LANG"] as const;
const GIT_TIMEOUT_MS = 5_000;
const GIT_OUTPUT_BYTES = 4 * 1024;

/** Podman's environment: only the allowed variables the daemon has set, nothing else. */
export function boxCommandEnv(daemonEnv: NodeJS.ProcessEnv): Record<string, string> {
  return allowedVariables(daemonEnv, ALLOWED_ENV);
}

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
export type RunFailure =
  /** Nobody to run: no `podman` on the daemon's PATH. */
  | "unavailable"
  /** The built-in way does not offer this argv through one call (`new`, `renew`, `rm`): nothing started. */
  | "notOffered"
  /** Built-in way, a new box or *Set Up Again*: no Paseo project folder this box may take (`server/built-in-boxes.ts`). */
  | "noProjectFolder"
  /** Built-in way, *Set Up Again*: Podman's image build ended with an exit code other than 0. */
  | "imageBuildFailed"
  /** Built-in way: the host's own Containerfile cannot be used (`server/own-files.ts`): nothing of it built or run. */
  | "ownContainerfile"
  /** Built-in way: Podman's build of the own image ended with an exit code other than 0. */
  | "ownBuildFailed"
  /** Built-in way: an agent rules file of the host cannot be used (`server/own-files.ts`): no box started. */
  | "ownRules"
  /** Built-in way: Podman's pasta is too old for the box's network (`pastaTooOld` in `server/podman-boxes.ts`). */
  | "pastaTooOld"
  | "cannotStart"
  /** `server/program-check.ts` refused the program (B26): nothing started. */
  | "refused"
  | "timeout"
  | "signal"
  | "tooMuchOutput"
  | "stopped";

/**
 * A run's outcome. The output is for the caller to read, never to pass on; a failure's `reason`
 * is made here for the log, from an exit code, a signal name, an error code or a refused path and why, and names no
 * part of the output. It never goes into an answer.
 */
export type RunResult =
  { ok: true; code: number; stdout: string; stderr: string } | { ok: false; kind: RunFailure; reason: LogText };

export interface BoxCommandOptions {
  /** The daemon's environment, of which a run gets only its allowed variables. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile: the preview base and, in box mode, what Podman gets beside the allowed variables. */
  profile: HostProfile;
  /**
   * The plugin's lifetime, where the command registers to kill its runs under way as the stop begins (after which no run
   * starts); each run's deadline is one of its own.
   */
  lifetime: Registrar;
  /**
   * Built-in way: the image boxes start from now (`BoxImage.listImage`), which a box has to run from to be up to date;
   * null when it cannot be told. By default the image of this plugin version.
   */
  currentImage?: () => Promise<string | null>;
}

/**
 * The one place that starts the built-in boxes' programs (Podman, Git, box mode's host programs), for the list and the
 * actions alike. Podman is found on the daemon's PATH through the program check. A run goes without a shell, with an
 * argv only the box list, the action builder or the image make, in `/`, with only the allowed variables, in a process
 * group of its own. A run ends by its
 * deadline whatever the program does: then the group is killed (SIGKILL), also what the program started
 * in it and left holding its output; so it is when the output runs past its limit. Once the stop has
 * begun, no run starts and the group of each run under way is killed. After a normal end the group is
 * not killed, as Podman's containers and their helpers must keep running; what left the group is never
 * killed here.
 */
export class BoxCommand {
  private readonly running = new Set<() => void>();
  private stopped = false;
  private readonly lifetime: Registration;

  constructor(private readonly options: BoxCommandOptions) {
    this.lifetime = options.lifetime.own("begin", () => this.stop());
  }

  /** The stop has begun: nothing starts any more. */
  get stopping(): boolean {
    return this.stopped;
  }

  /** The base the list's previews are checked at: the host profile's, which its boxes' `PREVIEW_URL` names. */
  previewBase(): PreviewBase {
    return this.options.profile.settings.preview.base;
  }

  /** A deadline `ms` from now on the plugin's clock, for a job of several runs (`server/built-in-boxes.ts`). */
  deadline(ms: number): Deadline {
    return this.lifetime.deadline(ms);
  }

  /** Kills the process group of every run under way; no run starts after it. */
  stop(): void {
    this.stopped = true;
    for (const end of [...this.running]) end();
  }

  /** Runs the program with `argv`; never after the stop, never throws. */
  run(argv: BoxCommandArgv, limits: RunLimits): Promise<RunResult> {
    // Checked where the program starts: a run detached from the daemon must not begin once it stops.
    if (this.stopped) return Promise.resolve({ ok: false, kind: "stopped", reason: outside(STOPPED_WITH_PLUGIN) });
    return this.runPodman(argv, limits);
  }

  /**
   * Podman's argv for `argv` (`server/podman-boxes.ts`) and its answer in the plugin's own form. The list comes as the
   * box list `shared/boxes.ts` reads; the image check and the build keep Podman's exit code; an action ends 0 when
   * Podman's did, else 1, and nothing Podman printed is kept. Podman not on the PATH is `unavailable`.
   */
  private async runPodman(argv: BoxCommandArgv, limits: RunLimits): Promise<RunResult> {
    const podman = podmanArgv(argv);
    if (podman === null) {
      return { ok: false, kind: "notOffered", reason: logLine`the built-in way does not offer ${outside(argv[0])}` };
    }
    const result = await this.podman(podman, limits);
    if (!result.ok) return result;
    if (argv[0] === "ls") {
      if (result.code !== 0) return result;
      const image = this.options.currentImage === undefined ? undefined : await this.options.currentImage();
      return { ...result, stdout: boxListFromPodman(result.stdout, this.previewBase(), image) };
    }
    // The image check's own code tells yes (0), no (1) and a failure (any other) apart, and the build's names in the
    // log why it failed; nothing printed is kept.
    if (forImage(argv)) return { ok: true, code: result.code, stdout: "", stderr: "" };
    return { ok: true, code: result.code === 0 ? 0 : 1, stdout: "", stderr: "" };
  }

  /**
   * Runs Podman with `argv` (the steps of `server/built-in-boxes.ts` too): never after the stop; Podman not on the PATH
   * is `unavailable`. Its output as read, for the caller only.
   */
  async podman(argv: PodmanArgv, limits: RunLimits): Promise<RunResult> {
    if (this.stopped) return { ok: false, kind: "stopped", reason: outside(STOPPED_WITH_PLUGIN) };
    const notOnPath: RunResult = {
      ok: false,
      kind: "unavailable",
      reason: logLine`${outside(PODMAN)} is not on the PATH`,
    };
    // No Podman at all is a host without built-in boxes, before the program check could refuse a folder of the PATH.
    if (!(await podmanOnPath(boxCommandEnv(this.options.daemonEnv).PATH))) return notOnPath;
    // The stop may have begun while the PATH was looked at: nothing starts then.
    if (this.stopped) return { ok: false, kind: "stopped", reason: outside(STOPPED_WITH_PLUGIN) };
    // In box mode Podman reaches the host user's service only over the socket.
    const allowed = [...ALLOWED_ENV, ...podmanVariablesOf(this.options.profile)];
    const end = await this.start(PODMAN, argv, allowed, limits);
    if (end.kind === "cannotStart" && end.code === "ENOENT") return notOnPath;
    return runResult(end, limits);
  }

  /**
   * One value of the daemon user's own Git configuration, as `git config --global --get KEY` gives it (built-in way,
   * the Git identity a box gets): `value` without its line end, or null when it is not set (Git's exit 1); null for
   * no answer at all, when Git fails otherwise or does not start. Git from the daemon's PATH through the program
   * check, no shell, with only `GIT_ENV`. Never throws.
   */
  async gitGlobal(key: "user.name" | "user.email"): Promise<{ value: string | null } | null> {
    if (this.stopped) return null;
    const limits: RunLimits = {
      timeoutMs: GIT_TIMEOUT_MS,
      maxBytes: GIT_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: false,
    };
    const result = runResult(await this.start("git", ["config", "--global", "--get", key], GIT_ENV, limits), limits);
    if (!result.ok || (result.code !== 0 && result.code !== 1)) return null;
    return { value: result.code === 1 ? null : result.stdout.replace(/\r?\n$/, "") };
  }

  /**
   * Runs one of the host's own programs that is not Podman (box mode's setup: `setpriv`, `systemctl`,
   * `systemd-run`, `server/box-mode-setup.ts`), a bare name from the daemon's PATH through the program check, no shell,
   * with only `allowedEnv`; never after the stop, never throws.
   */
  async runHost(
    program: "setpriv" | "systemctl" | "systemd-run",
    argv: readonly string[],
    allowedEnv: readonly string[],
    limits: RunLimits,
  ): Promise<RunResult> {
    if (this.stopped) return { ok: false, kind: "stopped", reason: outside(STOPPED_WITH_PLUGIN) };
    return runResult(await this.start(program, argv, allowedEnv, limits), limits);
  }

  /** Starts `program` with `argv` under the run's deadline, kept among the runs a stop kills; its end. */
  private async start(
    program: string,
    argv: readonly string[],
    allowedEnv: readonly string[],
    limits: RunLimits,
  ): Promise<GroupRunEnd> {
    // The run itself, its group and its pipes: server/child-run.ts. The group is killed at the deadline, at the
    // stop, at too much output of a list and at an error of the run, never after a normal end (B23).
    const deadline = this.lifetime.deadline(limits.timeoutMs);
    const run = runInGroup({
      program,
      argv,
      daemonEnv: this.options.daemonEnv,
      allowedEnv,
      stderr: limits.stderr,
      deadline,
      maxBytes: limits.maxBytes,
      whenOver: limits.whenOver,
      killGroup: "abnormal",
    });
    this.running.add(run.cancel);
    const end = await run.result;
    this.running.delete(run.cancel);
    deadline.release();
    return end;
  }
}

/** A run's outcome from how it ended; a failure's reason names no part of the output. */
function runResult(end: GroupRunEnd, limits: RunLimits): RunResult {
  switch (end.kind) {
    case "exit":
      if (end.signal) return { ok: false, kind: "signal", reason: logLine`ended by ${outside(end.signal)}` };
      return { ok: true, code: end.code ?? -1, stdout: end.stdout, stderr: end.stderr };
    case "cannotStart":
      return { ok: false, kind: "cannotStart", reason: logLine`cannot start (${outside(end.code ?? "error")})` };
    case "refused":
      // The path from outside, the reason in the check's fixed words: `<path> <reason>`.
      return { ok: false, kind: "refused", reason: logLine`${outside(end.path)} ${outside(end.reason)}` };
    case "timeout":
      return { ok: false, kind: "timeout", reason: logLine`timeout after ${outside(limits.timeoutMs)} ms` };
    case "tooMuchOutput":
      return { ok: false, kind: "tooMuchOutput", reason: outside(tooMuchOutput(limits.maxBytes)) };
    case "cancelled":
      return { ok: false, kind: "stopped", reason: outside(STOPPED_WITH_PLUGIN) };
  }
}

/** The reason of a run that printed more than its limit. */
function tooMuchOutput(maxBytes: number): string {
  const mib = maxBytes / (1 << 20);
  return Number.isInteger(mib) ? `output over ${mib} MiB` : `output over ${maxBytes / 1024} KiB`;
}
