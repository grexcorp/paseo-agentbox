import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import fc from "fast-check";
import { BOX_IMAGE } from "../server/box-image";
import { Boxes } from "../server/boxes";
import type { ProjectFolder } from "../server/built-in-boxes";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { asideName, containerName, podmanTakeBackArgv, snapshotsName } from "../server/podman-boxes";
import { chownRuns, OWNERS_FOLDER, ProjectOwners } from "../server/project-owner";
import {
  BOX_STILL_THERE,
  FILES_IN_CHANGE,
  FILES_OF_OTHERS,
  NO_CONTAINER,
  OTHER_PROJECTS_DATA,
  PODMAN_STEP_REFUSED,
} from "../shared/box-actions";
import { agreeToBuilds, givenTo, nodeFolder, notes, podmanFolder } from "./box-fixtures";
import { profileOf, until } from "./harness";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * Invariant B52: whose a project's files are outside box mode, and *Take Project Back*. Through the boxes' one interface,
 * with test/fixtures/podman.mjs as `podman`. It changes no owner, as the tests have one user; it notes the one each
 * folder would have (`podman-owners`), and the plugin's look at a folder's owner (`ownerOf`) reads that.
 */

const MINE = process.getuid!();
/** The box's user on a host, and another user of it. */
const BOX_UID = MINE + 100_000;
const OTHER_UID = MINE + 1;

/** A host with the projects `web` and `web/app` (one in the other) and another `web`; box mode with `boxMode`. */
function world({ boxMode = false, root = tempDir("av-take-back-") } = {}) {
  const run = join(root, "run");
  const paseoHome = join(root, "paseo");
  const home = boxMode ? paseoHome : join(root, "home");
  const code = join(root, "code");
  const boxHomes = join(root, "box-homes");
  const ca = join(root, "ca.pem");
  const folders = { prj_web: join(code, "web"), prj_app: join(code, "web", "app"), prj_other: join(code, "b", "web") };
  for (const dir of [run, home, boxHomes, join(paseoHome, "uploads"), ...Object.values(folders)])
    mkdirSync(dir, { recursive: true });
  copyFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), ca);
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${podmanFolder()}:${nodeFolder()}`,
    XDG_RUNTIME_DIR: run,
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: paseoHome,
    ...(boxMode
      ? {
          AGENTBOX_BOX_HOMES: boxHomes,
          BOX_MODE_GIT_ROOTS: `${code}\n`,
          CONTAINER_HOST: `unix://${join(root, "podman.sock")}`,
        }
      : {}),
  };
  const logs: string[] = [];
  const data = new DataFolder(join(root, "data"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  /** Folders of other users, by path. */
  const others = new Map<string, number>();
  const ownerOf = async (folder: string) => {
    if (!existsSync(folder)) throw Object.assign(new Error("gone"), { code: "ENOENT" });
    const last = givenTo(run, folder);
    return last === null ? (others.get(folder) ?? MINE) : last === "0" ? MINE : BOX_UID;
  };
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile: profileOf(daemonEnv),
    lifetime: new Lifetime(),
    caFile: async () => ({ path: ca, fetched: false }),
    ownerOf,
    log: (m) => logs.push(m),
  });
  const projects: ProjectFolder[] = Object.entries(folders).map(([id, rootPath]) => ({ id, rootPath }));
  const list = async (): Promise<readonly ProjectFolder[]> => projects;
  const jobOf = async (name: string) => (await boxes.answer(list)).jobs.find((job) => job.name === name);
  /** Runs the action to its end; its job. */
  const act = async (request: Record<string, unknown>) => {
    assert.deepEqual(boxes.act(request, list), { ok: true }, JSON.stringify(request));
    await boxes.settled();
    const job = await jobOf(String(request.name));
    assert.ok(job);
    return { state: job.state, reason: job.reason, back: job.back };
  };
  let seen = 0;
  /** What Podman was started with since the last call. */
  const runs = (): string[][] => {
    const all = notes<{ argv: string[] }>(join(run, "podman-runs"));
    const fresh = all.slice(seen).map(({ argv }) => argv);
    seen = all.length;
    return fresh;
  };
  const chowns = () => runs().filter(([step, what]) => step === "unshare" && what === "chown");
  /** Whose the files of the project are, as the app is told. */
  const files = async (id: keyof typeof folders) => {
    const { projectOwners } = await boxes.answer(list);
    assert.ok(projectOwners?.read, "read");
    return projectOwners.projects.find(({ project }) => project === folders[id])?.files ?? "yours";
  };
  const owners = join(data.dir, OWNERS_FOLDER);
  const set = (file: string, content = "") => writeFileSync(join(run, file), content);
  const unset = (file: string) => rmSync(join(run, file), { force: true });
  /** The start of an agent in the project; why it is refused, null when it goes on. */
  const start = async (id: keyof typeof folders) => {
    const folder = folders[id];
    const box = basename(folder);
    const prepared = await boxes.prepareStart("test", {
      box,
      folder,
      projectId: id,
      cwd: folder,
      workdir: folder,
      projects: list,
      forFile: false,
    });
    return prepared.ok ? null : prepared.refusal;
  };
  /** The names of the containers there are. */
  const containers = () => notes<{ name: string }>(join(run, "podman-containers")).map(({ name }) => name);
  return {
    root,
    run,
    containers,
    folders,
    data,
    others,
    logs,
    boxes,
    list,
    act,
    jobOf,
    runs,
    chowns,
    files,
    owners,
    set,
    unset,
    start,
  };
}

