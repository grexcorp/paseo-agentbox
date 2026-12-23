// Box mode's setup (box-mode/setup.sh) on a real host (test/box-mode/host.ts): a Paseo installed as the test's user
// with npm -g, its daemon run by a user unit of the test's user (the old unit), moved into box mode and back with
// systemd user units and a real rootless Podman. Checks what the daemon does through Paseo's own client
// (@getpaseo/client), as the user would. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { PASEO_PROVIDERS } from "../../box-mode/providers.mjs";
import { BoxCommand } from "../../server/box-command";
import { BOX_IMAGE, BOX_IMAGE_REPOSITORIES } from "../../server/box-image";
import { BoxModeSetup, setupPlan } from "../../server/box-mode-setup";
import { defaultDataDir } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import { LOGIN_RUN_MS, readLoginPath } from "../../server/login-path";
import { NEUTRAL_START_FILE, OWN_STARTER_FILE, OWN_STARTER_SOURCE } from "../../server/own-starter";
import { BOX_LABEL, containerName, podmanPluginImagesArgv } from "../../server/podman-boxes";
import { NO_BOX, type HomeChoice } from "../../shared/box-actions";
import { PREVIEW_PORTS } from "../../shared/box-record";
import {
  BOX_MODE_BOX_HOMES_VAR,
  BOX_MODE_ROOTS_VAR,
  BOX_MODE_SETUP_UNIT,
  cliPathCommand,
} from "../../shared/setup-checklist";
import { until } from "../harness";
import { ROOT } from "../sources";
import { tempDir } from "../temp-dir";
import { AGENT_PROVIDER } from "./boxwrap";
import { daemonPids, NODE_IMAGE, nodeFolder, NS_UID_OF_BOX_USER, removeNodeFolder, sh } from "./daemon";
import {
  answering as answeringOn,
  BOX,
  cliFolder,
  type Host,
  libSetup,
  nsOwner,
  oldUnitPlugins,
  oldUnitReady,
  oldUnitWorkers,
  onArgs as onArgsOf,
  prepareHost,
  removeHost,
  neutralStandIn,
  resultLog,
  runSetup,
  setupEnv,
  stateDir,
  supervisorPid,
  systemctl,
  unguardLogs,
  unitDir,
  untilOldUnitReady,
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

/** The daemon's environment as a daemon of the host's user has it, for the plugin's own runs of systemd's programs. */
const pluginEnv = (): NodeJS.ProcessEnv => ({
  ...setupEnv(host),
  PASEO_HOME: paseoHome,
  [BOX_MODE_ROOTS_VAR]: host.projects,
  [BOX_MODE_BOX_HOMES_VAR]: host.boxHomes,
});
const commandOf = (daemonEnv: NodeJS.ProcessEnv) =>
  new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });

