import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { createPlugin } from "../server/plugin";
import { Lifetime } from "../server/lifetime";
import { createSwitchboard } from "../server/switchboard/index";
import { CHECK_WAITS_FOR_RESUMES_MS, GO_ON_CALL_MS, OPEN_ACCOUNT_MS } from "../server/claude-accounts";
import {
  BOUND_SLACK_MS,
  boundPassedText,
  HOOK_MARGIN_MS,
  PASEO_REQUEST_BUDGET_MS,
  PluginStop,
  type HookShare,
  type PluginHost,
} from "../server/stop";
import { DEFAULT_LIMITS, hookShares } from "../server/switchboard/limits";
import { boxesRpc, statusRpc } from "../shared/rpc";
import { claudeCheckRpc } from "../shared/claude-rpc";
import { schedulesRpc } from "../shared/switchboard/rpc";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import type { CheckAnswer } from "../shared/claude-model";
import { claudeSettingsDefinition, type ClaudeSettings } from "../shared/claude-settings";
import type { Settings } from "../shared/settings";
import { programOf } from "./client-program";
import { paseoFixture } from "./box-fixtures";
import { createHarness, openRequest, until, boundChecked, checkPastBound, builtInEnv } from "./harness";
import { workspace } from "./fake-host";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { nodesIn } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/*
 * Invariants RB1-RB4: every request Paseo makes of the plugin (an RPC, a usage read, a hook with all of the
 * plugin's handlers of it) is answered within the request budget, whatever an outside call does; long work runs
 * on after the answer, counted by the stop. See invariants RB1 to RB4.
 */

/**
 * How long Paseo waits for one request before it gives up on it and, for a hook, calls none of the plugin's
 * handlers it has not called yet: `REQUEST_TIMEOUT_MS` in Paseo 0.21.2 (see `PASEO_REQUEST_BUDGET_MS`).
 */
const PASEO_REQUEST_TIMEOUT_MS = 30_000;
/** What an RPC or a usage read answers once its budget has run out. */
const LATE = "The plugin did not answer in time";
/** The plugin's ID, which Paseo names in a hook's error. */
const PLUGIN_ID = "agentbox";
/** The vault's own time for a launch in these tests (`PluginDeps.hookBudgetMs`). */
const HOOK_BUDGET_MS = 100;

/**
 * Checks what the user reads when a handler of the launch hook `name` refuses the launch with `error`: Paseo shows
 * "Plugin <id> <hook> failed: <message>" (`before` in `packages/server/src/server/plugins/runtime.ts`, `openSession`
 * in `.../plugins/session-attachments.ts`, as of 0.21.2), and the message is one plain sentence that says what
 * happened and what to do.
 */
function assertLaunchRefusal(name: string, error: Error | undefined) {
  assert.ok(error, `a handler of ${name} refuses the launch once its share has run out`);
  const sentence = error.message;
  const shown = `Plugin ${PLUGIN_ID} ${name} failed: ${sentence}`;
  assert.notEqual(sentence, LATE, `${shown}: more than that the plugin did not answer`);
  assert.match(sentence, /^Agentbox [^.!?]+\.$/, `${shown}: one sentence, naming the plugin`);
  assert.match(sentence, /took too long/, `${shown}: says what happened`);
  assert.match(sentence, /start it again/, `${shown}: says what to do`);
}

const HOUR = 3_600_000;
const MODEL = "claude-fable-5-2";

/** A promise that never settles: an outside call that never answers. */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/**
 * `target` with every call hanging while `hangs()` says so; `ref` hands out a handle (it is no call to Paseo),
 * whose calls hang the same way.
 */
function hanging<T extends object>(target: T, hangs: () => boolean): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      const value: unknown = Reflect.get(object, key, receiver);
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          if (key === "ref") return hanging(value.apply(object, args) as object, hangs);
          return hangs() ? never() : value.apply(object, args);
        };
      }
      return value !== null && typeof value === "object" ? hanging(value, hangs) : value;
    },
  });
}

/** A promise's outcome, readable without awaiting it. */
function watched<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T; error?: Error } = { done: false };
  promise.then(
    (value) => Object.assign(state, { done: true, value }),
    (error: unknown) => Object.assign(state, { done: true, error }),
  );
  return state;
}

function usage(fiveHour: number, week: number, status = 200): CheckAnswer {
  const now = Date.now();
  return {
    status,
    headers: {
      "anthropic-ratelimit-unified-5h-utilization": String(fiveHour),
      "anthropic-ratelimit-unified-5h-reset": String(Math.round((now + 2 * HOUR) / 1000)),
      "anthropic-ratelimit-unified-7d-utilization": String(week),
      "anthropic-ratelimit-unified-7d-reset": String(Math.round((now + 72 * HOUR) / 1000)),
      "anthropic-ratelimit-unified-status": status === 429 ? "rejected" : "allowed",
    },
  };
}

const ROOM = () => usage(0.1, 0.2);
const FULL = () => usage(1, 0.9, 429);

interface Options {
  /** The plugin's settings; a vault whose every call hangs unless `vault` is false. */
  vault?: boolean;
  /** What a launch does when the vault gives it no session. */
  onFailure?: Settings["onFailure"];
  claude?: Partial<ClaudeSettings>;
  /** The Claude accounts' settings read never answers, from the start on. */
  claudeReadHangs?: boolean;
  /** The answer of a Claude account check, by account and model (null for the general check); undefined hangs. */
  answer?: (account: string, model: string | null) => CheckAnswer | undefined;
}

/**
 * The plugin with a stand-in Paseo whose calls (its API, settings reads, notifications) hang once `hang` is set,
 * an Infisical, a proxy, a box command and a Paseo CLI that never answer, and Claude account checks as
 * `options.answer` says. The plugin's clock (`clock`), on which every time of the plugin runs (the request budget, the
 * hook bounds, the Claude accounts' waits), moves only when the test advances it.
 */
/**
 * One start that reads Podman and the image for the setup checklist (`HOST_FACTS_MS` keeps that read), so a start the
 * test measures after it waits on no Podman run: the stand-in runs in real time, and moving the plugin's clock past the
 * start's budget while it runs would refuse the start.
 */
async function podmanRead(run: ReturnType<typeof start>): Promise<void> {
  await run.h.runHook("command.run.before", {
    request: { workspaceId: "ws-a", cwd: "/projects/prj-a", purpose: "setup", command: "true", env: {} },
  });
}

