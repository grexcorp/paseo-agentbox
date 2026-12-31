import {
  BOX_MEMORY,
  GB,
  MEMORY_FITS,
  memoryOf,
  memoryState,
  ownMemoryOf,
  type BoxMemory,
  type BoxMemoryView,
} from "../shared/box-memory";
import type { BoxSettings } from "../shared/box-settings";
import { BOX_TEXTS } from "./boxes-texts";
import { dayClock } from "./clock";
import { SAVE_TEXTS } from "./ui-texts";

/*
 * What the Boxes tab says of the boxes' memory (invariant B44): the limits to choose from, the line of an opened row, and
 * the dialog of one box. The limits are ceilings the daemon sets (`server/box-memory.ts`); the app only saves a choice.
 */

const T = BOX_TEXTS.memory;

/** `bytes` in GB with at most one decimal, for reading. */
const inGb = (bytes: number): string => `${Math.round((bytes / GB) * 10) / 10} GB`;

/**
 * The limits to choose from on a host with `host` bytes of memory: those it has, and always the one chosen now; all of
 * them while the host's memory is not known.
 */
export function memoryChoices(host: number | null, now: BoxMemory | null): BoxMemory[] {
  return BOX_MEMORY.filter((memory) => host === null || memory * GB <= host || memory === now);
}

/**
 * The opened row's line: how much the box may use, and where the running box does not have that limit, or it can't be told,
 * what it has and what comes next. A box that does not run has nothing to say of but the choice.
 */
export function memoryLine(settings: BoxSettings, { host, running }: BoxMemoryView, name: string): string {
  const wanted = memoryOf(settings, name);
  const box = running.find((at) => at.name === name);
  const state = box === undefined ? "set" : memoryState(box, wanted, host);
  if (state === "set") return ownMemoryOf(settings, name) === null ? T.upTo(wanted) : T.ownUpTo(wanted);
  if (box === undefined || box.now === null) return T.unknown(wanted);
  const has = inGb(box.now.has);
  if (state === "inUse") {
    const { uses, swapped = 0 } = box.now;
    // Resources shows only what is in memory, so the rest is named here.
    const out = inGb(swapped) === inGb(0) ? null : inGb(swapped);
    return T.inUse(has, wanted, inGb(uses), out, inGb(wanted * GB * MEMORY_FITS));
  }
  return state === "refused" ? T.refused(has, wanted) : T.soon(has, wanted);
}

/**
 * What the opened row says of programs Linux ended in the box as memory ran out; null for none. The way out only where
 * the row has the button it names (`offered`).
 */
export function ranOutLine({ running }: BoxMemoryView, name: string, offered = true): string | null {
  const ranOut = running.find((at) => at.name === name)?.ranOut ?? null;
  if (ranOut === null) return null;
  return T.ended(ranOut.programs, ranOut.at === null ? null : dayClock(Date.parse(ranOut.at)), offered);
}

/** Whether that is news, so the row itself says it. */
export const ranOutLately = ({ running }: BoxMemoryView, name: string): boolean =>
  running.find((at) => at.name === name)?.ranOut?.lately === true;

export interface MemoryDialog {
  title: string;
  /** What the limit does. */
  text: string;
  /** The limit for all boxes (`memory` null) first, then each to choose from. */
  choices: Array<{ memory: BoxMemory | null; label: string }>;
  current: BoxMemory | null;
  /** When it holds, and what a full box keeps. */
  facts: Array<{ label: string; value: string }>;
  confirm: string;
  working: string;
}

/** The dialog of the box `name`'s own limit; `title` is its row's. */
export function memoryDialog(settings: BoxSettings, host: number | null, name: string, title: string): MemoryDialog {
  const current = ownMemoryOf(settings, name);
  return {
    title: T.dialogTitle(title),
    text: T.what,
    choices: [
      { memory: null, label: T.asAll(settings.memory) },
      ...memoryChoices(host, current).map((memory) => ({ memory, label: T.size(memory) })),
    ],
    current,
    facts: [...T.goes],
    confirm: SAVE_TEXTS.saveButton,
    working: SAVE_TEXTS.saving,
  };
}

/** The change that gives the box `name` the limit `memory`, or with null the one for all. Pure. */
export function withOwnMemory(name: string, memory: BoxMemory | null): (saved: BoxSettings) => BoxSettings {
  return (saved) => {
    const { [name]: _before, ...others } = saved.ownMemory;
    return { ...saved, ownMemory: memory === null ? others : { ...others, [name]: memory } };
  };
}
