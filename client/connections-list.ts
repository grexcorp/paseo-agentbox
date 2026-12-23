import { BOX_TEXTS } from "./boxes-texts";
import {
  projectIndex,
  type BoxPart,
  type ConnectionsModel,
  type ModelAccount,
  type ModelProject,
  type ModelRoute,
  type RouteEnd,
} from "./connections-model";
import type { Pivot, TabState } from "./connections-state";
import type { KnownState } from "./known";
import type { Mark } from "./claude-view";
import type { Tone } from "./colors";
import { CONNECTION_TEXTS } from "./connections-texts";
import type { TabId } from "./nav";
import { uncheckedBy } from "./sb-routes";
import type { PillWord } from "./ui-texts";

/*
 * The Connections tab as a list, made from the model (`client/connections-model.ts`): four tiles
 * that also choose what the list is sorted by (projects, Claude accounts, services, routes), a search by
 * project title, and the rows, each project opened in place with More. View only: every line that
 * names something to change jumps to the tab where it is changed. Names only, as the model.
 */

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

/** A route's pill: its state word, coloured by its tone. */
export interface RoutePill {
  tone: Tone;
  word: PillWord;
}

/**
 * A line of More about a project's routes: the other project with the route's pill and why it does not work, the
 * route within it, or what a direction says without a route (or while the routes are not known). The label stands on
 * the first line of a direction only.
 */
export interface RouteLine {
  /** `to:ID`, `from:ID`, `within`, or `to` and `from` for a direction without a route. */
  key: string;
  label: string;
  /** The other project; null within the project, and without a route. */
  partner: RouteEnd | null;
  /** What the line says without a partner. */
  text: string | null;
  pill: RoutePill | null;
  /** Why it does not work; null while it works, or when the tab says it once above (`noticesOf`). */
  reason: string | null;
}

/** What More shows of a project; each line with what its value says to a screen reader (`spoken`, see `spokenLine`). */
export interface MoreView {
  /** Null without a box overview on the host. */
  box: { label: string; value: BoxPart; spoken: string; jump: Jump } | null;
  /** Spoken: the account's name, then how it is used ("Studio, the active account"); without one, how it gets none. */
  account: { label: string; value: AccountPart | null; how: string; spoken: string; jump: Jump };
  /** Spoken: the chips, or what it says without them ("No services", shown as `blank`). */
  services: { label: string; chips: string[]; none: string | null; spoken: string; jump: Jump };
  /** Its routes out, its routes in, then the one within it. */
  routes: RouteLine[];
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
  /** How many routes it has, and whether one of them does not work; null exactly when the list has no routes column. */
  routes: { word: string; attention: boolean } | null;
  /**
   * What each of box, services and routes is read as: its word, also where the cell shows `blank` for nothing ("No box
   * yet", "No services", "No routes"); null exactly where the list has no such column.
   */
  said: { box: string | null; services: string | null; routes: string | null };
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

/** A route in the list by routes: its two projects, what it allows or why it does not work, and its pill. */
export interface RouteRow {
  kind: "route";
  /** The route's key, `FROM>TO`. */
  id: string;
  /** Its name, read aloud: "web-shop to research-notes". */
  title: string;
  from: RouteEnd;
  to: RouteEnd;
  within: boolean;
  hint: string;
  pill: RoutePill;
}

export type Row = ProjectRow | PickRow | RouteRow;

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
  /** Folded away by its heading (`TabState.folded`): only the heading shows. */
  collapsed: boolean;
  /** The heading as it is read out, which also folds it: the title and the count. */
  label: string;
}

export interface Tile {
  pivot: Pivot;
  label: string;
  /** Null while it is not known. */
  count: number | null;
  /** Whether the count is known, still loading, or cannot be read: each looks different. */
  state: KnownState;
  value: string;
  chosen: boolean;
  /** Whether one of what it counts needs a look (a route that does not work). */
  attention: boolean;
}

/** The columns of the rows by projects, named in the header line; a column left out is null in the header and in every row. */
export interface Columns {
  box: string | null;
  account: string | null;
  services: string | null;
  routes: string | null;
}

