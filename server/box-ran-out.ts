import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { RanOut } from "../shared/box-memory";
import { BOX_NAME_PATTERN, MAX_BOXES } from "../shared/boxes";
import type { BoxUse } from "./box-cgroup";
import type { DataFolder } from "./data-dir";
import { errorCode, failure, logLine, type LogText } from "./log-text";
import type { Clock } from "./time";

/*
 * The boxes in which Linux ended programs as memory ran out (invariant B44): the box's own, at its limit, or the host's. The
 * kernel only counts them for as long as the box runs, and says neither when nor which. So the plugin notes when it first
 * saw a number: what happened is news for a day, or until the box gets another limit, and only a higher number after that.
 * The note lies in the data folder, so a restart of the plugin makes nothing old new (B316).
 */

/** How long that a box ran out of memory is news. */
export const RAN_OUT_NEWS_MS = 24 * 60 * 60_000;
/** The note's file in the plugin's data folder. */
export const RAN_OUT_FILE = "box-ran-out.json";
/**
 * How long after a start without a note a box's first number is one of before, whose time nobody knows: a few looks at the
 * running boxes (`MEMORY_LOOK_MS`), also with a Podman that is slow to answer.
 */
export const UNKNOWN_FOR_MS = 5 * 60_000;
/** The number of this start of the host: with the next one the kernel numbers the control groups anew. */
const BOOT_ID = "/proc/sys/kernel/random/boot_id";

const noteSchema = z.object({
  boot: z.string().nullable(),
  boxes: z
    .array(
      z.object({
        name: z.string().regex(BOX_NAME_PATTERN),
        group: z.string(),
        programs: z.number().int().positive(),
        limit: z.number().int().nonnegative().nullable(),
        at: z.iso.datetime().nullable(),
        over: z.boolean(),
      }),
    )
    .max(MAX_BOXES),
});
type Noted = z.output<typeof noteSchema>["boxes"][number];

/** A box's highest number: since when it was seen, with which limit, and whether the box had another one since. */
interface Seen extends Pick<BoxUse, "group" | "limit"> {
  programs: number;
  /** When, for reading, and the same on the clock that never goes back; null where nobody knows. */
  at: { shown: string; ms: number } | null;
  over: boolean;
}

/** Where the note is kept. */
export interface RanOutKept {
  data: DataFolder;
  log: (line: LogText) => void;
  /** The number of this start of the host, null when it can't be read; the kernel's by default. */
  boot?: (() => Promise<string | null>) | undefined;
}

const kernelBoot = () =>
  readFile(BOOT_ID, "utf8").then(
    (text) => text.trim(),
    () => null,
  );

export class RanOutBoxes {
  private readonly seen = new Map<string, Seen>();
  /** The one read of the note. */
  private loading: Promise<void> | null = null;
  private boot: string | null = null;
  /** Until when a box's first number has no known time. */
  private unknownUntil = -Infinity;
  /** The note as written last, the writes one after another, and whether the last one failed. */
  private written: string | null = null;
  private writes: Promise<void> = Promise.resolve();
  private failed = false;

  /** Without `kept` it knows only this start of the plugin. */
  constructor(private readonly options: { clock: Clock; kept?: RanOutKept }) {}

  /** What the numbers of the running box `name` say of it; null for none ended, or where the kernel does not say. Never throws. */
  async of(name: string, use: Pick<BoxUse, "group" | "ended" | "limit">): Promise<RanOut | null> {
    await (this.loading ??= this.load());
    const { group, ended, limit } = use;
    if (ended === null) return null;
    const now = this.options.clock.now();
    let seen = this.seen.get(name);
    // A lower number of the same group was only read earlier, for another window, and says nothing new.
    if (seen === undefined || seen.group !== group || seen.programs < ended) {
      const known = seen !== undefined || now >= this.unknownUntil;
      const at = known ? { shown: this.options.clock.wall().toISOString(), ms: now } : null;
      seen = { group, programs: ended, limit, at, over: false };
      // As the last one, so the note drops the box not heard of for longest.
      this.seen.delete(name);
      this.seen.set(name, seen);
      this.save();
    } else if (seen.programs === ended && seen.limit !== limit && !seen.over) {
      seen.over = true;
      this.save();
    }
    if (seen.programs === 0) return null;
    const lately = seen.at !== null && !seen.over && now - seen.at.ms < RAN_OUT_NEWS_MS;
    return { programs: seen.programs, lately, at: seen.at?.shown ?? null };
  }

  /** Resolves once the note is written, or could not be. */
  settled(): Promise<void> {
    return this.writes;
  }

  private async load(): Promise<void> {
    const { clock, kept } = this.options;
    if (kept === undefined) return;
    this.boot = await (kept.boot ?? kernelBoot)();
    let note: z.output<typeof noteSchema> | null = null;
    try {
      const text = await readFile(join(kept.data.dir, RAN_OUT_FILE), "utf8");
      note = noteSchema.parse(JSON.parse(text));
    } catch (error) {
      if (errorCode(error) !== "ENOENT")
        kept.log(logLine`the note of the boxes in which memory ran out can't be used, so it begins anew`);
    }
    if (note === null || this.boot === null) {
      this.unknownUntil = clock.now() + UNKNOWN_FOR_MS;
      this.save();
      return;
    }
    if (note.boot !== this.boot) return;
    for (const { name, at, ...box } of note.boxes) this.seen.set(name, { ...box, at: this.since(at) });
  }

  /** A noted time on the clock that never goes back; null for one still to come, as the host's clock was set back. */
  private since(shown: string | null): Seen["at"] {
    const { clock } = this.options;
    const ago = shown === null ? -1 : clock.wall().getTime() - Date.parse(shown);
    return shown === null || ago < 0 ? null : { shown, ms: clock.now() - ago };
  }

  private save(): void {
    const { kept } = this.options;
    if (kept === undefined) return;
    const boxes = [...this.seen]
      .filter(([, { programs }]) => programs > 0)
      .slice(-MAX_BOXES)
      .map(([name, { at, ...box }]): Noted => ({ name, ...box, at: at?.shown ?? null }));
    const text = `${JSON.stringify({ boot: this.boot, boxes })}\n`;
    if (text === this.written) return;
    this.written = text;
    this.writes = this.writes.then(async () => {
      try {
        await kept.data.write(join(kept.data.dir, RAN_OUT_FILE), text, 0o600);
        this.failed = false;
      } catch (error) {
        // It counts on in memory, and is written with the next number.
        this.written = null;
        if (!this.failed)
          kept.log(
            logLine`the note of the boxes in which memory ran out could not be written: ${failure(error)}`,
          );
        this.failed = true;
      }
    });
  }
}