test("B175: with a real systemd the setup's refusal is read from its ended unit, a new try replaces it, and dollar and percent signs reach the setup unchanged", async () => {
  const daemonEnv = pluginEnv();
  const log: string[] = [];
  // The plugin reads with systemd's own programs: the program check refuses the test host's PATH on CI's runners.
  const readEnv = { ...daemonEnv, PATH: "/usr/bin:/bin" };
  const setupFromApp = new BoxModeSetup({
    daemonEnv: readEnv,
    profile: hostProfile(readEnv),
    command: commandOf(readEnv),
    consent: { give: async () => undefined },
    log: (line) => void log.push(String(line)),
    hostUser: () => ({ shell: null, home: user }),
  });
  const result = join(daemonEnv.XDG_RUNTIME_DIR!, "agentbox-box-mode-setup", "result");
  /** One try as the button makes it, only that the plan's facts are this host's and the unit's HOME is the host's. */
  const refusedTry = async (unit: string, cliPath: string) => {
    const plan = setupPlan({
      daemonEnv,
      profile: hostProfile(daemonEnv),
      pluginFolder: ROOT,
      paseo: host.paseo,
      unit,
      systemdRun: true,
      cliPath,
    });
    assert.ok(plan.ok, JSON.stringify(plan));
    const own = [`--setenv=HOME=${user}`, `--setenv=XDG_CONFIG_HOME=${daemonEnv.XDG_CONFIG_HOME}`];
    const argv = plan.argv.flatMap((arg) => (arg === "--" ? [...own, arg] : [arg]));
    systemctl("reset-failed", BOX_MODE_SETUP_UNIT);
    const run = spawnSync("systemd-run", argv, { encoding: "utf8", env: daemonEnv });
    assert.equal(run.status, 0, run.stderr);
    await until(
      () => /^(failed|inactive)$/.test(systemctl("is-active", BOX_MODE_SETUP_UNIT).stdout.trim()),
      "the setup's unit ended",
      { timeoutMs: 60_000, everyMs: 200 },
    );
    const facts = await setupFromApp.facts({ config: { get: async () => ({ config: {} }) } } as never, () => false);
    assert.ok(!facts.on);
    const said = existsSync(result) ? readFileSync(result, "utf8") : "no result";
    assert.equal(facts.unit, "failed", said);
    return { end: facts.end, said };
  };

  try {
    // Another paseo in a folder whose name holds what systemd could take for a variable or a specifier.
    const odd = join(base, "odd $HOME ${HOME} $$ %h %% \\x41");
    mkdirSync(odd);
    writeFileSync(join(odd, "paseo"), "#!/bin/sh\n", { mode: 0o755 });
    const first = await refusedTry(OLD_UNIT, `${odd}:${cliFolder(host)}`);
    assert.equal(first.end?.kind, "refused", first.said);
    assert.ok(first.said.includes(`put ${cliFolder(host)} before ${odd} in your PATH`), first.said);
    assert.equal(statSync(dirname(result)).mode & 0o777, 0o700);

    const second = await refusedTry("nope.service", cliFolder(host));
    assert.deepEqual(second.end, {
      kind: "refused",
      said: "Box mode setup: the user unit nope.service, which runs the daemon now, is not there; nothing was changed.",
    });
    assert.ok(!second.said.includes(odd), second.said);
    assert.equal(systemctl("is-active", OLD_UNIT).stdout.trim(), "active");
    assert.ok(!existsSync(stateDir(host)));
  } finally {
    systemctl("reset-failed", BOX_MODE_SETUP_UNIT);
    rmSync(dirname(result), { recursive: true, force: true });
  }
});