function start(t: TestContext, options: Options = {}) {
  const h = createHarness(
    options.vault === false
      ? { projectId: "" }
      : {
          infisicalUrl: "https://192.0.2.10",
          defaultServices: ["test-b"],
          ...(options.onFailure ? { onFailure: options.onFailure } : {}),
        },
    {
      gatewayUrl: "http://192.0.2.10/account/{account}",
      probe: false,
      autoSwitch: true,
      accounts: [
        { name: "a", label: "Personal", tokenCreated: "", autoSelect: true },
        { name: "b", label: "Second", tokenCreated: "", autoSelect: true },
      ],
      activeAccount: "a",
      ...options.claude,
    },
  );
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const state = { hang: false };
  const hangs = () => state.hang;
  h.paseo.agents = hanging(h.paseo.agents, hangs);
  h.paseo.workspaces = hanging(h.paseo.workspaces, hangs);
  h.paseo.projects = hanging(h.paseo.projects, hangs);
  h.paseo.providers = hanging(h.paseo.providers, hangs);
  const server = h.server as any;
  const send = server.notifications.send;
  server.notifications.send = (input: unknown) => (state.hang ? never() : send(input));
  const register = server.registerSettings.bind(server);
  let messagesReads = 0;
  let claudeReads = 0;
  server.registerSettings = (definition: { id: string }) => {
    const handle = register(definition);
    return {
      ...handle,
      read: () => {
        if (definition.id === messagesDefinition.id) messagesReads++;
        if (definition.id === claudeSettingsDefinition.id) claudeReads++;
        const hangs = state.hang || (options.claudeReadHangs === true && definition.id === claudeSettingsDefinition.id);
        return hangs ? never() : handle.read();
      },
    };
  };
  // Paseo's CLI: the fixture, told to hang.
  const bin = mkdtempSync(join(tmpdir(), "av-cli-"));
  paseoFixture(bin);
  const paseoHome = join(bin, "home");
  mkdirSync(paseoHome);
  writeFileSync(join(paseoHome, "behavior"), "hang");
  const builtIn = builtInEnv();
  const clock = manualClock({ wall: Date.now() });
  const probes: string[] = [];
  const logs: string[] = [];
  /**
   * The Switchboard part's hook handlers: each by its hook's name, its place among that hook's handlers, and the share
   * it registered with.
   */
  const partHooks: Array<{ name: string; index: number; share: HookShare }> = [];
  // Infisical and the proxy: no call answers.
  const nothingAnswers = () => new Proxy({}, { get: (_, key) => (key === "then" ? undefined : () => never()) }) as any;
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    time: clock.clock,
    daemonEnv: { ...builtIn, PATH: `${bin}:${builtIn.PATH}`, PASEO_HOME: paseoHome },
    log: boundChecked((m) => logs.push(m)),
    switchboard: (host, deps) =>
      createSwitchboard(
        {
          ...host,
          addHook: (name, handler, share) => {
            partHooks.push({
              name,
              index: h.hookHandlers().filter(([registered]) => registered === name).length,
              share,
            });
            return host.addHook(name, handler, share);
          },
        },
        deps,
      ),
    pruneIntervalMs: 60_000,
    hookBudgetMs: HOOK_BUDGET_MS,
    dataDir: join(h.dir, "data"),
    createApi: nothingAnswers,
    fetchCa: () => never(),
    connectionTest: { createApi: nothingAnswers, fetchCa: () => never() },
    claudeProbe: (url: string, signal?: AbortSignal, model?: string) => {
      const account = /\/account\/([^/]+)\//.exec(url)?.[1] ?? "";
      probes.push(`${account} ${model ?? "general"}`);
      const answer = options.answer ? options.answer(account, model ?? null) : state.hang ? undefined : ROOM();
      if (answer) return Promise.resolve(answer);
      // Hangs until the plugin's stop, as a real check would end then.
      return new Promise<CheckAnswer>((_, reject) =>
        signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true }),
      );
    },
  });
  t.after(() => stopOnManualClock(stop, clock.advance));
  return {
    h,
    state,
    clock,
    probes,
    logs,
    partHooks,
    messagesReads: () => messagesReads,
    claudeReads: () => claudeReads,
  };
}

/**
 * An agent's open of a Claude agent before the outside calls hang, as RB1 and RB2 begin: the vault never answers, so the
 * open waits for its session until the vault's own time (`HOOK_BUDGET_MS`), which passes on the plugin's clock once
 * the test moves it.
 */
async function firstOpen(run: ReturnType<typeof start>): Promise<void> {
  const opening = watched(run.h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) }));
  await until(() => opening.done || run.clock.dueIn().includes(HOOK_BUDGET_MS), "the open waits for its session");
  if (!opening.done) run.clock.advance(HOOK_BUDGET_MS);
  await until(() => opening.done, "the open answers once the vault's own time has passed");
}

/** One input with the fields of every RPC's input, as P1's (test/stop.test.ts). */
const ANY_INPUT = {
  projectId: "prj-a",
  workspaceId: "ws-a",
  refresh: true,
  dismissChange: true,
  clientId: "id-new",
  clientSecret: "secret-new",
  account: "a",
};

