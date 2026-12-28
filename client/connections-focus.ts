import {
  projectIndex,
  type ConnectionsModel,
  type ModelAccount,
  type ModelEntry,
  type ModelProject,
  type ModelRoute,
  type ProjectsKey,
  type ProjectsOf,
} from "./connections-model";
import type { Connection } from "./connections-change";
import { CONNECTION_TEXTS, thought } from "./connections-texts";
import type { Tone } from "./colors";
import { bundleOf, entryLabel, isBundleEntry } from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import { count } from "./count";
import type { BoxSign } from "./box-state";
import type { Mark } from "./claude-view";
import type { Known } from "./known";
import { ROUTE_LOOKS } from "./sb-routes";

/*
 * What the Connections page shows (`client/connections-page.tsx`), worked out without React from the model
 * (`client/connections-model.ts`): the list at the left (projects by account, services, accounts, or what a search
 * finds), the thing in the middle with what reaches it and what it reaches, and what needs a look. What needs a look is
 * worked out once (`troubles`): the signs in the list, the button's number and its entries are that one list.
 */

const T = CONNECTION_TEXTS.page;

/** A project, a service or an account, by its ID, entry or name. */
export type Thing = ProjectsKey;
export type ThingKind = Thing["kind"];

/** The lists to choose from, in their order. */
export const KINDS: readonly ThingKind[] = ["project", "service", "account"];

/** The names Agent Vault offers now; null while its list is not known, so nothing is said to be gone. */
type Offered = { services: ReadonlySet<string>; bundles: ReadonlySet<string> } | null;

const offeredBy = (granted: Known<readonly CatalogService[]>): Offered =>
  granted.state !== "read"
    ? null
    : {
        services: new Set(granted.value.map((s) => s.name)),
        bundles: new Set(granted.value.flatMap((s) => s.bundles)),
      };

/** What the page keeps between drawings: the list chosen, the search as typed, and what is in the middle. */
export interface FocusState {
  kind: ThingKind;
  search: string;
  chosen: Thing | null;
}

export const FIRST: FocusState = { kind: "project", search: "", chosen: null };

/**
 * A press puts a thing in the middle. One pressed beside the list (in the picture, or among what needs a look) turns the
 * list to its kind too and ends a search, which may not find it, so its line is there, marked.
 */
export const chose = (state: FocusState, thing: Thing, beside: boolean): FocusState =>
  beside ? { kind: thing.kind, search: "", chosen: thing } : { ...state, chosen: thing };

/** How the page was left: what was chosen, and on a phone whether that was shown in place of the list. */
export interface Left {
  state: FocusState;
  away: boolean;
}

/**
 * How the page was left on each host, kept while the plugin is loaded. Paseo draws the whole page anew when its theme
 * changes, and whoever comes back from another tab goes on where they were.
 */
const left = new Map<string, Left>();

export const asLeft = (hostId: string): Left => left.get(hostId) ?? { state: FIRST, away: false };

/** The search is not kept: it was for finding one thing, and would hide the others the next time. */
export function leave(hostId: string, { state, away }: Left): void {
  left.set(hostId, { state: { ...state, search: "" }, away });
}

/** An account's mark and name. */
export interface AccountName {
  mark: Mark;
  name: string;
}

const markOf = (a: ModelAccount): AccountName => ({ mark: { initial: a.initial, slot: a.slot }, name: a.label });

/** The state of a project's box as the dot on its mark; null without a box, or while its state is not known. */
const signOf = ({ box }: ModelProject): BoxSign | null =>
  box === null || box.dot === null ? null : { dot: box.dot, said: T.boxSaid(box.word) };

/** One line of the list. */
export interface Pick {
  thing: Thing;
  title: string;
  account: AccountName | null;
  /** The state of its box, for a project that has one. */
  box: BoxSign | null;
  /** It is in the middle. */
  chosen: boolean;
  /** It is connected to what is in the middle: a tick. */
  linked: boolean;
  needsLook: boolean;
}

export interface PickSection {
  key: string;
  /** Its heading; null for a list that needs none. */
  title: string | null;
  account: AccountName | null;
  picks: Pick[];
}

