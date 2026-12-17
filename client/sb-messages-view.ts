import type { z } from "zod";
import type { Changed, Settings as VaultSettings } from "../shared/settings";
import { PORT_RETRY_MS, type PairNotes, type ScheduleListRow, type TakeoverStatus, type ThreadRow, type tokenStatusRpc } from "../shared/switchboard/rpc";
import {
  agentOrigin,
  agentScheduleRules,
  agentUrl,
  applyImport,
  LISTEN_PORT_MAX,
  NOT_HERE,
  PairIndex,
  RATE_LIMIT_DEFAULT,
  RATE_LIMIT_MAX,
  type Imported,
  type PairRule,
  type Refusal,
  type Settings,
} from "../shared/switchboard/settings";
import { clock } from "./clock";
import type { Tone } from "./colors";
import { count } from "./count";
import { originOf, PHASE_TEXTS, phaseView, type Known, type Phase, type PhaseKey, type PhaseView } from "./sb-phase";
import { SETTINGS_TABS, type TabId } from "./nav";
import { doubtsFirst, RUNS_TEXTS, runsDoc, scheduleDoubt, scheduleEnabled, scheduleWaiting, unlistedIds, type ScheduleList } from "./sb-runs-view";
import { openThread } from "./sb-threads-view";
import { listenerFit, notesIndex, ROUTE_TEXTS, routeState, uncheckedBy, type ListenerStatus, type RouteRead, type RouteServices, type RouteState } from "./sb-routes";

/*
 * What the Messages tab shows (client/sb-messages-screen.tsx), and the Overview's tiles of Scheduled runs and Messages,
 * without React: Switchboard's messages checklist, its overview tiles and its typed listener fields (its
 * `client/draft.ts`), with the takeover, in the plugin's look. The first level says what messages need in
 * plain words; the listen address, the port and the token's form stand only behind Advanced, and the token is never
 * shown or sent back, only whether one is stored.
 */

export type { ListenerStatus };
export type TokenStatus = z.output<typeof tokenStatusRpc.output>;

const tabTitle = (id: TabId) => SETTINGS_TABS.find((tab) => tab.id === id)!.title;

