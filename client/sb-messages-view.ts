import type { JobRead } from "./sb-job-reads";
import type { z } from "zod";
import type { Settings as VaultSettings } from "../shared/settings";
import {
  PORT_RETRY_MS,
  type PairNotes,
  type ScheduleListRow,
  type JobStatus,
  type ThreadRow,
  type tokenStatusRpc,
} from "../shared/switchboard/rpc";
import {
  agentScheduleRules,
  agentUrl,
  RATE_LIMIT_DEFAULT,
  type PairRule,
  type Settings,
} from "../shared/switchboard/settings";
import type { Tone } from "./colors";
import { count } from "./count";
import { PHASE_TEXTS, phaseView, type Phase, type PhaseKey, type PhaseView } from "./sb-phase";
import type { Known, KnownState } from "./known";
import { tabTitle, type TabId } from "./nav";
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
  listenerTrouble,
  ROUTE_TEXTS,
  routeRules,
  routes,
  uncheckedBy,
  type ListenerStatus,
  type RouteRead,
  type RouteState,
} from "./sb-routes";
import type { PillWord } from "./ui-texts";

/*
 * What the Messages tab shows (client/sb-messages-screen.tsx), and the Overview's tiles of Scheduled runs and Messages,
 * without React: Switchboard's messages checklist and its overview tiles, with where the job is, in the plugin's look
 * (what the tab writes, the typed listener fields: client/sb-messages-edits.ts). The first level says what
 * messages need in plain words; the listen address, the port and the token's form stand only behind Advanced, and the
 * token is never shown or sent back, only whether one is stored.
 */

export type { ListenerStatus };
export type TokenStatus = z.output<typeof tokenStatusRpc.output>;

/** How soon the part takes the job once the listen port is free: as often as it tries the port. */
const WITHIN_RETRY = `within ${PORT_RETRY_MS / 1000} seconds`;

