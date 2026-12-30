import { readdir } from "node:fs/promises";
import { BOX_NAME_PATTERN, MAX_BOXES, type Box } from "../shared/boxes";
import { idleHoursOf, type IdleChoice, type IdleHours, type IdleStopped } from "../shared/box-idle";
import type { BoxActions } from "./box-actions";
import { sessionsOf } from "./box-lock";
import type { BoxOutcome } from "./built-in-boxes";
import type { BoxSource } from "./box-source";
import type { Registrar, Registration } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";
import { SharedRead } from "./shared-read";
import { wallMs } from "./time";

/*
 * Stops the boxes nothing runs in (invariant B48), unless the user chose *Off*. What uses a box is a session that holds it
 * (server/box-lock.ts): an agent's process, a terminal, a service or a command Paseo started. Programs one of them left
 * over do not count: they are what a stop frees the host from, as a box without them costs next to nothing. Nor does the
 * fetch Paseo runs by itself in the box of each open workspace (server/app-git.ts), or none would ever stop. Every minute a
 * look reads the boxes' session files, which costs no program; Podman is asked only once a box's time has come. In
 * doubt a box runs on.
 */

/** How often the boxes are looked at. */
export const IDLE_LOOK_MS = 60_000;
const HOUR_MS = 60 * 60_000;
/** How long after a fetch that was killed its session's file may still go (its watcher's time), and a look may see that. */
const FILE_GOES_MS = 2 * 60_000 + IDLE_LOOK_MS;

export interface BoxIdleOptions {
  source: Pick<BoxSource, "read">;
  actions: Pick<BoxActions, "stopIdle">;
  /** The folder with a state folder for each box, by its name, and that of one box. */
  boxes: string;
  stateFolder: (name: string) => string;
  /** What is chosen, read anew; null while that can't be read: then no box is stopped. Never rejects. */
  choice: () => Promise<IdleChoice | null>;
  lifetime: Registrar;
  log: (line: LogText) => void;
  now?: () => number;
}

/** A box as the looks found it: since when nothing runs in it, on the lifetime's clock, and its last session (`sessionsOf`). */
interface Idle {
  since: number;
  last: number | null;
}

/** Paseo's own fetches in a box. */
interface Fetches {
  under: number;
  /** How many there were, so a look sees one that came and went while it read. */
  begun: number;
  /** Whether a killed session's file was there before them already: one after them says nothing of theirs. */
  left: boolean;
  /** Until when a change of the box's sessions is still the last one's, whose file goes after it was killed. */
  until: number;
}

export class BoxIdle {
  private readonly idle = new Map<string, Idle>();
  /**
   * The stops under way and the boxes stopped so: after how many hours, when it was done, and the box's last session then,
   * so a later one ends it.
   */
  private readonly stops = new Map<string, { hours: IdleHours; at: string | null; last: number | null }>();
  private readonly fetches = new Map<string, Fetches>();
  private readonly looks = new SharedRead(() => this.look());
  private readonly registration: Registration;
  private readonly now: () => number;

  constructor(private readonly options: BoxIdleOptions) {
    this.now = options.now ?? wallMs;
    this.registration = options.lifetime.own("begin", () => undefined);
    this.registration.every(IDLE_LOOK_MS, () => {
      if (!this.looks.busy) this.registration.background(() => this.looks.any());
    });
  }

  /** Something uses the box `name` that no look would see: its time begins anew. */
  used(name: string): void {
    this.idle.delete(name);
  }

  /**
   * Runs `work`, a fetch of Paseo's own in the box `name`: its session is no use of the box. Only what changes at the
   * box's sessions while it runs counts as its own; a session that is there before or after it, or was, is a use.
   */
  async fetch<T>(name: string, work: () => Promise<T>): Promise<T> {
    const own = this.fetches.get(name) ?? { under: 0, begun: 0, left: false, until: 0 };
    this.fetches.set(name, own);
    own.begun++;
    if (own.under++ === 0) await this.before(name, own);
    try {
      return await work();
    } finally {
      if (--own.under === 0) await this.after(name, own);
    }
  }

  private async before(name: string, own: Fetches): Promise<void> {
    const box = this.idle.get(name);
    if (box === undefined) return;
    const seen = await sessionsOf(this.options.stateFolder(name));
    // Within its time it is the last fetch's file, which may still be there: this one's time takes over.
    const last = this.registration.time.now() < own.until;
    own.left = seen?.left === true && !last;
    if (this.idle.get(name) !== box) return;
    const same = seen?.last === box.last || last;
    if (seen === null || seen.held || !same) this.used(name);
  }

