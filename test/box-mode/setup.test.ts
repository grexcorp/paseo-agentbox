// Box mode's setup (box-mode/setup.sh) on a real host (test/box-mode/host.ts): a Paseo installed as the test's user
// with npm -g, its daemon run by a user unit of the test's user (the old unit), moved into box mode and back with
// systemd user units and a real rootless Podman. Checks what the daemon does through Paseo's own client
// (@getpaseo/client), as the user would. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { PASEO_PROVIDERS } from "../../box-mode/providers.mjs";
import { BOX_IMAGE } from "../../server/box-image";
import { defaultDataDir } from "../../server/data-dir";
import { NEUTRAL_START_FILE, OWN_STARTER_FILE, OWN_STARTER_SOURCE } from "../../server/own-starter";
import { BOX_LABEL, containerName } from "../../server/podman-boxes";
import { NO_BOX } from "../../shared/box-actions";
import { CREATE_MISSING, CREATING_FILE, PREVIEW_PORTS } from "../../shared/box-record";
import { until } from "../harness";
import { AGENT_PROVIDER } from "./boxwrap";
import { daemonPids, NODE_IMAGE, nodeFolder, NS_UID_OF_BOX_USER, removeNodeFolder, sh } from "./daemon";
import {
  answering as answeringOn,
  BOX,
  type Host,
  libSetup,
  nsOwner,
  oldUnitPlugins,
  oldUnitWorkers,
  onArgs as onArgsOf,
  prepareHost,
  removeHost,
  neutralStandIn,
  resultLog,
  runSetup,
  setupEnv,
  stateDir,
  systemctl,
  unguardLogs,
  unitDir,
} from "./host";

let host: Host;
let base = "";
let user = "";
let paseoHome = "";
let project = "";
let credential = "";
let results = "";
let OLD_UNIT = "";

/**
 * Why an agent's start in box mode failed, in one line (the job's annotation of a failing test shows only its message's
 * first line, and CI's job log cannot be read): the test plugin's notes of its hook and wrapped starts, Paseo's plugin
 * list and the test plugin's log, the providers and plugins of Paseo's config as setup left it, and the box mode
 * daemon's last journal lines.
 */
async function startDiagnosis(client: Awaited<ReturnType<typeof answering>>): Promise<string> {
  const plugins = await client
    .listPlugins()
    .then((list) => JSON.stringify(list).slice(0, 1500))
    .catch((error: unknown) => `no plugin list: ${String(error)}`);
  const logs = await client
    .getPluginLogs("unguard")
    .then((entries) => JSON.stringify(entries.slice(-15)).slice(0, 2000))
    .catch((error: unknown) => `no plugin log: ${String(error)}`);
  const config = spawnSync("podman", ["unshare", "cat", join(paseoHome, "config.json")], { encoding: "utf8" }).stdout;
  let configPart = config.slice(0, 1500);
  try {
    const parsed = JSON.parse(config) as Record<string, unknown>;
    configPart = JSON.stringify({
      pluginsEnabled: parsed.pluginsEnabled,
      plugins: parsed.plugins,
      agents: parsed.agents,
    });
  } catch {
    // The text as it is.
  }
  const journal = spawnSync(
    "journalctl",
    ["--user", "--unit=paseo-box-daemon.service", "--no-pager", "--output=cat", "--lines=40"],
    { encoding: "utf8" },
  );
  const lines = `${journal.stdout}${journal.stderr}`
    .split("\n")
    .filter((line) => /unguard|plugin|codex|error|warn|78/i.test(line))
    .slice(-20)
    .map((line) => line.slice(0, 400))
    .join(" | ");
  return `${unguardLogs(host)} || plugins: ${plugins} || unguard log: ${logs} || config: ${configPart} || journal: ${lines}`;
}

/**
 * How the old unit ended, in one line (B147): its result and main process's exit as systemd saw them, its last journal
 * lines, and of the old daemon's daemon.log, as `on` copied it into its state folder right after the stop (before `on`
 * as it is in PASEO_HOME), its fatal lines, which tell why it ended with 1, and its end.
 */
