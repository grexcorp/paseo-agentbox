import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BOX_IMAGE,
  BoxImage,
  CONTAINERFILE,
  IMAGE_CHECK_TIMEOUT_MS,
  ownImageName,
  TARGET_UNREAD,
} from "../server/box-image";
import { BoxCommand } from "../server/box-command";
import { BOX_IMAGES_FILE } from "../server/box-image-store";
import { adminNames, languagesContainerfile } from "../server/box-languages";
import { Boxes } from "../server/boxes";
import { DataFolder } from "../server/data-dir";
import { hostProfile } from "../server/host-profile";
import { Lifetime } from "../server/lifetime";
import { outside } from "../server/log-text";
import { OWN_LIST_CACHE_MS } from "../server/own-files";

import { LANGUAGES_BUILD_FAILED, LANGUAGES_UNREAD, OWN_RULES_INVALID, type BoxAction } from "../shared/box-actions";
import { boxImageSchema, IMAGE_BUILD_TIMEOUT_MS, type BoxImageLine } from "../shared/box-image";
import type { BoxLanguage } from "../shared/box-languages";
import { NO_BOX } from "../shared/box-record";
import { agreeToBuilds, fixtureImageId, nodeFolder, notes, NO_UNIT, podmanFolder } from "./box-fixtures";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";

/*
 * The languages' layer of the box image (B53, `BoxImage.target`) at the boxes' one interface, with
 * test/fixtures/podman.mjs as `podman`: which images are built in which order, which one boxes start from, and what
 * becomes of all that while the choice can't be read. The stand-in copies a Containerfile and notes a tag, so nothing
 * here says that a download or a language server works.
 */

const TAG = BOX_IMAGE.slice(BOX_IMAGE.lastIndexOf(":") + 1);
const OWN = "ARG BOX_IMAGE\nFROM ${BOX_IMAGE}\nRUN true\n";
/** The name of the image with `languages`: the plugin's tag and the hash of its Containerfile's text. */
const named = (languages: readonly BoxLanguage[], text = languagesContainerfile(languages)) =>
  `localhost/paseo-agentbox-box-languages:${TAG}-${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
const all = { ask: "updateAll" } as const;

/** What a read of the choice gives: the languages, null while they can't be read, or a promise. */
type Choice = readonly BoxLanguage[] | null | Promise<readonly BoxLanguage[] | null>;

/**
 * A host with Podman's stand-in and the plugin's image, whose boxes are listed as they are made; `start` starts the
 * plugin's boxes anew on the same data. `h.choice` is what the settings say of the languages; undefined: no such option.
 */
function host(
  languages: Choice | undefined,
  { containerfile, claude, boxMode = false }: { containerfile?: string; claude?: unknown; boxMode?: boolean } = {},
) {
  const root = tempDir("av-languages-");
  const [run, etc, dataDir, code] = ["run", "etc", "data", "code"].map((name) => join(root, name)) as [
    string,
    string,
    string,
    string,
  ];
  for (const dir of [run, etc, code, join(root, "home"), join(root, "box-homes"), join(root, "paseo", "uploads")])
    mkdirSync(dir, { recursive: true });
  const says = (file: string, text: string) => writeFileSync(join(run, file), text);
  says("podman-images", `${BOX_IMAGE}\n`);
  says("podman-ps.json", "live");
  if (containerfile !== undefined) writeFileSync(join(etc, "Containerfile"), containerfile, { mode: 0o644 });
  const settings = join(etc, "managed-settings.json");
  const saysAdmin = (text: string) => writeFileSync(settings, text, { mode: 0o644 });
  if (claude !== undefined) saysAdmin(JSON.stringify(claude));
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${podmanFolder()}:${nodeFolder()}`,
    XDG_RUNTIME_DIR: run,
    HOME: boxMode ? join(root, "paseo") : join(root, "home"),
    PASEO_HOME: join(root, "paseo"),
    ...(containerfile === undefined ? {} : { AGENTBOX_BOX_CONTAINERFILE: join(etc, "Containerfile") }),
    ...(claude === undefined ? {} : { AGENTBOX_BOX_CLAUDE_SETTINGS: settings }),
    ...(boxMode
      ? {
          AGENTBOX_BOX_HOMES: join(root, "box-homes"),
          BOX_MODE_GIT_ROOTS: `${code}\n`,
          CONTAINER_HOST: `unix://${join(root, "sock", "podman.sock")}`,
        }
      : {}),
  };
  agreeToBuilds(dataDir);
  let choice = languages;
  const h = {
    get choice() {
      return choice;
    },
    /** Saves the choice, as the app does: the plugin hears of it. */
    set choice(saved) {
      choice = saved;
      p.boxes.settingsChanged();
    },
    /** Asked at each read of the choice, before `choice`. */ read: () => undefined as Choice | undefined,
  };
  const logs: string[] = [];
  const start = () => {
    const time = manualClock({ wall: Date.now() });
    const lifetime = new Lifetime({ clock: time.clock });
    const boxes = new Boxes({
      data: new DataFolder(dataDir, lifetime),
      daemonEnv,
      profile: hostProfile(daemonEnv),
      lifetime,
      caFile: async () => null,
      ...(languages === undefined ? {} : { languages: async () => (h.read() ?? h.choice!) as Awaited<Choice> }),
      log: (line) => logs.push(line),
      cgroup: async () => NO_UNIT,
      now: () => time.clock.wall().getTime(),
    });
    return { boxes, time, lifetime };
  };
  let p = start();
  const projects: Array<{ id: string; rootPath: string }> = [];
  let seen = 0;
  const w = {
    h,
    run,
    dataDir,
    daemonEnv,
    logs,
    says,
    settings,
    /** Writes the admin's Claude settings, and lets the time pass for which box mode keeps them for the list. */
    admin(text: string | null) {
      if (text === null) rmSync(settings);
      else saysAdmin(text);
      p.time.advance(OWN_LIST_CACHE_MS);
    },
    get boxes() {
      return p.boxes;
    },
    get time() {
      return p.time;
    },
    get lifetime() {
      return p.lifetime;
    },
    /** The plugin ends and starts again. */
    restart() {
      p.lifetime.begin();
      p = start();
    },
    folder: (name: string) => join(code, name),
    act(action: BoxAction, name: string) {
      const rootPath = w.folder(name);
      mkdirSync(rootPath, { recursive: true });
      projects.push({ id: `prj_${name}`, rootPath });
      const more = action === "new" ? { project: `prj_${name}` } : {};
      assert.deepEqual(
        p.boxes.act({ action, name, ...more }, async () => projects),
        { ok: true },
      );
    },
    /** The job of `action` on the box `name`, once it has ended. */
    async job(action: BoxAction, name: string) {
      w.act(action, name);
      await p.boxes.settled();
      const job = (await p.boxes.answer()).jobs.find((j) => j.name === name);
      return [job?.state, job?.reason];
    },
    async build() {
      assert.deepEqual(p.boxes.buildImage(), { ok: true });
      await p.boxes.settled();
      const job = p.boxes.image.job();
      return [job?.state, job?.reason];
    },
    /** Podman's runs since the last look. */
    runs(): string[][] {
      const every = notes<{ argv: string[] }>(join(run, "podman-runs")).map(({ argv }) => argv);
      const fresh = every.slice(seen);
      seen = every.length;
      return fresh;
    },
    /** The tags of the builds since the last look. */
    built: () => tagsOf(w.runs()),
    /** The image each box runs from, by the stand-in's list. */
    async from(name: string) {
      const made = notes<{ name: string; image: string }>(join(run, "podman-containers")).find(
        (container) => container.name === `paseo-agentbox-${name}`,
      );
      return made?.image;
    },
    /** The id of the image that has `name` now. */
    id(name: string) {
      const lines = readFileSync(join(run, "podman-images"), "utf8").split("\n").filter(Boolean);
      return fixtureImageId(name, lines.lastIndexOf(name));
    },
    there: (id: string) =>
      !(existsSync(join(run, "podman-removed")) ? readFileSync(join(run, "podman-removed"), "utf8") : "").includes(id),
    /** Whether each box runs from the image boxes start from now. */
    async current() {
      const { available, boxes } = await p.boxes.answer();
      assert.equal(available, true, logs.join("\n"));
      return Object.fromEntries(boxes.map(({ name, imageCurrent }) => [name, imageCurrent]));
    },
  };
  return w;
}

