import { execFileSync, spawn, spawnSync } from "node:child_process";
import { profileOf } from "./harness";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import fc from "fast-check";
import {
  BOX_ACTION_TIMEOUT_MS,
  BoxActions,
  BUILT_IN_NEW_TIMEOUT_MS,
  BUILT_IN_RENEW_TIMEOUT_MS,
} from "../server/box-actions";
import { BoxCommand, type RunResult } from "../server/box-command";
import { BoxSource } from "../server/box-source";
import {
  CREATE_IMAGE_FAILED,
  CREATE_MISSING,
  CREATE_PASTA_TOO_OLD,
  NO_NETWORK_FILE,
  CREATING_FILE,
  JOB_FILE,
  SESSIONS_FOLDER,
} from "../server/box-lock";
import { holderOf } from "../server/lock-reader.mjs";
import { BOX_IMAGE, BoxImage } from "../server/box-image";
import { ATTACHMENT_FOLDER_MODE, ATTACHMENT_FOLDERS, octalMode } from "../server/attachment-folders";
import { boxStateFolder, BuiltInBoxes, transcriptsSlug, type ProjectFolder } from "../server/built-in-boxes";
import { BOX_CA_FILE } from "../server/ca-file";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { logLine, outside } from "../server/log-text";
import { createPlugin } from "../server/plugin";
import {
  BOX_LABEL,
  BOX_OPTIONS,
  CA_COPY_FILE,
  COPY_SCRIPT,
  asideName,
  containerName,
  END_PROGRAMS_SCRIPT,
  onlyIdles,
  podmanBoxContainersArgv,
  podmanEndProgramsArgv,
  podmanPortsArgv,
  PROGRAMS_END_MS,
  GIT_IDENTITY_SCRIPT,
  pastaTooOld,
  RUN_LABEL,
} from "../server/podman-boxes";
import { SWAP_FILE } from "../server/box-swap";
import { OWN_STARTER_SENTENCES, OWN_STARTER_SOURCE, ownStarterWrap } from "../server/own-starter";
import { SECCOMP_FILE, SECCOMP_MISSING, SECCOMP_PROFILE_TEXT } from "../server/box-seccomp";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import type { ChosenGit } from "../shared/git-identity";
import {
  boxJobSchema,
  NO_BOX,
  OTHER_PROJECTS_DATA,
  NO_SYSTEMD_RUN,
  PASTA_TOO_OLD,
  BOX_NAME_TAKEN,
  KEPT_WITHOUT_RECORD,
  LINKED_FILES,
  PREVIEW_PORT_TAKEN,
  PODMAN_STEP_REFUSED,
  SHARED_HISTORY_NAME,
  WORKTREES_IN_PROJECT,
  STOPPED_WITH_PLUGIN,
} from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS } from "../shared/box-image";
import { OLDER_PREVIEW_PORTS } from "../shared/box-record";
import { BOX_NAME_PATTERN, PREVIEW_PORTS } from "../shared/boxes";
import { boxesRpc } from "../shared/rpc";
import {
  agreeToBuilds,
  fixtureImageId,
  IN_UNIT,
  NO_UNIT,
  nodeFolder,
  notes,
  ownerIn,
  podmanFolder,
  SCOPE_OPTIONS,
  systemdRunFolder,
  systemdRuns,
} from "./box-fixtures";
import { workspace } from "./fake-host";
import { boundChecked, createHarness, until, waitAsLongAgain } from "./harness";
import { manualClock } from "./manual-clock";
import { REAL_CLOCK, type Clock } from "../server/time";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * Invariant B29: creating and deleting a box in built-in mode (`server/built-in-boxes.ts`), at seam 1 with
 * test/fixtures/podman.mjs as `podman` and test/fixtures/git.mjs as `git` on the PATH. The Podman stand-in notes every
 * start in $XDG_RUNTIME_DIR/podman-runs and removes the folder `unshare rm -rf` names, as Podman in the host user's
 * namespace would; it changes no owner, but notes the one each folder would have (`ownerIn`). Every folder lies in a fresh temp folder of the test.
 */

const PATH = `${podmanFolder()}:${nodeFolder()}`;
/** The CA file's text in every world. */
const CA_PEM = readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8");
/** The profile as the package holds it. */
const SECCOMP_PACKAGE_FILE = join(import.meta.dirname, "..", "server", "box-seccomp.json");
/** What the Podman stand-in prints on both outputs of every step but the list. */
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";

/**
 * A host with one project folder `code/web`, Paseo's uploads, a CA file, and the daemon user's Git identity. In box
 * mode (`boxMode`) as box mode's starter sets the daemon up: `code` and `box-homes` are data roots, `box-homes` is
 * named as the box homes' folder, the daemon's `HOME` is Paseo's home, and `CONTAINER_HOST` names the Podman socket.
 */
function world(
  identity: { name?: string; email?: string } = { name: "Ada Example", email: "ada@example.com" },
  timeoutMs?: number,
  boxMode = false,
  more: {
    buildMs?: number;
    clock?: Clock;
    cgroup?: string;
    systemdRun?: boolean;
    dataUid?: number;
    env?: NodeJS.ProcessEnv;
    /** How many previews a box gets, asked at each `podman run`; not given to the boxes when unset. */
    previews?: () => number | Promise<number>;
    /** The Git name and e-mail chosen in the settings, null while they can't be read; not given to the boxes when unset. */
    git?: () => ChosenGit | null;
    /** Ends the app's background fetch in a box. */
    endBackground?: (name: string) => Promise<void>;
    /** How long the look for programs without a session is made again; once when unset. */
    lookAgainMs?: number;
    /** How long a forced Stop looks for a start that starts the box again; once when unset. */
    sessionsGoneMs?: number;
    /** The root of an earlier world: the plugin started anew on the same host. */
    root?: string;
  } = {},
) {
  const { buildMs, clock, cgroup = NO_UNIT, systemdRun = false, dataUid, previews, git } = more;
  const root = more.root ?? tempDir("av-built-in-");
  const run = join(root, "run");
  const paseoHome = join(root, "paseo");
  const home = boxMode ? paseoHome : join(root, "home");
  const boxHomes = join(root, "box-homes");
  if (boxMode) mkdirSync(boxHomes, { recursive: true });
  const dataDir = join(root, "data");
  const ca = join(root, "ca.pem");
  for (const dir of [run, home, join(paseoHome, "uploads")]) mkdirSync(dir, { recursive: true });
  writeFileSync(ca, CA_PEM);
  // The image of this plugin version is built.
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  if (identity.name !== undefined) writeFileSync(join(home, "git-user.name"), `${identity.name}\n`);
  if (identity.email !== undefined) writeFileSync(join(home, "git-user.email"), `${identity.email}\n`);
  const projects: ProjectFolder[] = [];
  const project = (name: string, id = `prj_${name}`): string => {
    const folder = join(root, "code", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "README.md"), "work not pushed\n");
    projects.push({ id, rootPath: folder });
    return folder;
  };
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: systemdRun ? `${systemdRunFolder()}:${PATH}` : PATH,
    XDG_RUNTIME_DIR: run,
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: paseoHome,
    ...(boxMode
      ? {
          AGENTBOX_BOX_HOMES: boxHomes,
          // The data roots box mode's starter names: without the box homes' folder, which Paseo's git may not write.
          BOX_MODE_GIT_ROOTS: `${join(root, "code")}\n`,
          CONTAINER_HOST: `unix://${join(root, "podman.sock")}`,
        }
      : {}),
    ...more.env,
  };
  const logs: string[] = [];
  const command = new BoxCommand({
    daemonEnv,
    profile: profileOf(daemonEnv),
    lifetime: new Lifetime(clock === undefined ? {} : { clock }),
    cgroup: async () => cgroup,
  });
  const data = new DataFolder(dataDir, { land: (write) => write() }, dataUid);
  agreeToBuilds(dataDir);
  const image = new BoxImage({
    command,
    data,
    log: (m) => logs.push(m),
    ...(buildMs === undefined ? {} : { timeoutMs: buildMs }),
  });
  const builtIn = new BuiltInBoxes({
    command,
    data,
    image,
    daemonEnv,
    profile: profileOf(daemonEnv),
    caFile: async () => ({ path: ca, fetched: false }),
    ownerOf: ownerIn(run),
    ...(previews === undefined ? {} : { previews: async () => previews() }),
    ...(git === undefined ? {} : { git: async () => git() }),
    endBackground: more.endBackground,
    lookAgainMs: more.lookAgainMs ?? 0,
    sessionsGoneMs: more.sessionsGoneMs ?? 0,
    log: (m) => logs.push(m),
  });
  const actions = new BoxActions({
    command,
    source: new BoxSource({ command, log: (m) => logs.push(m) }),
    builtIn,
    stateFolder: (name) => boxStateFolder(data, name),
    log: (m) => logs.push(m),
    ...(timeoutMs === undefined ? {} : { timeoutMs: { new: timeoutMs, rm: timeoutMs, renew: timeoutMs } }),
  });
  const list = async (): Promise<readonly ProjectFolder[]> => projects;
  /** Runs the action to its end; the job as it ended. */
  const act = async (request: Record<string, unknown>) => {
    assert.deepEqual(actions.start(request, list), { ok: true }, JSON.stringify(request));
    await actions.settled();
    const job = actions.list().find((j) => j.name === request.name);
    assert.ok(job);
    return job;
  };
  /** What Podman was started with since the last call, one argv per start. */
  let seen = 0;
  const podmanRuns = (): string[][] => {
    const all = notes<{ argv: string[] }>(join(run, "podman-runs"));
    const fresh = all.slice(seen).map(({ argv }) => argv);
    seen = all.length;
    return fresh;
  };
  /** The variable `name` every Podman start got so far, null where it got none. */
  const podmanVariable = (name: string): Array<string | null> =>
    notes<{ env: Record<string, string> }>(join(run, "podman-runs")).map(({ env }) => env[name] ?? null);
  /** The `CONTAINER_HOST` every Podman start got so far, null where it got none. */
  const podmanHosts = () => podmanVariable("CONTAINER_HOST");
  const boxHome = (name: string) => (boxMode ? join(boxHomes, name) : join(dataDir, "boxes", name, "home"));
  const record = (name: string) => join(dataDir, "boxes", name, "box.json");
  const historyLink = (folder: string) => join(home, ".claude", "projects", transcriptsSlug(folder));
  /** The kept state of the box `name` as its project `project` gets it. */
  const ownBox = async (name: string, project: string) => {
    const own = await builtIn.ofProject(name, project);
    assert.ok(!("notThis" in own), `${name} is ${project}'s`);
    return own;
  };
  return {
    ownBox,
    data,
    command,
    root,
    run,
    home,
    boxHomes,
    paseoHome,
    dataDir,
    ca,
    /** The copy of its certificates a box outside box mode mounts. */
    caCopy: join(dataDir, BOX_CA_FILE),
    project,
    projects,
    image,
    builtIn,
    actions,
    act,
    podmanRuns,
    podmanHosts,
    podmanVariable,
    logs,
    boxHome,
    record,
    historyLink,
    daemonEnv,
  };
}

const RUN_LABEL_ARG = /^--label=paseo-agentbox\.run=[0-9a-f-]{36}$/;
/** `argv` without the label of its one run, which differs with every run; fails when a box's run has not exactly one. */
function withoutRunLabel(argv: string[]): string[] {
  if (argv[0] !== "run" || argv.includes("--rm")) return argv;
  assert.equal(argv.filter((arg) => RUN_LABEL_ARG.test(arg)).length, 1, argv.join(" "));
  return argv.filter((arg) => !RUN_LABEL_ARG.test(arg));
}

test("B29: Create Box gives the box's folders to its user once, then runs it with the fixed options, the project folder on itself, the home, uploads and CA read-only and a preview port on 127.0.0.1", async () => {
  const w = world();
  const web = w.project("web");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  const home = w.boxHome("web");
  const uploads = join(w.paseoHome, "uploads");
  const worktrees = join(w.paseoHome, "worktrees", worktreesHash(web));
  const slug = transcriptsSlug(web);
  assert.deepEqual(w.podmanRuns().map(withoutRunLabel), [
    ["image", "exists", BOX_IMAGE],
    ["unshare", "chown", "-R", "-P", "-h", "1001:1001", "--", home, web],
    [
      "run",
      "--detach",
      `--name=${containerName("web")}`,
      "--label=paseo-agentbox.box=web",
      "--label=paseo-agentbox.preview-port=27500",
      "--init",
      "--network=pasta:--map-guest-addr,none,--map-host-loopback,none",
      "--pull=never",
      "--http-proxy=false",
      "--userns=nomap",
      "--user",
      "1000:1000",
      "--cap-drop=all",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "4096",
      "--memory",
      "6g",
      "--security-opt",
      `seccomp=${join(w.dataDir, SECCOMP_FILE)}`,
      "--publish=127.0.0.1:27500:27500",
      "--env=PREVIEW_URL=http://127.0.0.1:27500",
      "--env=HOME=/home/node",
      `--volume=${web}:${web}`,
      `--volume=${worktrees}:${worktrees}`,
      `--volume=${home}:/home/node`,
      `--volume=${uploads}:${uploads}:ro`,
      `--volume=${w.caCopy}:${w.ca}:ro`,
      `--workdir=${web}`,
      BOX_IMAGE,
    ],
    [
      "exec",
      "--user=1000:1000",
      containerName("web"),
      "sh",
      "-c",
      'set -e; mkdir -p -- "$1"; chmod 711 -- /home/node /home/node/.claude; chmod 755 -- /home/node/.claude/projects "$1"',
      "sh",
      `/home/node/.claude/projects/${slug}`,
    ],
  ]);
  // The fixed options, all of them, and nothing names paseo.json on its own.
  assert.equal(BOX_OPTIONS.length, 12);
  // The seccomp profile the box runs with is the package's, as Podman reads it (B31).
  const profile = join(w.dataDir, SECCOMP_FILE);
  assert.equal(readFileSync(profile, "utf8"), SECCOMP_PROFILE_TEXT);
  assert.deepEqual(JSON.parse(readFileSync(profile, "utf8")), JSON.parse(readFileSync(SECCOMP_PACKAGE_FILE, "utf8")));
  assert.equal(lstatSync(profile).mode & 0o777, 0o644);
  // The Git identity: only the two values, quoted, never the daemon user's file.
  assert.equal(
    readFileSync(join(home, ".gitconfig"), "utf8"),
    '[user]\n\tname = "Ada Example"\n\temail = "ada@example.com"\n',
  );
  const gitRuns = readFileSync(join(w.home, "git-runs"), "utf8").split("\n").filter(Boolean);
  assert.deepEqual(
    gitRuns.map((line) => (JSON.parse(line) as { argv: string[] }).argv),
    [
      ["config", "--global", "--get", "user.name"],
      ["config", "--global", "--get", "user.email"],
    ],
  );
  // The daemon user's history link points at the box's transcripts folder of this project.
  assert.equal(readlinkSync(w.historyLink(web)), join(home, ".claude", "projects", slug));
  // Paseo's worktrees folder of the project, made by the plugin as it was not there.
  assert.ok(lstatSync(worktrees).isDirectory());
  assert.deepEqual(JSON.parse(readFileSync(w.record("web"), "utf8")), { port: 27500, project: web, worktrees });
  assert.deepEqual(w.logs, ["box action: new web: done"]);
});

/** Runs the `chown` the plugin gave Podman for real, to this user's own IDs: the kernel notes it in a file's ctime. */
function realChown(argv: string[]) {
  const own = `${process.getuid!()}:${process.getgid!()}`;
  const args = argv.slice(2).map((arg) => (arg === "1001:1001" ? own : arg));
  const run = spawnSync("chown", args, { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
}

/** A file of another project that `inside` (in a project) is a hard link to, as pnpm's store and `git clone` make them. */
function linkedOutside(root: string, inside: string, text = "module.exports = 1;\n"): string {
  const file = join(root, "elsewhere", basename(inside));
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(dirname(inside), { recursive: true });
  writeFileSync(file, text, { mode: 0o640 });
  utimesSync(file, 1_000_000, 1_000_001.5);
  linkSync(file, inside);
  return file;
}

test("B188: Create Box gives the box's user no file outside the project folder that a hard link in it leads to", async () => {
  const w = world();
  const web = w.project("web");
  const inside = join(web, "node_modules", "dep", "index.js");
  const outsideFile = linkedOutside(w.root, inside);
  const before = lstatSync(outsideFile, { bigint: true });
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  realChown(w.podmanRuns().find((argv) => argv[1] === "chown")!);
  writeFileSync(inside, "the box's\n");
  const after = lstatSync(outsideFile, { bigint: true });
  // The one change the other file may see is its link going.
  assert.equal(after.nlink, 1n);
  assert.notEqual(lstatSync(inside, { bigint: true }).ino, after.ino);
  assert.equal(readFileSync(outsideFile, "utf8"), "module.exports = 1;\n");
  assert.equal(after.mtimeNs, before.mtimeNs);
});

test("B188 box mode: Create Box replaces the hard links in the project folder and in Paseo's worktrees folder, as the box writes both as the daemon's user", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  const base = join(w.root, "code", ".worktrees");
  writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: base } }));
  const files = [join(web, "dep.js"), join(base, worktreesHash(web), "one", "tree.js")];
  const outsideFiles = files.map((file) => linkedOutside(w.root, file));
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.ok(
    w
      .podmanRuns()
      .some((argv) => argv.includes(`--volume=${dirname(dirname(files[1]!))}:${dirname(dirname(files[1]!))}`)),
  );
  for (const file of [...files, ...outsideFiles]) assert.equal(lstatSync(file).nlink, 1, file);
});

test("B188: a hard link that cannot be replaced ends Create Box before any owner changes, with nothing of the box made; once it is gone the next one makes the box", async () => {
  for (const boxMode of [false, true]) {
    const w = world(undefined, undefined, boxMode);
    const web = w.project("web");
    execFileSync("mkfifo", [join(w.root, "pipe")]);
    linkSync(join(w.root, "pipe"), join(web, "pipe"));
    const job = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([job.state, job.reason], ["failed", LINKED_FILES]);
    assert.ok(!w.podmanRuns().some((argv) => argv[0] === "run" || argv[0] === "unshare"));
    assert.ok(!existsSync(w.boxHome("web")));
    assert.ok(!existsSync(w.record("web")));
    assert.ok(w.logs.some((line) => line.includes(join(web, "pipe")) && line.includes("no regular file")));
    rmSync(join(web, "pipe"));
    assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  }
});

test("B188: Create Box goes on past folders of another user that the daemon cannot read, as a rootless database leaves them, and the log names them", async () => {
  // No second user is to be had in a test: the data folder is told that the daemon is another one.
  const w = world(undefined, undefined, false, { dataUid: process.getuid!() + 1 });
  const web = w.project("web");
  const folders = Array.from({ length: 12 }, (_, i) => join(web, `db${String(i).padStart(2, "0")}`));
  for (const folder of folders) mkdirSync(folder, { mode: 0o000 });
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  for (const folder of folders) chmodSync(folder, 0o755);
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.ok(w.podmanRuns().some((argv) => argv[1] === "chown" && argv.includes(web)));
  const named = w.logs.filter((line) => line.includes("not checked for hard links"));
  assert.equal(named.length, 11);
  for (const [i, folder] of folders.slice(0, 10).entries()) assert.ok(named[i]!.includes(basename(folder)), named[i]);
  assert.ok(named[10]!.includes("2 more"), named[10]);
});

test("B188 box mode: Set Up Again replaces the hard links in a worktrees folder the box did not mount before; one that cannot be leaves the box as it was", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  const base = join(w.root, "code", ".worktrees");
  writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: base } }));
  const folder = join(base, worktreesHash(web));
  const outsideFile = linkedOutside(w.root, join(folder, "one", "tree.js"));
  execFileSync("mkfifo", [join(w.root, "pipe")]);
  linkSync(join(w.root, "pipe"), join(folder, "pipe"));
  const record = readFileSync(w.record("web"), "utf8");
  w.podmanRuns();
  const failed = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([failed.state, failed.reason], ["failed", LINKED_FILES]);
  assert.ok(!w.podmanRuns().some((argv) => argv[0] === "rm"));
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  rmSync(join(folder, "pipe"));
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.ok(w.podmanRuns().some((argv) => argv.includes(`--volume=${folder}:${folder}`)));
  assert.equal(lstatSync(outsideFile).nlink, 1);
});

test("B188: Set Up Again gives no folder to the box's user and leaves the project folder's hard links alone", async () => {
  const w = world();
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  const outsideFile = linkedOutside(w.root, join(web, "dep.js"));
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.ok(!w.podmanRuns().some((argv) => argv[1] === "chown"));
  assert.equal(lstatSync(outsideFile).nlink, 2);
});

test("B29: no mount of a box lies above its project folder, and none names paseo.json on its own", async () => {
  const w = world();
  const web = w.project("web");
  writeFileSync(join(web, "paseo.json"), "{}\n");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const run = w.podmanRuns().find((argv) => argv[0] === "run");
  assert.ok(run);
  const volumes = run.filter((a) => a.startsWith("--volume=")).map((a) => a.slice("--volume=".length).split(":")[0]!);
  for (const source of volumes) {
    assert.ok(!web.startsWith(`${source}/`), `${source} lies above the project folder`);
    assert.ok(!source.endsWith("paseo.json"), `${source} names paseo.json`);
  }
  assert.ok(volumes.includes(web));
});

/** Paseo's own worktrees folder of `cwd` (`getPaseoWorktreesRoot` of the pinned `@getpaseo/server`). */
async function paseosWorktrees(cwd: string, paseoHome: string, worktreesRoot?: string): Promise<string> {
  const paseo = await import("../node_modules/@getpaseo/server/dist/server/utils/worktree.js");
  return paseo.getPaseoWorktreesRoot(cwd, paseoHome, worktreesRoot);
}

/** The sources of the `--volume` options of `run`, in order. */
function volumesOf(run: readonly string[]): string[] {
  return run.filter((a) => a.startsWith("--volume=")).map((a) => a.slice("--volume=".length).split(":")[0]!);
}

test("B29: a box mounts Paseo's worktrees folder of its project on itself, the one Paseo makes for it (its config's worktrees.root, relative to Paseo's home or absolute), made when missing, never the folder above it", async () => {
  for (const configured of [undefined, "trees", "/WT"]) {
    const w = world();
    const web = w.project("web");
    execFileSync("git", ["init", "-q", web]);
    const root = configured === "/WT" ? join(w.root, "wt") : configured;
    // With a byte order mark, which Paseo drops.
    if (root !== undefined)
      writeFileSync(
        join(w.paseoHome, "config.json"),
        `\uFEFF${JSON.stringify({ worktrees: { root: `  ${root}  ` } })}`,
      );
    const worktrees = await paseosWorktrees(web, w.paseoHome, root);
    assert.ok(!existsSync(worktrees));
    const job = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([job.state, job.reason], ["done", null], String(configured));
    const run = w.podmanRuns().find((argv) => argv[0] === "run");
    assert.ok(run);
    assert.ok(run.includes(`--volume=${worktrees}:${worktrees}`), `${String(configured)}: ${run.join(" ")}`);
    assert.ok(lstatSync(worktrees).isDirectory(), "made by the plugin");
    for (const source of volumesOf(run))
      assert.ok(!worktrees.startsWith(`${source}/`), `${source} lies above the worktrees folder`);
    assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, worktrees);
  }
});

test("B29: a worktrees folder reached through a link, in the project folder, in the plugin's data folder, or of a config.json that is no object is not mounted: a log line, and the box is made", async () => {
  const cases: Array<[string, (w: ReturnType<typeof world>) => string]> = [
    [
      "it is reached through a link",
      (w) => {
        mkdirSync(join(w.root, "real"));
        symlinkSync(join(w.root, "real"), join(w.root, "linked"));
        return JSON.stringify({ worktrees: { root: join(w.root, "linked") } });
      },
    ],
    [
      "it lies in the project folder",
      (w) => JSON.stringify({ worktrees: { root: join(w.root, "code", "web", "trees") } }),
    ],
    ["it lies in the plugin's data folder", (w) => JSON.stringify({ worktrees: { root: w.dataDir } })],
    [
      "it lies in a hidden folder of the daemon user's home",
      () => JSON.stringify({ worktrees: { root: "~/.config" } }),
    ],
    ["Paseo's config.json could not be read", () => "[1, 2]"],
    ["Paseo's config.json could not be read", () => "{ not json"],
  ];
  for (const [why, config] of cases) {
    const w = world();
    const web = w.project("web");
    writeFileSync(join(w.paseoHome, "config.json"), config(w));
    const job = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([job.state, job.reason], ["done", null], why);
    const run = w.podmanRuns().find((argv) => argv[0] === "run");
    assert.ok(run);
    assert.deepEqual(volumesOf(run), [web, w.boxHome("web"), join(w.paseoHome, "uploads"), w.caCopy], why);
    assert.ok(w.logs.includes(`box: no worktrees folder to mount, ${why}`), `${why}: ${w.logs.join(" | ")}`);
    assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, null);
    // Nothing is made through the link.
    if (existsSync(join(w.root, "real"))) assert.deepEqual(readdirSync(join(w.root, "real")), [], why);
  }
});

test("B29: a box that mounts a worktrees folder in its project folder, as an earlier version made it, is not started again before Set Up Again, which mounts none", async (t) => {
  const w = world();
  t.after(() => writeFileSync(join(w.run, "podman-run-go"), ""));
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const trees = join(web, "trees", worktreesHash(web));
  writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(web, "trees") } }));
  const record = JSON.parse(readFileSync(w.record("web"), "utf8"));
  const earlier = () => writeFileSync(w.record("web"), JSON.stringify({ ...record, worktrees: trees }));
  earlier();
  w.podmanRuns();
  const restart = await w.act({ action: "restart", name: "web" });
  assert.deepEqual([restart.state, restart.reason], ["failed", WORKTREES_IN_PROJECT]);
  assert.deepEqual(w.podmanRuns(), [], "it goes on as it runs");
  // The old box is not started again either where the new one fails; it stays stopped.
  writeFileSync(join(w.run, "podman-fail"), "run");
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "refused");
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, trees, "the old box's again");
  assert.ok(!w.podmanRuns().some(([word]) => word === "start"));
  assert.ok(w.logs.some((line) => /the old container is back, but did not start/.test(line)));
  rmSync(join(w.run, "podman-fail"));
  // Nor by a start that came while the new one was made, when the record named no mount (S13: it waits for the swap).
  writeFileSync(join(w.run, "podman-run-gate"), "");
  writeFileSync(join(w.run, "podman-run-refuses"), "Error: crun: something else");
  w.podmanRuns();
  const seen: string[][] = [];
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  await until(() => seen.push(...w.podmanRuns()) > 0 && seen.some(([word]) => word === "run"), "the new one is made");
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, null, "the new box's record");
  const starter = starterIn(w, "web");
  await until(() => starter.stderr() !== "", "the start waits");
  writeFileSync(join(w.run, "podman-run-go"), "");
  assert.notEqual(await starter.code, 0);
  assert.match(starter.stderr(), new RegExp(`${OWN_STARTER_SENTENCES.worktreesInProject}\n$`));
  await w.actions.settled();
  assert.ok(![...seen, ...w.podmanRuns()].some(([word]) => word === "start"));
  for (const file of ["podman-run-gate", "podman-run-refuses", "podman-run-go"]) rmSync(join(w.run, file));
  const start = await w.act({ action: "start", name: "web" });
  assert.deepEqual([start.state, start.reason], ["failed", WORKTREES_IN_PROJECT]);
  assert.deepEqual(w.podmanRuns(), []);
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  const run = w.podmanRuns().find((argv) => argv[0] === "run");
  assert.deepEqual(volumesOf(run!), [web, w.boxHome("web"), join(w.paseoHome, "uploads"), w.caCopy]);
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, null);
  assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
});

test("B29: without PASEO_HOME, Paseo's default worktrees folder in ~/.paseo is mounted, though a hidden folder of the home", async () => {
  const w = world();
  const web = w.project("web");
  delete w.daemonEnv.PASEO_HOME;
  const worktrees = join(w.home, ".paseo", "worktrees", worktreesHash(web));
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  const run = w.podmanRuns().find((argv) => argv[0] === "run");
  assert.ok(run?.includes(`--volume=${worktrees}:${worktrees}`), run?.join(" "));
});

test("B29 box mode: Paseo's worktrees folder is mounted only where the data roots' rules hold: in a data root (nosymfollow), never in Paseo's home or the box homes' folder", async () => {
  const cases: Array<[string | undefined, ((w: ReturnType<typeof world>) => string) | null]> = [
    // Paseo's default lies in its home.
    [undefined, null],
    ["data root", (w) => join(w.root, "code", ".worktrees")],
    ["outside every data root", (w) => join(w.root, "elsewhere")],
    ["box homes", (w) => join(w.boxHomes, "trees")],
  ];
  for (const [label, rootOf] of cases) {
    const w = world(undefined, undefined, true);
    const web = w.project("web");
    const root = rootOf === null ? undefined : rootOf(w);
    if (root !== undefined) writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root } }));
    const worktrees = await paseosWorktrees(web, w.paseoHome, root);
    const job = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([job.state, job.reason], ["done", null], label);
    const run = w.podmanRuns().find((argv) => argv[0] === "run" && !argv.includes("--rm"));
    assert.ok(run);
    const mounted = label === "data root";
    assert.equal(run.includes(`--volume=${worktrees}:${worktrees}`), mounted, `${String(label)}: ${run.join(" ")}`);
    assert.equal(existsSync(worktrees), mounted, `${String(label)}: made only when mounted`);
    for (const source of volumesOf(run)) {
      // Of PASEO_HOME only Paseo's two attachment folders (invariant BM28).
      if (ATTACHMENT_FOLDERS.some((name) => source === join(w.paseoHome, name))) continue;
      assert.ok(!source.startsWith(`${w.paseoHome}/`) && source !== w.paseoHome, `${source} lies in PASEO_HOME`);
      assert.ok(!w.paseoHome.startsWith(`${source}/`), `${source} lies above PASEO_HOME`);
    }
    assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, mounted ? worktrees : null);
  }
});

test("B31: without the seccomp profile no box is made: Create Box and Set Up Again run no Podman step and end with the fixed sentence", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const before = w.podmanRuns();
  assert.ok(before.some((argv) => argv[0] === "run"));
  // A folder where the profile goes: it cannot be written, as on a full or read-only disk.
  const profile = join(w.dataDir, SECCOMP_FILE);
  rmSync(profile);
  mkdirSync(profile);
  w.logs.length = 0;
  w.project("api");
  for (const request of [
    { action: "new", name: "api", project: "prj_api" },
    { action: "renew", name: "web" },
  ]) {
    const job = await w.act(request);
    assert.deepEqual([job.state, job.reason], ["failed", "could not start"], request.action);
  }
  assert.deepEqual(w.podmanRuns(), []);
  assert.deepEqual(w.logs.sort(), [
    `box action: new api: failed (${SECCOMP_MISSING})`,
    `box action: renew web: failed (${SECCOMP_MISSING})`,
  ]);
  assert.ok(!existsSync(w.boxHome("api")));
});

/** Where *Delete Box* with data puts the box's home before it removes it. */
const removedHome = (w: ReturnType<typeof world>, name: string) =>
  w.boxHome(name).startsWith(w.boxHomes) ? join(w.boxHomes, `.removed-${name}`) : `${w.boxHome(name)}-removed`;

test("B29: a second box gets the next port; Delete Box with data frees it and removes the home, the history link and the record, never the project folder", async () => {
  const w = world();
  const web = w.project("web");
  const api = w.project("api");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "new", name: "api", project: "prj_api" });
  assert.equal(JSON.parse(readFileSync(w.record("api"), "utf8")).port, 27501);
  w.podmanRuns();

  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.deepEqual(w.podmanRuns(), [
    ["container", "exists", asideName("web")],
    ["rm", "--force", "--ignore", containerName("web"), asideName("web")],
    ["rm", `${containerName("web")}.snapshots`],
    ["volume", "rm", `${containerName("web")}.snapshots`],
    ["unshare", "rm", "-rf", "--", removedHome(w, "web")],
  ]);
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web")));
  assert.ok(!existsSync(w.historyLink(web)));
  // The project folder and its files stay, whatever the box did with them.
  assert.equal(readFileSync(join(web, "README.md"), "utf8"), "work not pushed\n");
  // The other box keeps its port and link; a new box takes the port that became free.
  assert.ok(lstatSync(w.historyLink(api)).isSymbolicLink());
  const shop = w.project("shop");
  await w.act({ action: "new", name: "shop", project: "prj_shop" });
  assert.deepEqual(JSON.parse(readFileSync(w.record("shop"), "utf8")), {
    port: 27500,
    project: shop,
    worktrees: join(w.paseoHome, "worktrees", worktreesHash(shop)),
  });
});

