// Helpers shared by the stage-2 tests, ported from Switchboard's `test/stage2.ts`: start the part on a fake host
// with its keys in `<host folder>/data/switchboard`, talk to the listener over real HTTP on 127.0.0.1, and check
// that no secret reaches the log. Every test that starts the part through `start` ends with a sweep: no badge,
// secret, service token or message text in its log lines or in any response body, and every 404 body equal to
// every other. The `clock` helper (Switchboard's `test/stage3.ts`) lives here too.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { listenerStatusRpc } from "../../shared/switchboard/rpc";
import { CAPABILITIES } from "../fake-host";
import { until } from "../harness";
import {
  createHost,
  startPart,
  wallAt,
  type FakeAgent,
  type Host,
  type PartOptions,
  type StartedPart,
} from "./harness";
import { active } from "./runs";

export const NOW = "2026-12-05T10:00:00.000Z";
export const TOKEN = "service-token-0123456789abcdef";
export const BADGE_VARIABLE = "SWITCHBOARD_BADGE";

/** The part's private folder on a host: `<host folder>/data/switchboard`. */
export const dataDir = (host: Host) => join(host.dir, "data", "switchboard");

/** A clock the test moves by hand. */
export function clock(start = NOW) {
  let ms = Date.parse(start);
  return {
    now: () => new Date(ms),
    advance(by: number) {
      ms += by;
    },
  };
}

export interface Started {
  host: Host;
  part: StartedPart;
  /** Stops as the plugin's stop does; safe to call twice. */
  stop(): Promise<void>;
}

/** What `start` takes beside the settings and the part's deps. */
export interface StartOptions {
  /** The fake host to start on (a restart on the same host and data); a new one by default. */
  host?: Host;
  /** Fills the data folder before the start. */
  seed?: PartOptions["seed"];
  /** Takes the place of the real runner of Paseo's CLI (`runInGroup`). */
  runner?: PartOptions["runner"];
  /** The daemon's environment the part and its CLI runner get (`PartOptions.env`). */
  env?: PartOptions["env"];
  /** The part's clock (`PartOptions.time`); the real one standing at `NOW` on the wall by default. */
  time?: PartOptions["time"];
}

/**
 * Starts the part, stopped after the test. Every settings document the test stores, at the start and later through
 * `host.setSettings`, is the part's while it does the job: `activeIn: "agentbox"` unless it names `activeIn`
 * itself (`active` in `runs.ts`).
 */
