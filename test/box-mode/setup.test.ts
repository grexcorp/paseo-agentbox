// Box mode's setup (box-mode/setup.sh) on a real host: a Paseo installed as the test's user with npm -g, its daemon run
// by a user unit of the test's user (the old unit), moved into box mode and back with systemd user units and a real
// rootless Podman. Checks what the daemon does through Paseo's own client (@getpaseo/client), as the user would.
//
// Needs the npm registry (it installs Paseo) and a systemd user manager (`systemctl --user`); without either the test
// fails with a sentence saying which, it is never skipped. The folders lie in a fresh folder under the system's temp
// folder, the host user's (755): the boxes' user may pass it and may not rename it, as setup checks. Not part of
// `npm test`: `npm run test:box-mode`, and CI's job `box-mode`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHostClient } from "@getpaseo/client/node";
import { until } from "../harness";
import { AGENT_PROVIDER } from "./boxwrap";
import { daemonPids, nodeFolder, NS_UID_OF_BOX_USER, removeNodeFolder, sh } from "./daemon";

const ROOT = join(import.meta.dirname, "..", "..");
const SETUP = join(ROOT, "box-mode", "setup.sh");
const REGISTRY = "https://registry.npmjs.org/";
const npm = join(dirname(process.execPath), "npm");
const VERSION = (
  JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { devDependencies: Record<string, string> }
).devDependencies["@getpaseo/cli"]!;
const OLD_UNIT = `pn06-old-${process.pid}.service`;
const unitDir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user");
/** How long a daemon may take to answer after its unit started, a fresh CI machine included. */
const ANSWER_MS = 90_000;
const BOX = `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`;
/** The two tools of Paseo's MCP server setup turns off for agents. */
const OFF_TOOLS = ["start_workspace_script", "create_workspace"];

let base = "";
let user = "";
let paseoHome = "";
let projects = "";
let project = "";
let boxHomes = "";
let paseo = "";
let starter = "";
let credential = "";
let results = "";
let agentFile = "";
const port = 20_000 + Math.floor(Math.random() * 20_000);

const systemctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });

