import type { JobRead } from "./sb-job-reads";
import type { z } from "zod";
import type { CatalogResult } from "../shared/rpc";
import type { Settings as VaultSettings } from "../shared/settings";
import {
  PORT_RETRY_MS,
  type PairNotes,
  type ScheduleListRow,
  type ThreadRow,
  type tokenStatusRpc,
} from "../shared/switchboard/rpc";
import {
  agentScheduleRules,
  agentUrl,
  LISTEN_PORT_MAX,
  RATE_LIMIT_DEFAULT,
  type Settings,
} from "../shared/switchboard/settings";
import type { Tone } from "./colors";
import { asksToConnect, listedServices } from "./connection-state";
import { CONNECTION_TEXTS } from "./connections-texts";
import { count } from "./count";
import { PHASE_TEXTS, phaseView, type PhaseKey, type PhaseView } from "./sb-phase";
import type { Known, KnownState } from "./known";
import type { LeadTone, RowLine } from "./list";
import { tabTitle } from "./nav";
import {
  doubtsFirst,
  RUNS_TEXTS,
  runsDoc,
  scheduleDoubt,
  scheduleEnabled,
  scheduleWaiting,
  unlistedIds,
  type ScheduleList,
} from "./sb-runs-view";
import { openThread } from "./sb-threads-view";
import {
  listenerFit,
  listenerLine,
  listenerTrouble,
  ROUTE_TEXTS,
  routeRules,
  routes,
  uncheckedBy,
  type ListenerStatus,
  type RouteState,
} from "./sb-routes";
import { SAVE_TEXTS, SUMMARY_TEXTS, type PillWord } from "./ui-texts";

/*
 * What the Messages tab shows (client/sb-messages-screen.tsx), and the Overview's tiles of Scheduled runs and Messages,
 * without React: the switch, what messages still need (Switchboard's checklist, of which only the open points show), the
 * whole job in Settings, and its overview tiles (what the tab writes, the form that turns messages on and the typed
 * fields: client/sb-messages-edits.ts). An open point says what to do in plain words, never an address; the secret is
 * never shown or sent back, only whether one is stored.
 */

export type { ListenerStatus };
export type TokenStatus = z.output<typeof tokenStatusRpc.output>;

/** How soon the part takes the job once the listen port is free: as often as it tries the port. */
const WITHIN_RETRY = `within ${PORT_RETRY_MS / 1000} seconds`;

const SERVICE_IS = "The Agent Vault service through which agents send messages";
const SECRET_UNREAD = "Whether one is stored can't be read right now";
const SECRET_UNUSABLE = "The plugin's private folder can't be used; the plugin log says why";
const LOG_SAYS_WHY = "The plugin log says why";
const OTHER_LISTENER = "Set another listen address or port";
const NO_SECRET_CHECK = "The secret can't be checked";
const JOB_UNREAD = "Where this job is can't be read";
/** How many routes work, the same on the tab and on its tile. */
const routesWork = (working: number, all: number) =>
  working < all ? `${working} of ${all} routes work` : all === 1 ? "1 route works" : `${all} routes work`;