test("B29: a start in a worktree links its history as the project folder's is linked, each time and idempotent, with the same checks", async () => {
  const w = world();
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const worktree = join(w.paseoHome, "worktrees", worktreesHash(web), "feature");
  const slug = transcriptsSlug(worktree);
  // Where the box's Claude writes the worktree's transcripts, as the daemon user's history link points there.
  const target = join(w.boxHome("web"), ".claude", "projects", slug);
  for (let i = 0; i < 2; i++) {
    await w.builtIn.linkHistory(await w.ownBox("web", web), worktree);
    assert.equal(readlinkSync(w.historyLink(worktree)), target);
  }
  // The project folder's link stays as it is.
  assert.equal(readlinkSync(w.historyLink(web)), join(w.boxHome("web"), ".claude", "projects", transcriptsSlug(web)));
  assert.deepEqual(w.logs, ["box action: new web: done"]);

  // Something else at its place (the user's own history of that folder) stays, with a log line.
  const other = join(w.paseoHome, "worktrees", worktreesHash(web), "other");
  mkdirSync(w.historyLink(other), { recursive: true });
  writeFileSync(join(w.historyLink(other), "chat.jsonl"), "mine\n");
  await w.builtIn.linkHistory(await w.ownBox("web", web), other);
  assert.ok(lstatSync(w.historyLink(other)).isDirectory());
  assert.equal(readFileSync(join(w.historyLink(other), "chat.jsonl"), "utf8"), "mine\n");
  assert.ok(
    w.logs.includes("box web: no history link for a worktree, something else is at its place"),
    w.logs.join("\n"),
  );

  // A path whose name Claude would shorten gets no link.
  const long = join(w.paseoHome, "worktrees", worktreesHash(web), "x".repeat(220));
  await w.builtIn.linkHistory(await w.ownBox("web", web), long);
  assert.ok(!existsSync(join(w.home, ".claude", "projects", transcriptsSlug(long))));
  assert.ok(w.logs.includes("box web: no history link for a worktree, its path is too long"), w.logs.join("\n"));
});

test("B29: Delete Box with data removes every history link into the box's home, the worktrees' too, and no other", async () => {
  const w = world();
  const web = w.project("web");
  const api = w.project("api");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "new", name: "api", project: "prj_api" });
  const trees = join(w.paseoHome, "worktrees", worktreesHash(web));
  const worktrees = [join(trees, "feature"), join(trees, "fix", "web")];
  for (const worktree of worktrees) await w.builtIn.linkHistory(await w.ownBox("web", web), worktree);
  const apiTree = join(w.paseoHome, "worktrees", worktreesHash(api), "feature");
  await w.builtIn.linkHistory(await w.ownBox("api", api), apiTree);
  // A link of the user's own elsewhere and a folder of the user's own stay.
  const projects = join(w.home, ".claude", "projects");
  symlinkSync(join(w.root, "elsewhere"), join(projects, "-own-link"));
  // A link that names the box's home on its way but leads out of it is not one into the home.
  const outOfHome = `${w.boxHome("web")}/../elsewhere`;
  symlinkSync(outOfHome, join(projects, "-own-dotdot"));
  mkdirSync(join(projects, "-own-folder"));

  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  for (const folder of [web, ...worktrees]) assert.ok(!isLink(w.historyLink(folder)), folder);
  for (const folder of [api, apiTree]) assert.ok(lstatSync(w.historyLink(folder)).isSymbolicLink(), folder);
  assert.equal(readlinkSync(join(projects, "-own-link")), join(w.root, "elsewhere"));
  assert.equal(readlinkSync(join(projects, "-own-dotdot")), outOfHome);
  assert.ok(lstatSync(join(projects, "-own-folder")).isDirectory());
});

test(
  "B29: Delete Box with data that cannot read the daemon user's Claude projects folder does not end done",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const w = world();
    const web = w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    const projects = join(w.home, ".claude", "projects");
    chmodSync(projects, 0o300);
    t.after(() => chmodSync(projects, 0o700));
    const job = await w.act({ action: "rm", name: "web", data: true });
    assert.deepEqual([job.state, job.reason], ["failed", "could not start"], JSON.stringify(job));
    chmodSync(projects, 0o700);
    assert.ok(lstatSync(w.historyLink(web)).isSymbolicLink());
  },
);

test("B29: a project folder whose name Claude would shorten gets no history link, yet the box opens its Claude projects folder for a worktree's link", async () => {
  const w = world();
  const web = w.project(join("d".repeat(200), "web"), "prj_web");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.ok(w.logs.includes("box new: no history link for web, the project path is too long"), w.logs.join("\n"));
  assert.deepEqual(w.podmanRuns().at(-1), [
    "exec",
    "--user=1000:1000",
    containerName("web"),
    "sh",
    "-c",
    'set -e; mkdir -p -- "$1"; chmod 711 -- /home/node /home/node/.claude; chmod 755 -- /home/node/.claude/projects "$1"',
    "sh",
    "/home/node/.claude/projects",
  ]);
  assert.ok(!existsSync(w.historyLink(web)));
});

test("B32: while a session holds a built-in box, Set Up Again, Stop and Delete answer is in use and run no Podman step; a session that is gone, or whose pid a process of another start time has now, counts for nothing", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const sessions = join(w.dataDir, "boxes", "web", SESSIONS_FOLDER);
  mkdirSync(sessions, { recursive: true });
  // This test's own process stands for an own starter that holds the box.
  writeFileSync(join(sessions, String(process.pid)), holderOf(process.pid)!);
  w.podmanRuns();
  for (const request of [
    { action: "renew", name: "web" },
    { action: "stop", name: "web" },
    { action: "rm", name: "web", data: false },
    { action: "rm", name: "web", data: true },
  ]) {
    const job = await w.act(request);
    assert.deepEqual([job.state, job.reason], ["inUse", null], JSON.stringify(request));
    assert.deepEqual(w.podmanRuns(), [], JSON.stringify(request));
    assert.ok(!existsSync(join(w.dataDir, "boxes", "web", JOB_FILE)), "the job file goes with the job");
  }
  assert.ok(w.logs.includes(`box action: stop web: in use`), w.logs.join(" | "));
  // Create Box and Start take nothing alone.
  assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
  // A session whose process is gone, or whose pid a live process of another start time has now (a starter killed
  // hard, its pid used again), or a file without a start time: each stays, as only a starter and its watcher remove
  // their file, and the job runs.
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  rmSync(join(sessions, String(process.pid)));
  for (const [name, content] of [
    [gone.stdout, `${gone.stdout} 1`],
    [String(process.pid), `${process.pid} 1`],
    [String(process.pid), ""],
  ] as const) {
    // An entry no starter made, here a folder, counts for nothing either and never blocks the job.
    mkdirSync(join(sessions, "777"), { recursive: true });
    writeFileSync(join(sessions, name), content);
    w.podmanRuns();
    assert.equal((await w.act({ action: "stop", name: "web" })).state, "done", content);
    assert.deepEqual(w.podmanRuns(), [["stop", containerName("web")]], content);
    assert.deepEqual(readdirSync(sessions).sort(), [name, "777"].sort(), content);
    assert.equal(readFileSync(join(sessions, name), "utf8"), content);
    rmSync(join(sessions, "777"), { recursive: true });
    rmSync(join(sessions, name));
  }
  // One a crash left, whose pid another process has now, keeps no job from the box, however often: only Delete with data
  // removes it, with the whole folder.
  const left = join(sessions, String(process.pid));
  writeFileSync(left, `${process.pid} 1`);
  for (const request of [
    { action: "renew", name: "web" },
    { action: "stop", name: "web" },
    { action: "renew", name: "web" },
    { action: "rm", name: "web", data: false },
  ]) {
    assert.equal((await w.act(request)).state, "done", JSON.stringify(request));
    assert.equal(readFileSync(left, "utf8"), `${process.pid} 1`, JSON.stringify(request));
  }
  assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
  assert.ok(!existsSync(sessions));
});

/** This test's own process as an own starter that holds the box `name`; the returned call ends that session. */
function sessionIn(w: ReturnType<typeof world>, name: string): () => void {
  const sessions = join(w.dataDir, "boxes", name, SESSIONS_FOLDER);
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, String(process.pid));
  writeFileSync(file, holderOf(process.pid)!);
  return () => rmSync(file);
}

test("B32: while Set Up Again builds the image, the box is free: a session that starts meanwhile goes on, the job ends in use with the image built and the box as it was", async (t) => {
  const w = world();
  // Also after a failed assertion: the build that waits for it would keep the test process running.
  t.after(() => writeFileSync(join(w.run, "podman-build-go"), ""));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const before = readFileSync(join(w.run, "podman-containers"), "utf8");
  const record = readFileSync(w.record("web"), "utf8");
  writeFileSync(join(w.run, "podman-build"), "gate");
  w.podmanRuns();
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  await until(() => w.podmanRuns().some(([word]) => word === "build"), "the build runs");
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web", JOB_FILE)), "no lock while the image is built");
  const ends = sessionIn(w, "web");
  writeFileSync(join(w.run, "podman-build-go"), "");
  await w.actions.settled();
  assert.equal(w.actions.list().find((j) => j.name === "web")?.state, "inUse");
  assert.deepEqual(steps(w), [], "no step on the box");
  assert.ok(existsSync(join(w.run, "podman-built")), "the image is built");
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), before);
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  for (const file of [JOB_FILE, CREATING_FILE, SWAP_FILE])
    assert.ok(!existsSync(join(w.dataDir, "boxes", "web", file)), file);
  ends();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done", "once it ended, the box is set up");
});

test("B32: a background fetch of the app that began while the image was built is ended before the swap and doesn't keep the box", async (t) => {
  let ends: (() => void) | null = null;
  const w = world(undefined, undefined, false, {
    endBackground: async (name) => {
      assert.equal(name, "web");
      ends?.();
    },
  });
  t.after(() => writeFileSync(join(w.run, "podman-build-go"), ""));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-build"), "gate");
  w.podmanRuns();
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  await until(() => w.podmanRuns().some(([word]) => word === "build"), "the build runs");
  ends = sessionIn(w, "web");
  writeFileSync(join(w.run, "podman-build-go"), "");
  await w.actions.settled();
  assert.equal(w.actions.list().find((j) => j.name === "web")?.state, "done");
});

test("B32: a session file that is still empty as Set Up Again looks at the click stays, so the session that writes it then holds the box", async (t) => {
  const w = world();
  t.after(() => writeFileSync(join(w.run, "podman-build-go"), ""));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const sessions = join(w.dataDir, "boxes", "web", SESSIONS_FOLDER);
  mkdirSync(sessions, { recursive: true });
  // A starter between the open and the write of its file.
  const file = openSync(join(sessions, String(process.pid)), "w");
  writeFileSync(join(w.run, "podman-build"), "gate");
  w.podmanRuns();
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  await until(() => w.podmanRuns().some(([word]) => word === "build"), "the build runs");
  writeSync(file, holderOf(process.pid)!);
  closeSync(file);
  writeFileSync(join(w.run, "podman-build-go"), "");
  await w.actions.settled();
  assert.equal(w.actions.list().find((j) => j.name === "web")?.state, "inUse");
  assert.equal((await w.act({ action: "stop", name: "web" })).state, "inUse");
});

test("B32: what an ended session leaves in the box for a moment, as a background fetch whose starter was killed, doesn't keep it", async () => {
  const w = world(undefined, undefined, false, { lookAgainMs: 10_000 });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-top-once"), "57          git fetch\n");
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(steps(w).slice(0, 5), ["build", "ps", "top", "top", "stop"]);
});

test("B32: no job removes the session file of a starter that was killed, as the starter's watcher ends the session only while it is there", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const sessions = join(w.dataDir, "boxes", "web", SESSIONS_FOLDER);
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, "4194305"), "4194305 1");
  writeFileSync(join(w.run, "podman-top"), "57          git fetch\n");
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "inUse");
  assert.deepEqual(readdirSync(sessions), ["4194305"]);
  rmSync(join(w.run, "podman-top"));
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(readdirSync(sessions), ["4194305"]);
});

test("B32: a start that comes in as Delete with data ends keeps its session file, and the box is deleted all the same; anything else left in the box's folder fails it", async () => {
  for (const [file, state] of [
    [join(SESSIONS_FOLDER, String(process.pid)), "done"],
    ["a file of its own", "failed"],
  ] as const) {
    const w = world();
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    const folder = join(w.dataDir, "boxes", "web");
    // Right after the job file went, the last thing that keeps a start out.
    const remove = w.data.remove.bind(w.data);
    w.data.remove = async (...paths) => {
      await remove(...paths);
      if (!paths.includes(join(folder, JOB_FILE))) return;
      mkdirSync(join(folder, SESSIONS_FOLDER), { recursive: true });
      writeFileSync(join(folder, file), holderOf(process.pid)!);
    };
    assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, state, file);
    assert.ok(existsSync(join(folder, file)), file);
    assert.equal(existsSync(join(folder, "box.json")), false, file);
  }
});

test("B32: Set Up Again holds the box while it swaps the container: the job file names the daemon by pid and start time and says that a start may wait; it goes with the job", async (t) => {
  const w = world();
  // Also after a failed assertion: the run that waits for it would keep the test process running.
  t.after(() => writeFileSync(join(w.run, "podman-run-go"), ""));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-run-gate"), "");
  w.podmanRuns();
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  const job = join(w.dataDir, "boxes", "web", JOB_FILE);
  await until(() => w.podmanRuns().some(([word]) => word === "run"), "the new container is being made");
  assert.equal(readFileSync(job, "utf8"), `${holderOf(process.pid)} swap`);
  writeFileSync(join(w.run, "podman-run-go"), "");
  await w.actions.settled();
  assert.equal(w.actions.list().find((j) => j.name === "web")?.state, "done");
  assert.ok(!existsSync(job));
});

/** An own starter for the box `name` of `w`, as Paseo starts it, against the same stand-in for Podman. */
function starterIn(w: ReturnType<typeof world>, name: string): { stderr: () => string; code: Promise<number | null> } {
  const script = join(w.root, "own-starter.mjs");
  writeFileSync(script, OWN_STARTER_SOURCE);
  const [program, ...args] = ownStarterWrap({
    node: process.execPath,
    script,
    podman: join(podmanFolder(), "podman"),
    startThrough: [],
    box: name,
    state: join(w.dataDir, "boxes", name),
    workdir: w.root,
    env: [],
    transcripts: null,
    containerHost: false,
  });
  const child = spawn(program!, [...args, "true"], { env: w.daemonEnv, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  return { stderr: () => stderr, code: new Promise((resolve) => child.on("close", resolve)) };
}

test("B32: a start while Set Up Again swaps the box waits and then runs in the new box", async (t) => {
  const w = world();
  t.after(() => writeFileSync(join(w.run, "podman-run-go"), ""));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const old = readFileSync(join(w.run, "podman-containers"), "utf8");
  writeFileSync(join(w.run, "podman-session-ms"), "1");
  writeFileSync(join(w.run, "podman-run-gate"), "");
  w.podmanRuns();
  const seen: string[][] = [];
  const next = () => seen.push(...w.podmanRuns());
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  await until(() => next() > 0 && seen.some(([word]) => word === "run"), "the new container is being made");
  const starter = starterIn(w, "web");
  await until(() => starter.stderr() !== "", "the start says that it waits");
  assert.equal(starter.stderr(), `Agentbox: ${OWN_STARTER_SENTENCES.swapping}\n`);
  writeFileSync(join(w.run, "podman-run-go"), "");
  assert.equal(await starter.code, 0, starter.stderr());
  await w.actions.settled();
  assert.equal(w.actions.list().find((j) => j.name === "web")?.state, "done");
  next();
  const at = (word: string, option?: string) =>
    seen.findIndex((argv) => argv[0] === word && (option === undefined || argv[1] === option));
  assert.ok(at("run") < at("start") && at("start") < at("exec", "-i"), JSON.stringify(seen.map((argv) => argv[0])));
  assert.ok(!existsSync(join(w.run, "podman-broken")), "the session ran in a running box");
  assert.notEqual(readFileSync(join(w.run, "podman-containers"), "utf8"), old, "the new container");
  assertOneBox(w, "web", "running", "after the swap");
});

test("B47: Restart stops and starts the box as one job that holds it alone: in use while a session holds it, and nothing stopped where the start could not get its network", async () => {
  const w = world(undefined, undefined, false, { cgroup: IN_UNIT, systemdRun: true });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  const [stop, start] = [
    ["stop", containerName("web")],
    ["start", containerName("web")],
  ];
  assert.equal((await w.act({ action: "restart", name: "web" })).state, "done");
  assert.deepEqual(w.podmanRuns(), [stop, start]);
  assertOneBox(w, "web", "running", "after the restart");
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web", JOB_FILE)), "the job file goes with the job");

  const ends = sessionIn(w, "web");
  assert.equal((await w.act({ action: "restart", name: "web" })).state, "inUse");
  assert.deepEqual(w.podmanRuns(), []);
  ends();

  // A stop Podman refused starts nothing, and a start it refused says so.
  for (const [step, ran] of [
    ["stop", [stop]],
    ["start", [stop, start]],
  ] as const) {
    writeFileSync(join(w.run, "podman-fail"), `${step}\n`);
    const job = await w.act({ action: "restart", name: "web" });
    assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED[step]], step);
    assert.deepEqual(w.podmanRuns(), ran, step);
    rmSync(join(w.run, "podman-fail"));
  }

  // The scope the start needs is asked for before the stop (B154), also with a force.
  const bare = world(undefined, undefined, false, { cgroup: IN_UNIT });
  for (const force of [false, true]) {
    const job = await bare.act({ action: "restart", name: "old", force });
    assert.deepEqual([job.state, job.reason], ["failed", NO_SYSTEMD_RUN]);
    assert.deepEqual(bare.podmanRuns(), [], "the box runs on as it was");
  }
});

test("B47: a forced Stop or Restart asks what runs in the box to end and then stops it, also while a session holds it; without the force it is in use", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const asks = [...podmanEndProgramsArgv("web")];
  const [stop, start] = [
    ["stop", containerName("web")],
    ["start", containerName("web")],
  ];
  const look = [...podmanBoxContainersArgv("web")];
  const ends = sessionIn(w, "web");
  for (const [action, after] of [
    ["restart", [stop, start]],
    ["stop", [stop, look]],
  ] as const) {
    w.podmanRuns();
    for (const request of [
      { action, name: "web" },
      { action, name: "web", force: false },
    ]) {
      assert.equal((await w.act(request)).state, "inUse", JSON.stringify(request));
      assert.deepEqual(w.podmanRuns(), [], JSON.stringify(request));
    }
    assert.equal((await w.act({ action, name: "web", force: true })).state, "done", action);
    assert.deepEqual(w.podmanRuns(), [asks, ...after], action);
    assert.ok(w.logs.includes(`box action: ${action} web --force: done`), w.logs.join(" | "));
    assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
    // A box in which nothing can be asked is stopped all the same.
    writeFileSync(join(w.run, "podman-fail"), "exec\n");
    w.podmanRuns();
    assert.equal((await w.act({ action, name: "web", force: true })).state, "done", action);
    assert.deepEqual(w.podmanRuns(), [asks, ...after], action);
    rmSync(join(w.run, "podman-fail"));
    assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
  }
  ends();
});

test("B47: a force whose question the box does not answer stops it all the same, five seconds after its programs' time", async (t) => {
  const { clock, advance } = manualClock();
  const w = world(undefined, undefined, false, { clock });
  // Also after a failed assertion: the exec that waits for it would keep the test process running.
  t.after(() => writeFileSync(join(w.run, "podman-exec-go"), ""));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-exec-gate"), "");
  w.podmanRuns();
  const job = w.act({ action: "stop", name: "web", force: true });
  await until(() => steps(w).includes("exec"), "the programs are asked");
  advance(PROGRAMS_END_MS + 5_000);
  let state: string | null = null;
  void job.then((ended) => (state = ended.state));
  await until(() => state !== null, "the job goes on without an answer");
  assert.equal(state, "done");
  assertOneBox(w, "web", "exited", "stopped all the same");
});

test("B47: a start that was past the lock as a forced Stop began starts the box again: it is stopped again, until no session is left", async () => {
  const w = world(undefined, undefined, false, { sessionsGoneMs: 60_000 });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const ends = sessionIn(w, "web");
  const file = join(w.run, "podman-containers");
  const state = () => containersOf(w)[0]?.[1];
  const job = w.act({ action: "stop", name: "web", force: true });
  for (let round = 0; round < 2; round++) {
    await until(() => state() === "exited", "the box is stopped");
    writeFileSync(file, readFileSync(file, "utf8").replace('"exited"', '"running"'));
  }
  await until(() => state() === "exited", "and stopped again");
  ends();
  assert.equal((await job).state, "done");
  assertOneBox(w, "web", "exited", "the box stays stopped");
});

test("B316 B47: a forced update asks what runs in the box to end only once the image is there, then stops and swaps it, also while a session holds it; a box that is paused goes on first, in one that is stopped nothing is asked", async () => {
  for (const state of ["running", "paused", "exited"]) {
    const w = world();
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    const file = join(w.run, "podman-containers");
    writeFileSync(file, readFileSync(file, "utf8").replace('"running"', `"${state}"`));
    const ends = sessionIn(w, "web");
    writeFileSync(join(w.run, "podman-top"), "57          node server.js\n");
    w.podmanRuns();
    assert.equal((await w.builtIn.renew("web", 60_000, "build", false)).kind, "inUse", "an update forces nothing");
    assert.deepEqual(w.podmanRuns(), [], state);
    assert.equal((await w.builtIn.renew("web", 60_000, "build", false, true)).kind, "done", state);
    const ran = w.podmanRuns();
    const words = ran.map(([word]) => word);
    // The look for the box itself comes before the build.
    const build = words.indexOf("build");
    assert.deepEqual(words.slice(0, build), ["ps"], state);
    const stop = words.indexOf("stop");
    assert.deepEqual(
      words.slice(build + 1, stop),
      { running: ["ps", "exec"], paused: ["ps", "unpause", "exec"], exited: ["ps"] }[state],
      state,
    );
    if (state !== "exited") assert.deepEqual(ran[stop - 1], [...podmanEndProgramsArgv("web")], state);
    // Looked at once more, as a start that was past the lock may have started it again; then the swap as ever.
    assert.deepEqual(words.slice(stop, stop + 4), ["stop", "ps", "rename", "run"], state);
    ends();
    assertOneBox(w, "web", state === "exited" ? "exited" : "running", state);
  }
  // As the queue starts it, with its line in the log.
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const ends = sessionIn(w, "web");
  for (const [force, line] of [
    [false, "update web: in use"],
    [true, "update web --force: done"],
  ] as const) {
    assert.deepEqual(w.actions.update("web", "there", force), { ok: true });
    await w.actions.settled();
    assert.ok(w.logs.includes(`box action: ${line}`), w.logs.join(" | "));
  }
  ends();
});

test("B316 B47: a forced update whose image build fails, or any step before the box is stopped, ends nothing in it", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const ends = sessionIn(w, "web");
  const file = join(w.run, "podman-containers");
  writeFileSync(join(w.run, "podman-build"), "fail\n");
  w.podmanRuns();
  const failed = await w.builtIn.renew("web", 60_000, "build", false, true);
  assert.equal(failed.kind === "failed" && failed.failure, "imageBuildFailed");
  assert.deepEqual(steps(w), ["ps", "build"]);
  assertOneBox(w, "web", "running", "as it was");
  rmSync(join(w.run, "podman-build"));

  // An old container beside the box that can't be removed.
  for (const state of ["running", "paused"]) {
    const now = readFileSync(file, "utf8").split("\n")[0]!.replace('"running"', `"${state}"`);
    writeFileSync(
      file,
      `${now}\n${now.replace(containerName("web"), asideName("web")).replace(/"id":"a/, '"id":"b')}\n`,
    );
    writeFileSync(join(w.run, "podman-fail"), "rm\n");
    w.podmanRuns();
    assert.equal((await w.builtIn.renew("web", 60_000, "build", false, true)).kind, "refused");
    assert.ok(!steps(w).some((word) => word === "exec" || word === "stop"), state);
    assert.deepEqual(containersOf(w)[0], [containerName("web"), state]);
  }
  ends();
});

test("B316 B47: a start that was past the lock as a forced update stopped the box starts it again: it is stopped again before the swap, until no session is left", async () => {
  const w = world(undefined, undefined, false, { sessionsGoneMs: 60_000 });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const ends = sessionIn(w, "web");
  const file = join(w.run, "podman-containers");
  const state = () => containersOf(w)[0]?.[1];
  const job = w.builtIn.renew("web", 60_000, "there", false, true);
  for (let round = 0; round < 2; round++) {
    await until(() => state() === "exited", "the box is stopped");
    writeFileSync(file, readFileSync(file, "utf8").replace('"exited"', '"running"'));
  }
  await until(() => state() === "exited", "and stopped again");
  assert.ok(!steps(w).includes("rename"), "nothing is swapped while a session is left");
  ends();
  assert.equal((await job).kind, "done");
  assertOneBox(w, "web", "running", "updated");
});

test("B47: a start while the box is restarted waits and then runs in it, one while it is stopped is refused, with and without a force", async (t) => {
  for (const force of [false, true])
    for (const action of ["restart", "stop"] as const) {
      const w = world();
      // Also after a failed assertion: the stop that waits for it would keep the test process running.
      t.after(() => writeFileSync(join(w.run, "podman-stop-go"), ""));
      w.project("web");
      await w.act({ action: "new", name: "web", project: "prj_web" });
      writeFileSync(join(w.run, "podman-session-ms"), "1");
      writeFileSync(join(w.run, "podman-stop-gate"), "");
      w.podmanRuns();
      assert.deepEqual(
        w.actions.start({ action, name: "web", force }, async () => w.projects),
        { ok: true },
      );
      await until(() => steps(w).includes("stop"), "the box is being stopped");
      const starter = starterIn(w, "web");
      if (action === "stop") {
        assert.notEqual(await starter.code, 0);
        assert.equal(starter.stderr(), `Agentbox: ${OWN_STARTER_SENTENCES.busy}\n`);
      } else {
        await until(() => starter.stderr() !== "", "the start says that it waits");
        assert.equal(starter.stderr(), `Agentbox: ${OWN_STARTER_SENTENCES.swapping}\n`);
      }
      writeFileSync(join(w.run, "podman-stop-go"), "");
      if (action === "restart") assert.equal(await starter.code, 0, starter.stderr());
      await w.actions.settled();
      assert.equal(w.actions.list().find((j) => j.name === "web")?.state, "done");
      assert.ok(!existsSync(join(w.run, "podman-broken")), "the session ran in a running box");
      assertOneBox(w, "web", action === "stop" ? "exited" : "running", action);
    }
});

test("B32: a program that runs in the box without a session keeps Set Up Again from swapping it: in use, the box as it was, a paused one paused", async () => {
  for (const state of ["running", "paused"]) {
    const w = world();
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    const file = join(w.run, "podman-containers");
    writeFileSync(file, readFileSync(file, "utf8").replace('"running"', `"${state}"`));
    const before = readFileSync(file, "utf8");
    writeFileSync(join(w.run, "podman-top"), "57          node server.js\n");
    w.podmanRuns();
    assert.equal((await w.act({ action: "renew", name: "web" })).state, "inUse", state);
    assert.deepEqual(
      steps(w),
      state === "paused" ? ["build", "ps", "unpause", "top", "pause"] : ["build", "ps", "top"],
    );
    assert.equal(readFileSync(file, "utf8"), before, state);
    assertOneBox(w, "web", state, state);
    rmSync(join(w.run, "podman-top"));
    assert.equal((await w.act({ action: "renew", name: "web" })).state, "done", state);
  }
  // A step before the box's stop fails: a paused one is paused again too.
  const p = world();
  p.project("web");
  await p.act({ action: "new", name: "web", project: "prj_web" });
  const containers = join(p.run, "podman-containers");
  const paused = readFileSync(containers, "utf8").replace('"running"', '"paused"');
  writeFileSync(
    containers,
    paused + paused.replace(containerName("web"), asideName("web")).replace(/"id":"a/, '"id":"b'),
  );
  writeFileSync(join(p.run, "podman-fail"), "rm\n");
  assert.equal((await p.act({ action: "renew", name: "web" })).state, "refused");
  assert.deepEqual(containersOf(p)[0], [containerName("web"), "paused"]);
  // Podman could not say what runs: nothing is swapped either.
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-fail"), "top\n");
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "refused");
  assertOneBox(w, "web", "running", "no answer");
});

test("B32: only a box's first process and its sleep are nothing that runs in it", () => {
  const head = "PID         COMMAND\n1           /run/podman-init -- sleep infinity\n";
  for (const [text, idle] of [
    [head, true],
    [`${head}2           sleep infinity  \n`, true],
    [`${head}2           sleep infinity\n31          sleep 60\n`, false],
    [`${head}2           sleep infinity\n31          bash -c sleep infinity\n`, false],
    [`${head}2           sleep infinity\n12          [node] <defunct>\n`, false],
    [`${head}2           sleep infinity\n10          1 sleep infinity\n`, false],
    // An own Containerfile may name another command: the one the first process was given, and only that.
    ["PID COMMAND\n1 /run/podman-init -- tail -f /dev/null\n2 tail -f /dev/null\n", true],
    ["PID COMMAND\n1 /run/podman-init -- tail -f /dev/null\n2 tail -f /dev/null\n9 tail -f /dev/zero\n", false],
    // The node image's entrypoint stands before it and becomes the command.
    ["PID COMMAND\n1 /run/podman-init -- docker-entrypoint.sh tail -f /dev/null\n2 tail -f /dev/null\n", true],
    ["PID COMMAND\n1 /run/podman-init -- docker-entrypoint.sh tail -f /dev/null\n7 node x.js\n", false],
    // The plugin's own look at what listens in the box, but no other `grep`.
    [`${head}2           sleep infinity\n31          ${podmanPortsArgv("web").slice(4).join(" ")}\n`, true],
    [`${head}2           sleep infinity\n31          grep -hs -e x /proc/net/tcp /proc/net/tcp6\n`, false],
    ["PID         COMMAND\n", false],
    ["", false],
  ] as const)
    assert.equal(onlyIdles(text), idle, JSON.stringify(text));
});

const SWAP_RUNS = propertyOptions({ seed: 215, numRuns: 6 });

test("B48: the stop of an idle box asks its programs to end first; a session that holds it keeps it, and no list names that; a start meanwhile waits and then runs in it", async (t) => {
  const w = world();
  t.after(() => writeFileSync(join(w.run, "podman-stop-go"), ""));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const web = () => w.actions.list().find((job) => job.name === "web");
  const ends = sessionIn(w, "web");
  w.podmanRuns();
  assert.deepEqual(w.actions.stopIdle("web"), { ok: true });
  assert.equal(web()?.action, "stop", "under way it shows as any other");
  await w.actions.settled();
  assert.equal(web(), undefined);
  assert.deepEqual(w.podmanRuns(), []);
  assert.ok(w.logs.includes("box action: stop web --idle: in use"), w.logs.join(" | "));
  ends();

  writeFileSync(join(w.run, "podman-session-ms"), "1");
  writeFileSync(join(w.run, "podman-stop-gate"), "");
  assert.deepEqual(w.actions.stopIdle("web"), { ok: true });
  assert.deepEqual(w.actions.stopIdle("web"), { ok: false, reason: "busy" });
  const runs: string[][] = [];
  await until(() => runs.push(...w.podmanRuns()) > 1, "the box is being stopped");
  assert.deepEqual(runs, [[...podmanEndProgramsArgv("web")], ["stop", containerName("web")]]);
  const starter = starterIn(w, "web");
  await until(() => starter.stderr() !== "", "the start says that it waits");
  assert.equal(starter.stderr(), `Agentbox: ${OWN_STARTER_SENTENCES.swapping}\n`);
  writeFileSync(join(w.run, "podman-stop-go"), "");
  assert.equal(await starter.code, 0, starter.stderr());
  await w.actions.settled();
  assert.equal(web()?.state, "done");
  assertOneBox(w, "web", "running", "the start started it again");
});

test("B47: a force asks every program of the box but its first process and the command that one runs, with all that belongs to it, to end, and waits for them, five seconds at most", () => {
  const argv = podmanEndProgramsArgv("web");
  assert.deepEqual(argv.slice(0, 6), [
    "exec",
    "--user=1000:1000",
    "--workdir=/",
    containerName("web"),
    "node",
    "--input-type=commonjs",
  ]);
  assert.deepEqual(argv.slice(6), ["-e", END_PROGRAMS_SCRIPT]);
  // The script with a box made up around it: it gets no process and no clock of this machine.
  const run = (stubborn: readonly number[]) => {
    const self = 40;
    // By pid, with its parent: 3 and 5 belong to the command the box was given (`tini -- sleep infinity`).
    const running = new Map([
      [1, 0],
      [2, 1],
      [3, 2],
      [5, 3],
      [7, 0],
      [19, 7],
      [33, 1],
      [self, 0],
    ]);
    const asked: Array<[number, string]> = [];
    let now = 0;
    const later: Array<() => void> = [];
    const world = {
      require: (module: string) => {
        assert.equal(module, "node:fs");
        return {
          readdirSync: (folder: string) => {
            assert.equal(folder, "/proc");
            return ["self", "net", "uptime", ...[...running.keys()].map(String)];
          },
          readFileSync: (path: string) => {
            const pid = Number(/^\/proc\/(\d+)\/stat$/.exec(path)?.[1]);
            // 19 ends while the look at it runs.
            if (!running.has(pid) || pid === 19) throw new Error("ENOENT");
            return `${pid} (a) b) S ${running.get(pid)} ${pid} ${pid} 0 -1`;
          },
        };
      },
      process: {
        pid: self,
        kill: (pid: number, signal: string) => {
          asked.push([pid, signal]);
          if (pid === 19) throw new Error("ESRCH");
        },
      },
      Date: { now: () => now },
      setTimeout: (work: () => void, ms: number) => {
        now += ms;
        // 7 takes a tenth of a second for its last writes; 19 was gone before it was asked.
        if (now >= 100) for (const pid of [7, 19, 33]) if (!stubborn.includes(pid)) running.delete(pid);
        later.push(work);
      },
    };
    new Function(...Object.keys(world), "globalThis", END_PROGRAMS_SCRIPT)(...Object.values(world));
    for (let work = later.shift(); work !== undefined; work = later.shift()) work();
    return { asked, waited: now };
  };
  const all = [7, 19, 33].map((pid) => [pid, "SIGTERM"]);
  assert.deepEqual(run([]), { asked: all, waited: 100 });
  assert.deepEqual(run([33]), { asked: all, waited: PROGRAMS_END_MS });
  assert.equal(PROGRAMS_END_MS, 5_000);
});