const create = { action: "new", name: "web", project: "prj_web" };
const takeBack = { action: "takeBack", name: "web", project: "prj_web" };
const takeBackArgv = (folder: string) => [...podmanTakeBackArgv(folder)];

test("B52: Take Project Back gives the project folder alone to the daemon's user, only what is the box's, and the app says before and after whose the files are", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  assert.equal(await w.files("prj_web"), "yours");
  assert.equal((await w.act(create)).state, "done");
  assert.equal(await w.files("prj_web"), "box");
  assert.equal((await w.act({ action: "rm", name: "web", data: true })).state, "done");
  assert.equal(await w.files("prj_web"), "box", "also without the box and its record");
  w.runs();
  assert.deepEqual(await w.act(takeBack), { state: "done", reason: null, back: undefined });
  assert.deepEqual(w.chowns(), [["unshare", "chown", "-R", "-P", "-h", "--from=1001", "0:0", "--", web]]);
  assert.equal(await w.files("prj_web"), "yours");
  assert.deepEqual(readdirSync(w.owners), [], "no note stays");
  assert.ok(!existsSync(join(w.data.dir, "boxes", "web")), "nor a folder of a box that is not there");
  // Again it changes nothing and ends well; the next box gets the files anew.
  assert.equal((await w.act(takeBack)).state, "done");
  assert.equal((await w.act(create)).state, "done");
  assert.equal(await w.files("prj_web"), "box");
});

test("B52: nothing is taken back while a container that mounts the project is there, also one put aside, nor while Podman does not say", async () => {
  const w = world();
  await w.act(create);
  for (const label of ["there", "put aside"]) {
    w.runs();
    assert.deepEqual(await w.act(takeBack), { state: "failed", reason: BOX_STILL_THERE, back: undefined }, label);
    assert.deepEqual(w.chowns(), [], label);
    assert.equal(await w.files("prj_web"), "box", label);
    const file = join(w.run, "podman-containers");
    writeFileSync(file, readFileSync(file, "utf8").replaceAll(`"${containerName("web")}"`, `"${asideName("web")}"`));
  }
  // The way the app names for one put aside, whose row shows no box to delete.
  assert.deepEqual(w.containers(), [asideName("web")]);
  assert.equal((await w.act(create)).state, "done");
  assert.equal((await w.act({ action: "rm", name: "web" })).state, "done");
  assert.deepEqual(w.containers(), []);
  w.set("podman-fail", "container\n");
  w.runs();
  assert.notEqual((await w.act(takeBack)).state, "done");
  assert.deepEqual(w.chowns(), []);
  assert.equal(await w.files("prj_web"), "box");
});

test("B52: another project's box of the same name does not keep a project from being taken back, and Delete Box with it is refused before anything is deleted", async () => {
  const w = world();
  await w.act(create);
  await w.act({ action: "rm", name: "web", data: true });
  assert.equal((await w.act({ ...create, project: "prj_other" })).state, "done");
  w.runs();
  assert.deepEqual(await w.act({ action: "rm", name: "web", project: "prj_web" }), {
    state: "failed",
    reason: OTHER_PROJECTS_DATA,
    back: "box",
  });
  assert.deepEqual(
    w.runs().filter(([step]) => step === "rm" || step === "unshare"),
    [],
    "nothing deleted",
  );
  assert.equal(await w.files("prj_other"), "box");
});