/** What could not be read, in one sentence, with where to look. */
export interface Notice {
  key: "boxes" | "claude" | "vault" | "messages";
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

/** Every jump of the tab, list and map, each naming its tab: to see the box, to change the account or the services or see why their document cannot be read, to add an account, to see the messages. */
export const JUMPS = {
  boxes: { label: CONNECTION_TEXTS.openIn("boxes"), tab: "boxes" },
  claude: { label: CONNECTION_TEXTS.openIn("claude"), tab: "claude" },
  vault: { label: CONNECTION_TEXTS.openIn("vault"), tab: "vault" },
  messages: { label: CONNECTION_TEXTS.openIn("messages"), tab: "messages" },
  addAccount: { label: CONNECTION_TEXTS.addAccount, tab: "claude" },
} as const satisfies Record<string, Jump>;

/** What follows an account's count (that it is the active one), and what it says without projects: in the list's section and the map's card. */
export const accountFacts = (a: ModelAccount): { extra: string | null; empty: string } => ({
  extra: a.active ? BOX_TEXTS.activeAccount : null,
  empty: CONNECTION_TEXTS.accountUnused,
});

/** No Claude account listed: the sentence, with the jump to add one. */
export const NO_ACCOUNTS: { text: string; jump: Jump } = { text: CONNECTION_TEXTS.noAccounts, jump: JUMPS.addAccount };

export const markOf = (a: ModelAccount): AccountPart & { mark: Mark } => ({
  mark: { initial: a.initial, slot: a.slot },
  name: a.label,
});

/** What could not be read, one sentence per source, boxes first; the map shows the settings' sentences in their columns. */
export function noticesOf(model: ConnectionsModel): Notice[] {
  const notices: Notice[] = [];
  if (model.boxes === "failed" || model.boxes === "none")
    notices.push({ key: "boxes", text: BOX_TEXTS.noOverview, hint: BOX_TEXTS.noOverviewHint, jump: JUMPS.boxes });
  if (model.claude === "failed") {
    notices.push({
      key: "claude",
      text: CONNECTION_TEXTS.claudeUnreadable,
      hint: CONNECTION_TEXTS.saysWhy("claude"),
      jump: JUMPS.claude,
    });
  }
  if (model.vault === "failed") {
    notices.push({
      key: "vault",
      text: CONNECTION_TEXTS.vaultUnreadable,
      hint: CONNECTION_TEXTS.saysWhy("vault"),
      jump: JUMPS.vault,
    });
  }
  const messages = messagesNotice(model);
  if (messages !== null) notices.push({ key: "messages", ...messages, jump: JUMPS.messages });
  return notices;
}

/**
 * The one sentence about the routes, said once above them, where a pill alone would say it on every route: the messages
 * document cannot be read; the job is not here, in the one table's words (`phaseView`, said with routes or none,
 * messages on or off: the tab is inactive-safe); messages are off (every route then waits for it; without a route nothing does); or a read of the
 * Messages tab keeps the routes from being checked. A route that only the Agent Vault settings keep from being checked
 * is said by their notice, one sentence per source.
 */
function messagesNotice(model: ConnectionsModel): { text: string; hint: string } | null {
  if (model.messages === "failed")
    return { text: CONNECTION_TEXTS.messagesUnreadable, hint: CONNECTION_TEXTS.saysWhy("messages") };
  if (model.job?.connections) return model.job.connections;
  const states = (model.routes ?? []).map((r) => r.state);
  if (states.some((s) => s.key === "off")) return { text: CONNECTION_TEXTS.messagesOff, hint: CONNECTION_TEXTS.turnOn };
  const unchecked = uncheckedBy(states);
  if (unchecked !== null && unchecked !== "services")
    return { text: CONNECTION_TEXTS.unchecked, hint: CONNECTION_TEXTS.saysWhy("messages") };
  return null;
}

/** Whether a route needs a look: it does not work for a reason of its own. */
const needsLook = (route: ModelRoute) => route.state.tone === "warning";

/** A route's pill, and why it does not work: not where the notice above says it once for every route (a muted pill). */
const pillOf = (route: ModelRoute): { pill: RoutePill; reason: string | null } => ({
  pill: { tone: route.state.tone, word: route.state.word },
  reason: route.state.tone === "muted" ? null : route.state.reason,
});

/** Every route of a project, each once: out, in, and the one within it. */
const routesOfProject = (p: ModelProject): ModelRoute[] =>
  p.routes === null ? [] : [...p.routes.out, ...p.routes.in, ...(p.routes.within === null ? [] : [p.routes.within])];

/** Whether a project has a route that needs a look: the mark in its row and on its map node. */
export const projectNeedsLook = (p: ModelProject): boolean => routesOfProject(p).some(needsLook);

export function connectionsView(model: ConnectionsModel, state: TabState): ListView {
  const { counts } = model;
  const tile = (pivot: Pivot, n: number | null, known: KnownState, attention = false): Tile => ({
    pivot,
    label: CONNECTION_TEXTS.tiles[pivot],
    count: n,
    state: n === null ? known : "read",
    value: n !== null ? String(n) : known === "failed" ? CONNECTION_TEXTS.tileCantRead : CONNECTION_TEXTS.unknown,
    chosen: state.pivot === pivot,
    attention,
  });
  const tiles = [
    tile("projects", counts.projects, "read"),
    tile("accounts", counts.accounts, model.claude),
    tile("services", counts.services, model.vault),
    tile("routes", counts.routes, model.messages, (model.routes ?? []).some(needsLook)),
  ];
  const listed = model.accounts.length > 0;
  const columns: Columns = {
    box: model.boxes === "read" || model.boxes === "reading" ? CONNECTION_TEXTS.box : null,
    account: listed || model.claude === "reading" ? CONNECTION_TEXTS.claude : null,
    services: model.vault === "failed" ? null : CONNECTION_TEXTS.services,
    routes: model.messages === "failed" ? null : CONNECTION_TEXTS.routes,
  };
  const notices = noticesOf(model);
  if (model.projects.length === 0) {
    return {
      tiles,
      columns,
      notices,
      sections: [],
      empty: { label: CONNECTION_TEXTS.noProjects, hint: CONNECTION_TEXTS.noProjectsHint },
    };
  }

  const needle = state.search.trim().toLowerCase();
  const searching = needle !== "";
  const shown = model.projects.filter((p) => p.title.toLowerCase().includes(needle));
  const accountPart = (p: ModelProject): AccountPart | null => {
    if (columns.account === null) return null;
    if (model.claude === "reading") return { mark: null, name: CONNECTION_TEXTS.checking };
    return p.account === null ? { mark: null, name: CONNECTION_TEXTS.noAccount } : markOf(p.account);
  };
  const servicesLine = (p: ModelProject): string | null =>
    columns.services === null
      ? null
      : p.entries === null
        ? CONNECTION_TEXTS.checking
        : CONNECTION_TEXTS.serviceCount(p.entries.length);
  const routesSaid = (p: ModelProject): string | null => {
    if (columns.routes === null) return null;
    if (p.routes === null) return CONNECTION_TEXTS.checking;
    return CONNECTION_TEXTS.routeCount(routesOfProject(p).length);
  };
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
    collapsed: state.folded.has(key),
    ...patch,
    label: CONNECTION_TEXTS.sectionLabel(
      title,
      patch.count ?? CONNECTION_TEXTS.projectCount(rows.length),
      patch.extra ?? null,
    ),
  });
  /** The sections, with those a search leaves empty dropped; one sentence when nothing is left. */
  const finish = (sections: Section[]): ListView => {
    const kept = searching ? sections.filter((s) => s.rows.length > 0) : sections;
    const rows = kept.reduce((n, s) => n + s.rows.length, 0);
    return {
      tiles,
      columns,
      notices,
      sections: kept,
      empty: rows === 0 && searching ? { label: CONNECTION_TEXTS.noMatch, hint: null } : null,
    };
  };
  /** A list whose source is not known yet says so; one that cannot be read is told by its notice alone. */
  const unknown = (state: KnownState): ListView => ({
    tiles,
    columns,
    notices,
    sections: [],
    empty: state === "reading" ? { label: CONNECTION_TEXTS.checking, hint: null } : null,
  });

  if (state.pivot === "projects") {
    const rows = shown.map((p) =>
      projectRow(p, accountPart(p), servicesLine(p), routesSaid(p), state.opened.has(p.id), model),
    );
    return finish([section("projects", CONNECTION_TEXTS.projects, rows, { count: String(rows.length) })]);
  }
  if (state.pivot === "routes") {
    if (model.messages !== "read" || model.routes === null) return unknown(model.messages);
    const found = (end: RouteEnd) => end.title.toLowerCase().includes(needle);
    // Those that need a look first, then those that work, then the rest; each kept in the model's order.
    const rank = (r: ModelRoute) => (r.state.tone === "warning" ? 0 : r.state.tone === "success" ? 1 : 2);
    const rows = model.routes
      .filter((r) => found(r.from) || found(r.to))
      .map((r, i) => ({ r, i }))
      .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
      .map(({ r }) => routeRow(r));
    if (searching && rows.length === 0)
      return { tiles, columns, notices, sections: [], empty: { label: CONNECTION_TEXTS.noRouteMatch, hint: null } };
    return {
      tiles,
      columns,
      notices,
      sections: [
        section("routes", CONNECTION_TEXTS.routes, rows, {
          count: String(rows.length),
          empty: rows.length === 0 ? CONNECTION_TEXTS.noRoutes : null,
        }),
      ],
      empty: null,
    };
  }
  // By account and by service: the projects of each account's and each entry's section come from one index of the
  // projects shown, made once, never from a walk over them per account or entry (`projectIndex`).
  const projectsOf = projectIndex(shown);
  if (state.pivot === "accounts") {
    if (model.claude !== "read") return unknown(model.claude);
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
        projectsOf({ kind: "account", key: a.name }).map((p) => pick(p, "accounts")),
        { mark: part.mark, ...accountFacts(a) },
      );
    });
    return finish(none.rows.length > 0 ? [...sections, none] : sections);
  }
  if (model.vault !== "read" || model.entries === null) return unknown(model.vault);
  const sections = model.entries.map(({ entry, label }) =>
    section(
      `entry:${entry}`,
      label,
      projectsOf({ kind: "service", key: entry }).map((p) => pick(p, "services")),
    ),
  );
  const none = section(
    "no-services",
    CONNECTION_TEXTS.noServices,
    shown.filter((p) => p.entries?.length === 0).map((p) => pick(p, "services")),
  );
  return finish(none.rows.length > 0 ? [...sections, none] : sections);
}

