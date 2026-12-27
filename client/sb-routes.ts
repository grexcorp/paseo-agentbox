import type { JobRead } from "./sb-job-reads";
import type { z } from "zod";
import { isBundleEntry } from "../shared/assignment";
import { assignedServices, type Settings as VaultSettings } from "../shared/settings";
import { bindRetried, type JobStatus, type listenerStatusRpc, type PairNotes } from "../shared/switchboard/rpc";
import { PairIndex, sameProjectAllowed, type PairRule, type Settings } from "../shared/switchboard/settings";
import type { Tone } from "./colors";
import { PHASE_TEXTS, phaseView, type PhaseRoute } from "./sb-phase";
import type { Known } from "./known";
import type { PillWord } from "./ui-texts";

/*
 * The route module: a route's state, in one place for every surface that shows a route. The Messages tab counts the
 * routes, the Connections page draws each and says why one does not work, a project's sheet shows its pill; all hand it
 * the same inputs as they read them (`RouteInputs`) and take every route with its state (`routes`), so none puts a
 * route's inputs together on its own. Pure, for the tests; names and fixed words only, never an address or a port of
 * the listener.
 */

export type ListenerStatus = z.output<typeof listenerStatusRpc.output>;

/**
 * How the listener's answer stands to what the saved document asks for: listening on its listen address and port
 * (`matches`); not yet what it asks and still changing by itself (`moving`: not known yet, listening elsewhere or
 * though the document asks for no listener, off or not here though it asks for one, or an answer from before its
 * address and port were set), since the part applies a saved change a moment later; a failed bind the part tries
 * again until it binds (`bindRetried`), or a failed read of the document it repeats (both `retrying`); or not listening, as the document asks or for a reason that lasts
 * until something is changed (`settled`), which the answer's line names. The one comparison the checklist, the
 * routes and the reading again go by. `asked`: whether the document asks this plugin for a listener, the job here and
 * messages on (`phaseView`'s `settingsWritable` and `messagesOn`).
 */
export type ListenerFit = "matches" | "moving" | "retrying" | "settled";

export function listenerFit(
  values: Pick<Settings, "listenAddress" | "listenPort">,
  listener: ListenerStatus,
  on: boolean,
): ListenerFit {
  if (listener.state === "pending") return "moving";
  const { listenAddress, listenPort } = values;
  const asked = on && listenAddress !== null && listenAddress !== "" && listenPort !== null;
  if (listener.state === "listening")
    return asked && listener.address === listenAddress && listener.port === listenPort ? "matches" : "moving";
  if (!asked) return "settled";
  if (listener.state !== "not-listening" || listener.reason === "missing") return "moving";
  const retried =
    listener.reason === "settings-unread" || (listener.reason === "bind-failed" && bindRetried(listener.code));
  return retried ? "retrying" : "settled";
}

/**
 * Why a listener read does not receive, as the checklist and the Messages tile tell it: its port or address missing,
 * refused (the address or the port), an address the host does not have yet (which the part tries again, `bindRetried`),
 * another failed bind, or another reason; null unless it is not listening.
 */
export type ListenerTrouble = "missing" | "refused" | "no-address" | "bind-failed" | "other";

export function listenerTrouble(listener: ListenerStatus): ListenerTrouble | null {
  if (listener.state !== "not-listening") return null;
  switch (listener.reason) {
    case "missing":
      return "missing";
    case "bind-failed":
      return listener.code === "EADDRNOTAVAIL" ? "no-address" : "bind-failed";
    case "address":
    case "port":
      return "refused";
    default:
      return "other";
  }
}

/** The fixed line the part gives for the listener (`listenerStatusRpc`), as the Messages tab shows it. */
export function listenerLine(listener: ListenerStatus): string {
  return listener.text;
}

/** Why a route does not work, besides the notes the server found on its rule. */
export const ROUTE_TEXTS = {
  off: PHASE_TEXTS.messagesOff,
  within: "Messages within the project are turned off.",
  twoRules: "This route has more than one rule, so none applies; remove one.",
  incomplete: "The rule of this route is incomplete.",
  notReceived: "Messages aren't received now.",
  /** A project of the route without the messages service: its agents can't reach the listener. */
  lacking: (project: string, service: string) =>
    `${project} doesn't have the ${service} service, so its agents can't send or answer messages.`,
} as const;

/**
 * A read a route's state needs besides the messages document, in the order a route's state checks them; first of all
 * where the job is (`jobStatus`), which the one table words (`phaseView`).
 */
export type RouteRead = "jobStatus" | "listener" | "notes" | "services";

/** What a route's state can be: a closed set, which a surface decides by; its word and tone are `ROUTE_LOOKS`'. */
export type RouteKey = "working" | "not-working" | "off" | "checking" | "unknown";

/**
 * A route's tone and pill per state: one set of words plugin wide, the one table every pill and count shows. A route
 * that works has no pill, as all that is fine.
 */