/** Every text of the tab and of its Overview tiles, in one place. */
export const MESSAGES_TEXTS = {
  intro:
    "Lets agents in projects that run apart message each other and set up their own schedules, through Agent Vault.",
  /** The info sign after the list's title, behind which `intro` stands. */
  about: "What Messages Does",
  status: "Status",
  unreadSettings:
    "The messages settings can't be read right now. Read them again; if that doesn't help, the plugin log says why.",
  reload: "Reload",
  switch: {
    label: "Messages between projects",
    on: `${tabTitle("connections")} says which project may message which`,
    off: "Agents can't message other projects; your settings stay",
    /** On while the form still asks for something messages can't do without. */
    unfinished: "On, but not everything is set up",
    /** While the whole job is turned off, the switch turns on all of it. */
    jobOff: "Scheduled runs and threads are off too; this turns all of it on",
  },
  /** The form shown while something messages can't do without is missing. */
  turnOn: {
    title: "Set up messages",
    /** Beside its button (`turnOnLine`). */
    does: {
      messages: "Checks all four, then turns messages on",
      all: "Checks all four, then turns on messages, scheduled runs and threads",
      on: "Checks all four, then saves them; messages stay on",
    },
    button: "Turn On",
    working: "Turning On…",
    missing: {
      listenAddress: "One IP address of this computer, never 0.0.0.0",
      listenPort: `A whole number from 1 to ${LISTEN_PORT_MAX}`,
      secret: "Type the secret Agent Vault adds to every request",
      messagesService: "Choose the service through which agents send messages",
    },
  },
  /** The whole job, the last row of Settings. */
  job: {
    label: "Messages, scheduled runs and threads",
    on: "Turn Off stops all three; your settings stay",
    off: "All three are off; your settings stay",
    unread: JOB_UNREAD,
    actions: { "turn-on": "Turn On", "turn-off": "Turn Off" },
  },
  /** What messages need: what an open point says to do, and the line under it. */
  check: {
    job: {
      unread: { title: JOB_UNREAD, line: LOG_SAYS_WHY },
      keysRefused: {
        title: "Agentbox can't use its keys",
        line: "A restart doesn't help: its keys must be made anew. The plugin log says why.",
      },
    },
    listener: {
      starting: { title: "Free the listen port or set another", line: `Starts ${WITHIN_RETRY} once the port is free` },
      unread: { title: "Messages can't be checked", line: "Whether they are received can't be read right now" },
      missing: { title: "Set the listen address and port", line: "Agent Vault sends messages there" },
      refused: { title: OTHER_LISTENER, line: "The listen address or port isn't accepted" },
      "no-address": {
        title: "Connect the listen address or change it",
        line: `Starts ${WITHIN_RETRY} once this computer has it, such as by a tunnel`,
      },
      "bind-failed": {
        title: OTHER_LISTENER,
        line: "They can't be used now, for example because the port is taken",
      },
      other: { title: "Messages can't be received", line: LOG_SAYS_WHY },
    },
    address: {
      todo: { title: "Set the address for agents", line: "The saved address isn't one agents can send to" },
    },
    token: {
      todo: { title: "Store the secret", line: "Give Agent Vault the same one for the messages service" },
      unusable: { title: NO_SECRET_CHECK, line: SECRET_UNUSABLE },
      unread: { title: NO_SECRET_CHECK, line: SECRET_UNREAD },
    },
    routes: {
      none: { title: "Allow one project to message another", line: "No project may message another yet" },
      some: "Check the routes that don't work",
      work: routesWork,
      /** Why the routes can't be checked, by the read that keeps them from it and has no row of its own (`uncheckedBy`). */
      unread: {
        title: "The routes can't be checked",
        notes: "Paseo's projects and providers can't be read right now",
        /** That tab says what is wrong: the row leads there. */
        services: "The Agent Vault settings can't be read right now",
      },
    },
    service: {
      todo: { title: "Choose the messages service", line: SERVICE_IS },
      gone: {
        title: "Choose another messages service",
        line: (name: string) => `${name} isn't among Agent Vault's services anymore`,
      },
      unread: "The messages service can't be checked",
    },
    /** One row while nothing is open yet but something is still read. */
    checking: "What messages need",
    /** The one row once nothing is open, and what it opens. */
    works: {
      title: "Everything works",
      facts: {
        listener: "Receives messages",
        address: "Agents send to",
        token: "Secret",
        routes: "Routes",
        service: "Messages service",
      },
    },
    buttons: { set: "Set…", choose: "Choose…", again: "Try Again" },
  },
  route: ROUTE_TEXTS,
  tile: {
    checking: SUMMARY_TEXTS.checking,
    unreadSettings: "The messages settings can't be read; the Messages tab says more",
    off: PHASE_TEXTS.optional,
    listUnread: RUNS_TEXTS.unreadSummary,
    noSchedule: "No schedule is tidied up yet",
    tidied: (n: number) => `Tidies up ${count(n, "schedule")}`,
    oneLooks: (tidied: string, name: string) => `${tidied} · "${name}" needs a look`,
    looks: (tidied: string, n: number) => `${tidied} · ${n} ${n === 1 ? "needs" : "need"} a look`,
    oneWaits: (tidied: string, name: string) => `${tidied} · "${name}" waits for first run`,
    waits: (tidied: string, n: number) => `${tidied} · ${n} ${n === 1 ? "waits" : "wait"} for first run`,
    notReceived: "Set up, but messages aren't received",
    unknown: "Could not check everything",
    lastStep: (step: string) => `Not finished. Last step: ${step}.`,
    nextOnly: (step: string) => `Not finished. Next: ${step}.`,
    nextStep: (step: string, more: number) => `Not finished. Next: ${step}, then ${more} more.`,
    /** After one of these while Agent Vault isn't set up: messages go through it, so without it they are only in the way. */
    noVault: "No Agent Vault? Turn it off.",
    step: {
      listener: "set where messages are received",
      address: "tell agents where to send messages",
      token: "store the secret Agent Vault sends",
      routes: "allow one project to message another",
      service: "choose the messages service",
    },
    routes: routesWork,
    threads: (open: number) => (open === 1 ? "1 open thread" : `${open} open threads`),
    agentSchedules: (projects: number) => `schedules set by agents in ${count(projects, "project")}`,
  },
  settings: {
    title: "Settings",
    line: "Address, port, secret, service and push language",
    /** Beside the form, which holds the other fields. */
    rest: "Address for agents, requests per hour and push language",
    /** While the whole job is off: the other tabs lead here for it. */
    jobOff: "Scheduled runs and threads are off; turn them on here",
    listener: "Listener",
    listenerUnread: "Its state can't be read right now",
  },
  fields: {
    listenAddress: {
      label: "Listen address",
      hint: "127.0.0.1 if Agent Vault's proxy runs here, else one in an encrypted tunnel",
      placeholder: "e.g. 127.0.0.1",
    },
    listenPort: {
      label: "Listen port",
      hint: "A free port of this computer; Agent Vault sends messages to it",
      placeholder: "e.g. 8787",
    },
    agentAddress: {
      label: "Address for agents",
      hint: "Where agents send through Agent Vault; empty means the listen address and port",
      placeholder: "e.g. http://192.0.2.10:8787",
    },
    rateLimitPerHour: {
      label: "Requests per hour",
      hint: `Per project, refused ones included; ${RATE_LIMIT_DEFAULT} by default`,
      placeholder: `e.g. ${RATE_LIMIT_DEFAULT}`,
    },
  },
  /** The dialogs that an open point's *Set…* opens. */
  dialogs: { listen: "Set the Listen Address and Port", agents: "Set the Address for Agents" },
  token: {
    label: "Secret",
    hint: "The one Agent Vault adds to every request. Only a fingerprint is kept here.",
    /** Where one is stored already and the form needs none. */
    keep: "Stored. Leave it empty to keep it, or type a new one.",
    /** *Generate* and what stands in the field's place then. */
    generate: "Generate",
    made: "Shown only now. Add it to the messages service in Infisical too.",
    copy: "Copy",
    clear: "Clear",
    copied: "Secret copied",
    notCopied: "The secret couldn't be copied. Select it and copy it yourself.",
    stored: "Stored; only its fingerprint is kept",
    unset: "Not stored",
    unread: SECRET_UNREAD,
    unusable: SECRET_UNUSABLE,
    set: "Set…",
    replace: "Replace…",
    dialog: {
      set: "Store the Secret",
      replace: "Replace the Secret",
      text: "Give Agent Vault the same one for the messages service. Until it has it, every message is refused.",
      send: "Store",
      sending: "Storing…",
    },
    notStored: "The secret couldn't be stored.",
  },
  service: {
    label: "Messages service",
    hint: SERVICE_IS,
    hintSaves: "Agents send messages through it; saves right away",
    none: "None",
    notListed: (name: string) => `${name} (not in the list)`,
    /** In the choice's place where there is no list to choose from. */
    notConnected: "Agent Vault isn't connected yet; its services show here once it is",
    unread: "Agent Vault's service list can't be read right now",
    empty: "Agent Vault has no services yet",
    dialog: { title: "Choose the Messages Service", choose: "Choose" },
  },
  language: {
    label: "Language of push texts",
    hint: "For pushes about scheduled runs and agents' new schedules; saves right away",
    options: { en: "English", de: "Deutsch" },
  },
} as const;