/** A box word, a services or a routes count as its cell shows it: `blank` for nothing, which is still read as its word. */
function shownWord(said: string): string {
  return said === BOX_TEXTS.noBox ||
    said === CONNECTION_TEXTS.serviceCount(0) ||
    said === CONNECTION_TEXTS.routeCount(0)
    ? CONNECTION_TEXTS.blank
    : said;
}

/** A project's box as a cell or More shows it: without a box, `blank` and no dot. */
function shownBox(box: BoxPart): BoxPart {
  return box.dot === null ? { word: shownWord(box.word), dot: null } : box;
}

function projectRow(
  p: ModelProject,
  account: AccountPart | null,
  services: string | null,
  routes: string | null,
  open: boolean,
  model: ConnectionsModel,
): ProjectRow {
  const toggle: ProjectRow["toggle"] = {
    label: open ? CONNECTION_TEXTS.less : CONNECTION_TEXTS.more,
    accessibilityLabel: CONNECTION_TEXTS.moreLabel(p.title),
  };
  const base = {
    kind: "project" as const,
    id: p.id,
    title: p.title,
    box: p.box === null ? null : shownBox(p.box),
    account,
    services: services === null ? null : shownWord(services),
    routes: routes === null ? null : { word: shownWord(routes), attention: projectNeedsLook(p) },
    said: {
      box: p.box?.word ?? null,
      services,
      routes: routes === null ? null : CONNECTION_TEXTS.routesSaid(routes, projectNeedsLook(p)),
    },
    open,
    toggle,
  };
  return { ...base, more: open ? moreView(p, model) : null };
}