/** One thing that needs a look, with its reason; a press leads to its project. */
export interface Trouble {
  key: string;
  project: string;
  title: string;
  reason: string;
  /** The service it is about, which then carries the sign too. */
  entry: string | null;
}

/** One row beside the middle: what it is connected to. */
export interface Link {
  key: string;
  /** What a press puts in the middle; null for what is on no list (a removed project, the project's own agents). */
  thing: Thing | null;
  /** What stands behind the row, for the cross that takes it away. */
  connection: Connection;
  /** It is the project's own agents: a route within it. */
  within: boolean;
  title: string;
  /** The state of its box, for a project that has one. */
  box: BoxSign | null;
  /** Whose colour its curve has, where nothing else in the picture says so: its project's account. */
  about: string | null;
  /** Why it does not work, in a row's few words. */
  reason: string | null;
  needsLook: boolean;
  /** Its curve: a use in the account's colour (its slot; null without an account), a message by its state. */
  line: { use: number | null } | { message: Tone };
}

export interface Group {
  key: "from" | "uses" | "to" | "users";
  title: string;
  links: Link[];
  /** In place of the rows while there is none, or while that is not known. */
  empty: string | null;
  /**
   * What Change opens: the sheet of the project in the middle at its services or its messages, or the choice of the
   * projects connected to what stands there (`projects`); null where it can't be changed from here.
   */
  change: "services" | "messages" | "projects" | null;
}

interface MiddleParts {
  title: string;
  /** Its colour is that of the card's edge: a project's account, or the account itself. */
  account: AccountName | null;
  incoming: Group[];
  outgoing: Group[];
}

/** The thing in the middle: a project with its box and its account, or a service or an account with what it is. */
export type Middle = MiddleParts &
  (
    | {
        thing: Thing & { kind: "project" };
        /** Null where the host has none to show. */
        box: ModelProject["box"];
        /** Its account's name, that it has none, or, while that is not known, what stands there. */
        accountTitle: string;
        /** What a press on that puts in the middle; null without an account. */
        accountThing: Thing | null;
        /** How it gets its account ("The active account"), or why it has none. */
        how: string;
        /** Whether there is an account to choose. */
        choosable: boolean;
      }
    | {
        thing: Thing & { kind: "service" | "account" };
        /** What it is where its kind does not say it all, or that Agent Vault no longer has it (`gone`). */
        about: string | null;
        gone: boolean;
      }
  );

export interface FocusView {
  /** The page's head: how many things need a look (`troubles`), or without any how many projects there are. */
  head: string;
  sections: PickSection[];
  /** With a search: how many it finds. */
  found: string | null;
  /** In the list's place where it holds nothing. */
  empty: { label: string; hint: string | null } | null;
  troubles: Trouble[];
  middle: Middle | null;
}

/** Whether Agent Vault no longer has what an entry names; never said while that is not known. */
function isGone(entry: string, offered: Offered): boolean {
  if (offered === null) return false;
  return isBundleEntry(entry) ? !offered.bundles.has(bundleOf(entry)) : !offered.services.has(entry);
}

/** Whether a route does not work for a reason of its own; one that waits (a muted one) is said by the notice above. */
export const failing = (route: ModelRoute) => route.state.tone === "warning";

/** Why it does not work, in a row's few words; `named` is the project the row names already, where it names one. */
export function reasonOf({ from, to, state }: ModelRoute, named: string | null): string {
  if (state.lacks === undefined) return thought(state.reason ?? ROUTE_LOOKS["not-working"].word);
  const { id, service } = state.lacks;
  return T.lacks(id === named ? null : (id === from.id ? from : to).title, service);
}

/**
 * Everything that needs a look, each once, by the project it is set at, in the projects' order: a box that does not
 * work, a service Agent Vault no longer has, a route that does not work (at the project that sends; at the one that
 * receives where Paseo no longer lists the sender).
 */
