// The starts of an agent's process that Paseo makes by itself (S13): Paseo's own Claude client behind the plugin's own
// wrap, with a stand-in for Claude Code and one for Podman, whose box is this machine. See B255.
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { join } from "node:path";
import { ClaudeAgentClient } from "../node_modules/@getpaseo/server/dist/server/server/agent/providers/claude/agent.js";
import { AgentStarts, SLOW_START_MS, STARTS_KEY, STARTS_SOCKET, UNKNOWN_START } from "../server/agent-starts";
import { OPEN_ACCOUNT_MS } from "../server/claude-accounts";
import { forgetRefusedLogins } from "../server/infisical";
import { Lifetime } from "../server/lifetime";
import { OWN_STARTER_FILE, OWN_STARTER_SENTENCES, OWN_STARTER_SOURCE, TICKET_ENV } from "../server/own-starter";
import { createPlugin } from "../server/plugin";
import { REAL_CLOCK, type Clock } from "../server/time";
import { RECORD_FILE } from "../shared/box-record";
import type { ClaudeSettings } from "../shared/claude-settings";
import { closedStart } from "../shared/setup-checklist";
import { agreeToBuilds, notes } from "./box-fixtures";
import { workspace } from "./fake-host";
import { alive, boundChecked, builtInEnv, createHarness, nth, openRequest, until } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";
import { tempDir } from "./temp-dir";
import { LOCAL_HOST } from "./local-host";

const mock = new MockInfisical();
before(() => mock.start());
after(() => mock.stop());
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [
    { name: "git", hostPattern: "git.example.com", bundles: ["code"] },
    { name: "mail", hostPattern: "mail.example.com", bundles: ["office"] },
  ];
  mock.sessions = [];
  mock.calls = [];
  mock.failAll = null;
});

/** What ends with the test: the chats, whose processes run on this machine, then the plugins. */
const endings: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const end of endings.splice(0).reverse()) await end();
});

/** The plugin in a Paseo with the project `shop`, whose services are `services`. */
function plugin(
  settings: Record<string, unknown> = {},
  folder = "data",
  claude: Partial<ClaudeSettings> = {},
  time: Clock = REAL_CLOCK,
) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["git"], ...settings }, claude);
  if (folder !== "data") agreeToBuilds(join(h.dir, folder));
  const project = join(tempDir("av-project-"), "shop");
  mkdirSync(project);
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: project }));
  const logs: string[] = [];
  const env = builtInEnv();
  const run = () => {
    const stop = createPlugin(h.server, {
      hostId: "testhost-1234",
      daemonEnv: env,
      time,
      log: boundChecked((m) => logs.push(m)),
      dataDir: join(h.dir, folder),
    });
    endings.push(stop);
    return stop;
  };
  /** Podman's answer to the setup checklist while it is there, in place of a working one's. */
  const podmanInfo = join(env.XDG_RUNTIME_DIR ?? assert.fail("no runtime folder"), "podman-info.json");
  return { h, logs, podmanInfo, project, run, socket: join(h.dir, folder, STARTS_SOCKET), stop: run() };
}

/** A chat with Claude as Paseo has it: opened through the hook once, then its process started by Paseo's own client. */
async function chat({ h, project }: ReturnType<typeof plugin>, agentId = "a1", given: Record<string, string> = {}) {
  const dir = tempDir("av-claude-");
  const program = (name: string, fixture: string) => {
    const path = join(dir, name);
    copyFileSync(join(import.meta.dirname, "fixtures", fixture), path);
    chmodSync(path, 0o755);
    return path;
  };
  const claude = program("claude", "claude.mjs");
  const podman = program("podman", "podman-exec.mjs");
  const opened = await h.runHook("agent.open.before", {
    request: openRequest({ agentId, provider: "claude", cwd: project, env: given }),
  });
  const wrap = [...(opened.wrap as string[])];
  // From here on the box is this machine.
  wrap[wrap.indexOf("--podman") + 1] = podman;
  const quiet = () => undefined;
  const logged: string[] = [];
  const info = (_: unknown, line?: string) => void logged.push(line ?? "");
  const logger = { child: () => logger, info, warn: quiet, error: quiet, debug: quiet, trace: quiet };
  const client = new ClaudeAgentClient({ logger: logger as never, resolveBinary: () => Promise.resolve(claude) });
  const env: Record<string, string> = { ...(opened.env as Record<string, string>), XDG_RUNTIME_DIR: dir };
  const session = await client.createSession(
    { provider: "claude", cwd: dir } as never,
    { agentId, env, wrap } as never,
  );
  endings.push(() => session.close());
  const failures: string[] = [];
  session.subscribe((event) => {
    if (event.type === "turn_failed") failures.push([event.error, event.diagnostic].join(" "));
  });
  const file = join(dir, "claude-starts");
  /** Each start of Claude Code in the box so far: its pid there and its variables. */
  const starts = () => notes<{ pid: number; env: Record<string, string> }>(file);
  /** The session the start `i` got, as Infisical has it; null without one. */
  const sessionOf = (i: number) => {
    const address = nth(starts(), i).env.AGENT_VAULT_PROXY;
    return address === undefined ? null : (mock.sessions.find((s) => address.includes(`:${s.token}@`)) ?? null);
  };
  return { env, failures, logged, say: (text: string) => session.run(text), session, sessionOf, starts };
}

