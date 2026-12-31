import { randomInt } from "node:crypto";
import { cpus, freemem, totalmem } from "node:os";
import type { ResourceBox, Resources } from "../shared/resources";
import { MAX_BOXES } from "../shared/boxes";
import { boxCgroups, readBoxUse, type BoxUse } from "./box-cgroup";
import type { BoxCommand } from "./box-command";
import type { RanOutBoxes } from "./box-ran-out";
import type { BoxSource } from "./box-source";
import { logLine, type LogText } from "./log-text";
import { SharedRead } from "./shared-read";
import { REAL_CLOCK } from "./time";

/*
 * What the *Resources* screen shows (invariant B45): the host's use and each running box's, measured when an app asks and
 * never by itself. All windows share one measurement, and Podman runs only to say which boxes run and where their control
 * groups stand, every `RESOURCES_BOXES_MS` at most, whether it answers or fails; while it fails, what it said last
 * stands for `RESOURCES_NAMED_MS`.
 * The numbers themselves are read from the kernel's files. Nothing of a measurement is kept but the last one, for the
 * windows that ask right after, and what `RanOutBoxes` notes of a box in which memory ran out.
 */

/** How long a measurement is given to whoever asks next. */
export const RESOURCES_FRESH_MS = 1_000;
/** How long Podman is not asked again which boxes run; a box action, or a box that is gone, ends it early. */
export const RESOURCES_BOXES_MS = 15_000;
/** How long the boxes Podman named last stand while it fails: long enough for a hiccup, too short for a wrong picture. */
export const RESOURCES_NAMED_MS = 60_000;

export interface BoxResourcesOptions {
  command: Pick<BoxCommand, "podman">;
  source: Pick<BoxSource, "read">;
  log: (line: LogText) => void;
  /** Where the kernel shows the control groups; its own folder by default. */
  cgroups?: string | undefined;
  /** What the numbers of a running box say of memory that ran out in it. */
  ranOut: RanOutBoxes;
  /** The host's use; read by default. */
  host?: (() => Resources["host"]) | undefined;
  /** A time in ms that never goes back. */
  now?: (() => number) | undefined;
}

/** The running boxes with their control groups, null for one whose group Podman does not say. */
type Running = Map<string, string | null>;

export class BoxResources {
  private readonly reads = new SharedRead(() => this.measure());
  /** Tells the answers of this start of the plugin from those of another one. */
  private readonly start = randomInt(2 ** 47);
  private last: Resources | null = null;
  /**
   * The boxes Podman named last and when it did (`named`), null without a list that still counts; and when it was asked,
   * null when it is asked next.
   */
  private readonly podman: { asked: number | null; named: number; boxes: Running | null } = {
    asked: null,
    named: 0,
    boxes: null,
  };
  /** How many box actions ended, so Podman's word from before one does not count after it. */
  private changes = 0;
  /** The log's last line, said again only after the control groups could be read in between. */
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
    this.podman.asked = null;
  }

  /** Resolves once no measurement is under way. */
  settled(): Promise<void> {
    return this.reads.settled();
  }

  private async measure(): Promise<Resources> {
    const { host = hostUse, cgroups, ranOut } = this.options;
    const { podman } = this;
    const listed = await this.askPodman();
    const at = Math.floor(this.now());
    const now = host();
    const read = await Promise.all(
      [...(podman.boxes ?? [])].map(async ([name, group]) => {
        const use = group === null ? null : await readBoxUse(group, cgroups);
        const news = use !== null && (await ranOut.of(name, use))?.lately === true;
        return { name, group, use: use === null ? null : { ...shown(use, now.memory.all), ranOut: news } };
      }),
    );
    const boxes: ResourceBox[] = [];
    for (const { name, group, use } of read) {
      if (use === null && group !== null && !listed) {
        // It stopped since Podman named it: Podman is asked again next.
        podman.boxes?.delete(name);
        podman.asked = null;
        continue;
      }
      // Podman just said it runs, and still it can't be read: it is not tried again until Podman is asked anew.
      if (use === null) podman.boxes?.set(name, null);
      boxes.push({ name, use });
    }
    this.last = { start: this.start, at, host: now, boxes: podman.boxes === null ? null : boxes };
    return this.last;
  }

  /**
   * Has Podman say which boxes run, unless it was asked within `RESOURCES_BOXES_MS`. True when it just did; while it does
   * not, the boxes it named last stand for `RESOURCES_NAMED_MS`.
   */
  private async askPodman(): Promise<boolean> {
    const { podman, changes } = this;
    if (podman.asked !== null && this.now() - podman.asked < RESOURCES_BOXES_MS) return false;
    const began = this.now();
    const list = await this.options.source.read();
    if (list.available) {
      const names = list.boxes.filter(({ state }) => state === "running").map(({ name }) => name);
      const groups = await this.groupsOf(names);
      const known = podman.boxes;
      podman.named = began;
      podman.boxes = new Map(
        names.slice(0, MAX_BOXES).map((name) => [name, groups?.get(name) ?? known?.get(name) ?? null] as const),
      );
    } else if (began - podman.named > RESOURCES_NAMED_MS) podman.boxes = null;
    // A Podman that fails may take its whole time limit: its span begins when it is through. An action that ended
    // meanwhile has it asked anew.
    podman.asked = changes !== this.changes ? null : list.available ? began : this.now();
    return list.available;
  }

  /** The control groups of the running boxes `names`, why one is missing in the log; null when Podman gave no answer. */
  private async groupsOf(names: readonly string[]): Promise<ReadonlyMap<string, string> | null> {
    const { groups, failed } = await boxCgroups(this.options.command, names);
    const line = failed === null ? null : logLine`what the boxes use could not be read: ${failed}`;
    if (line !== null && line !== this.failed) this.options.log(line);
    this.failed = line;
    return groups;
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
function shown({ uses, limit, ran }: BoxUse, all: number): Pick<BoxUse, "uses" | "ran"> & { limit: number } {
  return { uses, limit: Math.min(limit ?? all, all), ran };
}
