import type { z } from "zod";
import { canAddProject, type Changed } from "../shared/settings";
import type { CatalogService } from "../shared/rpc";
import type { agentSchedulesRpc, Instructions, Lists, TakeoverStatus } from "../shared/switchboard/rpc";
import {
  AGENT_SCHEDULE_BOUNDS,
  AGENT_SCHEDULE_DEFAULTS,
  agentScheduleRules,
  approvalKey,
  canAddRoute,
  MAX_APPROVED,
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
import { CONNECTION_TEXTS, sentence } from "./connections-texts";
import { lockedText, PHASE_TEXTS, phaseView, type Known } from "./sb-phase";
import { addSingleService, type AddServiceProblem } from "../shared/assignment";
import { lacksService } from "./sb-routes";
import { modelRef, paseoTime, splitModelRef } from "../shared/paseo-values";
import { dayClock } from "./clock";

/*
 * What a project's sheet "Change" shows and allows (client/connections-sheet.tsx), worked out without React: the
 * projects it may message, each a tick with its route's pill; its switch for schedules set by agents; behind Details
 * each route's agent, messages within the project, the limits and approvals for schedules set by agents, its agent
 * schedules and what its agents are told; and, while the project lacks the messages service, one sentence with Add the
 * Service. A project Paseo no longer lists shows only what is left of it, with Remove Its Settings. Nothing is offered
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
  takeover: Known<TakeoverStatus>;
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
  /** The route's pill while it is set; null while it is not (the pill's slot stays). */
  pill: { tone: Tone; word: string } | null;
  /** Why the route does not work, or why the project is offered only to untick; null otherwise. */
  hint: string | null;
  disabled: boolean;
}

/** A route out behind Details: its agent and archive when done, editable while the route has one rule. */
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
  /** Why no route can be added now; null while one can. */
  addProblem: string | null;
  /** The agent a new route starts: `defaultAgent` of the first provider Paseo offers with a model and a mode; null while unknown or none does. */
  newAgent: RouteAgent | null;
  schedulesOn: boolean;
  schedulesHint: string;
  /** Why the project's rules for schedules set by agents can't be kept now (the record of projects is full); null while they can. */
  rulesProblem: string | null;
  routes: RouteDetail[];
  /** Messages within the project; `problem` says why it can't be switched on now (it can always be switched off). */
  within: { on: boolean; hint: string; problem: string | null };
  rules: AgentScheduleRules;
  approved: Array<{ key: string; label: string; entry: ApprovedProviderMode }>;
  /** Why no provider and mode can be approved now (the cap, the project record, Paseo's providers); null while one can. */
  approveProblem: string | null;
  agentSchedules: { lines: ScheduleLine[]; note: string | null };
  told: { hint: string; text: string | null };
}

/** The provider's options, its models' and its modes', from Paseo's lists; a value not offered stays as its own option. */
export function agentOptions(lists: Lists | null, agent: RouteAgent): { providers: Option[]; models: Option[]; modes: Option[] } {
  const provider = lists?.providers.find((p) => p.provider === agent.provider) ?? null;
  const keep = (options: Option[], value: string) => (value === "" || options.some((o) => o.value === value) ? options : [...options, { value, label: value }]);
  return {
    providers: keep(lists?.providers.map((p) => ({ value: p.provider, label: p.label })) ?? [], agent.provider),
    models: keep(provider?.models.map((m) => ({ value: m.id, label: m.isDefault ? `${m.label} (default)` : m.label })) ?? [], agent.model),
    modes: keep(provider?.modes.map((m) => ({ value: m.id, label: m.label })) ?? [], agent.mode),
  };
}

/** The agent a provider starts by default: its default model (else its first), plan mode where it has it (else its first). */
export function defaultAgent(lists: Lists, provider: string): RouteAgent | null {
  const p = lists.providers.find((x) => x.provider === provider);
  if (!p) return null;
  const model = p.models.find((m) => m.isDefault) ?? p.models[0];
  const mode = p.modes.find((m) => m.id === "plan") ?? p.modes[0];
  return model && mode ? { provider: p.provider, model: model.id, mode: mode.id } : null;
}