const tagsOf = (runs: string[][]) =>
  runs.filter(([what]) => what === "build").map((argv) => argv.find((a) => a.startsWith("--tag="))!.slice(6));

test("B53: a build makes the plugin's image, the languages on it and the own image on those, in that order and with fixed arguments, and one first container, of the last", async () => {
  const w = host(["go", "python"], { containerfile: OWN });
  assert.deepEqual(await w.build(), ["done", null], w.logs.join("\n"));
  const languages = named(["python", "go"]);
  const own = ownImageName(OWN, languages);
  const folder = join(w.dataDir, "box-image");
  const layer = (kind: string, base: string, tag: string) => [
    "build",
    "--no-cache",
    "--pull=missing",
    `--file=${join(folder, kind, "Containerfile")}`,
    `--build-arg=BOX_IMAGE=${base}`,
    `--tag=${tag}`,
    join(folder, kind),
  ];
  assert.deepEqual(
    w.runs().filter(([what]) => what === "build"),
    [
      ["build", "--no-cache", "--pull=newer", `--file=${join(folder, "Containerfile")}`, `--tag=${BOX_IMAGE}`, folder],
      layer("languages", BOX_IMAGE, languages),
      layer("own", languages, own),
    ],
  );
  assert.equal(readFileSync(join(folder, "Containerfile"), "utf8"), CONTAINERFILE);
  assert.equal(
    readFileSync(join(folder, "languages", "Containerfile"), "utf8"),
    languagesContainerfile(["python", "go"]),
  );
  const first = notes<{ argv: string[] }>(join(w.run, "podman-upkeep")).filter(({ argv }) => argv[0] === "run");
  assert.deepEqual(
    first.map(({ argv }) => argv.at(-1)),
    [own],
  );
  assert.deepEqual(w.logs, ["box image: build: done"]);
});

