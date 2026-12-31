// An agent's open through this repo's own `createPlugin`: the vault's `agent.open.before` and the Switchboard part's
// run one after another, as Paseo chains one plugin's handlers in the order they were registered, so the part gets the
// request the vault made and only adds to it. With the part doing the job and stage 2 on, an agent gets both its
// session's variables and SWITCHBOARD_BADGE; the vault's `onFailure` (`start-without` or `block`) still decides what an Infisical failure does;
// a failed read of the agent instructions keeps the session and the text.
import { after, before, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { forgetRefusedLogins } from "../server/infisical";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { createHarness, openRequest, until, boundChecked, builtInEnv } from "./harness";
import { workspace } from "./fake-host";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { MockInfisical } from "./mock-infisical";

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

const BADGE = "SWITCHBOARD_BADGE";
const ALPHA = "prj_aaaaaaaaaaaaaaaa";
const BETA = "prj_bbbbbbbbbbbbbbbb";

/**
 * The messages document with the job moved here and stage 2 on, and a pair rule from Alpha to Beta. No listen
 * address, so no port is bound; agents are told the address for agents.
 */
const MESSAGES = {
  activeIn: "agentbox",
  stage2Enabled: true,
  agentAddress: "http://192.0.2.10:8787",
  pairs: [{ fromProject: ALPHA, toProject: BETA, provider: "claude", model: "opus", mode: "plan" }],
};

/** The vault with a session for every project, the part doing the job; stopped after the test. */
function start(t: TestContext, settings: Record<string, unknown> = {}) {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: ["test-b"], ...settings });
  h.workspaces.set("ws-a", workspace("ws-a", ALPHA, "Alpha", { cwd: "/projects/alpha" }));
  // Paseo lists both projects.
  h.projects.set(ALPHA, { projectId: ALPHA, name: "Alpha", rootPath: "/projects/alpha" });
  h.projects.set(BETA, { projectId: BETA, name: "Beta", rootPath: "/projects/beta" });
  h.setMessages(MESSAGES);
  const logs: string[] = [];
  const dataDir = join(h.dir, "data");
  // On a clock that moves only at the stop: the upkeep and every later task never run.
  const { clock, advance } = manualClock();
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000,
    dataDir,
    time: clock,
    claudeProbe: async () => ({ status: 200, headers: {} }),
  });
  t.after(() => stopOnManualClock(stop, advance));
  /** The badge of `agentId` under the secret the part stored. */
  const badgeOf = (agentId: string) =>
    createHmac("sha256", Buffer.from(readFileSync(join(dataDir, "switchboard", "secret"), "utf8"), "hex"))
      .update(JSON.stringify(["badge", agentId]))
      .digest("hex");
  /** Opens agent-1 in Alpha's workspace through every `agent.open.before` handler; the request as they left it. */
  const open = () =>
    h.runHook("agent.open.before", {
      request: openRequest({ agentId: "agent-1", workspaceId: "ws-a", cwd: "/projects/alpha", env: { OTHER: "1" } }),
    });
  return { h, logs, open, badgeOf };
}

/**
 * Waits until the part applied the messages document it read at the start: the listener status says the listen
 * address is missing, as the document sets none. No agent is opened meanwhile, so no session is fetched.
 */
const applied = (h: ReturnType<typeof createHarness>) =>
  until(async () => (await h.rpc(listenerStatusRpc.name, {})).reason === "missing", "the messages document applied");

test("an opened agent gets both its session's variables and SWITCHBOARD_BADGE, and the instructions after them", async (t) => {
  const { h, open, badgeOf } = start(t);
  await applied(h);
  const opened = await open();
  assert.match(opened.env.AGENT_VAULT_PROXY, /^http:\/\/x-agent-vault:agv_[^@]+@vault\.internal:17323$/, "the session");
  assert.equal(opened.env.OTHER, "1", "the variables it came with");
  assert.equal(opened.env[BADGE], badgeOf("agent-1"), "the badge");
  // The box's instructions from the plugin's own handler first, then the part's.
  assert.equal(opened.appendSystemPrompt?.length, 2);
  assert.ok(opened.appendSystemPrompt[1].includes("$SWITCHBOARD_PROJECTS"), "the instructions");
  assert.equal(opened.env.SWITCHBOARD_PROJECTS, "Beta");
});

test("with onFailure start-without, an Infisical failure starts the agent without a session, with its badge", async (t) => {
  const { h, open, badgeOf } = start(t, { onFailure: "start-without" });
  mock.failAll = 503;
  await applied(h);
  const opened = await open();
  assert.equal(opened.env.AGENT_VAULT_PROXY, undefined, "no session");
  assert.equal(opened.env[BADGE], badgeOf("agent-1"));
  assert.equal(opened.env.OTHER, "1");
});

test("with onFailure block, an Infisical failure refuses the start as before, whatever the part would add", async (t) => {
  const { h, open } = start(t, { onFailure: "block" });
  mock.failAll = 503;
  await applied(h);
  await assert.rejects(open(), /^Error: Agentbox: /);
});

test("a failed read of the agent instructions keeps the session, the badge and the part's text", async (t) => {
  const { h, open, badgeOf } = start(t);
  await applied(h);
  const before = await open();
  // The start in its box reads the project list first (a failed read there starts nothing); the part's read fails.
  const list = h.paseo.projects.list.bind(h.paseo.projects);
  let reads = 0;
  h.paseo.projects.list = async (...args: Parameters<typeof list>) => {
    if (++reads > 1) throw new Error("project list failed");
    return list(...args);
  };
  const opened = await open();
  assert.ok(opened.env.AGENT_VAULT_PROXY, "the session");
  assert.equal(opened.env[BADGE], badgeOf("agent-1"));
  assert.equal(opened.appendSystemPrompt?.length, 2);
  assert.deepEqual(opened.appendSystemPrompt, before.appendSystemPrompt);
  assert.equal(opened.env.SWITCHBOARD_PROJECTS, "Beta");
});
