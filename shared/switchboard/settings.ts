import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { cappedArray, cappedListIn, cappedRecordOrEmpty } from "../capped";
import { sameData } from "../same-data";
import { canAddProject, MAX_PROJECTS, projectRecord, serviceNameSchema, type Changed } from "../settings";
import { fitsAsProvider, writtenModelRef } from "../paseo-values";

/*
 * The messages settings document: Switchboard's settings document, moved into this plugin with every
 * value unchanged, and two settings of the move (`activeIn`, `messagesService`). Past a cap, a list or
 * record is refused as a whole before any of its items is read (`shared/capped.ts`); leniency
 * (`.catch`) stays where Switchboard has it and is never around a cap.
 */

/** Most entries a list or the record by schedule holds: schedules, pairs, schedules confirmed silent. */
export const MAX_LIST = 500;

/** Most approved providers and modes of one project. */
export const MAX_APPROVED = 50;

/** One schedule the owner enabled for stage 1, by Paseo schedule ID. */
export const scheduleSchema = z.object({
  scheduleId: z.string().trim().max(200),
  /** Push for report runs; on by default. */
  push: z.boolean().default(true),
  /**
   * When the owner switched it on; only the page reads it. A value that does not
   * parse is left out and never invalidates the whole document.
   */
  since: z.string().max(64).optional().catch(undefined),
});
export type ScheduleEntry = z.output<typeof scheduleSchema>;

/**
 * One allowed pair "from project → to project", by Paseo project ID, with the provider, model and
 * mode of the agent a message starts. Kept loose here so that an incomplete rule only allows nothing
 * and never invalidates the whole document; `pairRule` decides which rules count.
 */
export const pairSchema = z.object({
  fromProject: z.string().trim().max(200),
  toProject: z.string().trim().max(200),
  provider: z.string().trim().max(200),
  model: z.string().trim().max(200),
  /** The mode of the started agent; plan mode by default. */
  mode: z.string().trim().max(200).default("plan"),
  /**
   * Archive when done: archive the started agent once a reply of it said it is done and a turn of it then
   * completed. Off by default; a value other than `true` counts as off and never invalidates the whole
   * document.
   */
  archiveWhenDone: z.boolean().catch(false).default(false),
});
export type PairRule = z.output<typeof pairSchema>;

/** The highest request rate limit the settings accept, per sending project and hour. */
export const RATE_LIMIT_MAX = 1000;

/** The request rate limit per sending project and hour where the settings name none. */
export const RATE_LIMIT_DEFAULT = 6;

/** The highest listen port the listener takes (the lowest is 1). */
export const LISTEN_PORT_MAX = 65535;

/** The bounds of a project's stage-3 rules; the settings screen checks them before saving. */
export const AGENT_SCHEDULE_BOUNDS = {
  cap: { min: 1, max: 20 },
  minIntervalMinutes: { min: 5, max: 7 * 24 * 60 },
  maxExpiryDays: { min: 1, max: 90 },
} as const;

/** One approved provider and mode of a project for agent schedules: `provider` is a model reference, "provider/model" (`modelRef`). */
export const approvedSchema = z.object({
  provider: z.string().trim().max(200),
  mode: z.string().trim().max(200),
});
export type ApprovedProviderMode = z.output<typeof approvedSchema>;

/**
 * One approval for schedules set by agents, as a key: the same provider and mode, as `approvedSchema` reads them
 * (trimmed), are one approval. Every check whether two entries are the same approval goes through it. Written as JSON,
 * so no character inside a value (a line break) can join two different approvals into one key.
 */
export const approvalKey = (entry: ApprovedProviderMode) => JSON.stringify([entry.provider.trim(), entry.mode.trim()]);