test("B32: starts and Set Up Again in any order: each start runs in a box that runs, and no box is swapped while a session runs in it", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-session-ms"), "500");
  // When a start comes: once Podman was started so often since the job began, and so many ms later. By steps, so the
  // short time between two of them is met on a slow machine too.
  const start = fc.record({ steps: fc.integer({ min: 0, max: 5 }), ms: fc.integer({ min: 0, max: 100 }) });
  await fc.assert(
    fc.asyncProperty(fc.array(start, { minLength: 1, maxLength: 3 }), async (starts) => {
      let steps = 0;
      w.podmanRuns();
      let jobEnded = false;
      const job = w.act({ action: "renew", name: "web" }).finally(() => (jobEnded = true));
      const sessions = starts.map(async ({ steps: after, ms }) => {
        // A job that ended in use takes fewer steps.
        await until(() => (steps += w.podmanRuns().length) >= after || jobEnded, "the step", { everyMs: 5 });
        await pause(ms);
        const starter = starterIn(w, "web");
        return { code: await starter.code, stderr: starter.stderr() };
      });
      try {
        const ended = await Promise.all(sessions);
        const { state } = await job;
        assert.ok(state === "done" || state === "inUse", state);
        for (const { code, stderr } of ended) assert.equal(code, 0, stderr);
        assert.equal(existsSync(join(w.run, "podman-broken")), false, "no swap under a session");
        assertOneBox(w, "web", "running", state);
      } finally {
        // The next run takes the same box: over before it, this one's failure is the one that is reported.
        await Promise.allSettled([job, ...sessions]);
      }
    }),
    SWAP_RUNS,
  );
});

test("B29: Delete Box without data removes only the container; Create Box again keeps the home and the port", async () => {
  const w = world();
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  await w.act({ action: "rm", name: "web" });
  assert.deepEqual(w.podmanRuns(), [
    ["container", "exists", asideName("web")],
    ["rm", "--force", "--ignore", containerName("web"), asideName("web")],
  ]);
  assert.ok(existsSync(join(w.boxHome("web"), ".gitconfig")));
  assert.ok(lstatSync(w.historyLink(web)).isSymbolicLink());

  const again = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(again.state, "done");
  const runs = w.podmanRuns();
  // Owners go only to what is still the daemon user's: the home and the project folder are the box's since the first.
  assert.deepEqual(
    runs.filter((argv) => argv[0] === "unshare"),
    [],
  );
  assert.ok(runs.find((argv) => argv[0] === "run")?.includes("--publish=127.0.0.1:27500:27500"));
});

test("B29: Create Box for another project of the same folder name never takes the home a deleted box kept: it fails as another project's box data with nothing run or changed, also in box mode", async () => {
  for (const boxMode of [false, true]) {
    const label = `box mode ${boxMode}`;
    const w = world(undefined, undefined, boxMode);
    nestedProject(w, "a/web", "a");
    assert.equal((await w.act({ action: "new", name: "web", project: "prj_a" })).state, "done", label);
    const secret = join(w.boxHome("web"), ".claude", ".credentials.json");
    mkdirSync(dirname(secret), { recursive: true });
    writeFileSync(secret, "project a's login\n");
    assert.equal((await w.act({ action: "rm", name: "web" })).state, "done", label);
    const kept = readFileSync(w.record("web"), "utf8");
    nestedProject(w, "b/web", "b");
    w.podmanRuns();

    const job = await w.act({ action: "new", name: "web", project: "prj_b" });
    assert.deepEqual([job.state, job.reason], ["failed", OTHER_PROJECTS_DATA], label);
    assert.deepEqual(w.podmanRuns(), [], label);
    // Nothing removed in silence, and the record still names project a.
    assert.equal(readFileSync(secret, "utf8"), "project a's login\n", label);
    assert.equal(readFileSync(w.record("web"), "utf8"), kept, label);
    assert.ok(
      w.logs.includes("box action: new web: failed (the box's kept home and record belong to another project folder)"),
      `${label}: ${w.logs.join(" | ")}`,
    );
  }
});

test("B29: a kept home whose record is unreadable or gone is never handed to a project either: Create Box fails as another project's box data, in box mode as kept data without a record", async () => {
  for (const boxMode of [false, true]) {
    for (const damage of ["unreadable", "gone"] as const) {
      const label = `box mode ${boxMode}, record ${damage}`;
      const w = world(undefined, undefined, boxMode);
      w.project("web");
      assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done", label);
      const secret = join(w.boxHome("web"), ".claude", ".credentials.json");
      mkdirSync(dirname(secret), { recursive: true });
      writeFileSync(secret, "a login\n");
      assert.equal((await w.act({ action: "rm", name: "web" })).state, "done", label);
      if (damage === "unreadable") writeFileSync(w.record("web"), "{not json");
      else rmSync(w.record("web"));
      w.podmanRuns();

      const job = await w.act({ action: "new", name: "web", project: "prj_web" });
      const reason = boxMode ? KEPT_WITHOUT_RECORD : OTHER_PROJECTS_DATA;
      assert.deepEqual([job.state, job.reason], ["failed", reason], label);
      assert.deepEqual(w.podmanRuns(), [], label);
      assert.equal(readFileSync(secret, "utf8"), "a login\n", label);
    }
  }
});

test("B29: Create Box refuses a project folder Claude names as another box's (`a-b` and `a/b`): nothing run, the other box's history link left, also when that box was deleted without data, and also in box mode", async () => {
  for (const boxMode of [false, true]) {
    for (const dashFirst of [false, true]) {
      const label = `box mode ${boxMode}, a-b first ${dashFirst}`;
      const w = world(undefined, undefined, boxMode);
      const dash = nestedProject(w, "a-b", "dash");
      const nested = nestedProject(w, "a/b", "nested");
      assert.equal(transcriptsSlug(dash), transcriptsSlug(nested));
      const [first, second] = dashFirst
        ? [
            { name: "a-b", project: "prj_dash" },
            { name: "b", project: "prj_nested" },
          ]
        : [
            { name: "b", project: "prj_nested" },
            { name: "a-b", project: "prj_dash" },
          ];
      assert.equal((await w.act({ action: "new", ...first })).state, "done", label);
      const link = w.historyLink(dash);
      const target = readlinkSync(link);
      assert.ok(target.startsWith(`${w.boxHome(first.name)}/`), label);
      for (const kept of [false, true]) {
        if (kept) assert.equal((await w.act({ action: "rm", name: first.name })).state, "done", label);
        w.podmanRuns();
        const job = await w.act({ action: "new", ...second });
        assert.deepEqual([job.state, job.reason], ["failed", SHARED_HISTORY_NAME], `${label}, kept ${kept}`);
        assert.deepEqual(w.podmanRuns(), [], `${label}, kept ${kept}`);
        assert.equal(readlinkSync(link), target, `${label}, kept ${kept}`);
        assert.equal(existsSync(w.record(second.name)), false, `${label}, kept ${kept}`);
      }
      // Once the other box is deleted with its data, the folder takes its own box and history link.
      assert.equal((await w.act({ action: "rm", name: first.name, data: true })).state, "done", label);
      assert.equal((await w.act({ action: "new", ...second })).state, "done", label);
      assert.ok(readlinkSync(link).startsWith(`${w.boxHome(second.name)}/`), label);
    }
  }
});

test("B29: the kept home comes back to its own project also when its record names the folder through a link", async () => {
  const w = world();
  const web = w.project("web");
  symlinkSync(join(w.root, "code"), join(w.root, "link-code"));
  // A record as written before the check, naming the same folder through a link.
  mkdirSync(join(w.dataDir, "boxes", "web"), { recursive: true });
  writeFileSync(
    w.record("web"),
    JSON.stringify({ port: 47150, project: join(w.root, "link-code", "web"), worktrees: null }),
  );
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).project, web);
  assert.ok(
    w
      .podmanRuns()
      .find((argv) => argv[0] === "run")
      ?.includes("--publish=127.0.0.1:47150:47150"),
  );
});

test("B29: a link in place of a folder leads to nothing: Delete Box with data removes the box's own files only, and a folder of the user's own stays in place of the history link", async () => {
  const w = world();
  const web = w.project("web");
  // The user's own Claude history of this folder from before: the plugin makes no link over it.
  const own = w.historyLink(web);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "chat.jsonl"), "mine\n");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.ok(lstatSync(own).isDirectory());
  assert.ok(w.logs.includes("box new: no history link for web, something else is at its place"));

  // The box puts links in its home to the daemon user's files: deleting with data removes the links, not their targets.
  const victim = join(w.root, "victim");
  mkdirSync(victim);
  writeFileSync(join(victim, "secret"), "keep\n");
  symlinkSync(victim, join(w.boxHome("web"), "linked-folder"));
  symlinkSync(join(victim, "secret"), join(w.boxHome("web"), "linked-file"));
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.equal(job.state, "done");
  assert.equal(readFileSync(join(victim, "secret"), "utf8"), "keep\n");
  assert.equal(readFileSync(join(own, "chat.jsonl"), "utf8"), "mine\n");
  assert.ok(existsSync(web));
});

test("B29: in built-in mode a box is made only for a Paseo project: Create Box without one is refused, and a project that is gone, of another folder name or behind a link fails as no project folder with nothing run", async () => {
  const w = world();
  w.project("web");
  assert.deepEqual(w.actions.start({ action: "new", name: "web" }), { ok: false, reason: "noProject" });

  const other = w.project("other");
  const linked = join(w.root, "linked");
  symlinkSync(other, linked);
  w.projects.push({ id: "prj_linked", rootPath: join(linked) });
  const behind = join(w.root, "via", "api");
  mkdirSync(join(w.root, "via"));
  symlinkSync(other, behind);
  w.projects.push({ id: "prj_behind", rootPath: behind });
  for (const [name, project] of [
    ["web", "prj_gone"],
    ["web", "prj_other"],
    ["linked", "prj_linked"],
    ["api", "prj_behind"],
  ] as const) {
    const job = await w.act({ action: "new", name, project });
    assert.deepEqual([job.state, job.reason], ["failed", "no project folder"], `${name} ${project}`);
  }
  assert.deepEqual(w.podmanRuns(), []);
  onlyMissingMarks(w.dataDir, ["api", "linked", "web"]);
});

test("B29: a missing Git value gets no entry and a log line; a value is quoted and escaped, never a line of its own", async () => {
  const w = world({ email: 'a"b\\c@example.com' });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(
    readFileSync(join(w.boxHome("web"), ".gitconfig"), "utf8"),
    '[user]\n\temail = "a\\"b\\\\c@example.com"\n',
  );
  assert.ok(w.logs.includes("box new: the daemon user's Git user.name is not set, the box gets none"));

  const none = world({});
  none.project("web");
  await none.act({ action: "new", name: "web", project: "prj_web" });
  assert.ok(!existsSync(join(none.boxHome("web"), ".gitconfig")));
  assert.ok(none.logs.includes("box new: the daemon user's Git user.email is not set, the box gets none"));
});

test("B298: the Git name of the settings goes into a new box and into one that is there with Set Up Again; one that isn't chosen comes from the computer's Git, and settings that can't be read leave a box as it is", async () => {
  let git: ChosenGit | null = { name: "Ada Example", email: "" };
  const w = world(undefined, undefined, false, { git: () => git });
  writeFileSync(join(w.home, "git-user.email"), "computer@example.com\n");
  const written = (name: string) => readFileSync(join(w.boxHome(name), ".gitconfig"), "utf8");
  // Those since it was last asked.
  const execs = () => w.podmanRuns().filter((argv) => argv[0] === "exec" && argv.includes(GIT_IDENTITY_SCRIPT));
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(written("web"), '[user]\n\tname = "Ada Example"\n\temail = "computer@example.com"\n');

  git = { name: "Bo Example", email: "bo@example.com" };
  await w.act({ action: "renew", name: "web" });
  assert.deepEqual(execs(), [gitIdentityExec("web", "name", "Bo Example", "email", "bo@example.com")]);

  git = null;
  await w.act({ action: "renew", name: "web" });
  assert.deepEqual(execs(), [], "the box keeps what it has");
  assert.ok(
    w.logs.includes("box renew: the boxes' settings could not be read, the box keeps its own Git name and e-mail"),
  );
  w.project("blog");
  await w.act({ action: "new", name: "blog", project: "prj_blog" });
  assert.match(written("blog"), /email = "computer@example\.com"/, "a new box gets the computer's");
  assert.ok(
    w.logs.includes(
      "box new: the boxes' settings could not be read, the box gets the daemon user's Git name and e-mail",
    ),
  );
});

test("B153: a Git the program check refuses is said as refused with its path and why at Create Box and at Set Up Again, never as not set or not readable", async () => {
  const w = world();
  w.project("web");
  // Git alone: a link in a safe folder first on the PATH, to a folder the group can write.
  const bin = join(w.root, "git-bin");
  const lib = join(w.root, "git-lib");
  mkdirSync(bin);
  mkdirSync(lib);
  writeFileSync(join(lib, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(lib, 0o775);
  symlinkSync(join(lib, "git"), join(bin, "git"));
  w.daemonEnv.PATH = `${bin}:${PATH}`;
  const said = (action: string, key: string, keeps: string) =>
    `box ${action}: the daemon user's Git user.${key} was not read, as Git was refused (${lib} is writable by group or others), the box ${keeps}`;

  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.ok(!existsSync(join(w.boxHome("web"), ".gitconfig")));
  const git = () => w.logs.filter((line) => line.includes("daemon user's Git"));
  assert.deepEqual(git(), [said("new", "name", "gets none"), said("new", "email", "gets none")]);

  w.logs.length = 0;
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(git(), [said("renew", "name", "keeps its own"), said("renew", "email", "keeps its own")]);
  assert.ok(!w.podmanRuns().some((argv) => argv[0] === "exec"));
});

test("B29 B150: a Podman step that fails ends the job refused with the step as its reason, its exit code and Podman's reason only in the log line", async () => {
  const w = world();
  w.project("web");
  writeFileSync(join(w.run, "podman-fail"), "run\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED.run]);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    // The last asks for a container the refused run left.
    ["image", "unshare", "run", "ps"],
  );
  assert.ok(
    w.logs.includes(`box action: new web: refused (${PODMAN_STEP_REFUSED.run}, exit 125: ${MARKER})`),
    w.logs.join("\n"),
  );
  assert.ok(!JSON.stringify(w.actions.list()).includes(MARKER));

  // The image check too: an exit other than 0 (there) or 1 (not there) builds nothing and makes nothing.
  writeFileSync(join(w.run, "podman-fail"), "image\n");
  const check = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([check.state, check.reason], ["refused", PODMAN_STEP_REFUSED.imageCheck]);
  assert.deepEqual(w.podmanRuns(), [["image", "exists", BOX_IMAGE]]);
  assert.ok(w.logs.includes(`box action: new web: refused (${PODMAN_STEP_REFUSED.imageCheck}, exit 125)`));

  // What a program in the box printed is none of Podman's reasons.
  writeFileSync(join(w.run, "podman-fail"), "exec\n");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).reason, PODMAN_STEP_REFUSED.rights);
  assert.ok(
    w.logs.includes(`box action: new web: refused (${PODMAN_STEP_REFUSED.rights}, exit 125)`),
    w.logs.join("\n"),
  );
});

test("B129: pasta too old is read from each way it says so: the new release's remap refusal, and the option it does not know in glibc's, musl's or a translated getopt message; no other pasta error", () => {
  const failed = (out: string) => `Error: pasta failed with exit code 1:\n${out}\n`;
  for (const out of [
    "Invalid address to remap to host: none",
    "pasta: unrecognized option '--map-guest-addr'",
    "pasta: unrecognized option '--map-host-loopback'",
    "pasta: unrecognized option: map-guest-addr",
    "pasta: unrecognized option: map-host-loopback",
    "pasta: Unbekannte Option »--map-guest-addr«",
  ])
    assert.equal(pastaTooOld(failed(out)), true, out);
  for (const out of [
    "Failed to open tun/tap interface: No such device",
    "pasta: unrecognized option '--frobnicate'",
    "pasta: unrecognized option: frobnicate",
  ])
    assert.equal(pastaTooOld(failed(out)), false, out);
  assert.equal(pastaTooOld("Error: unrecognized option: map-guest-addr\n"), false, "not pasta's");
});

test("B105: a box run that pasta refuses as too old ends the job failed with the fixed reason naming pasta and its least release, and the creation mark says so to the starters", async () => {
  const w = world();
  w.project("web");
  writeFileSync(join(w.run, "podman-pasta"), "");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["failed", PASTA_TOO_OLD]);
  assert.match(PASTA_TOO_OLD, /pasta.*after 9 April 2025/);
  assert.equal(readFileSync(join(w.dataDir, "boxes", "web", CREATING_FILE), "utf8"), CREATE_PASTA_TOO_OLD);
  assert.ok(
    w.logs.some((l) => l.includes("pasta") && l.includes("too old")),
    w.logs.join("\n"),
  );
  // The container Podman made before pasta refused goes, so the next try meets pasta again, not the name in use.
  const runs = w.podmanRuns();
  const failedRun = runs.findIndex((argv) => argv[0] === "run" && !argv.includes("--rm"));
  assert.deepEqual(
    runs.slice(failedRun + 1).map((argv) => argv[0]),
    ["ps", "rm"],
  );
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), "");
  // Set Up Again of a box deleted without its data meets the same pasta.
  rmSync(join(w.run, "podman-pasta"));
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(existsSync(join(w.dataDir, "boxes", "web", CREATING_FILE)), false, "the box was made");
  await w.act({ action: "rm", name: "web" });
  writeFileSync(join(w.run, "podman-pasta"), "");
  const again = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([again.state, again.reason], ["failed", PASTA_TOO_OLD]);
  // B129: no old box to bring back: its next start says pasta too, not that the box could not start.
  assert.equal(readFileSync(join(w.dataDir, "boxes", "web", CREATING_FILE), "utf8"), CREATE_PASTA_TOO_OLD);
});

const PORT_IN_USE =
  "Error: pasta failed with exit code 1:\nFailed to bind port 27500 (Address already in use) for option (-t 127.0.0.1/27500-27500:27500-27500)";

test("B27: a run Podman refuses for the box's name or its preview port says so with its fixed reason, the port from the box's own record, and nothing Podman printed reaches job or log", async () => {
  const w = world();
  w.project("web");
  // Refused at every port it tries: it keeps its own, and the job names that.
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "rm", name: "web" });
  writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE);
  const port = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([port.state, port.reason, port.port], ["failed", PREVIEW_PORT_TAKEN, 27500]);
  assert.ok(w.logs.includes(`box action: new web: failed (${PREVIEW_PORT_TAKEN}: 27500)`), w.logs.join("\n"));
  // The refused run's container is gone, so the next try works once the port is free.
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), "");
  rmSync(join(w.run, "podman-run-refuses"));
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");

  const there = `${JSON.stringify({ id: "c".repeat(64), name: containerName("web"), run: "another" })}\n`;
  writeFileSync(join(w.run, "podman-containers"), there);
  const name = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([name.state, name.reason, name.port], ["failed", BOX_NAME_TAKEN, undefined]);
  assert.ok(w.logs.includes(`box action: new web: failed (${BOX_NAME_TAKEN})`), w.logs.join("\n"));
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), there);
  assert.ok(!`${w.logs.join("\n")}${JSON.stringify(w.actions.list())}`.includes("PODMAN-OUTPUT-MARKER"));
});

test("B197 B27: a further preview port that is taken is named, the box's first one when Podman names none of its own", async () => {
  const w = world(undefined, undefined, false, { previews: () => 3 });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "rm", name: "web" });
  for (const [said, port] of [
    [27101, 27101],
    [27103, 27500],
    [27501, 27500],
  ] as const) {
    writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE.replaceAll("27500", String(said)));
    // As for a start, which leaves the box its port.
    await w.actions.ensure("web", "prj_web", async () => w.projects);
    await w.actions.settled();
    const job = w.actions.list().find((j) => j.name === "web")!;
    assert.deepEqual([job.state, job.reason, job.port], ["failed", PREVIEW_PORT_TAKEN, port], String(said));
    assert.equal(boxJobSchema.parse(job).port, port);
  }
});

/** The first preview port in the record of the box `name`. */
const portOf = (w: ReturnType<typeof world>, name: string): number =>
  (JSON.parse(readFileSync(w.record(name), "utf8")) as { port: number }).port;

test("B231 B27: Create Box makes a new box with the next preview port while another program holds one of its own, also a further one, and leaves nothing of the refused tries", async () => {
  const w = world(undefined, undefined, false, { previews: () => 5 });
  w.project("web");
  w.project("api");
  const held = join(w.run, "podman-taken-ports");
  // The first port of the first slot, and the last further one of the second.
  writeFileSync(held, "27500\n27107\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason, job.port], ["done", null, undefined], w.logs.join("\n"));
  assert.equal(portOf(w, "web"), 27502);
  const ports = [27502, 27108, 27109, 27110, 27111];
  assert.deepEqual(
    previewArgs(w.podmanRuns()).filter((arg) => arg.startsWith("--publish")),
    ports.map((port) => `--publish=127.0.0.1:${port}:${port}`),
  );
  assert.deepEqual(containersOf(w), [[containerName("web"), "running"]]);
  assert.deepEqual(
    w.logs.filter((line) => line.includes("preview port")),
    [
      "box web: another program holds its preview port 27500, so it gets 27501",
      "box web: another program holds its preview port 27107, so it gets 27502",
    ],
  );
  // Free again, the lowest goes to the next box.
  writeFileSync(held, "");
  await w.act({ action: "new", name: "api", project: "prj_api" });
  assert.equal(portOf(w, "api"), 27500);
});

test("B231 B27: Create Box gives up after ten preview ports other programs hold, naming the last, and the next try works once that is free", async () => {
  const w = world();
  w.project("web");
  const held = join(w.run, "podman-taken-ports");
  writeFileSync(held, Array.from({ length: 100 }, (_, i) => `${PREVIEW_PORTS.first + i}\n`).join(""));
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason, job.port], ["failed", PREVIEW_PORT_TAKEN, 27509]);
  assert.equal(w.podmanRuns().filter(([step, detach]) => step === "run" && detach === "--detach").length, 10);
  assert.deepEqual([portOf(w, "web"), containersOf(w)], [27509, []]);
  writeFileSync(held, "27500\n");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.equal(portOf(w, "web"), 27509);
});

test("B231 B27: a box that never ran gets the next preview port also at a later Create Box, and nobody is told", async () => {
  const w = world();
  w.project("web");
  const create = () => w.act({ action: "new", name: "web", project: "prj_web" });
  const [held, refuses] = [join(w.run, "podman-taken-ports"), join(w.run, "podman-run-refuses")];
  // The first try fails for something else, which leaves the record; then another program takes the port.
  writeFileSync(refuses, "Error: no space left on device\n");
  assert.equal((await create()).state, "refused");
  assert.equal(portOf(w, "web"), 27500);
  rmSync(refuses);
  writeFileSync(held, "27500\n");
  const made = await create();
  assert.deepEqual([made.state, made.moved], ["done", undefined], w.logs.join("\n"));
  const record = readFileSync(w.record("web"), "utf8");
  assert.deepEqual([portOf(w, "web"), record.includes("made")], [27501, false]);
});

/** Starts the box's project as an agent does whose box is missing (`BoxActions.ensure`), to the job's end. */
async function ensured(w: ReturnType<typeof world>, name: string) {
  await w.actions.ensure(name, `prj_${name}`, async () => w.projects);
  await w.actions.settled();
  return w.actions.list().find((j) => j.name === name)!;
}

test("B314 B27: Create Box and Set Up Again move a box whose preview port is taken to the next free place with all its ports, say the new address and keep home and chats; a free port stays", async () => {
  for (const boxMode of [false, true]) {
    const w = world(undefined, undefined, boxMode, { previews: () => 3 });
    w.project("web");
    const held = join(w.run, "podman-taken-ports");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    const chat = join(w.boxHome("web"), "chat");
    writeFileSync(chat, "kept");
    const published = () => previewArgs(w.podmanRuns()).filter((arg) => arg.startsWith("--publish"));
    const all = (ports: readonly number[]) => ports.map((port) => `--publish=127.0.0.1:${port}:${port}`);

    // Stopped, its port goes to another program; also a further one of the next place is taken.
    await w.act({ action: "stop", name: "web" });
    writeFileSync(held, "27500\n27105\n");
    w.podmanRuns();
    const again = await w.act({ action: "renew", name: "web" });
    assert.deepEqual([again.state, again.moved], ["done", { from: 27500, to: 27502 }], w.logs.join("\n"));
    assert.deepEqual(boxJobSchema.parse(again).moved, again.moved);
    assert.equal(portOf(w, "web"), 27502);
    assert.deepEqual(published(), all([27502, 27108, 27109]));
    assertOneBox(w, "web", "exited", "stopped as it was");

    // Taken away with its data kept: the same at Create Box.
    await w.act({ action: "rm", name: "web" });
    writeFileSync(held, "27109\n");
    w.podmanRuns();
    const made = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([made.state, made.moved], ["done", { from: 27502, to: 27500 }], w.logs.join("\n"));
    assert.deepEqual(published(), all([27500, 27100, 27101]));
    assert.equal(readFileSync(chat, "utf8"), "kept");

    // Free: both keep it, and there is nothing to say.
    for (const request of [
      { action: "renew", name: "web" },
      { action: "rm", name: "web" },
      { action: "new", name: "web", project: "prj_web" },
    ]) {
      const kept = await w.act(request);
      assert.deepEqual([kept.state, kept.moved, portOf(w, "web")], ["done", undefined, 27500], request.action);
    }
  }
});

test("B314: a job that gave a box another preview port says which of its ports was taken, where that is not the first one", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  const held = join(w.run, "podman-taken-ports");
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(held, "27100\n");
  const further = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([further.moved, further.taken], [{ from: 27500, to: 27501 }, 27100]);
  assert.equal(boxJobSchema.parse(further).taken, 27100);
  writeFileSync(held, "27501\n");
  assert.deepEqual((await w.act({ action: "stop", name: "web" })).moved, undefined);
  const first = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([first.moved, "taken" in first], [{ from: 27501, to: 27500 }, false]);

  // A creation cut off at another port, whose box is then set up again: no job knows any more what was taken.
  const note = `${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)} 27503`;
  writeFileSync(join(w.dataDir, "boxes", "web", "run"), note);
  const later = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([later.moved, later.taken], [{ from: 27503, to: 27500 }, null]);
});

test("B314: a box of the older range moves whole to the new one, and never to a place another box has or had before its swap", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  for (const name of ["old", "web"]) w.project(name);
  await w.act({ action: "new", name: "old", project: "prj_old" });
  writeFileSync(w.record("old"), readFileSync(w.record("old"), "utf8").replace("27500", "47101"));
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(portOf(w, "web"), 27500);
  writeFileSync(join(w.run, "podman-taken-ports"), "47101\n");
  w.podmanRuns();
  assert.deepEqual((await w.act({ action: "renew", name: "old" })).moved, { from: 47101, to: 27502 });
  assert.deepEqual(
    previewArgs(w.podmanRuns()).filter((arg) => arg.startsWith("--publish")),
    [27502, 27108].map((port) => `--publish=127.0.0.1:${port}:${port}`),
  );
});

test("B314: an update, a Start and a start that makes a missing box leave a box that ran its preview port, name the taken one and leave the box as it was", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  w.project("web");
  const held = join(w.run, "podman-taken-ports");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "stop", name: "web" });
  const record = readFileSync(w.record("web"), "utf8");
  for (const port of [27500, 27100]) {
    writeFileSync(held, `${port}\n`);
    const update = await w.builtIn.renew("web", 60_000, "there", false);
    assert.deepEqual(update.kind === "failed" && [update.failure, update.port], ["portTaken", port]);
    for (const action of ["start", "restart"]) {
      const start = await w.act({ action, name: "web" });
      assert.deepEqual([start.state, start.reason, start.port], ["failed", PREVIEW_PORT_TAKEN, port], action);
      assert.ok(w.logs.includes(`box action: ${action} web: failed (${PREVIEW_PORT_TAKEN}: ${port})`));
    }
    assert.equal(readFileSync(w.record("web"), "utf8"), record);
    assertOneBox(w, "web", "exited", "as it was");
  }
  // Any other refusal of Podman's is one as before.
  writeFileSync(held, "");
  writeFileSync(join(w.run, "podman-fail"), "start\n");
  assert.equal((await w.act({ action: "start", name: "web" })).reason, PODMAN_STEP_REFUSED.start);
  rmSync(join(w.run, "podman-fail"));

  await w.act({ action: "rm", name: "web" });
  writeFileSync(held, "27500\n");
  const missing = await ensured(w, "web");
  assert.deepEqual([missing.state, missing.reason, missing.port], ["failed", PREVIEW_PORT_TAKEN, 27500]);
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  assert.ok(!JSON.stringify(w.actions.list()).includes(MARKER));
  // The next start in it says so too, until someone presses Create Box.
  const starter = starterIn(w, "web");
  assert.equal(await starter.code, 1);
  assert.equal(starter.stderr(), `Agentbox: ${OWN_STARTER_SENTENCES.madePortTaken.replace("<port>", "27500")}\n`);
  assert.deepEqual((await w.act({ action: "new", name: "web", project: "prj_web" })).moved, { from: 27500, to: 27501 });
});

test("B314 B30: a Set Up Again that finds no free place, or is cut off on its way to one, leaves the box its old port", async () => {
  const w = world();
  w.project("web");
  w.project("api");
  const held = join(w.run, "podman-taken-ports");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "stop", name: "web" });
  const record = readFileSync(w.record("web"), "utf8");
  writeFileSync(held, Array.from({ length: 100 }, (_, i) => `${PREVIEW_PORTS.first + i}\n`).join(""));
  const none = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([none.state, none.reason, none.port, none.moved], ["failed", PREVIEW_PORT_TAKEN, 27500, undefined]);
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  assertOneBox(w, "web", "exited", "the old box is back");

  // The daemon ends while the record names the new place and the old box lies put aside: another box gets neither.
  const { worktrees } = JSON.parse(record) as { worktrees: string };
  const swap = { there: true, running: false, port: 27500, worktrees, home: null, done: false, deletes: false };
  writeFileSync(join(w.dataDir, "boxes", "web", "swap.json"), JSON.stringify(swap));
  writeFileSync(w.record("web"), record.replace("27500", "27501"));
  const file = join(w.run, "podman-containers");
  writeFileSync(file, readFileSync(file, "utf8").replace(`"${containerName("web")}"`, `"${containerName("web")}.old"`));
  writeFileSync(held, "");
  await w.act({ action: "new", name: "api", project: "prj_api" });
  assert.equal(portOf(w, "api"), 27502);
  await w.builtIn.settleSwaps();
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  await w.act({ action: "rm", name: "api" });
  assertOneBox(w, "web", "exited", "the old box is back with its port");

  // So it is at Create Box, whether the last try fails for a taken port or for anything else.
  await w.act({ action: "rm", name: "web" });
  writeFileSync(held, Array.from({ length: 100 }, (_, i) => `${PREVIEW_PORTS.first + i}\n`).join(""));
  const create = () => w.act({ action: "new", name: "web", project: "prj_web" });
  const full = await create();
  assert.deepEqual([full.state, full.port, full.moved], ["failed", 27500, undefined]);
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  writeFileSync(held, "27500\n");
  assert.deepEqual((await create()).moved, { from: 27500, to: 27501 });
});

/** The box's containers, each with its first preview port. */
const portsOf = (w: ReturnType<typeof world>): [string, string][] =>
  notes<{ name: string; ports: string[] }>(join(w.run, "podman-containers")).map(({ name, ports }) => [
    name,
    ports[0]!,
  ]);

/** Cuts off the run at `port`, whose container Podman makes when it `comes` up; once `stopped` the plugin gets no answer any more. */
function cutRunAt(
  w: ReturnType<typeof world>,
  time: ReturnType<typeof manualClock>,
  port: number,
  { how, comes }: { how: "timeout" | "stopped"; comes: boolean },
): () => void {
  const podman = w.command.podman.bind(w.command);
  let cut = false;
  w.command.podman = async (argv, limits) => {
    if (cut && how === "stopped") return { ok: false, kind: how, reason: logLine`planted` };
    if (argv[0] !== "run" || !argv.includes(`--publish=127.0.0.1:${port}:${port}`)) return podman(argv, limits);
    if (comes) await podman(argv, limits);
    cut = true;
    if (how === "timeout") time.advance(BUILT_IN_RENEW_TIMEOUT_MS);
    return { ok: false, kind: how, reason: logLine`planted` };
  };
  return () => (w.command.podman = podman);
}

test("B314 B30: a Set Up Again cut off in its run at the new port keeps the box that runs, with its port in the record, and says the new address; else the old box is back at its own", async () => {
  for (const how of ["timeout", "stopped"] as const)
    for (const comes of [true, false]) {
      const why = `${how}, ${comes}`;
      const time = manualClock();
      const w = world(undefined, undefined, false, { clock: time.clock });
      w.project("web");
      await w.act({ action: "new", name: "web", project: "prj_web" });
      await w.act({ action: "stop", name: "web" });
      writeFileSync(join(w.run, "podman-taken-ports"), "27500\n");
      const podmanBack = cutRunAt(w, time, 27501, { how, comes });
      const job = await w.act({ action: "renew", name: "web" });
      assert.equal(job.state, "failed", why);
      podmanBack();
      const v = how === "timeout" ? w : world(undefined, undefined, false, { root: w.root });
      // The plugin's next start ends what its stop left; the row shows the address then.
      await v.builtIn.settleSwaps();
      const port = comes ? 27501 : 27500;
      assert.deepEqual(job.moved, comes && how === "timeout" ? { from: 27500, to: 27501 } : undefined, why);
      assertOneBox(v, "web", "exited", why);
      assert.deepEqual([portsOf(v), portOf(v, "web")], [[[containerName("web"), String(port)]], port], why);
      // The next box gets another one, and an update leaves the address as it is.
      for (const name of ["web", "api"]) if (v !== w || name !== "web") v.project(name);
      writeFileSync(join(w.run, "podman-taken-ports"), "");
      await v.act({ action: "new", name: "api", project: "prj_api" });
      assert.equal(portOf(v, "api"), comes ? 27500 : 27501, why);
      assert.equal((await v.builtIn.renew("web", 60_000, "there", false)).kind, "done", v.logs.join("\n"));
      assert.equal(portOf(v, "web"), port, why);
    }
});

