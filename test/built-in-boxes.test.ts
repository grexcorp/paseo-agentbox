// The built-in boxes (test/built-in-boxes-stage.ts says how they are tested):
// making a box, its Git files and worktrees folders (B29, B188), and what a session or a program in it holds up (B32, B47, B48).
import { execFileSync, spawnSync } from "node:child_process";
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
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import fc from "fast-check";
import { CREATING_FILE, JOB_FILE, SESSIONS_FOLDER } from "../server/box-lock";
import { holderOf } from "../server/lock-reader.mjs";
import { BOX_IMAGE } from "../server/box-image";
import { ATTACHMENT_FOLDERS } from "../server/attachment-folders";
import { transcriptsSlug } from "../server/built-in-boxes";
import {
  BOX_OPTIONS,
  asideName,
  containerName,
  END_PROGRAMS_SCRIPT,
  onlyIdles,
  podmanBoxContainersArgv,
  podmanEndProgramsArgv,
  podmanPortsArgv,
  PROGRAMS_END_MS,
} from "../server/podman-boxes";
import { SWAP_FILE } from "../server/box-swap";
import { OWN_STARTER_SENTENCES } from "../server/own-starter";
import { SECCOMP_FILE, SECCOMP_MISSING, SECCOMP_PROFILE_TEXT } from "../server/box-seccomp";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import { NO_SYSTEMD_RUN, LINKED_FILES, PODMAN_STEP_REFUSED, WORKTREES_IN_PROJECT } from "../shared/box-actions";
import { IN_UNIT } from "./box-fixtures";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";
import {
  assertOneBox,
  containersOf,
  isLink,
  removedHome,
  starterIn,
  steps,
  volumesOf,
  withoutRunLabel,
  world,
} from "./built-in-boxes-stage";

/** The profile as the package holds it. */
const SECCOMP_PACKAGE_FILE = join(import.meta.dirname, "..", "server", "box-seccomp.json");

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
