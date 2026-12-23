// The plugin's lifetime: its clock, every remaining time, the work that must end with it and its stop. One object, made
// once in `createPlugin` with the clock the plugin runs on (`PluginDeps.time`, the real one unless a test hands in the
// manual one), so every deadline, bounded wait, scheduled task and hook bound under it runs on that one clock.
// Its parts: the stop with its two moments and the plugin's way to Paseo (`PluginStop` in `server/stop.ts`, the one
// place every registration passes) and the remaining time of a deadline (`server/deadline.ts`).
import { Deadline, type Late } from "./deadline";
import { answerWithin, PluginStop, type PaseoCalls } from "./stop";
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
 * then, early). Every task `Registration.later` and `Registration.every` set goes through it.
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

/**
 * What a part that must end with the plugin is handed: only the way to register with the stop (`Lifetime.own`), which
 * answers its `Registration`.
 */
export interface Registrar {
  own<P extends StopPhase>(phase: P, step: StopStep<P>): Registration;
}

/**
 * What an owner gets once it has registered with the stop (`Lifetime.own`): the lifetime's clock, its deadlines and
 * bounded waits, the stop's state and, only here, what starts work that outlives a call or hangs on the stop's begin
 * (`background`, `answerWithin`, `later`, `every`, `signal`). The lifetime itself offers none of these, so a part that
 * takes the whole `Lifetime` cannot start such work without registering, and the lifetime is no `Registration`.
 */
export interface Registration extends Pick<
  Lifetime,
  "time" | "begun" | "deadline" | "wait" | "within" | "timeoutSignal"
> {
  /** A signal that aborts once the stop has begun. */
  readonly signal: AbortSignal;
  /**
   * Runs `work`, which an RPC, a hook or a timer hands on so as to answer first, and counts it as under way: the stop
   * waits for it, before its writes, as for the call that began it, and it runs under the same refusals. Started once
   * the stop has begun too, as the rest of the work under way that hands it on. `work` catches its own errors: a
   * rejection is dropped.
   */
  background(work: () => Promise<void>): void;
  /**
   * Runs `work` as background work (`background`) and resolves once it has ended or `boundMs` have passed on the
   * lifetime's clock, whichever comes first: how a hook handler whose work may take longer than its share answers
   * within its own bound (`HookShare.boundMs`), measured on the same clock. `work` catches its own errors.
   */
  answerWithin(boundMs: number, work: () => Promise<void>): Promise<void>;
  /**
   * Runs `task` once `ms` have passed on the lifetime's clock, unless the stop has begun by then; answers what cancels
   * it. Set once the stop has begun, it never runs.
   */
  later(ms: number, task: () => void): () => void;
  /**
   * Runs `task` every `ms` on the lifetime's clock, each time `ms` after the last, until it is cancelled or the stop
   * has begun; answers what cancels it. Set once the stop has begun, it never runs.
   */
  every(ms: number, task: () => void): () => void;
}

/**
 * The plugin's lifetime: the stop (`PluginStop`: its moments, its refusals and `host`, which gives each hook handler its
 * share and bound) with the clock it runs on, which also times its deadlines, bounded waits and scheduled tasks, and the
 * owners registered with it, whose steps the stop runs (`stopWithin`). Work that outlives a call starts only from an
 * owner's `Registration`, never from the lifetime itself.
 */
export class Lifetime extends PluginStop implements Registrar {
  /** The steps registered for each phase after `begin`, in the order they were registered. */
  private readonly steps = new Map<(typeof STOP_PHASES)[number], Array<(deadline: Deadline) => unknown>>();
  /** The stop's deadline and the phases it has started so far (`stopWithin`); none until it runs. */
  private stopping: { deadline: Deadline; started: Set<(typeof STOP_PHASES)[number]> } | null = null;
  /** The `begin` steps not yet run. */
  private readonly closing: Array<() => void> = [];

  /**
   * `options.clock` is the one clock of the plugin (the real one by default), which times everything under the lifetime,
   * the request budget included; `options.log` gets the line of a hook handler still running past its bound.
   */
  constructor(options: { clock?: Clock; log?: (line: LogText) => void } = {}) {
    super({ clock: options.clock ?? REAL_CLOCK, log: options.log });
  }

  /**
   * Registers an owner: work that must end with the plugin (a store's writes, a part that closes, the runs of a
   * program), with the phase of the stop its `step` runs in. Answers the owner's `Registration`: a part is handed
   * `Registrar` alone, so it reaches the clock, its deadlines and the stop's state only by registering. A `begin` step
   * registered once the stop has begun runs at once, and so does a step of a phase the stop has already started (with
   * the stop's deadline), which is not waited for.
   */
  own<P extends StopPhase>(phase: P, step: StopStep<P>): Registration {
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
    return this.registration();
  }

  /** A registered owner's view of the lifetime (`Registration`). */
  private registration(): Registration {
    // Read as the lifetime's state changes.
    const begun = () => this.begun;
    const signal = () => this.stopSignal;
    const time = this.clock;
    return {
      time,
      get begun() {
        return begun();
      },
      get signal() {
        return signal();
      },
      deadline: (ms, ends) => this.deadline(ms, ends),
      wait: this.wait.bind(this) as Lifetime["wait"],
      within: this.within.bind(this) as Lifetime["within"],
      timeoutSignal: (ms) => this.timeoutSignal(ms),
      background: (work) => this.handOn(work),
      answerWithin: (boundMs, work) => answerWithin((w) => this.handOn(w), this.clock.timer, boundMs, work),
      later: (ms, task) => this.scheduled((ends) => this.clock.timer(timerDelay(ms), () => (ends(), task()))),
      every: (ms, task) => {
        let cancel: () => void = NOTHING;
        const next = () => {
          cancel = this.clock.timer(timerDelay(ms), () => {
            next();
            task();
          });
        };
        return this.scheduled(() => (next(), () => cancel()));
      },
    };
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
        // The writes handed in are waited for once the calls under way, which may hand in more, have ended.
        if (phase === "write") await deadline.wait(this.idle(), { resolve: undefined });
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

  /** Paseo's calls as the last hook, RPC or connected app brought them, or null before the first one (`PluginStop`). */
  get paseoSeen(): PaseoCalls | null {
    return this.lastPaseo;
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
    return this.deadline(ms).waitOnce(work, late);
  }

  /** A signal aborted once `ms` have passed on the lifetime's clock. */
  timeoutSignal(ms: number): AbortSignal {
    return timeoutSignal(ms, this.clock);
  }

  /** A task `start` sets, cancelled once the stop begins; `start` gets what it calls once the task is over. */
  private scheduled(start: (ends: () => void) => () => void): () => void {
    if (this.begun) return NOTHING;
    const ends = () => this.stopSignal.removeEventListener("abort", cancel);
    const stopTimer = start(ends);
    const cancel = () => {
      ends();
      stopTimer();
    };
    this.stopSignal.addEventListener("abort", cancel, { once: true });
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
