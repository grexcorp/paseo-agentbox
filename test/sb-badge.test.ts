// The badge at an agent's open, ported from Switchboard's `test/badge.test.ts`: the part's `agent.open.before` sets
// SWITCHBOARD_BADGE = HMAC-SHA256 with the secret over `["badge", <agent ID>]` (JSON), hex, only while stage 2 is on
// and the part does the job, and never waits for anything (only the agent instructions may, with a pair rule:
// `test/sb-instructions.test.ts`). The vectors of the badge itself are in `test/sb-keys.test.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { badgeFor } from "../server/switchboard/keys";
import type { Host } from "./switchboard/harness";
import { BADGE_VARIABLE, assertNoSecrets, badgeOf, openRequest, start, stored, waitFor } from "./switchboard/stage2";

const ON = { stage2Enabled: true };

/** Waits until the part applied the settings it read at start. */
async function badgeAppears(host: Host, agentId = "agent-1") {
  await waitFor(async () => (await host.open(openRequest(agentId))).env[BADGE_VARIABLE] !== undefined, "the badge");
}

test("with stage 2 off, agent.open.before leaves the request as it is", async (t) => {
  const { host } = await start(t);
  // The apply at the start has ended once the next one has: they run one after another.
  await host.setSettings({});
  const request = openRequest("agent-1");
  assert.deepEqual(await host.open(request), request);
});

test('with stage 2 on, each agent gets HMAC-SHA256(secret, ["badge", agentId]) as SWITCHBOARD_BADGE', async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  const one = await host.open(openRequest("agent-1"));
  const two = await host.open(openRequest("agent-2"));
  assert.equal(one.env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  assert.equal(two.env[BADGE_VARIABLE], badgeOf(host, "agent-2"));
  assert.notEqual(one.env[BADGE_VARIABLE], two.env[BADGE_VARIABLE]);
});

test('worked example: with the secret 00 01 … 1f, agent-1\'s badge is the HMAC over ["badge","agent-1"]', async (t) => {
  const secret = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex");
  const { host } = await start(
    t,
    ON,
    {},
    {
      seed: (data) => {
        mkdirSync(join(data, "switchboard"), { recursive: true, mode: 0o700 });
        writeFileSync(join(data, "switchboard", "secret"), secret, { mode: 0o600 });
        // The fingerprint the keys check a secret against (`server/switchboard/keys.ts`), with no token hash.
        writeFileSync(
          join(data, "switchboard", "fingerprint"),
          createHash("sha256").update(`${secret}\nnone`).digest("hex"),
          { mode: 0o600 },
        );
      },
    },
  );
  await badgeAppears(host);
  // Computed outside the plugin: printf '["badge","agent-1"]' | openssl dgst -sha256 -mac HMAC -macopt hexkey:0001…1f
  assert.equal(
    (await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE],
    "4c550ee62c87e8176e340a16c7eac67f1962a69a5278545402e4a1a25a5f6c10",
  );
});

test("the badge is added to env; the rest of the request, other plugins' variables and texts included, stays as it was", async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  const request = openRequest("agent-1", {
    env: { PATH: "/usr/bin", OTHER: "x" },
    reason: "refresh",
    appendSystemPrompt: ["Follow the team guide."],
  });
  const opened = await host.open(request);
  assert.deepEqual(opened, {
    ...request,
    env: { PATH: "/usr/bin", OTHER: "x", [BADGE_VARIABLE]: badgeOf(host, "agent-1") },
  });
});

test("SL1: a SWITCHBOARD_BADGE already in the request is replaced by the agent's own; every other variable stays", async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  // Another agent's valid badge, planted: kept, it would let agent-1 send as agent-2.
  const request = openRequest("agent-1", {
    env: { PATH: "/usr/bin", OTHER: "x", [BADGE_VARIABLE]: badgeOf(host, "agent-2") },
  });
  const opened = await host.open(request);
  const own = badgeFor({ secret: Buffer.from(stored(host).secret, "hex") }, "agent-1");
  assert.deepEqual(opened, { ...request, env: { PATH: "/usr/bin", OTHER: "x", [BADGE_VARIABLE]: own } });
});

test("a history open gets no badge", async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  const request = openRequest("agent-1", { purpose: "history" });
  assert.deepEqual(await host.open(request), request);
});

test("switching stage 2 on and off changes whether agents get a badge, without a restart", async (t) => {
  const { host } = await start(t);
  await host.setSettings(ON);
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  await host.setSettings({ stage2Enabled: false });
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], undefined);
});

test("while the job is turned off, no agent gets a badge, also with stage 2 on", async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  await host.setSettings({ ...ON, activeIn: "not-here" });
  const request = openRequest("agent-1");
  assert.deepEqual(await host.open(request), request);
});

test("an invalid settings document counts as stage 2 off", async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  await host.setSettings({ stage2Enabled: "yes" });
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], undefined);
});

test("the hook answers without waiting, even while settings reads and Paseo calls never settle", async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  host.late["settings.read"] = true;
  host.hang["agent.refresh"] = true;
  const [result] = host.openRaw(openRequest("agent-1"));
  const first = await Promise.race([result, new Promise((resolve) => setImmediate(() => resolve("waited")))]);
  assert.notEqual(first, "waited");
  assert.equal((first as any).env[BADGE_VARIABLE], badgeOf(host, "agent-1"));
  host.release("settings.read");
});

test("a badge stays the same across a restart", async (t) => {
  const first = await start(t, ON);
  await badgeAppears(first.host);
  const before = (await first.host.open(openRequest("agent-1"))).env[BADGE_VARIABLE];
  await first.stop();
  // A new part on the same host and data, as after a restart of the plugin.
  const { host } = await start(t, ON, {}, { host: first.host });
  await badgeAppears(host);
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], before);
});

test("with the private folder refused, no agent gets a badge even with stage 2 on", async (t) => {
  const { host } = await start(
    t,
    ON,
    {},
    {
      seed: (data) => {
        mkdirSync(data, { mode: 0o700 });
        symlinkSync(join(data, "nowhere"), join(data, "switchboard"));
      },
    },
  );
  await waitFor(() => host.logs.some((line) => line.includes("private folder")), "the refusal");
  await host.setSettings(ON);
  const request = openRequest("agent-1");
  assert.deepEqual(await host.open(request), request);
});

test("no badge or secret appears in the log", async (t) => {
  const { host } = await start(t, ON);
  await badgeAppears(host);
  await host.open(openRequest("agent-1"));
  await host.setSettings({ stage2Enabled: false });
  assertNoSecrets(host, [badgeOf(host, "agent-1"), stored(host).secret]);
});
