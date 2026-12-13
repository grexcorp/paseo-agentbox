import { z } from "zod";

/*
 * Caps for what other apps can write: the settings documents (the host's and this device's). The
 * cap is checked on the value as it comes, before any item is read, so a value past it costs no
 * work per item: no item's schema, refinement or transform runs, and no check compares items. A
 * cap checked after the items (`z.array(item).max(n)`) refuses the value only once every item
 * was parsed.
 */

/** An array of at most `max` items of `item`; a longer one is refused before any item is read. */
export function cappedArray<Item extends z.ZodType>(item: Item, max: number) {
  return z
    .custom<unknown[]>((value) => !Array.isArray(value) || value.length <= max, { message: `At most ${max}` })
    .pipe(z.array(item));
}

/** A record of at most `max` entries; a larger one is refused before any key or value is read. */
export function cappedRecord<Key extends z.core.$ZodRecordKey, Value extends z.ZodType>(key: Key, value: Value, max: number) {
  return z
    .custom<Record<string, unknown>>((input) => typeof input !== "object" || input === null || Object.keys(input).length <= max, {
      message: `At most ${max}`,
    })
    .pipe(z.record(key, value));
}
