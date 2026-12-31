import { STOPPED_WITH_PLUGIN } from "../shared/box-actions";
import type { PreviewBase } from "../shared/preview-base";
import { allowedVariables, runInGroup, type GroupRunEnd, type GroupRunSpec } from "./child-run";
import type { Deadline } from "./deadline";
import type { Registration, Registrar } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";
import { gitVariablesOf, type HostProfile, podmanVariablesOf } from "./host-profile";
import { PODMAN, podmanOnPath, podmanOwnersArgv, startsNetwork, type PodmanArgv } from "./podman-boxes";
import { podmanScope, type PodmanScope } from "./podman-scope";
import { checkProgram } from "./program-check";
import type { ProgramCheck } from "./program-check";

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

/** A command in a box, wrapped by the own starter (`BoxCommand.wrapped`). */
export interface WrappedCommand {
  /** The starter's program, an absolute path. */
  program: string;
  argv: readonly string[];
  /** The start's own variables, beside those Podman gets. */
  env: Readonly<Record<string, string>>;
  deadline: Deadline;
  /** The most bytes kept of each output; the rest is dropped. */
  maxBytes: number;
}

/** What runs a wrapped command and says how it ended: `BoxCommand.wrapped`, or a test's stand-in. */
export type WrappedRunner = (command: WrappedCommand) => Promise<GroupRunEnd>;

/** What a run may take and read. */
export interface RunLimits {
  /** The run's time limit: the run's deadline on the plugin's clock starts with it. */
  timeoutMs: number;
  /** The most bytes kept of each output read. */
  maxBytes: number;
  /** More output than `maxBytes`: `fail` ends the run, `cut` drops what comes after, `tail` what came before. */
  whenOver: "fail" | "cut" | "tail";
  /** Whether the end of the error output is read too, never too much of it; otherwise it is not even opened. */
  stderr: boolean;
}

/** Why a run gave no exit code. */
export type RunFailure =
  /** Nobody to run: no `podman` on the daemon's PATH. */
  | "unavailable"
  /** Built-in way, a new box or *Set Up Again*: no Paseo project folder this box may take (`server/built-in-boxes.ts`). */
  | "noProjectFolder"
  /** An update of a box that has no container any more, as it was deleted meanwhile (B40): none is made. */
  | "noContainer"
  /** An update of a box with the proxy's CA while there is none to be had (B40): the box stays as it is and waits. */
  | "noCa"
  /**
   * Built-in way, a new box: the record a deleted box of its name kept names another project folder, or outside box
   * mode its kept home has no readable record (B29).
   */
  | "otherProjectData"
  /** Box mode, a new box: its kept home has no readable record (B29), and the request does not say what becomes of it. */
  | "keptWithoutRecord"
  /** Built-in way: Podman has a container of the box's name already (`runRefusal` in `server/podman-boxes.ts`). */
  | "nameTaken"
  /** Built-in way: the box's preview port is taken on the host (`runRefusal`). */
  | "portTaken"
  /** Built-in way, a new box: another box's project folder has the chat history name of its project folder (B29). */
  | "sharedHistoryName"
  /** Built-in way, a new box: a hard link in the project folder could not be replaced with a copy (B188). */
  | "linkedFiles"
  /** Built-in way, a start: the box mounts a worktrees folder in its project folder (`worktreesInProject`). */
  | "worktreesInProject"
  /** Built-in way, *Take Project Back*: a container that mounts the project's folder is there (B52). */
  | "boxStillThere"
  /** Built-in way: a `chown` left running, or a snapshot brought back, still changes the project's files (B52). */
  | "filesInChange"
  /** Built-in way, *Take Project Back*: the project folder is another user's and no box's (B52). */
  | "filesOfOthers"
  /** Built-in way, *Set Up Again*: Podman's image build ended with an exit code other than 0. */
  | "imageBuildFailed"
  /** Built-in way: a build is needed and the user never agreed to one on this host (B38). */
  | "buildNotAllowed"
  /** Built-in way: the host's own Containerfile cannot be used (`server/own-files.ts`): nothing of it built or run. */
  | "ownContainerfile"
  /** Built-in way: Podman's build of the own image ended with an exit code other than 0. */
  | "ownBuildFailed"
  /** Built-in way: Podman's build of the image with the chosen languages ended with an exit code other than 0. */
  | "languagesBuildFailed"
  /** Built-in way: the chosen languages could not be read, and no image of a build before is there. */
  | "languagesUnread"
  /** Built-in way: an agent rules file of the host cannot be used (`server/own-files.ts`): no box started. */
  | "ownRules"
  /** Built-in way: Podman's pasta is too old for the box's network (`pastaTooOld` in `server/podman-boxes.ts`). */
  | "pastaTooOld"
  /** The daemon runs in a systemd user unit and has no `systemd-run` for the box's network (server/podman-scope.ts). */
  | "noSystemdRun"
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

