import { BOX_TEXTS } from "./boxes-texts";
import type { BoxPart, ConnectionsModel, ModelAccount, ModelProject } from "./connections-model";
import { CONNECTION_TEXTS } from "./connections-texts";
import type { TabId } from "./nav";

/*
 * The Connections tab as a list, made from the model (`client/connections-model.ts`): three tiles
 * that also choose what the list is sorted by (projects, Claude accounts, services), a search by
 * project title, and the rows, each project opened in place with More. View only: every line that
 * names something to change jumps to the tab where it is changed. Names only, as the model.
 */

/** What the list is sorted by: the tile chosen. */
export type Pivot = "projects" | "accounts" | "services";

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

/** A tab the row can send the owner to, with the words on the button. */
export interface Jump {
  label: string;
  tab: TabId;
}

/** An account's mark: its initial on a colour picked by its position in the settings (`slot`). */
export interface Mark {
  initial: string;
  slot: number;
}

/** An account as the rows show it: the mark and the display name, or no mark and "No account". */
export interface AccountPart {
  mark: Mark | null;
  name: string;
}

export type { BoxPart };

export interface MoreView {
  /** Null without a box overview on the host. */
  box: { label: string; value: BoxPart; jump: Jump } | null;
  account: { label: string; value: AccountPart | null; how: string; jump: Jump };
  services: { label: string; chips: string[]; none: string | null; jump: Jump };
}

export interface ProjectRow {
  kind: "project";
  id: string;
  title: string;
  /** Null exactly when the list has no box column. */
  box: BoxPart | null;
  /** Null exactly when the list has no account column. */
  account: AccountPart | null;
  services: string;
  open: boolean;
  toggle: { label: string; accessibilityLabel: string };
  /** What More shows; null while the row is closed. */
  more: MoreView | null;
}

/** A row of the lists by account and by service: pressing it shows the project in the list by projects. */
export interface PickRow {
  kind: "pick";
  id: string;
  title: string;
  /** By account: the services line; by service: null. */
  services: string | null;
  /** By service: the account; by account, or without any account listed: null. */
  account: AccountPart | null;
}

export type Row = ProjectRow | PickRow;

export interface Section {
  /** Tells sections apart: `projects`, `account:NAME`, `no-account`, `entry:ENTRY`, `no-services`. */
  key: string;
  mark: Mark | null;
  title: string;
  /** "4" by projects, else "2 projects". */
  count: string;
  /** After the count, such as that the account is the active one. */
  extra: string | null;
  rows: Row[];
  /** What the section says without rows. */
  empty: string | null;
  /** A sentence with a jump, above the rows. */
  notice: { text: string; jump: Jump } | null;
}

export interface Tile {
  pivot: Pivot;
  label: string;
  /** Null while it is not known. */
  count: number | null;
  value: string;
  chosen: boolean;
}

/** The columns of the rows by projects, named in the header line; a column left out is null in the header and in every row. */
export interface Columns {
  box: string | null;
  account: string | null;
  services: string;
}

export interface ConnectionsView {
  tiles: Tile[];
  columns: Columns;
  sections: Section[];
  /** One plain sentence instead of the sections: no projects, no hits, or still reading. */
  empty: { label: string; hint: string | null } | null;
}

const JUMPS = {
  boxes: { label: CONNECTION_TEXTS.openInBoxes, tab: "boxes" },
  claude: { label: CONNECTION_TEXTS.change, tab: "claude" },
  vault: { label: CONNECTION_TEXTS.change, tab: "vault" },
} as const satisfies Record<string, Jump>;

const markOf = (a: ModelAccount): AccountPart => ({ mark: { initial: a.initial, slot: a.slot }, name: a.label });