test("B52: a take back that is refused halfway or whose note can't be cleared stays said as partly, and the next one finishes it", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  await w.act(create);
  await w.act({ action: "rm", name: "web" });
  w.set("podman-chown-partly");
  assert.deepEqual(await w.act(takeBack), {
    state: "refused",
    reason: PODMAN_STEP_REFUSED.takeBack,
    back: undefined,
  });
  // The folder itself is the user's by then: only the note tells that not all is.
  assert.equal(await w.files("prj_web"), "partly");
  w.unset("podman-chown-partly");
  w.runs();
  assert.equal((await w.act(takeBack)).state, "done");
  assert.deepEqual(w.chowns(), [takeBackArgv(web)]);
  assert.equal(await w.files("prj_web"), "yours");
});

test("B52: Create Box after a change of owner that was cut off, in either direction or with a note that says nothing, first takes all back, then gives it anew", async () => {
  for (const cut of ["giving", "takingBack", "unread"] as const) {
    const w = world();
    const { prj_web: web } = w.folders;
    if (cut === "giving") {
      w.set("podman-chown-partly");
      assert.equal((await w.act(create)).state, "refused", cut);
    } else {
      await w.act(create);
      await w.act({ action: "rm", name: "web" });
      w.set("podman-chown-partly");
      assert.equal((await w.act(takeBack)).state, "refused", cut);
      if (cut === "unread") writeFileSync(join(w.owners, readdirSync(w.owners)[0]!), "{");
    }
    assert.equal(await w.files("prj_web"), "partly", cut);
    w.unset("podman-chown-partly");
    w.runs();
    assert.deepEqual(await w.act(create), { state: "done", reason: null, back: undefined }, cut);
    const [back, give, ...more] = w.chowns();
    assert.deepEqual(back, takeBackArgv(web), cut);
    assert.ok(give?.includes("1001:1001") && give.includes(web), cut);
    assert.deepEqual(more, [], cut);
    assert.equal(await w.files("prj_web"), "box", cut);
  }
});

test("B52: without a note that can be written no owner changes, neither to a box nor back", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  // A folder at the note's place: nothing is written there, and nothing is read.
  const note = join(w.owners, `${createHash("sha256").update(web).digest("hex")}.json`);
  mkdirSync(join(note, "in"), { recursive: true });
  assert.equal((await w.act(create)).state, "failed");
  assert.deepEqual(w.chowns(), []);
  assert.equal(await w.files("prj_web"), "partly");
  rmSync(note, { recursive: true });
  await w.act(create);
  await w.act({ action: "rm", name: "web" });
  rmSync(note);
  mkdirSync(join(note, "in"), { recursive: true });
  w.runs();
  assert.equal((await w.act(takeBack)).state, "failed");
  assert.deepEqual(w.chowns(), []);
});

test("B52: Delete Box with the project in the same job lets no start in between, and says when only the files did not come back", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  await w.act(create);
  const remove = { action: "rm", name: "web", data: true, project: "prj_web" };
  w.set("podman-chown-gate");
  w.runs();
  assert.deepEqual(w.boxes.act(remove, w.list), { ok: true });
  await until(() => existsSync(join(w.run, "podman-runs")) && w.chowns().length > 0, "the files on their way back");
  assert.equal(await w.start("prj_web"), "busy");
  // The box's record is gone by now, but its folder is held: none inside it goes to another box.
  assert.deepEqual(w.boxes.act({ action: "new", name: "app", project: "prj_app" }, w.list), { ok: true });
  await until(async () => (await w.jobOf("app"))?.state !== "running", "the box in the folder refused");
  assert.equal((await w.jobOf("app"))?.reason, "no project folder");
  w.set("podman-chown-go");
  await w.boxes.settled();
  assert.deepEqual((await w.jobOf("web"))?.state, "done");
  assert.equal(await w.files("prj_web"), "yours");
  // Now the folder in it is free for its box.
  assert.equal((await w.act({ action: "new", name: "app", project: "prj_app" })).state, "done");
  await w.act({ action: "rm", name: "app", data: true, project: "prj_app" });

  w.unset("podman-chown-gate");
  await w.act(create);
  w.set("podman-chown-partly");
  assert.deepEqual(await w.act(remove), {
    state: "refused",
    reason: PODMAN_STEP_REFUSED.takeBack,
    back: "files",
  });
  assert.equal(await w.files("prj_web"), "partly");
  assert.deepEqual(w.containers(), [], "the box is gone");
  assert.ok(existsSync(web));
});