/** Ends the chat's process hard, as the end of its box does, and waits until Paseo has noticed. */
async function endProcess({ failures, starts }: Awaited<ReturnType<typeof chat>>): Promise<void> {
  const { pid } = nth(starts(), starts().length - 1);
  process.kill(pid, "SIGKILL");
  await until(() => failures.length > 0, "Paseo has seen the end");
  failures.length = 0;
}

const revoked = () => until(() => mock.sessions.some((s) => s.revokedAt !== null), "the old session is revoked");

test("S13: the process Paseo starts again after its end gets the project's session of that moment, never the revoked one", async () => {
  const paseo = plugin();
  const shop = await chat(paseo);
  await shop.say("hello");
  assert.equal(shop.sessionOf(0)?.revokedAt, null);
  // At work, so the plugin leaves its process alone and the test ends it (at rest the plugin does, S11).
  paseo.h.agent("a1").running = true;
  // The assignment changes while the chat is open; its session is revoked.
  paseo.h.setSettings({ defaultServices: ["mail"] });
  await revoked();
  await endProcess(shop);
  // The next message: Paseo starts Claude again, and asks no hook.
  await shop.say("are you there?");
  assert.equal(shop.starts().length, 2);
  const session = shop.sessionOf(1);
  assert.equal(session?.revokedAt, null, "a session that works");
  assert.deepEqual(session?.services, ["mail"], "with what is assigned now");
  assert.deepEqual(shop.failures, []);
  const line = `agent a1 (its process) starts with session ${session?.id} of project prj-a (new)`;
  assert.ok(paseo.logs.includes(line), paseo.logs.join("\n"));
});

test("S11: at rest the chat's process is ended by itself, with no reload and no failure in the chat, and the next message starts one that works", async () => {
  const paseo = plugin();
  const shop = await chat(paseo);
  await shop.say("hello");
  paseo.h.setSettings({ defaultServices: ["mail"] });
  await revoked();
  const { pid } = nth(shop.starts(), 0);
  await until(() => !alive(pid), "the process with the revoked session ends");
  const status = () => paseo.h.rpc("agentbox.status", { projectId: "prj-a" });
  await until(async () => (await status()).restartNeeded === null, "nothing to restart any more");
  await until(() => paseo.logs.some((l) => l.startsWith("process of agent a1 ended at rest")), "the log says it");
  await until(() => shop.logged.includes("Claude runtime exited cleanly while idle"), "Paseo has seen the end");
  await shop.say("are you there?");
  assert.equal(shop.sessionOf(1)?.revokedAt, null);
  assert.deepEqual(shop.failures, [], "for Paseo it was no crash");
  assert.deepEqual(paseo.h.reloaded, [], "a reload would read the whole conversation anew");
});

test("S11: a chat at work keeps its process; Reopen Agents ends it at once, and it is no reload either", async () => {
  const paseo = plugin();
  const shop = await chat(paseo);
  const working = shop.say("work").catch((error: unknown) => error);
  await until(() => shop.starts().length === 1, "Claude runs");
  paseo.h.agent("a1").running = true;
  paseo.h.setSettings({ defaultServices: ["mail"] });
  await revoked();
  const { pid } = nth(shop.starts(), 0);
  const status = await paseo.h.rpc("agentbox.status", { projectId: "prj-a" });
  assert.equal(status.restartNeeded?.agents, 1);
  assert.ok(alive(pid));
  assert.deepEqual(await paseo.h.rpc("agentbox.restart", { projectId: "prj-a" }), { reloaded: 1, failed: 0 });
  assert.match(String(await working), /Claude/);
  assert.ok(!alive(pid));
  assert.deepEqual(paseo.h.reloaded, []);
  await shop.say("go on");
  assert.equal(shop.sessionOf(1)?.revokedAt, null);
});