/** `allowed` with each approval once, where it is first given (`approvalKey`). */
function onceEach(allowed: ApprovedProviderMode[]): ApprovedProviderMode[] {
  const seen = new Set<string>();
  return allowed.filter((entry) => {
    const key = approvalKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const bounded = (bounds: { min: number; max: number }, fallback: number) =>
  z.number().int().min(bounds.min).max(bounds.max).default(fallback);

/**
 * A project's stage-3 rules. Off, cap 3, 30 minutes, 30 days and nothing approved by default. Each approval is read
 * once (a later copy, also one that differs only by whitespace, is left out), so no document holds one twice and
 * every change of the rules can leave any document the schema takes (RW1). The cap counts the entries as written.
 */
export const agentScheduleRulesSchema = z.object({
  enabled: z.boolean().default(false),
  cap: bounded(AGENT_SCHEDULE_BOUNDS.cap, 3),
  minIntervalMinutes: bounded(AGENT_SCHEDULE_BOUNDS.minIntervalMinutes, 30),
  maxExpiryDays: bounded(AGENT_SCHEDULE_BOUNDS.maxExpiryDays, 30),
  allowed: cappedArray(approvedSchema, MAX_APPROVED).transform(onceEach).default([]),
});
export type AgentScheduleRules = z.output<typeof agentScheduleRulesSchema>;

/** The rules of a project without an entry: stage 3 off with the spec's defaults. */
export const AGENT_SCHEDULE_DEFAULTS: AgentScheduleRules = agentScheduleRulesSchema.parse({});

/**
 * A project's entry of stage-3 rules. One that does not parse counts as off and never invalidates the
 * whole document; one with more than `MAX_APPROVED` approved entries does, before any entry is read,
 * as the cap is checked outside the leniency.
 */
const projectRulesSchema = cappedListIn(
  "allowed",
  MAX_APPROVED,
  agentScheduleRulesSchema.catch(() => ({ ...AGENT_SCHEDULE_DEFAULTS, allowed: [] })),
);

/**
 * The host settings document. Paseo sends it to every connected client, so it never holds a
 * secret.
 */
export const settingsSchema = z.object({
  schedules: cappedArray(scheduleSchema, MAX_LIST).default([]),
  /** The language of push texts. */
  pushLanguage: z.enum(["en", "de"]).default("en"),
  /** Stage 2: badges for agents and the listener. Off by default. */
  stage2Enabled: z.boolean().default(false),
  /**
   * The address and port the listener binds to. Kept loose here so that a bad value only keeps the
   * listener off (with a log entry) and never invalidates the whole document; the listener checks them.
   */
  listenAddress: z.string().trim().max(255).nullable().default(null),
  listenPort: z.number().nullable().default(null),
  /**
   * Stage 2: the address agents send their requests to through Agent Vault, as the agent instructions
   * name it; null for the listen address and port. Kept loose here; `agentUrl` decides what counts.
   */
  agentAddress: z.string().trim().max(255).nullable().default(null),
  /**
   * Stage 2: per project ID, whether an agent may message an agent in its own project (still only under
   * an A → A pair). All off by default. A value other than `true` counts as off and never
   * invalidates the whole document.
   */
  allowSameProject: projectRecord(z.boolean().catch(false)).default({}),
  /** Stage 2: the allowed pairs. Empty by default, so no project can message another. */
  pairs: cappedArray(pairSchema, MAX_LIST).default([]),
  /** Stage 2: requests per sending project within any hour; every identified request counts. */
  rateLimitPerHour: z.number().int().min(1).max(RATE_LIMIT_MAX).default(RATE_LIMIT_DEFAULT),
  /**
   * Stage 3: per project ID, whether and under which guard rails its agents may create schedules for
   * it. All off by default. An entry that does not parse counts as off (`projectRulesSchema`).
   */
  agentSchedules: projectRecord(projectRulesSchema).default({}),
  /**
   * Stage 1: per schedule ID, the owner's "The prompt already has it" to the settings page's question about silent, as the start of
   * the schedule's newest run then. Only the page reads it. A value that does not parse counts as nothing
   * confirmed and never invalidates the whole document; more than `MAX_LIST` entries do.
   */
  silentConfirmed: cappedRecordOrEmpty(z.string().max(200), z.string().max(64), MAX_LIST).default({}),
  /**
   * Which plugin does the job of messages and schedules set by agents. Not set (null) on the document as
   * Paseo creates it: then the job is this plugin's on a host without Switchboard and Switchboard's on a host
   * with it, as the part found the host at its start (`jobAssigned`, MT6). Once set it decides alone:
   * `agent-vault` after a switch, Turn On or the first change made here, `not-here` after a copy, a switch
   * back or Turn Off (Switchboard's then if it is on the host, else nobody's). While the job is not this
   * plugin's, the part changes nothing in Paseo; it still answers the owner's reads and writes its keys on a
   * start with none (invariant SC2).
   */
  activeIn: z.enum(["not-here", "agent-vault"]).nullable().default(null),
  /**
   * The Agent Vault service, by name from this plugin's catalog, through which agents reach the
   * listener; null when none is named. The Connections tab tells a project with a pair that lacks it.
   */
  messagesService: serviceNameSchema.nullable().default(null),
});
export type PushLanguage = Settings["pushLanguage"];
export type Settings = z.output<typeof settingsSchema>;

/**
 * Switchboard's own values: the messages document without the two settings of the move. The takeover
 * reads Switchboard's document with `settingsSchema` and answers these; the client writes them with
 * `applyImport`.
 */
export const importedSchema = settingsSchema.omit({ activeIn: true, messagesService: true });
export type Imported = z.output<typeof importedSchema>;

/**
 * The document with Switchboard's values taken over: everything but `activeIn` and `messagesService`,
 * which stay as they are, but that a job not set yet becomes Switchboard's: the copy is a step on a host with
 * Switchboard, and the job stays there until the switch, whatever the host is like at a later start (MT6).
 * Applied to the document as saved by then, so it is safe on any of them, and repeatable.
 */
export function applyImport(doc: Settings, imported: Imported): Settings {
  return { ...doc, ...importedSchema.parse(imported), activeIn: doc.activeIn ?? "not-here", messagesService: doc.messagesService };
}

/**
 * Whether the job is this plugin's under where the document puts it and whether Switchboard is on the host: as
 * set, else (not set yet) here unless Switchboard is on the host. The part's one rule (MT6); the client follows the
 * part's answer (`jobHere` in client/sb-phase.ts).
 */
export function jobAssigned(activeIn: Settings["activeIn"], switchboardOnHost: boolean): boolean {
  return activeIn === null ? !switchboardOnHost : activeIn === "agent-vault";
}

/** The document with the job moved to this plugin; the same document when it is there already, so nothing is written. */
export function switchTo(doc: Settings): Settings {
  return doc.activeIn === "agent-vault" ? doc : { ...doc, activeIn: "agent-vault" };
}

/** The document with the job given up here (*Turn Off*): this plugin does none of it; the same document when it is given up already. */
export function turnOff(doc: Settings): Settings {
  return doc.activeIn === "not-here" ? doc : { ...doc, activeIn: "not-here" };
}

export const settingsDefinition = defineSettings({
  id: "messages",
  scope: "host",
  version: 1,
  schema: settingsSchema,
});

/**
 * The entry that enables `scheduleId`, if any. An empty or blank ID enables nothing. The owner's own
 * entry wins, so an agent schedule's push is switched off by listing it with push off; an agent
 * schedule without an entry of the owner (`agentScheduleIds`: those Paseo's list showed with a valid
 * mark) is enabled with push on.
 */
export function enabledSchedule(
  settings: Settings,
  scheduleId: string,
  agentScheduleIds: ReadonlySet<string> = new Set(),
): ScheduleEntry | null {
  return enabledEntry(scheduleEntries(settings), scheduleId, agentScheduleIds);
}

/**
 * The document's schedule entries by ID, the first of an ID as `find` meets it: a map made once for many lookups
 * (`enabledEntry`), never a walk over the document's schedules per lookup.
 */
export function scheduleEntries(settings: Pick<Settings, "schedules">): ReadonlyMap<string, ScheduleEntry> {
  const byId = new Map<string, ScheduleEntry>();
  for (const s of settings.schedules) if (!byId.has(s.scheduleId)) byId.set(s.scheduleId, s);
  return byId;
}

/** `enabledSchedule` through the entries made once (`scheduleEntries`). */
export function enabledEntry(
  entries: ReadonlyMap<string, ScheduleEntry>,
  scheduleId: string,
  agentScheduleIds: ReadonlySet<string> = new Set(),
): ScheduleEntry | null {
  if (scheduleId.trim() === "") return null;
  const own = entries.get(scheduleId);
  if (own) return own;
  return agentScheduleIds.has(scheduleId) ? { scheduleId, push: true } : null;
}

/** A project's stage-3 rules while its switch is on, else null. Only the value `true` turns it on. */
export function agentScheduleRules(settings: Pick<Settings, "agentSchedules">, projectId: string): AgentScheduleRules | null {
  if (projectId === "" || !Object.hasOwn(settings.agentSchedules, projectId)) return null;
  const rules = settings.agentSchedules[projectId]!;
  return rules.enabled === true ? rules : null;
}

/** The project IDs the settings hold anything for: a pair rule from or to it, an own-project entry, a stage-3 entry. */
export function projectsWithSettings(values: Settings): Set<string> {
  return new Set([
    ...values.pairs.flatMap((rule) => [rule.fromProject, rule.toProject]),
    ...Object.keys(values.allowSameProject),
    ...Object.keys(values.agentSchedules),
  ]);
}

/** A project's stage-3 rules while stage 3 is on for it: stage 2 on and the project's switch on; else null. */
export function stage3Rules(settings: Settings, projectId: string): AgentScheduleRules | null {
  return settings.stage2Enabled ? agentScheduleRules(settings, projectId) : null;
}

/** A mode ID: no whitespace, nothing that reads as an option. */
const MODE_ID = /^[A-Za-z0-9]\S*$/;

/** Whether an approved provider and mode is complete. An incomplete one approves nothing. */
export function approvedComplete(entry: ApprovedProviderMode): boolean {
  return writtenModelRef(entry.provider) && MODE_ID.test(entry.mode);
}

/** Whether `provider` and `mode` are exactly a complete entry on the approved list. There is no default mode. */
export function providerModeApproved(rules: AgentScheduleRules, provider: string, mode: string): boolean {
  return rules.allowed.some((entry) => approvedComplete(entry) && entry.provider === provider && entry.mode === mode);
}

/** Whether the owner switched on messages within `projectId`. Off unless set to exactly `true`. */
export function sameProjectAllowed(settings: Settings, projectId: string): boolean {
  return Object.hasOwn(settings.allowSameProject, projectId) && settings.allowSameProject[projectId] === true;
}

/**
 * The one rule that allows `fromProject` → `toProject`, or null. Fails closed: a rule with an empty
 * field, a provider containing "/" (Paseo reads "provider/model"), or two rules for the same pair
 * allow nothing. A pair within one project needs its rule and the project's own-project switch;
 * both are decided here so that new messages and replies cannot disagree.
 */
export function pairRule(settings: Settings, fromProject: string, toProject: string): PairRule | null {
  return allowingRule(settings, fromProject, toProject, settings.pairs.filter((rule) => rule.fromProject === fromProject && rule.toProject === toProject));
}

/**
 * The rules of `settings` for each pair, in one pass over them, in the document's order: for a view that asks for
 * every route's rule, where `pairRule` per route would walk all rules per route. Made from the same settings it is
 * asked with.
 */
export class PairIndex {
  private readonly byPair = new Map<string, Map<string, PairRule[]>>();

  constructor(private readonly settings: Settings) {
    for (const rule of settings.pairs) {
      let to = this.byPair.get(rule.fromProject);
      if (to === undefined) this.byPair.set(rule.fromProject, (to = new Map()));
      const rules = to.get(rule.toProject);
      if (rules === undefined) to.set(rule.toProject, [rule]);
      else rules.push(rule);
    }
  }

  /** Every rule for `fromProject` → `toProject`, in the document's order. */
  rulesOf(fromProject: string, toProject: string): readonly PairRule[] {
    return this.byPair.get(fromProject)?.get(toProject) ?? [];
  }

  /** What `pairRule` decides for the pair, by the same rule. */
  pairRule(fromProject: string, toProject: string): PairRule | null {
    return allowingRule(this.settings, fromProject, toProject, this.rulesOf(fromProject, toProject));
  }
}

/** `pairRule`'s decision, given every rule of `settings` for the pair (`rules`). */
function allowingRule(settings: Settings, fromProject: string, toProject: string, rules: readonly PairRule[]): PairRule | null {
  if (fromProject === "" || toProject === "") return null;
  if (fromProject === toProject && !sameProjectAllowed(settings, fromProject)) return null;
  if (rules.length !== 1) return null;
  const rule = rules[0]!;
  if (rule.provider === "" || !fitsAsProvider(rule.provider) || rule.model === "" || rule.mode === "") return null;
  return rule;
}

/**
 * A plain origin as written: a scheme, "//", a host and a port at most in ASCII letters, digits and `.-_~:[]`, and
 * one "/" at most. So nothing the URL parser would drop, map or decode is taken (a tab, line break or control
 * character, an invisible or non-ASCII letter, a percent escape, a dot segment, a backslash, a user); what it
 * still tidies is the normal form of the same origin (lower case, a default port dropped, an IPv4 address dotted).
 */
const WRITTEN_ORIGIN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[A-Za-z0-9.:[\]_~-]+\/?$/;

/**
 * An address for agents as a plain origin (`http` or `https`, a host, a port at most; no user, path, query
 * or fragment), or null when `text` is not written as one.
 */
export function agentOrigin(text: string): string | null {
  const written = text.trim();
  if (!WRITTEN_ORIGIN.test(written)) return null;
  let url: URL;
  try {
    url = new URL(written);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  if (url.pathname !== "/") return null;
  return url.origin;
}

/**
 * The address the agent instructions name: the address for agents when
 * set, else `http://` with the listen address and port; null when the one that applies is not complete or
 * not a plain origin.
 */
export function agentUrl(values: Settings): string | null {
  if (values.agentAddress !== null && values.agentAddress !== "") return agentOrigin(values.agentAddress);
  const { listenAddress, listenPort } = values;
  if (listenAddress === null || listenAddress === "" || listenPort === null) return null;
  return agentOrigin(`http://${listenAddress.includes(":") ? `[${listenAddress}]` : listenAddress}:${listenPort}`);
}

/**
 * Why a write of the messages document is refused while the document does not give the job to this plugin: a code,
 * not a sentence, since the document alone cannot tell why (Switchboard does the job, or it was turned off on a host
 * without Switchboard). A value no string is, so the type checker makes every caller word it: the app says the
 * phase's sentence (`phaseWorded` in client/sb-phase.ts, MT1).
 */
export const NOT_HERE: { readonly refused: "not-here" } = Object.freeze({ refused: "not-here" });
export type NotHere = typeof NOT_HERE;

/** Why a write of the messages document is refused: one sentence, or `NOT_HERE`. */
export type Refusal = string | NotHere;

/** A write of the messages document: the document to save, or the same one with why it is refused. */
export type MessagesChange = Changed<Settings, Refusal>;

/*
 * The Scheduled runs tab's writes, each a change applied to the messages document as saved by then
 * (`updateChanged` in client/settings-update.ts), so each is safe on any document: it gives back the same
 * document (nothing written) when there is nothing to change, or when it is refused, with why (`Refusal`);
 * otherwise a document that reads back as written, changed only in `schedules` and `silentConfirmed`. Every
 * one is refused (`NOT_HERE`) while the job is not this plugin's, so the tab never changes what Switchboard will
 * import.
 */

/** Why a write of the Scheduled runs tab is refused, besides `NOT_HERE`. */
export const SCHEDULE_WRITE_TEXTS = {
  full: `At most ${MAX_LIST} schedules can be listed here; switch another one off first`,
  badId: "This schedule's ID can't be kept in the settings",
  badTime: "This run's start can't be kept in the settings",
} as const;

/** Whether `id` is kept by the document as it is: not blank, trimmed, short enough (`scheduleSchema`). */
const keptId = (id: string) => id.trim() !== "" && id.trim() === id && id.length <= 200;

/** `doc` refused for `problem`. */
const refused = (doc: Settings, problem: Refusal): MessagesChange => ({ values: doc, problem });
const changed = (values: Settings): MessagesChange => ({ values, problem: null });

/**
 * The document once schedule `scheduleId` is no longer tidied up here: its entries and its answer to the
 * question about silent dropped. The same document when it has neither.
 */
export function removeSchedule(doc: Settings, scheduleId: string): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  const listed = doc.schedules.some((s) => s.scheduleId === scheduleId);
  const answered = Object.hasOwn(doc.silentConfirmed, scheduleId);
  if (!listed && !answered) return changed(doc);
  const { [scheduleId]: _dropped, ...silentConfirmed } = doc.silentConfirmed;
  return changed({ ...doc, schedules: doc.schedules.filter((s) => s.scheduleId !== scheduleId), silentConfirmed });
}

/**
 * The document once the owner switched Tidy up of schedule `scheduleId` on or off at `now`: listed with push
 * on and when it was switched on (kept as Switchboard keeps it; the tab does not read it), or not at all
 * (`removeSchedule`); its answer to the question about silent is dropped either way, so the question is
 * asked anew. An ID the document cannot keep, or a list at its cap, is refused.
 */
export function setSchedule(doc: Settings, scheduleId: string, on: boolean, now: Date): MessagesChange {
  if (!on) return removeSchedule(doc, scheduleId);
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (!keptId(scheduleId)) return refused(doc, SCHEDULE_WRITE_TEXTS.badId);
  const listed = doc.schedules.some((s) => s.scheduleId === scheduleId);
  if (!listed && doc.schedules.length >= MAX_LIST) return refused(doc, SCHEDULE_WRITE_TEXTS.full);
  const schedules = listed ? doc.schedules : [...doc.schedules, { scheduleId, push: true, since: now.toISOString() }];
  const { [scheduleId]: _dropped, ...silentConfirmed } = doc.silentConfirmed;
  if (listed && !Object.hasOwn(doc.silentConfirmed, scheduleId)) return changed(doc);
  return changed({ ...doc, schedules, silentConfirmed });
}

/**
 * The document once the push of schedule `schedule` is switched to `push`, and nothing else changed: an
 * owner's schedule keeps its entries with the new push (none, nothing changes); an agent schedule is listed
 * with push off while its push is off, and not at all once it is on (`enabledSchedule`). An ID the document
 * cannot keep is refused: a blank one enables nothing, so its push would not read back as written.
 */
export function setPush(doc: Settings, schedule: { id: string; agent: boolean }, push: boolean): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (!keptId(schedule.id)) return refused(doc, SCHEDULE_WRITE_TEXTS.badId);
  const listed = doc.schedules.some((s) => s.scheduleId === schedule.id);
  if (schedule.agent && push) return listed ? changed({ ...doc, schedules: doc.schedules.filter((s) => s.scheduleId !== schedule.id) }) : changed(doc);
  if (!listed) {
    if (!schedule.agent) return changed(doc);
    if (doc.schedules.length >= MAX_LIST) return refused(doc, SCHEDULE_WRITE_TEXTS.full);
    return changed({ ...doc, schedules: [...doc.schedules, { scheduleId: schedule.id, push }] });
  }
  if (doc.schedules.every((s) => s.scheduleId !== schedule.id || s.push === push)) return changed(doc);
  return changed({ ...doc, schedules: doc.schedules.map((s) => (s.scheduleId === schedule.id ? { ...s, push } : s)) });
}

/**
 * The document once the owner answered the question about silent for schedule `scheduleId` with Hide
 * Question: the start of its newest run (`lastRunAt`) is kept for it, and the answers for schedules not in
 * `listed` (Paseo's list now) are dropped. An ID or a start the document cannot keep, or more answers than
 * it holds, are refused.
 */
export function confirmSilent(doc: Settings, scheduleId: string, lastRunAt: string, listed: readonly string[]): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (!keptId(scheduleId)) return refused(doc, SCHEDULE_WRITE_TEXTS.badId);
  if (lastRunAt.length > 64) return refused(doc, SCHEDULE_WRITE_TEXTS.badTime);
  const ids = new Set(listed);
  const kept = Object.entries(doc.silentConfirmed).filter(([id]) => ids.has(id) && id !== scheduleId);
  if (kept.length >= MAX_LIST) return refused(doc, SCHEDULE_WRITE_TEXTS.full);
  return changed({ ...doc, silentConfirmed: { ...Object.fromEntries(kept), [scheduleId]: lastRunAt } });
}

/*
 * The Messages tab's writes, each a change applied to the messages document as saved by then, as the Scheduled runs
 * tab's above: the same document (nothing written) when there is nothing to change or when it is refused, with why
 * (`Refusal`); refused (`NOT_HERE`) while the job is not this plugin's. The listener's typed fields are saved by `saveDraft` in
 * client/sb-messages-view.ts, and the takeover's writes are `applyImport`, `switchTo` and `turnOff`.
 */

/** Why a write of the Messages tab is refused, besides `NOT_HERE`. */
export const MESSAGES_WRITE_TEXTS = {
  badService: "This isn't a name of an Agent Vault service",
} as const;

/** The document with messages between projects (stage 2) switched `on`. */
export function setMessagesOn(doc: Settings, on: boolean): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  return changed(doc.stage2Enabled === on ? doc : { ...doc, stage2Enabled: on });
}

