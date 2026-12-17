import type { Changed } from "../shared/settings";
import type { TakeoverStatus } from "../shared/switchboard/rpc";
import type { MessagesChange, Refusal, Settings } from "../shared/switchboard/settings";
import type { Tone } from "./colors";
import type { Updatable } from "./settings-update";

/*
 * Where the job of messages and schedules set by agents is, and what every surface shows and allows for it: one table
 * keyed by the phase of the job (plus the status still read or not readable), read through `phaseView`. The
 * Messages tab (its switch, Advanced and the token form), Scheduled runs, the Overview's tiles, Connections (its
 * sentence above the list and the map, every route's pill, its sheet's notice) and every refused write of the
 * messages document (`phaseWorded`) take their piece of the one record and decide nothing of the phase themselves:
 * no other client file says where the job is (MT1).
 */

/** A status a screen reads: still being read, not readable, or read. */
export type Known<T> = { state: "reading" } | { state: "failed" } | { state: "read"; value: T };

/**
 * Where the job of messages and schedules set by agents is, from the document and the part's status: `fresh`, turned
 * off; `starting`, turned on while the listen port is held by another program or the bind is still to come;
 * `keys-refused`, turned on while the part can't use its keys; `done`.
 */
export type Phase = "fresh" | "starting" | "keys-refused" | "done";

/** A row of the table: a phase, or the status still read or not readable. */
export type PhaseKey = Phase | "reading" | "failed";

/**
 * Whether the job is this plugin's: unless the document gives it up (*Turn Off*), also where it does not set it yet
 * (the document as Paseo creates it, MT6). What `phaseView` says whether the document's writes are taken by
 * (`settingsWritable`, which Connections goes by). Not exported, so no surface hangs a sentence of its own on its
 * `false` (MT1). With `phaseOf` and `writableDocument` the only reader of `activeIn` on the client but for the listed
 * reads (test/sb-messages-view.test.ts). While another program holds the listen port the job is not done here yet;
 * the listener's state says so then.
 */
function jobHere(values: Pick<Settings, "activeIn">): boolean {
  return values.activeIn !== "not-here";
}

/** The key of `PinnedDocument`'s mark; not exported, so only `writableDocument` makes one. */
declare const pinned: unique symbol;

/**
 * The messages document as `writableDocument` gives it: the one form of it that `useSettingsUpdater` and
 * `updateDocument` take (`Writable`), so the type checker refuses every writer of it that skips the pin (MT6).
 */
export type PinnedDocument = Updatable<Settings> & { readonly [pinned]: true };

/**
 * The messages document as its writers get it: where it does not set where the job is, with the job set to this
 * plugin, so the first change written says so in the document itself (MT6); else as it is. A change that changes
 * nothing writes nothing, so this alone writes nothing.
 */
export function writableDocument(state: Updatable<Settings>): PinnedDocument {
  const values = state.values;
  if (values === undefined || values.activeIn !== null) return state as PinnedDocument;
  return { ...state, values: { ...values, activeIn: "agent-vault" } } as PinnedDocument;
}

/**
 * How often the takeover's status is read again: every `ms` while the job is here and the part does not do it yet
 * (starting, or the keys refused), since the part tries every 2 s, and while the part could not read the document
 * (`failed`); else not.
 */
export function statusPollMs(values: Settings | null, status: TakeoverStatus | undefined, ms: number): number | false {
  if (values === null || status === undefined) return false;
  const key = phaseOf(values, status);
  return key !== "done" && (key === "failed" || jobHere(values)) ? ms : false;
}

/** The row of the table for a status read: `failed` where the part could not read the document, so nothing claims where the job is then. */
function phaseOf(values: Pick<Settings, "activeIn">, status: TakeoverStatus): Exclude<PhaseKey, "reading"> {
  if (status.state === "unread") return "failed";
  if (!jobHere(values)) return "fresh";
  if (status.state === "active") return "done";
  return status.state === "keys-refused" ? "keys-refused" : "starting";
}