// ---- the switch, and the whole job ------------------------------------------------------------------------------

/** The switch Messages between projects (`messagesSwitchView`). */
export interface SwitchView {
  on: boolean;
  line: string;
  /** False while the document turns the job off and where it is is still read or can't be read: nothing is offered then. */
  usable: boolean;
}

/**
 * The switch Messages between projects: on while the job is here and the document has messages on. Where the job is
 * turned off it turns on all of it (`switchMessages` in client/sb-messages-edits.ts), and says so; on while something
 * they can't do without is missing (`lacking`), it says that.
 */
export function messagesSwitchView(
  values: Pick<Settings, "activeIn" | "stage2Enabled">,
  status: Known<JobRead>,
  lacking = false,
): SwitchView {
  const { key, settingsWritable, messagesOn } = phaseView(values, status);
  const S = MESSAGES_TEXTS.switch;
  return {
    on: settingsWritable && messagesOn,
    line: !settingsWritable ? S.jobOff : !messagesOn ? S.off : lacking ? S.unfinished : S.on,
    usable: settingsWritable || key === "fresh",
  };
}

/** What a press on the form's Turn On does, said beside it: all that it turns on, and what is on already. */
export function turnOnLine(values: Pick<Settings, "activeIn" | "stage2Enabled">, status: Known<JobRead>): string {
  const { settingsWritable, messagesOn } = phaseView(values, status);
  const { all, messages, on } = MESSAGES_TEXTS.turnOn.does;
  return !settingsWritable ? all : messagesOn ? on : messages;
}

/**
 * The quiet line of the row Settings: that something typed in it is not saved, else that the whole job is off and turned
 * on in it, else what it holds (`form`: beside the form, which holds the rest).
 */
export function settingsLine(
  values: Pick<Settings, "activeIn" | "stage2Enabled">,
  status: Known<JobRead>,
  { unsaved, form }: { unsaved: boolean; form: boolean },
): RowLine {
  const S = MESSAGES_TEXTS.settings;
  const text = form ? S.rest : S.line;
  if (unsaved) return { look: SAVE_TEXTS.unsaved, text };
  return phaseView(values, status).key === "fresh" ? { look: S.jobOff } : { text };
}

/** What the button of the whole job's row does: a write of the document (`switchTo`, `turnOff`). */
export type JobAction = keyof typeof MESSAGES_TEXTS.job.actions;

/**
 * The whole job (messages, scheduled runs and threads), the last row of Settings: Turn Off in every phase in which the
 * document gives the job here, Turn On while it is turned off, and no button while where it is is read or can't be read.
 */
