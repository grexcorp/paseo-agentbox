// The queue inside the whole plugin (server/plugin.ts): with box mode, a client of the plugin's own and the queue turned
// on an entry of the file starts and is watched, and a turn that ends, a question and an archived chat are looked at a
// moment after Paseo tells of them. Without one of them users notice nothing of it. The planner itself:
// test/queue-planner.test.ts.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlugin } from "../server/plugin";
import { BOX_HOMES_VAR, DATA_ROOTS_VAR } from "../server/host-profile";
import { EMPTY, parseQueue, queueText, type Entry } from "../server/queue/format";
import { SOON_MS } from "../server/queue/planner";
import { applyStep } from "../server/queue/rules";
import { taskText } from "../server/queue/start";
import { OWN_CLIENT_AFTER_MS } from "../server/stop";
import { GB } from "../shared/box-memory";
import { queueSettingsDefinition, queueSettingsSchema, type QueueSettings } from "../shared/queue-settings";
import { ended, workspace } from "./fake-host";
import { boundChecked, builtInEnv, createHarness, netGuardFixture, until } from "./harness";
import { manualClock, stopOnManualClock } from "./manual-clock";
import { add } from "./queue-fixtures";
import { tempDir } from "./temp-dir";

const ON: Partial<QueueSettings> = {
  on: true,
  projectId: "prj-a",
  model: "claude-opus-5",
  mode: "acceptEdits",
  memoryGb: 1,
};

/** The plugin with one entry in the queue's file, on a daemon that is in box mode or not and gives a client or not. */
async function plugin(t: TestContext, { settings = ON, boxMode = true, own = true } = {}) {
  const root = realpathSync(tempDir("av-queue-"));
  const project = join(root, "projects", "a");
  for (const dir of [project, join(root, "homes")]) mkdirSync(dir, { recursive: true });
  const h = createHarness(
    { projectId: "" },
    {
      gatewayUrl: "https://gateway.example.com/{account}",
      probe: false,
      accounts: [{ name: "a", label: "", tokenCreated: "", autoSelect: true }],
      activeAccount: "a",
    },
  );
  h.projects.set("prj-a", { projectId: "prj-a", name: "Alpha", rootPath: project });
  h.workspaces.set("ws-a", workspace("ws-a", "prj-a", "Alpha", { cwd: project }));
  h.setQueueSettings(queueSettingsSchema.parse(settings));
  if (own) h.giveOwnClient();
  /** How often the plugin read the queue's settings. */
  let reads = 0;
  const register = h.server.registerSettings.bind(h.server);
  h.server.registerSettings = ((definition: { id: string }) => {
    const handle = register(definition as Parameters<typeof register>[0]);
    if (definition.id !== queueSettingsDefinition.id) return handle;
    return { ...handle, read: () => (reads++, handle.read()) };
  }) as typeof h.server.registerSettings;

  const data = join(h.dir, "data");
  const file = join(data, "queue", "queue.json");
  const { clock, advance } = manualClock();
  const at = clock.wall().getTime();
  const filled = applyStep(EMPTY, add("a"), at);
  assert.ok(filled.ok);
  mkdirSync(join(data, "queue"), { recursive: true, mode: 0o700 });
  writeFileSync(file, queueText({ ...filled.queue, revision: 1 }), { mode: 0o600 });
  const seeded = readFileSync(file, "utf8");
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: {
      ...builtInEnv(),
      ...(boxMode ? { [DATA_ROOTS_VAR]: `${join(root, "projects")}\n`, [BOX_HOMES_VAR]: join(root, "homes") } : {}),
    },
    log: boundChecked((m) => logs.push(m)),
    pruneIntervalMs: 60_000_000,
    dataDir: data,
    time: clock,
    hostMemory: () => ({ free: 9 * GB, all: 20 * GB }),
    netGuardPaths: netGuardFixture(true),
    claudeProbe: async () => {
      const reset = String(Math.round(clock.wall().getTime() / 1000) + 7_200);
      return {
        status: 200,
        headers: {
          "anthropic-ratelimit-unified-status": "allowed",
          "anthropic-ratelimit-unified-5h-utilization": "0.1",
          "anthropic-ratelimit-unified-5h-reset": reset,
          "anthropic-ratelimit-unified-7d-utilization": "0.1",
          "anthropic-ratelimit-unified-7d-reset": reset,
        },
      };
    },
  });
  t.after(() => stopOnManualClock(stop, advance));
  // The setup closes all starts until the box image is there.
  if (boxMode) await until(() => logs.includes("box image: build: done"), "the box image is built");
  advance(OWN_CLIENT_AFTER_MS);
  const entry = (): Entry | undefined => parseQueue(readFileSync(file, "utf8"))?.entries[0];
  const state = () => {
    const now = entry();
    return now && "why" in now ? `${now.state} ${now.why}` : now?.state;
  };
  return { h, file, data, seeded, logs, advance, entry, state, reads: () => reads };
}