function setupEnv(): NodeJS.ProcessEnv {
  return {
    HOME: user,
    XDG_CONFIG_HOME: dirname(dirname(unitDir)),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    // node from a copy outside /opt, which setup refuses on GitHub's runners (others may write it).
    PATH: `${join(user, ".local", "bin")}:${join(base, "prefix", "bin")}:${nodeFolder()}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
  };
}

function setup(args: string[]) {
  const r = spawnSync(SETUP, args, { encoding: "utf8", env: setupEnv(), timeout: 180_000 });
  return { status: r.status, out: r.stdout + r.stderr };
}

function onArgs(root = projects): string[] {
  return [
    "on",
    "--home",
    paseoHome,
    "--root",
    root,
    "--root",
    boxHomes,
    "--box-homes",
    boxHomes,
    "--paseo",
    paseo,
    "--old-unit",
    OLD_UNIT,
    "--box-starter",
    starter,
    "--provider",
    AGENT_PROVIDER,
  ];
}

/** Paseo's client, once the daemon on `port` answers. */
async function answering() {
  let client: ReturnType<typeof createHostClient> | undefined;
  await until(
    async () => {
      const attempt = createHostClient(`127.0.0.1:${port}`, {
        clientId: "cid_pn06setup",
        clientType: "cli",
        reconnect: { enabled: false },
      });
      try {
        await attempt.connect();
        client = attempt;
        return true;
      } catch {
        await attempt.close().catch(() => {});
        return false;
      }
    },
    "the daemon answers",
    { timeoutMs: ANSWER_MS, everyMs: 500 },
  );
  assert.ok(client);
  return client;
}

/** The owner of `path` as the user namespace shows it (0 is the host user). */
const nsOwner = (path: string) => sh("podman", ["unshare", "stat", "-c", "%u:%g", path]).trim();

before(() => {
  const manager = systemctl("show-environment");
  assert.equal(
    manager.status,
    0,
    `This test needs a systemd user manager (systemctl --user) to run box mode's units; it found none: ${manager.stderr}`,
  );
  base = mkdtempSync(join(tmpdir(), "pn06-setup-"));
  chmodSync(base, 0o755);
  user = join(base, "user");
  mkdirSync(user, { mode: 0o755 });
  // The folders setup makes its own below, passable for the boxes' user (podman makes ~/.local/share 700 otherwise).
  for (const folder of [".local", ".local/share", ".local/lib"]) {
    mkdirSync(join(user, folder), { mode: 0o755 });
    chmodSync(join(user, folder), 0o755);
  }
  const prefix = join(base, "prefix");
  const installed = spawnSync(
    npm,
    [
      "install",
      "-g",
      "--prefix",
      prefix,
      "--no-audit",
      "--no-fund",
      `--registry=${REGISTRY}`,
      `@getpaseo/cli@${VERSION}`,
    ],
    { encoding: "utf8", timeout: 300_000 },
  );
  assert.equal(
    installed.status,
    0,
    `This test needs the npm registry (${REGISTRY}) to install Paseo; the install failed: ${installed.stderr}`,
  );
  sh("chmod", ["-R", "go-w", prefix]);
  paseo = join(prefix, "bin", "paseo");

  // The data roots, the boxes' already, in a folder of the host user's.
  const data = join(base, "data");
  projects = join(data, "projects");
  project = join(projects, "p1");
  boxHomes = join(data, "box-homes");
  mkdirSync(project, { recursive: true });
  mkdirSync(boxHomes);
  chmodSync(data, 0o755);
  writeFileSync(join(project, "secret.txt"), "secret\n", { mode: 0o600 });
  sh("podman", ["unshare", "chown", "-R", BOX, projects, boxHomes]);

  // The stand-in agent in a folder of the host user's, and a folder for its results the boxes' user may write.
  agentFile = join(user, "fake-acp-agent.mjs");
  writeFileSync(agentFile, readFileSync(join(import.meta.dirname, "fake-acp-agent.mjs")), { mode: 0o644 });
  results = join(base, "results");
  mkdirSync(results);
  sh("podman", ["unshare", "chown", BOX, results]);

  // PASEO_HOME of the old daemon, with the plugin's settings naming a credential file outside it.
  paseoHome = join(user, ".paseo");
  mkdirSync(join(paseoHome, "plugin-settings", "agent-vault"), { recursive: true });
  writeFileSync(
    join(paseoHome, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } },
      features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
      // The stand-in agent (fake-acp-agent.mjs), a provider setup changes like any other.
      agents: {
        providers: {
          [AGENT_PROVIDER]: { extends: "acp", label: "Fake ACP (test)", command: [process.execPath, agentFile] },
        },
      },
    }),
  );
  writeFileSync(join(paseoHome, "kept.txt"), "the old daemon's data\n");
  mkdirSync(join(user, "secrets"), { mode: 0o700 });
  credential = join(user, "secrets", "client-id");
  writeFileSync(credential, "the client id\n", { mode: 0o600 });
  writeFileSync(
    join(paseoHome, "plugin-settings", "agent-vault", "agent-vault.json"),
    JSON.stringify({ version: 1, values: { clientIdFile: credential } }),
  );
  // The way into the box stands in for a hardened starter: it runs what follows `--wrap --` (here: in the daemon).
  starter = join(user, "box-enter");
  writeFileSync(starter, '#!/bin/sh\n[ "$1" = --wrap ] && [ "$2" = -- ] || exit 64\nshift 2\nexec "$@"\n', {
    mode: 0o755,
  });

  // The old unit: the daemon as the host user.
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(
    join(unitDir, OLD_UNIT),
    [
      "[Service]",
      `Environment=PATH=${dirname(process.execPath)}:/usr/bin:/bin`,
      `ExecStart=${paseo} daemon run --home ${paseoHome}`,
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n"),
  );
  assert.equal(systemctl("daemon-reload").status, 0);
  const started = systemctl("enable", "--now", OLD_UNIT);
  assert.equal(started.status, 0, started.stderr);
});

after(() => {
  if (existsSync(join(user, ".local", "lib", "paseo-box", "state"))) setup(["off"]);
  systemctl("disable", "--now", OLD_UNIT);
  rmSync(join(unitDir, OLD_UNIT), { force: true });
  systemctl("daemon-reload");
  spawnSync("podman", ["unshare", "rm", "-rf", base]);
  removeNodeFolder();
});