/** Every text of the tab and of its Overview tiles, in one place. */
export const MESSAGES_TEXTS = {
  intro:
    "Lets agents in projects that run apart message each other and set up their own schedules, through Agent Vault.",
  unreadSettings:
    "The messages settings can't be read right now. Read them again; if that does not help, the plugin log says why.",
  reload: "Reload",
  job: {
    reading: PHASE_TEXTS.reading,
    unread: PHASE_TEXTS.unread,
    fresh: {
      title: "Agentbox can do this job",
      hint: "Turn it on to receive messages and schedules set by agents here.",
    },
    starting: {
      title: "Agentbox is starting this job",
      hint: `It starts once the listen port is free, ${WITHIN_RETRY}. If this stays, another program uses the port: choose another under Advanced.`,
    },
    keysRefused: {
      title: "Agentbox can't use its keys",
      hint: "So it does none of this job, also after a restart, until its keys are made anew. The plugin log says why.",
    },
    done: {
      title: "Agentbox does this job",
      /** The card's sentence by the switch, and what follows it while its pill is not Working (`MessagesVerdict`). */
      on: "Messages between projects are on here.",
      off: "Messages between projects are off here: turn them on below.",
      left: (n: number) => `${count(n, "step")} left, see below.`,
      notReceived: "They aren't received, see below.",
      checking: "Checking the steps below…",
      unknown: "Not everything below could be checked.",
      routes: (working: number, all: number) => `${working} of ${all} routes work.`,
    },
    actions: {
      "turn-on": "Turn On",
      "turn-off": "Turn Off",
    },
    more: {
      turnOff: "Turn off",
      turnOffText: "Agentbox stops this job; your settings stay.",
    },
    switchedToast: "Switched",
  },
  switch: {
    label: "Messages between projects",
    on: "On. Which project may message which is set in Connections.",
    off: "Off. Leave it off without Agent Vault; your settings stay.",
  },
  /** The form shown while something messages can't do without is missing. */
  turnOn: {
    button: "Turn On",
    working: "Turning On…",
    missing: {
      listenAddress: "The IP address of one interface of this computer, never 0.0.0.0.",
      listenPort: "The port Agent Vault sends to.",
      secret: "The secret Agent Vault adds to every request.",
      messagesService: "The Agent Vault service through which agents send messages.",
    },
  },
  checklistTitle: "What it needs",
  check: {
    on: { label: "Switched on", todo: "Turn on Messages between projects above." },
    listener: {
      label: "Receives messages",
      fresh: "Starts once this job is turned on above.",
      starting: "Starts once the listen port is free; see Advanced.",
      keysRefused: "Agentbox can't use its keys; see above.",
      unread: "Whether messages are received can't be read right now.",
      missing: "Set the listen address and port under Advanced.",
      refused: "The listen address or port isn't accepted; see Advanced.",
      bindFailed: "The listen address and port can't be used, for example because the port is taken; see Advanced.",
      other: "Messages can't be received now; the plugin log says why.",
    },
    address: {
      label: "Agents know where to send",
      todo: "Set the listen address and port, or an address for agents, under Advanced.",
    },
    token: {
      label: "Secret shared with Agent Vault",
      todo: "Store it under Advanced, and give Agent Vault the same one.",
      unusable: "The plugin's private folder can't be used; the plugin log says why.",
      unread: "Whether a secret is stored can't be read right now.",
    },
    routes: {
      label: "Every route works",
      notSwitched: "Checked once Agentbox does this job.",
      notReceived: "Checked once messages are received.",
      none: "Allow one project to message another in Connections.",
      /** Why the routes can't be checked, by the read that keeps them from it (`uncheckedBy`). */
      unread: {
        jobStatus: PHASE_TEXTS.unread,
        listener: "Whether messages are received can't be read right now, so the routes can't be checked.",
        notes: "Paseo's projects and providers can't be read right now, so the routes can't be checked.",
        /** That tab says what is wrong: the item leads there. */
        services: "The Agent Vault settings can't be read, so the routes can't be checked.",
      } satisfies Record<RouteRead, string>,
      all: (n: number) => (n === 1 ? "1 route works." : `${n} routes work.`),
      some: (working: number, all: number) => `${working} of ${all} routes work.`,
    },
    service: {
      label: "Messages service chosen",
      todo: "Choose it under Advanced: the Agent Vault service through which agents send messages.",
      gone: (name: string) => `${name} isn't among Agent Vault's services anymore; choose another under Advanced.`,
      unread: "Agent Vault's service list can't be read right now.",
    },
    /** While messages are off, what needs them waits with this one sentence. */
    startsOnceOn: "Starts once Messages between projects is on.",
  },
  route: ROUTE_TEXTS,
  tile: {
    checking: "Checking…",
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
    lastStep: (step: string) => `Not finished. Last step: ${step}. No Agent Vault? Turn it off.`,
    nextOnly: (step: string) => `Not finished. Next: ${step}. No Agent Vault? Turn it off.`,
    nextStep: (step: string, more: number) =>
      `Not finished. Next: ${step}, then ${more} more. No Agent Vault? Turn it off.`,
    step: {
      on: "switch it on",
      listener: "set where messages are received",
      address: "tell agents where to send messages",
      token: "store the secret Agent Vault sends",
      routes: "allow one project to message another",
      service: "choose the messages service",
    },
    routes: (working: number, all: number) =>
      working === all ? (all === 1 ? "1 route works" : `${all} routes work`) : `${working} of ${all} routes work`,
    threads: (open: number) => (open === 1 ? "1 open thread" : `${open} open threads`),
    agentSchedules: (projects: number) => `schedules set by agents in ${count(projects, "project")}`,
  },
  advanced: "Advanced",
  more: "More",
  less: "Less",
  advancedLocked: "Save or discard your changes before you hide them.",
  readAgain: "Read the state again",
  listenerTitle: "Listener",
  listenerStatus: "State",
  listenerUnread: "The listener's state can't be read right now.",
  fields: {
    listenAddress: {
      label: "Listen address",
      hint: "Where Agent Vault reaches this computer. 127.0.0.1 when its proxy runs here; otherwise an address in an encrypted tunnel, never 0.0.0.0.",
      placeholder: "e.g. 127.0.0.1",
    },
    listenPort: { label: "Listen port", hint: "", placeholder: "e.g. 8787" },
    agentAddress: {
      label: "Address for agents",
      hint: "Where agents send through Agent Vault. Empty: the listen address and port.",
      placeholder: "e.g. http://192.0.2.10:8787",
    },
    rateLimitPerHour: {
      label: "Requests per hour",
      hint: `Per project, refused ones included; ${RATE_LIMIT_DEFAULT} by default.`,
      placeholder: `e.g. ${RATE_LIMIT_DEFAULT}`,
    },
  },
  savedRefused: (fields: string) => `Not saved, since it isn't valid: ${fields}.`,
  secretTitle: "Secret",
  token: {
    label: "Service token",
    hint: "A secret Agent Vault adds to every request. Only a fingerprint is kept here; it is never shown again.",
    stored: "Token stored",
    words: { set: "Stored", unset: "Not stored" },
    reading: "Checking…",
    unread: "Whether a secret is stored can't be read right now.",
    unusable: "The plugin's private folder can't be used; the plugin log says why.",
    store: "Store Token",
    replace: "Replace Token",
    input: "New token",
    keep: "Keep the stored token",
    send: "Store",
    sendHint: "Sent to the plugin once; it keeps only a fingerprint.",
    notStored: "The service token could not be stored",
  },
  serviceTitle: "Service and push language",
  service: {
    label: "Messages service",
    hint: "The Agent Vault service through which agents reach the listener. Connections checks each project with a route for it. Saves right away.",
    none: "None",
    notListed: (name: string) => `${name} (not in the list)`,
  },
  language: {
    label: "Language of push texts",
    hint: "For pushes about scheduled runs and new agent schedules. Saves right away.",
    options: { en: "English", de: "Deutsch" },
  },
} as const;

