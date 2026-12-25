import { test } from "node:test";
import { hostProfile } from "../server/host-profile";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import pkg from "../package.json" with { type: "json" };
import { BoxCommand } from "../server/box-command";
import { BOX_IMAGE, BoxImage, CONTAINERFILE, imageTag } from "../server/box-image";
import { BoxImageStore } from "../server/box-image-store";
import { BUILD_CONSENT_FILE } from "../server/build-consent";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { logLine } from "../server/log-text";
import { createPlugin } from "../server/plugin";
import { BUILD_NOT_ALLOWED } from "../shared/box-actions";
import { IMAGE_JOB_FAILURES } from "../shared/box-image";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import { boxesRpc } from "../shared/rpc";
import { nodeFolder, podmanFolder } from "./box-fixtures";
import { boundChecked, createHarness, until } from "./harness";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * Invariant B28: the box image of the built-in Podman way (`server/box-image.ts`), at seam 1 with
 * test/fixtures/podman.mjs as `podman` on the PATH: `image exists` answers by $XDG_RUNTIME_DIR/podman-images, `build`
 * by $XDG_RUNTIME_DIR/podman-build, and every start is noted in $XDG_RUNTIME_DIR/podman-runs.
 */

const PATH = `${podmanFolder()}:${nodeFolder()}`;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const runDir = () => tempDir("av-image-");
const env = (dir: string): NodeJS.ProcessEnv => ({ PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8", HOME: "/root" });

function runs(dir: string): Array<{ argv: string[]; cwd: string; env: Record<string, string> }> {
  const file = join(dir, "podman-runs");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function parts(
  daemonEnv: NodeJS.ProcessEnv,
  timeoutMs?: number,
  dataDir = join(tempDir("av-image-data-"), "agentbox"),
  now?: () => number,
) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const data = new DataFolder(dataDir, { land: (write) => write() });
  const image = new BoxImage({ command, data, log: (m) => logs.push(m), timeoutMs, now });
  return { image, command, logs, dataDir };
}

test("B28: the image name carries the plugin version, as a tag Podman takes", () => {
  // The code's copy of the version is package.json's, so a release that raises one without the other fails here.
  assert.equal(PLUGIN_VERSION, pkg.version);
  assert.equal(BOX_IMAGE, `localhost/paseo-agentbox-box:${pkg.version}`);
  assert.equal(imageTag("2.0.0-rc.1"), "2.0.0-rc.1");
  assert.equal(imageTag("2.0.0+build.7"), "2.0.0-build.7");
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (version) => {
      const tag = imageTag(version);
      assert.match(tag, /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/);
    }),
    propertyOptions({ seed: 20261220, numRuns: 300 }),
  );
});

test("B28: the Containerfile brings Claude Code and Codex and runs as the box user", () => {
  assert.match(CONTAINERFILE, /^FROM /m);
  assert.match(CONTAINERFILE, /@anthropic-ai\/claude-code/);
  assert.match(CONTAINERFILE, /@openai\/codex/);
  assert.match(CONTAINERFILE, /^USER 1000:1000$/m);
  // Built from its own folder alone: nothing of the host is copied in.
  assert.doesNotMatch(CONTAINERFILE, /^(COPY|ADD) /m);
});