/** The document with the push texts in `language`. */
export function setPushLanguage(doc: Settings, language: PushLanguage): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  return changed(doc.pushLanguage === language ? doc : { ...doc, pushLanguage: language });
}

/** The document with the messages service `name` (none for null); a name the document cannot keep is refused. */
export function setMessagesService(doc: Settings, name: string | null): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (name !== null && !serviceNameSchema.safeParse(name).success) return refused(doc, MESSAGES_WRITE_TEXTS.badService);
  return changed(doc.messagesService === name ? doc : { ...doc, messagesService: name });
}

/*
 * The Connections tab's writes (its sheet "Change"), each a change applied to the messages document as saved by then
 * (`updateChanged`), as the tabs' writes above: the same document (nothing written) when there is nothing to change or
 * when it is refused, with why (`Refusal`); refused (`NOT_HERE`) while the job is not this plugin's. They change only `pairs`,
 * `allowSameProject` and `agentSchedules`, and of those only what belongs to the route or project they name.
 */

/** Why a write of the Connections tab is refused, besides `NOT_HERE`. */
export const ROUTE_WRITE_TEXTS = {
  full: `At most ${MAX_LIST} routes can be set; remove one first`,
  badProject: "This project's ID can't be kept in the settings",
  projectsFull: `At most ${MAX_PROJECTS} projects can have settings for messages here; remove a removed project's first`,
  incomplete: "Choose a provider, a model and a mode",
  twoRules: "This route has more than one rule; remove the route and set it again",
  noRoute: "This route isn't set any more",
  bounds: "A limit is out of its range",
  approvedFull: `At most ${MAX_APPROVED} providers and modes can be approved; remove one first`,
  approvedTwice: "This provider, model and mode are already approved",
} as const;