// ---- where the job is ---------------------------------------------------------------------------------------------

/** A button of the card of where the job is: each a write of the document (`switchTo`, `turnOff`). */
export type JobAction = keyof typeof MESSAGES_TEXTS.job.actions;

export interface JobCardView {
  /** Null while the status is read or can't be read: then no button. */
  phase: Phase | null;
  title: string;
  hint: string;
  /** A spinner before the title: the part waits for the listen port. */
  busy: boolean;
  /** The card's buttons, in their order; the last is the main one. */
  actions: JobAction[];
  /** Once the job is here: Off while messages are off, else the verdict on what they need (`messagesVerdict`). */
  pill: { tone: Tone; word: PillWord } | null;
  /** Behind More once the job is here: Turn Off. */
  more: { action: { label: string; value: string; action: JobAction } } | null;
}

/** How many projects have schedules set by agents switched on. */
const agentScheduleProjects = (values: Settings) =>
  Object.keys(values.agentSchedules).filter((id) => agentScheduleRules(values, id) !== null).length;

/** The card of where the job is, as the status RPC answers, under the document as saved now. */
export function jobCardView(values: Settings, reads: MessagesReads): JobCardView {
  const T = MESSAGES_TEXTS.job;
  const empty = { busy: false, actions: [], pill: null, more: null };
  const { key: phase } = phaseView(values, reads.status);
  if (phase === "reading" || phase === "failed")
    return { ...empty, phase: null, title: phase === "reading" ? T.reading : T.unread, hint: "" };
  const view = { ...empty, phase };
  switch (phase) {
    case "fresh":
      return { ...view, ...T.fresh, actions: ["turn-on"] };
    case "starting":
      return { ...view, ...T.starting, busy: true, actions: ["turn-off"] };
    case "keys-refused":
      return { ...view, ...T.keysRefused, actions: ["turn-off"] };
    case "done": {
      const verdict = messagesVerdict(values, reads);
      const rest = verdictSentence(verdict);
      return {
        ...view,
        title: T.done.title,
        hint: verdict.kind === "off" ? T.done.off : rest === null ? T.done.on : `${T.done.on} ${rest}`,
        pill: VERDICT_PILLS[verdict.kind],
        more: { action: { label: T.more.turnOff, value: T.more.turnOffText, action: "turn-off" } },
      };
    }
  }
}

/** What the job card says after "on" while messages do not work: what is left or wrong; null once they do. */
function verdictSentence(verdict: MessagesVerdict): string | null {
  const T = MESSAGES_TEXTS.job.done;
  switch (verdict.kind) {
    case "off":
    case "working":
      return null;
    case "steps":
      return T.left(verdict.left);
    case "not-received":
      return T.notReceived;
    case "checking":
      return T.checking;
    case "unknown":
      return T.unknown;
    case "routes":
      return T.routes(verdict.working, verdict.all);
  }
}

