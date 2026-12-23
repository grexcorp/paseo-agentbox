/** What the tab before the Connections page kept, as far as `connectionsView` is still asked by it; it goes with that. */
export interface TabState {
  pivot: "projects" | "accounts" | "services" | "routes";
  opened: ReadonlySet<string>;
}

export const START: TabState = { pivot: "projects", opened: new Set() };
