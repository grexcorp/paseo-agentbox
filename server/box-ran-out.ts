import type { RanOut } from "../shared/box-memory";
import type { BoxUse } from "./box-cgroup";

/*
 * The boxes in which Linux ended programs as memory ran out (invariant B44): the box's own, at its limit, or the host's. The
 * kernel only counts them for as long as the box runs, and says neither when nor which. So the plugin notes when it first
 * saw a number: what happened is news for a day, or until the box gets another limit, and only a number after that.
 */

/** How long that a box ran out of memory is news. */
export const RAN_OUT_NEWS_MS = 24 * 60 * 60_000;

export class RanOutBoxes {
  /** Of each box the number seen last, since when and with which limit, and how long its programs had run then. */
  private readonly seen = new Map<string, { programs: number; limit: number | null; at: number; ran: number }>();

  /** `now` is a time in ms that never goes back. */
  constructor(private readonly now: () => number) {}

  /** What the numbers of the running box `name` say of it; null for none ended, or where the kernel does not say. */
  of(name: string, { ended, limit, ran }: Pick<BoxUse, "ended" | "limit" | "ran">): RanOut | null {
    if (ended === null) return null;
    const before = this.seen.get(name);
    // Its programs ran for less time than before: the box was started again since, and counts from nothing.
    const same = before !== undefined && before.programs === ended && before.ran <= ran;
    const seen = same ? { ...before, ran } : { programs: ended, limit, at: this.now(), ran };
    this.seen.set(name, seen);
    if (ended === 0) return null;
    return { programs: ended, lately: seen.limit === limit && this.now() - seen.at < RAN_OUT_NEWS_MS };
  }
}