test("B52: Delete Box that fails gives nothing back and says so of the box", async () => {
  const w = world();
  await w.act(create);
  w.set("podman-fail", "rm\n");
  w.runs();
  const { state, back } = await w.act({ action: "rm", name: "web", project: "prj_web" });
  assert.deepEqual([state, back], ["refused", "box"]);
  assert.deepEqual(w.chowns(), []);
  assert.equal(await w.files("prj_web"), "box");
});

test("B52: a project folder of another user is said as that, and taking it back changes nothing and leaves no note", async () => {
  for (const partly of [false, true]) {
    const w = world();
    w.others.set(w.folders.prj_web, OTHER_UID);
    assert.equal(await w.files("prj_web"), "other");
    if (partly) w.set("podman-chown-others");
    assert.deepEqual(await w.act(takeBack), { state: "failed", reason: FILES_OF_OTHERS, back: undefined });
    assert.equal(await w.files("prj_web"), "other");
    assert.deepEqual(readdirSync(w.owners), []);
  }
});

test("B52: a box made before the notes were kept is known by its home, and its files stay the box's after Delete Box with data", async () => {
  const w = world();
  await w.act(create);
  rmSync(w.owners, { recursive: true });
  assert.equal(await w.files("prj_web"), "box");
  await w.act({ action: "rm", name: "web", data: true });
  assert.equal(await w.files("prj_web"), "box");
});

test("B52: Set Up Again of a project that was given back makes no box that could not write its files", async () => {
  const w = world();
  await w.act(create);
  await w.act({ action: "rm", name: "web" });
  assert.equal((await w.act(takeBack)).state, "done");
  w.runs();
  assert.deepEqual(await w.act({ action: "renew", name: "web" }), {
    state: "failed",
    reason: NO_CONTAINER,
    back: undefined,
  });
  assert.deepEqual(
    w.runs().filter(([step]) => step === "run"),
    [],
  );
});

test("B52: in box mode nothing is said of the files, and nothing is taken back, also with a note of before", async () => {
  const before = world();
  await before.act(create);
  await before.act({ action: "rm", name: "web", data: true });
  before.set("podman-chown-partly");
  await before.act(takeBack);
  before.unset("podman-chown-partly");
  const w = world({ boxMode: true, root: before.root });
  assert.equal((await w.boxes.answer(w.list)).projectOwners, null);
  w.runs();
  assert.equal((await w.act(takeBack)).state, "failed");
  assert.equal((await w.act(create)).state, "done");
  assert.equal((await w.act({ action: "rm", name: "web", project: "prj_web" })).state, "failed");
  assert.deepEqual(
    w.runs().filter(([step]) => step === "unshare" || step === "rm"),
    [],
  );
});

test("B52: no owner changes while a chown that outlived the daemon, or a snapshot brought back, still works on the project", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  // As the process list shows Podman's: the program, its arguments and the folder.
  const left = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "unshare", "chown", "-R", "--", web], {
    stdio: "ignore",
  });
  try {
    await until(() => chownRuns((path) => path === web), "the chown in the process list");
    assert.deepEqual(await w.act(create), { state: "failed", reason: FILES_IN_CHANGE, back: undefined });
    assert.deepEqual(await w.act(takeBack), { state: "failed", reason: FILES_IN_CHANGE, back: undefined });
    assert.deepEqual(w.chowns(), []);
  } finally {
    left.kill("SIGKILL");
    await new Promise((resolve) => left.once("exit", resolve));
  }
  await w.act(create);
  await w.act({ action: "rm", name: "web" });
  const helper = { name: snapshotsName("web"), state: "running" };
  writeFileSync(join(w.run, "podman-containers"), `${JSON.stringify(helper)}\n`);
  // Podman removes no container that runs.
  w.set("podman-fail", "rm\n");
  w.runs();
  assert.deepEqual(await w.act(takeBack), { state: "failed", reason: FILES_IN_CHANGE, back: undefined });
  assert.deepEqual(w.chowns(), []);
});

