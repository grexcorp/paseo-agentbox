import { boxNameOf } from "../shared/boxes";
import type { ResourceBox, Resources } from "../shared/resources";
import { called, type TabProject } from "./boxes-view";
import type { Stream } from "./connections-place";
import { leading } from "./connections-texts";
import type { RowLine } from "./list";
import { RESOURCES_TEXTS } from "./resources-texts";
import { RAN_OUT } from "./ui-texts";

/*
 * What the *Resources* screen shows (invariant B45), worked out without React from the answers it got while it is open:
 * the figures of the host and of each running box, the bars of the last minutes, and how thick and how fast the line to
 * each box is. The daemon counts processor time and keeps no earlier count, so how busy a processor was comes from two answers and
 * the time between them.
 */

const T = RESOURCES_TEXTS;

/** The time a bar stands for, and how many there are: 3 minutes. */
export const BAR_MS = 6_000;
export const BARS = 30;
/** Two answers further apart than this say nothing of the time between them: the screen was not looked at. */
const APART_MS = 15_000;
/** The share of its memory from which a box or the host is nearly full. */
const FULL = 0.9;

/** How often the screen asks: soon for the second answer, which the processor needs, then every two seconds. */
export const resourcesPace = (held: Pick<HostRead, "answers" | "none"> | undefined): number =>
  held?.answers.length === 1 ? 1_000 : 2_000;

/** The answers held with `next` after them: those the bars need; only `next` once the plugin began anew, and its clock with it. */
export function withAnswer(held: readonly Resources[], next: Resources): readonly Resources[] {
  const last = held.at(-1);
  if (last === undefined || last.start !== next.start || next.at < last.at) return [next];
  if (last.at === next.at) return held;
  return [...held.filter(({ at }) => next.at - at < (BARS + 1) * BAR_MS), next];
}

/**
 * One bar: the share of its height that is the boxes' and that of everything else, or in one (`whole`) where that is not
 * known over all of its time; null where nothing was measured.
 */
export type Bar = { boxes: number; rest: number } | { whole: number } | null;

/** A part of a figure's bars, in words. */
export interface Part {
  word: string;
  now: string;
}

/** The memory or the processor of one thing: its name, how it stands now and its bars. */
export interface Figure {
  label: string;
  now: string;
  bars: readonly Bar[];
  /** What the highest bar is, in words, for who does not see them; null while there is none. */
  most: string | null;
  /** What each part of the bars is now, the boxes' first; none where there is one part, or a box can't be read. */
  parts: readonly Part[];
}

export interface BoxView {
  name: string;
  title: string;
  /** The project whose mark it has; null for a box without one. */
  project: string | null;
  /** Its memory is nearly full. */
  full: boolean;
  /** What asks for a look, and the tab a press opens. */
  line: RowLine;
  /** Its figures; null while they can't be read. */
  figures: readonly Figure[] | null;
  /** Its line in the picture. */
  stream: Stream;
}

export interface ResourcesView {
  host: { full: boolean; figures: readonly Figure[] };
  /** The running boxes by title; null while Podman does not say which run. */
  boxes: readonly BoxView[] | null;
}

/** Two answers next to each other. */
interface Step {
  from: Resources;
  to: Resources;
}

/** Processor time in ms that was worked in a step; null when its answers do not say. */
type Worked = (step: Step) => number | null;

/** What the count `ran` of an answer grew by in a step. One that went back began anew, as after a restart of the box. */
const grown =
  (ran: (answer: Resources) => number | null): Worked =>
  ({ from, to }) => {
    const [before, after] = [ran(from), ran(to)];
    return before === null || after === null || after < before ? null : after - before;
  };

/** How many cores were busy over those of `steps` that say it, never more than there are; null when none does. */
function busy(steps: readonly Step[], worked: Worked): number | null {
  let [all, passed] = [0, 0];
  for (const step of steps) {
    const ms = worked(step);
    if (ms === null) continue;
    all += ms;
    passed += step.to.at - step.from.at;
  }
  return passed === 0 ? null : Math.min(all / passed, steps.at(-1)!.to.host.cores);
}