test("B53: a box is never started from the plugin's image while the one with the languages is not built: Create Box builds it, and until then the line says there is no image", async () => {
  const w = host(["go"]);
  assert.equal((await w.boxes.answer()).image?.present, false);
  assert.deepEqual(await w.job("new", "web"), ["done", null], w.logs.join("\n"));
  const go = named(["go"]);
  const runs = w.runs();
  assert.deepEqual(tagsOf(runs), [BOX_IMAGE, go]);
  assert.equal(runs.find((argv) => argv[0] === "run" && argv[1] === "--detach")?.at(-1), go);
  assert.equal(await w.from("web"), w.id(go));
  assert.equal((await w.boxes.answer()).image?.present, true);
  assert.deepEqual(await w.current(), { web: true });
});

test("B53: another choice makes the boxes out of date and builds or starts nothing, also one made while a build runs", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  w.runs();
  w.h.choice = ["go", "rust"];
  assert.deepEqual(await w.current(), { web: false });
  assert.deepEqual(
    w.runs().filter(([what]) => what !== "ps" && what !== "image" && what !== "container"),
    [],
  );
  // The build takes the one choice it read; the box made of it is out of date again.
  w.says("podman-build", "gate");
  w.act("renew", "web");
  await until(() => w.runs().some(([what]) => what === "build"), "the build began");
  w.h.choice = [];
  w.says("podman-build-go", "");
  await w.boxes.settled();
  const both = named(["go", "rust"]);
  assert.equal(await w.from("web"), w.id(both), w.logs.join("\n"));
  assert.deepEqual(await w.current(), { web: false });
});

test("B53 B214: the languages' old images go once no box uses them, the one an own image is built on stays with it, and one that is not the plugin's stays", async () => {
  const w = host(["go"], { containerfile: OWN });
  const foreign = "f".repeat(64);
  w.says("podman-foreign", JSON.stringify([{ Id: foreign, Names: ["localhost/other:1"], Created: 1 }]));
  await w.job("new", "web");
  const go = w.id(named(["go"]));
  const ownOnGo = w.id(ownImageName(OWN, named(["go"])));
  assert.deepEqual([w.there(go), w.there(ownOnGo)], [true, true], "the one below stays with the own image");
  w.h.choice = ["rust"];
  assert.deepEqual(await w.job("renew", "web"), ["done", null], w.logs.join("\n"));
  const rust = w.id(named(["rust"]));
  assert.deepEqual([w.there(go), w.there(ownOnGo), w.there(rust)], [false, false, true]);
  w.h.choice = [];
  assert.deepEqual(await w.job("renew", "web"), ["done", null], w.logs.join("\n"));
  assert.deepEqual([w.there(rust), w.there(foreign)], [false, true]);
  assert.deepEqual(await w.current(), { web: true });
});