/** One payload with the fields of every hook's payload: a failed turn of agent-1, which is open on account a. */
const ANY_HOOK = {
  request: openRequest({ agentId: "agent-2", provider: "claude" }),
  workspace: {
    id: "ws-new",
    projectId: "prj-a",
    cwd: "/",
    name: null,
    archivedAt: null,
    untrusted: true,
    metadata: {},
  },
  agent: {
    id: "agent-1",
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

/**
 * Calls `request` as Paseo does and moves the plugin's clock on by the budget it gets, `ms`; answers what the plugin
 * answered. Fails unless the request set exactly one timer of `ms` (its budget) and answered once it ran out.
 */
async function withinBudget(run: ReturnType<typeof start>, what: string, request: () => Promise<unknown>, ms: number) {
  const mark = run.clock.mark();
  const budgets = () => run.clock.setSince(mark).filter((set) => set === ms).length;
  const answer = watched(Promise.resolve().then(request));
  await until(() => answer.done || budgets() > 0, `${what} answers or gets a budget`);
  assert.equal(budgets(), 1, `${what} gets one budget of the request`);
  if (!answer.done) run.clock.advance(ms);
  await until(() => answer.done, `${what} answers once its budget has run out`);
  return answer;
}

/**
 * The share a hook handler got when it was called after `mark` (`run.clock.mark()`): the longest timer it set at its
 * call, as its own bound and the measuring of it lie below its share; undefined when it set none.
 */
function shareSince(run: ReturnType<typeof start>, mark: number): number | undefined {
  const set = run.clock.setSince(mark);
  return set.length > 0 ? Math.max(...set) : undefined;
}

test("RB1: with every outside call hanging, every RPC and usage read the plugin registered answers within the request budget", async (t) => {
  assert.ok(PASEO_REQUEST_BUDGET_MS < PASEO_REQUEST_TIMEOUT_MS, "the budget is below Paseo's time for a request");
  const run = start(t);
  const { h, state } = run;
  await firstOpen(run);
  state.hang = true;
  const names = h.rpcNames();
  // Every RPC the plugin registers: the vault's, the Claude accounts', the boxes' and the Switchboard part's.
  for (const { name } of [statusRpc, claudeCheckRpc, boxesRpc, schedulesRpc])
    assert.ok(names.includes(name), `${name} is registered`);
  for (const name of names) {
    const answer = await withinBudget(run, name, () => h.rpc(name, ANY_INPUT), PASEO_REQUEST_BUDGET_MS);
    if (answer.error && answer.error.message !== LATE)
      assert.ok(answer.error.message.length > 0, `${name} answers an error with a message`);
  }
  const usage = h.usageSource();
  await withinBudget(run, "the usage discovery", () => usage.discover({ kind: "global" }), PASEO_REQUEST_BUDGET_MS);
  const read = await withinBudget(run, "the usage read", () => usage.fetch({ account: "a" }), PASEO_REQUEST_BUDGET_MS);
  assert.equal(
    read.error?.message,
    LATE,
    "a usage read whose check hangs answers that the plugin did not answer in time",
  );
});

/**
 * Calls the handlers of one hook as Paseo 0.21.2 does (`PluginHookHandlers.invoke`): one after another in one
 * request, which it cancels once `PASEO_REQUEST_TIMEOUT_MS` have passed, so no handler after that is called. Time
 * passes here only by the shares the test moves the clock on by: every handler is taken to need its whole share, as
 * when every outside call hangs. A handler with no budget is never answered: Paseo cancels the request. A handler
 * of a launch hook (`launch`) refuses once its share has run out, and Paseo calls no handler after it (the
 * launch fails: `invoke` and `openSession` let the error through); any other answers.
 */
async function paseoInvoke(
  run: ReturnType<typeof start>,
  name: string,
  handlers: Array<(payload: unknown) => Promise<unknown>>,
  payload: unknown,
  launch = false,
) {
  let elapsed = 0;
  let called = 0;
  for (const handler of handlers) {
    if (elapsed >= PASEO_REQUEST_TIMEOUT_MS) break;
    called++;
    const mark = run.clock.mark();
    const answer = watched(handler(payload));
    const share = shareSince(run, mark);
    if (share === undefined) {
      elapsed = PASEO_REQUEST_TIMEOUT_MS;
      continue;
    }
    elapsed += share;
    run.clock.advance(share);
    await until(() => answer.done, `a handler of ${name} answers once its share has run out`);
    if (launch) {
      assertLaunchRefusal(name, answer.error);
      break;
    }
    assert.equal(answer.error, undefined, `a handler of ${name} answers, also when its share runs out`);
  }
  return { called, elapsed };
}

/**
 * Calls each handler of the launch hook `name` as the first Paseo calls, as when those before it answered: each
 * refuses the launch once its share has run out, and Paseo calls none after it. Answers their shares together.
 */
async function eachRefusesFirst(
  run: ReturnType<typeof start>,
  name: string,
  handlers: Array<(payload: unknown) => Promise<unknown>>,
) {
  let shares = 0;
  for (const [i, handler] of handlers.entries()) {
    const { called, elapsed } = await paseoInvoke(run, name, [handler, ...handlers.slice(i + 1)], ANY_HOOK, true);
    assert.equal(called, 1, `handler ${i + 1} of ${name} refuses the launch, and Paseo calls none after it`);
    shares += elapsed;
  }
  return shares;
}

test("RB2: with every outside call hanging, the handlers of each hook answer within their shares, which together stay within the request budget, so Paseo calls every one", async (t) => {
  const run = start(t);
  const { h, state } = run;
  await firstOpen(run);
  state.hang = true;
  const byName = new Map<string, Array<(payload: unknown) => Promise<unknown>>>();
  for (const [name, handler] of h.hookHandlers()) byName.set(name, [...(byName.get(name) ?? []), handler]);
  for (const name of ["agent.open.before", "agent.turn.after", "workspace.create.after"])
    assert.ok(byName.has(name), `${name} is registered`);
  assert.ok(
    (byName.get("agent.turn.after")?.length ?? 0) >= 2,
    "agent.turn.after has the Claude accounts' handler and the Switchboard part's",
  );
  const launches = launchHooksOf([...byName.keys()]);
  for (const [name, handlers] of byName) {
    if (launches.includes(name)) {
      // A launch hook's handler refuses the launch once its share has run out; Paseo calls none after it.
      const shares = await eachRefusesFirst(run, name, handlers);
      assert.ok(
        shares <= PASEO_REQUEST_BUDGET_MS,
        `the shares of ${name} together (${shares} ms) stay within the request budget`,
      );
      continue;
    }
    const { called, elapsed } = await paseoInvoke(run, name, handlers, ANY_HOOK);
    assert.equal(called, handlers.length, `Paseo calls every handler of ${name}`);
    assert.ok(
      elapsed <= PASEO_REQUEST_BUDGET_MS,
      `the shares of ${name} together (${elapsed} ms) stay within the request budget`,
    );
  }
});

/**
 * Of the hooks `names`, those whose answer can carry a session: Paseo's SDK lets them answer a request with `env`,
 * the variables a launch gets (`PluginHookResult`), read with the TypeScript checker rather than listed by hand.
 */
function launchHooksOf(names: readonly string[]): string[] {
  const file = join(ROOT, "test", "held-launch-hooks.ts");
  const code = [
    'import type { PluginHookResult } from "@getpaseo/plugin/server";',
    ...names.map((name, i) => `export type Result${i} = Exclude<PluginHookResult<${JSON.stringify(name)}>, void>;`),
  ].join("\n");
  const program = programOf([file], new Map([[file, code]]));
  const checker = program.getTypeChecker();
  const aliases = program.getSourceFile(file)!.statements.filter(ts.isTypeAliasDeclaration);
  assert.equal(aliases.length, names.length);
  return names.filter((_, i) => checker.getTypeAtLocation(aliases[i]!.name).getProperty("env") !== undefined);
}

for (const onFailure of ["block", "start-without"] as const) {
  test(`RB2: a launch hook that runs out of its share refuses the launch, it never lets it go on without its session (onFailure ${onFailure})`, async (t) => {
    // The vault is set up and never answers, and the Claude accounts' settings read never answers either, so an
    // agent's open waits for its session until the vault's own time and for its account until its bound, neither
    // of which the test lets pass. Each launch hook's share runs out as soon as it is called.
    const run = start(t, { onFailure, claudeReadHangs: true });
    const { h } = run;
    assert.equal(h.settings().infisicalUrl, "https://192.0.2.10", "the vault is set up");
    const names = [...new Set(h.hookHandlers().map(([name]) => name))];
    const launches = launchHooksOf(names);
    for (const name of ["agent.open.before", "terminal.create.before", "command.run.before"])
      assert.ok(launches.includes(name), `${name} is a launch hook`);
    for (const name of launches) {
      const handlers = h
        .hookHandlers()
        .filter(([registered]) => registered === name)
        .map(([, handler]) => handler);
      await eachRefusesFirst(run, name, handlers);
    }
  });
}

test("RB2: an agent's open decides its Claude account within a bound below the open hook's share, the read of the settings included, and goes on without one", async (t) => {
  // The Claude accounts' settings are never read; no vault is set up, so only the account is decided.
  const run = start(t, { vault: false, claudeReadHangs: true });
  const { h, clock } = run;
  // The setup check reads Paseo's providers first (S5 11); the account decision, which reads its settings, after it.
  // The read may begin at the start before (a store's read hangs once for all who wait on it).
  const reads = run.claudeReads();
  await podmanRead(run);
  const mark = clock.mark();
  // The open's own bound and its hook's time are as long as the decision's bound (`boundMs` is the larger of the two),
  // so the decision's bound is the third of that length. It comes only after the setup check and the wrap, which wait
  // on the plugin's clock too: the clock moves only once they have passed.
  const bounds = () => clock.dueIn().filter((ms) => ms === OPEN_ACCOUNT_MS).length;
  const before = bounds();
  const bound = () => bounds() >= before + 3;
  const opened = watched(h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) }));
  const share = shareSince(run, mark);
  await until(
    () => opened.done || (run.claudeReads() > reads && bound()),
    "the open answers, or its account decision has a bound",
  );
  assert.ok(share !== undefined && share > OPEN_ACCOUNT_MS, "the open hook's share, beyond the decision's bound");
  clock.advance(OPEN_ACCOUNT_MS);
  await until(() => opened.done, "the open answers once its account decision's bound has passed");
  assert.equal(opened.error, undefined, `the launch is not refused: ${opened.error?.message}`);
  assert.equal(
    (opened.value as { env?: Record<string, string> } | undefined)?.env?.CLAUDE_GATEWAY_ACCOUNT,
    undefined,
    "no account: none is known",
  );
});

