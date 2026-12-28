import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { after, afterEach } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import type { PluginServerContext, PluginSettingsState } from "@getpaseo/plugin/server";
import { isPreviewPort } from "../shared/box-record";
import { boxSettingsDefinition } from "../shared/box-settings";
import { queueSettingsDefinition } from "../shared/queue-settings";
import { settingsDefinition, settingsSchema, type Settings } from "../shared/settings";
import { claudeSettingsDefinition, claudeSettingsSchema, type ClaudeSettings } from "../shared/claude-settings";
import type { createPlugin } from "../server/plugin";
import { InfisicalClient, InfisicalError } from "../server/infisical";
import { TOOL_PACKAGES } from "../server/newest-tools";
import { BOUND_PASSED } from "../server/stop";
import { hostProfile, type HostProfile } from "../server/host-profile";
import { TICKET_ENV } from "../server/own-starter";
import { agreeToBuilds, nodeFolder, podmanFolder } from "./box-fixtures";
import { CAPABILITIES, createHost, type FakeAgent, type Host } from "./fake-host";
import { CLIENT_ID, CLIENT_SECRET, PROJECT_ID } from "./mock-infisical";
import { tempDir } from "./temp-dir";

/** The addresses the plugin asked npm's registry for (B42) since a test emptied the list: a stand-in answers them. */
export const npmAsked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  // Only these: the box mode tests pass npm's own requests on to the real registry.
  if (!TOOL_PACKAGES.some((tool) => url === `https://registry.npmjs.org/${tool}/latest`)) return realFetch(input, init);
  npmAsked.push(url);
  return Response.json({ version: "1.0.0" });
};

/** The host of the proxy address the harness's settings name. */
const PROXY_HOST = "vault.internal";

/**
 * The Agent Vault proxy at `PROXY_HOST`, as far as the plugin asks it about a session (server/proxy-session.ts): it
 * accepts every session but those in `refused` (tokens), whose CONNECT it answers as the real one does for Infisical's
 * own host. `asked` holds the tokens it was asked about, in order.
 */
export const agentVaultProxy = { asked: [] as string[], refused: new Set<string>(), silent: false };
const proxyServer = http.createServer().on("connect", (request, socket) => {
  const basic = Buffer.from((request.headers["proxy-authorization"] ?? "").replace(/^Basic /, ""), "base64").toString();
  const token = basic.slice(basic.indexOf(":") + 1);
  agentVaultProxy.asked.push(token);
  // Closed with the plugin's end of it, and never what keeps a test's process alive.
  socket.on("error", () => undefined).on("end", () => socket.destroy());
  (socket.resume() as Socket).unref();
  if (agentVaultProxy.silent) return;
  const refusal = agentVaultProxy.refused.has(token)
    ? "X-Agent-Vault-Decision: blocked\r\nX-Agent-Vault-Error: session_invalid\r\n"
    : "";
  socket.write(`HTTP/1.1 200 Connection Established\r\n${refusal}\r\n`);
});
await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
proxyServer.unref();
const realRequest = http.request;
http.request = ((options: http.RequestOptions, ...rest: []) =>
  options.hostname === PROXY_HOST
    ? realRequest({ ...options, hostname: "127.0.0.1", port: (proxyServer.address() as AddressInfo).port }, ...rest)
    : realRequest(options, ...rest)) as typeof http.request;
// The named imports of the server's modules follow.
syncBuiltinESMExports();
afterEach(() => {
  agentVaultProxy.asked.length = 0;
  agentVaultProxy.refused.clear();
  agentVaultProxy.silent = false;
});

/**
 * A daemon environment of built-in mode, the one mode there is: Podman (the stand-in of test/fixtures/podman.mjs) and
 * node on the PATH, a runtime folder of its own (where the stand-in notes its runs) and a home of its own, never the
 * real one. The setup checklist closes no start there (Podman green, the image missing but buildable), and every
 * start runs behind the own starter in its project's box, created on its first start. Fresh folders on each call.
 */
export function builtInEnv(): NodeJS.ProcessEnv {
  return {
    PATH: `${podmanFolder()}:${nodeFolder()}`,
    XDG_RUNTIME_DIR: tempDir("av-run-"),
    HOME: tempDir("av-home-"),
  };
}

/**
 * The host profile of the daemon environment `env` (server/host-profile.ts), read anew at each access: for the parts a
 * test builds once and whose environment it changes afterwards (a box mode variable set before an action), as the
 * plugin would read it at a start with that environment. A test of the profile itself takes `hostProfile`'s value.
 */
export function profileOf(env: Readonly<Record<string, string | undefined>>): HostProfile {
  return new Proxy({} as HostProfile, {
    get: (_, key) => (hostProfile(env) as unknown as Record<string | symbol, unknown>)[key],
    has: (_, key) => key in hostProfile(env),
    ownKeys: () => Reflect.ownKeys(hostProfile(env)),
    getOwnPropertyDescriptor: (_, key) => Reflect.getOwnPropertyDescriptor(hostProfile(env), key),
  });
}

