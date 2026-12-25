import { WEEKLY_AFTER_START_MS, WEEKLY_HOUR, type BoxWeeklyView } from "../shared/box-updates";
import type { BoxUpdates, WeeklyMark } from "./box-updates";
import type { BuildConsent } from "./build-consent";
import type { Registrar, Registration } from "./lifetime";
import { wallMs } from "./time";

/** How often the weekly update looks whether its time has come. */
export const WEEKLY_LOOK_MS = 60_000;
/** A mark further ahead than this was noted while the host's clock was wrong: with it no Sunday would come for long. */
const MARK_AHEAD_MS = 8 * 24 * 60 * 60_000;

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
  updates: Pick<BoxUpdates, "weekly" | "noteWeekly" | "updateWeekly">;
  consent: Pick<BuildConsent, "given">;
  /** Whether the setting says *Weekly*, read anew; null while it can't be read. Never throws. */
  setting: () => Promise<boolean | null>;
  lifetime: Registrar;
  now?: () => number;
}

/**
 * The weekly update (B41): on Sundays at 3:00 by the host's clock it begins *Update All* (`BoxUpdates.updateWeekly`). The
 * mark in the queue's file is the date of the last Sunday dealt with, so each is dealt with once, over restarts and in
 * another time zone too, and however many were missed, one run follows. While the setting or the mark can't be read nothing
 * begins, and the next look asks again; without the user's agreement (B38) the week is passed over.
 */
export class BoxWeekly {
  /** Whether the setting may be another than the mark says: at the start, and once it was saved. */
  private unread = true;
  /** Whether `WEEKLY_AFTER_START_MS` have passed; `readyAt` says when on the wall clock, only to be shown. */
  private ready = false;
  private readonly readyAt: number;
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
  private due({ on, done }: WeeklyMark): boolean {
    return on && done !== null && this.lastSunday() > done;
  }

  private tooFarAhead({ done }: WeeklyMark): boolean {
    return done !== null && timeOn(done) > this.now() + MARK_AHEAD_MS;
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
    const begins = this.ready && this.due(mark);
    if (!begins && !this.unread && !(mark.on && this.tooFarAhead(mark))) return;
    const agreed = begins && (await consent.given());
    // Saved again from here on, it is read once more.
    this.unread = false;
    // Read last, so one turned off meanwhile begins nothing.
    const on = await setting();
    if (this.registration.begun) return;
    if (on === null) this.unread = true;
    else if (!on) {
      if (mark.on && !(await updates.noteWeekly({ on, done: mark.done }))) this.unread = true;
    } else if (!mark.on || this.tooFarAhead(mark)) {
      // Turned on now, or noted by a wrong clock: it begins with the next Sunday that is not dealt with.
      const last = this.lastSunday();
      const done = mark.done === null || this.tooFarAhead(mark) || last > mark.done ? last : mark.done;
      if (!(await updates.noteWeekly({ on, done }))) this.unread = true;
    } else if (begins) await updates.updateWeekly(this.lastSunday(), agreed ? null : "notAllowed");
  }
}
