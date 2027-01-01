import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { getEventListeners } from "node:events";
import { probe } from "../server/claude-probe";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { SETTINGS_RETRY_MS } from "../server/apply-retries";
import { createPlugin } from "../server/plugin";
import { DataFolder } from "../server/data-dir";
import { GO_ON_CALL_MS, OPEN_ACCOUNT_MS } from "../server/claude-accounts";
import { WAITING_AGAIN_MS } from "../server/claude-store";
import { OWN_CLIENT_AFTER_MS, RpcError } from "../server/stop";
import { forgetRefusedLogins } from "../server/infisical";
import { claudeStatusSchema, type SwitchEvent } from "../shared/claude-rpc";
import { UNTRUSTED_KEY } from "../shared/settings";
import { claudeSettingsDefinition, type ClaudeSettings } from "../shared/claude-settings";
import { MockInfisical } from "./mock-infisical";
import { createHarness, openRequest, settle, until, waitAsLongAgain, boundChecked, builtInEnv } from "./harness";
import { agreeToBuilds } from "./box-fixtures";
import { workspace } from "./fake-host";
import { manualClock } from "./manual-clock";
import { nodesIn, parseSource } from "./source-code";
import { tempDir } from "./temp-dir";
import { LOCAL_HOST } from "./local-host";
import { accountRows } from "../client/claude-view";

/*
 * Claude accounts through the plugin: the open hook's variable, the usage checks against a
 * stand-in for the gateway (a local HTTP server, reached with the plugin's real request), the
 * usage cards, and automatic switching after a failed turn. Invariants C1 to C6. Its chats are reloaded by Paseo for another
 * account (`start`); how one changes over without a reload: test/agent-starts.test.ts, with Paseo's own Claude client.
 */

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SECOND = 1_000;

/** The plugin's data folder: too long a path for a socket, so no start of a process can ask, and Paseo reloads a chat. */
const DATA = "d".repeat(100);

interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

interface Seen {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/**
 * The stand-in gateway: `answers[account]` decides each account's answer, `modelAnswers["account
 * model"]` its answer to a request for that model; every request is kept.
 */
class Gateway {
  server!: Server;
  url = "";
  seen: Seen[] = [];
  answers: Record<string, Answer> = {};
  modelAnswers: Record<string, Answer> = {};
  /** Holds every answer this long, to let something happen while a check runs. */
  delayMs = 0;

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        this.seen.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
        const account = /^\/account\/([^/]+)\/v1\/messages$/.exec(req.url ?? "")?.[1];
        let model = "";
        try {
          model = String(JSON.parse(body).model ?? "");
        } catch {
          // Not JSON: answered as any other request.
        }
        const answer = (account && (this.modelAnswers[`${account} ${model}`] ?? this.answers[account])) || {
          status: 404,
          body: "claude-gateway: unknown Claude account",
        };
        setTimeout(() => {
          res.writeHead(answer.status, answer.headers ?? {});
          res.end(answer.body ?? "");
        }, this.delayMs);
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://${LOCAL_HOST}:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** An answer of Claude's API with the usage headers: shares (1 = all) of the two limits, reset from `now` on. */
function usage(fiveHour: number, week: number, status = 200, now = Date.now()): Answer {
  return {
    status,
    headers: {
      "request-id": "req_0123456789",
      "anthropic-ratelimit-unified-5h-utilization": String(fiveHour),
      "anthropic-ratelimit-unified-5h-reset": String(Math.round((now + 2 * HOUR) / 1000)),
      "anthropic-ratelimit-unified-7d-utilization": String(week),
      "anthropic-ratelimit-unified-7d-reset": String(Math.round((now + 72 * HOUR) / 1000)),
      "anthropic-ratelimit-unified-status": status === 429 ? "rejected" : "allowed",
      "content-type": "application/json",
    },
    body: '{"content":[{"type":"text","text":"SECRET-ANSWER-TEXT"}]}',
  };
}

let gateway: Gateway;
let mock: MockInfisical;

before(async () => {
  gateway = await new Gateway().start();
  mock = await new MockInfisical().start();
});
after(async () => {
  await gateway.stop();
  await mock.stop();
});
beforeEach(() => {
  forgetRefusedLogins();
  gateway.seen = [];
  gateway.delayMs = 0;
  gateway.modelAnswers = {};
  gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
  mock.services = [{ name: "test-a", hostPattern: "httpbin.org", bundles: ["bundle-a"] }];
  mock.sessions = [];
  mock.calls = [];
  mock.delays = {};
  mock.failAll = null;
});

/**
 * A plugin with accounts a and b, a active, on a manual clock (`clock`) that moves only when the test advances it:
 * the timed rounds of checks, the checks after a reset and every bound of the accounts run only then. Without
 * `vault`, the Infisical connection is left unset, so launches get no session and only the account.
 */
interface StartOptions {
  vault?: boolean;
  /** Another plugin run's data folder: a restart on the same data. */
  dataDir?: string;
  /** Where the plugin's wall clock starts, in epoch ms: now by default. */
  wall?: number;
  /** Called after each await of a decision about an agent (`ClaudeDeps.awaited`). */
  awaited?: (step: string) => void | Promise<void>;
  /** The plugin to start: the one in server/plugin.ts by default. */
  plugin?: typeof createPlugin;
}

function start(claude: Partial<ClaudeSettings> = {}, options: StartOptions = {}) {
  const h = createHarness(
    options.vault ? { infisicalUrl: mock.url, defaultServices: ["test-a"] } : { infisicalUrl: mock.url, projectId: "" },
    {
      gatewayUrl: `${gateway.url}/account/{account}`,
      probe: false,
      accounts: [
        { name: "a", label: "Personal", tokenCreated: "", autoSelect: true },
        { name: "b", label: "Second", tokenCreated: "", autoSelect: true },
      ],
      activeAccount: "a",
      ...claude,
    },
  );
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.workspaces.set("ws-b", workspace("ws-b", "prj-b", "Beta"));
  h.workspaces.set("ws-u", workspace("ws-u", "prj-a", "Alpha", { metadata: { [UNTRUSTED_KEY]: true } }));
  // Counts the plugin's reads of the Claude accounts settings, so a test knows when a change was read.
  let settingsReads = 0;
  const register = h.server.registerSettings.bind(h.server);
  h.server.registerSettings = ((definition: { id: string }) => {
    const handle = register(definition as Parameters<typeof register>[0]);
    if (definition.id !== claudeSettingsDefinition.id) return handle;
    return {
      ...handle,
      read: () => {
        settingsReads++;
        return handle.read();
      },
    };
  }) as typeof h.server.registerSettings;
  const logs: string[] = [];
  const clock = manualClock({ wall: options.wall ?? Date.now() });
  const dataDir = options.dataDir ?? join(h.dir, DATA);
  agreeToBuilds(dataDir);
  const stop = (options.plugin ?? createPlugin)(h.server, {
    time: clock.clock,
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir,
    ...(options.awaited ? { claudeAwaited: options.awaited } : {}),
  });
  return { h, stop, logs, clock, dataDir, settingsReads: () => settingsReads };
}

/** Changes the Claude accounts settings, as another app does, and waits until the plugin has read them. */
async function changeSettings(run: ReturnType<typeof start>, patch: Partial<ClaudeSettings>): Promise<void> {
  const reads = run.settingsReads();
  run.h.setClaudeSettings(patch);
  await until(() => run.settingsReads() > reads, "the plugin reads the changed settings");
}

/** A Claude agent's open; in the folder of its workspace's project, as every start in built-in mode must be. */
const claudeOpen = (over: Record<string, unknown> = {}) =>
  openRequest({ provider: "claude", ...(over.workspaceId === "ws-b" ? { cwd: "/projects/prj-b" } : {}), ...over });

/** The Claude account an open hook's answer sets: every open there is wrapped, so the answer is never empty. */
const accountOf = (answer: { env?: Record<string, string> } | undefined) => answer?.env?.CLAUDE_GATEWAY_ACCOUNT;

const hookAgent = (agentId = "agent-1") => ({
  id: agentId,
  workspaceId: "ws-a",
  parentAgentId: null,
  provider: "claude",
  cwd: "/p",
  title: null,
  background: false,
  metadata: {},
});

/** Every account at its limit and agent-1, on a, stopped there: it waits with switching on. */
async function leaveWaiting(h: ReturnType<typeof start>["h"], agentIds = ["agent-1"]) {
  await h.rpc("agentbox.claude.check", {});
  for (const agentId of agentIds) await h.runHook("agent.open.before", { request: claudeOpen({ agentId }) });
  gateway.answers.a = usage(1, 0.7, 429);
  gateway.answers.b = usage(1, 0.9, 429);
  await h.rpc("agentbox.claude.check", { account: "b" });
  for (const agentId of agentIds) await h.runHook("agent.turn.after", failedTurn(agentId));
}

/**
 * Waits until the move a failed turn decided is recorded: the reopening, and what is recorded and told of it,
 * run after the hook has answered.
 */
async function moveRecorded(h: ReturnType<typeof start>["h"], count = 1) {
  await until(
    async () => (await h.rpc("agentbox.claude.status", {})).switches.length === count,
    "the move is recorded",
  );
}

function failedTurn(agentId = "agent-1") {
  return {
    agent: {
      id: agentId,
      workspaceId: "ws-a",
      parentAgentId: null,
      provider: "claude",
      cwd: "/p",
      title: null,
      background: false,
      metadata: {},
    },
    turnId: "turn-1",
    outcome: { kind: "failed", error: { message: "Claude AI usage limit reached" } },
  };
}

/** An account as the settings hold one with nothing chosen but its name. */
const account = (name: string) => ({ name, label: "", tokenCreated: "", autoSelect: true });

test("C1: a check goes only to the gateway address, as Claude Code asks, with a placeholder token, and keeps no text", async () => {
  const { h, stop } = start();
  const status = await h.rpc("agentbox.claude.check", { account: "a" });
  assert.equal(gateway.seen.length, 1);
  const seen = gateway.seen[0]!;
  assert.equal(seen.method, "POST");
  assert.equal(seen.path, "/account/a/v1/messages");
  assert.equal(seen.headers.authorization, "Bearer placeholder");
  assert.equal(seen.headers["anthropic-version"], "2023-06-01");
  assert.equal(seen.headers["anthropic-beta"], "oauth-2025-04-20");
  const body = JSON.parse(seen.body);
  assert.equal(body.max_tokens, 1);
  assert.equal(body.model, "claude-haiku-5-5");
  const reading = status.histories.a.at(-1);
  assert.equal(reading.kind, "ok");
  assert.equal(reading.fiveHour.used, 0.42);
  await stop();
  const record = readFileSync(join(h.dir, DATA, "claude-accounts.json"), "utf8");
  assert.doesNotMatch(record, /SECRET-ANSWER-TEXT|req_0123456789|placeholder/);
});

test("checks leave no listener on the plugin's stop signal", async () => {
  const stopping = new AbortController();
  for (let i = 0; i < 15; i++) await probe(`${gateway.url}/account/a/v1/messages`, stopping.signal);
  assert.equal(getEventListeners(stopping.signal, "abort").length, 0);
});

test("C1: a check counts only for the gateway address it ran for: with another one set meanwhile, that one is checked and the old answer is dropped", async () => {
  const asked: string[] = [];
  let answerOld!: () => void;
  const old = new Promise<void>((resolve) => (answerOld = resolve));
  const run = start(
    { gatewayUrl: "https://old.example.com/{account}" },
    {
      plugin: (host, deps) =>
        createPlugin(host, {
          ...deps,
          claudeProbe: async (url) => {
            asked.push(url);
            if (!url.startsWith("https://old.")) return { status: 200, headers: {} };
            await old;
            return { status: 404, headers: {} };
          },
        }),
    },
  );
  const check = () => run.h.rpc("agentbox.claude.check", { account: "a" });
  try {
    const first = check();
    await until(() => asked.length === 1, "the old gateway is asked");
    run.h.setClaudeSettings({
      gatewayUrl: "https://new.example.com/{account}",
      accounts: [{ name: "a", label: "Personal", tokenCreated: "", autoSelect: true }],
    });
    const listed = async () => Object.keys((await run.h.rpc("agentbox.claude.status", {})).histories);
    await until(async () => (await listed()).length === 1, "the change is applied");
    const second = check();
    await until(() => asked.length === 2, "the new gateway is asked");
    answerOld();
    for (const { histories } of [await second, await first]) {
      assert.ok(histories.a.length > 0, "each check has an answer of the new gateway");
      assert.ok(
        histories.a.every((reading: { status?: number }) => reading.status !== 404),
        "the old gateway's is dropped",
      );
    }
    assert.equal(asked.filter((url) => url.startsWith("https://old.")).length, 1);
  } finally {
    answerOld();
    await run.stop();
  }
});

test("C1: a dropped answer has the other address checked only when nobody did meanwhile", async () => {
  const asked: string[] = [];
  let answerOld!: () => void;
  const old = new Promise<void>((resolve) => (answerOld = resolve));
  const run = start(
    { gatewayUrl: "https://old.example.com/{account}" },
    {
      plugin: (host, deps) =>
        createPlugin(host, {
          ...deps,
          claudeProbe: async (url) => {
            const before = asked.filter((one) => one === url).length;
            asked.push(url);
            if (url.startsWith("https://old.")) await old;
            // Asked once more, it would show an error where the check found the account in order.
            return { status: before === 0 ? 200 : 503, headers: {} };
          },
        }),
    },
  );
  const check = () => run.h.rpc("agentbox.claude.check", { account: "a" });
  try {
    const first = check();
    await until(() => asked.length === 1, "the old gateway is asked");
    await changeSettings(run, { accounts: [account("b")], activeAccount: "b" });
    await changeSettings(run, {
      gatewayUrl: "https://new.example.com/{account}",
      accounts: [account("a"), account("b")],
    });
    await until(async () => (await check()).histories.a?.length === 1, "the new gateway answered");
    answerOld();
    const { histories } = await first;
    assert.deepEqual(asked, ["https://old.example.com/a/v1/messages", "https://new.example.com/a/v1/messages"]);
    assert.deepEqual(
      histories.a.map(({ kind }: { kind: string }) => kind),
      ["ok"],
    );
  } finally {
    answerOld();
    await run.stop();
  }
});

test("C1: once the gateway address changes no check of the one before counts, general or with a model, also after a restart; the new one is asked at once while the timed checks are on", async () => {
  const asked: string[] = [];
  const probed: typeof createPlugin = (host, deps) =>
    createPlugin(host, {
      ...deps,
      claudeProbe: async (url) => {
        asked.push(new URL(url).host);
        return { status: 200, headers: {} };
      },
    });
  const at = (host: string) => ({ gatewayUrl: `https://${host}.example.com/{account}` });
  const files = (dataDir: string) =>
    ["claude-accounts.json", "claude-model-checks.json"].map((name) => {
      const { readings } = JSON.parse(readFileSync(join(dataDir, name), "utf8")) as { readings: object };
      return Object.keys(readings);
    });
  const checked = async (run: ReturnType<typeof start>) =>
    Object.values((await run.h.rpc("agentbox.claude.status", {})).histories).flat().length;

  const first = start(at("old"), { plugin: probed });
  await first.h.rpc("agentbox.claude.check", {});
  assert.equal(await checked(first), 2);
  // The checks with a model, as an agent's open leaves them.
  await first.stop();
  const reading = JSON.parse(readFileSync(join(first.dataDir, "claude-accounts.json"), "utf8")).readings.a;
  writeFileSync(
    join(first.dataDir, "claude-model-checks.json"),
    JSON.stringify({ version: 1, readings: { a: { "claude-fable-5-1": reading } } }),
  );

  // The same address after a restart: they still count. No address, then another one: they don't.
  const second = start(at("old"), { plugin: probed, dataDir: first.dataDir });
  await until(async () => (await checked(second)) === 2, "the checks of the same address count");
  await changeSettings(second, { gatewayUrl: "" });
  assert.equal(await checked(second), 2);
  await changeSettings(second, at("new"));
  await until(async () => (await checked(second)) === 0, "none counts at another address");
  await second.stop();
  assert.deepEqual(files(first.dataDir), [[], []]);

  // Changed while the plugin did not run.
  const third = start(at("new"), { plugin: probed, dataDir: first.dataDir });
  await third.h.rpc("agentbox.claude.check", {});
  await third.stop();
  const fourth = start(at("newer"), { plugin: probed, dataDir: first.dataDir });
  await until(() => fourth.settingsReads() > 0, "the settings are read");
  await until(async () => (await checked(fourth)) === 0, "none counts at another address");
  asked.length = 0;
  await changeSettings(fourth, { ...at("newest"), probe: true });
  await until(() => asked.length === 2, "each account is checked");
  assert.deepEqual(asked, ["newest.example.com", "newest.example.com"]);
  await fourth.stop();
});

test("C1: a gateway address set while the check after a failed turn runs does not leave the agent at its limit", async () => {
  let hold = false;
  const held: Array<() => void> = [];
  const run = start(
    { autoSwitch: true },
    {
      plugin: (host, deps) =>
        createPlugin(host, {
          ...deps,
          claudeProbe: async (url, signal) => {
            if (hold) await new Promise<void>((resolve) => held.push(resolve));
            return probe(url.replace("https://new.example.com", gateway.url), signal);
          },
        }),
    },
  );
  try {
    await run.h.rpc("agentbox.claude.check", {});
    await run.h.runHook("agent.open.before", { request: claudeOpen() });
    gateway.answers.a = usage(1, 0.7, 429);
    hold = true;
    const turn = run.h.runHook("agent.turn.after", failedTurn());
    await until(() => held.length > 0, "the account is checked after the turn");
    hold = false;
    await changeSettings(run, { gatewayUrl: "https://new.example.com/account/{account}" });
    held.forEach((answer) => answer());
    await turn;
    await until(() => run.h.reloaded.length === 1, "the agent is opened again on the other account");
    const full = run.h.notifications.filter(({ title }) => /at their limit/.test(title));
    assert.deepEqual(full, [], "the other account is checked at the new address before all are called full");
  } finally {
    held.forEach((answer) => answer());
    await run.stop();
  }
});

test("C1: a gateway address set while the other accounts are checked with the agent's model, also one put back meanwhile, does not leave the agent at its limit without a word", async () => {
  for (const back of [false, true]) {
    const holds = new Set(["old b with the model", "new a", "new a with the model"]);
    const held = new Map<string, () => void>();
    const answered: string[] = [];
    const run = start(
      { autoSwitch: true },
      {
        plugin: (host, deps) =>
          createPlugin(host, {
            ...deps,
            claudeProbe: async (url, signal, model) => {
              const at = url.startsWith("https://new.") ? "new" : "old";
              const what = `${at} ${/account\/(\w+)\//.exec(url)?.[1]}${model ? " with the model" : ""}`;
              if (holds.has(what)) await new Promise<void>((resolve) => held.set(what, resolve));
              const answer = await probe(url.replace("https://new.example.com", gateway.url), signal, fetch, model);
              answered.push(what);
              return answer;
            },
          }),
      },
    );
    const release = (what: string) => {
      holds.delete(what);
      held.get(what)?.();
    };
    try {
      gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
      run.h.agent("agent-1").model = "opus";
      await run.h.rpc("agentbox.claude.check", {});
      await run.h.runHook("agent.open.before", { request: claudeOpen() });
      // Paseo names the model only now.
      run.h.agent("agent-1").model = FABLE;
      const turn = run.h.runHook("agent.turn.after", failedTurn());
      await until(() => held.has("old b with the model"), "b is checked with the model");
      await changeSettings(run, { gatewayUrl: "https://new.example.com/account/{account}" });
      if (back) await changeSettings(run, { gatewayUrl: `${gateway.url}/account/{account}` });
      release("old b with the model");
      if (!back) {
        await until(() => answered.includes("new b with the model"), "b is checked at the new address, before a is");
        release("new a");
        release("new a with the model");
      }
      await turn;
      await until(() => run.h.reloaded.length === 1, "the agent is opened again on the other account");
    } finally {
      for (const what of [...holds]) release(what);
      await run.stop();
      gateway.modelAnswers = {};
    }
  }
});

test("C1: a full disk at a change of the gateway address leaves no checks that count at another address after a restart, and those made at the new one since count there", async (t) => {
  const [A, B] = ["https://old.example.com/account/{account}", "https://new.example.com/account/{account}"];
  for (const file of ["claude-accounts.json", "claude-model-checks.json", "claude-gateway.json"])
    for (const [checked, back] of [
      [false, false],
      [true, false],
      [true, true],
    ] as const) {
      const why = `${file}, ${checked ? "checked at the new one since" : "not checked since"}, ${back ? "back at the old one" : "still at the new one"}`;
      const plugin: NonNullable<StartOptions["plugin"]> = (host, deps) =>
        createPlugin(host, {
          ...deps,
          claudeProbe: (url, signal, model) =>
            probe(url.replace(/https:\/\/\w+\.example\.com/, gateway.url), signal, fetch, model),
        });
      const first = start({ gatewayUrl: A, probe: false }, { plugin });
      gateway.answers = { a: usage(0.2, 0.2), b: usage(0.2, 0.2) };
      await first.h.rpc("agentbox.claude.check", {});
      let failed = 0;
      const write = DataFolder.prototype.writeTogether;
      const full = t.mock.method(
        DataFolder.prototype,
        "writeTogether",
        function (this: DataFolder, files: Parameters<typeof write>[0]) {
          if (files.some((f) => f.path.endsWith(file)) && failed++ === 0)
            return Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" }));
          return write.call(this, files);
        },
      );
      first.clock.advance(1_000);
      await changeSettings(first, { gatewayUrl: B });
      await until(() => failed > 0, `the write failed: ${why}`);
      if (checked) {
        first.clock.advance(1_000);
        gateway.answers = { a: usage(0.7, 0.7), b: usage(0.7, 0.7) };
        await first.h.rpc("agentbox.claude.check", {});
      }
      await first.stop();
      full.mock.restore();
      const second = start(
        { gatewayUrl: back ? A : B, probe: false },
        { dataDir: first.dataDir, plugin, wall: first.clock.clock.wall().getTime() },
      );
      await until(() => second.settingsReads() > 0, "the settings are read");
      const { histories } = await second.h.rpc("agentbox.claude.status", {});
      const shares = Object.values(histories)
        .flat()
        .map((reading) => (reading as { fiveHour?: { used: number } }).fiveHour?.used);
      assert.deepEqual(shares, checked && !back ? [0.7, 0.7] : [], why);
      await second.stop();
    }
});

test("C1: an account nobody checked yet is checked as soon as the settings name it and a gateway: with the first address, and one added later", async () => {
  const { h, stop, dataDir } = start({ gatewayUrl: "", accounts: [account("a")], probe: true });
  await h.rpc("agentbox.claude.check", {});
  assert.equal(gateway.seen.length, 0);
  const asked = () => gateway.seen.map(({ path }) => path.split("/")[2]);
  h.setClaudeSettings({ gatewayUrl: `${gateway.url}/account/{account}` });
  await until(() => asked().length === 1, "the first address is asked at once");
  h.setClaudeSettings({ accounts: [account("a"), account("b")] });
  await until(() => asked().length === 2, "the added account is checked at once");
  // A change that adds none asks nobody again.
  h.setClaudeSettings({ activeAccount: "b" });
  h.setClaudeSettings({ accounts: ["a", "b", "c"].map(account) });
  const kept = async () => Object.values((await h.rpc("agentbox.claude.status", {})).histories).flat().length;
  await until(async () => (await kept()) === 3, "the next one is checked at once");
  assert.deepEqual(asked(), ["a", "b", "c"]);
  await stop();

  // Only new ones are asked, however old the checks of the others are, as while the timed checks are off.
  const known = { accounts: ["a", "b", "c"].map(account), probe: false, autoSwitch: true };
  const later = start(known, { dataDir, wall: Date.now() + HOUR });
  await later.h.rpc("agentbox.claude.status", {});
  later.h.setClaudeSettings({ accounts: ["a", "b", "c", "d", "e"].map(account) });
  await until(() => asked().includes("e"), "both new ones are checked");
  assert.deepEqual(asked(), ["a", "b", "c", "d", "e"]);
  await later.stop();
});

test("C1: no gateway address, no check; a redirect is not followed", async () => {
  const { h, stop } = start({ gatewayUrl: "" });
  await h.rpc("agentbox.claude.check", {});
  assert.equal(gateway.seen.length, 0);
  h.setClaudeSettings({ gatewayUrl: `${gateway.url}/account/{account}` });
  await settle();
  gateway.answers.a = { status: 307, headers: { location: `${gateway.url}/elsewhere` } };
  const status = await h.rpc("agentbox.claude.check", { account: "a" });
  assert.deepEqual(
    gateway.seen.map((s) => s.path),
    ["/account/a/v1/messages"],
  );
  assert.equal(status.histories.a.at(-1).error, "gateway");
  await stop();
});

test("C3: the open hook sets the account: the project's own over the active one; nothing for another provider, a history view or an untrusted workspace", async () => {
  const { h, stop } = start({ projectAccounts: { "prj-b": "b" } });
  const a = await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "x1", workspaceId: "ws-a" }) });
  assert.equal(a.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  const b = await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "x2", workspaceId: "ws-b" }) });
  assert.equal(b.env.CLAUDE_GATEWAY_ACCOUNT, "b");
  assert.equal(
    accountOf(await h.runHook("agent.open.before", { request: openRequest({ agentId: "x3", provider: "codex" }) })),
    undefined,
  );
  assert.equal(
    accountOf(await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "x4", purpose: "history" }) })),
    undefined,
  );
  assert.equal(
    accountOf(await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "x5", workspaceId: "ws-u" }) })),
    undefined,
  );
  assert.equal(
    accountOf(await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "x6", workspaceId: "ws-gone" }) })),
    undefined,
  );
  h.setClaudeSettings({ activeAccount: "" });
  await settle();
  assert.equal(
    accountOf(await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "x7" }) })),
    undefined,
    "no account chosen",
  );
  await stop();
});