/** The lines a plugin's stop logged in this test that say a hook handler ran past its own bound (`boundChecked`). */
const pastBound: string[] = [];

/**
 * The plugin's log for a test (`createPlugin`'s `log`, a `PluginStop`'s `log`): every line goes to `write`, and a line
 * the stop logs for a hook handler still running past its own bound (`boundPassedText` in `server/stop.ts`) fails the
 * test it shows in, so a bound only stated, never kept, fails whatever test meets it. A line that comes only after
 * its test has ended fails the next test of the file, or the file.
 */
/**
 * Box mode's network guard as the plugin reads it (`NET_GUARD_PATHS`, `server/net-guard-reader.mjs`), in a folder of its
 * own: with `on`, as `box-mode/net-guard.sh on` leaves it for the uid the namespace maps its 0 to (1000); without, no
 * guard. For `createPlugin`'s `netGuardPaths`.
 */
export function netGuardFixture(on: boolean): { running: string; rules: string; uidMap: string } {
  const dir = tempDir("av-net-guard-");
  const paths = { running: join(dir, "run"), rules: join(dir, "net-guard.nft"), uidMap: join(dir, "uid_map") };
  writeFileSync(paths.uidMap, "         0       1000          1\n         1     100000      65536\n");
  if (on) {
    mkdirSync(paths.running);
    writeFileSync(paths.rules, "meta skuid 1000 ct state new fib daddr type local ip daddr != 127.0.0.0/8 reject\n");
  }
  return paths;
}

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

/** The agent `id` on `host`, made from `from` (an open request or a hook's agent) when there is none yet. */
function agentOn(host: Host, id: string, from: Record<string, any> = {}): FakeAgent {
  let agent = host.agents.get(id);
  if (!agent) {
    agent = {
      id,
      ...(typeof from.workspaceId === "string" && from.workspaceId !== "" ? { workspaceId: from.workspaceId } : {}),
      cwd: from.cwd ?? "/projects/a",
      provider: from.provider ?? "claude",
      title: from.title ?? null,
      labels: { ...(from.labels ?? {}) },
      metadata: structuredClone(from.metadata ?? {}),
      archivedAt: null,
      pendingPermissions: [],
      background: from.background === true,
      timeline: [],
    };
    host.agents.set(id, agent);
  }
  return agent;
}

/**
 * The plugin harness: the one fake Paseo host (`createHost`) with the Vault part's settings, its credential files in
 * `dir`, and the helpers the plugin's tests drive it with.
 */
