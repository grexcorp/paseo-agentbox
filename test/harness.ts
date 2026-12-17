import assert from "node:assert/strict";
import { after, afterEach } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginNotificationSendResult, PluginServerContext, PluginSettingsState } from "@getpaseo/plugin/server";
import { settingsDefinition, settingsSchema, type Settings } from "../shared/settings";
import { claudeSettingsSchema, type ClaudeSettings } from "../shared/claude-settings";
import { settingsDefinition as messagesDefinition, settingsSchema as messagesSchema } from "../shared/switchboard/settings";
import type { createPlugin } from "../server/plugin";
import { InfisicalClient, InfisicalError } from "../server/infisical";
import { BOUND_PASSED } from "../server/stop";
import { MONOTONIC, type Clock } from "../server/deadline";
import { CLIENT_ID, CLIENT_SECRET, PROJECT_ID } from "./mock-infisical";

type Handler = (payload: any, context: any) => Promise<any>;

/** The lines a plugin's stop logged in this test that say a hook handler ran past its own bound (`boundChecked`). */
const pastBound: string[] = [];

/**
 * The plugin's log for a test (`createPlugin`'s `log`, a `PluginStop`'s `log`): every line goes to `write`, and a line
 * the stop logs for a hook handler still running past its own bound (`boundPassedText` in `server/stop.ts`) fails the
 * test it shows in, so a bound only stated, never kept, fails whatever test meets it. A line that comes only after
 * its test has ended fails the next test of the file, or the file.
 */
export function boundChecked(write: (line: string) => void): (line: string) => void {
  return (line) => {
    if (line.includes(BOUND_PASSED)) pastBound.push(line);
    write(line);
  };
}

/** Fails with every line `boundChecked` caught since it last looked, each naming the hook and its bound; empties the list. */
export const checkPastBound = () => {
  const lines = pastBound.splice(0);
  assert.deepEqual(lines, [], `a hook handler ran past its own bound (HookShare.boundMs): ${lines.join(" | ")}`);
};
afterEach(checkPastBound);
after(checkPastBound);

/**
 * The clock for `createPlugin`'s `boundClock` in a test whose `later` never fires by itself: real time, with timers
 * that never fire either. There `later` never ends a hook handler at its own bound (`answerWithin`), so the handler
 * runs as long as its work does; measured on real time, a busy machine would make it pass a bound that nothing in the
 * test ends it at. A test that fires `later`'s timers by hand keeps the monotonic clock, so a handler that does not
 * answer at its bound when `later` fires it still fails.
 */
export const NEVER_FIRING: Clock = { now: MONOTONIC.now, timer: () => () => undefined };

/** `items[i]` (counted from the end when negative); fails the test when there is no such item. */
export function nth<T>(items: readonly T[], i: number): T {
  const item = items.at(i);
  assert.ok(item !== undefined, `expected an item at ${i}, there are ${items.length}`);
  return item;
}

/** `record[key]`; fails the test when the key is missing. */
export function must<T>(record: Readonly<Record<string, T>>, key: string): T {
  const value = record[key];
  assert.ok(value !== undefined, `no entry for ${key}`);
  return value;
}

export interface FakeWorkspace {
  id: string;
  projectId: string;
  projectDisplayName: string;
  metadata?: Record<string, unknown>;
}