/** The agent a route starts: provider, model and mode, as a pair rule holds them. */
export type RouteAgent = Pick<PairRule, "provider" | "model" | "mode">;

/** Whether `id` is kept by the document as a project ID: not blank, trimmed, short enough for every record by project. */
const keptProject = (id: string) => id.trim() !== "" && id.trim() === id && id.length <= 128;

/** Whether `agent` is complete as `pairRule` counts it: no empty field, no "/" in the provider. */
const completeAgent = (agent: RouteAgent) =>
  [agent.provider, agent.model, agent.mode].every((field) => field.trim() !== "" && field.trim() === field && field.length <= 200) &&
  fitsAsProvider(agent.provider);

/** The rules of the route `fromProject` → `toProject`. */
const rulesOf = (doc: Settings, fromProject: string, toProject: string) =>
  doc.pairs.filter((rule) => rule.fromProject === fromProject && rule.toProject === toProject);

/** Whether one more route can be set: the list of rules is below its cap. The one check of that cap. */
export function canAddRoute(doc: Settings): boolean {
  return doc.pairs.length < MAX_LIST;
}

/**
 * The document with the route `fromProject` → `toProject` set, starting `agent` there: one rule added, archive when done
 * off. A route already set keeps its rule (never a second one); a full list, an ID the document cannot keep or an
 * incomplete agent is refused.
 */
