import { entryLabel } from "../shared/assignment";
import { accountLabel, chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import { assignedServices, type Settings } from "../shared/settings";
import type { PairNotes, TakeoverStatus } from "../shared/switchboard/rpc";
import { PairIndex, type PairRule, type Settings as MessagesSettings } from "../shared/switchboard/settings";
import { boxesView, claudeProjectViews, NO_TAB_STATE, type BoxesAnswer, type Dot, type TabProject } from "./boxes-view";
import { accountMark } from "./claude-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import { phaseView, type Known as Read, type PhaseView } from "./sb-phase";
import { notesIndex, routeState, type ListenerStatus, type RouteServices, type RouteState } from "./sb-routes";

/*
 * What the Connections tab knows about the host, before any list or map is made of it: each
 * project with its box, its Claude account and its Agent Vault entries, the accounts and the
 * entries in use. Worked out without React, from what the client already has: Paseo's project
 * list, the box list the Boxes tab reads, the settings documents of this plugin, and the two reads a
 * route's state needs (the notes on the pair rules, the listener's state). Names only (project titles,
 * box state words, account display names, service and bundle names, route state words), never an
 * address, a port, a token, a path or a credential. A project's box is worded by the Boxes tab's own
 * view model (`boxesView`), how it gets its account by `claudeProjectViews` (the Boxes tab's
 * `claudeProjectView`, with the accounts' cards made once), and a route's state by `routeState`
 * (client/sb-routes.ts), so the tabs never word one fact differently.
 */

/** A settings document as the screen has it: its values, still loading, or not readable (an error, or values that do not match). */
export type Loaded<T> = T | "loading" | "unreadable";

/** How far a document is known: an unknown one never reads as empty. */
export type Known = "ready" | "loading" | "unreadable";

export interface Inputs {
  projects: readonly TabProject[];
  boxes: BoxesAnswer;
  vault: Loaded<Settings>;
  claude: Loaded<ClaudeSettings>;
  /** The messages document, which holds the routes. */
  messages: Loaded<MessagesSettings>;
  /** The notes on the pair rules (`agent-vault.sb.pair-notes`), read beside the box list. */
  notes: Read<PairNotes>;
  /** The listener's state (`agent-vault.sb.listener.status`), read beside the box list; only its state is used. */
  listener: Read<ListenerStatus>;
  /** Where the job is (`agent-vault.sb.takeover.status`), as the part says it; read only through `phaseView`. */
  takeover: Read<TakeoverStatus>;
  now: number;
}

/** A document's state as the screen has it from Paseo's `useSettings`. */
export function loaded<T>(settings: { status: string; values?: T }): Loaded<T> {
  if (settings.status === "loading") return "loading";
  return settings.status === "ready" && settings.values ? settings.values : "unreadable";
}

/** A document's state (`loaded`) as a read the route and sheet views take: reading, failed, or read with its values. */
export function readOf<T>(value: Loaded<T>): Read<T> {
  return value === "loading" ? { state: "reading" } : value === "unreadable" ? { state: "failed" } : { state: "read", value };
}

/** A box's state word with its dot; no dot for a project without a box, or while the list loads. */
export interface BoxPart {
  word: string;
  dot: Dot | null;
}

/** A Claude account of the settings: its name, its display name, and its mark (initial, and colour by `slot`). */
export interface ModelAccount {
  name: string;
  /** The display name: the label, else the name. */
  label: string;
  initial: string;
  /** The account's position in the settings, which picks its mark's colour. */
  slot: number;
  active: boolean;
}

/** An Agent Vault entry: a service name or `bundle:NAME`, with its label as the picker words it. */
export interface ModelEntry {
  entry: string;
  label: string;
}

/** One end of a route: a project of the host, or one Paseo no longer lists, by its ID. */
export interface RouteEnd {
  id: string;
  /** Its title; its ID when Paseo no longer lists it. */
  title: string;
  listed: boolean;
}

/** A route: the agents of one project may message those of another (or of their own, `within`), with its state. */
export interface ModelRoute {
  /** `FROM>TO`, by the projects' IDs. */
  key: string;
  from: RouteEnd;
  to: RouteEnd;
  within: boolean;
  state: RouteState;
}

/** A project's routes: out to other projects and in from them, each by the partner's title, and the one within it. */
export interface ProjectRoutes {
  out: ModelRoute[];
  in: ModelRoute[];
  within: ModelRoute | null;
}

export interface ModelProject {
  id: string;
  title: string;
  /** Null without a box overview on the host. */
  box: BoxPart | null;
  /** The account its new agents get; null when that is none of the list, none is listed, or the settings are not known. */
  account: ModelAccount | null;
  /** How it gets its account (its own, or the active one), why it gets none, or that it is not known. */
  how: string;
  /** Its entries, sorted by label; null while the Agent Vault settings are not known. */
  entries: ModelEntry[] | null;
  /** Its routes; null while the messages document is not known. */
  routes: ProjectRoutes | null;
}

export interface ConnectionsModel {
  /** Every project of the host once, sorted by title. */
  projects: ModelProject[];
  /**
   * The box list: `ready`, `loading`, `none` (the host has no box overview) or `failed` (it could not be
   * read). Only while it is ready or loading do projects have a box part.
   */
  boxes: "ready" | "loading" | "none" | "failed";
  claude: Known;
  vault: Known;
  messages: Known;
  /** The listed accounts, in the settings' order; empty when none is listed or the settings are not known. */
  accounts: ModelAccount[];
  /** The entries any project uses, each once, sorted by label; null while the Agent Vault settings are not known. */
  entries: ModelEntry[] | null;
  /** Every route once, sorted by the titles of its projects; null while the messages document is not known. */
  routes: ModelRoute[] | null;
  /**
   * Where the job is, as the one table says it for this tab (`phaseView` of the messages document and the part's
   * status): whether the routes can be changed here (`settingsWritable`), and while they can't, the one sentence above
   * the list and the map (`connections`); null while the messages document is not known.
   */
  job: Pick<PhaseView, "settingsWritable" | "connections"> | null;
  /** Null while not known. */
  counts: { projects: number; accounts: number | null; services: number | null; routes: number | null };
}

/** Each project's box as the Boxes tab words it: "Checking…" while it loads, null without a box overview. */
function boxParts(projects: readonly TabProject[], answer: BoxesAnswer, now: number): Map<string, BoxPart> {
  if (answer === "loading") return new Map(projects.map((p) => [p.id, { word: CONNECTION_TEXTS.checking, dot: null }]));
  if (answer === "failed" || !answer.available) return new Map();
  const rows = boxesView(projects, answer, now, NO_TAB_STATE).projects;
  return new Map(
    rows.map((r) => [r.projectId ?? r.key, r.state !== null ? { word: r.state.word, dot: r.state.dot } : { word: r.hint ?? CONNECTION_TEXTS.noBox, dot: null }]),
  );
}

const byLabel = (a: ModelEntry, b: ModelEntry) => a.label.localeCompare(b.label);
/** By title, then by ID, so the order is the same however the projects came. */
const byTitle = (a: { title: string; id: string }, b: { title: string; id: string }) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const known = (value: unknown): Known => (value === "loading" ? "loading" : value === "unreadable" ? "unreadable" : "ready");

export function connectionsModel(inputs: Inputs): ConnectionsModel {
  const { projects, boxes, now } = inputs;
  const vault = typeof inputs.vault === "string" ? null : inputs.vault;
  const given = typeof inputs.claude === "string" ? null : inputs.claude;
  const claudeKnown = known(inputs.claude);
  const claude = given !== null && given.accounts.length > 0 ? given : null;
  const accounts: ModelAccount[] = (claude?.accounts ?? []).map((a, slot) => {
    const label = accountLabel(claude!, a.name);
    return { name: a.name, label, initial: accountMark(label, slot).initial, slot, active: claude!.activeAccount === a.name };
  });
  const parts = boxParts(projects, boxes, now);
  const entry = (e: string): ModelEntry => ({ entry: e, label: entryLabel(e) });
  const claudeOf = claudeProjectViews(claude, null, now);
  const accountByName = new Map<string, ModelAccount>();
  for (const a of accounts) if (!accountByName.has(a.name)) accountByName.set(a.name, a);
  /** How a project gets its account, in the Boxes tab's words, or that it is not known. */
  const howOf = (id: string): string => {
    if (claudeKnown === "loading") return CONNECTION_TEXTS.checking;
    if (claudeKnown === "unreadable") return CONNECTION_TEXTS.cantRead;
    const how = claudeOf(id);
    return how === null ? CONNECTION_TEXTS.noAccounts : how.kind === "none" ? how.text : how.how;
  };
  const messages = typeof inputs.messages === "string" ? null : inputs.messages;
  const list: ModelProject[] = projects
    .map((p) => {
      const name = claude === null ? null : chosenAccount(claude, p.id);
      return {
        id: p.id,
        title: p.title,
        box: parts.get(p.id) ?? null,
        account: (name === null ? undefined : accountByName.get(name)) ?? null,
        how: howOf(p.id),
        entries: vault === null ? null : assignedServices(vault, p.id).map(entry).sort(byLabel),
        routes: messages === null ? null : { out: [], in: [], within: null },
      };
    })
    .sort(byTitle);
  const entries = vault === null ? null : [...new Set(list.flatMap((p) => p.entries!.map((e) => e.entry)))].map(entry).sort(byLabel);
  const phase = messages === null ? null : phaseView(messages, inputs.takeover);
  const routes = messages === null || phase === null ? null : routesOf(list, messages, phase.routes, inputs);
  return {
    projects: list,
    boxes: boxes === "loading" || boxes === "failed" ? boxes : boxes.available ? "ready" : "none",
    claude: claudeKnown,
    vault: known(inputs.vault),
    messages: known(inputs.messages),
    accounts,
    entries,
    routes,
    job: phase === null ? null : { settingsWritable: phase.settingsWritable, connections: phase.connections },
    counts: { projects: list.length, accounts: claudeKnown === "ready" ? accounts.length : null, services: entries?.length ?? null, routes: routes?.length ?? null },
  };
}

/**
 * Every route of the messages document once (two rules for one route are one route, which `routeState` says does not
 * work), sorted by the titles of its projects, each also put in its projects' lists (`ProjectRoutes`, which `list`
 * starts empty), there sorted by the partner's title. A rule without a project at one end is no route. One pass over
 * the rules and the projects, and a sort.
 */
function routesOf(list: readonly ModelProject[], messages: MessagesSettings, away: PhaseView["routes"], inputs: Inputs): ModelRoute[] {
  const byId = new Map(list.map((p) => [p.id, p]));
  const first = new Map<string, PairRule>();
  for (const rule of messages.pairs) {
    if (rule.fromProject === "" || rule.toProject === "") continue;
    const key = `${rule.fromProject}>${rule.toProject}`;
    if (!first.has(key)) first.set(key, rule);
  }
  const end = (id: string): RouteEnd => {
    const p = byId.get(id);
    return { id, title: p?.title ?? id, listed: p !== undefined };
  };
  const { vault } = inputs;
  const read = readOf(vault);
  const services: Read<RouteServices> = read.state === "read" ? { state: "read", value: { vault: read.value, nameOf: (id) => end(id).title } } : read;
  const pairs = new PairIndex(messages);
  const notesFor = notesIndex(inputs.notes);
  const routes: ModelRoute[] = [...first].map(([key, rule]) => ({
    key,
    from: end(rule.fromProject),
    to: end(rule.toProject),
    within: rule.fromProject === rule.toProject,
    state: routeState(messages, rule, { away, listener: inputs.listener, notes: notesFor(rule), services }, pairs),
  }));
  routes.sort((a, b) => byTitle(a.from, b.from) || byTitle(a.to, b.to));
  for (const route of routes) {
    const from = byId.get(route.from.id)?.routes;
    const to = byId.get(route.to.id)?.routes;
    if (route.within) {
      if (from) from.within = route;
      continue;
    }
    from?.out.push(route);
    to?.in.push(route);
  }
  for (const p of list) {
    p.routes!.out.sort((a, b) => byTitle(a.to, b.to));
    p.routes!.in.sort((a, b) => byTitle(a.from, b.from));
  }
  return routes;
}

/** What projects are found by: an account by its name, a project by its ID, a service by its entry (a service name or `bundle:NAME`). */
export interface ProjectsKey {
  kind: "account" | "project" | "service";
  key: string;
}

/** The projects a key stands for, in the order they were given: a project itself, an account's projects, a service's projects. */
export type ProjectsOf = (by: ProjectsKey) => readonly ModelProject[];

/**
 * `ProjectsOf` for `projects` (the model's, or those of them a search finds), found through an index made once for each
 * kind of key, at the first question of that kind, in one pass over the projects (and their entries, for the services),
 * never by a walk over the projects per account or service, which costs services times projects on every drawing (at
 * 300 projects with 50 services each about 1.5 s per drawing of the map and 1.8 s of the list by services;
 * CONTRIBUTING.md, "Known classes"). A project that names an entry twice counts once for it. The one way the tab finds
 * them: the map's nodes and the list's sections by account and by service each make their index with it.
 */
export function projectIndex(projects: readonly ModelProject[]): ProjectsOf {
  const keysOf: Record<ProjectsKey["kind"], (p: ModelProject) => Iterable<string>> = {
    account: (p) => (p.account === null ? [] : [p.account.name]),
    project: (p) => [p.id],
    service: (p) => new Set((p.entries ?? []).map((e) => e.entry)),
  };
  const made = new Map<ProjectsKey["kind"], Map<string, ModelProject[]>>();
  const indexOf = (kind: ProjectsKey["kind"]): Map<string, ModelProject[]> => {
    let index = made.get(kind);
    if (index === undefined) {
      index = new Map();
      for (const p of projects) {
        for (const key of keysOf[kind](p)) {
          const found = index.get(key);
          if (found === undefined) index.set(key, [p]);
          else found.push(p);
        }
      }
      made.set(kind, index);
    }
    return index;
  };
  return ({ kind, key }) => indexOf(kind).get(key) ?? [];
}
