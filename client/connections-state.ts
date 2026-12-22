/*
 * What the Connections tab keeps between drawings (`client/connections-screen.tsx`): the tile
 * chosen, the search as typed, the projects opened with More and the sections folded away, and how a press changes it. The
 * list made from it: `client/connections-list.ts`.
 */

/** What the list is sorted by: the tile chosen. */
export type Pivot = "projects" | "accounts" | "services" | "routes";

/** What the screen keeps: the tile chosen, the search as typed, the projects opened with More, and the sections folded away (by `Section.key`). */
export interface TabState {
  pivot: Pivot;
  search: string;
  opened: ReadonlySet<string>;
  folded: ReadonlySet<string>;
}

export const START: TabState = { pivot: "projects", search: "", opened: new Set(), folded: new Set() };

/** More or Less on a project's row: opens or closes it in place. */
export function toggleProject(state: TabState, id: string): TabState {
  const opened = new Set(state.opened);
  if (opened.has(id)) opened.delete(id);
  else opened.add(id);
  return { ...state, opened };
}

/** A section's heading pressed: folds it away, or opens it again. */
export function toggleSection(state: TabState, key: string): TabState {
  const folded = new Set(state.folded);
  if (folded.has(key)) folded.delete(key);
  else folded.add(key);
  return { ...state, folded };
}

/** A row of another list pressed: the list by projects, the search cleared, that project opened, and shown. */
export function showProject(state: TabState, id: string): TabState {
  const folded = new Set(state.folded);
  folded.delete("projects");
  return { pivot: "projects", search: "", opened: new Set([...state.opened, id]), folded };
}