export function setRoute(doc: Settings, fromProject: string, toProject: string, agent: RouteAgent): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (!keptProject(fromProject) || !keptProject(toProject)) return refused(doc, ROUTE_WRITE_TEXTS.badProject);
  if (rulesOf(doc, fromProject, toProject).length > 0) return changed(doc);
  if (!completeAgent(agent)) return refused(doc, ROUTE_WRITE_TEXTS.incomplete);
  if (!canAddRoute(doc)) return refused(doc, ROUTE_WRITE_TEXTS.full);
  const { provider, model, mode } = agent;
  return changed({ ...doc, pairs: [...doc.pairs, { fromProject, toProject, provider, model, mode, archiveWhenDone: false }] });
}

/** The document without the route `fromProject` → `toProject`: every rule of it removed, a doubled one too. */
export function removeRoute(doc: Settings, fromProject: string, toProject: string): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (rulesOf(doc, fromProject, toProject).length === 0) return changed(doc);
  return changed({ ...doc, pairs: doc.pairs.filter((rule) => rule.fromProject !== fromProject || rule.toProject !== toProject) });
}

/**
 * The document with the route's agent or its archive when done changed as `details` says. Only a route with exactly
 * one rule is changed; a change that leaves the agent incomplete is refused.
 */
export function setRouteDetails(
  doc: Settings,
  fromProject: string,
  toProject: string,
  details: Partial<RouteAgent & Pick<PairRule, "archiveWhenDone">>,
): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  const rules = rulesOf(doc, fromProject, toProject);
  if (rules.length === 0) return refused(doc, ROUTE_WRITE_TEXTS.noRoute);
  if (rules.length > 1) return refused(doc, ROUTE_WRITE_TEXTS.twoRules);
  const rule = rules[0]!;
  const next: PairRule = {
    ...rule,
    ...(details.provider === undefined ? {} : { provider: details.provider }),
    ...(details.model === undefined ? {} : { model: details.model }),
    ...(details.mode === undefined ? {} : { mode: details.mode }),
    ...(details.archiveWhenDone === undefined ? {} : { archiveWhenDone: details.archiveWhenDone }),
  };
  if (!completeAgent(next)) return refused(doc, ROUTE_WRITE_TEXTS.incomplete);
  if (next.provider === rule.provider && next.model === rule.model && next.mode === rule.mode && next.archiveWhenDone === rule.archiveWhenDone) {
    return changed(doc);
  }
  return changed({ ...doc, pairs: doc.pairs.map((r) => (r === rule ? next : r)) });
}

