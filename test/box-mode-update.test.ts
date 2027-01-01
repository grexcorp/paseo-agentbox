// `setup.sh update` (box-mode/setup-update.sh): box mode's files of the host user's and the plugin go to a new version
// while box mode stays on. On the stand-in host of test/box-mode-machine.ts, with a stand-in npm whose registry is a
// folder of packages, and a stand-in for Paseo's CLI. With real Podman, systemd and Paseo: test/box-mode/setup.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { type ChildProcessByStdio, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { assertPluginCompatibility } from "@getpaseo/protocol/plugin-requirements";
import { FLOOR } from "../box-mode/paseo-updater.mjs";
import { answer, plainLine } from "../box-mode/plugin-version.mjs";
import { compareExact, exactVersion } from "../shared/exact-version.mjs";
import { PATCHED_FILES } from "./box-mode-install";
import {
  config,
  copyPlugin,
  executable,
  libDir,
  type Machine,
  machine,
  onArgs,
  patchedTexts,
  REFUSED,
  unitsDir,
} from "./box-mode-machine";
import { until } from "./harness";
import { installDir } from "./install-dir";

const OLD = "1.7.0-rc.1";
const NEW = "1.7.0-rc.2";

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const allocatorOf = (server: string) => join(server, "dist", "server", PATCHED_FILES[0]!);

/** The plugin at `version` in `to`, with `change` made to it. */
function pluginAt(to: string, version: string, change: (plugin: string) => void = () => {}): string {
  copyPlugin(to);
  const file = join(to, "package.json");
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), version }));
  writeFileSync(join(to, "box-mode", "version-marker"), version);
  change(to);
  return to;
}

/** Another patch of Paseo in `plugin`, whose allocator only its own list knows; `server` is an unpatched one. */
function newPatch(plugin: string, server: string): void {
  const patch = join(plugin, "box-mode", "apply-patch.mjs");
  const text = readFileSync(patch, "utf8").replaceAll("BOX-MODE PATCH", "BOX-MODE PATCH NEW");
  writeFileSync(patch, text);
  const copy = join(plugin, "..", "patched-server");
  cpSync(server, copy, { recursive: true });
  const r = spawnSync(process.execPath, [patch, copy], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  writeFileSync(join(plugin, "box-mode", "allocator-sha256.txt"), `${sha256(allocatorOf(copy))}\n`);
  rmSync(copy, { recursive: true });
}

/** Puts `plugin` into `m`'s registry as `version`. */
function publish(m: Machine, version: string, change?: (plugin: string) => void): void {
  const at = join(m.dir, "publish", version);
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at, { recursive: true });
  pluginAt(join(at, "package"), version, change);
  mkdirSync(join(m.dir, "registry"), { recursive: true });
  const r = spawnSync("tar", ["-czf", join(m.dir, "registry", `${version}.tgz`), "-C", at, "package"]);
  assert.equal(r.status, 0, String(r.stderr));
}

const note = (m: Machine, name: string, text: string) => writeFileSync(join(m.dir, name), text);
const read = (m: Machine, name: string) => readFileSync(join(m.dir, name), "utf8").trim();

/**
 * Runs `script` with `args`; resolves with its exit code, or 128 + 9 when it was killed. `started` gets the process.
 */