test("an agent with a session gets the session's variables and its account", async () => {
  const { h, stop } = start({}, { vault: true });
  const out = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.ok(out.env.AGENT_VAULT_PROXY, "the session");
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  await stop();
});

test("C5: a failed turn at the limit moves the agent, opens it again and tells it to go on; not again within the cooldown", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429);
  await h.runHook("agent.turn.after", failedTurn());
  await until(() => h.notifications.some((n) => /moved to Claude account Second/.test(n.title)), "the move is told");
  assert.deepEqual(h.reloaded, ["agent-1"]);
  assert.deepEqual(h.sent, [{ id: "agent-1", text: "Continue." }]);
  const reopened = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(reopened.env.CLAUDE_GATEWAY_ACCOUNT, "b", "the reload opens it with b");
  const moved = h.notifications.find((n) => /moved to Claude account Second/.test(n.title));
  assert.ok(moved, "the switch is told");
  assert.deepEqual(moved.open, { type: "agent", agentId: "agent-1" });
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.switches.map((s: any) => [s.agentId, s.from, s.to, s.reason, s.continued, s.projectName]),
    [["agent-1", "a", "b", "limit", true, "Alpha"]],
  );
  gateway.answers.b = usage(1, 0.9, 429);
  await h.rpc("agentbox.claude.check", { account: "b" });
  await h.runHook("agent.turn.after", failedTurn());
  assert.deepEqual(h.reloaded, ["agent-1"], "no second switch within the cooldown");
  await stop();
});

/** A third account, `Third`, beside a and b. */
const THREE = [
  { name: "a", label: "Personal", tokenCreated: "", autoSelect: true },
  { name: "b", label: "Second", tokenCreated: "", autoSelect: true },
  { name: "c", label: "Third", tokenCreated: "", autoSelect: true },
];

/** Advances the clock by `minutes` in steps of ten, each after the checks of the one before have ended. */
async function pass(run: ReturnType<typeof start>, minutes: number) {
  for (let left = minutes; left > 0; left -= 10) {
    run.clock.advance(Math.min(left, 10) * MINUTE);
    await until(async () => !(await run.h.rpc("agentbox.claude.status", {})).checking, "no check is under way");
  }
}

test("C7: an agent whose accounts are all full within 30 minutes of its move waits, and goes on after a reset", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  const wall = () => run.clock.clock.wall().getTime();
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429, wall());
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  await pass(run, 20);
  gateway.answers.b = usage(1, 0.9, 429, wall());
  await h.runHook("agent.turn.after", failedTurn());
  const { waiting } = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    waiting.map((w: any) => [w.agentId, w.from]),
    [["agent-1", "b"]],
  );
  assert.ok(h.notifications.some((n) => /All Claude accounts are at their limit/.test(n.title)));
  gateway.answers.a = usage(0.1, 0.7, 200, wall() + 2 * HOUR);
  run.clock.advance(100 * MINUTE + 31 * SECOND);
  await until(() => h.sent.length === 2, "it goes on after a's reset");
  await run.stop();
});

test("C5: an agent goes on down the accounts, a full, then b ten minutes later, then c, and never back to one it left in the last 30 minutes, also with the timed checks off", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  const wall = () => run.clock.clock.wall().getTime();
  const moves = async () =>
    (await h.rpc("agentbox.claude.status", {})).switches.map((s: any) => [s.from, s.to]).reverse();
  gateway.answers.c = usage(0.6, 0.6, 200, wall());
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429, wall());
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  await pass(run, 10);
  gateway.answers.b = usage(1, 0.9, 429, wall());
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h, 2);
  assert.deepEqual(await moves(), [
    ["a", "b"],
    ["b", "c"],
  ]);
  await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  // a was reset early, as c is full too.
  gateway.answers.a = usage(0.1, 0.3, 200, wall());
  gateway.answers.c = usage(1, 0.6, 429, wall());
  const started = Date.now();
  await h.rpc("agentbox.claude.check", { account: "a" });
  await h.runHook("agent.turn.after", failedTurn());
  await waitAsLongAgain(Date.now() - started, { atLeastMs: 150 });
  assert.equal((await h.rpc("agentbox.claude.status", {})).waiting.length, 1, "it waits");
  assert.equal(h.reloaded.length, 2, "not back to a within the 30 minutes");
  await pass(run, 30);
  await moveRecorded(h, 3);
  assert.deepEqual((await moves()).at(-1), ["c", "a"], "back on a once they are over");
  await run.stop();
});

test("with the timed checks off, an account checked long ago is checked again before an agent at its limit is left waiting, or opens on a full account", async () => {
  for (const model of [null, FABLE]) {
    for (const how of ["stops", "opens"] as const) {
      const run = start({ autoSwitch: true });
      const { h } = run;
      const wall = () => run.clock.clock.wall().getTime();
      if (model) h.agent("agent-1").model = model;
      gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
      await h.rpc("agentbox.claude.check", {});
      await h.runHook("agent.open.before", { request: claudeOpen() });
      await pass(run, 60);
      gateway.answers = { a: usage(1, 0.7, 429, wall()), b: usage(0.2, 0.3, 200, wall()) };
      const why = `${how}, ${model}`;
      if (how === "stops") {
        await h.runHook("agent.turn.after", failedTurn());
        await until(() => h.sent.length === 1, `${why}: moved and told to go on`);
      } else {
        await h.rpc("agentbox.claude.check", { account: "a" });
        const out = await h.runHook("agent.open.before", { request: claudeOpen() });
        assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "b", why);
      }
      assert.deepEqual((await h.rpc("agentbox.claude.status", {})).waiting, [], why);
      await run.stop();
    }
  }
});

/** How often the gateway was asked for `name` since `gateway.seen` was emptied. */
const askedOf = (name: string) => gateway.seen.filter((s) => s.path.includes(`/account/${name}/`)).length;

/** An answer at the 5-hour limit whose reset comes `minutes` after `at`, less the part of a second a reset can't name. */
function fullFor(minutes: number, at: number) {
  const answer = usage(1, 0.3, 429, at);
  answer.headers!["anthropic-ratelimit-unified-5h-reset"] = String(Math.floor((at + minutes * MINUTE) / 1000));
  return answer;
}

test("C5: an open that finds its account full gets one with room, checked first when its last check is old, whether the limit was known before or its own check found it, also the account it was moved off before", async () => {
  for (const how of [
    "moved off it before",
    "b's limit just ended",
    "found with the model",
    "found after its reset",
  ] as const) {
    gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
    gateway.modelAnswers = {};
    const run = start({ autoSwitch: true });
    const { h } = run;
    const wall = () => run.clock.clock.wall().getTime();
    if (how === "found with the model") h.agent("agent-1").model = FABLE;
    if (how === "found after its reset") gateway.answers.a = fullFor(3, wall());
    await h.rpc("agentbox.claude.check", {});
    if (how === "moved off it before") {
      // Moved to b while b had room, and back once the move's time was over; then a is full again.
      await h.runHook("agent.open.before", { request: claudeOpen() });
      gateway.answers.a = usage(1, 0.7, 429, wall());
      await h.runHook("agent.turn.after", failedTurn());
      await moveRecorded(h);
      await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
      await pass(run, 180);
      gateway.answers = { a: usage(1, 0.7, 429, wall()), b: usage(0.2, 0.3, 200, wall()) };
      await h.rpc("agentbox.claude.check", { account: "a" });
    } else if (how === "b's limit just ended") {
      gateway.answers = { a: usage(1, 0.7, 429, wall()), b: fullFor(3, wall()) };
      await h.rpc("agentbox.claude.check", {});
      run.clock.advance(5 * MINUTE);
      gateway.answers.b = usage(0.1, 0.3, 200, wall());
    } else {
      await pass(run, 60);
      gateway.answers = { a: usage(0.2, 0.3, 200, wall()), b: usage(0.2, 0.3, 200, wall()) };
      if (how === "found with the model") gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
      else gateway.answers.a = usage(1, 1, 429, wall());
    }
    const opened = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "resume" }) });
    assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "b", `${how}: ${run.logs.join("\n")}`);
    await run.stop();
  }
});

test("C5: with the limit known before the open the others are checked at once, also while one of them does not answer with the agent's model", async () => {
  const answered: string[] = [];
  let release: (() => void) | undefined;
  const run = start(
    { autoSwitch: true, accounts: THREE },
    {
      plugin: (host, deps) =>
        createPlugin(host, {
          ...deps,
          claudeProbe: async (url, signal, model) => {
            const what = `${/account\/(\w+)\//.exec(url)?.[1]}${model ? " with the model" : ""}`;
            if (what === "c with the model") await new Promise<void>((resolve) => (release = resolve));
            const answer = await probe(url, signal, fetch, model);
            answered.push(what);
            return answer;
          },
        }),
    },
  );
  const { h } = run;
  const wall = () => run.clock.clock.wall().getTime();
  h.agent("agent-1").model = FABLE;
  gateway.answers.c = usage(0.6, 0.6, 200, wall());
  await h.rpc("agentbox.claude.check", {});
  await pass(run, 60);
  gateway.answers = {
    a: usage(1, 1, 429, wall()),
    b: usage(0.2, 0.3, 200, wall()),
    c: usage(0.6, 0.6, 200, wall()),
  };
  await h.rpc("agentbox.claude.check", { account: "a" });
  answered.length = 0;
  const opened = h.runHook("agent.open.before", { request: claudeOpen({ reason: "resume" }) });
  await until(() => release !== undefined, "c is asked with the model");
  for (const what of ["b", "c", "b with the model"])
    await until(() => answered.includes(what), `${what} is checked while c does not answer`);
  run.clock.advance(5_000);
  assert.equal((await opened).env.CLAUDE_GATEWAY_ACCOUNT, "b", run.logs.join("\n"));
  release?.();
  await run.stop();
});

test("C5: a moved agent that opens on its new account with room has no other account checked for it", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  const wall = () => run.clock.clock.wall().getTime();
  gateway.answers.c = usage(0.6, 0.6, 200, wall());
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 1, 429, wall());
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await pass(run, 20);
  await h.rpc("agentbox.claude.check", { account: "b" });
  gateway.seen = [];
  const opened = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "b");
  assert.deepEqual(gateway.seen, []);
  await run.stop();
});

test("C7: a waiting agent goes on only with an account a check of the last minutes found room at: one found full anew is passed over", async () => {
  for (const probe of [false, true]) {
    gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
    const run = start({ autoSwitch: true, probe, accounts: THREE });
    const { h } = run;
    const wall = () => run.clock.clock.wall().getTime();
    gateway.answers.c = usage(1, 0.3, 429, wall());
    await h.rpc("agentbox.claude.check", {});
    await h.runHook("agent.open.before", { request: claudeOpen() });
    run.clock.advance(MINUTE);
    gateway.answers.a = usage(1, 0.7, 429, wall());
    await h.runHook("agent.turn.after", failedTurn());
    await moveRecorded(h);
    await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
    await pass(run, 10);
    gateway.answers.b = usage(1, 0.9, 429, wall());
    await h.runHook("agent.turn.after", failedTurn());
    if (probe) await pass(run, 18);
    // Within the 30 minutes after its move the account it left is found to have room, and then it is full again.
    gateway.answers.a = usage(0.1, 0.3, 200, wall());
    if (probe) await pass(run, 1);
    else await h.rpc("agentbox.claude.check", { account: "a" });
    gateway.answers.a = usage(1, 0.3, 429, wall());
    gateway.seen = [];
    await pass(run, 30);
    await until(() => askedOf("a") > 0, "a is asked again before the agent goes on with it");
    // The check answers once the waiting agents have been judged, so nothing is left to wait for.
    await h.rpc("agentbox.claude.check", { account: "a" });
    const { switches, waiting } = await h.rpc("agentbox.claude.status", {});
    assert.deepEqual(
      [switches.length, h.sent.length, waiting.length],
      [1, 1, 1],
      `timed checks ${probe}: only the first move`,
    );
    await run.stop();
  }
});

test("C7: a waiting agent whose message to go on Paseo refused after a settings change goes on later: that message is nobody's writing", async () => {
  let tries = 0;
  const run = await resumeWithSend(
    async (r) => {
      if (tries++ > 0) return;
      await changeSettings(r, { autoSwitch: false });
      // Paseo notes the time of a refused message too.
      r.h.agent("agent-1").lastUserMessageAt = r.clock.clock.wall().toISOString();
      throw new Error("Failed to start turn");
    },
    "send",
    async (r) => {
      assert.ok(recordOf(r.dataDir, "agent-1").waiting, "it waits on");
      await changeSettings(r, { autoSwitch: true });
      await until(async () => (await r.h.rpc("agentbox.claude.status", {})).waiting.length === 0, "off the list");
    },
  );
  assert.equal(run.h.sent.length, 1, run.logs.join("\n"));
});

test("an agent Paseo can't read is said once to go on waiting, not at every check", async () => {
  const run = start({ autoSwitch: true, probe: true });
  const { h } = run;
  await leaveWaiting(h);
  h.fail["agent.refresh"] = true;
  gateway.answers.b = usage(0.1, 0.9);
  let looks = 0;
  const { agents } = h.paseo;
  const { ref } = agents;
  agents.ref = (id: string) => ({
    ...ref(id),
    refresh: () => {
      looks += 1;
      return ref(id).refresh();
    },
  });
  await pass(run, 60);
  await until(() => looks >= 3, "it is looked at again and again");
  assert.equal(run.logs.filter((line) => /agent agent-1 keeps waiting/.test(line)).length, 1);
  await run.stop();
});

test("a moved project's hint is its own: it is told to go back to its first account, and another project's agents to choose it", async () => {
  const run = start({ autoSwitch: true, accounts: THREE, projectAccounts: { "prj-b": "b" } });
  const { h } = run;
  gateway.answers.c = usage(0.6, 0.6);
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  for (const agentId of ["agent-2", "agent-3"])
    await h.runHook("agent.open.before", { request: claudeOpen({ agentId, workspaceId: "ws-b" }) });
  gateway.answers.a = usage(1, 1, 429);
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  await changeSettings(run, { autoSwitch: false });
  gateway.answers.a = usage(0.01, 0.01);
  await h.rpc("agentbox.claude.check", { account: "a" });
  gateway.answers.b = usage(1, 0.4, 429);
  const before = h.notifications.length;
  for (const agentId of ["agent-2", "agent-3", "agent-1"]) await h.runHook("agent.turn.after", failedTurn(agentId));
  const hints = h.notifications
    .slice(before)
    .map((n) => [(n.open as { agentId?: string }).agentId, /Personal has room: (.*)\.$/.exec(n.body)?.[1]]);
  assert.deepEqual(hints, [
    ["agent-2", "choose it under Settings, Claude accounts"],
    ["agent-1", "go back to it under Settings, Claude accounts"],
  ]);
  await h.rpc("agentbox.claude.back", { projectId: "prj-a" });
  assert.equal(
    accountOf(await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) })),
    "a",
    "as the text says",
  );
  await run.stop();
});

test("an agent moved alone is told to close and open again, with switching off, once its project's account has room for it", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  delete gateway.modelAnswers[`a ${FABLE}`];
  // The open of another agent with the model checks a with it.
  h.agent("agent-2").model = FABLE;
  run.clock.advance(11 * MINUTE);
  await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "agent-2" }) });
  await changeSettings(run, { autoSwitch: false });
  gateway.answers.b = usage(1, 0.4, 429);
  await h.runHook("agent.turn.after", failedTurn());
  assert.match(h.notifications.at(-1)!.body, /Personal has room: close this agent and open it again\.$/);
  await h.runHook("agent.close.after", { agent: hookAgent("agent-1") });
  assert.equal(accountOf(await h.runHook("agent.open.before", { request: claudeOpen() })), "a", "as the text says");
  await run.stop();
});

test("an agent's hint names another account by its own model: one told of the same limit with another model does not take it", async () => {
  const run = start({ autoSwitch: false });
  const { h } = run;
  h.agent("agent-1").model = "opus";
  h.agent("agent-2").model = FABLE;
  gateway.modelAnswers[`b ${FABLE}`] = modelRefused();
  await h.rpc("agentbox.claude.check", {});
  for (const agentId of ["agent-1", "agent-2"])
    await h.runHook("agent.open.before", { request: claudeOpen({ agentId }) });
  gateway.answers.a = usage(1, 1, 429);
  await h.rpc("agentbox.claude.check", {});
  for (const agentId of ["agent-1", "agent-2"]) await h.runHook("agent.turn.after", failedTurn(agentId));
  assert.deepEqual(
    h.notifications.map((n) => [(n.open as { agentId?: string }).agentId, /Second has room/.test(n.body)]),
    [
      ["agent-1", true],
      ["agent-2", false],
    ],
  );
  await run.stop();
});

