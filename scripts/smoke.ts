/**
 * Offline smoke test: compiles the package with Paseo's own compiler, loads the server bundle with Paseo's own
 * loader (`evaluateBundle`, scripts/paseo-compiler.mjs), starts it with a stand-in for Paseo's host and runs it
 * against the fake Infisical (test/mock-infisical.ts): a read, a write, an expected failure and a clean stop.
 * Every line printed while the plugin runs and every RPC answer is checked for the fake's secrets (the client
 * secret, every access and session token it handed out); a hit fails the step and the secret is never printed.
 * No network beyond 127.0.0.1.
 *
 *   npm run smoke
 *
 * The live test against a real Infisical: scripts/smoke-live.ts (`npm run smoke:live`).
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { bundleLoader, compilePackage } from "./paseo-compiler.mjs";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "../test/mock-infisical";
import { defaultDataDir } from "../server/data-dir";
import { agreeToBuilds, nodeFolder, podmanFolder } from "../test/box-fixtures";

type Handler = (payload: any, context: any) => Promise<any>;

const STEP_MS = 15_000;
const out = process.stdout.write.bind(process.stdout);
const say = (line: string) => void out(line + "\n");

/** The step running now, named in every failure. */
let step = "compile";
const failures: string[] = [];
const fail = (what: string, during = step) => failures.push(`${during}: ${what}`);

/** A failure that may come after the report: counted, shown at once and made the exit code. */
function failLoose(what: string): void {
  fail(what);
  say(`FAIL ${step}: ${what}`);
  process.exitCode = 1;
}
process.on("unhandledRejection", (reason) => failLoose(`unhandled rejection (${errorName(reason)})`));
process.on("uncaughtException", (error) => failLoose(`uncaught exception (${errorName(error)})`));

/** Only the error's kind is shown, never its message: a message could hold a secret. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

// The plugin talks only to the fake Infisical on 127.0.0.1.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") {
    fail(`a request left 127.0.0.1 (host ${url.hostname})`);
    return Promise.reject(new Error("the smoke test allows no network beyond 127.0.0.1"));
  }
  return realFetch(input, init);
};

/** Everything printed while the plugin runs, by step, until it is checked for secrets. */
const printed: Array<{ step: string; text: string }> = [];
function capture(stream: NodeJS.WriteStream): void {
  stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    printed.push({ step, text: typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8") });
    const done = rest.find((r) => typeof r === "function") as (() => void) | undefined;
    done?.();
    return true;
  }) as typeof stream.write;
}

const mock = new MockInfisical();
const wrongSecret = "9876543210abcdef".repeat(4);

/** Every access token the fake handed out, also those it has forgotten since. */
const accessTokens = new Set<string>();

/** The fake's secrets now known, by kind; never printed. */
function secrets(): Array<[string, string]> {
  for (const t of mock.accessTokens) accessTokens.add(t);
  return [
    ["the client secret", CLIENT_SECRET],
    ["a wrong client secret", wrongSecret],
    ...[...accessTokens].map((t): [string, string] => ["an access token", t]),
    ...mock.sessions.map((s): [string, string] => ["a session token", s.token]),
  ];
}

/** Fails the step for each kind of secret in `text`; returns whether there was one. */
function scan(where: string, text: string, during = step): boolean {
  const found = new Set(
    secrets()
      .filter(([, value]) => text.includes(value))
      .map(([kind]) => kind),
  );
  for (const kind of found) fail(`${where} holds ${kind}`, during);
  return found.size > 0;
}

/** Checks the printed lines of the steps so far and shows those without a secret. */
function flushPrinted(): void {
  for (const { step: from, text } of printed.splice(0)) {
    const leak = scan("a printed line", text, from);
    for (const line of text.split("\n").filter(Boolean))
      say(leak ? "    | [line withheld: it holds a secret]" : `    | ${line}`);
  }
}

/**
 * What the stand-in's Paseo answers for its providers and its daemon config: Paseo's agent tools off for every provider,
 * as the setup checklist wants them behind the box; a run may change them.
 */
const paseoAnswers: { providers: unknown[]; config: Record<string, unknown> } = {
  providers: [],
  config: { tools: { enabled: false } },
};

