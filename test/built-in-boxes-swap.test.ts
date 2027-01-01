// The built-in boxes (test/built-in-boxes-stage.ts says how they are tested):
// Set Up Again, creations and deletions cut off at a step, and the images left behind (B30, B33, B214).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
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
import { join } from "node:path";
import { BOX_ACTION_TIMEOUT_MS, BUILT_IN_NEW_TIMEOUT_MS, BUILT_IN_RENEW_TIMEOUT_MS } from "../server/box-actions";
import { type RunResult } from "../server/box-command";
import { BoxSource } from "../server/box-source";
import { CREATE_IMAGE_FAILED, CREATE_MISSING, CREATING_FILE, JOB_FILE } from "../server/box-lock";
import { holderOf } from "../server/lock-reader.mjs";
import { BOX_IMAGE } from "../server/box-image";
import { transcriptsSlug } from "../server/built-in-boxes";
import { logLine, outside } from "../server/log-text";
import { BOX_LABEL, BOX_OPTIONS, asideName, containerName, RUN_LABEL } from "../server/podman-boxes";
import { SWAP_FILE } from "../server/box-swap";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import {
  NO_BOX,
  OTHER_PROJECTS_DATA,
  BOX_NAME_TAKEN,
  PREVIEW_PORT_TAKEN,
  PODMAN_STEP_REFUSED,
  STOPPED_WITH_PLUGIN,
} from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS } from "../shared/box-image";
import { fixtureImageId, notes } from "./box-fixtures";
import { until, waitAsLongAgain } from "./harness";
import { manualClock } from "./manual-clock";
import {
  LIMIT_MS,
  MARKER,
  PORT_IN_USE,
  assertOneBox,
  buildArgv,
  containersOf,
  daemonGone,
  gitIdentityExec,
  isLink,
  nestedProject,
  oldBox,
  pastLimit,
  removedHome,
  steps,
  volumeSources,
  world,
} from "./built-in-boxes-stage";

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
