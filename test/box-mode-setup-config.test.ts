// box-mode/setup-config.mjs, the part of box mode's setup (box-mode/setup.sh) that changes Paseo's config and the
// plugin's settings: the providers' command becomes the way into the box, agents lose two of Paseo's tools, and the
// credential files the settings name are copied into PASEO_HOME, and all of it is put back on the way back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "setup-config.mjs");
const ENTRY = "/usr/local/bin/box-enter";
const TOOLS = ["start_workspace_script", "create_workspace"];

interface Place {
  dir: string;
  home: string;
  state: string;
  keep: string;
  creds: string;
  config: string;
  settings: string;
}

function place(config: unknown, values?: Record<string, unknown>): Place {
  const dir = mkdtempSync(join(tmpdir(), "pn06-config-"));
  const home = join(dir, "home");
  mkdirSync(join(home, "plugin-settings", "agent-vault"), { recursive: true });
  const configPath = join(home, "config.json");
  writeFileSync(configPath, JSON.stringify(config));
  const settings = join(home, "plugin-settings", "agent-vault", "agent-vault.json");
  if (values) writeFileSync(settings, JSON.stringify({ version: 1, values }));
  return {
    dir,
    home,
    state: join(dir, "state.json"),
    keep: join(dir, "kept"),
    creds: join(home, "box-mode-credentials"),
    config: configPath,
    settings,
  };
}

function run(p: Place, how: "on" | "off", more: string[] = []) {
  const args =
    how === "on"
      ? [
          "on",
          "--home",
          p.home,
          "--state",
          p.state,
          "--keep",
          p.keep,
          "--box-entry",
          ENTRY,
          "--creds",
          p.creds,
          ...more,
        ]
      : ["off", "--home", p.home, "--state", p.state, "--keep", p.keep, ...more];
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 30_000 });
}

const json = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;

test("setup config: on makes each provider's command the way into the box and turns off the two tools", () => {
  const p = place({
    version: 1,
    agents: { providers: { codex: { command: ["/opt/codex"], paseoTools: { disabledTools: ["speak"] } } } },
  });
  const r = run(p, "on");
  assert.equal(r.status, 0, r.stderr);
  const providers = json(p.config).agents.providers;
  assert.deepEqual(providers.claude.command, [ENTRY, "--wrap", "--", "claude"]);
  assert.deepEqual(providers.claude.paseoTools.disabledTools, TOOLS);
  assert.deepEqual(providers.codex.command, [ENTRY, "--wrap", "--", "/opt/codex"]);
  assert.deepEqual(providers.codex.paseoTools.disabledTools, ["speak", ...TOOLS]);
  assert.equal(json(p.config).version, 1);
});

test("setup config: on turns Paseo's agent tools off for each provider behind the wrap, and off turns them on again", () => {
  const before = {
    version: 1,
    agents: {
      providers: { codex: { command: ["/opt/codex"], paseoTools: { enabled: true, disabledTools: ["speak"] } } },
    },
  };
  const p = place(before);
  const r = run(p, "on");
  assert.equal(r.status, 0, r.stderr);
  const providers = json(p.config).agents.providers;
  assert.equal(providers.claude.paseoTools.enabled, false);
  assert.equal(providers.codex.paseoTools.enabled, false);
  assert.equal(run(p, "off").status, 0);
  assert.deepEqual(json(p.config), before);
});

test("setup config: --provider names the providers instead of claude and codex", () => {
  const p = place({ version: 1 });
  assert.equal(run(p, "on", ["--provider", "opencode"]).status, 0);
  assert.deepEqual(Object.keys(json(p.config).agents.providers), ["opencode"]);
});

test("setup config: on twice changes nothing more, and off puts every value back as it was", () => {
  const before = {
    version: 1,
    daemon: { listen: "127.0.0.1:1" },
    agents: { providers: { codex: { command: ["/opt/codex"], paseoTools: { disabledTools: ["speak"] } } } },
  };
  const p = place(before);
  assert.equal(run(p, "on").status, 0);
  const once = readFileSync(p.config, "utf8");
  const r = run(p, "on");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(p.config, "utf8"), once);
  assert.equal(run(p, "off").status, 0);
  assert.deepEqual(json(p.config), before);
  assert.equal(existsSync(p.state), false);
  assert.equal(run(p, "off").status, 0, "off twice");
  assert.deepEqual(json(p.config), before);
});

