import type { TakeoverStatus } from "../shared/switchboard/rpc";
import type { Settings } from "../shared/switchboard/settings";
import type { Tone } from "./colors";
import type { Updatable } from "./settings-update";

/*
 * Where the job of messages and schedules set by agents is, and what every surface shows and allows for it: one table
 * keyed by the phase of the takeover (plus the status still read or not readable), read through `phaseView`. The
 * Messages tab (its switch, Advanced and the token form), Scheduled runs and the Overview's tiles take their piece of
 * the one record and decide nothing of the phase themselves.
 */

/** A status a screen reads: still being read, not readable, or read. */
export type Known<T> = { state: "reading" } | { state: "failed" } | { state: "read"; value: T };

/**
 * Where the job of messages and schedules set by agents is, from the document (which plugin it names) and the
 * takeover's status: `fresh`, a host without Switchboard where it was turned off; `before`, with Switchboard
 * and nothing copied; `copied`, Switchboard's settings copied, not switched; `back`, switched back after changes made
 * here (only the part changes the document, and only while it does the job, so a change since the copy means the job
 * was here); `waiting` for Switchboard to free the port (also before the part has seen the switch); `starting`, the
 * same on a host where it was turned on without Switchboard, so the port is held by another program or the bind is
 * still to come; `keys-refused`, and `keys-refused-alone` where it was turned on without Switchboard; `done`.
 */
export type Phase = "fresh" | "before" | "copied" | "back" | "waiting" | "starting" | "keys-refused" | "keys-refused-alone" | "done";

/** A row of the table: a phase, or the status still read or not readable. */
export type PhaseKey = Phase | "reading" | "failed";

/**
 * Where the job came, or comes, from: from Switchboard (`switchboard`) where it is on this host or was copied from;
 * turned on here without it (`here`), where nothing may speak of Switchboard and the way back is Turn Off; or not known
 * (`unknown`), while the part could not read what tells it (whether Switchboard is on the host, or the copy's record).
 */
export type Origin = "switchboard" | "here" | "unknown";

export function originOf(status: TakeoverStatus): Origin {
  if (status.switchboardFound === "yes" || status.imported.state === "at") return "switchboard";
  return status.switchboardFound === "no" && status.imported.state === "never" ? "here" : "unknown";
}

/** When Switchboard's values were last taken over, as the status says; null when never or while that can't be read. */
export function copiedAt(status: Pick<TakeoverStatus, "imported">): string | null {
  return status.imported.state === "at" ? status.imported.at : null;
}

/**
 * Whether the job is this plugin's: as the document sets it, and where it does not set it yet (the document as Paseo
 * creates it), as the part put it at its start (`jobAssigned`: here unless Switchboard is on the host), which its
 * status says; not while that is not read, or the part could not read the document (MT6). What Connections goes by,
 * and `phaseView` for whether the document's writes are taken. With `phaseOf` and `writableDocument` the only reader of
 * `activeIn` on the client but for the listed reads (test/sb-messages-view.test.ts). While Switchboard still holds the
 * listen port the job is not done here yet; the listener's state says so then.
 */
export function jobHere(values: Settings, status: Known<TakeoverStatus>): boolean {
  if (values.activeIn !== null) return values.activeIn === "agent-vault";
  if (status.state !== "read") return false;
  const { state } = status.value;
  switch (state) {
    case "unread":
    case "inactive":
      return false;
    case "waiting-for-switchboard":
    case "keys-refused":
    case "active":
      return true;
    default:
      return state satisfies never;
  }
}

/** The key of `PinnedDocument`'s mark; not exported, so only `writableDocument` makes one. */
declare const pinned: unique symbol;

/**
 * The messages document as `writableDocument` gives it: the one form of it that `useSettingsUpdater` and
 * `updateDocument` take (`Writable`), so the type checker refuses every writer of it that skips the pin (MT6).
 */
export type PinnedDocument = Updatable<Settings> & { readonly [pinned]: true };

/**
 * The messages document as its writers get it: where it does not set where the job is and the job is here
 * (`jobHere`), with the job set to this plugin, so the first change written keeps it here whatever the host is like
 * at a later start (MT6); else as it is. A change that changes nothing writes nothing, so this alone writes nothing.
 */
export function writableDocument(state: Updatable<Settings>, status: Known<TakeoverStatus>): PinnedDocument {
  const values = state.values;
  if (values === undefined || values.activeIn !== null || !jobHere(values, status)) return state as PinnedDocument;
  return { ...state, values: { ...values, activeIn: "agent-vault" } } as PinnedDocument;
}

/**
 * How often the takeover's status is read again: every `ms` while the job is here and the part does not do it yet
 * (waiting for the port, or the keys refused), since the part tries every 2 s, and while the part could not read what
 * tells where the job is (`failed`); else not.
 */
export function statusPollMs(values: Settings | null, status: TakeoverStatus | undefined, ms: number): number | false {
  if (values === null || status === undefined) return false;
  const key = phaseOf(values, status);
  return key !== "done" && (key === "failed" || jobHere(values, { state: "read", value: status })) ? ms : false;
}

/**
 * The row of the table for a status read: `failed` wherever the part could not read what decides it (the document,
 * whether Switchboard is on the host, the copy's record), so nothing claims where the job is then.
 */
