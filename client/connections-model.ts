import type { JobRead } from "./sb-job-reads";
import { entryLabel } from "../shared/assignment";
import { accountLabel, type ClaudeSettings } from "../shared/claude-settings";
import { assignedServices, type Settings } from "../shared/settings";
import type { ClaudeStatus } from "../shared/claude-rpc";
import type { PairNotes, JobStatus } from "../shared/switchboard/rpc";
import type { BoxesResult } from "../shared/rpc";
import type { Settings as MessagesSettings } from "../shared/switchboard/settings";
import { boxListState, boxStates, type Dot, type Pending } from "./box-state";
import { claudeProjectViews, type TabProject } from "./boxes-view";
import { accountMark } from "./claude-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import type { Known, KnownState } from "./known";
import { projectHomes } from "./order-view";
import { phaseView, type PhaseView } from "./sb-phase";
import { routes as routesWithStates, type ListenerStatus, type RouteState } from "./sb-routes";

/*
 * What the Connections page knows about the host, before anything is chosen or put in its middle: each
 * project with its box, its Claude account and its Agent Vault entries, the accounts and the
 * entries in use. Worked out without React, from what the client already has: Paseo's project
 * list, the box list the Boxes tab reads, the settings documents of this plugin, and the two reads a
 * route's state needs (the notes on the pair rules, the listener's state). Names only (project titles,
 * box state words, account display names, service and bundle names, route state words), never an
 * address, a port, a token, a path or a credential. A project's box is worded by the box module
 * (`boxStates`, as the Boxes tab's rows), how it gets its account by `claudeProjectViews` (the Boxes tab's
 * `claudeProjectView`, with the accounts' cards made once), and a route's state by the route module
 * (`routes`, client/sb-routes.ts), so the tabs never word one fact differently.
 */

export interface Inputs {
  projects: readonly TabProject[];
  boxes: Known<BoxesResult>;
  /** The actions sent that the box list does not show yet (`useBoxList`): busy here as on the Boxes tab. */
  boxesSent: Pending;
  vault: Known<Settings>;
  claude: Known<ClaudeSettings>;
  /** The accounts' status, of which only the projects' moves are used (`projectHomes`); null until it is read. */
  claudeStatus: ClaudeStatus | null;
  /** The messages document, which holds the routes. */
  messages: Known<MessagesSettings>;
  /** The notes on the pair rules (`agentbox.sb.pair-notes`), read beside the box list. */
  notes: Known<PairNotes>;
  /** The listener's state (`agentbox.sb.listener.status`), read beside the box list; only its state is used. */
  listener: Known<ListenerStatus>;
  /** Where the job is (`agentbox.sb.job.status`), as the part says it; read only through `phaseView`. */
  jobStatus: Known<JobRead>;
  now: number;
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
   * The box list: `read`, `reading`, `none` (the host has no box overview) or `failed` (it could not be
   * read). Only while it is read or being read do projects have a box part.
   */
  boxes: KnownState | "none";
  claude: KnownState;
  vault: KnownState;
  messages: KnownState;
  /** The listed accounts, in the settings' order; empty when none is listed or the settings are not known. */
  accounts: ModelAccount[];
  /** The entries any project uses, each once, sorted by label; null while the Agent Vault settings are not known. */
  entries: ModelEntry[] | null;
  /** Every route once, sorted by the titles of its projects; null while the messages document is not known. */
  routes: ModelRoute[] | null;
  /**
   * Where the job is, as the one table says it for this page (`phaseView` of the messages document and the part's
   * status): whether the routes can be changed here (`settingsWritable`), and while they can't, the one sentence above
   * the picture (`connections`); null while the messages document is not known.
   */
  job: Pick<PhaseView, "settingsWritable" | "connections"> | null;
  /** Whether a route waits for the part, which applies a change of the messages document a moment later. */
  applying: boolean;
  /** Null while not known. */
  counts: { projects: number; accounts: number | null; services: number | null; routes: number | null };
}

/** Each project's box as the box module says it: "Checking…" while the list is read, none while it is not readable. */
function boxParts(projects: readonly TabProject[], answer: Known<BoxesResult>, pending: Pending): Map<string, BoxPart> {
  const states = boxStates(projects, answer, pending);
  if (states.state === "reading")
    return new Map(projects.map((p) => [p.id, { word: CONNECTION_TEXTS.checking, dot: null }]));
  if (states.state === "failed") return new Map();
  return new Map(
    states.value.projects.map((one, index) => [projects[index]!.id, one.line ?? { word: one.hint, dot: null }]),
  );
}

const byLabel = (a: ModelEntry, b: ModelEntry) => a.label.localeCompare(b.label);
/** By title, then by ID, so the order is the same however the projects came. */
const byTitle = (a: { title: string; id: string }, b: { title: string; id: string }) =>
  a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A document's value once it is read; null while it is still being read or can't be read. */