export function connectionsView(model: ConnectionsModel, state: TabState): ConnectionsView {
  const { counts } = model;
  const tile = (pivot: Pivot, n: number | null): Tile => ({
    pivot,
    label: CONNECTION_TEXTS.tiles[pivot],
    count: n,
    value: n === null ? CONNECTION_TEXTS.unknown : String(n),
    chosen: state.pivot === pivot,
  });
  const tiles = [tile("projects", counts.projects), tile("accounts", counts.accounts), tile("services", counts.services)];
  const listed = model.accounts.length > 0;
  const columns: Columns = {
    box: model.boxes ? CONNECTION_TEXTS.box : null,
    account: listed ? CONNECTION_TEXTS.claude : null,
    services: CONNECTION_TEXTS.services,
  };
  if (model.projects.length === 0) {
    return { tiles, columns, sections: [], empty: { label: CONNECTION_TEXTS.noProjects, hint: CONNECTION_TEXTS.noProjectsHint } };
  }

  const needle = state.search.trim().toLowerCase();
  const searching = needle !== "";
  const shown = model.projects.filter((p) => p.title.toLowerCase().includes(needle));
  const accountPart = (p: ModelProject): AccountPart | null =>
    !listed ? null : p.account === null ? { mark: null, name: CONNECTION_TEXTS.noAccount } : markOf(p.account);
  const servicesLine = (p: ModelProject) => (p.entries === null ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.serviceCount(p.entries.length));
  const pick = (p: ModelProject, by: "accounts" | "services"): PickRow => ({
    kind: "pick",
    id: p.id,
    title: p.title,
    services: by === "accounts" ? servicesLine(p) : null,
    account: by === "services" ? accountPart(p) : null,
  });
  const section = (key: string, title: string, rows: Row[], patch: Partial<Section> = {}): Section => ({
    key,
    mark: null,
    title,
    count: CONNECTION_TEXTS.projectCount(rows.length),
    extra: null,
    rows,
    empty: null,
    notice: null,
    ...patch,
  });
  /** The sections, with those a search leaves empty dropped; one sentence when nothing is left. */
  const finish = (sections: Section[]): ConnectionsView => {
    const kept = searching ? sections.filter((s) => s.rows.length > 0) : sections;
    const rows = kept.reduce((n, s) => n + s.rows.length, 0);
    return { tiles, columns, sections: kept, empty: rows === 0 && searching ? { label: CONNECTION_TEXTS.noMatch, hint: null } : null };
  };

  if (state.pivot === "projects") {
    const rows = shown.map((p) => projectRow(p, accountPart(p), servicesLine(p), state.opened.has(p.id)));
    return finish([section("projects", CONNECTION_TEXTS.projects, rows, { count: String(rows.length) })]);
  }
  if (state.pivot === "accounts") {
    const none = section(
      "no-account",
      CONNECTION_TEXTS.noAccount,
      shown.filter((p) => p.account === null).map((p) => pick(p, "accounts")),
      listed ? {} : { notice: { text: CONNECTION_TEXTS.noAccounts, jump: { label: CONNECTION_TEXTS.addAccount, tab: "claude" } } },
    );
    if (!listed) return finish([none]);
    const sections = model.accounts.map((a) => {
      const part = markOf(a);
      return section(
        `account:${a.name}`,
        part.name,
        shown.filter((p) => p.account === a).map((p) => pick(p, "accounts")),
        { mark: part.mark, extra: a.active ? BOX_TEXTS.activeAccount : null, empty: CONNECTION_TEXTS.accountUnused },
      );
    });
    return finish(none.rows.length > 0 ? [...sections, none] : sections);
  }
  if (model.entries === null) return { tiles, columns, sections: [], empty: { label: CONNECTION_TEXTS.checking, hint: null } };
  const sections = model.entries.map(({ entry, label }) =>
    section(`entry:${entry}`, label, shown.filter((p) => p.entries?.some((e) => e.entry === entry)).map((p) => pick(p, "services"))),
  );
  const none = section("no-services", CONNECTION_TEXTS.noServices, shown.filter((p) => p.entries?.length === 0).map((p) => pick(p, "services")));
  return finish(none.rows.length > 0 ? [...sections, none] : sections);
}

function projectRow(p: ModelProject, account: AccountPart | null, services: string, open: boolean): ProjectRow {
  const toggle = { label: open ? CONNECTION_TEXTS.less : CONNECTION_TEXTS.more, accessibilityLabel: CONNECTION_TEXTS.moreLabel(p.title) };
  const base = { kind: "project" as const, id: p.id, title: p.title, box: p.box, account, services, open, toggle };
  if (!open) return { ...base, more: null };
  return {
    ...base,
    more: {
      box: p.box === null ? null : { label: CONNECTION_TEXTS.box, value: p.box, jump: JUMPS.boxes },
      account: { label: CONNECTION_TEXTS.claude, value: account?.mark ? account : null, how: p.how, jump: JUMPS.claude },
      services: {
        label: CONNECTION_TEXTS.services,
        chips: (p.entries ?? []).map((e) => e.label),
        none: p.entries === null ? CONNECTION_TEXTS.checking : p.entries.length === 0 ? CONNECTION_TEXTS.none : null,
        jump: JUMPS.vault,
      },
    },
  };
}
