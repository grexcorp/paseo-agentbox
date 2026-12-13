import { entryLabel } from "../shared/assignment";
import { accountLabel, chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import { assignedServices, type Settings } from "../shared/settings";
import { BOX_TEXTS } from "./boxes-texts";
import { boxesView, claudeProjectView, NO_TAB_STATE, type BoxesAnswer, type Dot, type TabProject } from "./boxes-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import type { TabId } from "./nav";

/*
 * What the Connections tab shows, worked out without React, so the tests read it as the owner
 * does. The tab is view only: it reads Paseo's project list, the box list the Boxes tab reads and
 * the two settings documents of this plugin, and changes nothing. It shows names only (project
 * titles, box state words, account display names, service and bundle names), never an address, a
 * token, a path or a credential, not even behind More. A project's box is worded by the Boxes
 * tab's own view model (`boxesView`), so the two tabs never word it differently.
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

export interface Inputs {
  projects: readonly TabProject[];
  boxes: BoxesAnswer;
  /** The Agent Vault settings; null while they cannot be read. */
  vault: Settings | null;
  /** The Claude account settings; null reads as no account listed. */
  claude: ClaudeSettings | null;
  now: number;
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

/** A box's state word with its dot; no dot for a project without a box. */
export interface BoxPart {
  word: string;
  dot: Dot | null;
}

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
  /** Null without a box overview on the host. */
  box: BoxPart | null;
  /** Null when the plugin lists no Claude account. */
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

export interface ConnectionsView {
  tiles: Tile[];
  sections: Section[];
  /** One plain sentence instead of the sections: no projects, no hits, or still reading. */
  empty: { label: string; hint: string | null } | null;
}

/** A project with everything the lists need, worked out once. */
interface Project {
  id: string;
  title: string;
  /** The chosen account's name; null without one in the list. */
  account: string | null;
  /** Assigned entries; null while the Agent Vault settings cannot be read. */
  entries: string[] | null;
  box: BoxPart | null;
}

const JUMPS = {
  boxes: { label: CONNECTION_TEXTS.openInBoxes, tab: "boxes" },
  claude: { label: CONNECTION_TEXTS.change, tab: "claude" },
  vault: { label: CONNECTION_TEXTS.change, tab: "vault" },
} as const satisfies Record<string, Jump>;

/** Each project's box as the Boxes tab words it: "Checking…" while it loads, null without a box overview. */
function boxParts(projects: readonly TabProject[], answer: BoxesAnswer, now: number): Map<string, BoxPart | null> {
  if (answer === "loading") return new Map(projects.map((p) => [p.id, { word: CONNECTION_TEXTS.checking, dot: null }]));
  if (answer === "failed" || !answer.available) return new Map(projects.map((p) => [p.id, null]));
  const rows = boxesView(projects, answer, now, NO_TAB_STATE).projects;
  return new Map(
    rows.map((r) => [r.projectId ?? r.key, r.state !== null ? { word: r.state.word, dot: r.state.dot } : { word: r.hint ?? CONNECTION_TEXTS.noBox, dot: null }]),
  );
}

function markOf(claude: ClaudeSettings, name: string): AccountPart {
  const label = accountLabel(claude, name);
  return { mark: { initial: [...label][0]!.toUpperCase(), slot: claude.accounts.findIndex((a) => a.name === name) }, name: label };
}

const byTitle = (a: Project, b: Project) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function connectionsView(inputs: Inputs, state: TabState): ConnectionsView {
  const { vault, now } = inputs;
  const claude = inputs.claude !== null && inputs.claude.accounts.length > 0 ? inputs.claude : null;
  const boxes = boxParts(inputs.projects, inputs.boxes, now);
  const all: Project[] = inputs.projects
    .map((p) => ({
      id: p.id,
      title: p.title,
      account: claude === null ? null : chosenAccount(claude, p.id),
      entries: vault === null ? null : assignedServices(vault, p.id),
      box: boxes.get(p.id) ?? null,
    }))
    .sort(byTitle);
  const entries = vault === null ? null : [...new Set(all.flatMap((p) => p.entries ?? []))].sort((a, b) => entryLabel(a).localeCompare(entryLabel(b)));
  const tile = (pivot: Pivot, n: number | null): Tile => ({
    pivot,
    label: CONNECTION_TEXTS.tiles[pivot],
    count: n,
    value: n === null ? CONNECTION_TEXTS.unknown : String(n),
    chosen: state.pivot === pivot,
  });
  const tiles = [tile("projects", all.length), tile("accounts", claude?.accounts.length ?? 0), tile("services", entries?.length ?? null)];
  if (all.length === 0) return { tiles, sections: [], empty: { label: CONNECTION_TEXTS.noProjects, hint: CONNECTION_TEXTS.noProjectsHint } };

  const needle = state.search.trim().toLowerCase();
  const shown = all.filter((p) => p.title.toLowerCase().includes(needle));
  const searching = needle !== "";
  const accountPart = (p: Project): AccountPart | null =>
    claude === null ? null : p.account === null ? { mark: null, name: CONNECTION_TEXTS.noAccount } : markOf(claude, p.account);
  const servicesLine = (p: Project) => (p.entries === null ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.serviceCount(p.entries.length));
  const pick = (p: Project, by: "accounts" | "services"): PickRow => ({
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
    return { tiles, sections: kept, empty: rows === 0 && searching ? { label: CONNECTION_TEXTS.noMatch, hint: null } : null };
  };

  if (state.pivot === "projects") {
    const rows = shown.map((p) => projectRow(p, accountPart(p), servicesLine(p), state.opened.has(p.id), inputs, claude));
    return finish([section("projects", CONNECTION_TEXTS.projects, rows, { count: String(rows.length) })]);
  }
  if (state.pivot === "accounts") {
    const none = section(
      "no-account",
      CONNECTION_TEXTS.noAccount,
      shown.filter((p) => p.account === null).map((p) => pick(p, "accounts")),
      claude === null ? { notice: { text: CONNECTION_TEXTS.noAccounts, jump: { label: CONNECTION_TEXTS.addAccount, tab: "claude" } } } : {},
    );
    if (claude === null) return finish([none]);
    const sections = claude.accounts.map((a) => {
      const part = markOf(claude, a.name);
      return section(
        `account:${a.name}`,
        part.name,
        shown.filter((p) => p.account === a.name).map((p) => pick(p, "accounts")),
        { mark: part.mark, extra: claude.activeAccount === a.name ? BOX_TEXTS.activeAccount : null, empty: CONNECTION_TEXTS.accountUnused },
      );
    });
    return finish(none.rows.length > 0 ? [...sections, none] : sections);
  }
  if (entries === null) return { tiles, sections: [], empty: { label: CONNECTION_TEXTS.checking, hint: null } };
  const sections = entries.map((entry) =>
    section(`entry:${entry}`, entryLabel(entry), shown.filter((p) => p.entries?.includes(entry)).map((p) => pick(p, "services"))),
  );
  const none = section("no-services", CONNECTION_TEXTS.noServices, shown.filter((p) => p.entries?.length === 0).map((p) => pick(p, "services")));
  return finish(none.rows.length > 0 ? [...sections, none] : sections);
}

function projectRow(p: Project, account: AccountPart | null, services: string, open: boolean, inputs: Inputs, claude: ClaudeSettings | null): ProjectRow {
  const toggle = { label: open ? CONNECTION_TEXTS.less : CONNECTION_TEXTS.more, accessibilityLabel: CONNECTION_TEXTS.moreLabel(p.title) };
  const base = { kind: "project" as const, id: p.id, title: p.title, box: p.box, account, services, open, toggle };
  if (!open) return { ...base, more: null };
  // The Boxes tab's words for how the project gets its account, or that it gets none.
  const how = claudeProjectView(claude, null, p.id, inputs.now);
  return {
    ...base,
    more: {
      box: p.box === null ? null : { label: CONNECTION_TEXTS.box, value: p.box, jump: JUMPS.boxes },
      account: {
        label: CONNECTION_TEXTS.claude,
        value: account?.mark ? account : null,
        how: how === null ? CONNECTION_TEXTS.noAccounts : how.kind === "none" ? how.text : how.how,
        jump: JUMPS.claude,
      },
      services: {
        label: CONNECTION_TEXTS.services,
        chips: (p.entries ?? []).map(entryLabel).sort((a, b) => a.localeCompare(b)),
        none: p.entries === null ? CONNECTION_TEXTS.checking : p.entries.length === 0 ? CONNECTION_TEXTS.none : null,
        jump: JUMPS.vault,
      },
    },
  };
}