/** The pieces that more than one sentence of the table is made of, each said once. */
const JOB_OFF = "This job is off.";
const TURN_ON = "Turn it on in the Messages tab.";
const UNREAD = "Where this job is can't be read right now";
const LOG_SAYS_WHY = "plugin log says why";

/** The sentences of the table, the same in every tab and tile. */
export const PHASE_TEXTS = {
  fresh: `${JOB_OFF} ${TURN_ON}`,
  starting: "Agent Vault is starting this job. The Messages tab says what it waits for.",
  keysRefused: "Agent Vault can't use its keys. Turn it off in the Messages tab.",
  /** While the takeover's status is read, or can't be read: no more than that. */
  reading: "Reading where this job is…",
  unread: `${UNREAD}; the ${LOG_SAYS_WHY}.`,
  /** Once the job is here and Messages between projects is off: said where what it holds up is shown. */
  messagesOff: "Messages are off. Turn them on in the Messages tab.",
  /** The Messages tile where the job was never turned on: an optional part. */
  optional: "Optional: lets projects that run apart message each other.",
  /** Said once above the document's controls while the job is turned off, or while where the job is can't be told. */
  lockedOff: "Agent Vault doesn't do this job yet, so this can't be changed here.",
  /** Connections' one sentence above its list and map while the job is not here, and its way on. */
  jobOff: JOB_OFF,
  turnOn: TURN_ON,
  routesLater: "Routes can be changed once it is read.",
  unreadShort: `${UNREAD}.`,
  logSaysWhy: `The ${LOG_SAYS_WHY}.`,
  /** The token form's, where the document's controls can be used but the part does not take a token yet. */
  tokenLater: "The service token can be stored once Agent Vault does this job.",
  tokenUnread: "Whether Agent Vault does this job isn't known yet, so the service token can't be stored now.",
} as const;

/** A tile's pill and line while this plugin does not do the job. */
export interface PhaseTile {
  tone: Tone;
  pill: string;
  line: string;
}

/** Every route's pill while the job is not here, and why (Connections' one sentence above the routes). */
export interface PhaseRoute {
  word: "Off" | "Checking" | "Unknown";
  reason: string;
}

/** What every surface shows and allows in one phase. */
export interface PhaseView {
  key: PhaseKey;
  /** Other tabs' one sentence, and whether it offers Open in Messages (where the Messages tab is the way on); null once done. */
  note: { text: string; jump: boolean } | null;
  /** The Overview's Scheduled runs and Messages tiles; null once done, when each says its own state. */
  tiles: { runs: PhaseTile; messages: PhaseTile } | null;
  /** The one sentence above the document's controls while they can't be used; null while they can. */
  locked: string | null;
  /** The token form's one sentence while it can't be used and the controls above it can; else null. */
  tokenLocked: string | null;
  /** Whether the document's writes of the part are taken (`jobHere`): they are refused on the document as saved otherwise. */
  settingsWritable: boolean;
  /** Every route's pill on Connections while the document's writes are not taken; null while they are. */
  routes: PhaseRoute | null;
  /** Connections' one sentence above its list and map, with the way on, while the document's writes are not taken; else null. */
  connections: { text: string; hint: string } | null;
  /** Whether the token form can be used: the server takes a token only while the part does the job (`doesTheJob`). */
  tokenWritable: boolean;
}

interface Row {
  note: string;
  jump: boolean;
  tile: { tone: Tone; pill: string; messages?: string };
  /** Shown while the document does not give the job here. */
  locked: string | null;
  /** Shown while the document gives the job here and the part does not take a token yet. */
  tokenLocked: string | null;
  /**
   * Connections while the document does not give the job here: every route's pill and the one sentence above the
   * routes. Null in the rows `phaseOf` gives only where the document gives the job here.
   */
  away: { pill: PhaseRoute["word"]; text: string; hint: string } | null;
}