const share = (part: number, all: number) => (all <= 0 ? 0 : Math.min(1, Math.max(0, part / all)));
/** All of them together; null when one is not known, as the rest would pass for all, or when there is no list. */
function sum(numbers: readonly (number | null)[] | undefined): number | null {
  let all = 0;
  for (const n of numbers ?? [null]) {
    if (n === null) return null;
    all += n;
  }
  return all;
}
/** The memory of all boxes, never more than the host has in use. */
function boxesMemory({ host, boxes }: Resources): number | null {
  const all = sum(boxes?.map(({ use }) => use?.uses ?? null));
  return all === null ? null : Math.min(host.memory.uses, all);
}
/** What the highest of the bars of `amounts` is, in words; `high` says how high the bar of an amount is. */
function mostOf<A>(
  amounts: readonly (A | null)[],
  said: (amount: A) => string,
  high: (amount: A) => number,
): string | null {
  const known = amounts.filter((amount) => amount !== null);
  if (known.length === 0) return null;
  return T.most(said(known.reduce((most, next) => (high(next) > high(most) ? next : most))));
}
const itself = (amount: number) => amount;

/** What the bars and the figures are made of: the answers by their bar, and the steps between them. */
interface Times {
  last: Resources;
  /** The last answer of each bar, and the steps that end in it. */
  bars: readonly { last: Resources | undefined; steps: readonly Step[] }[];
  /** The step to the last answer; none when that one stands alone. */
  now: readonly Step[];
  /** What the box `name` used in one of the answers; null when that does not say. */
  useIn(answer: Resources, name: string): ResourceBox["use"];
}

function timesOf(answers: readonly Resources[]): Times | null {
  const last = answers.at(-1);
  if (last === undefined) return null;
  const barOf = ({ at }: Resources) => Math.floor(at / BAR_MS);
  const steps = answers
    .slice(1)
    .map((to, i): Step => ({ from: answers[i]!, to }))
    .filter(({ from, to }) => to.at - from.at <= APART_MS);
  const first = barOf(last) - BARS + 1;
  const uses = new Map(answers.map((at) => [at, new Map(at.boxes?.map(({ name, use }) => [name, use]))]));
  return {
    last,
    bars: Array.from({ length: BARS }, (_, i) => ({
      last: answers.filter((answer) => barOf(answer) === first + i).at(-1),
      steps: steps.filter(({ to }) => barOf(to) === first + i),
    })),
    now: steps.filter(({ to }) => to === last),
    useIn: (answer, name) => uses.get(answer)?.get(name) ?? null,
  };
}

/** A host as the app has it: one it knows, connected or not (`useHosts`). */
export interface AppHost {
  serverId: string;
  label: string;
  status: "idle" | "connecting" | "online" | "offline" | "error";
}

/** A host the screen shows. */
export interface ShownHost {
  id: string;
  title: string;
  /** The one the screen belongs to. */
  own: boolean;
  /** How the app is connected with it. */
  link: "on" | "coming" | "off";
}

/** The choice of every host. No host's ID is empty. */
export const ALL_HOSTS = "";

const LINKS = { online: "on", connecting: "coming", idle: "off", offline: "off", error: "off" } as const;

/**
 * The hosts to choose from, none where the app has only this one, and those `chosen` shows: this one first, then the
 * connected ones and the others, each by name. A choice whose host is gone from the app shows them all again.
 */
