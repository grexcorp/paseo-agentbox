// The status answer's number of a project's agents that work, for the project's sheet: only as Paseo lists them, never a
// guess (S15).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { workingAgents } from "../server/working-agents";
import { hostInMotion, workspace } from "./fake-host";
import { boundChecked, builtInEnv, createHarness } from "./harness";
import { MockInfisical } from "./mock-infisical";

const mock = new MockInfisical();
before(() => mock.start());
after(() => mock.stop());

function start() {
  const h = createHarness({ infisicalUrl: mock.url, defaultServices: [] });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha"));
  h.workspaces.set("ws-b", workspace("ws-b", "prj-b", "Beta"));
  createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: builtInEnv(),
    log: boundChecked(() => undefined),
    pruneIntervalMs: 24 * 3_600_000,
    dataDir: join(h.dir, "data"),
  });
  const agent = (id: string, workspaceId: string, patch: object = {}) => {
    Object.assign(h.agent(id), { workspaceId, ...patch });
  };
  const status = (input: object = {}) => h.rpc("agentbox.status", { projectId: "prj-a", ...input });
  const lists = () => h.calls.filter((c) => c.op === "agents.list").length;
  return { h, agent, status, lists };
}

test("S15: the status counts the project's agents that work, over every page of Paseo's list, and no resting, archived or other project's", async () => {
  const { agent, status } = start();
  agent("a1", "ws-a", { running: true });
  agent("a2", "ws-a");
  agent("a3", "ws-b", { running: true });
  agent("a4", "ws-a", { running: true, background: true });
  agent("a5", "ws-a", { running: true, archivedAt: "2026-12-04T09:00:00.000Z" });
  agent("a6", "ws-a", { lifecycle: "initializing" });
  agent("a7", "ws-a", { running: true });
  // a1, a7 and the one in the background: it runs in the box too.
  assert.equal((await status({ countAgents: true })).working, 3);
  assert.equal((await status({ projectId: "prj-b", countAgents: true })).working, 1);
});

test("S15: the status asks Paseo for its agents only when asked to count them, and a list that can't be read is unknown, never none", async () => {
  const { h, agent, status, lists } = start();
  agent("a1", "ws-a", { running: true });
  assert.equal((await status()).working, null);
  assert.equal(lists(), 0);
  h.fail["agents.list"] = true;
  const answer = await status({ countAgents: true });
  assert.equal(answer.working, null);
  assert.deepEqual(answer.assigned, [], "the rest of the status is there all the same");
});

test("S15: an agent that does something between two pages of Paseo's list is counted all the same", async () => {
  assert.equal(await workingAgents(hostInMotion(), "prj-a"), 1);
});