const T = PHASE_TEXTS;

/**
 * The one table. Open in Messages in every row: the Messages tab is the way on, also while the status is unread.
 * While unread nothing claims where the job is: one sentence that says only that, and the plugin's words for a state
 * not read (Checking, Unknown). No sentence names Switchboard. `done` has no row: the job is here and every surface
 * says its own state.
 */
const TABLE: Record<Exclude<PhaseKey, "done">, Row> = {
  fresh: { note: T.fresh, jump: true, tile: { tone: "muted", pill: "Off", messages: T.optional }, locked: T.lockedOff, tokenLocked: null, away: { pill: "Off", text: T.jobOff, hint: T.turnOn } },
  starting: { note: T.starting, jump: true, tile: { tone: "pending", pill: "Not finished" }, locked: null, tokenLocked: T.tokenLater, away: null },
  "keys-refused": { note: T.keysRefused, jump: true, tile: { tone: "danger", pill: "Problem" }, locked: null, tokenLocked: T.tokenLater, away: null },
  reading: { note: T.reading, jump: true, tile: { tone: "muted", pill: "Checking" }, locked: T.lockedOff, tokenLocked: T.tokenUnread, away: { pill: "Checking", text: T.reading, hint: T.routesLater } },
  failed: { note: T.unread, jump: true, tile: { tone: "muted", pill: "Unknown" }, locked: T.lockedOff, tokenLocked: T.tokenUnread, away: { pill: "Unknown", text: T.unreadShort, hint: T.logSaysWhy } },
};

/** What every surface shows and allows under the document as saved and the takeover's status. */
export function phaseView(values: Pick<Settings, "activeIn">, status: Known<TakeoverStatus>): PhaseView {
  const key: PhaseKey = status.state === "read" ? phaseOf(values, status.value) : status.state;
  const settingsWritable = jobHere(values);
  const tokenWritable = key === "done";
  if (key === "done") return { key, note: null, tiles: null, locked: null, tokenLocked: null, settingsWritable, tokenWritable, routes: null, connections: null };
  const row = TABLE[key];
  const { tone, pill } = row.tile;
  const away = settingsWritable ? null : row.away;
  return {
    key,
    note: { text: row.note, jump: row.jump },
    tiles: { runs: { tone, pill, line: row.note }, messages: { tone, pill, line: row.tile.messages ?? row.note } },
    locked: settingsWritable ? null : row.locked,
    tokenLocked: settingsWritable ? row.tokenLocked : null,
    settingsWritable,
    tokenWritable,
    routes: away === null ? null : { word: away.pill, reason: away.text },
    connections: away === null ? null : { text: away.text, hint: away.hint },
  };
}

/** The one sentence while the document's controls can't be used: the phase's (`locked`), else `lockedOff`. */
export function lockedText(view: PhaseView): string {
  return view.locked ?? T.lockedOff;
}

/**
 * `change` as the app writes it (`updateChanged`): a refusal because the document does not give the job here
 * (`NOT_HERE`) is said in the phase's words under the document it was applied to (`lockedText`), so every surface
 * says it alike (MT1); every other refusal keeps its own sentence.
 */
export function phaseWorded(change: (doc: Settings) => MessagesChange, status: Known<TakeoverStatus>): (doc: Settings) => Changed<Settings> {
  return (doc) => {
    const changed = change(doc);
    return { values: changed.values, problem: wordedRefusal(changed.problem, doc, status) };
  };
}

/** A refusal of a write of `doc` in words: its own sentence, or for `NOT_HERE` the phase's (`phaseWorded`). */
export function wordedRefusal(problem: Refusal | null, doc: Settings, status: Known<TakeoverStatus>): string | null {
  return problem === null || typeof problem === "string" ? problem : lockedText(phaseView(doc, status));
}
