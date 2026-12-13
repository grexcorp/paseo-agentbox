import {
  boxActionArgv,
  type BoxAction,
  type BoxActionAnswer,
  type BoxJob,
} from "../shared/box-actions";
import { NOT_ABSOLUTE, type BoxCommand, type RunFailure, type RunResult } from "./box-command";

/** How long an action may take; then the program and everything it started are killed. */
export const BOX_ACTION_TIMEOUT_MS: Readonly<Record<BoxAction, number>> = {
  new: 15 * 60_000,
  renew: 15 * 60_000,
  stop: 2 * 60_000,
  start: 2 * 60_000,
  rm: 2 * 60_000,
};
/** The most read of each of an action's two outputs, only to tell "is in use"; the rest is dropped. */
export const BOX_ACTION_OUTPUT_BYTES = 64 * 1024;
/** The most actions under way at once, over all boxes. */
export const BOX_JOB_LIMIT = 4;
/** How long a finished job stays in the boxes answer, unless the box's next job replaces it. */
export const BOX_JOB_KEPT_MS = 10 * 60_000;

/** What the box command prints when it refuses because a chat or terminal runs in the box. */
const IN_USE = "is in use";

export interface BoxActionsOptions {
  /** The one runner of the box command, shared with the list; it holds the stop check. */
  command: BoxCommand;
  log: (message: string) => void;
  now?: () => number;
  /** Replace the deadlines of `BOX_ACTION_TIMEOUT_MS`, for tests. */
  timeoutMs?: Partial<Record<BoxAction, number>>;
  /** Replaces `BOX_JOB_LIMIT`, for tests. */
  limit?: number;
  /** Replaces `BOX_JOB_KEPT_MS`, for tests. */
  keptMs?: number;
}

/**
 * The box actions as jobs. A request is answered at once (Paseo gives up on a plugin call after
 * 30 s, and creating a box takes minutes); the job runs on and shows in the boxes answer. At most
 * one job per box at a time and `BOX_JOB_LIMIT` over all boxes. The argv comes only from
 * `boxActionArgv`. The program's output is read, capped, only to tell "is in use" from another
 * refusal; it never reaches the log, an answer or a job. One log line per finished job.
 */
export class BoxActions {
  /** The latest job of each box, under way or finished. */
  private readonly jobs = new Map<string, { job: BoxJob; done: Promise<void> }>();
  private readonly now: () => number;

  constructor(private readonly options: BoxActionsOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Starts the action `input` asks for, or says why not. Never throws, never waits for the program. */
  start(input: unknown): BoxActionAnswer {
    const { command, log } = this.options;
    if (command.stopping) return { ok: false, reason: "stopping" };
    const program = command.program();
    if (!program.ok) {
      if (program.reason === "notAbsolute") log(`box action: ${NOT_ABSOLUTE}`);
      return { ok: false, reason: "unavailable" };
    }
    const plan = boxActionArgv(input);
    if (!plan.ok) return { ok: false, reason: "invalid" };
    if (this.jobs.get(plan.name)?.job.state === "running" || this.running() >= (this.options.limit ?? BOX_JOB_LIMIT)) {
      return { ok: false, reason: "busy" };
    }
    const job: BoxJob = {
      action: plan.action,
      name: plan.name,
      data: plan.data,
      state: "running",
      reason: null,
      startedAt: new Date(this.now()).toISOString(),
      endedAt: null,
    };
    const run = command.run(plan.argv, {
      timeoutMs: this.options.timeoutMs?.[plan.action] ?? BOX_ACTION_TIMEOUT_MS[plan.action],
      maxBytes: BOX_ACTION_OUTPUT_BYTES,
      whenOver: "cut",
      stderr: true,
    });
    const done = run.then((result) => {
      const { state, reason, detail } = outcome(result);
      Object.assign(job, { state, reason, endedAt: new Date(this.now()).toISOString() });
      log(`box action: ${plan.argv.join(" ")}: ${state === "inUse" ? "in use" : state}${detail ? ` (${detail})` : ""}`);
    });
    this.jobs.set(plan.name, { job, done });
    return { ok: true };
  }

  /** The jobs under way and those that ended within `BOX_JOB_KEPT_MS`, as copies. */
  list(): BoxJob[] {
    const keptMs = this.options.keptMs ?? BOX_JOB_KEPT_MS;
    const now = this.now();
    for (const [name, { job }] of this.jobs) {
      if (job.endedAt !== null && now - Date.parse(job.endedAt) > keptMs) this.jobs.delete(name);
    }
    return [...this.jobs.values()].map(({ job }) => ({ ...job }));
  }

  /** Resolves once no job is under way. */
  async settled(): Promise<void> {
    await Promise.all([...this.jobs.values()].map(({ done }) => done));
  }

  private running(): number {
    let n = 0;
    for (const { job } of this.jobs.values()) if (job.state === "running") n++;
    return n;
  }
}

/** The text of a failed run's kind, as a job keeps it. */
const FAILURES: Record<RunFailure, NonNullable<BoxJob["reason"]>> = {
  unavailable: "could not start",
  cannotStart: "could not start",
  timeout: "timed out",
  signal: "ended by a signal",
  tooMuchOutput: "too much output",
  stopped: "stopped with the plugin",
};

/**
 * How a run went, as a job state, a fixed reason and a detail for the log made from the exit code
 * or the runner's reason. The output is only searched for "is in use", never kept or passed on.
 */
function outcome(result: RunResult): { state: BoxJob["state"]; reason: BoxJob["reason"]; detail: string | null } {
  if (!result.ok) return { state: "failed", reason: FAILURES[result.kind], detail: result.reason };
  switch (result.code) {
    case 0:
      return { state: "done", reason: null, detail: null };
    case 1: {
      const inUse = result.stdout.includes(IN_USE) || result.stderr.includes(IN_USE);
      return { state: inUse ? "inUse" : "refused", reason: null, detail: null };
    }
    case 2:
      return { state: "failed", reason: "bad arguments", detail: "bad arguments, exit 2" };
    default:
      return { state: "failed", reason: "unexpected exit code", detail: `exit ${result.code}` };
  }
}