/** A stand-in for Paseo's host: settings documents parsed with the plugin's own schemas, hooks, RPCs. */
function createHost(documents: Record<string, Record<string, unknown>>) {
  const hooks = new Map<string, Handler[]>();
  const rpcs = new Map<string, Handler>();
  const settings = new Map<string, { schema: any; listeners: Set<(s: unknown) => void>; revision: number }>();
  const state = (id: string) => {
    const s = settings.get(id)!;
    const parsed = s.schema.safeParse(documents[id] ?? {});
    return parsed.success
      ? { status: "ready", values: parsed.data, revision: String(s.revision) }
      : { status: "invalid", error: "invalid settings", revision: String(s.revision) };
  };
  const workspaces: Record<
    string,
    { id: string; projectId: string; projectDisplayName: string; metadata: Record<string, unknown> }
  > = {
    "ws-a": { id: "ws-a", projectId: "prj-a", projectDisplayName: "Alpha", metadata: {} },
  };
  const missing = (call: string) => async () => {
    throw new Error(`the smoke host has no ${call}`);
  };
  const paseo = {
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => workspaces[id] ?? null,
        setMetadata: async (patch: Record<string, unknown>) => {
          const ws = workspaces[id];
          if (ws) ws.metadata = { ...ws.metadata, ...patch };
        },
        archive: missing("workspace archive"),
      }),
    },
    projects: {
      list: async () => ({
        requestId: "r",
        projects: [{ projectId: "prj-a", projectDisplayName: "Alpha", projectRootPath: "/projects/a" }],
      }),
    },
    providers: { snapshot: async () => ({ requestId: "r", entries: paseoAnswers.providers }) },
    config: { get: async () => ({ requestId: "r", config: paseoAnswers.config }) },
    agents: {
      list: async () => ({
        requestId: "r",
        entries: [],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      }),
      create: missing("agent create"),
      ref: (id: string) => ({
        id,
        timeline: {
          refetch: async () => ({
            requestId: "r",
            agentId: id,
            entries: [],
            hasOlder: false,
            hasNewer: false,
            error: null,
          }),
        },
        refresh: async () => ({ agent: { id, model: null }, project: null }),
        setMetadata: async () => undefined,
        reload: missing("agent reload"),
        send: missing("agent send"),
        archive: missing("agent archive"),
      }),
    },
  };
  const server = {
    paseo,
    registerSettings: (definition: { id: string; schema: unknown }) => {
      settings.set(definition.id, { schema: definition.schema, listeners: new Set(), revision: 1 });
      return {
        read: async () => state(definition.id),
        subscribe: (listener: (s: unknown) => void) => {
          settings.get(definition.id)!.listeners.add(listener);
          return () => settings.get(definition.id)!.listeners.delete(listener);
        },
      };
    },
    notifications: { send: async () => ({ status: "sent", notificationId: "1" }) },
    registerUsageSource: () => undefined,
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
    server,
    hookCount: () => [...hooks.values()].reduce((n, list) => n + list.length, 0),
    /** Changes a settings document and tells its subscribers, as Paseo does on a save. */
    save(id: string, patch: Record<string, unknown>) {
      documents[id] = { ...documents[id], ...patch };
      const s = settings.get(id)!;
      s.revision++;
      for (const listener of s.listeners) listener(state(id));
    },
    async runHook(name: string, payload: any): Promise<any> {
      let result: any;
      for (const handler of hooks.get(name) ?? []) {
        const answer = await handler(payload, { paseo, signal: new AbortController().signal });
        if (answer !== undefined) {
          payload = { ...payload, request: answer };
          result = answer;
        }
      }
      return result;
    },
    /** Calls an RPC as Paseo does and checks its answer for secrets. */
    async rpc(name: string, input: unknown): Promise<any> {
      const handler = rpcs.get(name);
      if (!handler) throw new Error(`the plugin has no RPC ${name}`);
      const answer = await handler(input, { paseo });
      scan(`the answer of ${name}`, JSON.stringify(answer) ?? "");
      return answer;
    },
  };
}

/** How long a step waits for something to become true; below `STEP_MS`, so the wait names what it waited for. */
const UNTIL_MS = 10_000;