function run(
  m: Machine,
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  started: (child: ChildProcessByStdio<null, Readable, Readable>) => void = () => {},
) {
  return new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(script, args, {
      env: { ...m.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    started(child);
    child.on("close", (code) => resolve({ status: code ?? 137, stdout, stderr }));
  });
}

const libSetup = (m: Machine) => join(libDir(m), "box-mode", "setup.sh");
const update = (m: Machine, args: string[] = [], env?: NodeJS.ProcessEnv) =>
  run(m, libSetup(m), ["update", ...args], env);

/**
 * A stand-in host in box mode at OLD, NEW in npm as `latest`, and the plugin at OLD from `kind`. The files the tests
 * steer it with, in the machine's folder: plugin-kind (npm, registry, git), plugin-version, offered (what Paseo's
 * plugin directory names), latest, plugin-update-fails, plugin-becomes (the version the plugin gets instead), and
 * fault ("<n> <fail|TERM|KILL>": what the n-th mv or systemctl does once the change began).
 */
async function inBoxMode(): Promise<Machine> {
  const m = machine();
  const standIns = join(m.dir, "stand-ins");
  const f = (name: string) => join(m.dir, name);
  note(m, "plugin-kind", "npm");
  note(m, "plugin-version", OLD);
  note(m, "latest", NEW);
  note(m, "offered", NEW);
  writeFileSync(
    f("plugin-cli"),
    `printf 'paseo %s\\n' "$*" >> '${f("calls.log")}'
have=$(cat '${f("plugin-version")}') kind=$(cat '${f("plugin-kind")}')
[ ! -e '${f("plugin-says")}' ] || { cat '${f("plugin-says")}'; exit 0; }
case "$2" in
  ls)
    [ ! -e '${f("daemon-silent")}' ] || { echo 'Error: Daemon is not running' >&2; exit 1; }
    case $kind in
      npm) identity='{"kind":"npm","packageName":"paseo-agentbox","pluginPath":"."}' ;;
      registry) identity='{"kind":"npm","packageName":"paseo-agentbox","pluginPath":".","registry":{"url":"https://example.com","id":"agentbox"}}' ;;
      git) identity='{"kind":"git","remote":"https://example.com/x.git","pluginPath":"."}' ;;
    esac
    printf '[{"id":"agentbox","installation":{"identity":%s,"currentRevision":"%s"}}]\\n' "$identity" "$have"; exit 0 ;;
esac
to='' check='' yes=''
while [ $# -gt 0 ]; do
  case "$1" in --version) to=$2; shift ;; --check) check=1 ;; --yes) yes=1 ;; esac
  shift
done
if [ $kind = registry ]; then
  [ -z "$to" ] || { echo '[{"id":"agentbox","outcome":"error","error":"Registry updates use only the reviewed registry pin"}]'; exit 1; }
  [ -n "$check$yes" ] || { echo 'Error: Confirmation required; rerun with --yes.' >&2; exit 1; }
  to=$(cat '${f("offered")}')
fi
outcome=update
[ "$to" != "$have" ] || outcome=current
if [ -z "$check" ] && [ $outcome = update ]; then
  [ ! -e '${f("plugin-update-fails")}' ] || { printf '%s\\n' '[{"id":"agentbox","outcome":"error","error":"npm said \\u001b[31mno\\nETARGET"}]'; exit 1; }
  [ ! -e '${f("plugin-slow")}' ] || { touch '${f("plugin-updating")}'; sleep 1; }
  [ ! -e '${f("plugin-becomes")}' ] || to=$(cat '${f("plugin-becomes")}')
  printf %s "$to" > '${f("plugin-version")}'
  outcome=updated
fi
printf '[{"id":"agentbox","outcome":"%s","target":{"kind":"npm","version":"%s"}}]\\n' $outcome "$to"
`,
  );
  executable(
    join(standIns, "npm"),
    `#!/bin/sh
printf 'npm %s\\n' "$*" >> '${f("calls.log")}'
case "$1" in
  view)
    spec=\${2#paseo-agentbox@}
    [ "$spec" != latest ] || spec=$(cat '${f("latest")}')
    [ -f "${f("registry")}/$spec.tgz" ] || { echo "npm error 404 No match found for version $spec" >&2; exit 1; }
    printf '"%s"\\n' "$spec" ;;
  pack)
    while [ $# -gt 1 ]; do [ "$1" != --pack-destination ] || to=$2; shift; done
    cp "${f("registry")}/\${1#paseo-agentbox@}.tgz" "$to/" ;;
  install) while [ $# -gt 1 ]; do [ "$1" != --prefix ] || to=$2; shift; done
    [ ! -e '${f("on-install")}' ] || . '${f("on-install")}'
    cp -R '${f("fresh-paseo")}/.' "$to/" ;;
esac
`,
  );
  // The n-th mv or systemctl after the update's journal is there fails, or ends the setup by a signal first.
  const fault = `if [ -e '${f("fault")}' ] && [ -e '${join(libDir(m), "update", "changing")}' ]; then
  read -r at how < '${f("fault")}'
  if [ "$at" = 1 ]; then
    rm '${f("fault")}'; printf '%s\\n' "$0 $*" > '${f("fault-hit")}'
    [ "$how" != fail ] || exit 1
    kill -"$how" $PPID
  else
    printf '%s %s\\n' $((at - 1)) "$how" > '${f("fault")}'
  fi
fi
`;
  executable(join(standIns, "mv"), `#!/bin/sh\n${fault}exec /usr/bin/mv "$@"\n`);
  const systemctl = join(standIns, "systemctl");
  writeFileSync(systemctl, readFileSync(systemctl, "utf8").replace("#!/bin/sh\n", `#!/bin/sh\n${fault}`));
  const on = await run(m, join(pluginAt(join(m.dir, "plugin"), OLD), "box-mode", "setup.sh"), onArgs(m));
  assert.equal(on.status, 0, on.stderr);
  publish(m, NEW);
  return m;
}

/** A host in box mode the cases of a lane share, one after the other: `on` takes seconds, a copy of its folder none. */
class Lane {
  private readonly made: Promise<Machine>;
  private readonly saved = installDir("b170-saved-");
  constructor(change?: (plugin: string) => void) {
    this.made = inBoxMode().then((m) => {
      if (change) publish(m, NEW, change);
      this.copy(m.dir, this.saved);
      return m;
    });
  }
  private copy(from: string, to: string): void {
    const r = spawnSync("sh", ["-c", 'rm -rf -- "$2" && cp -a -- "$1" "$2"', "sh", from, to], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
  /** The host as `on` left it, with NEW published as `change` makes it (when the lane did not already). */
  async fresh(change?: (plugin: string) => void): Promise<Machine> {
    const m = await this.made;
    this.copy(this.saved, m.dir);
    if (change) publish(m, NEW, change);
    return m;
  }
}

/** Everything `update` may change on the host, by path. */
function hostFiles(m: Machine): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (path === join(libDir(m), "state", "home")) continue;
      if (!entry.isSymbolicLink()) files[`mode of ${path}`] = (statSync(path).mode & 0o7777).toString(8);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files[path] = sha256(path);
    }
  };
  walk(libDir(m));
  walk(unitsDir(m));
  walk(m.server);
  return files;
}
const lefts = (m: Machine) =>
  [join(libDir(m), "update"), join(m.user, ".npm-global", ".box-mode-update")].filter(existsSync);