/**
 * The document with messages within `projectId` switched `on`: on sets its switch and, without a rule of its own yet,
 * the rule starting `agent` (refused without one); off clears the switch and removes that rule, so no route within it
 * is left that cannot work, and needs no agent.
 */
export function setSameProject(doc: Settings, projectId: string, on: boolean, agent: RouteAgent | null): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (!keptProject(projectId)) return refused(doc, ROUTE_WRITE_TEXTS.badProject);
  if (!on) {
    const switched = Object.hasOwn(doc.allowSameProject, projectId);
    const removed = removeRoute(doc, projectId, projectId).values;
    if (!switched) return changed(removed);
    const { [projectId]: _dropped, ...allowSameProject } = removed.allowSameProject;
    return changed({ ...removed, allowSameProject });
  }
  if (!canAddProject(doc.allowSameProject, projectId)) return refused(doc, ROUTE_WRITE_TEXTS.projectsFull);
  if (agent === null && rulesOf(doc, projectId, projectId).length === 0) return refused(doc, ROUTE_WRITE_TEXTS.incomplete);
  const routed = agent === null ? changed(doc) : setRoute(doc, projectId, projectId, agent);
  if (routed.problem !== null) return routed;
  if (sameProjectAllowed(routed.values, projectId)) return routed;
  return changed({ ...routed.values, allowSameProject: { ...routed.values.allowSameProject, [projectId]: true } });
}

