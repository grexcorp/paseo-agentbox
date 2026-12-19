import { isAbsolute } from "node:path";
import { allowedVariables, runInGroup } from "./child-run";
import type { Deadline } from "./deadline";
import type { Lifetime } from "./lifetime";

/*
 * Paseo's CLI, the only way a plugin reaches Paseo's schedules, and the one place that starts it.
 * The program is `paseo` as the daemon's PATH finds it; no setting names another. It runs without a
 * shell, in `/`, with only the variables `paseoCliEnv` keeps, in a process group of its own, with an
 * argv only the three builders below make. A run ends by its time limit whatever the program does.
 * However a run ends, its whole group is killed, also what the program started and left running.
 * Once the plugin's stop has begun, no run starts and the runs under way are killed.
 */

/** The program, always this one, found on the PATH of `paseoCliEnv`. */
export const PASEO_PROGRAM = "paseo";

/**
 * The daemon's variables the CLI gets, when the daemon has them; docs/setup.md gives the reason for
 * each. Only what reaches the local daemon: never `PASEO_HOST` (another daemon) or `PASEO_PASSWORD`
 * (the CLI signs in with the daemon's local credential in `PASEO_HOME`), never `PASEO_AGENT_ID` or
 * `PASEO_WORKSPACE_ID` (the CLI would act for an agent or a workspace), nothing of this plugin.
 */
const ALLOWED_ENV = ["PATH", "HOME", "PASEO_HOME"] as const;

/** The CLI's environment: only the allowed variables the daemon has set, nothing else. */
export function paseoCliEnv(daemonEnv: NodeJS.ProcessEnv): Record<string, string> {
  return allowedVariables(daemonEnv, ALLOWED_ENV);
}

/** A Paseo schedule ID as the plugin passes it: no path or option characters. */
export const SCHEDULE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * A text in the form the CLI receives it as an argument. Node passes arguments as UTF-8, which has
 * no unpaired surrogate: each one arrives as U+FFFD, and so it is here. A text an agent sent goes
 * through this once, before anything is built from it, so what the plugin keeps of a request and
 * what Paseo got cannot differ in this.
 */
export function asArgument(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
}

declare const builtHere: unique symbol;
/** Arguments only the builders below make; the type keeps any other code from passing its own. */
export type PaseoArgv = readonly string[] & { readonly [builtHere]: true };

const built = (args: string[]): PaseoArgv => Object.freeze(args) as unknown as PaseoArgv;

/** The arguments of the schedule list, always these. */
const SCHEDULE_LIST_ARGV = built(["schedule", "ls", "--json"]);

/** `paseo schedule ls --json`, frozen. */
export function scheduleListArgv(): PaseoArgv {
  return SCHEDULE_LIST_ARGV;
}

/** What a schedule create needs, as the checked request and the plugin give it. */
export interface ScheduleCreateInput {
  /** The project's root folder, an absolute path: the runs start there. */
  cwd: string;
  cron: string;
  timeZone: string | null;
  provider: string;
  mode: string;
  /** The requested expiry; the CLI gets it in whole seconds. */
  expiryMs: number;
  /** The schedule's whole name, its mark included. */
  name: string;
  /** Passed last, after `--`, so it may start with anything. */
  prompt: string;
}

/** An option's value as the CLI gets it, or null when it could be read as an option, is empty or holds a NUL byte. */
function optionValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = asArgument(value);
  return text === "" || text.startsWith("-") || text.includes("\0") ? null : text;
}

/**
 * The arguments of `paseo schedule create`, as Switchboard builds them, or null for an input that
 * does not fit: every value a string (the expiry a number of at least one whole second), no NUL
 * byte, no option value empty or starting with `-`, the folder absolute. The prompt comes last,
 * after `--`, and may start with anything. Every text goes through `asArgument`. Never throws.
 */
export function scheduleCreateArgv(input: ScheduleCreateInput): PaseoArgv | null {
  const cwd = optionValue(input.cwd);
  const cron = optionValue(input.cron);
  const timeZone = input.timeZone === null ? null : optionValue(input.timeZone);
  const provider = optionValue(input.provider);
  const mode = optionValue(input.mode);
  const name = optionValue(input.name);
  if (cwd === null || !isAbsolute(cwd) || cron === null || provider === null || mode === null || name === null)
    return null;
  if (input.timeZone !== null && timeZone === null) return null;
  if (typeof input.expiryMs !== "number" || !Number.isFinite(input.expiryMs)) return null;
  const seconds = Math.round(input.expiryMs / 1000);
  if (seconds < 1 || !Number.isSafeInteger(seconds)) return null;
  if (typeof input.prompt !== "string") return null;
  const prompt = asArgument(input.prompt);
  if (prompt.includes("\0")) return null;
  return built([
    "schedule",
    "create",
    "--cwd",
    cwd,
    "--cron",
    cron,
    ...(timeZone === null ? [] : ["--timezone", timeZone]),
    "--provider",
    provider,
    "--mode",
    mode,
    "--expires-in",
    `${seconds}s`,
    "--no-archive-on-finish",
    "--name",
    name,
    "--json",
    "--",
    prompt,
  ]);
}