test("a moved agent that opens while its new account is full: the notification, the list and the log name the account it leaves", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  const wall = () => run.clock.clock.wall().getTime();
  gateway.answers.c = usage(0.6, 0.6, 200, wall());
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 1, 429, wall());
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  gateway.answers.b = usage(1, 0.4, 429, wall());
  await h.rpc("agentbox.claude.check", { account: "b" });
  const out = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "c");
  const { switches } = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual([switches[0].from, switches[0].to, switches[0].reason], ["b", "c", "open"]);
  const told = h.notifications.at(-1);
  assert.match(
    told!.body,
    /^Second is at its limit, free again in [^.]+\. The agent goes on with Third, and its project stays on it\.$/,
  );
  assert.ok(run.logs.some((line) => /agent agent-1 opens with Claude account c: b is at its limit/.test(line)));
  await run.stop();
});

test("a moved agent at the limit with switching off is told a way that reaches it: another account chosen under Settings ends the move of its project", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  gateway.answers.c = usage(0.6, 0.6);
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 1, 429);
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  await changeSettings(run, { autoSwitch: false });
  gateway.answers.b = usage(1, 0.4, 429);
  await h.runHook("agent.turn.after", failedTurn());
  const hint = h.notifications.at(-1)!;
  assert.match(hint.title, /Second is at its limit/);
  assert.match(hint.body, /Third has room: choose it under Settings, Claude accounts\.$/);
  await changeSettings(run, { activeAccount: "c" });
  const out = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "c", "as the text says");
  await run.stop();
});

test("Check Again checks an account also after the host's clock was set back", async () => {
  let back = 0;
  const run = start(
    {},
    {
      plugin: (host, deps) => {
        const time = deps!.time!;
        return createPlugin(host, { ...deps, time: { ...time, wall: () => new Date(time.wall().getTime() - back) } });
      },
    },
  );
  await run.h.rpc("agentbox.claude.check", { account: "a" });
  back = HOUR;
  gateway.answers.a = usage(0.77, 0.61);
  const status = await run.h.rpc("agentbox.claude.check", { account: "a" });
  assert.equal(status.histories.a.at(-1).fiveHour.used, 0.77);
  await run.stop();
});

test("a project's long name or ID keeps the tab readable after a move, and its waiting agent across a restart", async () => {
  const long = { name: "n".repeat(300), id: `/${"p".repeat(299)}` };
  const names = (run: ReturnType<typeof start>) =>
    run.h.workspaces.set("ws-a", workspace("ws-a", long.id, long.name, { cwd: "/projects/prj-a" }));
  const moved = start({ autoSwitch: true });
  names(moved);
  await moved.h.rpc("agentbox.claude.check", {});
  await moved.h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429);
  await moved.h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(moved.h);
  claudeStatusSchema.parse(await moved.h.rpc("agentbox.claude.status", {}));
  await moved.stop();

  gateway.answers.a = usage(0.42, 0.61);
  const first = start({ autoSwitch: true });
  names(first);
  await leaveWaiting(first.h);
  await first.stop();
  const second = start({ autoSwitch: true }, { dataDir: first.dataDir });
  const { waiting } = await second.h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    waiting.map((w: any) => [w.agentId, w.projectName]),
    [["agent-1", "n".repeat(200)]],
    second.logs.join("\n"),
  );
  await second.stop();
});

test("C2: an agent that cannot be opened again or told to go on is listed as not continued; the record holds no text of it", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429);
  h.fail["agent.reload"] = h.fail["agent.send"] = true;
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.switches.map((s: any) => [s.from, s.to, s.continued]),
    [["a", "b", false]],
  );
  assert.deepEqual(h.sent, []);
  await stop();
  const record = readFileSync(join(h.dir, DATA, "claude-accounts.json"), "utf8");
  assert.doesNotMatch(record, /usage limit reached|Continue\.|SECRET-ANSWER-TEXT/);
});

test("with automatic switching off, a failed turn at the limit only tells which account has room", async () => {
  const { h, stop } = start();
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429);
  await h.runHook("agent.turn.after", failedTurn());
  assert.deepEqual(h.reloaded, []);
  assert.deepEqual(h.sent, []);
  const hint = h.notifications.find((n) => /Personal is at its limit/.test(n.title));
  assert.ok(hint);
  assert.match(hint.body, /Second has room/);
  await stop();
});

test("a notification Paseo does not show because its agent is open on screen counts as delivered: no failure logged, not sent again", async () => {
  const { h, stop, logs } = start();
  h.notify.result = "suppressed";
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429);
  await h.runHook("agent.turn.after", failedTurn());
  await until(() => h.notifications.length === 1, "the hint is sent");
  await h.runHook("agent.turn.after", failedTurn());
  await stop();
  assert.equal(h.notifications.filter((n) => /Personal is at its limit/.test(n.title)).length, 1);
  assert.deepEqual(
    logs.filter((line) => /notification/.test(line)),
    [],
  );
});

test("a failed turn on an account with room changes nothing", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await h.runHook("agent.turn.after", failedTurn());
  assert.deepEqual(h.reloaded, []);
  assert.equal(h.notifications.length, 0);
  await stop();
});

test("C4: a flagged account is never switched to; with no account left, nothing moves and the notice says which is free first", async () => {
  const { h, stop } = start({
    autoSwitch: true,
    accounts: [
      { name: "a", label: "Personal", tokenCreated: "", autoSelect: true },
      { name: "b", label: "Work", tokenCreated: "", autoSelect: false },
      { name: "c", label: "Third", tokenCreated: "", autoSelect: true },
    ],
  });
  gateway.answers.c = usage(1, 0.2, 429);
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.9, 429);
  await h.runHook("agent.turn.after", failedTurn());
  assert.deepEqual(h.reloaded, []);
  const full = h.notifications.find((n) => /All Claude accounts are at their limit/.test(n.title));
  assert.ok(full);
  assert.match(full.body, /free first/);
  await stop();
});

test("a new agent opening while its account is full gets the one with room, with automatic switching on", async () => {
  const { h, stop } = start({ autoSwitch: true });
  gateway.answers.a = usage(1, 0.7, 429);
  await h.rpc("agentbox.claude.check", {});
  const out = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "b");
  const status = await h.rpc("agentbox.claude.status", {});
  assert.equal(status.switches[0].reason, "open");
  await stop();
});

test("opening an agent whose account failed its last check warns once", async () => {
  const { h, stop } = start();
  gateway.answers.a = { status: 401, headers: { "request-id": "r" } };
  await h.rpc("agentbox.claude.check", { account: "a" });
  await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "w1" }) });
  await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "w2" }) });
  const warnings = h.notifications.filter((n) => /token no longer works/.test(n.title));
  assert.equal(warnings.length, 1);
  await stop();
});

test("C6: Paseo's usage cards: every account, the agent's own in its popover, numbers with pace, Active and the token's end", async () => {
  const { h, stop } = start({
    accounts: [
      { name: "a", label: "Personal", tokenCreated: "2026-01-02", autoSelect: true },
      { name: "b", label: "Second", tokenCreated: "", autoSelect: true },
    ],
  });
  const source = h.usageSource();
  assert.ok(source, "a usage source is registered");
  assert.equal(source.cacheTtlMs, 600_000);
  const all = await source.discover({ kind: "global" });
  assert.deepEqual(
    all.map((a: any) => [a.key, a.label, a.input]),
    [
      ["claude-account-a", "Personal", { account: "a" }],
      ["claude-account-b", "Second", { account: "b" }],
    ],
  );
  const own = await source.discover({ kind: "session", provider: "claude", env: { CLAUDE_GATEWAY_ACCOUNT: "b" } });
  assert.deepEqual(
    own.map((a: any) => a.key),
    ["claude-account-b"],
  );
  assert.deepEqual(
    await source.discover({ kind: "session", provider: "codex", env: { CLAUDE_GATEWAY_ACCOUNT: "b" } }),
    [],
  );
  const report = await source.fetch({ account: "a" });
  assert.equal(report.status, "available");
  assert.equal(report.planLabel, "Active");
  assert.deepEqual(
    report.windows.map((w: any) => [w.id, w.usedPct, w.durationSeconds]),
    [
      ["five_hour", 42, 18000],
      ["weekly", 61, 604800],
    ],
  );
  assert.ok(
    report.details.some((d: any) => d.id === "token" && d.tone !== "ok"),
    "a token near its end",
  );
  const before = gateway.seen.length;
  await source.fetch({ account: "a" });
  assert.equal(gateway.seen.length, before, "a second card within ten minutes reads the last check");
  gateway.answers.b = { status: 403, headers: { "x-agent-vault-error": "host_not_allowed" } };
  const missing = await source.fetch({ account: "b" });
  assert.equal(missing.status, "error");
  assert.match(missing.error, /Claude service is missing/);
  await stop();
});

test("reopen: agents still on another account than they would get now are opened again", async () => {
  const { h, stop } = start();
  await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "r1" }) });
  await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "r2", workspaceId: "ws-b" }) });
  h.setClaudeSettings({ projectAccounts: { "prj-b": "b" } });
  await settle();
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.agents.map((a: any) => [a.id, a.account, a.expected]),
    [
      ["r1", "a", "a"],
      ["r2", "a", "b"],
    ],
  );
  assert.deepEqual(await h.rpc("agentbox.claude.reopen", {}), { reopened: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["r2"]);
  await stop();
});

test("C18: Reopen Now leaves an agent that would get no account now with the one it has, as its account's row doesn't count it", async () => {
  const account = (name: string) => ({ name, label: "", tokenCreated: "", autoSelect: true });
  const { h, stop } = start({
    accounts: ["a", "b", "c"].map(account),
    projectAccounts: { "prj-a": "b", "prj-b": "b" },
  });
  await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "r1" }) });
  await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "r2", workspaceId: "ws-b" }) });
  // No account is active any more: project A has another of its own, project B goes by the active one.
  h.setClaudeSettings({ accounts: ["b", "c"].map(account), activeAccount: "", projectAccounts: { "prj-a": "c" } });
  await until(
    async () => (await h.rpc("agentbox.claude.status", {})).agents[0].expected === "c",
    "the settings are applied",
  );
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.agents.map((a: any) => [a.id, a.account, a.expected]),
    [
      ["r1", "b", "c"],
      ["r2", "b", null],
    ],
  );
  const row = accountRows(h.claudeSettings(), status, Date.now()).find(({ name }) => name === "b");
  assert.equal(row?.kept, "1 agent still uses b");
  assert.deepEqual(await h.rpc("agentbox.claude.reopen", { account: "b" }), { reopened: 1, failed: 0 });
  assert.deepEqual(h.reloaded, ["r1"]);
  await stop();
});

test("a round of checks runs at start when checks are on, one request per account", async () => {
  const started = Date.now();
  const { h, stop } = start({ probe: true });
  await until(
    async () => gateway.seen.length >= 2 && !(await h.rpc("agentbox.claude.status", {})).checking,
    "the round at start has checked both accounts and ended",
  );
  // As long again as the round took, at least 200 ms, so a late extra request would show up as well.
  await waitAsLongAgain(Date.now() - started, { atLeastMs: 200 });
  assert.deepEqual(gateway.seen.map((s) => s.path).sort(), ["/account/a/v1/messages", "/account/b/v1/messages"]);
  assert.ok(h);
  await stop();
});

test("C7: an agent left waiting with every account full goes on once an account has room, also after a restart", async () => {
  const first = start({ autoSwitch: true });
  await leaveWaiting(first.h);
  assert.deepEqual(first.h.reloaded, []);
  assert.ok(first.h.notifications.some((n) => /All Claude accounts are at their limit/.test(n.title)));
  const waiting = await first.h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    waiting.waiting.map((w: any) => [w.agentId, w.from]),
    [["agent-1", "a"]],
  );
  await first.stop();

  const second = start({ autoSwitch: true }, { dataDir: first.dataDir });
  // Paseo still has the agent: only the plugin restarted.
  second.h.agent("agent-1");
  gateway.answers.b = usage(0.1, 0.9);
  await second.h.rpc("agentbox.claude.check", { account: "b" });
  await settle(100);
  assert.deepEqual(second.h.reloaded, ["agent-1"]);
  assert.deepEqual(second.h.sent, [{ id: "agent-1", text: "Continue." }]);
  const goesOn = second.h.notifications.find((n) => /goes on/.test(n.title));
  assert.ok(goesOn, "the resume is told");
  assert.deepEqual(goesOn.open, { type: "agent", agentId: "agent-1" });
  const after = await second.h.rpc("agentbox.claude.status", {});
  assert.deepEqual(after.waiting, []);
  await second.h.rpc("agentbox.claude.check", { account: "b" });
  await settle(100);
  assert.deepEqual(second.h.reloaded, ["agent-1"], "once");
  await second.stop();
});

test("C7: a resumed agent whose way off the waiting list could not be written once is not told to go on again after a stop and a restart", async (t) => {
  const first = start({ autoSwitch: true });
  await leaveWaiting(first.h);
  let failed = 0;
  const write = DataFolder.prototype.writeTogether;
  t.mock.method(DataFolder.prototype, "writeTogether", function (this: DataFolder, files: Parameters<typeof write>[0]) {
    if (files.some((f) => f.path.endsWith("claude-waiting.json")) && failed++ === 0)
      return Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" }));
    return write.call(this, files);
  });
  gateway.answers.b = usage(0.1, 0.9);
  await first.h.rpc("agentbox.claude.check", { account: "b" });
  await until(() => failed > 0, "the write after the message failed");
  assert.equal(first.h.sent.length, 1, "told to go on");
  await first.stop();

  const second = start({ autoSwitch: true }, { dataDir: first.dataDir });
  second.h.agent("agent-1");
  // The check answers once the waiting agents have been judged, so nothing is left to wait for.
  await second.h.rpc("agentbox.claude.check", { account: "b" });
  assert.deepEqual(second.h.sent, [], "not told a second time");
  await second.stop();
});

test("C7: with the timed checks off no round is made for an account a waiting agent can't get, nor while the checks say until when each one it may get is at its limit, also for its model", async () => {
  for (const model of [null, FABLE]) {
    const account = (name: string, autoSelect: boolean) => ({ name, label: name, tokenCreated: "", autoSelect });
    const run = start({
      autoSwitch: true,
      probe: false,
      accounts: [account("a", true), account("b", true), account("c", false)],
    });
    // Its token was refused, and no agent gets it by itself.
    gateway.answers.c = { status: 401 };
    if (model) {
      run.h.agent("agent-1").model = model;
      for (const name of ["a", "b"]) gateway.modelAnswers[`${name} ${model}`] = modelRefused();
      await run.h.rpc("agentbox.claude.check", {});
      await run.h.runHook("agent.open.before", { request: claudeOpen() });
      await run.h.runHook("agent.turn.after", failedTurn());
    } else await leaveWaiting(run.h);
    await until(
      async () => (await run.h.rpc("agentbox.claude.status", {})).waiting.length === 1,
      "the agent waits, with every account it may get at its limit",
    );
    gateway.seen = [];
    for (let minutes = 0; minutes < 100; minutes += 10) {
      run.clock.advance(10 * MINUTE);
      const checking = async () => (await run.h.rpc("agentbox.claude.status", {})).checking;
      await until(async () => !(await checking()), "no check is under way");
    }
    await waitAsLongAgain(0, { atLeastMs: 100 });
    assert.deepEqual(gateway.seen, [], model ?? "without a model of its own");
    await run.stop();
  }
});

test("C7: a waiting agent goes on also when the checks no longer say until when the accounts are at their limit, as after a change of the gateway address, with the timed checks off", async () => {
  const run = start(
    { autoSwitch: true, probe: false },
    {
      plugin: (host, deps) =>
        createPlugin(host, {
          ...deps,
          claudeProbe: (url, signal, model) =>
            probe(url.replace("https://new.example.com", gateway.url), signal, fetch, model),
        }),
    },
  );
  await leaveWaiting(run.h);
  gateway.answers = { a: { status: 503 }, b: { status: 503 } };
  gateway.seen = [];
  await changeSettings(run, { gatewayUrl: "https://new.example.com/account/{account}" });
  await until(() => gateway.seen.length === 2, "both accounts are checked at the new address, which fails");
  gateway.answers = { a: usage(1, 0.7, 429), b: usage(0.1, 0.9) };
  await until(() => {
    run.clock.advance(60_000);
    return run.h.sent.length === 1;
  }, "the agent goes on once the new gateway answers");
  assert.deepEqual(run.h.sent, [{ id: "agent-1", text: "Continue." }]);
  // Nobody waits any more: with the timed checks off nothing is asked.
  await run.h.rpc("agentbox.claude.status", {});
  const asked = gateway.seen.length;
  run.clock.advance(3_600_000);
  await waitAsLongAgain(0, { atLeastMs: 100 });
  assert.equal(gateway.seen.length, asked);
  await run.stop();
});

test("C7: a way off the waiting list that could not be written is written again soon, so an end of the process without a stop has no agent told to go on twice", async (t) => {
  const first = start({ autoSwitch: true });
  await leaveWaiting(first.h);
  let failed = 0;
  const write = DataFolder.prototype.writeTogether;
  t.mock.method(DataFolder.prototype, "writeTogether", function (this: DataFolder, files: Parameters<typeof write>[0]) {
    if (files.some((f) => f.path.endsWith("claude-waiting.json")) && failed++ < 2)
      return Promise.reject(Object.assign(new Error("no space"), { code: "ENOSPC" }));
    return write.call(this, files);
  });
  const waiting = () => JSON.parse(readFileSync(join(first.dataDir, "claude-waiting.json"), "utf8")) as object;
  gateway.answers.b = usage(0.1, 0.9);
  await first.h.rpc("agentbox.claude.check", { account: "b" });
  await until(() => failed === 1, "the write after the message failed");
  assert.deepEqual(Object.keys(waiting()), ["agent-1"]);
  await until(() => {
    first.clock.advance(WAITING_AGAIN_MS);
    return failed === 2;
  }, "written again, which fails too");
  await until(() => {
    first.clock.advance(WAITING_AGAIN_MS);
    return Object.keys(waiting()).length === 0;
  }, "and again, which works");
  assert.equal(first.logs.filter((line) => line.includes("claude-waiting.json")).length, 1, "said once");
  // The daemon ends without a stop: the next one finds the files as they are.
  const dataDir = join(tempDir("av-ended-"), "data");
  cpSync(first.dataDir, dataDir, { recursive: true });
  const second = start({ autoSwitch: true }, { dataDir });
  second.h.agent("agent-1");
  // The check answers once the waiting agents have been judged, so nothing is left to wait for.
  await second.h.rpc("agentbox.claude.check", { account: "b" });
  assert.deepEqual(second.h.sent, [], "not told a second time");
  await second.stop();
  await first.stop();
});

test("C7: after a restart, an archive or a message that comes while the plugin still reads its files ends the wait the files hold", async () => {
  const first = start({ autoSwitch: true });
  await leaveWaiting(first.h, ["agent-1", "agent-2"]);
  await first.stop();

  const second = start({ autoSwitch: true }, { dataDir: first.dataDir });
  // Right at the start, with no await before: the plugin has not read claude-waiting.json yet.
  const archived = second.h.runHook("agent.archive.after", { agent: hookAgent("agent-1") });
  const written = second.h.runHook("agent.turn.before", { agent: hookAgent("agent-2"), turnId: "turn-2" });
  await Promise.all([archived, written]);
  assert.deepEqual((await second.h.rpc("agentbox.claude.status", {})).waiting, [], "neither waits");
  // b has room: nothing is opened again or told to go on.
  gateway.answers.b = usage(0.1, 0.9);
  // The check answers once the waiting agents have been judged, so nothing is left to wait for.
  await second.h.rpc("agentbox.claude.check", { account: "b" });
  assert.deepEqual(second.h.reloaded, []);
  assert.deepEqual(second.h.sent, []);
  await second.stop();
});

test("C7: a waiting agent archived, deleted or written to while the plugin was off is not opened again nor told to go on; one Paseo can't read then goes on waiting", async () => {
  for (const what of ["archived", "deleted", "written to", "unread", "none of it"] as const) {
    const first = start({ autoSwitch: true });
    await leaveWaiting(first.h);
    await first.stop();
    const { h, stop, logs, clock } = start({ autoSwitch: true }, { dataDir: first.dataDir });
    if (what !== "deleted") {
      const agent = h.agent("agent-1");
      // Written to before it stopped, as every agent was.
      agent.lastUserMessageAt = new Date(Date.now() - HOUR).toISOString();
      if (what === "archived") agent.archivedAt = new Date().toISOString();
      if (what === "written to") agent.lastUserMessageAt = new Date(Date.now() + MINUTE).toISOString();
    }
    if (what === "unread") h.fail["agent.refresh"] = true;
    gateway.answers.b = usage(0.1, 0.9);
    await h.rpc("agentbox.claude.check", { account: "b" });
    const waiting = async () => (await h.rpc("agentbox.claude.status", {})).waiting.length;
    if (what === "none of it") await until(() => h.sent.length === 1, what);
    else if (what === "unread") {
      await until(() => logs.some((line) => /agent agent-1 keeps waiting/.test(line)), what);
      assert.equal(await waiting(), 1, what);
      h.fail["agent.refresh"] = false;
      clock.advance(10 * MINUTE);
      await until(() => h.sent.length === 1, "it goes on at the next look");
    } else {
      await until(async () => (await waiting()) === 0, `${what}: ${logs.join("\n")}`);
      assert.deepEqual([h.reloaded, h.sent], [[], []], what);
      assert.ok(!h.notifications.some((n) => /goes on/.test(n.title)), what);
    }
    await stop();
  }
});