/** What a program that ended by itself gave: its exit code, also one other than 0, and its standard output. */
export type ProgramExit = Pick<Extract<RunResult, { ok: true }>, "code" | "stdout">;

/** The three ways a program answers, each with its own case. */
type Answered<T> =
  { kind: "refused"; reason: LogText } | { kind: "failed"; reason: LogText } | { kind: "answer"; answer: T };

/**
 * What asking one of the host's programs gave, readable only through `read`, which takes the program check's refusal
 * (B26) as a case of its own: a reader that leaves it out does not compile, so none can take a refusal for no answer
 * (docs/classes/refused-without-reason.md).
 */
export class ProgramAnswer<T> {
  readonly #answered: Answered<T>;

  constructor(answered: Answered<T>) {
    this.#answered = answered;
  }

  /** The answer of a run, for its reader: any exit code is an answer. */
  static ofRun(run: RunResult): ProgramAnswer<ProgramExit> {
    if (run.ok) return new ProgramAnswer({ kind: "answer", answer: { code: run.code, stdout: run.stdout } });
    return new ProgramAnswer(unanswered(run));
  }

  /** The program check's own answer, for a program looked up and not run: the path as found. */
  static ofCheck(check: ProgramCheck): ProgramAnswer<string> {
    if (check.ok) return new ProgramAnswer({ kind: "answer", answer: check.found });
    if (check.kind === "refused") return new ProgramAnswer({ kind: "refused", reason: refusalReason(check) });
    return new ProgramAnswer({ kind: "failed", reason: cannotStartReason(check.code) });
  }

  /**
   * The one way to the answer: `refused` when the program check refused the program (`reason`: the path and why, for
   * the log only), `failed` when it gave none otherwise (not there, a time limit, a signal), else `answer`.
   */
  read<R, F, A>(cases: {
    refused: (reason: LogText) => R;
    failed: (reason: LogText) => F;
    answer: (answer: T) => A;
  }): R | F | A {
    const answered = this.#answered;
    switch (answered.kind) {
      case "refused":
        return cases.refused(answered.reason);
      case "failed":
        return cases.failed(answered.reason);
      case "answer":
        return cases.answer(answered.answer);
    }
  }
}

export interface BoxCommandOptions {
  /** The daemon's environment, of which a run gets only its allowed variables. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile: the preview base and, in box mode, what Podman and Git get beside the allowed variables. */
  profile: HostProfile;
  /**
   * The plugin's lifetime, where the command registers to kill its runs under way as the stop begins (after which no run
   * starts); each run's deadline is one of its own.
   */
  lifetime: Registrar;
  /** `/proc/self/cgroup`'s text, for the scope of a box's network; read by default. */
  cgroup?: (() => Promise<string>) | undefined;
}