export function createHarness(initial: Partial<Settings>, claudeInitial: Partial<ClaudeSettings> = {}) {
  const host = createHost();
  const dir = host.dir;
  // The plugin's data folder in most tests; one on what comes before the agreement takes its note away.
  agreeToBuilds(join(dir, "data"));
  writeFileSync(join(dir, "client-id"), CLIENT_ID + "\n", { mode: 0o600 });
  writeFileSync(join(dir, "client-secret"), CLIENT_SECRET + "\n", { mode: 0o600 });
  const vault = settingsDefinition.id;
  const claude = claudeSettingsDefinition.id;
  void host.setSettings(
    settingsSchema.parse({
      projectId: PROJECT_ID,
      clientIdFile: join(dir, "client-id"),
      clientSecretFile: join(dir, "client-secret"),
      proxyUrl: `http://${PROXY_HOST}:17323`,
      caFile: "/etc/agent-vault/ca.pem",
      ...initial,
    }),
    vault,
  );
  void host.setSettings(claudeSettingsSchema.parse(claudeInitial), claude);
  // Paseo's agent tools off, as the hardening page has them, so a start behind a wrap passes the setup checklist.
  host.daemonConfig.value = { tools: { enabled: false } };

  return {
    ...host,
    /** The agent `id` in Paseo, made when there is none yet (as `runHook` makes the agent a hook names). */
    agent: (id: string) => agentOn(host, id),
    /** The agents Paseo reloaded, in order; a reload that failed is not one. */
    get reloaded() {
      return host.completed("agent.reload").map((call) => call.id);
    },
    /** The texts Paseo took, with their agent, in order; a send that failed is not one. */
    get sent() {
      return host.completed("agent.send").map((call) => ({ id: call.id, text: (call.arg as { text: string }).text }));
    },
    /** The usage source the plugin registered last, if any. */
    usageSource: () => host.usageSources.at(-1) as any,
    settings: () => settingsSchema.parse(host.stored(vault)),
    /**
     * Changes the plugin's settings by `patch`, as the settings screen would, and tells their subscribers (each called
     * before this returns, as the setters below).
     */
    setSettings(patch: Partial<Settings>): void {
      void host.setSettings(settingsSchema.parse({ ...settingsSchema.parse(host.stored(vault)), ...patch }), vault);
    },
    claudeSettings: () => claudeSettingsSchema.parse(host.stored(claude)),
    setClaudeSettings(patch: Partial<ClaudeSettings>): void {
      const values = claudeSettingsSchema.parse({ ...claudeSettingsSchema.parse(host.stored(claude)), ...patch });
      void host.setSettings(values, claude);
    },
    /** Calls RPC `name` with `input` as given, without Paseo's check against its contract (`Host.rpc`). */
    rpc: (name: string, input: unknown) => host.rpc(name, input, false),
    /** Stores the boxes' settings document raw, as an app may send anything; a read checks it as Paseo does. */
    setBoxSettings(values: unknown): void {
      void host.setSettings(values, boxSettingsDefinition.id);
    },
    /** Stores the queue's settings document raw; a read checks it as Paseo does. */
    setQueueSettings(values: unknown): void {
      void host.setSettings(values, queueSettingsDefinition.id);
    },
    /** Stores the Switchboard part's messages document (raw, checked with its schema as Paseo does). */
    setMessages(values: unknown): void {
      void host.setSettings(values);
    },
    /**
     * Fires hook `name` as Paseo does, with the agent it names in Paseo, and resolves once every handler finished: to
     * the request the handlers changed (each `agent.open.before` result checked as Paseo checks it), or undefined when
     * none returned one or the hook has no request.
     */
    async runHook(name: string, payload: any): Promise<any> {
      const named = payload?.request ?? payload?.agent;
      const id = named?.agentId ?? named?.id;
      if (typeof id === "string") agentOn(host, id, named);
      if (name === "agent.open.before") return host.open(payload.request, true);
      if (name === "terminal.create.before" || name === "command.run.before") return host.before(name, payload.request);
      let result: any = undefined;
      for (const [hook, handler] of host.hookHandlers()) {
        if (hook !== name) continue;
        const out = await handler(payload);
        if (out !== undefined && payload.request) {
          payload = { ...payload, request: out };
          result = out;
        }
      }
      return result;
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

/** Whether the process `pid` still runs. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Waits until `holds()` is true, asking every `everyMs`; fails the test with `what` once `timeoutMs`
 * has passed. When to use it: docs/classes/fixed-sleep-tests.md.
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
export async function settlesWithin<T>(
  promise: Promise<T>,
  what: string,
  deadlineMs: number,
): Promise<{ value: T } | { error: unknown }> {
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
export function waitAsLongAgain(
  tookMs: number,
  { times = 1, atLeastMs = 0 }: { times?: number; atLeastMs?: number } = {},
): Promise<unknown> {
  return settle(Math.max(times * tookMs, atLeastMs));
}

/**
 * An open request of agent-1 in workspace ws-a, in that workspace's folder as `workspace("ws-a", "prj-a", ...)` makes it
 * (test/fake-host.ts), so in built-in mode it starts in its project's box.
 */
export function openRequest(over: Record<string, unknown> = {}) {
  return {
    capabilities: CAPABILITIES,
    agentId: "agent-1",
    workspaceId: "ws-a",
    provider: "codex",
    cwd: "/projects/prj-a",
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

/**
 * The process of an agent, as far as its starter speaks with the plugin (server/agent-starts.ts): asks with what the
 * open answered (`agent.open.before`), and is over once the plugin ends it or `end` does. Never keeps a test alive.
 */
export async function agentProcess(opened: Record<string, unknown>) {
  const process = startsProcess(opened);
  return Object.assign(process, await process.answered);
}

/** As `agentProcess`, before the plugin has answered. */
export function startsProcess(opened: Record<string, unknown>) {
  const wrap = opened.wrap as string[];
  const socket = connect(nth(wrap, wrap.indexOf("--ask") + 1)).setEncoding("utf8");
  socket.unref();
  socket.on("error", () => undefined);
  const over = new Promise<void>((resolve) => socket.on("close", () => setImmediate(resolve)));
  const answered = new Promise<{ env?: Record<string, string>; refused?: string }>((resolve, reject) => {
    socket.once("close", () => reject(new Error("no answer")));
    socket.on("data", (lines: string) => {
      for (const line of lines.trim().split("\n")) {
        const said = JSON.parse(line);
        if (said.end) socket.destroy();
        else resolve(said);
      }
    });
    socket.write(`${JSON.stringify({ ticket: (opened.env as Record<string, string>)[TICKET_ENV] })}\n`);
  });
  answered.catch(() => undefined);
  const process = {
    over: false,
    answered,
    /** Ends it, and resolves once the plugin has seen that too: its side closes first. */
    end: () => {
      socket.end();
      return over;
    },
  };
  void over.then(() => (process.over = true));
  return process;
}

/** Whether nothing listens at `port` of this host's 127.0.0.1: it can be bound. */
export const portFree = (port: number) =>
  new Promise<boolean>((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });

/**
 * A port nothing listens on now for a service of `paseo.json`: below those the kernel gives out by itself, and none of
 * the previews', where a service does not start (OS12).
 */
export async function freeServicePort(): Promise<number> {
  for (;;) {
    const port = randomInt(10_000, 32_000);
    if (!isPreviewPort(port) && (await portFree(port))) return port;
  }
}
