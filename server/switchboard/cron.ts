// The minimum-interval check for agent schedules, ported from Switchboard's `server/cron.ts` (its spec #1
// "Stage 3", guard rails; its GLOSSARY "Minimum interval"): every run Paseo would start between now and the
// expiry, found the way Paseo finds them, and refused when none comes before the expiry or any two are closer
// than the minimum.
//
// Paseo 0.18.2 and 0.19.1 read a cron expression with `@getpaseo/protocol/schedule/cron-expression`
// and find the next run with a minute-by-minute scan over the wall clock of the schedule's time zone
// (UTC without one; `packages/server/src/server/schedule/cron.ts`). 0.20.3 finds the same runs with a
// search over the day's UTC offsets (Switchboard's docs/agents/paseo-facts.md, "Scheduler"). This file
// accepts the same grammar, minus nothing Paseo would read differently, and scans the same way, so the
// check sees exactly the runs Paseo will start, repeated wall-clock times after a DST change included. It
// is written here rather than imported: the protocol package is 18 MB with its own dependencies, and its
// scan is not published at all. The wall clock of a minute is the UTC fields of that minute moved by the
// zone's offset from UTC then, read from `Intl` as Paseo 0.20.3 and 0.21.2 read it (`createCronOffsetReader` in
// `dist/server/server/schedule/cron.js`: `timeZoneName: "longOffset"`, floored to whole minutes); no clock time is
// formatted (test C9).

/** Paseo's five fields and their bounds. Names, `?`, `L`, `#`, 7 for Sunday and seconds are not Paseo's grammar. */
const FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 6 },
] as const;

interface Field {
  /** Paseo: a field starting with `*` is a wildcard; it decides how day of month and day of week combine. */
  wildcard: boolean;
  values: ReadonlySet<number>;
}

/** The longest expression read; Paseo's grammar needs far less for anything useful. */
const EXPRESSION_LIMIT = 200;
const NUMBER = /^\d{1,2}$/;
const STEP = /^[1-9]\d{0,1}$/;

function range(start: number, end: number, step: number): number[] {
  const values: number[] = [];
  for (let value = start; value <= end; value += step) values.push(value);
  return values;
}

/** One field as Paseo reads it, or null. A step after a plain number (`5/10`) is refused, as Paseo's validation does. */
function parseField(source: string, bounds: { min: number; max: number }): Field | null {
  const values = new Set<number>();
  for (const part of source.split(",")) {
    const [base, step, extra] = part.split("/");
    if (base === undefined || base === "" || extra !== undefined) return null;
    if (step !== undefined && !STEP.test(step)) return null;
    const by = step === undefined ? 1 : Number(step);
    if (base === "*") {
      for (const value of range(bounds.min, bounds.max, by)) values.add(value);
      continue;
    }
    const span = /^(\d{1,2})-(\d{1,2})$/.exec(base);
    if (span) {
      const start = Number(span[1]);
      const end = Number(span[2]);
      if (start > end || start < bounds.min || end > bounds.max) return null;
      for (const value of range(start, end, by)) values.add(value);
      continue;
    }
    if (step !== undefined || !NUMBER.test(base)) return null;
    const value = Number(base);
    if (value < bounds.min || value > bounds.max) return null;
    values.add(value);
  }
  return { wildcard: source.startsWith("*"), values };
}

/** A cron expression in Paseo's grammar, normalised to single spaces; null when Paseo's grammar does not cover it. */
export interface Cron {
  expression: string;
  fields: readonly [Field, Field, Field, Field, Field];
}

export function parseCron(source: string): Cron | null {
  if (source.length > EXPRESSION_LIMIT || !/^[0-9*,\-/ ]+$/.test(source)) return null;
  const parts = source.trim().split(/ +/);
  if (parts.length !== 5) return null;
  const fields: Field[] = [];
  for (const [i, part] of parts.entries()) {
    const field = parseField(part, FIELDS[i]!);
    if (field === null) return null;
    fields.push(field);
  }
  return { expression: parts.join(" "), fields: fields as unknown as Cron["fields"] };
}

/**
 * Whether `name` is a time zone Paseo accepts (it asks `Intl` the same way) whose offset from UTC `Intl` names.
 * Kept to name characters only.
 */
export function validTimeZone(name: string): boolean {
  if (name.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name }).format(new Date(0));
    return offsetReader(name)(0) !== null;
  } catch {
    return false;
  }
}

interface WallClock {
  minute: number;
  hour: number;
  dayOfMonth: number;
  month: number;
  dayOfWeek: number;
}

const QUARTER = 15 * 60_000;

