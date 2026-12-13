import { BOX_TEXTS } from "./boxes-texts";
import type { BoxPart, ConnectionsModel, Known, ModelAccount, ModelProject } from "./connections-model";
import type { Mark } from "./claude-view";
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

export type { Mark };

/** An account as the rows show it: the mark and the display name, or no mark and "No account". */
export interface AccountPart {
  mark: Mark | null;
  name: string;
}

export type { BoxPart };

/** What More shows of a project; each line with what its value says to a screen reader (`spoken`, see `spokenLine`). */
export interface MoreView {
  /** Null without a box overview on the host. */
  box: { label: string; value: BoxPart; spoken: string; jump: Jump } | null;
  /** Spoken: the account's name, then how it is used ("Studio, the active account"); without one, how it gets none. */
  account: { label: string; value: AccountPart | null; how: string; spoken: string; jump: Jump };
  /** Spoken: the chips, or what it says without them ("None"). */
  services: { label: string; chips: string[]; none: string | null; spoken: string; jump: Jump };
}

export interface ProjectRow {
  kind: "project";
  id: string;
  title: string;
  /** Null exactly when the list has no box column. */
  box: BoxPart | null;
  /** Null exactly when the list has no account column. */
  account: AccountPart | null;
  /** Null exactly when the list has no services column. */
  services: string | null;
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
  /** By account: the services line (null when the Agent Vault settings cannot be read); by service: null. */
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
  /** Whether the count is known, still loading, or cannot be read: each looks different. */
  state: Known;
  value: string;
  chosen: boolean;
}

/** The columns of the rows by projects, named in the header line; a column left out is null in the header and in every row. */
export interface Columns {
  box: string | null;
  account: string | null;
  services: string | null;
}

/** What could not be read, in one sentence, with where to look. */
export interface Notice {
  key: "boxes" | "claude" | "vault";
  text: string;
  hint: string;
  jump: Jump;
}

export interface ListView {
  tiles: Tile[];
  columns: Columns;
  /** One per source that could not be read, above every list: the box list, the Claude and the Agent Vault settings. */
  notices: Notice[];
  sections: Section[];
  /** One plain sentence instead of the sections: no projects, no hits, or still reading. */
  empty: { label: string; hint: string | null } | null;
}

/** Every jump of the tab, list and map, each naming its tab: to see the box, to change the account or the services or see why their document cannot be read, to add an account. */
export const JUMPS = {
  boxes: { label: CONNECTION_TEXTS.openIn("boxes"), tab: "boxes" },
  claude: { label: CONNECTION_TEXTS.openIn("claude"), tab: "claude" },
  vault: { label: CONNECTION_TEXTS.openIn("vault"), tab: "vault" },
  addAccount: { label: CONNECTION_TEXTS.addAccount, tab: "claude" },
} as const satisfies Record<string, Jump>;

/** What follows an account's count (that it is the active one), and what it says without projects: in the list's section and the map's card. */
export const accountFacts = (a: ModelAccount): { extra: string | null; empty: string } => ({
  extra: a.active ? BOX_TEXTS.activeAccount : null,
  empty: CONNECTION_TEXTS.accountUnused,
});

/** No Claude account listed: the sentence, with the jump to add one. */
export const NO_ACCOUNTS: { text: string; jump: Jump } = { text: CONNECTION_TEXTS.noAccounts, jump: JUMPS.addAccount };

export const markOf = (a: ModelAccount): AccountPart => ({ mark: { initial: a.initial, slot: a.slot }, name: a.label });

/** What could not be read, one sentence per source, boxes first; the map shows the settings' sentences in their columns. */
export function noticesOf(model: ConnectionsModel): Notice[] {
  const notices: Notice[] = [];
  if (model.boxes === "failed" || model.boxes === "none") notices.push({ key: "boxes", text: BOX_TEXTS.noOverview, hint: BOX_TEXTS.noOverviewHint, jump: JUMPS.boxes });
  if (model.claude === "unreadable") {
    notices.push({ key: "claude", text: CONNECTION_TEXTS.claudeUnreadable, hint: CONNECTION_TEXTS.saysWhy("claude"), jump: JUMPS.claude });
  }
  if (model.vault === "unreadable") {
    notices.push({ key: "vault", text: CONNECTION_TEXTS.vaultUnreadable, hint: CONNECTION_TEXTS.saysWhy("vault"), jump: JUMPS.vault });
  }
  return notices;
}