test("B52: a chown counts by the folders it names, and when the process list can't be read it counts as running", async () => {
  const proc = tempDir("av-proc-");
  const line = (pid: string, ...args: string[]) => {
    mkdirSync(join(proc, pid));
    writeFileSync(join(proc, pid, "cmdline"), `${args.join("\0")}\0`);
  };
  const at = (folder: string) => (path: string) => path === folder;
  line("1", "/usr/bin/chown", "-R", "1001:1001", "--", "/data/boxes/web/home", "/code/web");
  line("2", "cat", "/code/shop");
  mkdirSync(join(proc, "3"));
  line("4", "chgrp", "-R", "0", "--", "/code/app");
  for (const folder of ["/code/web", "/code/app"]) assert.equal(await chownRuns(at(folder), proc), true, folder);
  assert.equal(await chownRuns(at("/code/shop"), proc), false);
  assert.equal(await chownRuns(at("/code/shop"), join(proc, "gone")), true);
});

test("B52: a note is one project folder's own: a link, a cut file or another project's note says partly, never yours", async () => {
  const data = new DataFolder(tempDir("av-notes-"), { land: (write) => write() });
  const owners = new ProjectOwners(data, async () => MINE);
  assert.equal(await owners.of("/code/web", null), "yours");
  await owners.write("/code/web", "given");
  // Given back by hand, with the command of docs/setup.md.
  assert.equal(await owners.of("/code/web", null), "yours");
  const file = join(data.dir, OWNERS_FOLDER, readdirSync(join(data.dir, OWNERS_FOLDER))[0]!);
  for (const content of ["", "{", '{"project":"/code/shop","files":"given"}', '{"project":"/code/web"}']) {
    writeFileSync(file, content);
    assert.equal(await owners.of("/code/web", null), "partly", content);
  }
  rmSync(file);
  symlinkSync("nowhere/else", file);
  mkdirSync(join(data.dir, OWNERS_FOLDER, "nowhere"));
  assert.equal(await owners.note("/code/web"), null, "a link to nothing is no note");
});

test("B52: what another user of the computer has in the project keeps no box from being made and nothing from coming back", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  w.set("podman-chown-others");
  assert.equal((await w.act(create)).state, "done");
  assert.equal(await w.files("prj_web"), "box");
  assert.ok(w.logs.some((line) => line.includes("files in the project folder whose owner can't be changed stay so")));
  assert.equal((await w.act({ action: "rm", name: "web", project: "prj_web" })).state, "done");
  assert.equal(await w.files("prj_web"), "yours");
  // Also after one cut off, of a folder that is another user's itself.
  w.others.set(web, OTHER_UID);
  rmSync(join(w.run, "podman-owners"));
  await new ProjectOwners(w.data).write(web, "takingBack");
  assert.equal((await w.act(takeBack)).reason, FILES_OF_OTHERS);
  assert.equal(await w.files("prj_web"), "other");
  // Create Box goes on there as it does without a note, and gives nothing.
  w.unset("podman-chown-others");
  await new ProjectOwners(w.data).write(web, "takingBack");
  w.runs();
  assert.equal((await w.act(create)).state, "done");
  assert.ok(!w.chowns().some((argv) => argv.includes("1001:1001") && argv.includes(web)));
});

test("B52: files of the user's own whose group Podman doesn't know get his group first, so the box is made at once with all of them", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  w.set("podman-chown-group");
  assert.deepEqual(await w.act(create), { state: "done", reason: null, back: undefined });
  const steps = w.runs().filter(([step]) => step === "unshare");
  assert.deepEqual(
    steps.map(([, what]) => what),
    ["chown", "chgrp", "chown"],
  );
  assert.deepEqual(steps[1]!.slice(1), ["chgrp", "-R", "-P", "-h", "0", "--", ...steps[0]!.slice(7)]);
  assert.equal(steps[0]!.at(-1), web);
  assert.equal(await w.files("prj_web"), "box");
  // One killed after it, once the folder itself was the box's, is no whole change.
  const cut = world();
  for (const how of ["podman-chown-others", "podman-chown-killed"]) cut.set(how);
  assert.equal((await cut.act(create)).state, "refused");
  assert.equal(await cut.files("prj_web"), "partly");
});