test("C7: after a restart, a waiting agent goes on at the first hook of any kind, not only an agent's", async () => {
  const first = start({ autoSwitch: true });
  await leaveWaiting(first.h);
  await first.stop();

  // Later, with the timed checks on: the round at start finds room, but has no handle on Paseo yet.
  gateway.answers.b = usage(0.1, 0.9);
  const started = Date.now();
  const second = start({ autoSwitch: true, probe: true }, { dataDir: first.dataDir, wall: Date.now() + 11 * MINUTE });
  // Paseo still has the agent: only the plugin restarted.
  second.h.agent("agent-1");
  // Read from the record, not by a call: a call would hand the plugin Paseo's handle.
  const roomRecorded = () => {
    try {
      const record = JSON.parse(readFileSync(join(second.dataDir, "claude-accounts.json"), "utf8"));
      return record.readings?.b?.at(-1)?.fiveHour?.used === 0.1;
    } catch {
      return false;
    }
  };
  await until(roomRecorded, "the round at start records that b has room");
  // Without a handle on Paseo the start round cannot reopen the agent; the hook below is what reopens it.
  // A wrong early reopen would come after the record is written, so the test waits as long again as the
  // round took (100 ms at least): a busy machine slows the round and this wait alike.
  await waitAsLongAgain(Date.now() - started, { atLeastMs: 100 });
  assert.deepEqual(second.h.reloaded, []);
  await second.h.runHook("command.run.before", {
    request: { workspaceId: null, cwd: "/", purpose: "setup", command: "true", env: {} },
  });
  await until(() => second.h.reloaded.length > 0, "the waiting agent is opened again");
  assert.deepEqual(second.h.reloaded, ["agent-1"]);
  await second.stop();
});

test("C7: after a restart, a waiting agent goes on with no app and no hook once the plugin's own client counts, not before Paseo knows its hooks", async () => {
  const first = start({ autoSwitch: true });
  await leaveWaiting(first.h);
  await first.stop();

  gateway.answers.b = usage(0.1, 0.9);
  const started = Date.now();
  const second = start({ autoSwitch: true, probe: true }, { dataDir: first.dataDir, wall: Date.now() + 11 * MINUTE });
  second.h.agent("agent-1");
  second.clock.advance(OWN_CLIENT_AFTER_MS - 1);
  await until(() => askedOf("b") > 0, "the round at start checks b");
  // A wrong early reopen would come after that check, so the test waits as long again as it took.
  await waitAsLongAgain(Date.now() - started, { atLeastMs: 100 });
  assert.deepEqual(second.h.reloaded, [], "opened now, it would start without the plugin's hook");
  second.clock.advance(1);
  await until(() => second.h.sent.length > 0, "the waiting agent is told to go on");
  assert.deepEqual(second.h.reloaded, ["agent-1"]);
  assert.deepEqual(second.h.sent, [{ id: "agent-1", text: "Continue." }]);
  await second.stop();
});

test("C7: a waiting agent someone writes to, or that is archived, is not resumed", async () => {
  for (const hook of ["agent.turn.before", "agent.archive.after"]) {
    gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
    const { h, stop } = start({ autoSwitch: true });
    await leaveWaiting(h);
    await h.runHook(hook, { agent: hookAgent(), turnId: "turn-2" });
    gateway.answers.b = usage(0.1, 0.9);
    await h.rpc("agentbox.claude.check", { account: "b" });
    await settle(100);
    assert.deepEqual(h.reloaded, [], hook);
    assert.deepEqual((await h.rpc("agentbox.claude.status", {})).waiting, [], hook);
    await stop();
  }
});

test("C7: an agent archived while another waiting agent is opened again is not told to go on", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await leaveWaiting(h, ["agent-1", "agent-2"]);
  const agents = (h.paseo as any).agents;
  const ref = agents.ref;
  agents.ref = (id: string) => {
    const r = ref(id);
    return {
      ...r,
      reload: async () => {
        if (id === "agent-1") await h.runHook("agent.archive.after", { agent: hookAgent("agent-2") });
        return r.reload();
      },
    };
  };
  gateway.answers.b = usage(0.1, 0.9);
  await h.rpc("agentbox.claude.check", { account: "b" });
  await settle(100);
  assert.deepEqual(h.sent, [{ id: "agent-1", text: "Continue." }]);
  await stop();
});

test("C7: a message while the check after the failed turn runs keeps the agent from waiting", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429);
  gateway.answers.b = usage(1, 0.9, 429);
  await h.rpc("agentbox.claude.check", { account: "b" });
  gateway.delayMs = 150;
  const failed = h.runHook("agent.turn.after", failedTurn());
  await settle(30);
  await h.runHook("agent.turn.before", { agent: hookAgent(), turnId: "turn-2" });
  await failed;
  gateway.delayMs = 0;
  assert.deepEqual((await h.rpc("agentbox.claude.status", {})).waiting, []);
  await stop();
});

test("C7: waiting agents stay put while automatic switching is off, and one that cannot be opened again is reported", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await leaveWaiting(h);
  h.setClaudeSettings({ autoSwitch: false });
  await settle();
  gateway.answers.b = usage(0.1, 0.9);
  await h.rpc("agentbox.claude.check", { account: "b" });
  await settle(100);
  assert.deepEqual(h.reloaded, []);
  // Switched on again, it goes on with the account that has room by now, or says it could not.
  h.fail["agent.reload"] = h.fail["agent.send"] = true;
  h.setClaudeSettings({ autoSwitch: true });
  const told = () => h.notifications.some((n) => /couldn't go on/.test(n.title));
  // Nothing but the settings change sets it off, so the test waits for it, a busy machine included.
  await until(told, "the failure is told");
  assert.deepEqual((await h.rpc("agentbox.claude.status", {})).waiting, []);
  await stop();
});

test("C8: a full account is checked again just after its reset, and a waiting agent goes on then", async () => {
  const { h, stop, clock } = start({ autoSwitch: true });
  await leaveWaiting(h);
  const resetIn = 2 * HOUR;
  const atReset = clock.dueIn().filter((ms) => Math.abs(ms - (resetIn + 30_000)) < 5_000);
  assert.ok(atReset.length >= 1, `a check 30 s after the reset: ${clock.dueIn().join(", ")}`);
  const seen = gateway.seen.length;
  gateway.answers.a = usage(0, 0.7);
  gateway.answers.b = usage(0, 0.9);
  const started = Date.now();
  clock.advance(Math.max(...atReset));
  await until(() => h.reloaded.length > 0, "the waiting agent is opened again after the check at the reset");
  // As long again as the reload took, at least 150 ms, so a second reload would show up as well.
  await waitAsLongAgain(Date.now() - started, { atLeastMs: 150 });
  assert.ok(gateway.seen.length > seen, "checked at the reset");
  assert.deepEqual(h.reloaded, ["agent-1"], "once");
  await stop();
});

test("C8: an agent opening after its account's reset, before the next round, gets a fresh check first", async () => {
  const { h, stop, clock } = start();
  gateway.answers.a = usage(1, 0.5, 429);
  await h.rpc("agentbox.claude.check", { account: "a" });
  clock.advance(2 * HOUR + MINUTE);
  gateway.answers.a = usage(0.01, 0.5);
  const seen = gateway.seen.length;
  const out = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  assert.equal(gateway.seen.length, seen + 1, "a fresh check of a");
  const status = await h.rpc("agentbox.claude.status", {});
  assert.equal(status.histories.a.at(-1).fiveHour.used, 0.01);
  await stop();
});

test("C9: no clock time is written on the daemon: usage cards and notifications say how long, the app says when", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await leaveWaiting(h);
  const full = h.notifications.find((n) => /All Claude accounts/.test(n.title));
  assert.ok(full);
  assert.doesNotMatch(full.body, /\b\d{1,2}:\d{2}\b/);
  assert.match(full.body, /\bin \d+ (h|min)\b/);
  const source = h.usageSource();
  const card = await source.fetch({ account: "a" });
  for (const d of card.details ?? []) assert.doesNotMatch(d.value, /\b\d{1,2}:\d{2}\b/, d.id);
  assert.equal(card.details.find((d: any) => d.id === "limit").value, "Limit reached");
  await stop();
});

test("a usage read of an account no longer listed fails with an RpcError naming it", async () => {
  const { h, stop } = start({ autoSwitch: true });
  await assert.rejects(h.usageSource().fetch({ account: "z" }), (error: unknown) => {
    assert.ok(error instanceof RpcError);
    assert.equal(error.text, "Claude account z is no longer listed");
    return true;
  });
  await stop();
});

const FABLE = "claude-fable-5-2";

/** Claude's refusal for one model's own weekly window, with the general windows below their limits. */
function modelRefused(): Answer {
  const answer = usage(0.15, 0.54, 429);
  answer.headers = {
    ...answer.headers,
    "anthropic-ratelimit-unified-representative-claim": "seven_day_overage_included",
    "anthropic-ratelimit-unified-7d_oi-status": "rejected",
    "anthropic-ratelimit-unified-7d_oi-utilization": "1.0",
    "anthropic-ratelimit-unified-7d_oi-reset": String(Math.round((Date.now() + 96 * HOUR) / 1000)),
  };
  return answer;
}

const modelsAsked = () =>
  gateway.seen.map((s) => `${/account\/([^/]+)/.exec(s.path)?.[1]} ${JSON.parse(s.body).model}`);

test("C10: an agent opens on an account with room for its model, though the general check finds room on its own", async () => {
  const { h, stop } = start({ autoSwitch: true });
  gateway.answers.a = usage(0.15, 0.54);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  h.agent("agent-1").model = FABLE;
  h.agent("agent-2").model = "claude-opus-5-5";
  await h.rpc("agentbox.claude.check", {});
  const fable = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(fable.env.CLAUDE_GATEWAY_ACCOUNT, "b");
  assert.ok(modelsAsked().includes(`a ${FABLE}`), "checked with the agent's model");
  const opus = await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "agent-2" }) });
  assert.equal(opus.env.CLAUDE_GATEWAY_ACCOUNT, "a", "another model is not limited there");
  await stop();
});

test("C10: a turn that fails at a model's own limit moves the agent, though the general check finds room", async () => {
  const { h, stop } = start({ autoSwitch: true });
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  const opened = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  assert.deepEqual(h.reloaded, ["agent-1"]);
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.switches.map((s: any) => [s.from, s.to]),
    [["a", "b"]],
  );
  assert.ok(status.models.a[FABLE].at(-1).rejected, "the model's check is kept and shown");
  await stop();
});

test("C10: checks with a model only for models agents use now; the general check stays the small one", async () => {
  const { h, stop } = start({ autoSwitch: true });
  h.agent("agent-1").model = FABLE;
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.seen = [];
  await h.rpc("agentbox.claude.check", {});
  assert.deepEqual(
    new Set(modelsAsked()),
    new Set(["a claude-haiku-5-5", "b claude-haiku-5-5", `a ${FABLE}`, `b ${FABLE}`]),
  );
  await h.runHook("agent.archive.after", { agent: hookAgent() });
  gateway.seen = [];
  await h.rpc("agentbox.claude.check", {});
  assert.deepEqual(
    new Set(modelsAsked()),
    new Set(["a claude-haiku-5-5", "b claude-haiku-5-5"]),
    "no agent uses it any more",
  );
  await stop();
});

test("C11: a full account is checked in every round, and its project stays on the account it was moved to when the one left has room again, also after a restart", async () => {
  const { h, stop, clock, dataDir } = start({ autoSwitch: true, probe: true });
  const statusNow = () => h.rpc("agentbox.claude.status", {});
  await until(async () => {
    const s = await statusNow();
    return !s.checking && s.histories.a.length > 0 && s.histories.b.length > 0;
  }, "the round at start has checked both accounts");
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429);
  await h.runHook("agent.turn.after", failedTurn());
  assert.deepEqual(h.reloaded, ["agent-1"]);
  // Reset early, long before the reset the refusal named.
  gateway.answers.a = usage(0.02, 0.7);
  gateway.seen = [];
  // The next timed round, ten minutes on.
  clock.advance(11 * MINUTE);
  await until(async () => !(await statusNow()).checking, "the round has ended");
  assert.ok(modelsAsked().includes("a claude-haiku-5-5"), "the full account is checked in the round");
  const reopened = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(reopened.env.CLAUDE_GATEWAY_ACCOUNT, "b", "it stays on b");
  const other = await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "agent-2" }) });
  assert.equal(other.env.CLAUDE_GATEWAY_ACCOUNT, "b", "a new agent of its project gets b too");
  const elsewhere = await h.runHook("agent.open.before", {
    request: claudeOpen({ agentId: "agent-3", workspaceId: "ws-b" }),
  });
  assert.equal(elsewhere.env.CLAUDE_GATEWAY_ACCOUNT, "a", "one of another project the active one");
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.agents.map((a: any) => [a.id, a.account, a.expected]),
    [
      ["agent-1", "b", "b"],
      ["agent-2", "b", "b"],
      ["agent-3", "a", "a"],
    ],
  );
  await stop();

  const second = start({ autoSwitch: true }, { dataDir });
  await second.h.rpc("agentbox.claude.check", {});
  for (const agentId of ["agent-1", "agent-4"])
    assert.equal(
      accountOf(await second.h.runHook("agent.open.before", { request: claudeOpen({ agentId }) })),
      "b",
      `${agentId} after the restart`,
    );
  await second.h.rpc("agentbox.claude.back", { projectId: "prj-a" });
  assert.equal(
    accountOf(await second.h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) })),
    "a",
    "put back",
  );
  await second.stop();
});

test("a failed check with an agent's model names the account and the model, each whole, in its log line", async () => {
  const { h, stop, logs } = start(
    {},
    {
      plugin: (server, deps) =>
        createPlugin(server, {
          ...deps,
          claudeProbe: () => Promise.reject(new Error("the gateway did not answer")),
        }),
    },
  );
  h.agent("agent-1").model = FABLE;
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await stop();
  assert.ok(
    logs.includes(`could not check Claude account a with ${FABLE} before agent agent-1 opens: error (Error)`),
    `the log names the account and the model: ${logs.join(" | ")}`,
  );
});

test("C10: the usage card shows further windows, and a model at its own limit", async () => {
  const { h, stop } = start({ autoSwitch: true });
  h.agent("agent-1").model = FABLE;
  gateway.answers.a = { ...usage(0.15, 0.54) };
  gateway.answers.a.headers = {
    ...gateway.answers.a.headers,
    "anthropic-ratelimit-unified-7d_oi-utilization": "0.8",
    "anthropic-ratelimit-unified-7d_oi-reset": String(Math.round((Date.now() + 96 * HOUR) / 1000)),
  };
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await h.rpc("agentbox.claude.check", {});
  const report = await h.usageSource().fetch({ account: "a" });
  assert.deepEqual(
    report.windows.map((w: any) => [w.id, w.label, w.usedPct, w.durationSeconds]),
    [
      ["five_hour", "5-hour", 15, 18000],
      ["weekly", "Weekly", 54, 604800],
      ["window_7d_oi", "Weekly limit (oi)", 80, 604800],
    ],
  );
  assert.ok(report.details.some((d: any) => d.label === FABLE && d.value === "Limit reached" && d.tone === "danger"));
  await stop();
});

test("C10: a Paseo that cannot say an agent's model still gives the agent its account", async () => {
  const { h, stop } = start({ autoSwitch: true });
  const agents = (h.paseo as any).agents;
  const ref = agents.ref;
  agents.ref = (id: string) => ({ ...ref(id), refresh: undefined });
  await h.rpc("agentbox.claude.check", {});
  const opened = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  await stop();
});

test("C7: an agent waiting at its model's own limit stays waiting after a restart while only the general check finds room, and goes on once a round's check with its model does", async () => {
  // a has room by the general check but refuses the agent's model; b is full for every model.
  gateway.answers.a = usage(0.15, 0.54);
  gateway.answers.b = usage(1, 0.9, 429);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  const first = start({ autoSwitch: true });
  first.h.agent("agent-1").model = FABLE;
  await first.h.rpc("agentbox.claude.check", {});
  const opened = await first.h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  await first.h.runHook("agent.turn.after", failedTurn());
  assert.deepEqual(
    (await first.h.rpc("agentbox.claude.status", {})).waiting.map((w: any) => w.agentId),
    ["agent-1"],
  );
  await first.stop();

  const second = start({ autoSwitch: true, probe: true }, { dataDir: first.dataDir });
  second.h.agent("agent-1").model = FABLE;
  gateway.seen = [];
  // Checks every account now, and returns once the waiting agents have been judged.
  await second.h.rpc("agentbox.claude.check", {});
  assert.deepEqual(second.h.reloaded, [], "the general check's room is not room for its model");
  assert.ok(modelsAsked().includes(`a ${FABLE}`), "checked with the waiting agent's model");
  await until(async () => !(await second.h.rpc("agentbox.claude.status", {})).checking, "the round at start has ended");
  // The model's window is reset early, long before the reset the refusal named.
  gateway.modelAnswers[`a ${FABLE}`] = usage(0.15, 0.54);
  // The next timed round, ten minutes on.
  second.clock.advance(11 * MINUTE);
  await until(() => second.h.reloaded.length > 0, "the waiting agent is opened again after the round");
  assert.deepEqual(second.h.reloaded, ["agent-1"]);
  assert.deepEqual(second.h.sent, [{ id: "agent-1", text: "Continue." }]);
  await second.stop();
});

test("C11: two agents of a project that stop at once move it once, and the next open of each gets the same account", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  gateway.answers.c = usage(0.6, 0.6);
  await h.rpc("agentbox.claude.check", {});
  const both = ["agent-1", "agent-2"];
  for (const agentId of both) await h.runHook("agent.open.before", { request: claudeOpen({ agentId }) });
  gateway.answers.a = usage(1, 1, 429);
  await Promise.all(both.map((agentId) => h.runHook("agent.turn.after", failedTurn(agentId))));
  await moveRecorded(h, 2);
  const { switches, places } = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(switches.map((s: any) => [s.agentId, s.from, s.to]).sort(), [
    ["agent-1", "a", "b"],
    ["agent-2", "a", "b"],
  ]);
  assert.deepEqual(
    places.map((p: any) => [p.projectId, p.account, p.from]),
    [["prj-a", "b", "a"]],
  );
  for (const agentId of both) {
    assert.equal(recordOf(run.dataDir, agentId).override, "null", "no move of its own");
    const out = await h.runHook("agent.open.before", { request: claudeOpen({ agentId, reason: "refresh" }) });
    assert.equal(accountOf(out), "b");
  }
  await run.stop();
});

test("C11: after a restart, a move made at a model's own limit stays when a round's check with that model finds room on the account left, for its agent alone, until that closes", async () => {
  const first = start({ autoSwitch: true });
  first.h.agent("agent-1").model = FABLE;
  await first.h.rpc("agentbox.claude.check", {});
  await first.h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await first.h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(first.h);
  assert.deepEqual(
    (await first.h.rpc("agentbox.claude.status", {})).switches.map((s: any) => [s.from, s.to]),
    [["a", "b"]],
  );
  await first.stop();

  const second = start({ autoSwitch: true, probe: true }, { dataDir: first.dataDir });
  second.h.agent("agent-1").model = FABLE;
  await until(async () => !(await second.h.rpc("agentbox.claude.status", {})).checking, "the round at start has ended");
  // The model's window on a is reset early; the agent has not opened since the restart.
  gateway.modelAnswers[`a ${FABLE}`] = usage(0.15, 0.54);
  gateway.seen = [];
  // The next timed round, ten minutes on.
  second.clock.advance(11 * MINUTE);
  await until(async () => !(await second.h.rpc("agentbox.claude.status", {})).checking, "the round has ended");
  assert.ok(modelsAsked().includes(`a ${FABLE}`), "the round checks the account left with the model of the move");
  gateway.seen = [];
  const reopened = await second.h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(accountOf(reopened), "b", "it stays on b");
  assert.equal(
    accountOf(await second.h.runHook("agent.open.before", { request: claudeOpen({ agentId: "agent-2" }) })),
    "a",
    "its project is not moved",
  );
  await second.h.runHook("agent.close.after", { agent: hookAgent("agent-1") });
  assert.equal(accountOf(await second.h.runHook("agent.open.before", { request: claudeOpen() })), "a", "closed");
  await second.stop();
});

/** Rewrites the moves of a data folder as 1.0.0 kept them: of each agent alone, and without the order they were made under. */
function withoutOrder(dataDir: string): void {
  const file = join(dataDir, "claude-accounts.json");
  const record = JSON.parse(readFileSync(file, "utf8"));
  for (const override of Object.values(record.overrides) as Array<Record<string, unknown>>) {
    delete override.order;
    delete override.own;
    delete override.fixed;
    delete override.projectId;
  }
  writeFileSync(file, JSON.stringify(record));
  rmSync(join(dataDir, "claude-places.json"), { force: true });
}

test("C11: after the update, a move from before there were orders ends once a round's check with that model finds room on the account left", async () => {
  const first = start({ autoSwitch: true });
  first.h.agent("agent-1").model = FABLE;
  await first.h.rpc("agentbox.claude.check", {});
  await first.h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await first.h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(first.h);
  assert.deepEqual(
    (await first.h.rpc("agentbox.claude.status", {})).switches.map((s: any) => [s.from, s.to]),
    [["a", "b"]],
  );
  await first.stop();
  withoutOrder(first.dataDir);

  const second = start({ autoSwitch: true, probe: true }, { dataDir: first.dataDir });
  second.h.agent("agent-1").model = FABLE;
  await until(async () => !(await second.h.rpc("agentbox.claude.status", {})).checking, "the round at start has ended");
  // The model's window on a is reset early; the agent has not opened since the restart.
  gateway.modelAnswers[`a ${FABLE}`] = usage(0.15, 0.54);
  gateway.seen = [];
  // The next timed round, ten minutes on.
  second.clock.advance(11 * MINUTE);
  await until(async () => !(await second.h.rpc("agentbox.claude.status", {})).checking, "the round has ended");
  assert.ok(modelsAsked().includes(`a ${FABLE}`), "the round checks the account left with the model of the move");
  gateway.seen = [];
  const reopened = await second.h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(reopened.env.CLAUDE_GATEWAY_ACCOUNT, "a", "back on its usual account");
  assert.ok(!modelsAsked().includes(`a ${FABLE}`), "the round's check decided, not one at the open");
  await second.stop();
});