export const ROUTE_LOOKS = {
  working: { word: null, tone: "success" },
  "not-working": { word: "Not working", tone: "warning" },
  off: { word: "Off", tone: "muted" },
  checking: { word: "Checking", tone: "muted" },
  unknown: { word: "Not checked", tone: "muted" },
} as const satisfies Readonly<Record<RouteKey, { word: PillWord | null; tone: Tone }>>;

/** A project of a route that doesn't have the messages service, by its ID, with the service's name. */
export interface Lacking {
  id: string;
  service: string;
}

/**
 * A route's state: its key, with its word and tone from `ROUTE_LOOKS`, and why, when it does not work; where a project
 * without the messages service is why, also which one (`lacks`), so a row that names a project can say it shorter. A
 * route not checked yet (`checking`) or not checkable (`unknown`) names the read it waits for or lacks (`unread`), so a
 * surface points to the tab that says what is wrong with that read, never to one that cannot.
 */
export type RouteState = { word: PillWord | null; tone: Tone } & (
  | { key: Exclude<RouteKey, "checking" | "unknown">; reason: string | null; lacks?: Lacking }
  | { key: "checking" | "unknown"; reason: null; unread: RouteRead; lacks?: undefined }
);

/** A route's state of `key` with why, worded by the table. */
const said = (key: Exclude<RouteKey, "checking" | "unknown">, reason: string | null): RouteState => ({
  ...ROUTE_LOOKS[key],
  key,
  reason,
});

/** A route not checked yet or not checkable, with the read it waits for or lacks, worded by the table. */
const waiting = (key: "checking" | "unknown", unread: RouteRead): RouteState => ({
  ...ROUTE_LOOKS[key],
  key,
  reason: null,
  unread,
});

/** Every word of a route's pill, so the pill's slot is as wide as the widest. */
export const ROUTE_WORDS: readonly PillWord[] = Object.values(ROUTE_LOOKS).flatMap(({ word }) =>
  word === null ? [] : [word],
);

/**
 * The notes the server found for each rule (by its fields, as the server read the document), with the notes put in a
 * map once (the first entry of a rule's fields counts, as a search from the start finds it), so a view of every route
 * never walks the notes per route.
 */
function notesIndex(notes: Known<PairNotes>): (rule: PairRule) => Known<readonly string[]> {
  if (notes.state !== "read") return () => notes;
  const byRule = new Map<string, readonly string[]>();
  for (const checked of notes.value) {
    const key = ruleKey(checked.rule);
    if (!byRule.has(key))
      byRule.set(
        key,
        checked.notes.map((note) => note.text),
      );
  }
  return (rule) => ({ state: "read", value: byRule.get(ruleKey(rule)) ?? [] });
}

/** The fields a note is found by, as one key; a list, so no text in a field can make two rules one key. */
const ruleKey = (rule: Pick<PairRule, "fromProject" | "toProject" | "provider" | "model" | "mode">): string =>
  JSON.stringify([rule.fromProject, rule.toProject, rule.provider, rule.model, rule.mode]);

/**
 * The routes of the messages document, each by its first rule, keyed `from>to`: two rules for one pair are one route
 * (which does not work), and a rule without a project at one end is no route. What both tabs count
 * and show routes by.
 */
export function routeRules(values: Pick<Settings, "pairs">): Map<string, PairRule> {
  const first = new Map<string, PairRule>();
  for (const rule of values.pairs) {
    if (rule.fromProject === "" || rule.toProject === "") continue;
    const key = `${rule.fromProject}>${rule.toProject}`;
    if (!first.has(key)) first.set(key, rule);
  }
  return first;
}

/** What a route's state reads besides the document, put together for every route alike by `routes`. */
interface RouteReads {
  /**
   * Every route's pill while the job is not here, as the one table words it (`phaseView(...).routes`); null while the
   * document's writes are taken, when each route says its own state.
   */
  away: PhaseRoute | null;
  /** Whether messages are on, as the phase reads the switch (`messagesOn`). */
  messagesOn: boolean;
  listener: Known<ListenerStatus>;
  notes: Known<readonly string[]>;
  /**
   * Which services the route's projects have: the Agent Vault document as the tab read it, and a project's name for
   * the reason. While it is still read or can't be read, a route with a messages service chosen is Checking or
   * Unknown. Required, so every tab that shows a route decides it alike.
   */
  services: Known<RouteServices>;
}

interface RouteServices {
  vault: VaultSettings;
  /** A project's name in the reason: its title where the tab knows it. */
  nameOf: (id: string) => string;
}

/**
 * A project of `rule` whose entries name neither the messages service nor a bundle (which may hold it: the bundles'
 * services are not read here), with the service's name; null when none does or no messages service is chosen.
 */
function lackingOf(values: Settings, rule: PairRule, { vault }: RouteServices): Lacking | null {
  const service = values.messagesService;
  if (service === null) return null;
  for (const id of new Set([rule.fromProject, rule.toProject]))
    if (lacksService(vault, id, service)) return { id, service };
  return null;
}

/**
 * Whether `projectId`'s entries name neither `service` nor a bundle (which may hold it: the bundles' services are not
 * read here): the one test of a project lacking the messages service, for a route's state and the sheet's Add the
 * Service.
 */