test("B53: a build of the languages that fails ends with its own fixed reason, builds nothing after it and leaves the box and its image; the log names the step and why", async () => {
  const w = host([], { containerfile: OWN });
  await w.job("new", "web");
  const before = await w.from("web");
  w.runs();
  w.h.choice = ["csharp"];
  w.says("podman-build", "fail-languages");
  w.says("podman-build-prints", "STEP 5/9: RUN set -eu\nC#: .NET 11 needs an x86-64-v2 processor\n");
  w.says("podman-error", 'Error: building at STEP "RUN set -eu": exit status 1\n');
  assert.deepEqual(await w.job("renew", "web"), ["failed", LANGUAGES_BUILD_FAILED]);
  assert.deepEqual(w.built(), [BOX_IMAGE, named(["csharp"])]);
  assert.equal(await w.from("web"), before);
  const line = w.logs.find((said) => said.startsWith("box image: build: failed")) ?? "";
  assert.match(line, /\(languages image: step 5\/9 RUN, exit 125: .*x86-64-v2 processor/);
  assert.deepEqual([w.boxes.image.job()?.state, w.boxes.image.job()?.reason], ["failed", LANGUAGES_BUILD_FAILED]);
});

test("B53: without a language Podman gets the same calls in the same order as without the setting, with and without an own Containerfile, in and out of box mode", async () => {
  for (const boxMode of [false, true])
    for (const containerfile of [undefined, OWN]) {
      const [without, none] = await Promise.all(
        [undefined, []].map(async (languages) => {
          const w = host(languages, { boxMode, ...(containerfile === undefined ? {} : { containerfile }) });
          assert.deepEqual(await w.build(), ["done", null], w.logs.join("\n"));
          w.act("new", "web");
          await w.boxes.settled();
          const line = await w.boxes.image.read();
          assert.equal(line?.present, true);
          assert.equal(typeof (await w.boxes.image.currentId()), "string");
          assert.ok((await w.from("web")) !== undefined, w.logs.join("\n"));
          const runs = w.runs();
          const own = containerfile === undefined ? [] : [ownImageName(OWN)];
          const exists = [BOX_IMAGE, ...own].map((image) => `image ${image}`);
          if (!boxMode)
            assert.deepEqual(
              runs.map(([what, ...argv]) => (what === "image" ? `image ${argv[1]}` : what)),
              ["build", ...own.map(() => "build"), ...exists, "unshare", "run", "exec", ...exists],
            );
          const text = JSON.stringify([line.own, runs, notes(join(w.run, "podman-upkeep"))]);
          // The host's own folder, the names made from it and the run's id differ, and nothing else may.
          const root = w.run.slice(0, -4);
          return text
            .replaceAll(root, "/host")
            .replaceAll(root.replaceAll(/[^A-Za-z0-9]/g, "-"), "-host")
            .replaceAll(/paseo\/worktrees\/[0-9a-z]+/g, "worktrees")
            .replaceAll(/paseo-agentbox\.run=[0-9a-f-]+/g, "run");
        }),
      );
      assert.equal(none, without, `box mode ${boxMode}, own Containerfile ${containerfile !== undefined}`);
    }
});

test("B53: while the choice can't be read, a host that never chose a language makes a box from the image that is there, sets one up again and builds nothing, also with an own Containerfile", async () => {
  for (const containerfile of [undefined, OWN]) {
    const w = host([], containerfile === undefined ? {} : { containerfile });
    if (containerfile !== undefined) await w.build();
    w.runs();
    w.h.choice = null;
    assert.deepEqual(await w.job("new", "web"), ["done", null], w.logs.join("\n"));
    assert.deepEqual(await w.job("renew", "web"), ["done", null], w.logs.join("\n"));
    assert.deepEqual(w.built(), []);
    const image = containerfile === undefined ? BOX_IMAGE : ownImageName(OWN);
    assert.equal(await w.from("web"), w.id(image));
    assert.equal((await w.boxes.answer()).image?.present, true);
  }
});

test("B53: while the choice can't be read, a new box, a missing one and Set Up Again take the image of the last finished build, with the languages, also after a restart and a plugin update, and nothing is built", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  const go = named(["go"]);
  w.runs();
  w.h.choice = null;
  w.restart();
  for (const [action, name] of [
    ["new", "api"],
    ["renew", "web"],
    ["renew", "api"],
  ] as const) {
    assert.deepEqual(await w.job(action, name), ["done", null], w.logs.join("\n"));
    assert.equal(await w.from(name), w.id(go), `${action} ${name}`);
  }
  assert.ok(w.logs.includes("box image: the chosen languages could not be read; the image of the last build is taken"));
  // As after an update of the plugin: the image of its version is not there yet, the one of the version before is.
  const old = named(["go"]).replace(TAG, "0.9.0");
  w.says("podman-images", `${old}\n`);
  const note = join(w.dataDir, BOX_IMAGES_FILE);
  writeFileSync(note, readFileSync(note, "utf8").replace(go, old));
  w.restart();
  assert.deepEqual(await w.job("new", "docs"), ["done", null], w.logs.join("\n"));
  assert.equal(await w.from("docs"), w.id(old));
  assert.deepEqual(w.built(), []);
});

test("B53: a host whose first build with languages did not end gives no box the plugin's image alone: while the choice can't be read, that one box ends with its fixed reason and without a build", async () => {
  const w = host(["go"]);
  w.says("podman-build", "fail-languages");
  assert.deepEqual(await w.build(), ["failed", LANGUAGES_BUILD_FAILED]);
  rmSync(join(w.run, "podman-build"));
  w.h.choice = null;
  w.restart();
  w.runs();
  assert.equal((await w.boxes.answer()).image?.present, false);
  assert.deepEqual(await w.job("new", "web"), ["failed", LANGUAGES_UNREAD]);
  assert.deepEqual(w.built(), []);
  assert.equal(w.boxes.image.job(), null, "no build was begun, so none has failed");
  w.h.choice = ["go"];
  assert.deepEqual(await w.job("new", "web"), ["done", null], w.logs.join("\n"));
});

test("B53: while the choice can't be read no box is out of date and no image goes, the log says so once, and the build dialog's build ends before Podman builds", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  await w.job("new", "api");
  w.h.choice = ["rust"];
  await w.job("renew", "web");
  w.h.choice = null;
  w.logs.length = 0;
  w.runs();
  assert.deepEqual(await w.current(), { web: true, api: true });
  await w.current();
  assert.deepEqual(w.logs, ["box list: the box image could not be read (the chosen languages could not be read)"]);
  const go = w.id(named(["go"]));
  // Nothing uses the image with Go any more, but which one boxes start from now is not known.
  await w.job("rm", "api");
  assert.ok(w.there(go));
  assert.deepEqual(await w.build(), ["failed", LANGUAGES_UNREAD]);
  assert.deepEqual(w.built(), []);
  assert.ok(w.logs.includes("box image: build: failed (the chosen languages could not be read)"));
  w.h.choice = ["rust"];
  assert.deepEqual(await w.current(), { web: true });
  w.boxes.image.tidy();
  await w.boxes.settled();
  assert.ok(!w.there(go));
});

