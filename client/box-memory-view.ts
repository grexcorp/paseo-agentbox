import { BOX_MEMORY, GB, memoryOf, ownMemoryOf, type BoxMemory, type BoxMemoryView } from "../shared/box-memory";
import type { BoxSettings } from "../shared/box-settings";
import { BOX_TEXTS } from "./boxes-texts";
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

/** The opened row's line: how much the box may use, and what is still to come where the running box differs. */
export function memoryLine(settings: BoxSettings, { held }: BoxMemoryView, name: string): string {
  const wanted = memoryOf(settings, name);
  const late = held.find((box) => box.name === name);
  if (late === undefined) return ownMemoryOf(settings, name) === null ? T.upTo(wanted) : T.ownUpTo(wanted);
  return late.why === "inUse" ? T.inUse(inGb(late.has), wanted, inGb(late.uses)) : T.refused(inGb(late.has), wanted);
}

export interface MemoryDialog {
  title: string;
  text: string;
  /** The limit for all boxes (`memory` null) first, then each to choose from. */
  choices: Array<{ memory: BoxMemory | null; label: string }>;
  current: BoxMemory | null;
  hint: string;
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
    hint: T.running,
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
