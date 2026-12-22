// box-mode/setup-config.mjs, the part of box mode's setup (box-mode/setup.sh) that changes Paseo's config and the
// plugin's settings: the guard goes before each provider's command (so a start without the plugin's hook runs nothing
// on the host), agents lose two of Paseo's tools, and the credential files the settings name are copied into
// PASEO_HOME. Going back is setup.sh's: it puts back the whole PASEO_HOME it copied (test/box-mode-setup.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BOX_MODE_PROVIDERS, PASEO_PROVIDERS } from "../box-mode/providers.mjs";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "setup-config.mjs");
const TOOLS = ["start_workspace_script", "create_workspace"];
/** The guard's path as setup.sh names it (its copy in LIB); setup-config.mjs takes it as it is. */
const GUARD = "/home/<user>/.local/lib/paseo-box/box-mode/no-host-start";

interface Place {
  dir: string;
  home: string;
  state: string;
  creds: string;
  config: string;
  settings: string;
}

function place(config: unknown, values?: Record<string, unknown>): Place {
  const dir = mkdtempSync(join(tmpdir(), "pn06-config-"));
  const home = join(dir, "home");
  mkdirSync(join(home, "plugin-settings", "agentbox"), { recursive: true });
  const configPath = join(home, "config.json");
  writeFileSync(configPath, JSON.stringify(config));
  const settings = join(home, "plugin-settings", "agentbox", "vault.json");
  if (values) writeFileSync(settings, JSON.stringify({ version: 1, values }));
  return {
    dir,
    home,
    state: join(dir, "state.json"),
    creds: join(home, "box-mode-credentials"),
    config: configPath,
    settings,
  };
}

function run(p: Place, more: string[] = []) {
  const args = ["on", "--home", p.home, "--state", p.state, "--creds", p.creds, "--guard", GUARD, ...more];
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 30_000 });
}

const json = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;

test("setup config: on turns Paseo's agent tools off for each provider behind the wrap", () => {
  const before = {
    version: 1,
    agents: {
      providers: { codex: { command: ["/opt/codex"], paseoTools: { enabled: true, disabledTools: ["speak"] } } },
    },
  };
  const p = place(before);
  const r = run(p);
  assert.equal(r.status, 0, r.stderr);
  const providers = json(p.config).agents.providers;
  assert.equal(providers.claude.paseoTools.enabled, false);
  assert.equal(providers.codex.paseoTools.enabled, false);
});

test("setup config: on puts the guard before each provider's command, Paseo's default where it names none, and turns off the tools", () => {
  const p = place({
    version: 1,
    agents: {
      providers: { codex: { command: ["/opt/codex"], paseoTools: { enabled: true, disabledTools: ["speak"] } } },
    },
  });
  const r = run(p);
  assert.equal(r.status, 0, r.stderr);
  const providers = json(p.config).agents.providers;
  assert.deepEqual(providers.claude.command, [GUARD, "claude"]);
  assert.deepEqual(providers.codex.command, [GUARD, "/opt/codex"]);
  assert.deepEqual(providers.claude.paseoTools, { disabledTools: TOOLS, enabled: false });
  assert.deepEqual(providers.codex.paseoTools, { enabled: false, disabledTools: ["speak", ...TOOLS] });
});

test("setup config: on turns off every provider but claude and codex: Paseo's own, its built-in plugins' and each in config.json", () => {
  const p = place({
    version: 1,
    agents: {
      providers: {
        copilot: { command: ["/opt/copilot", "--acp"] },
        opencode: { enabled: true },
        work: { extends: "claude", label: "Work" },
        mine: { extends: "acp", label: "Mine", command: ["/opt/mine"] },
      },
    },
  });
  const r = run(p);
  assert.equal(r.status, 0, r.stderr);
  const providers = json(p.config).agents.providers;
  for (const id of PASEO_PROVIDERS.filter((id) => !BOX_MODE_PROVIDERS.includes(id)))
    assert.equal(providers[id]?.enabled, false, id);
  for (const id of ["work", "mine"]) assert.equal(providers[id].enabled, false, id);
  assert.deepEqual(providers.copilot.command, ["/opt/copilot", "--acp"], "the rest of an entry stays");
  assert.equal(providers.mine.extends, "acp");
  for (const id of BOX_MODE_PROVIDERS) {
    assert.equal(providers[id].enabled, undefined, id);
    assert.deepEqual(providers[id].command, [GUARD, id]);
  }
});