/**
 * The project IDs the messages document holds settings for (a route from or to it, its switch within it, its rules for
 * agent schedules) that neither Paseo's project list, as read (`listsRpc`, `latest`), nor the tab's projects (Paseo's
 * `useProjects`) hold, sorted; none while that list is not read or its last read failed, so a list still loading, not
 * readable or older than a project made since never makes a project look removed.
 */
export function removedProjects(messages: MessagesSettings, lists: Known<Lists>, projects: readonly TabProject[]): string[] {
  if (lists.state !== "read") return [];
  const listed = new Set([...lists.value.projects.map((p) => p.projectId), ...projects.map((p) => p.id)]);
  // The empty ID a document may hold too, as Switchboard listed it, so its settings can be removed.
  return [...projectsWithSettings(messages)].filter((id) => !listed.has(id)).sort();
}

/**
 * Why Remove Its Settings waits: Paseo's project list is not read or still lists the project, or its agent schedules
 * are still listed or that list is not read; null when it need not (Switchboard's Remove of a removed project).
 */
export function removeWaits(projectId: string, lists: Known<Lists>, schedules: Known<AgentSchedulesAnswer>): string | null {
  // Called with the settled reads (`SheetInputs.settled`), never with an answer shown while it is read again.
  if (lists.state !== "read") return T.removeWaitsProjects;
  if (lists.value.projects.some((p) => p.projectId === projectId)) return T.removeWaitsListed;
  if (schedules.state !== "read" || !schedules.value.usable || !schedules.value.listed) return T.removeWaitsUnread;
  return schedules.value.schedules.some((row) => row.projectId === projectId) ? T.removeWaitsRows : null;
}

/** A limit typed into its field: the number, or why it can't be kept (out of its range or not a whole number). */
export function limitValue(field: keyof typeof AGENT_SCHEDULE_BOUNDS, text: string): { value: number } | { problem: string } {
  const { min, max } = AGENT_SCHEDULE_BOUNDS[field];
  const value = Number(text.trim());
  return /^\d+$/.test(text.trim()) && value >= min && value <= max ? { value } : { problem: T.bounds(min, max) };
}

/**
 * An approval in words: the provider's label and the model, then the mode's label, from Paseo's lists where it offers
 * them. The model is the whole rest after the provider (`splitModelRef`), so two approvals of models with slashes in
 * their IDs read apart; a model the lists do not hold shows its full ID.
 */
function approvedLabel(entry: ApprovedProviderMode, lists: Lists | null): string {
  const { provider, model } = splitModelRef(entry.provider) ?? { provider: entry.provider, model: "" };
  const p = lists?.providers.find((x) => x.provider === provider);
  const modelLabel = p?.models.find((m) => m.id === model)?.label ?? model;
  const modeLabel = p?.modes.find((m) => m.id === entry.mode)?.label ?? entry.mode;
  return `${p?.label ?? provider} · ${modelLabel} · ${modeLabel}`;
}

/** A schedule's next run in the reader's zone, or none when Paseo gives none or one that cannot be read (`paseoTime`). */
function nextRunWords(nextRunAt: string | null): string | null {
  const at = paseoTime(nextRunAt);
  return at === null ? null : T.nextRun(dayClock(at));
}

