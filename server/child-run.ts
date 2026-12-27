import { spawn } from "node:child_process";
import type { Deadline } from "./deadline";
import { checkProgram } from "./program-check";

/*
 * The one module that starts a child process, for both runners: the boxes' (`server/box-command.ts`) and
 * the one of Paseo's CLI (`server/paseo-cli.ts`). The contract of a run is built here once: the program runs
 * without a shell, in `/`, in a process group of its own, with exactly the allowed variables of the daemon's
 * environment, its input closed, or the caller's bytes and then closed, and its output read through pipes, each kept up to a limit. Before the start,
 * `server/program-check.ts` decides whether the program may run at all (B26); a program it refuses never starts. The
 * file it checked is started, never a name, with the path as written (or as found on PATH) as its argv[0]. A run ends
 * by its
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
  /**
   * An absolute path, or a bare name looked up on the PATH among the allowed variables (Paseo's CLI); either way
   * checked by `server/program-check.ts` before each start, which also does the lookup.
   */
  program: string;
  argv: readonly string[];
  /** The folder it runs in, `/` without one. */
  folder?: string | undefined;
  /** The environment the allowed variables are taken from. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The only variables the program gets, those of them that are set. */
  allowedEnv: readonly string[];
  /**
   * Whether the error output is read too; otherwise it is not even opened. `tail` keeps the last `maxBytes` of it and,
   * whatever `whenOver` says, never ends the run for more.
   */
  stderr: boolean | "tail";
  /** What the program reads on its input, which then ends; without it the input is not even opened. */
  input?: Buffer | undefined;
  /** The run's deadline, from the plugin's `Lifetime`; the run ends `timeout` once it has passed, at once if it has. */
  deadline: Deadline;
  /** The most bytes kept of each output read. */
  maxBytes: number;
  /** More output than `maxBytes`: `fail` ends the run, `cut` drops what comes after, `tail` what came before. */
  whenOver: "fail" | "cut" | "tail";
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
  /** `server/program-check.ts` refused the program: nothing started. `path` is the part it names, for the log only. */
  | { kind: "refused"; path: string; reason: string }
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

/**
 * Starts `spec.program` as the module's comment says, once the check allowed it. Never throws: a program that is not
 * there or cannot start ends `cannotStart`, one the check refuses `refused`. A cancel or the deadline during the check
 * ends the run with nothing started. `gone` resolves once the program itself is no process any more, which is just
 * after the run's end when that killed it.
 */
export function runInGroup(spec: GroupRunSpec): GroupRun & { readonly gone: Promise<void> } {
  let cancel = () => {};
  let left = () => {};
  const gone = new Promise<void>((resolve) => (left = resolve));
  const result = new Promise<GroupRunEnd>((resolve) => {
    let child: ReturnType<typeof spawn> | undefined;
    const stdout = spec.whenOver === "tail" ? new Tail(spec.maxBytes) : new Capped(spec.maxBytes);
    const stderr =
      spec.stderr === "tail" || spec.whenOver === "tail" ? new Tail(spec.maxBytes) : new Capped(spec.maxBytes);
    let done = false;
    let ended = () => {};
    const over = new Promise<void>((resolve) => (ended = resolve));
    const finish = (end: GroupRunEnd) => {
      if (done) return;
      done = true;
      ended();
      if (child && (spec.killGroup === "always" || end.kind !== "exit")) killGroup(child.pid);
      // Released on every path: a helper the program started out of the group's reach may still hold them.
      child?.stdin?.destroy();
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      if (child?.pid === undefined) left();
      resolve(end);
    };
    cancel = () => finish({ kind: "cancelled" });
    // The deadline holds from before the check, and even when the program has ended but something it started keeps
    // its output open. Its run rejects only once the deadline has passed (`over` never rejects); the child never keeps
    // the daemon up.
    spec.deadline.run(Infinity, () => over).catch(() => finish({ kind: "timeout" }));
    const start = (program: string, argv0: string) => {
      try {
        child = spawn(program, [...spec.argv], {
          // The checked file starts; the program sees the path it was named by, as a program behind a link expects.
          argv0,
          cwd: spec.folder ?? "/",
          env: childEnv(spec.daemonEnv, spec.allowedEnv),
          shell: false,
          // A process group of its own, so a deadline or a cancel kills the program with what it started in it.
          detached: true,
          stdio: [spec.input === undefined ? "ignore" : "pipe", "pipe", spec.stderr ? "pipe" : "ignore"],
          windowsHide: true,
        });
      } catch (error) {
        // Arguments it cannot pass at all, such as one with a NUL byte, throw.
        finish({ kind: "cannotStart", code: (error as NodeJS.ErrnoException | null)?.code });
        return;
      }
      child.unref();
      // A program that ends without reading all of it closes the pipe: how the run ended says what came of it.
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(spec.input);
      const read = (into: Capped | Tail) => (chunk: Buffer) => {
        if (into.add(chunk) || spec.whenOver === "cut") return;
        finish({ kind: "tooMuchOutput" });
      };
      child.stdout?.on("data", read(stdout));
      child.stderr?.on("data", read(stderr));
      child.on("error", (error: NodeJS.ErrnoException) => finish({ kind: "cannotStart", code: error.code }));
      child.on("exit", () => left());
      child.on("close", (code, signal) =>
        finish({ kind: "exit", code, signal, stdout: stdout.text(), stderr: stderr.text() }),
      );
    };
    allowed(spec).then(
      (allowance) => {
        // Cancelled or past the deadline while the check ran: nothing starts.
        if (done) return;
        if (allowance.ok) start(allowance.path, allowance.found);
        else finish(allowance.end);
      },
      () => finish({ kind: "cannotStart", code: undefined }),
    );
  });
  return { result, gone, cancel: () => cancel() };
}

/**
 * The path to start and its argv[0], or how the run ends without a start, as `server/program-check.ts` decides it. A
 * bare name is looked up on the PATH the program gets, so the lookup and the start see the same one.
 */
async function allowed(
  spec: GroupRunSpec,
): Promise<{ ok: true; path: string; found: string } | { ok: false; end: GroupRunEnd }> {
  const check = await checkProgram({
    program: spec.program,
    pathValue: allowedVariables(spec.daemonEnv, spec.allowedEnv).PATH,
    uid: process.getuid?.(),
  });
  if (check.ok) return check;
  return {
    ok: false,
    end:
      check.kind === "refused"
        ? { kind: "refused", path: check.path, reason: check.reason }
        : { kind: "cannotStart", code: check.code },
  };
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

/** The end of an output: its last whole lines within a limit, so neither a character nor a word is cut in half. */
class Tail {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  private cut = false;

  constructor(private readonly max: number) {}

  /** Keeps the chunk and drops the oldest ones the limit does not need; more is never too much. */
  add(chunk: Buffer): boolean {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size - this.chunks[0]!.length >= this.max) {
      this.size -= this.chunks.shift()!.length;
      this.cut = true;
    }
    return true;
  }

  text(): string {
    const all = Buffer.concat(this.chunks);
    if (!this.cut && all.length <= this.max) return all.toString("utf8");
    const kept = all.subarray(-this.max);
    const line = kept.indexOf("\n");
    return line < 0 ? "" : kept.subarray(line + 1).toString("utf8");
  }
}
