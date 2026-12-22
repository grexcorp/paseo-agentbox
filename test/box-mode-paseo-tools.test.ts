// box-mode/paseo-tools.mjs, the starter's check that every provider behind the wrap has Paseo's agent tools off: its
// answer for each kind of config.json. The starter's call of it, in a real box: test/box-mode/paseo-tools.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PASEO_PROVIDERS } from "../box-mode/providers.mjs";
import { tempDir } from "./temp-dir";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "paseo-tools.mjs");
const SETUP_CONFIG = join(import.meta.dirname, "..", "box-mode", "setup-config.mjs");
const WRAP = ["/usr/local/bin/box-enter", "--wrap", "--", "claude"];

function check(config: string | null, at: (dir: string) => string = (dir) => join(dir, "config.json"), guard?: string) {
  const dir = tempDir("b80-paseo-tools-");
  const path = at(dir);
  if (config !== null) writeFileSync(path, config);
  const args = guard === undefined ? [SCRIPT, path] : [SCRIPT, path, guard];
  return spawnSync(process.execPath, args, { encoding: "utf8", timeout: 30_000 });
}

const providers = (value: Record<string, unknown>) => JSON.stringify({ version: 1, agents: { providers: value } });

test("paseo tools: a provider behind the wrap with Paseo's agent tools on is named, the check fails", () => {
  for (const tools of [undefined, {}, { enabled: true }, { disabledTools: ["list_agents"] }, { enabled: "false" }]) {
    const r = check(
      providers({
        claude: { command: WRAP, paseoTools: tools },
        codex: { command: WRAP, paseoTools: { enabled: false } },
      }),
    );
    assert.equal(r.status, 1, JSON.stringify(tools));
    assert.equal(r.stdout, "claude\n");
  }
});

test("paseo tools: every provider behind the wrap with Paseo's agent tools off passes", () => {
  const r = check(
    providers({
      claude: { command: WRAP, paseoTools: { enabled: false } },
      codex: { command: [...WRAP.slice(0, 3), "codex"], paseoTools: { enabled: false, disabledTools: ["speak"] } },
    }),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("paseo tools: a provider not behind the wrap, a config without providers and no config.json pass", () => {
  for (const config of [
    providers({ opencode: { command: ["/opt/opencode"] }, claude: { label: "x" }, codex: { command: "--wrap" } }),
    JSON.stringify({ version: 1 }),
    null,
  ]) {
    const r = check(config);
    assert.equal(r.status, 0, `${config}: ${r.stderr}`);
  }
});

test("paseo tools: a config.json that is no JSON object cannot be checked and fails apart", () => {
  for (const config of ["{", "[1]", "null"]) {
    const r = check(config);
    assert.equal(r.status, 2, config);
    assert.equal(r.stdout, "");
  }
});

test("paseo tools: a config.json that is a link or a pipe is not read, and fails apart", () => {
  const bad = providers({ claude: { command: WRAP } });
  const link = check(null, (dir) => {
    writeFileSync(join(dir, "elsewhere.json"), bad);
    symlinkSync(join(dir, "elsewhere.json"), join(dir, "config.json"));
    return join(dir, "config.json");
  });
  assert.equal(link.status, 2);
  assert.equal(link.stdout, "");
  const pipe = check(null, (dir) => {
    spawnSync("mkfifo", [join(dir, "config.json")]);
    return join(dir, "config.json");
  });
  assert.equal(pipe.status, 2);
  assert.equal(pipe.stdout, "");
});

test("paseo tools: a provider id of other characters is named in JSON quotes", () => {
  const r = check(providers({ "a b\nc": { command: WRAP } }));
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '"a b\\nc"\n');
});

test("paseo tools: a provider that extends one behind the wrap, without a command of its own, is behind the wrap too", () => {
  const off = { enabled: false };
  const r = check(
    providers({
      claude: { command: WRAP, paseoTools: off },
      fast: { extends: "claude" },
      faster: { extends: "fast", paseoTools: off },
    }),
  );
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "fast\n");
  const own = check(
    providers({ claude: { command: WRAP, paseoTools: off }, mine: { extends: "claude", command: ["/opt/x"] } }),
  );
  assert.equal(own.status, 0, own.stderr);
  const loop = check(providers({ a: { extends: "b" }, b: { extends: "a" } }));
  assert.equal(loop.status, 0, loop.stderr);
});

test("paseo tools: a provider behind the wrap in Paseo's old command form is named even with the tools off, as Paseo drops them", () => {
  const r = check(
    providers({
      claude: { command: { mode: "replace", argv: WRAP }, paseoTools: { enabled: false } },
    }),
  );
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "claude\n");
});