test("B28: the build writes the Containerfile into the plugin's data folder and runs Podman's build with fixed arguments, as a job that ends done", async () => {
  const dir = runDir();
  const { image, logs, dataDir } = parts(env(dir));
  assert.deepEqual(await image.read(), { present: false, own: false, askFirst: "again", job: null });
  // The build waits for its go, so the line is read while it surely runs, however fast the stand-in would build.
  writeFileSync(join(dir, "podman-build"), "gate");
  assert.deepEqual(image.build(), { ok: true });
  try {
    const running = await image.read();
    assert.equal(running?.job?.state, "running");
  } finally {
    // Also when the read fails, so the stand-in never waits on and holds the file open.
    writeFileSync(join(dir, "podman-build-go"), "");
  }
  await image.settled();
  const folder = join(dataDir, "box-image");
  const file = join(folder, "Containerfile");
  assert.equal(readFileSync(file, "utf8"), CONTAINERFILE);
  assert.equal(statSync(file).mode & 0o777, 0o644);
  assert.equal(readFileSync(join(dir, "podman-built"), "utf8"), CONTAINERFILE);
  const build = runs(dir).find((r) => r.argv[0] === "build");
  assert.deepEqual(build?.argv, [
    "build",
    "--no-cache",
    "--pull=newer",
    `--file=${file}`,
    `--tag=${BOX_IMAGE}`,
    folder,
  ]);
  assert.equal(build?.cwd, "/");
  assert.deepEqual(build?.env, { PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8" });
  const after = await image.read();
  assert.equal(after?.present, true);
  assert.equal(after?.job?.state, "done");
  assert.equal(after?.job?.reason, null);
  assert.ok(after?.job?.endedAt);
  assert.deepEqual(
    runs(dir)
      .filter((r) => r.argv[0] === "image")
      .map((r) => r.argv),
    [
      ["image", "exists", BOX_IMAGE],
      ["image", "exists", BOX_IMAGE],
      ["image", "exists", BOX_IMAGE],
    ],
  );
  assert.deepEqual(logs, ["box image: build: done"]);
});

test("B28: a failed build, one past its limit and one the plugin's stop ends each fail with a fixed reason, Podman's output only in the log", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-build"), "fail");
  const failing = parts(env(dir));
  assert.deepEqual(failing.image.build(), { ok: true });
  await failing.image.settled();
  const failed = await failing.image.read();
  assert.deepEqual([failed?.job?.state, failed?.job?.reason, failed?.present], ["failed", "build failed", false]);
  assert.deepEqual(failing.logs, [`box image: build: failed (exit 125; last output: ${MARKER} | ${MARKER})`]);

  writeFileSync(join(dir, "podman-build"), "hang");
  const late = parts(env(dir), 300);
  assert.deepEqual(late.image.build(), { ok: true });
  await late.image.settled();
  assert.equal((await late.image.read())?.job?.reason, "timed out");
  assert.deepEqual(late.logs, ["box image: build: failed (timeout after 300 ms)"]);

  const stopped = parts(env(dir));
  try {
    assert.deepEqual(stopped.image.build(), { ok: true });
    await until(() => runs(dir).filter((r) => r.argv[0] === "build").length === 3, "the third build started");
  } finally {
    // Also when the wait fails, so the stand-in that never ends does not outlive the test and hold the run open.
    stopped.command.stop();
  }
  await stopped.image.settled();
  assert.equal(stopped.image.job()?.reason, "stopped with the plugin");
  assert.deepEqual(stopped.image.build(), { ok: false, reason: "stopping" });

  for (const p of [failing, late, stopped]) {
    assert.ok(!JSON.stringify(p.image.job()).includes(MARKER));
    assert.ok(IMAGE_JOB_FAILURES.includes(p.image.job()!.reason!));
  }
});

test("B28: a second build while one runs is busy; without Podman the image line is null and a build fails as could not start", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-build"), "hang");
  const { image, command } = parts(env(dir));
  try {
    assert.deepEqual(image.build(), { ok: true });
    assert.deepEqual(image.build(), { ok: false, reason: "busy" });
  } finally {
    // Also when an assert fails, so the stand-in that never ends does not outlive the test.
    command.stop();
  }
  await image.settled();

  const absent = parts({ PATH: nodeFolder(), XDG_RUNTIME_DIR: dir });
  assert.equal(await absent.image.read(), null);
  assert.deepEqual(absent.image.build(), { ok: true });
  await absent.image.settled();
  assert.equal(absent.image.job()?.reason, "could not start");
  assert.deepEqual(absent.logs, ["box image: build: failed (podman is not on the PATH)"]);
});

test("B28: through the plugin, the boxes answer carries the image line and the build call starts the job", async () => {
  const dir = runDir();
  const h = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "" });
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv: env(dir),
    log: boundChecked(() => undefined),
    dataDir: join(h.dir, "data"),
    time: manualClock().clock,
  });
  const read = async () => boxesRpc.output.parse(await h.rpc("agentbox.boxes", {}));
  assert.deepEqual((await read()).image, { present: false, own: false, askFirst: "again", job: null });
  assert.deepEqual(await h.rpc("agentbox.boxes.image.build", {}), { ok: true });
  await until(async () => (await read()).image?.job?.state === "done", "the build is done");
  assert.equal((await read()).image?.present, true);
  assert.equal(readFileSync(join(h.dir, "data", "box-image", "Containerfile"), "utf8"), CONTAINERFILE);
  await stop();
});