function phaseOf(values: Settings, status: TakeoverStatus): Exclude<PhaseKey, "reading"> {
  if (status.state === "unread") return "failed";
  if (jobHere(values, { state: "read", value: status })) {
    const origin = originOf(status);
    switch (status.state) {
      case "active":
        // Once done, where the job came from only picks the way back, which the takeover card leaves out while unknown.
        return "done";
      case "keys-refused":
        return origin === "unknown" ? "failed" : origin === "switchboard" ? "keys-refused" : "keys-refused-alone";
      case "waiting-for-switchboard":
      case "inactive":
        return origin === "unknown" ? "failed" : origin === "switchboard" ? "waiting" : "starting";
      default:
        return status.state satisfies never;
    }
  }
  const { imported, switchboardFound } = status;
  switch (imported.state) {
    case "unread":
      return "failed";
    case "never":
      return switchboardFound === "unread" ? "failed" : switchboardFound === "yes" ? "before" : "fresh";
    case "at":
      return status.changedSinceImport?.changed === true ? "back" : "copied";
    default:
      return imported satisfies never;
  }
}

/** The sentences of the table, the same in every tab and tile. */
export const PHASE_TEXTS = {
  fresh: "This job is off. Turn it on in the Messages tab.",
  before: "Switchboard still does this job. Take over in the Messages tab.",
  back: "Switchboard does this job again. Turn it on in Paseo's plugin list.",
  waiting: "Waiting for Switchboard to stop. Turn it off in Paseo's plugin list.",
  starting: "Agent Vault is starting this job. The Messages tab says what it waits for.",
  keysRefused: "Agent Vault can't use its keys. Switch back in the Messages tab.",
  keysRefusedAlone: "Agent Vault can't use its keys. Turn it off in the Messages tab.",
  /** While the takeover's status is read, or can't be read: no more than that. */
  reading: "Reading where this job is…",
  unread: "Where this job is can't be read right now; the plugin log says why.",
  /** Once the job is here and Messages between projects is off: said where what it holds up is shown. */
  messagesOff: "Messages are off. Turn them on in the Messages tab.",
  /** The Messages tile where the job was never turned on: an optional part. */
  optional: "Optional: lets projects that run apart message each other.",
  /** Said once above the document's controls while Switchboard does the job. */
  locked: "Switchboard does this job now, so this can't be changed here.",
  /** The same where Switchboard does not do it (a host without it), or while where the job is can't be told. */
  lockedOff: "Agent Vault doesn't do this job yet, so this can't be changed here.",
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
  /** Whether the token form can be used: the server takes a token only while the part does the job (`doesTheJob`). */
  tokenWritable: boolean;
}

interface Row {
  note: string;
  jump: boolean;
  tile: { tone: Tone; pill: string; messages?: string };
  /** Shown while the document gives the job to Switchboard (the only rows where it does carry one). */
  locked: string | null;
  /** Shown while the document gives the job here and the part does not take a token yet. */
  tokenLocked: string | null;
}

const WITH_SWITCHBOARD = { tone: "muted", pill: "With Switchboard" } as const;
const T = PHASE_TEXTS;

/**
 * The one table. Open in Messages wherever the Messages tab is the way on, also while the status is unread; waiting
 * and back point to Paseo's plugin list. While unread nothing claims where the job is: one sentence that says only
 * that, and the plugin's words for a state not read (Checking, Unknown). Where the job was turned on without
 * Switchboard no sentence names it. `done` has no row: the job is here and every surface says its own state.
 */
const TABLE: Record<Exclude<PhaseKey, "done">, Row> = {
  fresh: { note: T.fresh, jump: true, tile: { tone: "muted", pill: "Off", messages: T.optional }, locked: T.lockedOff, tokenLocked: null },
  before: { note: T.before, jump: true, tile: WITH_SWITCHBOARD, locked: T.locked, tokenLocked: null },
  copied: { note: T.before, jump: true, tile: WITH_SWITCHBOARD, locked: T.locked, tokenLocked: null },
  back: { note: T.back, jump: false, tile: WITH_SWITCHBOARD, locked: T.locked, tokenLocked: null },
  waiting: { note: T.waiting, jump: false, tile: WITH_SWITCHBOARD, locked: null, tokenLocked: T.tokenLater },
  starting: { note: T.starting, jump: true, tile: { tone: "pending", pill: "Not finished" }, locked: null, tokenLocked: T.tokenLater },
  "keys-refused": { note: T.keysRefused, jump: true, tile: { tone: "danger", pill: "Problem" }, locked: null, tokenLocked: T.tokenLater },
  "keys-refused-alone": { note: T.keysRefusedAlone, jump: true, tile: { tone: "danger", pill: "Problem" }, locked: null, tokenLocked: T.tokenLater },
  reading: { note: T.reading, jump: true, tile: { tone: "muted", pill: "Checking" }, locked: T.lockedOff, tokenLocked: T.tokenUnread },
  failed: { note: T.unread, jump: true, tile: { tone: "muted", pill: "Unknown" }, locked: T.lockedOff, tokenLocked: T.tokenUnread },
};

/** What every surface shows and allows under the document as saved and the takeover's status. */
export function phaseView(values: Settings, status: Known<TakeoverStatus>): PhaseView {
  const key: PhaseKey = status.state === "read" ? phaseOf(values, status.value) : status.state;
  const settingsWritable = jobHere(values, status);
  const tokenWritable = key === "done";
  if (key === "done") return { key, note: null, tiles: null, locked: null, tokenLocked: null, settingsWritable, tokenWritable };
  const row = TABLE[key];
  const { tone, pill } = row.tile;
  return {
    key,
    note: { text: row.note, jump: row.jump },
    tiles: { runs: { tone, pill, line: row.note }, messages: { tone, pill, line: row.tile.messages ?? row.note } },
    locked: settingsWritable ? null : row.locked,
    tokenLocked: settingsWritable ? row.tokenLocked : null,
    settingsWritable,
    tokenWritable,
  };
}