test("B175: with a real systemd the login shell's PATH is read, and a profile that hangs, floods or leaves processes ends in its time with nothing left", async () => {
  const command = commandOf({ ...pluginEnv(), PATH: "/usr/bin:/bin" });
  // Every process the profiles start names this number, which nothing else on the host does.
  const token = `7${process.pid}${Date.now()}`;
  const left = () => spawnSync("pgrep", ["-f", token], { encoding: "utf8" }).stdout.trim();
  const units = () =>
    systemctl("list-units", "--all", "--plain", "--no-legend", "run-*")
      .stdout.split("\n")
      .filter((line) => line.includes("agentbox-"))
      .join("\n");
  const read = async (shell: string, profile: string) => {
    const home = tempDir("av-login-");
    writeFileSync(join(home, ".profile"), profile);
    const began = Date.now();
    const path = await readLoginPath({ shell, home }, [host.projects, host.boxHomes], command);
    const took = Date.now() - began;
    const why = `${shell}, ${profile}: ${JSON.stringify(path)} after ${took} ms`;
    assert.ok(took < LOGIN_RUN_MS + 1_000, why);
    await until(() => left() === "" && units() === "", `nothing left of ${why}: ${left()} ${units()}`, {
      timeoutMs: 5_000,
      everyMs: 100,
    });
    return { home, path, why };
  };

  const ran = join(tempDir("av-login-env-"), "ran");
  const bashEnv = join(dirname(ran), "bash-env");
  writeFileSync(bashEnv, `echo ran >${ran}\n`);
  assert.equal(systemctl("set-environment", `BASH_ENV=${bashEnv}`, `ENV=${bashEnv}`).status, 0);
  try {
    for (const shell of ["/bin/bash", "/bin/sh"]) {
      // The line the app's command adds is what the shell then has first, also after a last line without its end.
      const line = tempDir("av-login-line-");
      writeFileSync(join(line, ".profile"), "true");
      sh("env", [`HOME=${line}`, "sh", "-c", cliPathCommand(".profile")]);
      const profile = readFileSync(join(line, ".profile"), "utf8");
      const plain = await read(shell, profile);
      assert.ok(plain.path.ok, plain.why);
      assert.equal(plain.path.path.split(":")[0], join(plain.home, ".local/lib/paseo-box/cli"));
      assert.equal(plain.path.profile, ".profile");

      const leaves = await read(shell, `setsid sleep ${token} &\n(trap '' HUP TERM; sleep ${token}) &\n${profile}`);
      assert.ok(leaves.path.ok, leaves.why);
      const hangs = await read(shell, `setsid sleep ${token} &\nsleep ${token}\n${profile}`);
      assert.equal(hangs.path.ok, false, hangs.why);
      const floods = await read(shell, `yes ${token}\n${profile}`);
      assert.equal(floods.path.ok, false, floods.why);
    }
    assert.ok(!existsSync(ran), "no shell read BASH_ENV or ENV of the user manager");
  } finally {
    systemctl("unset-environment", "BASH_ENV", "ENV");
  }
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
  await untilOldUnitReady(host);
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

test("box mode setup B184: the test host's old unit counts as ready only once its CLI has seen the daemon ready, and stops as inactive then", async () => {
  // The supervisor writes the daemon's address, which the CLI waits for, and here it stands still until the daemon
  // answers: the state a stop right after the start met by chance, and ended the unit as failed.
  assert.equal(systemctl("restart", OLD_UNIT).status, 0);
  let supervisor: number | undefined;
  const worker = () => spawnSync("pgrep", ["-P", String(supervisor)], { encoding: "utf8" }).stdout.trim();
  await until(
    () => {
      supervisor = supervisorPid(host);
      return supervisor !== undefined && worker() !== "";
    },
    "the old unit's supervisor has started its daemon",
    { timeoutMs: 60_000 },
  );
  process.kill(supervisor!, "SIGSTOP");
  try {
    await (await answering()).close();
    assert.equal(oldUnitReady(host), false);
  } finally {
    process.kill(supervisor!, "SIGCONT");
  }
  await untilOldUnitReady(host);
  try {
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
  await untilOldUnitReady(host);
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
  assert.ok(statSync(join(cliFolder(host), "paseo")).isFile());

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
  assert.equal(existsSync(cliFolder(host)), false);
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
function makeBox(
  name: string,
  folder?: string,
  home?: HomeChoice,
): { kind: string; failure?: string; port?: number; said: string } {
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
    ...(home === undefined ? [] : [home]),
  );
  const { outcome } = JSON.parse(out) as { outcome: { kind: string; failure?: string; port?: number } };
  return { ...outcome, said: out };
}

test("box mode setup B168: off and on in turn with a real Podman: off removes box mode's boxes and no other, the neutral box starts again on its home and a project's on its old home or an empty one, as Create Box is told, also after the off of an older version", async () => {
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
    // B38: the plugin's own list finds its images by their names alone, whatever the version, as an agreement from before.
    const earlier = BOX_IMAGE_REPOSITORIES.map((name) => `${name}:0.0.1-earlier`);
    hostPodman("tag", BOX_IMAGE, ...earlier);
    const listed = new Set(hostPodman(...podmanPluginImagesArgv()).split("\n"));
    assert.deepEqual([...listed].sort(), [...BOX_IMAGE_REPOSITORIES].sort());
    hostPodman("untag", BOX_IMAGE, ...earlier);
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

    /** The next on: the neutral box starts on its home; p1's old home goes to no box until Create Box is told what to do. */
    const again = (home: HomeChoice) => {
      const said = on();
      assert.match(said, /so no box gets them: (?:\S+ )*p1[. ]/);
      assert.deepEqual(boxesThere(), [old]);
      const neutral = makeBox(NO_BOX);
      assert.equal(neutral.kind, "done", neutral.said);
      const refused = makeBox("p1", p1);
      assert.equal(refused.failure, "keptWithoutRecord", refused.said);
      const made = makeBox("p1", p1, home);
      assert.equal(made.kind, "done", made.said);
      for (const name of [NO_BOX, "p1"]) assert.ok(running(name), name);
      const login = (name: string) => sh("podman", ["unshare", "cat", join(host.boxHomes, name, "login")]);
      const aside = sh("podman", ["unshare", "ls", host.boxHomes])
        .split("\n")
        .filter((name) => name.startsWith("p1."));
      assert.equal(aside.length, home === "setAside" ? 1 : 0, aside.join(" "));
      assert.deepEqual([login(NO_BOX), login(aside[0] ?? "p1")], ["login of none\n", "login of p1\n"]);
      return said;
    };
    again("takeOver");

    // An off of an older version: it kept no list and removed no box. The next on makes up for it.
    const script = libSetup(host);
    const text = readFileSync(script, "utf8");
    const older = text.replace(/^( +)remove_(?:new|left)_boxes \|\| .*$/gm, "$1:");
    assert.notEqual(older, text);
    writeFileSync(script, older);
    rmSync(join(stateDir(host), "boxes"));
    off();
    assert.deepEqual(boxesThere(), [old, none, box].sort(), "the older off left every box");
    assert.match(again("setAside"), /these boxes stay, as setup cannot tell that box mode made them: before\. /);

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

/**
 * A registry with the plugin as this repo packs it, at each of `versions` (the last is `latest`): its address, and the
 * unpacked folder of each version. It answers from this process, so nothing that asks it may block it (`setupAsync`).
 */
async function pluginRegistry(versions: string[]) {
  const dir = join(base, "registry");
  mkdirSync(dir);
  const npm = join(dirname(process.execPath), "npm");
  sh(npm, ["pack", "--ignore-scripts", "--pack-destination", dir, join(import.meta.dirname, "..", "..")]);
  sh("sh", ["-c", 'cd "$1" && tar -xzf ./*.tgz --no-same-owner && chmod -R go-w package', "sh", dir]);
  const folder = (version: string) => join(dir, version, "package");
  const packument = { name: "paseo-agentbox", "dist-tags": { latest: versions.at(-1) }, versions: {} as object };
  const server = createHttpServer((req, res) => {
    const file = /^\/(\d[\w.-]*)\.tgz$/.exec(req.url ?? "")?.[1];
    if (file !== undefined && versions.includes(file)) res.end(readFileSync(join(dir, `${file}.tgz`)));
    else if (/^\/paseo-agentbox(\?|$)/.test(req.url ?? "")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(packument));
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/`;
  for (const version of versions) {
    mkdirSync(join(dir, version));
    sh("cp", ["-R", join(dir, "package"), join(dir, version)]);
    const file = join(folder(version), "package.json");
    const manifest = { ...(JSON.parse(readFileSync(file, "utf8")) as object), version };
    writeFileSync(file, JSON.stringify(manifest));
    // The version as the plugin's code knows it, which a release raises with package.json's.
    const own = join(folder(version), "shared", "plugin-version.ts");
    const code = readFileSync(own, "utf8").replace(/(PLUGIN_VERSION = )"[^"]*"/, `$1"${version}"`);
    assert.ok(code.includes(`PLUGIN_VERSION = "${version}"`), code);
    writeFileSync(own, code);
    sh("tar", ["-czf", join(dir, `${version}.tgz`), "-C", join(dir, version), "package"]);
    const integrity = `sha512-${createHash("sha512")
      .update(readFileSync(join(dir, `${version}.tgz`)))
      .digest("base64")}`;
    Object.assign(packument.versions, {
      [version]: { ...manifest, dist: { tarball: `${url}${version}.tgz`, integrity } },
    });
  }
  return { url, folder, close: () => server.close() };
}

test("box mode setup B170: update brings the host's files and the plugin to a new version from npm; chat, project, setting and the running box stay", async () => {
  // `inApp`: the plugin alone brought there in the app, before `update` (B171).
  const [from, inApp, to] = ["9.0.0-rc.1", "9.0.0-rc.2", "9.0.0-rc.3"];
  // npm beside node, as every install of node has it: the test's node is a copy of the program alone.
  const npmCli = realpathSync(join(dirname(process.execPath), "npm"));
  writeFileSync(join(nodeFolder(), "npm"), `#!/bin/sh\nexec '${join(nodeFolder(), "node")}' '${npmCli}' "$@"\n`, {
    mode: 0o755,
  });
  const registry = await pluginRegistry([from, inApp, to]);
  const setupAsync = (script: string, args: string[]) =>
    new Promise<{ status: number | null; out: string }>((resolve) => {
      const env = { ...setupEnv(host), npm_config_registry: registry.url };
      const child = spawn(script, args, { env, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });
      let out = "";
      for (const stream of [child.stdout, child.stderr])
        stream.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.on("close", (status) => resolve({ status, out }));
    });
  const settings = join(paseoHome, "plugin-settings", "agentbox", "vault.json");
  const box = "paseo-agentbox-b170";
  const boxState = () => hostPodman("inspect", "--format", "{{.Id}} {{.State.Running}} {{.State.StartedAt}}", box);
  /** The version of the plugin Paseo has, the chats and the projects' workspaces it lists. */
  const inPaseo = async () => {
    const client = await answering();
    try {
      const plugin = (await client.listPlugins()).find(({ id }) => id === "agentbox");
      const chats = await client.fetchAgents();
      return {
        plugin: (plugin as { installation?: { currentRevision?: string } } | undefined)?.installation?.currentRevision,
        chats: chats.entries.map(({ agent }) => `${agent.id} ${agent.cwd}`),
        workspaces: (await client.fetchWorkspaces()).entries.map(({ id }) => id).sort(),
      };
    } finally {
      await client.close();
    }
  };
  /** Why the setup checklist's box mode line has its light, as the plugin in the daemon answers it. */
  const boxModeLine = async () => {
    const client = await answering();
    try {
      const { lines } = (await client.invokePluginRpc("agentbox", "agentbox.setup", {})) as {
        lines: { check: string; reason: string }[];
      };
      return lines.find(({ check }) => check === "boxMode")?.reason;
    } finally {
      await client.close();
    }
  };
  try {
    const on = await setupAsync(join(registry.folder(from), "box-mode", "setup.sh"), onArgs());
    assert.equal(on.status, 0, on.out);
    neutralStandIn(host);
    // The npm of the boxes' user, which Paseo runs, asks the same registry.
    asBox('echo "registry=$2" > "$1/.npmrc"', paseoHome, registry.url);
    const client = await answering();
    try {
      const opened = await client.openProject(project);
      assert.ok(opened.workspace, JSON.stringify(opened));
      const out = join(results, "b170.json");
      const agent = (await client.createAgent({
        provider: AGENT_PROVIDER as never,
        cwd: project,
        workspaceId: opened.workspace.id,
        initialPrompt: JSON.stringify({ out, steps: [{ list: true }] }),
      })) as { id: string };
      await client.waitForFinish(agent.id, 120_000);
      await client.installPluginSource({ source: `npm:paseo-agentbox@${from}` });
    } finally {
      await client.close();
    }
    assert.equal(await boxModeLine(), "boxModeOn");
    const app = await answering();
    try {
      const previews = await app.previewPluginUpdates({
        pluginId: "agentbox",
        target: { kind: "npm", version: inApp },
      });
      const proposals = previews.flatMap(({ proposal }) => (proposal ? [proposal] : []));
      assert.equal(proposals.length, 1, JSON.stringify(previews));
      const applied = await app.applyPluginUpdates(proposals);
      assert.equal(
        (await app.listPlugins()).find(({ id }) => id === "agentbox")?.enabled,
        true,
        JSON.stringify(applied),
      );
    } finally {
      await app.close();
    }
    assert.equal(await boxModeLine(), "boxModeHostFilesOld", "the plugin alone is newer");
    const setting = JSON.stringify({ version: 1, values: { note: "b170" } });
    asBox('printf %s "$2" > "$1"', settings, setting);
    hostPodman("run", "--detach", `--name=${box}`, `--label=${BOX_LABEL}=b170`, NODE_IMAGE, "sleep", "infinity");
    const before = { ...(await inPaseo()), box: boxState() };
    assert.equal(before.plugin, inApp);
    assert.equal(before.chats.length > 0, true);
    assert.match(before.box, / true /);
    const pid = daemonPids(paseoHome)[0];

    const updated = await setupAsync(libSetup(host), ["update"]);
    assert.equal(updated.status, 0, updated.out);
    assert.match(updated.out, /^Box mode is updated from 9\.0\.0-rc\.1 to 9\.0\.0-rc\.3: the daemon runs/m);
    assert.equal(readFileSync(join(stateDir(host), "version"), "utf8"), `${to}\n`);
    assert.notEqual(daemonPids(paseoHome)[0], pid);
    assert.equal(await boxModeLine(), "boxModeOn", "update brought the host's files to the plugin's version");
    assert.deepEqual({ ...(await inPaseo()), box: boxState() }, { ...before, plugin: to });
    assert.equal(sh("podman", ["unshare", "cat", settings]), setting);
    assert.equal(nsOwner(paseoHome), BOX);

    const again = await setupAsync(libSetup(host), ["update"]);
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, /^Box mode is up to date: .* 9\.0\.0-rc\.3; nothing was changed\.$/m);
    const off = await setupAsync(libSetup(host), ["off"]);
    assert.equal(off.status, 0, off.out);
    assert.equal(systemctl("is-active", OLD_UNIT).stdout.trim(), "active");
  } finally {
    registry.close();
    if (existsSync(stateDir(host))) setup(["off"]);
    spawnSync("podman", ["rm", "--force", "--time=0", box], { env: setupEnv(host), timeout: 60_000 });
  }
});
