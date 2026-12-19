// A fake Paseo host for the Switchboard part, ported from Switchboard's test harness: the plugin server
// context (settings, hooks, RPC, notifications) and the Paseo API that hooks and RPC handlers receive. It
// behaves like Paseo 0.18.2 where the part can observe it: snapshots from `refresh()` (archived agents
// included), whole-turn timeline pages, the agent list (no internal agents, none without a placement,
// archived and background ones only when asked), where a created agent lands, and workspace archive that
// archives its agents. Where a blocker test relies on a behaviour, its doc comment names the Paseo 0.18.2
// source (paths under `packages/server/src/server/` unless said otherwise). Notifications are recorded and
// answer as `notify.result` says (sent, deduplicated, rate_limited, suppressed from Paseo 0.21.0 on, a
// status no Paseo gives yet, as a later one may add, or a thrown error). `startPart` starts the part on it as
// `createPlugin` does: through a `Lifetime` and its `host`, with a data folder and the one runner of Paseo's CLI.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { DataFolder } from "../../server/data-dir";
import type { GroupRunner } from "../../server/child-run";
import { PaseoCli } from "../../server/paseo-cli";
import { Lifetime } from "../../server/lifetime";
import { REAL_CLOCK, type Clock } from "../../server/time";
import { createSwitchboard, type SwitchboardDeps } from "../../server/switchboard/index";
import { SwitchboardKeys, type KeyCheck } from "../../server/switchboard/keys";
import type { Limits } from "../../server/switchboard/limits";
import { PROCESS_START_MS, boundChecked } from "../harness";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Handler = (payload: any, context: any) => Promise<any> | any;

export type TimelineItem =
  | { type: "user_message"; text: string }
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
  /** A turn is in flight (Paseo's status `running`); a permission request also keeps the turn in flight. */
  running?: boolean;
  /** A status other than `running` or `idle` (Paseo's lifecycle), over `running`. */
  lifecycle?: "initializing" | "error" | "closed";
  /** When Paseo created the agent; a fixed time a day before the tests' `NOW` unless set. */
  createdAt?: string;
  /** Messages Paseo queued behind the running turn or an open permission, not yet delivered. */
  queued?: string[];
  background: boolean;
  /**
   * Paseo's internal helper agents (branch-name and git-metadata generators). Paseo creates them
   * without a workspace (agent/agent-response-loop.ts:385-388) and never lists them.
   */
  internal?: boolean;
  timeline: TimelineEntry[] | "unreadable";
  /** For agents the plugin created: the `env` the `agent.open.before` hooks produced. */
  env?: Record<string, string>;
}

export interface FakeWorkspace {
  id: string;
  projectId: string;
  projectName: string;
  cwd: string;
  archivedAt: string | null;
}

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
}

/** Things the fake host can be told to fail at; an Error is thrown as given, `true` throws a fixed one. */
export interface Failures {
  refresh: boolean | Error;
  setMetadata: boolean | Error;
  archiveAgent: boolean;
  archiveWorkspace: boolean;
  listAgents: boolean;
  createAgent: boolean | Error;
  listProjects: boolean;
  providers: boolean;
  settingsRead: boolean;
  workspace: boolean;
  send: boolean | Error;
}

/** A Paseo call as the `paced` hook sees it: the operation, the agent and the argument. */
export interface PacedCall {
  op: string;
  id?: string;
  arg?: unknown;
}

/** The error a failing fake call throws: the one the test gave, or a fixed one. */
const failure = (given: boolean | Error, fixed: string): Error => (given instanceof Error ? given : new Error(fixed));