export function hostsView(
  known: readonly AppHost[],
  own: { id: string; label: string },
  chosen: string,
): { options: readonly { id: string; title: string }[]; chosen: string; shown: readonly ShownHost[] } {
  const linkOf = (id: string) => known.find(({ serverId }) => serverId === id)?.status;
  const all: ShownHost[] = [
    // The app draws this screen from this host: one it does not list is connected.
    { id: own.id, title: own.label, own: true, link: LINKS[linkOf(own.id) ?? "online"] },
    ...known
      .filter(({ serverId }) => serverId !== own.id)
      .map(({ serverId, label, status }) => ({ id: serverId, title: label, own: false, link: LINKS[status] }))
      .sort(
        (a, b) =>
          Number(b.link === "on") - Number(a.link === "on") ||
          a.title.localeCompare(b.title) ||
          a.id.localeCompare(b.id),
      ),
  ];
  const one = all.filter(({ id }) => id === chosen);
  return {
    options: all.length === 1 ? [] : [{ id: ALL_HOSTS, title: T.hosts.all }, ...all],
    chosen: one.length === 0 ? ALL_HOSTS : chosen,
    shown: one.length === 0 ? all : one,
  };
}

/** What the screen read of a host: its answers, or why there are none, and whether the last read failed. */
export interface HostRead {
  answers: readonly Resources[];
  /** Nobody can be asked there (`missing`), or it answers as another version of the plugin (`version`). */
  none: "missing" | "version" | null;
  failed: boolean;
}

/** Whether the first answer of a host is still to come. */
export const firstRead = ({ link }: ShownHost, { answers, none, failed }: HostRead): boolean =>
  link === "on" && none === null && !failed && answers.length === 0;

/** What stands in place of a host's picture: why there is none, `look` where somebody should see to it; null for none. */
export function hostLine(host: ShownHost, read: HostRead): RowLine | null {
  const { link } = host;
  const { answers, none } = read;
  if (link === "off") return { state: { word: T.hosts.off, dot: "off" } };
  if (link === "coming") return { state: { word: T.hosts.coming, dot: "busy" } };
  if (none !== null) return none === "missing" ? { text: T.hosts.missing } : { look: T.hosts.version };
  if (firstRead(host, read)) return { text: T.measuring };
  return answers.length === 0 ? { look: T.failed } : null;
}

/** The projects' titles by the name of their box; one that two projects would share is nobody's. */
export function boxTitles(projects: readonly TabProject[]): ReadonlyMap<string, TabProject> {
  const titles = new Map<string, TabProject | null>();
  for (const project of projects) {
    const name = boxNameOf(project.rootPath);
    if (name !== null) titles.set(name, titles.has(name) ? null : project);
  }
  return new Map([...titles].flatMap(([name, project]) => (project === null ? [] : [[name, project] as const])));
}

/** What the screen shows of the answers it got; null before the first. */
export function resourcesView(
  answers: readonly Resources[],
  titles: ReadonlyMap<string, TabProject>,
): ResourcesView | null {
  const times = timesOf(answers);
  if (times === null) return null;
  const { host, boxes } = times.last;
  return {
    host: { full: share(host.memory.uses, host.memory.all) >= FULL, figures: hostFigures(times) },
    boxes: boxes === null ? null : boxViews(times, boxes, titles),
  };
}

/** What the *Overview* says of this host: one quiet line, and its two figures, each a name, a number and its bars. */
export interface ResourcesGlance {
  line: RowLine;
  figures: readonly Figure[];
}

/**
 * This host at a glance. Its figures stand from the start, with empty bars, and without what the boxes' part is in
 * words, and every line is short, so the row keeps its height whatever comes.
 */
export function resourcesGlance(host: ShownHost, read: HostRead): ResourcesGlance {
  const view = resourcesView(read.answers, new Map());
  // Also after a read that worked: what stands is not of now then.
  const why: RowLine | null = host.link === "on" && read.failed ? { look: T.unread } : hostLine(host, read);
  if (view === null) {
    const now = firstRead(host, read) ? T.measuring : T.unknown;
    const empty = { now, bars: Array.from({ length: BARS }, () => null), most: null, parts: [] };
    return {
      line: why ?? { text: T.measuring },
      figures: [T.memory, T.processor].map((label) => ({ label, ...empty })),
    };
  }
  return {
    line: why ?? {
      look: view.host.full ? T.full : null,
      text: view.boxes === null ? T.noList.title : T.running(view.boxes.length),
    },
    figures: view.host.figures.map((figure) => ({ ...figure, parts: [] })),
  };
}

