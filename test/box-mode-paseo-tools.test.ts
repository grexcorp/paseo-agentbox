// box-mode/paseo-tools.mjs, the starter's check that every provider behind the wrap has Paseo's agent tools off: its
// answer for each kind of config.json. The starter's call of it, in a real box: test/box-mode/paseo-tools.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "paseo-tools.mjs");
const WRAP = ["/usr/local/bin/box-enter", "--wrap", "--", "claude"];

function check(config: string | null, at: (dir: string) => string = (dir) => join(dir, "config.json")) {
  const dir = mkdtempSync(join(tmpdir(), "b80-paseo-tools-"));
  const path = at(dir);
  if (config !== null) writeFileSync(path, config);
  return spawnSync(process.execPath, [SCRIPT, path], { encoding: "utf8", timeout: 30_000 });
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
