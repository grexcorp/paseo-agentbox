import { totalmem } from "node:os";
import {
  memoryOf,
  memoryState,
  type BoxMemory,
  type BoxMemoryView,
  type MemoryChoice,
  type RunningMemory,
} from "../shared/box-memory";
import { MAX_BOXES } from "../shared/boxes";
import { boxCgroups, readBoxUse } from "./box-cgroup";
import type { BoxCommand, RunLimits } from "./box-command";
import { RanOutBoxes } from "./box-ran-out";
import type { BoxSource } from "./box-source";
import type { DataFolder } from "./data-dir";
import type { Registrar, Registration } from "./lifetime";
import { logLine, outside, type LogText } from "./log-text";
import { podmanMemoryArgv } from "./podman-boxes";
import { podmanExit } from "./podman-exit";
import { SharedRead } from "./shared-read";

/*
 * The memory limits of the running boxes (invariant B44). A box gets its limit when its container is made; one chosen
 * later reaches a running box without a restart, by a look: read which boxes run, what is chosen and what each uses and may
 * use, and have Podman change the limits that differ. A look comes when a choice is saved, some time after the plugin's
 * start, after each start in a box and each box action (a container Podman before 5.1 starts again has its limit of before),
 * after an answer that found a box without its limit, and again as long as one could not do all. A limit Podman refused is
 * tried again only at the next of these.
 */

/** How long after a start or an action the look comes, and the next one after a look that could not do all. */
export const MEMORY_LOOK_MS = 30_000;
/**
 * How many looks in a row try for a box whose numbers can't be read. Then none comes for it alone, as Podman may not be able
 * to say where any box stands (a host without control groups of its own).
 */
export const UNREAD_LOOKS = 4;
/** How long the boxes answer waits for a look under way, so a choice just saved shows as it went. */
const MEMORY_ANSWER_MS = 2_000;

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
  /** Where the note of the boxes in which memory ran out is kept; without it that is known for this start alone. */
  data?: DataFolder | undefined;
  /** The host's memory in bytes; read by default. */
  hostMemory?: (() => number) | undefined;
  /** Where the kernel shows the control groups; its own folder by default. */
  cgroups?: string | undefined;
}

/** What a box holds of its memory now: nothing at rest, else its numbers in bytes, or why they are not known. */
export type BoxMemoryNow =
  { is: "atRest" } | { is: "running"; has: number; uses: number } | { is: "unknown"; why: LogText };

/** The states of a box whose programs don't run. In any other it may hold memory, so its numbers are needed. */
const AT_REST: ReadonlySet<string> = new Set(["created", "configured", "initialized", "exited", "stopped"]);

/** A running box as a look found it: its numbers, and whether memory ran out in it. */
type Found = Pick<RunningMemory, "ranOut"> & { now: NonNullable<RunningMemory["now"]> };

export class BoxMemoryLimits {
  /** What the numbers of a running box say of memory that ran out in it; the resources read it too. */
  readonly ranOut: RanOutBoxes;
  private readonly looks = new SharedRead(() => this.look());
  /** The limit Podman refused a box last. */
  private readonly refused = new Map<string, BoxMemory>();
  /** The boxes the last look could not read: the limit each should have, and how many looks in a row it was so. */
  private readonly unread = new Map<string, { wanted: BoxMemory; looks: number }>();
  /** What the log said last of a box (by its name) or of the read of them all (""), so each is said once. */
  private readonly said = new Map<string, LogText>();
  /**
   * What the last look read as chosen; null while none could read it, undefined before the first. The answer reads no
   * settings itself, so it comes also while they give no answer.
   */
  private chosen: MemoryChoice | null | undefined = undefined;
  private planned = false;
  private again = false;
  private readonly registration: Registration;
  private readonly host: () => number;

