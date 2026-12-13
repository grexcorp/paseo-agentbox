// The agent instructions at an agent's open, ported from the open hook's cases of Switchboard's
// `test/instructions.test.ts`: while stage 2 is on and the part does the job, the part's `agent.open.before` appends
// the text of `instructionsFor` to the system prompt of an agent in a project it concerns, after what earlier
// handlers appended, and never waits past its time limit. What the text says is in `test/sb-message-parts.test.ts`.
// The messages screen reads a project's text through `agent-vault.sb.instructions`.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { instructionsRpc, setTokenRpc } from "../shared/switchboard/rpc";
import type { FakeProject } from "./switchboard/harness";
import { BADGE_VARIABLE, badgeOf, openRequest, start, stored, waitFor } from "./switchboard/stage2";

const ALPHA: FakeProject = { projectId: "prj_aaaaaaaaaaaaaaaa", name: "Alpha", rootPath: "/projects/alpha" };
const BETA: FakeProject = { projectId: "prj_bbbbbbbbbbbbbbbb", name: "Beta", rootPath: "/projects/beta" };
const GAMMA: FakeProject = { projectId: "prj_cccccccccccccccc", name: "Gamma", rootPath: "/projects/gamma" };
const DELTA: FakeProject = { projectId: "prj_dddddddddddddddd", name: "Delta", rootPath: "/projects/delta" };

const rule = (from: FakeProject, to: FakeProject) => ({ fromProject: from.projectId, toProject: to.projectId, provider: "claude", model: "opus" });

const BASE = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: 8787, pairs: [rule(ALPHA, BETA), rule(ALPHA, GAMMA)] };

/** Stage 2 on with `settings`, the four projects listed, and one workspace per project (`ws-<name>`). */
async function ready(t: TestContext, settings: Record<string, unknown> = BASE, limits: Record<string, number> = {}) {
  const { host } = await start(t, settings, { limits });
  for (const p of [ALPHA, BETA, GAMMA, DELTA]) {
    host.projects.set(p.projectId, p);
    host.workspaces.set(`ws-${p.name}`, { id: `ws-${p.name}`, projectId: p.projectId, projectName: p.name, cwd: p.rootPath, archivedAt: null });
  }
  await waitFor(async () => (await host.open(openRequest("probe"))).env[BADGE_VARIABLE] !== undefined, "stage 2 applied");
  /** Opens agent `agentId` in project `p`'s workspace; resolves to the request as the hooks left it. */
  const open = (agentId: string, p: FakeProject, over: Record<string, unknown> = {}) =>
    host.open(openRequest(agentId, { workspaceId: `ws-${p.name}`, cwd: p.rootPath, ...over }));
  return { host, open };
}

/** The one text the part appended, or null. */
const textOf = (opened: Record<string, any>): string | null => {
  const parts: string[] = opened.appendSystemPrompt ?? [];
  const ours = parts.filter((p) => p.includes("Switchboard") || p.includes("$SWITCHBOARD_BADGE"));
  assert.ok(ours.length <= 1, "at most one text of the part");
  return ours[0] ?? null;
};