test("B314 B30: a swap whose new container Podman made only after the old port was back in the record ends with the port of the container that is there, also with a note that can't be read", async () => {
  for (const runs of [true, false])
    for (const readable of runs ? [true] : [true, false]) {
      const w = world();
      w.project("web");
      await w.act({ action: "new", name: "web", project: "prj_web" });
      const [old] = notes<Record<string, unknown>>(join(w.run, "podman-containers"));
      const fresh = { ...old, id: "b".repeat(64), ports: ["27501"], state: runs ? "running" : "created" };
      const both = [{ ...old, name: asideName("web"), state: "exited" }, fresh];
      writeFileSync(join(w.run, "podman-containers"), both.map((one) => `${JSON.stringify(one)}\n`).join(""));
      const { worktrees } = JSON.parse(readFileSync(w.record("web"), "utf8")) as { worktrees: string | null };
      const note = { there: true, running: true, port: 27500, worktrees, home: null, done: false, deletes: false };
      writeFileSync(join(w.dataDir, "boxes", "web", SWAP_FILE), readable ? JSON.stringify(note) : "{");
      // Where the new one runs the record has the old port again, else still the new one.
      if (!runs) writeFileSync(w.record("web"), readFileSync(w.record("web"), "utf8").replace("27500", "27501"));
      await w.builtIn.settleSwaps();
      const port = runs ? 27501 : 27500;
      const why = `${runs}, ${readable}`;
      assert.deepEqual([portsOf(w), portOf(w, "web")], [[[containerName("web"), String(port)]], port], why);
    }
});

test("B314 B33: a Create Box cut off in its run at the new port keeps both ports for the box; the next one goes back to the port people know or says the new address, a start's to that port alone", async () => {
  for (const how of ["timeout", "stopped"] as const)
    for (const comes of [true, false])
      for (const next of ["free", "taken", "start"] as const) {
        const why = `${how}, ${comes}, ${next}`;
        const time = manualClock();
        const w = world(undefined, undefined, false, { clock: time.clock });
        const held = join(w.run, "podman-taken-ports");
        for (const name of ["web", "api"]) w.project(name);
        await w.act({ action: "new", name: "web", project: "prj_web" });
        await w.act({ action: "rm", name: "web" });
        writeFileSync(held, "27500\n");
        const podmanBack = cutRunAt(w, time, 27501, { how, comes });
        const job = await w.act({ action: "new", name: "web", project: "prj_web" });
        assert.deepEqual([job.state, job.moved], ["failed", undefined], why);
        podmanBack();
        if (comes) assert.deepEqual(portsOf(w), [[containerName("web"), String(portOf(w, "web"))]], why);
        writeFileSync(held, "");
        await w.act({ action: "new", name: "api", project: "prj_api" });
        assert.equal(portOf(w, "api"), 27502, why);
        if (next !== "free") writeFileSync(held, "27500\n");
        if (next === "start") {
          const start = await ensured(w, "web");
          assert.deepEqual([start.reason, start.port, start.moved], [PREVIEW_PORT_TAKEN, 27500, undefined], why);
          assert.equal(portOf(w, "web"), 27500, why);
          continue;
        }
        const again = await w.act({ action: "new", name: "web", project: "prj_web" });
        const port = next === "free" ? 27500 : 27501;
        assert.deepEqual(
          [again.state, again.moved],
          ["done", next === "free" ? undefined : { from: 27500, to: 27501 }],
          why,
        );
        assert.deepEqual(portsOf(w).at(-1), [containerName("web"), String(port)], why);
        assert.equal(portOf(w, "web"), port, why);
      }
});

test("B231 B27: a refused try whose container can't be removed is the last one, and the job names the port", async () => {
  const w = world();
  w.project("web");
  const held = join(w.run, "podman-taken-ports");
  writeFileSync(held, "27500\n");
  writeFileSync(join(w.run, "podman-fail"), "made\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason, job.port], ["failed", PREVIEW_PORT_TAKEN, 27500]);
  assert.equal(portOf(w, "web"), 27500);
  // It is that box until it ran: Set Up Again brings back a container that never did, Start then runs it.
  const neverRan = () => readFileSync(w.record("web"), "utf8").includes('"made":false');
  assert.equal((await w.act({ action: "renew", name: "web" })).port, 27500, "nor does Set Up Again go on beside it");
  assert.ok(neverRan());
  writeFileSync(held, "");
  assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
  assert.ok(!neverRan());
});

test("B231 B29: a box keeps its preview port at Create Box, Set Up Again and an update, also one of the older range, and no new box gets a port that goes with it", async () => {
  const w = world(undefined, undefined, false, { previews: () => 5 });
  for (const name of ["old", "web", "api"]) w.project(name);
  await w.act({ action: "new", name: "old", project: "prj_old" });
  // As an earlier version made it.
  const record = readFileSync(w.record("old"), "utf8").replace("27500", "47101");
  writeFileSync(w.record("old"), record);
  const published = () =>
    previewArgs(w.podmanRuns())
      .filter((arg) => arg.startsWith("--publish"))
      .map((arg) => Number(arg.split(":")[1]));
  const own = [47101, 27104, 27105, 27106, 27107];
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "old" })).state, "done");
  assert.deepEqual(published(), own);
  assert.equal((await w.builtIn.renew("old", 60_000, "there", false)).kind, "done", "as an update does");
  assert.deepEqual(published(), own);

  const all = [...own];
  for (const [name, first] of [
    ["web", 27500],
    ["api", 27502],
  ] as const) {
    assert.equal((await w.act({ action: "new", name, project: `prj_${name}` })).state, "done");
    assert.equal(portOf(w, name), first);
    all.push(...published());
  }
  assert.equal(new Set(all).size, 15, "no two boxes share a port");

  await w.act({ action: "rm", name: "old" });
  assert.equal((await w.act({ action: "new", name: "old", project: "prj_old" })).state, "done");
  assert.deepEqual(published(), own);
  assert.equal(readFileSync(w.record("old"), "utf8"), record);
});

/** What the last `podman run` of `runs` gives a box of its previews. */
const previewArgs = (runs: string[][]) =>
  runs
    .filter(([step, detach]) => step === "run" && detach === "--detach")
    .at(-1)!
    .filter((arg) => /^--(publish|env=PREVIEW|label=.*preview)/.test(arg));

test("B197: a box gets as many preview addresses as set when it is made or set up again, up and down, the first as before and all on 127.0.0.1", async () => {
  for (const boxMode of [false, true]) {
    let previews = 1;
    const origin = "https://host.example.com";
    const env = { AGENTBOX_PREVIEW_BASE: origin };
    const w = world(undefined, undefined, boxMode, { previews: () => previews, env });
    w.project("api");
    w.project("web");
    const args = (first: number, more: number[]) => {
      const ports = [first, ...more];
      const urls = ports.map((port) => `${origin}:${port}`);
      return [
        `--label=paseo-agentbox.preview-port=${first}`,
        ...(more.length === 0 ? [] : [`--label=paseo-agentbox.more-preview-ports=${more.join(",")}`]),
        ...ports.map((port) => `--publish=127.0.0.1:${port}:${port}`),
        `--env=PREVIEW_URL=${urls[0]}`,
        ...(more.length === 0 ? [] : [`--env=PREVIEW_URLS=${urls.join(" ")}`]),
      ];
    };
    const act = async (request: Record<string, unknown>) => {
      const job = await w.act(request);
      assert.deepEqual([job.state, job.reason], ["done", null], w.logs.join("\n"));
      return previewArgs(w.podmanRuns());
    };
    assert.deepEqual(await act({ action: "new", name: "api", project: "prj_api" }), args(27500, []));
    previews = 5;
    assert.deepEqual(
      await act({ action: "new", name: "web", project: "prj_web" }),
      args(27501, [27104, 27105, 27106, 27107]),
    );
    const record = readFileSync(w.record("web"), "utf8");
    for (const [count, more] of [
      [2, [27104]],
      [1, []],
      [3, [27104, 27105]],
    ] as const) {
      previews = count;
      assert.deepEqual(await act({ action: "renew", name: "web" }), args(27501, [...more]), `${count}`);
      assert.equal(readFileSync(w.record("web"), "utf8"), record, "the record keeps the first port alone");
    }
    // Deleted with its data, all its ports are free again: the next box gets them.
    assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
    w.project("new");
    assert.deepEqual(await act({ action: "new", name: "new", project: "prj_new" }), args(27501, [27104, 27105]));
  }
});

test("B197: a number that never comes ends Set Up Again as timed out, with the old box as it was", async () => {
  const time = manualClock();
  let asked: (() => void) | null = null;
  const w = world(undefined, undefined, false, {
    clock: time.clock,
    previews: () => {
      if (asked === null) return 1;
      asked();
      return new Promise<number>(() => {});
    },
  });
  w.project("web");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  w.podmanRuns();
  const stuck = new Promise<void>((resolve) => (asked = resolve));
  const renewed = w.builtIn.renew("web", 60_000);
  await stuck;
  time.advance(60_000);
  const outcome = await renewed;
  assert.deepEqual([outcome.kind, outcome.kind === "failed" && outcome.failure], ["failed", "timeout"]);
  assert.ok(!w.podmanRuns().some(([step]) => step === "rm" || step === "run"), "nothing of the box went");
});

test("B197: the shared box gets as many preview addresses as set, too", async () => {
  const w = world(undefined, undefined, false, { previews: () => 2 });
  await w.actions.ensure(NO_BOX, null, async () => []);
  await w.actions.settled();
  assert.ok(previewArgs(w.podmanRuns()).includes("--env=PREVIEW_URLS=http://127.0.0.1:27500 http://127.0.0.1:27100"));
});

test("B27: a refused run removes only the container it made: one of the same name stays, also when Podman's words for a taken name are not known", async () => {
  const w = world();
  w.project("web");
  const there = `${JSON.stringify({ id: "c".repeat(64), name: containerName("web"), run: "another" })}\n`;
  writeFileSync(join(w.run, "podman-containers"), there);
  writeFileSync(join(w.run, "podman-name-words"), "Error: some other words\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED.run]);
  assert.equal(readFileSync(join(w.run, "podman-containers"), "utf8"), there);
  assert.ok(!w.podmanRuns().some((argv) => argv[0] === "rm"));
});

test("B154: with the daemon in a systemd user unit, podman run and podman start of a box run in a scope of their own, no other step does", async () => {
  const w = world(undefined, undefined, false, { cgroup: IN_UNIT, systemdRun: true });
  w.project("web");
  const podman = join(podmanFolder(), "podman");
  for (const request of [
    { action: "new", name: "web", project: "prj_web" },
    { action: "stop", name: "web" },
    { action: "start", name: "web" },
    { action: "renew", name: "web" },
  ])
    assert.equal((await w.act(request)).state, "done", request.action);
  const scoped = systemdRuns(w.run);
  const starts = `${SCOPE_OPTIONS.join(" ")} ${podman} `;
  assert.deepEqual(
    scoped.map((line) => (line.startsWith(starts) ? line.slice(starts.length).split(" ")[0] : line)),
    ["run", "start", "run"],
  );
  // Podman gets the same arguments as without a scope.
  const boxRuns = w.podmanRuns().filter((argv) => argv[0] === "start" || argv.includes("--detach"));
  assert.deepEqual(
    boxRuns.map((argv) => starts + argv.join(" ")),
    scoped,
  );
});

test("B154: no scope outside a unit, systemd-run there or not, nor in box mode, where the network is the Podman service's", async () => {
  for (const [boxMode, cgroup, systemdRun] of [
    [false, NO_UNIT, false],
    [false, NO_UNIT, true],
    [true, IN_UNIT, true],
    [true, IN_UNIT, false],
  ] as const) {
    const w = world(undefined, undefined, boxMode, { cgroup, systemdRun });
    w.project("web");
    assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
    assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
    assert.deepEqual(systemdRuns(w.run), []);
  }
});

test("B154: in a unit without systemd-run a box is neither made, set up again nor started, with the fixed reason and nothing changed; Stop still works", async () => {
  const w = world(undefined, undefined, false, { cgroup: IN_UNIT });
  const web = w.project("web");
  // The box of an earlier version of the plugin.
  mkdirSync(w.boxHome("old"), { recursive: true });
  const old = w.project("old");
  writeFileSync(w.record("old"), JSON.stringify({ port: 47101, project: old, worktrees: null }));
  for (const request of [
    { action: "new", name: "web", project: "prj_web" },
    { action: "renew", name: "old" },
    { action: "start", name: "old" },
  ]) {
    const job = await w.act(request);
    assert.deepEqual([job.state, job.reason], ["failed", NO_SYSTEMD_RUN], request.action);
  }
  assert.deepEqual(w.podmanRuns(), [], "no owner changed, no box removed");
  assert.equal(existsSync(w.boxHome("web")), false);
  assert.ok(existsSync(web));
  assert.equal((await w.act({ action: "stop", name: "old" })).state, "done");
});

test("B154: a user service counts whatever its name, and with a cgroup of its own below it", async () => {
  const slice = "0::/user.slice/user-1000.slice/user@1000.service/app.slice";
  for (const [cgroup, scoped] of [
    [`${slice}/app-paseo\\x2ddesktop@autostart.service\n`, true],
    [`${slice}/paseo.service/main\n`, true],
    [`1:name=systemd:/user.slice/user-1000.slice/user@1000.service/paseo.service\n`, true],
    [`${slice}/app-terminal.scope\n`, false],
    ["0::/user.slice/user-1000.slice/session-3.scope\n", false],
    ["0::/system.slice/paseo.service\n", false],
    ["", false],
  ] as const) {
    const w = world(undefined, undefined, false, { cgroup, systemdRun: true });
    assert.equal((await w.act({ action: "start", name: "web" })).state, "done");
    assert.equal(systemdRuns(w.run).length, scoped ? 1 : 0, cgroup);
  }
});

test("B154: Stop, Start, Restart and Set Up Again each take the mark of a box without a network away", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const mark = join(w.dataDir, "boxes", "web", NO_NETWORK_FILE);
  for (const action of ["stop", "start", "restart", "renew"]) {
    writeFileSync(mark, "");
    assert.equal((await w.act({ action, name: "web" })).state, "done", action);
    assert.equal(existsSync(mark), false, action);
  }
});

test("B29: through the plugin, Create Box makes the box for the project Paseo lists under that id", async () => {
  const w = world();
  const web = w.project("web");
  const h = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "" });
  h.workspaces.set("ws-web", workspace("ws-web", "prj_web", "web", { cwd: web }));
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: w.daemonEnv,
    log: boundChecked(() => undefined),
    dataDir: join(w.root, "plugin-data"),
    time: manualClock().clock,
  });
  assert.deepEqual(await h.rpc("agentbox.boxes.action", { action: "new", name: "web", project: "prj_web" }), {
    ok: true,
  });
  await until(async () => {
    const jobs = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).jobs;
    return jobs.some((j) => j.name === "web" && j.state !== "running");
  }, "the new job ended");
  const jobs = boxesRpc.output.parse(await h.rpc("agentbox.boxes", {})).jobs;
  assert.deepEqual(
    jobs.map((j) => [j.action, j.name, j.state]),
    [["new", "web", "done"]],
  );
  assert.deepEqual(await h.rpc("agentbox.boxes.action", { action: "new", name: "web" }), {
    ok: false,
    reason: "noProject",
  });
  await stop();
  assert.ok(w.podmanRuns().some((argv) => argv[0] === "run" && argv.includes(`--volume=${web}:${web}`)));
});

/** The limit of a job or a build that `pastLimit` lets pass. */
const LIMIT_MS = 1_500;

/**
 * Runs the action `request` and lets `LIMIT_MS` pass on `time`, the world's clock, once Podman's `step` runs, so the
 * steps before it have all the time they take on this machine. How the job ended, and every step of Podman's.
 */
async function pastLimit(
  w: ReturnType<typeof world>,
  time: ReturnType<typeof manualClock>,
  step: string,
  request: Record<string, unknown>,
) {
  const podman: Array<string | undefined> = [];
  const reached = () => {
    podman.push(...w.podmanRuns().map(([word]) => word));
    return podman.includes(step);
  };
  const acted = w.act(request);
  try {
    await until(reached, `Podman's ${step}`);
  } finally {
    // Also when the wait fails, so a stand-in that never ends does not outlive the test.
    time.advance(LIMIT_MS);
  }
  const { state, reason } = await acted;
  reached();
  return { ended: [state, reason], podman };
}

test("B29: a step that outlasts the job's limit ends it as timed out, and no step starts after it", async () => {
  const time = manualClock();
  const w = world(undefined, LIMIT_MS, false, { clock: time.clock });
  w.project("hang");
  assert.deepEqual(await pastLimit(w, time, "run", { action: "new", name: "hang", project: "prj_hang" }), {
    ended: ["failed", "timed out"],
    podman: ["image", "unshare", "run"],
  });
});

test("B150: Create Box without the image builds it first, as Set Up Again does, then makes the box; with the image there no build runs", async () => {
  const w = world();
  const web = w.project("web");
  w.project("api");
  rmSync(join(w.run, "podman-images"));
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  const runs = w.podmanRuns();
  assert.deepEqual(runs.slice(0, 2), [["image", "exists", BOX_IMAGE], buildArgv(w.dataDir)]);
  const run = runs.find((argv) => argv[0] === "run");
  assert.ok(run);
  assert.ok(run.includes(`--volume=${web}:${web}`));
  assert.equal(run.at(-1), BOX_IMAGE);
  // The image line shows the build Create Box ran.
  assert.equal((await w.image.read())?.job?.state, "done");
  assert.ok(w.logs.includes("box image: build: done"));

  const second = await w.act({ action: "new", name: "api", project: "prj_api" });
  assert.deepEqual([second.state, second.reason], ["done", null]);
  assert.ok(!w.podmanRuns().some((argv) => argv[0] === "build"));
});

test("B150: a build that fails ends Create Box failed with the build's reason, and nothing of the box is made", async () => {
  const w = world();
  const web = w.project("web");
  rmSync(join(w.run, "podman-images"));
  writeFileSync(join(w.run, "podman-build"), "fail\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["failed", "build failed"]);
  assert.deepEqual(w.podmanRuns(), [["image", "exists", BOX_IMAGE], buildArgv(w.dataDir)]);
  assert.ok(w.logs.includes("box action: new web: failed (image build: build failed)"));
  assert.ok(!existsSync(w.record("web")));
  assert.ok(!existsSync(w.boxHome("web")));
  assert.ok(!existsSync(w.historyLink(web)));
  assert.ok(existsSync(join(web, "README.md")));
});

test("B150: a build that outlasts its own limit ends Create Box as timed out, and no step starts after it", async () => {
  const time = manualClock();
  const w = world(undefined, undefined, false, { buildMs: LIMIT_MS, clock: time.clock });
  w.project("web");
  rmSync(join(w.run, "podman-images"));
  writeFileSync(join(w.run, "podman-build"), "hang\n");
  assert.deepEqual(await pastLimit(w, time, "build", { action: "new", name: "web", project: "prj_web" }), {
    ended: ["failed", "timed out"],
    podman: ["image", "build"],
  });
});

test("B29: a step that failed is made up for on the next Create Box: the home still the daemon user's is given then", async () => {
  const w = world();
  const web = w.project("web");
  writeFileSync(join(w.run, "podman-fail"), "unshare\n");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "refused");
  rmSync(join(w.run, "podman-fail"));
  w.podmanRuns();
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  // What the step that failed may have given of the project comes back first, so its files are given as at the first time (B52).
  assert.deepEqual(
    w.podmanRuns().filter((argv) => argv[0] === "unshare"),
    [
      ["unshare", "chown", "-R", "-P", "-h", "--from=1001", "0:0", "--", web],
      ["unshare", "chown", "-R", "-P", "-h", "1001:1001", "--", w.boxHome("web"), web],
    ],
  );
});

test("B29: a project folder that is the daemon user's home, Paseo's home or the plugin's data folder, or lies above one, fails as no project folder with nothing run", async () => {
  for (const which of ["home", "paseo", "data"] as const) {
    const w = world();
    mkdirSync(w.dataDir, { recursive: true });
    const folder = which === "home" ? w.home : which === "paseo" ? w.paseoHome : w.dataDir;
    const name = folder.split("/").pop()!;
    w.projects.push({ id: "prj_x", rootPath: folder });
    const job = await w.act({ action: "new", name, project: "prj_x" });
    assert.deepEqual([job.state, job.reason], ["failed", "no project folder"], which);
    assert.deepEqual(w.podmanRuns(), [], which);
  }
});

test("B29: a box record that is not one of the plugin's ends the job, never leaves it running", async () => {
  const w = world();
  w.project("web");
  mkdirSync(join(w.dataDir, "boxes", "web"), { recursive: true });
  writeFileSync(w.record("web"), JSON.stringify({ port: 8080, project: "/elsewhere" }));
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.notEqual(job.state, "running");
  assert.ok(!w.podmanRuns().some((argv) => argv.includes("--publish=127.0.0.1:8080:8080")));
});

test("B29: the daemon's own folders count as they really are: a home reached through a link, and a project folder inside an own folder, fail as no project folder", async () => {
  // HOME names a link (as /home on some systems); the project is the real folder behind it.
  const linked = world();
  const real = join(linked.root, "var", "u");
  mkdirSync(real, { recursive: true });
  symlinkSync(real, join(linked.root, "u"));
  linked.daemonEnv.HOME = join(linked.root, "u");
  linked.projects.push({ id: "prj_u", rootPath: real });
  const viaLink = await linked.act({ action: "new", name: "u", project: "prj_u" });
  assert.deepEqual([viaLink.state, viaLink.reason], ["failed", "no project folder"]);
  assert.deepEqual(linked.podmanRuns(), []);

  // Inside an own folder: Paseo's uploads, Claude's transcripts of the daemon user, the plugin's data.
  for (const which of ["uploads", "projects", "boxes"] as const) {
    const w = world();
    const folder =
      which === "uploads"
        ? join(w.paseoHome, "uploads")
        : which === "projects"
          ? join(w.home, ".claude", "projects")
          : join(w.dataDir, "boxes");
    mkdirSync(folder, { recursive: true });
    w.projects.push({ id: "prj_in", rootPath: folder });
    const job = await w.act({ action: "new", name: which, project: "prj_in" });
    assert.deepEqual([job.state, job.reason], ["failed", "no project folder"], which);
    assert.deepEqual(w.podmanRuns(), [], which);
  }
});

test("B29: in the daemon user's home a project folder may lie anywhere but in a hidden folder directly in it", async () => {
  const w = world();
  const shop = join(w.home, "code", "shop");
  mkdirSync(shop, { recursive: true });
  w.projects.push({ id: "prj_shop", rootPath: shop });
  assert.equal((await w.act({ action: "new", name: "shop", project: "prj_shop" })).state, "done");

  const hidden = join(w.home, ".config", "tool", "web");
  mkdirSync(hidden, { recursive: true });
  // A folder below a hidden one, and a link into it (a hidden folder itself has no box name).
  symlinkSync(hidden, join(w.home, "web"));
  w.projects.push({ id: "prj_hidden", rootPath: hidden }, { id: "prj_link", rootPath: join(w.home, "web") });
  w.podmanRuns();
  for (const [name, project] of [
    ["web", "prj_hidden"],
    ["web", "prj_link"],
  ] as const) {
    const job = await w.act({ action: "new", name, project });
    assert.deepEqual([job.state, job.reason], ["failed", "no project folder"], project);
  }
  assert.deepEqual(w.podmanRuns(), []);
});

/** The folder `rel` under the world's `code`, made, as Paseo's project `prj_<id>`. */
function nestedProject(w: ReturnType<typeof world>, rel: string, id: string): string {
  const folder = join(w.root, "code", rel);
  mkdirSync(folder, { recursive: true });
  w.projects.push({ id: `prj_${id}`, rootPath: folder });
  return folder;
}

test("B29: a project folder that holds or lies in another box's project folder fails as no project folder with nothing run, whichever box came first, also in box mode", async () => {
  for (const boxMode of [false, true]) {
    for (const outerFirst of [false, true]) {
      const label = `box mode ${boxMode}, outer first ${outerFirst}`;
      const w = world(undefined, undefined, boxMode);
      nestedProject(w, "a", "a");
      nestedProject(w, "a/b", "b");
      const [first, second] = outerFirst ? ["a", "b"] : ["b", "a"];
      assert.deepEqual((await w.act({ action: "new", name: first, project: `prj_${first}` })).state, "done", label);
      w.podmanRuns();
      const job = await w.act({ action: "new", name: second, project: `prj_${second}` });
      assert.deepEqual([job.state, job.reason], ["failed", "no project folder"], label);
      assert.deepEqual(w.podmanRuns(), [], label);
      assert.ok(!existsSync(w.record(second)), label);
      assert.ok(
        w.logs.includes(`box action: new ${second}: failed (the project folder holds or lies in another box's folder)`),
        `${label}: ${w.logs.join(" | ")}`,
      );
    }
  }
});

test("B29: another box's project folder counts as it really is: one reached through a link in its record still holds the new box's", async () => {
  const w = world();
  const outer = nestedProject(w, "a", "a");
  nestedProject(w, "a/b", "b");
  symlinkSync(outer, join(w.root, "link-a"));
  // A record as written before this check, naming the folder through a link.
  mkdirSync(join(w.dataDir, "boxes", "a"), { recursive: true });
  writeFileSync(w.record("a"), JSON.stringify({ port: 47150, project: join(w.root, "link-a"), worktrees: null }));
  const job = await w.act({ action: "new", name: "b", project: "prj_b" });
  assert.deepEqual([job.state, job.reason], ["failed", "no project folder"]);
  assert.deepEqual(w.podmanRuns(), []);
});

test("B29: two boxes of nested project folders created at once: at most one is made", async () => {
  const w = world();
  nestedProject(w, "a", "a");
  nestedProject(w, "a/b", "b");
  const list = async (): Promise<readonly ProjectFolder[]> => w.projects;
  assert.deepEqual(w.actions.start({ action: "new", name: "a", project: "prj_a" }, list), { ok: true });
  assert.deepEqual(w.actions.start({ action: "new", name: "b", project: "prj_b" }, list), { ok: true });
  await w.actions.settled();
  const states = ["a", "b"].map((name) => w.actions.list().find((j) => j.name === name)?.state);
  assert.equal(states.filter((s) => s === "done").length, 1, JSON.stringify(states));
  const runs = w.podmanRuns().filter((argv) => argv[0] === "run");
  assert.equal(runs.length, 1, JSON.stringify(runs));
});

test("B29: two boxes of project folders Claude names alike, created at once: at most one is made, and it alone has the history link", async () => {
  const w = world();
  const dash = nestedProject(w, "a-b", "dash");
  nestedProject(w, "a/b", "nested");
  const list = async (): Promise<readonly ProjectFolder[]> => w.projects;
  assert.deepEqual(w.actions.start({ action: "new", name: "a-b", project: "prj_dash" }, list), { ok: true });
  assert.deepEqual(w.actions.start({ action: "new", name: "b", project: "prj_nested" }, list), { ok: true });
  await w.actions.settled();
  const jobs = ["a-b", "b"].map((name) => w.actions.list().find((j) => j.name === name));
  const made = jobs.filter((j) => j?.state === "done").map((j) => j?.name ?? "");
  assert.equal(made.length, 1, `${JSON.stringify(jobs)} ${w.logs.join(" | ")}`);
  assert.deepEqual(
    jobs.filter((j) => j?.state !== "done").map((j) => [j?.state, j?.reason]),
    [["failed", SHARED_HISTORY_NAME]],
  );
  assert.ok(readlinkSync(w.historyLink(dash)).startsWith(`${w.boxHome(made[0] ?? "")}/`));
});

/** The folders each box of `names` mounts writable, from its record. */
function recordedFolders(w: ReturnType<typeof world>, names: readonly string[]): string[][] {
  return names.map((name) => {
    const record = JSON.parse(readFileSync(w.record(name), "utf8")) as { project: string; worktrees: string | null };
    return [record.project, ...(record.worktrees === null ? [] : [record.worktrees])];
  });
}

