import { z } from "zod";

/*
 * Caps for what other apps can write: the settings documents (the host's and this device's). The
 * cap is checked on the value as it comes, before any item is read, so a value past it costs no
 * work per item: no item's schema, refinement or transform runs, and no check compares items. A
 * cap checked after the items (`z.array(item).max(n)`) refuses the value only once every item
 * was parsed.
 */

const atMost = (max: number) => ({ message: `At most ${max}` });

/** Whether `value` is not an array of more than `max` items; the length is all that is read. */
const arrayWithin = (value: unknown, max: number) => !Array.isArray(value) || value.length <= max;

/** Whether `value` is not an object of more than `max` keys; the keys are all that is read. */
const recordWithin = (value: unknown, max: number) =>
  typeof value !== "object" || value === null || Object.keys(value).length <= max;

/** An array of at most `max` items of `item`; a longer one is refused before any item is read. */
export function cappedArray<Item extends z.ZodType>(item: Item, max: number) {
  return z.custom<unknown[]>((value) => arrayWithin(value, max), atMost(max)).pipe(z.array(item));
}

/** A record of at most `max` entries; a larger one is refused before any key or value is read. */
export function cappedRecord<Key extends z.core.$ZodRecordKey, Value extends z.ZodType>(
  key: Key,
  value: Value,
  max: number,
) {
  return z.custom<Record<string, unknown>>((input) => recordWithin(input, max), atMost(max)).pipe(z.record(key, value));
}

/**
 * A record as `cappedRecord` that reads as empty when it is within the cap but does not parse (not a
 * record, or one key or value that does not parse). The leniency is inside the cap: a larger record is
 * still refused before any key or value is read. An array is not a record and reads as empty whatever its
 * length; the record's type check turns it down before any item is read.
 */
export function cappedRecordOrEmpty<Key extends z.core.$ZodRecordKey, Value extends z.ZodType>(
  key: Key,
  value: Value,
  max: number,
) {
  return z
    .custom<Record<string, unknown>>((input) => Array.isArray(input) || recordWithin(input, max), atMost(max))
    .pipe(z.record(key, value).catch(() => ({}) as z.output<z.ZodRecord<Key, Value>>));
}

/**
 * `schema`, which may read what does not parse as a fallback (`.catch`), behind the cap of its list
 * `field`: a value whose `field` is an array of more than `max` items is refused before anything of it
 * is read, so the cap is never inside the leniency.
 */
export function cappedListIn<Schema extends z.ZodType>(field: string, max: number, schema: Schema) {
  return z
    .custom<unknown>(
      (value) =>
        typeof value !== "object" || value === null || arrayWithin((value as Record<string, unknown>)[field], max),
      atMost(max),
    )
    .pipe(schema);
}