function oldUnitDiagnosis(): string {
  const show = systemctl("show", OLD_UNIT, "-p", "Result,ExecMainCode,ExecMainStatus").stdout.trim();
  const journal = spawnSync(
    "journalctl",
    ["--user", `--unit=${OLD_UNIT}`, "--no-pager", "--output=cat", "--lines=15"],
    {
      encoding: "utf8",
    },
  );
  const log = [join(stateDir(host), "home"), paseoHome].map((home) => join(home, "daemon.log")).find(existsSync);
  const lines = log === undefined ? ["no daemon.log"] : readFileSync(log, "utf8").split("\n");
  const fatal = lines.filter((l) => /"level":60|fatal/.test(l)).slice(-10);
  const line = (lines: string[]) => lines.map((l) => l.slice(0, 300)).join(" | ");
  return `old unit: ${show.replace(/\n/g, " ")} || journal: ${line(`${journal.stdout}${journal.stderr}`.split("\n"))} || fatal in daemon.log: ${line(fatal)} || daemon.log: ${line(lines.slice(-25))}`;
}

/** Runs `script` with sh as the boxes' user, in the daemon's user namespace: its output. */
const asBox = (script: string, ...args: string[]) =>
  sh("podman", [
    "unshare",
    "setpriv",
    "--reuid",
    NS_UID_OF_BOX_USER,
    "--regid",
    NS_UID_OF_BOX_USER,
    "--clear-groups",
    "sh",
    "-c",
    script,
    "sh",
    ...args,
  ]);

/**
 * The folders of the daemon's PATH (from its process) that the boxes' user could put a program into: one it may write,
 * or one below a folder it may write that is not sticky or whose entry is its own (it could swap the folder).
 */
function boxWritablePath(pid: string): { path: string; writable: string[] } {
  const environ = sh("podman", ["unshare", "cat", `/proc/${pid}/environ`]).split("\0");
  const path = (environ.find((v) => v.startsWith("PATH=")) ?? "PATH=").slice("PATH=".length);
  const writable = asBox(
    `for dir in "$@"; do
  [ -w "$dir" ] && echo "$dir"
  child=$dir
  while [ "$child" != / ]; do
    up=$(dirname -- "$child")
    if [ -w "$up" ] && { [ ! -k "$up" ] || [ -O "$child" ]; }; then echo "$up above $dir"; fi
    child=$up
  done
done
exit 0`,
    ...path.split(":").filter((dir) => dir !== ""),
  )
    .split("\n")
    .filter((line) => line !== "");
  return { path, writable };
}

const setup = (args: string[]) => runSetup(host, args, args[0] === "off" ? libSetup(host) : undefined);
const onArgs = (root?: string) => onArgsOf(host, root);
const answering = () => answeringOn(host);

before(() => {
  host = prepareHost("pn06-setup");
  ({ base, user, paseoHome, project, credential, results } = host);
  OLD_UNIT = host.oldUnit;
});