export const prompt = (text: string, turnId?: string): TimelineEntry => ({
  item: { type: "user_message", text },
  turnId,
});
export const answer = (text: string, turnId?: string): TimelineEntry => ({
  item: { type: "assistant_message", text },
  turnId,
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
const DELIVERED = new Set([
  "heartbeat",
  "agent_message",
  "agent_finished",
  "agent_errored",
  "agent_needs_permission",
  "agent_closed",
]);
function isTrigger(item: TimelineItem): boolean {
  return item.type === "user_message" || (item.type === "tool_call" && DELIVERED.has(item.name));
}
function continues(previous: TimelineEntry, next: TimelineEntry): boolean {
  if (previous.turnId !== undefined && next.turnId !== undefined) return previous.turnId === next.turnId;
  return !isTrigger(next.item);
}

/** The keys an `agent.open.before` result may have in Paseo 0.18.2 (`.strict()`). */
const OPEN_KEYS = new Set([
  "agentId",
  "workspaceId",
  "provider",
  "cwd",
  "reason",
  "purpose",
  "title",
  "background",
  "labels",
  "metadata",
  "appendSystemPrompt",
  "tools",
  "env",
  "mcpServers",
  "wrap",
]);
/** What a hook may not change; `background` and `metadata` count only when the result has them. */
const OPEN_TARGET = ["agentId", "workspaceId", "provider", "cwd", "reason", "purpose", "title", "labels"];

/**
 * Checks one `agent.open.before` result as Paseo does and returns the request the next hook gets.
 * 0.18.2: a key outside `OPEN_KEYS` fails the open; a changed target fails it
 * (0.18.2 `S/plugins/lifecycle/index.ts:111-131`, `:304-362`). 0.21.0 (the request has
 * `capabilities`): unknown keys are dropped with a warning instead, `capabilities` is read-only (a
 * field set to another value fails the open, a field or object left out means unchanged) (0.21.0
 * `S/plugins/lifecycle/index.ts:390-411`, `:452-480`).
 */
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

function checkOpenResult(previous: Record<string, any>, result: Record<string, any>): Record<string, any> {
  const asPaseo021 = previous.capabilities !== undefined;
  const unknown = Object.keys(result).filter((key) => !OPEN_KEYS.has(key) && !(asPaseo021 && key === "capabilities"));
  if (unknown.length > 0 && !asPaseo021)
    throw new Error(`agent.open.before result has unknown keys: ${unknown.join(", ")}`);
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
    ...(asPaseo021 ? { capabilities: previous.capabilities } : {}),
    ...(kept.appendSystemPrompt === undefined && previous.appendSystemPrompt !== undefined
      ? { appendSystemPrompt: previous.appendSystemPrompt }
      : {}),
  };
}

/** A change's check that allows it: for tests about the keys' files, not about the decision a change rests on. */
export const allowed: KeyCheck = async () => undefined;

/** A change of the keys that waits in their queue. */
export type KeyChange = "setTokenHash";

/**
 * Spies on a started part's keys until the test ends: each write of its data folder (`writeTogether`, by file names)
 * goes to `onWrite` before it begins, where a test may hold it; each change of the keys goes to `onQueued` once it is
 * queued, before its turn comes, so a test may act while it waits there.
 */
export function spyKeys(
  t: TestContext,
  part: { data: DataFolder },
  spy: { onWrite?(names: string[]): Promise<void> | void; onQueued?(change: KeyChange): Promise<void> | void },
): void {
  const write = part.data.writeTogether.bind(part.data);
  part.data.writeTogether = async (files) => {
    await spy.onWrite?.(files.map((f) => basename(f.path)));
    return write(files);
  };
  for (const method of ["setTokenHash"] as const) {
    const change = SwitchboardKeys.prototype[method] as (...args: unknown[]) => Promise<void>;
    Object.assign(SwitchboardKeys.prototype, {
      async [method](this: SwitchboardKeys, ...args: unknown[]) {
        const done = change.apply(this, args);
        // A change refused while `onQueued` runs is no unhandled rejection: its caller still gets the refusal.
        done.catch(() => undefined);
        await spy.onQueued?.(method);
        return done;
      },
    });
    t.after(() => Object.assign(SwitchboardKeys.prototype, { [method]: change }));
  }
}

export function createHost() {
  const dir = mkdtempSync(join(tmpdir(), "av-sb-test-"));
  const hooks = new Map<string, Handler[]>();
  const rpcs = new Map<string, { contract: any; handler: Handler }>();
  let settingsDefinition: any = null;
  let storedSettings: unknown = {};
  let settingsRevision = 1;
  const settingsListeners = new Set<(state: unknown) => unknown>();
  /** Settings reads held by `hang.settingsRead`; each settles with the document stored when released. */
  const heldSettingsReads: Array<() => void> = [];
  /** While set, the named calls never settle (held settings reads settle on `releaseSettingsReads`). */
  const hang = {
    settingsRead: false,
    refresh: false,
    timeline: false,
    create: false,
    setMetadata: false,
    send: false,
    archiveAgent: false,
    listAgents: false,
    archiveWorkspace: false,
    listProjects: false,
    providers: false,
    notify: false,
    workspace: false,
  };
  /**
   * While set, Paseo takes the named call and completes it only on `releaseSends` or
   * `releaseCreates`: a call that settles after the plugin's time limit, as Paseo cannot cancel one.
   * A late create makes its agent only once released.
   */
  const late = { send: false, create: false };
  const heldSends: Array<() => void> = [];
  const heldCreates: Array<() => void> = [];
  /**
   * When set, the Paseo calls stages 2 and 3 make, stage 1's but the agent list, and every settings read wait on it
   * after their call-time checks, before they take effect and answer; a rejection fails the call there. A model
   * test lets fast-check's scheduler decide here when each call answers.
   */
  const paced: { by: ((call: PacedCall) => Promise<void>) | null } = { by: null };
  const pace = (call: PacedCall): Promise<void> | undefined => paced.by?.(call);
  /**
   * How much later Paseo answers each page of the agent list, in ms (0: at once). A slow Paseo, as
   * fake-paseo.ts's `delayMs`, for a test of a time limit, which then awaits the answer it checks.
   */
  const slowMs = { listAgents: 0 };

  const agents = new Map<string, FakeAgent>();
  const workspaces = new Map<string, FakeWorkspace>();
  /** The IDs of agents whose open failed at their create, so Paseo never registered them. */
  const failedOpens = new Set<string>();
  const fail: Failures = {
    refresh: false,
    setMetadata: false,
    archiveAgent: false,
    archiveWorkspace: false,
    listAgents: false,
    createAgent: false,
    listProjects: false,
    providers: false,
    settingsRead: false,
    send: false,
    workspace: false,
  };
  /** Projects in Paseo's list, besides those derived from workspaces. Order is creation order. */
  const projects = new Map<string, FakeProject>();
  const providers: FakeProvider[] = [];
  /**
   * Where a created agent lands. By default as Paseo: a new workspace in the oldest listed project
   * whose root path is the `cwd`, else no project. A test can place it elsewhere.
   */
  const placement_: { created: ((options: any) => FakeProject | null) | null } = { created: null };
  let createdCount = 0;

  /** Everything the plugin did to Paseo, in order. */
  const calls: Array<{ op: string; id?: string; arg?: unknown }> = [];
  /**
   * Sends Paseo would have delivered other than through its queue for non-agent senders: any
   * behaviour but `queue`, a sending agent ID, or an archived recipient. Such a send interrupts or
   * steers a running turn, clears open permissions and unarchives; every stage-2 test fails on one.
   */
  const violations: Array<{ id: string; options: unknown; why: string }> = [];
  /** Every `notifications.send` input, in order. */
  const notifications: unknown[] = [];
  /**
   * What `notifications.send` answers: one of Paseo's results, or a thrown error. `suppressed` is Paseo
   * 0.21.0's answer while the owner's desktop or web app shows the agent the notification opens; a send
   * that opens no agent is sent then (0.21.0 `S/plugins/notifications.ts:340-362`,
   * `public-docs/plugins/reference.md:1104-1111`).
   */
  const notify: { result: "sent" | "deduplicated" | "rate_limited" | "suppressed" | "a-later-status" | "throw" } = {
    result: "sent",
  };

  function snapshot(a: FakeAgent) {
    return {
      id: a.id,
      provider: a.provider,
      cwd: a.cwd,
      ...(a.workspaceId ? { workspaceId: a.workspaceId } : {}),
      model: null,
      createdAt: a.createdAt ?? "2026-12-04T08:00:00.000Z",
      updatedAt: "2026-12-04T08:00:00.000Z",
      lastUserMessageAt: null,
      status: a.lifecycle ?? (a.running ? "running" : "idle"),
      capabilities: {},
      currentModeId: null,
      availableModes: [],
      pendingPermissions: a.pendingPermissions,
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

  async function archiveWorkspaceNow(id: string) {
    calls.push({ op: "workspace.archive", id });
    if (fail.archiveWorkspace) throw new Error("workspace archive failed");
    if (hang.archiveWorkspace) return new Promise<never>(() => {});
    await pace({ op: "workspace.archive", id });
    const ws = workspaces.get(id);
    if (!ws) throw new Error(`Workspace not found: ${id}`);
    const at = "2026-12-04T09:00:00.000Z";
    ws.archivedAt = at;
    // Paseo archives every agent of the workspace with it, background ones too
    // (workspace-archive-service.ts:739-801 `archiveWorkspaceContents`); they stay readable.
    for (const a of agents.values()) if (a.workspaceId === id && !a.archivedAt) a.archivedAt = at;
    return { requestId: "r", workspaceId: id, archivedAt: at, error: null };
  }

  const paseo = {
    agents: {
      ref(id: string) {
        return {
          id,
          /**
           * As Paseo 0.18.2's `fetch_agent` (session.ts:8949-8981): the agent the identifier resolves
           * to (`resolveAgent`), archived ones included with `archivedAt` set, with its placement
           * (session.ts:2505-2528: `projectKey` is the project ID; null without a workspace); null
           * when nothing resolves.
           */
          async refresh() {
            calls.push({ op: "agent.refresh", id });
            if (fail.refresh) throw failure(fail.refresh, "refresh failed");
            if (hang.refresh) return new Promise<never>(() => {});
            await pace({ op: "agent.refresh", id });
            const a = resolveAgent(id);
            return a ? { agent: snapshot(a), project: placement(a) } : null;
          },
          async setMetadata(patch: Record<string, Json>) {
            calls.push({ op: "agent.setMetadata", id, arg: structuredClone(patch) });
            if (fail.setMetadata) throw failure(fail.setMetadata, "metadata write failed");
            if (hang.setMetadata) return new Promise<never>(() => {});
            await pace({ op: "agent.setMetadata", id, arg: structuredClone(patch) });
            const a = agents.get(id);
            if (!a) throw new Error(`Agent not found: ${id}`);
            for (const [key, value] of Object.entries(patch)) {
              if (value === null) delete a.metadata[key];
              else a.metadata[key] = structuredClone(value);
            }
          },
          async archive() {
            calls.push({ op: "agent.archive", id });
            if (fail.archiveAgent) throw new Error("agent archive failed");
            if (hang.archiveAgent) return new Promise<never>(() => {});
            await pace({ op: "agent.archive", id });
            const a = agents.get(id);
            if (!a) throw new Error(`Agent not found: ${id}`);
            // As Paseo: an archived agent keeps its first `archivedAt` and stays readable
            // (session.ts:3957-3991, agent/lifecycle-command.ts:224-233).
            a.archivedAt ??= "2026-12-04T09:00:00.000Z";
            return { archivedAt: a.archivedAt };
          },
          /**
           * As Paseo's client: records the text and the options as given; the text joins the timeline.
           * As Paseo 0.18.2 (session.ts:9560-9607): a send without a sending agent and with
           * `activeTurnBehavior: "queue"` is queued behind a running turn or an open permission, which
           * stays open; any other send interrupts or steers, clears open permissions and unarchives
           * (agent/agent-prompt.ts:440-448). The fake never delivers what it queued.
           */
          async send(text: string, options?: Record<string, unknown>) {
            calls.push({
              op: "agent.send",
              id,
              arg: { text, options: options === undefined ? undefined : structuredClone(options) },
            });
            if (fail.send) throw failure(fail.send, "send failed");
            if (hang.send) return new Promise<never>(() => {});
            const a = agents.get(id);
            if (!a) throw new Error(`Agent not found: ${id}`);
            if (a.archivedAt)
              violations.push({ id, options: structuredClone(options), why: "sent into an archived agent" });
            await pace({ op: "agent.send", id, arg: { text, options } });
            if (late.send) await new Promise<void>((resolve) => heldSends.push(resolve));
            const busy = a.running === true || a.pendingPermissions.length > 0;
            const queued = options?.activeTurnBehavior === "queue" && options.sourceAgentId === undefined;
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
          },
          timeline: {
            async refetch(options: { direction?: string; limit?: number; wholeTurns?: boolean } = {}) {
              calls.push({ op: "agent.timeline", id, arg: { ...options } });
              const a = agents.get(id);
              if (!a) throw new Error(`Agent not found: ${id}`);
              if (a.timeline === "unreadable") throw new Error("timeline unavailable");
              if (hang.timeline) return new Promise<never>(() => {});
              await pace({ op: "agent.timeline", id, arg: { ...options } });
              assert.equal(options.direction ?? "tail", "tail", "the fake host serves tail pages only");
              // An archived agent stays readable. Paseo 0.18.2 reloads it in history mode and rebuilds
              // its timeline from the provider's history without turn IDs (session.ts:8983-9010,
              // agent/agent-manager.ts:249, :4442-4448, :5459-5478 `replayProviderHistoryEntry`).
              const rows = a.archivedAt ? a.timeline.map(({ item }): TimelineEntry => ({ item })) : a.timeline;
              const limit = Math.max(1, options.limit ?? rows.length);
              let start = Math.max(0, rows.length - limit);
              if (options.wholeTurns) {
                while (start > 0 && rows[start] && rows[start - 1] && continues(rows[start - 1]!, rows[start]!))
                  start--;
              }
              return {
                requestId: "r",
                agentId: id,
                agent: snapshot(a),
                direction: "tail",
                projection: "projected",
                epoch: "e1",
                reset: false,
                staleCursor: false,
                gap: false,
                window: { minSeq: 0, maxSeq: rows.length, nextSeq: rows.length + 1 },
                startCursor: null,
                endCursor: null,
                hasOlder: start > 0,
                hasNewer: false,
                entries: rows.slice(start).map((row, i) => ({
                  provider: a.provider,
                  item: row.item,
                  ...(row.turnId !== undefined ? { turnId: row.turnId } : {}),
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
      },
      async create(options: any) {
        calls.push({ op: "agent.create", arg: structuredClone(options) });
        // As Paseo's client: `config.provider` must be "provider/model", the title 1 to 200 characters.
        const selection = String(options?.config?.provider ?? "");
        const slash = selection.indexOf("/");
        if (slash <= 0 || slash === selection.length - 1)
          throw new Error('Expected config.provider in "provider/model" format');
        if (options.title !== undefined && (options.title.trim().length < 1 || options.title.trim().length > 200)) {
          throw new Error("Agent title must be 1-200 characters");
        }
        if (fail.createAgent) throw failure(fail.createAgent, "agent create failed");
        if (hang.create) return new Promise<never>(() => {});
        await pace({ op: "agent.create", arg: structuredClone(options) });
        if (late.create) await new Promise<void>((resolve) => heldCreates.push(resolve));
        createdCount++;
        const id = `created-${createdCount}`;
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
          provider: selection.slice(0, slash),
          title: options.title ?? null,
          labels: { ...(options.labels ?? {}) },
          metadata: structuredClone(options.metadata ?? {}),
          archivedAt: null,
          pendingPermissions: [],
          background: options.background === true,
          timeline: options.prompt !== undefined ? [prompt(options.prompt)] : [],
        };
        agents.set(id, agent);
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
        });
        let opened: Record<string, any>;
        try {
          opened = await opening;
        } catch (error) {
          agents.delete(id);
          failedOpens.add(id);
          throw error;
        }
        agent.env = opened.env;
        return paseo.agents.ref(id);
      },
      async list(options: any = {}) {
        calls.push({ op: "agents.list", arg: structuredClone(options) });
        if (fail.listAgents) throw new Error("agent list failed");
        if (hang.listAgents) return new Promise<never>(() => {});
        if (slowMs.listAgents > 0) await new Promise((resolve) => setTimeout(resolve, slowMs.listAgents));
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
      ref(id: string) {
        return {
          id,
          archive: async () => archiveWorkspaceNow(id),
          /**
           * As Paseo 0.18.2's client `findWorkspace` (packages/client/src/daemon-client-core.ts:3101-3122):
           * the workspace with exactly this ID, or null; its `projectId` is the project's ID, the same
           * one an agent's placement names (session.ts:2523, :6426-6428).
           */
          async refresh() {
            calls.push({ op: "workspace.refresh", id });
            if (fail.workspace) throw new Error("workspace read failed");
            if (hang.workspace) return new Promise<never>(() => {});
            const ws = workspaces.get(id);
            return ws
              ? { id: ws.id, projectId: ws.projectId, projectDisplayName: ws.projectName, archivedAt: ws.archivedAt }
              : null;
          },
        };
      },
    },
    projects: {
      async list() {
        calls.push({ op: "projects.list" });
        if (fail.listProjects) throw new Error("project list failed");
        if (hang.listProjects) return new Promise<never>(() => {});
        await pace({ op: "projects.list" });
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
    providers: {
      async snapshot() {
        calls.push({ op: "providers.snapshot" });
        if (fail.providers) throw new Error("provider snapshot failed");
        if (hang.providers) return new Promise<never>(() => {});
        return {
          requestId: "r",
          entries: providers.map((p) => ({ status: "ready", enabled: true, ...structuredClone(p) })),
        };
      },
    },
  };

  /** The project list: explicit projects, then those only known from a workspace. */
  function listedProjects(): FakeProject[] {
    const seen = new Map<string, FakeProject>(projects);
    for (const ws of workspaces.values()) {
      if (!seen.has(ws.projectId))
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

  /**
   * Opens a session as Paseo does. A request without `capabilities` is Paseo 0.18.2's, one with them
   * is 0.21.0's; each hook result is checked as that version checks it (`checkOpenResult`).
   */
  async function openSession(request: Record<string, any>): Promise<Record<string, any>> {
    let current = structuredClone(request);
    for (const handler of hooks.get("agent.open.before") ?? []) {
      const given = structuredClone(current);
      if (given.capabilities) Object.freeze(Object.freeze(given.capabilities).disabledTools);
      const result = await handler({ request: given }, { paseo, signal: new AbortController().signal });
      if (result !== undefined) current = checkOpenResult(current, result);
    }
    return current;
  }

  function settingsState() {
    const parsed = settingsDefinition.schema.safeParse(storedSettings);
    return parsed.success
      ? { status: "ready", revision: String(settingsRevision), values: parsed.data }
      : { status: "invalid", revision: String(settingsRevision), error: "invalid settings" };
  }

  const server = {
    registerSettings(definition: any) {
      settingsDefinition = definition;
      return {
        async read() {
          if (fail.settingsRead) throw new Error("settings read failed");
          if (hang.settingsRead)
            return new Promise((resolve) => heldSettingsReads.push(() => resolve(settingsState())));
          await pace({ op: "settings.read" });
          return settingsState();
        },
        // As Paseo: no call on registration, one call per stored document.
        subscribe(listener: (state: unknown) => unknown) {
          settingsListeners.add(listener);
          return () => {
            settingsListeners.delete(listener);
          };
        },
      };
    },
    addHook(name: string, handler: Handler) {
      const list = hooks.get(name) ?? [];
      list.push(handler);
      hooks.set(name, list);
      return () => {
        const i = list.indexOf(handler);
        if (i >= 0) list.splice(i, 1);
      };
    },
    handle(contract: { name: string }, handler: Handler) {
      rpcs.set(contract.name, { contract, handler });
    },
    notifications: {
      async send(input: unknown) {
        notifications.push(structuredClone(input));
        calls.push({ op: "notifications.send" });
        if (notify.result === "throw") throw new Error("notification service unavailable");
        if (hang.notify) return new Promise<never>(() => {});
        await pace({ op: "notifications.send" });
        // As Paseo 0.21.0: only a send that opens an agent can be suppressed; any other is sent.
        if (notify.result === "suppressed" && (input as { open?: { type?: string } }).open?.type === "agent") {
          return { status: "suppressed", reason: "focused" };
        }
        if (notify.result === "sent" || notify.result === "suppressed")
          return { status: "sent", notificationId: `n${notifications.length}` };
        // A status a later Paseo may add, which the SDK's type does not know yet.
        if (notify.result === "a-later-status") return { status: "queued" };
        return { status: notify.result };
      },
    },
  } as unknown as PluginServerContext;

  /** The part's log lines, as `startPart` hands the part its `log`. */
  const logs: string[] = [];

  return {
    dir,
    server,
    paseo,
    agents,
    workspaces,
    failedOpens,
    projects,
    providers,
    placement: placement_,
    fail,
    hang,
    slowMs,
    late,
    paced,
    calls,
    violations,
    notifications,
    notify,
    logs,
    /**
     * Stores a raw settings document, as the settings screen would, and tells the subscribers.
     * Resolves once every subscriber's returned promise settled.
     */
    async setSettings(values: unknown): Promise<void> {
      storedSettings = values;
      settingsRevision++;
      if (settingsDefinition === null) return;
      const state = settingsState();
      await Promise.allSettled([...settingsListeners].map(async (listener) => listener(structuredClone(state))));
    },
    /** Lets every settings read held by `hang.settingsRead` settle late, with the document stored now. */
    releaseSettingsReads(): void {
      for (const release of heldSettingsReads.splice(0)) release();
    },
    /** Lets every send held by `late.send` complete now, as Paseo would after the plugin gave up on it. */
    releaseSends(): void {
      for (const release of heldSends.splice(0)) release();
    },
    /** Lets every create held by `late.create` complete now: its agent appears after the plugin gave up on it. */
    releaseCreates(): void {
      for (const release of heldCreates.splice(0)) release();
    },
    settingsDefinition: () => settingsDefinition,
    hookCount: (name: string) => hooks.get(name)?.length ?? 0,
    /** The names of every RPC registered on the host, in order. */
    rpcNames: () => [...rpcs.keys()],
    /** The names of every hook a handler is registered for on the host, in order. */
    hookNames: () => [...hooks.keys()],
    /** Fires a hook as Paseo does and waits until every handler finished. */
    async fire(name: string, payload: unknown): Promise<void> {
      for (const handler of hooks.get(name) ?? []) {
        await handler(structuredClone(payload), { paseo, signal: new AbortController().signal });
      }
    },
    /**
     * Opens an agent session as Paseo does: every `agent.open.before` handler gets the previous
     * handler's request and returns a changed one or nothing. Resolves to the final request.
     */
    open: openSession,
    /** The `agent.open.before` handlers' raw results, without waiting; for timing checks. */
    openRaw(request: Record<string, any>): Promise<unknown>[] {
      return (hooks.get("agent.open.before") ?? []).map((handler) =>
        Promise.resolve(
          handler({ request: structuredClone(request) }, { paseo, signal: new AbortController().signal }),
        ),
      );
    },
    async rpc(name: string, input: unknown): Promise<any> {
      const entry = rpcs.get(name);
      if (!entry) throw new Error(`no rpc ${name}`);
      const parsed = entry.contract.input.parse(input);
      return entry.contract.output.parse(await entry.handler(parsed, { paseo }));
    },
    /** Operations of one kind, for assertions. */
    ops(op: string) {
      return calls.filter((c) => c.op === op);
    },
  };
}

export type Host = ReturnType<typeof createHost>;

/** What `startPart` starts the part with; every field has a default. */
export interface PartOptions {
  /** The messages document stored before the start. */
  settings?: unknown;
  /** The daemon's environment; by default only `PASEO_HOME`, the host's folder. */
  env?: NodeJS.ProcessEnv;
  /** Takes the place of the real runner of Paseo's CLI (`runInGroup`) (see `test/switchboard/fake-paseo.ts`). */
  runner?: GroupRunner;
  /** Any other of the part's deps. */
  deps?: Partial<Omit<SwitchboardDeps, "data" | "stop" | "cli">>;
  /**
   * The clock the plugin's lifetime runs on, and with it the part: the real one by default (`wallAt` for a set wall
   * clock).
   */
  time?: Clock;
  /** Fills the data folder (`<host folder>/data`, not made yet) before the start. */
  seed?: (dataDir: string) => void;
  /** The fake host to start on, as a new plugin process on the same host and data; a new one by default. */
  host?: Host;
}

/**
 * For each of the part's limits, whether it bounds a call of Paseo's CLI. Every limit has its answer here, so a limit
 * added to `Limits` fails the typecheck until it says whether a real `paseo` program's start may run into it.
 */
const BOUNDS_A_CLI_CALL: Readonly<Record<keyof Limits, boolean>> = {
  // The listener's own: a client's request, not a call of the CLI.
  headersTimeoutMs: false,
  requestTimeoutMs: false,
  checkIntervalMs: false,
  keepAliveTimeoutMs: false,
  // Stage 1's schedule list runs under it.
  paseoCallMs: true,
  // An agent's create is a call of Paseo's API, never of its CLI.
  paseoCreateMs: false,
  // One call.
  cliMs: true,
  // A size, not a time.
  cliMaxBufferBytes: false,
  // All calls of an RPC.
  rpcMs: true,
  // Stage 1's list, within the turn handler's time.
  turnAfterMs: true,
  // The CLI time of the reads `agent.open.before` makes for the agent instructions.
  instructionsMs: true,
  // How often the part tries the port again.
  portRetryMs: false,
};

/** The part's limits that bound a call of Paseo's CLI, from `BOUNDS_A_CLI_CALL`. */
export const CLI_BOUNDS: readonly (keyof Limits)[] = (Object.keys(BOUNDS_A_CLI_CALL) as (keyof Limits)[]).filter(
  (name) => BOUNDS_A_CLI_CALL[name],
);

/**
 * Throws when the part would start a real `paseo` program under a limit of `CLI_BOUNDS` below `PROCESS_START_MS`, as
 * calls not meant to meet it would: a test that needs a shorter limit runs the in-process fake (`runner`).
 */
function refuseShortLimitsForPrograms(options: PartOptions, env: NodeJS.ProcessEnv): void {
  if (options.runner) return;
  const program = (env.PATH ?? "").split(":").some((dir) => dir !== "" && existsSync(join(dir, "paseo")));
  if (!program) return;
  const limits: Partial<Limits> = options.deps?.limits ?? {};
  for (const name of CLI_BOUNDS) {
    const ms = limits[name];
    if (ms !== undefined && ms < PROCESS_START_MS) {
      throw new Error(
        `a ${name} of ${ms} ms with a real paseo program: below ${PROCESS_START_MS} ms only with the in-process fake (runner)`,
      );
    }
  }
}

/**
 * The real clock with the wall clock `wall`: time limits run as in production, the part reads its dates from `wall`.
 */
export function wallAt(wall: () => Date): Clock {
  return { now: REAL_CLOCK.now, timer: REAL_CLOCK.timer, wall };
}

/** The part started on a fake host, and how to stop it as the plugin's stop does. */
export interface StartedPart {
  host: Host;
  /** The plugin's lifetime the part was started under. */
  stop: Lifetime;
  /** The one runner of Paseo's CLI the part got. */
  cli: PaseoCli;
  /** The part's data folder: `<host folder>/data`. */
  data: DataFolder;
  part: ReturnType<typeof createSwitchboard>;
  /** Stops as the plugin does: the stop begins, the part closes, the stop is over. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * Starts the part as `createPlugin` does: a `Lifetime` on the test's clock, its `host` over the fake server, a data
 * folder and a `PaseoCli` under that stop, then `createSwitchboard`. The test stops it when it ends.
 */
export async function startPart(t: TestContext, options: PartOptions = {}): Promise<StartedPart> {
  const started = await openPart(options);
  t.after(started.close);
  return started;
}

/**
 * `startPart` without a test to stop it: for a test that starts one per generated case. Within one test,
 * close each before opening the next.
 */
export async function openPart(options: PartOptions = {}): Promise<StartedPart> {
  const host = options.host ?? createHost();
  if (options.settings !== undefined) await host.setSettings(options.settings);
  const stop = new Lifetime({ clock: options.time ?? REAL_CLOCK, log: boundChecked((line) => host.logs.push(line)) });
  options.seed?.(join(host.dir, "data"));
  const data = new DataFolder(join(host.dir, "data"), stop);
  const env = options.env ?? { PASEO_HOME: host.dir };
  refuseShortLimitsForPrograms(options, env);
  const cli = new PaseoCli({ lifetime: stop, env, ...(options.runner ? { runner: options.runner } : {}) });
  const part = createSwitchboard(stop.host(host.server), {
    data,
    stop,
    cli,
    log: (line) => host.logs.push(line),
    ...options.deps,
  });
  let closing: Promise<void> | null = null;
  const close = () =>
    (closing ??= (async () => {
      stop.begin();
      await stop.idle();
      try {
        await part.close();
      } finally {
        await stop.end();
      }
    })());
  return { host, stop, cli, data, part, close };
}