const hostVersion = (m: Machine) => [
  readFileSync(join(libDir(m), "box-mode", "version-marker"), "utf8"),
  readFileSync(join(libDir(m), "state", "version"), "utf8").trim(),
];
/** Calls that change what runs, since call `from`. */
const changes = (m: Machine, from = 0) =>
  m
    .calls()
    .slice(from)
    .filter((call) => /systemctl --user (start|stop|enable|disable|daemon-reload)|podman (stop|rm)|chown/.test(call));

/**
 * Makes `m`'s Paseo one that came through its update button, so the files `on` kept fit it no more, and the same Paseo,
 * unpatched and with the server in the CLI, what npm gives. Returns the CLI's folder.
 */
function throughButton(m: Machine): string {
  const cli = join(dirname(m.server), "cli");
  const version = "0.24.1";
  const fresh = join(m.dir, "fresh-paseo", "lib", "node_modules", "@getpaseo", "cli");
  cpSync(cli, fresh, { recursive: true });
  const nested = join(fresh, "node_modules", "@getpaseo", "server");
  cpSync(m.server, nested, { recursive: true });
  cpSync(join(libDir(m), "state", "patch-backup"), join(nested, "dist", "server"), { recursive: true });
  for (const dir of [cli, fresh, nested]) {
    const file = join(dir, "package.json");
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), version }));
  }
  appendFileSync(join(m.server, "dist", "server", PATCHED_FILES[1]!), "\n// a newer Paseo\n");
  return cli;
}

/**
 * Has `m`'s user install Paseo anew by hand (`npm install -g @getpaseo/cli`): a newer one takes the place of the patched
 * one, not patched and with the server in the CLI. Returns the server's folder.
 */
function reinstalled(m: Machine): string {
  const cli = throughButton(m);
  for (const old of [cli, m.server]) rmSync(old, { recursive: true });
  cpSync(join(m.dir, "fresh-paseo", "lib", "node_modules", "@getpaseo", "cli"), cli, { recursive: true });
  return join(cli, "node_modules", "@getpaseo", "server");
}
/** `plugin`'s patch fits no Paseo there is, as one of before a change in Paseo. */
const misfit = (plugin: string) =>
  writeFileSync(
    join(plugin, "box-mode", "apply-patch.mjs"),
    `console.log("MISFIT server/workspace-service-port-allocator.js: anchor not found");process.exit(1);\n`,
  );
const patchedIn = (server: string) =>
  PATCHED_FILES.map((file) => readFileSync(join(server, "dist", "server", file), "utf8"));