test("B235: a helper container that never started goes at the clean-up, and with it the old image; a foreign, a running and a new one stay", async () => {
  const dir = runDir();
  const now = Date.now();
  const { image, logs } = parts(env(dir), undefined, undefined, () => now);
  const old = "1".repeat(64);
  writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`);
  writeFileSync(
    join(dir, "podman-foreign"),
    JSON.stringify([{ Id: old, Names: ["localhost/paseo-agentbox-box:0.9.0"], Created: 1 }]),
  );
  const minutesAgo = (minutes: number) => Math.floor(now / 1000) - minutes * 60;
  const helper = { labels: { "paseo-agentbox.helper": "" } };
  const container = (id: string, of: object) => ({ id: id.repeat(64), image: "f".repeat(64), ...of });
  const left = [
    container("a", { ...helper, image: old, state: "created", created: minutesAgo(61) }),
    container("b", { ...helper, image: old, state: "initialized", created: minutesAgo(61) }),
    container("c", { ...helper, image: old, state: "exited", created: minutesAgo(61) }),
  ];
  const staying = [
    container("d", { state: "created", created: minutesAgo(61) }),
    container("e", { ...helper, state: "running", created: minutesAgo(61) }),
    container("0", { ...helper, state: "created", created: minutesAgo(59) }),
    container("2", { ...helper, state: "created" }),
    container("3", { ...helper, state: "paused", created: minutesAgo(61) }),
  ];
  const file = join(dir, "podman-containers");
  writeFileSync(file, [...left, ...staying].map((c) => `${JSON.stringify(c)}\n`).join(""));
  image.tidy();
  await image.settled();
  const ids = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { id: string }).id);
  assert.deepEqual(
    ids,
    staying.map(({ id }) => id),
  );
  // By its id and without --force, so Podman refuses one that runs by now.
  assert.deepEqual(
    runs(dir)
      .map(({ argv }) => argv)
      .filter(([step]) => step === "rm"),
    left.map(({ id }) => ["rm", id]),
  );
  assert.equal(readFileSync(join(dir, "podman-removed"), "utf8"), `${old}\n`);
  assert.deepEqual(logs, []);
});

test("B235: when Podman gives no answer to the removal of a helper container, the clean-up asks for no further one", async () => {
  const left = ["a", "b"].map((id) => ({ Id: id.repeat(64), State: "created", Created: 1 }));
  const removed: string[] = [];
  const logs: string[] = [];
  const store = new BoxImageStore({
    command: {
      stopping: false,
      podman: async (argv) => {
        if (argv[0] === "rm") {
          removed.push(argv.at(-1)!);
          return { ok: false, kind: "timeout", reason: logLine`timed out` };
        }
        const images = [{ Id: "f".repeat(64), Names: [BOX_IMAGE], Created: 1 }];
        const stdout = JSON.stringify(argv[0] === "images" ? images : argv.includes("--filter") ? left : []);
        return { ok: true, code: 0, stdout, stderr: "" };
      },
    },
    data: new DataFolder(tempDir("av-image-store-"), { land: (write) => write() }),
    log: (line) => logs.push(line),
  });
  await store.tidy([BOX_IMAGE]);
  assert.deepEqual(removed, [left[0]!.Id]);
  assert.deepEqual(logs, ["box image: a helper container left behind could not be removed (timed out)"]);
});

/** A host on which the plugin never built its image, as `podman images` says it. */
function neverBuilt(): string {
  const dir = runDir();
  writeFileSync(join(dir, "podman-never-built"), "");
  return dir;
}
const builds = (dir: string) => runs(dir).filter((r) => r.argv[0] === "build").length;
const notAllowed = { ok: false, failure: BUILD_NOT_ALLOWED } as const;

test("B191: until the user agreed once on this host nothing builds the image but the build dialog, whose confirm is kept in the data folder", async () => {
  const dir = neverBuilt();
  const { image, logs, dataDir } = parts(env(dir));
  assert.deepEqual(await image.fresh(60_000), notAllowed);
  assert.equal((await image.read())?.askFirst, "first");
  assert.equal(image.job(), null, "a build that was not allowed is no build");
  assert.equal(builds(dir), 0);
  assert.equal(existsSync(join(dataDir, BUILD_CONSENT_FILE)), false);

  assert.deepEqual(image.build(), { ok: true });
  await image.settled();
  assert.equal(builds(dir), 1);
  assert.equal((await image.read())?.askFirst, false);
  assert.equal(statSync(join(dataDir, BUILD_CONSENT_FILE)).mode & 0o777, 0o600);
  // The image gone, as after an update of the plugin: it is built without asking, also by the next plugin start.
  writeFileSync(join(dir, "podman-images"), "");
  assert.equal((await image.read())?.askFirst, false);
  assert.equal((await parts(env(dir), undefined, dataDir).image.fresh(60_000)).ok, true);
  assert.equal(builds(dir), 2);
  assert.deepEqual(logs, ["box image: build: done"]);
});

test("B191: an agreement stands also when the build it was given for fails", async () => {
  const dir = neverBuilt();
  writeFileSync(join(dir, "podman-build"), "fail");
  const { image } = parts(env(dir));
  image.build();
  await image.settled();
  assert.equal((await image.fresh(60_000)).ok, false);
  assert.equal(builds(dir), 2);
});

test("B240: neither a box image that is there nor the note of 1.0.0 lets the plugin build by itself; the user is asked again, once, and nothing else is an agreement", async () => {
  const cases: Array<[string, boolean | null, (dir: string, note: string) => void]> = [
    ["this version's image", true, (dir) => writeFileSync(join(dir, "podman-images"), `${BOX_IMAGE}\n`)],
    [
      "an earlier version's",
      false,
      (dir) => writeFileSync(join(dir, "podman-images"), "localhost/paseo-agentbox-box:0.9.0\n"),
    ],
    // One built with this computer's own additions counts alone too: boxes run from it.
    [
      "an earlier own one",
      false,
      (dir) => writeFileSync(join(dir, "podman-images"), "localhost/paseo-agentbox-box-own:0.9.0-0123456789ab\n"),
    ],
    ["the note of 1.0.0", false, (_dir, note) => writeFileSync(note, '{"agreedAt":"2026-12-24T10:00:00.000Z"}\n')],
  ];
  for (const [what, present, make] of cases) {
    const dir = neverBuilt();
    const { image, dataDir } = parts(env(dir));
    const note = join(dataDir, BUILD_CONSENT_FILE);
    mkdirSync(dataDir, { recursive: true });
    make(dir, note);
    const before = existsSync(note) ? readFileSync(note, "utf8") : null;
    assert.deepEqual(await image.read(), { present, own: false, askFirst: "again", job: null }, what);
    assert.deepEqual(await image.fresh(60_000), notAllowed, what);
    assert.equal(await image.comparable(), false, what);
    assert.equal(builds(dir), 0, what);
    assert.equal(existsSync(note) ? readFileSync(note, "utf8") : null, before, `${what}: looking notes nothing`);

    // Confirmed once, no version asks again, also with every image gone.
    assert.deepEqual(image.build(), { ok: true });
    await image.settled();
    writeFileSync(join(dir, "podman-images"), "");
    const later = parts(env(dir), undefined, dataDir).image;
    assert.equal((await later.read())?.askFirst, false, what);
    assert.equal((await later.fresh(60_000)).ok, true, what);
    assert.equal(builds(dir), 2, what);
  }
});

test("B191: another image, a note that can't be read or says something else are no agreement", async () => {
  const cases: Array<[string, (dir: string, note: string) => void]> = [
    ["another image", (dir) => writeFileSync(join(dir, "podman-images"), "example.com/paseo-agentbox-box:1\n")],
    ["a folder at its place", (_dir, note) => mkdirSync(note, { recursive: true })],
    ["an empty note", (_dir, note) => writeFileSync(note, "")],
    ["a cut note", (_dir, note) => writeFileSync(note, '{"agreed')],
    ["another note", (_dir, note) => writeFileSync(note, '{"agreedAt":null}')],
  ];
  for (const [what, make] of cases) {
    const dir = neverBuilt();
    const { image, dataDir } = parts(env(dir));
    mkdirSync(dataDir, { recursive: true });
    make(dir, join(dataDir, BUILD_CONSENT_FILE));
    assert.deepEqual(await image.fresh(60_000), notAllowed, what);
    assert.equal(builds(dir), 0, what);
  }
});

test("B191: while Podman gives no list of its images nothing is built, but the user is not taken for one who never had an image; the log says it once, and a stop is told as one", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-fail"), "images");
  const { image, logs, dataDir, command } = parts(env(dir));
  for (let n = 0; n < 2; n++) {
    assert.equal((await image.read())?.askFirst, "again");
    assert.deepEqual(await image.fresh(60_000), notAllowed);
  }
  assert.equal(builds(dir), 0);
  assert.equal(existsSync(join(dataDir, BUILD_CONSENT_FILE)), false);
  assert.deepEqual(logs, [
    "box image: Podman did not list its images (exit 125), so whether one was built here before is not known",
  ]);
  command.stop();
  assert.deepEqual(await image.fresh(60_000), { ok: false, failure: "stopped with the plugin" });
});
