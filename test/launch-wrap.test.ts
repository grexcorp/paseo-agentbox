import { after, before, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import fc from "fast-check";
import { createPlugin } from "../server/plugin";
import { forgetRefusedLogins } from "../server/infisical";
import {
  BOX_STARTER_VAR,
  LaunchWrap,
  STARTER_ARGS,
  STARTER_REFUSED,
  starterLine,
  starterMode,
} from "../server/launch-wrap";
import { REFUSAL, type ProgramCheck } from "../server/program-check";
import { boxesRpc } from "../shared/rpc";
import { createHarness, openRequest, boundChecked, until } from "./harness";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { workspace } from "./fake-host";
import { boxFixture, nodeFolder, starterFixture, unsafeLayouts } from "./box-fixtures";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";
import { propertyOptions } from "./property";

/*
 * Invariants LW1 to LW4: the launch wrap (server/launch-wrap.ts) through the plugin and the fake Paseo host, with a
 * test script as the hardened starter (`starterFixture`), and the host mode as a pure function. The starter is the
 * test user's, so through the plugin it passes the check but is never all root's; "hardened" is checked on the pure
 * function and on a check answer in memory.
 */

let mock: MockInfisical;

before(async () => {
  mock = await new MockInfisical().start();
});
after(async () => {
  await mock.stop();
});
beforeEach(() => {
  forgetRefusedLogins();
  mock.services = [{ name: "test-b", hostPattern: "postman-echo.com", bundles: ["bundle-b"] }];
  mock.sessions = [];
  mock.failAll = null;
});

/** A safe PATH for the daemon: the check takes in every folder of it, as the starter gets the daemon's PATH. */
const PATH = nodeFolder();

/** The plugin with a session for project prj-a (workspace ws-a), on `daemonEnv`; stopped after the test. */
function start(t: TestContext, daemonEnv: NodeJS.ProcessEnv, settings: Record<string, unknown> = {}) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"], ...settings });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  const logs: string[] = [];
  const { clock, advance } = manualClock();
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    time: clock,
    claudeProbe: async () => ({ status: 200, headers: {} }),
  });
  t.after(() => stopOnManualClock(stop, advance));
  return { h, logs };
}

const terminal = (over: Record<string, unknown> = {}) => ({
  workspaceId: "ws-a",
  cwd: "/projects/a",
  source: "client",
  name: null,
  command: null,
  args: [],
  input: null,
  env: {},
  ...over,
});
const command = (over: Record<string, unknown> = {}) => ({
  workspaceId: "ws-a",
  cwd: "/projects/a",
  purpose: "setup",
  command: "npm ci",
  env: { PASEO_BRANCH_NAME: "x" },
  ...over,
});

/** Every start the three hooks see: each open's reason and purpose, terminals of each source and without a command. */
const STARTS: Array<[hook: string, request: Record<string, unknown>]> = [
  ...(["create", "resume", "refresh", "import"] as const).flatMap((reason) =>
    (["interactive", "history"] as const).map((purpose): [string, Record<string, unknown>] => [
      "agent.open.before",
      openRequest({ reason, purpose }),
    ]),
  ),
  ["agent.open.before", openRequest({ workspaceId: null })],
  ["agent.open.before", openRequest({ workspaceId: "ws-unknown" })],
  ...(["client", "agent", "script", "worktree"] as const).map((source): [string, Record<string, unknown>] => [
    "terminal.create.before",
    terminal({ source, command: "npm", args: ["run", "dev"] }),
  ]),
  ["terminal.create.before", terminal()],
  ["command.run.before", command()],
  ["command.run.before", command({ purpose: "teardown", workspaceId: null })],
];

const label = (hook: string, request: Record<string, unknown>) =>
  `${hook} ${JSON.stringify({ ...request, capabilities: undefined })}`;