/** The wall clock UTC shows at `ms`. */
function utcFields(ms: number): WallClock {
  const d = new Date(ms);
  return {
    minute: d.getUTCMinutes(),
    hour: d.getUTCHours(),
    dayOfMonth: d.getUTCDate(),
    month: d.getUTCMonth() + 1,
    dayOfWeek: d.getUTCDay(),
  };
}

/** `GMT`, `GMT+05:45` or `GMT-03:30:00`: the zone's offset from UTC as `Intl` names it with `longOffset`. */
const LONG_OFFSET = /^GMT(?:([+-])(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * The time zone's offset from UTC at `ms` in milliseconds, as Paseo reads it: `Intl`'s long offset, floored to whole
 * minutes, as cron observes whole local minutes. Null when `Intl` names an offset in another form.
 */
function offsetReader(timeZone: string): (ms: number) => number | null {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
  return (ms) => {
    const name = formatter.formatToParts(new Date(ms)).find((part) => part.type === "timeZoneName")?.value ?? "";
    const offset = LONG_OFFSET.exec(name);
    if (offset === null) return null;
    const [, sign, hours, minutes, seconds] = offset;
    if (sign === undefined) return 0;
    const size = Number(hours) * 60 + Number(minutes) + Number(seconds ?? 0) / 60;
    return Math.floor((sign === "-" ? -1 : 1) * size) * 60_000;
  };
}

/**
 * The wall clock at a UTC minute, as Paseo reads it, or null when the zone's offset cannot be read. Asking `Intl`
 * every minute of 90 days takes most of a second, so the offset is asked once per quarter hour: every offset in use
 * is a multiple of 15 minutes and changes on a quarter hour, so the minutes of a quarter keep its first one's. An
 * offset that is no such multiple is asked every minute.
 */
function wallClockReader(timeZone: string | undefined): (ms: number) => WallClock | null {
  if (timeZone === undefined) return utcFields;
  const offsetAt = offsetReader(timeZone);
  let quarter = Number.NaN;
  let start: number | null = null;
  return (ms) => {
    const q = Math.floor(ms / QUARTER);
    if (q !== quarter) {
      quarter = q;
      start = offsetAt(q * QUARTER);
    }
    const offset = start !== null && start % QUARTER === 0 ? start : offsetAt(ms);
    return offset === null ? null : utcFields(ms + offset);
  };
}

function matches(cron: Cron, at: WallClock): boolean {
  const [minute, hour, dayOfMonth, month, dayOfWeek] = cron.fields;
  const dom = dayOfMonth.values.has(at.dayOfMonth);
  const dow = dayOfWeek.values.has(at.dayOfWeek);
  // Paseo: both day fields must match when one is a wildcard; otherwise either does.
  const day = dayOfMonth.wildcard || dayOfWeek.wildcard ? dom && dow : dom || dow;
  return day && minute.values.has(at.minute) && hour.values.has(at.hour) && month.values.has(at.month);
}

/** How a schedule's runs compare with its expiry and the minimum interval. */
export type Spacing = "ok" | "too-close" | "never";

/** When a schedule's runs are looked for (GLOSSARY "Minimum interval"), in milliseconds. */
export interface RunWindow {
  /** The request; runs come after it. */
  from: number;
  /** The earliest moment the schedule can expire; the first run must come before it. */
  expires: number;
  /** The latest moment it can expire; the minimum interval holds for every run up to it. */
  until: number;
}

/**
 * Walks every minute after `from` up to `until`, as Paseo does. "never" without a run before
 * `expires`, whatever runs follow; else it stops at the first run closer than `minGapMs` to the one
 * before. The walk is bounded by the window, which the caller bounds by the longest expiry; the runs
 * counted are bounded by the window over the minimum.
 */
export function spacing(
  cron: Cron,
  timeZone: string | undefined,
  { from, expires, until }: RunWindow,
  minGapMs: number,
): Spacing {
  const wallClock = wallClockReader(timeZone);
  let previous: number | null = null;
  // Paseo's first run is the first matching minute after the creation.
  for (let ms = (Math.floor(from / 60_000) + 1) * 60_000; ms <= until; ms += 60_000) {
    // Paseo completes a schedule at its expiry before it starts a run due at the same moment.
    if (previous === null && ms >= expires) return "never";
    const at = wallClock(ms);
    // Fail closed: without the zone's offset no run can be told.
    if (at === null) return "never";
    if (!matches(cron, at)) continue;
    if (previous !== null && ms - previous < minGapMs) return "too-close";
    previous = ms;
  }
  return previous === null ? "never" : "ok";
}
