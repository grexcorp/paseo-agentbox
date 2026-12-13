import { spawn, type ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";
import { STOPPED_WITH_PLUGIN, type BoxActionArgv } from "../shared/box-actions";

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
  const env: Record<string, string> = {};
  for (const key of ALLOWED_ENV) {
    const value = daemonEnv[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** Why the variable names no program to run, when it is set. */
export const NOT_ABSOLUTE = `${BOX_COMMAND_VAR} is not an absolute path`;

/** The program the variable names, or why there is none. */
export type BoxProgram = { ok: true; path: string } | { ok: false; reason: "unset" | "notAbsolute" };

/** What a run may take and read. */
export interface RunLimits {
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
  | { ok: true; code: number; stdout: string; stderr: string }
  | { ok: false; kind: RunFailure; reason: string };

export interface BoxCommandOptions {
  daemonEnv: NodeJS.ProcessEnv;
  /** The plugin's stop: once it aborts, runs under way are killed and no run starts. */
  signal?: AbortSignal;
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

  constructor(private readonly options: BoxCommandOptions) {
    const { signal } = options;
    if (signal?.aborted) this.stop();
    else signal?.addEventListener("abort", () => this.stop(), { once: true });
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
    return new Promise((resolve) => {
      // Checked where the program starts: a run detached from the daemon must not begin once it stops.
      if (this.stopped) {
        resolve({ ok: false, kind: "stopped", reason: STOPPED_WITH_PLUGIN });
        return;
      }
      const program = this.program();
      if (!program.ok) {
        resolve({ ok: false, kind: "unavailable", reason: program.reason === "unset" ? `${BOX_COMMAND_VAR} is not set` : NOT_ABSOLUTE });
        return;
      }
      let child: ChildProcess;
      try {
        child = spawn(program.path, [...argv], {
          cwd: "/",
          env: boxCommandEnv(this.options.daemonEnv),
          shell: false,
          // A process group of its own, so a deadline or a stop kills the program with what it started in it.
          detached: true,
          stdio: ["ignore", "pipe", limits.stderr ? "pipe" : "ignore"],
        });
      } catch (error) {
        resolve(cannotStart(error as NodeJS.ErrnoException));
        return;
      }
      const stdout = new Capped(limits.maxBytes);
      const stderr = new Capped(limits.maxBytes);
      let done = false;
      const finish = (result: RunResult, kill: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.running.delete(end);
        if (kill && child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // The group is gone already.
          }
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve(result);
      };
      const end = () => finish({ ok: false, kind: "stopped", reason: STOPPED_WITH_PLUGIN }, true);
      this.running.add(end);
      // The deadline holds even when the program has ended but something it started keeps its
      // output open. The timer keeps the daemon up for at most that long; the child never does.
      const timer = setTimeout(
        () => finish({ ok: false, kind: "timeout", reason: `timeout after ${limits.timeoutMs} ms` }, true),
        limits.timeoutMs,
      );
      child.unref();
      const read = (into: Capped) => (chunk: Buffer) => {
        if (into.add(chunk) || limits.whenOver === "cut") return;
        finish({ ok: false, kind: "tooMuchOutput", reason: tooMuchOutput(limits.maxBytes) }, true);
      };
      child.stdout?.on("data", read(stdout));
      child.stderr?.on("data", read(stderr));
      child.on("error", (error: NodeJS.ErrnoException) => finish(cannotStart(error), true));
      child.on("close", (code, signal) => {
        if (signal) finish({ ok: false, kind: "signal", reason: `ended by ${signal}` }, false);
        else finish({ ok: true, code: code ?? -1, stdout: stdout.text(), stderr: stderr.text() }, false);
      });
    });
  }
}

/** Output kept up to a limit; what comes after it is dropped. */
class Capped {
  private readonly chunks: Buffer[] = [];
  private size = 0;

  constructor(private readonly max: number) {}

  /** Keeps what fits; false once more came than fits. */
  add(chunk: Buffer): boolean {
    const room = this.max - this.size;
    if (room > 0) this.chunks.push(chunk.length <= room ? chunk : chunk.subarray(0, room));
    this.size += chunk.length;
    return this.size <= this.max;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

/** The reason of a run that printed more than its limit. */
function tooMuchOutput(maxBytes: number): string {
  const mib = maxBytes / (1 << 20);
  return Number.isInteger(mib) ? `output over ${mib} MiB` : `output over ${maxBytes / 1024} KiB`;
}

/** The reason of a program that could not be started: the error code only. */
function cannotStart(error: NodeJS.ErrnoException): RunResult {
  return { ok: false, kind: "cannotStart", reason: `cannot start (${error.code ?? "error"})` };
}
