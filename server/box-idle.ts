import { readdir } from "node:fs/promises";
import { BOX_NAME_PATTERN, MAX_BOXES, type Box } from "../shared/boxes";
import { idleHoursOf, type IdleChoice, type IdleHours, type IdleStopped } from "../shared/box-idle";
import type { BoxActions } from "./box-actions";
import { sessionsOf } from "./box-lock";
import type { BoxSource } from "./box-source";
import type { Registrar, Registration } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";
import { SharedRead } from "./shared-read";
import { wallMs } from "./time";

/*
 * Stops the boxes nothing runs in (invariant B48), when the user chose that. What uses a box is a session that holds it
 * (server/box-lock.ts): an agent's process, a terminal, a service or a command Paseo started. Programs one of them left
 * over do not count: they are what a stop frees the host from, as a box without them costs next to nothing. Nor does the
 * fetch Paseo runs by itself in the box of each open workspace (server/app-git.ts), or none would ever stop. Every minute a
 * look reads the boxes' session files, which costs no program; Podman is asked only once a box's time has come. In
 * doubt a box runs on.
 */

/** How often the boxes are looked at. */
export const IDLE_LOOK_MS = 60_000;
const HOUR_MS = 60 * 60_000;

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

export class BoxIdle {
  private readonly idle = new Map<string, Idle>();
  /** The stops under way and the boxes stopped so: after how many hours, and when it was done. */
  private readonly stops = new Map<string, { hours: IdleHours; at: string | null }>();
  /** Paseo's own fetches in a box: how many are under way, and 0 once they are over, until the look that follows. */
  private readonly fetches = new Map<string, number>();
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

  /** Something uses the box `name` that is no session: its time begins anew. */
  used(name: string): void {
    this.idle.delete(name);
  }

  /** Runs `work`, a fetch of Paseo's own in the box `name`: its session is no use of the box. */
  async fetch<T>(name: string, work: () => Promise<T>): Promise<T> {
    this.fetches.set(name, (this.fetches.get(name) ?? 0) + 1);
    try {
      return await work();
    } finally {
      this.fetches.set(name, (this.fetches.get(name) ?? 1) - 1);
    }
  }

  /** A job on the box `name` ended, `idle` one this began; `done` as asked. */
  ended(name: string, done: boolean, idle: boolean): void {
    this.used(name);
    const stop = this.stops.get(name);
    if (!idle || !done || stop === undefined) {
      this.stops.delete(name);
      return;
    }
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
    const { source, actions, choice, stateFolder } = this.options;
    const chosen = await choice();
    if (chosen === null || this.registration.begun) return;
    if (chosen.idleHours === 0) {
      this.idle.clear();
      return;
    }
    const now = this.registration.time.now();
    const names = await this.names();
    for (const name of [...this.idle.keys(), ...this.fetches.keys()])
      if (!names.has(name)) {
        this.idle.delete(name);
        this.fetches.delete(name);
      }
    const due: Array<{ name: string; box: Idle; hours: IdleHours }> = [];
    for (const name of names) {
      const fetches = this.fetches.get(name);
      const seen = await sessionsOf(stateFolder(name));
      // While one fetches, a session here may be its own: the look after it tells.
      if ((this.fetches.get(name) ?? 0) > 0 || this.fetches.get(name) !== fetches) continue;
      this.fetches.delete(name);
      const box = this.idle.get(name);
      if (box !== undefined && seen !== null && fetches !== undefined) box.last = seen.last;
      if (seen === null || seen.held || box === undefined || box.last !== seen.last) {
        this.idle.set(name, { since: now, last: seen?.last ?? null });
        continue;
      }
      const hours = idleHoursOf(chosen, name);
      if (hours > 0 && now - box.since >= hours * HOUR_MS) due.push({ name, box, hours });
    }
    if (due.length === 0) return;
    const list = await source.read();
    if (!list.available || this.registration.begun) return;
    const running = new Set(list.boxes.filter(({ state }) => state === "running").map(({ name }) => name));
    for (const { name, box, hours } of due) {
      // Used since it was looked at.
      if (this.idle.get(name) !== box) continue;
      // Stands still already: Podman is asked about it again only after as long.
      if (!running.has(name)) this.idle.set(name, { ...box, since: now });
      // Refused while a job runs on it, or too many do: the next look asks again.
      else if (actions.stopIdle(name).ok) this.stops.set(name, { hours, at: null });
    }
  }

  /** The names of the boxes with a state folder. */
  private async names(): Promise<Set<string>> {
    const found = await readdir(this.options.boxes).catch(() => [] as string[]);
    return new Set(found.filter((name) => BOX_NAME_PATTERN.test(name)).slice(0, MAX_BOXES));
  }
}
