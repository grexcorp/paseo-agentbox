/**
 * The formats of the reader's zone, made once: `toLocaleTimeString` and the like make a new one on every call, which
 * costs about a tenth of a millisecond, so a list of a few thousand lines would take a second.
 */
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const DAY_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

/**
 * A clock time in the reader's zone, such as "17:40", with the weekday when it is not today. Only
 * in the app: the daemon's zone is not the reader's, so texts made there say how long instead
 * (`inTime` in shared/claude-texts.ts).
 */
export function clock(at: number, now: number): string {
  const date = new Date(at);
  const time = TIME.format(date);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay ? time : `${WEEKDAY.format(date)} ${time}`;
}

/**
 * A date and clock time in the reader's zone, such as "15 Dec 03:00": for a time that may be days or weeks away
 * (an agent schedule's next run), where `clock`'s weekday would not say which week.
 */
export function dayClock(at: number): string {
  const date = new Date(at);
  return `${DAY_MONTH.format(date)} ${TIME.format(date)}`;
}
