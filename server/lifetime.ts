// The plugin's lifetime: its clock, every remaining time, the work that must end with it and its stop. One object, made
// once in `createPlugin` with the clock the plugin runs on (`PluginDeps.time`, the real one unless a test hands in the
// manual one), so every deadline, bounded wait, scheduled task and hook bound under it runs on that one clock.
// Its parts: the stop with its two moments and the plugin's way to Paseo (`PluginStop` in `server/stop.ts`, the one
// place every registration passes) and the remaining time of a deadline (`server/deadline.ts`).
import { Deadline, DeadlineError } from "./deadline";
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

/** What a bounded wait does once its deadline has passed: reject with what `reject` gives, or resolve with `resolve`. */
export type Late<L> = { reject: () => unknown } | { resolve: L };

/**
 * The plugin's lifetime: the stop (`PluginStop`: its moments, its refusals and `host`, which gives each hook handler its
 * share and bound) with the clock it runs on, which also times its deadlines, bounded waits and scheduled tasks.
 */
export class Lifetime extends PluginStop {
  /**
   * `options.clock` is the one clock of the plugin (the real one by default); `options.budgetTimer` times the request
   * budget alone where a test still hands one in (the clock's timer by default); `options.log` gets the line of a hook
   * handler still running past its bound.
   */
  constructor(options: { clock?: Clock; budgetTimer?: Timer; log?: (line: LogText) => void } = {}) {
    const clock = options.clock ?? REAL_CLOCK;
    super({ clock, timer: options.budgetTimer ?? clock.timer, log: options.log });
  }

  /** The clock everything under the lifetime runs on. */
  get time(): Clock {
    return this.clock;
  }

  /**
   * A deadline `ms` from now on the lifetime's clock; only `Infinity` gives one that never runs out, any other time
   * that is no finite number (`NaN`, `-Infinity`) one that has run out at once.
   */
  deadline(ms: number): Deadline {
    return ms === Infinity ? Deadline.none(this.clock) : Deadline.start(ms, this.clock);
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
    const begin = typeof work === "function" ? work : () => work;
    if (typeof work !== "function") work.catch(() => undefined);
    // The work's own error stays its own, also a `DeadlineError` of a limit of its own.
    let own = false;
    return deadline
      .run<T | L>(Infinity, () =>
        begin().catch((error: unknown) => {
          own = true;
          throw error;
        }),
      )
      .catch((error: unknown) => {
        if (own || !(error instanceof DeadlineError)) throw error;
        if ("reject" in late) throw late.reject();
        return late.resolve;
      });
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