function troubles(model: ConnectionsModel, offered: Offered): Trouble[] {
  const routesAt = new Map<string, ModelRoute[]>();
  for (const route of model.routes ?? []) {
    if (!failing(route)) continue;
    const at = route.from.listed ? route.from.id : route.to.id;
    const there = routesAt.get(at);
    if (there === undefined) routesAt.set(at, [route]);
    else there.push(route);
  }
  return model.projects.flatMap((p) => [
    ...(p.box?.dot === "bad"
      ? [{ key: `box ${p.id}`, project: p.id, title: p.title, reason: T.boxFails, entry: null }]
      : []),
    ...(p.entries ?? [])
      .filter((e) => isGone(e.entry, offered))
      .map((e) => ({
        key: `service ${p.id} ${e.entry}`,
        project: p.id,
        title: p.title,
        reason: T.goneFrom(e.label),
        entry: e.entry,
      })),
    ...(routesAt.get(p.id) ?? []).map((r) => ({
      key: `route ${r.key}`,
      project: p.id,
      title: CONNECTION_TEXTS.routeName(r.from.title, r.within ? null : r.to.title),
      reason: reasonOf(r, null),
      entry: null,
    })),
  ]);
}

/** What stands first: what needs a look, the rest in its order. */
const brokenFirst = (links: Link[]) => [...links.filter((l) => l.needsLook), ...links.filter((l) => !l.needsLook)];

function routeLink(route: ModelRoute, end: ModelRoute["to"], projectsOf: ProjectsOf): Link {
  const project = end.listed && !route.within ? projectsOf({ kind: "project", key: end.id })[0] : undefined;
  return {
    key: route.key,
    thing: end.listed && !route.within ? { kind: "project", key: end.id } : null,
    connection: { kind: "message", project: route.from.id, to: route.to.id },
    within: route.within,
    title: route.within ? CONNECTION_TEXTS.within : end.title === "" ? CONNECTION_TEXTS.sheet.emptyId : end.title,
    box: project === undefined ? null : signOf(project),
    about: null,
    reason: failing(route) ? reasonOf(route, route.within ? null : end.id) : null,
    needsLook: failing(route),
    line: { message: route.state.tone },
  };
}

function group(
  key: Group["key"],
  title: string,
  links: Link[] | null,
  state: ConnectionsModel["vault"],
  none: string,
  change: Group["change"],
): Group {
  const unknown = state === "reading" ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.cantRead;
  return {
    key,
    title,
    links: brokenFirst(links ?? []),
    empty: links === null ? unknown : links.length === 0 ? none : null,
    change: links === null ? null : change,
  };
}

function projectMiddle(p: ModelProject, model: ConnectionsModel, projectsOf: ProjectsOf, offered: Offered): Middle {
  const slot = p.account?.slot ?? null;
  const use = (e: ModelEntry): Link => {
    const gone = isGone(e.entry, offered);
    return {
      key: e.entry,
      thing: { kind: "service", key: e.entry },
      connection: { kind: "use", project: p.id, entry: e.entry },
      within: false,
      title: e.label,
      box: null,
      about: null,
      reason: gone ? T.gone : null,
      needsLook: gone,
      line: { use: slot },
    };
  };
  const routes = p.routes;
  const writable = model.job?.settingsWritable === true;
  const out = routes === null ? null : [...routes.out, ...(routes.within === null ? [] : [routes.within])];
  return {
    thing: { kind: "project", key: p.id },
    title: p.title,
    account: p.account === null ? null : markOf(p.account),
    box: p.box,
    accountTitle: accountOf(p, model) ?? T.middle.account,
    accountThing: p.account === null ? null : { kind: "account", key: p.account.name },
    how: thought(p.how),
    choosable: model.accounts.length > 0,
    incoming: [
      group(
        "from",
        T.from,
        routes?.in.map((r) => routeLink(r, r.from, projectsOf)) ?? null,
        model.messages,
        T.noProject,
        writable ? "projects" : null,
      ),
    ],
    outgoing: [
      group("uses", T.uses, p.entries?.map(use) ?? null, model.vault, CONNECTION_TEXTS.noServices, "services"),
      group(
        "to",
        T.to,
        out?.map((r) => routeLink(r, r.to, projectsOf)) ?? null,
        model.messages,
        T.noProject,
        writable ? "messages" : null,
      ),
    ],
  };
}