test("B53: the list waits a second for the choice and no longer; a new box waits as long as its own time lasts", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  let give = (_: readonly BoxLanguage[]): void => undefined;
  const late = new Promise<readonly BoxLanguage[]>((resolve) => (give = resolve));
  let asked = 0;
  w.h.read = () => (asked++, late);
  w.boxes.image.choiceChanged();
  const [id, line] = [w.boxes.image.currentId(), w.boxes.image.read()];
  await until(() => asked === 2, "the list and the image line asked");
  w.time.advance(1_000);
  assert.deepEqual([await id, (await line)?.present], [TARGET_UNREAD, true]);
  asked = 0;
  w.act("new", "api");
  await until(() => asked === 1, "the new box asked");
  w.time.advance(30_000);
  assert.equal(w.boxes.image.job()?.state, "done");
  give(["go"]);
  await w.boxes.settled();
  assert.equal(await w.from("api"), w.id(named(["go"])), w.logs.join("\n"));
});

test("B53 B40: a choice that is not read in time for one box of an Update All delays that box alone and fails it once its own time is over: the others are updated", async () => {
  const w = host(["go"]);
  for (const name of ["a", "b", "c"]) await w.job("new", name);
  await w.boxes.goOnUpdating();
  w.h.choice = ["go", "rust"];
  // After the build: the second box's read never ends.
  const both = named(["go", "rust"]);
  const isBuilt = () => readFileSync(join(w.run, "podman-images"), "utf8").includes(both);
  let reads = 0;
  let hangs = false;
  const swapping = () => w.boxes.image.job()?.state === "done" && isBuilt();
  w.h.read = () => {
    if (!swapping() || ++reads !== 2) return undefined;
    hangs = true;
    return new Promise(() => undefined);
  };
  assert.deepEqual(await w.boxes.update(all), { ok: true });
  await until(() => hangs, "one box waits for the choice");
  await until(async () => (await w.boxes.answer()).updates?.run?.updated === 2, "the others are updated");
  const { run } = (await w.boxes.answer()).updates!;
  assert.deepEqual([run?.phase, run?.updated, run?.failed, run?.updating], ["swap", 2, 0, 1]);
  // Its own time ends.
  w.time.advance(60 * 60_000);
  await w.boxes.settled();
  const { updates } = await w.boxes.answer();
  assert.deepEqual([updates?.run?.phase, updates?.run?.updated, updates?.run?.failed], ["done", 2, 1]);
  assert.deepEqual(
    updates?.failures.map(({ reason }) => reason),
    [LANGUAGES_UNREAD],
  );
});

test("B53 B40: Update All goes on while the choice can't be read: the boxes get the image of the last finished build, and without one each box says why by itself", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  await w.boxes.goOnUpdating();
  w.runs();
  w.h.choice = null;
  assert.deepEqual(await w.boxes.update(all), { ok: true });
  await w.boxes.settled();
  let run = (await w.boxes.answer()).updates?.run;
  assert.deepEqual([run?.phase, run?.updated, run?.reason], ["done", 1, null], w.logs.join("\n"));
  assert.equal(await w.from("web"), w.id(named(["go"])));
  w.says("podman-removed", w.id(named(["go"])));
  assert.deepEqual(await w.boxes.update(all), { ok: true });
  await w.boxes.settled();
  const { updates } = await w.boxes.answer();
  run = updates?.run;
  assert.deepEqual([run?.phase, run?.failed, updates?.failures[0]?.reason], ["done", 1, LANGUAGES_UNREAD]);
  assert.deepEqual(w.built(), []);
});

test("B53: a box that joins the build dialog's build, which ends as the choice can't be read, gets the image of the last finished build", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  let give = (_: null): void => undefined;
  let asked = 0;
  w.h.read = () => (asked++, new Promise<null>((resolve) => (give = resolve)));
  w.runs();
  assert.deepEqual(w.boxes.buildImage(), { ok: true });
  await until(() => asked === 1, "the build asked for the choice");
  const joined = w.boxes.image.fresh(60_000);
  w.h.read = () => null;
  give(null);
  assert.deepEqual(await joined, { ok: true, image: named(["go"]) });
  assert.equal(w.boxes.image.job()?.reason, LANGUAGES_UNREAD);
  assert.deepEqual(w.built(), []);
});

/** A start without a project in `w`, once what it began has ended: true, or why it was refused. */
async function startNone(w: ReturnType<typeof host>) {
  const cwd = w.dataDir;
  const prepared = await w.boxes.prepareStart("test", {
    box: NO_BOX,
    folder: null,
    projectId: null,
    cwd,
    workdir: cwd,
    projects: async () => [],
    forFile: false,
  });
  await w.boxes.settled();
  return prepared.ok || prepared.refusal;
}

test("B53 B150: a build that ended as the choice could not be read holds the box none back no longer than that: its next start makes it", async () => {
  const w = host(["go"]);
  const start = () => startNone(w);
  w.h.choice = null;
  w.says("podman-images", "");
  assert.deepEqual(await w.build(), ["failed", LANGUAGES_UNREAD]);
  assert.equal(await w.boxes.neutralHeld(), false);
  assert.equal(await start(), true);
  assert.deepEqual([w.built(), await w.from(NO_BOX)], [[], undefined], "the choice still can't be read");
  w.h.choice = ["go"];
  assert.equal(await start(), true);
  assert.equal(await w.from(NO_BOX), w.id(named(["go"])), w.logs.join("\n"));
});