/**
 * The one place that starts the built-in boxes' programs (Podman, Git, box mode's host programs), for the list and the
 * actions alike. Podman is found on the daemon's PATH through the program check. A run goes without a shell, with an
 * argv only `server/podman-boxes.ts` makes (`PodmanArgv`), in `/`, with only the allowed variables, in a process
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

  /**
   * Runs Podman with `argv` (the steps of `server/built-in-boxes.ts` too): never after the stop; Podman not on the PATH
   * is `unavailable`. An argv that starts a box's network runs in a scope of its own where the daemon's restart would
   * end it (`podmanScope`), never without one that is needed. Its output as read, for the caller only; the error output
   * of an `exec` is a box's own and never read. `input` is what the program reads on its input, which is closed without.
   */
  async podman(argv: PodmanArgv, limits: RunLimits, input?: Buffer): Promise<RunResult> {
    if (this.stopped) return STOPPED;
    const notOnPath: RunResult = {
      ok: false,
      kind: "unavailable",
      reason: logLine`${outside(PODMAN)} is not on the PATH`,
    };
    // No Podman at all is a host without built-in boxes, before the program check could refuse a folder of the PATH.
    if (!(await podmanOnPath(boxCommandEnv(this.options.daemonEnv).PATH))) return notOnPath;
    // The stop may have begun while the PATH was looked at: nothing starts then.
    if (this.stopped) return STOPPED;
    // In box mode Podman reaches the host user's service only over the socket.
    const allowed = [...ALLOWED_ENV, ...podmanVariablesOf(this.options.profile)];
    const asked = startsNetwork(argv) ? await this.scoped(argv) : { program: PODMAN, argv };
    if ("ok" in asked) return asked;
    if (this.stopped) return STOPPED;
    const stderr = limits.stderr && argv[0] !== "exec";
    const end = await this.start(asked.program, asked.argv, allowed, { ...limits, stderr }, { input });
    if (end.kind === "cannotStart" && end.code === "ENOENT") return notOnPath;
    return runResult(end, limits);
  }

  /** Whose each of `folders` is in the host user's namespace (`uid:gid`, `podmanOwnersArgv`); null when that can't be told. */
  async folderOwners(folders: readonly string[], limits: RunLimits): Promise<string[] | null> {
    const run = await this.podman(podmanOwnersArgv(folders), limits);
    const owners = run.ok && run.code === 0 ? run.stdout.trim().split("\n") : [];
    return owners.length === folders.length ? owners : null;
  }

  /**
   * Why a box's `run` or `start` could not run now for the scope its network needs (`podmanScope`), else null: asked
   * before a job changes anything, as the run itself would only say so after.
   */
  async networkRefusal(): Promise<Extract<RunResult, { ok: false }> | null> {
    return noScope(await podmanScope(this.options));
  }

  /** `argv` for Podman through the scope its network needs, Podman then by its checked path; or why it cannot run. */
  private async scoped(argv: PodmanArgv): Promise<{ program: string; argv: readonly string[] } | FailedRun> {
    const scope = await podmanScope(this.options);
    if (!scope.ok) return noScope(scope);
    const [program, ...options] = scope.through;
    if (program === undefined) return { program: PODMAN, argv };
    // systemd-run starts Podman itself, so the program check of the run would see only systemd-run.
    const podman = await checkProgram({
      program: PODMAN,
      pathValue: this.options.daemonEnv.PATH,
      uid: process.getuid?.(),
    });
    if (podman.ok) return { program, argv: [...options, podman.path, ...argv] };
    if (podman.kind === "refused") return { ok: false, kind: "refused", reason: refusalReason(podman) };
    return { ok: false, kind: "cannotStart", reason: cannotStartReason(podman.code) };
  }

  /**
   * One value of the daemon user's own Git configuration, as `git config --global --get KEY` gives it (built-in way,
   * the Git identity a box gets): the answer is the value without its line end, or null when it is not set (Git's
   * exit 1); any other exit code is `failed`. Git from the daemon's PATH through the program check, no shell, with
   * only `GIT_ENV` and in box mode, where it is the git wrapper, the wrapper's variables. Never throws.
   */
  async gitGlobal(key: "user.name" | "user.email"): Promise<ProgramAnswer<string | null>> {
    if (this.stopped) return new ProgramAnswer(unanswered(STOPPED));
    const limits: RunLimits = {
      timeoutMs: GIT_TIMEOUT_MS,
      maxBytes: GIT_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: false,
    };
    const allowed = [...GIT_ENV, ...gitVariablesOf(this.options.profile)];
    const result = runResult(await this.start("git", ["config", "--global", "--get", key], allowed, limits), limits);
    if (!result.ok) return new ProgramAnswer(unanswered(result));
    if (result.code !== 0 && result.code !== 1)
      return new ProgramAnswer({ kind: "failed", reason: logLine`exit ${outside(result.code)}` });
    return new ProgramAnswer({
      kind: "answer",
      answer: result.code === 1 ? null : result.stdout.replace(/\r?\n$/, ""),
    });
  }

  /**
   * The repository `folder` lies in, by its common Git folder, for the app's background fetch (server/app-git.ts), or
   * null when Git finds none or it has no remote `remote`. Git as in `gitGlobal`: in box mode the git wrapper, so
   * nothing the repository's configuration names runs. It runs in `folder`, as the wrapper goes by the folder and by no
   * `-C`. Never throws.
   */
  async repoWithRemote(folder: string, remote: string): Promise<string | null> {
    const limits: RunLimits = {
      timeoutMs: GIT_TIMEOUT_MS,
      maxBytes: GIT_OUTPUT_BYTES,
      whenOver: "fail",
      stderr: false,
    };
    const allowed = [...GIT_ENV, ...gitVariablesOf(this.options.profile)];
    const read = async (...argv: string[]): Promise<string | null> => {
      if (this.stopped) return null;
      const result = runResult(await this.start("git", argv, allowed, limits, { folder }), limits);
      const text = result.ok && result.code === 0 ? result.stdout.trim() : "";
      return text === "" ? null : text;
    };
    if ((await read("config", "--get", `remote.${remote}.url`)) === null) return null;
    return read("rev-parse", "--path-format=absolute", "--git-common-dir");
  }

  /**
   * Runs a command in a box through the own starter (`Launches.appGit`), with Podman's variables and the start's own.
   * Its process group is killed at its deadline and at the stop; the starter's watcher then ends it in the box.
   */
  async wrapped(command: WrappedCommand): Promise<GroupRunEnd> {
    if (this.stopped) return { kind: "cancelled" };
    const { env, ...rest } = command;
    const allowedEnv = [...ALLOWED_ENV, ...podmanVariablesOf(this.options.profile), ...Object.keys(env)];
    const { end, gone } = await this.run(
      { ...rest, allowedEnv, stderr: true, whenOver: "cut" },
      { ...this.options.daemonEnv, ...env },
    );
    // Until the killed starter is gone, its session file still holds the box (server/box-lock.ts).
    await gone;
    return end;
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
  ): Promise<ProgramAnswer<ProgramExit>> {
    if (this.stopped) return ProgramAnswer.ofRun(STOPPED);
    return ProgramAnswer.ofRun(runResult(await this.start(program, argv, allowedEnv, limits), limits));
  }

  /** Starts `program` with `argv` under the run's deadline, kept among the runs a stop kills; its end. */
  private async start(
    program: string,
    argv: readonly string[],
    allowedEnv: readonly string[],
    limits: RunLimits,
    more: Pick<GroupRunSpec, "input" | "folder"> = {},
  ): Promise<GroupRunEnd> {
    const { timeoutMs, stderr, maxBytes, whenOver } = limits;
    const deadline = this.lifetime.deadline(timeoutMs);
    const { end } = await this.run(
      { program, argv, allowedEnv, ...more, stderr: stderr && "tail", deadline, maxBytes, whenOver },
      this.options.daemonEnv,
    );
    deadline.release();
    return end;
  }

  /**
   * The run itself, its group and its pipes: server/child-run.ts. The group is killed at the deadline, at the stop, at
   * too much output of a list and at an error of the run, never after a normal end (B23).
   */
  private async run(
    spec: Omit<GroupRunSpec, "daemonEnv" | "killGroup">,
    daemonEnv: NodeJS.ProcessEnv,
  ): Promise<{ end: GroupRunEnd; gone: Promise<void> }> {
    const run = runInGroup({ ...spec, daemonEnv, killGroup: "abnormal" });
    this.running.add(run.cancel);
    const end = await run.result;
    this.running.delete(run.cancel);
    return { end, gone: run.gone };
  }
}

