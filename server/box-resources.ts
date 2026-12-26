import { cpus, freemem, totalmem } from "node:os";
import type { ResourceBox, Resources } from "../shared/resources";
import { MAX_BOXES } from "../shared/boxes";
import { boxCgroups, readBoxUse, type BoxUse } from "./box-cgroup";
import type { BoxCommand } from "./box-command";
import type { BoxSource } from "./box-source";
import { logLine, type LogText } from "./log-text";
import { SharedRead } from "./shared-read";
import { REAL_CLOCK } from "./time";

/*
 * What the *Resources* screen shows (invariant B45): the host's use and each running box's, measured when an app asks and
 * never by itself. All windows share one measurement, and Podman runs only to say which boxes run and where their control
 * groups stand, every `RESOURCES_BOXES_MS` at most; the numbers themselves are read from the kernel's files. Nothing of a
 * measurement is kept but the last one, for the windows that ask right after.
 */

/** How long a measurement is given to whoever asks next. */
export const RESOURCES_FRESH_MS = 1_000;
/** How long Podman's word on which boxes run counts; a box action, or a box that is gone, ends it early. */
export const RESOURCES_BOXES_MS = 15_000;

export interface BoxResourcesOptions {
  command: Pick<BoxCommand, "podman">;
  source: Pick<BoxSource, "read">;
  log: (line: LogText) => void;
  /** Where the kernel shows the control groups; its own folder by default. */
  cgroups?: string | undefined;
  /** The host's use; read by default. */
  host?: (() => Resources["host"]) | undefined;
  /** A time in ms that never goes back. */
  now?: (() => number) | undefined;
}

/** The running boxes with their control groups, null for one whose group Podman does not say. */
type Running = Map<string, string | null>;

export class BoxResources {
  private readonly reads = new SharedRead(() => this.measure());
  private last: Resources | null = null;
  private running: { at: number; boxes: Running } | null = null;
  /** How many box actions ended, so Podman's word from before one does not count after it. */
  private changes = 0;
  /** The log's last line, said again only after boxes could be read in between. */
  private failed: LogText | null = null;
  private readonly now: () => number;

  constructor(private readonly options: BoxResourcesOptions) {
    this.now = options.now ?? REAL_CLOCK.now;
  }

  /** What the host and the boxes use now, or used within `RESOURCES_FRESH_MS`. Never throws. */
  answer(): Promise<Resources> {
    const { last } = this;
    return last !== null && this.now() - last.at < RESOURCES_FRESH_MS ? Promise.resolve(last) : this.reads.any();
  }

  /** A box action ended: which boxes run is asked anew with the next measurement. */
  changed(): void {
    this.changes += 1;
    this.running = null;
  }

  /** Resolves once no measurement is under way. */
  settled(): Promise<void> {
    return this.reads.settled();
  }

  private async measure(): Promise<Resources> {
    const { host = hostUse, cgroups } = this.options;
    const known = this.running;
    const running = await this.runningNow();
    const at = Math.floor(this.now());
    const now = host();
    const read = await Promise.all(
      [...(running ?? [])].map(async ([name, group]) => {
        const use = group === null ? null : await readBoxUse(group, cgroups);
        return { name, group, use: use === null ? null : shown(use, now.memory.all) };
      }),
    );
    const boxes: ResourceBox[] = [];
    for (const { name, group, use } of read) {
      if (use === null && group !== null && running === known?.boxes) {
        // It stopped since Podman was asked: Podman is asked again next.
        this.running = null;
        continue;
      }
      // Podman just said it runs, and still it can't be read: it is not tried again until Podman is asked anew.
      if (use === null) running?.set(name, null);
      boxes.push({ name, use });
    }
    this.last = { at, host: now, boxes: running === null ? null : boxes };
    return this.last;
  }

  /** The running boxes, as Podman said within `RESOURCES_BOXES_MS`; null when it does not say. */
  private async runningNow(): Promise<Running | null> {
    const known = this.running;
    if (known !== null && this.now() - known.at < RESOURCES_BOXES_MS) return known.boxes;
    const { changes } = this;
    const at = this.now();
    const list = await this.options.source.read();
    // Why there is no list stands in the log already.
    if (!list.available) return null;
    const names = list.boxes.filter(({ state }) => state === "running").map(({ name }) => name);
    const groups = await boxCgroups(this.options.command, names);
    if (!(groups instanceof Map)) {
      const line = logLine`what the boxes use could not be read: ${groups.failed}`;
      if (line !== this.failed) this.options.log(line);
      this.failed = line;
      return null;
    }
    this.failed = null;
    const boxes: Running = new Map(names.slice(0, MAX_BOXES).map((name) => [name, groups.get(name) ?? null]));
    if (changes === this.changes) this.running = { at, boxes };
    return boxes;
  }
}

/**
 * What the host uses now, by the kernel's numbers. Its free memory is what a new program could get (`MemAvailable`):
 * most of what is not free only holds files to read them faster.
 */
function hostUse(): Resources["host"] {
  const all = totalmem();
  const cores = cpus();
  const ran = cores.reduce((ms, { times }) => ms + times.user + times.nice + times.sys + times.irq, 0);
  return {
    memory: { uses: Math.max(0, all - freemem()), all },
    cores: Math.max(1, cores.length),
    ran: Math.round(ran),
  };
}

/** A box's use as the screen gets it: a limit above what the host has is none. */
function shown({ uses, limit, ran }: BoxUse, all: number): ResourceBox["use"] {
  return { uses, limit: Math.min(limit ?? all, all), ran };
}