test("B53 B150: in box mode a build that ended as the admin's Claude settings could not be read holds the box none back no longer than that, whether the dialog or that box itself began it; one whose own time was over then does", async () => {
  for (const began of ["dialog", "none"]) {
    const w = host(["go"], { claude: {}, boxMode: true });
    w.says("podman-images", "");
    w.admin(null);
    if (began === "dialog") await w.build();
    else assert.equal(await startNone(w), true);
    assert.equal(w.boxes.image.job()?.reason, OWN_RULES_INVALID, w.logs.join("\n"));
    w.admin("{}");
    assert.equal(await w.boxes.neutralHeld(), false, began);
    assert.equal(await startNone(w), true);
    assert.equal(await w.from(NO_BOX), w.id(named(["go"])), w.logs.join("\n"));
  }
  // The read of the file as the last thing the build's time was enough for: the next build would take as long.
  const w = host(["go"], { claude: {}, boxMode: true });
  const { time, lifetime } = w;
  const image = new BoxImage({
    command: new BoxCommand({ daemonEnv: w.daemonEnv, profile: hostProfile(w.daemonEnv), lifetime }),
    data: new DataFolder(w.dataDir, lifetime),
    languages: async () => ["go"],
    own: {
      named: (name) => name === "claudeSettings",
      readInImage: true,
      list: async () => null,
      forgetList: () => undefined,
      read: async () => {
        time.advance(IMAGE_BUILD_TIMEOUT_MS);
        const run = { ok: false, kind: "timeout", reason: outside("timeout") } as const;
        return { ok: false, path: w.settings, detail: run.reason, run, unread: true };
      },
    },
    log: () => undefined,
  });
  assert.deepEqual(image.build(), { ok: true });
  await image.settled();
  assert.equal(image.failedBuild(), "timed out");
});

test("B53: what a box takes while the choice can't be read follows the choice read last once its old image went; a note of the builds that can't be read gives none", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  // No language any more, and nothing built for it: the plugin's image is there. The last box with Go goes.
  w.h.choice = [];
  assert.deepEqual(await w.job("rm", "web"), ["done", null], w.logs.join("\n"));
  assert.equal(w.there(w.id(named(["go"]))), false);
  w.h.choice = null;
  w.runs();
  assert.deepEqual(await w.job("new", "api"), ["done", null], w.logs.join("\n"));
  assert.equal(await w.from("api"), w.id(BOX_IMAGE));
  writeFileSync(join(w.dataDir, BOX_IMAGES_FILE), "{");
  w.restart();
  assert.deepEqual(await w.job("new", "docs"), ["failed", LANGUAGES_UNREAD]);
  assert.deepEqual(w.built(), []);
});

test("B53: while the choice can't be read, Set Up Again takes no language out of a box that is built and chosen, whatever was made or built in between, also after a restart", async () => {
  const go = named(["go"]);
  const [plain, both] = [BOX_IMAGE, named(["go", "rust"])];
  for (const [what, between, takes] of [
    ["a box without it", ["new"], go],
    ["a build without it", ["build"], go],
    // Without a build, what a box was made from says nothing: the image with Go is still the last build's.
    ["a box without it, then another choice that is not built", ["new", "choose"], go],
    ["no language since", ["new", "keep"], plain],
  ] as const) {
    const w = host(["go"]);
    await w.job("new", "web");
    w.h.choice = [];
    if (between[0] === "new") assert.deepEqual(await w.job("new", "api"), ["done", null], w.logs.join("\n"));
    else assert.deepEqual(await w.build(), ["done", null], w.logs.join("\n"));
    if (between[1] !== "keep") w.h.choice = between[1] === "choose" ? ["go", "rust"] : ["go"];
    assert.equal((await w.current()).web, between.length === 1, what);
    w.h.choice = null;
    w.restart();
    w.runs();
    assert.deepEqual(await w.job("renew", "web"), ["done", null], w.logs.join("\n"));
    assert.deepEqual(w.built(), []);
    assert.equal(await w.from("web"), w.id(takes), what);
  }
  // Once two were built and one of them alone after that, both ticked again are the image that is there.
  const w = host(["go", "rust"]);
  await w.job("new", "web");
  w.h.choice = ["go"];
  await w.job("new", "api");
  w.h.choice = ["go", "rust"];
  assert.deepEqual(await w.current(), { web: true, api: false });
  w.h.choice = null;
  assert.deepEqual(await w.job("renew", "web"), ["done", null], w.logs.join("\n"));
  assert.equal(await w.from("web"), w.id(both));
});

test("B53 B246: a read of the choice that hangs holds no list up: that goes by the choice read last while the settings stay as they are, and by a read of its own after a change", async () => {
  const w = host(["go"]);
  await w.job("new", "web");
  await w.current();
  // The time never goes on here, so a wait for the settings would not end.
  w.h.read = () => new Promise(() => undefined);
  let read: unknown;
  void Promise.all([w.current(), w.boxes.image.read()]).then(([current, line]) => (read = [current, line?.present]));
  await until(() => read !== undefined, "the list and the image line came");
  assert.deepEqual(read, [{ web: true }, true]);
  // One that began before a change ends after it: the list goes by what was read since.
  let give = (_: readonly BoxLanguage[]): void => undefined;
  w.h.read = () => new Promise<readonly BoxLanguage[]>((resolve) => (give = resolve));
  await w.boxes.image.listImage();
  const before = give;
  w.h.read = () => undefined;
  w.h.choice = ["rust"];
  before(["go"]);
  assert.deepEqual(await w.current(), { web: false });
});