/** "a", "a and b", "a, b and c". */
function listOf(items: readonly string[]): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`;
}

/** How soon the part takes the job once the listen port is free: as often as it tries the port. */
const WITHIN_RETRY = `within ${PORT_RETRY_MS / 1000} seconds`;

/** Every text of the tab and of its Overview tiles, in one place. */
export const MESSAGES_TEXTS = {
  intro: "Lets agents in projects that run apart message each other and set up their own schedules, through Agent Vault.",
  unreadSettings: "The messages settings can't be read right now. Read them again; if that does not help, the plugin log says why.",
  reload: "Reload",
  takeover: {
    reading: PHASE_TEXTS.reading,
    unread: PHASE_TEXTS.unread,
    fresh: {
      title: "Agent Vault can do this job",
      hint: "Turn it on to receive messages and schedules set by agents here.",
    },
    before: { title: "Switchboard does this job today", hint: "Copy its settings here first. Nothing in Switchboard changes, and you can copy again." },
    copied: { title: "Settings copied", hint: "Look them over in Scheduled runs and Connections, then switch. Switchboard keeps working until then." },
    unsaved: { title: "The copy was not saved", hint: "Copy Switchboard's settings again. Nothing in Switchboard changes, and it keeps working." },
    back: { title: "Switchboard does this job again", hint: "Turn it on in Paseo's plugin list. Switch again whenever you like." },
    /** Added to the hint of `back` where Copy Again is offered there. */
    backCopy: "Copy Again takes its keys over anew and replaces every setting here with Switchboard's.",
    waiting: {
      title: "Waiting for Switchboard to stop",
      hint: `Turn it off in Paseo's plugin list. Agent Vault takes over ${WITHIN_RETRY} after. Keep Switchboard installed: its settings are your way back.`,
    },
    starting: {
      title: "Agent Vault is starting this job",
      hint: `It starts once the listen port is free, ${WITHIN_RETRY}. If this stays, another program uses the port: choose another under Advanced.`,
    },
    keysRefused: { title: "Agent Vault can't use its keys", hint: "So it does none of this job. Switch back to Switchboard, then take its keys over again." },
    keysRefusedAlone: { title: "Agent Vault can't use its keys", hint: "So it does none of this job, also after a restart, until its keys are made anew. The plugin log says why." },
    done: {
      title: "Agent Vault does this job",
      hint: "Switchboard stays off in Paseo; its settings are your way back.",
      fresh: "Turned on on this host.",
      /** While where the job came from can't be read, so the way back can't be told. */
      unread: "The way back can't be told right now; the plugin log says why.",
    },
    steps: ["Copy the settings", "Switch to Agent Vault", "Turn off Switchboard"],
    /** A step's state in words, for a screen reader (the icon and the colour say it only to the eye). */
    stepStates: { done: "done", now: "current step", todo: "to do" },
    actions: {
      "take-over": "Take Over From Switchboard",
      "copy-again": "Copy Again",
      switch: "Switch to Agent Vault",
      "turn-on": "Turn On",
      "switch-back": "Switch Back to Switchboard",
      "turn-off": "Turn Off",
    },
    facts: {
      schedules: (n: number) => (n === 1 ? "schedule" : "schedules"),
      routes: (n: number) => (n === 1 ? "route" : "routes"),
      agentProjects: "projects with schedules set by agents",
      receiving: "settings for receiving",
      copied: "Copied",
      none: "None",
    },
    more: {
      wayBack: "Way back",
      wayBackStop: "Agent Vault stops this job; then turn Switchboard on again.",
      wayBackChanges: "Changes made here since the copy are not in Switchboard.",
      turnOff: "Turn off",
      turnOffText: "Agent Vault stops this job; your settings stay.",
      copiedAt: "Copied from Switchboard",
    },
    changed: (parts: readonly string[]) =>
      `Changed here since the copy, so not in Switchboard: ${listOf(parts)}. Make the changes there again if you need them.`,
    part: (name: string, then: number, now: number) => `the ${name} (${then} at the copy, ${now} now)`,
    partNames: { schedules: "schedules", pairs: "routes", projectRules: "project rules" },
    copiedToast: "Settings copied",
    switchedToast: "Switched",
  },
  switch: {
    label: "Messages between projects",
    on: "On. Which project may message which is set in Connections.",
    off: "Off. Leave it off without Agent Vault; your settings stay.",
  },
  checklistTitle: "What it needs",
  check: {
    on: { label: "Switched on", todo: "Turn on Messages between projects above." },
    listener: {
      label: "Receives messages",
      notSwitched: "Starts once you switch to Agent Vault.",
      fresh: "Starts once this job is turned on above.",
      waiting: "Switchboard still receives them. This starts by itself once it stops.",
      starting: "Starts once the listen port is free; see Advanced.",
      keysRefused: "Agent Vault can't use its keys; see above.",
      unread: "Whether messages are received can't be read right now.",
      missing: "Set the listen address and port under Advanced.",
      refused: "The listen address or port isn't accepted; see Advanced.",
      bindFailed: "The listen address and port can't be used, for example because the port is taken; see Advanced.",
      other: "Messages can't be received now; the plugin log says why.",
    },
    address: { label: "Agents know where to send", todo: "Set the listen address and port, or an address for agents, under Advanced." },
    token: {
      label: "Secret shared with Agent Vault",
      todo: "Store it under Advanced, and give Agent Vault the same one.",
      unusable: "The plugin's private folder can't be used; the plugin log says why.",
      unread: "Whether a secret is stored can't be read right now.",
    },
    routes: {
      label: "Every route works",
      notSwitched: "Checked once Agent Vault does this job.",
      none: "Allow one project to message another in Connections.",
      /** Why the routes can't be checked, by the read that keeps them from it (`uncheckedBy`). */
      unread: {
        takeover: PHASE_TEXTS.unread,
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
    nextStep: (step: string, more: number) => `Not finished. Next: ${step}, then ${more} more. No Agent Vault? Turn it off.`,
    step: {
      on: "switch it on",
      listener: "set where messages are received",
      address: "tell agents where to send messages",
      token: "store the secret Agent Vault sends",
      routes: "allow one project to message another",
      service: "choose the messages service",
    },
    routes: (working: number, all: number) => (working === all ? (all === 1 ? "1 route works" : `${all} routes work`) : `${working} of ${all} routes work`),
    threads: (open: number) => (open === 1 ? "1 open thread" : `${open} open threads`),
    agentSchedules: (projects: number) => `schedules set by agents in ${count(projects, "project")}`,
  },
  advanced: "Advanced",
  more: "More",
  less: "Less",
  advancedLocked: "Save or discard your changes before you hide them.",
  checkAgain: "Check Again",
  listenerTitle: "Listener",
  listenerStatus: "State",
  listenerUnread: "The listener's state can't be read right now.",
  fields: {
    listenAddress: {
      label: "Listen address",
      hint: "Where Agent Vault reaches this computer. 127.0.0.1 when its proxy runs here; otherwise an address in an encrypted tunnel, never 0.0.0.0.",
      placeholder: "for example 127.0.0.1",
    },
    listenPort: { label: "Listen port", hint: "", placeholder: "for example 8787" },
    agentAddress: { label: "Address for agents", hint: "Where agents send through Agent Vault. Empty: the listen address and port.", placeholder: "http://<listen address>:<port>" },
    rateLimitPerHour: {
      label: "Requests per hour",
      hint: `Per project, refused ones included; ${RATE_LIMIT_DEFAULT} by default.`,
      placeholder: String(RATE_LIMIT_DEFAULT),
    },
  },
  notSaved: "Not saved yet",
  saveLabel: "Save",
  goBack: "Go back to the saved values",
  discard: "Discard",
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
    cancel: "Cancel",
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

// ---- the takeover -------------------------------------------------------------------------------------------------

/** A button of the takeover card: each a write of the document (`applyImport`, `switchTo`, `switchBack`). */
export type TakeoverAction = keyof typeof MESSAGES_TEXTS.takeover.actions;

export interface TakeoverView {
  /** Null while the status is read or can't be read: then no button. */
  phase: Phase | null;
  title: string;
  hint: string;
  /** A spinner before the title: the part waits for Switchboard. */
  busy: boolean;
  /** The three steps of the move while it is under way; `spoken`, the step with its state in words. */
  steps: { label: string; state: "done" | "now" | "todo"; spoken: string }[] | null;
  /** The card's buttons, in their order; the last is the main one. */
  actions: TakeoverAction[];
  /** Once the job is here: whether messages are on (the muted Off while they are off). */
  pill: { tone: Tone; word: string } | null;
  /** What was copied, while it is copied and not switched. */
  facts: { value: string; label: string }[] | null;
  /**
   * What changed here since the copy, which Switchboard does not have, on the first level while a switch back is
   * offered there or done; once the job is here it stands with the way back, behind More.
   */
  note: string | null;
  /** Behind More once the job is here: the way back, with its button; and when the copy was made. */
  more: { label: string; value: string; action: TakeoverAction; copiedAt: string | null } | null;
}

const STEP_AT: Partial<Record<Phase, number>> = { before: 0, unsaved: 0, copied: 1, waiting: 2 };

/** The note on what changed since the copy, or null when nothing did. */
function changesNote(changed: TakeoverStatus["changedSinceImport"]): string | null {
  if (changed === null || !changed.changed) return null;
  const names = MESSAGES_TEXTS.takeover.partNames;
  const parts = (["schedules", "pairs", "projectRules"] as const)
    .filter((part) => changed[part].changed)
    .map((part) => MESSAGES_TEXTS.takeover.part(names[part], changed[part].atImport, changed[part].now));
  return MESSAGES_TEXTS.takeover.changed(parts);
}

/** How many projects have schedules set by agents switched on. */
const agentScheduleProjects = (values: Settings) => Object.keys(values.agentSchedules).filter((id) => agentScheduleRules(values, id) !== null).length;

/** The takeover card as the status RPC answers, under the document as saved now; `now` for the copy's clock time. */
export function takeoverView(values: Settings, status: Known<TakeoverStatus>, now: number): TakeoverView {
  const T = MESSAGES_TEXTS.takeover;
  const empty = { busy: false, steps: null, actions: [], pill: null, facts: null, note: null, more: null };
  const { key: phase } = phaseView(values, status);
  if (status.state !== "read" || phase === "reading" || phase === "failed") return { ...empty, phase: null, title: phase === "reading" ? T.reading : T.unread, hint: "" };
  const at = STEP_AT[phase];
  const steps =
    at === undefined
      ? null
      : T.steps.map((label, i) => {
          const state = i < at ? ("done" as const) : i === at ? ("now" as const) : ("todo" as const);
          return { label, state, spoken: `${i + 1}. ${label}: ${T.stepStates[state]}` };
        });
  const view = { ...empty, phase, steps };
  const note = changesNote(status.value.changedSinceImport);
  switch (phase) {
    case "fresh":
      return { ...view, ...T.fresh, actions: ["turn-on"] };
    case "before":
      return { ...view, ...T.before, actions: ["take-over"] };
    case "copied": {
      const receiving = values.listenAddress !== null && values.listenAddress !== "" && values.listenPort !== null;
      const facts = [
        { value: String(values.schedules.length), label: T.facts.schedules(values.schedules.length) },
        { value: String(values.pairs.length), label: T.facts.routes(values.pairs.length) },
        { value: String(agentScheduleProjects(values)), label: T.facts.agentProjects },
        { value: receiving ? T.facts.copied : T.facts.none, label: T.facts.receiving },
      ];
      return { ...view, ...T.copied, actions: status.value.switchboardFound === "yes" ? ["copy-again", "switch"] : ["switch"], facts };
    }
    case "unsaved":
      // The copy's other half, the document, is missing: copy again; a switch would give the job an empty document.
      return { ...view, ...T.unsaved, actions: status.value.switchboardFound === "yes" ? ["copy-again"] : [] };
    case "back":
      // Copy Again also takes Switchboard's keys over again, the way back from refused keys (docs/switchboard-move.md).
      if (status.value.switchboardFound !== "yes") return { ...view, ...T.back, actions: ["switch"], note };
      return { ...view, ...T.back, hint: `${T.back.hint} ${T.backCopy}`, actions: ["copy-again", "switch"], note };
    case "waiting":
      return { ...view, ...T.waiting, busy: true, actions: ["switch-back"], note };
    case "starting":
      return { ...view, ...T.starting, busy: true, actions: ["turn-off"] };
    case "keys-refused":
      return { ...view, ...T.keysRefused, actions: ["switch-back"], note };
    case "keys-refused-alone":
      return { ...view, ...T.keysRefusedAlone, actions: ["turn-off"] };
    case "done": {
      const origin = originOf(status.value);
      const imported = status.value.imported;
      const copiedAt = imported.state !== "at" || Number.isNaN(Date.parse(imported.at)) ? null : clock(Date.parse(imported.at), now);
      const pill = values.stage2Enabled ? ({ tone: "success", word: "Working" } as const) : ({ tone: "muted", word: "Off" } as const);
      // Where the job came from picks the way back; while it can't be read, no way back is offered.
      if (origin === "unknown") return { ...view, title: T.done.title, hint: T.done.unread, pill };
      const turnedOn = origin === "here";
      return {
        ...view,
        title: T.done.title,
        hint: turnedOn ? T.done.fresh : T.done.hint,
        pill,
        more: turnedOn
          ? { label: T.more.turnOff, value: T.more.turnOffText, action: "turn-off", copiedAt: null }
          : { label: T.more.wayBack, value: `${T.more.wayBackStop} ${note ?? T.more.wayBackChanges}`, action: "switch-back", copiedAt },
      };
    }
  }
}

/**
 * The document with Switchboard's values `imported` taken over (`applyImport`), only while the document still gives the
 * job to Switchboard: a switch saved since the import was answered keeps the document as it is, so a copy never
 * replaces what the part does the job with, and says that only Switchboard's keys were taken over (the import's
 * answer means they were), not its settings.
 */
export function importedInto(doc: Settings, imported: Imported): Changed<Settings> {
  return doc.activeIn !== "agent-vault" ? { values: applyImport(doc, imported), problem: null } : { values: doc, problem: PHASE_TEXTS.notCopied };
}

/** The words of the takeover pill, so its slot is as wide as the widest. */
export const TAKEOVER_PILL_WORDS: readonly string[] = ["Working", "Off"];

// ---- routes ----------------------------------------------------------------------------------------------------

export { notesOf, routeState, type RouteState } from "./sb-routes";

// ---- the checklist ---------------------------------------------------------------------------------------------

/** What messages between projects read besides the document, each as the tab read it. */
export interface MessagesReads {
  status: Known<TakeoverStatus>;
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
export const CHECK_PILLS: Record<CheckState, { tone: Tone; word: string }> = {
  done: { tone: "success", word: "Done" },
  todo: { tone: "warning", word: "To do" },
  waiting: { tone: "muted", word: "Waiting" },
  checking: { tone: "muted", word: "Checking" },
  unknown: { tone: "muted", word: "Unknown" },
};
/** The checklist's pill words, so the pill's slot is as wide as the widest. */
export const CHECK_WORDS: readonly string[] = Object.values(CHECK_PILLS).map((pill) => pill.word);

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

/** The routes' states under `values` and `reads`, as Connections shows them (a project there by its title, here by its ID). */
export function routeStates(values: Settings, reads: MessagesReads): RouteState[] {
  const services: Known<RouteServices> = reads.vault.state === "read" ? { state: "read", value: { vault: reads.vault.value, nameOf: (id) => id } } : reads.vault;
  const pairs = new PairIndex(values);
  const notesFor = notesIndex(reads.notes);
  return values.pairs.map((rule) => routeState(values, rule, { away: null, listener: reads.listener, notes: notesFor(rule), services }, pairs));
}

/**
 * Where the job is, as the checklist needs it: from the status once read; while it is read or can't be, `done` where the
 * document gives the job here (the listener's own read then says what is received), else still read or not known.
 */
function phaseFor(values: Settings, status: Known<TakeoverStatus>): PhaseKey {
  const { key } = phaseView(values, status);
  if (key !== "reading" && key !== "failed") return key;
  return values.activeIn === "agent-vault" ? "done" : key;
}

/** A checklist item that waits for where the job is, while that is still read or can't be read. */
const jobUnknown = (phase: PhaseKey): Pick<CheckItem, "state" | "hint"> | null =>
  phase === "reading" ? { state: "checking", hint: null } : phase === "failed" ? { state: "unknown", hint: PHASE_TEXTS.unread } : null;

/** The listener's line in the checklist while the job is here and messages are on. */
function listenerItem(values: Settings, listener: Known<ListenerStatus>): Pick<CheckItem, "state" | "hint"> {
  const L = MESSAGES_TEXTS.check.listener;
  if (listener.state === "reading") return { state: "checking", hint: null };
  if (listener.state === "failed") return { state: "unknown", hint: L.unread };
  const status = listener.value;
  const fit = listenerFit(values, status, true);
  if (fit === "matches") return { state: "done", hint: null };
  if (fit === "moving") return { state: "checking", hint: null };
  if (status.state !== "not-listening") return { state: "todo", hint: L.other };
  const hint = status.reason === "missing" ? L.missing : status.reason === "address" || status.reason === "port" ? L.refused : status.reason === "bind-failed" ? L.bindFailed : L.other;
  return { state: "todo", hint };
}

/**
 * What messages between projects need, as a checklist: switched on, receiving messages, an address for agents, the
 * service token stored, every route working and the messages service chosen. Each item not done says what to do in
 * plain words, never an address or the token; what needs messages on waits while they are off, and what needs
 * the job here waits while Switchboard does it; one still read or unknown never counts as done.
 */
export function checklist(values: Settings, reads: MessagesReads): CheckItem[] {
  const C = MESSAGES_TEXTS.check;
  const phase = phaseFor(values, reads.status);
  const item = (step: CheckStep, label: string, { state, hint }: Pick<CheckItem, "state" | "hint">, jump: CheckJump | null = null): CheckItem => ({ step, label, state, hint, jump });
  const on = values.stage2Enabled;

  const listener = !on
    ? { state: "waiting" as const, hint: C.startsOnceOn }
    : (jobUnknown(phase) ?? (phase === "fresh"
      ? { state: "waiting" as const, hint: C.listener.fresh }
      : phase === "before" || phase === "copied" || phase === "unsaved" || phase === "back"
        ? { state: "waiting" as const, hint: C.listener.notSwitched }
        : phase === "waiting" || phase === "starting"
          ? { state: "waiting" as const, hint: phase === "waiting" ? C.listener.waiting : C.listener.starting }
          : phase === "keys-refused" || phase === "keys-refused-alone"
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
  else if (values.pairs.length === 0) routes = { state: "todo", hint: C.routes.none };
  else {
    const states = routeStates(values, reads);
    const working = states.filter((s) => s.word === "Working").length;
    const unchecked = uncheckedBy(states);
    routes =
      working === states.length
        ? { state: "done", hint: C.routes.all(working) }
        : states.some((s) => s.word === "Checking")
          ? { state: "checking", hint: null }
          : unchecked !== null
            ? { state: "unknown", hint: C.routes.unread[unchecked] }
            : { state: "todo", hint: C.routes.some(working, states.length) };
    routesJump = routes.state === "todo" ? "connections" : routes.state === "unknown" && unchecked === "services" ? "vault" : null;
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
    item("address", C.address.label, agentUrl(values) === null ? { state: "todo", hint: C.address.todo } : { state: "done", hint: null }),
    item("token", C.token.label, token),
    item("routes", C.routes.label, routes, routesJump),
    item("service", C.service.label, service),
  ];
}

// ---- the Overview tiles -----------------------------------------------------------------------------------------

/** One tile of the Overview for a part of the move: its tab, title, one short line and a pill. */
export interface SbTile {
  id: "runs" | "messages";
  title: string;
  line: string;
  tone: Tone;
  pill: string;
}

/** The tile while this plugin does not do the job, or while where the job is can't be told: the phase's (`phaseView`). */
function phaseTile(id: SbTile["id"], values: Settings, status: Known<TakeoverStatus>): SbTile | null {
  const { tiles } = phaseView(values, status);
  return tiles === null ? null : { id, title: tabTitle(id), ...tiles[id] };
}

/**
 * The Scheduled runs tile (Switchboard's `overviewTiles`, its runs part): the schedules tidied up, and those that need
 * a look (a question about a run, or set to tidy up and gone from Paseo) or wait for their first run; the phase's
 * sentence while this plugin does not do the job.
 */
export function runsTile(values: Settings, list: Known<ScheduleList>, status: Known<TakeoverStatus>, now: Date): SbTile {
  const T = MESSAGES_TEXTS.tile;
  const phased = phaseTile("runs", values, status);
  if (phased !== null) return phased;
  const tile = (tone: Tone, pill: string, line: string): SbTile => ({ id: "runs", title: tabTitle("runs"), line, tone, pill });
  if (list.state === "reading") return tile("muted", "Checking", T.checking);
  if (list.state === "failed" || !list.value.listed) return tile("danger", "Problem", T.listUnread);
  const rows: readonly ScheduleListRow[] = list.value.schedules;
  // The document's schedules looked up through one map for the whole tile, not walked per schedule Paseo lists.
  const doc = runsDoc(values);
  const enabled = rows.filter((row) => scheduleEnabled(doc, row)).length;
  const doubted = doubtsFirst(doc, rows, now).filter((row) => scheduleDoubt(row, doc, now) !== null);
  const gone = unlistedIds(values.schedules.map((s) => s.scheduleId), rows).length;
  const tidied = T.tidied(enabled);
  const looks = doubted.length + gone;
  if (looks > 0) {
    const [only] = doubted;
    return tile("warning", RUNS_TEXTS.look.pill, looks === 1 && only !== undefined ? T.oneLooks(tidied, only.name ?? only.id) : T.looks(tidied, looks));
  }
  if (enabled === 0) return tile("muted", "Off", T.noSchedule);
  const waiting = rows.filter((row) => scheduleWaiting(row, doc, list.value.runsRead));
  const [first] = waiting;
  if (first === undefined) return tile("success", "Working", tidied);
  return tile("muted", RUNS_TEXTS.waitsFirstRun, waiting.length === 1 ? T.oneWaits(tidied, first.name ?? first.id) : T.waits(tidied, waiting.length));
}

/** Both tiles while the messages document is read (`loading`) or can't be read: no claim beyond that. */
export function unreadTiles(loading: boolean): SbTile[] {
  return (["runs", "messages"] as const).map((id) =>
    loading
      ? { id, title: tabTitle(id), line: MESSAGES_TEXTS.tile.checking, tone: "muted", pill: "Checking" }
      : { id, title: tabTitle(id), line: MESSAGES_TEXTS.tile.unreadSettings, tone: "danger", pill: "Problem" },
  );
}

/**
 * The Messages tile (Switchboard's `overviewTiles`, its messages, agent schedules and threads parts, in one tile): off,
 * the phase's sentence while this plugin does not do the job, the next step of an unfinished setup, a listener set up
 * that does not receive, what could not be checked, routes that do not work, or working; with the open threads and the
 * projects that allow schedules set by agents.
 */
export function messagesTile(values: Settings, reads: MessagesReads & { threads: Known<readonly ThreadRow[]> }): SbTile {
  const T = MESSAGES_TEXTS.tile;
  const tile = (tone: Tone, pill: string, line: string): SbTile => ({ id: "messages", title: tabTitle("messages"), line, tone, pill });
  const phased = phaseTile("messages", values, reads.status);
  if (phased !== null) return phased;
  if (!values.stage2Enabled) return tile("muted", "Off", T.off);
  const items = checklist(values, reads);
  // A listener with its address and port saved that does not receive was set up and stopped: broken, not unfinished.
  const stopped =
    values.listenAddress !== null &&
    values.listenPort !== null &&
    reads.listener.state === "read" &&
    reads.listener.value.state === "not-listening" &&
    reads.listener.value.reason !== "missing";
  if (stopped) return tile("danger", "Problem", T.notReceived);
  // Routes that exist and do not work are no step left: they need a look.
  const todo = items.filter((item) => item.state === "todo" && !(item.step === "routes" && values.pairs.length > 0));
  if (todo.length > 0) {
    const step = T.step[todo[0]!.step];
    const notDone = items.filter((item) => item.state !== "done").length;
    return tile("pending", "Not finished", todo.length > 1 ? T.nextStep(step, todo.length - 1) : notDone === 1 ? T.lastStep(step) : T.nextOnly(step));
  }
  if (items.some((item) => item.state === "checking")) return tile("muted", "Checking", T.checking);
  if (items.some((item) => item.state === "unknown")) return tile("danger", "Problem", T.unknown);
  const states = routeStates(values, reads);
  const working = states.filter((s) => s.word === "Working").length;
  const parts = [T.routes(working, states.length)];
  if (reads.threads.state === "read") parts.push(T.threads(reads.threads.value.filter(openThread).length));
  const allowing = agentScheduleProjects(values);
  if (allowing > 0) parts.push(T.agentSchedules(allowing));
  return working === states.length ? tile("success", "Working", parts.join(" · ")) : tile("warning", "Needs a look", parts.join(" · "));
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
  pill: { tone: Tone; word: string } | null;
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

// ---- the listener's typed fields (Switchboard's draft, its listener part) ----------------------------------------

/** The listener's typed fields, in the tab's order. */
export const LISTENER_FIELDS = ["listenAddress", "listenPort", "agentAddress", "rateLimitPerHour"] as const;
export type ListenerField = (typeof LISTENER_FIELDS)[number];

/** The typed text per field; a field without an entry shows its saved value. */
export type Draft = Readonly<Partial<Record<ListenerField, string>>>;

/** The saved value of `field` as its input shows it. */
export function savedText(values: Settings, field: ListenerField): string {
  if (field === "listenAddress") return values.listenAddress ?? "";
  if (field === "listenPort") return values.listenPort === null ? "" : String(values.listenPort);
  if (field === "agentAddress") return values.agentAddress ?? "";
  return String(values.rateLimitPerHour);
}

/** What the input of `field` shows: the typed text, else the saved value. */
export function shownText(draft: Draft, values: Settings, field: ListenerField): string {
  return draft[field] ?? savedText(values, field);
}

/** `text` typed into `field`; text equal to the saved value drops the field from the draft. */
export function withEdit(draft: Draft, values: Settings, field: ListenerField, text: string): Draft {
  const { [field]: _, ...rest } = draft;
  return text === savedText(values, field) ? rest : { ...rest, [field]: text };
}

/** Whether `text` is a whole number within `bounds`. */
function wholeWithin(text: string, bounds: { min: number; max: number }): boolean {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

/** The most characters the document keeps of an address. */
const ADDRESS_MAX = 255;

/**
 * Why `text` cannot be saved into `field`, or null: an empty port means not set; the listen address is checked by the
 * server (the listener's state says what it refused), here only its length; the address for agents is empty or a
 * plain origin.
 */
export function problemOf(field: ListenerField, text: string): string | null {
  if (field === "listenPort") {
    return text.trim() === "" || wholeWithin(text, { min: 1, max: LISTEN_PORT_MAX }) ? null : `A whole number from 1 to ${LISTEN_PORT_MAX}, or empty.`;
  }
  if (field === "rateLimitPerHour") return wholeWithin(text, { min: 1, max: RATE_LIMIT_MAX }) ? null : `A whole number from 1 to ${RATE_LIMIT_MAX}.`;
  if (text.trim().length > ADDRESS_MAX) return `At most ${ADDRESS_MAX} characters.`;
  if (field === "agentAddress") return text.trim() === "" || agentOrigin(text) !== null ? null : "An http or https address with a host and at most a port, or empty.";
  return null;
}

/** `text` of `field` written into `values`. */
function written(values: Settings, field: ListenerField, text: string): Settings {
  const trimmed = text.trim();
  if (field === "listenAddress") return { ...values, listenAddress: trimmed === "" ? null : trimmed };
  if (field === "listenPort") return { ...values, listenPort: trimmed === "" ? null : Number(trimmed) };
  if (field === "agentAddress") return { ...values, agentAddress: trimmed === "" ? null : trimmed };
  return { ...values, rateLimitPerHour: Number(trimmed) };
}

/** The fields whose text differs from the value saved now, in the tab's order. */
export function changedFields(draft: Draft, values: Settings): ListenerField[] {
  return LISTENER_FIELDS.filter((field) => draft[field] !== undefined && draft[field] !== savedText(values, field));
}

/**
 * The document to save for `fields`, applied to the one saved by then: each of them that is changed and valid is written
 * over `values`, so whatever was saved elsewhere meanwhile stays; a changed field with a problem is not written and
 * listed in `refused`. While the job is not this plugin's nothing is written, and `problem` says so (`NOT_HERE`, which
 * the tab words by its phase, `phaseWorded`).
 */
export function saveDraft(values: Settings, draft: Draft, fields: readonly ListenerField[]): { next: Settings; saved: ListenerField[]; refused: ListenerField[]; problem: Refusal | null } {
  if (values.activeIn !== "agent-vault") return { next: values, saved: [], refused: [], problem: NOT_HERE };
  const changed = changedFields(draft, values).filter((field) => fields.includes(field));
  const refused = changed.filter((field) => problemOf(field, draft[field]!) !== null);
  const saved = changed.filter((field) => !refused.includes(field));
  return { next: saved.reduce((v, field) => written(v, field, draft[field]!), values), saved, refused, problem: null };
}

function without(draft: Draft, fields: readonly ListenerField[]): Draft {
  return Object.fromEntries(Object.entries(draft).filter(([field]) => !fields.includes(field as ListenerField)));
}

/** After the `saved` fields were saved: they show the saved values, the other edits stay unsaved. */
export const afterSave = (draft: Draft, saved: readonly ListenerField[]): Draft => without(draft, saved);

/** Drops the edits to `fields`: they show the values saved now again, the other edits stay. */
export const afterDiscard = (draft: Draft, fields: readonly ListenerField[]): Draft => without(draft, fields);

/**
 * Whether Advanced can be hidden (Switchboard's `setupView`, its lock): only with nothing unsaved, neither a typed field
 * nor a typed token, so a typed value is never folded away.
 */
export function advancedView(state: { open: boolean; changed: readonly ListenerField[]; tokenTyped: boolean }): { open: boolean; canClose: boolean; hint: string | null } {
  const unsaved = state.changed.length > 0 || state.tokenTyped;
  return { open: state.open, canClose: !(state.open && unsaved), hint: state.open && unsaved ? MESSAGES_TEXTS.advancedLocked : null };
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
 * a first read.
 */
export function listenerPollMs(values: Settings, status: Known<TakeoverStatus>, listener: ListenerStatus | undefined, answers: number): number | false {
  if (listener === undefined) return false;
  // Whether the job is here as the one table says it, which the listener's query key goes by too.
  const fit = listenerFit(values, listener, phaseView(values, status).settingsWritable);
  if (fit === "matches") return false;
  if (fit === "settled") return answers >= 2 ? false : LISTENER_POLL_MS;
  return LISTENER_POLL_MS;
}