/** `paseo schedule delete <id> --json`, or null for anything but a schedule ID. Never throws. */
export function scheduleDeleteArgv(id: string): PaseoArgv | null {
  if (typeof id !== "string" || !SCHEDULE_ID.test(id)) return null;
  return built(["schedule", "delete", id, "--json"]);
}

/** A run's time limit and the most output read from each stream (more fails the run). */
export interface CliLimits {
  cliMs: number;
  cliMaxBufferBytes: number;
}

/** Switchboard's limits: 30 seconds, 1 MiB per stream. */
export const CLI_LIMITS: CliLimits = { cliMs: 30_000, cliMaxBufferBytes: 1024 * 1024 };

/** What a CLI call gave: its parsed JSON output, or why it failed in words safe for the log. */
export type CliResult = { ok: true; output: unknown } | { ok: false; why: CliFailure };

/** Why a CLI call failed. Never the CLI's message: it can repeat an argument, and a prompt is one. */
export type CliFailure =
  | { kind: "not-started"; code: string }
  | { kind: "timed-out"; ms: number }
  | { kind: "too-much-output" }
  | { kind: "exit"; code: number | null; signal: string | null; error: string | null }
  | { kind: "not-json" }
  /** JSON, but not in the shape the command gives. */
  | { kind: "unexpected-output" }
  /** The plugin's stop began before the run started, or while it ran (it was killed). */
  | { kind: "stopped" };

/** The error an exec reports for a stream past `maxBuffer`, as Node's `execFile` does. */
export const MAX_BUFFER = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";

/** What an exec is given: Node's `execFile` options the runner uses. */
export interface ExecOptions {
  cwd: string;
  env: Record<string, string>;
  /** The most bytes read of each stream; more ends the call with the error code `MAX_BUFFER`. */
  maxBuffer: number;
  /** The run's time limit in ms, as `execFile` takes it: what `deadline` started with, for an exec to know it. */
  timeout: number;
  /**
   * The run's one limit, a deadline of the plugin's lifetime: the runner ends the run once it has passed, and the real
   * exec hands the same deadline to its run, so both end on its one timer.
   */
  deadline: Deadline;
}

/**
 * An exec's error, as Node's `execFile` gives it: `code` the exit code or an error code, `signal`
 * the signal that ended the program, `killed` whether the exec killed it at its time limit.
 */
export interface ExecError {
  code?: number | string | null;
  signal?: NodeJS.Signals | string | null;
  killed?: boolean;
}

export type ExecCallback = (error: ExecError | null, stdout: string, stderr: string) => void;

/**
 * The started program as the runner sees it: `kill` ends the run, killing its process group and releasing its
 * pipes. A fake may leave it out.
 */
export interface ExecChild {
  kill?(): unknown;
}

/**
 * Starts the program, with `execFile`'s calling convention: the callback gets the output when it
 * has ended, or the error. May throw for arguments it cannot pass at all. Tests put a fake here.
 */
export type Exec = (
  file: typeof PASEO_PROGRAM,
  args: readonly string[],
  options: ExecOptions,
  callback: ExecCallback,
) => ExecChild;

/**
 * The real exec: a run of server/child-run.ts (in `/`, as `options.cwd` always is), whose group is killed however
 * it ends (PC3), its answers given as Node's `execFile` gives them. `options.env` holds only the allowed variables
 * already; the run takes them again by the same list, and leaves out what Node would add.
 */
const execInGroup: Exec = (file, args, options, callback) => {
  const run = runInGroup({
    program: file,
    argv: args,
    daemonEnv: options.env,
    allowedEnv: ALLOWED_ENV,
    stderr: true,
    deadline: options.deadline,
    maxBytes: options.maxBuffer,
    whenOver: "fail",
    killGroup: "always",
  });
  void run.result.then((end) => {
    if (end.kind === "exit")
      callback(
        end.code === 0 && end.signal === null ? null : { code: end.code, signal: end.signal },
        end.stdout,
        end.stderr,
      );
    else if (end.kind === "cannotStart") callback({ code: end.code ?? "error" }, "", "");
    else if (end.kind === "timeout") callback({ code: null, killed: true, signal: "SIGKILL" }, "", "");
    else if (end.kind === "tooMuchOutput") callback({ code: MAX_BUFFER }, "", "");
    // A cancelled run was ended by the runner, which answered then.
  });
  return { kill: run.cancel };
};