const GOPLS = "gopls-lsp@claude-plugins-official";
/** Podman's runs that read the file `path` for the plugin (box mode). */
const readsOf = (runs: string[][], path: string) =>
  runs.filter((argv) => argv.includes("--rm") && argv.includes(`--volume=${path}:${path}:ro`)).length;

test("B53: the admin's own Claude settings win: a plugin they turn off is not turned on by the build, another key there makes the boxes out of date, and another change of the file does not, in and out of box mode", async () => {
  for (const boxMode of [false, true]) {
    const claude = { enabledPlugins: { [GOPLS]: false } };
    const w = host(["go", "python"], { claude, boxMode });
    assert.deepEqual(await w.job("new", "web"), ["done", null], w.logs.join("\n"));
    const text = languagesContainerfile(["go", "python"], adminNames(JSON.stringify(claude)));
    assert.ok(!text.includes(GOPLS) && text.includes("pyright-lsp@"));
    assert.equal(readFileSync(join(w.dataDir, "box-image", "languages", "Containerfile"), "utf8"), text);
    assert.equal(await w.from("web"), w.id(named(["go"], text)));
    assert.deepEqual(await w.current(), { web: true });
    w.admin(JSON.stringify({ ...claude, permissions: { deny: ["Bash(curl:*)"] } }));
    assert.deepEqual(await w.current(), { web: true }, "nothing the build reads was changed");
    w.admin(JSON.stringify({ enabledPlugins: { [GOPLS]: false, "lsp-enforcement-kit@somewhere": true } }));
    assert.deepEqual(await w.current(), { web: false });
    await w.current();
  }
});