/** Whether a folder of one box is one of another box's, or lies in or above one. */
function nested(boxes: readonly string[][]): boolean {
  return boxes.some((own, i) =>
    boxes.some(
      (other, j) =>
        i !== j && own.some((a) => other.some((b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`))),
    ),
  );
}

test("B29: a box whose worktrees folder lies in another box's project folder, both created at once: the folders the made boxes mount never nest, and a worktrees folder dropped says so", async () => {
  const w = world();
  const b = nestedProject(w, "b", "b");
  nestedProject(w, "a", "a");
  writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(b, "trees") } }));
  const list = async (): Promise<readonly ProjectFolder[]> => w.projects;
  assert.deepEqual(w.actions.start({ action: "new", name: "a", project: "prj_a" }, list), { ok: true });
  assert.deepEqual(w.actions.start({ action: "new", name: "b", project: "prj_b" }, list), { ok: true });
  await w.actions.settled();
  const made = ["a", "b"].filter((name) => w.actions.list().find((j) => j.name === name)?.state === "done");
  assert.ok(made.length > 0);
  const mounted = recordedFolders(w, made);
  assert.ok(!nested(mounted), JSON.stringify(mounted));
  if (made.length === 2)
    assert.ok(
      w.logs.includes("box: no worktrees folder to mount, it holds or lies in another box's folder"),
      w.logs.join(" | "),
    );
});

test("B30: Set Up Again that moves the box's worktrees folder into a folder a box made meanwhile takes: never both, the folders the boxes mount never nest", async () => {
  const w = world();
  // Box `slow`: each of its Podman steps takes half a second (test/fixtures/podman.mjs).
  nestedProject(w, "slow", "slow");
  const b = nestedProject(w, "b", "b");
  assert.equal((await w.act({ action: "new", name: "slow", project: "prj_slow" })).state, "done");
  writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(b, "trees") } }));
  const list = async (): Promise<readonly ProjectFolder[]> => w.projects;
  w.podmanRuns();
  assert.deepEqual(w.actions.start({ action: "renew", name: "slow" }, list), { ok: true });
  // Set Up Again has checked its folders and stops the old box: box b is created now.
  const runs = join(w.run, "podman-runs");
  await until(() => readFileSync(runs, "utf8").includes(`"stop","${containerName("slow")}"`), "the old box stops");
  assert.deepEqual(w.actions.start({ action: "new", name: "b", project: "prj_b" }, list), { ok: true });
  await w.actions.settled();
  const made = ["slow", "b"].filter((name) => w.actions.list().find((j) => j.name === name)?.state === "done");
  const mounted = recordedFolders(w, made);
  assert.ok(!nested(mounted), `${made.join(" ")}: ${JSON.stringify(mounted)}`);
});

test("B30: while Set Up Again swaps the box, both its worktrees folders count as the box's; one whose run fails leaves the record with the folder the old box mounts", async () => {
  const w = world();
  const a = nestedProject(w, "a", "a");
  const b = nestedProject(w, "b", "b");
  const config = (trees: string) =>
    writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: trees } }));
  config(join(b, "trees"));
  assert.equal((await w.act({ action: "new", name: "a", project: "prj_a" })).state, "done");
  const before = join(b, "trees", worktreesHash(a));
  const after = join(w.root, "trees", worktreesHash(a));
  const recorded = () => JSON.parse(readFileSync(w.record("a"), "utf8")).worktrees as string;
  assert.equal(recorded(), before);
  config(join(w.root, "trees"));

  writeFileSync(join(w.run, "podman-fail"), "run\n");
  const refused = await w.act({ action: "renew", name: "a" });
  assert.deepEqual([refused.state, refused.reason], ["refused", PODMAN_STEP_REFUSED.run]);
  assert.equal(recorded(), before);
  rmSync(join(w.run, "podman-fail"));

  // The new container is about to run: the record names its folder, and box b may not hold the old one's either.
  const podman = w.command.podman.bind(w.command);
  let go = () => undefined as void;
  const held = new Promise<void>((resolve) => (go = resolve));
  let reached = false;
  w.command.podman = async (argv, limits) => {
    if (argv[0] === "run" && argv.includes(`--name=${containerName("a")}`)) {
      reached = true;
      await held;
    }
    return podman(argv, limits);
  };
  const list = async (): Promise<readonly ProjectFolder[]> => w.projects;
  assert.deepEqual(w.actions.start({ action: "renew", name: "a" }, list), { ok: true });
  await until(() => reached, "the new container is about to run");
  assert.equal(recorded(), after);
  assert.deepEqual(w.actions.start({ action: "new", name: "b", project: "prj_b" }, list), { ok: true });
  const jobOf = (name: string) => w.actions.list().find((j) => j.name === name);
  await until(() => jobOf("b")?.state !== "running", "box b is refused");
  assert.equal(jobOf("b")?.reason, "no project folder");
  go();
  await w.actions.settled();
  assert.equal(jobOf("a")?.state, "done");
  assert.equal((await w.act({ action: "new", name: "b", project: "prj_b" })).state, "done");
});

test("B30: Set Up Again checks the project folder against the other boxes' anew: a box whose folder holds or lies in another's fails as no project folder with nothing run", async () => {
  const w = world();
  const outer = nestedProject(w, "a", "a");
  const inner = nestedProject(w, "a/b", "b");
  assert.equal((await w.act({ action: "new", name: "a", project: "prj_a" })).state, "done");
  // Box b's record as a creation before this check left it.
  mkdirSync(join(w.dataDir, "boxes", "b"), { recursive: true });
  writeFileSync(w.record("b"), JSON.stringify({ port: 47150, project: inner, worktrees: null }));
  w.podmanRuns();
  for (const name of ["a", "b"]) {
    const job = await w.act({ action: "renew", name });
    assert.deepEqual([job.state, job.reason], ["failed", "no project folder"], name);
  }
  assert.deepEqual(w.podmanRuns(), []);
  assert.ok(existsSync(outer));
});

test("B29: a worktrees folder in another box's project folder is not mounted, and a project folder that holds another box's worktrees folder fails as no project folder", async () => {
  // Box b first: box a's worktrees folder, configured into b's project folder, is not mounted.
  {
    const w = world();
    const b = nestedProject(w, "b", "b");
    nestedProject(w, "a", "a");
    writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(b, "trees") } }));
    assert.equal((await w.act({ action: "new", name: "b", project: "prj_b" })).state, "done");
    w.podmanRuns();
    const job = await w.act({ action: "new", name: "a", project: "prj_a" });
    assert.deepEqual([job.state, job.reason], ["done", null]);
    const run = w.podmanRuns().find((argv) => argv[0] === "run");
    assert.ok(run);
    assert.ok(!volumesOf(run).some((source) => source.startsWith(`${b}/`)), run.join(" "));
    assert.ok(
      w.logs.includes("box: no worktrees folder to mount, it holds or lies in another box's folder"),
      w.logs.join(" | "),
    );
    assert.equal(JSON.parse(readFileSync(w.record("a"), "utf8")).worktrees, null);
  }
  // Box a first, its worktrees folder where box b's project folder will be: box b is refused.
  {
    const w = world();
    const b = nestedProject(w, "b", "b");
    nestedProject(w, "a", "a");
    writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(b, "trees") } }));
    assert.equal((await w.act({ action: "new", name: "a", project: "prj_a" })).state, "done");
    assert.ok(JSON.parse(readFileSync(w.record("a"), "utf8")).worktrees.startsWith(`${b}/`));
    w.podmanRuns();
    const job = await w.act({ action: "new", name: "b", project: "prj_b" });
    assert.deepEqual([job.state, job.reason], ["failed", "no project folder"]);
    assert.deepEqual(w.podmanRuns(), []);
  }
});

/**
 * Asserts that a creation that failed before any step made nothing in the data folder's `boxes/` but the creation mark
 * of each of `names`, saying `missing` (invariant B33): no record, no home, no lock file.
 */
function onlyMissingMarks(dataDir: string, names: readonly string[]): void {
  const boxes = join(dataDir, "boxes");
  assert.deepEqual(readdirSync(boxes).sort(), [...names].sort());
  for (const name of names) {
    assert.deepEqual(readdirSync(join(boxes, name)), [CREATING_FILE], name);
    assert.equal(readFileSync(join(boxes, name, CREATING_FILE), "utf8"), CREATE_MISSING, name);
  }
}

/** The sources of the `--volume` options of a `run`. */
function volumeSources(run: readonly string[]): string[] {
  return run.filter((a) => a.startsWith("--volume=")).map((a) => a.slice("--volume=".length).split(":")[0]!);
}

/**
 * Box mode's helper container that copies the CA `pem` into `proxy-ca/` beside the Podman socket, which lies in the
 * world's temp folder `root`: as the host user (uid 0 in it), without network, the socket's folder on its own path.
 */
const caCopyRun = (root: string, pem = CA_PEM) => [
  "run",
  "--rm",
  "--pull=never",
  "--network=none",
  "--label=paseo-agentbox.helper",
  "--user=0:0",
  "--entrypoint=/bin/sh",
  `--volume=${root}:${root}`,
  BOX_IMAGE,
  "-c",
  COPY_SCRIPT,
  "sh",
  join(root, "proxy-ca"),
  pem,
  CA_COPY_FILE,
];

for (const [what, value, url] of [
  ["a preview base set", "https://box.example.com", "https://box.example.com:27500"],
  ["an http preview base of a host on the LAN", "http://192.0.2.10", "http://192.0.2.10:27500"],
  ["no preview base", undefined, "http://127.0.0.1:27500"],
  ["an empty preview base", "", "http://127.0.0.1:27500"],
  ["a preview base with a path", "http://box.example.com/preview", "http://127.0.0.1:27500"],
  ["a preview base with credentials", "https://u:p@box.example.com", "http://127.0.0.1:27500"],
  ["a preview base of another scheme", "ftp://box.example.com", "http://127.0.0.1:27500"],
] as const) {
  test(`B91: with ${what}, Create Box gives the box PREVIEW_URL ${url} and publishes the port on 127.0.0.1 alone`, async () => {
    const w = world();
    w.project("web");
    if (value !== undefined) w.daemonEnv.AGENTBOX_PREVIEW_BASE = value;
    const job = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([job.state, job.reason], ["done", null]);
    const run = w.podmanRuns().find((argv) => argv[0] === "run");
    assert.ok(run);
    assert.deepEqual(
      run.filter((arg) => arg.startsWith("--env=PREVIEW_URL=") || arg.startsWith("--publish")),
      [`--publish=127.0.0.1:27500:27500`, `--env=PREVIEW_URL=${url}`],
    );
  });
}

test("B29 box mode: Create Box makes the home in the box homes' folder itself and runs no unshare and no rights step; Podman gets CONTAINER_HOST and HOME", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  const home = join(w.boxHomes, "web");
  const runs = w.podmanRuns();
  assert.deepEqual(
    runs.map((argv) => argv[0]),
    ["image", "run", "run"],
  );
  assert.ok(!runs.some((argv) => argv.includes("unshare")));
  const run = runs[2]!;
  assert.ok(run.includes(`--volume=${web}:${web}`));
  assert.ok(run.includes(`--volume=${home}:/home/node`));
  assert.ok(run.includes("--publish=127.0.0.1:27500:27500"));
  assert.ok(lstatSync(home).isDirectory());
  assert.equal(
    readFileSync(join(home, ".gitconfig"), "utf8"),
    '[user]\n\tname = "Ada Example"\n\temail = "ada@example.com"\n',
  );
  // The history link in the daemon's HOME points at the box's transcripts folder; the record stays in the data folder.
  const slug = transcriptsSlug(web);
  assert.equal(readlinkSync(w.historyLink(web)), join(home, ".claude", "projects", slug));
  // Paseo's worktrees folder lies in Paseo's home by default: box mode mounts none there.
  assert.deepEqual(JSON.parse(readFileSync(w.record("web"), "utf8")), { port: 27500, project: web, worktrees: null });
  assert.deepEqual(w.podmanHosts(), Array(3).fill(w.daemonEnv.CONTAINER_HOST));
  // Rootless Podman finds its configuration below HOME and fails without it: Paseo's home, the daemon's in box mode.
  assert.ok(w.daemonEnv.HOME);
  assert.deepEqual(w.podmanVariable("HOME"), Array(3).fill(w.daemonEnv.HOME));
});

test("B29 box mode: the proxy's CA reaches the box as a copy the host user's helper container makes beside the Podman socket, read-only on the path the launches name", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  const [, helper, run] = w.podmanRuns();
  assert.deepEqual(helper, caCopyRun(w.root));
  const copy = join(w.root, "proxy-ca", "proxy-ca.pem");
  assert.equal(readFileSync(copy, "utf8"), CA_PEM);
  assert.equal(lstatSync(copy).mode & 0o777, 0o644);
  assert.equal(lstatSync(join(w.root, "proxy-ca")).mode & 0o777, 0o755);
  // Mounted read-only on the path the launches' variables name, never from where it lies itself.
  assert.ok(run!.includes(`--volume=${copy}:${w.ca}:ro`), JSON.stringify(run));
  assert.ok(!volumeSources(run!).includes(w.ca));

  // Set Up Again copies the CA the launches get now, before it touches the box.
  const renewed = readFileSync(join(import.meta.dirname, "fixtures/ca-b.pem"), "utf8");
  writeFileSync(w.ca, renewed);
  const again = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([again.state, again.reason], ["done", null]);
  const runs = w.podmanRuns();
  assert.deepEqual(
    runs.map((argv) => argv[0]),
    ["build", "run", "ps", "top", "stop", "rename", "run", "rm", "exec"],
  );
  assert.deepEqual(runs[1], caCopyRun(w.root, renewed));
  assert.equal(readFileSync(copy, "utf8"), renewed);
  assert.deepEqual(withoutRunLabel(runs[6]!), withoutRunLabel(run!));
});

test("B29 box mode: a helper container that fails ends Create Box refused before the box runs, and Set Up Again with the box left as it was", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  writeFileSync(join(w.run, "podman-fail"), "run\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED.caCopy]);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    ["image", "run"],
  );
  rmSync(join(w.run, "podman-fail"));
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  writeFileSync(join(w.run, "podman-fail"), "run\n");
  const again = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([again.state, again.reason], ["refused", PODMAN_STEP_REFUSED.caCopy]);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    ["build", "run"],
  );
});

test("B29 box mode: of PASEO_HOME a box mounts only Paseo's two attachment folders, read-only on their own paths, and no CA file in it", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  // The CA the plugin fetched from the proxy lies in its data folder, inside Paseo's home.
  const fetched = join(w.paseoHome, "plugin-data", "agentbox", "proxy-ca.pem");
  mkdirSync(join(fetched, ".."), { recursive: true });
  writeFileSync(fetched, CA_PEM);
  const data = new DataFolder(w.dataDir, { land: (write) => write() });
  const command = new BoxCommand({ daemonEnv: w.daemonEnv, profile: profileOf(w.daemonEnv), lifetime: new Lifetime() });
  const logs: string[] = [];
  const builtIn = new BuiltInBoxes({
    image: new BoxImage({ command, data, log: () => undefined }),
    command,
    data,
    daemonEnv: w.daemonEnv,
    profile: profileOf(w.daemonEnv),
    caFile: async () => ({ path: fetched, fetched: true }),
    log: (m) => logs.push(m),
  });
  const result = await builtIn.create("web", "prj_web", async () => w.projects, 10_000);
  assert.deepEqual(result, { kind: "done" });
  const run = w.podmanRuns().find((argv) => argv[0] === "run" && !argv.includes("--rm"));
  assert.ok(run);
  const sources = volumeSources(run);
  const copy = join(w.root, "proxy-ca", "proxy-ca.pem");
  const attachments = ATTACHMENT_FOLDERS.map((name) => join(w.paseoHome, name));
  assert.deepEqual(sources, [web, join(w.boxHomes, "web"), ...attachments, copy]);
  for (const source of sources) {
    if (attachments.includes(source)) continue;
    assert.ok(!source.startsWith(`${w.paseoHome}/`) && source !== w.paseoHome, `${source} lies in PASEO_HOME`);
    assert.ok(!w.paseoHome.startsWith(`${source}/`), `${source} lies above PASEO_HOME`);
  }
  for (const folder of attachments) assert.ok(run.includes(`--volume=${folder}:${folder}:ro`), folder);
  assert.ok(run.includes(`--volume=${copy}:${fetched}:ro`));
});

test("B29 box mode: Create Box and Set Up Again make each attachment folder that is missing and set it to mode 0300 exactly, the daemon's", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  // Paseo's uploads as Paseo makes them (mkdir with the umask), its images' folder not there yet.
  chmodSync(join(w.paseoHome, "uploads"), 0o755);
  const [uploads, images] = ATTACHMENT_FOLDERS.map((name) => join(w.paseoHome, name)) as [string, string];
  assert.equal(existsSync(images), false);
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  for (const folder of [uploads, images]) {
    const st = lstatSync(folder);
    assert.ok(st.isDirectory(), folder);
    assert.equal(st.mode & 0o7777, 0o300, folder);
    assert.equal(st.uid, process.getuid!(), folder);
  }
  // Paseo opened its images' folder for itself (0700) meanwhile: Set Up Again closes it again.
  chmodSync(images, 0o700);
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.equal(lstatSync(images).mode & 0o7777, 0o300);
  const run = w.podmanRuns().find((argv) => argv[0] === "run" && !argv.includes("--rm"))!;
  for (const folder of [uploads, images]) assert.ok(run.includes(`--volume=${folder}:${folder}:ro`), folder);
});

test("B29 box mode: a link or a file in place of an attachment folder is neither mounted nor followed nor changed, one log line each", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  const [uploads, images] = ATTACHMENT_FOLDERS.map((name) => join(w.paseoHome, name)) as [string, string];
  const elsewhere = join(w.root, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o755 });
  chmodSync(elsewhere, 0o755);
  rmSync(uploads, { recursive: true });
  symlinkSync(elsewhere, uploads);
  writeFileSync(images, "not a folder\n");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  const run = w.podmanRuns().find((argv) => argv[0] === "run" && !argv.includes("--rm"))!;
  for (const source of volumeSources(run))
    assert.ok(!source.startsWith(`${w.paseoHome}/`) && !source.startsWith(`${elsewhere}`), source);
  assert.equal(lstatSync(elsewhere).mode & 0o7777, 0o755, "the link's target is not changed");
  assert.equal(readFileSync(images, "utf8"), "not a folder\n");
  assert.ok(w.logs.includes("box new: Paseo's uploads folder is a link, no box mounts it"), w.logs.join("\n"));
  assert.ok(
    w.logs.includes("box new: Paseo's paseo-attachments folder is no folder, no box mounts it"),
    w.logs.join("\n"),
  );
});

test("B29 box mode: before each start the attachment folders get mode 0300 back with a log line, and one made anew since the box was set up asks for Set Up Again in the log and the tab", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  const [uploads, images] = ATTACHMENT_FOLDERS.map((name) => join(w.paseoHome, name)) as [string, string];
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.deepEqual(await w.builtIn.attachmentsOld(["web"]), []);
  // Opened to others: closed again, the box stays as it is.
  chmodSync(uploads, 0o755);
  await w.builtIn.checkAttachments("web", "terminal.create.before");
  assert.equal(lstatSync(uploads).mode & 0o7777, 0o300);
  assert.ok(
    w.logs.includes(
      `terminal.create.before: Paseo's uploads folder had mode 0755, set back to ${octalMode(ATTACHMENT_FOLDER_MODE)}`,
    ),
    w.logs.join("\n"),
  );
  assert.deepEqual(await w.builtIn.attachmentsOld(["web"]), []);
  // Paseo made its images' folder anew (0700, as it does when it is gone): the box still mounts the old one, which
  // its mount keeps, so its inode is not free for the new one; here moved aside for that.
  renameSync(images, `${images}-old`);
  mkdirSync(images, { mode: 0o700 });
  await w.builtIn.checkAttachments("web", "agent.open.before");
  assert.equal(lstatSync(images).mode & 0o7777, 0o300);
  assert.ok(
    w.logs.includes(
      "agent.open.before: the box web mounts Paseo's attachment folders as they were when it was set up: set it up again",
    ),
    w.logs.join("\n"),
  );
  assert.deepEqual(await w.builtIn.attachmentsOld(["web", "other"]), ["web", "other"]);
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(await w.builtIn.attachmentsOld(["web"]), []);
});

test("B29: outside box mode no box can list Paseo's uploads: group and others lose the list when a box is made and before each start, and nothing else changes", async () => {
  const w = world();
  w.project("web");
  const uploads = join(w.paseoHome, "uploads");
  const mode = () => lstatSync(uploads).mode & 0o7777;
  chmodSync(uploads, 0o755);
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.equal(mode(), 0o711);
  // Paseo made it anew, or someone opened it; one Paseo's umask closed further stays so.
  for (const [before, after] of [
    [0o775, 0o731],
    [0o750, 0o710],
    [0o700, 0o700],
  ] as const) {
    chmodSync(uploads, before);
    await w.builtIn.checkAttachments("web", "agent.open.before");
    assert.equal(mode(), after, octalMode(before));
  }
  assert.equal(existsSync(join(w.paseoHome, "paseo-attachments")), false);
  assert.deepEqual(await w.builtIn.attachmentsOld(["web"]), []);
});

test("B29: outside box mode a box made before the first file was attached mounts the uploads folder too; a link in its place is neither followed nor changed nor mounted", async () => {
  const w = world();
  w.project("web");
  const uploads = join(w.paseoHome, "uploads");
  const mount = `--volume=${uploads}:${uploads}:ro`;
  const run = () => w.podmanRuns().find((argv) => argv[0] === "run" && !argv.includes("--rm"))!;
  rmSync(uploads, { recursive: true });
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.ok(run().includes(mount));
  assert.equal(lstatSync(uploads).mode & 0o044, 0);

  const elsewhere = join(w.root, "elsewhere");
  mkdirSync(elsewhere);
  chmodSync(elsewhere, 0o755);
  rmSync(uploads, { recursive: true });
  symlinkSync(elsewhere, uploads);
  await w.builtIn.checkAttachments("web", "agent.open.before");
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.ok(!run().includes(mount));
  assert.equal(lstatSync(elsewhere).mode & 0o7777, 0o755);
  assert.ok(w.logs.includes("box new: Paseo's uploads folder is a link, no box mounts it"), w.logs.join("\n"));
});

test("B29: outside box mode a start leaves a link in place of Paseo's uploads folder as it is, and the log says so; where there is none, it makes none", async () => {
  const w = world();
  w.project("web");
  const uploads = join(w.paseoHome, "uploads");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  rmSync(uploads, { recursive: true });
  const before = w.logs.length;
  await w.builtIn.checkAttachments("web", "agent.open.before");
  assert.equal(existsSync(uploads), false);
  assert.deepEqual(w.logs.slice(before), []);
  const elsewhere = join(w.root, "elsewhere");
  mkdirSync(elsewhere);
  chmodSync(elsewhere, 0o755);
  symlinkSync(elsewhere, uploads);
  await w.builtIn.checkAttachments("web", "agent.open.before");
  assert.equal(lstatSync(elsewhere).mode & 0o7777, 0o755);
  assert.deepEqual(w.logs.slice(before), ["agent.open.before: Paseo's uploads folder is a link"]);
});

test("B29: outside box mode the log says that every box can list Paseo's uploads where the folder keeps its mode", async (t) => {
  const w = world();
  w.project("web");
  const uploads = join(w.paseoHome, "uploads");
  chmodSync(uploads, 0o755);
  // A file system without modes of its own takes the call and keeps the mode; one of another kind refuses it.
  for (const answer of [() => Promise.resolve(), () => Promise.reject(new Error("EPERM"))]) {
    t.mock.method(fsPromises, "chmod", answer);
    syncBuiltinESMExports();
    const before = w.logs.length;
    try {
      await w.builtIn.checkAttachments("web", "agent.open.before");
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.deepEqual(w.logs.slice(before), [
      "agent.open.before: Paseo's uploads folder keeps mode 0755, so every box can list it",
    ]);
  }
  // Open to the group alone it is closed to the boxes.
  chmodSync(uploads, 0o750);
  t.mock.method(fsPromises, "chmod", () => Promise.resolve());
  syncBuiltinESMExports();
  const before = w.logs.length;
  try {
    await w.builtIn.checkAttachments("web", "agent.open.before");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(w.logs.slice(before), []);
});

/** A `BuiltInBoxes` of the world `w` whose launches get the CA file `ca`, with its own log. */
function builtInWith(w: ReturnType<typeof world>, ca: string, fetched = false) {
  const command = new BoxCommand({ daemonEnv: w.daemonEnv, profile: profileOf(w.daemonEnv), lifetime: new Lifetime() });
  const data = new DataFolder(w.dataDir, { land: (write) => write() });
  const logs: string[] = [];
  const builtIn = new BuiltInBoxes({
    image: new BoxImage({ command, data, log: () => undefined }),
    command,
    data,
    daemonEnv: w.daemonEnv,
    profile: profileOf(w.daemonEnv),
    caFile: async () => ({ path: ca, fetched }),
    log: (m) => logs.push(m),
  });
  return { builtIn, logs };
}

test("B29: a CA setting that names another file of the host brings nothing of it into a box, in box mode and outside it", async () => {
  const SECRET = "SECRET-MARKER-51c0";
  const key = `-----BEGIN PRIVATE KEY-----\n${SECRET}\n-----END PRIVATE KEY-----\n`;
  const NO_BLOCK = "holds no certificate";
  const OTHER = "holds a block that is no readable certificate";
  const cases: Array<[string, string, string]> = [
    ["a stored secret", `${SECRET}\n`, NO_BLOCK],
    ["a private key", key, OTHER],
    ["a certificate with its private key", CA_PEM + key, OTHER],
    ["a private key and its certificate, with text", `The key\n${key}The certificate\n${CA_PEM}`, OTHER],
    ["a certificate and a private key within a line", `${CA_PEM}"key": "${key.replaceAll("\n", "\\n")}"\n`, OTHER],
    [
      "a certificate block with other content",
      `-----BEGIN CERTIFICATE-----\n${btoa(SECRET)}\n-----END CERTIFICATE-----\n`,
      OTHER,
    ],
    ["a certificate block with a line of text", CA_PEM.replace("\n", `\n# ${SECRET}\n`), OTHER],
    ["a certificate block without its end", `${CA_PEM}-----BEGIN CERTIFICATE-----\n${btoa(SECRET)}\n`, OTHER],
    ["the end of a block that has no begin", `${SECRET}\n-----END CERTIFICATE-----\n${CA_PEM}`, OTHER],
  ];
  for (const boxMode of [true, false]) {
    for (const [what, text, why] of cases) {
      const label = `${what}, ${boxMode ? "box mode" : "outside box mode"}`;
      const w = world(undefined, undefined, boxMode);
      w.project("web");
      const file = join(w.root, "chosen");
      writeFileSync(file, text);
      const { builtIn, logs } = builtInWith(w, file);
      assert.deepEqual(await builtIn.create("web", "prj_web", async () => w.projects, 10_000), { kind: "done" }, label);
      const argvs = JSON.stringify(w.podmanRuns());
      assert.ok(!argvs.includes(SECRET) && !argvs.includes(btoa(SECRET)), label);
      assert.ok(!argvs.includes(file), label);
      assert.ok(!logs.join("\n").includes(SECRET), label);
      assert.ok(
        logs.includes(`box new: the proxy's CA file ${why}, the box gets none`),
        `${label}: ${logs.join("\n")}`,
      );
    }
  }
});

test("B29: of a CA file a box gets only its certificates, written anew, without its comments; outside box mode as a copy in the data folder", async () => {
  const other = readFileSync(join(import.meta.dirname, "fixtures/ca-b.pem"), "utf8");
  for (const boxMode of [true, false]) {
    const label = boxMode ? "box mode" : "outside box mode";
    const w = world(undefined, undefined, boxMode);
    w.project("web");
    const bundle = join(w.root, "bundle.pem");
    const out = CA_PEM.trim().replaceAll(/^/gm, "# ");
    writeFileSync(bundle, `# COMMENT-MARKER \u00e9\r\n\n${CA_PEM.replaceAll("\n", "\r\n")}\n${out}\n# two\n${other}`);
    const { builtIn, logs } = builtInWith(w, bundle);
    assert.deepEqual(await builtIn.create("web", "prj_web", async () => w.projects, 10_000), { kind: "done" }, label);
    const run = w.podmanRuns().find((argv) => argv[0] === "run" && !argv.includes("--rm"));
    const copy = boxMode ? join(w.root, "proxy-ca", CA_COPY_FILE) : w.caCopy;
    assert.ok(run?.includes(`--volume=${copy}:${bundle}:ro`), `${label}: ${JSON.stringify(run)} ${logs.join("\n")}`);
    assert.equal(readFileSync(copy, "utf8"), CA_PEM + other, label);
    assert.equal(lstatSync(copy).mode & 0o777, 0o644, label);
  }
});

test("B29: a CA file with text between its certificates, as curl's cacert.pem and openssl x509 -text have it, gives the box exactly its certificates", async () => {
  const SECRET = "SECRET-MARKER-51c0";
  const other = readFileSync(join(import.meta.dirname, "fixtures/ca-b.pem"), "utf8");
  const curl = `##\n## Bundle of CA Root Certificates\n##\n\n\nCA One ${SECRET}\n======\n${CA_PEM}\nCA Zwölf\n========\n${other}`;
  const openssl = [CA_PEM, other]
    .map((pem) => `Certificate:\n    Data:\n        Version: 3 (0x2)\n        Issuer: CN=${SECRET}\n${pem}`)
    .join("");
  for (const boxMode of [true, false]) {
    for (const [what, text] of [
      ["cacert.pem", curl],
      ["openssl x509 -text", openssl],
    ] as const) {
      const label = `${what}, ${boxMode ? "box mode" : "outside box mode"}`;
      const w = world(undefined, undefined, boxMode);
      w.project("web");
      const bundle = join(w.root, "bundle.pem");
      writeFileSync(bundle, text);
      const { builtIn, logs } = builtInWith(w, bundle);
      assert.deepEqual(await builtIn.create("web", "prj_web", async () => w.projects, 10_000), { kind: "done" }, label);
      const copy = boxMode ? join(w.root, "proxy-ca", CA_COPY_FILE) : w.caCopy;
      assert.equal(readFileSync(copy, "utf8"), CA_PEM + other, label);
      assert.ok(!JSON.stringify(w.podmanRuns()).includes(SECRET), label);
      assert.ok(!logs.join("\n").includes(SECRET), label);
    }
  }
});

test("B29: a CA setting that names a file in the plugin's data folder, also through a link, gives the box no CA", async () => {
  for (const boxMode of [true, false]) {
    const w = world(undefined, undefined, boxMode);
    w.project("web");
    const own = join(w.dataDir, "proxy-ca.pem");
    mkdirSync(w.dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(own, CA_PEM);
    const link = join(w.root, "link.pem");
    symlinkSync(own, link);
    const folderLink = join(w.root, "folder-link");
    symlinkSync(w.dataDir, folderLink);
    for (const [i, file] of [own, link, join(folderLink, "proxy-ca.pem")].entries()) {
      const { builtIn, logs } = builtInWith(w, file);
      const name = `web${i}`;
      w.project(name);
      const result = await builtIn.create(name, `prj_${name}`, async () => w.projects, 10_000);
      assert.deepEqual(result, { kind: "done" }, file);
      assert.ok(!w.podmanRuns().some((argv) => argv.some((a) => a.includes(file) || a === CA_PEM)), file);
      assert.ok(
        logs.includes("box new: the proxy's CA file lies in the plugin's own data folder, the box gets none"),
        logs.join("\n"),
      );
    }
  }
});

test("B29: outside box mode a box mounts the CA the plugin fetched itself, so a renewed one reaches it with its next start", async () => {
  const w = world();
  w.project("web");
  const fetched = join(w.dataDir, "proxy-ca.pem");
  mkdirSync(w.dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(fetched, CA_PEM);
  const { builtIn } = builtInWith(w, fetched, true);
  assert.deepEqual(await builtIn.create("web", "prj_web", async () => w.projects, 10_000), { kind: "done" });
  const run = w.podmanRuns().find((argv) => argv[0] === "run");
  assert.ok(run?.includes(`--volume=${fetched}:${fetched}:ro`), JSON.stringify(run));
});

test("B29: outside box mode a CA copy that can't be written ends Set Up Again with the box left as it was", async () => {
  const w = world();
  w.project("web");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  w.podmanRuns();
  rmSync(w.caCopy);
  mkdirSync(join(w.caCopy, "in-the-way"), { recursive: true });
  const again = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([again.state, again.reason], ["failed", "could not start"]);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    ["build"],
  );
});

test("B29: outside box mode a CA file larger than 64 KiB is taken, one larger than 1 MiB is not", async () => {
  for (const [size, taken] of [
    [70 * 1024, true],
    [1024 * 1024 + 1, false],
  ] as const) {
    const w = world();
    w.project("web");
    const bundle = join(w.root, "bundle.pem");
    writeFileSync(bundle, CA_PEM + "\n".repeat(size - CA_PEM.length));
    const { builtIn, logs } = builtInWith(w, bundle);
    assert.deepEqual(await builtIn.create("web", "prj_web", async () => w.projects, 10_000), { kind: "done" });
    const run = w.podmanRuns().find((argv) => argv[0] === "run");
    assert.equal(run?.includes(`--volume=${w.caCopy}:${bundle}:ro`), taken, String(size));
    assert.equal(
      logs.includes("box new: the proxy's CA file is larger than 1024 KiB, the box gets none"),
      !taken,
      String(size),
    );
  }
});

test("B29 box mode: a CA file larger than 64 KiB, without a certificate, with another block, or a FIFO, is not copied and the box gets none", async () => {
  const cases: Array<[string, (file: string) => void, string]> = [
    [
      "large",
      (file) => writeFileSync(file, CA_PEM.repeat(Math.ceil((64 * 1024 + 1) / CA_PEM.length))),
      "is larger than 64 KiB",
    ],
    ["empty", (file) => writeFileSync(file, "# a comment\n\n"), "holds no certificate"],
    [
      "another block",
      (file) => writeFileSync(file, `${CA_PEM}-----BEGIN X509 CRL-----\n\u00e9\n-----END X509 CRL-----\n`),
      "holds a block that is no readable certificate",
    ],
    ["fifo", (file) => execFileSync("mkfifo", [file]), "is not there"],
  ];
  for (const [label, make, why] of cases) {
    const w = world(undefined, undefined, true);
    w.project("web");
    const file = join(w.root, "odd.pem");
    make(file);
    const { builtIn, logs } = builtInWith(w, file);
    const result = await builtIn.create("web", "prj_web", async () => w.projects, 10_000);
    assert.deepEqual(result, { kind: "done" }, label);
    const runs = w.podmanRuns();
    assert.deepEqual(
      runs.map((argv) => argv[0]),
      ["image", "run"],
      label,
    );
    assert.ok(!runs[1]!.some((a) => a.endsWith(`:${file}:ro`)), label);
    assert.ok(logs.includes(`box new: the proxy's CA file ${why}, the box gets none`), label);
  }
});

test("B29 box mode: a socket reached through a link into Paseo's home or a data root gives no folder for the CA's copy, already at the first Create Box", async () => {
  for (const into of ["paseo", "code"]) {
    const w = world(undefined, undefined, true);
    w.project("web");
    const link = join(w.root, "socket-link");
    symlinkSync(join(w.root, into), link);
    w.daemonEnv.CONTAINER_HOST = `unix://${join(link, "podman.sock")}`;
    const { builtIn, logs } = builtInWith(w, w.ca);
    const result = await builtIn.create("web", "prj_web", async () => w.projects, 10_000);
    assert.deepEqual(result, { kind: "done" }, into);
    assert.deepEqual(
      w.podmanRuns().map((argv) => argv[0]),
      ["image", "run"],
      into,
    );
    assert.ok(!existsSync(join(w.root, into, "proxy-ca")), into);
    assert.ok(
      logs.includes("box new: no folder for the proxy's CA beside the Podman socket, the box gets none in box mode"),
      into,
    );
  }
});

test("B29 box mode: a CA file reached through a link is copied from where it really lies, and refused when that lies where a box writes", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  const inRoot = join(w.root, "code", "ca.pem");
  writeFileSync(inRoot, CA_PEM);
  const link = join(w.root, "ca-link.pem");
  symlinkSync(inRoot, link);
  const { builtIn, logs } = builtInWith(w, link);
  await builtIn.create("web", "prj_web", async () => w.projects, 10_000);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    ["image", "run"],
  );
  assert.ok(logs.includes("box new: the proxy's CA file lies where a box can write, the box gets none in box mode"));
});

test("B29 box mode: without a folder for the CA's copy outside Paseo's home and the data roots, the box gets no CA and no helper runs", async () => {
  for (const socket of ["paseo/podman.sock", "code/podman.sock", "box-homes/podman.sock"]) {
    const w = world(undefined, undefined, true);
    w.project("web");
    w.daemonEnv.CONTAINER_HOST = `unix://${join(w.root, socket)}`;
    const command = new BoxCommand({
      daemonEnv: w.daemonEnv,
      profile: profileOf(w.daemonEnv),
      lifetime: new Lifetime(),
    });
    const data = new DataFolder(w.dataDir, { land: (write) => write() });
    const logs: string[] = [];
    const builtIn = new BuiltInBoxes({
      image: new BoxImage({ command, data, log: () => undefined }),
      command,
      data,
      daemonEnv: w.daemonEnv,
      profile: profileOf(w.daemonEnv),
      caFile: async () => ({ path: w.ca, fetched: false }),
      log: (m) => logs.push(m),
    });
    const result = await builtIn.create("web", "prj_web", async () => w.projects, 10_000);
    assert.deepEqual(result, { kind: "done" }, socket);
    const runs = w.podmanRuns();
    assert.deepEqual(
      runs.map((argv) => argv[0]),
      ["image", "run"],
      socket,
    );
    assert.ok(!runs[1]!.some((a) => a.endsWith(`:${w.ca}:ro`)), socket);
    assert.ok(
      logs.includes("box new: no folder for the proxy's CA beside the Podman socket, the box gets none in box mode"),
      socket,
    );
  }
});

test("B29 box mode: Delete Box with data removes the home itself, never through a link, and runs no unshare", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  const victim = join(w.root, "victim");
  mkdirSync(victim);
  writeFileSync(join(victim, "secret"), "keep\n");
  symlinkSync(victim, join(w.boxHome("web"), "linked-folder"));
  symlinkSync(join(victim, "secret"), join(w.boxHome("web"), "linked-file"));
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.deepEqual(w.podmanRuns(), [
    ["container", "exists", asideName("web")],
    ["rm", "--force", "--ignore", containerName("web"), asideName("web")],
    ["rm", `${containerName("web")}.snapshots`],
    ["volume", "rm", `${containerName("web")}.snapshots`],
  ]);
  assert.ok(!existsSync(w.boxHome("web")));
  assert.ok(existsSync(w.boxHomes));
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web")));
  assert.ok(!existsSync(w.historyLink(web)));
  assert.equal(readFileSync(join(victim, "secret"), "utf8"), "keep\n");
  assert.equal(readFileSync(join(web, "README.md"), "utf8"), "work not pushed\n");
  // image check, the CA's helper, run, the look for one put aside, rm, the snapshots' container and volume: every call
  // over the socket.
  assert.deepEqual(w.podmanHosts(), Array(7).fill(w.daemonEnv.CONTAINER_HOST));
});

/**
 * In the box mode world `w`, the box `name` as made outside box mode: its record (port 47150), its container, and its home
 * in its state folder with a login, a chat and links, one of them absolute into a folder outside it. Returns the home.
 */
function oldBox(w: ReturnType<typeof world>, name: string, project: string | null): string {
  const home = join(w.dataDir, "boxes", name, "home");
  mkdirSync(join(home, ".claude", "projects", "chats"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".claude", ".credentials.json"), "the login\n", { mode: 0o600 });
  writeFileSync(join(home, ".claude", "projects", "chats", "a.jsonl"), "the chat\n");
  const victim = join(w.root, "victim");
  mkdirSync(victim, { recursive: true });
  writeFileSync(join(victim, "secret"), "the daemon's own\n");
  symlinkSync(join(victim, "secret"), join(home, "absolute"));
  symlinkSync("../../../../victim/secret", join(home, "relative"));
  symlinkSync(victim, join(home, "folder"));
  writeFileSync(w.record(name), JSON.stringify({ port: 47150, project, worktrees: null }));
  const container = { id: "c".repeat(64), name: containerName(name), run: "none" };
  writeFileSync(join(w.run, "podman-containers"), `${JSON.stringify(container)}\n`);
  return home;
}

/** What lies below `folder`, each path with its kind and mode, and its content or target; no link followed. */
function treeOf(folder: string, at = ""): string[] {
  return readdirSync(join(folder, at))
    .sort()
    .flatMap((entry) => {
      const path = join(at, entry);
      const st = lstatSync(join(folder, path));
      if (st.isSymbolicLink()) return [`${path} -> ${readlinkSync(join(folder, path))}`];
      if (st.isDirectory()) return [`${path}/ ${octalMode(st.mode & 0o7777)}`, ...treeOf(folder, path)];
      return [`${path} ${octalMode(st.mode & 0o7777)} ${readFileSync(join(folder, path), "utf8")}`];
    });
}

/** The names and states of Podman's containers in `w`. */
const containersOf = (w: ReturnType<typeof world>) =>
  readFileSync(join(w.run, "podman-containers"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { name: string; state?: string })
    .map(({ name, state = "running" }) => [name, state]);

/** The steps of Podman since the last look, each by its first word. */
const steps = (w: ReturnType<typeof world>) => w.podmanRuns().map((argv) => argv[0]);

test("B166 box mode: Set Up Again of a box made outside box mode takes a copy of its old home over once the box has stopped, with its port, project and history links, and a second one copies nothing", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  const old = oldBox(w, "web", web);
  // The box's last write as it stops is in the copy: it began only after that.
  writeFileSync(join(w.run, "podman-stop-writes"), join(old, "last-write"));
  // History links into the old home, the project's and a worktree's.
  mkdirSync(dirname(w.historyLink(web)), { recursive: true });
  const worktree = join(dirname(w.historyLink(web)), "-a-worktree");
  symlinkSync(join(old, ".claude", "projects", "chats"), worktree);
  symlinkSync(join(old, ".claude", "projects", transcriptsSlug(web)), w.historyLink(web));
  // The rest of a try the daemon's end cut off.
  mkdirSync(join(w.boxHomes, ".taking-over-web", "rest"), { recursive: true });
  assert.deepEqual(await w.builtIn.attachmentsOld(["web"]), ["web"]);

  const job = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  const home = w.boxHome("web");
  assert.equal(readFileSync(join(old, "last-write"), "utf8"), "written before it stopped\n");
  assert.deepEqual(treeOf(home), treeOf(old));
  assert.ok(treeOf(home).includes(`.claude/.credentials.json 0600 the login\n`), treeOf(home).join("\n"));
  assert.equal(readlinkSync(join(home, "relative")), "../../../../victim/secret");
  assert.deepEqual(readdirSync(w.boxHomes), ["web"]);
  assert.deepEqual(JSON.parse(readFileSync(w.record("web"), "utf8")), { port: 47150, project: web, worktrees: null });
  const runs = w.podmanRuns();
  const at = (what: string[]) => runs.findIndex((argv) => what.every((arg, i) => argv[i] === arg));
  const stop = at(["stop", containerName("web")]);
  const rm = at(["rm", "--force", "--ignore", asideName("web")]);
  const run = runs.findIndex((argv) => argv.includes(`--volume=${home}:/home/node`));
  assert.ok(at(["build"]) < stop && stop < run && run < rm, JSON.stringify(runs.map((argv) => argv[0])));
  assert.ok(runs[run]?.includes("--publish=127.0.0.1:47150:47150"));
  assert.deepEqual(await w.builtIn.attachmentsOld(["web"]), []);
  assert.equal(readFileSync(join(worktree, "a.jsonl"), "utf8"), "the chat\n");
  assert.equal(readlinkSync(worktree), join(home, ".claude", "projects", "chats"));
  assert.equal(readlinkSync(w.historyLink(web)), join(home, ".claude", "projects", transcriptsSlug(web)));
  const said = "box web: took over a copy of its home from outside box mode; the old home stays";
  assert.equal(w.logs.filter((line) => line === said).length, 1, w.logs.join("\n"));

  writeFileSync(join(home, ".claude", ".credentials.json"), "a newer login\n");
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.equal(readFileSync(join(home, ".claude", ".credentials.json"), "utf8"), "a newer login\n");
  assert.equal(w.logs.filter((line) => line === said).length, 1);
});

test("B166 box mode: Create Box after Delete Box without data takes a copy of the old home over, and after Delete Box with data begins empty", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  const old = oldBox(w, "web", web);
  assert.equal((await w.act({ action: "rm", name: "web" })).state, "done");
  const before = treeOf(old);
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.deepEqual(treeOf(w.boxHome("web")), before);
  assert.deepEqual(treeOf(old), before);
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).port, 47150);
  assert.deepEqual(await w.builtIn.attachmentsOld(["web"]), []);

  assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
  assert.ok(!existsSync(old));
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.deepEqual(readdirSync(w.boxHome("web")), [".gitconfig"]);
});