  private async after(name: string, own: Fetches): Promise<void> {
    const box = this.idle.get(name);
    if (box === undefined) return;
    const seen = await sessionsOf(this.options.stateFolder(name));
    if (this.idle.get(name) !== box) return;
    if (seen === null || seen.held) return this.used(name);
    box.last = seen.last;
    own.until = seen.left && !own.left ? this.registration.time.now() + FILE_GOES_MS : 0;
  }

  /** A job on the box `name` ended so, `idle` one this began. */
  ended(name: string, outcome: BoxOutcome["kind"], idle: boolean): void {
    const stop = this.stops.get(name);
    // A session kept the box, or the job, such as an update that waits for it, only looked: nothing was done to it.
    if (outcome === "inUse") return void (idle && this.stops.delete(name));
    this.used(name);
    if (!idle || outcome !== "done" || stop === undefined) return void this.stops.delete(name);
    stop.at = new Date(this.now()).toISOString();
    this.options.log(
      logLine`box ${outside(name)}: stopped, as no session was in it for ${outside(stop.hours)} ${outside(stop.hours === 1 ? "hour" : "hours")}`,
    );
  }

  /** The boxes of the list `boxes`, read at `checkedAt`, that stand still since this stopped them. */
  answer(boxes: readonly Box[], checkedAt: string): IdleStopped {
    return boxes.flatMap(({ name, state }) => {
      const { at = null, hours } = this.stops.get(name) ?? { hours: 0 as const };
      if (at === null) return [];
      if (state !== "running") return [{ name, at, hours }];
      // Started again without a job of the plugin's; a list from before the stop says nothing.
      if (checkedAt > at) this.stops.delete(name);
      return [];
    });
  }

  /** Resolves once no look is under way. */
  settled(): Promise<void> {
    return this.looks.settled();
  }

  private async look(): Promise<void> {
    const { source, actions, choice } = this.options;
    const chosen = await choice();
    if (chosen === null || this.registration.begun) return;
    if (chosen.idleHours === 0) {
      this.idle.clear();
      return;
    }
    const names = await this.names();
    for (const name of this.idle.keys()) if (!names.has(name)) this.idle.delete(name);
    for (const [name, { under }] of this.fetches) if (under === 0 && !names.has(name)) this.fetches.delete(name);
    const due: Array<{ name: string; box: Idle }> = [];
    for (const name of names) {
      const box = await this.still(name);
      if (box !== null && this.over(chosen, name, box) !== null) due.push({ name, box });
    }
    if (due.length === 0) return;
    const list = await source.read();
    // Podman may take a while: what was chosen or used meanwhile counts.
    const latest = await choice();
    if (!list.available || latest === null || this.registration.begun) return;
    const running = new Set(list.boxes.filter(({ state }) => state === "running").map(({ name }) => name));
    for (const { name, box } of due) {
      if ((await this.still(name)) !== box) continue;
      // Stands still already: Podman is asked about it again only after as long.
      if (!running.has(name)) this.idle.set(name, { ...box, since: this.registration.time.now() });
      else {
        const hours = this.over(latest, name, box);
        // Refused while a job runs on it, or too many do: the next look asks again.
        if (hours !== null && actions.stopIdle(name).ok) this.stops.set(name, { hours, at: null, last: box.last });
      }
    }
  }

  /** The hours chosen for the box `name` when it has stood still for them, else null. */
  private over(chosen: IdleChoice, name: string, { since }: Idle): IdleHours | null {
    const hours = idleHoursOf(chosen, name);
    return hours > 0 && this.registration.time.now() - since >= hours * HOUR_MS ? hours : null;
  }

  /**
   * Looks at the sessions of the box `name`: gives the box when none was in it since the last look. Else its time begins
   * anew, and null; also null while a fetch of Paseo's own runs in it.
   */
  private async still(name: string): Promise<Idle | null> {
    const begun = this.fetches.get(name)?.begun;
    const seen = await sessionsOf(this.options.stateFolder(name));
    const own = this.fetches.get(name);
    if (own !== undefined && (own.under > 0 || own.begun !== begun)) return null;
    const box = this.idle.get(name);
    const now = this.registration.time.now();
    const stop = this.stops.get(name);
    if (seen !== null && own !== undefined && now < own.until) {
      for (const one of [box, stop]) if (one !== undefined) one.last = seen.last;
      if (!seen.left) own.until = 0;
    }
    if (stop !== undefined && stop.at !== null && seen !== null && (seen.held || seen.last !== stop.last))
      this.stops.delete(name);
    if (box !== undefined && seen !== null && !seen.held && seen.last === box.last) return box;
    this.idle.set(name, { since: now, last: seen?.last ?? null });
    return null;
  }

  /** The names of the boxes with a state folder. */
  private async names(): Promise<Set<string>> {
    const found = await readdir(this.options.boxes).catch(() => [] as string[]);
    return new Set(found.filter((name) => BOX_NAME_PATTERN.test(name)).slice(0, MAX_BOXES));
  }
}