export function wholeJobView(
  values: Pick<Settings, "activeIn" | "stage2Enabled">,
  status: Known<JobRead>,
): { line: string; action: JobAction | null } {
  const J = MESSAGES_TEXTS.job;
  switch (phaseView(values, status).key) {
    case "reading":
      return { line: SUMMARY_TEXTS.checking, action: null };
    case "failed":
      return { line: J.unread, action: null };
    case "fresh":
      return { line: J.off, action: "turn-on" };
    case "starting":
    case "keys-refused":
    case "done":
      return { line: J.on, action: "turn-off" };
  }
}

// ---- routes ----------------------------------------------------------------------------------------------------

export type { RouteState } from "./sb-routes";

// ---- what messages need ------------------------------------------------------------------------------------------

/** What messages between projects read besides the document, each as the tab read it. */
export interface MessagesReads {
  status: Known<JobRead>;
  listener: Known<ListenerStatus>;
  token: Known<TokenStatus>;
  notes: Known<PairNotes>;
  /** The names of Agent Vault's services (this plugin's catalog). */
  services: Known<readonly string[]>;
  /** The Agent Vault document, for whether a route's projects have the messages service, as Connections checks it. */
  vault: Known<VaultSettings>;
}

/** The names of Agent Vault's services from the plugin's answer; not readable while Agent Vault isn't connected, and why. */
export function serviceNames(catalog: Known<CatalogResult>): Known<readonly string[]> {
  const listed = listedServices(catalog);
  if (listed.state === "read") return { state: "read", value: listed.value.map((service) => service.name) };
  const lacks = catalog.state === "read" && catalog.value.configProblems.length > 0;
  return listed.state === "failed" && lacks ? { state: "failed", error: MESSAGES_TEXTS.service.notConnected } : listed;
}

/** Why there is no list to choose the messages service from, or null: Agent Vault says more (*Open in Agent Vault*). */
export function noServices(services: Known<readonly string[]>): string | null {
  if (services.state === "failed") return services.error ?? MESSAGES_TEXTS.service.unread;
  return services.state === "read" && services.value.length === 0 ? MESSAGES_TEXTS.service.empty : null;
}

/** What the button of an open point does: a dialog of this tab, another tab, the whole job turned off, or reading again. */
export type NeedDoes =
  | { kind: "set"; what: "listen" | "agents" | "secret" | "service" }
  | { kind: "tab"; tab: "connections" | "vault" }
  | { kind: "turn-off" }
  | { kind: "again" };

export interface NeedButton {
  label: string;
  does: NeedDoes;
}

/** An open point: what to do or what can't be told, the line under it, and the one button that does something about it. */
export interface OpenPoint {
  tone: LeadTone;
  title: string;
  line: string;
  /** The part is at it by itself: its line starts with a spinner. */
  busy?: boolean;
  /** The form that turns messages on asks for it at a field of its own. */
  inForm?: boolean;
  button: NeedButton;
}

export type CheckStep = "listener" | "address" | "token" | "routes" | "service";
export type CheckState = "done" | "todo" | "waiting" | "checking" | "unknown";

/** One thing messages need: done, to do, waiting for something else, still read or unknown. */
export interface CheckItem {
  step: CheckStep;
  state: CheckState;
  /** What stands under it: what to do, what can't be told, or how many routes work; never an address. */
  hint: string | null;
  /** What the tab shows of it: null while it is done or still read, and where another point or the job's row says why. */
  open: OpenPoint | null;
}

const B = MESSAGES_TEXTS.check.buttons;
const set = (what: Extract<NeedDoes, { kind: "set" }>["what"]): NeedButton => ({
  label: what === "service" ? B.choose : B.set,
  does: { kind: "set", what },
});
const openTab = (tab: Extract<NeedDoes, { kind: "tab" }>["tab"]): NeedButton => ({
  label: CONNECTION_TEXTS.openIn(tab),
  does: { kind: "tab", tab },
});
const AGAIN: NeedButton = { label: B.again, does: { kind: "again" } };
const TURN_OFF: NeedButton = { label: MESSAGES_TEXTS.job.actions["turn-off"], does: { kind: "turn-off" } };

/** What an item is, without which one it is. */
type Judged = Omit<CheckItem, "step">;

const DONE: Judged = { state: "done", hint: null, open: null };
const CHECKING: Judged = { state: "checking", hint: null, open: null };
/** What another point has to be done for first: that one shows. */
const WAITING: Judged = { state: "waiting", hint: null, open: null };
/** Something to do, or something not known: with its own point on the tab. */
const point = (state: "todo" | "unknown", open: Omit<OpenPoint, "tone">, tone: LeadTone = "warning"): Judged => ({
  state,
  hint: open.line,
  open: { tone: state === "unknown" ? "muted" : tone, ...open },
});

/**
 * The routes' states under `values` and `reads`, from the route module with the inputs Connections hands it too (a
 * project there by its title, here by its ID): one per route (`routeRules`), so both tabs count the same routes.
 */
export function routeStates(values: Settings, reads: MessagesReads): RouteState[] {
  const { status: jobStatus, listener, notes, vault } = reads;
  return routes({ messages: values, jobStatus, listener, notes, vault }).map((route) => route.state);
}

/**
 * Where the job is, as the checklist needs it: from the status once read; while it is read or can't be, `done` where the
 * document gives the job here (the listener's own read then says what is received), else still read or not known.
 */