/** A run that gave no exit code. */
type FailedRun = Extract<RunResult, { ok: false }>;

/** A run the stop kept from starting. */
const STOPPED: FailedRun = Object.freeze({ ok: false, kind: "stopped", reason: outside(STOPPED_WITH_PLUGIN) });

/** A scope that is needed and can't be had, as the run that did not start. */
function noScope(scope: Extract<PodmanScope, { ok: false }>): FailedRun;
function noScope(scope: PodmanScope): FailedRun | null;
function noScope(scope: PodmanScope): FailedRun | null {
  if (scope.ok) return null;
  return { ok: false, kind: scope.kind === "missing" ? "noSystemdRun" : "refused", reason: scope.reason };
}

/** A run without an exit code as its reader gets it: refused, or failed. */
const unanswered = (run: FailedRun): Answered<never> => ({
  kind: run.kind === "refused" ? "refused" : "failed",
  reason: run.reason,
});

/** A refusal's reason, `<path> <reason>`: the path from outside, the reason in the check's fixed words. */
const refusalReason = (refusal: { path: string; reason: string }): LogText =>
  logLine`${outside(refusal.path)} ${outside(refusal.reason)}`;

const cannotStartReason = (code: string | null | undefined): LogText =>
  logLine`cannot start (${outside(code ?? "error")})`;

/** A run's outcome from how it ended; a failure's reason names no part of the output. */
function runResult(end: GroupRunEnd, limits: RunLimits): RunResult {
  switch (end.kind) {
    case "exit":
      if (end.signal) return { ok: false, kind: "signal", reason: logLine`ended by ${outside(end.signal)}` };
      return { ok: true, code: end.code ?? -1, stdout: end.stdout, stderr: end.stderr };
    case "cannotStart":
      return { ok: false, kind: "cannotStart", reason: cannotStartReason(end.code) };
    case "refused":
      return { ok: false, kind: "refused", reason: refusalReason(end) };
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
