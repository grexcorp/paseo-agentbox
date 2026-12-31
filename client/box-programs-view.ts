import type { BoxHolds } from "../shared/box-programs";
import type { RowFact } from "./box-ports-view";
import { BOX_TEXTS } from "./boxes-texts";
import { clock, dayClock } from "./clock";
import { count, listOf } from "./count";
import type { Known } from "./known";

/*
 * What the opened row of a box says keeps it from its update (invariant B40): the programs that run in it, each with
 * its name and since when. While that is not known, the row's general sentence stands: never that nothing runs.
 */

const T = BOX_TEXTS.holds;

/** From here on a weekday says too little of a time. */
const WEEKDAY_MS = 6 * 24 * 60 * 60_000;

/** Since when, in the reader's zone: the time alone today, with the weekday this week, else with the date. */
const sinceClock = (at: number, now: number): string => (now - at < WEEKDAY_MS ? clock(at, now) : dayClock(at));

/** The programs of `holds` as one list, the oldest first, and how many more; null for none. Pure. */
export function programsLine({ programs, more }: BoxHolds, now: number): string | null {
  const named = programs.map(({ name, since }) =>
    T.program(name, since === null ? null : sinceClock(Date.parse(since), now)),
  );
  if (named.length === 0) return more === 0 ? null : count(more, "program");
  return listOf([...named, ...(more === 0 ? [] : [count(more, "more", "more")])]);
}

/** Whether `facts` hold the line of a box that waits until nothing runs in it. */
export const asksHolds = (facts: readonly RowFact[]): boolean => facts.some(({ waits }) => waits === true);

/** `facts` with that line saying what still runs, as far as `known` says it. Pure. */
export function withHolds(facts: readonly RowFact[], known: Known<BoxHolds | null>, now: number): RowFact[] {
  const holds = known.state === "read" ? known.value : null;
  if (holds === null) return [...facts];
  const programs = programsLine(holds, now);
  const value = programs === null ? T.session : T.programs(programs);
  return facts.map((fact) => (fact.waits ? { ...fact, value } : fact));
}
