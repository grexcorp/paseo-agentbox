// box-mode/neutral-start.sh, the step of box mode's setup (box-mode/setup.sh) that writes the plugin's own starter and
// its neutral start file into the plugin's data folder in PASEO_HOME before the daemon's first start in box mode: box
// mode's guard (box-mode/no-host-start) runs every start without the plugin's hook through that file, and without it
// ends with 78. The text comes from server/own-starter.ts itself (neutral-start.mjs, built with the esbuild of Paseo's
// server), so setup and plugin write the same.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultDataDir } from "../server/data-dir";
import {
  HOST_GUARD_FILE,
  NEUTRAL_START_FILE,
  neutralStartScript,
  OWN_STARTER_FILE,
  OWN_STARTER_SENTENCES,
  OWN_STARTER_SOURCE,
  wrapEnvNames,
} from "../server/own-starter";
import { NET_GUARD_PATHS, netGuardRuns } from "../server/net-guard-reader.mjs";
import { nodeFolder } from "./box-fixtures";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "box-mode", "neutral-start.sh");
const GUARD = join(ROOT, "box-mode", HOST_GUARD_FILE);
/** Paseo's server as setup.sh finds it beside Paseo's CLI; here the one the repo installs. */
const SERVER = join(ROOT, "node_modules", "@getpaseo", "server");

interface Place {
  dir: string;
  home: string;
  data: string;
  podman: string;
}

/** A PASEO_HOME as setup finds it (no plugin data folder yet) and a stand-in Podman (test/fixtures/podman-exec.mjs). */
function place(): Place {
  const dir = mkdtempSync(join(tmpdir(), "b107-neutral-"));
  const home = join(dir, "home");
  mkdirSync(home);
  const podman = join(dir, "podman");
  copyFileSync(join(import.meta.dirname, "fixtures", "podman-exec.mjs"), podman);
  chmodSync(podman, 0o755);
  return { dir, home, data: defaultDataDir({ PASEO_HOME: home }), podman };
}

function run(p: Place, how: "on" | "check", over: { server?: string; node?: string } = {}) {
  const args = [how, "--home", p.home, "--node", over.node ?? process.execPath, "--podman", p.podman];
  return spawnSync("sh", [SCRIPT, process.execPath, over.server ?? SERVER, ...args], {
    encoding: "utf8",
    timeout: 60_000,
  });
}

const mode = (path: string) => statSync(path).mode & 0o777;

test("neutral start: setup's on writes the own starter and the neutral start file (0600, in a 0700 data folder) with the text the plugin writes in box mode", () => {
  const p = place();
  const r = run(p, "on");
  assert.equal(r.status, 0, r.stderr);
  const neutral = join(p.data, NEUTRAL_START_FILE);
  const starter = join(p.data, OWN_STARTER_FILE);
  assert.equal(readFileSync(starter, "utf8"), OWN_STARTER_SOURCE);
  // The neutral box's wrap as the plugin's `writeNeutralStart` makes it in box mode (test/launch-wrap.test.ts, LW3):
  // the daemon's environment holds no badge, and Podman reaches the host user's service (`--container-host`).
  const wrap: [string, ...string[]] = [
    process.execPath,
    starter,
    "--podman",
    p.podman,
    "--container",
    "paseo-agentbox-none",
    "--state",
    join(p.data, "boxes", "none"),
    "--workdir",
    "/home/node",
    ...wrapEnvNames({}, {})!.flatMap((name) => ["--env", name]),
    "--container-host",
    "--net-guard-running",
    NET_GUARD_PATHS.running,
    "--net-guard-rules",
    NET_GUARD_PATHS.rules,
    "--net-guard-uid-map",
    NET_GUARD_PATHS.uidMap,
    "--",
  ];
  assert.equal(readFileSync(neutral, "utf8"), neutralStartScript(wrap));
  assert.equal(mode(neutral), 0o600);
  assert.equal(mode(starter), 0o600);
  assert.equal(mode(p.data), 0o700);
  assert.deepEqual(readdirSync(p.data).sort(), [NEUTRAL_START_FILE, OWN_STARTER_FILE].sort(), "no file left over");
});