test("S13: a later start has exactly today's variables: more services, or none and no trace of a session", async () => {
  const paseo = plugin();
  const shop = await chat(paseo);
  await shop.say("hello");
  const names = (i: number) =>
    Object.keys(nth(shop.starts(), i).env).filter((name) => /^(AGENT_VAULT|INFISICAL|GIT_|AGENTBOX_START)/.test(name));
  // At work, so the plugin leaves its process alone and the test ends it (at rest the plugin does, S11).
  paseo.h.agent("a1").running = true;
  paseo.h.setSettings({ defaultServices: ["git", "mail"], gitUrls: ["https://git.example.com/"] });
  await endProcess(shop);
  await shop.say("again");
  assert.deepEqual(shop.sessionOf(1)?.services, ["git", "mail"]);
  assert.ok(names(1).includes("GIT_CONFIG_COUNT"), "also those the open had none of");
  paseo.h.setSettings({ defaultServices: [] });
  await revoked();
  await endProcess(shop);
  await shop.say("again");
  assert.deepEqual(names(2), []);
  // The ticket is for the starter alone.
  assert.ok(shop.env[TICKET_ENV]);
  for (const start of shop.starts()) assert.equal(start.env[TICKET_ENV], undefined);
});

test("S13: after the plugin was loaded again a chat's next process starts as before, also when its last one had ended", async () => {
  const paseo = plugin({ defaultServices: [] });
  const shop = await chat(paseo);
  await shop.say("hello");
  await endProcess(shop);
  await paseo.stop();
  paseo.run();
  // What Paseo does before a chat's next message then; it opens the chat anew only where the variables differ, and
  // never once its process has ended.
  const again = await paseo.h.runHook("agent.open.before", {
    request: openRequest({ agentId: "a1", provider: "claude", cwd: paseo.project, reason: "refresh" }),
  });
  const { XDG_RUNTIME_DIR: _, ...opened } = shop.env;
  assert.deepEqual(again.env, opened, "nothing makes Paseo read the whole conversation anew");
  paseo.h.setSettings({ defaultServices: ["mail"] });
  await shop.say("are you there?");
  assert.deepEqual(shop.failures, []);
  assert.deepEqual(shop.sessionOf(1)?.services, ["mail"]);
  // Another agent's ticket differs, and none can be told from the agent's ID.
  const other = await paseo.h.runHook("agent.open.before", {
    request: openRequest({ agentId: "a2", provider: "claude", cwd: paseo.project }),
  });
  assert.notEqual(other.env[TICKET_ENV], shop.env[TICKET_ENV]);
  const key = join(paseo.h.dir, "data", STARTS_KEY);
  assert.equal(statSync(key).mode & 0o777, 0o600);
});

test("S13: a chat whose process had ended starts again after a refused first look since the plugin was loaded again", async (t) => {
  for (const what of ["the setup check fails", "Infisical is down, starts without a session are blocked"]) {
    await t.test(what, async () => {
      const paseo = plugin({ onFailure: "block" });
      const shop = await chat(paseo);
      await shop.say("hello");
      await endProcess(shop);
      await paseo.stop();
      paseo.run();
      const setup = what.startsWith("the setup");
      if (setup) writeFileSync(paseo.podmanInfo, "{}");
      else mock.failAll = 503;
      // Paseo looks at the chat once more before its next message, and never again for this load of the plugin.
      const refused = setup
        ? new RegExp(closedStart("Check Podman").replaceAll(".", "\\."))
        : /Agentbox: .*mock outage/;
      await assert.rejects(
        paseo.h.runHook("agent.open.before", {
          request: openRequest({ agentId: "a1", provider: "claude", cwd: paseo.project, reason: "refresh" }),
        }),
        refused,
      );
      await shop.say("are you there?").catch(() => undefined);
      assert.match(shop.failures.join("\n"), refused, "the chat shows why");
      assert.equal(shop.starts().length, 1);
      shop.failures.length = 0;
      if (setup) rmSync(paseo.podmanInfo);
      else mock.failAll = null;
      await until(async () => {
        await shop.say("and now?").catch(() => undefined);
        return shop.starts().length === 2;
      }, "its process starts again, without a reload of the chat");
      assert.deepEqual(shop.sessionOf(1)?.services, ["git"]);
    });
  }
});

test("S13: a chat open since an earlier version runs today's starter from the update on, so a box of that version with a worktrees folder in its project folder is not started", async () => {
  const { h, project, run, stop } = plugin();
  const shop = await chat({ h, project } as ReturnType<typeof plugin>);
  await shop.say("hello");
  await endProcess(shop);
  await stop();
  // As the earlier version left them: its starter, which starts every box, and the box's record.
  const starter = join(h.dir, "data", OWN_STARTER_FILE);
  const look = 'if (worktreesInProject(record)) fail("worktreesInProject");';
  assert.ok(OWN_STARTER_SOURCE.includes(look));
  writeFileSync(starter, OWN_STARTER_SOURCE.replace(look, ""));
  const state = join(h.dir, "data", "boxes", "shop");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, RECORD_FILE), JSON.stringify({ port: 47100, project, worktrees: `${project}/trees/abcd` }));
  const starts = () =>
    notes<{ argv: string[] }>(join(shop.env.XDG_RUNTIME_DIR!, "podman-runs")).filter(({ argv }) => argv[0] === "start");
  const before = starts().length;
  run();
  // With no start through the hook yet: Paseo starts the chat's process with the wrap it kept.
  await until(() => readFileSync(starter, "utf8") === OWN_STARTER_SOURCE, "the starter is today's");
  await shop.say("again").catch(() => undefined);
  await until(() => shop.failures.length > 0, "the chat says why");
  assert.match(shop.failures.join("\n"), /still mounts its worktrees folder inside the project folder/);
  assert.equal(starts().length, before);
});

