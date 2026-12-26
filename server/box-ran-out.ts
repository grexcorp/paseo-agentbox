import type { RanOut } from "../shared/box-memory";
import type { BoxUse } from "./box-cgroup";

/*
 * The boxes in which Linux ended programs as memory ran out (invariant B44): the box's own, at its limit, or the host's. The
 * kernel only counts them for as long as the box runs, and says neither when nor which. So the plugin notes when it first
 * saw a number: what happened is news for a day, or until the box gets another limit, and only a higher number after that.
 */

/** How long that a box ran out of memory is news. */
export const RAN_OUT_NEWS_MS = 24 * 60 * 60_000;

/** A box's highest number: since when it was seen, with which limit, and whether the box had another one since. */
interface Seen extends Pick<BoxUse, "group" | "limit"> {
  programs: number;
  at: number;
  over: boolean;
}

export class RanOutBoxes {
  private readonly seen = new Map<string, Seen>();

  /** `now` is a time in ms that never goes back. */
  constructor(private readonly now: () => number) {}

  /** What the numbers of the running box `name` say of it; null for none ended, or where the kernel does not say. */
  of(name: string, { group, ended, limit }: Pick<BoxUse, "group" | "ended" | "limit">): RanOut | null {
    if (ended === null) return null;
    let seen = this.seen.get(name);
    // A lower number of the same group was only read earlier, for another window, and says nothing new.
    if (seen === undefined || seen.group !== group || seen.programs < ended) {
      seen = { group, programs: ended, limit, at: this.now(), over: false };
      this.seen.set(name, seen);
    } else if (seen.programs === ended && seen.limit !== limit) seen.over = true;
    if (seen.programs === 0) return null;
    return { programs: seen.programs, lately: !seen.over && this.now() - seen.at < RAN_OUT_NEWS_MS };
  }
}