test("C10: a turn that fails at a model's own limit, the model known only then, has the other accounts checked with it before a move", async () => {
  // Both accounts have room by the general check, and both refuse the agent's model.
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  gateway.modelAnswers[`b ${FABLE}`] = modelRefused();
  const { h, stop } = start({ autoSwitch: true });
  // At the open Paseo names an alias, which names no model to check with.
  h.agent("agent-1").model = "opus";
  await h.rpc("agentbox.claude.check", {});
  const opened = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  h.agent("agent-1").model = FABLE;
  gateway.seen = [];
  await h.runHook("agent.turn.after", failedTurn());
  assert.ok(modelsAsked().includes(`b ${FABLE}`), "the account it could move to is checked with its model");
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(status.switches, [], "not moved to an account full for its model");
  assert.deepEqual(
    status.waiting.map((w: any) => w.agentId),
    ["agent-1"],
  );
  assert.deepEqual(h.reloaded, []);
  await stop();
});

test("C8: a turn that fails at a model's own limit moves the agent to an account whose limit for that model ended since its check, once a check with the model finds room", async () => {
  const { h, stop, clock } = start({ autoSwitch: true });
  h.agent("agent-1").model = FABLE;
  // b refuses the agent's model at its open, until a reset five minutes later.
  const refused = modelRefused();
  refused.headers = {
    ...refused.headers,
    "anthropic-ratelimit-unified-7d_oi-reset": String(Math.round((clock.clock.wall().getTime() + 5 * MINUTE) / 1000)),
  };
  gateway.modelAnswers[`b ${FABLE}`] = refused;
  await h.rpc("agentbox.claude.check", {});
  const opened = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  assert.ok(modelsAsked().includes(`b ${FABLE}`));
  // b's reset has passed and it has room for the model now; a refuses it.
  clock.advance(10 * MINUTE);
  gateway.modelAnswers[`b ${FABLE}`] = usage(0.2, 0.3);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  gateway.seen = [];
  await h.runHook("agent.turn.after", failedTurn());
  assert.ok(modelsAsked().includes(`b ${FABLE}`), "b is checked with the model again");
  await moveRecorded(h);
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.switches.map((s: any) => [s.from, s.to]),
    [["a", "b"]],
  );
  assert.deepEqual(status.waiting, []);
  assert.deepEqual(h.reloaded, ["agent-1"]);
  await stop();
});

test("C8: a failed check with a waiting agent's model leaves its model's limit standing: the agent waits, and the account is checked with the model just after the reset the refusal named", async () => {
  const { h, stop, clock } = start({ autoSwitch: true });
  // a has room by the general check but refuses the agent's model; b is full for every model.
  gateway.answers.a = usage(0.15, 0.54);
  gateway.answers.b = usage(1, 0.9, 429);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await h.runHook("agent.turn.after", failedTurn());
  const waiting = async () => (await h.rpc("agentbox.claude.status", {})).waiting.map((w: any) => w.agentId);
  assert.deepEqual(await waiting(), ["agent-1"]);
  // The next check with the model fails: Anthropic is overloaded.
  gateway.modelAnswers[`a ${FABLE}`] = { status: 529, headers: { "request-id": "req_0123456789" } };
  await h.rpc("agentbox.claude.check", { account: "a" });
  assert.deepEqual(h.reloaded, [], "a failed check is no room for the model");
  assert.deepEqual(await waiting(), ["agent-1"]);
  const resetIn = 96 * HOUR;
  const atReset = clock.dueIn().filter((ms) => Math.abs(ms - (resetIn + 30_000)) < 5_000);
  assert.ok(atReset.length >= 1, `a check with the model 30 s after the reset: ${clock.dueIn().join(", ")}`);
  gateway.modelAnswers[`a ${FABLE}`] = usage(0.15, 0.54);
  gateway.seen = [];
  clock.advance(Math.max(...atReset));
  await until(() => modelsAsked().includes(`a ${FABLE}`), "a is checked with the model at the reset");
  await stop();
});

test("C8: a run of failed checks with a waiting agent's model, longer than the checks kept, leaves its model's limit standing and the check just after its reset planned", async () => {
  const { h, stop, clock } = start({ autoSwitch: true });
  // a has room by the general check but refuses the agent's model; b is full for every model.
  gateway.answers.a = usage(0.15, 0.54);
  gateway.answers.b = usage(1, 0.9, 429);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await h.runHook("agent.turn.after", failedTurn());
  // Anthropic is overloaded for the model for a while: every check with it fails.
  gateway.modelAnswers[`a ${FABLE}`] = { status: 529, headers: { "request-id": "req_0123456789" } };
  for (let i = 0; i < 13; i++) {
    // b stays full all the while: each of its checks, also the one just after the reset it named, finds a new limit.
    gateway.answers.b = usage(1, 0.9, 429, clock.clock.wall().getTime() + 10 * MINUTE);
    clock.advance(10 * MINUTE);
    await h.rpc("agentbox.claude.check", { account: "a" });
  }
  const status = await h.rpc("agentbox.claude.status", {});
  assert.equal(status.models.a[FABLE].at(-1).error, "anthropic", "the failed checks are kept");
  assert.deepEqual(
    status.waiting.map((w: any) => w.agentId),
    ["agent-1"],
  );
  assert.deepEqual(h.reloaded, []);
  const report = await h.usageSource().fetch({ account: "a" });
  assert.ok(
    report.details.some((d: any) => d.label === FABLE && d.value === "Limit reached"),
    "the card still shows the model's limit",
  );
  // The reset the refusal named, 96 hours after it, from now: the clock has moved on by the 13 checks since.
  const resetIn = 96 * HOUR - 13 * 10 * MINUTE;
  const atReset = clock.dueIn().filter((ms) => Math.abs(ms - (resetIn + 30_000)) < 5_000);
  assert.ok(atReset.length >= 1, `a check with the model 30 s after the reset: ${clock.dueIn().join(", ")}`);
  await stop();
});

test("C8: a run of failed general checks, longer than the checks kept, leaves the account's limit standing and the check just after its reset planned", async () => {
  const { h, stop, clock } = start({ autoSwitch: true });
  // a is refused at its weekly limit; then the gateway answers every check of a with an error for a while.
  gateway.answers.a = usage(0.5, 1, 429);
  await h.rpc("agentbox.claude.check", { account: "a" });
  gateway.answers.a = { status: 529, headers: { "request-id": "req_0123456789" } };
  for (let i = 0; i < 49; i++) {
    clock.advance(10 * MINUTE);
    await h.rpc("agentbox.claude.check", { account: "a" });
  }
  const history = (await h.rpc("agentbox.claude.status", {})).histories.a;
  assert.equal(history.length, 48, "no more checks kept than before");
  assert.equal(history.at(-1).error, "anthropic", "the failed checks are kept");
  assert.ok(history[0].kind === "ok" && history[0].rejected, "the refusal is kept");
  // b has room: a new agent whose account is a gets b.
  await h.rpc("agentbox.claude.check", { account: "b" });
  const out = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "b", "a is still at its limit");
  // The reset the refusal named, 72 hours after it, from now: the clock has moved on by the 49 checks since.
  const resetIn = 72 * HOUR - 49 * 10 * MINUTE;
  const atReset = clock.dueIn().filter((ms) => Math.abs(ms - (resetIn + 30_000)) < 5_000);
  assert.ok(atReset.length >= 1, `a check 30 s after the reset: ${clock.dueIn().join(", ")}`);
  await stop();
});

test("C8: an account at its limit whose newest check failed: Paseo's usage card and the open warning tell the failure beside the limit", async () => {
  const { h, stop } = start();
  gateway.answers.a = usage(0.5, 1, 429);
  await h.rpc("agentbox.claude.check", { account: "a" });
  gateway.answers.a = { status: 401, headers: { "request-id": "r" } };
  await h.rpc("agentbox.claude.check", { account: "a" });
  const out = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "a", "switching is off: the agent keeps its account");
  assert.equal(
    h.notifications.filter((n) => /token no longer works/.test(n.title)).length,
    1,
    "the open warning about the failed check",
  );
  const card = await h.usageSource().fetch({ account: "a" });
  assert.equal(card.status, "error");
  assert.match(
    card.error,
    /^Limit reached, free again in \d+ days?\b.*\. Claude no longer accepts this account's token\./,
  );
  assert.equal(card.retryAt, undefined, "Paseo asks again, so the card changes once a check answers");
  await stop();
});

test("C8: an account at its limit whose newest check failed long ago: no warning at an open, as without the limit", async () => {
  const { h, stop, clock } = start();
  gateway.answers.a = usage(0.5, 1, 429);
  await h.rpc("agentbox.claude.check", { account: "a" });
  gateway.answers.a = { status: 401, headers: { "request-id": "r" } };
  await h.rpc("agentbox.claude.check", { account: "a" });
  // Timed checks are off: nothing checks a again for five hours.
  clock.advance(5 * HOUR);
  const out = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(out.env.CLAUDE_GATEWAY_ACCOUNT, "a", "switching is off: the agent keeps its account");
  assert.deepEqual(
    h.notifications.filter((n) => /token no longer works/.test(n.title)),
    [],
    "no warning about a five-hour-old check",
  );
  await stop();
});

test("C7: a waiting agent goes on with an account only once a check with its model finds room there, not by the general check alone", async () => {
  // a refuses the agent's model; b is full, and its check with the model fails.
  gateway.answers.a = usage(0.15, 0.54);
  gateway.answers.b = usage(1, 0.9, 429);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  gateway.modelAnswers[`b ${FABLE}`] = { status: 529, headers: { "request-id": "req_0123456789" } };
  const { h, stop } = start({ autoSwitch: true });
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  const opened = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  await h.runHook("agent.turn.after", failedTurn());
  const waiting = async () => (await h.rpc("agentbox.claude.status", {})).waiting.map((w: any) => w.agentId);
  assert.deepEqual(await waiting(), ["agent-1"]);
  // b is reset early: the general check finds room, the check with the model still fails.
  gateway.answers.b = usage(0.2, 0.3);
  await h.rpc("agentbox.claude.check", { account: "b" });
  assert.deepEqual(h.reloaded, [], "the general check's room is not room for its model");
  assert.deepEqual(await waiting(), ["agent-1"]);
  // A check with the model finds room on b: the agent goes on.
  gateway.modelAnswers[`b ${FABLE}`] = usage(0.2, 0.3);
  await h.rpc("agentbox.claude.check", { account: "b" });
  assert.deepEqual(h.reloaded, ["agent-1"]);
  assert.deepEqual(h.sent, [{ id: "agent-1", text: "Continue." }]);
  await stop();
});

test("C11: a move off an account at its 5-hour limit and its model's own holds until the model's reset, not the 5-hour one; the agent is not moved again", async () => {
  const { h, stop, clock } = start({ autoSwitch: true });
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  const opened = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  // a's 5-hour window is full for two hours, and its window for the agent's model for four days.
  gateway.answers.a = usage(1, 0.7, 429);
  const both = modelRefused();
  both.headers = {
    ...both.headers,
    "anthropic-ratelimit-unified-5h-utilization": "1",
    "anthropic-ratelimit-unified-7d-utilization": "0.7",
  };
  gateway.modelAnswers[`a ${FABLE}`] = both;
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  assert.deepEqual(h.reloaded, ["agent-1"]);
  const reloaded = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(reloaded.env.CLAUDE_GATEWAY_ACCOUNT, "b");
  // The 5-hour window resets; the model's own is still full.
  clock.advance(2 * HOUR + MINUTE);
  gateway.answers.a = usage(0.02, 0.7);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await h.rpc("agentbox.claude.check", {});
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.agents.map((a: any) => [a.id, a.account, a.expected]),
    [["agent-1", "b", "b"]],
    "the move holds",
  );
  const reopened = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(reopened.env.CLAUDE_GATEWAY_ACCOUNT, "b");
  const after = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    after.switches.map((s: any) => [s.from, s.to, s.reason]),
    [["a", "b", "limit"]],
    "one move, one entry",
  );
  assert.equal(
    h.notifications.filter((n) => /moved to Claude account|opens with Claude account|Second/.test(n.title)).length,
    1,
    "one notice",
  );
  await stop();
});

test("C7: automatic switching turned off while a waiting agent's account is checked with its model keeps the agent waiting: not opened again, not told to go on", async () => {
  let switchOff = false;
  const run = start(
    { autoSwitch: true },
    {
      // Another app turns automatic switching off while the resume's check with the agent's model runs.
      awaited: async (step) => {
        if (step !== "resume: check the account" || !switchOff) return;
        switchOff = false;
        await changeSettings(run, { autoSwitch: false });
      },
    },
  );
  const { h, logs } = run;
  /** The plugin's wall clock, which the answers of the gateway reset from. */
  const wall = () => run.clock.clock.wall().getTime();
  gateway.answers = { a: usage(0.4, 0.6, 200, wall()), b: usage(0.2, 0.3, 200, wall()) };
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429, wall());
  gateway.answers.b = usage(1, 0.9, 429, wall());
  // b's checks with the agent's model fail while it waits: they tell nothing of its limit.
  gateway.modelAnswers[`b ${FABLE}`] = { status: 529 };
  await h.rpc("agentbox.claude.check", { account: "b" });
  await h.runHook("agent.turn.after", failedTurn());
  const waiting = async () =>
    (await h.rpc("agentbox.claude.status", {})).waiting.map((w: { agentId: string }) => w.agentId);
  assert.deepEqual(await waiting(), ["agent-1"], "the agent waits");
  // The owner makes b the active account while the agent waits; b is still full.
  await changeSettings(run, { activeAccount: "b" });
  // Later b's limits have ended: its general check finds room, so the resume checks it with the agent's model.
  run.clock.advance(2 * HOUR + MINUTE);
  gateway.answers.b = usage(0.01, 0.9, 200, wall());
  gateway.modelAnswers[`b ${FABLE}`] = usage(0.01, 0.9, 200, wall());
  gateway.answers.a = usage(1, 0.7, 429, wall());
  switchOff = true;
  await h.usageSource().fetch({ account: "b" });
  // A check from the page answers once the resumes its checks set off have ended.
  await until(() => !switchOff, "the resume checks b with the agent's model");
  await h.rpc("agentbox.claude.check", { account: "a" });
  assert.equal(h.claudeSettings().autoSwitch, false);
  assert.deepEqual(h.reloaded, [], "not opened again");
  assert.deepEqual(h.sent, [], "not told to go on");
  assert.deepEqual(await waiting(), ["agent-1"], "still waiting");
  assert.ok(!logs.some((l) => /goes on/.test(l)), `no log line says it goes on: ${logs.join(" | ")}`);
  await run.stop();
});

test("C16: automatic switching turned off by a change whose settings read fails sets no waiting agent going", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  const wall = () => run.clock.clock.wall().getTime();
  gateway.answers = { a: usage(0.4, 0.6, 200, wall()), b: usage(0.2, 0.3, 200, wall()) };
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429, wall());
  gateway.answers.b = usage(1, 0.9, 429, wall());
  gateway.modelAnswers[`b ${FABLE}`] = { status: 529 };
  await h.rpc("agentbox.claude.check", { account: "b" });
  await h.runHook("agent.turn.after", failedTurn());
  await changeSettings(run, { activeAccount: "b" });
  // b has room by its general check; its check with the agent's model still fails, so the agent waits on.
  run.clock.advance(2 * HOUR + MINUTE);
  gateway.answers.b = usage(0.01, 0.9, 200, wall());
  const started = Date.now();
  await h.rpc("agentbox.claude.check", { account: "b" });
  const checkedIn = Date.now() - started;
  assert.deepEqual(h.reloaded, []);
  // The round made as the agent waits (C7) finds no more, and the next one is not due yet.
  gateway.seen = [];
  run.clock.advance(9 * MINUTE);
  await until(
    async () => modelsAsked().includes(`b ${FABLE}`) && !(await h.rpc("agentbox.claude.status", {})).checking,
    "the round has checked b with the model",
  );
  run.clock.advance(9 * MINUTE);
  // By now a check with the model would find room, and the change that turns switching off cannot be read.
  gateway.modelAnswers[`b ${FABLE}`] = usage(0.01, 0.9, 200, wall());
  h.fail["settings.read"] = true;
  const unread = () => run.logs.some((l) => l.includes("could not read the Claude accounts settings"));
  await changeSettings(run, { autoSwitch: false });
  await until(unread, "the change could not be read");
  // Longer than the resume of an agent would take: its check with the model, as the check measured above.
  await waitAsLongAgain(checkedIn, { times: 2, atLeastMs: 150 });
  assert.deepEqual(h.reloaded, [], "not opened again");
  h.fail["settings.read"] = false;
  const reads = run.settingsReads();
  run.clock.advance(SETTINGS_RETRY_MS);
  await until(() => run.settingsReads() > reads, "the settings are read again");
  // A check from the page answers once the resumes it set off have ended.
  await h.rpc("agentbox.claude.check", { account: "a" });
  assert.deepEqual(h.reloaded, [], "nor once the settings are read");
  assert.deepEqual(h.sent, []);
  await run.stop();
});

test("C16: after a restart whose first settings read fails, a waiting agent goes on at its account's reset all the same", async () => {
  const first = start({ autoSwitch: true });
  await leaveWaiting(first.h);
  await first.stop();

  const second = start({ autoSwitch: true }, { dataDir: first.dataDir });
  // Right at the start, with no await before: the plugin has not read its settings yet.
  second.h.fail["settings.read"] = true;
  second.h.agent("agent-1");
  const unread = () => second.logs.some((l) => l.includes("could not read the Claude accounts settings"));
  await until(unread, "the settings could not be read");
  // The first call hands the plugin Paseo's handle, which opening an agent again needs.
  await second.h.rpc("agentbox.claude.status", {});
  // Both accounts' limits end in 2 h; the check comes 30 s later, and the retry's time has passed by then.
  const atReset = (ms: number) => Math.abs(ms - (2 * HOUR + 30_000 - SETTINGS_RETRY_MS)) < 5_000;
  second.h.fail["settings.read"] = false;
  second.clock.advance(SETTINGS_RETRY_MS);
  await until(() => second.clock.dueIn().some(atReset), "the check after the reset is planned");
  gateway.answers.a = usage(0, 0.7);
  gateway.answers.b = usage(0, 0.9);
  second.clock.advance(2 * HOUR + MINUTE);
  await until(() => second.h.reloaded.length > 0, "the waiting agent is opened again after its account's reset");
  assert.deepEqual(second.h.reloaded, ["agent-1"]);
  await second.stop();
});

test("C10: a waiting agent goes on with the account its log names, also when it opens with no model known: its move is kept for that open", async () => {
  gateway.answers.a = usage(0.15, 0.54);
  gateway.answers.b = usage(1, 0.9, 429);
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  const first = start({ autoSwitch: true });
  first.h.agent("agent-1").model = FABLE;
  await first.h.rpc("agentbox.claude.check", {});
  const opened = await first.h.runHook("agent.open.before", { request: claudeOpen() });
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a");
  await first.h.runHook("agent.turn.after", failedTurn());
  assert.deepEqual(
    (await first.h.rpc("agentbox.claude.status", {})).waiting.map((w: { agentId: string }) => w.agentId),
    ["agent-1"],
  );
  await first.stop();

  // After a restart b has room for every model; a still refuses the agent's model.
  gateway.answers.b = usage(0.2, 0.3);
  const second = start({ autoSwitch: true }, { dataDir: first.dataDir });
  const agents = second.h.paseo.agents;
  const ref = agents.ref;
  const openedWith: string[] = [];
  second.h.agent("agent-1");
  let opens = false;
  agents.ref = (id: string) => {
    const r = ref(id);
    return {
      ...r,
      // Paseo does not say the agent's model at its open again.
      refresh: async () => (opens ? (null as never) : r.refresh()),
      // Opening an agent again runs the open hook.
      reload: async () => {
        opens = true;
        const o = await second.h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
        openedWith.push(o.env.CLAUDE_GATEWAY_ACCOUNT);
        return r.reload();
      },
    };
  };
  await second.h.rpc("agentbox.claude.check", {});
  await until(() => second.h.sent.length > 0, "the waiting agent is told to go on");
  assert.ok(
    second.logs.some((l) => l.includes("agent agent-1 goes on with Claude account b")),
    `the log names b: ${second.logs.join(" | ")}`,
  );
  assert.deepEqual(openedWith, ["b"], "it opens on b");
  await second.stop();
});

/**
 * The names of the steps of the decisions about an agent in server/claude-accounts.ts: the first argument of each
 * call of `step`, through which every await of `onTurnFailed`, `resumeWaiting`, `accountForOpen` and `goOn` goes
 * (the source check of C12 in test/claude.model.test.ts sees to it).
 */
