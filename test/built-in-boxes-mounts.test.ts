// The built-in boxes (test/built-in-boxes-stage.ts says how they are tested):
// what a box mounts and never mounts: project, uploads, CA and home folders, in and outside box mode (B29, B166, B169).
import { execFileSync } from "node:child_process";
import { profileOf } from "./harness";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { BoxCommand } from "../server/box-command";
import { CREATE_MISSING, CREATING_FILE } from "../server/box-lock";
import { BOX_IMAGE, BoxImage } from "../server/box-image";
import { ATTACHMENT_FOLDER_MODE, ATTACHMENT_FOLDERS, octalMode } from "../server/attachment-folders";
import { BuiltInBoxes, transcriptsSlug, type ProjectFolder } from "../server/built-in-boxes";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { createPlugin } from "../server/plugin";
import { CA_COPY_FILE, COPY_SCRIPT, asideName, containerName } from "../server/podman-boxes";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import {
  NO_BOX,
  OTHER_PROJECTS_DATA,
  BOX_NAME_TAKEN,
  KEPT_WITHOUT_RECORD,
  PREVIEW_PORT_TAKEN,
  PODMAN_STEP_REFUSED,
  SHARED_HISTORY_NAME,
} from "../shared/box-actions";
import { OLDER_PREVIEW_PORTS } from "../shared/box-record";
import { BOX_NAME_PATTERN, PREVIEW_PORTS } from "../shared/boxes";
import { boxesRpc } from "../shared/rpc";
import { workspace } from "./fake-host";
import { boundChecked, createHarness, until } from "./harness";
import { manualClock } from "./manual-clock";
import { REAL_CLOCK, type Clock } from "../server/time";
import {
  CA_PEM,
  LIMIT_MS,
  PORT_IN_USE,
  assertOneBox,
  buildArgv,
  containersOf,
  daemonGone,
  nested,
  nestedProject,
  oldBox,
  pastLimit,
  steps,
  volumeSources,
  volumesOf,
  withoutRunLabel,
  world,
} from "./built-in-boxes-stage";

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
