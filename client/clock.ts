/**
 * Clock times in the reader's zone, without making a format per call: `toLocaleTimeString` and the like make one on
 * every call, which costs about a tenth of a millisecond, so a list of a few thousand lines would take a second. The
 * hour, minute, weekday and date come from the `Date`'s own getters, so they follow the reader's zone as it is now,
 * also after it changed; only the names of the weekdays and months come from a format, made once in UTC, where they
 * do not depend on the zone.
 */
const WEEKDAYS = names({ weekday: "short" }, 7, (i) => Date.UTC(1970, 0, 4 + i)); // 4 January 1970 was a Sunday.
const MONTHS = names({ month: "short" }, 12, (i) => Date.UTC(1970, i, 15));

function names(options: Intl.DateTimeFormatOptions, count: number, at: (i: number) => number): string[] {
  const format = new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
  return Array.from({ length: count }, (_, i) => format.format(at(i)));
}

/** "17:40": en-GB's two-digit hour and minute. */
function timeOf(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Whether `date` holds a time; a `Date` past its range or of NaN holds none, and the locale calls it "Invalid Date". */
function valid(date: Date): boolean {
  return !Number.isNaN(date.getTime());
}

/**
 * A clock time in the reader's zone, such as "17:40", with the weekday when it is not today. Only
 * in the app: the daemon's zone is not the reader's, so texts made there say how long instead
 * (`inTime` in shared/claude-texts.ts).
 */
export function clock(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  // What the locale's own formatting said: no day is the same as a valid one.
  if (!valid(date)) return valid(today) ? "Invalid Date Invalid Date" : "Invalid Date";
  const sameDay =
    today.getFullYear() === date.getFullYear() &&
    today.getMonth() === date.getMonth() &&
    today.getDate() === date.getDate();
  return sameDay ? timeOf(date) : `${WEEKDAYS[date.getDay()]} ${timeOf(date)}`;
}

/**
 * A date and clock time in the reader's zone, such as "15 Dec 03:00": for a time that may be days or weeks away
 * (an agent schedule's next run), where `clock`'s weekday would not say which week.
 */
export function dayClock(at: number): string {
  const date = new Date(at);
  if (!valid(date)) return "Invalid Date Invalid Date";
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${timeOf(date)}`;
}