test("an agent in a sending project gets the text with the projects it may message, and its badge", async (t) => {
  const { host, open } = await ready(t);
  const opened = await open("agent-1", ALPHA);
  const text = textOf(opened);
  assert.ok(text !== null, "a text for Alpha");
  assert.ok(text.includes("POST http://127.0.0.1:8787/message"), text);
  assert.ok(text.includes("Projects: Beta, Gamma."), text);
  assert.equal(opened.env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
});

test("an agent in a target project learns how to reply", async (t) => {
  const { open } = await ready(t);
  const text = textOf(await open("agent-2", BETA));
  assert.ok(text !== null && text.includes("POST http://127.0.0.1:8787/reply") && !text.includes("/message"), String(text));
});

test("an agent in a project without an allowed pair rule gets no text, only its badge", async (t) => {
  const { host, open } = await ready(t);
  const opened = await open("agent-4", DELTA);
  assert.equal(opened.appendSystemPrompt, undefined);
  assert.equal(opened.env[BADGE_VARIABLE], badgeOf(host, "agent-4"));
});

test("other plugins' texts stay, in their order, before the part's", async (t) => {
  const { open } = await ready(t);
  const opened = await open("agent-1", ALPHA, { appendSystemPrompt: ["Follow the team guide."] });
  assert.equal(opened.appendSystemPrompt.length, 2);
  assert.equal(opened.appendSystemPrompt[0], "Follow the team guide.");
  assert.ok(textOf(opened) !== null);
});

// Paseo 0.18.2 accepts only its own keys in the result; 0.21.0 adds read-only `capabilities` to the request. The fake
// checks both as Paseo does.
const CAPABILITIES = { tools: false, disabledTools: [], appendSystemPrompt: true, mcpServers: false };

test("Paseo 0.18.2: the open gets the badge and the text, and the result has no key 0.18.2 refuses", async (t) => {
  const { host, open } = await ready(t);
  const opened = await open("agent-1", ALPHA);
  assert.equal(opened.env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  assert.ok(textOf(opened) !== null);
  assert.equal("capabilities" in opened, false);
});

test("Paseo 0.21.0: the open gets the badge and the text, and its read-only capabilities come back unchanged", async (t) => {
  const { host, open } = await ready(t);
  for (const [agentId, p] of [["agent-1", ALPHA], ["agent-4", DELTA]] as const) {
    const opened = await open(agentId, p, { capabilities: CAPABILITIES });
    assert.equal(opened.env[BADGE_VARIABLE], badgeOf(host, agentId));
    assert.deepEqual(opened.capabilities, CAPABILITIES);
  }
  assert.ok(textOf(await open("agent-1", ALPHA, { capabilities: CAPABILITIES })) !== null);
  assert.equal(textOf(await open("agent-4", DELTA, { capabilities: CAPABILITIES })), null);
});

test("a provider that does not apply appended texts gets its badge without a text, and the hook reads nothing", async (t) => {
  const { host, open } = await ready(t);
  const before = host.calls.length;
  const capabilities = { ...CAPABILITIES, appendSystemPrompt: false };
  const opened = await open("agent-1", ALPHA, { capabilities });
  assert.equal(textOf(opened), null);
  assert.equal(opened.env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  assert.deepEqual(opened.capabilities, capabilities);
  assert.deepEqual(host.calls.slice(before), []);
});

test("a history open, or one without a workspace, reads nothing and gets no text", async (t) => {
  const { host, open } = await ready(t);
  const before = host.calls.length;
  assert.equal(textOf(await open("agent-1", ALPHA, { purpose: "history" })), null);
  assert.equal(textOf(await open("agent-1", ALPHA, { workspaceId: null })), null);
  assert.deepEqual(host.calls.slice(before), []);
});

test("with stage 2 on but no pair rules, the hook reads nothing and answers without waiting", async (t) => {
  const { host } = await ready(t, { ...BASE, pairs: [] });
  const before = host.calls.length;
  host.hang.settingsRead = true;
  host.hang.workspace = true;
  const [result] = host.openRaw(openRequest("agent-1", { workspaceId: "ws-Alpha" }));
  const first = await Promise.race([result, new Promise((resolve) => setImmediate(() => resolve("waited")))]);
  assert.notEqual(first, "waited");
  assert.equal((first as any).env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  assert.deepEqual(host.calls.slice(before), []);
  host.releaseSettingsReads();
});

test("reads that hang end at the instructions' time limit: the agent opens with its badge and without a text", async (t) => {
  const { host, open } = await ready(t, BASE, { instructionsMs: 50 });
  for (const what of ["workspace", "listProjects", "settingsRead"] as const) {
    host.hang[what] = true;
    const opened = await open("agent-1", ALPHA);
    assert.equal(opened.env[BADGE_VARIABLE], badgeOf(host, "agent-1"), what);
    assert.equal(textOf(opened), null, what);
    host.hang[what] = false;
  }
  host.releaseSettingsReads();
});

test("reads that fail, or a workspace Paseo does not know, give no text and never fail the open", async (t) => {
  const { host, open } = await ready(t);
  host.fail.workspace = true;
  assert.equal(textOf(await open("agent-1", ALPHA)), null);
  host.fail.workspace = false;
  host.fail.listProjects = true;
  assert.equal(textOf(await open("agent-1", ALPHA)), null);
  host.fail.listProjects = false;
  const unknown = await open("agent-1", ALPHA, { workspaceId: "ws-gone" });
  assert.equal(textOf(unknown), null);
  assert.equal(unknown.env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
});

test("the text never holds the badge, the secret or the service token; a pair change shows at the next open", async (t) => {
  const { host, open } = await ready(t);
  await host.rpc(setTokenRpc.name, { token: "service-token-value-1234567890" });
  const text = textOf(await open("agent-1", ALPHA))!;
  for (const secret of [badgeOf(host, "agent-1"), stored(host).secret, "service-token-value-1234567890"]) {
    assert.ok(!text.includes(secret));
  }
  await host.setSettings({ ...BASE, pairs: [rule(ALPHA, BETA)] });
  assert.ok(textOf(await open("agent-1", ALPHA))!.includes("Projects: Beta."));
});

test("the messages screen gets a project's text as an agent there would get it, null without one; it only reads", async (t) => {
  const { host, open } = await ready(t);
  const opened = textOf(await open("agent-1", ALPHA));
  const before = host.calls.length;
  assert.deepEqual(await host.rpc(instructionsRpc.name, { projectId: ALPHA.projectId }), { text: opened });
  assert.deepEqual(await host.rpc(instructionsRpc.name, { projectId: DELTA.projectId }), { text: null });
  assert.deepEqual([...new Set(host.calls.slice(before).map((c) => c.op))], ["projects.list"]);
  const shown = JSON.stringify(await host.rpc(instructionsRpc.name, { projectId: BETA.projectId }));
  assert.ok(!shown.includes(badgeOf(host, "agent-1")), "no badge value");
});

test("the messages screen's text is null while stage 2 is off", async (t) => {
  const { host } = await ready(t);
  await host.setSettings({ ...BASE, stage2Enabled: false });
  assert.deepEqual(await host.rpc(instructionsRpc.name, { projectId: ALPHA.projectId }), { text: null });
});