function scheduleLines(projectId: string, schedules: Known<AgentSchedulesAnswer>): { lines: ScheduleLine[]; note: string | null } {
  if (schedules.state === "reading") return { lines: [], note: T.schedulesReading };
  if (schedules.state === "failed") return { lines: [], note: T.schedulesUnread };
  if (!schedules.value.usable) return { lines: [], note: T.schedulesUnusable };
  if (!schedules.value.listed) return { lines: [], note: T.schedulesUnread };
  const lines = schedules.value.schedules
    .filter((row) => row.projectId === projectId)
    .map((row) => ({
      id: row.id,
      name: row.name ?? row.id,
      hint: [row.status === "paused" ? T.paused : nextRunWords(row.nextRunAt), T.ends(row.expiresAt.slice(0, 10))]
        .filter((part) => part !== null)
        .join(" · "),
    }));
  return { lines, note: lines.length === 0 ? T.noSchedules : null };
}

/**
 * Add the Service's change with its refusal in the sheet's words (`addRefused`): the one wording of its preview and of
 * its toast, which name no control the sheet does not have.
 */
export function addServiceWorded(change: (doc: VaultSettings) => Changed<VaultSettings, AddServiceProblem>): (doc: VaultSettings) => Changed<VaultSettings> {
  return (doc) => {
    const changed = change(doc);
    return { values: changed.values, problem: changed.problem === null ? null : T.addRefused(changed.problem) };
  };
}