/** The guard as the starter names it: no-host-start in box mode's folder. */
const GUARD = "/home/<user>/.local/lib/paseo-box/box-mode/no-host-start";
/** Every provider Paseo brings off, claude and codex on with the guard and the tools off: as box mode's setup leaves it. */
const SET_UP = Object.fromEntries([
  ...PASEO_PROVIDERS.map((id) => [id, { enabled: false }]),
  ...["claude", "codex"].map((id) => [id, { command: [GUARD, id], paseoTools: { enabled: false } }]),
]);

test("BM33: paseo tools with the guard: a config as box mode's setup leaves it passes", () => {
  const r = check(providers(SET_UP), undefined, GUARD);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("BM33: paseo tools with the guard: a provider on that box mode does not run is named, also one config.json does not name", () => {
  const without = { ...SET_UP };
  delete without.opencode;
  for (const [config, id] of [
    [providers(without), "opencode"],
    [providers({ ...SET_UP, copilot: { enabled: true } }), "copilot"],
    [providers({ ...SET_UP, mine: { extends: "acp", label: "Mine", command: [GUARD, "mine"] } }), "mine"],
    [providers({ ...SET_UP, claude: { command: ["claude"], paseoTools: { enabled: false } } }), "claude"],
    [providers({ ...SET_UP, codex: {} }), "codex"],
    [JSON.stringify({ version: 1 }), PASEO_PROVIDERS[0]],
  ] as const) {
    const r = check(config, undefined, GUARD);
    assert.equal(r.status, 3, `${config}: ${r.stderr}`);
    assert.equal(r.stdout, `${id}\n`);
  }
  // A provider turned off is never started: its command and tools do not count, as setup leaves an entry it turns off.
  const off = providers({
    ...SET_UP,
    opencode: { command: ["/usr/local/bin/box-enter", "--wrap", "--", "opencode"], enabled: false },
  });
  assert.deepEqual([check(off, undefined, GUARD).status, check(off).status], [0, 0]);
  // A provider behind the wrap with the tools on is named for them first (exit 1), with the guard or without.
  const wrapped = providers({ ...SET_UP, claude: { command: ["/usr/local/bin/box-enter", "--wrap", "--", "claude"] } });
  assert.deepEqual([check(wrapped, undefined, GUARD).status, check(wrapped, undefined, GUARD).stdout], [1, "claude\n"]);
  const missing = check(null, undefined, GUARD);
  assert.equal(missing.status, 3, "no config.json: every provider Paseo brings is on");
  assert.equal(missing.stdout, `${PASEO_PROVIDERS[0]}\n`);
});

/**
 * config.json's text as box mode's setup writes it (`setup-config.mjs on`, run here, not copied), from `before`, then
 * changed by `after`.
 */
function setUp(before: Record<string, unknown>, after: (config: Record<string, any>) => void = () => {}): string {
  const dir = tempDir("b108-set-up-");
  const home = join(dir, "home");
  mkdirSync(home);
  writeFileSync(join(home, "config.json"), JSON.stringify(before));
  const r = spawnSync(
    process.execPath,
    [
      SETUP_CONFIG,
      "on",
      "--home",
      home,
      "--state",
      join(dir, "state.json"),
      "--creds",
      join(home, "creds"),
      "--guard",
      GUARD,
    ],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(r.status, 0, r.stderr);
  const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as Record<string, any>;
  after(config);
  return JSON.stringify(config);
}

test("B108: paseo tools: a config as setup writes it passes", () => {
  const config = setUp({ version: 1, agents: { providers: { codex: { command: ["/opt/codex"] } } } });
  const r = check(config, undefined, GUARD);
  assert.equal(r.status, 0, r.stderr);
});

test("B108: paseo tools: a provider setup put the guard before, with Paseo's agent tools on again, is named, the check fails", () => {
  for (const id of ["claude", "codex"]) {
    for (const on of [
      (tools: Record<string, unknown>) => (tools.enabled = true),
      (tools: Record<string, unknown>) => delete tools.enabled,
    ]) {
      const config = setUp({ version: 1 }, (c) => on(c.agents.providers[id].paseoTools));
      const r = check(config, undefined, GUARD);
      assert.equal(r.status, 1, `${id}: ${r.stderr}`);
      assert.equal(r.stdout, `${id}\n`);
    }
  }
});