export function lacksService(vault: VaultSettings, projectId: string, service: string): boolean {
  return !assignedServices(vault, projectId).some((e) => e === service || isBundleEntry(e));
}

/**
 * Whether `rule` works now (Switchboard's `pairRuleState`): the job here (while it is not, the phase's pill, `away`,
 * comes first, messages on or off), messages on, the rule the one that allows its route (`pairRule`, the own-project
 * switch included), the listener listening on the saved address and port (`listenerFit`), no note on the rule (a
 * removed project is the server's note) and both its projects with the messages service. What is still read or can't
 * be read never counts as working. `pairs`: the rules of `values` per pair, made once per view by a caller that asks for
 * every route.
 */
function routeState(
  values: Settings,
  rule: PairRule,
  reads: RouteReads,
  pairs: PairIndex = new PairIndex(values),
): RouteState {
  const R = ROUTE_TEXTS;
  const notWorking = (reason: string): RouteState => said("not-working", reason);
  const { away } = reads;
  if (away !== null) return away.key === "off" ? said("off", away.reason) : waiting(away.key, "jobStatus");
  if (!reads.messagesOn) return said("off", R.off);
  const { fromProject, toProject } = rule;
  if (fromProject === toProject && !sameProjectAllowed(values, fromProject)) return notWorking(R.within);
  if (pairs.pairRule(fromProject, toProject) === null) {
    return notWorking(pairs.rulesOf(fromProject, toProject).length > 1 ? R.twoRules : R.incomplete);
  }
  const { listener, notes } = reads;
  // The Agent Vault document is needed only to check a chosen messages service.
  const services: Known<RouteServices | null> =
    values.messagesService === null ? { state: "read", value: null } : reads.services;
  /** The first read in that state, called only when one is. */
  const first = (state: "reading" | "failed"): RouteRead =>
    listener.state === state ? "listener" : notes.state === state ? "notes" : "services";
  if (listener.state === "reading" || notes.state === "reading" || services.state === "reading")
    return waiting("checking", first("reading"));
  if (listener.state === "failed" || notes.state === "failed" || services.state === "failed")
    return waiting("unknown", first("failed"));
  // Not yet what the document asks (not known yet, or a change the part applies a moment later): as still read.
  const fit = listenerFit(values, listener.value, true);
  if (fit === "moving") return waiting("checking", "listener");
  if (fit !== "matches") return notWorking(R.notReceived);
  if (notes.value.length > 0) return notWorking(notes.value[0]!);
  const lacks = services.value === null ? null : lackingOf(values, rule, services.value);
  if (lacks !== null) {
    const reason = R.lacking(services.value!.nameOf(lacks.id), lacks.service);
    return { ...ROUTE_LOOKS["not-working"], key: "not-working", reason, lacks };
  }
  return said("working", null);
}

/** Everything a route's state reads, each as the tab read it. */
export interface RouteInputs {
  /** The messages document, which holds the rules. */
  messages: Settings;
  /** Where the job is, as the part says it; read only through `phaseView`. */
  jobStatus: Known<JobRead>;
  /** The listener's state (`agentbox.sb.listener.status`). */
  listener: Known<ListenerStatus>;
  /** The notes on the pair rules (`agentbox.sb.pair-notes`). */
  notes: Known<PairNotes>;
  /** The Agent Vault document, for whether a route's projects have the messages service. */
  vault: Known<VaultSettings>;
  /**
   * A project's name in a reason (a project that lacks the messages service): its title where the tab knows it, else
   * its ID. Words only: it decides no state.
   */
  nameOf?: (id: string) => string;
}

/** A route of the messages document with its state: its key `FROM>TO` and its first rule (`routeRules`). */
export interface Route {
  key: string;
  rule: PairRule;
  state: RouteState;
}

/**
 * Every route of the messages document once (`routeRules`), in the document's order, each with its state: the one
 * answer every tab shows a route by. While the job is not here every route says the phase's pill (`phaseView`); the
 * rules per pair and the notes per rule are found through maps made once, so all routes cost one pass.
 */
export function routes(inputs: RouteInputs): Route[] {
  const { messages, vault } = inputs;
  const nameOf = inputs.nameOf ?? ((id: string) => id);
  const { routes: away, messagesOn } = phaseView(messages, inputs.jobStatus);
  const services: Known<RouteServices> =
    vault.state === "read" ? { state: "read", value: { vault: vault.value, nameOf } } : vault;
  const pairs = new PairIndex(messages);
  const notesFor = notesIndex(inputs.notes);
  return [...routeRules(messages)].map(([key, rule]) => ({
    key,
    rule,
    state: routeState(
      messages,
      rule,
      { away, messagesOn, listener: inputs.listener, notes: notesFor(rule), services },
      pairs,
    ),
  }));
}

/**
 * The read that keeps routes from being checked: the one an Unknown route lacks (the reads are the same for every route,
 * so the first says it), or null when every route is checked. The one answer both tabs point by.
 */
export function uncheckedBy(states: readonly RouteState[]): RouteRead | null {
  for (const s of states) if (s.key === "unknown") return s.unread;
  return null;
}