test("setup config: off puts the config back whole as on kept it, also a value changed in box mode", () => {
  const p = place({ version: 1 });
  const before = readFileSync(p.config, "utf8");
  assert.equal(run(p, "on").status, 0);
  const changed = json(p.config);
  changed.agents.providers.claude.command = ["/elsewhere"];
  writeFileSync(p.config, JSON.stringify(changed));
  assert.equal(run(p, "off").status, 0);
  assert.equal(readFileSync(p.config, "utf8"), before);
  assert.equal(existsSync(p.keep), false);
});

test("setup config: off --handed moves what the boxes' user left aside, also a folder it closed, and prints where", () => {
  const p = place({ version: 1 });
  const plugins = join(p.home, "plugins");
  mkdirSync(join(plugins, "agent-vault"), { recursive: true });
  assert.equal(run(p, "on").status, 0);
  writeFileSync(join(p.home, "plugin-settings", "agent-vault", "agent-vault.json"), "{}");
  chmodSync(plugins, 0o000);
  const r = run(p, "off", ["--handed"]);
  assert.equal(r.status, 0, r.stderr);
  const aside = r.stdout.trim();
  assert.ok(aside.startsWith(`${p.home}/box-mode-left-`), aside);
  assert.equal(existsSync(plugins), false);
  assert.ok(existsSync(join(aside, "plugins", "agent-vault")));
  assert.ok(existsSync(join(aside, "plugin-settings", "agent-vault", "agent-vault.json")));
  assert.equal(existsSync(p.settings), false);
  assert.deepEqual(json(p.config), { version: 1 });
});

test("setup config: the credential files the settings name are copied into PASEO_HOME, 0600, and named there; off names the old ones again", () => {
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
  const r = run(p, "on");
  assert.equal(r.status, 0, r.stderr);
  const moved = json(p.settings).values;
  assert.equal(moved.projectId, "p1");
  for (const key of ["clientIdFile", "clientSecretFile", "caFile"] as const) {
    assert.ok(moved[key].startsWith(`${p.creds}/`), moved[key]);
    assert.equal(readFileSync(moved[key], "utf8"), readFileSync(values[key], "utf8"));
    assert.equal(statSync(moved[key]).mode & 0o777, 0o600);
  }
  assert.equal(run(p, "off").status, 0);
  assert.deepEqual(json(p.settings), { version: 1, values });
  assert.equal(existsSync(p.creds), false);
});

test("setup config: without settings, or with empty paths, no credential file is copied", () => {
  const p = place({ version: 1 });
  assert.equal(run(p, "on").status, 0);
  assert.equal(existsSync(p.settings), false);
  const q = place({ version: 1 }, { clientIdFile: "", caFile: "" });
  assert.equal(run(q, "on").status, 0);
  assert.deepEqual(json(q.settings).values, { clientIdFile: "", caFile: "" });
});

test("setup config: a credential file it cannot read stops it with its sentence before anything changes", () => {
  const p = place({ version: 1 }, { clientIdFile: "/nonexistent/id" });
  const before = readFileSync(p.config, "utf8");
  const r = run(p, "on");
  assert.equal(r.status, 78);
  assert.match(r.stderr, /^Box mode setup: cannot read the credential file \/nonexistent\/id; nothing was changed\.$/m);
  assert.equal(readFileSync(p.config, "utf8"), before);
  assert.equal(existsSync(p.state), false);
});

test("setup config: a config.json that is no JSON object stops it with its sentence, nothing changed", () => {
  const p = place([1]);
  const r = run(p, "on");
  assert.equal(r.status, 78);
  assert.match(r.stderr, /^Box mode setup: \S+config\.json is no JSON object; nothing was changed\.$/m);
});

test("setup config: a provider named twice is put back once, as it was", () => {
  const p = place({ version: 1 });
  const before = readFileSync(p.config, "utf8");
  assert.equal(run(p, "on", ["--provider", "claude", "--provider", "claude"]).status, 0);
  assert.equal(run(p, "off").status, 0);
  assert.deepEqual(json(p.config), JSON.parse(before));
});

test("setup config: a credential file in PASEO_HOME already is named as it is, not copied", () => {
  const p = place({ version: 1 }, {});
  const own = join(p.home, "plugin-data", "agent-vault", "credentials", "client-id");
  mkdirSync(dirname(own), { recursive: true });
  writeFileSync(own, "the id");
  writeFileSync(p.settings, JSON.stringify({ version: 1, values: { clientIdFile: own } }));
  assert.equal(run(p, "on").status, 0);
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
  assert.equal(run(p, "on").status, 0);
  assert.equal(statSync(p.config).mode & 0o777, 0o644);
});