function phaseFor(values: Settings, status: Known<JobRead>): PhaseKey {
  const { key, settingsWritable } = phaseView(values, status);
  if (key !== "reading" && key !== "failed") return key;
  return settingsWritable ? "done" : key;
}

/** What waits for where the job is: while that can't be read the job's own row says so (`jobPoint`). */
function withoutJob(phase: Exclude<PhaseKey, "done">): Judged {
  if (phase === "reading") return CHECKING;
  return phase === "failed" ? { state: "unknown", hint: PHASE_TEXTS.unread, open: null } : WAITING;
}

/** Whether messages are received, while they are on. */
function listenerItem(values: Settings, phase: PhaseKey, listener: Known<ListenerStatus>): Judged {
  const L = MESSAGES_TEXTS.check.listener;
  // Waiting, not to do: the part starts by itself once the port is free, unless another program keeps it.
  if (phase === "starting")
    return { ...WAITING, open: { tone: "warning", ...L.starting, busy: true, button: set("listen") } };
  if (phase !== "done") return withoutJob(phase);
  if (listener.state === "reading") return CHECKING;
  if (listener.state === "failed") return point("unknown", { ...L.unread, button: AGAIN });
  const fit = listenerFit(values, listener.value, true);
  if (fit === "matches") return DONE;
  if (fit === "moving") return CHECKING;
  const trouble = listenerTrouble(listener.value) ?? "other";
  if (trouble === "missing") return point("todo", { ...L.missing, inForm: true, button: set("listen") });
  if (trouble === "no-address") return point("todo", { ...L[trouble], busy: true, button: set("listen") }, "warning");
  return point("todo", { ...L[trouble], button: trouble === "other" ? AGAIN : set("listen") }, "danger");
}

/** Whether agents know where to send; without an address of their own that is the listen address, the listener's step. */
function addressItem(values: Settings, listener: Judged): Judged {
  if (agentUrl(values) !== null) return DONE;
  if (values.agentAddress === null && listener.state !== "done") return WAITING;
  return point("todo", { ...MESSAGES_TEXTS.check.address.todo, button: set("agents") });
}

/** Whether a secret is stored; while the part can't use its keys the job's own row says why it can't be told. */
function tokenItem(token: Known<TokenStatus>, phase: PhaseKey): Judged {
  const K = MESSAGES_TEXTS.check.token;
  if (token.state === "reading") return CHECKING;
  if (token.state === "failed") return point("unknown", { ...K.unread, button: AGAIN });
  if (token.value.usable)
    return token.value.set ? DONE : point("todo", { ...K.todo, inForm: true, button: set("secret") });
  const unusable = point("unknown", { ...K.unusable, button: AGAIN });
  return phase === "keys-refused" ? { ...unusable, open: null } : unusable;
}

/** Whether every route works, while messages are on and the job is here; `listener`: the listener's item. */
function routesItem(values: Settings, reads: MessagesReads, listener: Judged): Judged {
  const R = MESSAGES_TEXTS.check.routes;
  if (routeRules(values).size === 0) return point("todo", { ...R.none, button: openTab("connections") });
  // No route works while messages are not received: that is the listener's step, not one of the routes.
  if (listener.state === "todo") return WAITING;
  const states = routeStates(values, reads);
  const working = states.filter((s) => s.key === "working").length;
  const line = R.work(working, states.length);
  if (working === states.length) return { ...DONE, hint: line };
  if (states.some((s) => s.key === "checking")) return CHECKING;
  const unchecked = uncheckedBy(states);
  if (unchecked === null) return point("todo", { title: R.some, line, button: openTab("connections") });
  const { title, notes, services } = R.unread;
  if (unchecked === "notes") return point("unknown", { title, line: notes, button: AGAIN });
  if (unchecked === "services") return point("unknown", { title, line: services, button: openTab("vault") });
  // The listener or where the job is can't be read: each has a row of its own.
  return { state: "unknown", hint: null, open: null };
}

/** Whether the messages service is chosen and still one of Agent Vault's. */
function serviceItem(name: string | null, services: Known<readonly string[]>): Judged {
  const V = MESSAGES_TEXTS.check.service;
  const inForm = true;
  if (name === null) return point("todo", { ...V.todo, inForm, button: set("service") });
  if (services.state === "reading") return CHECKING;
  const none = noServices(services);
  if (services.state === "failed") {
    const line = none ?? MESSAGES_TEXTS.service.unread;
    return point("unknown", { title: V.unread, line, inForm, button: openTab("vault") });
  }
  if (services.value.includes(name)) return DONE;
  // With nothing to choose from, Agent Vault is where it goes on.
  const button = none === null ? set("service") : openTab("vault");
  return point("todo", { title: V.gone.title, line: V.gone.line(name), inForm, button });
}

/**
 * What messages between projects need, as a checklist: receiving messages, an address for agents, the secret stored,
 * every route working and the messages service chosen. Each item to do says so in plain words, never an address or the
 * secret; what needs messages on, or the job here, waits while they are not; one still read or unknown never counts as
 * done.
 */