/** The lanes run side by side, each with a host of its own; the cases of one follow each other. */
test("setup B170: update", { concurrency: 4 }, async (t) => {
  const lanes = new Map<string, [string, () => Promise<void>][]>();
  let current = "";
  const lane = (name: string) => void lanes.set((current = name), []);
  const it = (name: string, body: () => Promise<void>) => void lanes.get(current)!.push([name, body]);

  lane("the way through");
  const plain = new Lane();

  it("brings the host's files and the plugin to npm's latest, the daemon started anew, nothing in PASEO_HOME touched and no box", async () => {
    const m = await plain.fresh();
    const before = { config: config(m), paseo: patchedTexts(m), calls: m.calls().length };
    const dropIn = join(unitsDir(m), "paseo-box-updater.service.d", "nightly.conf");
    mkdirSync(dirname(dropIn));
    writeFileSync(dropIn, "[Service]\n");
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      /^Box mode is updated from 1\.7\.0-rc\.1 to 1\.7\.0-rc\.2: the daemon runs, and your chats, settings and boxes are as they were\. Where the Boxes tab offers Update\.\.\., there is a new image for a box\.$/m,
    );
    assert.doesNotMatch(r.stdout, /net-guard\.sh/);
    assert.deepEqual(hostVersion(m), [NEW, NEW]);
    assert.equal(read(m, "plugin-version"), NEW);
    assert.equal(config(m), before.config);
    assert.deepEqual(patchedTexts(m), before.paseo);
    assert.equal(readFileSync(dropIn, "utf8"), "[Service]\n");
    assert.deepEqual(changes(m, before.calls), [
      "systemctl --user stop paseo-box-podman.socket paseo-box-podman.service paseo-box-updater.socket paseo-box-updater.service paseo-box-daemon.service",
      "systemctl --user daemon-reload",
      "systemctl --user enable --now paseo-box-podman.socket paseo-box-updater.socket paseo-box-daemon.service",
    ]);
    assert.deepEqual(lefts(m), []);
    // Again: nothing to do, no call that changes anything.
    const files = hostFiles(m);
    const calls = m.calls().length;
    const again = await update(m);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /^Box mode is up to date: .* 1\.7\.0-rc\.2; nothing was changed\.$/m);
    assert.deepEqual(hostFiles(m), files);
    assert.deepEqual(changes(m, calls), []);
    assert.equal(
      m
        .calls()
        .slice(calls)
        .some((call) => call.startsWith("npm pack")),
      false,
    );
    note(m, "net-guard-off", "");
    const off = await run(m, libSetup(m), ["off"]);
    assert.equal(off.status, 0, off.stderr);
    assert.equal(existsSync(join(libDir(m), "box-mode")), false);
  });

  it("a plugin from Paseo's plugin directory goes to the version the directory offers, without --version", async () => {
    const m = await plain.fresh();
    note(m, "plugin-kind", "registry");
    note(m, "latest", "9.9.9");
    const refused = await update(m, ["--version", NEW]);
    assert.equal(refused.status, REFUSED);
    assert.match(
      refused.stderr,
      /plugin directory, where Paseo takes only the version the directory offers; run update without --version; nothing was changed\.$/m,
    );
    const calls = m.calls().length;
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(hostVersion(m), [NEW, NEW]);
    assert.equal(read(m, "plugin-version"), NEW);
    const paseo = m
      .calls()
      .slice(calls)
      .filter((call) => call.startsWith("paseo plugin update"));
    assert.deepEqual(paseo, [
      "paseo plugin update agentbox --check --json",
      "paseo plugin update agentbox --yes --json",
    ]);
  });

  it("a plugin directory that names another version meanwhile: the plugin is not at the host files' version, and everything goes back", async () => {
    const m = await plain.fresh();
    note(m, "plugin-kind", "registry");
    note(m, "plugin-becomes", "1.7.0");
    const files = hostFiles(m);
    const r = await update(m);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /after its update the plugin has version 1\.7\.0, not 1\.7\.0-rc\.2/);
    assert.match(r.stderr, /version 1\.7\.0-rc\.1 of the host's files is back, and the daemon runs with it\.$/m);
    assert.deepEqual(hostFiles(m), files);
  });

  it("the plugin was updated in the app: only the host's files change; host files that are new already: only the plugin", async () => {
    const m = await plain.fresh();
    note(m, "plugin-version", NEW);
    let calls = m.calls().length;
    const applied = () =>
      m
        .calls()
        .slice(calls)
        .filter((call) => call.startsWith("paseo plugin update") && !call.includes("--check"));
    assert.equal((await update(m)).status, 0);
    assert.deepEqual(hostVersion(m), [NEW, NEW]);
    assert.deepEqual(applied(), []);
    note(m, "plugin-version", OLD);
    calls = m.calls().length;
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(applied(), [`paseo plugin update agentbox --version ${NEW} --json`]);
    assert.deepEqual(changes(m, calls), []);
    assert.equal(read(m, "plugin-version"), NEW);
  });

  it("names the network guard's root step when its script changed", async () => {
    const m = await plain.fresh((plugin) => appendFileSync(join(plugin, "box-mode", "net-guard.sh"), "\n# new\n"));
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      /^The network guard changed in this version: run sudo .*\/box-mode\/net-guard\.sh on --user /m,
    );
  });

  lane("the checks");
  const checks = new Lane();
  const refusals: [string, RegExp, (m: Machine) => string[] | void, ((plugin: string) => void)?][] = [
    [
      "an older version",
      /version 1\.6\.9 is older than the 1\.7\.0-rc\.1 of the host's files/,
      (m) => (publish(m, "1.6.9"), ["--version", "1.6.9"]),
    ],
    [
      "a version npm does not have",
      /npm names no version 1\.8\.0 of paseo-agentbox \(npm error 404/,
      () => ["--version", "1.8.0"],
    ],
    ["a version that is none", /the version after --version is not one like/, () => ["--version", "../x"]],
    [
      "a plugin newer than what is offered",
      /the plugin has version 2\.0\.0, newer than the 1\.7\.0-rc\.2 npm offers/,
      (m) => note(m, "plugin-version", "2.0.0"),
    ],
    [
      "a plugin from Git",
      /not installed from npm or Paseo's plugin directory .*run setup\.sh off, .* stay behind in a folder beside PASEO_HOME/,
      (m) => note(m, "plugin-kind", "git"),
    ],
    [
      "a state without on's arguments",
      /did not note what update needs .*run setup\.sh off, .* stay behind/,
      (m) => rmSync(join(libDir(m), "state", "args")),
    ],
    [
      "a unit changed by hand",
      /the unit .*paseo-box-updater\.service was changed by hand.*drop-in/,
      (m) => appendFileSync(join(unitsDir(m), "paseo-box-updater.service"), "# mine\n"),
    ],
    [
      "a daemon that does not answer",
      /Paseo does not say which version of the plugin it has \(Error: Daemon is not running\)/,
      (m) => note(m, "daemon-silent", ""),
    ],
    ["a daemon that does not run", /paseo-box-daemon\.service does not run/, (m) => note(m, "daemon-fails", "")],
    [
      "a config the starter would refuse",
      /box mode would not start again with Paseo's config as it is now.*copilot/,
      (m) => {
        const file = join(m.paseoHome, "config.json");
        const read = JSON.parse(readFileSync(file, "utf8")) as { agents: { providers: Record<string, object> } };
        read.agents.providers.copilot = { enabled: true };
        writeFileSync(file, JSON.stringify(read));
      },
    ],
    [
      "a version that needs a newer Paseo",
      /version 1\.7\.0-rc\.2 of the plugin needs Paseo 99\.0\.0 or later; update Paseo first/,
      (m) => {
        const file = join(m.server, "package.json");
        writeFileSync(
          file,
          JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), version: "0.24.1" }),
        );
      },
      (plugin) => writeFileSync(join(plugin, "paseo-plugin.json"), '{"requirements":{"paseo":">=99.0.0"}}'),
    ],
    [
      "a kernel without Landlock",
      /needs Landlock in the kernel/,
      (m) => writeFileSync(join(m.env.BOX_MODE_SYS_ROOT!, "sys/kernel/security/lsm"), "capability\n"),
    ],
    [
      "an mv that cannot swap",
      /mv cannot swap two folders/,
      (m) =>
        executable(
          join(m.dir, "stand-ins", "mv"),
          `#!/bin/sh\ncase " $* " in *' --exchange '*) exit 1 ;; esac\nexec /usr/bin/mv "$@"\n`,
        ),
    ],
    [
      "a download that is another version",
      /npm's paseo-agentbox 1\.7\.0-rc\.2 is not laid out as it should be/,
      () => {},
      (plugin) => writeFileSync(join(plugin, "package.json"), '{"name":"paseo-agentbox","version":"1.7.0"}'),
    ],
    [
      "a patch that does not fit Paseo",
      /the box mode patch of 1\.7\.0-rc\.2 does not fit the installed Paseo/,
      () => {},
      (plugin) => {
        writeFileSync(join(plugin, "box-mode", "allocator-sha256.txt"), "");
        writeFileSync(join(plugin, "box-mode", "apply-patch.mjs"), "process.exit(1);\n");
      },
    ],
    [
      "a patched allocator the new version does not list",
      /Paseo patched anew has a port allocator this version does not know/,
      () => {},
      (plugin) => writeFileSync(join(plugin, "box-mode", "allocator-sha256.txt"), ""),
    ],
  ];
  for (const [what, sentence, change, inPackage] of refusals)
    it(`${what} is refused with its sentence, nothing changed, the daemon not touched`, async () => {
      const m = await checks.fresh(inPackage);
      const args = change(m) ?? [];
      const files = hostFiles(m);
      const calls = m.calls().length;
      const r = await update(m, args);
      assert.equal(r.status, REFUSED, r.stdout + r.stderr);
      assert.match(r.stderr, sentence);
      assert.match(r.stderr, /; nothing was changed\.$/m);
      assert.deepEqual(hostFiles(m), files);
      assert.deepEqual(changes(m, calls), []);
      assert.deepEqual(lefts(m), []);
    });

  it("what the boxes' user has Paseo say chooses no version, no path and no code", async () => {
    const m = await checks.fresh();
    note(m, "plugin-kind", "registry");
    const files = hostFiles(m);
    for (const offered of [
      "../../evil",
      "1.7.0-rc.2 --registry=http://192.0.2.1",
      "$(touch pwned)",
      "latest",
      "1.0.0",
    ]) {
      note(m, "offered", offered);
      const r = await update(m);
      assert.equal(r.status, REFUSED, `${offered}: ${r.stdout}${r.stderr}`);
    }
    note(m, "plugin-says", '[{"id":"agentbox","installation":{"identity":"x\\u001b[2J"}}]\nDone\u001b[2J\u0007');
    const r = await update(m);
    assert.equal(r.status, REFUSED);

    assert.doesNotMatch(r.stdout + r.stderr, /[\u0000-\u0009\u000b-\u001f]/);
    assert.deepEqual(hostFiles(m), files);
    assert.equal(
      m.calls().some((call) => call.startsWith("npm")),
      false,
    );
  });

  it("a setup.sh that runs keeps every other one out", async () => {
    const m = await checks.fresh();
    const held = spawn("flock", [m.user, "sh", "-c", "echo held; read x"], { stdio: ["pipe", "pipe", "inherit"] });
    await new Promise((resolve) => held.stdout.once("data", resolve));
    for (const how of ["update", "off"]) {
      const r = await run(m, libSetup(m), [how]);
      assert.equal(r.status, REFUSED);
      assert.match(r.stderr, /another setup\.sh runs; nothing was changed/);
    }
    held.stdin.end();
  });

  const unpatched = join(import.meta.dirname, "..", "node_modules", "@getpaseo", "server");
  it("a new patch with the files from before the old one: Paseo gets it, and off puts the unpatched files back", async () => {
    const m = await checks.fresh((plugin) => newPatch(plugin, unpatched));
    const backup = join(libDir(m), "state", "patch-backup");
    const original = PATCHED_FILES.map((file) => readFileSync(join(backup, file), "utf8"));
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    assert.match(patchedTexts(m)[0]!, /BOX-MODE PATCH NEW/);
    assert.deepEqual(lefts(m), []);
    const off = await run(m, libSetup(m), ["off"]);
    assert.equal(off.status, 0, off.stderr);
    assert.deepEqual(patchedTexts(m), original);
  });

  it("a new patch after Paseo came through its update button: the same Paseo fresh from npm is patched and swapped in, and off works", async () => {
    const m = await checks.fresh((plugin) => newPatch(plugin, unpatched));
    const cli = throughButton(m);
    const nested = join(
      m.dir,
      "fresh-paseo",
      "lib",
      "node_modules",
      "@getpaseo",
      "cli",
      "node_modules",
      "@getpaseo",
      "server",
    );
    const original = PATCHED_FILES.map((file) => readFileSync(join(nested, "dist", "server", file), "utf8"));
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    const server = join(cli, "node_modules", "@getpaseo", "server");
    assert.match(readFileSync(allocatorOf(server), "utf8"), /BOX-MODE PATCH NEW/);
    assert.deepEqual(lefts(m), []);
    const off = await run(m, libSetup(m), ["off"]);
    assert.equal(off.status, 0, off.stderr);
    assert.deepEqual(
      PATCHED_FILES.map((file) => readFileSync(join(server, "dist", "server", file), "utf8")),
      original,
    );
  });

  it("Paseo installed anew by hand, with nothing newer in npm: it is patched again, whether the daemon still runs or not, and on says how", async () => {
    for (const down of [false, true]) {
      const m = await checks.fresh();
      publish(m, OLD);
      note(m, "latest", OLD);
      const server = reinstalled(m);
      const original = patchedIn(server);
      if (down) for (const name of ["daemon-down", "daemon-silent"]) note(m, name, "");
      const on = await run(m, join(m.dir, "plugin", "box-mode", "setup.sh"), onArgs(m));
      assert.equal(on.status, 0, on.stderr);
      assert.match(
        on.stdout,
        /^Box mode is set up already \(.*\); nothing was changed\.\nPaseo was installed anew since and is not patched for box mode; run \S+\/box-mode\/setup\.sh update\.$/m,
      );
      const calls = m.calls().length;
      const r = await update(m);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^Paseo is patched for box mode again: the daemon runs, /m);
      assert.match(readFileSync(allocatorOf(server), "utf8"), /BOX-MODE PATCH/);
      assert.deepEqual(hostVersion(m), [OLD, OLD]);
      assert.deepEqual(lefts(m), []);
      assert.equal(
        m
          .calls()
          .slice(calls)
          .some((call) => call.startsWith("paseo plugin update") && !call.includes("--check")),
        false,
      );
      const off = await run(m, libSetup(m), ["off"]);
      assert.equal(off.status, 0, off.stderr);
      assert.deepEqual(patchedIn(server), original);
    }
  });

  it("a newer Paseo installed by hand that this version's patch does not fit, and the daemon down: update names --version, and with a version that fits it goes on", async () => {
    const m = await checks.fresh();
    publish(m, OLD, misfit);
    const server = reinstalled(m);
    note(m, "daemon-down", "");
    note(m, "daemon-silent", "");
    const calls = m.calls().length;
    const old = await update(m, ["--version", "1.6.0"]);
    assert.equal(old.status, REFUSED);
    assert.match(
      old.stderr,
      /version 1\.6\.0 is older than the 1\.7\.0-rc\.1 of the host's files, and update never goes back/,
    );
    const mayFit =
      /^Box mode setup: a newer version of paseo-agentbox may fit this Paseo: run \S+\/box-mode\/setup\.sh update --version <x\.y\.z> with that version\. A plugin from a Git source or a folder takes none that way: run setup\.sh off, .*\.$/m;
    note(m, "on-install", 'echo "npm error network" >&2; exit 1\n');
    const offline = await update(m);
    assert.equal(offline.status, REFUSED);
    assert.match(offline.stderr, /npm could not install Paseo/);
    assert.doesNotMatch(offline.stderr, mayFit);
    rmSync(join(m.dir, "on-install"));
    const r = await update(m);
    assert.equal(r.status, REFUSED);
    assert.match(r.stderr, mayFit);
    assert.deepEqual(changes(m, calls), []);
    // Paseo's CLI has an answer again once the daemon runs.
    const cli = join(m.dir, "plugin-cli");
    writeFileSync(cli, readFileSync(cli, "utf8").replaceAll("daemon-silent", "daemon-down"));
    const newer = await update(m, ["--version", NEW]);
    assert.equal(newer.status, 0, newer.stderr);
    assert.match(newer.stdout, /Checking first; paseo-box-daemon\.service does not run\.$/m);
    assert.match(readFileSync(allocatorOf(server), "utf8"), /BOX-MODE PATCH/);
    assert.deepEqual([hostVersion(m), read(m, "plugin-version")], [[NEW, NEW], NEW]);
  });

  it("Paseo installed anew by hand is patched again whatever the plugin is: one from Git, or newer than npm's latest", async () => {
    for (const [name, text] of [
      ["plugin-kind", "git"],
      ["plugin-version", "1.7.0"],
    ] as const) {
      const m = await checks.fresh();
      publish(m, OLD);
      const server = reinstalled(m);
      note(m, name, text);
      const r = await update(m);
      assert.equal(r.status, 0, r.stderr);
      assert.match(readFileSync(allocatorOf(server), "utf8"), /BOX-MODE PATCH/, name);
      assert.deepEqual([hostVersion(m), read(m, name)], [[OLD, OLD], text]);
    }
  });

  it("the plugin was updated in the app to one with a new patch: on says nothing of a Paseo installed anew", async () => {
    const m = await checks.fresh();
    rmSync(join(m.dir, "plugin"), { recursive: true });
    pluginAt(join(m.dir, "plugin"), NEW, (plugin) => newPatch(plugin, unpatched));
    const on = await run(m, join(m.dir, "plugin", "box-mode", "setup.sh"), onArgs(m));
    assert.match(on.stdout, /^Box mode is set up already \(.*\); nothing was changed\.\n$/);
  });

  it("an update that was cut off is not put back in a shell without your systemd, which off and update name", async () => {
    const m = await checks.fresh();
    note(m, "fault", "5 KILL");
    assert.notEqual((await update(m)).status, 0);
    const files = hostFiles(m);
    note(m, "no-bus", "");
    for (const how of ["off", "update"]) {
      const r = await run(m, libSetup(m), [how]);
      assert.equal(r.status, REFUSED);
      assert.match(r.stderr, /this shell does not reach your user's systemd .*; nothing was changed\.$/m);
      assert.deepEqual(hostFiles(m), files);
    }
    rmSync(join(m.dir, "no-bus"));
    const off = await run(m, libSetup(m), ["off"]);
    assert.equal(off.status, 0, off.stderr);
  });

  it("Paseo installed anew by hand, with a newer version in npm: one update brings that and the patch", async () => {
    const m = await checks.fresh();
    const server = reinstalled(m);
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(allocatorOf(server), "utf8"), /BOX-MODE PATCH/);
    assert.deepEqual(hostVersion(m), [NEW, NEW]);
    assert.equal(read(m, "plugin-version"), NEW);
  });

  it("Paseo's update button pressed while update checks: the newer Paseo stays, and the old version is back", async () => {
    const m = await checks.fresh((plugin) => newPatch(plugin, unpatched));
    const cli = throughButton(m);
    note(
      m,
      "on-install",
      `cp -a '${cli}' '${cli}.new'; touch '${cli}.new/newer'; mv -T --exchange '${cli}.new' '${cli}'; rm -r '${cli}.new'\n`,
    );
    const r = await update(m);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Paseo was updated while update checked; run update again\./);
    assert.ok(existsSync(join(cli, "newer")));
    assert.deepEqual(hostVersion(m), [OLD, OLD]);
    assert.deepEqual(lefts(m), []);
  });

  it("an update cut off, and Paseo gone since: the next update still puts the host's files back", async () => {
    const m = await checks.fresh((plugin) => newPatch(plugin, unpatched));
    note(m, "fault", "1 KILL");
    assert.notEqual((await update(m)).status, 0);
    renameSync(m.server, `${m.server}-gone`);
    const r = await update(m);
    assert.notEqual(r.status, 0);
    assert.equal(existsSync(join(libDir(m), "update", "changing")), false, r.stderr);
    assert.deepEqual(hostVersion(m), [OLD, OLD]);
  });

  it("a Paseo npm cannot give is refused, nothing changed", async () => {
    const m = await checks.fresh((plugin) => newPatch(plugin, unpatched));
    throughButton(m);
    note(m, "on-install", "echo 'npm error network' >&2; exit 1\n");
    const files = hostFiles(m);
    const calls = m.calls().length;
    const r = await update(m);
    assert.equal(r.status, REFUSED, r.stderr);
    assert.match(r.stderr, /npm could not install Paseo 0\.24\.1 .*; nothing was changed\.$/m);
    assert.deepEqual(hostFiles(m), files);
    assert.deepEqual(changes(m, calls), []);
    assert.deepEqual(lefts(m), []);
  });

  it("a plugin the boxes' user wrote into PASEO_HOME neither runs nor names a version", async () => {
    const m = await checks.fresh();
    const planted = pluginAt(join(m.paseoHome, "plugins", "agentbox"), "9.9.9");
    const ran = join(m.dir, "planted-ran");
    for (const name of ["setup.sh", "setup-update.sh", "checks.sh", "paseo-cli.sh"])
      writeFileSync(join(planted, "box-mode", name), `touch '${ran}'\n`);
    writeFileSync(join(m.paseoHome, ".npmrc"), "registry=http://192.0.2.1/\n");
    const r = await update(m);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(hostVersion(m), [NEW, NEW]);
    assert.equal(existsSync(ran), false);
  });

  for (const how of ["SIGTERM", "SIGKILL", "a closed output"] as const)
    it(`${how} while Paseo updates the plugin: the old version is back${how === "SIGKILL" ? " after the next off" : ""}`, async () => {
      const m = await checks.fresh();
      note(m, "plugin-slow", "");
      // With its output closed, setup meets that at its next line: the one that says the plugin's update failed.
      if (how === "a closed output") note(m, "plugin-becomes", OLD);
      const files = hostFiles(m);
      const r = await run(m, libSetup(m), ["update"], {}, (child) => {
        const timer = setInterval(() => {
          if (!existsSync(join(m.dir, "plugin-updating"))) return;
          clearInterval(timer);
          if (how !== "a closed output") return void child.kill(how);
          child.stdout.destroy();
          child.stderr.destroy();
        }, 20);
        child.on("exit", () => clearInterval(timer));
      });
      assert.notEqual(r.status, 0);
      if (how === "SIGKILL") {
        // Paseo's update runs on without setup: its end, before this machine's folder goes to the next case.
        await until(() => read(m, "plugin-version") === NEW, "the update of the plugin ended");
        note(m, "net-guard-off", "");
        const off = await run(m, libSetup(m), ["off"]);
        assert.equal(off.status, 0, off.stderr);
        assert.equal(existsSync(join(libDir(m), "box-mode")), false);
        return;
      }
      assert.deepEqual(hostFiles(m), files);
      assert.deepEqual(lefts(m), []);
      assert.match(changes(m).at(-1)!, /enable --now .*paseo-box-daemon\.service$/);
    });

  it("a plugin update that fails puts everything back and says why in one plain line", async () => {
    const m = await checks.fresh();
    note(m, "plugin-update-fails", "");
    const files = hostFiles(m);
    const r = await update(m);
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /^Box mode setup: after its update the plugin has version 1\.7\.0-rc\.1, not 1\.7\.0-rc\.2 \(ETARGET\)\.$/m,
    );
    assert.match(r.stderr, /failed at: update the plugin\. Putting everything back\./);
    assert.match(r.stderr, /is back, and the daemon runs with it\.$/m);
    assert.deepEqual(hostFiles(m), files);
    assert.deepEqual(lefts(m), []);
    assert.match(changes(m).at(-1)!, /enable --now .*paseo-box-daemon\.service$/);
  });

  // Every step that changes the host fails, or a signal comes in it, with a new patch, so every kind of step is there.
  const STEPS = 12;
  const patching = (plugin: string) => newPatch(plugin, unpatched);
  for (const how of ["fail", "TERM", "KILL"]) {
    lane(how);
    const faults = new Lane(patching);
    for (let at = 1; at <= STEPS; at++)
      it(`${how} at change ${at} leaves the old version whole${how === "KILL" ? " after the next off or update" : ", its daemon running"}`, async () => {
        const m = await faults.fresh();
        const files = hostFiles(m);
        note(m, "fault", `${at} ${how}`);
        const r = await update(m);
        if (!existsSync(join(m.dir, "fault-hit"))) {
          assert.equal(r.status, 0, r.stderr);
          assert.ok(at > 8, `only ${at - 1} steps to fail at`);
          return;
        }
        assert.notEqual(r.status, 0, read(m, "fault-hit"));
        if (how === "KILL") {
          assert.ok(existsSync(join(libDir(m), "update", "changing")));
          const next = at % 2 === 0 ? "off" : "update";
          if (next === "off") note(m, "net-guard-off", "");
          const after = await run(m, libSetup(m), [next]);
          assert.equal(after.status, 0, `${read(m, "fault-hit")}: ${after.stderr}`);
          assert.match(after.stdout, /^An update was cut off; putting everything back/m);
          if (next === "update") assert.deepEqual(hostVersion(m), [NEW, NEW]);
          else assert.equal(existsSync(join(libDir(m), "box-mode")), false);
        } else {
          assert.match(r.stderr, /version 1\.7\.0-rc\.1 of the host's files is back, and the daemon runs with it\.$/m);
          assert.deepEqual(hostFiles(m), files, read(m, "fault-hit"));
          assert.match(changes(m).at(-1)!, /enable --now .*paseo-box-daemon\.service$/);
        }
        assert.deepEqual(lefts(m), []);
      });
  }

  await Promise.all(
    [...lanes].map(([name, cases]) =>
      t.test(name, async (part) => {
        for (const [what, body] of cases) await part.test(what, body);
      }),
    ),
  );
});

