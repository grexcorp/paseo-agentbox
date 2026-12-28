import { useSyncExternalStore } from "react";
import { NO_TAB_STATE, type TabState } from "./boxes-view";
import type { SetupSent } from "./setup-view";

/*
 * What the app keeps of the boxes between answers beside the actions sent (client/box-list.ts): one store for the whole
 * app, as a project's sheet opens from several tabs. What became of a press in the sheet so stands at the project's row
 * in the Boxes tab, also when the sheet or its tab was closed before the answer came.
 */

export interface BoxKept {
  tab: Omit<TabState, "pending">;
  /** The setup's own requests: whether a call is under way, so its row says so until an answer does, and its refusal. */
  setup: SetupSent;
}

const NOTHING_KEPT: BoxKept = { tab: NO_TAB_STATE, setup: { build: false, boxMode: false } };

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