export function checklist(values: Settings, reads: MessagesReads): CheckItem[] {
  const phase = phaseFor(values, reads.status);
  const on = phaseView(values, reads.status).messagesOn;
  const listener = on ? listenerItem(values, phase, reads.listener) : WAITING;
  return [
    { step: "listener", ...listener },
    { step: "address", ...addressItem(values, listener) },
    { step: "token", ...tokenItem(reads.token, phase) },
    {
      step: "routes",
      ...(!on ? WAITING : phase === "done" ? routesItem(values, reads, listener) : withoutJob(phase)),
    },
    { step: "service", ...serviceItem(values.messagesService, reads.services) },
  ];
}

/** A row under the switch: an open point, that something is still read, or once nothing is open, that everything works. */
export interface NeedRow {
  key: string;
  tone: LeadTone | null;
  title: string;
  line: RowLine | null;
  button: NeedButton | null;
  /** The form that turns messages on asks for it at a field of its own. */
  inForm: boolean;
  /** What the row opens: what works, once everything does. */
  facts: readonly { label: string; value: string }[] | null;
}

const openRow = (key: string, { tone, title, line, busy = false, inForm = false, button }: OpenPoint): NeedRow => ({
  key,
  tone,
  title,
  line: busy ? { state: { word: line, dot: "busy" } } : { text: line },
  button,
  inForm,
  facts: null,
});

/**
 * What is wrong with the job itself, or null: where it is can't be read, or the part can't use its keys. It shows in every
 * state of the tab, also over the form and while messages are off.
 */
export function jobPoint(values: Settings, status: Known<JobRead>): NeedRow | null {
  const J = MESSAGES_TEXTS.check.job;
  const { key } = phaseView(values, status);
  if (key === "failed") return openRow("job", { tone: "muted", ...J.unread, button: AGAIN });
  if (key === "keys-refused") return openRow("job", { tone: "danger", ...J.keysRefused, button: TURN_OFF });
  return null;
}

/**
 * The rows under the switch: the open points alone, each with its button, in the checklist's order; while nothing is open
 * but something is still read, that; and exactly one row once everything works, which is when the Overview's tile says
 * Active. Nothing is asked for while messages are off. Over the form stand those of `besideForm`.
 */
export function needRows(values: Settings, reads: MessagesReads): NeedRow[] {
  const { key, messagesOn, settingsWritable } = phaseView(values, reads.status);
  const job = jobPoint(values, reads.status);
  const rows = job === null ? [] : [job];
  // Without its keys the part does nothing of the rest either.
  if (key === "keys-refused" || !messagesOn || !settingsWritable) return rows;
  const items = checklist(values, reads);
  for (const { step, open } of items) if (open !== null) rows.push(openRow(step, open));
  if (rows.length > 0) return rows;
  const C = MESSAGES_TEXTS.check;
  if (key === "done" && items.every((item) => item.state === "done"))
    return [
      {
        key: "works",
        tone: "success",
        title: C.works.title,
        line: null,
        button: null,
        inForm: false,
        facts: worksFacts(values, reads),
      },
    ];
  const line: RowLine = { state: { word: SUMMARY_TEXTS.checking, dot: "busy" } };
  return [{ key: "checking", tone: null, title: C.checking, line, button: null, inForm: false, facts: null }];
}

/** Of `needRows`, those that stand over the form: the open points but for those the form asks for itself. */
export const besideForm = (rows: readonly NeedRow[]): NeedRow[] =>
  rows.filter(({ button, inForm }) => button !== null && !inForm);

/** The row with the main button: the first that asks for something to be set, here or in another tab. */
export const nextNeed = (rows: readonly NeedRow[]): string | null =>
  rows.find(({ button }) => button?.does.kind === "set" || button?.does.kind === "tab")?.key ?? null;

/** What *Everything works* opens: what each of the points stands at. */
function worksFacts(values: Settings, reads: MessagesReads): NeedRow["facts"] {
  const F = MESSAGES_TEXTS.check.works.facts;
  const all = routeRules(values).size;
  return [
    { label: F.listener, value: reads.listener.state === "read" ? listenerLine(reads.listener.value) : "" },
    { label: F.address, value: agentUrl(values) ?? "" },
    { label: F.token, value: MESSAGES_TEXTS.token.stored },
    { label: F.routes, value: MESSAGES_TEXTS.check.routes.work(all, all) },
    { label: F.service, value: values.messagesService ?? "" },
  ];
}

// ---- whether messages work: one verdict for the tab and the Overview's tile ---------------------------------------

/**
 * Whether messages between projects work, once the job is here: off; set up but not received; steps left; still
 * checked; not to be checked; routes that do not work; or working, which needs every item of the checklist done. The
 * tab's rows (`needRows`) come from the same checklist, so it never says *Everything works* while the Overview says Not
 * set up (docs/classes/state-per-surface.md).
 */
export type MessagesVerdict =
  | { kind: "off" | "not-received" | "checking" | "unknown" }
  /** The next step, and how many items say To do, it included; `last` when everything else is done. */
  | { kind: "steps"; next: CheckStep; left: number; last: boolean }
  | { kind: "routes" | "working"; working: number; all: number };

