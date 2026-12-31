// The one fake Paseo host of the tests: the SDK's server context (settings, hooks, RPCs, notifications) and the Paseo
// calls hooks and RPC handlers get. It follows the Paseo of `PASEO_VERSION`, the SDK version the plugin builds
// against; test/sb-fake-host.test.ts pins what of it the tests rely on. Where a behaviour mirrors Paseo, its comment
// names the Paseo source it was read from (paths under `packages/server/src/server/` unless said otherwise; the
// version in the comment is the one it was read in). Every Paseo call and notification is recorded in `calls` (a
// settings read is not), every send Paseo would deliver other than through its queue in `violations`, and every call
// (`Call`: a call in `PASEO_CALLS`, a settings read, a notification) has the same switches: `fail`, `hang`, `late`
// (until `release`), `slowMs` and `paced`.
import assert from "node:assert/strict";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { SettingsDefinition } from "@getpaseo/plugin";
import type {
  PluginNotificationSendInput,
  PluginServerContext,
  PluginSessionOpenCapabilities,
  UsageSourceRegistration,
} from "@getpaseo/plugin/server";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { splitModelRef } from "../shared/paseo-values";
import { PASEO_CALLS, type PaseoCalls } from "../server/stop";
import { creations, messages } from "./paseo-receipts";
import { tempDir } from "./temp-dir";

/** The Paseo the fake follows: the version of `@getpaseo/plugin` in package.json (pinned in sb-fake-host). */
export const PASEO_VERSION = "0.23.2";

/** What a call on the client of an app's call fails with once that call has ended (plugins/plugin-process.js, 0.23.0). */
export const CALL_ENDED =
  "Caller-scoped context.paseo cannot be used after its handler returned; use the current handler's context.paseo or server.paseo.";

/** The account Paseo stands in for a caller it does not know, and what it hands on for an owner's app (same version). */
const SYSTEM_ACCOUNT = { id: "system", service: true, label: "System", permissions: [], metadata: {} };
export const APP_CALLER = {
  account: {
    id: "owner",
    service: false,
    label: "Owner",
    permissions: ["daemon.read", "daemon.manage", "workspace.read", "workspace.write", "workspace.manage"],
    metadata: {},
  },
  origin: { sessionId: "session-1", transport: "direct" },
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Handler = (payload: any, context: any) => unknown;
type Groups = typeof PASEO_CALLS;

/** A call by its place in `PASEO_CALLS` (`agent.send`), a settings read or a notification. */
export type Call =
  { [G in keyof Groups]: `${G}.${keyof Groups[G] & string}` }[keyof Groups] | "settings.read" | "notifications.send";

/** A call as `calls` records it and `paced` sees it: the call (a `Call`), the agent or workspace, the argument. */
export type PacedCall = { op: string; id?: string; arg?: unknown };

/** A call the fake makes, by its `Call`. */
type HostCall = PacedCall & { op: Call };

/**
 * The fake's side of `PaseoCalls`: every group and call there, with Paseo's parameters; the answers are the fake's, so
 * an SDK change of a call's parameters fails the typecheck here, one of its answer's shape does not.
 */
type Answers<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => unknown ? (...args: A) => Promise<unknown> : T[K];
};
type AgentRef = ReturnType<PaseoCalls["agents"]["ref"]>;
type FakeCalls = {
  [G in keyof PaseoCalls]: G extends "agents"
    ? Answers<Omit<PaseoCalls["agents"], "ref">> & {
        ref(id: string): Answers<Omit<AgentRef, "timeline">> & { timeline: Answers<AgentRef["timeline"]> };
      }
    : G extends "workspaces"
      ? Answers<Pick<PaseoCalls["workspaces"], "list">> & {
          ref(id: string): Answers<ReturnType<PaseoCalls["workspaces"]["ref"]>>;
        }
      : Answers<PaseoCalls[G]>;
};

export type TimelineItem =
  /** `clientMessageId`: the ID it was sent with, which a history Paseo reads anew from Claude has lost. */
  | { type: "user_message"; text: string; clientMessageId?: string }
  | { type: "assistant_message"; text: string }
  | { type: "reasoning"; text: string }
  | {
      type: "tool_call";
      name: string;
      callId: string;
      status: "completed";
      detail: { type: "unknown"; input: null; output: null };
      error: null;
    };

export interface TimelineEntry {
  item: TimelineItem;
  turnId?: string;
  /** Paseo's mark of a turn that came to its end, on one of its rows; a failed or stopped turn has none. */
  turnMetrics?: { id: string; value: string }[];
}

export interface FakeTerminal {
  id: string;
  workspaceId: string;
  cwd: string;
  name: string;
}

export interface FakeAgent {
  id: string;
  workspaceId?: string;
  cwd: string;
  provider: string;
  title: string | null;
  labels: Record<string, string>;
  metadata: Record<string, Json>;
  archivedAt: string | null;
  pendingPermissions: unknown[];
  /** The model Paseo's snapshot of the agent names; none unless set. */
  model?: string | null;
  /** A turn is in flight (Paseo's status `running`); a permission request also keeps the turn in flight. */
  running?: boolean;
  /** A status other than `running` or `idle` (Paseo's lifecycle), over `running`. */
  lifecycle?: "initializing" | "error" | "closed";
  /** What its last turn failed with; Paseo clears it as the next one begins. */
  lastError?: string;
  /** The turn that ended last, however it ended: the snapshot names it before the hook tells of the end (`fire`). */
  lastSettledTurnId?: string;
  /** When its last message from a user was recorded; never unless set. */
  lastUserMessageAt?: string;
  /** When Paseo created the agent; a fixed time a day before the tests' `NOW` unless set. */
  createdAt?: string;
  /**
   * What the snapshot says of its background work, its heartbeats and what else Paseo's daemon does for it counted in;
   * none unless set. `daemonCount` is how many of the rest are the daemon's, which only their list tells.
   */
  backgroundWork?: { count: number; heartbeatCount?: number; daemonCount?: number };
  /** Another turn follows the last by itself. */
  nextTurnPending?: boolean;
  /** Messages Paseo queued behind the running turn or an open permission, not yet delivered. */
  queued?: string[];
  background: boolean;
  /**
   * Paseo's internal helper agents (branch-name and git-metadata generators). Paseo creates them
   * without a workspace (agent/agent-response-loop.ts:385-388) and never lists them.
   */
  internal?: boolean;
  timeline: TimelineEntry[] | "unreadable";
  /** Of its history: another one once Paseo built that anew, so a cursor of the one before is stale. */
  epoch?: string;
  /** For agents the plugin created: the `env` the `agent.open.before` hooks produced. */
  env?: Record<string, string>;
}

export interface FakeWorkspace {
  id: string;
  /** Null for a workspace without a project, which Paseo 0.22 has. */
  projectId: string | null;
  projectName: string;
  cwd: string;
  archivedAt: string | null;
  /** What plugins stored on the workspace (`setMetadata`); none unless set. */
  metadata?: Record<string, Json>;
  /** A workspace Paseo keeps out of its list unless asked for background ones. */
  background?: boolean;
  /** What Paseo's descriptor says goes on in it, a subagent that outlives its chat's turn included; `done` unless set. */
  status?: "needs_input" | "failed" | "running" | "waiting" | "attention" | "done";
  /** When something last happened in it, in milliseconds; 0 unless set. */
  activeAt?: number;
}

/** A workspace of project `projectId` named `projectName` (the project's display name), not archived. */
export const workspace = (
  id: string,
  projectId: string | null,
  projectName: string,
  more: Partial<FakeWorkspace> = {},
): FakeWorkspace => ({ id, projectId, projectName, cwd: `/projects/${projectId}`, archivedAt: null, ...more });