test("setup config: --provider names which of claude and codex stay on; the other is turned off too", () => {
  const p = place({ version: 1 });
  assert.equal(run(p, ["--provider", "codex"]).status, 0);
  const providers = json(p.config).agents.providers;
  assert.deepEqual(providers.codex.command, [GUARD, "codex"]);
  assert.deepEqual(providers.claude, { enabled: false });
});

test("setup config: --provider other than claude or codex is refused with its sentence, in check too, before anything changes", () => {
  for (const id of ["opencode", "copilot", "mine"]) {
    const p = place({ version: 1 });
    const before = readFileSync(p.config, "utf8");
    const r = run(p, ["--provider", id]);
    assert.equal(r.status, 78);
    assert.match(
      r.stderr,
      new RegExp(
        `^Box mode setup: box mode runs only the providers claude and codex, not ${id}; nothing was changed\\.$`,
        "m",
      ),
    );
    assert.equal(readFileSync(p.config, "utf8"), before);
    assert.equal(existsSync(p.state), false);
    const c = spawnSync(process.execPath, [SCRIPT, "check", "--home", p.home, "--provider", id], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(c.status, 78, c.stderr);
  }
});

test("setup config: a command that starts with the guard already gets no second one", () => {
  const p = place({ version: 1, agents: { providers: { claude: { command: [GUARD, "/opt/claude"] } } } });
  assert.equal(run(p, ["--provider", "claude"]).status, 0);
  assert.deepEqual(json(p.config).agents.providers.claude.command, [GUARD, "/opt/claude"]);
});

test("setup config: claude and codex in Paseo's old command forms default and append get the guard before Paseo's default, as Paseo runs it", () => {
  const p = place({
    version: 1,
    agents: {
      providers: {
        claude: { command: { mode: "append", args: ["--verbose"] } },
        codex: { command: { mode: "default" }, enabled: false },
      },
    },
  });
  const r = run(p);
  assert.equal(r.status, 0, r.stderr);
  const providers = json(p.config).agents.providers;
  assert.deepEqual(providers.claude.command, [GUARD, "claude"]);
  assert.deepEqual(providers.codex.command, [GUARD, "codex"]);
  assert.equal(providers.codex.enabled, false);
});

test("setup config: a command of claude or codex that is no list of words stops it with its sentence, in check too, before anything changes", () => {
  // Only a list, `{ mode: "replace", argv: [...] }`, `{ mode: "default" }`, `{ mode: "append" }` and no command are
  // forms setup reads; any other would be lost without a word (B104's review).
  const others = ["/opt/claude", { mode: "bogus" }, { mode: "replace", argv: "x" }, { mode: "replace" }, null, 5];
  for (const command of [[], [1], { mode: "replace", argv: [] }, ...others]) {
    const p = place({ version: 1, agents: { providers: { claude: { command } } } });
    const before = readFileSync(p.config, "utf8");
    const r = run(p);
    assert.equal(r.status, 78);
    assert.match(
      r.stderr,
      /^Box mode setup: the provider claude names a command setup cannot read; set agents\.providers\.claude\.command in Paseo's config to a list of words; nothing was changed\.$/m,
    );
    assert.equal(readFileSync(p.config, "utf8"), before);
    assert.equal(existsSync(p.state), false);
    const c = spawnSync(process.execPath, [SCRIPT, "check", "--home", p.home], { encoding: "utf8", timeout: 30_000 });
    assert.equal(c.status, 78, c.stderr);
  }
});

test("setup config: on without --guard is refused, nothing changed", () => {
  const p = place({ version: 1 });
  const before = readFileSync(p.config, "utf8");
  const args = ["on", "--home", p.home, "--state", p.state, "--creds", p.creds];
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 78);
  assert.match(r.stderr, /needs --guard/);
  assert.equal(readFileSync(p.config, "utf8"), before);
});

test("setup config: on twice changes nothing more", () => {
  const before = {
    version: 1,
    daemon: { listen: "127.0.0.1:1" },
    agents: { providers: { codex: { command: ["/opt/codex"], paseoTools: { disabledTools: ["speak"] } } } },
  };
  const p = place(before);
  assert.equal(run(p).status, 0);
  const once = readFileSync(p.config, "utf8");
  const r = run(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(p.config, "utf8"), once);
});

