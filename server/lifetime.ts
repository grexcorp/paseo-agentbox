// The plugin's lifetime: its clock, every remaining time, the work that must end with it and its stop. One object, made
// once in `createPlugin` with the clock the plugin runs on (`PluginDeps.time`, the real one unless a test hands in the
// manual one), so every deadline, bounded wait, scheduled task and hook bound under it runs on that one clock.
// Its parts: the stop with its two moments and the plugin's way to Paseo (`PluginStop` in `server/stop.ts`, the one
// place every registration passes) and the remaining time of a deadline (`server/deadline.ts`).
import { Deadline, type Late } from "./deadline";
import { answerWithin, PluginStop, type Timer } from "./stop";
import { REAL_CLOCK, type Clock } from "./time";
import type { LogText } from "./log-text";

/**
 * An abort signal that fires after `ms` on `clock` (the real one by default, whose timer does not keep the process
 * alive): for parts that have no lifetime of their own yet; `Lifetime.timeoutSignal` gives one on the lifetime's clock.
 */
export function timeoutSignal(ms: number, clock: Clock = REAL_CLOCK): AbortSignal {
  const controller = new AbortController();
  clock.timer(ms, () => controller.abort());
  return controller.signal;
}

/**
 * A signal that fires when any of `signals` does, and `release` to take its listeners off them
 * again. Call `release` when the work is done: a signal that lives as long as the plugin would
 * otherwise collect one listener per call.
 */
export function anySignal(signals: readonly (AbortSignal | undefined)[]): { signal: AbortSignal; release(): void } {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const sources = signals.filter((s): s is AbortSignal => s !== undefined);
  for (const s of sources) {
    if (s.aborted) controller.abort();
    else s.addEventListener("abort", abort, { once: true });
  }
  return {
    signal: controller.signal,
    release: () => {
      for (const s of sources) s.removeEventListener("abort", abort);
    },
  };
}

/** The longest delay a timer counts: a real timer runs a longer one after about 1 ms. */
const TIMER_MAX_MS = 2 ** 31 - 1;

/**
 * `ms` as a timer can count it: a time before now runs at once, one past about 24.8 days waits that long (and runs
 * then, early). Every task `Lifetime.later` and `Lifetime.every` set goes through it.
 */
export function timerDelay(ms: number): number {
  return Math.min(Math.max(0, ms), TIMER_MAX_MS);
}

export type { Late } from "./deadline";

/**
 * The phases of the stop after it began, in the order it runs them: the reads the stop decides with, then the
 * revocations, then the writes handed in (and the parts that close), then what only reports. Each phase starts once
 * every owner of the one before has ended, or the stop's deadline has passed.
 */
export const STOP_PHASES = ["read", "revoke", "write", "report"] as const;

/** A phase of the stop: `begin`, the moment it begins (`PluginStop.begin`), or one of `STOP_PHASES`. */
export type StopPhase = "begin" | (typeof STOP_PHASES)[number];

/**
 * What an owner does in its phase. At `begin` it closes (nothing new starts, runs under way are ended) and waits for
 * nothing; in the later phases it answers once its work has ended, and the stop waits for that until its deadline,
 * which the step gets. A step's error is dropped: the stop goes on.
 */
export type StopStep<P extends StopPhase> = P extends "begin" ? () => void : (deadline: Deadline) => unknown;

/** What a part that must end with the plugin is handed: only the way to register with the stop, see `own`. */
export interface Owners {
  own<P extends StopPhase>(phase: P, step: StopStep<P>): Owned;
}

/** The lifetime as an owner gets it once registered: its clock, its deadlines and waits, its tasks and the stop's state. */
export type Owned = Omit<Lifetime, "own" | "stopWithin" | "begin" | "end" | "host">;

/**
 * The plugin's lifetime: the stop (`PluginStop`: its moments, its refusals and `host`, which gives each hook handler its
 * share and bound) with the clock it runs on, which also times its deadlines, bounded waits and scheduled tasks, and the
 * owners registered with it, whose steps the stop runs (`stopWithin`).
 */
export class Lifetime extends PluginStop implements Owners {
  /** The steps registered for each phase after `begin`, in the order they were registered. */
  private readonly steps = new Map<(typeof STOP_PHASES)[number], Array<(deadline: Deadline) => unknown>>();
  /** The stop's deadline and the phases it has started so far (`stopWithin`); none until it runs. */
  private stopping: { deadline: Deadline; started: Set<(typeof STOP_PHASES)[number]> } | null = null;
  /** The `begin` steps not yet run. */
  private readonly closing: Array<() => void> = [];

  /**
   * `options.clock` is the one clock of the plugin (the real one by default); `options.budgetTimer` times the request
   * budget alone where a test still hands one in (the clock's timer by default); `options.log` gets the line of a hook
   * handler still running past its bound.
   */
  constructor(options: { clock?: Clock; budgetTimer?: Timer; log?: (line: LogText) => void } = {}) {
    const clock = options.clock ?? REAL_CLOCK;
    super({ clock, timer: options.budgetTimer ?? clock.timer, log: options.log });
  }

  /**
   * Registers an owner: work that must end with the plugin (a store's writes, a part that closes, the runs of a
   * program), with the phase of the stop its `step` runs in. Answers the lifetime as the owner uses it: a part is handed
   * `Owners` alone, so it reaches the clock, its deadlines and the stop's state only by registering. A `begin` step
   * registered once the stop has begun runs at once, and so does a step of a phase the stop has already started (with
   * the stop's deadline), which is not waited for.
   */
  own<P extends StopPhase>(phase: P, step: StopStep<P>): Owned {
    if (phase === "begin") {
      const close = step as StopStep<"begin">;
      if (this.begun) void dropped(close);
      else this.closing.push(close);
    } else {
      const later = phase as (typeof STOP_PHASES)[number];
      const run = step as (deadline: Deadline) => unknown;
      const stopping = this.stopping;
      if (stopping?.started.has(later)) void dropped(() => run(stopping.deadline));
      else this.steps.set(later, [...(this.steps.get(later) ?? []), run]);
    }
    return this;
  }

