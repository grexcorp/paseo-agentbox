import { isAbsolute } from "node:path";
import { allowedVariables, runInGroup, type GroupRunEnd, type GroupRunner, type GroupRunSpec } from "./child-run";
import type { HostProfile } from "./host-profile";
import type { Registration, Registrar } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";

/*
 * Paseo's CLI, the only way a plugin reaches Paseo's schedules, and the one place that starts it.
 * The program is `paseo` as the daemon's PATH finds it; no setting names another. The plugin looks it up itself and
 * starts the file it found and checked (server/program-check.ts, PC8), never the name. It runs without a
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
 * (the local daemon lets the CLI in over a socket only its own user reaches, which `PASEO_HOME` names),
 * never `PASEO_AGENT_ID` or `PASEO_WORKSPACE_ID` (the CLI would act for an agent or a workspace), nothing of this plugin.
 */
const ALLOWED_ENV = ["PATH", "HOME", "PASEO_HOME"] as const;

/**
 * What the CLI gets in box mode, also one the plugin refuses, fixed.
 *
 * `HOME`: not the daemon's: that is `PASEO_HOME`, the box user's, and the CLI's node would search modules in its
 * `.node_modules`; this folder does not exist and only root can make it. Not `/`: the CLI puts `~` for `HOME` in the
 * paths it prints, so every path would start with one. Not left out either: the CLI asks for the home folder whenever it
 * reaches the daemon over a Unix socket, also with `PASEO_HOME` set, and without `HOME` node looks the uid up in the
 * passwd database, where the box user's may have no entry (`uv_os_homedir returned ENOENT`).
 *
 * `NODE_DISABLE_COMPILE_CACHE`: a newer Paseo's CLI runs compiled code it kept in `PASEO_HOME/cache/compile`, where the
 * box user could put other code; with this Node neither reads nor writes any.
 */
const BOX_MODE_ENV = { HOME: "/nonexistent", NODE_DISABLE_COMPILE_CACHE: "1" } as const;

/** Every variable a run lets through of what `paseoCliEnv` makes. */
const RUN_ENV = [...ALLOWED_ENV, "NODE_DISABLE_COMPILE_CACHE"] as const;

/**
 * The CLI's environment: of the daemon's variables only `ALLOWED_ENV`, those that are set, nothing else; on every
 * profile but the host's, with `BOX_MODE_ENV`.
 */
export function paseoCliEnv(daemonEnv: NodeJS.ProcessEnv, profile: HostProfile): Record<string, string> {
  const env = allowedVariables(daemonEnv, ALLOWED_ENV);
  return profile.kind === "host" ? env : { ...env, ...BOX_MODE_ENV };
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

export interface PaseoCliOptions {
  /**
   * The plugin's lifetime, where the runner registers to kill the runs under way as the stop begins (after which no run
   * starts); each run's deadline is one of its own.
   */
  lifetime: Registrar;
  /** The daemon's environment; the CLI gets only `paseoCliEnv` of it. */
  env: NodeJS.ProcessEnv;
  /** The host profile, which decides whether the CLI gets the daemon's `HOME` (`paseoCliEnv`). */
  profile: HostProfile;
  /** Replaces `runInGroup`, in tests: the in-process fake (`test/switchboard/fake-paseo.ts`). */
  runner?: GroupRunner;
  /** Where the one line of a refused program goes, with the path and why (PC8); the plugin hands its log sink. */
  log?: (line: LogText) => void;
}

/** The one place that runs Paseo's CLI. */
export class PaseoCli {
  private readonly running = new Set<() => void>();
  private stopped = false;
  private readonly lifetime: Registration;

  constructor(private readonly options: PaseoCliOptions) {
    this.lifetime = options.lifetime.own("begin", () => this.stopAll());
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
      if (this.stopped || this.lifetime.begun) {
        resolve({ ok: false, why: { kind: "stopped" } });
        return;
      }
      let done = false;
      let ended = () => {};
      const over = new Promise<void>((settle) => (ended = settle));
      const deadline = this.lifetime.deadline(limits.cliMs);
      // A run of server/child-run.ts (in `/`), whose group is killed however it ends (PC3), with only the
      // environment `paseoCliEnv` makes (the run filters it again, by `RUN_ENV`). Its deadline is the
      // run's one limit: the runner waits on it below too.
      const spec: GroupRunSpec = {
        program: PASEO_PROGRAM,
        argv,
        daemonEnv: paseoCliEnv(this.options.env, this.options.profile),
        allowedEnv: RUN_ENV,
        stderr: true,
        deadline,
        maxBytes: limits.cliMaxBufferBytes,
        whenOver: "fail",
        killGroup: "always",
      };
      // `runInGroup` only called directly (LG3); a runner put in its place gets the same spec.
      const run = this.options.runner ? this.options.runner(spec) : runInGroup(spec);
      // However the run ends, its cancel ends it: its process group is killed, so what the program started in the
      // group and left running (holding the output or not) never outlives the run, and its pipes are released; a
      // program in a session of its own (`setsid`) leaves the group and is out of reach.
      const finish = (result: CliResult) => {
        if (done) return;
        done = true;
        ended();
        deadline.release();
        this.running.delete(end);
        run.cancel();
        resolve(result);
      };
      const end = () => finish({ ok: false, why: { kind: "stopped" } });
      this.running.add(end);
      void run.result.then((runEnd) => {
        // A refused program (PC8): one line with the path and why, in the check's form `<runner>: <path> <reason>`;
        // the result holds only a fixed code.
        if (!done && runEnd.kind === "refused")
          this.options.log?.(logLine`paseo cli: ${outside(runEnd.path)} ${outside(runEnd.reason)}`);
        finish(outcome(runEnd, limits));
      });
      // The limit holds also for a runner that never answers. It is the run's deadline, the one the real runner ends
      // at too: no timer of its own.
      void this.lifetime.wait(over, deadline, { resolve: "late" as const }).then((late) => {
        if (late === "late") finish({ ok: false, why: { kind: "timed-out", ms: limits.cliMs } });
      });
    });
  }
}

/** A run's result from how the run ended; never any of its output but parsed JSON and an error code. */
function outcome(end: GroupRunEnd, limits: CliLimits): CliResult {
  switch (end.kind) {
    case "cannotStart":
      return { ok: false, why: { kind: "not-started", code: errorCode(end.code) } };
    case "refused":
      // Refused by server/program-check.ts: nothing started, a fixed code; the path never goes into the result.
      return { ok: false, why: { kind: "not-started", code: "UNSAFE" } };
    case "timeout":
      return { ok: false, why: { kind: "timed-out", ms: limits.cliMs } };
    case "tooMuchOutput":
      return { ok: false, why: { kind: "too-much-output" } };
    case "cancelled":
      // Only this runner cancels a run, at its stop or its end, and answered then already.
      return { ok: false, why: { kind: "stopped" } };
    case "exit":
      break;
  }
  if (end.code !== 0 || end.signal !== null)
    return {
      ok: false,
      why: {
        kind: "exit",
        code: end.code,
        signal: end.signal !== null && /^SIG[A-Z0-9]{1,16}$/.test(end.signal) ? end.signal : null,
        error: paseoError(end.stderr) ?? paseoError(end.stdout),
      },
    };
  try {
    return { ok: true, output: JSON.parse(end.stdout) as unknown };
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