test("RB2: after the Claude accounts' handler of agent.turn.after hangs on a failed turn, Paseo still calls the Switchboard part's", async (t) => {
  const run = start(t, { vault: false });
  const { h, state } = run;
  h.setMessages({ activeIn: "agentbox", schedules: [{ scheduleId: "sched-1", push: true }] });
  await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
  // The failed turn's checks and Paseo's description of the agent never answer.
  state.hang = true;
  const handlers = h
    .hookHandlers()
    .filter(([name]) => name === "agent.turn.after")
    .map(([, handler]) => handler);
  const reads = run.messagesReads();
  const { called } = await paseoInvoke(run, "agent.turn.after", handlers, ANY_HOOK);
  assert.equal(called, handlers.length, "Paseo calls the Switchboard part's handler after the Claude accounts' one");
  assert.ok(run.messagesReads() > reads, "the Switchboard part's handler ran: it read its settings");
});

test("RB2: a hook handler whose share would take its hook's shares past the request budget cannot be registered", () => {
  const host = new PluginStop().host(createHarness({}).server);
  const handler = async () => undefined;
  host.addHook("agent.turn.after", handler, { budgetMs: 10_000, boundMs: 0 });
  assert.throws(
    () => host.addHook("agent.turn.after", handler, { budgetMs: PASEO_REQUEST_BUDGET_MS - 9_999, boundMs: 0 }),
    /beyond the 25000 ms of a request/,
  );
  // A share of what the handlers before it left fits; then nothing is left for another.
  host.addHook("agent.turn.after", handler, { budgetMs: PASEO_REQUEST_BUDGET_MS - 10_000, boundMs: 0 });
  assert.throws(
    () => host.addHook("agent.turn.after", handler, { budgetMs: 1, boundMs: 0 }),
    /beyond the 25000 ms of a request/,
  );
  // Another hook has a budget of its own.
  host.addHook("agent.turn.before", handler, { budgetMs: PASEO_REQUEST_BUDGET_MS, boundMs: 0 });
});

test("RB2: a hook handler still running past its own bound is measured: the stop logs one line that names the hook, and none for a handler that keeps it", async () => {
  // A clock the test moves, with its timers.
  const { clock, advance } = manualClock();
  const lines: string[] = [];
  const h = createHarness({});
  const host = new PluginStop({ clock, log: (line) => lines.push(line) }).host(h.server);
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let given: number | null = null;
  host.addHook(
    "agent.turn.after",
    async (_event, { deadline }) => {
      given = deadline.left();
      await released;
    },
    { budgetMs: 5_000, boundMs: 1_000 },
  );
  host.addHook("agent.turn.before", async () => undefined, { budgetMs: 5_000, boundMs: 1_000 });
  // Ends at its bound, by its deadline: also when the clock moves past the bound and the slack at once.
  host.addHook(
    "workspace.create.after",
    async (_event, { deadline }) => {
      await deadline.run(Infinity, () => new Promise<never>(() => undefined)).catch(() => undefined);
    },
    { budgetMs: 5_000, boundMs: 1_000 },
  );
  const late = h.runHook("agent.turn.after", {});
  const atBound = h.runHook("workspace.create.after", {});
  await h.runHook("agent.turn.before", {});
  assert.equal(given, 1_000, "the handler gets its own bound as a deadline");
  const looked = () => new Promise<void>((resolve) => setImmediate(resolve));
  advance(1_000 + BOUND_SLACK_MS - 1);
  await looked();
  assert.deepEqual(lines, []);
  advance(1);
  await looked();
  await atBound;
  assert.deepEqual(lines, [boundPassedText("agent.turn.after", 1_000)], "one line, naming the hook");
  advance(10_000);
  await looked();
  release();
  await late;
  assert.equal(lines.length, 1, "logged once");
});