export function sheetView(inputs: SheetInputs): SheetView {
  const { projectId: id, messages, projects } = inputs;
  const phase = phaseView(messages, inputs.takeover);
  const editable = phase.settingsWritable;
  const project = projects.find((p) => p.id === id);
  const title = project?.title ?? idLabel(id);
  const lists = inputs.lists.state === "read" ? inputs.lists.value : null;
  const notice = !editable ? { text: lockedText(phase), jump: "messages" as const } : !messages.stage2Enabled ? { text: PHASE_TEXTS.messagesOff, jump: "messages" as const } : null;

  const own = Object.hasOwn(messages.agentSchedules, id) ? messages.agentSchedules[id]! : AGENT_SCHEDULE_DEFAULTS;
  const schedulesOn = agentScheduleRules(messages, id) !== null;
  const agentSchedules = scheduleLines(id, inputs.schedules);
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
    service !== null && project !== undefined && inputs.vault.state === "read" && lacksService(inputs.vault.value, id, service)
      ? {
          text: T.lacking(title, service),
          problem:
            catalog.state === "reading"
              ? T.catalogReading
              : catalog.state === "failed"
                ? T.catalogUnread
                : addServiceWorded((doc) => addSingleService(doc, id, service, catalog.value))(inputs.vault.value).problem,
        }
      : null;
  // The project's rules for schedules set by agents are kept in a record by project, which has a cap.
  const rulesProblem = !canAddProject(messages.agentSchedules, id) ? sentence(ROUTE_WRITE_TEXTS.projectsFull) : null;

  const out = inputs.routes.filter((r) => r.from.id === id && !r.within);
  const rulesOf = (to: string) => messages.pairs.filter((r) => r.fromProject === id && r.toProject === to);
  const newAgent = lists === null ? null : (lists.providers.map((p) => defaultAgent(lists, p.provider)).find((a) => a !== null) ?? null);
  /** Why Paseo's providers offer no agent to start now; null while they offer one. */
  const providersProblem =
    inputs.lists.state === "reading" ? T.listsReading : inputs.lists.state === "failed" ? T.listsUnread : newAgent === null ? T.noProvider : null;
  const addProblem = !canAddRoute(messages) ? T.full : providersProblem;

  // The projects it may message: every other listed project with a root path, then those it has a route to that have
  // none or that Paseo no longer lists, only to untick.
  const targets = projects.filter((p) => p.id !== id && p.rootPath !== "");
  const stale = out.filter((r) => !targets.some((p) => p.id === r.to.id));
  const tick = (to: string, title: string, gone: string | null): Tick => {
    const route = out.find((r) => r.to.id === to);
    const on = route !== undefined;
    const reason = route !== undefined && route.state.tone === "warning" ? route.state.reason : null;
    return {
      id: to,
      title,
      on,
      pill: route === undefined ? null : { tone: route.state.tone, word: route.state.word },
      hint: gone ?? reason,
      disabled: !editable || (!on && addProblem !== null),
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
    hint: self === undefined ? T.withinHint : `${T.withinHint} ${T.agent}: ${agentWords(self, lists)}.`,
    // Switching on adds the rule within it (unless it has one) and its switch to a record by project; off always works.
    problem: withinOn
      ? null
      : !canAddProject(messages.allowSameProject, id)
        ? sentence(ROUTE_WRITE_TEXTS.projectsFull)
        : self !== undefined
          ? null
          : addProblem,
  };
  const approveProblem =
    own.allowed.length >= MAX_APPROVED ? sentence(ROUTE_WRITE_TEXTS.approvedFull) : (rulesProblem ?? (lists === null ? providersProblem : null));

  // In the ticks' order, so Details names the routes as the list above does.
  const routes: RouteDetail[] = ticks.flatMap((t) => out.filter((r) => r.to.id === t.id)).map((r) => {
    const rules = rulesOf(r.to.id);
    const rule = rules[0]!;
    const agent = { provider: rule.provider, model: rule.model, mode: rule.mode };
    return {
      to: r.to.id,
      title: r.to.title,
      agent,
      archive: rule.archiveWhenDone,
      ...agentOptions(lists, agent),
      locked: rules.length > 1 ? T.twoRules : null,
    };
  });

  return {
    title,
    notice,
    editable,
    removed: removedProjects(messages, inputs.listsLatest, projects).includes(id)
      ? { text: T.removedText, summary: leftOf(messages, id, projects, recorded(id, inputs.schedules)), waits: removeWaits(id, inputs.settled.lists, inputs.settled.schedules) }
      : null,
    lacking,
    ticks,
    addProblem,
    newAgent,
    schedulesOn,
    schedulesHint: schedulesOn ? T.agentSchedulesOn(own.cap, own.minIntervalMinutes, own.maxExpiryDays) : T.agentSchedulesOff,
    rulesProblem,
    routes,
    within,
    rules: own,
    // The schema reads each approval once, so its key is its own.
    approved: own.allowed.map((entry) => ({ key: approvalKey(entry), label: approvedLabel(entry, lists), entry })),
    approveProblem,
    agentSchedules,
    told,
  };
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
export function leftOf(messages: MessagesSettings, projectId: string, projects: readonly TabProject[], recorded: number | null): string {
  const name = (id: string) => projects.find((p) => p.id === id)?.title ?? idLabel(id);
  const names = (ids: readonly string[]) => {
    const shown = [...new Set(ids.filter((id) => id !== projectId).map(name))].sort((a, b) => a.localeCompare(b));
    return shown.length === 0 ? T.left.none : shown.join(", ");
  };
  const own = Object.hasOwn(messages.agentSchedules, projectId) ? messages.agentSchedules[projectId]! : AGENT_SCHEDULE_DEFAULTS;
  return [
    T.left.to(names(messages.pairs.filter((r) => r.fromProject === projectId).map((r) => r.toProject))),
    T.left.from(names(messages.pairs.filter((r) => r.toProject === projectId).map((r) => r.fromProject))),
    T.left.within(sameProjectAllowed(messages, projectId)),
    T.left.schedules(agentScheduleRules(messages, projectId) !== null, recorded, own.cap),
  ].join(" · ");
}

/** Each removed project (`removedProjects`) with what is left of it (`leftOf`, its schedules not counted), for the screen's card. */
export function removedLines(messages: MessagesSettings, lists: Known<Lists>, projects: readonly TabProject[]): Array<{ id: string; left: string }> {
  return removedProjects(messages, lists, projects).map((id) => ({ id, left: leftOf(messages, id, projects, null) }));
}

/** A rule's agent in words: provider, model and mode by their labels where Paseo offers them. */
function agentWords(rule: PairRule, lists: Lists | null): string {
  return approvedLabel({ provider: modelRef(rule.provider, rule.model), mode: rule.mode }, lists);
}