/** The boxes' part of `all` and everything else, in words; being measured while one of the two takes another answer. */
function partsOf(all: number | null, boxes: number | null, said: (amount: number) => string): Part[] {
  const [part, rest] = all === null || boxes === null ? [T.measuring, T.measuring] : [said(boxes), said(all - boxes)];
  return [
    { word: T.boxes, now: part },
    { word: T.rest, now: rest },
  ];
}

function hostFigures({ last, bars, now, useIn }: Times): Figure[] {
  const all = grown(({ host }) => host.ran);
  /** The boxes' part of it; null for a step in which one of them can't be read, came or went. */
  const boxes: Worked = (step) => {
    const names = new Set([step.from, step.to].flatMap((answer) => answer.boxes?.map(({ name }) => name) ?? []));
    const told = step.from.boxes !== null && step.to.boxes !== null;
    return told ? sum([...names].map((name) => grown((answer) => useIn(answer, name)?.ran ?? null)(step))) : null;
  };
  /** The cores of a time, and the boxes' part of them: known only when each of its steps says both. */
  const cores = bars.map(({ steps }) => {
    const told = steps.filter((step) => all(step) !== null);
    return { all: busy(told, all), boxes: told.some((step) => boxes(step) === null) ? null : busy(told, boxes) };
  });
  /** A part and what is left of `all` beside it, as shares of `top`. */
  const bar = (all: number, part: number | null, top: number): Bar => {
    if (part === null) return { whole: share(all, top) };
    const own = Math.min(all, part);
    return { boxes: share(own, top), rest: share(all - own, top) };
  };
  const { memory, cores: there } = last.host;
  const [busyNow, busyBoxes] = [busy(now, all), busy(now, boxes)];
  const told = last.boxes !== null && last.boxes.every(({ use }) => use !== null);
  return [
    {
      label: T.memory,
      now: T.ofMemory(memory.uses, memory.all),
      bars: bars.map(({ last: at }) =>
        at === undefined ? null : bar(at.host.memory.uses, boxesMemory(at), at.host.memory.all),
      ),
      most: mostOf(
        bars.map(({ last: at }) => at?.host.memory.uses ?? null),
        T.memoryOnly,
        itself,
      ),
      parts: told ? partsOf(memory.uses, boxesMemory(last), T.memoryOnly) : [],
    },
    {
      label: T.processor,
      now: busyNow === null ? T.measuring : T.ofCores(busyNow, there),
      bars: cores.map((then) => (then.all === null ? null : bar(then.all, then.boxes, there))),
      most: mostOf(
        cores.map((then) => then.all),
        T.cores,
        itself,
      ),
      parts: told
        ? partsOf(busyNow, busyNow === null || busyBoxes === null ? null : Math.min(busyNow, busyBoxes), T.cores)
        : [],
    },
  ];
}