export async function start(
  t: TestContext,
  settings: unknown = {},
  deps: PartOptions["deps"] = {},
  options: StartOptions = {},
): Promise<Started> {
  const host = options.host ?? createHost();
  const from = traffic.length;
  const tokens = recordTokens(host);
  const store = host.setSettings;
  host.setSettings = (values: unknown) => store(active(values));
  const part = await startPart(t, {
    host,
    settings,
    time: options.time ?? wallAt(() => new Date(NOW)),
    deps,
    ...(options.seed ? { seed: options.seed } : {}),
    ...(options.runner ? { runner: options.runner } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  // After hooks run in order: the part's stop (registered by `startPart`) first, so its log lines are in, then the sweep.
  t.after(() => sweep(host, tokens, traffic.slice(from)));
  return { host, part, stop: part.close };
}

/**
 * A port that was free a moment ago. Another test process can take it before the part binds it, so tests get a port
 * only through `listenOnFreePort`, `startOnFreePort` or `bindOnFreePort`, which move to another one then, or through
 * `heldPort` and `handedOverPort` for a port the test holds (docs/classes/free-port-race.md). Not exported; the
 * request model takes its first port through `firstListenPort`.
 */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/**
 * The first listen port of a caller that hands the part its settings itself and then moves to another port through
 * `onFreePort` while the bind fails with EADDRINUSE: only the request model (`request-model.ts`, and its seam in
 * `test/sb-request.model.test.ts`). Any other test takes its port through `listenOnFreePort`, `startOnFreePort` or
 * `bindOnFreePort` (docs/classes/free-port-race.md).
 */
export const firstListenPort = (): Promise<number> => freePort();

/** Settings with the listen port left to the helper. */
type WithoutPort<S> = S & { listenPort?: never };

/** The listener's status as the part reports it. */
const bindStatus = (host: Host): Promise<BindStatus> => host.rpc(listenerStatusRpc.name, {});

/**
 * The bind status as the part's log tells it: a failed bind with EADDRINUSE on `127.0.0.1:<port>`, else listening.
 * For a test that must make no RPC call before its requests (an RPC call hands the part the Paseo API).
 */
export function loggedBindStatus(host: Host): (port: number) => Promise<BindStatus> {
  return async (port) =>
    host.logs.some((line) => line.includes(`cannot listen on 127.0.0.1:${port} yet,`) && line.includes("EADDRINUSE"))
      ? { state: "not-listening", reason: "bind-failed", code: "EADDRINUSE" }
      : { state: "listening" };
}

/** How `bindOnFreePort` hands the settings to the part and reads its bind. */
export interface BindSteps<S> {
  /** Hands the part the settings with the first port (a start, or a settings change). */
  begin(first: S): Promise<void>;
  /** Hands the part the settings with a port moved to; `begin` by default. */
  apply?(moved: S): Promise<void>;
  /** The part's bind status for these settings. */
  status(settings: S): Promise<BindStatus>;
}

/**
 * Hands the part `settings` with a free `listenPort` and returns them as the part listens with them, with
 * `listenPort` moved to another free port while the part's bind fails with EADDRINUSE (`onFreePort`). Another test
 * process can take a port between `freePort()` and the part's bind; this test's requests would then reach that
 * process's listener and get its 404.
 */
export async function bindOnFreePort<S extends object>(
  settings: WithoutPort<S>,
  steps: BindSteps<S & { listenPort: number }>,
): Promise<S & { listenPort: number }> {
  let applied = { ...settings, listenPort: await freePort() } as S & { listenPort: number };
  await steps.begin(applied);
  const apply = steps.apply ?? steps.begin;
  return onFreePort(
    applied,
    () => steps.status(applied),
    async (moved) => {
      applied = moved;
      await apply(moved);
    },
  );
}

/**
 * Applies `settings` with a free `listenPort` through `host.setSettings` (`bindOnFreePort`). The bind status comes
 * from the status RPC unless `status` reads it otherwise (`loggedBindStatus`).
 */
export function listenOnFreePort<S extends object>(
  host: Host,
  settings: WithoutPort<S>,
  status: (port: number) => Promise<BindStatus> = () => bindStatus(host),
): Promise<S & { listenPort: number }> {
  return bindOnFreePort<S>(settings, {
    begin: (first) => host.setSettings(first),
    status: (now) => status(now.listenPort),
  });
}

/**
 * Starts the part as `start` does with `settings` and a free `listenPort` in them, so the start binds it, and moves
 * `listenPort` through `host.setSettings` while the bind fails with EADDRINUSE (`bindOnFreePort`).
 */
export async function startOnFreePort<S extends object>(
  t: TestContext,
  settings: WithoutPort<S>,
  deps: PartOptions["deps"] = {},
  options: StartOptions = {},
): Promise<Started & { settings: S & { listenPort: number } }> {
  let started: Started | undefined;
  const applied = await bindOnFreePort<S>(settings, {
    begin: async (first) => {
      started = await start(t, first, deps, options);
    },
    apply: (moved) => started!.host.setSettings(moved),
    status: () => bindStatus(started!.host),
  });
  return { ...started!, settings: applied };
}

/**
 * A port this test holds bound on 127.0.0.1 until it ends, for a test that needs a port in use or a port the part
 * must never try: no other process can take it meanwhile, and a bind of the part there fails with EADDRINUSE.
 */
export async function heldPort(t: TestContext): Promise<number> {
  const holder = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => holder.close(() => resolve())));
  return (holder.address() as AddressInfo).port;
}

/**
 * A port this test holds bound on 127.0.0.1 until it calls `release`, for a test that catches the part's own bind of
 * it. `release` frees the port at once (the socket closes before it returns), so a bind in the same tick gets it; no
 * other process can take it in between, as it could after `freePort()`. Released after the test at the latest.
 */
export async function handedOverPort(t: TestContext): Promise<{ port: number; release(): void }> {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const release = () => {
    if (holder.listening) holder.close();
  };
  t.after(release);
  return { port: (holder.address() as AddressInfo).port, release };
}

/** Binds 127.0.0.1:port exclusively and closes again; resolves to whether the bind succeeded. */
export async function bindable(port: number): Promise<boolean> {
  const probe = createServer();
  const bound = await new Promise<boolean>((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen({ host: "127.0.0.1", port, exclusive: true }, () => resolve(true));
  });
  if (bound) await new Promise<void>((resolve) => probe.close(() => resolve()));
  return bound;
}

/**
 * Asserts that the part neither listens nor tried a bind: its status is not listening, and not a failed bind (a bind
 * on a `heldPort` fails with EADDRINUSE).
 */
export async function assertNoBind(host: Host): Promise<void> {
  const now = await bindStatus(host);
  assert.notEqual(now.state, "listening", "the part listens");
  assert.notEqual(now.reason, "bind-failed", `the part tried a bind (${String(now.code)})`);
}

/** The part's listener status as `bindOnFreePort` reads it. */
export interface BindStatus {
  state: string;
  reason?: string;
  code?: string | null;
}

/**
 * The core of `listenOnFreePort` for settings already applied: while `status` says the part's bind failed with
 * EADDRINUSE, moves `listenPort` to a port from `next` and `apply`s the settings, at most five binds in all. Returns
 * the settings the part listens with.
 */
export async function onFreePort<S extends { listenPort: number }>(
  settings: S,
  status: () => Promise<BindStatus>,
  apply: (moved: S) => Promise<void>,
  next: () => Promise<number> = freePort,
): Promise<S> {
  for (let tries = 1; ; tries++) {
    const now = await status();
    if (now.state !== "not-listening" || now.reason !== "bind-failed" || now.code !== "EADDRINUSE") return settings;
    assert.ok(tries < 5, `port ${settings.listenPort} in use; no free port after ${tries} tries`);
    settings = { ...settings, listenPort: await next() };
    await apply(settings);
  }
}

/** Waits until `check` holds (`until` in `test/harness.ts`). */
export const waitFor = (check: () => boolean | Promise<boolean>, what: string): Promise<void> => until(check, what);

/** One request `send` made and its reply's status and body; the sweep reads them. */
export interface Exchange {
  headers: Record<string, string>;
  body: string | undefined;
  status: number | null;
  reply: string | null;
}

/** Every exchange of this test process, in order. Tests in one file run one after another. */
const traffic: Exchange[] = [];

/**
 * Shorter values are not swept: they could match fixed words of the log (a presented token such as "wrong").
 * Message texts are swept from 5 characters ("hello").
 */
const SWEEP_MIN = { text: 5, credential: 8 };

/** Remembers every service token the test hands to the part through the token RPC. */
function recordTokens(host: Host): string[] {
  const tokens: string[] = [];
  const rpc = host.rpc;
  host.rpc = (name, input) => {
    const token = (input as { token?: unknown } | null)?.token;
    if (typeof token === "string") tokens.push(token);
    return rpc(name, input);
  };
  return tokens;
}

/**
 * What must never leave the process: the secret, the badge of every agent the host knows or a request named,
 * every badge and bearer token a request presented, every service token set, and the text of every message sent.
 */
export function secretsOf(host: Host, tokens: string[], exchanges: Exchange[]): Array<{ kind: string; value: string }> {
  const found: Array<{ kind: string; value: string }> = [];
  const credential = (kind: string, value: string | undefined) => {
    if (value !== undefined && value.trim().length >= SWEEP_MIN.credential) found.push({ kind, value });
  };
  for (const token of [TOKEN, ...tokens]) credential("service token", token);
  const agentIds = new Set(host.agents.keys());
  for (const { headers, body } of exchanges) {
    if (headers["x-switchboard-agent"] !== undefined) agentIds.add(headers["x-switchboard-agent"]);
    credential("presented badge", headers["x-switchboard-badge"]);
    const authorization = headers.authorization;
    credential("presented token", /^\S+ +(.*)$/.exec(authorization ?? "")?.[1] ?? authorization);
    for (const [kind, text] of textsOf(body)) {
      if (text.trim().length >= SWEEP_MIN.text) found.push({ kind, value: text });
    }
  }
  // Without a private folder there is no secret and no badge.
  if (existsSync(join(dataDir(host), "secret"))) {
    credential("secret", stored(host).secret);
    for (const id of agentIds) credential(`badge of ${id}`, badgeOf(host, id));
  }
  return found;
}

/** The message text and the schedule prompt of a JSON request body, where present. */
function textsOf(body: string | undefined): Array<[string, string]> {
  let fields: { text?: unknown; prompt?: unknown } | null;
  try {
    fields = JSON.parse(body ?? "") as { text?: unknown; prompt?: unknown } | null;
  } catch {
    return [];
  }
  const found: Array<[string, string]> = [];
  if (typeof fields?.text === "string") found.push(["message text", fields.text]);
  if (typeof fields?.prompt === "string") found.push(["schedule prompt", fields.prompt]);
  return found;
}

/** The end-of-test sweep over the log lines and response bodies. */
function sweep(host: Host, tokens: string[], exchanges: Exchange[]): void {
  const replies = exchanges.map((e) => e.reply ?? "");
  const text = [...host.logs, ...replies].join("\n");
  for (const { kind, value } of secretsOf(host, tokens, exchanges)) {
    assert.ok(!text.includes(value), `a ${kind} reached the log or a response body`);
  }
  // Paseo never got a send other than through its queue for non-agent senders.
  assert.deepEqual(host.violations, [], "a send could interrupt a turn, clear a permission or unarchive");
  // Every 404 of every test in this process has the same body, whatever its reason.
  for (const { status, reply } of exchanges) {
    if (status !== 404 || reply === null) continue;
    notFoundBody ??= reply;
    assert.equal(reply, notFoundBody, "two 404 answers differ");
  }
}

/** The body of the first 404 this process saw. */
let notFoundBody: string | null = null;

export interface Reply {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

/** One real HTTP request to 127.0.0.1:port. Rejects when the connection fails. */
export function send(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  const exchange: Exchange = { headers: { ...options.headers }, body: options.body, status: null, reply: null };
  traffic.push(exchange);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "POST",
        path: options.path ?? "/message",
        headers: options.headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          exchange.status = res.statusCode ?? 0;
          exchange.reply = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, body: exchange.reply, headers: res.headers });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

/** Whether something accepts connections on 127.0.0.1:port. */
export async function listening(port: number): Promise<boolean> {
  try {
    await send(port, { method: "GET", path: "/" });
    return true;
  } catch {
    return false;
  }
}

/** The secret as stored in the private folder. */
export function stored(host: Host): { secret: string } {
  return { secret: readFileSync(join(dataDir(host), "secret"), "utf8") };
}

/** Switchboard's badge: HMAC-SHA256 with the secret over `["badge", <agent ID>]` (JSON), hex. */
export function badgeOf(host: Host, agentId: string): string {
  const { secret } = stored(host);
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update(JSON.stringify(["badge", agentId]))
    .digest("hex");
}

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** An `agent.open.before` request as Paseo sends it. */
export function openRequest(agentId: string, over: Record<string, unknown> = {}): Record<string, any> {
  return {
    agentId,
    workspaceId: `ws-${agentId}`,
    provider: "claude",
    cwd: "/projects/alpha",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    env: { PATH: "/usr/bin" },
    mcpServers: [],
    capabilities: CAPABILITIES,
    ...over,
  };
}

/** Adds an agent in a workspace of the given project. */
export function addAgent(
  host: Host,
  id: string,
  project: { id: string; name: string } | null = { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" },
  over: Partial<FakeAgent> = {},
): FakeAgent {
  let workspaceId: string | undefined;
  if (project) {
    workspaceId = `ws-${id}`;
    host.workspaces.set(workspaceId, {
      id: workspaceId,
      projectId: project.id,
      projectName: project.name,
      cwd: `/projects/${project.name}`,
      archivedAt: null,
    });
  }
  const agent: FakeAgent = {
    id,
    workspaceId,
    cwd: "/projects/alpha",
    provider: "claude",
    title: null,
    labels: {},
    metadata: {},
    archivedAt: null,
    pendingPermissions: [],
    background: false,
    timeline: [],
    ...over,
  };
  host.agents.set(id, agent);
  return agent;
}

/** Runs `change` once Paseo created an agent, before the create call answers. */
export function duringCreate(host: Host, change: () => void): void {
  const create = host.paseo.agents.create;
  host.paseo.agents.create = async (options: Parameters<typeof create>[0]) => {
    const made = await create(options);
    change();
    return made;
  };
}

/** Fails when any log line or the given bodies contain one of the secrets. */
export function assertNoSecrets(host: Host, secrets: string[], bodies: string[] = []): void {
  const text = [...host.logs, ...bodies].join("\n");
  for (const secret of secrets) {
    if (secret.length > 0) assert.ok(!text.includes(secret), "a secret reached the log or a response body");
  }
}