/** The switch Messages between projects: on as the document has it, and its hint, or the phase's while locked. */
export function messagesSwitchView(
  values: Pick<Settings, "activeIn" | "stage2Enabled">,
  status: Known<JobRead>,
): { on: boolean; hint: string } {
  const { locked, messagesOn } = phaseView(values, status);
  const S = MESSAGES_TEXTS.switch;
  return { on: messagesOn, hint: locked ?? (messagesOn ? S.on : S.off) };
}

// ---- routes ----------------------------------------------------------------------------------------------------

export type { RouteState } from "./sb-routes";

// ---- the checklist ---------------------------------------------------------------------------------------------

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

export type CheckStep = "on" | "listener" | "address" | "token" | "routes" | "service";
export type CheckState = "done" | "todo" | "waiting" | "checking" | "unknown";

/** The checklist's pill per state: the word says it, the colour only repeats it. */
export const CHECK_PILLS: Record<CheckState, { tone: Tone; word: PillWord }> = {
  done: { tone: "success", word: "Done" },
  todo: { tone: "warning", word: "To do" },
  waiting: { tone: "muted", word: "Waiting" },
  checking: { tone: "muted", word: "Checking" },
  unknown: { tone: "muted", word: "Unknown" },
};
/** The checklist's pill words, so the pill's slot is as wide as the widest. */
export const CHECK_WORDS: readonly PillWord[] = Object.values(CHECK_PILLS).map((pill) => pill.word);

/** One item of the checklist: done, to do, waiting for something else, still read or unknown; what to do; where it leads. */
export interface CheckItem {
  step: CheckStep;
  label: string;
  state: CheckState;
  hint: string | null;
  /** The tab where it is done or says what is wrong, for a jump at the row's right end. */
  jump: CheckJump | null;
}

/** Every tab a checklist item can lead to, so the jump's slot is as wide as the widest. */
export const CHECK_JUMPS = ["connections", "vault"] as const satisfies readonly TabId[];
export type CheckJump = (typeof CHECK_JUMPS)[number];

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

/** A checklist item that waits for where the job is, while that is still read or can't be read. */
const jobUnknown = (phase: PhaseKey): Pick<CheckItem, "state" | "hint"> | null =>
  phase === "reading"
    ? { state: "checking", hint: null }
    : phase === "failed"
      ? { state: "unknown", hint: PHASE_TEXTS.unread }
      : null;

/** The listener's line in the checklist while the job is here and messages are on. */
function listenerItem(values: Settings, listener: Known<ListenerStatus>): Pick<CheckItem, "state" | "hint"> {
  const L = MESSAGES_TEXTS.check.listener;
  if (listener.state === "reading") return { state: "checking", hint: null };
  if (listener.state === "failed") return { state: "unknown", hint: L.unread };
  const status = listener.value;
  const fit = listenerFit(values, status, true);
  if (fit === "matches") return { state: "done", hint: null };
  if (fit === "moving") return { state: "checking", hint: null };
  const trouble = listenerTrouble(status);
  const hint =
    trouble === "missing"
      ? L.missing
      : trouble === "refused"
        ? L.refused
        : trouble === "bind-failed"
          ? L.bindFailed
          : L.other;
  return { state: "todo", hint };
}

/**
 * What messages between projects need, as a checklist: switched on, receiving messages, an address for agents, the
 * service token stored, every route working and the messages service chosen. Each item not done says what to do in
 * plain words, never an address or the token; what needs messages on waits while they are off, and what needs
 * the job here waits while the job is off or not done yet; one still read or unknown never counts as done.
 */