  constructor(private readonly options: BoxMemoryLimitsOptions) {
    this.host = options.hostMemory ?? totalmem;
    this.registration = options.lifetime.own("begin", () => undefined);
    this.ranOut = new RanOutBoxes({
      clock: this.registration.time,
      ...(options.data && { kept: { data: options.data, log: options.log } }),
    });
    options.lifetime.own("write", () => this.ranOut.settled());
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

  /** An action at the box `name` ended: its container may be another one now, so what Podman refused before is over. */
  ended(name: string): void {
    this.forget(name);
    this.soon();
  }

  /** For the boxes answer: the running boxes `names` as they are now, after a moment for a look under way. Never throws. */
  async answer(names: readonly string[]): Promise<BoxMemoryView> {
    if (this.looks.busy) await this.registration.answerWithin(MEMORY_ANSWER_MS, () => this.looks.settled());
    const found = (await this.read(names)) ?? new Map<string, Found>();
    const { chosen } = this;
    const host = this.host();
    const running = names.slice(0, MAX_BOXES).map((name): RunningMemory => {
      const { now = null, ranOut = null } = found.get(name) ?? {};
      return { name, now, refused: this.refused.get(name) ?? null, ranOut };
    });
    const soon = (box: RunningMemory) =>
      chosen === undefined || (chosen !== null && memoryState(box, memoryOf(chosen, box.name), host) === "soon");
    const moving = running.some(soon);
    // Whatever made it differ, such as a start or a change outside the plugin: "soon" is only said when a look comes.
    if (moving && !this.planned) this.soon();
    return { host, running, moving };
  }

  /**
   * What the box `name` may use and uses now, as the looks and the boxes answer read it; one there isn't is at rest. Only
   * reads: unlike `answer`, it plans no look. Never throws.
   */
  async now(name: string): Promise<BoxMemoryNow> {
    const list = await this.options.source.read();
    if (!list.available) return { is: "unknown", why: logLine`Podman did not list the boxes` };
    const box = list.boxes.find((at) => at.name === name);
    if (box === undefined && list.skipped > 0)
      return { is: "unknown", why: logLine`Podman's list of boxes can't be read whole` };
    if (box === undefined || AT_REST.has(box.state)) return { is: "atRest" };
    const now = (await this.read([name]))?.get(name)?.now;
    if (now === undefined) return { is: "unknown", why: logLine`the box's memory can't be read` };
    return { is: "running", has: now.has, uses: now.uses };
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
    const { command, source, choice, podman } = this.options;
    if (!(await podman())) return true;
    const list = await source.read();
    if (command.stopping) return true;
    if (!list.available) return false;
    const running = list.boxes.filter(({ state }) => state === "running").map(({ name }) => name);
    for (const name of [...this.said.keys(), ...this.unread.keys()])
      if (name !== "" && !running.includes(name)) this.forget(name);
    if (running.length === 0) return true;
    // Read after the list, so a choice saved meanwhile counts; without a running box it is not needed.
    const chosen = await choice();
    if (command.stopping) return true;
    this.chosen = chosen ?? this.chosen ?? null;
    if (chosen === null) return false;
    const found = await this.read(running);
    if (found === null) return command.stopping;
    let all = true;
    for (const name of running) {
      const wanted = memoryOf(chosen, name);
      const now = found.get(name)?.now;
      if (now === undefined) {
        if (this.stillUnread(name, wanted)) all = false;
        continue;
      }
      this.unread.delete(name);
      const state = memoryState({ now, refused: null }, wanted, this.host());
      if (state === "set") this.forget(name);
      else if (state === "inUse") all = false;
      else if (!(await this.give(name, wanted))) all = false;
      if (command.stopping) return true;
    }
    return all;
  }

  /** Notes that the box can't be read; whether another look should try. The last of them says so in the log. */
  private stillUnread(name: string, wanted: BoxMemory): boolean {
    const before = this.unread.get(name);
    const looks = before?.wanted === wanted ? before.looks + 1 : 1;
    this.unread.set(name, { wanted, looks });
    if (looks < UNREAD_LOOKS) return true;
    this.say(name, logLine`box ${outside(name)}: its memory can't be read, so its limit stays as it is`);
    return false;
  }

  /** Has Podman give the box the limit; false when it gave no answer, so it has to be asked again. */
  private async give(name: string, wanted: BoxMemory): Promise<boolean> {
    const result = await this.options.command.podman(podmanMemoryArgv(name, wanted), LIMITS);
    if (result.ok && result.code === 0) {
      this.forget(name);
      this.options.log(logLine`box ${outside(name)}: may use ${outside(wanted)} GB of memory from now on`);
      return true;
    }
    if (result.ok) this.refused.set(name, wanted);
    if (!this.options.command.stopping) {
      const why = result.ok ? podmanExit(result) : result.reason;
      this.say(
        name,
        logLine`box ${outside(name)}: its memory limit stays, Podman did not change it to ${outside(wanted)} GB: ${why}`,
      );
    }
    return result.ok;
  }

  /** What each of the boxes `names` has and uses, without those that can't be read; null when Podman gave no answer. */
  private async read(names: readonly string[]): Promise<Map<string, Found> | null> {
    const { command, cgroups } = this.options;
    const { groups, failed } = await boxCgroups(command, names);
    if (failed === null) this.said.delete("");
    else if (!command.stopping) this.say("", logLine`the boxes' memory could not be read: ${failed}`);
    if (groups === null) return null;
    const found = new Map<string, Found>();
    for (const [name, group] of groups) {
      const use = await readBoxUse(group, cgroups);
      if (use === null) continue;
      // What is swapped out counts too: the programs hold it, and under a lower limit it has no room to come back.
      const { uses, swapped } = use;
      const now = { has: use.limit ?? this.host(), uses: uses + swapped, ...(swapped > 0 ? { swapped } : {}) };
      found.set(name, { now, ranOut: await this.ranOut.of(name, use) });
    }
    return found;
  }

  private forget(name: string): void {
    this.refused.delete(name);
    this.unread.delete(name);
    this.said.delete(name);
  }

  private say(of: string, line: LogText): void {
    if (this.said.get(of) !== line) this.options.log(line);
    this.said.set(of, line);
  }
}