/** A route of the list by routes. */
function routeRow(r: ModelRoute): RouteRow {
  const other = r.within ? null : r.to.title;
  const { pill, reason } = pillOf(r);
  return {
    kind: "route",
    id: r.key,
    title: CONNECTION_TEXTS.routeName(r.from.title, other),
    from: r.from,
    to: r.to,
    within: r.within,
    hint: reason ?? CONNECTION_TEXTS.routeAllows(r.from.title, other),
    pill,
  };
}

/**
 * What More shows of a project's routes: each route out, then each in, each by the other project, the label on the
 * first of a direction only; a direction without a route says so; then the route within it. While the messages
 * document is not known, both directions say that instead.
 */
function routeLines(p: ModelProject, messages: KnownState): RouteLine[] {
  const plain = (key: string, label: string, text: string): RouteLine => ({
    key,
    label,
    partner: null,
    text,
    pill: null,
    reason: null,
  });
  if (p.routes === null) {
    const text = messages === "failed" ? CONNECTION_TEXTS.cantRead : CONNECTION_TEXTS.checking;
    return [plain("to", CONNECTION_TEXTS.routesTo, text), plain("from", CONNECTION_TEXTS.routesFrom, text)];
  }
  const direction = (key: "to" | "from", label: string, routes: readonly ModelRoute[]): RouteLine[] =>
    routes.length === 0
      ? [plain(key, label, CONNECTION_TEXTS.noRoute)]
      : routes.map((r, i) => {
          const partner = key === "to" ? r.to : r.from;
          return { key: `${key}:${partner.id}`, label: i === 0 ? label : "", partner, text: null, ...pillOf(r) };
        });
  const within = p.routes.within;
  return [
    ...direction("to", CONNECTION_TEXTS.routesTo, p.routes.out),
    ...direction("from", CONNECTION_TEXTS.routesFrom, p.routes.in),
    ...(within === null
      ? []
      : [
          {
            key: "within",
            label: CONNECTION_TEXTS.within,
            partner: null,
            text: CONNECTION_TEXTS.ownAgents,
            ...pillOf(within),
          },
        ]),
  ];
}