/** The sheet's Approve, a change for `setAgentScheduleRules`: `entry` added to the approved list. */
export const approving =
  (entry: ApprovedProviderMode) =>
  (rules: AgentScheduleRules): AgentScheduleRules => ({ ...rules, allowed: [...rules.allowed, entry] });

/** The sheet's Remove, a change for `setAgentScheduleRules`: the approved list without `entry`, every copy of it (`approvalKey`). */
export const unapproving =
  (entry: ApprovedProviderMode) =>
  (rules: AgentScheduleRules): AgentScheduleRules => ({ ...rules, allowed: rules.allowed.filter((other) => approvalKey(other) !== approvalKey(entry)) });

/** Whether `after` holds an approval more than once and more often than `before` does: a copy the change adds (`approvalKey`). */
function addsCopy(before: readonly ApprovedProviderMode[], after: readonly ApprovedProviderMode[]): boolean {
  const counts = (list: readonly ApprovedProviderMode[]) => {
    const count = new Map<string, number>();
    for (const entry of list) count.set(approvalKey(entry), (count.get(approvalKey(entry)) ?? 0) + 1);
    return count;
  };
  const was = counts(before);
  return [...counts(after)].some(([key, times]) => times > Math.max(1, was.get(key) ?? 0));
}

/**
 * The document with `projectId`'s rules for schedules set by agents changed by `change` (applied to the rules saved by
 * then, the defaults without an entry), saved as the schema reads them. Refused when a limit leaves its range, the
 * approved list passes its cap, the change adds an approval the list holds already (as the schema reads it,
 * `approvalKey`), or a new project would pass the record's cap. Only what the change adds is checked for copies, so
 * rules that hold one approval twice can still be changed; they are saved with it once.
 */