test("LW1: with a starter, every start of the three launch hooks runs as [starter, --wrap, --], and nothing else of the request changes", async (t) => {
  const starter = starterFixture();
  const plain = start(t, { PATH });
  const wrapped = start(t, { [BOX_STARTER_VAR]: starter.path, PATH });
  for (const [hook, request] of STARTS) {
    const without = await plain.h.runHook(hook, { request: structuredClone(request) });
    const out = await wrapped.h.runHook(hook, { request: structuredClone(request) });
    assert.deepEqual(out?.wrap, [starter.real, "--wrap", "--"], label(hook, request));
    // No variable name, no project, no argument of the plugin's: the starter has its own list and takes the project
    // from the working folder. The variables are those of the same start without a starter (each plugin its own
    // session, so the values of the session differ).
    const { wrap: _, env, ...rest } = out;
    const { env: plainEnv, ...plainRest } = without ?? request;
    assert.deepEqual(rest, plainRest, label(hook, request));
    assert.deepEqual(Object.keys(env).sort(), Object.keys(plainEnv).sort(), label(hook, request));
  }
  assert.ok(mock.sessions.length >= 2, "both plugins gave the starts in ws-a a session");
  assert.deepEqual(STARTER_ARGS, ["--wrap", "--"]);
});

test("LW1: the command behind the wrap may be the starter itself; the plugin does not refuse it", async (t) => {
  const starter = starterFixture();
  const { h } = start(t, { [BOX_STARTER_VAR]: starter.path, PATH });
  const out = await h.runHook("terminal.create.before", {
    request: terminal({ command: starter.path, args: ["--wrap", "--", "bash"] }),
  });
  assert.deepEqual(out.wrap, [starter.real, "--wrap", "--"]);
  assert.equal(out.command, starter.path);
});

test("LW1: the Switchboard part runs after the vault and leaves its wrap as it is", async (t) => {
  const starter = starterFixture();
  const { h } = start(t, { [BOX_STARTER_VAR]: starter.path, PATH });
  // The part doing the job with stage 2 on, so its handler returns a request of its own (the badge) after the vault's;
  // one that returned another wrap would fail the open in Paseo (E220), as in the fake host.
  h.setMessages({ activeIn: "agent-vault", stage2Enabled: true, agentAddress: "http://192.0.2.10:8787", pairs: [] });
  await until(
    async () => (await h.rpc(listenerStatusRpc.name, {})).reason === "missing",
    "the messages document applied",
  );
  const out = await h.runHook("agent.open.before", { request: openRequest() });
  assert.ok(out.env.SWITCHBOARD_BADGE, "the part added its badge");
  assert.deepEqual(out.wrap, [starter.real, "--wrap", "--"]);
});

test("LW2: a starter the check refuses starts nothing in any hook: the one sentence to Paseo, the fixed reason in the log, no session", async (t) => {
  const refused: Array<[what: string, env: NodeJS.ProcessEnv, reason: string]> = [
    ...unsafeLayouts("box-list.mjs").map((layout): [string, NodeJS.ProcessEnv, string] => [
      layout.what,
      { [BOX_STARTER_VAR]: layout.program, PATH },
      layout.refusal,
    ]),
    ["a relative path", { [BOX_STARTER_VAR]: "bin/box-enter", PATH }, `${BOX_STARTER_VAR} is not an absolute path`],
    [
      "a starter that is not there",
      { [BOX_STARTER_VAR]: "/nonexistent/box-enter", PATH },
      "/nonexistent/box-enter cannot start (ENOENT)",
    ],
    [
      "a PATH folder the check refuses",
      { [BOX_STARTER_VAR]: starterFixture().path, PATH: `${PATH}:relative` },
      `relative ${REFUSAL.notAbsoluteEntry}`,
    ],
  ];
  for (const [what, env, reason] of refused) {
    const { h, logs } = start(t, env, { onFailure: "start-without" });
    for (const [hook, request] of STARTS) {
      await assert.rejects(
        h.runHook(hook, { request: structuredClone(request) }),
        (error: Error) => error.message === STARTER_REFUSED,
        `${what}: ${label(hook, request)}`,
      );
      assert.ok(
        logs.includes(`${hook}: box starter refused, nothing starts: ${reason}`),
        `${what}: ${hook}: ${logs.join(" | ")}`,
      );
    }
    assert.deepEqual(mock.sessions, [], `${what}: no session for a start that never comes`);
    assert.equal(boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {})).starter, "refused", what);
  }
  assert.match(STARTER_REFUSED, /^Agent Vault: /);
});