after(() => {
  if (host !== undefined) removeHost(host);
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

test("box mode setup: the test host's old unit stops as inactive also when systemd's signal reaches its required plugin before the daemon", async () => {
  // systemd signals every process of a unit at a stop, in no set order (B147). The signal to the plugin first, as such
  // an order: a required plugin that ends by it, before the daemon stops its plugins itself, ends the daemon with 1.
  const client = await answering();
  try {
    await until(
      async () => (await client.listPlugins()).some((plugin) => plugin.id === "unguard" && plugin.status === "running"),
      "the test host's required plugin runs",
      { timeoutMs: 60_000, everyMs: 100 },
    );
  } finally {
    await client.close();
  }
  const plugins = oldUnitPlugins(host);
  assert.equal(plugins.length, 1, plugins.join(" "));
  try {
    process.kill(Number(plugins[0]), "SIGTERM");
    assert.equal(systemctl("stop", OLD_UNIT).status, 0);
    assert.equal(systemctl("is-active", OLD_UNIT).stdout.trim(), "inactive", oldUnitDiagnosis());
  } finally {
    // The next test moves the running daemon.
    systemctl("start", OLD_UNIT);
  }
});

test("box mode setup: on moves the daemon into box mode, off brings the old daemon back with its data", async () => {
  const old = await answering();
  await old.close();
  // The old daemon's terminal worker runs in the old unit, detached from the daemon (B100): on takes it as the
  // daemon's, and it ends with the old unit, with every terminal of the old daemon.
  const workers = await oldUnitWorkers(host);

  // B157: the home of a built-in box made outside box mode, closed and the box's user's as Create Box makes it, and a
  // rest of an earlier copy with files of that user: neither keeps on from copying PASEO_HOME.
  const boxHome = join(defaultDataDir({ PASEO_HOME: paseoHome }), "boxes", "rc-test-1", "home");
  const login = join(boxHome, ".claude", "login.json");
  const rest = join(stateDir(host), "home.new", "closed");
  for (const folder of [dirname(login), rest]) mkdirSync(folder, { recursive: true });
  writeFileSync(login, "the box's login\n", { mode: 0o600 });
  writeFileSync(join(rest, "file"), "");
  for (const folder of [boxHome, rest]) {
    chmodSync(folder, 0o700);
    sh("podman", ["unshare", "chown", "-R", "-P", "-h", BOX, folder]);
  }
  const boxFiles = () =>
    sh("podman", ["unshare", "find", boxHome, "-printf", "%P %U:%G %m %y\\n"]).split("\n").sort().join("\n");
  const boxFilesBefore = boxFiles();
  assert.throws(() => readFileSync(login), /EACCES/);

  const on = setup(onArgs());
  assert.equal(on.status, 0, on.out);
  assert.equal(existsSync(join(stateDir(host), "home.new")), false);
  assert.equal(systemctl("is-active", OLD_UNIT).stdout.trim(), "inactive", oldUnitDiagnosis());
  assert.deepEqual(
    workers.filter((pid) => existsSync(`/proc/${pid}`)),
    [],
    "the old daemon's terminal worker ended with the old unit",
  );
  assert.equal(nsOwner(paseoHome), BOX);
  const inBoxMode = await answering();
  try {
    // B107: setup wrote the plugin's own starter and its neutral start file before the daemon's first start, the boxes'
    // user's as the rest of the plugin's data folder: the guard finds the file at once.
    const data = defaultDataDir({ PASEO_HOME: paseoHome });
    for (const file of [OWN_STARTER_FILE, NEUTRAL_START_FILE])
      assert.equal(sh("podman", ["unshare", "stat", "-c", "%u:%g %a", join(data, file)]).trim(), `${BOX} 600`, file);
    assert.equal(sh("podman", ["unshare", "cat", join(data, OWN_STARTER_FILE)]), OWN_STARTER_SOURCE);
    assert.match(
      sh("podman", ["unshare", "cat", join(data, NEUTRAL_START_FILE)]),
      /^exec '[^']+' '[^']+\/own-starter\.mjs' '--podman' '[^']+' '--container' 'paseo-agentbox-none' .* '--container-host' '--net-guard-running' '\/run\/paseo-box-net-guard' '--net-guard-rules' '\/etc\/paseo-box\/net-guard\.nft' '--net-guard-uid-map' '\/proc\/self\/uid_map' '--' "\$@"$/m,
    );
    // Paseo's probe of the provider runs without a hook: through box mode's guard to the neutral start file, here a
    // stand-in over setup's (no neutral box is set up here), asked again.
    neutralStandIn(host);
    await inBoxMode.refreshProvidersSnapshot({ cwd: project, providers: [AGENT_PROVIDER as never] });
    await until(
      () => /fake-codex\.mjs/.test(resultLog(host, "neutral-run.log")),
      "Paseo's probe of the provider went through box mode's guard to the neutral start file",
      { timeoutMs: 60_000, everyMs: 500 },
    ).catch((error: unknown) => {
      throw new Error(`${String(error)} || ${unguardLogs(host)}`);
    });
    // The daemon runs as the boxes' user and reads a 0600 file the box wrote.
    const [pid] = daemonPids(paseoHome);
    assert.ok(pid !== undefined, "no daemon process");
    assert.equal(nsOwner(`/proc/${pid}`), BOX);
    const opened = await inBoxMode.openProject(project);
    assert.ok(opened.workspace, JSON.stringify(opened));
    const file = await inBoxMode.readFile(project, "secret.txt");
    assert.equal(Buffer.from(file.bytes).toString(), "secret\n");
    // An agent starts behind the test plugin's hook, which takes box mode's guard off as the own starter does
    // (host.ts, `unguardPlugin`), and Paseo hands it none of its agent tools: setup turned them off for the provider
    // (`paseoTools.enabled` false), so the agent gets no MCP server of Paseo's at all.
    const out = join(results, "tools.json");
    const agent = (await inBoxMode
      .createAgent({
        provider: AGENT_PROVIDER as never,
        cwd: project,
        workspaceId: opened.workspace.id,
        initialPrompt: JSON.stringify({ out, steps: [{ list: true }] }),
      })
      .catch(async (error: unknown) => {
        throw new Error(`${String(error)} || ${await startDiagnosis(inBoxMode)}`.replace(/\n/g, " | "));
      })) as { id?: string; agentId?: string };
    const agentId = agent.id ?? agent.agentId;
    assert.ok(agentId, JSON.stringify(agent).slice(0, 300));
    await inBoxMode.waitForFinish(agentId, 120_000);
    const ran = JSON.parse(sh("podman", ["unshare", "cat", out])) as { uid: number; results: unknown[] };
    assert.deepEqual(
      ran.results,
      [{ error: "Paseo handed this agent no MCP server" }],
      JSON.stringify(ran).slice(0, 600),
    );

    // BM33: box mode runs only Claude and Codex. Setup turned every other provider Paseo brings off (and claude, which
    // --provider left out), so Paseo asks none of them, also one installed after the setup into a folder of the
    // daemon's PATH, as `npm install -g` puts it beside paseo.
    const config = JSON.parse(sh("podman", ["unshare", "cat", join(paseoHome, "config.json")])) as {
      agents: { providers: Record<string, { enabled?: boolean }> };
    };
    for (const id of PASEO_PROVIDERS.filter((p) => p !== AGENT_PROVIDER))
      assert.equal(
        config.agents.providers[id]?.enabled,
        false,
        `${id}: ${JSON.stringify(config.agents.providers[id])}`,
      );
    const bin = dirname(host.paseo);
    const installed = ["copilot", "opencode", "goose"];
    for (const id of installed) {
      const ran = JSON.stringify(join(results, `${id}-ran.log`));
      writeFileSync(join(bin, id), `#!/bin/sh\n{ echo "$*" >> ${ran}; } 2>/dev/null\nexit 1\n`, { mode: 0o755 });
    }
    try {
      // Paseo looks again for each provider's program when asked for its providers; once none is loading, it is done.
      await until(
        async () => {
          const snapshot = (await inBoxMode.getProvidersSnapshot({ cwd: project })) as {
            entries?: { status?: string }[];
          };
          return (snapshot.entries ?? []).every((entry) => entry.status !== "loading");
        },
        "Paseo's provider snapshot is done loading",
        { timeoutMs: 60_000, everyMs: 500 },
      );
      for (const id of ["copilot", "goose"]) assert.equal(resultLog(host, `${id}-ran.log`), "none", id);
      // The limit (docs/limits.md, "Boxes: what Paseo runs on the host"): Paseo's usage source for OpenCode Go calls
      // opencode by name, whatever the provider's switch, only to read its version and its login; never as a provider.
      const opencode = resultLog(host, "opencode-ran.log");
      for (const line of opencode === "none" ? [] : opencode.split("\n"))
        assert.match(line, /^(--version|auth export --standalone)$/, opencode);
      // Which holds while no folder of the daemon's PATH is one a box could put a program into.
      const daemonPid = daemonPids(paseoHome)[0]!;
      const { path, writable } = boxWritablePath(daemonPid);
      assert.ok(path.split(":").includes(bin), path);
      assert.deepEqual(writable, [], path);
    } finally {
      for (const id of installed) rmSync(join(bin, id), { force: true });
    }
  } finally {
    await inBoxMode.close();
  }
  // The credential file is a copy in PASEO_HOME the boxes' user reads; the settings name it.
  const settings = join(paseoHome, "plugin-settings", "agentbox", "vault.json");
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
  assert.equal(boxFiles(), boxFilesBefore);
  assert.equal(nsOwner(boxHome), BOX);
  assert.equal(sh("podman", ["unshare", "cat", login]), "the box's login\n");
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

/** Podman as setup runs it on the test host: with the host's HOME, so its own store, apart from the tests' beside it. */
function hostPodman(...args: string[]): string {
  const r = spawnSync("podman", args, { encoding: "utf8", env: setupEnv(host), timeout: 180_000 });
  assert.equal(r.status, 0, `podman ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Every built-in box of the test host, also a stopped one, by its container's name. */
const boxesThere = () =>
  hostPodman("ps", "-a", "--filter", `label=${BOX_LABEL}`, "--format", "{{.Names}}").split("\n").filter(Boolean).sort();
const running = (name: string) =>
  hostPodman("inspect", "--format", "{{.State.Running}}", containerName(name)) === "true";

/** Makes the box `name` as the plugin does in the daemon box mode runs (test/box-mode/make-box.ts): how that ended. */
function makeBox(name: string, folder?: string): { kind: string; failure?: string; port?: number; said: string } {
  const root = join(import.meta.dirname, "..", "..");
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: paseoHome,
    PASEO_HOME: paseoHome,
    AGENTBOX_BOX_HOMES: host.boxHomes,
    BOX_MODE_GIT_ROOTS: `${host.projects}\n`,
    CONTAINER_HOST: `unix://${join(user, ".local", "share", "paseo-box", "podman.sock")}`,
  };
  const out = asBox(
    'cd "$1" && shift && exec env -i "$@"',
    root,
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    join(nodeFolder(), "node"),
    "--import",
    "tsx",
    join(root, "test", "box-mode", "make-box.ts"),
    name,
    ...(folder === undefined ? [] : [folder]),
  );
  const { outcome } = JSON.parse(out) as { outcome: { kind: string; failure?: string; port?: number } };
  return { ...outcome, said: out };
}

test("box mode setup B168: off and on in turn with a real Podman: off removes box mode's boxes and no other, the neutral box and a project's start again on their homes; after the off of an older version its boxes go and a home without an owner is refused until renamed", async () => {
  const none = containerName(NO_BOX);
  const box = containerName("p1");
  const old = containerName("before");
  const p1 = project;
  // The Podman service box mode's daemon reaches runs with the test user's HOME: with the host's, it has the same store
  // as the Podman setup runs, as on a real host, where both HOMEs are one.
  const dropIn = join(unitDir, "paseo-box-podman.service.d");
  const holders: Server[] = [];
  try {
    mkdirSync(dropIn, { recursive: true });
    writeFileSync(join(dropIn, "home.conf"), `[Service]\nEnvironment=HOME=${user}\n`);
    const build = join(base, "box-image");
    mkdirSync(build);
    writeFileSync(
      join(build, "Containerfile"),
      `FROM ${NODE_IMAGE}\nUSER 1000:1000\nCMD ["tail", "-f", "/dev/null"]\n`,
    );
    hostPodman("build", "--quiet", `--tag=${BOX_IMAGE}`, build);
    // A box from before box mode.
    hostPodman("run", "--detach", `--name=${old}`, `--label=${BOX_LABEL}=before`, BOX_IMAGE);
    // All but the last ports are other boxes', so no test beside this one, which takes the first, meets its boxes.
    const free = PREVIEW_PORTS.last - 9;
    for (let port = PREVIEW_PORTS.first; port < free; port++) {
      const folder = join(defaultDataDir({ PASEO_HOME: paseoHome }), "boxes", `f${port}`);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "box.json"), JSON.stringify({ port, project: `/filler/f${port}`, worktrees: null }));
    }
    const on = () => {
      const r = setup(onArgs());
      assert.equal(r.status, 0, r.out);
      return r.out;
    };
    const off = () => {
      const r = setup(["off"]);
      assert.equal(r.status, 0, r.out);
    };
    const start = () => {
      for (const made of [makeBox(NO_BOX), makeBox("p1", p1)]) assert.equal(made.kind, "done", made.said);
      for (const name of [NO_BOX, "p1"]) assert.ok(running(name), name);
    };
    /** Whether the plugin's record of the box says it is missing, so its next start makes it with nothing to press. */
    const missing = (name: string) =>
      sh("podman", [
        "unshare",
        "cat",
        join(defaultDataDir({ PASEO_HOME: paseoHome }), "boxes", name, CREATING_FILE),
      ]).startsWith(CREATE_MISSING);
    const homes = () =>
      sh("podman", ["unshare", "find", host.boxHomes, "-type", "f", "-printf", "%P %U:%G %m %s\\n"])
        .split("\n")
        .sort()
        .join("\n");

    on();
    start();
    for (const name of [NO_BOX, "p1"]) asBox('echo "login of $2" > "$1/$2/login"', host.boxHomes, name);
    const kept = homes();
    assert.match(kept, /^p1\/login /m);
    off();
    assert.deepEqual(boxesThere(), [old]);
    assert.equal(homes(), kept);
    hostPodman("start", old);
    assert.ok(running("before"));

    on();
    assert.equal(homes(), kept);
    assert.ok(missing("p1"));
    start();
    assert.equal(homes(), kept);
    // An off of an older version: it kept no list, removed no box and noted no owner.
    const script = libSetup(host);
    const text = readFileSync(script, "utf8");
    const older = text.replace(/^( +)remove_(?:new|left)_boxes \|\| .*$/gm, "$1:");
    assert.notEqual(older, text);
    writeFileSync(script, older);
    for (const file of ["boxes", "box-homes"]) rmSync(join(stateDir(host), file));
    off();
    assert.deepEqual(boxesThere(), [old, none, box].sort(), "the older off left every box");

    // The next on makes up for it, and names p1's home, whose project no one noted, with the way out.
    const said = on();
    assert.match(said, /these boxes stay, as setup cannot tell that box mode made them: before\. /);
    assert.match(said, /so no box gets them: p1\. /);
    assert.deepEqual(boxesThere(), [old]);
    assert.equal(homes(), kept);
    const neutral = makeBox(NO_BOX);
    assert.equal(neutral.kind, "done", neutral.said);
    const without = makeBox("p1", p1);
    assert.equal(without.failure, "keptWithoutRecord", without.said);
    sh("podman", ["unshare", "mv", "--", join(host.boxHomes, "p1"), join(host.boxHomes, "p1-old")]);
    const renamed = makeBox("p1", p1);
    assert.equal(renamed.kind, "done", renamed.said);
    assert.equal(sh("podman", ["unshare", "cat", join(host.boxHomes, "p1-old", "login")]), "login of p1\n");

    // B27 through the plugin: a taken preview port leaves no container, and the next try works.
    const p3 = join(host.projects, "p3");
    const p4 = join(host.projects, "p4");
    asBox('mkdir "$1" "$2"', p3, p4);
    for (let port = free; port <= PREVIEW_PORTS.last; port++) {
      const holder = createServer();
      const held = await new Promise<boolean>((done) => {
        holder.once("error", () => done(false));
        holder.listen(port, "127.0.0.1", () => done(true));
      });
      if (held) holders.push(holder);
    }
    const taken = makeBox("p3", p3);
    assert.equal(taken.failure, "portTaken", taken.said);
    assert.ok(taken.port !== undefined && taken.port >= free, taken.said);
    assert.ok(!boxesThere().includes(containerName("p3")));
    await Promise.all(holders.splice(0).map((holder) => new Promise((done) => holder.close(done))));
    const next = makeBox("p3", p3);
    assert.equal(next.kind, "done", next.said);
    // A container of the box's name stays.
    const there = hostPodman("run", "--detach", `--name=${containerName("p4")}`, BOX_IMAGE);
    const name = makeBox("p4", p4);
    assert.equal(name.failure, "nameTaken", name.said);
    assert.equal(hostPodman("inspect", "--format", "{{.Id}}", containerName("p4")), there);

    off();
    assert.deepEqual(boxesThere(), [old]);
  } finally {
    for (const holder of holders) holder.close();
    // The daemon and its Podman service first: box mode's boxes and their network go with the containers.
    if (existsSync(stateDir(host))) setup(["off"]);
    spawnSync("podman", ["rm", "--all", "--force", "--time=0"], { env: setupEnv(host), timeout: 120_000 });
    rmSync(dropIn, { recursive: true, force: true });
    systemctl("daemon-reload");
  }
});