test("RB2: a hook handler is measured on the stop's clock, not on real time", async () => {
  // The stop's clock, which the test moves by hand.
  const stopClock = manualClock();
  const lines: string[] = [];
  const h = createHarness({});
  const host = new PluginStop({
    clock: stopClock.clock,
    log: (line) => lines.push(line),
  }).host(h.server);
  host.addHook("agent.turn.before", () => never(), { budgetMs: 5_000, boundMs: 1_000 });
  const looked = () => new Promise<void>((resolve) => setImmediate(resolve));
  // The handler runs on and never answers; the clock moves past its bound and the slack, short of its budget.
  void h.runHook("agent.turn.before", {});
  await looked();
  assert.deepEqual(lines, [], "nothing measured while the stop's clock stands");
  stopClock.advance(1_000 + BOUND_SLACK_MS);
  await looked();
  assert.deepEqual(lines, [boundPassedText("agent.turn.before", 1_000)], "measured on the stop's clock");
});

test("RB2: the handler of workspace.create.after, which ends at its bound through `answerWithin`, is measured on the plugin's clock, not on real time", async (t) => {
  const name = "workspace.create.after";
  const seen = registered(t);
  const run = start(t, { vault: false });
  // Paseo's calls hang, and the plugin's clock moves only when the test advances it: the handler's work outlasts its
  // bound.
  run.state.hang = true;
  const { share } = seen.find((r) => r.name === name)!;
  const handler = run.h.hookHandlers().find(([hook]) => hook === name)![1];
  const answer = watched(handler(ANY_HOOK));
  const measuring = () => run.clock.dueIn().includes(share.boundMs + BOUND_SLACK_MS);
  await until(measuring, `the bound of ${name} is measured on the plugin's clock`);
  assert.equal(answer.done, false, "the handler still runs");
  run.clock.advance(share.boundMs);
  await until(() => answer.done, `the handler of ${name} answers once the plugin's clock ends it at its bound`);
});

test("RB2: the Claude accounts' handler of agent.turn.before, which ends at its bound on the plugin's clock, is measured on that clock, not on real time", async (t) => {
  const name = "agent.turn.before";
  const seen = registered(t);
  const run = start(t, { vault: false, claudeReadHangs: true });
  // The store's first read hangs, and the plugin's clock moves only when the test advances it: the handler's work
  // outlasts its bound.
  const { share } = seen.find((r) => r.name === name)!;
  const handler = run.h.hookHandlers().find(([hook]) => hook === name)![1];
  const answer = watched(handler(ANY_HOOK));
  const measuring = () => run.clock.dueIn().includes(share.boundMs + BOUND_SLACK_MS);
  await until(measuring, `the bound of ${name} is measured on the plugin's clock`);
  assert.equal(answer.done, false, "the handler still runs");
  run.clock.advance(share.boundMs);
  await until(() => answer.done, `the handler of ${name} answers once the plugin's clock ends it at its bound`);
});

test("RB2: a hook handler past its own bound fails the test with the line that names the hook and the bound", () => {
  const line = boundPassedText("agent.turn.after", 1_000);
  boundChecked(() => undefined)(line);
  assert.throws(checkPastBound, (error: Error) => error.message.includes(line));
});

test("RB2: a hook handler whose own bound and the margin would pass its share cannot be registered", () => {
  const host = new PluginStop().host(createHarness({}).server);
  const handler = async () => undefined;
  host.addHook("agent.turn.after", handler, { budgetMs: 5_000, boundMs: 5_000 - HOOK_MARGIN_MS });
  assert.throws(
    () => host.addHook("agent.turn.before", handler, { budgetMs: 5_000, boundMs: 5_000 - HOOK_MARGIN_MS + 1 }),
    /passes its share/,
  );
  // A share of what the handlers before it left, 20 s here, with a bound beyond it less the margin.
  assert.throws(
    () => host.addHook("agent.turn.after", handler, { budgetMs: 20_000, boundMs: 20_000 - HOOK_MARGIN_MS + 1 }),
    /passes its share/,
  );
  // A handler with no bound, or none that is a number of ms, has none below its share.
  for (const boundMs of [Infinity, Number.NaN, -1]) {
    assert.throws(
      () => host.addHook("agent.close.after", handler, { budgetMs: 5_000, boundMs }),
      /passes its share|no bound/,
      String(boundMs),
    );
  }
  // A registration refused takes nothing of its hook's budget.
  host.addHook("agent.turn.after", handler, { budgetMs: 20_000, boundMs: 20_000 - HOOK_MARGIN_MS });
  host.addHook("agent.turn.before", handler, { budgetMs: PASEO_REQUEST_BUDGET_MS, boundMs: 0 });
});

/**
 * Every hook handler registration a plugin made from here on asks the stop's host for (`PluginStop.host`, wrapped for
 * the test): the hook, the share and bound it asks for, and the error when the host refuses it. In the order of the
 * registrations, so one hook's in the order of its handlers.
 */
function registered(t: TestContext) {
  const seen: Array<{ name: string; share: HookShare; refused: string | null }> = [];
  const real = PluginStop.prototype.host;
  t.mock.method(
    PluginStop.prototype,
    "host",
    function (this: PluginStop, server: Parameters<typeof real>[0]): PluginHost {
      const host = real.call(this, server);
      const addHook: PluginHost["addHook"] = (name, handler, share) => {
        try {
          const remove = host.addHook(name, handler, share);
          seen.push({ name, share, refused: null });
          return remove;
        } catch (error) {
          seen.push({ name, share, refused: (error as Error).message });
          return () => undefined;
        }
      };
      return { ...host, addHook };
    },
  );
  return seen;
}

/**
 * Every hook handler registration of the plugin, its vault, Claude accounts and Switchboard parts (`registered`).
 * Read from the registrations themselves, so a handler added later is in it without a change here; the plugin is
 * made with its own timings, not a test's shorter ones.
 */
