import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import pkg from "../package.json" with { type: "json" };
import { BoxCommand } from "../server/box-command";
import { BOX_IMAGE, BoxImage, CONTAINERFILE, imageTag } from "../server/box-image";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import { createPlugin } from "../server/plugin";
import { IMAGE_JOB_FAILURES } from "../shared/box-image";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import { boxesRpc } from "../shared/rpc";
import { boxFixture, nodeFolder, podmanFolder } from "./box-fixtures";
import { boundChecked, createHarness, until } from "./harness";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";

/*
 * Invariant B28: the box image of the built-in Podman way (`server/box-image.ts`), at seam 1 with
 * test/fixtures/podman.mjs as `podman` on the PATH: `image exists` answers by $XDG_RUNTIME_DIR/podman-images, `build`
 * by $XDG_RUNTIME_DIR/podman-build, and every start is noted in $XDG_RUNTIME_DIR/podman-runs.
 */

const PATH = `${podmanFolder()}:${nodeFolder()}`;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const runDir = () => mkdtempSync(join(tmpdir(), "av-image-"));
const env = (dir: string): NodeJS.ProcessEnv => ({ PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8", HOME: "/root" });

function runs(dir: string): Array<{ argv: string[]; cwd: string; env: Record<string, string> }> {
  const file = join(dir, "podman-runs");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function parts(daemonEnv: NodeJS.ProcessEnv, timeoutMs?: number) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, lifetime: new Lifetime() });
  const dataDir = join(mkdtempSync(join(tmpdir(), "av-image-data-")), "agent-vault");
  const data = new DataFolder(dataDir, { land: (write) => write() });
  const image = new BoxImage({ command, data, log: (m) => logs.push(m), timeoutMs });
  return { image, command, logs, dataDir };
}

test("B28: the image name carries the plugin version, as a tag Podman takes", () => {
  // The code's copy of the version is package.json's, so a release that raises one without the other fails here.
  assert.equal(PLUGIN_VERSION, pkg.version);
  assert.equal(BOX_IMAGE, `localhost/paseo-agent-vault-box:${pkg.version}`);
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
  assert.deepEqual(await image.read(), { present: false, own: false, job: null });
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

test("B28: a failed build, one past its limit and one the plugin's stop ends each fail with a fixed reason, never Podman's output", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-build"), "fail");
  const failing = parts(env(dir));
  assert.deepEqual(failing.image.build(), { ok: true });
  await failing.image.settled();
  const failed = await failing.image.read();
  assert.deepEqual([failed?.job?.state, failed?.job?.reason, failed?.present], ["failed", "build failed", false]);
  assert.deepEqual(failing.logs, ["box image: build: failed (exit 125)"]);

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
    assert.ok(!p.logs.join("\n").includes(MARKER));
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

test("B28: with a box command set, the image comes from the host: no image line, no build, Podman never runs", async () => {
  const dir = runDir();
  const { image, logs } = parts({ ...env(dir), AGENT_VAULT_BOX_COMMAND: boxFixture("box-act.mjs") });
  assert.equal(await image.read(), null);
  assert.deepEqual(image.build(), { ok: false, reason: "unavailable" });
  await image.settled();
  assert.equal(image.job(), null);
  assert.deepEqual(runs(dir), []);
  assert.deepEqual(logs, []);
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
  const read = async () => boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
  assert.deepEqual((await read()).image, { present: false, own: false, job: null });
  assert.deepEqual(await h.rpc("agent-vault.boxes.image.build", {}), { ok: true });
  await until(async () => (await read()).image?.job?.state === "done", "the build is done");
  assert.equal((await read()).image?.present, true);
  assert.equal(readFileSync(join(h.dir, "data", "box-image", "Containerfile"), "utf8"), CONTAINERFILE);
  await stop();

  // With a box command, the answer has no image line.
  const h2 = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "" });
  const stop2 = createPlugin(h2.server, {
    hostId: "testhost-1234",
    daemonEnv: { ...env(dir), AGENT_VAULT_BOX_COMMAND: boxFixture("box-act.mjs") },
    log: boundChecked(() => undefined),
    dataDir: join(h2.dir, "data"),
    time: manualClock().clock,
  });
  assert.equal(boxesRpc.output.parse(await h2.rpc("agent-vault.boxes", {})).image, null);
  assert.deepEqual(await h2.rpc("agent-vault.boxes.image.build", {}), { ok: false, reason: "unavailable" });
  await stop2();
});