export interface PaseoCliOptions {
  /**
   * The plugin's lifetime: each run's deadline is one of its own, and once its stop has begun, runs under way are
   * killed and no run starts.
   */
  stop: Lifetime;
  /** The daemon's environment; the CLI gets only `paseoCliEnv` of it. */
  env: NodeJS.ProcessEnv;
  /** Replaces `execInGroup`, in tests. */
  exec?: Exec;
}

/** The one place that runs Paseo's CLI. */
export class PaseoCli {
  private readonly running = new Set<() => void>();
  private stopped = false;

  constructor(private readonly options: PaseoCliOptions) {
    const { signal } = options.stop;
    if (options.stop.begun || signal.aborted) this.stopped = true;
    else signal.addEventListener("abort", () => this.stopAll(), { once: true });
  }

  /** Kills every run under way, with what it started; no run starts after it. */
  private stopAll(): void {
    this.stopped = true;
    for (const end of [...this.running]) end();
  }

  /** Runs `paseo <argv>` and parses its `--json` output. Never after the stop began; never rejects. */
  run(argv: PaseoArgv, limits: CliLimits): Promise<CliResult> {
    return new Promise((resolve) => {
      // Checked where the program starts: a run detached from the daemon must not begin once it stops.
      if (this.stopped || this.options.stop.begun) {
        resolve({ ok: false, why: { kind: "stopped" } });
        return;
      }
      let child: ExecChild | undefined;
      let done = false;
      let ended = () => {};
      const over = new Promise<void>((settle) => (ended = settle));
      const deadline = this.options.stop.deadline(limits.cliMs);
      // However the run ends, the exec's kill ends it: its process group is killed, so what the program started in
      // the group and left running (holding the output or not) never outlives the run, and its pipes are released;
      // a program in a session of its own (`setsid`) leaves the group and is out of reach.
      const finish = (result: CliResult) => {
        if (done) return;
        done = true;
        ended();
        deadline.release();
        this.running.delete(end);
        child?.kill?.();
        resolve(result);
      };
      const end = () => finish({ ok: false, why: { kind: "stopped" } });
      const exec = this.options.exec ?? execInGroup;
      try {
        child = exec(
          PASEO_PROGRAM,
          argv,
          {
            cwd: "/",
            env: paseoCliEnv(this.options.env),
            maxBuffer: limits.cliMaxBufferBytes,
            timeout: limits.cliMs,
            deadline,
          },
          (error, stdout, stderr) => finish(outcome(error, stdout, stderr, limits)),
        );
      } catch (error) {
        // Arguments it cannot pass at all, such as one with a NUL byte, throw.
        finish({
          ok: false,
          why: { kind: "not-started", code: errorCode((error as NodeJS.ErrnoException | null)?.code) },
        });
        return;
      }
      if (done) return;
      this.running.add(end);
      // The limit holds even when the program has ended but something it started keeps its output open, and for an
      // exec that never answers. It is the run's deadline, the one the real exec's run ends at too: no timer of its own.
      void this.options.stop.wait(over, deadline, { resolve: "late" as const }).then((late) => {
        if (late === "late") finish({ ok: false, why: { kind: "timed-out", ms: limits.cliMs } });
      });
    });
  }
}

/** A run's result from what the exec gave; never any of its output but parsed JSON and an error code. */
function outcome(error: ExecError | null, stdout: string, stderr: string, limits: CliLimits): CliResult {
  if (error) {
    if (error.code === MAX_BUFFER) return { ok: false, why: { kind: "too-much-output" } };
    if (typeof error.code === "string") return { ok: false, why: { kind: "not-started", code: errorCode(error.code) } };
    if (error.killed === true && error.signal === "SIGKILL")
      return { ok: false, why: { kind: "timed-out", ms: limits.cliMs } };
    return {
      ok: false,
      why: {
        kind: "exit",
        code: typeof error.code === "number" ? error.code : null,
        signal: typeof error.signal === "string" && /^SIG[A-Z0-9]{1,16}$/.test(error.signal) ? error.signal : null,
        error: paseoError(stderr) ?? paseoError(stdout),
      },
    };
  }
  try {
    return { ok: true, output: JSON.parse(stdout) as unknown };
  } catch {
    return { ok: false, why: { kind: "not-json" } };
  }
}

/** An error code as Node writes them, or `unknown`. */
function errorCode(code: unknown): string {
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : "unknown";
}

/** Paseo's error code from `{"error":{"code":…}}`, if the output carries one in the expected shape. */
function paseoError(output: string): string | null {
  try {
    const code = (JSON.parse(output) as { error?: { code?: unknown } } | null)?.error?.code;
    return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}