function stepNames(): string[] {
  const file = join(import.meta.dirname, "..", "server", "claude-accounts.ts");
  const source = parseSource(file, readFileSync(file, "utf8"));
  const names = nodesIn(source)
    .filter(
      (n): n is ts.CallExpression =>
        ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "step",
    )
    .map((call) => call.arguments[0])
    .filter((arg): arg is ts.StringLiteral => arg !== undefined && ts.isStringLiteral(arg))
    .map((arg) => arg.text);
  return [...new Set(names)];
}

/**
 * What one agent's record holds, as the data folder has it: its move, its moves recorded and those that went on,
 * whether it waits.
 */
function recordOf(dataDir: string, agentId: string) {
  const read = (name: string): any => {
    try {
      return JSON.parse(readFileSync(join(dataDir, name), "utf8"));
    } catch {
      return null;
    }
  };
  const accounts = read("claude-accounts.json");
  return {
    override: JSON.stringify(accounts?.overrides?.[agentId] ?? null),
    switches: ((accounts?.switches ?? []) as Array<{ agentId: string }>).filter((s) => s.agentId === agentId).length,
    continued: ((accounts?.switches ?? []) as Array<{ agentId: string; continued: boolean | null }>).filter(
      (s) => s.agentId === agentId && s.continued === true,
    ).length,
    waiting: agentId in (read("claude-waiting.json") ?? {}),
  };
}

/**
 * What the test changes after one step of a decision: what the decision read, or what it may do. `archive` is an
 * archive of the open agent as Paseo 0.21.2 sends it (agent.archive.after, then agent.close.after as it closes the
 * agent); `reopened` closes the agent and writes to it, so it runs one turn again (Paseo opens it for the message;
 * that open's own account decision is the open's flow below), which leaves as many turns as before.
 */
type Change = "settings" | "message" | "stop" | "archive" | "reopened";

/**
 * One decision about an agent, from its scene on: `setup` leaves nothing under way, `act` sets the decision off,
 * and `done` says, from the steps reached, when what it set off has ended (a move's reopening runs after the
 * hook's answer). `act` answers the account the agent opens with, for an open. `own` names the steps of this
 * decision, after which the test makes its changes (the checks it makes set off resumes of their own); a
 * message to the agent, its archive or its close ends the decision unless `agentChangeStops` is false (an open
 * gets its account all the same).
 */
interface Flow {
  name: string;
  agentId: string;
  own: (step: string) => boolean;
  agentChangeStops: boolean;
  /** The agent's wait is over by what Paseo says of it, so it may leave the list whatever changed. */
  waitOver?: true;
  setup: (run: ReturnType<typeof start>) => Promise<void>;
  /** `pass` moves the plugin's clock on. */
  act: (run: ReturnType<typeof start>, pass: (ms: number) => void) => Promise<string | null>;
  done: (steps: readonly string[]) => boolean;
}

const FLOWS: Flow[] = [
  {
    // a full, b with room: agent-1 is moved to b, opened again and told to go on.
    name: "a failed turn that moves the agent",
    agentId: "agent-1",
    own: (step) => /^(turn|go on): /.test(step),
    agentChangeStops: true,
    setup: async ({ h }) => {
      h.agent("agent-1").model = FABLE;
      await h.rpc("agentbox.claude.check", {});
      await h.runHook("agent.open.before", { request: claudeOpen() });
      // The turn that fails is one Paseo started, as every turn: the agent has a turn before the decision.
      await h.runHook("agent.turn.before", { agent: hookAgent(), turnId: "turn-1" });
      gateway.answers.a = usage(1, 0.7, 429);
    },
    act: async ({ h }) => {
      await h.runHook("agent.turn.after", failedTurn());
      return null;
    },
    done: (steps) => !steps.includes("turn: move") || steps.includes("turn: record the switch"),
  },
  {
    // Every account full: agent-1 waits.
    name: "a failed turn that leaves the agent waiting",
    agentId: "agent-1",
    own: (step) => /^(turn|go on): /.test(step),
    agentChangeStops: true,
    setup: async ({ h }) => {
      h.agent("agent-1").model = FABLE;
      await h.rpc("agentbox.claude.check", {});
      await h.runHook("agent.open.before", { request: claudeOpen() });
      await h.runHook("agent.turn.before", { agent: hookAgent(), turnId: "turn-1" });
      gateway.answers.a = usage(1, 0.7, 429);
      gateway.answers.b = usage(1, 0.9, 429);
      await h.rpc("agentbox.claude.check", { account: "b" });
    },
    act: async ({ h }) => {
      await h.runHook("agent.turn.after", failedTurn());
      return null;
    },
    done: () => true,
  },
  ...(["a resume", "a resume whose reopening fails", "a resume of an agent written to unseen"] as const).map(
    (name): Flow => ({
      // agent-1 waits on a, which refuses its model; b's limit ends, and a check with the model finds room there.
      name,
      agentId: "agent-1",
      own: (step) => /^(resume|go on): /.test(step),
      agentChangeStops: true,
      ...(name === "a resume of an agent written to unseen" ? { waitOver: true } : {}),
      setup: async ({ h, clock }) => {
        h.agent("agent-1").model = FABLE;
        gateway.answers.a = usage(0.15, 0.54);
        gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
        gateway.answers.b = usage(1, 0.9, 429);
        gateway.modelAnswers[`b ${FABLE}`] = { status: 529 };
        await h.rpc("agentbox.claude.check", {});
        await h.runHook("agent.open.before", { request: claudeOpen() });
        await h.runHook("agent.turn.before", { agent: hookAgent(), turnId: "turn-1" });
        await h.runHook("agent.turn.after", failedTurn());
        assert.ok(recordOf(join(h.dir, DATA), "agent-1").waiting, "agent-1 waits");
        gateway.answers.b = usage(0.01, 0.3);
        gateway.modelAnswers[`b ${FABLE}`] = usage(0.01, 0.3);
        if (name === "a resume whose reopening fails") h.fail["agent.reload"] = h.fail["agent.send"] = true;
        // No hook told the plugin of it, as while it is off.
        if (name === "a resume of an agent written to unseen")
          h.agent("agent-1").lastUserMessageAt = new Date(clock.clock.wall().getTime() + 1).toISOString();
      },
      act: async ({ h }, pass) => {
        // A quarter of an hour on, Paseo's usage card checks b again: b's limit has ended, and the resume checks it
        // with the agent's model. A check from the page answers once the resumes they set off have ended.
        pass(15 * MINUTE);
        await h.usageSource().fetch({ account: "b" });
        await h.rpc("agentbox.claude.check", { account: "a" });
        return null;
      },
      done: () => true,
    }),
  ),
  ...(["an open", "an open whose own check finds the limit"] as const).map((name): Flow => ({
    // a full: agent-2 opens on b instead.
    name,
    agentId: "agent-2",
    own: (step) => /^open: /.test(step),
    agentChangeStops: false,
    setup: async ({ h }) => {
      h.agent("agent-2").model = FABLE;
      if (name === "an open") gateway.answers.a = usage(1, 0.7, 429);
      await h.rpc("agentbox.claude.check", {});
      gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
    },
    act: async ({ h }) => {
      const opened = await h.runHook("agent.open.before", { request: claudeOpen({ agentId: "agent-2" }) });
      return opened?.env?.CLAUDE_GATEWAY_ACCOUNT ?? null;
    },
    done: () => true,
  })),
];

/**
 * Runs `flow` with `change` made after the first time its decision reaches the step `at`, and the stop's end
 * after it. Answers the steps reached, whether the change was made, the account an open answered, and what
 * Paseo was asked, what was told and what the agent's record held when the change was made and at the end.
 */
async function interleaved(flow: Flow, change?: { at: string; what: Change }) {
  const steps: string[] = [];
  let armed = false;
  let stopping: Promise<void> | null = null;
  type Seen = { reloaded: number; sent: number; notifications: number; record: ReturnType<typeof recordOf> };
  /** A notification that says the agent goes on: with another account, by itself, or now. */
  const saysGoesOn = (n: { title: string; body: string }) => /goes on/.test(`${n.title} ${n.body}`);
  let atChange = null as Seen | null;
  const run = start(
    { autoSwitch: true },
    {
      awaited: async (step) => {
        if (!armed) return;
        steps.push(step);
        if (!change || atChange || step !== change.at) return;
        atChange = {
          reloaded: h.reloaded.length,
          sent: h.sent.length,
          notifications: h.notifications.length,
          record: recordOf(run.dataDir, flow.agentId),
        };
        if (change.what === "settings") await changeSettings(run, { autoSwitch: false, activeAccount: "b" });
        else if (change.what === "message")
          await h.runHook("agent.turn.before", { agent: hookAgent(flow.agentId), turnId: "turn-2" });
        else if (change.what === "archive") {
          await h.runHook("agent.archive.after", {
            agent: hookAgent(flow.agentId),
            archivedAt: "2026-12-14T09:00:00.000Z",
          });
          await h.runHook("agent.close.after", { agent: hookAgent(flow.agentId) });
        } else if (change.what === "reopened") {
          await h.runHook("agent.close.after", { agent: hookAgent(flow.agentId) });
          await h.runHook("agent.turn.before", { agent: hookAgent(flow.agentId), turnId: "turn-2" });
        }
        // Not waited for here: the stop waits for the work under way, this decision among it.
        else stopping = run.stop();
      },
    },
  );
  const { h } = run;
  await flow.setup(run);
  armed = true;
  const told = h.sent.length;
  const before = recordOf(run.dataDir, flow.agentId);
  // Once the stop has begun, a request the test makes answers that the plugin stopped.
  const account = await flow
    .act(run, (ms) => run.clock.advance(ms))
    .catch((error: unknown) => {
      if (!stopping) throw error;
      return null;
    });
  await until(() => stopping !== null || flow.done(steps), `what ${flow.name} set off has ended`);
  await (stopping ?? run.stop());
  return {
    steps,
    account,
    atChange,
    /** Whether the agent was told to go on before the change. */
    toldBefore: atChange !== null && (atChange as Seen).sent > told,
    /** The agent's record before the decision. */
    before,
    end: {
      reloaded: h.reloaded.length,
      sent: h.sent.length,
      notifications: h.notifications.length,
      record: recordOf(run.dataDir, flow.agentId),
    },
    /** Notifications after the change that say the agent goes on. */
    goesOnAfter: atChange
      ? h.notifications
          .slice((atChange as Seen).notifications)
          .filter(saysGoesOn)
          .map((n) => n.title)
      : [],
  };
}

test("C12: at every await of a decision about an agent, a settings change, a message to it, its archive, its close and a turn after it, or the stop's begin keeps what was decided before from moving it, opening it again, telling it to go on or leaving it waiting", async () => {
  const reached = new Set<string>();
  // Every case that does not hold, so one run shows all of them.
  const broken: string[] = [];
  const expect = (holds: boolean, what: string) => void (holds || broken.push(what));
  for (const flow of FLOWS) {
    // The steps this decision reaches, as the code has them: a step added to it is changed after too.
    gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
    gateway.modelAnswers = {};
    const plain = await interleaved(flow);
    assert.ok(plain.steps.some(flow.own), `${flow.name} reaches a step of its own`);
    // Every move is visible in the switch log.
    const moved = (run: typeof plain) =>
      run.end.record.override !== run.before.override && run.end.record.override !== "null";
    expect(
      !moved(plain) || plain.end.record.switches > plain.before.switches,
      `${flow.name}: a move with no switch recorded`,
    );
    for (const step of plain.steps) reached.add(step);
    for (const at of new Set(plain.steps.filter(flow.own))) {
      for (const what of ["settings", "message", "stop", "archive", "reopened"] as const) {
        gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
        gateway.modelAnswers = {};
        const where = `${flow.name}, ${what} after "${at}"`;
        const changed = await interleaved(flow, { at, what });
        const { atChange, end, account, toldBefore } = changed;
        assert.ok(atChange, `${where}: the step is reached`);
        expect(
          !moved(changed) || end.record.switches > changed.before.switches,
          `${where}: a move with no switch recorded`,
        );
        // Nothing decided before the change opens the agent again or tells it to go on.
        expect(end.reloaded === atChange.reloaded, `${where}: opened again after the change`);
        expect(end.sent === atChange.sent, `${where}: told to go on after the change`);
        if (what === "stop") {
          // P1 and P2: nothing is told, and a waiting agent keeps waiting for the next start.
          expect(end.notifications === atChange.notifications, `${where}: told something after the stop's begin`);
          if (atChange.record.waiting && !toldBefore) expect(end.record.waiting, `${where}: no longer waiting`);
          continue;
        }
        if (what !== "settings" && !flow.agentChangeStops) {
          expect(
            account === plain.account,
            `${where}: the open got ${account}, not ${plain.account} as without the change`,
          );
          continue;
        }
        // Automatic switching off (and b the active account), the owner writing to the agent, archiving or closing it:
        // whatever is decided from then on moves nothing and leaves nothing waiting. A close or an archive takes its
        // move off, and so does another active account, which ends a move made under the one before.
        const taken = what === "archive" || what === "reopened" || what === "settings";
        const moveThen = taken ? "null" : atChange.record.override;
        expect(end.record.override === moveThen, `${where}: a move recorded after the change`);
        expect(end.record.continued <= end.sent, `${where}: a move recorded as gone on, the agent not told to`);
        // Nor does a notification say it goes on, when it was not told to before the change.
        if (!toldBefore)
          expect(changed.goesOnAfter.length === 0, `${where}: told it goes on (${changed.goesOnAfter.join("; ")})`);
        if (!atChange.record.waiting) expect(!end.record.waiting, `${where}: left waiting after the change`);
        if (what === "settings") {
          if (atChange.record.waiting && !toldBefore && !flow.waitOver)
            expect(end.record.waiting, `${where}: no longer waiting`);
          if (plain.account !== null)
            expect(account === "b", `${where}: the open got ${account}, not the active account b`);
        }
      }
    }
  }
  assert.deepEqual(broken, []);
  // Every step in the code is reached by one of the decisions above, so a new await is changed after too.
  assert.deepEqual(
    stepNames().filter((name) => !reached.has(name)),
    [],
    "steps no decision here reaches",
  );
});

/**
 * The resume of `FLOWS` ("a resume"), with Paseo's `send` (or, with `call`, its `reload`) replaced by `send(run)` and
 * then the call itself: agent-1 waits on a, b has room for its model, and the resume opens it again and tells it to
 * go on. `after(run)` runs once the resume has ended, before the stop. Answers the run, ended.
 */
async function resumeWithSend(
  send: (run: ReturnType<typeof start>) => Promise<void>,
  call: "send" | "reload" = "send",
  after: (run: ReturnType<typeof start>) => Promise<void> = async () => {},
) {
  const flow = FLOWS.find((f) => f.name === "a resume")!;
  gateway.answers = { a: usage(0.42, 0.61), b: usage(0.2, 0.3) };
  gateway.modelAnswers = {};
  const run = start({ autoSwitch: true });
  await flow.setup(run);
  const agents = run.h.paseo.agents;
  const ref = agents.ref;
  agents.ref = (id: string) => ({
    ...ref(id),
    ...(call === "send"
      ? {
          send: async (text: string) => {
            await send(run);
            return ref(id).send(text);
          },
        }
      : {
          reload: async () => {
            await send(run);
            return ref(id).reload();
          },
        }),
  });
  await flow.act(run, (ms) => run.clock.advance(ms));
  await after(run);
  await run.stop();
  return run;
}

test("C12: a waiting agent whose message to go on fails after the settings changed stays on the list, and the log says so", async () => {
  let failed = false;
  const run = await resumeWithSend(async (r) => {
    // Another app saves the settings while the message goes out, and then the connection to Paseo closes.
    await changeSettings(r, { autoSwitch: false });
    failed = true;
    throw new Error("the connection to Paseo closed");
  });
  assert.ok(failed, "the resume told agent-1 to go on");
  assert.deepEqual(run.h.sent, [], "not told");
  assert.ok(recordOf(run.dataDir, "agent-1").waiting, `still waiting: ${run.logs.join(" | ")}`);
  assert.ok(
    run.logs.includes("agent agent-1 keeps waiting for a Claude account: the Claude accounts settings changed"),
    `the log says it keeps waiting, and why: ${run.logs.join(" | ")}`,
  );
  assert.ok(
    !run.logs.some((l) => /goes on|could not be opened again/.test(l)),
    `no log line says it goes on or that it failed: ${run.logs.join(" | ")}`,
  );
});

/**
 * `createPlugin` of server/plugin.ts with `edit` applied to the text of server/claude-accounts.ts: both copied to a
 * folder of their own, every other module they import still the shipped one, by its file. Removed once loaded.
 */
async function pluginWithAccounts(edit: (code: string) => string): Promise<typeof createPlugin> {
  const server = join(import.meta.dirname, "..", "server");
  const folder = tempDir("claude-accounts-");
  const moduleOf = (spec: string) => {
    if (!spec.startsWith(".")) {
      try {
        return import.meta.resolve(spec);
      } catch {
        return spec; // a module only types come from: the import is erased
      }
    }
    const base = resolve(server, spec);
    const file = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base].find((f) => existsSync(f));
    assert.ok(file, `the module ${spec} is found`);
    return pathToFileURL(file).href;
  };
  const rewired = (code: string) =>
    code.replace(/(\bfrom\s+|\bimport\s*\(\s*)"([^"]+)"/g, (_, lead: string, spec: string) =>
      spec === "./claude-accounts" ? `${lead}"./claude-accounts.ts"` : `${lead}"${moduleOf(spec)}"`,
    );
  const accounts = readFileSync(join(server, "claude-accounts.ts"), "utf8");
  const edited = edit(accounts);
  assert.notEqual(edited, accounts, "the edit changes the module");
  writeFileSync(join(folder, "claude-accounts.ts"), rewired(edited));
  writeFileSync(join(folder, "plugin.ts"), rewired(readFileSync(join(server, "plugin.ts"), "utf8")));
  try {
    const loaded: { createPlugin: typeof createPlugin } = await import(pathToFileURL(join(folder, "plugin.ts")).href);
    return loaded.createPlugin;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// Each copy holds the very records the decision does, so only how it was made sets it apart.
const DECISION_COPIES = {
  "Object.assign": "Object.assign({}, decision, { changes: decision.changes })",
  structuredClone:
    "Object.assign(structuredClone(decision), { settings: decision.settings, changes: decision.changes, waiting: decision.waiting })",
};

for (const [how, copy] of Object.entries(DECISION_COPIES)) {
  test(`C12: a decision about an agent copied from one decidedNow made, by ${how}, is refused at run time: the waiting agent is not opened again or told to go on`, async () => {
    const anchor = '        const outcome = await step("resume: go on", goOn(paseo, decision));';
    const plugin = await pluginWithAccounts((code) =>
      code.replace(
        anchor,
        `        const copied = ${copy};\n${anchor.replace("goOn(paseo, decision)", "goOn(paseo, copied)")}`,
      ),
    );
    const run = start({ autoSwitch: true }, { plugin });
    await leaveWaiting(run.h);
    gateway.answers.b = usage(0.1, 0.9);
    await run.h.rpc("agentbox.claude.check", { account: "b" });
    // The refusal is logged once the decision was acted on; only then can "not opened again" be observed.
    await until(
      () =>
        run.logs.includes("agent agent-1 keeps waiting for a Claude account: the decision was not made by decidedNow"),
      "the log says why",
    );
    assert.deepEqual(run.h.reloaded, [], `not opened again: ${run.logs.join(" | ")}`);
    assert.deepEqual(run.h.sent, [], "not told to go on");
    assert.ok(recordOf(run.dataDir, "agent-1").waiting, `still waiting: ${run.logs.join(" | ")}`);
    await run.stop();
  });
}

test("C12: a waiting agent written to while it is opened again is not told to go on, and the log says it no longer waits", async () => {
  const run = await resumeWithSend(
    (r) => r.h.runHook("agent.turn.before", { agent: hookAgent("agent-1"), turnId: "turn-2" }),
    "reload",
  );
  assert.deepEqual(run.h.sent, [], "not told");
  assert.ok(!recordOf(run.dataDir, "agent-1").waiting, `the message ended its wait: ${run.logs.join(" | ")}`);
  assert.ok(
    run.logs.includes("agent agent-1 is not told to go on: it got a message"),
    `the log says it is not told, and why: ${run.logs.join(" | ")}`,
  );
  assert.ok(
    !run.logs.some((l) => /keeps waiting|goes on with/.test(l)),
    `no log line says it keeps waiting or goes on: ${run.logs.join(" | ")}`,
  );
});

test("C7: a waiting agent whose message to go on fails while nothing its resume was decided on changed leaves the list, and a notification says it could not go on", async () => {
  const run = await resumeWithSend(async () => {
    throw new Error("the connection to Paseo closed");
  });
  assert.deepEqual(run.h.sent, [], "not told");
  assert.ok(!recordOf(run.dataDir, "agent-1").waiting, `no longer waiting: ${run.logs.join(" | ")}`);
  assert.ok(
    run.logs.includes(
      "agent agent-1 could go on with Claude account b but could not be opened again and told to: error (Error)",
    ),
    `the log says it failed: ${run.logs.join(" | ")}`,
  );
  // It had moved for this, so the notification names both accounts, and not that the new one has room again.
  assert.deepEqual(
    run.h.notifications.filter((n) => /couldn't go on/.test(n.title)).map(({ title, body }) => [title, body]),
    [
      [
        "Agent couldn't go on with Claude account Second",
        "Personal is at its limit, so the agent was moved to Second, but it couldn't be opened again and told to go on: open it and send a message.",
      ],
    ],
    "the failure is told",
  );
  assert.ok(
    !run.logs.some((l) => /keeps waiting/.test(l)),
    `no log line says it keeps waiting: ${run.logs.join(" | ")}`,
  );
});

test("C7: the turn a resumed agent's message to go on starts is not taken for someone writing to it", async () => {
  // Paseo starts the agent's turn, and so runs agent.turn.before, while the message goes out.
  const run = await resumeWithSend((r) =>
    r.h.runHook("agent.turn.before", { agent: hookAgent("agent-1"), turnId: "turn-2" }),
  );
  assert.equal(run.h.sent.length, 1, "told to go on");
  assert.ok(!recordOf(run.dataDir, "agent-1").waiting, "no longer waiting");
  assert.ok(
    !run.logs.some((l) => /got a message/.test(l)),
    `no log line says someone wrote to it: ${run.logs.join(" | ")}`,
  );
  assert.ok(
    run.h.notifications.some((n) => n.title === "Agent goes on with Claude account Second"),
    "told it goes on",
  );
});

test("C7: the turn a resumed agent's message to go on starts is not taken for someone writing to it, also when agent.turn.before comes only after send answered", async () => {
  // Paseo 0.21.2 runs the hook before `send` answers (the test above, premise `turn-before-send-answers` in the
  // upstream watch); here it comes only after `send` answered and the resume has ended.
  const run = await resumeWithSend(
    async () => {},
    "send",
    (r) => r.h.runHook("agent.turn.before", { agent: hookAgent("agent-1"), turnId: "turn-2" }),
  );
  assert.equal(run.h.sent.length, 1, "told to go on");
  assert.ok(!recordOf(run.dataDir, "agent-1").waiting, "no longer waiting");
  assert.ok(
    !run.logs.some((l) => /got a message/.test(l)),
    `no log line says someone wrote to it: ${run.logs.join(" | ")}`,
  );
});

test("C7: a wait written while a resumed agent is told to go on (its new turn stopped at the limit again) stays: the resume takes off only the wait it saw", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  await leaveWaiting(h);
  const waited = JSON.parse(readFileSync(join(run.dataDir, "claude-waiting.json"), "utf8"))["agent-1"];
  // a has room again: agent-1 goes on with its own account. While the message goes out, its new turn starts and
  // stops at a's limit again, with b still full: it waits anew.
  gateway.answers.a = usage(0.1, 0.2);
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    send: async (text: string) => {
      // A second on: within the message's own bound and the check's request budget, which run on the same clock.
      run.clock.advance(SECOND);
      gateway.answers.a = usage(1, 0.7, 429);
      await h.runHook("agent.turn.before", { agent: hookAgent(id), turnId: "turn-2" });
      await h.runHook("agent.turn.after", { ...failedTurn(id), turnId: "turn-2" });
      return ref(id).send(text);
    },
  });
  await h.rpc("agentbox.claude.check", { account: "a" });
  assert.equal(h.sent.length, 1, `told to go on: ${run.logs.join(" | ")}`);
  await run.stop();
  const now = JSON.parse(readFileSync(join(run.dataDir, "claude-waiting.json"), "utf8"))["agent-1"];
  assert.ok(now, `it waits, by the wait its new turn wrote: ${run.logs.join(" | ")}`);
  assert.equal(now.since, waited.since + SECOND, "the new wait, not the old one");
});