test("setup config: the credential files the settings name are copied into PASEO_HOME, 0600, and named there", () => {
  const p = place({ version: 1 }, {});
  const outside = join(p.dir, "outside");
  mkdirSync(outside);
  for (const [name, text] of [
    ["id", "the id"],
    ["secret", "the secret"],
    ["ca.pem", "the ca"],
  ] as const) {
    writeFileSync(join(outside, name), text);
  }
  const values = {
    projectId: "p1",
    clientIdFile: join(outside, "id"),
    clientSecretFile: join(outside, "secret"),
    caFile: join(outside, "ca.pem"),
  };
  writeFileSync(p.settings, JSON.stringify({ version: 1, values }));
  const r = run(p);
  assert.equal(r.status, 0, r.stderr);
  const moved = json(p.settings).values;
  assert.equal(moved.projectId, "p1");
  for (const key of ["clientIdFile", "clientSecretFile", "caFile"] as const) {
    assert.ok(moved[key].startsWith(`${p.creds}/`), moved[key]);
    assert.equal(readFileSync(moved[key], "utf8"), readFileSync(values[key], "utf8"));
    assert.equal(statSync(moved[key]).mode & 0o777, 0o600);
  }
});

test("setup config: without settings, or with empty paths, no credential file is copied", () => {
  const p = place({ version: 1 });
  assert.equal(run(p).status, 0);
  assert.equal(existsSync(p.settings), false);
  const q = place({ version: 1 }, { clientIdFile: "", caFile: "" });
  assert.equal(run(q).status, 0);
  assert.deepEqual(json(q.settings).values, { clientIdFile: "", caFile: "" });
});

test("setup config: a credential file it cannot read stops it with its sentence before anything changes", () => {
  const p = place({ version: 1 }, { clientIdFile: "/nonexistent/id" });
  const before = readFileSync(p.config, "utf8");
  const r = run(p);
  assert.equal(r.status, 78);
  assert.match(r.stderr, /^Box mode setup: cannot read the credential file \/nonexistent\/id; nothing was changed\.$/m);
  assert.equal(readFileSync(p.config, "utf8"), before);
  assert.equal(existsSync(p.state), false);
});

test("setup config: a config.json that is no JSON object stops it with its sentence, nothing changed", () => {
  const p = place([1]);
  const r = run(p);
  assert.equal(r.status, 78);
  assert.match(r.stderr, /^Box mode setup: \S+config\.json is no JSON object; nothing was changed\.$/m);
});

test("setup config: a provider named twice counts once", () => {
  const p = place({ version: 1 });
  assert.equal(run(p, ["--provider", "claude", "--provider", "claude"]).status, 0);
  assert.deepEqual(json(p.config).agents.providers.claude, {
    command: [GUARD, "claude"],
    paseoTools: { disabledTools: TOOLS, enabled: false },
  });
});

test("setup config: a credential file in PASEO_HOME already is named as it is, not copied", () => {
  const p = place({ version: 1 }, {});
  const own = join(p.home, "plugin-data", "agentbox", "credentials", "client-id");
  mkdirSync(dirname(own), { recursive: true });
  writeFileSync(own, "the id");
  writeFileSync(p.settings, JSON.stringify({ version: 1, values: { clientIdFile: own } }));
  assert.equal(run(p).status, 0);
  assert.equal(json(p.settings).values.clientIdFile, own);
  assert.equal(existsSync(p.creds), false);
});

test("setup config: check reads what on reads and changes nothing", () => {
  const p = place({ version: 1 }, { clientIdFile: "/nonexistent/id" });
  const r = spawnSync(process.execPath, [SCRIPT, "check", "--home", p.home], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 78);
  assert.match(r.stderr, /^Box mode setup: cannot read the credential file \/nonexistent\/id; nothing was changed\.$/m);
  const q = place({ version: 1 });
  const ok = spawnSync(process.execPath, [SCRIPT, "check", "--home", q.home], { encoding: "utf8", timeout: 30_000 });
  assert.equal(ok.status, 0, ok.stderr);
});

test("setup config: the config keeps its mode", () => {
  const p = place({ version: 1 });
  chmodSync(p.config, 0o644);
  assert.equal(run(p).status, 0);
  assert.equal(statSync(p.config).mode & 0o777, 0o644);
});
