import type { JobRead } from "./sb-job-reads";
import type { z } from "zod";
import { canAddProject, type Changed } from "../shared/settings";
import type { CatalogService } from "../shared/rpc";
import type { agentSchedulesRpc, Instructions, Lists, JobStatus } from "../shared/switchboard/rpc";
import {
  AGENT_SCHEDULE_BOUNDS,
  AGENT_SCHEDULE_DEFAULTS,
  agentScheduleRules,
  approvalKey,
  approvedComplete,
  canAddRoute,
  MAX_APPROVED,
  PairIndex,
  projectsWithSettings,
  ROUTE_WRITE_TEXTS,
  sameProjectAllowed,
  type AgentScheduleRules,
  type ApprovedProviderMode,
  type PairRule,
  type RouteAgent,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import type { Settings as VaultSettings } from "../shared/settings";
import type { TabProject } from "./boxes-view";
import type { Tone } from "./colors";
import type { ModelRoute } from "./connections-model";
import { CONNECTION_TEXTS, sentence, thought } from "./connections-texts";
import { lockedText, PHASE_TEXTS, phaseView } from "./sb-phase";
import type { Known } from "./known";
import type { RowLine } from "./list";
import { names } from "./bundle-picker-view";
import { addSingleService, type AddServiceProblem } from "../shared/assignment";
import { firstBy } from "../shared/first-by";
import { goneProjects } from "./removed-projects";
import { lacksService, ROUTE_TEXTS } from "./sb-routes";
import { modelRef, paseoTime, splitModelRef } from "../shared/paseo-values";
import { dayClock } from "./clock";
import { asWritten, type PillWord } from "./ui-texts";

/*
 * What a project's sheet shows and allows of its messages (client/project-messages.tsx), worked out without React, for
 * its two rows and what each says while closed. May message: the projects it may message and the project itself, each
 * with a switch (`Tick`), its route's pill or why it doesn't work, and a set route's agent; what its agents are told;
 * and, while the project lacks the messages service, one sentence with Add the Service. Schedules set by agents: their
 * switch, the approvals, the limits and its agent schedules, and why the daemon takes none now. A project Paseo no longer lists shows only what is left of it, with Remove Its Settings. Nothing is offered
 * while the job is not here, with the one table's sentence (`phaseView`, the one source of where the job is). Names and fixed
 * words only: never an address, a port, a token or a value of the instructions.
 */

const T = CONNECTION_TEXTS.sheet;

/** Paseo's schedule list as `agentSchedulesRpc` answers it. */
export type AgentSchedulesAnswer = z.output<typeof agentSchedulesRpc.output>;

export interface SheetInputs {
  projectId: string;
  /** Every project Paseo lists for this host. */
  projects: readonly TabProject[];
  /** The messages document, ready. */
  messages: MessagesSettings;
  /** The Agent Vault settings, for whether the project has the messages service. */
  vault: Known<VaultSettings>;
  /** Every route with its state, as the tab's model has them. */
  routes: readonly ModelRoute[];
  /** Where the job is, as the part says it (MT6); read only through `phaseView`. */
  jobStatus: Known<JobRead>;
  lists: Known<Lists>;
  /** Paseo's lists as what is gone needs them (`latest`): none after a read that failed. */
  listsLatest: Known<Lists>;
  schedules: Known<AgentSchedulesAnswer>;
  /**
   * Paseo's lists and the agent schedules as Remove Its Settings needs them: read, and not being read again or failed
   * since (an answer cached from before, still shown while it is read again, is no answer for it).
   */
  settled: { lists: Known<Lists>; schedules: Known<AgentSchedulesAnswer> };
  instructions: Known<Instructions>;
  /** Agent Vault's catalog with each service's hosts, for Add the Service's write as its preview tries it. */
  catalog: Known<readonly CatalogService[]>;
}

export interface Option {
  value: string;
  label: string;
}

/** A project the sheet's project may message: ticked while the route is set, with its pill. */
export interface Tick {
  id: string;
  title: string;
  on: boolean;
  /** The route's pill while it is set; null while it is not, or works (the pill's slot stays). */
  pill: { tone: Tone; word: PillWord } | null;
  /** Why the route does not work, or why the project is offered only to untick; null otherwise. */
  hint: string | null;
  disabled: boolean;
  /** What unticking takes that ticking it again would not set: it asks first (`tickPress`). Empty while nothing is. */
  lost: Lost[];
}

/** One thing that goes with a route, as the question before it names it. */
export interface Lost {
  label: string;
  value: string;
}

/** What a press on a tick does: asks first, removes the route at once, or sets it with the agent a new route starts. */
export type TickPress = { act: "ask"; lost: Lost[] } | { act: "remove" } | { act: "set"; agent: RouteAgent } | null;

export function tickPress(tick: Pick<Tick, "on" | "lost">, newAgent: RouteAgent | null): TickPress {
  if (tick.on) return tick.lost.length > 0 ? { act: "ask", lost: tick.lost } : { act: "remove" };
  return newAgent === null ? null : { act: "set", agent: newAgent };
}

/** The question before a route goes with settings of its own: to which project it leads, its words, and what goes. */
export interface Question {
  to: string;
  title: string;
  text: string;
  lost: Lost[];
}

/**
 * The question about the route from the sheet's project to `asked` (the project itself: the route within it); null when
 * nothing is asked, or the route is set no more. It stays where what goes with the route is worked out anew and is
 * nothing: a question that closes by itself takes the press from whoever is reading it.
 */
export function askedAbout(
  view: Pick<SheetView, "ticks" | "within">,
  projectId: string,
  asked: string | null,
): Question | null {
  if (asked === null) return null;
  const within = asked === projectId;
  const route = within ? view.within : view.ticks.find((tick) => tick.id === asked);
  if (route === undefined || !route.on) return null;
  const { lost } = route;
  const alone = lost.length === 0;
  return "title" in route
    ? { to: asked, title: T.askTitle(route.title), text: alone ? T.askTextAlone : T.askText, lost }
    : { to: asked, title: T.askWithin, text: alone ? T.askWithinTextAlone : T.askWithinText, lost };
}

/** What the row of a route that is set opens: its agent and archive when done, editable while the route has one rule. */
export interface RouteDetail {
  to: string;
  title: string;
  agent: RouteAgent;
  archive: boolean;
  providers: Option[];
  models: Option[];
  modes: Option[];
  /** Why it can't be changed here (two rules); null while it can. */
  locked: string | null;
}

export interface ScheduleLine {
  id: string;
  name: string;
  hint: string;
}

export interface SheetView {
  title: string;
  /** One sentence above everything, with a jump: the job is not here (the phase's sentence), or messages are off. */
  notice: { text: string; jump: "messages" } | null;
  /** Whether anything can be changed (the job is here). */
  editable: boolean;
  /**
   * Why the daemon takes no schedule of the project's agents now, whatever its rules say: the project has no root path,
   * or the job isn't done, or where it is isn't known (the phase's sentence, with a jump). What the closed row says of
   * it, and the sentence in the opened one; null while neither holds.
   */
  schedulesHeld: { says: RowLine; text: string; jump: "messages" | null } | null;
  /**
   * A project Paseo no longer lists: what is left of it (`summary`) and only Remove Its Settings, waiting while it has
   * agent schedules or they are unread.
   */
  removed: { text: string; summary: string; waits: string | null } | null;
  /**
   * The project lacks the messages service: the sentence above Add the Service, and why the service can't be added
   * now (the catalog read or can't be read, or the write, tried on the document as read, refuses it), else null; null
   * while it has it or that is not known.
   */
  lacking: { text: string; problem: string | null } | null;
  ticks: Tick[];
  /** Messages within the project, as one more of the routes' rows: its pill and why its route does not work. */
  own: Tick;
  /**
   * Why each route that is set never lets a message through, by the project it goes to, whatever else is on: the
   * settings allow it no message (`pairRule`), or no agent can be started there. Its row has Remove and no switch, which
   * would show a route the daemon refuses as on.
   */
  refused: ReadonlyMap<string, string>;
  /** Why no route can be added now; null while one can. */
  addProblem: string | null;
  /** The agent a new route starts: `defaultAgent` of the first provider Paseo offers with a model and a mode; null while unknown or none does. */
  newAgent: RouteAgent | null;
  schedulesOn: boolean;
  schedulesHint: string;
  /** Why the project's rules for schedules set by agents can't be kept now (the record of projects is full); null while they can. */
  rulesProblem: string | null;
  routes: RouteDetail[];
  /**
   * Messages within the project; `problem` says why it can't be switched on now (it can always be switched off). What
   * goes with its route is asked about first, as a tick's (`lost`).
   */
  within: { on: boolean; hint: string; problem: string | null; lost: Lost[] };
  rules: AgentScheduleRules;
  approved: Array<{ key: string; label: string; entry: ApprovedProviderMode }>;
  /** Why no provider and mode can be approved now (the cap, the project record, Paseo's providers); null while one can. */
  approveProblem: string | null;
  agentSchedules: { lines: ScheduleLine[]; note: string | null };
  told: { hint: string; text: string | null };
}

type Provider = Lists["providers"][number];

/** Options with the set of their values, so whether a value is offered is one lookup. */
interface Offered {
  options: Option[];
  values: ReadonlySet<string>;
}

const offered = (options: Option[]): Offered => ({ options, values: new Set(options.map((o) => o.value)) });

/** The options, with `value` as its own option when they do not offer it (and it is not empty). */
const keep = (from: Offered, value: string): Option[] =>
  value === "" || from.values.has(value) ? from.options : [...from.options, { value, label: value }];

/** A provider of Paseo's lists with its models and modes by ID and its options, the first where an ID comes twice, as `find` gives it. */
interface ProviderEntry {
  provider: Provider;
  models: ReadonlyMap<string, Provider["models"][number]>;
  modes: ReadonlyMap<string, Provider["modes"][number]>;
  modelOptions: Offered;
  modeOptions: Offered;
}

/** Paseo's providers as the sheet looks them up: their options, and each provider by its ID (null when not offered). */
interface ProviderIndex {
  options: Offered;
  get: (provider: string) => ProviderEntry | null;
}

/**
 * Paseo's providers indexed once per view: each looked up by its ID, with its models and modes by ID and its options
 * made once when first asked for, so the routes and the approvals look up, never walk, Paseo's lists, which have no cap.
 */
function providerIndex(lists: Lists | null): ProviderIndex {
  const providers = lists?.providers ?? [];
  const byId = firstBy(providers, (p) => p.provider);
  const entries = new Map<string, ProviderEntry>();
  return {
    options: offered(providers.map((p) => ({ value: p.provider, label: p.label }))),
    get: (id) => {
      const done = entries.get(id);
      if (done !== undefined) return done;
      const provider = byId.get(id);
      if (provider === undefined) return null;
      const entry: ProviderEntry = {
        provider,
        models: firstBy(provider.models, (m) => m.id),
        modes: firstBy(provider.modes, (m) => m.id),
        modelOptions: offered(
          provider.models.map((m) => ({ value: m.id, label: m.isDefault ? `${m.label} (default)` : m.label })),
        ),
        modeOptions: offered(provider.modes.map((m) => ({ value: m.id, label: m.label }))),
      };
      entries.set(id, entry);
      return entry;
    },
  };
}

function optionsOf(
  index: ProviderIndex,
  agent: RouteAgent,
): { providers: Option[]; models: Option[]; modes: Option[] } {
  const provider = index.get(agent.provider);
  const none = offered([]);
  return {
    providers: keep(index.options, agent.provider),
    models: keep(provider?.modelOptions ?? none, agent.model),
    modes: keep(provider?.modeOptions ?? none, agent.mode),
  };
}

/** The provider's options, its models' and its modes', from Paseo's lists; a value not offered stays as its own option. */
export function agentOptions(
  lists: Lists | null,
  agent: RouteAgent,
): { providers: Option[]; models: Option[]; modes: Option[] } {
  return optionsOf(providerIndex(lists), agent);
}

/** The agent a provider starts by default: its default model (else its first), plan mode where it has it (else its first). */
export function defaultAgent(lists: Lists, provider: string): RouteAgent | null {
  const p = lists.providers.find((x) => x.provider === provider);
  return p ? agentOf(p) : null;
}

function agentOf(p: Provider): RouteAgent | null {
  const model = p.models.find((m) => m.isDefault) ?? p.models[0];
  const mode = p.modes.find((m) => m.id === "plan") ?? p.modes[0];
  return model && mode ? { provider: p.provider, model: model.id, mode: mode.id } : null;
}

/**
 * The agent a new route starts: `defaultAgent` of the first provider Paseo offers with one. Each ID is tried once, at
 * its first provider, the one `defaultAgent` finds for it.
 */
function firstAgent(lists: Lists): RouteAgent | null {
  const tried = new Set<string>();
  for (const p of lists.providers) {
    if (tried.has(p.provider)) continue;
    tried.add(p.provider);
    const agent = agentOf(p);
    if (agent !== null) return agent;
  }
  return null;
}

/**
 * The project IDs the messages document holds settings for (a route from or to it, its switch within it, its rules for
 * agent schedules) that Paseo no longer has (`goneProjects`). The empty ID a document may hold is one too, as
 * Switchboard listed it, so its settings can be removed.
 */
export function removedProjects(
  messages: MessagesSettings,
  lists: Known<Lists>,
  projects: readonly TabProject[],
): string[] {
  return goneProjects(projectsWithSettings(messages), lists, projects);
}

/**
 * Why Remove Its Settings waits: Paseo's project list is not read or still lists the project, or its agent schedules
 * are still listed or that list is not read; null when it need not (Switchboard's Remove of a removed project).
 */
export function removeWaits(
  projectId: string,
  lists: Known<Lists>,
  schedules: Known<AgentSchedulesAnswer>,
): string | null {
  // Called with the settled reads (`SheetInputs.settled`), never with an answer shown while it is read again.
  if (lists.state !== "read") return T.removeWaitsProjects;
  if (lists.value.projects.some((p) => p.projectId === projectId)) return T.removeWaitsListed;
  if (schedules.state !== "read" || !schedules.value.usable || !schedules.value.listed) return T.removeWaitsUnread;
  return schedules.value.schedules.some((row) => row.projectId === projectId) ? T.removeWaitsRows : null;
}

/** A limit typed into its field: the number, or why it can't be kept (out of its range or not a whole number). */
export function limitValue(
  field: keyof typeof AGENT_SCHEDULE_BOUNDS,
  text: string,
): { value: number } | { problem: string } {
  const { min, max } = AGENT_SCHEDULE_BOUNDS[field];
  const value = Number(text.trim());
  return /^\d+$/.test(text.trim()) && value >= min && value <= max ? { value } : { problem: T.bounds(min, max) };
}

/**
 * An approval in words: the provider's label and the model, then the mode's label, from Paseo's lists where it offers
 * them. The model is the whole rest after the provider (`splitModelRef`), so two approvals of models with slashes in
 * their IDs read apart; a model the lists do not hold shows its full ID.
 */
function approvedLabel(entry: ApprovedProviderMode, index: ProviderIndex): string {
  const { provider, model } = splitModelRef(entry.provider) ?? { provider: entry.provider, model: "" };
  const p = index.get(provider);
  const modelLabel = p?.models.get(model)?.label ?? model;
  const modeLabel = p?.modes.get(entry.mode)?.label ?? entry.mode;
  // A rule may be left without one of them.
  return [p?.provider.label ?? provider, modelLabel, modeLabel].filter((word) => word !== "").join(" · ");
}

/** A schedule's next run in the reader's zone, or none when Paseo gives none or one that cannot be read (`paseoTime`). */
function nextRunWords(nextRunAt: string | null): string | null {
  const at = paseoTime(nextRunAt);
  return at === null ? null : T.nextRun(dayClock(at));
}

/**
 * A schedule's end in the reader's zone, like its next run beside it, or none when it cannot be read. `expiresAt` is
 * an instant in UTC from the schedule's signed mark, so its first ten characters are the day in UTC, not the reader's.
 */
function endsWords(expiresAt: string): string | null {
  const at = Date.parse(expiresAt);
  return Number.isNaN(at) ? null : T.ends(dayClock(at));
}

function scheduleLines(
  projectId: string,
  schedules: Known<AgentSchedulesAnswer>,
): { lines: ScheduleLine[]; note: string | null } {
  if (schedules.state === "reading") return { lines: [], note: T.schedulesReading };
  if (schedules.state === "failed") return { lines: [], note: T.schedulesUnread };
  if (!schedules.value.usable) return { lines: [], note: T.schedulesUnusable };
  if (!schedules.value.listed) return { lines: [], note: T.schedulesUnread };
  const lines = schedules.value.schedules
    .filter((row) => row.projectId === projectId)
    .map((row) => ({
      id: row.id,
      name: row.name ?? row.id,
      hint: [row.status === "paused" ? T.paused : nextRunWords(row.nextRunAt), endsWords(row.expiresAt)]
        .filter((part) => part !== null)
        .join(" · "),
    }));
  return { lines, note: lines.length === 0 ? T.noSchedules : null };
}

/**
 * Add the Service's change with its refusal in the sheet's words (`addRefused`): the one wording of its preview and of
 * its toast, which name no control the sheet does not have.
 */
export function addServiceWorded(
  change: (doc: VaultSettings) => Changed<VaultSettings, AddServiceProblem>,
): (doc: VaultSettings) => Changed<VaultSettings> {
  return (doc) => {
    const changed = change(doc);
    return { values: changed.values, problem: changed.problem === null ? null : T.addRefused(changed.problem) };
  };
}

/** What the rules and Paseo's lists say of a route between any two projects, the same for the sheet and the page's change of it. */
export interface RouteTerms {
  /** Every rule of the route, in the document's order. */
  rulesOf(from: string, to: string): readonly PairRule[];
  /** What goes with the route's rules, in their order (`Tick.lost`). */
  lostOf(from: string, to: string): Lost[];
  /**
   * Why the set route never lets a message through, whatever else is on, given the root path of the project it goes to
   * (undefined where Paseo no longer lists it); null while the settings allow it.
   */
  refusedBy(from: string, to: string, root: string | undefined): string | null;
  /** Why no route can be added now; null while one can. */
  addProblem: string | null;
  /** Why Paseo's providers offer no agent to start now; null while they offer one. */
  providersProblem: string | null;
  /** The agent a new route starts; null while unknown or none is offered. */
  newAgent: RouteAgent | null;
  index: ProviderIndex;
}

export function routeTerms(messages: MessagesSettings, lists: Known<Lists>): RouteTerms {
  const read = lists.state === "read" ? lists.value : null;
  const index = providerIndex(read);
  const newAgent = read === null ? null : firstAgent(read);
  const pairs = new PairIndex(messages);
  const providersProblem =
    lists.state === "reading"
      ? T.listsReading
      : lists.state === "failed"
        ? T.listsUnread
        : newAgent === null
          ? T.noProvider
          : null;
  return {
    rulesOf: (from, to) => pairs.rulesOf(from, to),
    lostOf: (from, to) =>
      pairs.rulesOf(from, to).flatMap((rule, _, all) => lostWith(rule, all.length > 1, newAgent, index)),
    refusedBy: (from, to, root) =>
      root === undefined
        ? T.notListed
        : root === ""
          ? T.noRootPath
          : pairs.pairRule(from, to) !== null
            ? null
            : pairs.rulesOf(from, to).length > 1
              ? T.twoRules
              : ROUTE_TEXTS.incomplete,
    addProblem: canAddRoute(messages) ? providersProblem : T.full,
    providersProblem,
    newAgent,
    index,
  };
}

export function sheetView(inputs: SheetInputs): SheetView {
  const { projectId: id, messages, projects } = inputs;
  const phase = phaseView(messages, inputs.jobStatus);
  const editable = phase.settingsWritable;
  const project = projects.find((p) => p.id === id);
  const title = project?.title ?? idLabel(id);
  const lists = inputs.lists.state === "read" ? inputs.lists.value : null;
  const terms = routeTerms(messages, inputs.lists);
  const { index, newAgent, addProblem, providersProblem } = terms;
  const notice = !editable
    ? { text: lockedText(phase), jump: "messages" as const }
    : !phase.messagesOn
      ? { text: PHASE_TEXTS.messagesOff, jump: "messages" as const }
      : null;

  const limits = Object.hasOwn(messages.agentSchedules, id) ? messages.agentSchedules[id]! : AGENT_SCHEDULE_DEFAULTS;
  const schedulesOn = agentScheduleRules(messages, id) !== null;
  const agentSchedules = scheduleLines(id, inputs.schedules);
  // While the job isn't done, the word of the Scheduled runs tile, which asks for a look where the job fails.
  const runs = phase.tiles?.runs ?? null;
  const schedulesHeld: SheetView["schedulesHeld"] =
    (project?.rootPath ?? "") === ""
      ? { says: { look: T.schedulesSay.noRootPath }, text: T.noRootPathHere, jump: null }
      : phase.note !== null && runs !== null
        ? {
            says: runs.tone === "danger" ? { look: runs.pill } : { text: runs.pill },
            text: phase.note,
            jump: "messages",
          }
        : null;
  const told =
    inputs.instructions.state === "reading"
      ? { hint: T.toldReading, text: null }
      : inputs.instructions.state === "failed"
        ? { hint: T.toldUnread, text: null }
        : inputs.instructions.value.told === "none"
          ? { hint: T.toldNone[inputs.instructions.value.why], text: null }
          : { hint: T.toldHint, text: withoutAddresses(inputs.instructions.value.text) };

  const service = messages.messagesService;
  const catalog = inputs.catalog;
  // Why the service can't be added: the write itself, tried on the document as read, so the button says before it is
  // pressed every refusal the write would give.
  const lacking =
    service !== null &&
    project !== undefined &&
    inputs.vault.state === "read" &&
    lacksService(inputs.vault.value, id, service)
      ? {
          text: T.lacking(title, service),
          problem:
            catalog.state === "reading"
              ? T.catalogReading
              : catalog.state === "failed"
                ? T.catalogUnread
                : addServiceWorded((doc) => addSingleService(doc, id, service, catalog.value))(inputs.vault.value)
                    .problem,
        }
      : null;
  // The project's rules for schedules set by agents are kept in a record by project, which has a cap.
  const rulesProblem = !canAddProject(messages.agentSchedules, id) ? sentence(ROUTE_WRITE_TEXTS.projectsFull) : null;

  const out = inputs.routes.filter((r) => r.from.id === id && !r.within);
  // The routes out by the project they go to, in their list's order: made once per view, so a tick or a route looks
  // them up, never walks them per project; so are the rules (`routeTerms`).
  const outTo = groupBy(out, (r) => r.to.id);
  /** What goes with the rules to a project, in their order. */
  const lostTo = (to: string): Lost[] => terms.lostOf(id, to);

  // The projects it may message: every other listed project with a root path, then those it has a route to that have
  // none or that Paseo no longer lists, only to untick.
  const targets = projects.filter((p) => p.id !== id && p.rootPath !== "");
  const targetIds = new Set(targets.map((p) => p.id));
  const stale = out.filter((r) => !targetIds.has(r.to.id));
  const tick = (to: string, title: string, gone: string | null): Tick => {
    const route = outTo.get(to)?.[0];
    const on = route !== undefined;
    const reason = route !== undefined && route.state.tone === "warning" ? route.state.reason : null;
    return {
      id: to,
      title,
      on,
      pill: route?.state.word == null ? null : { tone: route.state.tone, word: route.state.word },
      hint: gone ?? reason,
      disabled: !editable || (!on && addProblem !== null),
      lost: lostTo(to),
    };
  };
  const ticks = [
    ...targets.map((p) => tick(p.id, p.title, null)),
    ...stale.map((r) => tick(r.to.id, r.to.title, r.to.listed ? T.noRootPath : T.notListed)),
  ];

  const self: PairRule | undefined = messages.pairs.find((r) => r.fromProject === id && r.toProject === id);
  const withinOn = self !== undefined && sameProjectAllowed(messages, id);
  const within = {
    on: withinOn,
    hint: self === undefined ? T.withinHint : `${T.withinHint} ${T.agent}: ${agentWords(self, index)}.`,
    // Switching on adds the rule within it (unless it has one) and its switch to a record by project; off always works.
    problem: withinOn
      ? null
      : !canAddProject(messages.allowSameProject, id)
        ? sentence(ROUTE_WRITE_TEXTS.projectsFull)
        : self !== undefined
          ? null
          : addProblem,
    lost: withinOn ? lostTo(id) : [],
  };
  const inside = inputs.routes.find((r) => r.within && r.from.id === id);
  const own: Tick = {
    id,
    title: T.withinSwitch,
    on: withinOn,
    pill: !withinOn || inside?.state.word == null ? null : { tone: inside.state.tone, word: inside.state.word },
    // Off, why it can't be switched on, unless that is said above all routes.
    hint: withinOn
      ? inside?.state.tone === "warning"
        ? inside.state.reason
        : null
      : within.problem === addProblem
        ? null
        : within.problem,
    disabled: !editable || (!withinOn && within.problem !== null),
    lost: within.lost,
  };
  const listedRoots = new Map(projects.map((p) => [p.id, p.rootPath]));
  const refused = new Map(
    [...ticks, own].flatMap((t): [string, string][] => {
      if (!t.on) return [];
      const why = terms.refusedBy(id, t.id, listedRoots.get(t.id));
      return why === null ? [] : [[t.id, why]];
    }),
  );
  const approveProblem =
    limits.allowed.length >= MAX_APPROVED
      ? sentence(ROUTE_WRITE_TEXTS.approvedFull)
      : (rulesProblem ?? (lists === null ? providersProblem : null));

  // In the ticks' order, as the rows that open them stand.
  const routes: RouteDetail[] = ticks
    .flatMap((t) => outTo.get(t.id) ?? [])
    .map((r) => {
      const rules = terms.rulesOf(id, r.to.id);
      const rule = rules[0]!;
      const agent = { provider: rule.provider, model: rule.model, mode: rule.mode };
      return {
        to: r.to.id,
        title: r.to.title,
        agent,
        archive: rule.archiveWhenDone,
        ...optionsOf(index, agent),
        locked: rules.length > 1 ? T.twoRules : null,
      };
    });

  return {
    title: asWritten(title),
    notice,
    editable,
    schedulesHeld,
    removed: removedProjects(messages, inputs.listsLatest, projects).includes(id)
      ? {
          text: T.removedText,
          summary: leftOf(messages, id, projects, recorded(id, inputs.schedules)),
          waits: removeWaits(id, inputs.settled.lists, inputs.settled.schedules),
        }
      : null,
    lacking,
    ticks,
    own,
    refused,
    addProblem,
    newAgent,
    schedulesOn,
    schedulesHint: schedulesOn
      ? T.agentSchedulesOn(limits.cap, limits.minIntervalMinutes, limits.maxExpiryDays)
      : T.agentSchedulesOff,
    rulesProblem,
    routes,
    within,
    rules: limits,
    // The schema reads each approval once, so its key is its own.
    approved: limits.allowed.map((entry) => ({ key: approvalKey(entry), label: approvedLabel(entry, index), entry })),
    approveProblem,
    agentSchedules,
    told,
  };
}

/** The most projects the closed row names of those the project's agents may message; the rest is counted. */
const NAMED = 3;

/** Whom a project's agents may message, and what of it doesn't work, in one line: all of it off while messages are. */
export function messagesSays(view: Pick<SheetView, "notice" | "ticks" | "own" | "refused">): RowLine {
  if (view.notice !== null) return { look: null, text: CONNECTION_TEXTS.messagesOff };
  const to = view.ticks.filter((t) => t.on);
  const on = view.own.on ? [...to, view.own] : to;
  const fails = on.filter((t) => view.refused.has(t.id) || t.pill?.tone === "warning").length;
  const within = CONNECTION_TEXTS.within;
  const said = [
    ...to.map((t) => t.title),
    ...(view.own.on ? [to.length === 0 ? within : within.charAt(0).toLowerCase() + within.slice(1)] : []),
  ];
  return {
    look: fails === 0 ? null : `${fails} ${fails === 1 ? "doesn't" : "don't"} work`,
    text: said.length === 0 ? T.noneSet : names(said, NAMED),
  };
}

/**
 * Whether a project's agents may set up schedules, in one line: on only where the daemon takes them, so not while
 * messages are off, the project has no root path, the job isn't done or nothing is approved.
 */
export function schedulesSays(view: Pick<SheetView, "notice" | "schedulesOn" | "schedulesHeld" | "rules">): RowLine {
  if (!view.schedulesOn) return { look: null, text: T.schedulesSay.off };
  if (view.notice !== null) return { look: null, text: T.schedulesSay.held };
  if (view.schedulesHeld !== null) return view.schedulesHeld.says;
  return view.rules.allowed.some(approvedComplete)
    ? { look: null, text: T.schedulesSay.on(view.rules.cap) }
    : { look: T.schedulesSay.nothingApproved };
}

/** What the closed rows of its schedules say: the approvals, or that none can be used; the limits; how many there are, or why that is not known. */
export function approvedSays({ approved }: Pick<SheetView, "approved">): RowLine {
  return approved.some(({ entry }) => approvedComplete(entry))
    ? {
        text: names(
          approved.map(({ label }) => label),
          2,
        ),
      }
    : { look: T.schedulesSay.nothingApproved };
}

export const limitsSay = (rules: AgentScheduleRules): string =>
  T.schedulesSay.limits(rules.cap, rules.minIntervalMinutes, rules.maxExpiryDays);

export const currentSays = ({ agentSchedules: { lines, note } }: Pick<SheetView, "agentSchedules">): string =>
  note === null
    ? T.schedulesSay.current(lines.length)
    : note === T.schedulesUnusable
      ? CONNECTION_TEXTS.cantRead
      : thought(note);

/** What the closed row says of what agents are told: that there is something, nothing, or why that is not known. */
export function toldSays({ text, hint }: SheetView["told"]): string {
  if (text !== null) return T.toldSay.text;
  return hint === T.toldReading || hint === T.toldUnread ? thought(hint) : T.toldSay.none;
}

/** A project by its ID where Paseo does not name it; the empty ID a document may hold, in words. */
export const idLabel = (id: string) => (id === "" ? T.emptyId : id);

/**
 * The instructions as the sheet shows them: every address in them (`http://` or `https://` with its host and port, the
 * address for agents or the listen address and port) in fixed words, so the sheet shows the variables' names and never
 * an address (N2).
 */
export function withoutAddresses(text: string): string {
  return text.replace(/https?:\/\/[^\s/"]+/g, T.agentAddress);
}

/** How many agent schedules Paseo lists for the project; null while that list is not read. */
function recorded(projectId: string, schedules: Known<AgentSchedulesAnswer>): number | null {
  if (schedules.state !== "read" || !schedules.value.usable || !schedules.value.listed) return null;
  return schedules.value.schedules.filter((row) => row.projectId === projectId).length;
}

/**
 * What is left of a project in the messages document, in one line (Switchboard's summary of a removed project): the
 * projects it may message and receives from (by their titles, itself left out), its switch within it, and its schedules
 * set by agents with how many Paseo lists of its cap (`recorded`, null while that list is not read).
 */
export function leftOf(
  messages: MessagesSettings,
  projectId: string,
  projects: readonly TabProject[],
  recorded: number | null,
): string {
  return leftLine(messages, leftIndex(messages, projects), projectId, recorded);
}

/** What `leftOf` looks up: the projects each project's rules go to and come from, in the rules' order, and the projects' titles by ID. */
interface LeftIndex {
  to: ReadonlyMap<string, readonly string[]>;
  from: ReadonlyMap<string, readonly string[]>;
  titles: ReadonlyMap<string, string>;
}

/** The rules by project and the titles by ID, made once for the lines of all removed projects, not walked per project. */
function leftIndex(messages: MessagesSettings, projects: readonly TabProject[]): LeftIndex {
  const to = groupBy(messages.pairs, (r) => r.fromProject);
  const from = groupBy(messages.pairs, (r) => r.toProject);
  return {
    to: new Map([...to].map(([id, rules]) => [id, rules.map((r) => r.toProject)])),
    from: new Map([...from].map(([id, rules]) => [id, rules.map((r) => r.fromProject)])),
    titles: new Map([...firstBy(projects, (p) => p.id)].map(([id, p]) => [id, p.title])),
  };
}

function leftLine(messages: MessagesSettings, index: LeftIndex, projectId: string, recorded: number | null): string {
  const name = (id: string) => index.titles.get(id) ?? idLabel(id);
  const names = (ids: readonly string[]) => {
    const shown = [...new Set(ids.filter((id) => id !== projectId).map(name))].sort((a, b) => a.localeCompare(b));
    return shown.length === 0 ? T.left.none : shown.join(", ");
  };
  const own = Object.hasOwn(messages.agentSchedules, projectId)
    ? messages.agentSchedules[projectId]!
    : AGENT_SCHEDULE_DEFAULTS;
  return [
    T.left.to(names(index.to.get(projectId) ?? [])),
    T.left.from(names(index.from.get(projectId) ?? [])),
    T.left.within(sameProjectAllowed(messages, projectId)),
    T.left.schedules(agentScheduleRules(messages, projectId) !== null, recorded, own.cap),
  ].join(" · ");
}

/** Each removed project (`removedProjects`) with what is left of it (`leftOf`, its schedules not counted), for the screen's card. */
export function removedLines(
  messages: MessagesSettings,
  lists: Known<Lists>,
  projects: readonly TabProject[],
): Array<{ id: string; left: string }> {
  const removed = removedProjects(messages, lists, projects);
  if (removed.length === 0) return [];
  // One index of the rules and the titles for all of them: not a walk over the rules and the projects per removed project.
  const index = leftIndex(messages, projects);
  return removed.map((id) => ({ id, left: leftLine(messages, index, id, null) }));
}

/** A rule's agent in words: provider, model and mode by their labels where Paseo offers them. */
function agentWords(rule: PairRule, index: ProviderIndex): string {
  return approvedLabel({ provider: modelRef(rule.provider, rule.model), mode: rule.mode }, index);
}

/** What goes with a rule: its agent where a new route would start another or the route has a second rule, and archive when done. */
function lostWith(rule: PairRule, doubled: boolean, usual: RouteAgent | null, index: ProviderIndex): Lost[] {
  const same =
    usual !== null && rule.provider === usual.provider && rule.model === usual.model && rule.mode === usual.mode;
  return [
    ...(same && !doubled ? [] : [{ label: T.agent, value: agentWords(rule, index) }]),
    ...(rule.archiveWhenDone ? [{ label: T.archive, value: T.archiveOn }] : []),
  ];
}

/** `items` grouped by `key`, each group in the items' order. */
function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group === undefined) groups.set(key(item), [item]);
    else group.push(item);
  }
  return groups;
}