export function checklist(values: Settings, reads: MessagesReads): CheckItem[] {
  const C = MESSAGES_TEXTS.check;
  const phase = phaseFor(values, reads.status);
  const item = (
    step: CheckStep,
    label: string,
    { state, hint }: Pick<CheckItem, "state" | "hint">,
    jump: CheckJump | null = null,
  ): CheckItem => ({ step, label, state, hint, jump });
  const on = phaseView(values, reads.status).messagesOn;

  const listener = !on
    ? { state: "waiting" as const, hint: C.startsOnceOn }
    : (jobUnknown(phase) ??
      (phase === "fresh"
        ? { state: "waiting" as const, hint: C.listener.fresh }
        : phase === "starting"
          ? { state: "waiting" as const, hint: C.listener.starting }
          : phase === "keys-refused"
            ? { state: "todo" as const, hint: C.listener.keysRefused }
            : listenerItem(values, reads.listener)));

  const token =
    reads.token.state === "reading"
      ? { state: "checking" as const, hint: null }
      : reads.token.state === "failed"
        ? { state: "unknown" as const, hint: C.token.unread }
        : !reads.token.value.usable
          ? { state: "unknown" as const, hint: C.token.unusable }
          : reads.token.value.set
            ? { state: "done" as const, hint: null }
            : { state: "todo" as const, hint: C.token.todo };

  let routes: Pick<CheckItem, "state" | "hint">;
  // Where the routes item leads: to Connections for a route that does not work, to Agent Vault when only its settings
  // keep the routes from being checked.
  let routesJump: CheckJump | null = null;
  if (!on) routes = { state: "waiting", hint: C.startsOnceOn };
  else if (phase !== "done") routes = jobUnknown(phase) ?? { state: "waiting", hint: C.routes.notSwitched };
  else if (routeRules(values).size === 0) routes = { state: "todo", hint: C.routes.none };
  // No route works while messages are not received: that is the listener's step above, not one of the routes.
  else if (listener.state === "todo") routes = { state: "waiting", hint: C.routes.notReceived };
  else {
    const states = routeStates(values, reads);
    const working = states.filter((s) => s.key === "working").length;
    const unchecked = uncheckedBy(states);
    routes =
      working === states.length
        ? { state: "done", hint: C.routes.all(working) }
        : states.some((s) => s.key === "checking")
          ? { state: "checking", hint: null }
          : unchecked !== null
            ? { state: "unknown", hint: C.routes.unread[unchecked] }
            : { state: "todo", hint: C.routes.some(working, states.length) };
    routesJump =
      routes.state === "todo" ? "connections" : routes.state === "unknown" && unchecked === "services" ? "vault" : null;
  }

  const name = values.messagesService;
  const service =
    name === null
      ? { state: "todo" as const, hint: C.service.todo }
      : reads.services.state === "reading"
        ? { state: "checking" as const, hint: null }
        : reads.services.state === "failed"
          ? { state: "unknown" as const, hint: C.service.unread }
          : reads.services.value.includes(name)
            ? { state: "done" as const, hint: null }
            : { state: "todo" as const, hint: C.service.gone(name) };

  return [
    item("on", C.on.label, on ? { state: "done", hint: null } : { state: "todo", hint: C.on.todo }),
    item("listener", C.listener.label, listener),
    item(
      "address",
      C.address.label,
      agentUrl(values) === null ? { state: "todo", hint: C.address.todo } : { state: "done", hint: null },
    ),
    item("token", C.token.label, token),
    item("routes", C.routes.label, routes, routesJump),
    item("service", C.service.label, service),
  ];
}

// ---- whether messages work: one verdict for the tab's card and the Overview's tile -------------------------------

/**
 * Whether messages between projects work, once the job is here: off; set up but not received; steps left; still
 * checked; not to be checked; routes that do not work; or working, which needs every item of the checklist done. The
 * one judgment of it, so the job card never says Working above a step to do while the Overview says Not finished
 * (docs/classes/state-per-surface.md).
 */
export type MessagesVerdict =
  | { kind: "off" | "not-received" | "checking" | "unknown" }
  /** The next step, and how many items say To do, it included; `last` when everything else is done. */
  | { kind: "steps"; next: CheckStep; left: number; last: boolean }
  | { kind: "routes" | "working"; working: number; all: number };

/** The verdict's pill: the word says it, the colour only repeats it. */
const VERDICT_PILLS: Record<MessagesVerdict["kind"], { tone: Tone; word: PillWord }> = {
  off: { tone: "muted", word: "Off" },
  "not-received": { tone: "danger", word: "Problem" },
  steps: { tone: "pending", word: "Not finished" },
  checking: { tone: "muted", word: "Checking" },
  unknown: { tone: "danger", word: "Problem" },
  routes: { tone: "warning", word: "Needs a look" },
  working: { tone: "success", word: "Working" },
};

