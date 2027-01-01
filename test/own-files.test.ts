import { logLine } from "../server/log-text";
import { test } from "node:test";
import { hostProfile } from "../server/host-profile";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { BoxActions } from "../server/box-actions";
import { BoxCommand } from "../server/box-command";
import { BoxSource } from "../server/box-source";
import { BOX_IMAGE, BoxImage, CONTAINERFILE, ownImageName } from "../server/box-image";
import { Boxes } from "../server/boxes";
import { boxStateFolder, BuiltInBoxes, type ProjectFolder } from "../server/built-in-boxes";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { Deadline } from "../server/deadline";
import { containerfileStartsRight, jsonObject, OwnFiles } from "../server/own-files";
import {
  BOX_LABEL,
  containerName,
  COPY_SCRIPT,
  type PodmanArgv,
  podmanOwnBuildArgv,
  podmanProjectRulesCopyArgv,
  podmanProjectRulesPruneArgv,
  podmanProjectRulesReadArgv,
  RULES_COPY_FILES,
} from "../server/podman-boxes";
import { projectRulesFolder, ProjectRules } from "../server/project-rules";
import { OWN_BUILD_FAILED, OWN_CONTAINERFILE_INVALID, OWN_RULES_INVALID } from "../shared/box-actions";
import { agreeToBuilds, fixtureImageId, nodeFolder, notes, ownerIn, podmanFolder } from "./box-fixtures";
import { until } from "./harness";
import { tempDir } from "./temp-dir";

/*
 * B76: the host's own Containerfile and agent rules for every built-in box (`server/own-files.ts`, invariants B28 and
 * B29), at seam 1 with test/fixtures/podman.mjs as `podman` on the PATH. The stand-in notes every start in
 * $XDG_RUNTIME_DIR/podman-runs, answers `image exists` by podman-images, builds by podman-build, and runs a helper
 * container's script here. Every folder lies in a fresh temp folder of the test.
 */

const PATH = `${podmanFolder()}:${nodeFolder()}`;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const OWN =
  "# Our tools\nARG BOX_IMAGE\nFROM ${BOX_IMAGE}\nUSER 0:0\nRUN apt-get update && apt-get install -y jq\nUSER 1000:1000\n";
const CLAUDE = '{"permissions":{"deny":["Bash(curl:*)"]}}\n';
const CODEX = 'approval_policy = "on-request"\n';