/** What More shows of a project: its box, its account and its services, each with the jump to where it is changed, and its routes. The map shows the same. */
export function moreView(p: ModelProject, model: Pick<ConnectionsModel, "vault" | "messages">): MoreView {
  const { vault } = model;
  const account = p.account === null ? null : markOf(p.account);
  const chips = (p.entries ?? []).map((e) => e.label);
  const none =
    vault === "failed"
      ? CONNECTION_TEXTS.cantRead
      : p.entries === null
        ? CONNECTION_TEXTS.checking
        : p.entries.length === 0
          ? CONNECTION_TEXTS.serviceCount(0)
          : null;
  return {
    box:
      p.box === null
        ? null
        : { label: CONNECTION_TEXTS.box, value: shownBox(p.box), spoken: p.box.word, jump: JUMPS.boxes },
    account: {
      label: CONNECTION_TEXTS.claude,
      value: account,
      how: p.how,
      // The how after the name reads on in the same sentence: its first letter in lower case.
      spoken: account === null ? p.how : `${account.name}, ${p.how.charAt(0).toLowerCase()}${p.how.slice(1)}`,
      jump: JUMPS.claude,
    },
    // As the screen shows them: the chips, then what it says without them.
    services: {
      label: CONNECTION_TEXTS.services,
      chips,
      none: none === null ? null : shownWord(none),
      spoken: [...chips, ...(none === null ? [] : [none])].join(", "),
      jump: JUMPS.vault,
    },
    routes: routeLines(p, model.messages),
  };
}