function registrations(t: TestContext) {
  const seen = registered(t);
  const h = createHarness({ projectId: "" });
  const { clock, advance } = manualClock();
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => undefined),
    dataDir: join(h.dir, "data"),
    time: clock,
  });
  t.after(() => stopOnManualClock(stop, advance));
  return { h, seen };
}

test("RB2: every hook handler the plugin registers has its own bound, which with the margin stays below its share", (t) => {
  const { h, seen } = registrations(t);
  const names = new Set(seen.map((r) => r.name));
  // The vault's, the Claude accounts' and the Switchboard part's.
  for (const name of [
    "agent.open.before",
    "terminal.create.before",
    "agent.turn.before",
    "agent.turn.after",
    "agent.close.after",
    "workspace.create.after",
  ]) {
    assert.ok(names.has(name), `${name} is registered`);
  }
  assert.deepEqual(
    seen.filter((r) => r.refused !== null).map((r) => `${r.name}: ${r.refused}`),
    [],
    "registrations whose own bound with the margin passes their share",
  );
  for (const { name, share } of seen)
    assert.ok(Number.isFinite(share.boundMs) && share.boundMs >= 0, `${name} names its own bound: ${share.boundMs}`);
  assert.equal(h.hookHandlers().length, seen.length, "every registration reached Paseo through the host");
});

/**
 * Calls the `nth` handler of hook `name` of the plugin `start(t, options)` makes, after `setup`, with `payload`, while
 * its work hangs (as `setup` makes it) and its share's timer never fires, and fires only the timers of its own bound
 * (`HookShare.boundMs`, as its registration names it) it set on the plugin's clock: fails unless the handler waits for its work until then
 * and answers then, so the bound it answers within is the one it declares.
 */
async function answersWithinOwnBound(
  t: TestContext,
  options: Options,
  name: string,
  nth: number,
  setup: (run: ReturnType<typeof start>) => Promise<void>,
  payload: unknown,
) {
  const seen = registered(t);
  const run = start(t, options);
  await setup(run);
  const { share } = seen.filter((r) => r.name === name)[nth]!;
  const handler = run.h.hookHandlers().filter(([hook]) => hook === name)[nth]![1];
  assert.ok(share.boundMs > 0, `the handler of ${name} awaits within a bound of its own: ${share.boundMs}`);
  const onClock = () => run.clock.dueIn().includes(share.boundMs);
  const answer = watched(handler(payload));
  await until(() => answer.done || onClock(), `the handler of ${name} answers, or sets its own bound`);
  assert.equal(answer.done, false, `the handler of ${name} waits for its work while its own bound has not passed`);
  run.clock.advance(share.boundMs);
  await until(() => answer.done, `the handler of ${name} answers once its own bound has passed`);
  assert.equal(answer.error, undefined, `the handler of ${name} answers: ${answer.error?.message}`);
}

test("RB2: the Claude accounts' handler of agent.turn.after answers within its own bound while a failed turn's checks hang", async (t) => {
  await answersWithinOwnBound(
    t,
    { vault: false },
    "agent.turn.after",
    0,
    async ({ h, state }) => {
      await h.runHook("agent.open.before", { request: openRequest({ provider: "claude" }) });
      // Paseo's description of the agent and the checks never answer.
      state.hang = true;
    },
    ANY_HOOK,
  );
});

test("RB2: the Claude accounts' handler of agent.turn.before answers within its own bound while the store's first read hangs", async (t) => {
  await answersWithinOwnBound(
    t,
    { vault: false, claudeReadHangs: true },
    "agent.turn.before",
    0,
    async () => undefined,
    ANY_HOOK,
  );
});

test("RB2: the handler of workspace.create.after answers within its own bound while Paseo's metadata write hangs", async (t) => {
  await answersWithinOwnBound(
    t,
    { vault: false },
    "workspace.create.after",
    0,
    async ({ state }) => {
      state.hang = true;
    },
    ANY_HOOK,
  );
});

test("RB2: a hook handler cannot be registered without its share and its own bound: the typecheck refuses it, and so does the registration", () => {
  const file = join(ROOT, "test", "held-hook-share.ts");
  const code = [
    'import { HOOK_MARGIN_MS, type PluginHost } from "../server/stop";',
    "declare const host: PluginHost;",
    'host.addHook("agent.turn.after", async () => undefined);',
    'host.addHook("agent.turn.after", async () => undefined, {});',
    'host.addHook("agent.turn.after", async () => undefined, { budgetMs: 1 });',
    'host.addHook("agent.turn.after", async () => undefined, { boundMs: 0 });',
    'host.addHook("agent.turn.after", async () => undefined, { budgetMs: HOOK_MARGIN_MS, boundMs: 0 });',
  ].join("\n");
  const program = programOf([file], new Map([[file, code]]));
  const source = program.getSourceFile(file)!;
  const refused = program
    .getSemanticDiagnostics(source)
    .map((d) => source.getLineAndCharacterOfPosition(d.start!).line + 1);
  assert.deepEqual(
    [...new Set(refused)],
    [3, 4, 5, 6],
    "the typecheck refuses a registration without a share or a bound, and only those",
  );
  const host = new PluginStop().host(createHarness({}).server);
  const unchecked = host.addHook as (name: string, handler: () => Promise<undefined>, share?: object) => () => void;
  for (const share of [undefined, {}, { budgetMs: 0 }, { budgetMs: Number.NaN }]) {
    assert.throws(
      () => unchecked("agent.turn.after", async () => undefined, share),
      /has no share of the request budget/,
      `share ${JSON.stringify(share)}`,
    );
  }
  assert.throws(
    () => unchecked("agent.turn.after", async () => undefined, { budgetMs: HOOK_MARGIN_MS }),
    /names no bound of its own/,
    "a share with no bound",
  );
  host.addHook("agent.turn.after", async () => undefined, { budgetMs: PASEO_REQUEST_BUDGET_MS, boundMs: 0 });
});

/**
 * What each of the Switchboard part's hook handlers may take at most before it answers, by its own limits
 * (`server/switchboard/limits.ts`): the turn handler's reads together and the one write that may be under way when
 * they end, and the reads of the agent instructions an agent's start waits for.
 */