const valueOf = <T>(known: Known<T>): T | null => (known.state === "read" ? known.value : null);

export function connectionsModel(inputs: Inputs): ConnectionsModel {
  const { projects, boxes, now } = inputs;
  const vault = valueOf(inputs.vault);
  const given = valueOf(inputs.claude);
  const claudeKnown = inputs.claude.state;
  const claude = given !== null && given.accounts.length > 0 ? given : null;
  const accounts: ModelAccount[] = (claude?.accounts ?? []).map((a, slot) => {
    const label = accountLabel(claude!, a.name);
    return {
      name: a.name,
      label,
      initial: accountMark(label, slot).initial,
      slot,
      active: claude!.activeAccount === a.name,
    };
  });
  const parts = boxParts(projects, boxes, inputs.boxesSent);
  const entry = (e: string): ModelEntry => ({ entry: e, label: entryLabel(e) });
  const claudeOf = claudeProjectViews(claude, inputs.claudeStatus, now);
  const homeOf = claude === null ? null : projectHomes(claude, inputs.claudeStatus);
  const accountByName = new Map<string, ModelAccount>();
  for (const a of accounts) if (!accountByName.has(a.name)) accountByName.set(a.name, a);
  /** How a project gets its account, in the Boxes tab's words, or that it is not known. */
  const howOf = (id: string): string => {
    if (claudeKnown === "reading") return CONNECTION_TEXTS.checking;
    if (claudeKnown === "failed") return CONNECTION_TEXTS.cantRead;
    const how = claudeOf(id);
    return how === null ? CONNECTION_TEXTS.noAccounts : how.kind === "none" ? how.text : how.how;
  };
  const messages = valueOf(inputs.messages);
  const list: ModelProject[] = projects
    .map((p) => {
      const name = homeOf === null ? null : homeOf(p.id).account;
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
  const entries =
    vault === null ? null : [...new Set(list.flatMap((p) => p.entries!.map((e) => e.entry)))].map(entry).sort(byLabel);
  const phase = messages === null ? null : phaseView(messages, inputs.jobStatus);
  const routes = messages === null ? null : routesOf(list, messages, inputs);
  return {
    projects: list,
    boxes: boxListState(boxes),
    claude: claudeKnown,
    vault: inputs.vault.state,
    messages: inputs.messages.state,
    accounts,
    entries,
    routes,
    job: phase === null ? null : { settingsWritable: phase.settingsWritable, connections: phase.connections },
    // The listener was read, so what the route still waits for is not that read.
    applying:
      inputs.listener.state === "read" &&
      (routes ?? []).some(({ state }) => state.key === "checking" && state.unread === "listener"),
    counts: {
      projects: list.length,
      accounts: claudeKnown === "read" ? accounts.length : null,
      services: entries?.length ?? null,
      routes: routes?.length ?? null,
    },
  };
}

/**
 * Every route of the messages document once, as the route module gives it (two rules for one route are one route,
 * which does not work), sorted by the titles of its projects. A rule without a project at one end is no route. One pass
 * over the rules and the projects, and a sort. What the page and a project's sheet both show routes by.
 */
export function modelRoutes(
  projects: readonly { id: string; title: string }[],
  messages: MessagesSettings,
  { jobStatus, listener, notes, vault }: Pick<Inputs, "jobStatus" | "listener" | "notes" | "vault">,
): ModelRoute[] {
  const titles = new Map(projects.map((p) => [p.id, p.title]));
  const nameOf = (id: string) => titles.get(id) ?? id;
  const end = (id: string): RouteEnd => ({ id, title: nameOf(id), listed: titles.has(id) });
  return routesWithStates({ messages, jobStatus, listener, notes, vault, nameOf })
    .map(({ key, rule, state }) => ({
      key,
      from: end(rule.fromProject),
      to: end(rule.toProject),
      within: rule.fromProject === rule.toProject,
      state,
    }))
    .sort((a, b) => byTitle(a.from, b.from) || byTitle(a.to, b.to));
}

/**
 * The routes (`modelRoutes`), each also put in its projects' lists (`ProjectRoutes`, which `list` starts empty), there
 * sorted by the partner's title.
 */
function routesOf(list: readonly ModelProject[], messages: MessagesSettings, inputs: Inputs): ModelRoute[] {
  const byId = new Map(list.map((p) => [p.id, p]));
  const routes = modelRoutes(list, messages, inputs);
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
 * 300 projects with 50 services each more than a second; docs/classes/more-than-linear-work.md). A project that names
 * an entry twice counts once for it. The one way the page finds them (`focusView`).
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
