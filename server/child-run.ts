import { spawn } from "node:child_process";
import type { Deadline } from "./deadline";

/*
 * The one module that starts a child process, for both runners: the box command's (`server/box-command.ts`) and
 * the one of Paseo's CLI (`server/paseo-cli.ts`). The contract of a run is built here once: the program runs
 * without a shell, in `/`, in a process group of its own, with exactly the allowed variables of the daemon's
 * environment, its input closed and its output read through pipes, each kept up to a limit. A run ends by its
 * deadline (a `Deadline` of the plugin's `Lifetime`, so on the plugin's one clock) whatever the program does; however
 * it ends, it stops waiting on the deadline and the pipes are released, also when something the program started
 * still holds them. Callers get the run's result and a cancel, never the
 * process.
 */

/**
 * The variables Node adds to a child's environment from the daemon's own, even when the env object handed to
 * `spawn` leaves them out (`copyProcessEnvToEnv` in Node's `child_process`). Set to `undefined` as an own
 * property, Node leaves each out. On z/OS, Node adds a few more of its own; the plugin does not run there. One
 * more it adds cannot be left out: a daemon run under Node's permission model (`--permission`) has its permission
 * flags added to the child's `NODE_OPTIONS` (`copyPermissionModelFlagsToEnv`), whatever the env object holds, so
 * that a Node child runs under them too; that is a narrowing of B4 and PC2.
 */
export const NODE_IMPLICIT_ENV = Object.freeze(["NODE_V8_COVERAGE"] as const);

/** Only the `allowed` variables of `daemonEnv`, those that are set, nothing else. */
export function allowedVariables(daemonEnv: NodeJS.ProcessEnv, allowed: readonly string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of allowed) {
    const value = daemonEnv[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/**
 * A child's environment: the allowed variables (`allowedVariables`), and each name Node would add
 * (`NODE_IMPLICIT_ENV`) that is not one of them as an own property set to `undefined`, so the child gets
 * exactly the allowed ones (under Node's permission model, also its `NODE_OPTIONS`: `NODE_IMPLICIT_ENV`).
 */
export function childEnv(daemonEnv: NodeJS.ProcessEnv, allowed: readonly string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = allowedVariables(daemonEnv, allowed);
  for (const name of NODE_IMPLICIT_ENV) if (!Object.hasOwn(env, name)) env[name] = undefined;
  return env;
}

/** What a run is started with. */
export interface GroupRunSpec {
  /** An absolute path, or a name the PATH among the allowed variables finds. */
  program: string;
  argv: readonly string[];
  /** The environment the allowed variables are taken from. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The only variables the program gets, those of them that are set. */
  allowedEnv: readonly string[];
  /** Whether the error output is read too; otherwise it is not even opened. */
  stderr: boolean;
  /** The run's deadline, from the plugin's `Lifetime`; the run ends `timeout` once it has passed, at once if it has. */
  deadline: Deadline;
  /** The most bytes kept of each output read. */
  maxBytes: number;
  /** More output than `maxBytes`: `fail` ends the run, `cut` reads on and drops the rest. */
  whenOver: "fail" | "cut";
  /**
   * When the process group is killed: at every end (`always`), or only at one that is not the program's own exit
   * (`abnormal`: the deadline, too much output, an error Node reports, a cancel).
   */
  killGroup: "always" | "abnormal";
}

/** How a run ended: plain data, nothing of the process. */
export type GroupRunEnd =
  /** The program ended and its output was read to the end. */
  | { kind: "exit"; code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }
  /** It could not be started, or Node reported an error of the run; `code` is the error's code. */
  | { kind: "cannotStart"; code: string | undefined }
  | { kind: "timeout" }
  | { kind: "tooMuchOutput" }
  | { kind: "cancelled" };

/** A run under way: its end, and a way to end it first (its group is killed). */
export interface GroupRun {
  readonly result: Promise<GroupRunEnd>;
  /** Ends the run: kills its process group and releases its pipes. Nothing once it has ended. */
  cancel(): void;
}

/**
 * A runner of programs in this form: a spec in, a run out. `runInGroup` is the real one; Paseo's CLI runner takes one
 * in this form as its seam (`PaseoCliOptions.runner`), where tests put the in-process fake. Never throws.
 */
export type GroupRunner = (spec: GroupRunSpec) => GroupRun;

/** Starts `spec.program` as the module's comment says. Never throws: a program that cannot start ends `cannotStart`. */
export function runInGroup(spec: GroupRunSpec): GroupRun {
  let cancel = () => {};
  const result = new Promise<GroupRunEnd>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spec.program, [...spec.argv], {
        cwd: "/",
        env: childEnv(spec.daemonEnv, spec.allowedEnv),
        shell: false,
        // A process group of its own, so a deadline or a cancel kills the program with what it started in it.
        detached: true,
        stdio: ["ignore", "pipe", spec.stderr ? "pipe" : "ignore"],
        windowsHide: true,
      });
    } catch (error) {
      // Arguments it cannot pass at all, such as one with a NUL byte, throw.
      resolve({ kind: "cannotStart", code: (error as NodeJS.ErrnoException | null)?.code });
      return;
    }
    const stdout = new Capped(spec.maxBytes);
    const stderr = new Capped(spec.maxBytes);
    let done = false;
    let ended = () => {};
    const over = new Promise<void>((resolve) => (ended = resolve));
    const finish = (end: GroupRunEnd) => {
      if (done) return;
      done = true;
      ended();
      if (spec.killGroup === "always" || end.kind !== "exit") killGroup(child.pid);
      // Released on every path: a helper the program started out of the group's reach may still hold them.
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(end);
    };
    cancel = () => finish({ kind: "cancelled" });
    // The deadline holds even when the program has ended but something it started keeps its output open. Its run
    // rejects only once the deadline has passed (`over` never rejects); the child never keeps the daemon up.
    spec.deadline.run(Infinity, () => over).catch(() => finish({ kind: "timeout" }));
    child.unref();
    const read = (into: Capped) => (chunk: Buffer) => {
      if (into.add(chunk) || spec.whenOver === "cut") return;
      finish({ kind: "tooMuchOutput" });
    };
    child.stdout?.on("data", read(stdout));
    child.stderr?.on("data", read(stderr));
    child.on("error", (error: NodeJS.ErrnoException) => finish({ kind: "cannotStart", code: error.code }));
    child.on("close", (code, signal) =>
      finish({ kind: "exit", code, signal, stdout: stdout.text(), stderr: stderr.text() }),
    );
  });
  return { result, cancel: () => cancel() };
}

/** Kills the process group `pid` leads, if it is a pid at all; a group without members is gone already. */
function killGroup(pid: number | undefined): void {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is gone already.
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