export function setAgentScheduleRules(
  doc: Settings,
  projectId: string,
  change: (rules: AgentScheduleRules) => AgentScheduleRules,
): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  if (!keptProject(projectId)) return refused(doc, ROUTE_WRITE_TEXTS.badProject);
  const own = Object.hasOwn(doc.agentSchedules, projectId);
  const before = own ? doc.agentSchedules[projectId]! : AGENT_SCHEDULE_DEFAULTS;
  const after = change(before);
  if (after.allowed.length > MAX_APPROVED) return refused(doc, ROUTE_WRITE_TEXTS.approvedFull);
  const parsed = agentScheduleRulesSchema.safeParse(after);
  if (!parsed.success) return refused(doc, ROUTE_WRITE_TEXTS.bounds);
  if (addsCopy(before.allowed, after.allowed)) return refused(doc, ROUTE_WRITE_TEXTS.approvedTwice);
  if (sameData(parsed.data, before)) return changed(doc);
  if (!canAddProject(doc.agentSchedules, projectId)) return refused(doc, ROUTE_WRITE_TEXTS.projectsFull);
  return changed({ ...doc, agentSchedules: { ...doc.agentSchedules, [projectId]: parsed.data } });
}

/**
 * The document without anything for `projectId`: its routes from and to it, its switch for messages within it and its
 * rules for schedules set by agents, in one save (Switchboard's Remove of a removed project). Nothing else changes.
 */
export function withoutProject(doc: Settings, projectId: string): MessagesChange {
  if (doc.activeIn !== "agent-vault") return refused(doc, NOT_HERE);
  const pairs = doc.pairs.filter((rule) => rule.fromProject !== projectId && rule.toProject !== projectId);
  const switched = Object.hasOwn(doc.allowSameProject, projectId);
  const ruled = Object.hasOwn(doc.agentSchedules, projectId);
  if (pairs.length === doc.pairs.length && !switched && !ruled) return changed(doc);
  const { [projectId]: _s, ...allowSameProject } = doc.allowSameProject;
  const { [projectId]: _r, ...agentSchedules } = doc.agentSchedules;
  return changed({ ...doc, pairs, allowSameProject, agentSchedules });
}
