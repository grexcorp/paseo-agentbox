import { WEEKLY_AFTER_START_MS, WEEKLY_HOUR, type BoxWeeklyView } from "../shared/box-updates";
import type { BoxUpdates, WeeklyMark } from "./box-updates";
import type { BuildConsent } from "./build-consent";
import type { Registrar, Registration } from "./lifetime";
import { wallMs } from "./time";

/** How often the weekly update looks whether its time has come. */
export const WEEKLY_LOOK_MS = 60_000;
/** A mark further ahead than this doesn't fit the host's clock: one of the two is, or was, wrong. */
const MARK_AHEAD_MS = 8 * 24 * 60 * 60_000;
/** How long the clock has to say so until the mark is the one taken for wrong; a clock is set right sooner after a start. */
export const WEEKLY_MARK_WRONG_MS = 24 * 60 * 60_000;

/** The Sunday `weeks` after the one of `at`'s week, at its hour by the host's clock, also over a change to or from summer time. */
function sunday(at: number, weeks: number): number {
  const day = new Date(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - day.getDay() + 7 * weeks, WEEKLY_HOUR).getTime();
}

/** The last time of the weekly update up to `at`. */
export function weeklyBefore(at: number): number {
  const time = sunday(at, 0);
  return time <= at ? time : sunday(at, -1);
}

/** Its first time after `at`. */
export function weeklyAfter(at: number): number {
  const time = sunday(at, 0);
  return time > at ? time : sunday(at, 1);
}

/** The date of `at` by the host's calendar, `YYYY-MM-DD`; two compare as text. */
export function hostDate(at: number): string {
  const day = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(day.getFullYear()).padStart(4, "0")}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

/** The time of the weekly update on the date `done`, by the host's clock now. */
function timeOn(done: string): number {
  const [year, month, day] = done.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, day, WEEKLY_HOUR).getTime();
}

export interface BoxWeeklyOptions {
  updates: Pick<BoxUpdates, "weekly" | "weeklyDone" | "updateWeekly">;
  consent: Pick<BuildConsent, "given">;
  /** Whether the setting says *Weekly*, read anew; null while it can't be read. Never throws. */
  setting: () => Promise<boolean | null>;
  lifetime: Registrar;
  now?: () => number;
}

/**
 * The weekly update (B41): on Sundays at 3:00 by the host's clock it begins *Update All* (`BoxUpdates.updateWeekly`). The
 * mark in the queue's file is the date of the last Sunday dealt with, so each is dealt with once, over restarts and in
 * another time zone too, and however many were missed, one run follows. While the setting, the mark or the user's agreement can't be read nothing
 * begins, and the next look asks again.
 */
export class BoxWeekly {
  /** Whether the setting may be another than the mark says: at the start, and once it was saved. */
  private unread = true;
  /** Whether `WEEKLY_AFTER_START_MS` have passed; `readyAt` says when on the wall clock, only to be shown. */
  private ready = false;
  private readonly readyAt: number;
  /** While the mark is too far ahead of the clock: what ends the wait until it is taken for wrong, and whether it is. */
  private ahead: (() => void) | null = null;
  private markWrong = false;
  private looking: Promise<void> | null = null;
  private again = false;
  private readonly registration: Registration;
  private readonly now: () => number;

  constructor(private readonly options: BoxWeeklyOptions) {
    this.now = options.now ?? wallMs;
    this.readyAt = this.now() + WEEKLY_AFTER_START_MS;
    this.registration = options.lifetime.own("begin", () => undefined);
    this.registration.later(WEEKLY_AFTER_START_MS, () => {
      this.ready = true;
      this.look();
    });
    this.registration.every(WEEKLY_LOOK_MS, () => this.look());
  }

  /** The setting was saved. */
  changed(): void {
    this.unread = true;
    this.look();
  }

  /** The last time and the next one, as if the setting said *Weekly*; null while the mark can't be read. Never throws. */
  async answer(): Promise<BoxWeeklyView | null> {
    const mark = await this.options.updates.weekly();
    if (mark === null) return null;
    const now = this.now();
    const next = this.due(mark)
      ? Math.max(now, this.ready ? now : this.readyAt)
      : weeklyAfter(mark.done === null || this.tooFarAhead(mark) ? now : Math.max(now, timeOn(mark.done)));
    return { last: mark.last, next: new Date(next).toISOString() };
  }

  /** Resolves once no look is under way. */
  async settled(): Promise<void> {
    while (this.looking !== null) await this.looking;
  }

  /** The date of the last Sunday whose time has passed. */
  private lastSunday(): string {
    return hostDate(weeklyBefore(this.now()));
  }

  /** Whether a time passed that is not dealt with. */
  private due({ done }: WeeklyMark): boolean {
    return done !== null && this.lastSunday() > done;
  }

  private tooFarAhead({ done }: WeeklyMark): boolean {
    return done !== null && timeOn(done) > this.now() + MARK_AHEAD_MS;
  }

  /**
   * Whether the mark was written while the host's clock was wrong: with it no week would come for long. Right after a
   * start it may be the clock that is wrong, so only once it has said so for `WEEKLY_MARK_WRONG_MS`.
   */
  private wrong(mark: WeeklyMark): boolean {
    if (!this.tooFarAhead(mark)) {
      this.ahead?.();
      this.ahead = null;
      this.markWrong = false;
    } else
      this.ahead ??= this.registration.later(WEEKLY_MARK_WRONG_MS, () => {
        this.markWrong = true;
        this.look();
      });
    return this.markWrong;
  }

  /** Looks once, one look at a time; one asked for meanwhile follows. */
  private look(): void {
    this.again = true;
    this.looking ??= (async () => {
      while (this.again && !this.registration.begun) {
        this.again = false;
        await this.lookOnce();
      }
    })().finally(() => (this.looking = null));
  }

  private async lookOnce(): Promise<void> {
    const { updates, consent, setting } = this.options;
    const mark = await updates.weekly();
    if (mark === null) return;
    const wrong = this.wrong(mark);
    const begins = this.ready && this.due(mark);
    if (!begins && !this.unread && !wrong) return;
    const agreed = begins ? await consent.given() : null;
    // Saved again from here on, it is read once more.
    this.unread = false;
    // Read last, so one turned off meanwhile begins nothing.
    const on = await setting();
    if (this.registration.begun) return;
    if (on === null) this.unread = true;
    else if (!on) {
      if (mark.done !== null && !(await updates.weeklyDone(null))) this.unread = true;
    } else if (mark.done === null || wrong) {
      // Turned on now: the times before are none of its own.
      if (!(await updates.weeklyDone(this.lastSunday()))) this.unread = true;
    } else if (begins && agreed !== null) await updates.updateWeekly(this.lastSunday(), agreed ? null : "notAllowed");
  }
}