/** A stand-in for Paseo's plugin server context and SDK, enough to drive the plugin. */
export function createHarness(initial: Partial<Settings>, claudeInitial: Partial<ClaudeSettings> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "av-test-"));
  writeFileSync(join(dir, "client-id"), CLIENT_ID + "\n", { mode: 0o600 });
  writeFileSync(join(dir, "client-secret"), CLIENT_SECRET + "\n", { mode: 0o600 });

  const hooks = new Map<string, Handler[]>();
  const rpcs = new Map<string, Handler>();
  const listeners = new Set<(state: any) => void>();
  let revision = 1;
  let state: any = {
    status: "ready",
    values: settingsSchema.parse({
      projectId: PROJECT_ID,
      clientIdFile: join(dir, "client-id"),
      clientSecretFile: join(dir, "client-secret"),
      proxyUrl: "http://vault.internal:17323",
      caFile: "/etc/agent-vault/ca.pem",
      ...initial,
    }),
    revision: String(revision),
  };

  const claudeListeners = new Set<(state: any) => void>();
  let claudeRevision = 1;
  let claudeState: any = { status: "ready", values: claudeSettingsSchema.parse(claudeInitial), revision: "1" };
  /** The Switchboard part's messages document; Switchboard's defaults until a test sets it. */
  let messagesState: any = { status: "ready", values: messagesSchema.parse({}), revision: "1" };
  const notifications: Array<{ title: string; body: string; key?: string; open?: unknown }> = [];
  /** Paseo's answer to a notification; `sent` unless a test sets another. */
  let notificationAnswer: PluginNotificationSendResult | null = null;
  const sent: Array<{ id: string; text: string }> = [];
  /** Agents whose reload or send fails. */
  const failingAgents = new Set<string>();
  /** The model each agent runs with, as Paseo's snapshot of the agent reports it; none when not set. */
  const agentModels = new Map<string, string | null>();
  let usageSource: any = null;

  const workspaces = new Map<string, FakeWorkspace>();
  const reloaded: string[] = [];
  const metadataWrites: Array<{ id: string; patch: Record<string, unknown> }> = [];
  /** The other changes made to Paseo (agents created, archived or given metadata, workspaces archived), by call. */
  const changes: string[] = [];
  const paseo = {
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => {
          const ws = workspaces.get(id);
          return ws ? { ...ws, metadata: ws.metadata ?? {} } : null;
        },
        setMetadata: async (patch: Record<string, unknown>) => {
          metadataWrites.push({ id, patch });
          const ws = workspaces.get(id);
          if (ws) ws.metadata = { ...(ws.metadata ?? {}), ...patch };
        },
        archive: async () => {
          changes.push(`workspace.archive ${id}`);
          return { requestId: "r", workspaceId: id, archivedAt: "2026-12-04T09:00:00.000Z", error: null };
        },
      }),
    },
    projects: {
      list: async () => ({ requestId: "r", projects: [] }),
    },
    providers: {
      snapshot: async () => ({ requestId: "r", entries: [] }),
    },
    agents: {
      list: async () => ({ requestId: "r", entries: [], pageInfo: { nextCursor: null, prevCursor: null, hasMore: false } }),
      create: async () => {
        changes.push("agents.create");
        return paseo.agents.ref("created-1");
      },
      ref: (id: string) => ({
        id,
        timeline: {
          refetch: async () => ({ requestId: "r", agentId: id, entries: [], hasOlder: false, hasNewer: false, error: null }),
        },
        setMetadata: async () => {
          changes.push(`agent.setMetadata ${id}`);
        },
        archive: async () => {
          changes.push(`agent.archive ${id}`);
          return { archivedAt: "2026-12-04T09:00:00.000Z" };
        },
        refresh: async () => ({ agent: { id, model: agentModels.get(id) ?? null }, project: null }),
        reload: async () => {
          if (failingAgents.has(id)) throw new Error(`agent ${id} could not be reloaded`);
          reloaded.push(id);
          return null;
        },
        send: async (text: string) => {
          if (failingAgents.has(id)) throw new Error(`agent ${id} did not take the message`);
          sent.push({ id, text });
        },
      }),
    },
  };

  const server = {
    registerSettings: (definition: { id: string }) =>
      definition.id === "claude-accounts"
        ? {
            read: async () => claudeState,
            subscribe: (listener: (s: any) => void) => {
              claudeListeners.add(listener);
              return () => claudeListeners.delete(listener);
            },
          }
        : definition.id === messagesDefinition.id
          ? { read: async () => messagesState, subscribe: () => () => undefined }
          : {
              read: async () => state,
              subscribe: (listener: (s: any) => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
              },
            },
    notifications: {
      send: async (input: { title: string; body: string; key?: string; open?: unknown }) => {
        notifications.push(input);
        return notificationAnswer ?? { status: "sent", notificationId: String(notifications.length) };
      },
    },
    registerUsageSource: (source: any) => {
      usageSource = source;
    },
    addHook: (name: string, handler: Handler) => {
      const list = hooks.get(name) ?? [];
      list.push(handler);
      hooks.set(name, list);
      return () => {
        const i = list.indexOf(handler);
        if (i >= 0) list.splice(i, 1);
      };
    },
    handle: (contract: { name: string }, handler: Handler) => {
      rpcs.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;

  return {
    dir,
    server,
    paseo,
    workspaces,
    reloaded,
    sent,
    changes,
    failingAgents,
    agentModels,
    notifications,
    /** Paseo answers every later notification with `answer` (`suppressed` when the agent named in `open` is on screen). */
    answerNotifications(answer: PluginNotificationSendResult) {
      notificationAnswer = answer;
    },
    usageSource: () => usageSource,
    metadataWrites,
    claudeSettings: () => claudeState.values as ClaudeSettings,
    setClaudeSettings(patch: Partial<ClaudeSettings>) {
      claudeRevision++;
      claudeState = {
        status: "ready",
        values: claudeSettingsSchema.parse({ ...claudeState.values, ...patch }),
        revision: String(claudeRevision),
      };
      for (const l of claudeListeners) l(claudeState);
    },
    /** Stores the messages document (raw, checked with its schema as Paseo does); no subscriber is told. */
    setMessages(values: unknown) {
      const parsed = messagesSchema.safeParse(values);
      messagesState = parsed.success
        ? { status: "ready", values: parsed.data, revision: String(Number(messagesState.revision) + 1) }
        : { status: "invalid", error: "invalid settings", revision: String(Number(messagesState.revision) + 1) };
    },
    settings: () => state.values as Settings,
    setSettings(patch: Partial<Settings>) {
      revision++;
      state = { status: "ready", values: settingsSchema.parse({ ...state.values, ...patch }), revision: String(revision) };
      for (const l of listeners) l(state);
    },
    hookCount: (name: string) => hooks.get(name)?.length ?? 0,
    /**
     * Every hook handler registered now, by hook name: kept to call later as Paseo would call one it
     * dispatched before the plugin took it away.
     */
    hookHandlers: (): Array<[string, (payload: any) => Promise<any>]> =>
      [...hooks].flatMap(([name, list]) =>
        list.map((handler): [string, (payload: any) => Promise<any>] => [
          name,
          (payload) => handler(payload, { paseo, signal: new AbortController().signal }),
        ]),
      ),
    async runHook(name: string, payload: any): Promise<any> {
      let result: any = undefined;
      for (const handler of hooks.get(name) ?? []) {
        const out = await handler(payload, { paseo, signal: new AbortController().signal });
        if (out !== undefined && payload.request) {
          payload = { ...payload, request: out };
          result = out;
        }
      }
      return result;
    },
    /** The names of every RPC the plugin registered, in the order it registered them. */
    rpcNames: () => [...rpcs.keys()],
    async rpc(name: string, input: any): Promise<any> {
      const handler = rpcs.get(name);
      if (!handler) throw new Error(`no rpc ${name}`);
      return handler(input, { paseo });
    },
  };
}

/** The Infisical calls the plugin makes, as its `createApi` gives them. */
export type PluginApi = ReturnType<NonNullable<NonNullable<Parameters<typeof createPlugin>[1]>["createApi"]>>;

/**
 * The Infisical client for settings `s`, logging in with the mock's credentials, with the calls
 * `change` gives in place of the real ones it gets.
 */
export function mockClient(s: Settings, change: (real: PluginApi) => Partial<PluginApi> = () => ({})): PluginApi {
  const client = new InfisicalClient({
    baseUrl: s.infisicalUrl,
    projectId: s.projectId,
    readCredentials: async () => ({ id: CLIENT_ID, secret: CLIENT_SECRET }),
  });
  const real: PluginApi = {
    listServices: (signal) => client.listServices(signal),
    createSession: (input, signal) => client.createSession(input, signal),
    revokeSession: (id, signal) => client.revokeSession(id, signal),
    listOwnActiveSessions: (metadata, signal) => client.listOwnActiveSessions(metadata, signal),
    retire: () => client.retire(),
  };
  return { ...real, ...change(real) };
}

/** What a session request whose answer is lost throws. */
export const noAnswer = () => new InfisicalError("Infisical did not answer in time", null, null);

/** What a read of the plugin's settings answers. */
export type SettingsState = PluginSettingsState<typeof settingsSchema>;

/**
 * Replaces the read of the plugin's settings (not of its Claude accounts) with `read`, which gets
 * the real read to make; for plugins created afterwards.
 */
export function replaceSettingsRead(
  h: { server: PluginServerContext },
  read: (real: () => Promise<SettingsState>) => Promise<SettingsState>,
): void {
  const register = h.server.registerSettings.bind(h.server);
  h.server.registerSettings = (definition) => {
    const handle = register(definition);
    if (definition.id !== settingsDefinition.id) return handle;
    const real = () => handle.read() as Promise<SettingsState>;
    return { ...handle, read: (() => read(real)) as typeof handle.read };
  };
}

export const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

/** How long `until` waits by default: far beyond what any awaited step takes, also on a busy machine. */
export const UNTIL_TIMEOUT_MS = 15_000;

/**
 * A time limit a test sets on a real program that a program's start does not reach: on a loaded machine a start alone
 * can take seconds. A call not meant to meet a limit set by a test runs with a fake that starts no program, or gets
 * at least this one; so does a program meant to meet a limit that first has to do a step the test then reads (note its
 * pid, start a program of its own), as one killed before that step leaves nothing to read.
 */
export const PROCESS_START_MS = 10_000;

/**
 * Waits until `holds()` is true, asking every `everyMs`; fails the test with `what` once `timeoutMs`
 * has passed. When to use it: CONTRIBUTING.md, "Known classes", the section on tests that sleep a fixed time.
 */
export async function until(
  holds: () => boolean | Promise<boolean>,
  what: string,
  { timeoutMs = UNTIL_TIMEOUT_MS, everyMs = 10 }: { timeoutMs?: number; everyMs?: number } = {},
): Promise<void> {
  const started = Date.now();
  while (!(await holds())) {
    if (Date.now() - started >= timeoutMs) assert.fail(`waited ${timeoutMs} ms, still not true: ${what}`);
    await settle(everyMs);
  }
}

/**
 * Fails the test when `promise` has not settled within `deadlineMs`; a rejection counts as settled. For a
 * claim that something ends by itself (a time limit, a hang cut off), not to wait for background work (`until`).
 */
export async function settlesWithin<T>(promise: Promise<T>, what: string, deadlineMs: number): Promise<{ value: T } | { error: unknown }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), deadlineMs);
  });
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  const result = await Promise.race([outcome, late]);
  clearTimeout(timer);
  assert.notEqual(result, "late", `${what} did not settle within ${deadlineMs} ms`);
  return result as { value: T } | { error: unknown };
}

/**
 * Waits `times` as long as `tookMs`, the time the expected effect took in this run, and at least
 * `atLeastMs`: for asserting afterwards that nothing more happened (see `until`).
 */
export function waitAsLongAgain(tookMs: number, { times = 1, atLeastMs = 0 }: { times?: number; atLeastMs?: number } = {}): Promise<unknown> {
  return settle(Math.max(times * tookMs, atLeastMs));
}

export function openRequest(over: Record<string, unknown> = {}) {
  return {
    agentId: "agent-1",
    workspaceId: "ws-a",
    provider: "codex",
    cwd: "/projects/a",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    env: {},
    mcpServers: {},
    ...over,
  };
}