/** A project in Paseo's project list: `projectId`, display name and root path. */
export interface FakeProject {
  projectId: string;
  name: string;
  rootPath: string;
}

/** A provider in Paseo's provider snapshot. */
export interface FakeProvider {
  provider: string;
  label?: string;
  enabled?: boolean;
  status?: string;
  models?: Array<{ id: string; label: string; isDefault?: boolean }>;
  modes?: Array<{ id: string; label: string }>;
  defaultModeId?: string | null;
  /**
   * Whether the provider starts its harness behind a plugin's wrap: a listed provider without `true` fails a wrapped
   * open, as in Paseo; a provider the test lists not at all stands for a built-in one, which all do.
   */
  launchWrap?: boolean;
}

export const prompt = (text: string, turnId?: string): TimelineEntry => ({
  item: { type: "user_message", text },
  turnId,
});
export const answer = (text: string, turnId?: string): TimelineEntry => ({
  item: { type: "assistant_message", text },
  turnId,
});
/** The end of a turn that came to its end: its last answer, with Paseo's mark. */
export const ended = (text: string, turnId?: string): TimelineEntry => ({
  ...answer(text, turnId),
  turnMetrics: [{ id: "model", value: "claude-opus-5" }],
});
export const reasoning = (text: string, turnId?: string): TimelineEntry => ({
  item: { type: "reasoning", text },
  turnId,
});
export const toolCall = (name: string, turnId?: string): TimelineEntry => ({
  item: {
    type: "tool_call",
    name,
    callId: `call-${name}`,
    status: "completed",
    detail: { type: "unknown", input: null, output: null },
    error: null,
  },
  turnId,
});

// Paseo's turn grouping (0.18.2 packages/protocol/src/timeline-turn.ts:2-23 `continuesTimelineTurn`):
// turn IDs decide when both rows have one, otherwise a prompt or a delivered-prompt tool call starts
// a new turn. A tail page with `wholeTurns` reaches back to its turn's start and `hasOlder` says
// whether rows lie before it (agent/timeline-projection.ts:467-490 `selectTail`).
const DELIVERED = new Set(
  `heartbeat agent_message agent_finished agent_errored agent_needs_permission agent_closed`.split(" "),
);
function isTrigger(item: TimelineItem): boolean {
  return item.type === "user_message" || (item.type === "tool_call" && DELIVERED.has(item.name));
}
/** The most one timeline page holds (`TIMELINE_PAGE_BUDGET` in agent/timeline/internal/page-selector.ts, 0.23.0). */
const PAGE_ROWS = 200;
const PAGE_BYTES = 512 * 1024;

function continues(previous: TimelineEntry, next: TimelineEntry): boolean {
  if (previous.turnId !== undefined && next.turnId !== undefined) return previous.turnId === next.turnId;
  return !isTrigger(next.item);
}

/** The read-only capabilities an open gets unless a test gives others: a provider that applies appended texts. */
export const CAPABILITIES: PluginSessionOpenCapabilities = {
  tools: false,
  disabledTools: [],
  appendSystemPrompt: true,
  mcpServers: false,
};

/** The keys an `agent.open.before` result may have besides `capabilities`. */
const OPEN_KEYS = new Set([
  ...["agentId", "workspaceId", "provider", "cwd", "reason", "purpose", "title", "background", "labels"],
  ...["metadata", "appendSystemPrompt", "tools", "env", "mcpServers", "wrap"],
]);
/** What a hook may not change; `background` and `metadata` count only when the result has them. */
const OPEN_TARGET = ["agentId", "workspaceId", "provider", "cwd", "reason", "purpose", "title", "labels"];

/** 0.21.0's `capabilitiesChanged`: only the fields a result sets are compared. */
function capabilitiesChanged(
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown> | undefined,
): boolean {
  if (next === undefined) return false;
  if (previous === undefined) return true;
  return ["tools", "disabledTools", "appendSystemPrompt", "mcpServers"].some(
    (key) => next[key] !== undefined && !isDeepStrictEqual(next[key], previous[key]),
  );
}

/**
 * Checks one `agent.open.before` result as Paseo does and returns the request the next hook gets: a changed target
 * fails the open; `capabilities` are read-only (a field set to another value fails the open, a field or object left
 * out means unchanged); unknown keys are dropped (0.21.0 `S/plugins/lifecycle/index.ts:390-411`, `:452-480`).
 */
function checkOpenResult(previous: Record<string, any>, result: Record<string, any>): Record<string, any> {
  const unknown = Object.keys(result).filter((key) => !OPEN_KEYS.has(key) && key !== "capabilities");
  const changed =
    OPEN_TARGET.some((key) => !isDeepStrictEqual(previous[key], result[key])) ||
    (result.background !== undefined && result.background !== previous.background) ||
    (result.metadata !== undefined && !isDeepStrictEqual(result.metadata, previous.metadata)) ||
    capabilitiesChanged(previous.capabilities, result.capabilities);
  if (changed)
    throw new Error("agent.open.before hooks can only change env, tools, mcpServers, appendSystemPrompt, and wrap");
  const kept = Object.fromEntries(Object.entries(result).filter(([key]) => !unknown.includes(key)));
  return {
    ...kept,
    background: previous.background,
    metadata: previous.metadata,
    ...(previous.capabilities !== undefined ? { capabilities: previous.capabilities } : {}),
    ...(kept.appendSystemPrompt === undefined && previous.appendSystemPrompt !== undefined
      ? { appendSystemPrompt: previous.appendSystemPrompt }
      : {}),
  };
}

/** The launch hooks whose request carries a `wrap`. */
export const WRAP_HOOKS = ["agent.open.before", "terminal.create.before", "command.run.before"] as const;

/**
 * Checks the `wrap` of one launch hook's result as Paseo does (S5 ticket 02, live with 0.21.1): its first element is an
 * absolute path, and once a hook selected a wrap a later one may leave it out or return the same one; a different one
 * fails the operation (E220). Returns the wrap the next hook gets.
 */
function checkWrap(hook: string, previous: unknown, result: Record<string, any>): unknown {
  const wrap: unknown = result.wrap;
  if (wrap === undefined) return previous;
  if (!Array.isArray(wrap) || wrap.length === 0 || wrap.some((part) => typeof part !== "string"))
    throw new Error(`${hook} wrap must be a non-empty array of strings`);
  if (!(wrap[0] as string).startsWith("/")) throw new Error(`${hook} wrap executable must be an absolute path`);
  if (previous !== undefined && !isDeepStrictEqual(previous, wrap))
    throw new Error(`${hook} hooks cannot change a wrap an earlier hook selected`);
  return structuredClone(wrap);
}

/** A settings document of the plugin as the host stores it: raw values, a revision, its definition once registered. */
interface SettingsDocument {
  definition: SettingsDefinition<any> | null;
  stored: unknown;
  revision: number;
  listeners: Set<(state: any) => unknown>;
}

/** What a server context member the plugin does not use answers: it is not modelled. */
const unused = (name: string) => () => {
  throw new Error(`the fake host does not model ${name}`);
};