/** The verdict's pill: the word says it, the colour only repeats it. */
const VERDICT_PILLS: Record<MessagesVerdict["kind"], { tone: Tone; word: PillWord }> = {
  off: { tone: "muted", word: "Off" },
  "not-received": { tone: "danger", word: "Not working" },
  steps: { tone: "pending", word: "Not set up" },
  checking: { tone: "muted", word: "Checking" },
  unknown: { tone: "muted", word: "Not checked" },
  routes: { tone: "warning", word: "Needs a look" },
  working: { tone: "success", word: "Active" },
};

function messagesVerdict(values: Settings, reads: MessagesReads): MessagesVerdict {
  if (!phaseView(values, reads.status).messagesOn) return { kind: "off" };
  const items = checklist(values, reads);
  // A listener with its address and port saved that does not receive was set up and stopped: broken, not unfinished.
  const stopped =
    values.listenAddress !== null &&
    values.listenPort !== null &&
    reads.listener.state === "read" &&
    (listenerTrouble(reads.listener.value) ?? "missing") !== "missing";
  if (stopped) return { kind: "not-received" };
  // Routes that exist and do not work are no next step: once nothing else is left they need a look.
  const todo = items.filter((item) => item.state === "todo");
  const next = todo.find((item) => !(item.step === "routes" && routeRules(values).size > 0));
  if (next !== undefined)
    return {
      kind: "steps",
      next: next.step,
      left: todo.length,
      last: items.filter((item) => item.state !== "done").length === 1,
    };
  if (items.some((item) => item.state === "checking")) return { kind: "checking" };
  if (items.some((item) => item.state === "unknown")) return { kind: "unknown" };
  const states = routeStates(values, reads);
  const working = states.filter((s) => s.key === "working").length;
  return { kind: working === states.length ? "working" : "routes", working, all: states.length };
}

// ---- the Overview tiles -----------------------------------------------------------------------------------------

/** One tile of the Overview for a part of the job: its tab, title, one short line and a pill. */
export interface SbTile {
  id: "runs" | "messages";
  title: string;
  line: string;
  tone: Tone;
  pill: PillWord;
}

/** The tile while this plugin does not do the job, or while where the job is can't be told: the phase's (`phaseView`). */
function phaseTile(id: SbTile["id"], values: Settings, status: Known<JobRead>): SbTile | null {
  const { tiles } = phaseView(values, status);
  return tiles === null ? null : { id, title: tabTitle(id), ...tiles[id] };
}

/**
 * The Scheduled runs tile (Switchboard's `overviewTiles`, its runs part): the schedules tidied up, and those that need
 * a look (a question about a run, or set to tidy up and gone from Paseo) or wait for their first run; the phase's
 * sentence while this plugin does not do the job.
 */
export function runsTile(values: Settings, list: Known<ScheduleList>, status: Known<JobRead>, now: Date): SbTile {
  const T = MESSAGES_TEXTS.tile;
  const phased = phaseTile("runs", values, status);
  if (phased !== null) return phased;
  const tile = (tone: Tone, pill: PillWord, line: string): SbTile => ({
    id: "runs",
    title: tabTitle("runs"),
    line,
    tone,
    pill,
  });
  if (list.state === "reading") return tile("muted", "Checking", T.checking);
  if (list.state === "failed" || !list.value.listed) return tile("danger", "Not working", T.listUnread);
  const rows: readonly ScheduleListRow[] = list.value.schedules;
  // The document's schedules looked up through one map for the whole tile, not walked per schedule Paseo lists.
  const doc = runsDoc(values);
  const enabled = rows.filter((row) => scheduleEnabled(doc, row)).length;
  const doubted = doubtsFirst(doc, rows, now).filter((row) => scheduleDoubt(row, doc, now) !== null);
  const gone = unlistedIds(
    values.schedules.map((s) => s.scheduleId),
    rows,
  ).length;
  const tidied = T.tidied(enabled);
  const looks = doubted.length + gone;
  if (looks > 0) {
    const [only] = doubted;
    return tile(
      "warning",
      RUNS_TEXTS.look.pill,
      looks === 1 && only !== undefined ? T.oneLooks(tidied, only.name ?? only.id) : T.looks(tidied, looks),
    );
  }
  if (enabled === 0) return tile("muted", "Off", T.noSchedule);
  const waiting = rows.filter((row) => scheduleWaiting(row, doc, list.value.runsRead));
  const [first] = waiting;
  if (first === undefined) return tile("success", "Active", tidied);
  return tile(
    "success",
    "Active",
    waiting.length === 1 ? T.oneWaits(tidied, first.name ?? first.id) : T.waits(tidied, waiting.length),
  );
}

/** Both tiles while the messages document is being read or can't be read: no claim beyond that. */
export function unreadTiles(document: Exclude<KnownState, "read">): SbTile[] {
  return (["runs", "messages"] as const).map((id) =>
    document === "reading"
      ? { id, title: tabTitle(id), line: MESSAGES_TEXTS.tile.checking, tone: "muted", pill: "Checking" }
      : { id, title: tabTitle(id), line: MESSAGES_TEXTS.tile.unreadSettings, tone: "danger", pill: "Not working" },
  );
}

