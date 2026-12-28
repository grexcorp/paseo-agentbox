import { useSyncExternalStore } from "react";
import { NO_TAB_STATE, type TabState } from "./boxes-view";
import type { SetupSent } from "./setup-view";

/*
 * What the app keeps of the boxes between answers beside the actions sent (client/box-list.ts): one store for the whole
 * app, as a project's sheet opens from several tabs. What became of a press in the sheet so stands at the project's row
 * in the Boxes tab, also when the sheet or its tab was closed before the answer came. So does every change of a project's
 * services or account, wherever it is made: each goes through `projectWrite`.
 */

/** What of a project is written on its own, and said at its row in Boxes when it was not saved. */
export type ProjectPart = "services" | "account";

export interface BoxKept {
  tab: Omit<TabState, "pending">;
  /** The setup's own requests: whether a call is under way, so its row says so until an answer does, and its refusal. */
  setup: SetupSent;
  /** How many writes of a project's part are under way, by `PART:PROJECT`; none is no entry. */
  writing: ReadonlyMap<string, number>;
}

const NOTHING_KEPT: BoxKept = { tab: NO_TAB_STATE, setup: { build: false, boxMode: false }, writing: new Map() };

/** By host, as each host has boxes and projects of its own. */
let kept: ReadonlyMap<string, BoxKept> = new Map();
const listeners = new Set<() => void>();
/** Numbers each refusal, preview and write that failed, so a new one is not taken for one dismissed before. */
let made = 0;
export const nextId = (): number => ++made;

export function keptOn(hostId: string): BoxKept {
  return kept.get(hostId) ?? NOTHING_KEPT;
}

/** Changes what is kept of the host `hostId`, for every tab that shows it; the same object back changes nothing. */
export function keep(hostId: string, change: (kept: BoxKept) => BoxKept): void {
  const before = keptOn(hostId);
  const next = change(before);
  if (next === before) return;
  kept = new Map(kept).set(hostId, next);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useBoxKept(hostId: string): BoxKept {
  return useSyncExternalStore(subscribe, () => keptOn(hostId));
}

/**
 * The one way a part of a project is written, whichever screen changes it: while `write` runs, every screen has the part
 * as being written (`useProjectWriting`); then the project's row in Boxes says the sentence it answers with, why it was
 * not saved, or, once it is saved (null), drops the one of before. Answers what `write` did.
 */
export async function projectWrite(
  hostId: string,
  part: ProjectPart,
  projectId: string,
  write: () => Promise<string | null>,
): Promise<string | null> {
  const key = `${part}:${projectId}`;
  const count = (more: 1 | -1) =>
    keep(hostId, (all) => {
      const writing = new Map(all.writing);
      const now = (writing.get(key) ?? 0) + more;
      if (now > 0) writing.set(key, now);
      else writing.delete(key);
      return { ...all, writing };
    });
  count(1);
  try {
    const said = await write();
    keep(hostId, (all) => {
      if (said === null && !all.tab.unsaved.has(key)) return all;
      const unsaved = new Map(all.tab.unsaved);
      if (said === null) unsaved.delete(key);
      else unsaved.set(key, { id: nextId(), said });
      return { ...all, tab: { ...all.tab, unsaved } };
    });
    return said;
  } finally {
    count(-1);
  }
}

/** Whether a change of this part of the project is still being saved, on whichever screen it was made. */
export function useProjectWriting(hostId: string, part: ProjectPart, projectId: string): boolean {
  return useBoxKept(hostId).writing.has(`${part}:${projectId}`);
}