  /** The stop has begun: nothing new starts, and every owner's `begin` step runs, in the order they registered. */
  override begin(): void {
    super.begin();
    for (const close of this.closing.splice(0)) void dropped(close);
  }

  /**
   * The plugin's stop: begins it, runs the steps of each phase in `STOP_PHASES` in turn, side by side within a phase,
   * each phase waited for until `deadline` has passed, then ends it (`end`), also when a step failed or the deadline
   * passed. Every step is started, also once the deadline has passed, so each owner closes; it is just not waited for.
   */
  async stopWithin(deadline: Deadline): Promise<void> {
    const stopping = (this.stopping = { deadline, started: new Set<(typeof STOP_PHASES)[number]>() });
    try {
      this.begin();
      for (const phase of STOP_PHASES) {
        stopping.started.add(phase);
        const running = (this.steps.get(phase) ?? []).map((step) => dropped(() => step(deadline)));
        await deadline.wait(Promise.all(running), { resolve: undefined });
      }
    } finally {
      await this.end();
    }
  }

  /** The clock everything under the lifetime runs on. */
  get time(): Clock {
    return this.clock;
  }

  /**
   * A deadline `ms` from now on the lifetime's clock, run out sooner once `ends` aborts (a time limit a test ends by
   * hand); only `Infinity` gives one that never runs out on the clock, any other time that is no finite number (`NaN`,
   * `-Infinity`) one that has run out at once.
   */
  deadline(ms: number, ends?: AbortSignal): Deadline {
    return ms === Infinity ? Deadline.none(this.clock, ends) : Deadline.start(ms, this.clock, ends);
  }

  /**
   * Waits for `work` until `deadline` has passed: its answer or its own error, or once the deadline has passed (at
   * once when it already has) what `late` says, a rejection or a value. `work` is outside work already under way, or
   * what starts it: then it is started only while the deadline has not passed, so work not begun by then is not begun
   * at all. The work is not cancelled; what it answers after that is dropped.
   */
  wait<T>(work: Promise<T> | (() => Promise<T>), deadline: Deadline, late: { reject: () => unknown }): Promise<T>;
  wait<T, L>(work: Promise<T> | (() => Promise<T>), deadline: Deadline, late: { resolve: L }): Promise<T | L>;
  wait<T, L>(work: Promise<T> | (() => Promise<T>), deadline: Deadline, late: Late<L>): Promise<T | L> {
    return deadline.wait(work, late);
  }

  /**
   * `wait` under a deadline of its own, `ms` from now on the lifetime's clock, whose timer is let go once the wait has
   * ended: for one wait on outside work with a time limit of its own.
   */
  within<T>(ms: number, work: Promise<T>, late: { reject: () => unknown }): Promise<T>;
  within<T, L>(ms: number, work: Promise<T>, late: { resolve: L }): Promise<T | L>;
  within<T, L>(ms: number, work: Promise<T>, late: Late<L>): Promise<T | L> {
    const deadline = this.deadline(ms);
    return deadline.wait(work, late).finally(() => deadline.release());
  }

  /** A signal aborted once `ms` have passed on the lifetime's clock. */
  timeoutSignal(ms: number): AbortSignal {
    return timeoutSignal(ms, this.clock);
  }

  /**
   * Runs `work` as background work the stop counts and resolves once it has ended or `boundMs` have passed on the
   * lifetime's clock, whichever comes first: how a hook handler whose work may take longer than its share answers
   * within its own bound (`HookShare.boundMs`), measured on the same clock. `work` catches its own errors.
   */
  answerWithin(boundMs: number, work: () => Promise<void>): Promise<void> {
    return answerWithin(this, this.clock.timer, boundMs, work);
  }

  /**
   * Runs `task` once `ms` have passed on the lifetime's clock, unless the stop has begun by then; answers what cancels
   * it. Set once the stop has begun, it never runs.
   */
  later(ms: number, task: () => void): () => void {
    return this.scheduled((ends) => this.clock.timer(timerDelay(ms), () => (ends(), task())));
  }

  /**
   * Runs `task` every `ms` on the lifetime's clock, each time `ms` after the last, until it is cancelled or the stop
   * has begun; answers what cancels it. Set once the stop has begun, it never runs.
   */
  every(ms: number, task: () => void): () => void {
    let cancel: () => void = NOTHING;
    const next = () => {
      cancel = this.clock.timer(timerDelay(ms), () => {
        next();
        task();
      });
    };
    return this.scheduled(() => (next(), () => cancel()));
  }

  /** A task `start` sets, cancelled once the stop begins; `start` gets what it calls once the task is over. */
  private scheduled(start: (ends: () => void) => () => void): () => void {
    if (this.begun) return NOTHING;
    const ends = () => this.signal.removeEventListener("abort", cancel);
    const stopTimer = start(ends);
    const cancel = () => {
      ends();
      stopTimer();
    };
    this.signal.addEventListener("abort", cancel, { once: true });
    return cancel;
  }
}

const NOTHING = () => undefined;

/** What `step` answers, settled: its value or error dropped, a throw at once too. */
function dropped(step: () => unknown): Promise<void> {
  try {
    return Promise.resolve(step()).then(NOTHING, NOTHING);
  } catch {
    return Promise.resolve();
  }
}