/** The project's account by its name, or that it has none; null while that is not known. */
const accountOf = (p: ModelProject, model: ConnectionsModel): string | null =>
  p.account?.label ?? (model.claude === "read" ? CONNECTION_TEXTS.noAccount : null);

/** A project that uses the thing in the middle. */
const user = (p: ModelProject, about: string | null, connection: Connection): Link => ({
  key: p.id,
  thing: { kind: "project", key: p.id },
  connection,
  within: false,
  title: p.title,
  box: signOf(p),
  about,
  reason: null,
  needsLook: false,
  line: { use: p.account?.slot ?? null },
});

function serviceMiddle(e: ModelEntry, model: ConnectionsModel, projectsOf: ProjectsOf, gone: boolean): Middle {
  const users = projectsOf({ kind: "service", key: e.entry }).map((p) =>
    user(p, accountOf(p, model), { kind: "use", project: p.id, entry: e.entry }),
  );
  return {
    thing: { kind: "service", key: e.entry },
    title: e.label,
    account: null,
    about: gone ? T.gone : isBundleEntry(e.entry) ? T.bundle : T.service,
    gone,
    incoming: [],
    outgoing: [group("users", T.users, users, model.vault, T.noProject, "projects")],
  };
}

function accountMiddle(a: ModelAccount, model: ConnectionsModel, projectsOf: ProjectsOf): Middle {
  const users = projectsOf({ kind: "account", key: a.name }).map((p) =>
    user(p, null, { kind: "account", project: p.id, account: a.name }),
  );
  return {
    thing: { kind: "account", key: a.name },
    title: a.label,
    account: markOf(a),
    about: a.active ? T.accountActive : null,
    gone: false,
    incoming: [],
    outgoing: [group("users", T.users, users, model.claude, T.noProject, "projects")],
  };
}

const same = (a: Thing, b: Thing) => a.kind === b.kind && a.key === b.key;
const id = (thing: Thing) => `${thing.kind} ${thing.key}`;

/** The projects as the list shows them: by account, those without one last; in one list while the accounts are not known. */
function byAccount(
  model: ConnectionsModel,
  projectsOf: ProjectsOf,
): Array<{ key: string; title: string; account: AccountName | null; projects: readonly ModelProject[] }> {
  const all = { key: "projects", title: T.kinds.project, account: null, projects: model.projects };
  const sections = [
    ...model.accounts.map((a) => ({
      key: `account ${a.name}`,
      title: a.label,
      account: markOf(a),
      projects: projectsOf({ kind: "account", key: a.name }),
    })),
    {
      key: "none",
      title: CONNECTION_TEXTS.noAccount,
      account: null,
      projects: model.projects.filter((p) => p.account === null),
    },
  ];
  return (model.accounts.length === 0 ? [all] : sections).filter((section) => section.projects.length > 0);
}

/**
 * The entries any project uses, and the chosen one also once the last project gave it up: it stays in the middle, where
 * it can be given to a project again. What Agent Vault no longer has goes with its last project, as does everything while
 * its list is not known.
 */
function withChosen(entries: ModelEntry[] | null, chosen: Thing | null, offered: Offered): ModelEntry[] | null {
  if (entries === null || offered === null || chosen?.kind !== "service") return entries;
  if (entries.some((e) => e.entry === chosen.key) || isGone(chosen.key, offered)) return entries;
  const label = entryLabel(chosen.key);
  const before = entries.filter((e) => e.label.localeCompare(label) < 0);
  return [...before, { entry: chosen.key, label }, ...entries.slice(before.length)];
}

