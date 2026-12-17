/*
 * What the Connections tab keeps between drawings (`client/connections-screen.tsx`): the tile
 * chosen, the search as typed and the projects opened with More, and how a press changes it. The
 * list made from it: `client/connections-list.ts`.
 */

/** What the list is sorted by: the tile chosen. */
export type Pivot = "projects" | "accounts" | "services" | "routes";

/** What the screen keeps: the tile chosen, the search as typed, and the projects opened with More. */
export interface TabState {
  pivot: Pivot;
  search: string;
  opened: ReadonlySet<string>;
}

export const START: TabState = { pivot: "projects", search: "", opened: new Set() };

/** More or Less on a project's row: opens or closes it in place. */
export function toggleProject(state: TabState, id: string): TabState {
  const opened = new Set(state.opened);
  if (opened.has(id)) opened.delete(id);
  else opened.add(id);
  return { ...state, opened };
}

/** A row of another list pressed: the list by projects, the search cleared, that project opened. */
export function showProject(state: TabState, id: string): TabState {
  return { pivot: "projects", search: "", opened: new Set([...state.opened, id]) };
}
