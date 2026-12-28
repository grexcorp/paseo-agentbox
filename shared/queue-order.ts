import { sameData } from "./same-data";

/*
 * What waits for what in the queue of tasks as its entries are put in another order: the one home of it, for the daemon,
 * which decides by it (`server/queue/rules.ts`), and for the dialogs, which show before the press what will come of it.
 */

/** What an entry that waits waits for (`Waits` in `server/queue/format.ts` says what each means). */
export type LineWaits =
  { readonly on: "none" | "settled" } | { readonly on: "entry" | "skipped"; readonly number: number };

/** An entry in the line; one with a chat waits for nothing. */
export interface InLine {
  readonly number: number;
  readonly waits?: LineWaits;
}

/** What an entry waits for that is to wait for the one right above it, `above`: for nothing yet when none is there. */
export const behind = (above: InLine | undefined): LineWaits =>
  above === undefined ? { on: "settled" } : { on: "entry", number: above.number };

/** `entries` with every entry that waited for `number` waiting for `waits` instead. */
export function rewaited<E extends InLine>(entries: readonly E[], number: number, waits: LineWaits): E[] {
  return entries.map((e) => (e.waits?.on === "entry" && e.waits.number === number ? { ...e, waits } : e));
}

type Waiting<E> = E & { readonly waits: LineWaits };
/** The entry `number`, if it waits. */
const waitingIn = <E extends InLine>(entries: readonly E[], number: number): Waiting<E> | undefined =>
  entries.find((e): e is Waiting<E> => e.number === number && e.waits !== undefined);

/**
 * `entries` without the waiting entry `number`: what waited for it waits for what it waited for itself, or for the one
 * above it when it didn't wait by choice, as that choice was made for this entry alone.
 */
export function takenOut<E extends InLine>(entries: readonly E[], number: number): readonly E[] {
  const entry = waitingIn(entries, number);
  if (entry === undefined) return entries;
  const waits = entry.waits.on === "none" ? behind(entries[entries.indexOf(entry) - 1]) : entry.waits;
  return rewaited(
    entries.filter((e) => e !== entry),
    number,
    waits,
  );
}

/**
 * Puts the waiting `entry` at `index` of `entries`, which no longer hold it. Unless it doesn't wait by choice, it joins
 * the line there: it waits for the entry right above it, and the one right below waits for it, if that waited for the
 * same one or for none any more. One that waits for the owner's word after a skip goes on waiting for it.
 */
function putIn<E extends InLine>(entries: readonly E[], entry: Waiting<E>, index: number): E[] {
  const above = entries[index - 1];
  const below = entries[index];
  const rest = entries.slice(index);
  if (entry.waits.on === "none") return [...entries.slice(0, index), entry, ...rest];
  const waits = entry.waits.on === "skipped" ? entry.waits : behind(above);
  if (below?.waits !== undefined && (below.waits.on === "settled" || sameData(below.waits, behind(above))))
    rest[0] = { ...below, waits: { on: "entry", number: entry.number } };
  return [...entries.slice(0, index), { ...entry, waits }, ...rest];
}

/**
 * `entries` with the waiting entry `number` right above the entry `before`, or at the end (null); the same ones where it
 * stands there already, null where no other entry has the number `before`, or none that waits has `number`.
 */
export function movedTo<E extends InLine>(
  entries: readonly E[],
  number: number,
  before: number | null,
): readonly E[] | null {
  const entry = waitingIn(entries, number);
  if (entry === undefined) return null;
  if (before === number || (entries[entries.indexOf(entry) + 1]?.number ?? null) === before) return entries;
  const rest = takenOut(entries, number);
  const index = before === null ? rest.length : rest.findIndex((e) => e.number === before);
  return index === -1 ? null : putIn(rest, entry, index);
}