/** A host with one project folder, the plugin's parts, and the own files in a folder of their own (`etc`). */
function world(
  own: { containerfile?: string; claude?: string; codex?: string; rules?: true; previews?: number } = {},
  boxMode = false,
) {
  const root = tempDir("av-own-");
  const run = join(root, "run");
  const paseoHome = join(root, "paseo");
  const dataDir = join(root, "data");
  const etc = join(root, "etc");
  const boxHomes = join(root, "box-homes");
  for (const dir of [run, paseoHome, etc, boxHomes, join(root, "code")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  const files: Record<string, string> = {};
  const put = (name: string, text: string | undefined, variable: string) => {
    if (text === undefined) return;
    files[variable] = join(etc, name);
    writeFileSync(files[variable], text, { mode: 0o644 });
  };
  put("Containerfile", own.containerfile, "AGENTBOX_BOX_CONTAINERFILE");
  put("managed-settings.json", own.claude, "AGENTBOX_BOX_CLAUDE_SETTINGS");
  put("requirements.toml", own.codex, "AGENTBOX_BOX_CODEX_REQUIREMENTS");
  // The admin's folder of rules per box (B95), closed to group and others like `etc`.
  const rules = join(etc, "rules");
  if (own.rules) {
    mkdirSync(rules, { mode: 0o755 });
    files.AGENTBOX_BOX_PROJECT_RULES = rules;
  }
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH,
    XDG_RUNTIME_DIR: run,
    LANG: "C.UTF-8",
    HOME: boxMode ? paseoHome : join(root, "home"),
    PASEO_HOME: paseoHome,
    ...files,
    ...(boxMode
      ? {
          AGENTBOX_BOX_HOMES: boxHomes,
          BOX_MODE_GIT_ROOTS: `${join(root, "code")}\n`,
          CONTAINER_HOST: `unix://${join(root, "sock", "podman.sock")}`,
        }
      : {}),
  };
  const logs: string[] = [];
  const log = (m: string) => logs.push(m);
  const data = new DataFolder(dataDir, { land: (write) => write() });
  agreeToBuilds(dataDir);
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const ownFiles = new OwnFiles({ command, daemonEnv, profile: hostProfile(daemonEnv), dataDir });
  const image = new BoxImage({ command, data, log, own: ownFiles });
  const list = new BoxSource({ command, currentImage: (failed) => image.currentId(failed), log });
  const builtIn = new BuiltInBoxes({
    command,
    data,
    image,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    caFile: async () => null,
    ownerOf: ownerIn(run),
    previews: async () => own.previews ?? 1,
    log,
    own: ownFiles,
  });
  const actions = new BoxActions({
    command,
    source: new BoxSource({ command, log }),
    builtIn,
    stateFolder: (name) => boxStateFolder(data, name),
    log,
  });
  const projects: ProjectFolder[] = [];
  const project = (name: string): string => {
    const folder = join(root, "code", name);
    mkdirSync(folder, { recursive: true });
    projects.push({ id: `prj_${name}`, rootPath: folder });
    return folder;
  };
  const act = async (request: Record<string, unknown>) => {
    assert.deepEqual(
      actions.start(request, async () => projects),
      { ok: true },
    );
    await actions.settled();
    const job = actions.list().find((j) => j.name === request.name);
    assert.ok(job);
    return job;
  };
  let seen = 0;
  const podmanRuns = (): string[][] => {
    const all = notes<{ argv: string[] }>(join(run, "podman-runs"));
    const fresh = all.slice(seen).map(({ argv }) => argv);
    seen = all.length;
    return fresh;
  };
  const build = async () => {
    assert.deepEqual(image!.build(), { ok: true });
    await image!.settled();
    return image!.job();
  };
  return {
    daemonEnv,
    list,
    ownFiles,
    root,
    run,
    etc,
    rules,
    paseoHome,
    dataDir,
    files,
    image,
    command,
    builtIn,
    project,
    act,
    podmanRuns,
    build,
    logs,
  };
}

/** The `--volume=` options of the box's `run`, in order. */
const volumes = (argv: readonly string[]) => argv.filter((a) => a.startsWith("--volume="));
/** The starts that run a box (not a helper container). */
const boxRuns = (runs: string[][]) => runs.filter((r) => r[0] === "run" && !r.includes("--rm"));

test("B76: the own Containerfile has to begin with ARG BOX_IMAGE and FROM ${BOX_IMAGE}; Claude's rules have to be a JSON object", () => {
  assert.equal(containerfileStartsRight(OWN), true);
  assert.equal(containerfileStartsRight("\n# x\narg BOX_IMAGE\nfrom ${BOX_IMAGE}\n"), true);
  assert.equal(containerfileStartsRight("FROM docker.io/library/debian\n"), false);
  assert.equal(containerfileStartsRight("ARG BOX_IMAGE\nFROM docker.io/library/debian\n"), false);
  assert.equal(containerfileStartsRight("FROM ${BOX_IMAGE}\nARG BOX_IMAGE\n"), false);
  assert.equal(jsonObject("{}"), true);
  for (const text of ["[]", "null", "1", '"x"', "{", ""]) assert.equal(jsonObject(text), false, text);
  // The name carries the plugin's tag and the text's hash: another text is another image.
  assert.match(ownImageName(OWN), /^localhost\/paseo-agentbox-box-own:[A-Za-z0-9_.-]+-[0-9a-f]{12}$/);
  assert.notEqual(ownImageName(OWN), ownImageName(`${OWN}RUN true\n`));
});

test("B28 B76: without languages the own image's name is the plugin's tag and the hash of the Containerfile's text alone", () => {
  const hash = createHash("sha256").update(OWN, "utf8").digest("hex").slice(0, 12);
  const tag = BOX_IMAGE.slice("localhost/paseo-agentbox-box:".length);
  assert.equal(ownImageName(OWN), `localhost/paseo-agentbox-box-own:${tag}-${hash}`);
});

test("B28 B76: an own image on another base than the plugin's image has another name, and its build takes no other name than an own one's, no base that is no box image, and never its own name as its base", () => {
  const base = ownImageName("another base");
  const image = ownImageName(OWN, base);
  assert.notEqual(image, ownImageName(OWN));
  assert.notEqual(image, ownImageName(OWN, ownImageName("a third base")));
  assert.equal(ownImageName(OWN, BOX_IMAGE), ownImageName(OWN));
  const baseOf = (argv: PodmanArgv) => argv.filter((arg) => arg.startsWith("--build-arg="));
  assert.deepEqual(baseOf(podmanOwnBuildArgv("/data/own", image)), [`--build-arg=BOX_IMAGE=${BOX_IMAGE}`]);
  assert.deepEqual(baseOf(podmanOwnBuildArgv("/data/own", image, base)), [`--build-arg=BOX_IMAGE=${base}`]);
  for (const target of [BOX_IMAGE, "docker.io/library/debian:13", "--tag=x"])
    assert.throws(() => podmanOwnBuildArgv("/data/own", target, base), /not an own image/, target);
  for (const other of ["docker.io/library/debian:13", "localhost/other:1", "", `${base} --privileged`, image])
    assert.throws(() => podmanOwnBuildArgv("/data/own", image, other), /not a base/, other);
});

test("B28 B76: a build builds the plugin's image, then the own one on it with fixed arguments; the line says so", async () => {
  const w = world({ containerfile: OWN });
  const before = await w.image.read();
  assert.deepEqual(before, { present: false, own: true, askFirst: false, job: null });
  w.podmanRuns();
  const job = await w.build();
  assert.deepEqual([job?.state, job?.reason], ["done", null]);
  const folder = join(w.dataDir, "box-image");
  const ownFolder = join(folder, "own");
  const ownImage = ownImageName(OWN);
  assert.deepEqual(
    w.podmanRuns().filter((r) => r[0] === "build"),
    [
      ["build", "--no-cache", "--pull=newer", `--file=${join(folder, "Containerfile")}`, `--tag=${BOX_IMAGE}`, folder],
      [
        "build",
        "--no-cache",
        "--layers=false",
        "--pull=missing",
        `--file=${join(ownFolder, "Containerfile")}`,
        `--build-arg=BOX_IMAGE=${BOX_IMAGE}`,
        `--tag=${ownImage}`,
        ownFolder,
      ],
    ],
  );
  assert.equal(readFileSync(join(folder, "Containerfile"), "utf8"), CONTAINERFILE);
  assert.equal(readFileSync(join(ownFolder, "Containerfile"), "utf8"), OWN);
  assert.equal(statSync(join(ownFolder, "Containerfile")).mode & 0o777, 0o644);
  assert.deepEqual(await w.image.read(), { present: true, own: true, askFirst: false, job: w.image.job() });
  assert.deepEqual(w.logs, ["box image: build: done"]);
});

test("B28 B76: an own Containerfile without the FROM ${BOX_IMAGE} start builds nothing of it; the log names the path and why", async () => {
  const w = world({ containerfile: "FROM docker.io/library/debian\nRUN true\n" });
  w.podmanRuns();
  const job = await w.build();
  assert.deepEqual([job?.state, job?.reason], ["failed", OWN_CONTAINERFILE_INVALID]);
  // Only the plugin's own build ran.
  assert.deepEqual(
    w
      .podmanRuns()
      .filter((r) => r[0] === "build")
      .map((r) => r.at(-1)),
    [join(w.dataDir, "box-image")],
  );
  assert.equal(existsSync(join(w.dataDir, "box-image", "own")), false);
  assert.equal(w.logs.length, 1);
  assert.ok(w.logs[0]!.includes(w.files.AGENTBOX_BOX_CONTAINERFILE!), w.logs[0]);
  assert.ok(w.logs[0]!.includes("does not begin with ARG BOX_IMAGE"), w.logs[0]);
  assert.ok(!w.logs[0]!.includes("debian"), "nothing of the file's text is logged");
});

test("B28 B76: an own build that fails ends with its own fixed reason, Podman's output only in the log", async () => {
  const w = world({ containerfile: OWN });
  writeFileSync(join(w.run, "podman-build"), "fail-own");
  // More than is kept of the output, before its end.
  const long = "progress\n".repeat(20_000);
  writeFileSync(join(w.run, "podman-build-prints"), `${long}STEP 3/4: RUN fetch --key hunter2\nToken: hunter2\n`);
  writeFileSync(
    join(w.run, "podman-error"),
    'Error: building at STEP "RUN fetch --key hunter2": while running runtime: exit status 125\n',
  );
  const job = await w.build();
  assert.deepEqual([job?.state, job?.reason], ["failed", OWN_BUILD_FAILED]);
  assert.deepEqual(w.logs, [`box image: build: failed (own image: step 3/4 RUN, exit 125)`]);
  assert.ok(!JSON.stringify(job).includes(MARKER));
});

test("B29 B76: Create Box and Set Up Again start from the own image; a changed own Containerfile makes every box Update available", async () => {
  const w = world({ containerfile: OWN });
  const web = w.project("web");
  // Without the own image built, Create Box builds it first, as Set Up Again does: both images (B150).
  w.podmanRuns();
  const made = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([made.state, made.reason], ["done", null]);
  const first = w.podmanRuns();
  assert.deepEqual(first.slice(0, 2), [
    ["image", "exists", BOX_IMAGE],
    ["image", "exists", ownImageName(OWN)],
  ]);
  assert.deepEqual(
    first.filter((r) => r[0] === "build").map((r) => r.find((a) => a.startsWith("--tag="))),
    [`--tag=${BOX_IMAGE}`, `--tag=${ownImageName(OWN)}`],
  );
  const run = boxRuns(first)[0]!;
  assert.equal(run.at(-1), ownImageName(OWN));
  assert.ok(run.includes(`--volume=${web}:${web}`));

  // The list: up to date only while the box runs from the own image of the file's text now.
  // The world's own line of podman-images is the plugin's image; Create Box built it again, then the own one.
  const [plugin, ownId] = [fixtureImageId(BOX_IMAGE, 1), fixtureImageId(ownImageName(OWN), 2)];
  const ps = (id: string) =>
    writeFileSync(
      join(w.run, "podman-ps.json"),
      JSON.stringify([
        { Names: [containerName("web")], Labels: { [BOX_LABEL]: "web" }, State: "running", ImageID: id },
      ]),
    );
  const current = async () => {
    const result = await w.list.read();
    assert.ok(result.available);
    return result.boxes[0]!.imageCurrent;
  };
  ps(ownId);
  assert.equal(await current(), true);
  ps(plugin);
  assert.equal(await current(), false);
  ps(ownId);
  const changed = `${OWN}RUN apt-get install -y ripgrep\n`;
  writeFileSync(w.files.AGENTBOX_BOX_CONTAINERFILE!, changed);
  assert.equal(await current(), false);

  // Set Up Again builds both anew and runs the box from the own image of the new text.
  w.podmanRuns();
  const renewed = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([renewed.state, renewed.reason], ["done", null]);
  const runs = w.podmanRuns();
  assert.deepEqual(
    runs.filter((r) => r[0] === "build").map((r) => r.find((a) => a.startsWith("--tag="))),
    [`--tag=${BOX_IMAGE}`, `--tag=${ownImageName(changed)}`],
  );
  assert.equal(boxRuns(runs)[0]!.at(-1), ownImageName(changed));
  ps(fixtureImageId(ownImageName(changed), 4));
  assert.equal(await current(), true);
});

test("B214: an own Containerfile edited while its image is made ready does not cost the box that image", async () => {
  const w = world({ containerfile: OWN });
  w.project("web");
  writeFileSync(join(w.run, "podman-ready"), "gate");
  const upkeep = () => notes<{ argv: string[]; after: number }>(join(w.run, "podman-upkeep"));
  const made = w.act({ action: "new", name: "web", project: "prj_web" });
  await until(() => upkeep().some(({ argv }) => argv.includes("--entrypoint=/bin/true")), "the first container");
  writeFileSync(w.files.AGENTBOX_BOX_CONTAINERFILE!, `${OWN}RUN true\n`);
  writeFileSync(join(w.run, "podman-ready-go"), "");
  assert.equal((await made).state, "done", w.logs.join("\n"));
  await w.image.settled();
  const runs = w.podmanRuns();
  const started = runs.findIndex((argv) => argv[0] === "run" && !argv.includes("--rm"));
  assert.equal(runs[started]!.at(-1), ownImageName(OWN));
  const early = upkeep().filter(({ argv, after }) => argv[0] === "rmi" && after <= started);
  assert.deepEqual(early, [], "no image goes before the box runs");
  const own = fixtureImageId(ownImageName(OWN), 2);
  assert.ok(!upkeep().some(({ argv }) => argv[0] === "rmi" && argv[1] === own), "the box uses it now");
});

test("B214: a failed first container holds the neutral box back only while boxes would start from that image", async () => {
  const w = world({ containerfile: OWN });
  const { daemonEnv } = w;
  const boxes = new Boxes({
    data: new DataFolder(w.dataDir, { land: (write) => write() }),
    daemonEnv,
    profile: hostProfile(daemonEnv),
    lifetime: new Lifetime(),
    caFile: async () => null,
    log: (m) => w.logs.push(m),
  });
  const build = async () => {
    assert.deepEqual(boxes.buildImage(), { ok: true });
    await boxes.settled();
    return boxes.image.job()?.state;
  };
  assert.equal(await build(), "done", w.logs.join("\n"));
  assert.equal(await boxes.neutralHeld(), false);
  writeFileSync(w.files.AGENTBOX_BOX_CONTAINERFILE!, `${OWN}RUN true\n`);
  writeFileSync(join(w.run, "podman-ready"), "fail");
  assert.equal(await build(), "failed");
  assert.equal(await boxes.neutralHeld(), true);
  // Changed back: the image of that text is there and ready.
  writeFileSync(w.files.AGENTBOX_BOX_CONTAINERFILE!, OWN);
  assert.equal(await boxes.neutralHeld(), false);
});

test("B29 B76: Create Box mounts the agent rules read-only where Claude Code and Codex read them; a Claude file that is no JSON object starts nothing", async () => {
  const w = world({ claude: CLAUDE, codex: CODEX });
  w.project("web");
  w.podmanRuns();
  const made = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([made.state, made.reason], ["done", null]);
  const claude = w.files.AGENTBOX_BOX_CLAUDE_SETTINGS!;
  const codex = w.files.AGENTBOX_BOX_CODEX_REQUIREMENTS!;
  const run = boxRuns(w.podmanRuns())[0]!;
  assert.deepEqual(volumes(run).slice(-2), [
    `--volume=${claude}:/etc/claude-code/managed-settings.json:ro`,
    `--volume=${codex}:/etc/codex/requirements.toml:ro`,
  ]);
  assert.equal(run.at(-1), BOX_IMAGE);

  // Set Up Again mounts them too; a broken Claude file leaves the box as it was.
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  assert.deepEqual(volumes(boxRuns(w.podmanRuns())[0]!).slice(-2), [
    `--volume=${claude}:/etc/claude-code/managed-settings.json:ro`,
    `--volume=${codex}:/etc/codex/requirements.toml:ro`,
  ]);
  writeFileSync(claude, "permissions = 1\n");
  w.podmanRuns();
  const renewed = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([renewed.state, renewed.reason], ["failed", OWN_RULES_INVALID]);
  assert.deepEqual(
    w.podmanRuns().filter((r) => r[0] !== "build" && r[0] !== "image"),
    [],
    "neither rm nor run",
  );
  assert.ok(
    w.logs.some((l) => l.includes(claude) && l.includes("is not a JSON object")),
    w.logs.join("\n"),
  );

  w.project("api");
  const refused = await w.act({ action: "new", name: "api", project: "prj_api" });
  assert.deepEqual([refused.state, refused.reason], ["failed", OWN_RULES_INVALID]);
  assert.deepEqual(boxRuns(w.podmanRuns()), []);
});

test("B29 B76: a rules file or Containerfile whose path breaks a rule starts nothing; the log names only the path and why", async () => {
  // `rules`: only a rules file has to be one the box reads itself (outside box mode it is mounted as it is).
  const cases: Array<{ what: string; make(w: ReturnType<typeof world>): string; why: string; rules?: true }> = [
    {
      what: "a link",
      make: (w) => {
        const link = join(w.etc, "link.json");
        symlinkSync(w.files.AGENTBOX_BOX_CLAUDE_SETTINGS!, link);
        return link;
      },
      why: "is not reached without links",
    },
    {
      what: "group writable",
      make: (w) => {
        const file = join(w.etc, "group.json");
        writeFileSync(file, CLAUDE);
        chmodSync(file, 0o664);
        return file;
      },
      why: "is writable by group or others",
    },
    {
      what: "a folder above writable",
      make: (w) => {
        const open = join(w.etc, "open");
        mkdirSync(open);
        chmodSync(open, 0o777);
        const file = join(open, "rules.json");
        writeFileSync(file, CLAUDE);
        return file;
      },
      why: "is writable by group or others",
    },
    {
      what: "in PASEO_HOME",
      make: (w) => {
        const file = join(w.paseoHome, "rules.json");
        writeFileSync(file, CLAUDE);
        return file;
      },
      why: "lies in Paseo's home or the plugin's data folder",
    },
    {
      what: "in the plugin's data folder",
      make: (w) => {
        mkdirSync(w.dataDir, { recursive: true });
        const file = join(w.dataDir, "rules.json");
        writeFileSync(file, CLAUDE);
        return file;
      },
      why: "lies in Paseo's home or the plugin's data folder",
    },
    {
      what: "not readable by the box",
      make: (w) => {
        const file = join(w.etc, "private.json");
        writeFileSync(file, CLAUDE);
        chmodSync(file, 0o600);
        return file;
      },
      why: "is not readable by others, as the box reads it",
      rules: true,
    },
  ];
  for (const { what, make, why, rules } of cases) {
    const base = world({ claude: CLAUDE });
    const path = make(base);
    for (const variable of ["AGENTBOX_BOX_CLAUDE_SETTINGS", "AGENTBOX_BOX_CONTAINERFILE"] as const) {
      if (rules && variable === "AGENTBOX_BOX_CONTAINERFILE") continue;
      const w = world();
      const own = new OwnFiles({
        command: w.command,
        daemonEnv: { PASEO_HOME: base.paseoHome, [variable]: path },
        profile: hostProfile({ PASEO_HOME: base.paseoHome, [variable]: path }),
        dataDir: base.dataDir,
      });
      const file = variable === "AGENTBOX_BOX_CLAUDE_SETTINGS" ? "claudeSettings" : "containerfile";
      const read = await own.read(file);
      assert.ok(read !== null && !read.ok, `${what}: ${variable}`);
      assert.ok(String(read.detail).includes(why), `${what}: ${String(read.detail)}`);
    }
    // Through Create Box: nothing runs, and the log names the path and why, nothing of the file.
    const w = world();
    w.project("web");
    const daemonEnv = {
      ...base.files,
      PATH,
      XDG_RUNTIME_DIR: w.run,
      LANG: "C.UTF-8",
      PASEO_HOME: base.paseoHome,
      AGENTBOX_BOX_CLAUDE_SETTINGS: path,
    };
    const logs: string[] = [];
    const data = new DataFolder(base.dataDir, { land: (write) => write() });
    const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
    const image = new BoxImage({ command, data, log: (m) => logs.push(m) });
    const builtIn = new BuiltInBoxes({
      command,
      data,
      image,
      daemonEnv,
      profile: hostProfile(daemonEnv),
      caFile: async () => null,
      log: (m) => logs.push(m),
    });
    w.podmanRuns();
    const result = await builtIn.create(
      "web",
      "prj_web",
      async () => [{ id: "prj_web", rootPath: join(w.root, "code", "web") }],
      30_000,
    );
    assert.deepEqual(result.kind === "failed" ? result.failure : null, "ownRules", what);
    assert.deepEqual(boxRuns(w.podmanRuns()), [], what);
    assert.ok(
      logs.some((l) => l.includes(path) && l.includes(why)),
      `${what}: ${logs.join("\n")}`,
    );
    assert.ok(!logs.join("\n").includes("Bash(curl"), what);
  }
});

test("B29 B76 box mode: a helper container reads each rules file as the host user, another copies it beside the CA's; the box mounts the copies read-only", async () => {
  const w = world({ claude: CLAUDE, codex: CODEX }, true);
  w.project("web");
  w.podmanRuns();
  const made = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([made.state, made.reason], ["done", null], w.logs.join("\n"));
  const claude = w.files.AGENTBOX_BOX_CLAUDE_SETTINGS!;
  const codex = w.files.AGENTBOX_BOX_CODEX_REQUIREMENTS!;
  const sock = join(w.root, "sock");
  const folder = join(sock, "proxy-ca");
  const read = (file: string) => [
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    "--label=paseo-agentbox.helper",
    "--user=0:0",
    "--entrypoint=/bin/sh",
    `--volume=${file}:${file}:ro`,
    BOX_IMAGE,
    "-c",
    `head -c ${64 * 1024 + 1} -- "$1"`,
    "sh",
    file,
  ];
  const copy = (text: string, name: string) => [
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    "--label=paseo-agentbox.helper",
    "--user=0:0",
    "--entrypoint=/bin/sh",
    `--volume=${sock}:${sock}`,
    BOX_IMAGE,
    "-c",
    COPY_SCRIPT,
    "sh",
    folder,
    text,
    name,
  ];
  const runs = w.podmanRuns();
  assert.deepEqual(
    runs.filter((r) => r.includes("--rm")),
    [
      read(claude),
      copy(CLAUDE, RULES_COPY_FILES.claudeSettings),
      read(codex),
      copy(CODEX, RULES_COPY_FILES.codexRequirements),
    ],
  );
  assert.equal(readFileSync(join(folder, RULES_COPY_FILES.claudeSettings), "utf8"), CLAUDE);
  assert.equal(statSync(join(folder, RULES_COPY_FILES.codexRequirements)).mode & 0o777, 0o644);
  assert.deepEqual(volumes(boxRuns(runs)[0]!).slice(-2), [
    `--volume=${join(folder, RULES_COPY_FILES.claudeSettings)}:/etc/claude-code/managed-settings.json:ro`,
    `--volume=${join(folder, RULES_COPY_FILES.codexRequirements)}:/etc/codex/requirements.toml:ro`,
  ]);

  // A Claude file that is no JSON object: the box is left as it was, nothing copied.
  writeFileSync(claude, "[1]");
  w.podmanRuns();
  const renewed = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([renewed.state, renewed.reason], ["failed", OWN_RULES_INVALID]);
  const after = w.podmanRuns();
  assert.deepEqual(
    after.filter((r) => r.includes("--rm")),
    [read(claude)],
  );
  assert.deepEqual(boxRuns(after), []);
  assert.equal(readFileSync(join(folder, RULES_COPY_FILES.claudeSettings), "utf8"), CLAUDE);
});

test("B150 B76 box mode: on a host without the plugin's image, which reads the own Containerfile, the image counts as buildable and Create Box builds both images, then makes the box from the own one", async () => {
  const w = world({ containerfile: OWN }, true);
  w.project("web");
  rmSync(join(w.run, "podman-images"));
  // The box list asks for the image now and finds none; a build that ends has it read again.
  assert.equal(await w.image.listImage(), null);
  assert.equal(await w.image.buildable(), true);
  const made = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([made.state, made.reason], ["done", null], w.logs.join("\n"));
  const runs = w.podmanRuns();
  assert.deepEqual(
    runs.filter((r) => r[0] === "build").map((r) => r.find((a) => a.startsWith("--tag="))),
    [`--tag=${BOX_IMAGE}`, `--tag=${ownImageName(OWN)}`],
  );
  assert.equal(boxRuns(runs)[0]!.at(-1), ownImageName(OWN));
  assert.equal(await w.image.listImage(), ownImageName(OWN));
  // With the plugin's image there, an own Containerfile that cannot be used is not buildable.
  const broken = world({ containerfile: "FROM scratch\n" }, true);
  assert.equal(await broken.image.buildable(), false);
});

test("B28 B76 box mode: the own Containerfile is read through the helper container, for the list at most every 30 seconds", async () => {
  const w = world({ containerfile: OWN }, true);
  const reads = () => w.podmanRuns().filter((r) => r.includes("--rm")).length;
  w.podmanRuns();
  const job = await w.build();
  assert.deepEqual([job?.state, job?.reason], ["done", null], w.logs.join("\n"));
  assert.equal(await w.image.listImage(), ownImageName(OWN));
  assert.equal(await w.image.listImage(), ownImageName(OWN));
  assert.equal(reads(), 2, "the build's own, then one for the clean-up after it and both lists");
  assert.equal(readFileSync(join(w.dataDir, "box-image", "own", "Containerfile"), "utf8"), OWN);
});

test("B238 box mode: a read of the own Containerfile that Podman did not end in time is not kept for the list", async () => {
  const w = world({ containerfile: OWN }, true);
  const podman = w.command.podman.bind(w.command);
  w.command.podman = async (argv, limits) =>
    argv.includes("--rm") ? { ok: false, kind: "timeout", reason: logLine`timeout` } : podman(argv, limits);
  assert.equal(await w.image.listImage(), null);
  assert.equal(await w.image.buildable(), "late");
  w.command.podman = podman;
  assert.equal(await w.image.listImage(), ownImageName(OWN));
});

/** Podman lists one box, on an image that is none of the plugin's. */
function oneBox(w: ReturnType<typeof world>): void {
  const container = {
    Names: [containerName("web")],
    Labels: { [BOX_LABEL]: "web" },
    State: "running",
    ImageID: "f".repeat(64),
  };
  writeFileSync(join(w.run, "podman-ps.json"), JSON.stringify([container]));
}

/** The list while the own Containerfile cannot be read (`why` in the log), then once it was read and is not usable. */
async function unreadThenUnusable(boxMode: boolean, why: string): Promise<void> {
  const w = world({ containerfile: OWN }, boxMode);
  const path = w.files.AGENTBOX_BOX_CONTAINERFILE!;
  const container = (name: string, id: string) => ({
    Names: [containerName(name)],
    Labels: { [BOX_LABEL]: name },
    State: "running",
    ImageID: id,
  });
  writeFileSync(
    join(w.run, "podman-ps.json"),
    JSON.stringify([container("web", fixtureImageId(BOX_IMAGE, 1)), container("api", "f".repeat(64))]),
  );
  const list = async () => {
    w.ownFiles.forgetList();
    const { available, boxes } = await w.list.read();
    return available && boxes.map((box) => box.imageCurrent);
  };
  chmodSync(path, 0);
  assert.deepEqual(await list(), [true, true]);
  assert.deepEqual(await list(), [true, true]);
  assert.deepEqual(w.logs, [`box list: the box image could not be read (own Containerfile ${path} ${why})`]);

  // Read and not usable is known: no box is up to date.
  chmodSync(path, 0o644);
  writeFileSync(path, "FROM scratch\n");
  assert.deepEqual(await list(), [false, false]);
  // So is an image that is not there, whatever the file says.
  chmodSync(path, 0);
  rmSync(join(w.run, "podman-images"));
  assert.deepEqual(await list(), [false, false]);
  assert.equal(w.logs.length, 1, w.logs.join("\n"));
}

test("B28 B76: an own Containerfile that is not there, or whose folder is closed, makes no box out of date either; one behind a link does", async () => {
  const w = world({ containerfile: OWN });
  const path = w.files.AGENTBOX_BOX_CONTAINERFILE!;
  oneBox(w);
  const current = async () => (await w.list.read()).boxes.map((box) => box.imageCurrent);
  assert.deepEqual(await current(), [false], "its image is not the own one's");
  renameSync(path, `${path}~`);
  assert.deepEqual(await current(), [true]);
  symlinkSync(`${path}~`, path);
  assert.deepEqual(await current(), [false]);
  rmSync(path);
  renameSync(`${path}~`, path);
  chmodSync(w.etc, 0);
  try {
    assert.deepEqual(await current(), [true]);
  } finally {
    chmodSync(w.etc, 0o755);
  }
  assert.deepEqual(
    w.logs,
    ["is not there", "cannot be checked (EACCES)"].map(
      (why) => `box list: the box image could not be read (own Containerfile ${path} ${why})`,
    ),
  );
});

test("B28 B76 box mode: once a build has made the plugin's image, the box list reads the own Containerfile with it, and the log tells of no failed read", async () => {
  const w = world({ containerfile: OWN }, true);
  oneBox(w);
  rmSync(join(w.run, "podman-images"));
  const current = async () => (await w.list.read()).boxes.map((box) => box.imageCurrent);
  // Read while the image that reads it is not there, as after an update of the plugin.
  assert.deepEqual(await current(), [false]);
  const podman = w.command.podman.bind(w.command);
  let during: boolean[] = [];
  w.command.podman = async (argv, limits) => {
    if (argv[0] === "build" && argv.some((arg) => arg.startsWith("--build-arg="))) during = await current();
    return podman(argv, limits);
  };
  assert.equal((await w.build())?.state, "done");
  assert.deepEqual(during, [false], "the image with the own additions is still to be made");
  assert.deepEqual(w.logs, ["box image: build: done"]);
});

test("B28 B76: an own Containerfile that cannot be read just now makes no box out of date, and the log says so once; one that was read and is not usable does", () =>
  unreadThenUnusable(false, "cannot be read"));

test("B28 B76 box mode: a helper container that cannot read the own Containerfile makes no box out of date, and the log says so once", () =>
  unreadThenUnusable(true, "the helper container could not read it (exit 1)"));

/*
 * B95: the admin's rules per box (`server/project-rules.ts`, invariant B35): a folder the daemon's environment names
 * (`AGENTBOX_BOX_PROJECT_RULES`), a subfolder per box named as the box.
 */

const SETTINGS = '{"enabledPlugins":{"tools@market":false}}\n';
/** The subfolder of the box `box` in `w.rules`, with `files` (a name ending in `/` is a folder), 0644 and 0755. */
function rulesOf(w: ReturnType<typeof world>, box: string, files: Record<string, string>): string {
  const folder = join(w.rules, box);
  mkdirSync(folder, { mode: 0o755 });
  for (const [name, text] of Object.entries(files)) {
    const path = join(folder, name);
    if (name.endsWith("/")) mkdirSync(path, { mode: 0o755, recursive: true });
    else {
      mkdirSync(join(path, ".."), { mode: 0o755, recursive: true });
      writeFileSync(path, text, { mode: 0o644 });
    }
  }
  return folder;
}
const ROLE = {
  "managed-settings.json": SETTINGS,
  "CLAUDE.md": "# Role\n",
  ".claude/skills/send/SKILL.md": "---\nname: send\n---\n",
  "hooks/approve.sh": "#!/bin/sh\nexit 2\n",
  "bin/send": "#!/bin/sh\n",
  "codex-skills/send/SKILL.md": "---\nname: send\n---\n",
};

test("B95 B35: box a with a subfolder gets its parts read-only after the rules for every box, box b without one gets none of it", async () => {
  const w = world({ claude: CLAUDE, codex: CODEX, rules: true });
  const a = rulesOf(w, "a", ROLE);
  w.project("a");
  w.project("b");
  w.podmanRuns();
  const global = [
    `--volume=${w.files.AGENTBOX_BOX_CLAUDE_SETTINGS!}:/etc/claude-code/managed-settings.json:ro`,
    `--volume=${w.files.AGENTBOX_BOX_CODEX_REQUIREMENTS!}:/etc/codex/requirements.toml:ro`,
  ];
  const own = [
    `--volume=${join(a, ".claude")}:/etc/claude-code/.claude:ro`,
    `--volume=${join(a, "CLAUDE.md")}:/etc/claude-code/CLAUDE.md:ro`,
    `--volume=${join(a, "bin")}:/etc/claude-code/bin:ro`,
    `--volume=${join(a, "codex-skills")}:/etc/codex/skills:ro`,
    `--volume=${join(a, "hooks")}:/etc/claude-code/hooks:ro`,
    `--volume=${join(a, "managed-settings.json")}:/etc/claude-code/managed-settings.d/50-a.json:ro`,
  ];
  const madeA = await w.act({ action: "new", name: "a", project: "prj_a" });
  assert.deepEqual([madeA.state, madeA.reason], ["done", null], w.logs.join("\n"));
  const runA = boxRuns(w.podmanRuns())[0]!;
  assert.deepEqual(volumes(runA).slice(-8), [...global, ...own]);
  assert.ok(
    runA.some((arg) => arg.startsWith("--env=PREVIEW_URL=")),
    "box a keeps its preview",
  );

  const madeB = await w.act({ action: "new", name: "b", project: "prj_b" });
  assert.deepEqual([madeB.state, madeB.reason], ["done", null], w.logs.join("\n"));
  const runB = boxRuns(w.podmanRuns())[0]!;
  assert.deepEqual(volumes(runB).slice(-2), global);
  assert.ok(!volumes(runB).some((v) => v.includes(w.rules)), "nothing of the rules folder in box b");

  // Set Up Again mounts them too.
  assert.equal((await w.act({ action: "renew", name: "a" })).state, "done");
  assert.deepEqual(volumes(boxRuns(w.podmanRuns())[0]!).slice(-8), [...global, ...own]);
});

test("B95 B35: a no-preview file in a box's subfolder makes the box without preview: no PREVIEW_URL, no --publish, no label", async () => {
  // However many it would get (B197).
  for (const previews of [1, 5]) {
    const w = world({ rules: true, previews });
    rulesOf(w, "quiet", { "no-preview": "" });
    w.project("quiet");
    w.podmanRuns();
    for (const request of [
      { action: "new", name: "quiet", project: "prj_quiet" },
      { action: "renew", name: "quiet" },
    ]) {
      const made = await w.act(request);
      assert.deepEqual([made.state, made.reason], ["done", null], w.logs.join("\n"));
      const run = boxRuns(w.podmanRuns())[0]!;
      assert.deepEqual(
        run.filter((a) => /PREVIEW_URL|--publish|preview-port/.test(a)),
        [],
      );
      assert.ok(!volumes(run).some((v) => v.includes(w.rules)), "no-preview is mounted nowhere");
    }
  }
});

test("B95 B35: a box name is a path part only as the box's name pattern allows it, never .. or a /", () => {
  assert.equal(projectRulesFolder("/etc/rules", "web-1"), "/etc/rules/web-1");
  for (const name of ["..", ".", "a/b", "../x", "", "A", "a.b"]) {
    assert.equal(projectRulesFolder("/etc/rules", name), null, name);
    assert.throws(
      () => podmanProjectRulesReadArgv("/etc/rules", name, { entries: 1, bytes: 1, settingsBytes: 1 }),
      name,
    );
    assert.throws(() => podmanProjectRulesCopyArgv("/etc/rules", name, "/run/p/proxy-ca"), name);
  }
});

test("B95 B35: a rules folder or subfolder that breaks a rule starts nothing; the log names only the path and why", async () => {
  const cases: Array<{ what: string; make(w: ReturnType<typeof world>): NodeJS.ProcessEnv | void; why: string }> = [
    {
      what: "the folder is a link",
      make: (w) => {
        const link = join(w.etc, "rules-link");
        symlinkSync(w.rules, link);
        return { AGENTBOX_BOX_PROJECT_RULES: link };
      },
      why: "is not a folder reached without links",
    },
    {
      what: "the folder group writable",
      make: (w) => chmodSync(w.rules, 0o775),
      why: "is writable by group or others",
    },
    {
      what: "a folder above writable",
      make: (w) => {
        const open = join(w.etc, "open");
        mkdirSync(join(open, "rules"), { recursive: true });
        chmodSync(open, 0o777);
        return { AGENTBOX_BOX_PROJECT_RULES: join(open, "rules") };
      },
      why: "is writable by group or others",
    },
    {
      what: "in PASEO_HOME",
      make: (w) => {
        mkdirSync(join(w.paseoHome, "rules"));
        return { AGENTBOX_BOX_PROJECT_RULES: join(w.paseoHome, "rules") };
      },
      why: "lies in Paseo's home or the plugin's data folder",
    },
    {
      // Box mode's data roots without its box homes' folder: box mode the plugin refuses (BM34), which reads nothing.
      what: "in a data root of box mode without a box homes' folder",
      make: (w) => {
        mkdirSync(join(w.root, "code", "rules"));
        return {
          AGENTBOX_BOX_PROJECT_RULES: join(w.root, "code", "rules"),
          BOX_MODE_GIT_ROOTS: join(w.root, "code"),
        };
      },
      why: "Box mode runs without a box homes' folder",
    },
    {
      what: "a file in the subfolder group writable",
      make: (w) => chmodSync(join(w.rules, "web", "CLAUDE.md"), 0o664),
      why: "is writable by group or others",
    },
    {
      what: "a link in the subfolder",
      make: (w) => symlinkSync(join(w.rules, "web", "CLAUDE.md"), join(w.rules, "web", "hooks", "link")),
      why: "is neither a file nor a folder",
    },
    {
      what: "a file the box cannot read",
      make: (w) => chmodSync(join(w.rules, "web", "CLAUDE.md"), 0o600),
      why: "is not readable by others, as the box reads it",
    },
    {
      what: "an entry that is no part",
      make: (w) => writeFileSync(join(w.rules, "web", "settings.json"), "{}", { mode: 0o644 }),
      why: "holds settings.json, which is none of the parts a box gets",
    },
    {
      what: "a part of the other kind",
      make: (w) => mkdirSync(join(w.rules, "web", "CLAUDE.md.d", "x"), { recursive: true }),
      why: "holds CLAUDE.md.d",
    },
    {
      what: "settings that are no JSON object",
      make: (w) => writeFileSync(join(w.rules, "web", "managed-settings.json"), "[1]"),
      why: "managed-settings.json is not a JSON object",
    },
    {
      what: "too many entries",
      make: (w) => {
        for (let i = 0; i < 256; i++) writeFileSync(join(w.rules, "web", "hooks", `h${i}`), "", { mode: 0o644 });
      },
      why: "holds more than 256 entries",
    },
  ];
  for (const { what, make, why } of cases) {
    // Box mode's variables only where a case sets them: the plugin checks the folder itself here.
    const w = world({ claude: CLAUDE, rules: true });
    rulesOf(w, "web", { "CLAUDE.md": "# Role\n", "hooks/": "", "managed-settings.json": SETTINGS });
    const env = { ...w.files, PASEO_HOME: w.paseoHome, ...(make(w) ?? {}) };
    const rules = new ProjectRules({
      command: w.command,
      daemonEnv: env,
      profile: hostProfile(env),
      dataDir: w.dataDir,
    });
    const read = await rules.read("web", Deadline.start(30_000), null);
    assert.ok(!read.ok, what);
    assert.ok(String(read.detail).includes(why), `${what}: ${String(read.detail)}`);
  }
  // Through Create Box: nothing runs, the job fails with the fixed reason, the log names the variable and the path.
  const w = world({ claude: CLAUDE, rules: true });
  rulesOf(w, "web", { "CLAUDE.md": "# Role\n" });
  chmodSync(join(w.rules, "web", "CLAUDE.md"), 0o666);
  w.project("web");
  w.podmanRuns();
  const refused = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([refused.state, refused.reason], ["failed", OWN_RULES_INVALID]);
  assert.deepEqual(boxRuns(w.podmanRuns()), []);
  assert.ok(
    w.logs.some((l) => l.includes("AGENTBOX_BOX_PROJECT_RULES") && l.includes(join(w.rules, "web"))),
    w.logs.join("\n"),
  );
  // A box without a subfolder is made as before.
  w.project("api");
  assert.equal((await w.act({ action: "new", name: "api", project: "prj_api" })).state, "done");
});

test("B95 B35 box mode: a helper lists the box's subfolder as the host user, another copies it; the box mounts the copy read-only", async () => {
  const w = world({ claude: CLAUDE, rules: true }, true);
  rulesOf(w, "web", { "CLAUDE.md": "# Role\n", "managed-settings.json": SETTINGS, "bin/send": "#!/bin/sh\n" });
  chmodSync(join(w.rules, "web", "bin", "send"), 0o755);
  w.project("web");
  w.podmanRuns();
  const made = await w.act({ action: "new", name: "web", project: "prj_web" });
  assert.deepEqual([made.state, made.reason], ["done", null], w.logs.join("\n"));
  const folder = join(w.root, "sock", "proxy-ca");
  const runs = w.podmanRuns();
  const helpers = runs.filter((r) => r.includes("--rm"));
  assert.deepEqual(helpers.at(-3), [
    ...podmanProjectRulesReadArgv(w.rules, "web", { entries: 256, bytes: 1024 * 1024, settingsBytes: 64 * 1024 }),
  ]);
  assert.deepEqual(helpers.at(-2), [...podmanProjectRulesCopyArgv(w.rules, "web", folder)]);
  const copies = readdirSync(join(folder, "project-rules"));
  // After the box runs, the prune helper keeps its copy alone.
  assert.deepEqual(helpers.at(-1), [...podmanProjectRulesPruneArgv("web", folder, copies[0]!)]);
  assert.equal(copies.length, 1);
  const copy = join(folder, "project-rules", copies[0]!);
  assert.equal(readFileSync(join(copy, "CLAUDE.md"), "utf8"), "# Role\n");
  assert.equal(statSync(join(copy, "bin", "send")).mode & 0o777, 0o755);
  assert.equal(statSync(join(copy, "CLAUDE.md")).mode & 0o777, 0o644);
  assert.deepEqual(volumes(boxRuns(runs)[0]!).slice(-4), [
    `--volume=${join(folder, "claude-managed-settings.json")}:/etc/claude-code/managed-settings.json:ro`,
    `--volume=${join(copy, "CLAUDE.md")}:/etc/claude-code/CLAUDE.md:ro`,
    `--volume=${join(copy, "bin")}:/etc/claude-code/bin:ro`,
    `--volume=${join(copy, "managed-settings.json")}:/etc/claude-code/managed-settings.d/50-web.json:ro`,
  ]);

  // A file group or others may write: the helper refuses, nothing is copied, the box is left as it was.
  chmodSync(join(w.rules, "web", "CLAUDE.md"), 0o666);
  const renewed = await w.act({ action: "renew", name: "web" });
  assert.deepEqual([renewed.state, renewed.reason], ["failed", OWN_RULES_INVALID]);
  const after = w.podmanRuns();
  assert.deepEqual(boxRuns(after), []);
  assert.ok(!after.some((r) => r[0] === "rm"), "the box stays");
  assert.deepEqual(readdirSync(join(folder, "project-rules")), copies);
  assert.ok(
    w.logs.some((l) => l.includes("holds something group or others may write")),
    w.logs.join("\n"),
  );

  // Set Up Again that fails at `rename`, twice: the box still runs on its copy, which stays; once a box runs on a new
  // copy, only that copy is kept.
  chmodSync(join(w.rules, "web", "CLAUDE.md"), 0o644);
  writeFileSync(join(w.run, "podman-fail"), "rename\n");
  for (let i = 0; i < 2; i++) assert.equal((await w.act({ action: "renew", name: "web" })).state, "refused");
  assert.ok(readdirSync(join(folder, "project-rules")).includes(copies[0]!), "the running box's copy is gone");
  assert.equal(readdirSync(join(folder, "project-rules")).length, 3);
  writeFileSync(join(w.run, "podman-fail"), "");
  w.podmanRuns();
  assert.equal((await w.act({ action: "renew", name: "web" })).state, "done");
  const kept = readdirSync(join(folder, "project-rules"));
  assert.equal(kept.length, 1);
  assert.ok(volumes(boxRuns(w.podmanRuns())[0]!).some((v) => v.includes(join(folder, "project-rules", kept[0]!))));
});

test("B95 B35 box mode: a rules folder or subfolder the host user cannot read whole refuses, never counts as no rules", async () => {
  for (const [what, closed] of [
    ["the folder", (w: ReturnType<typeof world>) => w.rules],
    ["the subfolder", (w: ReturnType<typeof world>) => join(w.rules, "web")],
    ["a folder in it", (w: ReturnType<typeof world>) => join(w.rules, "web", "hooks")],
  ] as const) {
    const w = world({ rules: true }, true);
    rulesOf(w, "web", { "CLAUDE.md": "# Role\n", "hooks/": "" });
    chmodSync(closed(w), 0o000);
    w.project("web");
    try {
      const made = await w.act({ action: "new", name: "web", project: "prj_web" });
      assert.deepEqual([made.state, made.reason], ["failed", OWN_RULES_INVALID], what);
      assert.ok(
        w.logs.some((l) => l.includes("cannot be read whole by the host user")),
        `${what}: ${w.logs.join("\n")}`,
      );
    } finally {
      chmodSync(closed(w), 0o755);
    }
  }
});