/** Paseo 0.21.2 archiving an open agent: agent.archive.after, then agent.close.after as it closes it (`archiveAgentUnlocked`). */
async function archive(h: ReturnType<typeof start>["h"], agentId = "agent-1") {
  await h.runHook("agent.archive.after", { agent: hookAgent(agentId), archivedAt: "2026-12-14T09:00:00.000Z" });
  await h.runHook("agent.close.after", { agent: hookAgent(agentId) });
}

test("C12: a waiting agent archived while it is opened again is not told to go on, and the log says it was archived", async () => {
  const run = await resumeWithSend((r) => archive(r.h), "reload");
  assert.deepEqual(run.h.sent, [], "not told");
  assert.ok(!recordOf(run.dataDir, "agent-1").waiting, `the archive ended its wait: ${run.logs.join(" | ")}`);
  assert.ok(
    run.logs.includes("agent agent-1 is not told to go on: it was archived"),
    `the log says it is not told, and why: ${run.logs.join(" | ")}`,
  );
});

test("C12: a waiting agent closed while it is told to go on, whose message then fails, keeps waiting, and the log says it was closed", async () => {
  const run = await resumeWithSend(async (r) => {
    await r.h.runHook("agent.close.after", { agent: hookAgent("agent-1") });
    throw new Error("the agent is closed");
  });
  assert.deepEqual(run.h.sent, [], "not told");
  assert.ok(recordOf(run.dataDir, "agent-1").waiting, `a close leaves the wait: ${run.logs.join(" | ")}`);
  assert.ok(
    run.logs.includes("agent agent-1 keeps waiting for a Claude account: it was closed"),
    `the log says it keeps waiting, and why: ${run.logs.join(" | ")}`,
  );
});

test("C12: a reopening that fails once Paseo closed the agent is the resume's own failure, not a change: the wait ends and the failure is told", async () => {
  // Paseo 0.21.2 closes a live agent's session before it opens it again and, when the opening fails, sends
  // agent.close.after before the reload's error (`reopenAgentSession`, `emitClosedAgent`).
  const run = await resumeWithSend(async (r) => {
    await r.h.runHook("agent.close.after", { agent: hookAgent("agent-1") });
    throw new Error("the provider did not start");
  }, "reload");
  assert.deepEqual(run.h.sent, [], "not told");
  assert.ok(!recordOf(run.dataDir, "agent-1").waiting, `no longer waiting: ${run.logs.join(" | ")}`);
  assert.ok(
    run.logs.includes(
      "agent agent-1 could go on with Claude account b but could not be opened again and told to: error (Error)",
    ),
    `the log says it failed: ${run.logs.join(" | ")}`,
  );
  assert.ok(
    run.h.notifications.some((n) => n.title === "Agent couldn't go on with Claude account Second"),
    "the failure is told",
  );
  assert.ok(
    !run.logs.some((l) => /keeps waiting|not told to go on/.test(l)),
    `no log line takes the close for a change: ${run.logs.join(" | ")}`,
  );
});

test("C12: a waiting agent written to while the move of its stopped try to go on is recorded waits no more, and the log does not say it does", async () => {
  let recorded = false;
  const run = start(
    { autoSwitch: true },
    {
      awaited: async (step) => {
        if (step !== "resume: record the outcome" || recorded) return;
        recorded = true;
        await run.h.runHook("agent.turn.before", { agent: hookAgent(), turnId: "turn-2" });
      },
    },
  );
  const { h } = run;
  await leaveWaiting(h);
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    reload: async () => {
      await changeSettings(run, { projectAccounts: { "prj-b": "b" } });
      return ref(id).reload();
    },
  });
  gateway.answers.b = usage(0.1, 0.1);
  await h.rpc("agentbox.claude.check", {});
  await until(() => recorded, "the move is recorded");
  await run.stop();
  assert.ok(!recordOf(run.dataDir, "agent-1").waiting, "the message ended its wait");
  assert.ok(
    run.logs.includes("agent agent-1 is not told to go on: the Claude accounts settings changed"),
    `the log says it is not told, and why: ${run.logs.join(" | ")}`,
  );
  assert.ok(!run.logs.some((l) => /keeps waiting/.test(l)), `no log line says it waits: ${run.logs.join(" | ")}`);
});

test("C12: a waiting agent closed while it is opened again, which then succeeds, is not told to go on, and the log says it was closed", async () => {
  // Paseo 0.21.2 sends no agent.close.after for a reopening that succeeds (`reloadSession`): a close meanwhile is
  // someone's (the user's, or Paseo's cleanup of idle agents), and a close leaves the wait as it is.
  const run = await resumeWithSend((r) => r.h.runHook("agent.close.after", { agent: hookAgent("agent-1") }), "reload");
  assert.deepEqual(run.h.sent, [], "not told");
  assert.ok(recordOf(run.dataDir, "agent-1").waiting, `a close leaves the wait: ${run.logs.join(" | ")}`);
  assert.ok(
    run.logs.includes("agent agent-1 keeps waiting for a Claude account: it was closed"),
    `the log says it keeps waiting, and why: ${run.logs.join(" | ")}`,
  );
  assert.ok(
    !run.logs.some((l) => /goes on with|could not be opened again/.test(l)),
    `no log line says it goes on or that it failed: ${run.logs.join(" | ")}`,
  );
});

test("C12: a close after a reopening that never answered is a change: the next decision about the agent notices it", async () => {
  let closeAt: string | null = null;
  const run = start(
    { autoSwitch: true },
    {
      awaited: async (step) => {
        if (step !== closeAt) return;
        closeAt = null;
        await run.h.runHook("agent.close.after", { agent: hookAgent() });
      },
    },
  );
  const { h } = run;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await h.runHook("agent.turn.before", { agent: hookAgent(), turnId: "turn-1" });
  gateway.answers.a = usage(1, 0.7, 429);
  // Paseo never answers the reopening of the move to b, which gives up after its bound.
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({ ...ref(id), reload: () => new Promise<never>(() => undefined) });
  await h.runHook("agent.turn.after", failedTurn());
  await until(() => run.clock.dueIn().includes(GO_ON_CALL_MS), "the reopening has a bound");
  run.clock.advance(GO_ON_CALL_MS);
  await moveRecorded(h);
  // b too is at its limit now: the next failed turn leaves agent-1 waiting, unless a close during it stops that.
  gateway.answers.b = usage(1, 0.9, 429);
  await h.rpc("agentbox.claude.check", { account: "b" });
  closeAt = "turn: model";
  await h.runHook("agent.turn.after", { ...failedTurn(), turnId: "turn-2" });
  await run.stop();
  assert.equal(closeAt, null, "agent-1 was closed during the decision");
  assert.ok(
    !recordOf(run.dataDir, "agent-1").waiting,
    `the close stops the decision, nothing is left waiting: ${run.logs.join(" | ")}`,
  );
});

test("C12: the turn a moved agent's message to go on starts is its own, not someone writing to it: a message that then fails is told as failed", async () => {
  const { h, stop, logs } = start({ autoSwitch: true });
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await h.runHook("agent.turn.before", { agent: hookAgent(), turnId: "turn-1" });
  gateway.answers.a = usage(1, 0.7, 429);
  // Paseo starts the agent's turn, and so runs agent.turn.before, and then the message fails.
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => ({
    ...ref(id),
    send: async () => {
      await h.runHook("agent.turn.before", { agent: hookAgent(id), turnId: "turn-2" });
      throw new Error("the connection to Paseo closed");
    },
  });
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await stop();
  assert.ok(
    logs.includes(
      "agent agent-1 moved to Claude account b but could not be opened again and told to go on: error (Error)",
    ),
    `the log says the message failed: ${logs.join(" | ")}`,
  );
  assert.ok(!logs.some((l) => /got a message/.test(l)), `no log line says someone wrote to it: ${logs.join(" | ")}`);
});

test("C12: a moved agent that couldn't be opened again, or told to go on, is told as such, never as going on", async () => {
  for (const fails of ["reload", "send"] as const) {
    const { h, stop } = start({ autoSwitch: true });
    await h.rpc("agentbox.claude.check", {});
    await h.runHook("agent.open.before", { request: claudeOpen() });
    gateway.answers.a = usage(1, 0.7, 429);
    const ref = h.paseo.agents.ref;
    h.paseo.agents.ref = (id: string) => ({ ...ref(id), [fails]: () => Promise.reject(new Error("no")) });
    await h.runHook("agent.turn.after", failedTurn());
    await moveRecorded(h);
    await until(() => h.notifications.length > 0, `${fails}: the owner is told`);
    await stop();
    assert.deepEqual(
      h.notifications.map((n) => n.title),
      ["Agent couldn't go on with Claude account Second"],
      fails,
    );
    assert.match(h.notifications[0]!.body, /moved to Second/, fails);
    assert.match(h.notifications[0]!.body, /open it and send a message\.$/, fails);
    gateway.answers.a = usage(0.2, 0.3);
  }
});

test("C11: after a restart, a close that comes while the plugin still reads its files ends the move the files hold", async () => {
  const first = start({ autoSwitch: true });
  first.h.agent("agent-1").model = FABLE;
  await first.h.rpc("agentbox.claude.check", {});
  await first.h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await first.h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(first.h);
  await first.stop();
  assert.notEqual(recordOf(first.dataDir, "agent-1").override, "null", "agent-1 is moved");

  const second = start({ autoSwitch: true }, { dataDir: first.dataDir });
  // Right at the start, with no await before: the plugin has not read claude-accounts.json yet.
  await second.h.runHook("agent.close.after", { agent: hookAgent("agent-1") });
  // The status answers once the plugin has read its files.
  await second.h.rpc("agentbox.claude.status", {});
  await second.stop();
  assert.equal(recordOf(second.dataDir, "agent-1").override, "null", "the close took the move off");
});

// Class B of the final review: an open past its bound decided with what it knew, but still started the lookup of the
// agent's model and the checks after it, which ran on in the background.
test("RB2: an open whose account decision has passed its bound starts no lookup of the agent's model and no check after it", async () => {
  let passed = false;
  const run = start(
    { autoSwitch: true },
    {
      // The bound passes right after the workspace is told, before the model is asked for.
      awaited: (step) => {
        if (step !== "open: workspace" || passed) return;
        passed = true;
        run.clock.advance(OPEN_ACCOUNT_MS);
      },
    },
  );
  const { h } = run;
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  const lookups: string[] = [];
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => {
    const r = ref(id);
    return {
      ...r,
      refresh: () => {
        lookups.push(id);
        return r.refresh();
      },
    };
  };
  gateway.seen = [];
  const opened = await h.runHook("agent.open.before", { request: claudeOpen() });
  assert.ok(passed, "the bound passed during the open");
  assert.deepEqual(lookups, [], "no lookup of the agent's model after the bound");
  assert.deepEqual(modelsAsked(), [], "no check after the bound");
  assert.equal(opened.env.CLAUDE_GATEWAY_ACCOUNT, "a", "decided at its bound with what is known: a has room");
  await run.stop();
});

test("RB2: an open whose account decision runs past its bound gets the account known by then, and what its lookups answer later changes no record", async () => {
  let near = false;
  const run = start(
    { autoSwitch: true },
    {
      // Close to its bound once the workspace is told, so the bound passes while the model is asked for, before that
      // lookup's own time limit.
      awaited: (step) => {
        if (step !== "open: workspace" || near) return;
        near = true;
        run.clock.advance(OPEN_ACCOUNT_MS - 1_000);
      },
    },
  );
  const { h } = run;
  await h.rpc("agentbox.claude.check", {});
  // Paseo does not say which model agent-1 uses at its first open until the test lets it.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let answered = false;
  let held = false;
  const ref = h.paseo.agents.ref;
  h.paseo.agents.ref = (id: string) => {
    const r = ref(id);
    if (id !== "agent-1" || held) return r;
    held = true;
    return {
      ...r,
      refresh: async () => {
        await released;
        answered = true;
        return { agent: { id, model: FABLE }, project: null } as never;
      },
    };
  };
  const first = h.runHook("agent.open.before", { request: claudeOpen() });
  let decided = false;
  void first.then(() => (decided = true));
  await until(() => held, "the model is asked for");
  // The open's account decision has its bound, of `OPEN_ACCOUNT_MS`, due a second from now (beside the host's
  // deadline over the open hook's own bound, of the same length), and has not decided before it.
  assert.ok(
    run.clock.dueIn().includes(1_000),
    `the open's bound, due at OPEN_ACCOUNT_MS: ${run.clock.dueIn().join(", ")}`,
  );
  assert.equal(decided, false, "not decided before its bound");
  run.clock.advance(1_000);
  assert.equal((await first).env.CLAUDE_GATEWAY_ACCOUNT, "a", "decided at its bound with what is known: a has room");
  // b becomes the active account; the next open of agent-1 gets it.
  await changeSettings(run, { activeAccount: "b" });
  const second = await h.runHook("agent.open.before", { request: claudeOpen({ reason: "refresh" }) });
  assert.equal(second.env.CLAUDE_GATEWAY_ACCOUNT, "b");
  const before = { status: await h.rpc("agentbox.claude.status", {}), record: recordOf(run.dataDir, "agent-1") };
  release();
  await until(() => answered, "Paseo answers the first open's question");
  const after = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(after.agents, before.status.agents, "the agent stays on the account its latest open gave it");
  assert.deepEqual(after.switches, before.status.switches, "no move recorded");
  await run.stop();
  assert.deepEqual(recordOf(run.dataDir, "agent-1"), before.record, "its record is as the latest open left it");
});

const wallOf = (run: ReturnType<typeof start>) => run.clock.clock.wall().getTime();
const opensOn = async (h: ReturnType<typeof start>["h"], agentId = "agent-1") =>
  accountOf(await h.runHook("agent.open.before", { request: claudeOpen({ agentId, reason: "refresh" }) }));

/** agent-1 with a model at its own limit on a: moved alone to b. */
async function movedAlone(run: ReturnType<typeof start>) {
  const { h } = run;
  h.agent("agent-1").model = FABLE;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.modelAnswers[`a ${FABLE}`] = modelRefused();
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  assert.equal(await opensOn(h), "b");
}

test("C11: an agent's own move that a change of the settings ended does not come back with that change taken back", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  gateway.answers.c = usage(0.6, 0.6);
  await movedAlone(run);
  delete gateway.modelAnswers[`a ${FABLE}`];
  await changeSettings(run, { activeAccount: "c" });
  const mid = (await run.h.rpc("agentbox.claude.status", {})).agents[0];
  assert.equal(mid.expected, "c", "the choice of c ended the move");
  await changeSettings(run, { activeAccount: "a" });
  run.clock.advance(11 * MINUTE);
  const got = await opensOn(run.h);
  await run.stop();
  assert.equal(got, "a");
});

/** The accounts agent-2 and agent-1 open on once their project is sent back, agent-1 moved alone before the project was. */
async function afterBack(restart: boolean) {
  let run = start({ autoSwitch: true, accounts: THREE });
  gateway.answers.c = usage(0.6, 0.6);
  await movedAlone(run);
  await run.h.runHook("agent.open.before", { request: claudeOpen({ agentId: "agent-2" }) });
  delete gateway.modelAnswers[`a ${FABLE}`];
  gateway.answers.a = usage(1, 0.7, 429);
  gateway.answers.b = usage(0.65, 0.95);
  gateway.answers.c = usage(0.1, 0.1);
  await run.h.rpc("agentbox.claude.check", {});
  await run.h.runHook("agent.turn.after", failedTurn("agent-2"));
  await moveRecorded(run.h, 2);
  if (restart) {
    await run.stop();
    run = start({ autoSwitch: true, accounts: THREE }, { dataDir: run.dataDir });
    run.h.agent("agent-1").model = FABLE;
  }
  gateway.answers.a = usage(0.1, 0.1);
  await run.h.rpc("agentbox.claude.check", {});
  const { places } = await run.h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    places.map((p: { account: string }) => p.account),
    ["c"],
  );
  await run.h.rpc("agentbox.claude.back", { projectId: "prj-a" });
  const got = [await opensOn(run.h, "agent-2"), await opensOn(run.h, "agent-1")];
  await run.stop();
  return got;
}

test("C11: a project sent back takes along an agent that was moved alone before", async () => {
  assert.deepEqual(await afterBack(false), ["a", "a"]);
});

test("C11: a project sent back takes along an agent that was moved alone before, also after a restart", async () => {
  assert.deepEqual(await afterBack(true), ["a", "a"]);
});

test("C7: a waiting agent goes on at once when its project is sent back to an account with room", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  assert.equal(await opensOn(h), "b");
  run.clock.advance(5 * MINUTE);
  gateway.answers.b = usage(1, 0.9, 429, wallOf(run));
  gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn());
  await h.rpc("agentbox.claude.check", {});
  assert.equal((await h.rpc("agentbox.claude.status", {})).waiting.length, 1, "it waits: a was left 5 minutes ago");
  await h.rpc("agentbox.claude.back", { projectId: "prj-a" });
  await until(() => h.sent.length === 2, "it goes on, with no check and no time passing");
  await run.stop();
});

test("C5: the account the user put first is checked before a move, also one that is never chosen by itself", async () => {
  const run = start({
    autoSwitch: true,
    accounts: THREE.map((a) => (a.name === "c" ? { ...a, autoSelect: false } : a)),
  });
  const { h } = run;
  gateway.answers.c = usage(0.1, 0.1);
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  await changeSettings(run, { activeAccount: "c" });
  run.clock.advance(40 * MINUTE);
  for (const [n, x] of [
    ["a", 1],
    ["b", 0.2],
    ["c", 0.1],
  ] as const)
    gateway.answers[n] = usage(x, 0.1, x === 1 ? 429 : 200, wallOf(run));
  gateway.seen = [];
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  const asked = gateway.seen.map((s) => s.path.split("/")[2]);
  const { switches } = await h.rpc("agentbox.claude.status", {});
  const got = await opensOn(h);
  await run.stop();
  assert.deepEqual({ to: switches[0].to, got, askedC: asked.includes("c") }, { to: "c", got: "c", askedC: true });
});

