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
import { onlyIdles, podmanProcessesArgv, podmanProgramsArgv, podmanTimesArgv, runsBesides } from "./podman-boxes";
import { SharedRead } from "./shared-read";
import { wallMs } from "./time";

/*
 * What keeps a box from its update (invariant B40): the programs that run in it besides its own, as `onlyIdles`
 * judges them, each with its name and start. Read when an app asks, which it does only while the opened row or the dialog
 * of a box that waits says so. How many there are and since when comes from a list without a word of the box's
 * (`podmanTimesArgv`), as words and names may hold line breaks and look like more programs. The list with the programs'
 * words, by which they are judged, never leaves this module, nor goes into the log: secrets may stand in it. The names come
 * from a list of their own that has no words.
 */

/** How long each look may take; the app asks again soon anyway. */
const LOOK: RunLimits = { timeoutMs: 5_000, maxBytes: 1 << 20, whenOver: "fail", stderr: false };

/** A line of `podmanTimesArgv`'s list: the pid and how long the program runs. */
const TIME = /^(\d+)\s+(\S+)$/;
/** A line of `podmanProgramsArgv`'s list: the pid and the name the kernel has of the program, up to its first line break. */
const PROGRAM = /^(\d+)(?:\s+(.*))?$/;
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

/** Podman's lists of what runs in a box, in the order they are read: `podmanTimesArgv`, `podmanProcessesArgv`, `podmanProgramsArgv`. */
export interface ProgramLists {
  times: string;
  words: string;
  names: string;
}

/**
 * What holds the box by those lists, the first read at `now`, and by whether a session does. A program that ended between
 * the first two holds nothing, one the last doesn't name is only counted. Null when nothing holds it, or no list says which
 * program does. Pure.
 */
export function holdsFrom({ times, words, names }: ProgramLists, session: boolean, now: number): BoxHolds | null {
  const began = new Map(
    lines(times, TIME).map(([, pid = "", elapsed = ""]): [string, number | null] => [pid, elapsedMs(elapsed)]),
  );
  const besides = runsBesides(words, [...began.keys()]);
  if (besides.length === 0 && !(session && onlyIdles(words))) return null;
  const named = new Map(lines(names, PROGRAM).map(([, pid = "", comm = ""]) => [pid, shownName(comm)]));
  const programs = besides
    .flatMap((pid) => {
      const name = named.get(pid);
      return name === undefined ? [] : [{ name, ms: began.get(pid) ?? null }];
    })
    .sort((a, b) => (b.ms ?? -1) - (a.ms ?? -1))
    .slice(0, PROGRAMS_NAMED)
    .map(({ name, ms }) => ({ name, since: startOf(ms, now) }));
  return { programs, more: besides.length - programs.length, session };
}

/** The lines of `list` that are one of `form`, each as its parts. */
const lines = (list: string, form: RegExp): string[][] =>
  list.split("\n").flatMap((line) => {
    const found = form.exec(line.trim());
    return found === null ? [] : [[...found]];
  });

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
    const lists: ProgramLists = { times: "", words: "", names: "" };
    let at = 0;
    for (const [list, argv] of [
      ["times", podmanTimesArgv],
      ["words", podmanProcessesArgv],
      ["names", podmanProgramsArgv],
    ] as const) {
      if (list === "names" && onlyIdles(lists.words)) break;
      const read = await command.podman(argv(name), LOOK);
      if (!read.ok || read.code !== 0) return this.unread(name, read.ok ? exitOf(read.code) : read.reason);
      // Every list has a head and the box's first process.
      if (read.stdout.trim().split("\n").length < 2) return this.unread(name, logLine`no list`);
      lists[list] = read.stdout;
      if (list === "times") at = now();
    }
    this.said.delete(name);
    return { holds: holdsFrom(lists, session, at) };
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