test("B52: once a project inside it was taken back, Create Box gives the outer project's files anew", async () => {
  const w = world();
  const { prj_web: web } = w.folders;
  const app = { name: "app", project: "prj_app" };
  await w.act({ action: "new", ...app });
  await w.act({ action: "rm", ...app, data: true });
  await w.act(create);
  await w.act({ action: "rm", name: "web", data: true });
  assert.equal(await w.files("prj_app"), "other", "it went along, and its own box's home is gone");
  assert.equal((await w.act({ action: "takeBack", ...app })).state, "done");
  assert.deepEqual([await w.files("prj_app"), await w.files("prj_web")], ["yours", "partly"]);
  w.runs();
  assert.equal((await w.act(create)).state, "done");
  assert.deepEqual(
    w.chowns().map((argv) => argv.at(-1)),
    [web, web],
    "all back, then all given",
  );
  assert.equal(await w.files("prj_web"), "box");
});

test("B52: a project in one whose take back was cut off gets its files anew too; one outside is the user's again by hand and stays said so", async () => {
  const app = { name: "app", project: "prj_app" };
  const cut = world();
  await cut.act({ action: "new", ...app });
  await cut.act({ action: "rm", ...app, data: true });
  await cut.act(create);
  await cut.act({ action: "rm", name: "web", data: true });
  cut.set("podman-chown-partly");
  assert.equal((await cut.act(takeBack)).state, "refused");
  cut.unset("podman-chown-partly");
  // It ended in the middle of `app`: a folder changes after what is in it.
  writeFileSync(join(cut.run, "podman-owners"), `1001 ${cut.folders.prj_app}\n`, { flag: "a" });
  cut.runs();
  assert.equal((await cut.act({ action: "new", ...app })).state, "done");
  assert.deepEqual(
    cut.chowns().map((argv) => argv.at(-1)),
    [cut.folders.prj_app, cut.folders.prj_app],
  );

  const w = world();
  await w.act(create);
  await w.act({ action: "rm", name: "web", data: true });
  writeFileSync(join(w.run, "podman-owners"), `0 ${w.folders.prj_web}\n`, { flag: "a" });
  await w.act({ action: "new", ...app });
  await w.act({ action: "rm", ...app, data: true, project: "prj_app" });
  assert.deepEqual([await w.files("prj_app"), await w.files("prj_web")], ["yours", "yours"]);
});

test("B52: Set Up Again makes no box for a project that was taken back only partly, or by hand", async () => {
  for (const how of ["cut off", "by hand"]) {
    const w = world();
    const { prj_web: web } = w.folders;
    await w.act(create);
    await w.act({ action: "rm", name: "web" });
    if (how === "cut off") await new ProjectOwners(w.data).write(web, "takingBack");
    else writeFileSync(join(w.run, "podman-owners"), `0 ${web}\n`, { flag: "a" });
    assert.equal((await w.act({ action: "renew", name: "web" })).reason, NO_CONTAINER, how);
  }
});

const params = propertyOptions({ seed: 20261230, numRuns: 10 });
test("B52: through any order of creating, deleting, taking back and steps that fail, the app never says yours while the last change of owner did not end well, and no file is taken back beside a container", async () => {
  const step = fc.constantFrom("create", "delete", "deleteAll", "deleteBack", "takeBack", "renew");
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(step, fc.constantFrom("no", "partly", "others")), { minLength: 2, maxLength: 7 }),
      async (steps) => {
        const w = world();
        const { prj_web: web } = w.folders;
        const requests = {
          create,
          delete: { action: "rm", name: "web" },
          deleteAll: { action: "rm", name: "web", data: true },
          deleteBack: { action: "rm", name: "web", project: "prj_web" },
          takeBack,
          renew: { action: "renew", name: "web" },
        };
        let whole = true;
        for (const [what, breaks] of steps) {
          for (const kind of ["partly", "others"])
            if (breaks === kind) w.set(`podman-chown-${kind}`);
            else w.unset(`podman-chown-${kind}`);
          w.runs();
          await w.act(requests[what]);
          const all = w.runs();
          for (const [i, argv] of all.entries()) {
            if (argv[0] !== "unshare" || argv[1] !== "chown" || !argv.includes(web)) continue;
            whole = breaks !== "partly";
            const made = all.slice(0, i).findLastIndex((a) => a[0] === "run" && !a.includes("--rm"));
            assert.equal(made, -1, "no owner changes after the box runs");
          }
          const said = await w.files("prj_web");
          assert.equal(said === "partly", !whole, `${what} said ${said}`);
          const there = w.containers().includes(containerName("web"));
          if (there) assert.equal(said, "box", "a box that is there has its files");
        }
      },
    ),
    params,
  );
});
