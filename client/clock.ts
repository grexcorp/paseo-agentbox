/**
 * Every clock time and date the client shows, in the reader's language and zone: 12 or 24 hours, the order of day and
 * month and their names as the device writes them. The one home of time formats in `client/` (L15).
 *
 * Without making a format per call: `toLocaleTimeString` and the like make one on every call, which costs about a
 * tenth of a millisecond, so a list of a few thousand lines would take a second; even a format made once costs a few
 * microseconds a call. So each format is made once, in UTC, and read once into its pattern (`patternOf`): its parts in
 * order, the names of the weekdays, months and day periods, and how it writes the hour and day; a time is then written
 * from that pattern. The hour, minute and date come from the `Date`'s own getters, so they follow the reader's zone as
 * it is now, also after it changed.
 */

/** The formats of one language; `undefined` is the device's. */
export interface ClockFormat {
  /** A clock time, such as "17:40" or "5:40 PM", with the weekday when it is not the day of `now`. */
  clock(at: number, now: number): string;
  /** A date and clock time, such as "15 Dec, 03:00": for a time that may be days or weeks away. */
  dayClock(at: number): string;
  /** A date and clock time with the year, such as "15 Dec 2026, 03:00": for a time that may be long ago. */
  yearClock(at: number): string;
  /** A date with the year, such as "15 Dec 2026". */
  date(at: number): string;
  /** A time of day without a date, such as "9:05" or "9:05 AM": a schedule's, in the schedule's own zone. */
  timeOfDay(hour: number, minute: number): string;
  /** A calendar day kept as its midnight in UTC (a token's end), such as "2 Nov 2027", the same day in every zone. */
  utcDay(at: number): string;
}

/** What a time no date holds (NaN, or past a `Date`'s range) says, as the locale's own formatting says it. */
const INVALID = "Invalid Date";

/** The formats of `locale` (a BCP 47 tag; undefined for the device's language), made once. */
export function clockFormat(locale?: string): ClockFormat {
  const make = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  const hm = { hour: "numeric", minute: "2-digit" } as const;
  const time = make(hm);
  const weekdayTime = make({ weekday: "short", ...hm });
  const dayTime = make({ day: "numeric", month: "short", ...hm });
  const yearTime = make({ day: "numeric", month: "short", year: "numeric", ...hm });
  const day = make({ day: "numeric", month: "short", year: "numeric" });
  const by = (format: Intl.DateTimeFormat) => {
    const write = patternOf(format);
    return (at: number) => {
      const shown = wall(at);
      return shown === null ? INVALID : write(shown);
    };
  };
  const [timeOf, weekdayTimeOf, dayOf] = [patternOf(time), patternOf(weekdayTime), patternOf(day)];
  return {
    clock(at, now) {
      const [shown, today] = [wall(at), wall(now)];
      if (shown === null) return INVALID;
      const sameDay =
        today !== null && today.year === shown.year && today.month === shown.month && today.day === shown.day;
      return (sameDay ? timeOf : weekdayTimeOf)(shown);
    },
    dayClock: by(dayTime),
    yearClock: by(yearTime),
    date: by(day),
    timeOfDay: (hour, minute) => timeOf({ year: 2001, month: 0, day: 1, weekday: 1, hour, minute }),
    utcDay(at) {
      const d = new Date(at);
      if (Number.isNaN(d.getTime())) return INVALID;
      const [year, month, date] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
      return dayOf({ year, month, day: date, weekday: d.getUTCDay(), hour: 0, minute: 0 });
    },
  };
}

/** A wall time: what a clock in the reader's zone shows at an instant. */
interface Wall {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
}

