// A host as box mode's setup (box-mode/setup.sh) finds it, for the tests that move one into box mode and back
// (test/box-mode/setup.test.ts, and CI's move of the box mode tests: test/box-mode/moved-on.ts and moved-off.ts): a
// Paseo installed as the test's user with npm -g, its daemon run by a user unit of the test's user (the old unit), the
// data roots the boxes' already, and a PASEO_HOME whose plugin settings name a credential file outside it.
//
// Needs the npm registry (it installs Paseo) and a systemd user manager (`systemctl --user`); without either it fails
// with a sentence saying which. The folders lie in a fresh folder under the system's temp folder, the host user's
// (755): the boxes' user may pass it and may not rename it, as setup checks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHostClient } from "@getpaseo/client/node";
import { defaultDataDir } from "../../server/data-dir";
import { NEUTRAL_START_FILE } from "../../server/own-starter";
import { until } from "../harness";
import { installsFolder } from "../install-dir";
import { AGENT_PROVIDER } from "./boxwrap";
import { nodeFolder, NS_UID_OF_BOX_USER, sh } from "./daemon";
import { tempDir } from "../temp-dir";

const ROOT = join(import.meta.dirname, "..", "..");
/** The plugin's own setup.sh, which `on` runs from; `off` may run from the copy in LIB (`libSetup`). */
export const SETUP = join(ROOT, "box-mode", "setup.sh");
const REGISTRY = "https://registry.npmjs.org/";
const npm = join(dirname(process.execPath), "npm");
const VERSION = (
  JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { devDependencies: Record<string, string> }
).devDependencies["@getpaseo/cli"]!;
/** The folder of the test user's own units. */
export const unitDir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user");
/** How long a daemon may take to answer after its unit started, a fresh CI machine included. */
const ANSWER_MS = 90_000;
export const BOX = `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`;

export interface Host {
  base: string;
  /** The host user's HOME for setup: LIB, the CLI link and the sockets lie below it. */
  user: string;
  paseoHome: string;
  projects: string;
  project: string;
  boxHomes: string;
  /** `<prefix>/bin/paseo` of the npm -g install. */
  paseo: string;
  /** The credential file the plugin's settings name, outside PASEO_HOME. */
  credential: string;
  /** A folder the boxes' user may write, for what a stand-in agent records. */
  results: string;
  /** The port the daemon listens on, old and in box mode. */
  port: number;
  oldUnit: string;
  /** The old unit's TMPDIR, where its daemon's terminal worker makes the folder for its socket. */
  workerTmp: string;
}

/**
 * A test plugin in a folder of the host user's that stands in for the plugin's own starter at an agent's start: its
 * `agent.open.before` wraps the start in a program that takes box mode's guard (box-mode/no-host-start, which setup
 * puts before each provider's command) off the command and runs the rest, here on the host, as no box is set up.
 * Without the hook the guard would send the start to the neutral start file (invariant BM12, `neutralStandIn`). For a failure's message (CI's job log cannot
 * be read) the hook notes each call in `<results>/unguard-hook.log` and the program each start in
 * `<results>/unguard-run.log`, where the boxes' user may write (`unguardLogs`).
 */
function unguardPlugin(user: string, results: string): string {
  const dir = join(user, "unguard-plugin");
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  const run = join(dir, "unguard");
  const runLog = JSON.stringify(join(results, "unguard-run.log"));
  writeFileSync(
    run,
    `#!/bin/sh\n{ echo "$(id -u) $*" >> ${runLog}; } 2>/dev/null\ncase "$1" in */no-host-start) shift ;; esac\nexec "$@"\n`,
    { mode: 0o755 },
  );
  chmodSync(run, 0o755);
  writeFileSync(
    join(dir, "paseo-plugin.json"),
    JSON.stringify({ id: "unguard", name: "Unguard (test)", requirements: { paseo: ">=0.19.0" } }),
  );
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "unguard", version: "0.0.1", type: "module" }));
  writeFileSync(
    join(dir, "index.server.ts"),
    `import { appendFileSync } from "node:fs";

// systemd signals every process of the old unit at a stop. The plugin is required, so its end before the daemon stops
// it counts as a failure and ends the daemon with 1 (B147): it leaves the signal to the daemon, which ends it.
process.on("SIGTERM", () => {});

export default function contribute(server: any) {
  server.addHook("agent.open.before", async ({ request }: any) => {
    try {
      appendFileSync(${JSON.stringify(join(results, "unguard-hook.log"))}, JSON.stringify({ uid: process.getuid?.(), keys: Object.keys(request), wrap: request.wrap ?? null }) + "\\n");
    } catch {
      // The old daemon, as the host user, may not write the boxes' user's folder.
    }
    return { ...request, wrap: [${JSON.stringify(run)}] };
  });
  return () => {};
}
`,
  );
  for (const file of ["paseo-plugin.json", "package.json", "index.server.ts"]) chmodSync(join(dir, file), 0o644);
  return dir;
}