/** The words of the job card's pill, so its slot is as wide as the widest. */
export const JOB_PILL_WORDS: readonly PillWord[] = [...new Set(Object.values(VERDICT_PILLS).map((pill) => pill.word))];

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
  if (list.state === "failed" || !list.value.listed) return tile("danger", "Problem", T.listUnread);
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
  if (first === undefined) return tile("success", "Working", tidied);
  return tile(
    "muted",
    RUNS_TEXTS.waitsFirstRun,
    waiting.length === 1 ? T.oneWaits(tidied, first.name ?? first.id) : T.waits(tidied, waiting.length),
  );
}

/** Both tiles while the messages document is being read or can't be read: no claim beyond that. */
export function unreadTiles(document: Exclude<KnownState, "read">): SbTile[] {
  return (["runs", "messages"] as const).map((id) =>
    document === "reading"
      ? { id, title: tabTitle(id), line: MESSAGES_TEXTS.tile.checking, tone: "muted", pill: "Checking" }
      : { id, title: tabTitle(id), line: MESSAGES_TEXTS.tile.unreadSettings, tone: "danger", pill: "Problem" },
  );
}

/**
 * The Messages tile (Switchboard's `overviewTiles`, its messages, agent schedules and threads parts, in one tile): the
 * phase's sentence while this plugin does not do the job, else the verdict the tab's job card gives (`messagesVerdict`),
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
    line: verdictLine(verdict, values, reads.threads),
    tone,
    pill: word,
  };
}

/** The tile's one line for the verdict. */
function verdictLine(verdict: MessagesVerdict, values: Settings, threads: Known<readonly ThreadRow[]>): string {
  const T = MESSAGES_TEXTS.tile;
  switch (verdict.kind) {
    case "off":
      return T.off;
    case "not-received":
      return T.notReceived;
    case "steps": {
      const step = T.step[verdict.next];
      const more = verdict.left - 1;
      return more > 0 ? T.nextStep(step, more) : verdict.last ? T.lastStep(step) : T.nextOnly(step);
    }
    case "checking":
      return T.checking;
    case "unknown":
      return T.unknown;
    case "routes":
    case "working": {
      const parts = [T.routes(verdict.working, verdict.all)];
      if (threads.state === "read") parts.push(T.threads(threads.value.filter(openThread).length));
      const allowing = agentScheduleProjects(values);
      if (allowing > 0) parts.push(T.agentSchedules(allowing));
      return parts.join(" · ");
    }
  }
}

// ---- the service token ------------------------------------------------------------------------------------------

/**
 * The service token's row: only whether one is stored (the RPC answers nothing more), a sentence when that can't be
 * told, and the button that opens the write-only form: Store Token, or Replace Token once one is stored. The form can
 * be used only where the phase lets the server take a token (`tokenWritable`); else it is locked, with the phase's
 * one sentence where the controls above do not say it already.
 */
export function tokenView(
  status: Known<TokenStatus>,
  phase: PhaseView,
): {
  pill: { tone: Tone; word: PillWord } | null;
  note: string | null;
  action: typeof MESSAGES_TEXTS.token.store | typeof MESSAGES_TEXTS.token.replace | null;
  writable: boolean;
} {
  const K = MESSAGES_TEXTS.token;
  const writable = phase.tokenWritable;
  if (status.state === "reading") return { pill: null, note: K.reading, action: null, writable };
  if (status.state === "failed") return { pill: null, note: K.unread, action: null, writable };
  if (!status.value.usable) return { pill: null, note: K.unusable, action: null, writable };
  const note = phase.tokenLocked;
  return status.value.set
    ? { pill: { tone: "success", word: K.words.set }, note, action: K.replace, writable }
    : { pill: { tone: "warning", word: K.words.unset }, note, action: K.store, writable };
}

// ---- reading again ---------------------------------------------------------------------------------------------

/** How often the listener's state is read again while it differs from what the document asks for. */
export const LISTENER_POLL_MS = 2000;

/**
 * Every how many ms the listener's state is read again, by its comparison with the saved document (`listenerFit`):
 * while it differs and may still change by itself (the part applies a saved change a moment later, so a read made
 * right after it can still answer the old state, and it tries a port in use again until it binds); for a listener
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
