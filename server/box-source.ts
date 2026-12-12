import { spawn, type ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";
import { parseBoxList } from "../shared/boxes";
import type { BoxesResult } from "../shared/rpc";
import { SharedRead } from "./shared-read";

/** The daemon variable naming the box command; read from the daemon's environment only. */
export const BOX_COMMAND_VAR = "AGENT_VAULT_BOX_COMMAND";

/** The arguments the box command gets, always these. */
export const BOX_COMMAND_ARGS: readonly string[] = ["ls", "--json"];

/** How long a run may take; then the program and everything it started are killed. */
export const BOX_TIMEOUT_MS = 5_000;
/** The most output read from one run; more and the run fails. */
export const MAX_BOX_OUTPUT_BYTES = 1 << 20;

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

export interface BoxSourceOptions {
  daemonEnv: NodeJS.ProcessEnv;
  log: (message: string) => void;
  now?: () => number;
  /** Replaces the 5 s limit of a run, for tests. */
  timeoutMs?: number;
}

/**
 * Runs the box command for the box overview; the only place that starts it. The program is named by
 * `AGENT_VAULT_BOX_COMMAND` in the daemon's environment, never by a setting, so whoever can change
 * settings cannot make the daemon run a program of their choice. It runs without a shell, with the
 * arguments `ls --json`, in `/`, with only the allowed variables, in a process group of its own. A
 * run ends within the time limit whatever the program does: then the whole group is killed, also
 * what it started and left holding its output. A failure is one log line with the reason; the
 * program's output never reaches the log or the answer, and its error output is not read.
 */
export class BoxSource {
  private readonly shared = new SharedRead(() => this.run());
  private readonly now: () => number;
  private readonly running = new Set<() => void>();
  /** Set by `stop()`; from then on no program is started, also not by a read already queued. */
  private stopped = false;

  constructor(private readonly options: BoxSourceOptions) {
    this.now = options.now ?? Date.now;
  }

  /** A fresh list: calls at the same time share a run, never one that began before they asked. */
  read(): Promise<BoxesResult> {
    return this.shared.latest();
  }

  /** Ends a run under way at once, the programs it started with it; no run starts after it. */
  stop(): void {
    this.stopped = true;
    for (const end of this.running) end();
  }

  private async run(): Promise<BoxesResult> {
    const checkedAt = new Date(this.now()).toISOString();
    const none = { available: false, boxes: [], skipped: 0, checkedAt };
    const command = this.options.daemonEnv[BOX_COMMAND_VAR];
    // Not set: the overview is off, which is no fault worth a log line on every look.
    if (!command) return none;
    if (!isAbsolute(command)) {
      this.options.log(`box command: ${BOX_COMMAND_VAR} is not an absolute path`);
      return none;
    }
    const outcome = await this.runCommand(command, boxCommandEnv(this.options.daemonEnv));
    if (!outcome.ok) {
      this.options.log(`box command: ${outcome.reason}`);
      return none;
    }
    const list = parseBoxList(outcome.stdout);
    if (!list.ok) {
      this.options.log(`box command: ${list.reason}`);
      return none;
    }
    return { available: true, boxes: list.boxes, skipped: list.skipped, checkedAt };
  }

  /** Runs the program, never after a stop; the reason of a failure names no part of its output. */
  private runCommand(command: string, env: Record<string, string>): Promise<Outcome> {
    const timeoutMs = this.options.timeoutMs ?? BOX_TIMEOUT_MS;
    return new Promise((resolve) => {
      // The one place that spawns: a run detached from the daemon must not begin once it stops.
      if (this.stopped) {
        resolve({ ok: false, reason: STOPPED });
        return;
      }
      let child: ChildProcess;
      try {
        child = spawn(command, BOX_COMMAND_ARGS, {
          cwd: "/",
          env,
          shell: false,
          // A process group of its own, so a timeout kills everything the program started.
          detached: true,
          stdio: ["ignore", "pipe", "ignore"],
        });
      } catch (error) {
        resolve(cannotStart(error as NodeJS.ErrnoException));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const finish = (outcome: Outcome, kill: boolean) => {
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
        resolve(outcome);
      };
      const end = () => finish({ ok: false, reason: STOPPED }, true);
      this.running.add(end);
      // The deadline holds even when the program has ended but something it started keeps its
      // output open. The timer keeps the daemon up for at most that long; the child never does.
      const timer = setTimeout(() => finish({ ok: false, reason: `timeout after ${timeoutMs} ms` }, true), timeoutMs);
      child.unref();
      child.stdout?.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BOX_OUTPUT_BYTES) finish({ ok: false, reason: TOO_MUCH_OUTPUT }, true);
        else chunks.push(chunk);
      });
      child.on("error", (error: NodeJS.ErrnoException) => finish(cannotStart(error), true));
      child.on("close", (code, signal) => {
        if (signal) finish({ ok: false, reason: `ended by ${signal}` }, false);
        else if (code !== 0) finish({ ok: false, reason: `exit ${code}` }, false);
        else finish({ ok: true, stdout: Buffer.concat(chunks).toString("utf8") }, false);
      });
    });
  }
}

/** The reason of a run that printed more than the limit. */
const TOO_MUCH_OUTPUT = `output over ${MAX_BOX_OUTPUT_BYTES / (1 << 20)} MiB`;

/** The reason of a program that could not be started: the error code only. */
function cannotStart(error: NodeJS.ErrnoException): Outcome {
  return { ok: false, reason: `cannot start (${error.code ?? "error"})` };
}

/** The reason of a run ended by a stop, and of every read after it. */
const STOPPED = "stopped with the plugin";

type Outcome = { ok: true; stdout: string } | { ok: false; reason: string };