function boxViews(
  { bars, now, useIn }: Times,
  boxes: readonly ResourceBox[],
  titles: ReadonlyMap<string, TabProject>,
): BoxView[] {
  const read = boxes.map(({ name, use }) => {
    const worked = grown((answer) => useIn(answer, name)?.ran ?? null);
    const project = titles.get(name) ?? null;
    return {
      name,
      use,
      title: project?.title ?? called(name),
      project: project?.id ?? null,
      full: use !== null && share(use.uses, use.limit) >= FULL,
      ranOut: use?.ranOut === true,
      cores: busy(now, worked),
      held: bars.map(({ last }) => (last === undefined ? null : useIn(last, name))),
      past: bars.map(({ steps }) => busy(steps, worked)),
    };
  });
  // One scale for the processors of all boxes, so two can be told apart; one core at least, so an idle box looks idle.
  const top = Math.max(1, ...read.flatMap(({ past }) => past.map((cores) => cores ?? 0)));
  const most = Math.max(0, ...read.map(({ use }) => use?.uses ?? 0));
  return read
    .map(({ name, use, title, project, full, ranOut, cores, held, past }) => ({
      name,
      title,
      project,
      full,
      line: {
        look: [full ? T.full : null, ranOut ? RAN_OUT : null].filter((look) => look !== null).join(" · ") || null,
        text: leading(use === null ? T.unread : null, "boxes"),
      },
      figures:
        use === null
          ? null
          : [
              {
                label: T.memory,
                now: T.ofMemory(use.uses, use.limit),
                bars: held.map((then): Bar =>
                  then === null ? null : { boxes: share(then.uses, then.limit), rest: 0 },
                ),
                most: mostOf(
                  held,
                  ({ uses }) => T.memoryOnly(uses),
                  ({ uses, limit }) => share(uses, limit),
                ),
                parts: [],
              },
              {
                label: T.processor,
                now: cores === null ? T.measuring : T.cores(cores),
                bars: past.map((then): Bar => (then === null ? null : { boxes: share(then, top), rest: 0 })),
                most: mostOf(past, T.cores, itself),
                parts: [],
              },
            ],
      stream: streamOf(use?.uses ?? 0, most, cores ?? 0),
    }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.name.localeCompare(b.name));
}

/** The width of a line in the picture, the least and the most it gets, and the memory from which on the fullest gets that. */
const LINE = { least: 2, most: 14, full: 4 * 1024 ** 3 } as const;
/** How fast the dots of a line move, in px a second: at one busy core, at most, and from how many busy cores on at all. */
const DOTS = { core: 70, most: 160, from: 0.02 } as const;

/** The line of a box that uses `uses` bytes, `most` being those of the fullest one, and keeps `cores` busy. */
export function streamOf(uses: number, most: number, cores: number): Stream {
  return {
    width: LINE.least + (LINE.most - LINE.least) * share(uses, Math.max(most, LINE.full)),
    speed: cores < DOTS.from ? 0 : Math.min(DOTS.most, DOTS.core * Math.sqrt(cores)),
  };
}

/** How the page is divided: how many columns of boxes stand beside the host, and the widths there. */
export interface ResourcesPlace {
  /** 2: a column at each side. 1: one at the right. 0: all in one column, without lines. */
  sides: 0 | 1 | 2;
  host: number;
  gap: number;
  /** The widest a column of boxes gets. */
  boxes: number;
}

/** The widths from which on there is a column of boxes beside the host, and one at each side of it. */
export const SIDES = { one: 640, two: 1040 } as const;

/**
 * How the page is divided at `width` with `count` boxes. `factor` is that of Paseo's Interface size (`grow`), as on the
 * Connections page: larger text needs wider columns, smaller text makes none narrower.
 */
export function resourcesPlace(width: number, factor: number, count: number): ResourcesPlace {
  const grown = Math.max(1, factor);
  const room = width / grown;
  const sides = room < SIDES.one || count === 0 ? 0 : room < SIDES.two || count === 1 ? 1 : 2;
  const px = (n: number) => Math.round(n * grown);
  return { sides, host: px(sides === 2 ? 316 : 272), gap: px(sides === 2 ? 104 : 72), boxes: px(400) };
}

/** The boxes of each side of the host, in reading order: down the left column, then down the right one. */
export function inSides<Box>(boxes: readonly Box[], sides: 1 | 2): { left: readonly Box[]; right: readonly Box[] } {
  const half = sides === 1 ? 0 : Math.ceil(boxes.length / 2);
  return { left: boxes.slice(0, half), right: boxes.slice(half) };
}