test("S13: a start the plugin refuses, does not know or does not answer starts nothing, with a sentence that says so", async () => {
  const paseo = plugin({ onFailure: "block" });
  const shop = await chat(paseo);
  await shop.say("hello");
  const said = async () => {
    shop.failures.length = 0;
    await shop.say("again").catch(() => undefined);
    return shop.failures.join("\n");
  };
  // Infisical gives no session, and the settings say to block then.
  // At work, so the plugin leaves its process alone and the test ends it (at rest the plugin does, S11).
  paseo.h.agent("a1").running = true;
  paseo.h.setSettings({ defaultServices: ["mail"], onFailure: "block" });
  await revoked();
  mock.failAll = 503;
  await endProcess(shop);
  assert.match(await said(), /Agentbox: Infisical refused .*mock outage/);
  mock.failAll = null;
  // The plugin is loaded again and has not seen the chat yet.
  await paseo.stop();
  const next = paseo.run();
  await paseo.h.runHook("agent.open.before", {
    request: openRequest({ agentId: "a2", provider: "claude", cwd: paseo.project }),
  });
  assert.match(await said(), new RegExp(UNKNOWN_START.replaceAll(".", "\\.")));
  await next();
  rmSync(paseo.socket, { force: true });
  assert.match(await said(), new RegExp(OWN_STARTER_SENTENCES.noAnswer.replaceAll(".", "\\.")));
  assert.equal(shop.starts().length, 1);
});

test("S13: a start that took long has one log line with what took how long, also one that gave up; one that did not has none", async () => {
  const paseo = plugin();
  const shop = await chat(paseo);
  /** One start of the chat's process whose steps before its question took `took`. */
  const ask = (took: unknown) =>
    new Promise<string>((resolve) => {
      const client = connect(paseo.socket, () =>
        client.write(`${JSON.stringify({ ticket: shop.env[TICKET_ENV], took })}\n`),
      );
      client.setEncoding("utf8").once("data", (answer: string) => {
        client.destroy();
        resolve(answer);
      });
    });
  const lines = () => paseo.logs.filter((line) => line.includes("its start took"));
  for (const took of [
    { box: 0, start: 900, network: 100 },
    { box: -1, start: 90_000, network: 0 },
    { start: 90_000 },
    undefined,
  ])
    assert.match(await ask(took), /"env"/);
  assert.deepEqual(lines(), []);
  assert.match(await ask({ box: 2_100, start: SLOW_START_MS + 27_900, network: 1_000 }), /"env"/);
  assert.deepEqual(lines(), [
    "agent a1: its start took 41 s: 2 s until the box was free, 38 s for podman start, 1 s for the look at its network, 0 s for the plugin's answer",
  ]);
  // The chat also has its box made, beside it: what that says is there before the log is compared whole.
  await until(() => paseo.logs.includes("box action: new shop: done"), "the making of the box ends");
  // One that gave up gets no variables, and the chat's process does not run.
  paseo.logs.length = 0;
  for (const ticket of [shop.env[TICKET_ENV], "unknown"])
    await new Promise<void>((resolve, reject) => {
      const took = { box: 0, start: 99_600, network: 0 };
      const client = connect(paseo.socket, () => client.end(`${JSON.stringify({ ticket, took, gaveUp: true })}\n`));
      client.on("data", (answer) => reject(new Error(String(answer)))).on("close", () => resolve());
    });
  assert.deepEqual(paseo.logs, [
    "agent a1: its start took 100 s: 0 s until the box was free, 100 s for podman start, 0 s for the look at its network, then it gave up",
  ]);
});

test("S13: after Revoke in the panel a chat's process runs on without access, and the chat's next one gets a session", async () => {
  const paseo = plugin();
  const shop = await chat(paseo);
  await shop.say("hello");
  await paseo.h.rpc("agentbox.revoke", { projectId: "prj-a" });
  await revoked();
  assert.ok(alive(nth(shop.starts(), 0).pid));
  await endProcess(shop);
  await shop.say("again");
  assert.equal(shop.sessionOf(1)?.revokedAt, null);
});