export function connectionsView(model: ConnectionsModel, state: TabState): ListView {
  const { counts } = model;
  const tile = (pivot: Pivot, n: number | null, known: Known): Tile => ({
    pivot,
    label: CONNECTION_TEXTS.tiles[pivot],
    count: n,
    state: n === null ? known : "ready",
    value: n !== null ? String(n) : known === "unreadable" ? CONNECTION_TEXTS.tileCantRead : CONNECTION_TEXTS.unknown,
    chosen: state.pivot === pivot,
  });
  const tiles = [
    tile("projects", counts.projects, "ready"),
    tile("accounts", counts.accounts, model.claude),
    tile("services", counts.services, model.vault),
  ];
  const listed = model.accounts.length > 0;
  const columns: Columns = {
    box: model.boxes === "ready" || model.boxes === "loading" ? CONNECTION_TEXTS.box : null,
    account: listed || model.claude === "loading" ? CONNECTION_TEXTS.claude : null,
    services: model.vault === "unreadable" ? null : CONNECTION_TEXTS.services,
  };
  const notices = noticesOf(model);
  if (model.projects.length === 0) {
    return { tiles, columns, notices, sections: [], empty: { label: CONNECTION_TEXTS.noProjects, hint: CONNECTION_TEXTS.noProjectsHint } };
  }

  const needle = state.search.trim().toLowerCase();
  const searching = needle !== "";
  const shown = model.projects.filter((p) => p.title.toLowerCase().includes(needle));
  const accountPart = (p: ModelProject): AccountPart | null => {
    if (columns.account === null) return null;
    if (model.claude === "loading") return { mark: null, name: CONNECTION_TEXTS.checking };
    return p.account === null ? { mark: null, name: CONNECTION_TEXTS.noAccount } : markOf(p.account);
  };
  const servicesLine = (p: ModelProject): string | null =>
    columns.services === null ? null : p.entries === null ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.serviceCount(p.entries.length);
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
  const finish = (sections: Section[]): ListView => {
    const kept = searching ? sections.filter((s) => s.rows.length > 0) : sections;
    const rows = kept.reduce((n, s) => n + s.rows.length, 0);
    return { tiles, columns, notices, sections: kept, empty: rows === 0 && searching ? { label: CONNECTION_TEXTS.noMatch, hint: null } : null };
  };
  /** A list whose source is not known yet says so; one that cannot be read is told by its notice alone. */
  const unknown = (state: Known): ListView => ({
    tiles,
    columns,
    notices,
    sections: [],
    empty: state === "loading" ? { label: CONNECTION_TEXTS.checking, hint: null } : null,
  });

  if (state.pivot === "projects") {
    const rows = shown.map((p) => projectRow(p, accountPart(p), servicesLine(p), state.opened.has(p.id), model.vault));
    return finish([section("projects", CONNECTION_TEXTS.projects, rows, { count: String(rows.length) })]);
  }
  if (state.pivot === "accounts") {
    if (model.claude !== "ready") return unknown(model.claude);
    const none = section(
      "no-account",
      CONNECTION_TEXTS.noAccount,
      shown.filter((p) => p.account === null).map((p) => pick(p, "accounts")),
      listed ? {} : { notice: NO_ACCOUNTS },
    );
    if (!listed) return finish([none]);
    const sections = model.accounts.map((a) => {
      const part = markOf(a);
      return section(
        `account:${a.name}`,
        part.name,
        shown.filter((p) => p.account === a).map((p) => pick(p, "accounts")),
        { mark: part.mark, ...accountFacts(a) },
      );
    });
    return finish(none.rows.length > 0 ? [...sections, none] : sections);
  }
  if (model.vault !== "ready" || model.entries === null) return unknown(model.vault);
  const sections = model.entries.map(({ entry, label }) =>
    section(`entry:${entry}`, label, shown.filter((p) => p.entries?.some((e) => e.entry === entry)).map((p) => pick(p, "services"))),
  );
  const none = section("no-services", CONNECTION_TEXTS.noServices, shown.filter((p) => p.entries?.length === 0).map((p) => pick(p, "services")));
  return finish(none.rows.length > 0 ? [...sections, none] : sections);
}

function projectRow(p: ModelProject, account: AccountPart | null, services: string | null, open: boolean, vault: Known): ProjectRow {
  const toggle: ProjectRow["toggle"] = { label: open ? CONNECTION_TEXTS.less : CONNECTION_TEXTS.more, accessibilityLabel: CONNECTION_TEXTS.moreLabel(p.title) };
  const base = { kind: "project" as const, id: p.id, title: p.title, box: p.box, account, services, open, toggle };
  return { ...base, more: open ? moreView(p, vault) : null };
}

/** What More shows of a project: its box, its account and its services, each with the jump to where it is changed. The map shows the same. */
export function moreView(p: ModelProject, vault: Known): MoreView {
  const account = p.account === null ? null : markOf(p.account);
  const chips = (p.entries ?? []).map((e) => e.label);
  const none =
    vault === "unreadable"
      ? CONNECTION_TEXTS.cantRead
      : p.entries === null
        ? CONNECTION_TEXTS.checking
        : p.entries.length === 0
          ? CONNECTION_TEXTS.none
          : null;
  return {
    box: p.box === null ? null : { label: CONNECTION_TEXTS.box, value: p.box, spoken: p.box.word, jump: JUMPS.boxes },
    account: {
      label: CONNECTION_TEXTS.claude,
      value: account,
      how: p.how,
      // The how after the name reads on in the same sentence: its first letter in lower case.
      spoken: account === null ? p.how : `${account.name}, ${p.how.charAt(0).toLowerCase()}${p.how.slice(1)}`,
      jump: JUMPS.claude,
    },
    // As the screen shows them: the chips, then what it says without them.
    services: { label: CONNECTION_TEXTS.services, chips, none, spoken: [...chips, ...(none === null ? [] : [none])].join(", "), jump: JUMPS.vault },
  };
}