/**
 * The Messages tile (Switchboard's `overviewTiles`, its messages, agent schedules and threads parts, in one tile): the
 * phase's sentence while this plugin does not do the job, else the verdict (`messagesVerdict`),
 * with the next step of an unfinished setup, and once the routes are checked the open threads and the projects that
 * allow schedules set by agents.
 */
export function messagesTile(
  values: Settings,
  reads: MessagesReads & { threads: Known<readonly ThreadRow[]> },
): SbTile {
  const phased = phaseTile("messages", values, reads.status);
  if (phased !== null) return phased;
  const verdict = messagesVerdict(values, reads);
  const { tone, word } = VERDICT_PILLS[verdict.kind];
  return {
    id: "messages",
    title: tabTitle("messages"),
    line: verdictLine(verdict, values, reads),
    tone,
    pill: word,
  };
}

/** How many projects have schedules set by agents switched on. */
const agentScheduleProjects = (values: Settings) =>
  Object.keys(values.agentSchedules).filter((id) => agentScheduleRules(values, id) !== null).length;

/** The tile's one line for the verdict. */
function verdictLine(
  verdict: MessagesVerdict,
  values: Settings,
  { vault, threads }: Pick<MessagesReads, "vault"> & { threads: Known<readonly ThreadRow[]> },
): string {
  const T = MESSAGES_TEXTS.tile;
  switch (verdict.kind) {
    case "off":
      return T.off;
    case "not-received":
      return T.notReceived;
    case "steps": {
      const step = T.step[verdict.next];
      const more = verdict.left - 1;
      const said = more > 0 ? T.nextStep(step, more) : verdict.last ? T.lastStep(step) : T.nextOnly(step);
      // By the verdict of the Agent Vault row beside it; while that is not read nothing says it is missing.
      return vault.state === "read" && asksToConnect(vault.value) ? `${said} ${T.noVault}` : said;
    }
    case "checking":
      return T.checking;
    case "unknown":
      return T.unknown;
    case "routes":
    case "working": {
      const parts = [T.routes(verdict.working, verdict.all)];
      const open = threads.state === "read" ? threads.value.filter(openThread).length : 0;
      if (open > 0) parts.push(T.threads(open));
      const allowing = agentScheduleProjects(values);
      if (allowing > 0) parts.push(T.agentSchedules(allowing));
      return parts.join(" · ");
    }
  }
}

// ---- the secret in Settings --------------------------------------------------------------------------------------

/**
 * The secret's row in Settings: only whether one is stored (the RPC answers nothing more), or why that can't be told or
 * no secret can be stored now, and the button that opens the write-only dialog, *Set…* or *Replace…* once one is stored.
 * The dialog can be used only where the phase lets the server take a secret (`tokenWritable`); else it is locked, with
 * the phase's one sentence where the controls above do not say it already.
 */
export function tokenView(
  status: Known<TokenStatus>,
  phase: PhaseView,
): {
  line: string;
  action: typeof MESSAGES_TEXTS.token.set | typeof MESSAGES_TEXTS.token.replace | null;
  writable: boolean;
} {
  const K = MESSAGES_TEXTS.token;
  const writable = phase.tokenWritable;
  if (status.state === "reading") return { line: SUMMARY_TEXTS.checking, action: null, writable };
  if (status.state === "failed") return { line: K.unread, action: null, writable };
  if (!status.value.usable) return { line: K.unusable, action: null, writable };
  const { set: stored } = status.value;
  return {
    line: phase.tokenLocked ?? (stored ? K.stored : K.unset),
    action: stored ? K.replace : K.set,
    writable,
  };
}

// ---- reading again ---------------------------------------------------------------------------------------------

/** How often the listener's state is read again while it differs from what the document asks for. */
export const LISTENER_POLL_MS = 2000;

/**
 * Every how many ms the listener's state is read again, by its comparison with the saved document (`listenerFit`):
 * while it differs and may still change by itself (the part applies a saved change a moment later, so a read made
 * right after it can still answer the old state, and it tries a failed bind again until it binds, `bindRetried`); for a listener
 * not listening, as the document asks or for a lasting reason, once more, so that an answer from before the change
 * does not end it, and no longer once `answers` (the answers read for the document's listener settings) are two or
 * more (counted for the settings as now read, `listenerQuery`); never while listening as the document asks or before
 * a first read. It takes only the document's single fields it reads, no list, so it is no view over one (MT8).
 */
export function listenerPollMs(
  values: Pick<Settings, "activeIn" | "stage2Enabled" | "listenAddress" | "listenPort">,
  status: Known<JobRead>,
  listener: ListenerStatus | undefined,
  answers: number,
): number | false {
  if (listener === undefined) return false;
  // Whether the job is here as the one table says it, which the listener's query key goes by too.
  const phase = phaseView(values, status);
  const fit = listenerFit(values, listener, phase.settingsWritable && phase.messagesOn);
  if (fit === "matches") return false;
  if (fit === "settled") return answers >= 2 ? false : LISTENER_POLL_MS;
  return LISTENER_POLL_MS;
}
