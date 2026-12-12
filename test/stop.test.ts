import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createPlugin } from "../server/plugin";
import { forgetRefusedLogins } from "../server/infisical";
import { fetchProxyCa } from "../server/proxy-ca";
import { MockInfisical } from "./mock-infisical";
import { createHarness, openRequest, settle } from "./harness";

/*
 * Invariants P1 and P2: once the plugin's stop has begun, no RPC starts work; work an RPC began
 * before it ends before the stop does, or writes nothing after it. See docs/invariants.md.
 */

/** What every RPC answers once the plugin stopped. */
const STOPPED = "The plugin stopped";

const FIXTURES = join(import.meta.dirname, "fixtures");
/** Node's folder, so the box command's `#!/usr/bin/env node` finds it with the allowed PATH alone. */
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;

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
  mock.calls = [];
  mock.delays = {};
  mock.failAll = null;
  mock.caPem = null;
});

/** Every file below `dir`, with a hash of its content and its mode, so any write or deletion shows. */
function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else out[path] = `${statSync(path).mode} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    }
  };
  walk(dir);
  return out;
}

/** How many times the box command started: box-hang-noted.mjs notes each start in `dir`. */
function boxStarts(dir: string): number {
  try {
    return readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

function start(extra: Parameters<typeof createPlugin>[1] = {}) {
  const boxDir = mkdtempSync(join(tmpdir(), "av-box-"));
  const h = createHarness(
    { infisicalUrl: mock.url, defaultServices: ["test-b"] },
    {
      gatewayUrl: "http://127.0.0.1:9/account/{account}",
      probe: false,
      providers: ["codex"],
      accounts: [
        { name: "a", label: "Personal", tokenCreated: "", autoSelect: true },
        { name: "b", label: "Second", tokenCreated: "", autoSelect: true },
      ],
      activeAccount: "a",
    },
  );
  h.workspaces.set("ws-a", { id: "ws-a", projectId: "prj-a", projectDisplayName: "Alpha" });
  h.workspaces.set("ws-fork", { id: "ws-fork", projectId: "prj-a", projectDisplayName: "Alpha" });
  const logs: string[] = [];
  const probes: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: { AGENT_VAULT_BOX_COMMAND: join(FIXTURES, "box-hang-noted.mjs"), PATH, XDG_RUNTIME_DIR: boxDir },
    log: (m) => logs.push(m),
    pruneIntervalMs: 60_000,
    dataDir: join(h.dir, "data"),
    every: () => () => undefined,
    later: () => () => undefined,
    claudeProbe: async (url) => {
      probes.push(url);
      return { status: 200, headers: {} };
    },
    ...extra,
  });
  return { h, stop, logs, probes, boxDir };
}

const untrustedFork = {
  workspace: { id: "ws-fork", projectId: "prj-a", cwd: "/", name: null, archivedAt: null, untrusted: true, metadata: {} },
};

test("P1: after a stop, every RPC answers that the plugin stopped and starts no work", async () => {
  const { h, stop, probes, boxDir } = start();
  await settle(200);
  // Work each RPC would find: an agent with a session and a Claude account, then on the wrong
  // account; an untrusted workspace; the box list.
  assert.ok(await h.runHook("agent.open.before", { request: openRequest() }));
  await h.runHook("workspace.create.after", untrustedFork);
  h.setClaudeSettings({ activeAccount: "b" });
  await settle();
  await stop();
  await settle();

  const before = {
    infisical: mock.calls.length,
    files: files(h.dir),
    reloaded: [...h.reloaded],
    metadata: h.metadataWrites.length,
    probes: probes.length,
  };
  const names = h.rpcNames();
  // Every RPC the plugin registers, including the Claude accounts' and the box list.
  for (const name of ["agent-vault.status", "agent-vault.credentials.save", "agent-vault.claude.reopen", "agent-vault.boxes"]) {
    assert.ok(names.includes(name), `${name} is registered`);
  }
  // One input with the fields of every RPC's input; the stop answers before an input is read.
  const input = {
    projectId: "prj-a",
    workspaceId: "ws-fork",
    refresh: true,
    dismissChange: true,
    clientId: "id-after-stop",
    clientSecret: "secret-after-stop",
    account: "a",
  };
  for (const name of names) {
    await assert.rejects(
      Promise.resolve().then(() => h.rpc(name, input)),
      (error: Error) => error.message === STOPPED,
      `${name} answers that the plugin stopped`,
    );
  }
  await settle(500);
  assert.equal(mock.calls.length, before.infisical, "no request to Infisical");
  assert.deepEqual(files(h.dir), before.files, "no file written or deleted");
  assert.deepEqual(h.reloaded, before.reloaded, "no agent reloaded");
  assert.equal(h.metadataWrites.length, before.metadata, "no workspace metadata written");
  assert.equal(probes.length, before.probes, "no Claude account checked");
  assert.equal(boxStarts(boxDir), 0, "no box command started");
});

test("P2: an RPC under way when the stop begins ends before the stop does", async () => {
  const { h, stop } = start();
  await settle(200);
  await h.runHook("workspace.create.after", untrustedFork);
  await settle();
  // Paseo takes its time with the metadata, so allowing the workspace is still under way at the stop.
  const ref = h.paseo.workspaces.ref;
  h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async (patch: Record<string, unknown>) => {
      await settle(300);
      await ref(id).setMetadata(patch);
    },
  });
  const trusting = h.rpc("agent-vault.trust", { workspaceId: "ws-fork" });
  await settle(10);
  await stop();
  const atStop = files(h.dir);
  const untrustedAtStop = readFileSync(join(h.dir, "data", "untrusted.json"), "utf8");
  assert.deepEqual(await trusting, { ok: true });
  await settle(300);
  assert.equal(untrustedAtStop, "[]\n", "the workspace was allowed before the stop ended");
  assert.deepEqual(files(h.dir), atStop, "nothing written after the stop ended");
});

/** A stop that runs out of time at once: it waits for nothing, so only the work itself can refuse. */
const stopAtOnce: Parameters<typeof createPlugin>[1] = {
  timeLimit: (ms, purpose) => {
    const controller = new AbortController();
    if (purpose === "stop") controller.abort();
    const timer = setTimeout(() => controller.abort(), ms);
    return { signal: controller.signal, clear: () => clearTimeout(timer) };
  },
};

test("P2: a credential change whose turn comes after the stop's revocations changes nothing", async () => {
  const { h, stop } = start(stopAtOnce);
  // The form stores the credentials only while no files are set by hand.
  h.setSettings({ clientIdFile: "", clientSecretFile: "" });
  await settle(200);
  const saving = h.rpc("agent-vault.credentials.save", { clientId: "id-new", clientSecret: "secret-new" });
  await stop();
  const answer = await saving.then(
    () => "saved",
    (error: Error) => error.message,
  );
  await settle(300);
  assert.equal(answer, STOPPED);
  assert.ok(!Object.keys(files(h.dir)).some((path) => path.includes("credentials")), "no credential file written");
});

test("P2: a connection test under way at the stop keeps no CA it fetches after the stop", async () => {
  mock.caPem = readFileSync(join(FIXTURES, "ca-a.pem"), "utf8");
  let asked!: () => void;
  const fetching = new Promise<void>((resolve) => (asked = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const { h, stop } = start({
    ...stopAtOnce,
    connectionTest: {
      // The test's CA arrives once the stop has ended.
      fetchCa: async (url, signal) => {
        asked();
        await released;
        return fetchProxyCa(url, signal);
      },
    },
  });
  h.setSettings({ proxyUrl: mock.url, caFile: "" });
  await settle(300);
  const testing = h.rpc("agent-vault.test-connection", {});
  await fetching;
  await stop();
  const atStop = files(h.dir);
  mock.caPem = readFileSync(join(FIXTURES, "ca-b.pem"), "utf8");
  release();
  await testing;
  await settle(300);
  assert.deepEqual(files(h.dir), atStop, "no CA written after the stop ended");
});

test("P2: allowing a workspace still under way when the stop ran out of time leaves it blocked", async () => {
  const { h, stop } = start(stopAtOnce);
  await settle(200);
  await h.runHook("workspace.create.after", untrustedFork);
  await settle();
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ref = h.paseo.workspaces.ref;
  h.paseo.workspaces.ref = (id: string) => ({
    ...ref(id),
    setMetadata: async (patch: Record<string, unknown>) => {
      await released;
      await ref(id).setMetadata(patch);
    },
  });
  const trusting = h.rpc("agent-vault.trust", { workspaceId: "ws-fork" });
  await settle(10);
  await stop();
  const atStop = files(h.dir);
  release();
  const answer = await trusting.then(
    () => "allowed",
    (error: Error) => error.message,
  );
  await settle(300);
  assert.equal(answer, STOPPED);
  assert.deepEqual(files(h.dir), atStop, "the record of untrusted workspaces is as it was at the stop");
  assert.equal(readFileSync(join(h.dir, "data", "untrusted.json"), "utf8"), '["ws-fork"]\n');
});
