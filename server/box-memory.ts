import { totalmem } from "node:os";
import {
  GB,
  memoryOf,
  type BoxMemory,
  type BoxMemoryView,
  type HeldMemory,
  type MemoryChoice,
} from "../shared/box-memory";
import type { BoxCommand, RunLimits } from "./box-command";
import type { BoxSource } from "./box-source";
import type { Registrar, Registration } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";
import { boxStatsFromPodman, podmanMemoryArgv, PODMAN_STATS_ARGV, type BoxStats } from "./podman-boxes";
import { podmanExit } from "./podman-exit";
import { SharedRead } from "./shared-read";

/*
 * The memory limits of the running boxes (invariant B44). A box gets its limit when its container is made; one chosen
 * later reaches a running box without a restart, by a look: read what is chosen, which boxes run and what each uses and may
 * use, and have Podman change the limits that differ. A look comes when a choice is saved, some time after the plugin's
 * start, after each start in a box and each box action (a container Podman before 5.1 starts again has its limit of before),
 * and again as long as one could not do all.
 */

/** How long after a start or an action the look comes, and the next one after a look that could not do all. */
export const MEMORY_LOOK_MS = 30_000;
/** How long the boxes answer waits for a look under way, so a choice just saved shows as it went. */
const MEMORY_ANSWER_MS = 2_000;
/**
 * How much of a lower limit a box may already use to get it. Never nearly all: the kernel ends programs of a box that
 * comes over its limit, and what Podman counts leaves out what the kernel itself holds for the box.
 */
export const MEMORY_FITS = 0.8;

const LIMITS: RunLimits = { timeoutMs: 5_000, maxBytes: 1 << 20, whenOver: "fail", stderr: true };

export interface BoxMemoryLimitsOptions {
  command: BoxCommand;
  source: Pick<BoxSource, "read">;
  /** What is chosen now; null while that can't be read: then every box keeps its limit. Never rejects. */
  choice: () => Promise<MemoryChoice | null>;
  /** Whether Podman is on the daemon's PATH; without it there are no boxes to look at. Never rejects. */
  podman: () => Promise<boolean>;
  lifetime: Registrar;
  log: (line: LogText) => void;
  /** The host's memory in bytes; read by default. */
  hostMemory?: (() => number) | undefined;
}

export class BoxMemoryLimits {
  private readonly looks = new SharedRead(() => this.look());
  /** The running boxes that do not have their limit yet, as the last look left them. */
  private held = new Map<string, HeldMemory>();
  /** What the log said last of each box Podman refused, so it is said once. */
  private readonly refused = new Map<string, LogText>();
  private planned = false;
  private again = false;
  private readonly registration: Registration;
  private readonly host: () => number;

  constructor(private readonly options: BoxMemoryLimitsOptions) {
    this.host = options.hostMemory ?? totalmem;
    this.registration = options.lifetime.own("begin", () => undefined);
    this.soon();
  }

  /** A choice was saved: looks at once. */
  changed(): void {
    this.registration.background(() => this.looks.latest());
  }

  /** A box may run anew: looks in `MEMORY_LOOK_MS`, and once more when asked again meanwhile. */
  soon(): void {
    if (this.planned) {
      this.again = true;
      return;
    }
    this.planned = true;
    this.registration.later(MEMORY_LOOK_MS, () => {
      this.planned = false;
      const again = this.again;
      this.again = false;
      if (again) this.soon();
      this.changed();
    });
  }

  /** For the boxes answer: waits a moment for a look under way. Never throws. */
  async answer(): Promise<BoxMemoryView> {
    if (this.looks.busy) await this.registration.answerWithin(MEMORY_ANSWER_MS, () => this.looks.settled());
    return { host: this.host(), held: [...this.held.values()] };
  }

  /** Resolves once no look is under way. */
  settled(): Promise<void> {
    return this.looks.settled();
  }

  private async look(): Promise<void> {
    if (!(await this.lookOnce())) this.soon();
  }

  /** One look: false when it has to be done again, as it could not do all. */
  private async lookOnce(): Promise<boolean> {
    const { command, source, choice, podman, log } = this.options;
    if (!(await podman())) return true;
    const [chosen, list] = [await choice(), await source.read()];
    if (command.stopping) return true;
    if (chosen === null || !list.available) return false;
    const running = list.boxes.filter(({ state }) => state === "running").map(({ name }) => name);
    const stats = running.length === 0 ? new Map<string, BoxStats>() : await this.stats();
    if (!(stats instanceof Map)) return stats === "refused";
    const held = new Map<string, HeldMemory>();
    let all = true;
    for (const name of running) {
      const now = stats.get(name);
      // Stopped meanwhile: the look after its next start sets it.
      if (now === undefined) continue;
      const wanted = memoryOf(chosen, name);
      const keeps = (why: HeldMemory["why"]) => held.set(name, { name, has: now.limit, uses: now.uses, why });
      if (this.has(now.limit, wanted)) this.refused.delete(name);
      else if (wanted * GB < now.limit && now.uses > wanted * GB * MEMORY_FITS) {
        keeps("inUse");
        all = false;
      } else {
        const result = await command.podman(podmanMemoryArgv(name, wanted), LIMITS);
        if (!result.ok) all = false;
        else if (result.code === 0) {
          this.refused.delete(name);
          log(logLine`box ${outside(name)}: may use ${outside(wanted)} GB of memory from now on`);
        } else {
          keeps("refused");
          const said = logLine`box ${outside(name)}: its memory limit stays, Podman did not change it to ${outside(wanted)} GB: ${podmanExit(result)}`;
          if (this.refused.get(name) !== said) log(said);
          this.refused.set(name, said);
        }
      }
    }
    for (const name of this.refused.keys()) if (!held.has(name)) this.refused.delete(name);
    this.held = held;
    return all;
  }

  /** Whether a box with the limit `limit` has the one of `wanted` GB; Podman gives the host's memory for a higher one. */
  private has(limit: number, wanted: BoxMemory): boolean {
    const host = this.host();
    return Math.min(limit, host) === Math.min(wanted * GB, host);
  }

  /** What the running boxes use and may use; `refused` when Podman does not say, `failed` when it gave no answer. */
  private async stats(): Promise<Map<string, BoxStats> | "refused" | "failed"> {
    const result = await this.options.command.podman(PODMAN_STATS_ARGV, LIMITS);
    if (!result.ok) return "failed";
    if (result.code === 0) return boxStatsFromPodman(result.stdout);
    this.options.log(logLine`the boxes' memory could not be read: ${podmanExit(result)}`);
    return "refused";
  }
}
