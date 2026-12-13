// Every log line the Switchboard part writes and every error it raises is built here; the part logs
// them through its deps' `log`. Lines carry IDs and fixed words, never answer text, message text or a
// secret. A line that describes an error carries only `failureOf`, the error's code or class name, and
// nothing from its message, its stack or a path: an error from Paseo, Node or the file system can repeat
// a request's text, a token or a path in its message. Nothing in this file reads an error's message.
// Each stage adds its own section with the types it needs.

import type { AgentScheduleRow, PairNoteKind } from "../../shared/switchboard/rpc";

const PREFIX = "switchboard:";

/** An error code or class name a log line may carry. */
const PLAIN_WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * What `read` gives, or undefined when it throws: a getter or a proxy can throw anything, and a log line
 * is built in a catch handler, which must not raise a new error with its message.
 */
const unlessThrown = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

const codeOf = (error: unknown): unknown =>
  unlessThrown(() => (typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined));

/** An error's code (such as `EADDRINUSE`) when it is a plain word, else null. Never its message. */
export function errorCode(error: unknown): string | null {
  const code = codeOf(error);
  return typeof code === "string" && PLAIN_WORD.test(code) ? code : null;
}

/**
 * An error as every log line carries it: a fixed word with the error's code, or else its class
 * name, when that is a plain word or a whole number. Never its message.
 */
function failureOf(error: unknown): string {
  const code = codeOf(error);
  if ((typeof code === "string" && PLAIN_WORD.test(code)) || Number.isSafeInteger(code)) return `error (${String(code)})`;
  const name = unlessThrown(() => (error instanceof Error ? error.name : null));
  return typeof name === "string" && PLAIN_WORD.test(name) ? `error (${name})` : "error";
}

/** The part's one error class: a code that names it in a log line (see `failureOf`), and a message built here. */
class PluginError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The keys' refusals of the private folder, one of its files or a value to store. Their messages name
 * paths and a uid, never a file's content or a value; a log line carries only their code.
 */
export const storeError = {
  notAFolder: (dir: string) => new PluginError("STORE_NOT_A_FOLDER", `${dir} is a symlink or not a folder`),
  symlink: (path: string) => new PluginError("STORE_SYMLINK", `${path} is a symlink`),
  notAFile: (path: string) => new PluginError("STORE_NOT_A_FILE", `${path} is not a file`),
  otherUser: (path: string, uid: number) => new PluginError("STORE_OTHER_USER", `${path} belongs to another user (uid ${uid})`),
  malformed: (path: string) => new PluginError("STORE_MALFORMED", `${path} is malformed`),
  openToOthers: (path: string) => new PluginError("STORE_OPEN_TO_OTHERS", `${path} can be opened by other users than its owner`),
  mismatch: (dir: string) => new PluginError("STORE_MISMATCH", `the secret and the token hash in ${dir} were not stored together`),
  notStorable: (what: string) => new PluginError("STORE_NOT_STORABLE", `the ${what} to store is malformed`),
};

/** The part's own log lines, of no stage. */
export const partText = {
  /** The keys could not be opened (see `storeError`): the part does nothing until the next start. */
  keysUnusable: (error: unknown) =>
    `${PREFIX} the private folder cannot be used, so messages and schedules set by agents stay off until the next start: ${failureOf(error)}`,
};

/** A schedule as agents and the settings screen see it listed: never its prompt. */
export type ListedForAgent = Pick<AgentScheduleRow, "id" | "name" | "cron" | "timezone" | "nextRunAt" | "expiresAt">;

/** Control characters, line and paragraph separators, and bidi controls. */
const NOT_ON_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu;

/**
 * A name (a Paseo project's, a schedule's) as it may appear inside a fixed text: each run of control characters, line
 * breaks or bidi controls becomes one space, so the name cannot start a line of its own.
 */
export function oneLine(name: string): string {
  return name.replace(NOT_ON_ONE_LINE, " ").trim();
}

/** The agent list reader's error: the list did not end within its page limit. */
export const agentListError = {
  incomplete: () => new PluginError("AGENT_LIST_INCOMPLETE", "The agent list did not end within the page limit"),
};

/** The errors the part raises itself while deciding a request. */
export const requestError = {
  clientClosed: () => new PluginError("CLIENT_CLOSED", "the client closed the request before its end"),
  noAgentId: () => new PluginError("NO_AGENT_ID", "Paseo answered the create call without an agent ID"),
  timeLimit: (ms: number) => new PluginError("TIME_LIMIT", `no answer from Paseo within ${ms} ms`),
};

/**
 * Errors from a Paseo answer that reports a failure without rejecting. The answer's own error text
 * is not kept: it can repeat what the call was given.
 */
export const paseoError = {
  workspaceNotArchived: () => new PluginError("WORKSPACE_NOT_ARCHIVED", "Paseo answered the workspace archive with an error"),
};

/** The listener's error for a bind that threw something other than an error. */
export const listenerError = {
  notBound: () => new PluginError("LISTEN_FAILED", "the listener could not be bound"),
};

/** The code of every error an RPC fails with on purpose; its message is the settings screen's text. */
const SCREEN_CODE = "SCREEN_TEXT";

const screen = (text: string) => () => new PluginError(SCREEN_CODE, text);

/** The errors an RPC fails with, one per fixed text the settings screen shows. */
export const rpcError = {
  agentsUnlisted: screen("The agents could not be listed"),
  listsUnread: screen("Paseo's projects and providers could not be read"),
  settingsUnread: screen("The settings could not be read; see the plugin log"),
  rulesUnchecked: screen("The pair rules could not be checked: the settings or Paseo's projects and providers could not be read"),
  storeUnusable: screen("The plugin's private folder cannot be used; see the plugin log"),
  tokenNotStored: screen("The service token could not be stored; see the plugin log"),
  notAnAgentSchedule: screen("This is not an agent schedule of Switchboard's"),
  scheduleNotDeleted: screen("The schedule could not be deleted; see the plugin log"),
  notAnswered: screen("The plugin could not answer; see the plugin log"),
};

/** One of the fixed texts the settings screen gets from a failed RPC. */
export type ScreenText = keyof typeof rpcError;

/** Whether `error` is one of `rpcError`'s, which an RPC fails with on purpose. */
export const carriesScreenText = (error: unknown): boolean => error instanceof PluginError && error.code === SCREEN_CODE;

/** RPC log lines. */
export const rpcText = {
  failed: (name: string, error: unknown) => `${PREFIX} ${name} failed: ${failureOf(error)}`,
  /** The schedule list's runs could not be read: it answers without projects from runs and without results. */
  runsUnread: (name: string, error: unknown) => `${PREFIX} ${name}: the runs could not be read: ${failureOf(error)}`,
  /** The owner deleted an agent schedule on the settings screen. */
  scheduleDeleted: (scheduleId: string) => `${PREFIX} agent schedule ${scheduleId} deleted from the settings screen`,
};

/** The settings screen's note on a pair rule that cannot work, one per reason. */
export const pairNoteText: Record<PairNoteKind, string> = {
  "from-unlisted": "Paseo no longer lists the sending project.",
  "to-unlisted": "Paseo no longer lists the receiving project.",
  "to-no-root": "The receiving project has no root path, so no agent can be started there.",
  "provider-not-offered": "Paseo does not offer this provider (missing or switched off).",
  "model-not-offered": "The provider does not offer this model.",
};