/** `at`'s wall time in the reader's zone as it is now; null for a time no date holds. */
function wall(at: number): Wall | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    weekday: date.getDay(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

/** The UTC instant at a wall time, which a format made in UTC writes as that wall time. */
function instantOf(w: Wall): Date {
  const date = new Date(0);
  date.setUTCFullYear(w.year, w.month, w.day);
  date.setUTCHours(w.hour, w.minute, 0, 0);
  return date;
}

type Write = (shown: Wall) => string;

/** A UTC instant at a wall time, for reading a format's pattern. */
const utc = (month: number, day: number, hour: number) => new Date(Date.UTC(2001, month, day, hour, 4));

/**
 * How `format` writes a wall time held in UTC, read once from its parts: each literal as `format` writes it, the weekday, month
 * and day period by name (as they stand in this very format), the year in full, the minute in two digits, the hour on
 * its cycle (0 to 23, 1 to 12 or 0 to 11) and the hour and day with or without a leading zero. Checked once against the
 * format itself on every weekday, month and hour; a format it does not write so (other digits, other parts) is used as
 * it is, slower but right.
 */
function patternOf(format: Intl.DateTimeFormat): Write {
  // An engine without `formatToParts` (an older Hermes) writes each time by the format itself: slower, never wrong.
  if (typeof format.formatToParts !== "function") return (shown) => format.format(instantOf(shown));
  const parts = (date: Date) => format.formatToParts(date);
  const part = (date: Date, type: Intl.DateTimeFormatPartTypes) =>
    parts(date).find((p) => p.type === type)?.value ?? "";
  // 7 January 2001 was a Sunday.
  const weekdays = Array.from({ length: 7 }, (_, i) => part(utc(0, 7 + i, 12), "weekday"));
  const months = Array.from({ length: 12 }, (_, i) => part(utc(i, 15, 12), "month"));
  const periods = [part(utc(0, 15, 3), "dayPeriod"), part(utc(0, 15, 15), "dayPeriod")];
  const cycle = Number(part(utc(0, 15, 15), "hour")) === 15 ? 24 : 12;
  const midnight = Number(part(utc(0, 15, 0), "hour"));
  const padHour = part(utc(0, 15, 3), "hour").length === 2;
  const padDay = part(utc(0, 5, 12), "day").length === 2;
  const two = (n: number) => String(n).padStart(2, "0");
  const hourOf = (h: number) => {
    const shown = cycle === 24 ? h : h % 12 === 0 ? midnight : h % 12;
    return padHour ? two(shown) : String(shown);
  };
  const steps: ((w: Wall) => string)[] = literalsAsWritten(format, utc(10, 23, 15)).map(({ type, value }) => {
    if (type === "weekday") return (w) => weekdays[w.weekday]!;
    if (type === "month") return (w) => months[w.month]!;
    if (type === "dayPeriod") return (w) => periods[w.hour < 12 ? 0 : 1]!;
    if (type === "year") return (w) => String(w.year);
    if (type === "day") return (w) => (padDay ? two(w.day) : String(w.day));
    if (type === "hour") return (w) => hourOf(w.hour);
    if (type === "minute") return (w) => two(w.minute);
    return () => value;
  });
  const write: Write = (w) => {
    let text = "";
    for (const step of steps) text += step(w);
    return text;
  };
  const checks = [0, 1, 3, 9, 11, 12, 13, 15, 23].flatMap((hour) =>
    Array.from({ length: 12 }, (_, month) => {
      const date = new Date(Date.UTC(2001, month, 1 + ((hour + month) % 28), hour, 7));
      const w = { year: 2001, month, day: date.getUTCDate(), weekday: date.getUTCDay(), hour, minute: 7 };
      return { w, said: format.format(date) };
    }),
  );
  return checks.every(({ w, said }) => write(w) === said) ? write : (w) => format.format(instantOf(w));
}

/**
 * The parts of `format` at `date`, each literal as `format.format` writes it: Node's `formatToParts` may give a narrow
 * no-break space where `format` writes a plain one ("5:40 PM"). Each literal is the text between the parts around it.
 */
function literalsAsWritten(format: Intl.DateTimeFormat, date: Date): Intl.DateTimeFormatPart[] {
  const parts = format.formatToParts(date);
  const said = format.format(date);
  let at = 0;
  return parts.map((part, i) => {
    if (part.type !== "literal") {
      at = said.indexOf(part.value, at) + part.value.length;
      return part;
    }
    const next = parts.slice(i + 1).find((p) => p.type !== "literal");
    const end = next === undefined ? said.length : said.indexOf(next.value, at);
    const value = said.slice(at, end);
    at = end;
    return { type: "literal", value };
  });
}

const DEVICE = clockFormat();

/**
 * A clock time in the reader's zone and language, such as "17:40" or "5:40 PM", with the weekday when it is not today.
 * Only in the app: the daemon's zone is not the reader's, so texts made there say how long instead (`inTime` in
 * shared/claude-texts.ts).
 */
export const clock = DEVICE.clock;

/** A date and clock time in the reader's zone and language, such as "15 Dec, 03:00": an agent schedule's next run. */
export const dayClock = DEVICE.dayClock;

/** A date and clock time with the year, such as "15 Dec 2026, 03:00": when credentials were stored, a session ends. */
export const yearClock = DEVICE.yearClock;

/** A date with the year in the reader's language, such as "15 Dec 2026": when a certificate ends. */
export const date = DEVICE.date;

/** A time of day in the reader's language, such as "9:05" or "9:05 AM": a schedule's rhythm. */
export const timeOfDay = DEVICE.timeOfDay;

/** A calendar day kept in UTC, in the reader's language, such as "2 Nov 2027": when a Claude token ends. */
export const utcDay = DEVICE.utcDay;

/** The formats that write the minute of a zone, made once each; null for a zone the device does not know. */
const minuteFormats = new Map<string, Intl.DateTimeFormat | null>();

function minuteFormatOf(zone: string): Intl.DateTimeFormat | null {
  const known = minuteFormats.get(zone);
  if (known !== undefined) return known;
  let made: Intl.DateTimeFormat | null = null;
  try {
    made = new Intl.DateTimeFormat("en-US", { timeZone: zone, minute: "numeric" });
  } catch {
    // The name of no zone the device knows.
  }
  minuteFormats.set(zone, made);
  return made;
}

/**
 * Whether the clocks of two time zones (IANA names) show the same minute at the instant `at`, as those of zones whole
 * hours apart do; false where the device does not know one of them.
 */
export function sameMinute(zone: string, other: string, at: number): boolean {
  const [one, two] = [minuteFormatOf(zone), minuteFormatOf(other)];
  return one !== null && two !== null && one.format(at) === two.format(at);
}

/** The reader's time zone, as an IANA name ("Europe/Berlin"). */
export function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