test("setup B170: versions are compared as semver does, and only exact ones are taken", () => {
  const ordered = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.10.0",
  ];
  for (let i = 0; i < ordered.length; i++)
    for (let j = 0; j < ordered.length; j++)
      assert.equal(Math.sign(compareExact(ordered[i]!, ordered[j]!)), Math.sign(i - j), `${ordered[i]} ${ordered[j]}`);
  for (const no of [
    "1.0",
    "v1.0.0",
    "01.0.0",
    "1.0.0-01",
    "1.0.0+x",
    "1.0.0\n",
    "latest",
    "",
    `1.0.0-${"a".repeat(80)}`,
    1,
    null,
    ["1.0.0"],
  ])
    assert.equal(exactVersion(no), undefined, JSON.stringify(no));
  assert.equal(answer("package", '{"name":"other","version":"1.0.0"}'), undefined);
  assert.equal(plainLine("one\n\u001b[31mtwo\u0007\u202e x\n\n"), "two   x");
});

test("setup: update takes and refuses the same Paseo as Paseo's own check, a nightly as its release", () => {
  const manifest = readFileSync(join(import.meta.dirname, "..", "paseo-plugin.json"), "utf8");
  const { requirements } = JSON.parse(manifest) as { requirements: { paseo: string } };
  const taken = (version: string) => {
    try {
      assertPluginCompatibility({ id: "agentbox", requirements, version, runtime: "daemon" });
      return true;
    } catch {
      return false;
    }
  };
  const versions = [
    "0.22.4",
    "0.22.5-nightly.20261227.1",
    "0.23.0-nightly.20261228.1",
    FLOOR,
    "0.23.1",
    "0.23.1-nightly.20261230.1",
  ];
  assert.deepEqual(versions.map(taken), [false, false, true, true, true, true]);
  for (const version of versions)
    assert.equal(answer("requires", manifest, version), taken(version) ? "" : "0.23.0 or later", version);
});