/** The view of `model` for what is chosen; `granted` are the services Infisical gave (`listedServices`). */
export function focusView(
  model: ConnectionsModel,
  granted: Known<readonly CatalogService[]>,
  state: FocusState,
): FocusView {
  const offered = offeredBy(granted);
  const projectsOf = projectIndex(model.projects);
  const bad = troubles(model, offered);
  const badProjects = new Set(bad.map((t) => t.project));
  const badEntries = new Set(bad.flatMap((t) => (t.entry === null ? [] : [t.entry])));
  const groups = byAccount(model, projectsOf);
  const entries = withChosen(model.entries, state.chosen, offered);

  const find = (thing: Thing | null): Middle | null => {
    if (thing === null) return null;
    if (thing.kind === "project") {
      const p = projectsOf(thing)[0];
      return p === undefined ? null : projectMiddle(p, model, projectsOf, offered);
    }
    if (thing.kind === "service") {
      const e = entries?.find((one) => one.entry === thing.key);
      return e === undefined ? null : serviceMiddle(e, model, projectsOf, badEntries.has(e.entry));
    }
    const a = model.accounts.find((one) => one.name === thing.key);
    return a === undefined ? null : accountMiddle(a, model, projectsOf);
  };
  // What was in the middle may be gone since: then a project stands there again, the list's first.
  const first = groups[0]?.projects[0];
  const middle = find(state.chosen) ?? (first === undefined ? null : find({ kind: "project", key: first.id }));

  const linked = new Set<string>();
  if (middle !== null) {
    for (const { links } of [...middle.incoming, ...middle.outgoing])
      for (const { thing } of links) if (thing !== null) linked.add(id(thing));
    if (middle.thing.kind === "project") {
      const account = projectsOf(middle.thing)[0]?.account;
      if (account) linked.add(id({ kind: "account", key: account.name }));
    }
  }
  const pick = (
    thing: Thing,
    title: string,
    needsLook: boolean,
    of: { account?: AccountName; box?: BoxSign | null } = {},
  ): Pick => ({
    thing,
    title,
    account: of.account ?? null,
    box: of.box ?? null,
    chosen: middle !== null && same(thing, middle.thing),
    linked: linked.has(id(thing)),
    needsLook,
  });
  const projectPick = (p: ModelProject) =>
    pick({ kind: "project", key: p.id }, p.title, badProjects.has(p.id), { box: signOf(p) });
  const services = (entries ?? []).map((e) =>
    pick({ kind: "service", key: e.entry }, e.label, badEntries.has(e.entry)),
  );
  const accounts = model.accounts.map((a) =>
    pick({ kind: "account", key: a.name }, a.label, false, { account: markOf(a) }),
  );

  const search = state.search.trim().toLowerCase();
  const plain = (picks: Pick[]): PickSection[] =>
    picks.length === 0 ? [] : [{ key: "all", title: null, account: null, picks }];
  const listed: Record<ThingKind, () => PickSection[]> = {
    project: () => groups.map(({ projects, ...section }) => ({ ...section, picks: projects.map(projectPick) })),
    service: () => plain(services),
    account: () => plain(accounts),
  };
  const sections =
    search === ""
      ? listed[state.kind]()
      : [
          { key: "project", picks: model.projects.map(projectPick) },
          { key: "service", picks: services },
          { key: "account", picks: accounts },
        ]
          .map(({ key, picks }) => ({
            key,
            title: T.kinds[key as ThingKind],
            account: null,
            picks: picks.filter((p) => p.title.toLowerCase().includes(search)),
          }))
          .filter((section) => section.picks.length > 0);
  const found = sections.reduce((n, section) => n + section.picks.length, 0);
  return {
    head: bad.length > 0 ? T.needLook(bad.length) : T.projectCount(model.projects.length),
    sections,
    found: search === "" ? null : count(found, "result"),
    empty: found > 0 ? null : search !== "" ? { label: T.noMatch, hint: null } : nothing(model, state.kind),
    troubles: bad,
    middle,
  };
}

/** Why a list is empty: nothing there yet, still read, or not readable. */
function nothing(model: ConnectionsModel, kind: ThingKind): { label: string; hint: string | null } {
  if (kind === "project")
    return { label: thought(CONNECTION_TEXTS.noProjects), hint: thought(CONNECTION_TEXTS.noProjectsHint) };
  const state = kind === "service" ? model.vault : model.claude;
  if (state === "reading") return { label: CONNECTION_TEXTS.checking, hint: null };
  if (state === "failed") return { label: CONNECTION_TEXTS.cantRead, hint: null };
  const none = kind === "service" ? CONNECTION_TEXTS.noServices : CONNECTION_TEXTS.noAccounts;
  return { label: thought(none), hint: null };
}
