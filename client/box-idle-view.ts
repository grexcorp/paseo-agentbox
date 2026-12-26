import { IDLE_HOURS, idleHoursOf, type IdleHours, type IdleStopped } from "../shared/box-idle";
import type { BoxSettings } from "../shared/box-settings";
import { BOX_TEXTS } from "./boxes-texts";
import { dayClock } from "./clock";

/*
 * What the Boxes tab says of boxes the daemon stops as nothing runs in them (invariant B48): the choices of the setting, a
 * stopped box's line, and what an opened row says and offers. The app only saves a choice (`server/box-idle.ts` stops).
 */

const T = BOX_TEXTS.idle;

/** What can be chosen, for the setting's select. */
export const IDLE_OPTIONS = IDLE_HOURS.map((hours) => ({ label: T.option(hours), value: String(hours) }));

/** The choice of the select's `value`; undefined for one it does not have. */
export const idleHoursIn = (value: string): IdleHours | undefined =>
  IDLE_HOURS.find((hours) => String(hours) === value);

/** When the box was stopped so, as its line and its opened row say it. */
const stoppedTime = ({ at }: IdleStopped[number]): string => dayClock(Date.parse(at));

/** What a box stopped so says in its line. */
export const idleStoppedText = (stopped: IdleStopped[number]): string => T.stopped(stoppedTime(stopped));

/** The opened row's line: when the box was stopped so, else what is chosen for it; null while the setting is off. */
export function idleLine(settings: BoxSettings, stopped: IdleStopped[number] | null, name: string): string | null {
  if (stopped !== null) return T.stoppedAt(stoppedTime(stopped), stopped.hours);
  if (settings.idleHours === 0) return null;
  const hours = idleHoursOf(settings, name);
  return hours === 0 ? T.keeps : T.stops(hours);
}

/** The change that keeps the box `name` running, or takes that back. Pure. */
export function withKeepRunning(name: string, keep: boolean): (saved: BoxSettings) => BoxSettings {
  return (saved) => {
    const { [name]: _before, ...others } = saved.keepRunning;
    return { ...saved, keepRunning: keep ? { ...others, [name]: true } : others };
  };
}