test("B166 box mode: the neutral box takes its old home over too, at Set Up Again and when a start creates it", async () => {
  for (const how of ["renew", "new"] as const) {
    const w = world(undefined, undefined, true);
    const old = oldBox(w, NO_BOX, null);
    if (how === "renew") assert.equal((await w.act({ action: "renew", name: NO_BOX })).state, "done");
    else {
      rmSync(join(w.run, "podman-containers"));
      assert.deepEqual(await w.actions.ensure(NO_BOX, null, async () => w.projects), { ok: true });
      await w.actions.settled();
      assert.equal(w.actions.list()[0]?.state, "done", w.logs.join("\n"));
    }
    assert.deepEqual(treeOf(w.boxHome(NO_BOX)), treeOf(old), how);
  }
});

test("B166 box mode: while Podman does not say the box has stopped, or has a box of the name at Create Box, nothing is copied and the box stays", async () => {
  for (const [fails, step] of [
    ["ps", "look"],
    ["stop", "stop"],
  ] as const) {
    const w = world(undefined, undefined, true);
    const old = oldBox(w, "web", w.project("web"));
    const before = treeOf(old);
    writeFileSync(join(w.run, "podman-fail"), `${fails}\n`);
    const job = await w.act({ action: "renew", name: "web" });
    assert.deepEqual([job.state, job.reason], ["refused", PODMAN_STEP_REFUSED[step]], fails);
    assert.deepEqual(readdirSync(w.boxHomes), [], fails);
    assert.deepEqual(treeOf(old), before, fails);
    assert.ok(!steps(w).includes("rm"), fails);
  }
  const w = world(undefined, undefined, true);
  oldBox(w, "web", w.project("web"));
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([job.state, job.reason], ["failed", BOX_NAME_TAKEN]);
  assert.deepEqual(readdirSync(w.boxHomes), []);
  assert.ok(!steps(w).includes("stop"));
});

test("B166 box mode: a copy that fails, runs past the job's time or meets the plugin's stop leaves no new home, no rest, the old home as it was and the old box; a run that fails leaves no copy either", async () => {
  for (const [how, state, reason] of [
    ["unreadable", "failed", "could not start"],
    ["late", "failed", "timed out"],
    ["stop", "failed", "stopped with the plugin"],
    ["run", "failed", PREVIEW_PORT_TAKEN],
  ] as const) {
    let copy = "";
    let begun = false;
    let stop = () => undefined as void;
    // Time is up, or the plugin stops, once the copy has begun.
    const clock: Clock = {
      ...REAL_CLOCK,
      now: () => {
        begun ||= existsSync(copy);
        if (begun && how === "stop") stop();
        return REAL_CLOCK.now() + (begun && how === "late" ? 1e9 : 0);
      },
    };
    const w = world(undefined, undefined, true, { clock });
    copy = join(w.boxHomes, ".taking-over-web");
    stop = () => w.command.stop();
    const web = w.project("web");
    const old = oldBox(w, "web", web);
    const closed = join(old, "SECRET-NAME");
    if (how === "unreadable") writeFileSync(closed, "x", { mode: 0 });
    if (how === "run") writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE);
    const job = await w.act({ action: "renew", name: "web" });
    assert.deepEqual([job.state, job.reason], [state, reason], `${how}: ${w.logs.join("\n")}`);
    assert.deepEqual(readdirSync(w.boxHomes), [], how);
    // The old box runs again; after the plugin's stop the next start of the plugin brings it back.
    assert.deepEqual(containersOf(w), [[containerName("web"), how === "stop" ? "exited" : "running"]], how);
    if (how === "unreadable") rmSync(closed);
    assert.ok(treeOf(old).includes(".claude/.credentials.json 0600 the login\n"), how);
    assert.ok(!w.logs.join("\n").includes("SECRET-NAME"), how);
    assert.ok(existsSync(w.record("web")), how);
  }
});

test("B166 box mode: a new home that is there is never copied over, and a record that is gone or another project's, or a link for an old home, takes nothing over", async () => {
  // A home from an earlier box mode, even an empty one, is the box's.
  const kept = world(undefined, undefined, true);
  oldBox(kept, "web", kept.project("web"));
  mkdirSync(kept.boxHome("web"));
  assert.equal((await kept.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(readdirSync(kept.boxHome("web")), []);

  for (const how of ["gone", "other", "link"] as const) {
    const w = world(undefined, undefined, true);
    const web = w.project("web");
    const old = oldBox(w, "web", how === "other" ? join(w.root, "other", "web") : web);
    rmSync(join(w.run, "podman-containers"));
    if (how === "gone") rmSync(w.record("web"));
    if (how === "link") {
      renameSync(old, `${old}-moved`);
      symlinkSync(`${old}-moved`, old);
    }
    const job = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.equal(job.reason, how === "other" ? OTHER_PROJECTS_DATA : null, how);
    if (how === "other") assert.deepEqual(readdirSync(w.boxHomes), []);
    else assert.deepEqual(readdirSync(w.boxHome("web")), [".gitconfig"], how);
  }
});

test("B166 box mode: a Create Box without a record that fails at the new home keeps no record, so the next one takes no old home of an unknown project over", async () => {
  const w = world(undefined, undefined, true);
  const old = oldBox(w, "web", w.project("web"));
  rmSync(w.record("web"));
  rmSync(join(w.run, "podman-containers"));
  chmodSync(w.boxHomes, 0o500);
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).reason, "could not start");
  chmodSync(w.boxHomes, 0o700);
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.deepEqual(readdirSync(w.boxHome("web")), [".gitconfig"]);
  assert.ok(existsSync(old));
});

test("B166 box mode: a Delete Box with data cut off while it removes the old home leaves nothing the next Create Box takes over, and the next one removes the rest", async () => {
  let removed = "";
  let begun = false;
  const now = () => {
    begun ||= removed !== "" && existsSync(removed);
    return REAL_CLOCK.now() + (begun ? 1e9 : 0);
  };
  const w = world(undefined, undefined, true, { clock: { ...REAL_CLOCK, now } });
  const old = oldBox(w, "web", w.project("web"));
  removed = `${old}-removed`;
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["failed", "timed out"]);
  assert.ok(!existsSync(old));
  removed = "";
  begun = false;
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.deepEqual(readdirSync(w.boxHome("web")), [".gitconfig"]);
  assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
  assert.ok(!existsSync(dirname(old)));
});

test("B166 box mode: a Delete Box with data that ends between its two homes leaves nothing the next Create Box takes over", async () => {
  for (const nth of [1, 2]) {
    const w = world(undefined, undefined, true);
    oldBox(w, "web", w.project("web"));
    rmSync(join(w.run, "podman-containers"));
    const create = { action: "new", name: "web", project: "prj_web" };
    assert.equal((await w.act(create)).state, "done");
    const takeOvers = () => w.logs.filter((line) => line.includes("took over a copy of its home")).length;
    assert.equal(takeOvers(), 1);
    const moveFolder = w.data.moveFolder.bind(w.data);
    let moves = 0;
    w.data.moveFolder = async (from, to) => {
      if (++moves === nth) throw Object.assign(new Error("no"), { code: "EIO" });
      return moveFolder(from, to);
    };
    assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "failed", String(nth));
    w.data.moveFolder = moveFolder;
    assert.equal((await w.act(create)).state, "done");
    assert.equal(takeOvers(), 1, `cut off at its move ${nth}: chats already deleted came back`);
  }
});

test("B166 box mode: a copy of the neutral box's old home that failed says so, for the upkeep ticks not to try it again, until a try succeeds", async () => {
  const w = world(undefined, undefined, true);
  const closed = join(oldBox(w, NO_BOX, null), "closed");
  writeFileSync(closed, "x", { mode: 0 });
  rmSync(join(w.run, "podman-containers"));
  const create = async () => {
    assert.deepEqual(await w.actions.ensure(NO_BOX, null, async () => w.projects), { ok: true });
    await w.actions.settled();
    return w.actions.list().at(-1)?.state;
  };
  assert.equal(w.builtIn.takeOverFailed(NO_BOX), false);
  assert.equal(await create(), "failed");
  assert.equal(w.builtIn.takeOverFailed(NO_BOX), true);
  chmodSync(closed, 0o600);
  assert.equal(await create(), "done");
  assert.equal(w.builtIn.takeOverFailed(NO_BOX), false);
});

/**
 * In the box mode world `w`, the home of a box of an earlier round of box mode at the place of the box `web`: a login and a
 * chat of the project's, no record. Returns the project folder and what the home holds.
 */
function keptHome(w: ReturnType<typeof world>): { web: string; before: string[] } {
  const web = w.project("web");
  const chats = join(w.boxHome("web"), ".claude", "projects", transcriptsSlug(web));
  mkdirSync(chats, { recursive: true });
  writeFileSync(join(chats, "a.jsonl"), "the chat\n");
  writeFileSync(join(w.boxHome("web"), ".claude", ".credentials.json"), "the login\n", { mode: 0o600 });
  return { web, before: treeOf(w.boxHome("web")) };
}

test("B169 box mode: a home without a record becomes the project's box's only when Create Box says so, with its login and chats, and from then on is the project's", async () => {
  const w = world(undefined, undefined, true);
  const { web, before } = keptHome(w);
  const [found, ...more] = await w.builtIn.homesWithoutRecord();
  assert.deepEqual([found?.name, found?.folder, more], ["web", w.boxHome("web"), []]);
  assert.equal(found?.changedAt, lstatSync(w.boxHome("web")).mtime.toISOString());

  // Without the choice: nothing run, made or changed.
  const asked = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([asked.state, asked.reason], ["failed", KEPT_WITHOUT_RECORD]);
  assert.deepEqual([w.podmanRuns(), treeOf(w.boxHome("web")), existsSync(w.record("web"))], [[], before, false]);

  const job = await w.act({ action: "new", name: "web", project: "prj_web", home: "takeOver" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.deepEqual(treeOf(w.boxHome("web")), before);
  assert.deepEqual(readdirSync(w.boxHomes), ["web"]);
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).project, web);
  assert.equal(readFileSync(join(w.historyLink(web), "a.jsonl"), "utf8"), "the chat\n");
  assert.ok(w.podmanRuns().some((argv) => argv.includes(`--volume=${w.boxHome("web")}:/home/node`)));
  assert.deepEqual(await w.builtIn.homesWithoutRecord(), []);
  // Now it is the project's, without a question.
  assert.equal((await w.act({ action: "rm", name: "web" })).state, "done");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.deepEqual(treeOf(w.boxHome("web")), before);
});

test("B169 box mode: Create Box told not to take the home puts it aside whole, under a name no box has, and the box begins empty", async () => {
  const w = world(undefined, undefined, true);
  const { before } = keptHome(w);
  const job = await w.act({ action: "new", name: "web", project: "prj_web", home: "setAside" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.deepEqual(readdirSync(w.boxHome("web")), [".gitconfig"]);
  const [aside, ...more] = readdirSync(w.boxHomes).filter((name) => name !== "web");
  assert.match(aside ?? "", /^web\.old-\d{4}-\d\d-\d\d-\d{6}$/);
  assert.doesNotMatch(aside ?? "", BOX_NAME_PATTERN);
  assert.deepEqual([treeOf(join(w.boxHomes, aside!)), more], [before, []]);
  // Deleting the new box with its data leaves it, and nothing offers it again.
  assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
  assert.deepEqual([readdirSync(w.boxHomes), await w.builtIn.homesWithoutRecord()], [[aside], []]);
});

test("B169 box mode: neither choice touches a home while a container of the box is there or Podman does not say, one that is a link or no folder, or another project's", async () => {
  for (const home of ["takeOver", "setAside"] as const) {
    for (const there of ["container", "look fails", "link", "file", "other project"] as const) {
      const label = `${home}, ${there}`;
      const w = world(undefined, undefined, true);
      const { before } = keptHome(w);
      const at = w.boxHome("web");
      const real = join(w.root, "elsewhere");
      if (there === "container") {
        const container = { id: "c".repeat(64), name: containerName("web"), run: "none" };
        writeFileSync(join(w.run, "podman-containers"), `${JSON.stringify(container)}\n`);
      }
      if (there === "look fails") writeFileSync(join(w.run, "podman-fail"), "container\n");
      if (there === "link" || there === "file") {
        renameSync(at, real);
        if (there === "link") symlinkSync(real, at);
        else writeFileSync(at, "no folder\n");
        assert.deepEqual(await w.builtIn.homesWithoutRecord(), [], label);
      }
      const record = JSON.stringify({ port: 47150, project: join(w.root, "other", "web"), worktrees: null });
      if (there === "other project") {
        mkdirSync(dirname(w.record("web")), { recursive: true });
        writeFileSync(w.record("web"), record);
        assert.deepEqual(await w.builtIn.homesWithoutRecord(), [], label);
      }
      const job = await w.act({ action: "new", name: "web", project: "prj_web", home });
      const ends = {
        container: ["failed", BOX_NAME_TAKEN],
        "look fails": ["refused", PODMAN_STEP_REFUSED.stop],
        link: ["failed", "could not start"],
        file: ["failed", "could not start"],
        "other project": ["failed", OTHER_PROJECTS_DATA],
      }[there];
      assert.deepEqual([job.state, job.reason], ends, label);
      assert.deepEqual(readdirSync(w.boxHomes), ["web"], label);
      if (there !== "file") assert.deepEqual(treeOf(there === "link" ? real : at), before, label);
      assert.ok(!steps(w).some((step) => step === "run" || step === "stop" || step === "rm"), label);
      if (there === "other project") assert.equal(readFileSync(w.record("web"), "utf8"), record, label);
      else assert.equal(existsSync(w.record("web")), false, label);
    }
  }
});

test("B169 box mode: a home put aside comes back when no box can be made, and is refused once the home is the project's", async () => {
  const full = world(undefined, undefined, true);
  const { before } = keptHome(full);
  for (let slot = 0; slot < 100; slot++) {
    const port = (slot % 2 === 0 ? PREVIEW_PORTS : OLDER_PREVIEW_PORTS).first + slot;
    mkdirSync(dirname(full.record(`x${port}`)), { recursive: true });
    writeFileSync(full.record(`x${port}`), JSON.stringify({ port, project: `/filler/x${port}`, worktrees: null }));
  }
  const none = await full.act({ action: "new", name: "web", project: "prj_web", home: "setAside" });
  assert.deepEqual(
    [none.state, readdirSync(full.boxHomes), existsSync(full.record("web"))],
    ["failed", ["web"], false],
  );
  assert.deepEqual(treeOf(full.boxHome("web")), before);

  // A Yes that failed only after the record: the home is the project's now, so a No of an old dialog does nothing.
  const said = world(undefined, undefined, true);
  const saidBefore = keptHome(said).before;
  writeFileSync(join(said.run, "podman-fail"), "run\n");
  assert.equal((await said.act({ action: "new", name: "web", project: "prj_web", home: "takeOver" })).state, "refused");
  rmSync(join(said.run, "podman-fail"));
  const no = await said.act({ action: "new", name: "web", project: "prj_web", home: "setAside" });
  assert.deepEqual([no.state, no.reason], ["failed", "could not start"]);
  assert.deepEqual([readdirSync(said.boxHomes), treeOf(said.boxHome("web"))], [["web"], saidBefore]);
});

test("B169 box mode: without a choice a home that appears while the image is looked at is not taken either, and one that is no folder is not asked about", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  const target = w.image.target.bind(w.image);
  w.image.target = async (...args) => {
    mkdirSync(w.boxHome("web"), { recursive: true });
    return target(...args);
  };
  const late = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([late.state, late.reason, existsSync(w.record("web"))], ["failed", KEPT_WITHOUT_RECORD, false]);

  const file = world(undefined, undefined, true);
  file.project("web");
  writeFileSync(file.boxHome("web"), "no folder\n");
  assert.equal((await file.act({ action: "new", name: "web", project: "prj_web" })).reason, "could not start");
});

test("B169: outside box mode no choice hands a kept home without a record over or moves it, and none is listed", async () => {
  for (const home of ["takeOver", "setAside"] as const) {
    const w = world();
    const { before } = keptHome(w);
    assert.deepEqual(await w.builtIn.homesWithoutRecord(), []);
    const job = await w.act({ action: "new", name: "web", project: "prj_web", home });
    assert.deepEqual([job.state, job.reason], ["failed", OTHER_PROJECTS_DATA], home);
    assert.deepEqual([w.podmanRuns(), treeOf(w.boxHome("web"))], [[], before], home);
  }
});

test("B169 box mode: the homes without a record name neither the shared box's, nor a folder put aside, nor a copy under way", async () => {
  const w = world(undefined, undefined, true);
  keptHome(w);
  for (const name of [NO_BOX, "web.old-1", ".taking-over-web", "a b"]) mkdirSync(join(w.boxHomes, name));
  assert.deepEqual(
    (await w.builtIn.homesWithoutRecord()).map(({ name }) => name),
    ["web"],
  );
});

test("B157 box mode: Delete Box with data of a box made outside box mode removes its old home in the plugin's data folder too, and every history link into it", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  // Its home outside box mode, which the move into box mode leaves where it was.
  const old = join(w.dataDir, "boxes", "web", "home");
  mkdirSync(old);
  writeFileSync(join(old, "login.json"), "gone\n");
  const link = join(w.home, ".claude", "projects", "-a-worktree");
  symlinkSync(join(old, ".claude", "projects", "-a-worktree"), link);
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.ok(!existsSync(w.boxHome("web")));
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web")));
  assert.throws(() => lstatSync(link), /ENOENT/);
});

test("B29 box mode: a project folder outside every data root, or in the box homes' folder, fails as no project folder with nothing run", async () => {
  const w = world(undefined, undefined, true);
  const outsideRoots = join(w.root, "elsewhere", "web");
  mkdirSync(outsideRoots, { recursive: true });
  const inHomes = join(w.boxHomes, "api");
  mkdirSync(inHomes);
  // A data root itself is no project folder: its last part is the box name, and the box would mount the whole root.
  const code = join(w.root, "code");
  mkdirSync(code);
  w.projects.push(
    { id: "prj_out", rootPath: outsideRoots },
    { id: "prj_homes", rootPath: inHomes },
    { id: "prj_root", rootPath: code },
  );
  for (const [name, project] of [
    ["web", "prj_out"],
    ["api", "prj_homes"],
    ["code", "prj_root"],
  ] as const) {
    const job = await w.act({ action: "new", name, project });
    assert.deepEqual([job.state, job.reason], ["failed", "no project folder"], project);
  }
  assert.deepEqual(w.podmanRuns(), []);
});

test("B29 box mode: a box homes' folder that is no absolute folder reached without links, lies in or above Paseo's home or another data root, makes nothing and runs nothing", async () => {
  for (const which of [
    "relative",
    "missing",
    "link",
    "in-paseo",
    "above-paseo",
    "a-root",
    "in-root",
    "above-root",
  ] as const) {
    const w = world(undefined, undefined, true);
    w.project("web");
    const linked = join(w.root, "homes-link");
    symlinkSync(w.boxHomes, linked);
    const value = {
      relative: "box-homes",
      missing: join(w.root, "no-such"),
      link: linked,
      "in-paseo": join(w.paseoHome, "box-homes"),
      "above-paseo": w.root,
      // The data root of the projects itself, a folder in it, and a folder above another data root.
      "a-root": join(w.root, "code"),
      "in-root": join(w.root, "code", "homes"),
      "above-root": w.boxHomes,
    }[which];
    if (which === "in-paseo" || which === "in-root") mkdirSync(value);
    if (which === "above-root") {
      mkdirSync(join(w.boxHomes, "more"));
      w.daemonEnv.BOX_MODE_GIT_ROOTS = `${join(w.root, "code")}\n${join(w.boxHomes, "more")}\n`;
    }
    w.daemonEnv.AGENTBOX_BOX_HOMES = value;
    const job = await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.deepEqual([job.state, job.reason], ["failed", "could not start"], which);
    assert.deepEqual(w.podmanRuns(), [], which);
    onlyMissingMarks(w.dataDir, ["web"]);
  }
});

test("B29: CONTAINER_HOST and HOME reach the built-in Podman way only in box mode, and only with CONTAINER_HOST as unix:// with an absolute path", async () => {
  const plain = world();
  plain.daemonEnv.CONTAINER_HOST = `unix://${join(plain.root, "podman.sock")}`;
  plain.project("web");
  await plain.act({ action: "new", name: "web", project: "prj_web" });
  assert.ok(plain.podmanHosts().length > 0);
  assert.ok(plain.podmanHosts().every((host) => host === null));
  assert.ok(plain.podmanVariable("HOME").every((home) => home === null));

  for (const host of ["tcp://127.0.0.1:8080", "unix://podman.sock", "ssh://user@host/run/podman.sock", "unix://"]) {
    const w = world(undefined, undefined, true);
    w.daemonEnv.CONTAINER_HOST = host;
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    assert.ok(w.podmanHosts().length > 0, host);
    assert.ok(
      w.podmanHosts().every((seen) => seen === null),
      host,
    );
  }
});

test("B29 box mode: Delete Box with data removes a home with read-only folders in it, as Go's module cache leaves them", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const mod = join(w.boxHome("web"), "go", "pkg", "mod", "example.com", "m@v1");
  mkdirSync(mod, { recursive: true });
  writeFileSync(join(mod, "go.mod"), "module m\n");
  for (const folder of [mod, join(mod, ".."), join(mod, "..", "..")]) chmodSync(folder, 0o555);
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  assert.ok(!existsSync(w.boxHome("web")));
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web")));
});

test("B29 box mode: Delete Box with data under a box homes' folder that is not one removes nothing and runs nothing", async () => {
  const w = world(undefined, undefined, true);
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  // The variable now names the projects' data root: the "home" of web would be the project folder.
  w.daemonEnv.AGENTBOX_BOX_HOMES = join(w.root, "code");
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["failed", "could not start"]);
  assert.deepEqual(w.podmanRuns(), []);
  assert.equal(readFileSync(join(web, "README.md"), "utf8"), "work not pushed\n");
  assert.ok(existsSync(join(w.boxHomes, "web")));
  assert.ok(existsSync(w.record("web")));
});

test("B29 box mode: a CA file in a data root or in the box homes' folder is not mounted, as a box could change it", async () => {
  for (const where of ["code", "box-homes"] as const) {
    const w = world(undefined, undefined, true);
    w.project("web");
    const file = join(w.root, where, "ca.pem");
    mkdirSync(join(w.root, where), { recursive: true });
    writeFileSync(file, CA_PEM);
    const command = new BoxCommand({
      daemonEnv: w.daemonEnv,
      profile: profileOf(w.daemonEnv),
      lifetime: new Lifetime(),
    });
    const data = new DataFolder(w.dataDir, { land: (write) => write() });
    const logs: string[] = [];
    const builtIn = new BuiltInBoxes({
      image: new BoxImage({ command, data, log: () => undefined }),
      command,
      data,
      daemonEnv: w.daemonEnv,
      profile: profileOf(w.daemonEnv),
      caFile: async () => ({ path: file, fetched: false }),
      log: (m) => logs.push(m),
    });
    const result = await builtIn.create("web", "prj_web", async () => w.projects, 10_000);
    assert.deepEqual(result, { kind: "done" }, where);
    // Neither mounted nor copied: a box could have changed it before the copy.
    const runs = w.podmanRuns();
    assert.deepEqual(
      runs.map((argv) => argv[0]),
      ["image", "run"],
      where,
    );
    assert.ok(!runs[1]!.some((a) => a.includes(file)), where);
    assert.ok(
      logs.includes("box new: the proxy's CA file lies where a box can write, the box gets none in box mode"),
      where,
    );
  }
});

/** Podman's build argv for the plugin's image, from `box-image/` of the data folder `dataDir`. */
const buildArgv = (dataDir: string) => [
  "build",
  "--no-cache",
  "--pull=newer",
  `--file=${join(dataDir, "box-image", "Containerfile")}`,
  `--tag=${BOX_IMAGE}`,
  join(dataDir, "box-image"),
];

/** The one `exec` of Set Up Again that writes the Git identity inside the box: key and value pairs as arguments. */
const gitIdentityExec = (name: string, ...pairs: string[]) => [
  "exec",
  "--user=1000:1000",
  containerName(name),
  "sh",
  "-c",
  GIT_IDENTITY_SCRIPT,
  "sh",
  ...pairs,
];

test("B30: Set Up Again builds the image anew, then replaces the box with the same port, folders and history link and writes the Git identity again inside the box, changing no owner and no right", async () => {
  const w = world();
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const created = w.podmanRuns().find((argv) => argv[0] === "run");
  assert.ok(created);
  const record = readFileSync(w.record("web"), "utf8");
  const link = readlinkSync(w.historyLink(web));
  const gitconfig = readFileSync(join(w.boxHome("web"), ".gitconfig"), "utf8");
  // The daemon user's identity changed since the box was made; the email is gone.
  writeFileSync(join(w.home, "git-user.name"), 'Ada "the" Example\n');
  rmSync(join(w.home, "git-user.email"));
  w.logs.length = 0;

  const job = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  // The same argv but for the label of the one run (B27), which each run has its own of.
  const runs = w.podmanRuns();
  const label = (argv: string[] | undefined) => argv?.find((arg) => arg.startsWith(`--label=${RUN_LABEL}=`)) ?? "";
  const again = label(runs[5]);
  assert.match(again, /=[0-9a-f-]{36}$/);
  assert.notEqual(again, label(created));
  assert.deepEqual(runs, [
    buildArgv(w.dataDir),
    ["ps", "--all", "--filter", `label=${BOX_LABEL}=web`, "--format", "json"],
    ["top", containerName("web"), "pid", "args"],
    ["stop", containerName("web")],
    ["rename", containerName("web"), asideName("web")],
    created.map((arg) => (arg === label(created) ? again : arg)),
    ["rm", "--force", "--ignore", asideName("web")],
    gitIdentityExec("web", "name", 'Ada "the" Example', "email", ""),
  ]);
  // Port, record, link and the home's files stay as they were; the plugin wrote nothing into the home.
  assert.equal(readFileSync(w.record("web"), "utf8"), record);
  assert.equal(readlinkSync(w.historyLink(web)), link);
  assert.equal(readFileSync(join(w.boxHome("web"), ".gitconfig"), "utf8"), gitconfig);
  // The image line shows the build Set Up Again ran.
  assert.equal((await w.image.read())?.job?.state, "done");
  assert.deepEqual(w.logs.sort(), [
    "box action: renew web: done",
    "box image: build: done",
    "box renew: the daemon user's Git user.email is not set, the box gets none",
  ]);
});

test("B30: Set Up Again mounts Paseo's worktrees folder as it is now, and the record names it", async () => {
  const w = world();
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const before = join(w.paseoHome, "worktrees", worktreesHash(web));
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, before);
  w.podmanRuns();
  const moved = join(w.root, "trees");
  writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: moved } }));
  // The record names the old folder still when the new box does not run, as the old one is back.
  writeFileSync(join(w.run, "podman-fail"), "run\n");
  const refused = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([refused.state, refused.reason], ["refused", PODMAN_STEP_REFUSED.run]);
  assert.equal(JSON.parse(readFileSync(w.record("web"), "utf8")).worktrees, before);
  rmSync(join(w.run, "podman-fail"));
  w.podmanRuns();
  const job = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([job.state, job.reason], ["done", null]);
  const after = join(moved, worktreesHash(web));
  const run = w.podmanRuns().find((argv) => argv[0] === "run");
  assert.ok(run);
  assert.ok(run.includes(`--volume=${after}:${after}`));
  assert.ok(!run.includes(`--volume=${before}:${before}`));
  assert.deepEqual(JSON.parse(readFileSync(w.record("web"), "utf8")), { port: 27500, project: web, worktrees: after });
});

