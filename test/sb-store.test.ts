// The part's private folder at a start, ported from Switchboard's `test/store.test.ts` and adapted to `keys.ts`: the
// keys live in `<data dir>/switchboard/` with a fingerprint, written through the plugin's `DataFolder`. What the keys
// check file by file (modes, symlinks, owners, malformed files, the fingerprint) is in `test/sb-keys.test.ts`; what a
// start writes while the job is turned off, and that a refused folder leaves stage 1 running, in
// `test/sb-core.test.ts`. Here: what a start does with the folder, and what stage 2 makes of a refused one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { listenerStatusRpc } from "../shared/switchboard/rpc";
import { createHost } from "./switchboard/harness";
import { BADGE_VARIABLE, dataDir, heldPort, openRequest, start, stored, waitFor } from "./switchboard/stage2";

const mode = (path: string) => lstatSync(path).mode & 0o777;

/** The names in `dir`, none while it does not exist yet. */
const names = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

test("a first start makes the private folder, 0700, with a 32-byte secret and its fingerprint, 0600, and no temporary file", async (t) => {
  const { host } = await start(t);
  // Each file lands through a temporary file and a rename; once both landed, none is left.
  await waitFor(() => names(dataDir(host)).sort().join() === "fingerprint,secret", "the keys, and no temporary file");
  assert.equal(mode(dataDir(host)), 0o700);
  const { secret } = stored(host);
  assert.match(secret, /^[0-9a-f]{64}$/);
  for (const name of ["fingerprint", "secret"]) assert.equal(mode(join(dataDir(host), name)), 0o600, name);
});

test("two installations get different secrets; a restart keeps the secret", async (t) => {
  const a = await start(t);
  const b = await start(t);
  await waitFor(
    () => names(dataDir(a.host)).includes("secret") && names(dataDir(b.host)).includes("secret"),
    "both secrets",
  );
  assert.notEqual(stored(a.host).secret, stored(b.host).secret);
  const before = stored(a.host);
  await a.stop();
  await start(t, {}, {}, { host: a.host });
  assert.deepEqual(stored(a.host), before);
});

test("a private folder others can open is refused, not narrowed: nothing is written there and stage 2 stays off", async (t) => {
  // The part never binds with the folder refused; the test holds the port, so no other process takes it either.
  const port = await heldPort(t);
  const on = { stage2Enabled: true, listenAddress: "127.0.0.1", listenPort: port };
  const { host } = await start(
    t,
    on,
    {},
    {
      seed: (data) => {
        mkdirSync(join(data, "switchboard"), { recursive: true });
        chmodSync(join(data, "switchboard"), 0o755);
      },
    },
  );
  await waitFor(() => host.logs.some((line) => line.includes("private folder")), "the refusal");
  await host.setSettings(on);
  assert.deepEqual(readdirSync(dataDir(host)), []);
  assert.equal(mode(dataDir(host)), 0o755);
  const { text: _text, ...status } = await host.rpc(listenerStatusRpc.name, {});
  // A listen target is set, so the part does none of the job (TK4).
  assert.deepEqual(status, { state: "not-listening", reason: "keys-refused", code: null });
  assert.equal((await host.open(openRequest("agent-1"))).env[BADGE_VARIABLE], undefined);
});

test("a symlinked private folder is refused and nothing is written through it", async (t) => {
  const host = createHost();
  const elsewhere = join(host.dir, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  await start(
    t,
    {},
    {},
    {
      host,
      seed: (data) => {
        mkdirSync(data, { mode: 0o700 });
        symlinkSync(elsewhere, join(data, "switchboard"));
      },
    },
  );
  await waitFor(() => host.logs.some((line) => line.includes("private folder")), "the refusal");
  assert.deepEqual(readdirSync(elsewhere), []);
});
