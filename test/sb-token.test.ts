// The service token, ported from Switchboard's `test/token.test.ts`: the messages screen sets and replaces it through
// the RPC `agent-vault.sb.token.set`; only its SHA-256 hash is stored, in the part's private folder (`keys.ts`); the
// screen learns only "set / not set". While the job is turned off, the token is not changed here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { setTokenRpc, tokenStatusRpc } from "../shared/switchboard/rpc";
import type { Host, PacedCall } from "./switchboard/harness";
import { TOKEN, assertNoSecrets, dataDir, freePort, listenOnFreePort, sha256, start } from "./switchboard/stage2";

const hashFile = (host: Host) => join(dataDir(host), "token-sha256");

test("no service token is set at first", async (t) => {
  const { host } = await start(t);
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: false, usable: true });
});

test("setting the token stores only its SHA-256 hash in the private folder, 0600", async (t) => {
  const { host } = await start(t);
  assert.deepEqual(await host.rpc(setTokenRpc.name, { token: TOKEN }), { set: true });
  assert.equal(readFileSync(hashFile(host), "utf8"), sha256(TOKEN));
  assert.equal(lstatSync(hashFile(host)).mode & 0o777, 0o600);
  for (const name of readdirSync(dataDir(host))) {
    assert.ok(!readFileSync(join(dataDir(host), name), "utf8").includes(TOKEN), `${name} holds the token`);
  }
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: true, usable: true });
});

test("setting a new token replaces the old one", async (t) => {
  const { host } = await start(t);
  await host.rpc(setTokenRpc.name, { token: TOKEN });
  await host.rpc(setTokenRpc.name, { token: "the-next-token" });
  assert.equal(readFileSync(hashFile(host), "utf8"), sha256("the-next-token"));
});

test("the token is never returned or logged", async (t) => {
  const { host } = await start(t);
  const outputs = [
    await host.rpc(tokenStatusRpc.name, {}),
    await host.rpc(setTokenRpc.name, { token: TOKEN }),
    await host.rpc(tokenStatusRpc.name, {}),
  ];
  assertNoSecrets(
    host,
    [TOKEN, sha256(TOKEN)],
    outputs.map((o) => JSON.stringify(o)),
  );
});

test("an empty or blank token is refused and nothing is stored", async (t) => {
  const { host } = await start(t);
  await assert.rejects(host.rpc(setTokenRpc.name, { token: "" }));
  await assert.rejects(host.rpc(setTokenRpc.name, { token: "   " }));
  assert.equal(existsSync(hashFile(host)), false);
});

test("a restart keeps the token set", async (t) => {
  const first = await start(t);
  await first.host.rpc(setTokenRpc.name, { token: TOKEN });
  await first.stop();
  const { host } = await start(t, {}, {}, { host: first.host });
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: true, usable: true });
});

test("while the job is turned off, the token is not set here, and the screen is told so in one sentence", async (t) => {
  const { host } = await start(t, { activeIn: "not-here" });
  await assert.rejects(host.rpc(setTokenRpc.name, { token: TOKEN }), (error: Error) => {
    assert.equal(error.message, "Agent Vault doesn't do this job now, so the service token can't be stored");
    return true;
  });
  assert.equal(existsSync(hashFile(host)), false);
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: false, usable: true });
});

test("with the settings unread, the token is not set", async (t) => {
  const { host } = await start(t);
  host.fail["settings.read"] = true;
  await assert.rejects(host.rpc(setTokenRpc.name, { token: TOKEN }), /settings could not be read/);
  assert.equal(existsSync(hashFile(host)), false);
});

test("with the private folder refused, the token cannot be set and the screen is told so", async (t) => {
  const { host } = await start(
    t,
    {},
    {},
    {
      seed: (data) => {
        mkdirSync(data, { mode: 0o700 });
        symlinkSync(join(data, "nowhere"), join(data, "switchboard"));
      },
    },
  );
  assert.deepEqual(await host.rpc(tokenStatusRpc.name, {}), { set: false, usable: false });
  await assert.rejects(host.rpc(setTokenRpc.name, { token: TOKEN }), /private folder/);
  assert.equal(existsSync(join(host.dir, "data", "nowhere")), false);
  assertNoSecrets(host, [TOKEN]);
});

// Right after a start the part has not tried its listen port yet: the port counts as not its own until that first
// bind, which is no sign that Switchboard holds it. The token set then waits for the bind instead of refusing.
test("right after a start with the job here and a listen target, setting the token waits for the first bind and stores it", async (t) => {
  const { host } = await start(t, { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: await freePort() });
  assert.deepEqual(await host.rpc(setTokenRpc.name, { token: TOKEN }), { set: true });
  assert.equal(readFileSync(hashFile(host), "utf8"), sha256(TOKEN));
});

// The check in the keys' queue counts only a switch: a listen port saved meanwhile is the part's to bind, so the port
// is left to the first check, made once the applies under way settled (SL5).
test("SL5: a listen port saved right before the token's write has its turn in the keys' queue still lets the token be stored", async (t) => {
  const first = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: await freePort() };
  const { host } = await start(t, first);
  const settled = await listenOnFreePort(host, first);
  const listenPort = await freePort();
  let reads = 0;
  host.paced.by = async (call: PacedCall) => {
    if (call.op !== "settings.read") return;
    // The second read of token.set is its check in the keys' queue. Paseo tells the part of a save without waiting
    // for what the part does with it.
    if (++reads === 2) void host.setSettings({ ...settled, listenPort });
  };
  assert.deepEqual(await host.rpc(setTokenRpc.name, { token: TOKEN }), { set: true });
  host.paced.by = null;
  assert.ok(reads >= 2, "the token's check in the queue read the settings");
  assert.equal(readFileSync(hashFile(host), "utf8"), sha256(TOKEN));
});