/**
 * A stand-in for the plugin's neutral start file (`NEUTRAL_START_FILE`; the agentbox plugin does not run here) in
 * box mode's PASEO_HOME, over the one `setup.sh on` wrote, which starts nothing here as no neutral box is set up: box
 * mode's guard runs it for each start without a hook (Paseo's probe of the provider), and it runs the command on the
 * host, noting each start in `<results>/neutral-run.log`. Written after `on`, as root of the user namespace, then the
 * boxes' user's (mode 0600), as the rest of the plugin's data folder.
 */
export function neutralStandIn(host: Host): void {
  const file = join(defaultDataDir({ PASEO_HOME: host.paseoHome }), NEUTRAL_START_FILE);
  const runLog = JSON.stringify(join(host.results, "neutral-run.log"));
  const written = spawnSync(
    "podman",
    ["unshare", "sh", "-c", 'cat > "$1" && chown "$2" "$1" && chmod 600 "$1"', "sh", file, BOX],
    { input: `{ echo "$(id -u) $*" >> ${runLog}; } 2>/dev/null\nexec "$@"\n`, encoding: "utf8" },
  );
  assert.equal(written.status, 0, written.stderr);
}

/** What `podman unshare cat` reads of `name` in `host.results`, or "none". */
export function resultLog(host: Host, name: string): string {
  return (
    spawnSync("podman", ["unshare", "cat", join(host.results, name)], { encoding: "utf8" }).stdout.trim() || "none"
  );
}

/** What the test plugin of `unguardPlugin` and the stand-in of `neutralStandIn` noted so far, in one line. */
export function unguardLogs(host: Host): string {
  const read = (name: string) => resultLog(host, name);
  return `hook calls: ${read("unguard-hook.log")} || wrapped starts: ${read("unguard-run.log")} || neutral starts: ${read("neutral-run.log")}`.replace(
    /\n/g,
    " | ",
  );
}

export const systemctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });

