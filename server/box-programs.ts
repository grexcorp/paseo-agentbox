import {
  NOT_IN_A_NAME,
  PROGRAM_NAME_MAX,
  PROGRAMS_NAMED,
  type BoxHolds,
  type BoxProgramsAnswer,
} from "../shared/box-programs";
import { MAX_BOXES } from "../shared/boxes";
import type { BoxCommand, RunLimits } from "./box-command";
import { sessionHolds } from "./box-lock";
import { logLine, outside, type LogText } from "./log-text";
import { podmanProcessesArgv, podmanProgramsArgv, processesBesides } from "./podman-boxes";
import { SharedRead } from "./shared-read";
import { wallMs } from "./time";

/*
 * What keeps a box from its update (invariant B40): the programs that run in it besides its own, as `onlyIdles`
 * judges them, each with its name and start. Read when an app asks, which it does only while the opened row or the dialog
 * of a box that waits says so. The list with the programs' words, by which they are judged, never leaves this module, nor
 * goes into the log: secrets may stand in it. The names come from a list of their own that has no words.
 */

/** How long each look may take; the app asks again soon anyway. */
const LOOK: RunLimits = { timeoutMs: 5_000, maxBytes: 1 << 20, whenOver: "fail", stderr: false };

/** A line of `podmanProgramsArgv`'s list: the pid, how long the program runs, and the name the kernel has of it. */
const PROGRAM = /^(\d+)\s+(\S+)\s+(.*)$/;
/** How long a program runs, as Podman writes it: hours, minutes and seconds, such as `22m33.281706149s`. */
const ELAPSED = /^(?:(\d{1,9})h)?(?:(\d{1,2})m)?(\d{1,2}(?:\.\d+)?)s$/;
/** The same of one that began less than a second ago. */
const JUST_NOW = /^\d+(?:\.\d+)?(?:ns|µs|ms)$/;
/** What Node calls its first thread, whatever it runs, and so the kernel the program. */
const NODE_NAMES: ReadonlySet<string> = new Set(["MainThread", "node-MainThread"]);

/** `elapsed` in ms; null where it is no such time. */
function elapsedMs(elapsed: string): number | null {
  if (JUST_NOW.test(elapsed)) return 0;
  const [, hours = 0, minutes = 0, seconds] = ELAPSED.exec(elapsed) ?? [];
  if (seconds === undefined) return null;
  return Math.floor((Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000);
}

/** A program's name as it may be shown: plain characters alone, and not too many. */
function shownName(comm: string): string {
  const name = comm.trim();
  if (NODE_NAMES.has(name)) return "node";
  return name.replace(NOT_IN_A_NAME, "?").slice(0, PROGRAM_NAME_MAX).trim() || "?";
}

/**
 * What holds the box by Podman's list of its processes with their words (`podmanProcessesArgv`) and the one with their
 * names (`podmanProgramsArgv`), read at `now`, and by whether a session does. A program that ended between the two, or
 * that the lists don't name, is only counted. Null when nothing holds it, or the first is no list. Pure.
 */
export function holdsFrom(words: string, names: string, session: boolean, now: number): BoxHolds | null {
  const besides = processesBesides(words);
  if (besides === null || (besides.length === 0 && !session)) return null;
  const known = new Map(
    names.split("\n").flatMap((line) => {
      const [, pid, elapsed = "", comm = ""] = PROGRAM.exec(line.trim()) ?? [];
      return pid === undefined ? [] : [[pid, { name: shownName(comm), ms: elapsedMs(elapsed) }] as const];
    }),
  );
  const programs = besides
    .flatMap((pid) => (pid === null ? [] : (known.get(pid) ?? [])))
    .sort((a, b) => (b.ms ?? -1) - (a.ms ?? -1))
    .slice(0, PROGRAMS_NAMED)
    .map(({ name, ms }) => ({ name, since: startOf(ms, now) }));
  return { programs, more: besides.length - programs.length, session };
}

function startOf(ms: number | null, now: number): string | null {
  const at = new Date(ms === null ? Number.NaN : now - ms);
  return Number.isNaN(at.getTime()) || at.getTime() < 0 ? null : at.toISOString();
}

export interface BoxProgramsOptions {
  command: Pick<BoxCommand, "podman" | "stopping">;
  /** The state folder of a box, where its sessions stand. */
  stateFolder: (name: string) => string;
  log: (line: LogText) => void;
  now?: (() => number) | undefined;
}

export class BoxPrograms {
  /** The looks under way, by box: all windows share one. */
  private readonly reads = new Map<string, SharedRead<BoxProgramsAnswer>>();
  /** What the log said last of a box, said again only after that box could be read in between. */
  private readonly said = new Map<string, LogText>();

  constructor(private readonly options: BoxProgramsOptions) {}

  /** What holds the box `name` now. Never throws. */
  async answer(name: string): Promise<BoxProgramsAnswer> {
    const read = this.reads.get(name) ?? new SharedRead(() => this.look(name));
    this.reads.set(name, read);
    const answer = await read.any();
    if (!read.busy) this.reads.delete(name);
    return answer;
  }

  /** Resolves once no look is under way. */
  async settled(): Promise<void> {
    await Promise.all([...this.reads.values()].map((read) => read.settled()));
  }

  private async look(name: string): Promise<BoxProgramsAnswer> {
    const { command, stateFolder, now = wallMs } = this.options;
    const session = (await sessionHolds(stateFolder(name)))?.kind === "inUse";
    const words = await command.podman(podmanProcessesArgv(name), LOOK);
    if (!words.ok || words.code !== 0) return this.unread(name, words.ok ? exitOf(words.code) : words.reason);
    const besides = processesBesides(words.stdout);
    if (besides === null) return this.unread(name, logLine`no list`);
    let names = "";
    if (besides.length > 0) {
      const named = await command.podman(podmanProgramsArgv(name), LOOK);
      if (!named.ok || named.code !== 0) return this.unread(name, named.ok ? exitOf(named.code) : named.reason);
      names = named.stdout;
    }
    this.said.delete(name);
    return { holds: holdsFrom(words.stdout, names, session, now()) };
  }

  private unread(name: string, why: LogText): BoxProgramsAnswer {
    const { command, log } = this.options;
    // A look the plugin's own stop ended says nothing of the box.
    if (!command.stopping) {
      const line = logLine`box ${outside(name)}: what runs in it could not be read (${why})`;
      if (line !== this.said.get(name)) log(line);
      // An app may ask for any name, also of a box long gone.
      if (this.said.size >= MAX_BOXES) this.said.clear();
      this.said.set(name, line);
    }
    return { holds: null };
  }
}

const exitOf = (code: number): LogText => logLine`exit ${outside(code)}`;