test("neutral start: on writes over the files a run before left, and check writes nothing", () => {
  const p = place();
  const checked = run(p, "check");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.stdout, "");
  assert.equal(existsSync(join(p.home, "plugin-data")), false);
  mkdirSync(p.data, { recursive: true });
  writeFileSync(join(p.data, NEUTRAL_START_FILE), "old\n", { mode: 0o644 });
  const r = run(p, "on");
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(p.data, NEUTRAL_START_FILE), "utf8"), /paseo-agentbox-none/);
  assert.equal(mode(join(p.data, NEUTRAL_START_FILE)), 0o600);
});

test("neutral start: without Paseo's esbuild, or with a path that is not absolute, it prints one sentence, exits 78 and writes nothing", () => {
  for (const over of [{ server: join(tmpdir(), "b107-no-server") }, { node: "node" }]) {
    const p = place();
    const r = run(p, "on", over);
    assert.equal(r.status, 78, r.stderr);
    assert.match(r.stderr, /^Box mode setup: .+; nothing was changed\.\n$/);
    assert.equal(existsSync(join(p.home, "plugin-data")), false);
  }
});

test("neutral start: with the files setup wrote, the start goes to the own starter, which checks this host's network guard: without it, or before the neutral box exists, it ends with the starter's sentence and nothing runs on the host", () => {
  const p = place();
  const r = run(p, "on");
  assert.equal(r.status, 0, r.stderr);
  // The neutral box is not there yet (the plugin creates it at its start): Podman cannot start it.
  writeFileSync(join(p.dir, "podman-fail"), "start\n");
  const onHost = join(p.dir, "on-host");
  const program = join(p.dir, "codex");
  writeFileSync(program, `#!/bin/sh\necho "$*" >> '${onHost}'\n`);
  chmodSync(program, 0o755);
  const out = spawnSync(GUARD, [program, "app-server"], {
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH: `${nodeFolder()}:/usr/bin:/bin`, PASEO_HOME: p.home, HOME: p.home, XDG_RUNTIME_DIR: p.dir },
  });
  // Setup writes the guard's real paths (`NET_GUARD_PATHS`); whether this host runs the guard decides which refusal
  // comes first (B129; its own test with each case: test/own-starter.test.ts).
  const runsFile = join(p.dir, "podman-runs");
  const runs = existsSync(runsFile) ? readFileSync(runsFile, "utf8").split("\n").filter(Boolean) : [];
  const argvs = runs.map((line) => (JSON.parse(line) as { argv: string[] }).argv);
  if (netGuardRuns(NET_GUARD_PATHS) === true) {
    assert.equal(out.status, 1, out.stderr);
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.start}\n`);
    assert.deepEqual(argvs, [["start", "paseo-agentbox-none"]]);
  } else {
    assert.equal(out.status, 78, out.stderr);
    assert.equal(out.stderr, `Agentbox: ${OWN_STARTER_SENTENCES.netGuard}\n`);
    assert.deepEqual(argvs, []);
  }
  assert.equal(existsSync(onHost), false, "the provider never ran on the host");
});

test("neutral start: a module the build reads that others may change (here a zod beside the plugin, found before the server's) is refused with its sentence, nothing written", () => {
  const p = place();
  const plugin = join(p.dir, "plugin");
  for (const folder of ["box-mode", "server", "shared"])
    cpSync(join(ROOT, folder), join(plugin, folder), { recursive: true });
  const zod = join(plugin, "node_modules", "zod");
  cpSync(realpathSync(join(ROOT, "node_modules", "zod")), zod, { recursive: true });
  // A folder of zod's files open to others, as a zod another user put there would be that user's.
  chmodSync(join(zod, "v4", "core"), 0o777);
  const args = ["on", "--home", p.home, "--node", process.execPath, "--podman", p.podman];
  const r = spawnSync("sh", [join(plugin, "box-mode", "neutral-start.sh"), process.execPath, SERVER, ...args], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 78, r.stderr);
  assert.match(
    r.stderr,
    /^Box mode setup: the build of the plugin's neutral start file reads \S+\/plugin\/node_modules\/zod\/\S+, which is not root's or yours alone to change; nothing was changed\.\n$/,
  );
  assert.equal(existsSync(join(p.home, "plugin-data")), false);
});