test("S13: a chat whose open took all the time it has asks at its later starts as any other", async (t) => {
  // The gateway says nothing, so the look at the Claude account takes all the time it has.
  let looks = 0;
  const gateway = createServer(() => void looks++);
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  t.after(() => (gateway.closeAllConnections(), gateway.close()));
  const { port } = gateway.address() as AddressInfo;
  const accounts = [{ name: "a", label: "A", tokenCreated: "", autoSelect: true }];
  const h = createHarness(
    { infisicalUrl: mock.url, defaultServices: ["git"] },
    {
      gatewayUrl: `http://${LOCAL_HOST}:${port}/{account}`,
      probe: false,
      accounts,
      activeAccount: "a",
      autoSwitch: true,
    },
  );
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  Object.assign(h.agent("a1"), { model: "claude-fable-5", workspaceId: "ws-a" });
  const { clock, advance } = manualClock({ wall: Date.now() });
  // Paseo takes long to say where the agent works.
  const { workspaces } = h.paseo;
  const refOf = workspaces.ref.bind(workspaces);
  let asked = 0;
  workspaces.ref = (id) => {
    const ref = refOf(id);
    const refresh = async () => {
      if (asked++ < 1) await new Promise<void>((resolve) => clock.timer(7_500, resolve));
      return ref.refresh();
    };
    return Object.assign(Object.create(ref) as typeof ref, { refresh });
  };
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => undefined),
    dataDir: join(h.dir, "data"),
    time: clock,
  });
  endings.push(() => stopOnManualClock(stop, advance));
  const from = clock.now();
  let open = false;
  const opening = h.runHook("agent.open.before", { request: openRequest({ agentId: "a1", provider: "claude" }) });
  void opening.then(() => (open = true));
  await until(() => asked > 0, "Paseo is asked for the workspace");
  advance(7_500);
  await until(() => looks > 0, "the gateway is asked");
  await until(() => mock.sessions.length === 1, "the session is there");
  await until(() => (open || advance(100), open), "the chat is open");
  assert.equal(clock.now() - from, OPEN_ACCOUNT_MS);
  assert.ok((await opening).wrap.includes("--ask"));
  assert.ok((await opening).env[TICKET_ENV]);
});

test("S13: a plugin that stops while it begins to serve the socket leaves the place to the next one", async () => {
  const dir = tempDir("av-starts-");
  const lifetime = new Lifetime();
  const writes: Array<() => void> = [];
  const write = () => new Promise<void>((resolve) => void writes.push(resolve));
  const starts = new AgentStarts({ lifetime, data: { dir, write }, ended: () => undefined, log: () => undefined });
  const serving = starts.serve();
  await until(() => writes.length === 1, "the key is being kept");
  lifetime.begin();
  nth(writes, 0)();
  await serving;
  assert.ok(!existsSync(join(dir, STARTS_SOCKET)));
  assert.equal(starts.hold({ agentId: "a1", startsAgain: true, variables: async () => ({}) }), null);
});

test("S13: where the socket cannot be served, chats start with the session of their open, and a new one takes Paseo's reload", async () => {
  const paseo = plugin({}, "d".repeat(100));
  const opened = await paseo.h.runHook("agent.open.before", {
    request: openRequest({ agentId: "a1", provider: "claude", cwd: paseo.project }),
  });
  assert.ok(opened.env.AGENT_VAULT_PROXY);
  assert.equal(opened.env[TICKET_ENV], undefined);
  assert.ok(!(opened.wrap as string[]).includes("--ask"));
  assert.ok(paseo.logs.some((l) => l.startsWith("agents keep the session they are opened with")));
  paseo.h.setSettings({ defaultServices: ["mail"] });
  await revoked();
  await until(() => paseo.h.reloaded.length > 0, "the chat at rest is opened again");
  assert.deepEqual(paseo.h.reloaded, ["a1"]);
});