test("B30: a build that fails ends Set Up Again failed as build failed and leaves the box as it was; a later step that fails ends it refused", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  writeFileSync(join(w.run, "podman-build"), "fail\n");
  const job = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([job.state, job.reason], ["failed", "build failed"]);
  assert.deepEqual(w.podmanRuns(), [buildArgv(w.dataDir)]);
  assert.ok(w.logs.includes("box action: renew web: failed (image build: build failed)"));
  assert.ok(!JSON.stringify(w.actions.list()).includes(MARKER));

  rmSync(join(w.run, "podman-build"));
  writeFileSync(join(w.run, "podman-fail"), "run\n");
  const refused = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([refused.state, refused.reason], ["refused", PODMAN_STEP_REFUSED.run]);
  assert.deepEqual(
    // The refused run's container is looked for (B27); it left none, and the old one comes back.
    w.podmanRuns().map((argv) => argv[0]),
    ["build", "ps", "top", "stop", "rename", "run", "ps", "ps", "rename", "start"],
  );
});

/** The box `name` is as before: its one container `state`, no mark, no note of a swap. */
function assertOneBox(w: ReturnType<typeof world>, name: string, state: string, why: string): void {
  assert.deepEqual(containersOf(w), [[containerName(name), state]], why);
  for (const file of [CREATING_FILE, SWAP_FILE])
    assert.ok(!existsSync(join(w.dataDir, "boxes", name, file)), `${why}: ${file}`);
}

test("B30: a Set Up Again whose run Podman refuses, as for a taken preview port, brings the old box back as it was, running or stopped, and ends with the reason", async () => {
  for (const state of ["running", "exited"] as const) {
    const w = world();
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    if (state === "exited") await w.act({ action: "stop", name: "web" });
    const [old] = readFileSync(join(w.run, "podman-containers"), "utf8").split("\n");
    const record = readFileSync(w.record("web"), "utf8");
    writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE);
    const taken = await w.act({ action: "renew", name: "web" });
    assert.deepEqual([taken.state, taken.reason, taken.port], ["failed", PREVIEW_PORT_TAKEN, 27500]);
    assertOneBox(w, "web", state, state);
    assert.equal(
      (JSON.parse(readFileSync(join(w.run, "podman-containers"), "utf8")) as { id: string }).id,
      (JSON.parse(old!) as { id: string }).id,
      "the old container",
    );
    assert.equal(readFileSync(w.record("web"), "utf8"), record);
    rmSync(join(w.run, "podman-run-refuses"));
    assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
    // A stopped box is so again once it is set up.
    assertOneBox(w, "web", state, `${state}, set up again`);
  }
});

/** The box's mark names a daemon that is gone, as after its end; without a mark nothing changes. */
function daemonGone(w: ReturnType<typeof world>, name: string): void {
  const mark = join(w.dataDir, "boxes", name, CREATING_FILE);
  if (existsSync(mark)) writeFileSync(mark, "4194305 1");
}

for (const boxMode of [false, true]) {
  const mode = boxMode ? " box mode" : "";
  test(`B30${mode}: a Set Up Again cut off by the daemon's end after any of its steps leaves one usable box, by the plugin's next start or the next start in the box, and none makes a box beside it`, async (t) => {
    const ways = (["running", "exited"] as const).flatMap((state) =>
      (["plugin", "start"] as const).map((next) => ({ state, next })),
    );
    for (const cut of ["ps", "stop", "rename", "run", "rm"] as const)
      await Promise.all(
        ways.map(async ({ state, next }) => {
          const why = `${cut}, ${state}, ${next}`;
          const w = world(undefined, undefined, boxMode);
          const web = w.project("web");
          if (boxMode) oldBox(w, "web", web);
          else await w.act({ action: "new", name: "web", project: "prj_web" });
          if (state === "exited") await w.act({ action: "stop", name: "web" });
          const record = readFileSync(w.record("web"), "utf8");
          if (!boxMode)
            writeFileSync(
              join(w.paseoHome, "config.json"),
              JSON.stringify({ worktrees: { root: join(w.root, "trees") } }),
            );
          const podman = w.command.podman.bind(w.command);
          let reached = false;
          w.command.podman = async (argv, limits) => {
            const result = await podman(argv, limits);
            if (argv[0] !== cut || argv.includes("--rm")) return result;
            reached = true;
            return new Promise(() => undefined);
          };
          t.after(() => w.command.stop());
          assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
          await until(() => reached, why);
          daemonGone(w, "web");

          const v = world(undefined, undefined, boxMode, { root: w.root });
          v.project("web");
          v.podmanRuns();
          const swapped = existsSync(join(w.dataDir, "boxes", "web", SWAP_FILE));
          assert.equal(swapped, cut !== "ps", why);
          if (next === "plugin" || !swapped) await v.builtIn.settleSwaps();
          else {
            assert.deepEqual(await v.actions.ensure("web", "prj_web", async () => v.projects), { ok: true }, why);
            await v.actions.settled();
            assert.equal(v.actions.list()[0]?.state, "done", `${why}: ${v.logs.join("\n")}`);
          }
          assertOneBox(v, "web", state, why);
          assert.ok(!v.podmanRuns().some((argv) => argv[0] === "run"), why);
          const isNew = cut === "run" || cut === "rm";
          if (!isNew) assert.equal(readFileSync(w.record("web"), "utf8"), record, why);
          else if (!boxMode) assert.notEqual(readFileSync(w.record("web"), "utf8"), record, why);
          if (boxMode) assert.deepEqual(readdirSync(w.boxHomes), isNew ? ["web"] : [], why);
        }),
      );
  });
}

test("B30 box mode: a swap cut off once the copied home is in place, before the new container runs, gives the home back too", async (t) => {
  const w = world(undefined, undefined, true);
  const old = oldBox(w, "web", w.project("web"));
  const before = treeOf(old);
  const podman = w.command.podman.bind(w.command);
  let reached = false;
  w.command.podman = async (argv, limits) => {
    if (argv[0] !== "run" || argv.includes("--rm")) return podman(argv, limits);
    reached = true;
    return new Promise(() => undefined);
  };
  t.after(() => w.command.stop());
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  await until(() => reached, "the new container is about to run");
  assert.deepEqual(readdirSync(w.boxHomes), ["web"]);
  daemonGone(w, "web");
  const v = world(undefined, undefined, true, { root: w.root });
  await v.builtIn.settleSwaps();
  assertOneBox(v, "web", "running", "the old box");
  assert.deepEqual(readdirSync(w.boxHomes), []);
  assert.deepEqual(treeOf(old), before);
});

test("B30: an old container that can't be brought back leaves the box missing with home and project, and the next start tries again and makes none; one that is gone has the box made anew", async () => {
  for (const gone of [false, true]) {
    const w = world();
    const web = w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    const podman = w.command.podman.bind(w.command);
    let renamed = 0;
    writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE);
    w.command.podman = async (argv, limits) => {
      if (argv[0] === "rename" && ++renamed === 2) {
        if (gone) writeFileSync(join(w.run, "podman-containers"), "");
        return { ok: true, code: 125, stdout: "", stderr: "" };
      }
      return podman(argv, limits);
    };
    const job = await w.act({ action: "renew", name: "web" });
    assert.deepEqual([job.state, job.reason], ["failed", PREVIEW_PORT_TAKEN]);
    assert.equal(readFileSync(join(w.dataDir, "boxes", "web", CREATING_FILE), "utf8"), CREATE_MISSING);
    assert.ok(existsSync(join(w.boxHome("web"), ".gitconfig")) && existsSync(join(web, "README.md")));
    assert.ok(w.logs.some((line) => line.startsWith("box web: its Set Up Again or Delete Box could not be ended yet")));
    rmSync(join(w.run, "podman-run-refuses"));
    w.podmanRuns();
    assert.deepEqual(await w.actions.ensure("web", "prj_web", async () => w.projects), { ok: true });
    await w.actions.settled();
    assertOneBox(w, "web", "running", `gone: ${gone}`);
    assert.equal(steps(w).includes("run"), gone);
  }
});

test("B30: an old container Podman does not remove once the new one runs is a log line, and goes with the next Set Up Again or Delete Box, which takes one put aside too", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const both = [
    [asideName("web"), "exited"],
    [containerName("web"), "running"],
  ];
  const renewed = async () => {
    writeFileSync(join(w.run, "podman-fail"), "rm\n");
    assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
    rmSync(join(w.run, "podman-fail"));
    assert.deepEqual(containersOf(w), both);
    assert.ok(!existsSync(join(w.dataDir, "boxes", "web", CREATING_FILE)));
    assert.ok(w.logs.includes("box web: the old container stays for now, as it could not be removed"));
  };
  await renewed();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assertOneBox(w, "web", "running", "the next Set Up Again");
  // Stopped by its user meanwhile, the new box is not taken for one that failed.
  await renewed();
  await w.act({ action: "stop", name: "web" });
  const v = world(undefined, undefined, false, { root: w.root });
  await v.builtIn.settleSwaps();
  assertOneBox(v, "web", "exited", "the next start of the plugin");
  await w.act({ action: "start", name: "web" });
  await renewed();
  assert.equal((await w.act({ action: "rm", name: "web" })).state, "done");
  assert.deepEqual(containersOf(w), []);
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web", SWAP_FILE)));
});

test("B30 box mode: a swap whose note can't be written or removed once the new container runs is never undone later, so what the box wrote since stays", async () => {
  for (const [how, old] of [
    ["write", true],
    ["remove", true],
    ["remove", false],
  ] as const) {
    const w = world(undefined, undefined, true);
    oldBox(w, "web", w.project("web"));
    if (!old) writeFileSync(join(w.run, "podman-containers"), "");
    const { write, remove } = w.data;
    const failing = () => Promise.reject(Object.assign(new Error("planted"), { code: "EIO" }));
    if (how === "write")
      w.data.write = (path, content, mode) =>
        path.endsWith(SWAP_FILE) && content.includes('"done":true')
          ? failing()
          : write.call(w.data, path, content, mode);
    else
      w.data.remove = (...paths) =>
        paths.some((path) => path.endsWith(SWAP_FILE)) ? failing() : remove.apply(w.data, paths);
    const job = await w.act({ action: "renew", name: "web" });
    assert.equal(job.state, "done", `${how}: ${w.logs.join("\n")}`);
    assert.ok(!existsSync(join(w.dataDir, "boxes", "web", CREATING_FILE)), how);
    Object.assign(w.data, { write, remove });
    writeFileSync(join(w.boxHome("web"), "new-chat"), "days of work\n");
    await w.act({ action: "stop", name: "web" });
    const v = world(undefined, undefined, true, { root: w.root });
    await v.builtIn.settleSwaps();
    assert.equal(readFileSync(join(w.boxHome("web"), "new-chat"), "utf8"), "days of work\n", how);
    assertOneBox(v, "web", "exited", how);
  }
});

test("B30 box mode: a swap whose note can neither be written nor removed once the new container runs fails and keeps every start out until it is ended", async () => {
  const w = world(undefined, undefined, true);
  oldBox(w, "web", w.project("web"));
  const { write, remove } = w.data;
  const failing = () => Promise.reject(Object.assign(new Error("planted"), { code: "EIO" }));
  w.data.write = (path, content, mode) =>
    path.endsWith(SWAP_FILE) && content.includes('"done":true') ? failing() : write.call(w.data, path, content, mode);
  w.data.remove = (...paths) =>
    paths.some((path) => path.endsWith(SWAP_FILE)) ? failing() : remove.apply(w.data, paths);
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "failed");
  assert.equal(readFileSync(join(w.dataDir, "boxes", "web", CREATING_FILE), "utf8"), CREATE_MISSING);
  Object.assign(w.data, { write, remove });
  assert.deepEqual(await w.actions.ensure("web", "prj_web", async () => w.projects), { ok: true });
  await w.actions.settled();
  assertOneBox(w, "web", "running", "ended by the next start");
});

test("B30: a swap whose note had to be removed, as it can't be written, leaves a box to start when the daemon ends or the plugin stops after that", async (t) => {
  for (const ends of ["daemon", "stop"] as const) {
    const w = world();
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    if (ends === "stop") await w.act({ action: "stop", name: "web" });
    const write = w.data.write.bind(w.data);
    w.data.write = (path, content, mode) =>
      path.endsWith(SWAP_FILE) && content.includes('"done":true')
        ? Promise.reject(Object.assign(new Error("planted"), { code: "ENOSPC" }))
        : write(path, content, mode);
    const podman = w.command.podman.bind(w.command);
    let reached = false;
    w.command.podman = async (argv, limits) => {
      if (argv[0] !== "exec") return podman(argv, limits);
      reached = true;
      if (ends === "daemon") return new Promise(() => undefined);
      w.command.stop();
      return podman(argv, limits);
    };
    t.after(() => w.command.stop());
    assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
    await until(() => reached, "a step after the run");
    if (ends === "stop") await w.actions.settled();
    daemonGone(w, "web");
    const v = world(undefined, undefined, false, { root: w.root });
    await v.builtIn.settleSwaps();
    // Without the note no one knows that the box was stopped: it runs.
    assertOneBox(v, "web", "running", ends);
  }
});

test("B30 box mode: a copied home whose note can't be written goes with the swap, so a full disk has its space back", async () => {
  const w = world(undefined, undefined, true);
  oldBox(w, "web", w.project("web"));
  const write = w.data.write.bind(w.data);
  w.data.write = (path, content, mode) =>
    path.endsWith(SWAP_FILE) && content.includes('"inode"')
      ? Promise.reject(Object.assign(new Error("planted"), { code: "ENOSPC" }))
      : write(path, content, mode);
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "failed");
  assertOneBox(w, "web", "running", "the old box");
  assert.deepEqual(readdirSync(w.boxHomes), []);
});

test("B30 box mode: a home that came to the box's place meanwhile is not the swap's own: a Set Up Again that fails at it leaves it as it is", async () => {
  const w = world(undefined, undefined, true);
  oldBox(w, "web", w.project("web"));
  const podman = w.command.podman.bind(w.command);
  w.command.podman = async (argv, limits) => {
    const result = await podman(argv, limits);
    if (argv[0] === "build") {
      mkdirSync(w.boxHome("web"));
      writeFileSync(join(w.boxHome("web"), "restored"), "a backup\n");
    }
    return result;
  };
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "failed");
  assert.equal(readFileSync(join(w.boxHome("web"), "restored"), "utf8"), "a backup\n");
  assert.deepEqual(readdirSync(w.boxHomes), ["web"]);
  assertOneBox(w, "web", "running", "the old box");
});

test("B30 box mode: the old box is back before the copied home is removed, however long that takes", async () => {
  const manual = manualClock();
  const w = world(undefined, undefined, true, { clock: manual.clock });
  oldBox(w, "web", w.project("web"));
  writeFileSync(join(w.run, "podman-run-refuses"), PORT_IN_USE);
  const removeTree = w.data.removeTree.bind(w.data);
  w.data.removeTree = (path, inTime) => {
    if (existsSync(join(path, ".claude"))) manual.advance(90_000);
    return removeTree(path, inTime);
  };
  assert.equal((await w.act({ action: "renew", name: "web" })).reason, PREVIEW_PORT_TAKEN);
  assertOneBox(w, "web", "running", "the old box");
  assert.deepEqual(readdirSync(w.boxHomes), []);
});

test("B30: a stopped box is stopped again when a step after its run uses the job's time up, and when the daemon ends in that step", async (t) => {
  for (const ends of ["job", "daemon"] as const) {
    const manual = manualClock();
    const w = world(undefined, undefined, false, { clock: manual.clock });
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    await w.act({ action: "stop", name: "web" });
    const podman = w.command.podman.bind(w.command);
    let reached = false;
    w.command.podman = async (argv, limits) => {
      if (argv[0] !== "exec") return podman(argv, limits);
      reached = true;
      if (ends === "daemon") return new Promise(() => undefined);
      manual.advance(BUILT_IN_RENEW_TIMEOUT_MS);
      return { ok: false, kind: "timeout", reason: logLine`planted` };
    };
    t.after(() => w.command.stop());
    if (ends === "job") {
      assert.equal((await w.act({ action: "renew", name: "web" })).reason, "timed out");
      assertOneBox(w, "web", "exited", ends);
      continue;
    }
    assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
    await until(() => reached, "the Git identity's step");
    daemonGone(w, "web");
    const v = world(undefined, undefined, false, { root: w.root });
    await v.builtIn.settleSwaps();
    assertOneBox(v, "web", "exited", ends);
  }
});

test("B30: a new container that runs stays the box, also when its run was cut off and the old one can't be removed", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const podman = w.command.podman.bind(w.command);
  w.command.podman = async (argv, limits) => {
    const result = await podman(argv, limits);
    return argv[0] === "run" ? { ok: false, kind: "timeout", reason: logLine`planted` } : result;
  };
  writeFileSync(join(w.run, "podman-fail"), "rm\n");
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "failed");
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web", CREATING_FILE)), "not missing");
  rmSync(join(w.run, "podman-fail"));
  const v = world(undefined, undefined, false, { root: w.root });
  await v.builtIn.settleSwaps();
  assertOneBox(v, "web", "running", "the old one goes at the next start of the plugin");
});

test("B30: Set Up Again of a paused box lets it go on first, as a paused one can't be stopped, and the new one runs", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const file = join(w.run, "podman-containers");
  writeFileSync(file, readFileSync(file, "utf8").replace('"running"', '"paused"'));
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(steps(w).slice(0, 5), ["build", "ps", "unpause", "top", "stop"]);
  assertOneBox(w, "web", "running", "set up again");
});

test("B30: a box's folders count without a gap while its swap ends or begins between two looks at its state folder", async () => {
  const w = world();
  const a = nestedProject(w, "a", "a");
  const b = nestedProject(w, "b", "b");
  const config = join(w.paseoHome, "config.json");
  writeFileSync(config, JSON.stringify({ worktrees: { root: join(b, "trees") } }));
  await w.act({ action: "new", name: "a", project: "prj_a" });
  const record = JSON.parse(readFileSync(w.record("a"), "utf8")) as { worktrees: string };
  const now = join(w.root, "trees", worktreesHash(a));
  const note = join(w.dataDir, "boxes", "a", SWAP_FILE);
  const swap = { there: true, running: true, worktrees: record.worktrees, home: null, done: false, deletes: false };
  // The record's read, held between the looks at the note.
  const boxes = w.builtIn as unknown as {
    record(name: string): Promise<unknown>;
    othersFolders(name: string): Promise<string[]>;
  };
  const read = boxes.record.bind(w.builtIn);
  for (const ends of [true, false]) {
    const middle = () => {
      writeFileSync(w.record("a"), JSON.stringify({ ...record, worktrees: now }));
      writeFileSync(note, JSON.stringify(swap));
    };
    const before = () => {
      writeFileSync(w.record("a"), JSON.stringify(record));
      rmSync(note, { force: true });
    };
    if (ends) middle();
    else before();
    boxes.record = async (name) => {
      if (name !== "a") return read(name);
      if (!ends) middle();
      const found = await read(name);
      if (ends) before();
      return found;
    };
    assert.ok((await boxes.othersFolders("b")).includes(record.worktrees), ends ? "ends" : "begins");
  }
});

test("B30: Set Up Again of a box without its record, or whose project folder is gone or behind a link now, fails as no project folder with nothing run", async () => {
  const w = world();
  const web = w.project("web");
  const none = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([none.state, none.reason], ["failed", "no project folder"]);
  assert.deepEqual(w.podmanRuns(), []);

  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  const elsewhere = join(w.root, "elsewhere");
  mkdirSync(elsewhere);
  rmSync(web, { recursive: true });
  symlinkSync(elsewhere, web);
  const linked = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([linked.state, linked.reason], ["failed", "no project folder"]);
  rmSync(web);
  const gone = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([gone.state, gone.reason], ["failed", "no project folder"]);
  assert.deepEqual(w.podmanRuns(), []);
});

test("B46: a snapshot gets the folders the box would get now: the worktrees folder only where it may still be mounted, and none of them where the project folder or the home is gone or behind a link", async () => {
  const w = world();
  const web = w.project("web");
  assert.equal(await w.builtIn.snapshotFolders("web"), null, "without a record");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const { worktrees } = JSON.parse(readFileSync(w.record("web"), "utf8")) as { worktrees: string };
  const home = w.boxHome("web");
  assert.deepEqual(await w.builtIn.snapshotFolders("web"), { project: web, worktrees, home });
  w.podmanRuns();

  /** What the folders are while `folder` is `there` instead of itself: nothing, or a link to what it was. */
  const instead = async (folder: string, there: "gone" | "link") => {
    const aside = `${folder}.aside`;
    renameSync(folder, aside);
    if (there === "link") symlinkSync(aside, folder);
    const folders = await w.builtIn.snapshotFolders("web");
    if (there === "link") rmSync(folder);
    renameSync(aside, folder);
    return folders;
  };
  for (const there of ["gone", "link"] as const) {
    assert.deepEqual(await instead(worktrees, there), { project: web, worktrees: null, home }, there);
    for (const folder of [web, home])
      assert.equal(typeof (await instead(folder, there)), "string", `${folder} ${there}`);
  }
  // A folder of Paseo's config that is another one now is not the box's.
  writeFileSync(join(w.paseoHome, "config.json"), JSON.stringify({ worktrees: { root: join(w.root, "trees") } }));
  assert.deepEqual(await w.builtIn.snapshotFolders("web"), { project: web, worktrees: null, home });
  assert.deepEqual(w.podmanRuns(), []);
});

test("B30: a build under way is joined, never a second one started, and Set Up Again goes on once it is done", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  writeFileSync(join(w.run, "podman-build"), "gate\n");
  // Set Up Again asks for the image only after its own steps before it; the build may end only once it has asked.
  let asked = false;
  const fresh = w.image.fresh.bind(w.image);
  w.image.fresh = (timeoutMs) => {
    asked = true;
    return fresh(timeoutMs);
  };
  assert.deepEqual(w.image.build(), { ok: true });
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  await until(() => existsSync(join(w.run, "podman-runs")) && w.podmanRuns().length === 1, "the build started");
  await until(() => asked, "Set Up Again asked for the image");
  assert.deepEqual(w.image.build(), { ok: false, reason: "busy" });
  writeFileSync(join(w.run, "podman-build-go"), "");
  await w.actions.settled();
  const job = w.actions.list().find((j) => j.name === "web");
  assert.deepEqual([job?.state, job?.reason], ["done", null]);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    ["ps", "top", "stop", "rename", "run", "rm", "exec"],
  );
});

test("B30: a build that outlasts Set Up Again's limit ends it as timed out, and no step starts after it", async () => {
  const time = manualClock();
  const w = world(undefined, LIMIT_MS, false, { clock: time.clock });
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  writeFileSync(join(w.run, "podman-build"), "hang\n");
  assert.deepEqual(await pastLimit(w, time, "build", { action: "renew", name: "web" }), {
    ended: ["failed", "timed out"],
    podman: ["build"],
  });
});

test("B150: Create Box keeps a creation's limit; a build it runs first has its own, and the creation's steps get what was left when it began", async () => {
  assert.equal(BUILT_IN_NEW_TIMEOUT_MS, IMAGE_BUILD_TIMEOUT_MS + BOX_ACTION_TIMEOUT_MS.new);
  const plain = world();
  const limits: number[] = [];
  const create = plain.builtIn.create.bind(plain.builtIn);
  plain.builtIn.create = (name, projectId, projects, timeoutMs) => {
    limits.push(timeoutMs);
    return create(name, projectId, projects, timeoutMs);
  };
  plain.project("web");
  assert.equal((await plain.act({ action: "new", name: "web", project: "prj_web" })).state, "done");
  assert.deepEqual(limits, [BOX_ACTION_TIMEOUT_MS.new]);

  // A build longer than the creation's whole limit: the box is still made after it.
  const time = manualClock();
  const w = world(undefined, 1_500, false, { clock: time.clock });
  w.project("web");
  rmSync(join(w.run, "podman-images"));
  writeFileSync(join(w.run, "podman-build"), "gate\n");
  assert.deepEqual(
    w.actions.start({ action: "new", name: "web", project: "prj_web" }, async () => w.projects),
    {
      ok: true,
    },
  );
  await until(() => w.podmanRuns().some((argv) => argv[0] === "build"), "the build started");
  time.advance(60_000);
  writeFileSync(join(w.run, "podman-build-go"), "");
  await w.actions.settled();
  const job = w.actions.list().find((j) => j.name === "web");
  assert.deepEqual([job?.state, job?.reason], ["done", null]);
  assert.ok(w.podmanRuns().some((argv) => argv[0] === "run"));
});

test("B30: Set Up Again in built-in mode may take the image build's limit and then a set up's", () => {
  assert.equal(BUILT_IN_RENEW_TIMEOUT_MS, IMAGE_BUILD_TIMEOUT_MS + BOX_ACTION_TIMEOUT_MS.renew);
});

test("B30: a Git value that cannot be read, or that the box would not take, leaves the box's own as it is", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  // Git cannot read the daemon user's configuration: neither key is touched, so no exec runs.
  writeFileSync(join(w.home, "git-fail"), "");
  w.logs.length = 0;
  const unread = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([unread.state, unread.reason], ["done", null]);
  assert.deepEqual(
    w.podmanRuns().map((argv) => argv[0]),
    ["build", "ps", "top", "stop", "rename", "run", "rm"],
  );
  assert.ok(w.logs.includes("box renew: the daemon user's Git user.name could not be read, the box keeps its own"));
  assert.ok(w.logs.includes("box renew: the daemon user's Git user.email could not be read, the box keeps its own"));

  // A name with a line break is not one the box takes: only the email is set.
  rmSync(join(w.home, "git-fail"));
  writeFileSync(join(w.home, "git-user.name"), "Ada\nExample\n");
  w.logs.length = 0;
  await w.act({ action: "renew", name: "web" });
  assert.deepEqual(w.podmanRuns().at(-1), gitIdentityExec("web", "email", "ada@example.com"));
  assert.ok(
    w.logs.includes("box renew: the daemon user's Git user.name is not a value the box takes, the box keeps its own"),
  );
});

test("B29 box mode: Set Up Again under a box homes' folder that names the projects' root mounts no project folder as the home and runs nothing", async () => {
  const w = world(undefined, undefined, true);
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  w.podmanRuns();
  // The variable now names the projects' data root: the "home" of web would be the project folder.
  w.daemonEnv.AGENTBOX_BOX_HOMES = join(w.root, "code");
  const job = await w.act({ action: "renew", name: "web" });
  // The box homes' folder is now one of the data roots: box mode the plugin refuses (BM34), before any step.
  assert.deepEqual([job.state, job.reason], ["failed", "could not start"]);
  assert.deepEqual(w.podmanRuns(), []);
});

test("B33: a start without a project makes the neutral box: no project folder, its home the working folder, no rights step and no history link; Set Up Again keeps it so", async () => {
  const w = world();
  w.project("web");
  assert.deepEqual(await w.actions.ensure(NO_BOX, null, async () => w.projects), { ok: true });
  await w.actions.settled();
  assert.deepEqual(
    w.actions.list().map((j) => [j.action, j.name, j.state]),
    [["new", NO_BOX, "done"]],
  );
  const home = w.boxHome(NO_BOX);
  const runs = w.podmanRuns();
  assert.deepEqual(
    runs.map((argv) => argv[0]),
    ["image", "unshare", "run"],
  );
  assert.deepEqual(runs[1], ["unshare", "chown", "-R", "-P", "-h", "1001:1001", "--", home]);
  const run = runs[2]!;
  assert.deepEqual(volumeSources(run), [home, join(w.paseoHome, "uploads"), w.caCopy]);
  assert.ok(run.includes("--workdir=/home/node"), run.join(" "));
  assert.ok(run.includes(`--name=${containerName(NO_BOX)}`));
  assert.deepEqual(JSON.parse(readFileSync(w.record(NO_BOX), "utf8")), { port: 27500, project: null, worktrees: null });
  assert.ok(!existsSync(join(w.home, ".claude")), "no history link");
  assert.ok(!existsSync(join(w.dataDir, "boxes", NO_BOX, CREATING_FILE)), "the mark goes once the box is made");

  assert.equal((await w.act({ action: "renew", name: NO_BOX })).state, "done");
  const renewRun = w.podmanRuns().find((argv) => argv[0] === "run")!;
  assert.deepEqual(volumeSources(renewRun), [home, join(w.paseoHome, "uploads"), w.caCopy]);
  // Only the neutral box goes without a project.
  assert.deepEqual(await w.actions.ensure("web", null, async () => w.projects), { ok: false, reason: "noProject" });
});

test("B150 B33: the neutral box's creation never starts a build after a failed one, also when that fails while the creation is under way; a project's box does", async () => {
  const w = world();
  w.project("web");
  rmSync(join(w.run, "podman-images"));
  writeFileSync(join(w.run, "podman-build"), "fail\n");
  assert.deepEqual(w.image.build(), { ok: true });
  await w.image.settled();
  const builds = () => w.podmanRuns().filter((argv) => argv[0] === "build").length;
  assert.equal(builds(), 1);
  assert.deepEqual(await w.actions.ensure(NO_BOX, null, async () => []), { ok: true });
  await w.actions.settled();
  const job = w.actions.list().find((j) => j.name === NO_BOX);
  assert.deepEqual([job?.state, job?.reason], ["failed", "build failed"]);
  assert.equal(readFileSync(join(w.dataDir, "boxes", NO_BOX, CREATING_FILE), "utf8"), CREATE_IMAGE_FAILED);
  assert.equal(builds(), 0);
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).reason, "build failed");
  assert.equal(builds(), 1);
});

test("B33: the tab's Create Box never makes the neutral box without a project", async () => {
  const w = world();
  assert.deepEqual(w.actions.start({ action: "new", name: NO_BOX }), { ok: false, reason: "noProject" });
  assert.deepEqual(w.podmanRuns(), []);
});

test("B33: a creation marks the box with the daemon's pid and start time while it runs and leaves `missing` when it fails; Delete Box without data marks it missing, with data the mark goes", async () => {
  const w = world();
  w.project("web");
  const mark = join(w.dataDir, "boxes", "web", CREATING_FILE);
  writeFileSync(join(w.run, "podman-fail"), "image\n");
  const job = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(job.state, "refused");
  assert.equal(readFileSync(mark, "utf8"), CREATE_MISSING);
  rmSync(join(w.run, "podman-fail"));
  // A running creation is joined, never a second one started; its mark names the daemon while it runs.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const slow = async () => {
    await held;
    return w.projects;
  };
  assert.deepEqual(await w.actions.ensure("web", "prj_web", slow), { ok: true });
  assert.equal(readFileSync(mark, "utf8"), holderOf(process.pid));
  assert.deepEqual(await w.actions.ensure("web", "prj_web", slow), { ok: true });
  assert.deepEqual(w.actions.start({ action: "stop", name: "web" }), { ok: false, reason: "busy" });
  release();
  await w.actions.settled();
  assert.equal(w.podmanRuns().filter((argv) => argv[0] === "run").length, 1, "one creation");
  assert.ok(!existsSync(mark));
  assert.equal((await w.act({ action: "rm", name: "web" })).state, "done");
  assert.equal(readFileSync(mark, "utf8"), CREATE_MISSING);
  assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web")), "the state folder goes, the mark with it");
});

/** What a job hears of a Podman step its limit ended, whatever Podman did by then. */
const TOO_LATE = { ok: false, kind: "timeout", reason: outside("too late") } as const;
/** The note of a box's own `podman run` (B33). */
const runNote = (w: ReturnType<typeof world>, name: string) => join(w.dataDir, "boxes", name, "run");
/** Two starts in `project`, one after the other, get the one box `name`, made by the first. */
async function startsGetTheBox(w: ReturnType<typeof world>, name: string, project: string | null, why: string) {
  writeFileSync(join(w.run, "podman-ps.json"), "live");
  for (const nth of ["first", "second"]) {
    // A start has a box made only once it is marked missing.
    if (!existsSync(join(w.dataDir, "boxes", name, CREATING_FILE)))
      assert.deepEqual(
        containersOf(w).map(([container]) => container),
        [containerName(name)],
        `${why}: the ${nth} start finds a box`,
      );
    assert.deepEqual(await w.actions.ensure(name, project, async () => w.projects), { ok: true });
    await w.actions.settled();
    assert.equal(w.actions.list()[0]?.state, "done", `${why}, the ${nth} start: ${w.logs.join("\n")}`);
  }
  assertOneBox(w, name, "running", why);
  assert.ok(!existsSync(runNote(w, name)), `${why}: the run's note`);
}

for (const boxMode of [false, true])
  test(`B33${boxMode ? " box mode" : ""}: a creation cut off by the daemon's end in its podman run leaves a container the next start's creation removes, the shared box's too`, async (t) => {
    await Promise.all(
      (["web", NO_BOX] as const).map(async (name) => {
        const project = name === NO_BOX ? null : "prj_web";
        const w = world(undefined, undefined, boxMode);
        w.project("web");
        const podman = w.command.podman.bind(w.command);
        let made = false;
        w.command.podman = async (argv, limits) => {
          const result = await podman(argv, limits);
          if (argv[0] !== "run" || argv.includes("--rm")) return result;
          made = true;
          return new Promise(() => undefined);
        };
        t.after(() => w.command.stop());
        assert.deepEqual(await w.actions.ensure(name, project, async () => w.projects), { ok: true });
        await until(() => made, name);
        daemonGone(w, name);
        assert.deepEqual(containersOf(w), [[containerName(name), "running"]]);

        const v = world(undefined, undefined, boxMode, { root: w.root });
        v.project("web");
        await v.builtIn.settleSwaps();
        await startsGetTheBox(v, name, project, name);
      }),
    );
  });

