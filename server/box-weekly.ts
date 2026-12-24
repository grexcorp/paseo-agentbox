import type { BoxWeeklyView } from "../shared/box-updates";
import type { BoxUpdates, WeeklyMark } from "./box-updates";
import type { BuildConsent } from "./build-consent";
import type { Registrar, Registration } from "./lifetime";
import { wallMs } from "./time";

/** How often the weekly update looks whether its time has come. */
export const WEEKLY_LOOK_MS = 60_000;
/** How long after the plugin's start it begins at the earliest, also one whose time passed while the plugin was off. */
export const WEEKLY_AFTER_START_MS = 10 * 60_000;
/** Its hour on a Sunday, in the time zone of the host. */
const HOUR = 3;
/** A mark further ahead than this was written while the host's clock was wrong: with it no week would come for long. */
const MARK_AHEAD_MS = 8 * 24 * 60 * 60_000;

/** The Sunday `weeks` after the one of `at`'s week, at `HOUR` by the host's clock, also over a change to or from summer time. */
function sunday(at: number, weeks: number): number {
  const day = new Date(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - day.getDay() + 7 * weeks, HOUR).getTime();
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

/** Whether the mark `since` can be so at `now`. */
const plausible = (since: number, now: number): boolean => since <= now + MARK_AHEAD_MS;

export interface BoxWeeklyOptions {
  updates: Pick<BoxUpdates, "weekly" | "weeklySince" | "updateWeekly">;
  consent: Pick<BuildConsent, "given">;
  /** Whether the setting says *Weekly*, read anew; null while it can't be read. Never throws. */
  setting: () => Promise<boolean | null>;
  lifetime: Registrar;
  now?: () => number;
}

/**
 * The weekly update (B41): on Sundays at 3:00 by the host's clock it begins *Update All* (`BoxUpdates.updateWeekly`). The
 * mark in the queue's file says up to when its times are dealt with, so each is dealt with once, over restarts too, and
 * however many were missed, one run follows. While the setting, the mark or the user's agreement can't be read nothing
 * begins, and the next look asks again.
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
    const since = mark.since === null ? now : Date.parse(mark.since);
    const next = this.due(mark)
      ? Math.max(now, this.ready ? now : this.readyAt)
      : weeklyAfter(plausible(since, now) ? Math.max(now, since) : now);
    return { last: mark.last, next: new Date(next).toISOString() };
  }

  /** Resolves once no look is under way. */
  async settled(): Promise<void> {
    while (this.looking !== null) await this.looking;
  }

  /** Whether a time passed that is not dealt with. */
  private due({ since }: WeeklyMark): boolean {
    return since !== null && weeklyBefore(this.now()) > Date.parse(since);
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
    if (!begins && !this.unread && (mark.since === null || plausible(Date.parse(mark.since), this.now()))) return;
    const agreed = begins ? await consent.given() : null;
    // Saved again from here on, it is read once more.
    this.unread = false;
    // Read last, so one turned off meanwhile begins nothing.
    const on = await setting();
    if (this.registration.begun) return;
    if (on === null) this.unread = true;
    else if (!on) {
      if (mark.since !== null && !(await updates.weeklySince(null))) this.unread = true;
    } else if (mark.since === null || !plausible(Date.parse(mark.since), this.now())) {
      // Turned on now: the times before are none of its own.
      if (!(await updates.weeklySince(new Date(this.now()).toISOString()))) this.unread = true;
    } else if (begins && agreed !== null) await updates.updateWeekly(agreed ? null : "notAllowed");
  }
}