test("LW2: an error while the wrap is built refuses the start too", async () => {
  const logs: string[] = [];
  const failing = new LaunchWrap({
    daemonEnv: { [BOX_STARTER_VAR]: "/opt/box-enter" },
    log: (line) => logs.push(line),
    uid: 1000,
    facts: {
      stat: () => Promise.reject(new Error("stat failed")),
      lstat: () => Promise.reject(new Error("stat failed")),
      realpath: () => Promise.reject(new Error("stat failed")),
      executable: () => Promise.reject(new Error("stat failed")),
    },
  });
  await assert.rejects(failing.wrapFor("agent.open.before"), (error: Error) => error.message === STARTER_REFUSED);
  assert.deepEqual(logs, ["agent.open.before: box starter refused, nothing starts: the check could not run"]);
});

test("LW2: a provider that cannot start behind a wrap fails the open in Paseo", async (t) => {
  const starter = starterFixture();
  const { h } = start(t, { [BOX_STARTER_VAR]: starter.path, PATH });
  h.providers.push({ provider: "codex", launchWrap: false });
  await assert.rejects(h.runHook("agent.open.before", { request: openRequest() }), /LaunchWrapUnsupportedError/);
});

test("LW3: without a starter nothing is wrapped, with or without a box command, and the tab shows no starter line", async (t) => {
  for (const env of [
    { PATH },
    { AGENT_VAULT_BOX_COMMAND: boxFixture("box-list.mjs"), PATH },
    { [BOX_STARTER_VAR]: "", PATH },
  ]) {
    const { h } = start(t, env);
    for (const [hook, request] of STARTS) {
      const out = await h.runHook(hook, { request: structuredClone(request) });
      assert.equal(out?.wrap, undefined, `${JSON.stringify(env)}: ${label(hook, request)}`);
    }
    assert.equal(boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {})).starter, null);
  }
});

test("LW4: a starter that passed the check with a part of the daemon's user shows the Stage 1 boundary, not hardened", async (t) => {
  const starter = starterFixture();
  const { h } = start(t, { [BOX_STARTER_VAR]: starter.path, PATH });
  assert.equal(boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {})).starter, "boundary");
});

const ok = (allRoot: boolean): ProgramCheck => ({ ok: true, path: "/usr/local/bin/box-enter", found: "/x", allRoot });

test("LW4: the host mode from the variable and the check's answer: hardened only when every part is root's", () => {
  assert.deepEqual(starterMode(undefined, null), { kind: "none" });
  assert.deepEqual(starterMode("", null), { kind: "none" });
  assert.deepEqual(starterMode("box-enter", null), {
    kind: "refused",
    reason: `${BOX_STARTER_VAR} is not an absolute path`,
  });
  assert.deepEqual(starterMode("/x", ok(true)), { kind: "starter", path: "/usr/local/bin/box-enter", hardened: true });
  assert.deepEqual(starterMode("/x", ok(false)), {
    kind: "starter",
    path: "/usr/local/bin/box-enter",
    hardened: false,
  });
  assert.deepEqual(starterMode("/x", { ok: false, kind: "refused", path: "/usr", reason: REFUSAL.writable }), {
    kind: "refused",
    reason: `/usr ${REFUSAL.writable}`,
  });
  assert.deepEqual(starterMode("/x", { ok: false, kind: "notFound", code: "ENOENT" }), {
    kind: "refused",
    reason: "/x cannot start (ENOENT)",
  });
  assert.equal(starterLine({ kind: "none" }), null);
  assert.equal(starterLine(starterMode("/x", ok(true))), "hardened");
  assert.equal(starterLine(starterMode("/x", ok(false))), "boundary");
  assert.equal(starterLine(starterMode("box-enter", null)), "refused");
});

test("LW4: for any variable and check answer, the tab says hardened exactly when the check passed with every part root's", () => {
  const check = fc.oneof(
    fc.boolean().map((allRoot) => ok(allRoot)),
    fc.constant<ProgramCheck>({ ok: false, kind: "refused", path: "/usr", reason: REFUSAL.otherUser }),
    fc.constant<ProgramCheck>({ ok: false, kind: "notFound", code: "ENOENT" }),
  );
  fc.assert(
    fc.property(fc.constantFrom(undefined, "", "box-enter", "/usr/local/bin/box-enter"), check, (value, answer) => {
      const absolute = value !== undefined && value.startsWith("/");
      const line = starterLine(starterMode(value, absolute ? answer : null));
      if (value === undefined || value === "") return line === null;
      if (!absolute || !answer.ok) return line === "refused";
      return line === (answer.allRoot ? "hardened" : "boundary");
    }),
    propertyOptions({ seed: 20261219, numRuns: 200 }),
  );
});