const PART_HOOK_LIMITS: Readonly<Record<string, number>> = {
  "agent.turn.after": DEFAULT_LIMITS.turnAfterMs + DEFAULT_LIMITS.paseoCallMs,
  "agent.open.before": DEFAULT_LIMITS.instructionsMs,
};

test("RB2: each hook handler of the Switchboard part has its own time limit (the turn handler's with one write under way) as its bound and the share hookShares gives it, beyond that limit by the margin, and its hook's shares stay within the request budget", async (t) => {
  const run = start(t, { vault: false });
  const { h, state, partHooks } = run;
  assert.deepEqual(
    partHooks.map(({ name }) => name).sort(),
    Object.keys(PART_HOOK_LIMITS).sort(),
    "every hook the part registers has its limit here",
  );
  const shares = hookShares(DEFAULT_LIMITS);
  const fromHookShares: Readonly<Record<string, HookShare>> = {
    "agent.turn.after": shares.turnAfter,
    "agent.open.before": shares.openBefore,
  };
  state.hang = true;
  for (const { name, index, share: registeredShare } of partHooks) {
    // Every handler of the hook, as Paseo calls them: each gets its share, and the test lets it run out.
    const handlers = h
      .hookHandlers()
      .filter(([registered]) => registered === name)
      .map(([, handler]) => handler);
    const own: number[] = [];
    const readSettings: boolean[] = [];
    for (const handler of handlers) {
      const mark = run.clock.mark();
      const reads = run.messagesReads();
      const answer = watched(handler(ANY_HOOK));
      const given = shareSince(run, mark);
      assert.ok(given !== undefined, `a handler of ${name} gets a share`);
      own.push(given);
      run.clock.advance(given);
      await until(() => answer.done, `a handler of ${name} answers once its share has run out`);
      readSettings.push(run.messagesReads() > reads);
    }
    if (name === "agent.turn.after") {
      // The Claude accounts' handler is registered first and the part's last, so Paseo calls the part's after it.
      assert.equal(
        index,
        handlers.length - 1,
        "the Switchboard part's handler is the last handler of agent.turn.after",
      );
      assert.ok(
        readSettings.at(-1),
        "the last handler of agent.turn.after is the Switchboard part's: it read its settings",
      );
    }
    const share = own[index]!;
    assert.deepEqual(
      registeredShare,
      fromHookShares[name],
      `the part's share and bound of ${name} are the ones hookShares gives it`,
    );
    assert.equal(share, registeredShare.budgetMs, `the part's handler of ${name} gets the share it registered with`);
    const limit = PART_HOOK_LIMITS[name]!;
    assert.equal(
      registeredShare.boundMs,
      limit,
      `the part's handler of ${name} names its own limit (${limit} ms) as its bound`,
    );
    assert.ok(
      share - limit >= HOOK_MARGIN_MS,
      `the part's limit of ${name} (${limit} ms) stays ${HOOK_MARGIN_MS} ms or more below its share (${share} ms)`,
    );
    const together = own.reduce((sum, ms) => sum + ms, 0);
    assert.ok(
      together <= PASEO_REQUEST_BUDGET_MS,
      `the shares of ${name} together (${together} ms) stay within the request budget`,
    );
  }
});

test("RB3: a check of one Claude account answers within the request budget while the waiting agents' resumes hang on their checks with the agents' model", async (t) => {
  const names = ["a", "b", "c", "d", "e"];
  const general: Record<string, CheckAnswer> = Object.fromEntries(names.map((n) => [n, FULL()]));
  let modelHangs = false;
  const run = start(t, {
    vault: false,
    claude: {
      accounts: names.map((name) => ({ name, label: name.toUpperCase(), tokenCreated: "", autoSelect: true })),
      activeAccount: "e",
      projectAccounts: { p1: "a", p2: "b", p3: "c", p4: "d" },
    },
    // The checks with the agents' model fail at first; once the accounts have room again, those of a to d hang.
    answer: (account, model) =>
      model ? (modelHangs && account !== "e" ? undefined : { status: 529, headers: {} }) : general[account],
  });
  const { h, clock } = run;
  const agents = ["ag1", "ag2", "ag3", "ag4"];
  agents.forEach((id, i) => {
    h.workspaces.set(`ws${i + 1}`, workspace(`ws${i + 1}`, `p${i + 1}`, `P${i + 1}`));
    h.agent(id).model = MODEL;
  });
  // Every account full: the four agents wait, each on its own account.
  await h.rpc("agentbox.claude.check", {});
  for (const [i, id] of agents.entries()) {
    const workspaceId = `ws${i + 1}`;
    await h.runHook("agent.open.before", {
      request: openRequest({ agentId: id, workspaceId, provider: "claude", cwd: `/projects/p${i + 1}` }),
    });
    await h.runHook("agent.turn.after", { ...ANY_HOOK, agent: { ...ANY_HOOK.agent, id, workspaceId } });
  }
  const waiting = (await h.rpc("agentbox.claude.status", {})).waiting.map((w: { agentId: string }) => w.agentId);
  assert.deepEqual(waiting.sort(), agents);
  // Later, a to d have room again by their general checks; the checks with the agents' model hang.
  clock.advance(15 * 60_000);
  for (const n of ["a", "b", "c", "d"]) general[n] = ROOM();
  modelHangs = true;
  const asked = run.probes.length;
  await h.usageSource().fetch({ account: "a" });
  await until(
    () => run.probes.slice(asked).includes(`a ${MODEL}`),
    "the resume of the first waiting agent checks a with its model",
  );
  // Someone checks account e on the page. The test never lets the request budget run out here.
  const answer = watched(h.rpc("agentbox.claude.check", { account: "e" }));
  const resumeWait = () => clock.dueIn().includes(CHECK_WAITS_FOR_RESUMES_MS);
  await until(() => answer.done || resumeWait(), "the check answers, or waits for the resumes no longer than a bound");
  if (resumeWait()) clock.advance(CHECK_WAITS_FOR_RESUMES_MS);
  await until(() => answer.done, "the check answers once its wait for the resumes has passed");
  assert.equal(answer.error, undefined, `the check answers its status: ${answer.error?.message}`);
  assert.ok(
    (answer.value as { histories: Record<string, unknown[]> }).histories.e!.length > 0,
    "with account e checked",
  );
  assert.deepEqual(h.reloaded, [], "the resumes still wait for their checks");
});