test("Q19: in the whole plugin an entry starts by itself, and a turn's end, a question and an archived chat are looked at a moment later", async (t) => {
  const { h, advance, entry, state, logs } = await plugin(t);
  await until(() => state() === "working", `the entry works: ${logs.join("\n")}`);
  const started = entry();
  assert.ok(started !== undefined && "start" in started);
  const chat = h.agents.get(started.start.agentId)!;
  assert.deepEqual(chat.timeline, [
    {
      item: { type: "user_message", text: taskText("Build a."), clientMessageId: started.start.key },
    },
  ]);
  const hook = async (name: string, more: Record<string, unknown> = {}) => {
    await h.runHook(name, { agent: { id: chat.id, provider: "claude", workspaceId: chat.workspaceId }, ...more });
    advance(SOON_MS);
  };

  // The look after the start first, so that only the question itself can bring the next one.
  const looks = () => h.calls.filter(({ op, id }) => op === "agent.refresh" && id === chat.id).length;
  const before = looks();
  advance(SOON_MS);
  await until(() => looks() > before, "the look after the start");
  chat.pendingPermissions = [{}];
  await hook("agent.permission.before", { request: { id: "r", kind: "question" } });
  await until(() => state() === "needsYou question", "the question is seen");

  chat.pendingPermissions = [];
  (chat.timeline as unknown[]).push(ended("Done."));
  await hook("agent.turn.after", { turnId: "turn-1", outcome: { kind: "completed" } });
  await until(() => state() === "yourTurn rests", "the turn's end is seen");

  chat.archivedAt = "2026-01-01T00:00:00.000Z";
  await hook("agent.archive.after", { archivedAt: chat.archivedAt });
  await until(() => state() === "yourTurn archived", "the archived chat is seen");
});

test("Q19: turned off, outside box mode or without a client of its own the whole plugin leaves the queue's file, Paseo and its questions alone", async (t) => {
  for (const [what, options, reads, here] of [
    ["off", { settings: { ...ON, on: false } }, 1, true],
    ["outside box mode", { boxMode: false }, 0, false],
    ["without a client of its own", { own: false }, 0, false],
  ] as const) {
    const s = await plugin(t, options);
    await s.h.rpc("agentbox.boxes", {});
    await until(() => s.reads() === reads, `${what}: the settings are read ${reads} times`);
    for (let i = 0; i < 5; i++) {
      s.advance(60_000);
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(s.reads(), reads, what);
    assert.equal(readFileSync(s.file, "utf8"), s.seeded, what);
    assert.ok(!existsSync(join(s.data, "queue-holders")), what);
    assert.equal(s.h.agents.size, 0, what);
    const asked = s.h.hookHandlers().some(([name]) => name === "agent.permission.before");
    assert.equal(asked, here, `${what}: the hook of a question`);
  }
});