async function until(holds: () => Promise<boolean>, what: string): Promise<void> {
  const started = Date.now();
  while (!(await holds())) {
    if (Date.now() - started > UNTIL_MS) throw new Error(`waited ${UNTIL_MS} ms, still not true: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** `promise`, or a rejection naming `what` once `STEP_MS` has passed. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not end within ${STEP_MS} ms`)), STEP_MS);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The message of `error` as a failure, withheld when it holds a secret. */
function failWith(error: unknown): void {
  const message = error instanceof Error && error.message ? error.message : "failed";
  if (!scan("an error the step threw", message)) fail(message);
}

function check(holds: boolean, what: string): void {
  if (!holds) throw new Error(what);
}

/** Runs a named step; a throw fails it with its message, withheld when it holds a secret. */
async function run(name: string, body: () => Promise<void>): Promise<void> {
  step = name;
  const before = failures.length;
  try {
    await within(body(), "the step");
  } catch (error) {
    failWith(error);
  }
  flushPrinted();
  say(failures.length === before ? `ok   ${name}` : `FAIL ${name}`);
}

const started = Date.now();
let dir: string | null = null;
let cleanup: (() => unknown) | null = null;
let host: ReturnType<typeof createHost> | null = null;
try {
  const compiled = await compilePackage();
  if (compiled.problem) throw new Error(compiled.problem);
  step = "load Paseo's loader";
  const evaluateBundle = await bundleLoader();
  step = "prepare the fake Infisical";
  dir = await mkdtemp(join(tmpdir(), "av-smoke-"));
  const folder = dir;
  await writeFile(join(folder, "client-id"), CLIENT_ID + "\n", { mode: 0o600 });
  await writeFile(join(folder, "client-secret"), CLIENT_SECRET + "\n", { mode: 0o600 });
  await writeFile(join(folder, "wrong-secret"), wrongSecret + "\n", { mode: 0o600 });
  await mock.start();
  mock.services = [
    { name: "smoke-a", hostPattern: "a.example.com", bundles: ["smoke"] },
    { name: "smoke-b", hostPattern: "b.example.com", bundles: ["smoke"] },
  ];
  // The plugin's data folder and the daemon's environment it reads, kept away from this machine's Paseo.
  process.env.PASEO_HOME = join(folder, "paseo-home");
  agreeToBuilds(defaultDataDir());
  // Built-in mode, the one mode there is, on the stand-in for Podman (test/fixtures/podman.mjs): each agent starts in
  // its project's box, made on its first start. Its runtime folder and home are the smoke's own, never this machine's.
  process.env.PATH = `${podmanFolder()}:${nodeFolder()}`;
  process.env.XDG_RUNTIME_DIR = await mkdtemp(join(folder, "run-"));
  process.env.HOME = await mkdtemp(join(folder, "home-"));
  capture(process.stdout);
  capture(process.stderr);

  await run("load the bundle", async () => {
    const setup = evaluateBundle(compiled.serverBundle);
    check(typeof setup === "function", "the bundle's default export is not a function");
    host = createHost({
      vault: {
        infisicalUrl: mock.url,
        projectId: PROJECT_ID,
        clientIdFile: join(folder, "client-id"),
        clientSecretFile: join(folder, "client-secret"),
        proxyUrl: "http://agent-vault.example.com:17323",
        caFile: join(folder, "ca.pem"),
        defaultServices: ["smoke-a", "smoke-b"],
      },
    });
    const stop = (setup as (server: PluginServerContext) => unknown)(host.server);
    check(typeof stop === "function", "the plugin gave Paseo no cleanup");
    cleanup = stop as () => unknown;
  });

  await run("read: log in and list the services", async () => {
    check(host !== null, "the plugin did not start");
    await until(
      async () => (await host!.rpc("agentbox.catalog", { refresh: true })).services.length > 0,
      "the catalog lists services",
    );
    const answer = await host!.rpc("agentbox.catalog", { refresh: false });
    const names = answer.services
      .map((s: { name: string }) => s.name)
      .sort()
      .join(",");
    check(names === "smoke-a,smoke-b", `the catalog lists ${names}, not smoke-a,smoke-b`);
    check(answer.error === null, "the catalog carries an error");
    check(mock.loginCount > 0, "the plugin never logged in");
  });

  await run("write: open a session for an agent", async () => {
    check(host !== null, "the plugin did not start");
    const request = {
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
    };
    const answer = await host!.runHook("agent.open.before", { request });
    const active = mock.activeSessions();
    check(active.length === 1, `Infisical holds ${active.length} active sessions, not 1`);
    const proxy = String(answer?.env?.AGENT_VAULT_PROXY ?? "");
    check(
      proxy.includes(`x-agent-vault:${active[0]!.token}@agent-vault.example.com:17323`),
      "the agent's AGENT_VAULT_PROXY does not carry the session",
    );
    check([...active[0]!.services].sort().join(",") === "smoke-a,smoke-b", "the session does not hold both services");
    const status = await host!.rpc("agentbox.status", { projectId: "prj-a" });
    check(status !== null && typeof status === "object", "the status RPC gave no answer");
  });

  await run(
    "the setup checklist reads Paseo's agent tools with the bundle's copy of Paseo's config reader",
    async () => {
      check(host !== null, "the plugin did not start");
      // A provider on behind the wrap, the global switch on: only codex's own `paseoTools.enabled` false, read by
      // shared/paseo-config.mjs in the bundle, turns the line green.
      const before = { ...paseoAnswers };
      paseoAnswers.providers = [{ provider: "codex", enabled: true, launchWrap: true, status: "ready" }];
      const light = async (config: Record<string, unknown>) => {
        paseoAnswers.config = config;
        const answer = (await host!.rpc("agentbox.setup", {})) as { lines: Array<{ check: string; light: string }> };
        return answer.lines.find((line) => line.check === "agentTools")?.light;
      };
      try {
        const off = await light({ tools: { enabled: true }, providers: { codex: { paseoTools: { enabled: false } } } });
        check(off === "green", `with codex's agent tools off the line is ${off}, not green`);
        const on = await light({ tools: { enabled: true }, providers: { codex: { paseoTools: { enabled: true } } } });
        check(on === "red", `with codex's agent tools on the line is ${on}, not red`);
      } finally {
        Object.assign(paseoAnswers, before);
      }
    },
  );

  await run("expected failure: Infisical answers an error", async () => {
    check(host !== null, "the plugin did not start");
    mock.failAll = 500;
    try {
      const answer = await host!.rpc("agentbox.catalog", { refresh: true });
      check(typeof answer.error === "string" && answer.error.length > 0, "the catalog answer carries no error");
    } finally {
      mock.failAll = null;
    }
  });

  await run("expected failure: a wrong client secret", async () => {
    check(host !== null, "the plugin did not start");
    host!.save("vault", { clientSecretFile: join(folder, "wrong-secret") });
    await until(async () => mock.activeSessions().length === 0, "the plugin revoked the session of the old secret");
    const answer = await host!.rpc("agentbox.catalog", { refresh: true });
    check(typeof answer.error === "string" && answer.error.length > 0, "the catalog answer carries no error");
    check(mock.loginAttempts > mock.loginCount, "Infisical never saw the wrong secret");
  });

  await run("clean stop", async () => {
    check(cleanup !== null && host !== null, "the plugin did not start");
    host!.save("vault", { clientSecretFile: join(folder, "client-secret") });
    await until(
      async () => (await host!.rpc("agentbox.catalog", { refresh: true })).error === null,
      "the catalog reads again with the right secret",
    );
    const request = {
      agentId: "agent-2",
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
    };
    await host!.runHook("agent.open.before", { request });
    check(mock.activeSessions().length === 1, "no session open before the stop");
    const stop = cleanup!;
    cleanup = null;
    await within(Promise.resolve(stop()), "the stop");
    check(mock.activeSessions().length === 0, "a session is still active after the stop");
    check(host!.hookCount() === 0, `${host!.hookCount()} hook handlers are still registered after the stop`);
  });
} catch (error) {
  failWith(error);
} finally {
  step = "end";
  try {
    if (cleanup) await within(Promise.resolve((cleanup as () => unknown)()), "the stop after a failed step");
    if (mock.url) await within(mock.stop(), "the fake Infisical's stop");
  } catch (error) {
    failWith(error);
  }
  // The last check of everything printed, with every token the fake handed out.
  flushPrinted();
  if (dir) await rm(dir, { recursive: true, force: true });
}

say(`${failures.length === 0 ? "passed" : "failed"} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
for (const failure of failures) say(`  ${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