export function createHost() {
  const dir = tempDir("av-host-test-");
  const hooks = new Map<string, Handler[]>();
  const rpcs = new Map<string, { contract: any; handler: Handler }>();
  const subscriptions = new Map<string, { contract: any; handler: Handler }>();
  const documents = new Map<string, SettingsDocument>();
  const document = (id: string): SettingsDocument => {
    let doc = documents.get(id);
    if (!doc) documents.set(id, (doc = { definition: null, stored: {}, revision: 1, listeners: new Set() }));
    return doc;
  };

  /** While set, the call fails: with the Error given, or with `<call> failed`. */
  const fail: Partial<Record<Call, boolean | Error>> = {};
  /** While set, the call never settles. */
  const hang: Partial<Record<Call, boolean>> = {};
  /**
   * While set, Paseo takes the call and completes it only on `release(call)`: a call that settles after the plugin's
   * time limit, as Paseo cannot cancel one. A late create makes its agent only once released; a late settings read
   * answers with the document stored then.
   */
  const late: Partial<Record<Call, boolean>> = {};
  const held = new Map<Call, Array<() => void>>();
  /** How much later Paseo answers the call, in ms: a slow Paseo, for a test of a time limit. */
  const slowMs: Partial<Record<Call, number>> = {};
  /**
   * When set, every call waits on it after its call-time checks, before it takes effect and answers; a rejection fails
   * the call there. A model test lets fast-check's scheduler decide here when each call answers.
   */
  const paced: { by: ((call: PacedCall) => Promise<void>) | null } = { by: null };

  const agents = new Map<string, FakeAgent>();
  const workspaces = new Map<string, FakeWorkspace>();
  /** The IDs of agents whose open failed at their create, so Paseo never registered them. */
  const failedOpens = new Set<string>();
  /** Projects in Paseo's list, besides those derived from workspaces. Order is creation order. */
  const projects = new Map<string, FakeProject>();
  const providers: FakeProvider[] = [];
  const terminals = new Map<string, FakeTerminal>();
  let terminalsMade = 0;
  /**
   * Paseo's daemon config as `config.get` answers it: only the parts a test sets (the agent tools' switches); Paseo
   * fills the rest with its defaults, which the plugin does not read.
   */
  const daemonConfig: { value: Record<string, unknown> } = { value: {} };
  /**
   * Where a created agent lands. By default as Paseo: a new workspace in the oldest listed project
   * whose root path is the `cwd`, else no project. A test can place it elsewhere.
   */
  const placement_: { created: ((options: any) => FakeProject | null) | null } = { created: null };
  let createdCount = 0;

  /**
   * Awaited in a create asked with a key (`idempotencyKey`): `before` while Paseo makes the agent and nobody knows it
   * yet, `after` once it is saved and the creation has not ended. One that throws fails the creation there, one that
   * waits leaves it under way.
   */
  const creating = { before: () => Promise.resolve(), after: () => Promise.resolve() };
  /**
   * Awaited in a send with a message ID: `before` until Paseo keeps the message, `after` once the agent has it and
   * Paseo has not written that down yet.
   */
  const sending = { before: () => Promise.resolve(), after: () => Promise.resolve() };
  const created = creations((id) => agents.has(id));
  const sent = messages({
    ready: (id) => {
      const a = agents.get(id);
      return a !== undefined && a.running !== true && a.pendingPermissions.length === 0;
    },
    deliver: ({ agentId, messageId, text }) => {
      const a = known(agentId);
      // As Paseo: a message sent without `unarchive: false`, which its client cannot say, opens an archived agent again.
      a.archivedAt = null;
      if (a.timeline !== "unreadable")
        a.timeline.push({ item: { type: "user_message", text, clientMessageId: messageId } });
    },
    // By its ID, or as the last message of a user when that has none (agent/agent-messages/internal/submitted.ts).
    shows: ({ agentId, messageId, text }) => {
      const timeline = agents.get(agentId)?.timeline ?? [];
      if (timeline === "unreadable") return false;
      const users = timeline.flatMap(({ item }) => (item.type === "user_message" ? [item] : []));
      const last = users.at(-1);
      const byText = last !== undefined && last.clientMessageId === undefined && last.text.trim() === text.trim();
      return byText || users.some((item) => item.clientMessageId === messageId);
    },
    before: () => sending.before(),
    after: () => sending.after(),
  });

  /** The reloads and sends Paseo completed: a call is recorded in `calls` before it may fail. */
  const completed = new WeakSet<PacedCall>();
  /** Every call the plugin made, in order. */
  const calls: PacedCall[] = [];
  /**
   * Sends Paseo would have delivered other than through its queue for non-agent senders: any
   * behaviour but `queue`, a sending agent ID, or an archived recipient. Such a send interrupts or
   * steers a running turn, clears open permissions and unarchives; every stage-2 test fails on one.
   */
  const violations: Array<{ id: string; options: unknown; why: string }> = [];
  /** Every `notifications.send` input, in order. */
  const notifications: PluginNotificationSendInput[] = [];
  /**
   * What `notifications.send` answers: one of Paseo's results, or a status no Paseo gives yet, as a later one may
   * add. `suppressed` is Paseo 0.21.0's answer while the owner's desktop or web app shows the agent the notification
   * opens; a send that opens no agent is sent then (0.21.0 `S/plugins/notifications.ts:340-362`,
   * `public-docs/plugins/reference.md:1104-1111`).
   */
  const notify: { result: "sent" | "deduplicated" | "rate_limited" | "suppressed" | "a-later-status" } = {
    result: "sent",
  };
  /** Every usage source the plugin registered, in order. */
  const usageSources: UsageSourceRegistration[] = [];
  /** The plugin's log lines, as the harnesses hand the plugin its `log`. */
  const logs: string[] = [];

  /** Records the call, runs its call-time `checks`, then fails, hangs, waits or is held as its switches say. */
  async function take(call: HostCall, checks?: () => void): Promise<void> {
    calls.push(call);
    checks?.();
    await gate(call.op);
    await settle(call);
  }
  async function gate(op: Call): Promise<void> {
    const failing = fail[op];
    if (failing) throw failing instanceof Error ? failing : new Error(`${op} failed`);
    if (hang[op]) await new Promise<never>(() => {});
    const ms = slowMs[op] ?? 0;
    if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
  }
  /** After the call-time checks: waits for `paced`, then for `release` while the call is late. */
  async function settle(call: HostCall): Promise<void> {
    await paced.by?.(call);
    if (late[call.op]) await new Promise<void>((resolve) => held.set(call.op, [...(held.get(call.op) ?? []), resolve]));
  }

  /** Each agent as its snapshot said it last, and how often it was another one: Paseo's `updatedAt` moves on with it. */
  const changes = new WeakMap<FakeAgent, { as: string; count: number }>();
  function updatedAt(a: FakeAgent): string {
    const as = JSON.stringify([a.running, a.lifecycle, a.lastError, a.pendingPermissions, a.archivedAt, a.timeline]);
    const last = changes.get(a);
    const count = last === undefined ? 0 : last.count + (last.as === as ? 0 : 1);
    changes.set(a, { as, count });
    return new Date(Date.parse("2026-12-04T08:00:00.000Z") + count).toISOString();
  }

  function snapshot(a: FakeAgent) {
    return {
      id: a.id,
      provider: a.provider,
      cwd: a.cwd,
      ...(a.workspaceId ? { workspaceId: a.workspaceId } : {}),
      model: a.model ?? null,
      createdAt: a.createdAt ?? "2026-12-04T08:00:00.000Z",
      updatedAt: updatedAt(a),
      ...(a.lastError === undefined ? {} : { lastError: a.lastError }),
      lastUserMessageAt: a.lastUserMessageAt ?? null,
      lastSettledTurnId: a.lastSettledTurnId ?? null,
      status: a.lifecycle ?? (a.running ? "running" : "idle"),
      capabilities: {},
      currentModeId: null,
      availableModes: [],
      pendingPermissions: a.pendingPermissions,
      ...(a.backgroundWork ? { backgroundWork: { ...a.backgroundWork, daemonCount: undefined } } : {}),
      ...(a.nextTurnPending ? { nextTurnPending: true } : {}),
      persistence: null,
      title: a.title,
      labels: { ...a.labels },
      metadata: structuredClone(a.metadata),
      archivedAt: a.archivedAt,
      background: a.background,
    };
  }

  // As Paseo 0.18.2's agent fetch (session.ts:6060-6127 `resolveAgentIdentifier`): the ID trimmed;
  // an internal agent by its exact ID only; else the exact ID, and unless it has the form of a full
  // agent ID, a unique ID prefix, then a unique title. An empty or ambiguous identifier makes the
  // call fail; no match is null.
  const FULL_AGENT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  function resolveAgent(id: string): FakeAgent | undefined {
    const key = id.trim();
    if (key === "") throw new Error("Agent identifier cannot be empty");
    const exact = agents.get(key);
    if (exact) return exact;
    if (FULL_AGENT_ID.test(key)) return undefined;
    const known = [...agents.values()].filter((a) => !a.internal);
    const prefixed = known.filter((a) => a.id.startsWith(key));
    if (prefixed.length > 1) throw new Error(`Agent identifier ${key} is ambiguous`);
    if (prefixed.length === 1) return prefixed[0];
    const titled = known.filter((a) => a.title === key);
    if (titled.length > 1) throw new Error(`Agent title ${key} is ambiguous`);
    return titled[0];
  }

  function placement(a: FakeAgent) {
    const ws = a.workspaceId ? workspaces.get(a.workspaceId) : undefined;
    if (!ws) return null;
    return {
      projectKey: ws.projectId,
      projectName: ws.projectName,
      workspaceName: null,
      checkout: {
        cwd: ws.cwd,
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: ws.cwd,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    };
  }

  /** The request each agent was opened with last. */
  const opened = new Map<string, Record<string, any>>();
  /** Whether a reload runs the open hooks again, as Paseo's does; off, a test runs them by hand. */
  const reloadOpens = { value: false };
  /** Each agent's processes, for a reload: Paseo ends them after the open hook, and starts one with what that answered. */
  const processes = new Map<
    string,
    { ends: Array<() => Promise<void>>; begin: (opened: Record<string, any>) => Promise<unknown> }
  >();
  const known = (id: string): FakeAgent => {
    const a = agents.get(id);
    if (!a) throw new Error(`Agent not found: ${id}`);
    return a;
  };
  /** As Paseo's client writes metadata: top-level keys replace, `null` removes the key. */
  const patched = (metadata: Record<string, Json>, patch: Record<string, Json>) => {
    for (const [key, value] of Object.entries(patch))
      if (value === null) delete metadata[key];
      else metadata[key] = structuredClone(value);
  };
  /**
   * As Paseo 0.23.0 (session.ts `handleFetchAgent`): no agent either for one in a workspace without a project, as a
   * plugin's client doesn't say that it knows those (plugins/plugin-process.ts).
   */
  const refresh = (a: FakeAgent | undefined) =>
    a && workspaces.get(a.workspaceId ?? "")?.projectId !== null ? { agent: snapshot(a), project: placement(a) } : null;

  function agentRef(id: string) {
    return {
      id,
      /**
       * As Paseo 0.18.2's `fetch_agent` (session.ts:8949-8981): the agent the identifier resolves
       * to (`resolveAgent`), archived ones included with `archivedAt` set, with its placement
       * (session.ts:2505-2528: `projectKey` is the project ID; null without a workspace); null
       * when nothing resolves.
       */
      async refresh() {
        await take({ op: "agent.refresh", id });
        return refresh(resolveAgent(id));
      },
      /** As `refresh`, after Paseo reloaded the agent's session. */
      async reload() {
        const call: HostCall = { op: "agent.reload", id };
        await take(call);
        known(id);
        const last = opened.get(id);
        if (reloadOpens.value && last) {
          const answer = await openSession({ ...last, reason: "refresh" });
          const running = processes.get(id);
          await Promise.all((running?.ends.splice(0) ?? []).map((end) => end()));
          await running?.begin(answer);
        }
        const reloaded = refresh(known(id));
        completed.add(call);
        return reloaded;
      },
      async setMetadata(patch: Record<string, Json>) {
        await take({ op: "agent.setMetadata", id, arg: structuredClone(patch) });
        patched(known(id).metadata, patch);
      },
      async archive() {
        await take({ op: "agent.archive", id });
        const a = known(id);
        // As Paseo: an archived agent keeps its first `archivedAt` and stays readable
        // (session.ts:3957-3991, agent/lifecycle-command.ts:224-233).
        a.archivedAt ??= "2026-12-04T09:00:00.000Z";
        // What waits for an archived agent is withdrawn (agent/agent-messages/delivery.ts `clearRecipient`).
        sent.withdraw(id);
        return { archivedAt: a.archivedAt };
      },
      /**
       * As Paseo's client: records the text and the options as given; the text joins the timeline.
       * As Paseo 0.18.2 (session.ts:9560-9607): a send without a sending agent and with
       * `activeTurnBehavior: "queue"` is queued behind a running turn or an open permission, which
       * stays open; any other send interrupts or steers, clears open permissions and unarchives
       * (agent/agent-prompt.ts:440-448). The fake never delivers what it queued, but a message sent with an ID, which
       * Paseo knows again (`paseo-receipts.ts`): `messages.deliver`.
       */
      async send(text: string, options?: { activeTurnBehavior?: string; sourceAgentId?: string; messageId?: string }) {
        const call: HostCall = {
          op: "agent.send",
          id,
          arg: { text, options: options === undefined ? undefined : structuredClone(options) },
        };
        calls.push(call);
        await gate(call.op);
        const a = known(id);
        if (a.archivedAt)
          violations.push({ id, options: structuredClone(options), why: "sent into an archived agent" });
        await settle(call);
        const busy = a.running === true || a.pendingPermissions.length > 0;
        const queued = options?.activeTurnBehavior === "queue" && options.sourceAgentId === undefined;
        if (queued && options.messageId !== undefined) {
          const { activeTurnBehavior, messageId } = options;
          await sent.accept({ agentId: a.id, messageId, text, activeTurnBehavior });
          completed.add(call);
          return;
        }
        if (!queued) {
          violations.push({
            id,
            options: structuredClone(options),
            why: busy ? "direct send into a busy agent" : "direct send",
          });
          // As Paseo's direct send: unarchives, clears open permissions, interrupts the turn.
          a.archivedAt = null;
          a.pendingPermissions = [];
          a.running = false;
        }
        // As Paseo's queue for non-agent senders: kept until the turn ended, permissions untouched.
        if (queued && busy) (a.queued ??= []).push(text);
        else if (a.timeline !== "unreadable") a.timeline.push(prompt(text));
        completed.add(call);
      },
      backgroundWork: {
        /**
         * As Paseo 0.23.0 (agent/background-work/index.js): the daemon's items have IDs of their own namespaces. Where no
         * process has told of its work yet, also after a reload, there is no list (session.js `readAgentBackgroundWork`).
         */
        async list() {
          await take({ op: "agentBackgroundWork.list", id });
          if (known(id).backgroundWork === undefined) throw new Error("Background work inventory is unavailable");
          const { count = 0, heartbeatCount = 0, daemonCount = 0 } = known(id).backgroundWork ?? {};
          return Array.from({ length: count }, (_, i) => ({
            id:
              i < heartbeatCount
                ? `heartbeat:${i}`
                : i < heartbeatCount + daemonCount
                  ? `daemon:change-request-watch:${i}`
                  : `task-${i}`,
            kind: "shell",
            description: "background work",
            startedAt: "2026-12-04T08:00:00.000Z",
          }));
        },
      },
      timeline: {
        async refetch(
          options: {
            direction?: string;
            limit?: number;
            wholeTurns?: boolean;
            cursor?: { epoch: string; seq: number };
          } = {},
        ) {
          const call: HostCall = { op: "agentTimeline.refetch", id, arg: { ...options } };
          calls.push(call);
          const a = known(id);
          if (a.timeline === "unreadable") throw new Error("timeline unavailable");
          await gate(call.op);
          await settle(call);
          const direction = options.direction ?? "tail";
          assert.ok(
            direction === "tail" ||
              (direction === "before" && options.cursor) ||
              (direction === "after" && !options.cursor && !options.wholeTurns),
            "tail pages, those before one, or the first",
          );
          // An archived agent stays readable. Paseo 0.18.2 reloads it in history mode and rebuilds
          // its timeline from the provider's history without turn IDs (session.ts:8983-9010,
          // agent/agent-manager.ts:249, :4442-4448, :5459-5478 `replayProviderHistoryEntry`).
          const all = a.archivedAt ? a.timeline.map(({ item }): TimelineEntry => ({ item })) : a.timeline;
          // As Paseo 0.23.0 (agent/timeline/internal/fetch-page.ts): a cursor of another epoch gets the tail, `reset`.
          const epoch = a.epoch ?? "e1";
          const stale = direction === "before" && options.cursor!.epoch !== epoch;
          const rows = direction === "before" && !stale ? all.slice(0, options.cursor!.seq - 1) : all;
          // As page-selector.ts there: no page goes past `TIMELINE_PAGE_BUDGET`, also not to reach its turn's start, but
          // each has a row. A row's bytes are its JSON's, near enough.
          const limit = Math.min(PAGE_ROWS, Math.max(1, options.limit ?? PAGE_ROWS));
          let start = rows.length;
          let end = rows.length;
          let bytes = 0;
          if (direction === "after") {
            start = 0;
            end = Math.min(rows.length, limit);
          } else
            while (start > 0) {
              const row = rows[start - 1]!;
              const within = rows.length - start < limit;
              if (!within && !(options.wholeTurns && continues(row, rows[start]!))) break;
              bytes += JSON.stringify(row).length;
              if (start < rows.length && (rows.length - start >= PAGE_ROWS || bytes > PAGE_BYTES)) break;
              start--;
            }
          return {
            requestId: "r",
            agentId: id,
            agent: snapshot(a),
            direction,
            projection: "projected",
            epoch,
            reset: stale,
            staleCursor: stale,
            gap: false,
            window: { minSeq: 0, maxSeq: all.length, nextSeq: all.length + 1 },
            startCursor: rows.length > 0 ? { epoch, seq: start + 1 } : null,
            endCursor: rows.length > 0 ? { epoch, seq: end } : null,
            hasOlder: start > 0,
            hasNewer: end < all.length,
            entries: rows.slice(start, end).map((row, i) => ({
              provider: a.provider,
              item: row.item,
              ...(row.turnId !== undefined ? { turnId: row.turnId } : {}),
              ...(row.turnMetrics !== undefined ? { turnMetrics: row.turnMetrics } : {}),
              timestamp: "2026-12-04T08:00:00.000Z",
              seqStart: start + i + 1,
              seqEnd: start + i + 1,
              sourceSeqRanges: [],
              collapsed: [],
            })),
            error: null,
          };
        },
      },
    };
  }

  /**
   * Makes the agent `id` and opens its session. `keyed`: for a create asked with a key, which Paseo can be asked for
   * once more, so nobody finds the agent before it is made whole, and none is made once the daemon died.
   */
  async function makeAgent(
    id: string,
    options: any,
    selection: string,
    keyed?: { alive(): boolean } & typeof creating,
  ): Promise<void> {
    const project = placement_.created
      ? placement_.created(structuredClone(options))
      : projectForDirectory(options.cwd);
    let workspaceId: string | undefined;
    if (project) {
      workspaceId = `ws-${id}`;
      workspaces.set(workspaceId, {
        id: workspaceId,
        projectId: project.projectId,
        projectName: project.name,
        cwd: options.cwd,
        archivedAt: null,
      });
    }
    const agent: FakeAgent = {
      id,
      workspaceId,
      cwd: options.cwd,
      provider: splitModelRef(selection)!.provider,
      title: options.title ?? null,
      labels: { ...(options.labels ?? {}) },
      metadata: structuredClone(options.metadata ?? {}),
      archivedAt: null,
      pendingPermissions: [],
      background: options.background === true,
      timeline: options.prompt !== undefined ? [prompt(options.prompt)] : [],
    };
    if (!keyed) agents.set(id, agent);
    // As Paseo: creating an agent opens its session, which runs `agent.open.before` while the
    // create call is still waiting. Paseo registers the agent only after its open (0.21.2
    // agent-manager.js:1407-1458, `registerSession` after `buildLaunchContext`), so an open that
    // fails leaves no agent behind.
    const opening = openSession({
      agentId: id,
      workspaceId: workspaceId ?? "",
      provider: agent.provider,
      cwd: agent.cwd,
      reason: "create",
      purpose: "interactive",
      title: agent.title,
      background: agent.background,
      labels: { ...agent.labels },
      metadata: structuredClone(agent.metadata),
      tools: [],
      env: {},
      mcpServers: [],
      capabilities: CAPABILITIES,
    });
    let answered: Record<string, any>;
    try {
      answered = await opening;
      await keyed?.before();
    } catch (error) {
      agents.delete(id);
      failedOpens.add(id);
      throw error;
    }
    agent.env = answered.env;
    if (!keyed) return;
    if (!keyed.alive()) return;
    agents.set(id, agent);
    await keyed.after();
  }

  const paseo = {
    agents: {
      ref: agentRef,
      async create({ onEvent, ...options }: any) {
        // As Paseo's client: `config.provider` must be "provider/model", the title 1 to 200 characters.
        const selection = String(options?.config?.provider ?? "");
        const slash = selection.indexOf("/");
        await take({ op: "agents.create", arg: structuredClone(options) }, () => {
          if (slash <= 0 || slash === selection.length - 1)
            throw new Error('Expected config.provider in "provider/model" format');
          if (options.title !== undefined && (options.title.trim().length < 1 || options.title.trim().length > 200))
            throw new Error("Agent title must be 1-200 characters");
        });
        const { idempotencyKey: key, agentId, ...rest } = options;
        if (key === undefined) {
          const id = `created-${++createdCount}`;
          await makeAgent(id, options, selection);
          return agentRef(id);
        }
        await created.create({
          key,
          agentId,
          request: { ...rest, agentId },
          onEvent,
          make: (alive) => makeAgent(agentId, options, selection, { alive, ...creating }),
        });
        return agentRef(agentId);
      },
      async list(options: any = {}) {
        await take({ op: "agents.list", arg: structuredClone(options) });
        const filter = options.filter ?? {};
        const includeBackground = options.includeBackground === true || filter.includeBackground === true;
        // As Paseo 0.18.2's agent list (`fetch_agents`): archived agents only with `includeArchived`;
        // background agents only with `includeBackground`, as the plugin's client has the capability
        // `backgroundAgents` (@getpaseo/client connection/index.js:92-114); internal helper agents
        // never, whatever the filter says (agent/directory.ts:158-166 `admits`); agents without a
        // placement never (session.ts:6241). Pages of at most 200 (protocol messages.ts:1462).
        const matching = [...agents.values()].filter((a) => {
          if (a.archivedAt && filter.includeArchived !== true) return false;
          if (a.background && !includeBackground) return false;
          if (a.internal) return false;
          if (placement(a) === null) return false;
          for (const [k, v] of Object.entries((filter.labels ?? {}) as Record<string, string>))
            if (a.labels[k] !== v) return false;
          return true;
        });
        // As Paseo 0.18.2's sorted agent list (session.ts:6365-6395): `created_at` descending orders by
        // `createdAt`, newest first, ties by ID; without a sort, insertion order stands in for `updated_at`.
        const sort = options.sort?.[0];
        if (sort?.key === "created_at") {
          const at = (a: FakeAgent) => Date.parse(snapshot(a).createdAt);
          matching.sort(
            (x, y) => (sort.direction === "asc" ? at(x) - at(y) : at(y) - at(x)) || x.id.localeCompare(y.id),
          );
        }
        // Small pages, so that a plugin reading only the first page misses agents.
        const limit = Math.min(options.page?.limit ?? 200, 2);
        const offset = options.page?.cursor ? Number(options.page.cursor) : 0;
        const page = matching.slice(offset, offset + limit);
        const hasMore = offset + limit < matching.length;
        return {
          requestId: "r",
          entries: page.map((a) => ({ agent: snapshot(a), project: placement(a) })),
          pageInfo: { nextCursor: hasMore ? String(offset + limit) : null, prevCursor: null, hasMore },
        };
      },
    },
    workspaces: {
      /**
       * The workspaces not archived, background ones only with `includeBackground`, in pages as Paseo's
       * `fetch_workspaces_request` gives them: of one, so who reads only the first misses the second. As Paseo 0.23.0
       * (workspace-directory.ts `listFetchEntries`): without a sort the last active first, ties by ID; the cursor names
       * the last one read by its place in that order.
       */
      async list(options: Parameters<PaseoCalls["workspaces"]["list"]>[0] = {}) {
        await take({ op: "workspaces.list" });
        const { key, direction } = options.sort?.[0] ?? { key: "activity_at", direction: "desc" };
        assert.ok(key === "activity_at" || key === "project_id", "the fake host sorts by activity or project only");
        type Place = [number | string, string];
        const place = (ws: FakeWorkspace): Place =>
          key === "activity_at" ? [ws.activeAt ?? 0, ws.id] : [(ws.projectId ?? "").toLowerCase(), ws.id];
        const order = ([x, xId]: Place, [y, yId]: Place) =>
          x === y ? xId.localeCompare(yId) : x < y === (direction === "asc") ? -1 : 1;
        const after = options.page?.cursor === undefined ? null : (JSON.parse(options.page.cursor) as Place);
        const hidden = options.filter?.includeBackground !== true;
        const rest = [...workspaces.values()]
          .filter((ws) => ws.archivedAt === null && !(hidden && ws.background))
          .filter((ws) => after === null || order(place(ws), after) > 0)
          .sort((x, y) => order(place(x), place(y)));
        const page = rest.slice(0, Math.min(options.page?.limit ?? 200, 1));
        const hasMore = rest.length > page.length;
        return {
          requestId: "r",
          entries: page.map((ws) => ({ id: ws.id, projectId: ws.projectId, workspaceDirectory: ws.cwd })),
          pageInfo: { nextCursor: hasMore ? JSON.stringify(place(page.at(-1)!)) : null, prevCursor: null, hasMore },
        };
      },
      ref(id: string) {
        const found = () => {
          const ws = workspaces.get(id);
          if (!ws) throw new Error(`Workspace not found: ${id}`);
          return ws;
        };
        return {
          id,
          async archive() {
            await take({ op: "workspace.archive", id });
            const ws = found();
            const at = "2026-12-04T09:00:00.000Z";
            ws.archivedAt = at;
            // Paseo archives every agent of the workspace with it, background ones too
            // (workspace-archive-service.ts:739-801 `archiveWorkspaceContents`); they stay readable.
            for (const a of agents.values()) if (a.workspaceId === id && !a.archivedAt) a.archivedAt = at;
            return { requestId: "r", workspaceId: id, archivedAt: at, error: null };
          },
          /**
           * As Paseo 0.18.2's client `findWorkspace` (packages/client/src/daemon-client-core.ts:3101-3122):
           * the workspace with exactly this ID, or null; its `projectId` is the project's ID, the same
           * one an agent's placement names (session.ts:2523, :6426-6428).
           */
          async refresh() {
            await take({ op: "workspace.refresh", id });
            const ws = workspaces.get(id);
            return ws
              ? {
                  id: ws.id,
                  projectId: ws.projectId,
                  // As Paseo 0.22: a workspace without a project has no project name either.
                  projectDisplayName: ws.projectId === null ? null : ws.projectName,
                  archivedAt: ws.archivedAt,
                  status: ws.status ?? "done",
                  metadata: structuredClone(ws.metadata ?? {}),
                }
              : null;
          },
          async setMetadata(patch: Record<string, Json>) {
            await take({ op: "workspace.setMetadata", id, arg: structuredClone(patch) });
            patched((found().metadata ??= {}), patch);
          },
        };
      },
    },
    projects: {
      async list() {
        await take({ op: "projects.list" });
        return {
          requestId: "r",
          projects: listedProjects().map((p) => ({
            projectId: p.projectId,
            projectDisplayName: p.name,
            projectCustomName: null,
            projectRootPath: p.rootPath,
            projectKind: "git",
          })),
        };
      },
    },
    terminals: {
      /** As Paseo 0.23.2 (terminal-session-controller.ts, packages/client/src/terminals): a workspace's by their IDs, without their variables. */
      async list(options = {}) {
        await take({ op: "terminals.list", id: options.workspaceId });
        const entries = [...terminals.values()].filter(({ workspaceId }) => workspaceId === options.workspaceId);
        return { requestId: "r", entries: structuredClone(entries) };
      },
    },
    providers: {
      async snapshot() {
        await take({ op: "providers.snapshot" });
        return {
          requestId: "r",
          entries: providers.map((p) => ({ status: "ready", enabled: true, ...structuredClone(p) })),
        };
      },
    },
    config: {
      async get() {
        await take({ op: "config.get" });
        return { requestId: "r", config: structuredClone(daemonConfig.value) as never };
      },
      async patch(change) {
        await take({ op: "config.patch" });
        // Paseo's own merge: a level deep, what the patch leaves out stays.
        const value = daemonConfig.value as { tools?: object };
        daemonConfig.value = { ...value, tools: { ...value.tools, ...change.tools } };
        return { requestId: "r", config: structuredClone(daemonConfig.value) as never };
      },
    },
  } satisfies FakeCalls;

  /** The project list: explicit projects, then those only known from a workspace. */
  function listedProjects(): FakeProject[] {
    const seen = new Map<string, FakeProject>(projects);
    for (const ws of workspaces.values()) {
      if (ws.projectId !== null && !seen.has(ws.projectId))
        seen.set(ws.projectId, { projectId: ws.projectId, name: ws.projectName, rootPath: ws.cwd });
    }
    return [...seen.values()];
  }

  /**
   * As Paseo 0.18.2 places an agent created without a workspace: a new workspace in the oldest
   * active project whose root path is the `cwd`, else in a new project at the `cwd`
   * (session/workspace-provisioning/workspace-provisioning-service.ts:211-227,
   * workspace-registry.ts:443-494). Paseo compares the paths after normalising them; the fake
   * compares them as given.
   */
  function projectForDirectory(cwd: string): FakeProject {
    const found = listedProjects().find((p) => p.rootPath === cwd);
    if (found) return found;
    const made: FakeProject = {
      projectId: `prj_${String(projects.size + 1).padStart(16, "0")}`,
      name: cwd.split("/").pop() || cwd,
      rootPath: cwd,
    };
    projects.set(made.projectId, made);
    return made;
  }

  /** Who the app's calls come from (`callsComeFrom`). */
  let caller: { account?: unknown; origin?: unknown } = APP_CALLER;

  const hookContext = () => ({
    paseo,
    signal: new AbortController().signal,
    // Paseo names no caller for what no call caused, and stands these in (`toDaemonCaller`, authorization/index.js).
    account: { ...SYSTEM_ACCOUNT },
    origin: {},
  });

  /**
   * What an app's call gets beside its input, and what ends it. The `paseo` in it is the call's alone: once the call has
   * ended, every call on it fails, also on a handle taken from it before (`openScopedPaseo` in
   * plugins/plugin-process.js). The plugin's own client (`server.paseo`), which a hook gets too, never closes.
   */
  function appCall(contract: { name: string; permissions?: string | readonly string[] }): {
    context: Record<string, unknown>;
    end: () => void;
  } {
    // As `resolveContract` in plugins/runtime.js: a contract that names no permissions asks for `daemon.manage`.
    const held = (caller.account as { permissions?: string[] } | null | undefined)?.permissions;
    const asked = [contract.permissions ?? "daemon.manage"].flat();
    if (held !== undefined && !asked.some((permission) => held.includes(permission)))
      throw new Error(`Session is not authorized for plugin RPC agentbox.${contract.name}`);
    let ended = false;
    const scoped = <T extends object>(target: T): T =>
      new Proxy(target, {
        get(from, name) {
          const value: unknown = Reflect.get(from, name);
          if (typeof value === "function")
            return (...args: unknown[]) => {
              // A handle is made without asking Paseo; each call on it asks.
              if (ended && name !== "ref") return Promise.reject(new Error(CALL_ENDED));
              const answer: unknown = value.apply(from, args);
              return answer !== null && typeof answer === "object" && !(answer instanceof Promise)
                ? scoped(answer)
                : answer;
            };
          return value !== null && typeof value === "object" ? scoped(value) : value;
        },
      });
    return { context: { paseo: scoped(paseo), ...caller }, end: () => (ended = true) };
  }

  /**
   * Opens a session as Paseo does: each `agent.open.before` result is checked as `checkOpenResult` says. Resolves to
   * the final request, or to undefined when `changedOnly` and no handler returned one.
   */
  async function openSession(request: Record<string, any>, changedOnly?: false): Promise<Record<string, any>>;
  async function openSession(request: Record<string, any>, changedOnly: true): Promise<Record<string, any> | undefined>;
  async function openSession(request: Record<string, any>, changedOnly = false) {
    if (typeof request.agentId === "string") opened.set(request.agentId, structuredClone(request));
    let current = structuredClone(request);
    let changed = false;
    for (const handler of hooks.get("agent.open.before") ?? []) {
      const given = structuredClone(current);
      if (given.capabilities) Object.freeze(Object.freeze(given.capabilities).disabledTools);
      const result = (await handler({ request: given }, hookContext())) as Record<string, any> | undefined;
      if (result !== undefined) {
        const wrap = checkWrap("agent.open.before", current.wrap, result);
        current = checkOpenResult(current, result);
        if (wrap === undefined) delete current.wrap;
        else current.wrap = wrap;
        changed = true;
      }
    }
    // Only a provider whose snapshot entry has `launchWrap: true` applies a wrap; any other fails the open (0.21.1
    // `provider-registry.js`, `LaunchWrapUnsupportedError`).
    const provider = providers.find((p) => p.provider === current.provider);
    if (current.wrap !== undefined && provider !== undefined && provider.launchWrap !== true) {
      throw new Error(`LaunchWrapUnsupportedError: provider ${String(current.provider)} cannot start behind a wrap`);
    }
    return changedOnly && !changed ? undefined : current;
  }

  /**
   * Runs `terminal.create.before` or `command.run.before` as Paseo does: each handler gets the previous one's request,
   * its `wrap` checked as `checkWrap` says. Resolves to the final request, or to undefined when no handler returned one.
   */
  async function before(name: "terminal.create.before" | "command.run.before", request: Record<string, any>) {
    let current = structuredClone(request);
    let changed = false;
    for (const handler of hooks.get(name) ?? []) {
      const result = (await handler({ request: structuredClone(current) }, hookContext())) as
        Record<string, any> | undefined;
      if (result === undefined) continue;
      const wrap = checkWrap(name, current.wrap, result);
      current = { ...structuredClone(result) };
      if (wrap === undefined) delete current.wrap;
      else current.wrap = wrap;
      changed = true;
    }
    // The terminal starts, with an ID no hook hears of.
    if (name === "terminal.create.before") {
      const id = `terminal-${++terminalsMade}`;
      terminals.set(id, { id, workspaceId: request.workspaceId, cwd: request.cwd, name: request.name ?? "Terminal" });
    }
    return changed ? current : undefined;
  }

  function settingsState(doc: SettingsDocument) {
    const parsed = doc.definition!.schema.safeParse(doc.stored);
    return parsed.success
      ? { status: "ready" as const, revision: String(doc.revision), values: parsed.data }
      : { status: "invalid" as const, revision: String(doc.revision), error: "invalid settings" };
  }

  function addHook(name: string, handler: Handler) {
    const list = hooks.get(name) ?? [];
    list.push(handler);
    hooks.set(name, list);
    return () => {
      const i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
    };
  }

  const server: PluginServerContext = {
    host: { id: "server-test", label: "testhost" },
    // As Paseo 0.23.0 (plugins/runtime.js): there before the plugin runs, and one for each plugin ID.
    dataDir: join(dir, "plugin-data", "agentbox"),
    paseo: paseo as unknown as PluginServerContext["paseo"],
    registerAuthenticationSource: unused("registerAuthenticationSource"),
    authentication: { acquire: unused("authentication.acquire"), onChanged: unused("authentication.onChanged") },
    registerAccessAuthenticator: unused("registerAccessAuthenticator"),
    registerSettings(definition) {
      const doc = document(definition.id);
      doc.definition = definition;
      return {
        async read() {
          await gate("settings.read");
          await settle({ op: "settings.read" });
          return settingsState(doc);
        },
        // As Paseo: no call on registration, one call per stored document.
        subscribe(listener) {
          doc.listeners.add(listener);
          return () => {
            doc.listeners.delete(listener);
          };
        },
      };
    },
    addHook,
    on: unused("on"),
    before: unused("before"),
    handle(contract: { name: string }, handler: Handler) {
      // As Paseo tells them apart: a subscription's contract names an event, an RPC's an output.
      ("event" in contract ? subscriptions : rpcs).set(contract.name, { contract, handler });
    },
    registerProvider: unused("registerProvider"),
    registerUsageSource(source) {
      usageSources.push(source);
    },
    registerWorktreeManager: unused("registerWorktreeManager"),
    registerTunnelProvider: unused("registerTunnelProvider"),
    notifications: {
      async send(input) {
        notifications.push(structuredClone(input));
        await take({ op: "notifications.send" });
        // As Paseo 0.21.0: only a send that opens an agent can be suppressed; any other is sent.
        if (notify.result === "suppressed" && input.open?.type === "agent") {
          return { status: "suppressed", reason: "focused" };
        }
        if (notify.result === "sent" || notify.result === "suppressed")
          return { status: "sent", notificationId: `n${notifications.length}` };
        // A status a later Paseo may add comes as Paseo sends it, as JSON the SDK's type does not know yet.
        if (notify.result === "a-later-status") return JSON.parse('{"status":"queued"}');
        return { status: notify.result };
      },
    },
  };

  return {
    dir,
    server,
    paseo,
    agents,
    workspaces,
    failedOpens,
    projects,
    providers,
    terminals,
    daemonConfig,
    placement: placement_,
    creating,
    sending,
    /** What Paseo keeps of the creates and sends it knows again (`paseo-receipts.ts`), and what becomes of it. */
    receipts: {
      /** The daemon dies and starts again: what it was making is gone, what it had kept to deliver it delivers. */
      async daemonDies(): Promise<void> {
        created.daemonDies();
        await sent.daemonDies();
      },
      /** Paseo forgets the creations that ended and the messages it delivered. */
      forget(): void {
        created.forget();
        sent.forget();
      },
      /** Delivers what waits for the agent `id`, once its turn has ended. */
      deliver: (id: string) => sent.deliver(id),
      waiting: () => sent.waiting(),
      /** Drops what waits for the agent `id`, as Paseo does once it is archived or deleted. */
      withdraw: (id: string) => sent.withdraw(id),
    },
    fail,
    hang,
    late,
    slowMs,
    paced,
    calls,
    violations,
    notifications,
    notify,
    usageSources,
    logs,
    /**
     * Stores a raw settings document (by default the Switchboard part's messages), as the settings screen would, and
     * tells its subscribers. Resolves once every subscriber's returned promise settled.
     */
    async setSettings(values: unknown, id = messagesDefinition.id): Promise<void> {
      const doc = document(id);
      doc.stored = values;
      doc.revision++;
      if (doc.definition === null) return;
      const state = settingsState(doc);
      await Promise.allSettled([...doc.listeners].map(async (listener) => listener(structuredClone(state))));
    },
    /** The raw settings document stored under `id` (by default the messages), as `setSettings` stored it. */
    stored: (id = messagesDefinition.id): unknown => structuredClone(document(id).stored),
    /** Lets every call held by `late` settle now, as Paseo would after the plugin gave up on it. */
    release(call: Call): void {
      for (const resolve of held.get(call)?.splice(0) ?? []) resolve();
    },
    /**
     * From now on the app's calls come from `from`, whose `account` and `origin` every handler gets: by default an
     * owner's app connected directly.
     */
    callsComeFrom(from: { account?: unknown; origin?: unknown }): void {
      caller = from;
    },
    /** The settings definition the plugin registered under `id` (by default the messages); fails before then. */
    settingsDefinition(id = messagesDefinition.id): SettingsDefinition<any> {
      return documents.get(id)?.definition ?? assert.fail(`no settings document ${id} registered`);
    },
    hookCount: (name: string) => hooks.get(name)?.length ?? 0,
    /** The names of every RPC registered on the host, in order. */
    rpcNames: () => [...rpcs.keys()],
    /** The names of every subscription registered on the host, in order. */
    subscriptionNames: () => [...subscriptions.keys()],
    /** The permission each RPC and subscription names, as its contract has it; those that name none are left out. */
    namedPermissions: (): Record<string, unknown> =>
      Object.fromEntries(
        [...rpcs, ...subscriptions].flatMap(([name, { contract }]) =>
          contract.permissions === undefined ? [] : [[name, contract.permissions]],
        ),
      ),
    /** The names of every hook a handler is registered for on the host, in order. */
    hookNames: () => [...hooks.keys()],
    /**
     * Every hook handler registered now, by hook name: kept to call later as Paseo would call one it dispatched
     * before the plugin took it away.
     */
    hookHandlers: (): Array<[string, (payload: any) => Promise<any>]> =>
      [...hooks].flatMap(([name, list]) =>
        list.map((handler): [string, (payload: any) => Promise<any>] => [
          name,
          async (payload) => handler(payload, hookContext()),
        ]),
      ),
    /** Fires a hook as Paseo does and waits until every handler finished. */
    async fire(name: string, payload: unknown): Promise<void> {
      // As Paseo 0.23.2 (agent/agent-manager.js `finalizeStreamTurn`): a turn's end, of any kind, is on the agent first.
      const { agent, turnId } = (payload ?? {}) as { agent?: { id?: string }; turnId?: string | null };
      const ended = name === "agent.turn.after" ? agents.get(agent?.id ?? "") : undefined;
      if (ended && turnId) ended.lastSettledTurnId = turnId;
      for (const handler of hooks.get(name) ?? []) await handler(structuredClone(payload), hookContext());
    },
    /**
     * Opens an agent session as Paseo does: every `agent.open.before` handler gets the previous
     * handler's request and returns a changed one or nothing. Resolves to the final request.
     */
    open: openSession,
    reloadOpens,
    processes,
    /** Runs a terminal's or a command's launch hook as Paseo does (`before`); resolves to the final request. */
    before,
    /** The `agent.open.before` handlers' raw results, without waiting; for timing checks. */
    openRaw(request: Record<string, any>): Promise<unknown>[] {
      return (hooks.get("agent.open.before") ?? []).map((handler) =>
        Promise.resolve(handler({ request: structuredClone(request) }, hookContext())),
      );
    },
    /**
     * Calls RPC `name` as Paseo does, its input and answer checked against its contract; `checked` false hands the
     * handler the input as given and answers what it answers, for a test that reaches the handler with any input.
     */
    async rpc(name: string, input: unknown, checked = true): Promise<any> {
      const entry = rpcs.get(name);
      if (!entry) throw new Error(`no rpc ${name}`);
      const { context, end } = appCall(entry.contract);
      try {
        const parsed = checked ? entry.contract.input.parse(input) : input;
        const answer = await entry.handler(parsed, context);
        return checked ? entry.contract.output.parse(answer) : answer;
      } finally {
        end();
      }
    },
    /**
     * Subscribes to `name` as an app does through Paseo: the handler gets the input checked against its contract, and
     * its subscription stays open, as when it returns nothing at once. Models no events. Answers what ends it, as the
     * app going away does.
     */
    subscribe(name: string, input: unknown): () => void {
      const entry = subscriptions.get(name);
      if (!entry) throw new Error(`no subscription ${name}`);
      const { context, end } = appCall(entry.contract);
      const push = unused("a subscription's push");
      const { signal } = new AbortController();
      const answer: unknown = entry.handler(entry.contract.input.parse(input), { ...context, signal, push });
      if (answer !== undefined) throw new Error(`${name}: only a handler that returns nothing at once is modelled`);
      return end;
    },
    /** The reloads or sends Paseo completed, in order: those of `calls` that did not fail. */
    completed(op: "agent.reload" | "agent.send") {
      return calls.filter((c) => c.op === op && completed.has(c));
    },
    /** The calls of one kind, for assertions. */
    ops(op: Call) {
      return calls.filter((c) => c.op === op);
    },
  };
}

export type Host = ReturnType<typeof createHost>;

/**
 * A host with the agents a0 to a3 of the project `prj-a`, of which a0 works, was idle for longest and does something
 * between two pages. Its list goes by the last activity, the newest first, or by the creation, with a cursor that names
 * the last one read.
 */
export function hostInMotion(): Pick<PaseoCalls, "agents"> {
  const agents = Array.from({ length: 4 }, (_, i) => ({ id: `a${i}`, createdAt: i, updatedAt: i }));
  const list = async ({ sort, page }: Parameters<PaseoCalls["agents"]["list"]>[0] & object) => {
    const key = sort?.[0]?.key === "created_at" ? "createdAt" : "updatedAt";
    const up = sort?.[0]?.direction === "asc" ? 1 : -1;
    const after = page!.cursor === undefined ? -Infinity : Number(page!.cursor);
    const rest = agents.sort((x, y) => up * (x[key] - y[key])).filter((a) => up * a[key] > after);
    const entries = rest.slice(0, 2).map(({ id }) => ({
      agent: { id, status: id === "a0" ? "running" : "idle" },
      project: { projectKey: "prj-a" },
    }));
    const cursor = String(up * (rest[1]?.[key] ?? 0));
    agents.find((a) => a.id === "a0")!.updatedAt = 10;
    return { entries, pageInfo: { hasMore: rest.length > 2, nextCursor: cursor } };
  };
  return { agents: { list } } as never;
}