test("box mode setup: a data root below a folder the boxes' user may write is refused, nothing changed", () => {
  const owned = join(base, "box-owned");
  mkdirSync(join(owned, "projects"), { recursive: true });
  sh("podman", ["unshare", "chown", "-R", BOX, owned]);
  const config = readFileSync(join(paseoHome, "config.json"), "utf8");
  const r = setup(onArgs(join(owned, "projects")));
  assert.equal(r.status, 78, r.out);
  assert.ok(
    r.out.includes(
      `Box mode setup: the boxes' user can write the folder ${owned} above a data root, so a box could swap the data root for a link; nothing was changed.`,
    ),
    r.out,
  );
  assert.equal(readFileSync(join(paseoHome, "config.json"), "utf8"), config);
  assert.equal(systemctl("is-active", OLD_UNIT).stdout.trim(), "active");
});

test("box mode setup: on moves the daemon into box mode, off brings the old daemon back with its data", async () => {
  const old = await answering();
  await old.close();

  const on = setup(onArgs());
  assert.equal(on.status, 0, on.out);
  assert.equal(systemctl("is-active", OLD_UNIT).stdout.trim(), "inactive");
  assert.equal(nsOwner(paseoHome), BOX);
  const inBoxMode = await answering();
  try {
    // The daemon runs as the boxes' user and reads a 0600 file the box wrote.
    const [pid] = daemonPids(paseoHome);
    assert.ok(pid !== undefined, "no daemon process");
    assert.equal(nsOwner(`/proc/${pid}`), BOX);
    const opened = await inBoxMode.openProject(project);
    assert.ok(opened.workspace, JSON.stringify(opened));
    const file = await inBoxMode.readFile(project, "secret.txt");
    assert.equal(Buffer.from(file.bytes).toString(), "secret\n");
    // An agent starts through the way into the box, and Paseo's MCP server lists neither of the two tools to it.
    const out = join(results, "tools.json");
    const agent = (await inBoxMode.createAgent({
      provider: AGENT_PROVIDER as never,
      cwd: project,
      workspaceId: opened.workspace.id,
      initialPrompt: JSON.stringify({ out, steps: [{ list: true }] }),
    })) as { id?: string; agentId?: string };
    const agentId = agent.id ?? agent.agentId;
    assert.ok(agentId, JSON.stringify(agent).slice(0, 300));
    await inBoxMode.waitForFinish(agentId, 120_000);
    const ran = JSON.parse(sh("podman", ["unshare", "cat", out])) as {
      uid: number;
      results: { result?: { tools?: { name: string }[] } }[];
    };
    const names = (ran.results[0]?.result?.tools ?? []).map((tool) => tool.name);
    assert.ok(names.length > 0, JSON.stringify(ran).slice(0, 600));
    for (const name of OFF_TOOLS) assert.equal(names.includes(name), false, `${name} in ${names.join(", ")}`);
  } finally {
    await inBoxMode.close();
  }
  // The credential file is a copy in PASEO_HOME the boxes' user reads; the settings name it.
  const settings = join(paseoHome, "plugin-settings", "agent-vault", "agent-vault.json");
  const copy = (JSON.parse(sh("podman", ["unshare", "cat", settings])) as { values: { clientIdFile: string } }).values
    .clientIdFile;
  assert.ok(copy.startsWith(`${paseoHome}/`), copy);
  const read = sh("podman", [
    "unshare",
    "setpriv",
    "--reuid",
    NS_UID_OF_BOX_USER,
    "--regid",
    NS_UID_OF_BOX_USER,
    "--clear-groups",
    "cat",
    copy,
  ]);
  assert.equal(read, "the client id\n");
  // The CLI wrapper is linked as paseo in front of Paseo's own.
  assert.ok(statSync(join(user, ".local", "bin", "paseo")).isFile());

  const again = setup(onArgs());
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /Box mode is set up already/);

  const off = setup(["off"]);
  assert.equal(off.status, 0, off.out);
  assert.equal(systemctl("is-active", "paseo-box-daemon.service").stdout.trim(), "inactive");
  assert.equal(statSync(paseoHome).uid, process.getuid?.());
  assert.equal(readFileSync(join(paseoHome, "kept.txt"), "utf8"), "the old daemon's data\n");
  assert.equal(
    (JSON.parse(readFileSync(settings, "utf8")) as { values: { clientIdFile: string } }).values.clientIdFile,
    credential,
  );
  assert.equal(existsSync(join(user, ".local", "bin", "paseo")), false);
  const back = await answering();
  try {
    const [pid] = daemonPids(paseoHome);
    assert.ok(pid !== undefined, "no daemon process");
    assert.equal(statSync(`/proc/${pid}`).uid, process.getuid?.());
  } finally {
    await back.close();
  }
});