/** The environment setup.sh runs in on `host`. */
export function setupEnv(host: Host): NodeJS.ProcessEnv {
  return {
    HOME: host.user,
    XDG_CONFIG_HOME: dirname(dirname(unitDir)),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    // node from a copy outside /opt, which setup refuses on GitHub's runners (others may write it).
    PATH: `${cliFolder(host)}:${dirname(host.paseo)}:${nodeFolder()}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
  };
}

/** The folder setup.sh installs box mode into on `host`. */
const lib = (host: Host) => join(host.user, ".local", "lib", "paseo-box");
/** The folder of the CLI wrapper's link while box mode is on. */
export const cliFolder = (host: Host) => join(lib(host), "cli");
/** The copy of setup.sh `on` makes in LIB, which `off` runs from. */
export const libSetup = (host: Host) => join(lib(host), "box-mode", "setup.sh");
/** The folder setup.sh keeps its state in on `host` while box mode is on. */
export const stateDir = (host: Host) => join(lib(host), "state");

/** Runs setup.sh (`script`, the plugin's by default) with `args` on `host`: its exit status and all it printed. */
export function runSetup(host: Host, args: string[], script = SETUP) {
  const r = spawnSync(script, args, { encoding: "utf8", env: setupEnv(host), timeout: 180_000 });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** The arguments of `setup.sh on` for `host`, with `root` as the projects' data root. */
export function onArgs(host: Host, root = host.projects): string[] {
  return [
    "on",
    "--home",
    host.paseoHome,
    "--root",
    root,
    "--root",
    host.boxHomes,
    "--box-homes",
    host.boxHomes,
    "--paseo",
    host.paseo,
    "--old-unit",
    host.oldUnit,
    // Box mode runs only Claude and Codex: the stand-in agent is codex, and claude is turned off.
    "--provider",
    AGENT_PROVIDER,
  ];
}

/** Paseo's client, once the daemon on `host`'s port answers. */
export async function answering(host: Host) {
  let client: ReturnType<typeof createHostClient> | undefined;
  await until(
    async () => {
      const attempt = createHostClient(`127.0.0.1:${host.port}`, {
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
export const nsOwner = (path: string) => sh("podman", ["unshare", "stat", "-c", "%u:%g", path]).trim();

/** Makes the host `name` names and starts its old unit. */
export function prepareHost(name: string): Host {
  const manager = systemctl("show-environment");
  assert.equal(
    manager.status,
    0,
    `This test needs a systemd user manager (systemctl --user) to run box mode's units; it found none: ${manager.stderr}`,
  );
  const base = tempDir(`${name}-`, installsFolder());
  chmodSync(base, 0o755);
  const user = join(base, "user");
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
  const paseo = join(prefix, "bin", "paseo");

  // The data roots, the boxes' already, in a folder of the host user's.
  const data = join(base, "data");
  const projects = join(data, "projects");
  const project = join(projects, "p1");
  const boxHomes = join(data, "box-homes");
  mkdirSync(project, { recursive: true });
  mkdirSync(boxHomes);
  chmodSync(data, 0o755);
  writeFileSync(join(project, "secret.txt"), "secret\n", { mode: 0o600 });
  sh("podman", ["unshare", "chown", "-R", BOX, projects, boxHomes]);

  // The stand-in agent in a folder of the host user's, and a folder for its results the boxes' user may write.
  const agentFile = join(user, "fake-codex.mjs");
  writeFileSync(agentFile, readFileSync(join(import.meta.dirname, "fake-codex.mjs")), { mode: 0o644 });
  const results = join(base, "results");
  mkdirSync(results);
  sh("podman", ["unshare", "chown", BOX, results]);
  const unguard = unguardPlugin(user, results);

  // PASEO_HOME of the old daemon, with the plugin's settings naming a credential file outside it.
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const paseoHome = join(user, ".paseo");
  mkdirSync(join(paseoHome, "plugin-settings", "agentbox"), { recursive: true });
  writeFileSync(
    join(paseoHome, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } },
      features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
      // Outside PASEO_HOME, in a data root, as setup requires.
      worktrees: { root: join(projects, "worktrees") },
      pluginsEnabled: true,
      // Required, so an agent's start waits for it after the daemon's start rather than skip it.
      plugins: { unguard: { source: "directory", path: unguard, required: true } },
      // The stand-in agent (fake-codex.mjs) as codex, whose command setup puts the guard before.
      agents: { providers: { [AGENT_PROVIDER]: { command: [process.execPath, agentFile] } } },
    }),
  );
  writeFileSync(join(paseoHome, "kept.txt"), "the old daemon's data\n");
  mkdirSync(join(user, "secrets"), { mode: 0o700 });
  const credential = join(user, "secrets", "client-id");
  writeFileSync(credential, "the client id\n", { mode: 0o600 });
  writeFileSync(
    join(paseoHome, "plugin-settings", "agentbox", "vault.json"),
    JSON.stringify({ version: 1, values: { clientIdFile: credential } }),
  );

  // The old unit: the daemon as the host user. Paseo starts its terminal worker with the daemon, as on a real host:
  // PASEO_HOME here is too long for the worker's socket, so the worker makes its folder in TMPDIR, a fresh folder short
  // enough, never in a `/tmp/paseo-<uid>` that another run or test may hold.
  const oldUnit = `${name}-old-${process.pid}.service`;
  const workerTmp = tempDir("t");
  assert.ok(
    Buffer.byteLength(join(workerTmp, `paseo-${process.getuid?.()}`)) + TERMINAL_SOCKET_FILE_BYTES <= 107,
    `TMPDIR ${workerTmp} of the old unit leaves Paseo's terminal worker no room for its socket: set TMPDIR to a shorter folder`,
  );
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(
    join(unitDir, oldUnit),
    [
      "[Service]",
      `Environment=PATH=${dirname(process.execPath)}:/usr/bin:/bin`,
      `Environment=TMPDIR=${workerTmp}`,
      `ExecStart=${paseo} daemon run --home ${paseoHome}`,
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n"),
  );
  assert.equal(systemctl("daemon-reload").status, 0);
  const started = systemctl("enable", "--now", oldUnit);
  assert.equal(started.status, 0, started.stderr);
  return {
    base,
    user,
    paseoHome,
    projects,
    project,
    boxHomes,
    paseo,
    credential,
    results,
    port,
    oldUnit,
    workerTmp,
  };
}