/** The plugin with the Claude accounts `full`, whose limit is reached, and `free`, behind a stand-in for the gateway. */
async function withAccounts(claude: Partial<ClaudeSettings> = {}, settings = {}, time: Clock = REAL_CLOCK) {
  const checked: string[] = [];
  const resets = String(Math.round(Date.now() / 1000) + 3_600);
  const gateway = createServer((request, response) => {
    const account = request.url?.split("/")[1] ?? "";
    checked.push(account);
    const full = account === "full";
    const window = (of: string) => ({
      [`anthropic-ratelimit-unified-${of}-utilization`]: full ? "1" : "0.2",
      [`anthropic-ratelimit-unified-${of}-reset`]: resets,
      [`anthropic-ratelimit-unified-${of}-status`]: full ? "rejected" : "allowed",
    });
    const status = { "anthropic-ratelimit-unified-status": full ? "rejected" : "allowed" };
    response.writeHead(full ? 429 : 200, { ...window("5h"), ...window("7d"), ...status }).end("{}");
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  endings.push(async () => (gateway.closeAllConnections(), gateway.close()));
  const { port } = gateway.address() as AddressInfo;
  const accounts = ["full", "free"].map((name) => ({ name, label: name, tokenCreated: "", autoSelect: true }));
  const gatewayUrl = `http://${LOCAL_HOST}:${port}/{account}`;
  const chosen = { gatewayUrl, probe: false, accounts, activeAccount: "full", ...claude };
  const paseo = plugin(settings, "data", chosen, time);
  return { ...paseo, checked };
}
type Chat = Awaited<ReturnType<typeof chat>>;
/** The account the start `i` of a chat got, by its name and by the address its requests go to. */
const accountAt = ({ starts }: Chat, i: number) => {
  const { env } = nth(starts(), i);
  assert.equal(env.ANTHROPIC_BASE_URL?.split("/").at(-1), env.CLAUDE_GATEWAY_ACCOUNT);
  return env.CLAUDE_GATEWAY_ACCOUNT;
};
/** Paseo's `send` to the chat, as its own client takes it. */
function sendsTo({ h }: ReturnType<typeof plugin>, { say }: Chat): string[] {
  const sent: string[] = [];
  const ref = h.paseo.agents.ref.bind(h.paseo.agents);
  h.paseo.agents.ref = (id: string) =>
    Object.assign(Object.create(ref(id)), {
      send: async (text: string) => {
        sent.push(text);
        await say(text);
      },
    });
  return sent;
}
const agentOf = { id: "a1", workspaceId: "ws-a", provider: "claude", background: false };
type Paseo = Awaited<ReturnType<typeof withAccounts>>;
const failedTurn = ({ h }: Paseo, turnId = "t1") =>
  h.runHook("agent.turn.after", { agent: agentOf, turnId, outcome: { kind: "failed" } });
const agentShown = async ({ h }: Paseo) => (await h.rpc("agentbox.claude.status", {})).agents[0];
const reopenNow = ({ h }: Paseo) => h.rpc("agentbox.claude.reopen", {});
/** Makes `account` the one agents get, and waits until the plugin knows it. */
async function choose(paseo: Paseo, account: string): Promise<void> {
  paseo.h.setClaudeSettings({ activeAccount: account });
  await until(async () => (await agentShown(paseo)).expected === account, "another account is chosen");
}
/** What Paseo's `method` of the chat answers from here on, in place of its own. */
function answers({ h }: Paseo, method: "refresh", by: (own: () => Promise<unknown>) => Promise<unknown>): void {
  const ref = h.paseo.agents.ref.bind(h.paseo.agents);
  h.paseo.agents.ref = (id: string) => {
    const own = ref(id);
    return Object.assign(Object.create(own), { [method]: () => by(() => own[method]()) });
  };
}
/** Paseo no longer says of what project a workspace is. */
function silentOnWorkspaces({ h }: Paseo): void {
  const { workspaces } = h.paseo;
  const ref = workspaces.ref.bind(workspaces);
  workspaces.ref = (id) =>
    Object.assign(Object.create(ref(id)), { refresh: () => Promise.reject(new Error("no answer")) });
}
/** The plugin is loaded again; Paseo keeps the chat's process while something runs in its background. */
async function loadedAgain(paseo: Paseo): Promise<{ env: Record<string, string> }> {
  await paseo.stop();
  paseo.run();
  return paseo.h.runHook("agent.open.before", {
    request: openRequest({ agentId: "a1", provider: "claude", cwd: paseo.project, reason: "refresh" }),
  });
}

test("C18: a chat that stops at the limit goes on with the next account in a new process, with no reload and no failure of its own", async () => {
  const paseo = await withAccounts({ autoSwitch: true });
  const shop = await chat(paseo);
  const sent = sendsTo(paseo, shop);
  await shop.say("hello").catch(() => undefined);
  assert.equal(accountAt(shop, 0), "full");
  shop.failures.length = 0;
  await failedTurn(paseo);
  await until(() => paseo.logs.some((l) => l.includes("moved from Claude account full to free")), "it moved");
  assert.deepEqual(sent, ["Continue."]);
  assert.equal(shop.starts().length, 2);
  assert.equal(accountAt(shop, 1), "free");
  assert.deepEqual(shop.failures, []);
  assert.deepEqual(paseo.h.reloaded, []);
  const { agents, switches } = await paseo.h.rpc("agentbox.claude.status", {});
  assert.deepEqual([agents[0].account, switches[0].continued], ["free", true]);
});

test("C18: a chat whose limit was reached with work still in its background is reloaded by Paseo, as its process's end would be a failure there", async () => {
  const paseo = await withAccounts({ autoSwitch: true });
  const shop = await chat(paseo);
  paseo.h.paseo.agents.ref = (
    (ref) => (id: string) =>
      Object.assign(Object.create(ref(id)), { send: async () => {} })
  )(paseo.h.paseo.agents.ref.bind(paseo.h.paseo.agents));
  await shop.say("hello").catch(() => undefined);
  paseo.h.agent("a1").backgroundWork = { count: 1 };
  await failedTurn(paseo);
  await until(() => paseo.h.reloaded.length === 1, "it is reloaded");
  assert.ok(alive(nth(shop.starts(), 0).pid), "Paseo ends its process, not the plugin");
});

test("C18: Reopen Now and a later start give a chat the account it would get then, with no reload; its usage card shows that one", async () => {
  const paseo = await withAccounts({ activeAccount: "free" });
  const { h } = paseo;
  const shop = await chat(paseo);
  await shop.say("hello");
  assert.equal(accountAt(shop, 0), "free");
  const accounts = ["free", "other"].map((name) => ({ name, label: name, tokenCreated: "", autoSelect: true }));
  h.setClaudeSettings({ accounts, activeAccount: "other" });
  const status = async () => (await h.rpc("agentbox.claude.status", {})).agents[0];
  await until(async () => (await status()).expected === "other", "another account is chosen");
  assert.equal((await status()).account, "free", "the chat keeps its own until it is told to change");
  assert.deepEqual(await h.rpc("agentbox.claude.reopen", {}), { reopened: 1, failed: 0 });
  assert.equal((await status()).account, "other");
  await shop.say("again");
  assert.equal(accountAt(shop, 1), "other");
  const card = async () => {
    const scope = { kind: "session", provider: "claude", env: shop.env };
    return (await h.usageSource().discover(scope)).map(({ input }: { input: unknown }) => input);
  };
  assert.deepEqual(await card(), [{ account: "other" }]);
  // Paseo starts the process again by itself, as after a restart of its box.
  h.setClaudeSettings({ activeAccount: "free" });
  await until(async () => (await status()).expected === "free", "the first one is chosen again");
  await endProcess(shop);
  await shop.say("and again");
  assert.equal(accountAt(shop, 2), "free");
  assert.deepEqual([h.reloaded, shop.failures], [[], []]);
});

test("C18: a chat behind the gateway asks for a cache of an hour, unless its request says otherwise", async () => {
  const paseo = await withAccounts({ activeAccount: "free" });
  const shop = await chat(paseo);
  await shop.say("hello");
  const { env } = nth(shop.starts(), 0);
  assert.deepEqual([env.CLAUDE_CODE_PROMPT_CACHE_TTL, env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL], ["1h", undefined]);
  const short = await chat(paseo, "a2", { CLAUDE_CODE_PROMPT_CACHE_TTL: "5m" });
  await short.say("hello");
  assert.equal(nth(short.starts(), 0).env.CLAUDE_CODE_PROMPT_CACHE_TTL, "5m");
  const plain = await chat(plugin());
  await plain.say("hello");
  assert.equal(nth(plain.starts(), 0).env.CLAUDE_CODE_PROMPT_CACHE_TTL, undefined, "Claude Code decides by itself");
});

test("C18: the process Paseo makes with the open goes with the open's account, and a later one with today's, also while Paseo doesn't say where the chat works", async () => {
  let past = 0;
  const time = { ...REAL_CLOCK, wall: () => new Date(Date.now() + past) };
  const paseo = await withAccounts({ activeAccount: "free" }, {}, time);
  const shop = await chat(paseo);
  await choose(paseo, "full");
  await shop.say("hello");
  assert.deepEqual([accountAt(shop, 0), (await agentShown(paseo)).account], ["free", "free"]);
  assert.deepEqual(await reopenNow(paseo), { reopened: 1, failed: 0 });
  assert.equal((await agentShown(paseo)).account, "full", "no process runs with the last one");
  // What Paseo said last is too old.
  past = 5 * 60_000;
  silentOnWorkspaces(paseo);
  await shop.say("again").catch(() => undefined);
  assert.deepEqual([accountAt(shop, 1), (await agentShown(paseo)).account], ["full", "full"]);
});

test("C18: a chat moved at the limit starts with the new account also while Paseo doesn't say where it works, so it is told to go on once", async () => {
  let past = 0;
  const time = { ...REAL_CLOCK, wall: () => new Date(Date.now() + past) };
  const paseo = await withAccounts({ autoSwitch: true }, {}, time);
  const shop = await chat(paseo);
  const sent = sendsTo(paseo, shop);
  await shop.say("hello").catch(() => undefined);
  past = 5 * 60_000;
  silentOnWorkspaces(paseo);
  await failedTurn(paseo);
  await until(() => paseo.logs.some((l) => l.includes("moved from Claude account full to free")), "it moved");
  assert.deepEqual([accountAt(shop, 1), sent], ["free", ["Continue."]]);
});

test("C18: once the plugin was loaded again Paseo opens a chat with an account anew, as its process may have another than its open got", async () => {
  const paseo = await withAccounts({ activeAccount: "free" }, { defaultServices: [] });
  const shop = await chat(paseo);
  await shop.say("hello");
  const again = await loadedAgain(paseo);
  const { XDG_RUNTIME_DIR: _, ...opened } = shop.env;
  assert.notDeepEqual(again.env, opened);
  assert.deepEqual(Object.keys(again.env), Object.keys(opened));
  await endProcess(shop);
  await shop.say("again");
  for (const { env } of shop.starts()) assert.equal(env.AGENTBOX_LOADED, undefined, "no box gets what differs");
});

test("C18: Reopen Now has Paseo reload an agent of another provider, also one whose process is gone", async () => {
  const paseo = await withAccounts({ activeAccount: "free", providers: ["claude", "other"] });
  const { env } = await paseo.h.runHook("agent.open.before", {
    request: openRequest({ agentId: "a1", provider: "other", cwd: paseo.project }),
  });
  await new Promise<void>((resolve) => {
    const client = connect(paseo.socket, () => client.write(`${JSON.stringify({ ticket: env[TICKET_ENV] })}\n`));
    client.once("data", () => client.destroy()).once("close", () => resolve());
  });
  await choose(paseo, "full");
  assert.deepEqual(await reopenNow(paseo), { reopened: 1, failed: 0 });
  assert.deepEqual(paseo.h.reloaded, ["a1"]);
});

test("C18: a process from before the plugin was loaded again never asks, so Paseo reloads the chat: at the limit once, and with Reopen Now", async () => {
  for (const at of ["limit", "Reopen Now"]) {
    const paseo = await withAccounts({ autoSwitch: at === "limit" }, { defaultServices: [] });
    const shop = await chat(paseo);
    await shop.say("hello").catch(() => undefined);
    await loadedAgain(paseo);
    if (at === "limit") {
      const sent = sendsTo(paseo, { ...shop, say: async () => undefined as never });
      await failedTurn(paseo);
      await until(() => sent.length > 0, "it is told to go on");
    } else {
      await choose(paseo, "free");
      assert.deepEqual(await reopenNow(paseo), { reopened: 1, failed: 0 });
    }
    assert.deepEqual(paseo.h.reloaded, ["a1"]);
  }
});

test("C18: Reopen Now before the chat's first process has Paseo reload it, as that one would go with the open's account", async () => {
  const paseo = await withAccounts({ activeAccount: "free" });
  await chat(paseo);
  await choose(paseo, "full");
  assert.deepEqual(await reopenNow(paseo), { reopened: 1, failed: 0 });
  assert.deepEqual(paseo.h.reloaded, ["a1"]);
});

test("C18: a turn that fails as the plugin ends the process is no failure of the agent: it is told to go on once at the limit, and never after Reopen Now", async () => {
  const paseo = await withAccounts({ autoSwitch: true });
  const shop = await chat(paseo);
  const sent = sendsTo(paseo, shop);
  await shop.say("hello").catch(() => undefined);
  const { pid } = nth(shop.starts(), 0);
  const ended = until(() => !alive(pid), "its process ends").then(() => failedTurn(paseo, "t2"));
  await failedTurn(paseo);
  await ended;
  const moves = () => paseo.logs.filter((l) => l.includes("moved from Claude account full to free")).length;
  await until(() => moves() > 0, "it moved");
  // The stop waits for what a second one would still do.
  await paseo.stop();
  assert.deepEqual([sent, moves()], [["Continue."], 1]);

  const other = await withAccounts({ autoSwitch: true });
  const busy = await chat(other);
  const told = sendsTo(other, busy);
  const working = busy.say("work").catch(() => undefined);
  await until(() => busy.starts().length === 1, "it works");
  await choose(other, "free");
  await reopenNow(other);
  await working;
  await failedTurn(other);
  assert.deepEqual(told, []);
});

test("C18: a message that comes while Paseo is asked for the agent's background keeps its process and its turn", async () => {
  const paseo = await withAccounts({ autoSwitch: true });
  const shop = await chat(paseo);
  const sent = sendsTo(paseo, shop);
  await shop.say("hello").catch(() => undefined);
  // The first look is for its model, before the move is decided; the second for its background.
  let looks = 0;
  answers(paseo, "refresh", async (own) => {
    if (++looks === 2) await paseo.h.runHook("agent.turn.before", { agent: agentOf, turnId: "mine" });
    return own();
  });
  await failedTurn(paseo);
  await until(() => paseo.logs.some((l) => l.includes("it got a message")), "the log says why it is left alone");
  assert.ok(alive(nth(shop.starts(), 0).pid));
  assert.deepEqual([sent, paseo.h.reloaded], [[], []]);
});

test("C18: where Paseo doesn't say what runs in the agent's background it reloads the chat", async () => {
  const paseo = await withAccounts({ activeAccount: "free" });
  const shop = await chat(paseo);
  await shop.say("hello");
  await choose(paseo, "full");
  answers(paseo, "refresh", () => Promise.reject(new Error("no answer")));
  assert.deepEqual(await reopenNow(paseo), { reopened: 1, failed: 0 });
  assert.deepEqual(paseo.h.reloaded, ["a1"]);
});