/** *Create Box* of `name`, whose podman run makes the container, or not (`made`), and is cut off: the job hears only `end`. */
async function cutInRun(w: ReturnType<typeof world>, name: string, end: RunResult, made = true) {
  const podman = w.command.podman.bind(w.command);
  w.command.podman = async (argv, limits) => {
    const own = argv[0] === "run" && !argv.includes("--rm");
    const result = own && !made ? end : await podman(argv, limits);
    return own ? end : result;
  };
  const job = await w.act({ action: "new", name, project: `prj_${name}` });
  w.command.podman = podman;
  assert.equal(job.state, "failed");
}

test("B33: a creation the job's limit or the plugin's stop ends in its podman run leaves a container the next creation removes", async () => {
  const stopped = { ok: false, kind: "stopped", reason: outside("stopped") } as const;
  for (const end of [TOO_LATE, stopped]) {
    const w = world();
    w.project("web");
    await cutInRun(w, "web", end);
    assert.deepEqual(containersOf(w), [[containerName("web"), "running"]], end.kind);
    await startsGetTheBox(w, "web", "prj_web", end.kind);
    assert.ok(w.logs.some((line) => line.includes("removed the container a creation that was cut off had left")));
  }
});

test("B33: a creation cut off whose container can't be removed yet keeps it for the next one; one that made none removes no other of the box's name", async () => {
  const w = world();
  w.project("web");
  await cutInRun(w, "web", TOO_LATE);
  writeFileSync(join(w.run, "podman-fail"), "rm\n");
  const refused = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([refused.state, refused.reason], ["refused", "Podman refused to remove the box"]);
  rmSync(join(w.run, "podman-fail"));
  await startsGetTheBox(w, "web", "prj_web", "once Podman removes it");

  assert.equal((await w.act({ action: "rm", name: "web" })).state, "done");
  await cutInRun(w, "web", TOO_LATE, false);
  // Meanwhile someone else made a container of that name.
  const file = join(w.run, "podman-containers");
  const other = `${JSON.stringify({ id: "d".repeat(64), name: containerName("web"), run: "another" })}\n`;
  writeFileSync(file, other);
  const taken = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([taken.state, taken.reason], ["failed", BOX_NAME_TAKEN]);
  assert.equal(readFileSync(file, "utf8"), other, "it stays");
});

test("B33: a container Podman makes only once the next creation looked for it blocks no more than that one", async () => {
  const w = world();
  w.project("web");
  const podman = w.command.podman.bind(w.command);
  let late: { argv: Parameters<typeof podman>[0]; limits: Parameters<typeof podman>[1] } | null = null;
  let cut = true;
  w.command.podman = async (argv, limits) => {
    if (argv[0] !== "run" || argv.includes("--rm")) return podman(argv, limits);
    if (cut) {
      cut = false;
      late = { argv, limits };
      return TOO_LATE;
    }
    // Podman goes on with the first run, whose client is gone, as the second one comes.
    if (late !== null) await podman(late.argv, late.limits);
    late = null;
    return podman(argv, limits);
  };
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "failed");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.equal(late, null);
  await startsGetTheBox(w, "web", "prj_web", "after the one that met it");
});

test("B33: Set Up Again of a box whose creation was cut off in its podman run makes it one to start, and no later creation removes it", async () => {
  const w = world();
  w.project("web");
  await cutInRun(w, "web", TOO_LATE);
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assertOneBox(w, "web", "running", "set up again");
  assert.ok(!existsSync(runNote(w, "web")));
});

for (const boxMode of [false, true])
  test(`B33${boxMode ? " box mode" : ""}: Delete Box with data whose removal of the home fails leaves the box to the next start, which makes it anew with an empty home, and what is left goes with the plugin's next start or the next deletion`, async () => {
    const w = world(undefined, undefined, boxMode);
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    writeFileSync(join(w.boxHome("web"), "chat"), "text");
    const removeTree = w.data.removeTree.bind(w.data);
    if (boxMode)
      w.data.removeTree = async (path, inTime, ...rest) => {
        if (path === removedHome(w, "web") && existsSync(path)) throw Object.assign(new Error("no"), { code: "EIO" });
        return removeTree(path, inTime, ...rest);
      };
    else writeFileSync(join(w.run, "podman-fail"), "unshare\n");
    assert.notEqual((await w.act({ action: "rm", name: "web", data: true })).state, "done");
    assert.deepEqual(containersOf(w), []);
    w.data.removeTree = removeTree;
    rmSync(join(w.run, "podman-fail"), { force: true });
    await startsGetTheBox(w, "web", "prj_web", "after the deletion that failed");
    assert.deepEqual(readdirSync(w.boxHome("web")), [".gitconfig"], "a new home, with the Git identity");
    assert.equal(readFileSync(join(removedHome(w, "web"), "chat"), "utf8"), "text");
    const v = world(undefined, undefined, boxMode, { root: w.root });
    await v.builtIn.settleSwaps();
    assert.ok(!existsSync(removedHome(w, "web")), "the plugin's next start");
    assert.deepEqual(readdirSync(w.boxHome("web")), [".gitconfig"]);
    // The box is in the list again, so the deletion can be asked for again.
    mkdirSync(join(removedHome(w, "web"), "more"), { recursive: true });
    assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
    for (const home of [w.boxHome("web"), removedHome(w, "web")]) assert.ok(!existsSync(home), home);
  });

test("B33 box mode: Delete Box waits for the rest of an earlier one's homes only once its container is gone, and without data not at all", async (t) => {
  for (const data of [false, true]) {
    const w = world(undefined, undefined, true);
    w.project("web");
    await w.act({ action: "new", name: "web", project: "prj_web" });
    mkdirSync(removedHome(w, "web"));
    const removeTree = w.data.removeTree.bind(w.data);
    let goesOn: (() => void) | null = null;
    w.data.removeTree = async (path, inTime, ...rest) => {
      if (path === removedHome(w, "web") && goesOn === null) await new Promise<void>((resolve) => (goesOn = resolve));
      return removeTree(path, inTime, ...rest);
    };
    t.after(() => goesOn?.());
    const settled = w.builtIn.settleSwaps();
    await until(() => goesOn !== null, "the plugin's start removes the rest");
    assert.deepEqual(w.actions.start({ action: "rm", name: "web", ...(data ? { data } : {}) }), { ok: true });
    await until(() => containersOf(w).length === 0, `data ${data}: the container`);
    if (!data) await w.actions.settled();
    goesOn!();
    await settled;
    await w.actions.settled();
    assert.equal(w.actions.list().at(-1)?.state, "done", `data ${data}`);
    assert.equal(existsSync(w.boxHome("web")), !data);
  }
});

test("B33: a removal of the home that outlives the plugin never reaches the home of the box made after it", async (t) => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const podman = w.command.podman.bind(w.command);
  let goesOn: (() => Promise<unknown>) | null = null;
  w.command.podman = (argv, limits) => {
    if (argv[0] !== "unshare" || argv[1] !== "rm") return podman(argv, limits);
    goesOn = () => podman(argv, limits);
    return new Promise(() => undefined);
  };
  t.after(() => w.command.stop());
  w.actions.start({ action: "rm", name: "web", data: true });
  await until(() => goesOn !== null, "the removal of the home");
  rmSync(join(w.dataDir, "boxes", "web", JOB_FILE));

  const v = world(undefined, undefined, false, { root: w.root });
  v.project("web");
  await startsGetTheBox(v, "web", "prj_web", "while the home is still being removed");
  writeFileSync(join(v.boxHome("web"), "chat"), "new");
  await goesOn!();
  assert.equal(readFileSync(join(v.boxHome("web"), "chat"), "utf8"), "new");
});

/** *Delete Box* of `web`, whose podman rm removes the container, or not (`gone`), and is cut off: the job hears only `end`. */
async function cutInRm(w: ReturnType<typeof world>, end: RunResult, gone: boolean, data: boolean) {
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.boxHome("web"), "chat"), "text");
  const podman = w.command.podman.bind(w.command);
  // Podman answers nothing more in this job, as when it hangs, or the plugin stops.
  let cut = false;
  w.command.podman = async (argv, limits) => {
    if (argv[0] === "rm" && !cut) {
      cut = true;
      if (gone) await podman(argv, limits);
    }
    return cut ? end : podman(argv, limits);
  };
  assert.equal((await w.act({ action: "rm", name: "web", ...(data ? { data } : {}) })).state, "failed");
  w.command.podman = podman;
}

test("B33: Delete Box cut off in its podman rm leaves the box to the next start, whether Podman removed the container by then or not, with its data as it was", async () => {
  const stopped = { ok: false, kind: "stopped", reason: outside("stopped") } as const;
  const ways = [TOO_LATE, stopped].flatMap((end) =>
    [true, false].flatMap((gone) => [true, false].map((data) => ({ end, gone, data }))),
  );
  await Promise.all(
    ways.map(async ({ end, gone, data }) => {
      const why = `${end.kind}, gone ${gone}, data ${data}`;
      const w = world();
      await cutInRm(w, end, gone, data);
      const before = readFileSync(join(w.run, "podman-containers"), "utf8");
      await startsGetTheBox(w, "web", "prj_web", why);
      // Podman may still be at the old one.
      assert.notEqual(readFileSync(join(w.run, "podman-containers"), "utf8"), before, `${why}: a new container`);
      assert.equal(readFileSync(join(w.boxHome("web"), "chat"), "utf8"), "text", why);
    }),
  );
});

for (const boxMode of [false, true])
  test(`B33${boxMode ? " box mode" : ""}: Delete Box cut off by the daemon's end in its podman rm leaves a usable box, by the plugin's next start or the next start in the box`, async (t) => {
    const ways = [true, false].flatMap((gone) => (["plugin", "start"] as const).map((next) => ({ gone, next })));
    await Promise.all(
      ways.map(async ({ gone, next }) => {
        const why = `gone ${gone}, ${next}`;
        const w = world(undefined, undefined, boxMode);
        w.project("web");
        await w.act({ action: "new", name: "web", project: "prj_web" });
        const podman = w.command.podman.bind(w.command);
        let cut = false;
        w.command.podman = async (argv, limits) => {
          if (argv[0] !== "rm") return podman(argv, limits);
          if (gone) await podman(argv, limits);
          cut = true;
          return new Promise(() => undefined);
        };
        t.after(() => w.command.stop());
        w.actions.start({ action: "rm", name: "web", data: true });
        await until(() => cut, why);
        rmSync(join(w.dataDir, "boxes", "web", JOB_FILE));

        const v = world(undefined, undefined, boxMode, { root: w.root });
        v.project("web");
        if (next === "plugin") {
          await v.builtIn.settleSwaps();
          assertDeleted(v, why);
        }
        await startsGetTheBox(v, "web", "prj_web", why);
      }),
    );
  });

/** The box `web` has no container, and is marked so that the next start makes it one. */
function assertDeleted(w: ReturnType<typeof world>, why: string) {
  assert.deepEqual(containersOf(w), [], why);
  assert.ok(existsSync(join(w.dataDir, "boxes", "web", CREATING_FILE)), `${why}: marked missing`);
  assert.ok(!existsSync(join(w.dataDir, "boxes", "web", SWAP_FILE)), `${why}: its note`);
}

test("B33: a podman rm that goes on without the plugin takes no box away once a start may use it: the plugin's next start ends the deletion itself, unless Podman refuses", async () => {
  const w = world();
  await cutInRm(w, TOO_LATE, false, true);
  writeFileSync(join(w.run, "podman-fail"), "rm\n");
  const v = world(undefined, undefined, false, { root: w.root });
  v.project("web");
  await v.builtIn.settleSwaps();
  assertOneBox(v, "web", "running", "refused");
  rmSync(join(w.run, "podman-fail"));

  const x = world();
  await cutInRm(x, TOO_LATE, false, true);
  const y = world(undefined, undefined, false, { root: x.root });
  y.project("web");
  await y.builtIn.settleSwaps();
  assertDeleted(y, "ended by the plugin's next start");
  assert.equal(readFileSync(join(x.boxHome("web"), "chat"), "utf8"), "text", "the deletion had not come to its data");
});

test("B33: a deletion's note that could not be removed never costs the box made after it: without the mark nothing is removed", async () => {
  const w = world();
  await cutInRm(w, TOO_LATE, true, false);
  const note = readFileSync(join(w.dataDir, "boxes", "web", SWAP_FILE), "utf8");
  await startsGetTheBox(w, "web", "prj_web", "made anew");
  writeFileSync(join(w.dataDir, "boxes", "web", SWAP_FILE), note);
  const v = world(undefined, undefined, false, { root: w.root });
  v.project("web");
  await v.builtIn.settleSwaps();
  assertOneBox(v, "web", "running", "after the plugin's next start");
});

test("B33: Delete Box that Podman refuses leaves the box to start, as it was", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-fail"), "rm\n");
  const job = await w.act({ action: "rm", name: "web", data: true });
  assert.deepEqual([job.state, job.reason], ["refused", "Podman refused to remove the box"]);
  assertOneBox(w, "web", "running", "refused");
});

/** Podman has the box `name`'s container now, as the plugin made it, or (`foreign`) one without the box's label. */
function containerThere(run: string, name: string, foreign = false): void {
  const id = "c".repeat(64);
  writeFileSync(join(run, "podman-containers"), `${JSON.stringify({ id, name: containerName(name), run: "first" })}\n`);
  const labels = foreign ? {} : { [BOX_LABEL]: name };
  const entry = { Names: [containerName(name)], State: "running", Image: BOX_IMAGE, Labels: labels };
  writeFileSync(join(run, "podman-ps.json"), JSON.stringify([entry]));
}

for (const boxMode of [false, true]) {
  const mode = boxMode ? " box mode" : "";
  test(`B33${mode}: a second Create Box changes nothing of the box that is there, whichever project asks, nor when Podman's list can't be read; a foreign container of its name is not the box`, async () => {
    const w = world(undefined, undefined, boxMode);
    w.project("web");
    const mark = join(w.dataDir, "boxes", "web", CREATING_FILE);
    const create = { action: "new", name: "web", project: "prj_web" };
    assert.equal((await w.act(create)).state, "done");
    containerThere(w.run, "web");
    const record = readFileSync(w.record("web"), "utf8");
    w.podmanRuns();

    const again = await w.act(create);
    assert.deepEqual([again.state, again.reason], ["failed", BOX_NAME_TAKEN]);
    assert.equal(existsSync(mark), false, "the box is not marked missing");
    assert.deepEqual(
      w.podmanRuns().map((argv) => argv[0]),
      ["ps"],
    );

    const other = join(w.root, "code", "other", "web");
    mkdirSync(other, { recursive: true });
    w.projects.push({ id: "prj_other_web", rootPath: other });
    const others = await w.act({ ...create, project: "prj_other_web" });
    assert.deepEqual([others.state, others.reason], ["failed", OTHER_PROJECTS_DATA]);
    assert.equal(existsSync(mark), false, "another project's Create Box marks nothing");

    writeFileSync(join(w.run, "podman-ps"), "fail\n");
    assert.equal((await w.act(create)).state, "failed");
    assert.equal(existsSync(mark), false, "not known whether the box is there: nothing marked");
    rmSync(join(w.run, "podman-ps"));
    const podman = w.command.podman.bind(w.command);
    w.command.podman = async () => ({ ok: false, kind: "stopped", reason: logLine`planted` });
    assert.equal((await w.act(create)).reason, STOPPED_WITH_PLUGIN, "the reason of a list that fails stays");
    w.command.podman = podman;
    assert.equal(existsSync(mark), false);
    assert.equal(readFileSync(w.record("web"), "utf8"), record);

    containerThere(w.run, "web", true);
    const foreign = await w.act(create);
    assert.deepEqual([foreign.state, foreign.reason], ["failed", BOX_NAME_TAKEN]);
    assert.equal(readFileSync(mark, "utf8"), CREATE_MISSING, "a foreign container is not the box");
  });
}

test("B33: a start that found the box missing just before another start's creation ended goes into that box and makes none, the shared box too; one of another project is refused", async () => {
  const w = world();
  w.project("web");
  for (const [name, project] of [
    ["web", "prj_web"],
    [NO_BOX, null],
  ] as const) {
    const mark = join(w.dataDir, "boxes", name, CREATING_FILE);
    assert.deepEqual(await w.actions.ensure(name, project, async () => w.projects), { ok: true });
    await w.actions.settled();
    containerThere(w.run, name);
    w.podmanRuns();
    assert.deepEqual(await w.actions.ensure(name, project, async () => w.projects), { ok: true });
    await w.actions.settled();
    assert.equal(existsSync(mark), false, name);
    assert.equal(w.actions.list().find((job) => job.name === name)?.state, "done", name);
    assert.ok(!w.podmanRuns().some((argv) => argv[0] === "run"), name);
  }
  containerThere(w.run, "web");
  const other = join(w.root, "other", "web");
  mkdirSync(other, { recursive: true });
  w.projects.push({ id: "prj_other_web", rootPath: other });
  const refused = await w.actions.ensure("web", "prj_other_web", async () => w.projects);
  assert.equal(refused.ok, false);
  await w.actions.settled();
  assert.equal(existsSync(join(w.dataDir, "boxes", "web", CREATING_FILE)), false);
});

test("B30: a Set Up Again that fails without an old container leaves the box marked missing, the shared box too; one cut off once its new container runs does not", async () => {
  const manual = manualClock();
  const w = world(undefined, undefined, false, { clock: manual.clock });
  w.project("web");
  const podman = w.command.podman.bind(w.command);
  for (const [name, project] of [
    ["web", "prj_web"],
    [NO_BOX, null],
  ] as const) {
    const mark = join(w.dataDir, "boxes", name, CREATING_FILE);
    await w.actions.ensure(name, project, async () => w.projects);
    await w.actions.settled();
    /** Set Up Again of the box without a container, its run ending as `kind`, after `before`; whether it is missing. */
    const renewed = async (kind: "cannotStart" | "timeout", before?: () => void) => {
      writeFileSync(join(w.run, "podman-containers"), "");
      w.command.podman = async (argv, limits) => {
        // The box's own run, not a throwaway container.
        if (argv[0] !== "run" || argv.includes("--rm")) return podman(argv, limits);
        before?.();
        // Cut off by the job's own limit.
        if (kind === "timeout") manual.advance(BUILT_IN_RENEW_TIMEOUT_MS);
        return { ok: false, kind, reason: logLine`planted` };
      };
      const job = await w.act({ action: "renew", name });
      w.command.podman = podman;
      assert.equal(job.state, "failed");
      return existsSync(mark) && readFileSync(mark, "utf8") === CREATE_MISSING;
    };
    assert.equal(await renewed("cannotStart"), true, `${name}: Podman did not start`);
    assert.equal(await renewed("timeout"), true, `${name}: cut off before the new container`);
    assert.equal(await renewed("timeout", () => containerThere(w.run, name)), false, `${name}: cut off after it`);
  }
});

test("B33: while another job runs on the box, a start's creation is refused as busy", async () => {
  const w = world();
  w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  writeFileSync(join(w.run, "podman-build"), "gate");
  assert.deepEqual(w.actions.start({ action: "renew", name: "web" }), { ok: true });
  assert.deepEqual(await w.actions.ensure("web", "prj_web", async () => w.projects), { ok: false, reason: "busy" });
  writeFileSync(join(w.run, "podman-build-go"), "");
  await w.actions.settled();
});

test("B33: a start never joins a creation of its box name for another project folder; the tab never makes `none` for a project", async () => {
  const w = world();
  w.project("web");
  const other = join(w.root, "other", "web");
  mkdirSync(other, { recursive: true });
  w.projects.push({ id: "prj_other_web", rootPath: other });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const slow = async () => {
    await held;
    return w.projects;
  };
  assert.deepEqual(await w.actions.ensure("web", "prj_web", slow), { ok: true });
  assert.deepEqual(await w.actions.ensure("web", "prj_other_web", slow), { ok: false, reason: "otherProject" });
  assert.deepEqual(await w.actions.ensure("web", null, slow), { ok: false, reason: "otherProject" });
  release();
  await w.actions.settled();
  w.project("none");
  assert.deepEqual(w.actions.start({ action: "new", name: NO_BOX, project: "prj_none" }), {
    ok: false,
    reason: "invalid",
  });
});

test("B33: Set Up Again of a box deleted without its data clears its missing mark; a creation that fails once its box runs leaves no mark", async () => {
  const w = world();
  w.project("web");
  const mark = join(w.dataDir, "boxes", "web", CREATING_FILE);
  await w.act({ action: "new", name: "web", project: "prj_web" });
  await w.act({ action: "rm", name: "web" });
  assert.equal(readFileSync(mark, "utf8"), CREATE_MISSING);
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.ok(!existsSync(mark), "the box runs again");

  const v = world();
  v.project("web");
  // The rights step after `run` fails: the box runs, so no start must create it again.
  writeFileSync(join(v.run, "podman-fail"), "exec\n");
  assert.equal((await v.act({ action: "new", name: "web", project: "prj_web" })).state, "refused");
  assert.ok(v.podmanRuns().some((argv) => argv[0] === "run"));
  assert.ok(!existsSync(join(v.dataDir, "boxes", "web", CREATING_FILE)));
});

test("B30: Set Up Again of a box whose creation failed at the rights step runs that step in the box and adds the history link; a box with both keeps them as they are", async () => {
  const w = world();
  const web = w.project("web");
  const rights = [
    "exec",
    "--user=1000:1000",
    containerName("web"),
    "sh",
    "-c",
    'set -e; mkdir -p -- "$1"; chmod 711 -- /home/node /home/node/.claude; chmod 755 -- /home/node/.claude/projects "$1"',
    "sh",
    `/home/node/.claude/projects/${transcriptsSlug(web)}`,
  ];
  writeFileSync(join(w.run, "podman-fail"), "exec\n");
  assert.equal((await w.act({ action: "new", name: "web", project: "prj_web" })).state, "refused");
  assert.ok(!isLink(w.historyLink(web)), "no history link after the failed rights step");
  rmSync(join(w.run, "podman-fail"));
  w.podmanRuns();

  // The rights step that fails again ends Set Up Again refused, and the next one runs it again.
  writeFileSync(join(w.run, "podman-fail"), "exec\n");
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "refused");
  assert.ok(!isLink(w.historyLink(web)));
  rmSync(join(w.run, "podman-fail"));
  w.podmanRuns();

  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  const runs = w.podmanRuns();
  const isRights = (argv: string[]) => argv[0] === "exec" && argv.at(-1) === rights.at(-1);
  assert.deepEqual(runs.filter(isRights), [rights], "the rights step ran once");
  assert.ok(runs.findIndex((argv) => argv[0] === "run") < runs.findIndex(isRights), "after the box runs");
  assert.ok(!runs.some((argv) => argv[0] === "unshare"), "no owner changes");
  const link = join(w.boxHome("web"), ".claude", "projects", transcriptsSlug(web));
  assert.equal(readlinkSync(w.historyLink(web)), link);

  // A box with both: no rights step again, the link stays.
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.ok(!w.podmanRuns().some(isRights));
  assert.equal(readlinkSync(w.historyLink(web)), link);
});

test("B30: Set Up Again adds a missing history link of a box made whole, leaves a thing at its place that is no link, and runs no rights step; each link it cannot make is a log line, as at creation", async () => {
  const w = world();
  const web = w.project("web");
  await w.act({ action: "new", name: "web", project: "prj_web" });
  const link = readlinkSync(w.historyLink(web));
  rmSync(w.historyLink(web));
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.equal(readlinkSync(w.historyLink(web)), link);
  assert.ok(!w.podmanRuns().some((argv) => argv[0] === "exec" && argv.at(-1)?.startsWith("/home/node/.claude/")));

  rmSync(w.historyLink(web));
  mkdirSync(w.historyLink(web));
  w.logs.length = 0;
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.ok(lstatSync(w.historyLink(web)).isDirectory());
  assert.ok(w.logs.includes("box renew: no history link for web, something else is at its place"), w.logs.join("\n"));

  const v = world();
  v.project(join("d".repeat(200), "web"), "prj_web");
  await v.act({ action: "new", name: "web", project: "prj_web" });
  v.logs.length = 0;
  assert.equal((await v.act({ action: "renew", name: "web" })).state, "done");
  assert.ok(v.logs.includes("box renew: no history link for web, the project path is too long"), v.logs.join("\n"));
});

/** Whether `path` is a link, also one that leads nowhere. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** What Podman was asked for beside the box's steps (test/fixtures/podman.mjs, podman-upkeep). */
const upkeep = (run: string) => notes<{ argv: string[]; after: number }>(join(run, "podman-upkeep"));
const firstContainers = (run: string) => upkeep(run).filter(({ argv }) => argv.includes("--entrypoint=/bin/true"));
const removedImages = (run: string) =>
  upkeep(run)
    .filter(({ argv }) => argv[0] === "rmi")
    .map(({ argv }) => argv[1]);

/** A world whose list shows the boxes it made, with the images they were made from, and two boxes in it. */
async function twoBoxes(more: Parameters<typeof world>[3] = {}) {
  const w = world(undefined, undefined, false, more);
  writeFileSync(join(w.run, "podman-ps.json"), "live");
  for (const name of ["web", "shop"]) {
    w.project(name);
    assert.equal((await w.act({ action: "new", name, project: `prj_${name}` })).state, "done", w.logs.join("\n"));
  }
  await w.image.settled();
  w.podmanRuns();
  const list = new BoxSource({
    command: w.command,
    currentImage: (failed) => w.image.currentId(failed),
    log: (m) => w.logs.push(m),
  });
  /** Whether each box is up to date, as the list says. */
  const current = async () =>
    Object.fromEntries((await list.read()).boxes.map(({ name, imageCurrent }) => [name, imageCurrent]));
  return { ...w, current };
}

test("B214: after a build every box not made from it is out of date, also one of the same image name", async () => {
  const w = await twoBoxes();
  assert.deepEqual(await w.current(), { web: true, shop: true });
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done", w.logs.join("\n"));
  assert.deepEqual(await w.current(), { web: true, shop: false });
});

test("B214: a box is set on the image that is there without a build; a recent one is taken, one of a day ago is built anew", async () => {
  const w = await twoBoxes();
  const builds = () => w.podmanRuns().filter(([step]) => step === "build").length;
  assert.equal((await w.builtIn.renew("web", 60_000)).kind, "done");
  assert.equal(builds(), 1);
  assert.equal((await w.builtIn.renew("shop", 60_000, "there")).kind, "done");
  assert.equal(builds(), 0);
  assert.deepEqual(await w.current(), { web: true, shop: true });
  assert.equal((await w.builtIn.renew("shop", 60_000, "recent")).kind, "done");
  assert.equal(builds(), 0);
  writeFileSync(join(w.run, "podman-image-created"), String(Math.floor(Date.now() / 1000) - 24 * 60 * 60 - 60));
  assert.equal((await w.builtIn.renew("shop", 60_000, "recent")).kind, "done");
  assert.equal(builds(), 1);
});

test("B214: an old image goes once the last box from it is gone; the present one, one in use and one that is not the plugin's stay", async () => {
  const w = await twoBoxes();
  const [first, second] = [fixtureImageId(BOX_IMAGE, 0), fixtureImageId(BOX_IMAGE, 1)];
  const foreign = [
    { Id: "d".repeat(64), Names: null, Created: 1 },
    { Id: "e".repeat(64), Names: ["localhost/other:1"], Created: 1 },
  ];
  writeFileSync(join(w.run, "podman-foreign"), JSON.stringify(foreign));
  assert.equal((await w.builtIn.renew("web", 60_000)).kind, "done");
  await w.image.settled();
  assert.deepEqual(removedImages(w.run), [], "shop still runs from it");
  assert.equal((await w.builtIn.renew("shop", 60_000, "there")).kind, "done");
  await w.image.settled();
  assert.deepEqual(removedImages(w.run), [first]);
  // Without any box the present image stays, and so does the agreement to builds (B38).
  for (const name of ["web", "shop"]) assert.equal((await w.builtIn.remove(name, false, 60_000)).kind, "done");
  await w.image.settled();
  assert.deepEqual(removedImages(w.run), [first]);
  assert.equal(await w.image.currentId(), second);
});

test("B214: the plugin's image of an earlier version goes, and one somebody also gave a name of their own stays", async () => {
  const w = await twoBoxes();
  const [old, named] = ["1".repeat(64), "2".repeat(64)];
  const foreign = [
    { Id: old, Names: ["localhost/paseo-agentbox-box:0.9.0"], Created: 1 },
    { Id: named, Names: ["localhost/paseo-agentbox-box-own:0.9.0-0123456789ab", "localhost/mine:1"], Created: 1 },
  ];
  writeFileSync(join(w.run, "podman-foreign"), JSON.stringify(foreign));
  w.image.tidy();
  await w.image.settled();
  assert.deepEqual(removedImages(w.run), [old]);
});

test("B214: nothing is removed while the present image is not there or Podman gives no list", async () => {
  const w = await twoBoxes();
  writeFileSync(join(w.run, "podman-images"), "localhost/paseo-agentbox-box:0.9.0\n");
  w.image.tidy();
  await w.image.settled();
  writeFileSync(join(w.run, "podman-images"), `${BOX_IMAGE}\n${BOX_IMAGE}\n`);
  writeFileSync(join(w.run, "podman-fail"), "images\n");
  w.image.tidy();
  await w.image.settled();
  assert.deepEqual(removedImages(w.run), []);
});

test("B214: a build ends with the first container of its image, in a box's user namespace, before any box is touched; one that fails fails the build", async () => {
  const w = await twoBoxes();
  const before = firstContainers(w.run).length;
  const done = w.podmanRuns().length;
  assert.equal(done, 0);
  const total = notes(join(w.run, "podman-runs")).length;
  assert.equal((await w.builtIn.renew("web", 60_000)).kind, "done");
  const steps = w.podmanRuns();
  const [ready, ...rest] = firstContainers(w.run).slice(before);
  assert.deepEqual(rest, []);
  assert.deepEqual(ready!.argv, [
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    "--http-proxy=false",
    "--label=paseo-agentbox.helper",
    "--userns=nomap",
    "--user=1000:1000",
    "--cap-drop=all",
    "--entrypoint=/bin/true",
    BOX_IMAGE,
  ]);
  assert.ok(BOX_OPTIONS.includes("--userns=nomap"), "a box's own namespace");
  const at = ready!.after - total;
  assert.ok(at > steps.findIndex(([step]) => step === "build"), "after the build");
  assert.ok(at <= steps.findIndex(([step]) => step === "stop"), "before the old box is stopped");

  writeFileSync(join(w.run, "podman-ready"), "fail");
  const failed = await w.builtIn.renew("web", 60_000);
  assert.equal(failed.kind === "failed" && failed.failure, "imageBuildFailed");
  assert.equal(w.image.job()?.state, "failed");
  assert.deepEqual(
    w.podmanRuns().filter(([step]) => step !== "build"),
    [],
    "no box is touched",
  );
  // The image is there but not ready: the next box from it has that made up first.
  const missed = await w.builtIn.renew("web", 60_000, "there");
  assert.equal(missed.kind === "failed" && missed.failure, "imageBuildFailed");
  rmSync(join(w.run, "podman-ready"));
  assert.equal((await w.builtIn.renew("web", 60_000, "there")).kind, "done");
});

test("B214: an action that begins while the image's first container runs waits for it, however long, and ends well", async () => {
  const w = await twoBoxes();
  writeFileSync(join(w.run, "podman-ready"), "gate");
  const before = firstContainers(w.run).length;
  w.image.build();
  await until(() => firstContainers(w.run).length > before, "the image's first container");
  w.podmanRuns();
  w.project("third");
  const waiting = [
    w.builtIn.create("third", "prj_third", async () => w.projects, 20_000),
    w.builtIn.setState("stop", "web", 20_000),
    w.builtIn.remove("shop", false, 20_000),
  ];
  // As long as one of these takes when nothing is in its way.
  await waitAsLongAgain(500);
  const early = w.podmanRuns();
  writeFileSync(join(w.run, "podman-ready-go"), "");
  assert.deepEqual(early, [], "no step while Podman answers nothing");
  assert.deepEqual(
    (await Promise.all(waiting)).map(({ kind }) => kind),
    ["done", "done", "done"],
    w.logs.join("\n"),
  );
  await w.image.settled();
});

test("B214: a list of images Podman does not give is no list of boxes, never boxes out of date", async () => {
  const w = await twoBoxes();
  writeFileSync(join(w.run, "podman-fail"), "images\n");
  writeFileSync(join(w.run, "podman-error"), "Error: no space left on device\n");
  w.logs.length = 0;
  assert.deepEqual(await w.current(), {});
  assert.deepEqual(w.logs, ["box list: the box image could not be read (exit 125: no space left on device)"]);
});

test("B214: after a failed first container the neutral box does not try it again by itself", async () => {
  const w = await twoBoxes();
  writeFileSync(join(w.run, "podman-ready"), "fail");
  assert.equal((await w.builtIn.renew("web", 60_000)).kind, "failed");
  const tried = firstContainers(w.run).length;
  const made = await w.builtIn.create(NO_BOX, null, async () => [], 60_000);
  assert.equal(made.kind === "failed" && made.failure, "imageBuildFailed");
  assert.equal(firstContainers(w.run).length, tried);
  // A project's box does, and then the neutral one is made too.
  rmSync(join(w.run, "podman-ready"));
  assert.equal((await w.builtIn.renew("web", 60_000, "there")).kind, "done");
  assert.equal((await w.builtIn.create(NO_BOX, null, async () => [], 60_000)).kind, "done");
});