/** Takes `host` back (off, if box mode is still on) and removes it with its old unit. */
export function removeHost(host: Host): void {
  if (existsSync(stateDir(host))) runSetup(host, ["off"], libSetup(host));
  systemctl("disable", "--now", host.oldUnit);
  rmSync(join(unitDir, host.oldUnit), { force: true });
  systemctl("daemon-reload");
  spawnSync("podman", ["unshare", "rm", "-rf", host.base]);
  rmSync(host.workerTmp, { recursive: true, force: true });
}

/**
 * Whether `paseo daemon run`, the old unit's main process, has seen its daemon ready, as it says in the journal
 * (`Listening on <address> (PID <supervisor>)`, by the supervisor `paseo.pid` names now, so no line of an earlier
 * start counts). Until then a stop ends the unit as failed, however well the daemon itself ends: the CLI asks every
 * 100 ms whether the supervisor has written the daemon's address into `paseo.pid`, a signal breaks that wait off, and
 * it exits with 1 ("The operation was aborted"). The daemon answers clients and runs its plugins before that. A real
 * old unit stopped so early ends the same way, which harms nothing: systemd starts it again all the same.
 */
export function oldUnitReady(host: Host): boolean {
  const pid = supervisorPid(host);
  if (pid === undefined) return false;
  const journal = spawnSync(
    "journalctl",
    ["--user", `--unit=${host.oldUnit}`, "--no-pager", "--output=cat", "--grep=^Listening on "],
    { encoding: "utf8" },
  );
  return journal.stdout.split("\n").includes(`Listening on 127.0.0.1:${host.port} (PID ${pid})`);
}

/** The supervisor of the old daemon, as its lock file names it; undefined while there is none. */
export function supervisorPid(host: Host): number | undefined {
  try {
    return (JSON.parse(readFileSync(join(host.paseoHome, "paseo.pid"), "utf8")) as { pid: number }).pid;
  } catch {
    return undefined;
  }
}

/** Waits until the old unit can be stopped and ends as inactive (`oldUnitReady`). */
export const untilOldUnitReady = (host: Host): Promise<void> =>
  until(() => oldUnitReady(host), "the old unit's paseo daemon run has seen its daemon ready", {
    timeoutMs: ANSWER_MS,
    everyMs: 100,
  });

/** `/<terminal worker socket's file>` in its folder: `tw-<16 hex>-<pid, up to 7 digits>-<uuid>.sock`. */
const TERMINAL_SOCKET_FILE_BYTES = "/tw-".length + 16 + 1 + 7 + 1 + 36 + ".sock".length;

/** The pids of the processes in the old unit's cgroup whose command line `matches`. */
function oldUnitPids(host: Host, matches: (argv: string[]) => boolean): string[] {
  const group = systemctl("show", host.oldUnit, "--property=ControlGroup", "--value").stdout.trim();
  const procs =
    group === "" ? "" : sh("find", [`/sys/fs/cgroup${group}`, "-name", "cgroup.procs", "-exec", "cat", "{}", "+"]);
  return procs.split("\n").filter((pid) => {
    try {
      return pid !== "" && matches(readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0"));
    } catch {
      return false;
    }
  });
}

/** The pids of the plugin processes of the old daemon: the test host's one plugin, `unguardPlugin`'s. */
export const oldUnitPlugins = (host: Host): string[] =>
  oldUnitPids(host, (argv) => argv.some((arg) => arg.endsWith("/plugins/plugin-process.js")));

/**
 * The pids of the terminal workers that run in the old unit's cgroup from PASEO_HOME's copy, as Paseo starts them
 * (`<copy>/terminal-worker.mjs --paseo-terminal-worker <record id>`), once at least one runs.
 */
export async function oldUnitWorkers(host: Host): Promise<string[]> {
  let workers: string[] = [];
  await until(
    () => {
      workers = oldUnitPids(host, (argv) => {
        const marker = argv.indexOf("--paseo-terminal-worker");
        return marker > 0 && argv[marker - 1]!.startsWith(join(host.paseoHome, "terminal-worker") + "/");
      });
      return workers.length > 0;
    },
    "Paseo's terminal worker runs in the old unit",
    { timeoutMs: ANSWER_MS, everyMs: 500 },
  );
  return workers;
}