test("C5: a waiting agent does not go on within 30 minutes on the account it was moved off, also when another agent moves the project there", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  gateway.answers.c = usage(1, 0.6, 429, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  assert.deepEqual([await opensOn(h), await opensOn(h, "agent-2")], ["b", "b"]);
  run.clock.advance(10 * MINUTE);
  gateway.answers.b = usage(1, 0.9, 429, wallOf(run));
  gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.turn.after", failedTurn());
  const waited = (await h.rpc("agentbox.claude.status", {})).waiting.length;
  await h.runHook("agent.turn.after", failedTurn("agent-2"));
  await moveRecorded(h, 2);
  await waitAsLongAgain(300, { atLeastMs: 500 });
  const st = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual([waited, st.waiting.length], [1, 1]);
  // 10 minutes on, 20 after it left a, with nobody doing anything.
  await pass(run, 10);
  await waitAsLongAgain(300, { atLeastMs: 500 });
  const logs = run.logs.filter((l) => /agent-1/.test(l));
  const waiting = (await h.rpc("agentbox.claude.status", {})).waiting.length;
  await run.stop();
  assert.deepEqual({ waiting }, { waiting: 1 }, logs.join("\n"));
});

test("C5: Recent switches never says that a waiting agent left an account it wasn't on and that has room", async () => {
  for (const [how, b, goesOnWith] of [
    ["the one it stopped on has room again", usage(0.1, 0.1), "b"],
    ["another one has more room", usage(0.9, 0.1), "c"],
  ] as const) {
    const run = start({ autoSwitch: true, accounts: THREE });
    const { h } = run;
    gateway.answers = { a: usage(0.1, 0.1), b: usage(0.1, 0.1), c: usage(1, 0.6, 429, wallOf(run)) };
    await h.rpc("agentbox.claude.check", {});
    await h.runHook("agent.open.before", { request: claudeOpen() });
    gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
    await h.runHook("agent.turn.after", failedTurn());
    await moveRecorded(h);
    assert.deepEqual([await opensOn(h), await opensOn(h, "agent-2")], ["b", "b"], how);
    run.clock.advance(10 * MINUTE);
    gateway.answers.b = usage(1, 0.9, 429, wallOf(run));
    gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
    await h.rpc("agentbox.claude.check", {});
    await h.runHook("agent.turn.after", failedTurn());
    // The project goes back to a, which agent-1 left 10 minutes ago, so it doesn't go on there.
    await h.runHook("agent.turn.after", failedTurn("agent-2"));
    await moveRecorded(h, 2);
    const sent = h.sent.length;
    run.clock.advance(2 * MINUTE);
    gateway.answers.b = b;
    if (goesOnWith === "c") gateway.answers.c = usage(0.1, 0.1);
    await h.rpc("agentbox.claude.check", {});
    await until(
      async () => h.sent.length > sent && (await h.rpc("agentbox.claude.status", {})).waiting.length === 0,
      `${how}: it goes on`,
    );
    const { switches } = await h.rpc("agentbox.claude.status", {});
    const got = await opensOn(h);
    await run.stop();
    const own = switches.filter((s: { agentId: string }) => s.agentId === "agent-1");
    assert.equal(got, goesOnWith, how);
    assert.deepEqual(
      own.map((s: { from: string; to: string }) => [s.from, s.to]),
      [...(goesOnWith === "c" ? [["b", "c"]] : []), ["a", "b"]],
      how,
    );
  }
});

/** agent-1 stopped on a, at its limit as every account is, and waits; agent-2 moved their project to b before. */
async function waitsBehindItsProject(run: ReturnType<typeof start>) {
  const { h } = run;
  gateway.answers = { a: usage(0.1, 0.1), b: usage(0.1, 0.1), c: usage(1, 0.6, 429, wallOf(run)) };
  await h.rpc("agentbox.claude.check", {});
  for (const id of ["agent-1", "agent-2"]) assert.equal(await opensOn(h, id), "a");
  gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn("agent-2"));
  await moveRecorded(h);
  gateway.answers.b = usage(1, 0.9, 429, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.turn.after", failedTurn());
  assert.equal((await h.rpc("agentbox.claude.status", {})).waiting.length, 1, "it waits");
  run.clock.advance(5 * MINUTE);
}

/** The lines of *Recent switches* about agent-1, the newest first, once `sent` messages went out and it waits no more. */
async function linesOnceItWentOn(run: ReturnType<typeof start>, sent: number): Promise<SwitchEvent[]> {
  const status = () => run.h.rpc("agentbox.claude.status", {});
  await until(async () => run.h.sent.length === sent && (await status()).waiting.length === 0, "it goes on");
  const { switches } = await status();
  await run.stop();
  return switches.filter((s: SwitchEvent) => s.agentId === "agent-1");
}

test("C5: Recent switches names the switch of a waiting agent that goes on where its project is already", async () => {
  const run = start({ autoSwitch: true });
  await waitsBehindItsProject(run);
  const at = wallOf(run);
  gateway.answers.b = usage(0.1, 0.1, 200, at);
  await run.h.rpc("agentbox.claude.check", {});
  assert.deepEqual(await linesOnceItWentOn(run, 2), [
    { at, agentId: "agent-1", projectName: "Alpha", from: "a", to: "b", reason: "limit", continued: true },
  ]);
});

test("C5: Recent switches names a waiting agent's switch once, also where a change of the settings stops its first try to go on", async () => {
  const elsewhere = { projectAccounts: { "prj-b": "b" } };
  for (const { how, follows, patch, refused } of [
    { how: "it follows its project", follows: true, patch: elsewhere, refused: false },
    {
      how: "it follows its project, whose move the change ends, and Paseo refuses to open it",
      follows: true,
      patch: { projectAccounts: { "prj-a": "a" } },
      refused: true,
    },
    { how: "it moves its project", follows: false, patch: elsewhere, refused: false },
  ]) {
    const run = start({ autoSwitch: true });
    const { h } = run;
    if (follows) await waitsBehindItsProject(run);
    else {
      gateway.answers = { a: usage(0.1, 0.1), b: usage(1, 0.9, 429, wallOf(run)) };
      await h.rpc("agentbox.claude.check", {});
      assert.equal(await opensOn(h), "a");
      gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
      await h.runHook("agent.turn.after", failedTurn());
    }
    const sent = h.sent.length;
    const agents = h.paseo.agents;
    const ref = agents.ref;
    let tries = 0;
    agents.ref = (id: string) => ({
      ...ref(id),
      reload: async () => {
        if (tries++ === 0) {
          await changeSettings(run, patch);
          if (refused) throw new Error("the agent can't be opened again");
        }
        return ref(id).reload();
      },
    });
    gateway.answers.b = usage(0.1, 0.1, 200, wallOf(run));
    await h.rpc("agentbox.claude.check", {});
    const lines = await linesOnceItWentOn(run, sent + 1);
    assert.equal(tries, 2, `${how}: the change stopped the first try`);
    assert.deepEqual(
      lines.map((s) => [s.from, s.to, s.reason]),
      [["a", "b", "limit"]],
      how,
    );
    // Where it moves its project, the line is the move's, written with the first try.
    if (follows) assert.equal(lines[0]!.continued, true, how);
  }
});

test("C5: Recent switches says that a waiting agent went on where its project is already, also where the plugin's stop came into its first try", async () => {
  const first = start({ autoSwitch: true });
  await waitsBehindItsProject(first);
  const agents = first.h.paseo.agents;
  const ref = agents.ref;
  let stopped: Promise<void> | undefined;
  agents.ref = (id: string) => ({
    ...ref(id),
    reload: async () => {
      stopped ??= first.stop();
      return ref(id).reload();
    },
  });
  const sent = first.h.sent.length;
  gateway.answers.b = usage(0.1, 0.1, 200, wallOf(first));
  await first.h.rpc("agentbox.claude.check", {}).catch(() => {});
  await until(() => stopped !== undefined, "the stop begins as the agent is opened again");
  await stopped;
  assert.equal(first.h.sent.length, sent, "not told to go on before the restart");

  const second = start({ autoSwitch: true }, { dataDir: first.dataDir, wall: first.clock.clock.wall().getTime() });
  second.h.agent("agent-1");
  await second.h.rpc("agentbox.claude.check", {});
  assert.deepEqual(
    (await linesOnceItWentOn(second, 1)).map((s) => [s.from, s.to, s.reason, s.continued]),
    [["a", "b", "limit", true]],
  );
});

test("C5: a waiting agent Paseo refuses to open waits no more, also where a change or the plugin's stop comes as its switch is recorded", async () => {
  for (const how of ["a change of the settings", "the plugin's stop"]) {
    let stopped: Promise<void> | undefined;
    let recorded = 0;
    const run: ReturnType<typeof start> = start(
      { autoSwitch: true },
      {
        awaited: async (step) => {
          if (step !== "resume: record the outcome" || recorded++ > 0) return;
          if (how === "the plugin's stop") stopped = run.stop();
          else await changeSettings(run, { projectAccounts: { "prj-b": "b" } });
        },
      },
    );
    const { h } = run;
    await waitsBehindItsProject(run);
    const sent = h.sent.length;
    const agents = h.paseo.agents;
    const ref = agents.ref;
    let tries = 0;
    agents.ref = (id: string) => ({
      ...ref(id),
      reload: () => (tries++ === 0 ? Promise.reject(new Error("the agent can't be opened again")) : ref(id).reload()),
    });
    gateway.answers.b = usage(0.1, 0.1, 200, wallOf(run));
    await h.rpc("agentbox.claude.check", {}).catch(() => {});
    await until(() => recorded > 0, `${how}: the switch is recorded`);
    await stopped;
    // The same plugin looks at the waiting agents again, or the next start does.
    const next = stopped
      ? start({ autoSwitch: true }, { dataDir: run.dataDir, wall: run.clock.clock.wall().getTime() })
      : run;
    if (stopped) next.h.agent("agent-1");
    await next.h.rpc("agentbox.claude.check", {});
    const { waiting, switches } = await next.h.rpc("agentbox.claude.status", {});
    await next.stop();
    assert.deepEqual(waiting, [], how);
    assert.equal(next.h.sent.length, stopped ? 0 : sent, `${how}: not told to go on after all`);
    assert.deepEqual(
      switches
        .filter((s: SwitchEvent) => s.agentId === "agent-1")
        .map((s: SwitchEvent) => [s.from, s.to, s.reason, s.continued]),
      [["a", "b", "limit", false]],
      how,
    );
  }
});

test("C5: Recent switches has no second line for a waiting agent that goes on with the account an open moved it to", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  await waitsBehindItsProject(run);
  // Paseo doesn't say how the agent is, so it goes on waiting while someone opens it.
  h.fail["agent.refresh"] = true;
  gateway.answers.c = usage(0.1, 0.1, 200, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  assert.equal(await opensOn(h), "c");
  h.fail["agent.refresh"] = false;
  await h.rpc("agentbox.claude.check", {});
  assert.deepEqual(
    (await linesOnceItWentOn(run, 2)).map((s) => [s.from, s.to, s.reason]),
    [["b", "c", "open"]],
  );
});

test("with switching off, an agent still on the account its project left is told to open again, not to choose an account", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  await h.rpc("agentbox.claude.check", {});
  for (const id of ["agent-1", "agent-2"])
    await h.runHook("agent.open.before", { request: claudeOpen({ agentId: id }) });
  gateway.answers.a = usage(1, 0.7, 429);
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  await changeSettings(run, { autoSwitch: false });
  await h.runHook("agent.turn.after", failedTurn("agent-2"));
  const body = h.notifications.at(-1)!.body;
  const got = await opensOn(h, "agent-2");
  await run.stop();
  assert.equal(got, "b", "opening it again is enough");
  assert.match(body, /Second has room: close this agent and open it again/);
});

test("C7: an agent that waits while its project's new account may no longer be chosen by itself goes on once its own has room", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  await h.rpc("agentbox.claude.check", {});
  for (const id of ["agent-1", "agent-2"])
    await h.runHook("agent.open.before", { request: claudeOpen({ agentId: id }) });
  gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn("agent-2"));
  await moveRecorded(h);
  const accounts = THREE.filter((x) => x.name !== "c").map((x) => (x.name === "b" ? { ...x, autoSelect: false } : x));
  await changeSettings(run, { accounts });
  await h.runHook("agent.turn.after", failedTurn("agent-1"));
  const waited = (await h.rpc("agentbox.claude.status", {})).waiting.length;
  const sent = h.sent.length;
  for (let i = 0; i < 6; i++) {
    run.clock.advance(60 * MINUTE);
    gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
    gateway.answers.b = usage(0.1, 0.1, 200, wallOf(run));
    await h.rpc("agentbox.claude.check", {});
  }
  await waitAsLongAgain(300, { atLeastMs: 500 });
  const st = await h.rpc("agentbox.claude.status", {});
  await run.stop();
  assert.deepEqual(
    { waited, waiting: st.waiting.length, sent: h.sent.length - sent },
    { waited: 1, waiting: 0, sent: 1 },
  );
});

test("C5: a waiting agent moved alone and closed does not go on within 30 minutes with the account it left", async () => {
  const run = start({ autoSwitch: true });
  const { h } = run;
  await movedAlone(run);
  run.clock.advance(5 * MINUTE);
  gateway.answers.b = usage(1, 0.9, 429, wallOf(run));
  delete gateway.modelAnswers[`a ${FABLE}`];
  gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn());
  const waited = (await h.rpc("agentbox.claude.status", {})).waiting.length;
  const sent = h.sent.length;
  await h.runHook("agent.close.after", { agent: hookAgent("agent-1") });
  await h.rpc("agentbox.claude.check", {});
  await waitAsLongAgain(300, { atLeastMs: 500 });
  const st = await h.rpc("agentbox.claude.status", {});
  await run.stop();
  assert.deepEqual(
    { waited, waiting: st.waiting.length, sent: h.sent.length - sent },
    { waited: 1, waiting: 1, sent: 0 },
  );
});

/** agent-1 left a with its project 5 minutes ago and waits on b, at its limit now; a has room again. */
async function waitsOnB(over: Partial<ClaudeSettings>) {
  const run = start({ autoSwitch: true, ...over });
  const { h } = run;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.open.before", { request: claudeOpen() });
  gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn());
  await moveRecorded(h);
  assert.equal(await opensOn(h), "b");
  run.clock.advance(5 * MINUTE);
  gateway.answers.b = usage(1, 0.9, 429, wallOf(run));
  gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn());
  await h.rpc("agentbox.claude.check", {});
  assert.equal((await h.rpc("agentbox.claude.status", {})).waiting.length, 1, "it waits: a was left 5 minutes ago");
  return run;
}

test("C5: a waiting agent goes on at once when the user's change ends its project's move, also where the first account stays the same", async () => {
  // Its own account, the active one too: taking it away leaves the first account as it was.
  const run = await waitsOnB({ projectAccounts: { "prj-a": "a" } });
  const sent = run.h.sent.length;
  await changeSettings(run, { projectAccounts: {} });
  await until(() => run.h.sent.length > sent, "it goes on, with no check and no time passing");
  const { places, waiting } = await run.h.rpc("agentbox.claude.status", {});
  await run.stop();
  assert.deepEqual({ places, waiting }, { places: [], waiting: [] });
});

test("C5: a waiting agent moved alone goes on at once when the user's change ends its own move, also where the first account stays the same", async () => {
  const run = start({ autoSwitch: true, projectAccounts: { "prj-a": "a" } });
  const { h } = run;
  await movedAlone(run);
  run.clock.advance(5 * MINUTE);
  gateway.answers.b = usage(1, 0.9, 429, wallOf(run));
  delete gateway.modelAnswers[`a ${FABLE}`];
  gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn());
  await h.rpc("agentbox.claude.check", {});
  assert.equal((await h.rpc("agentbox.claude.status", {})).waiting.length, 1, "it waits: a was left 5 minutes ago");
  const sent = h.sent.length;
  await changeSettings(run, { projectAccounts: {} });
  await until(() => h.sent.length > sent, "it goes on, with no time passing");
  await run.stop();
});

test("C5: a change of the settings that ends no move leaves a waiting agent off the account it left in the last 30 minutes", async () => {
  const run = await waitsOnB({ projectAccounts: { "prj-a": "a" } });
  const sent = run.h.sent.length;
  await changeSettings(run, { projectAccounts: { "prj-a": "a", "prj-b": "b" } });
  await waitAsLongAgain(300, { atLeastMs: 500 });
  const { places, waiting } = await run.h.rpc("agentbox.claude.status", {});
  await run.stop();
  assert.deepEqual([places.length, waiting.length, run.h.sent.length - sent], [1, 1, 0]);
});

/** agent-1 stopped on a, at its limit as b is, where agent-2 moved the project; then a has room and b answers `then`. */
async function newOneFails(then: Answer, reloadFails = false) {
  const run = start({ autoSwitch: true });
  const { h } = run;
  await h.rpc("agentbox.claude.check", {});
  for (const id of ["agent-1", "agent-2"])
    await h.runHook("agent.open.before", { request: claudeOpen({ agentId: id }) });
  gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn("agent-2"));
  await moveRecorded(h);
  gateway.answers.b = then;
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.turn.after", failedTurn("agent-1"));
  assert.equal((await h.rpc("agentbox.claude.status", {})).waiting.length, 1);
  const sent = h.sent.length;
  if (reloadFails) h.fail["agent.reload"] = true;
  run.clock.advance(5 * MINUTE);
  gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  return { run, h, sent };
}

test("C7: a waiting agent whose project's new account is refused goes on with its old one once that has room, and the app says why", async () => {
  const { run, h, sent } = await newOneFails({ status: 401, headers: { "request-id": "req_1" } });
  await until(
    async () => h.sent.length > sent && (await h.rpc("agentbox.claude.status", {})).switches.length === 2,
    "it goes on with a",
  );
  const { places, switches, waiting } = await h.rpc("agentbox.claude.status", {});
  const told = h.notifications.filter((n) => n.title === "Agent goes on with Claude account Personal");
  const got = [await opensOn(h, "agent-1"), await opensOn(h, "agent-2")];
  await run.stop();
  assert.equal(waiting.length, 0);
  assert.deepEqual(
    [switches[0].agentId, switches[0].from, switches[0].to, switches[0].failed, switches[0].continued],
    ["agent-1", "b", "a", "token-rejected", true],
  );
  assert.deepEqual(
    told.map((n) => n.body),
    [
      "The last check of Second failed (token no longer works), so the agent was opened again with Personal, which has room, and told to go on. See Settings, Claude accounts.",
    ],
  );
  assert.deepEqual(got, ["a", "b"], "it alone: the project stays on b");
  assert.deepEqual(
    places.map((p: { account: string }) => p.account),
    ["b"],
  );
});

test("C7: a waiting agent whose project's new account only gives no usable answer keeps waiting, though its old one has room", async () => {
  const { run, h, sent } = await newOneFails({ status: 529, headers: { "request-id": "req_1" } });
  await waitAsLongAgain(300, { atLeastMs: 500 });
  const { waiting } = await h.rpc("agentbox.claude.status", {});
  await run.stop();
  assert.deepEqual([waiting.length, h.sent.length - sent], [1, 0]);
});

test("C7: a waiting agent that can't be opened again with its old account is told that the check of the new one failed", async () => {
  const { run, h } = await newOneFails({ status: 401, headers: { "request-id": "req_1" } }, true);
  const title = "Agent couldn't go on with Claude account Personal";
  await until(() => h.notifications.some((n) => n.title === title), "the failure is told");
  const { switches } = await h.rpc("agentbox.claude.status", {});
  await run.stop();
  assert.deepEqual([switches[0].to, switches[0].failed, switches[0].continued], ["a", "token-rejected", false]);
  assert.match(
    h.notifications.find((n) => n.title === title)!.body,
    /^The last check of Second failed \(token no longer works\), so the agent was moved to Personal, but /,
  );
});

test("C7: a waiting agent whose project's new account is refused goes on with the third account its notification named, and is not moved back within 30 minutes", async () => {
  const run = start({ autoSwitch: true, accounts: THREE });
  const { h } = run;
  gateway.answers.c = fullFor(20, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  for (const id of ["agent-1", "agent-2"])
    await h.runHook("agent.open.before", { request: claudeOpen({ agentId: id }) });
  gateway.answers.a = usage(1, 0.7, 429, wallOf(run));
  await h.runHook("agent.turn.after", failedTurn("agent-2"));
  await moveRecorded(h);
  gateway.answers.b = { status: 401, headers: { "request-id": "req_1" } };
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.turn.after", failedTurn("agent-1"));
  const named = h.notifications.find((n) => n.title === "All Claude accounts are at their limit");
  assert.match(named!.body, /Third is free first, in 20 min\. The agent goes on by itself/);
  const sent = h.sent.length;
  run.clock.advance(21 * MINUTE);
  gateway.answers.c = usage(0.1, 0.1, 200, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  await until(
    async () => h.sent.length > sent && (await h.rpc("agentbox.claude.status", {})).waiting.length === 0,
    "it goes on with c",
  );
  const { switches, places } = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual([switches[0].from, switches[0].to, switches[0].failed], ["b", "c", "token-rejected"]);
  assert.deepEqual([await opensOn(h, "agent-1"), places[0].account], ["c", "b"], "it alone: the project stays on b");
  // It ran on a until it stopped there, so it is a, and not only b, that it is not moved back to for 30 minutes.
  gateway.answers.a = usage(0.1, 0.1, 200, wallOf(run));
  gateway.answers.c = usage(1, 0.9, 429, wallOf(run));
  await h.rpc("agentbox.claude.check", {});
  await h.runHook("agent.turn.after", failedTurn("agent-1"));
  const waits = (await h.rpc("agentbox.claude.status", {})).waiting;
  await run.stop();
  assert.deepEqual(
    waits.map((w: { from: string }) => w.from),
    ["c"],
  );
});