test("RB3: a hook handler that hands its work on answers once its own bound has passed, before its share, and the stop waits for the work", async () => {
  // The clock moves only by the handler's own bound, short of its share: only that bound can make it answer before its
  // work ends.
  const { clock, advance, dueIn } = manualClock();
  const stop = new Lifetime({ clock });
  const h = createHarness({});
  const host = stop.host(h.server);
  let finish!: () => void;
  const work = new Promise<void>((resolve) => (finish = resolve));
  let done = false;
  const owned = stop.own("begin", () => undefined);
  host.addHook("agent.turn.after", () => owned.answerWithin(1_000, () => work.then(() => void (done = true))), {
    budgetMs: 5_000,
    boundMs: 1_000,
  });
  const handled = watched(h.runHook("agent.turn.after", ANY_HOOK));
  await until(() => dueIn().includes(1_000), "the handler's own bound is set");
  assert.equal(handled.done, false, "the handler waits for its work while the bound has not passed");
  advance(1_000);
  await until(() => handled.done, "the handler answers once its own bound has passed");
  assert.equal(done, false, "its work runs on");
  const idle = watched(stop.idle());
  // The stop is idle at once unless it counts the work: a few turns of the event loop show it.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(idle.done, false, "the stop waits for the work handed on");
  finish();
  await until(() => idle.done && done, "the stop is idle once the work has ended");
});

test("RB3: a waiting agent whose opening again never answers gives up after its bound, and the next waiting agent goes on", async (t) => {
  const general: Record<string, CheckAnswer> = { a: ROOM(), b: ROOM() };
  const run = start(t, { vault: false, answer: (account) => general[account] });
  const { h, clock, logs } = run;
  // Both agents on a; every account full at their failed turns, so both wait.
  await h.rpc("agentbox.claude.check", {});
  for (const id of ["ag1", "ag2"])
    await h.runHook("agent.open.before", { request: openRequest({ agentId: id, provider: "claude" }) });
  general.a = FULL();
  general.b = FULL();
  await h.rpc("agentbox.claude.check", { account: "b" });
  for (const id of ["ag1", "ag2"])
    await h.runHook("agent.turn.after", { ...ANY_HOOK, agent: { ...ANY_HOOK.agent, id } });
  const status = await h.rpc("agentbox.claude.status", {});
  assert.deepEqual(
    status.waiting.map((w: { agentId: string }) => w.agentId),
    ["ag1", "ag2"],
  );
  // Paseo never answers the reload of ag1.
  const agentsApi = h.paseo.agents;
  const ref = agentsApi.ref.bind(agentsApi);
  agentsApi.ref = (id: string) => (id === "ag1" ? { ...ref(id), reload: () => never() } : ref(id));
  general.b = ROOM();
  void h.rpc("agentbox.claude.check", { account: "b" });
  await until(() => clock.dueIn().includes(GO_ON_CALL_MS), "opening ag1 again has a bound");
  clock.advance(GO_ON_CALL_MS);
  await until(() => h.reloaded.includes("ag2"), "the next waiting agent goes on");
  assert.ok(
    logs.some((line) =>
      line.includes("agent ag1 could go on with Claude account b but could not be opened again and told to"),
    ),
    `the first one's failure is logged: ${logs.join(" | ")}`,
  );
});

/** The calls that register with Paseo for a request: they belong only on the `PluginHost` of server/stop.ts. */
const REGISTRATIONS = ["handle", "addHook"];
const STOP = join(ROOT, "server", "stop.ts");

/**
 * Every place in the server's code (index.server.ts, server/ and shared/, and `held` files) where a registration
 * of `REGISTRATIONS` is reached on anything but the `PluginHost` of server/stop.ts: as a property (`x.handle`,
 * `x["handle"]`) or by destructuring (`const { handle } = x`). server/stop.ts itself is the choke point.
 */
function registrationsOffHost(held: ReadonlyMap<string, string> = new Map()): string[] {
  const roots = [
    join(ROOT, "index.server.ts"),
    ...sourcesIn(["server", "shared"]).map(([path]) => join(ROOT, path)),
  ].filter((f) => /\.tsx?$/.test(f));
  const program = programOf([...roots, ...held.keys()], held);
  const checker = program.getTypeChecker();
  const ours = new Set([...roots, ...held.keys()]);
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!ours.has(file.fileName) || file.fileName === STOP) continue;
    for (const node of nodesIn(file)) {
      let name: string | undefined;
      let receiver: ts.Node | undefined;
      if (ts.isPropertyAccessExpression(node)) [name, receiver] = [node.name.text, node.expression];
      else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
        [name, receiver] = [node.argumentExpression.text, node.expression];
      else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        name = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
        receiver = node.parent;
      }
      if (name === undefined || receiver === undefined || !REGISTRATIONS.includes(name)) continue;
      const type = checker.getTypeAtLocation(receiver);
      const symbol = type.aliasSymbol ?? type.getSymbol();
      if (
        symbol?.name === "PluginHost" &&
        symbol.declarations?.some((d: ts.Declaration) => d.getSourceFile().fileName === STOP)
      )
        continue;
      const { line } = file.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${relative(ROOT, file.fileName)}:${line + 1}: ${name} on ${checker.typeToString(type)}`);
    }
  }
  return found;
}

test("RB4: RPCs and hooks are registered only on the PluginHost of server/stop.ts, where every one gets its budget", () => {
  assert.deepEqual(registrationsOffHost(), []);
});

test("RB4: the source check finds a registration on Paseo's own context, as a call, by key and by destructuring", () => {
  const file = join(ROOT, "server", "held-registration.ts");
  const held = new Map([
    [
      file,
      [
        'import type { PluginServerContext } from "@getpaseo/plugin/server";',
        'import type { PluginHost } from "./stop";',
        "export function register(server: PluginServerContext, host: PluginHost) {",
        '  server.addHook("agent.turn.after", async () => undefined);',
        '  const late = server["handle"];',
        "  const { addHook, handle: answer } = server;",
        '  host.addHook("agent.turn.after", async () => undefined);',
        "  const { handle } = host;",
        "  return [late, addHook, answer, handle];",
        "}",
      ].join("\n"),
    ],
  ]);
  assert.deepEqual(
    registrationsOffHost(held).map((line) => line.replace(/ on .*/, "")),
    [
      "server/held-registration.ts:4: addHook",
      "server/held-registration.ts:5: handle",
      "server/held-registration.ts:6: addHook",
      "server/held-registration.ts:6: handle",
    ],
  );
});