test("B53: while the admin's Claude settings can't be read, no box is out of date, no image goes, a box that is there starts, nothing is built outside box mode, and an Update All is not ended by it, in and out of box mode", async () => {
  for (const boxMode of [false, true]) {
    const w = host(["go"], { claude: {}, boxMode });
    await w.job("new", "web");
    await w.boxes.goOnUpdating();
    w.admin(null);
    w.runs();
    w.logs.length = 0;
    assert.deepEqual(await w.current(), { web: true }, `box mode ${boxMode}`);
    assert.equal(w.logs.length, 1, w.logs.join("\n"));
    assert.match(
      w.logs[0]!,
      /^box list: the box image could not be read \(Claude's managed settings .*managed-settings\.json /,
    );
    assert.equal(w.boxes.image.missed(BOX_IMAGE), null);
    const start = await w.boxes.prepareStart("test", {
      box: "web",
      folder: w.folder("web"),
      projectId: "prj_web",
      cwd: w.folder("web"),
      workdir: w.folder("web"),
      projects: async () => [],
      forFile: false,
    });
    assert.equal(start.ok, true);
    w.boxes.image.tidy();
    await w.boxes.settled();
    assert.ok(w.there(w.id(named(["go"]))));
    // A box is never made without the admin's rules, as without a language; that is each box's own end.
    assert.deepEqual(await w.boxes.update(all), { ok: true });
    await w.boxes.settled();
    const { run, failures } = (await w.boxes.answer()).updates!;
    assert.deepEqual([run?.phase, run?.failed, failures[0]?.reason], ["done", 1, OWN_RULES_INVALID], w.logs.join("\n"));
    assert.deepEqual(w.built(), boxMode ? [BOX_IMAGE] : [], "only box mode reads the file in the plugin's image");
    assert.equal((await w.build())[0], "failed");
    assert.deepEqual(w.built(), boxMode ? [BOX_IMAGE] : []);
    w.admin("{}");
    assert.deepEqual(await w.job("renew", "web"), ["done", null], w.logs.join("\n"));
  }
});

test("B53: Claude settings of the admin's that are no JSON object build no languages: the build says that the rules are not usable, the log names the file, and the boxes are out of date, as with an own Containerfile", async () => {
  for (const boxMode of [false, true]) {
    const w = host(["go"], { claude: {}, boxMode });
    await w.job("new", "web");
    w.admin('["secret-marker"]');
    w.runs();
    assert.deepEqual(await w.current(), { web: false });
    assert.deepEqual(await w.build(), ["failed", OWN_RULES_INVALID]);
    assert.deepEqual(w.built(), boxMode ? [BOX_IMAGE] : []);
    const line = w.logs.find((said) => said.startsWith("box image: build: failed")) ?? "";
    assert.ok(line.includes(w.settings) && line.includes("is not a JSON object"), line);
    assert.deepEqual(await w.job("renew", "web"), ["failed", OWN_RULES_INVALID]);
    assert.ok(!w.logs.join("\n").includes("secret-marker"));
  }
});

test("B53: without a language the admin's Claude settings are read for no image, and with one the box list reads them in box mode at most every 30 seconds", async () => {
  const none = host([], { claude: {}, boxMode: true });
  assert.deepEqual(await none.build(), ["done", null], none.logs.join("\n"));
  await none.current();
  assert.equal(readsOf(none.runs(), none.settings), 0);
  const w = host(["go"], { claude: {}, boxMode: true });
  assert.deepEqual(await w.build(), ["done", null], w.logs.join("\n"));
  await w.current();
  w.time.advance(OWN_LIST_CACHE_MS);
  w.runs();
  await w.boxes.image.currentId();
  await w.boxes.image.read();
  w.time.advance(OWN_LIST_CACHE_MS - 1);
  await w.boxes.image.currentId();
  assert.equal(readsOf(w.runs(), w.settings), 1);
  w.time.advance(1);
  await w.boxes.image.currentId();
  assert.equal(readsOf(w.runs(), w.settings), 1);
});

test("B53: the image line names the chosen languages the finished image lacks, by its label and never by the own Containerfile's text: with a last stage on another base all, on BOX_IMAGE none, also over a named stage or with files copied from another one", async () => {
  const base = "ARG BOX_IMAGE\nFROM ${BOX_IMAGE}";
  for (const [what, containerfile, missing] of [
    ["on BOX_IMAGE", `${base}\nRUN true\n`, undefined],
    ["on another base", `${base}\nRUN true\nFROM docker.io/library/debian:13\nRUN true\n`, ["python", "go"]],
    [
      "with files of another stage",
      `${base}\nFROM docker.io/library/debian:13 AS tools\nRUN true\nFROM \${BOX_IMAGE}\nCOPY --from=tools /a /a\n`,
      undefined,
    ],
    ["over a named stage", `${base}\nFROM \${BOX_IMAGE} AS tools\nRUN true\nFROM tools\nRUN true\n`, undefined],
    ["with only a part of them", `${base}\nFROM scratch\nLABEL paseo-agentbox.languages=go,cobol\n`, ["python"]],
  ] as const) {
    const w = host(["python", "go"], { containerfile });
    // Not built yet is not missing.
    assert.equal("languagesMissing" in (await w.boxes.image.read())!, false, what);
    assert.deepEqual(await w.build(), ["done", null], w.logs.join("\n"));
    const line = (await w.boxes.answer()).image!;
    assert.deepEqual([line.present, line.languagesMissing], [true, missing], what);
    assert.equal("languagesMissing" in line, missing !== undefined, what);
    assert.deepEqual(boxImageSchema.parse(line), line);
  }
});

test("B53: an image without any label lacks every chosen language; a list that says nothing of labels, or gives none in time, is not read, and while the plugin works on its image nobody is asked", async () => {
  const otherBase = "ARG BOX_IMAGE\nFROM ${BOX_IMAGE}\nFROM scratch\n";
  const w = host(["go"], { containerfile: otherBase });
  await w.build();
  const missing = async () => (await w.boxes.image.read())!.languagesMissing;
  assert.deepEqual(await missing(), ["go"], "Podman writes null for no label");
  w.says("podman-no-labels", "");
  assert.equal(await missing(), null);
  rmSync(join(w.run, "podman-no-labels"));
  w.says("podman-images-list", "hang");
  const hangsOf = (h: typeof w) => notes(join(h.run, "podman-images-hangs")).length;
  const hangs = () => hangsOf(w);
  /** The image line of `h`, which asks Podman for no list of images. */
  const unasked = async (h: typeof w) => {
    let line: BoxImageLine | null = null;
    void h.boxes.image.read().then((read) => (line = read));
    await until(() => line !== null || hangsOf(h) > 0, "the line comes, or Podman is asked for the images");
    assert.equal(hangsOf(h), 0);
    return line as BoxImageLine | null;
  };
  let end = (): void => undefined;
  const held = w.boxes.image.work.alone(
    () => new Promise<void>((resolve) => (end = resolve)),
    () => Promise.resolve(),
  );
  assert.equal((await unasked(w))?.languagesMissing, null);
  end();
  await held;
  const late = missing();
  await until(() => hangs() === 1, "Podman is asked for the images");
  w.time.advance(IMAGE_CHECK_TIMEOUT_MS);
  assert.equal(await late, null);
  w.says("podman-images-list", "");
  w.h.choice = null;
  assert.equal(await missing(), null, "the choice itself is not read");
  // Podman does not say whether the image is there, the plugin's or the own one: what that lacks isn't known.
  w.h.choice = ["go"];
  for (const asked of ["image", `image ${ownImageName(otherBase, named(["go"]))}`]) {
    w.says("podman-fail", `${asked}\n`);
    const line = await w.boxes.image.read();
    assert.deepEqual([line?.present, line?.languagesMissing], [null, null], asked);
  }
  w.says("podman-fail", "image\n");
  w.h.choice = [];
  assert.equal("languagesMissing" in (await w.boxes.image.read())!, false, "none is chosen");
  // The languages' own image has them all, as its name says: nobody is asked.
  const plain = host(["go"]);
  await plain.build();
  plain.says("podman-fail", "image\n");
  assert.equal("languagesMissing" in (await plain.boxes.image.read())!, false);
  plain.says("podman-fail", "");
  plain.says("podman-images-list", "hang");
  assert.equal("languagesMissing" in (await unasked(plain))!, false);
});
