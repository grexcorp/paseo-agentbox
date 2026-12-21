import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoxActions } from "../server/box-actions";
import { BoxCommand } from "../server/box-command";
import { BoxSource } from "../server/box-source";
import { Lifetime } from "../server/lifetime";
import { createPlugin } from "../server/plugin";
import { BOX_IMAGE } from "../server/box-image";
import {
  BOX_LABEL,
  containerName,
  PODMAN_LIST_ARGV,
  PREVIEW_BASE_VAR,
  PREVIEW_PORT_LABEL,
} from "../server/podman-boxes";
import { boxesRpc } from "../shared/rpc";
import { boxFixture, nodeFolder, podmanFolder } from "./box-fixtures";
import { boundChecked, createHarness, until } from "./harness";
import { manualClock } from "./manual-clock";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";

/*
 * Invariant B27: the built-in Podman way (`server/podman-boxes.ts`) behind the box command's interface, at seam 1 with
 * test/fixtures/podman.mjs as `podman` on the PATH. It notes every start in $XDG_RUNTIME_DIR/podman-runs and prints
 * $XDG_RUNTIME_DIR/podman-ps.json for `ps`. The PATH holds the fixture's folder and node's, never a folder with a
 * real Podman.
 */

const PATH = `${podmanFolder()}:${nodeFolder()}`;
const MARKER = "PODMAN-OUTPUT-MARKER-77a1";
const runDir = () => mkdtempSync(join(tmpdir(), "av-podman-"));
const env = (dir: string): NodeJS.ProcessEnv => ({ PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8", HOME: "/root" });

/** What the stand-in was started with, one entry per start. */
function runs(dir: string): Array<{ argv: string[]; cwd: string; env: Record<string, string> }> {
  const file = join(dir, "podman-runs");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  lines.pop();
  return lines.filter(Boolean).map((line) => JSON.parse(line));
}

/** A container as `podman ps --format json` prints it, a built-in box unless the fields say otherwise. */
const container = (box: string, fields: Record<string, unknown> = {}) => ({
  Names: [containerName(box)],
  Labels: { [BOX_LABEL]: box, other: "x" },
  State: "running",
  Image: BOX_IMAGE,
  Id: "0123abc",
  ...fields,
});

function parts(daemonEnv: NodeJS.ProcessEnv) {
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, lifetime: new Lifetime() });
  const boxes = new BoxSource({ command, log: (m) => logs.push(m) });
  const actions = new BoxActions({ command, log: (m) => logs.push(m) });
  return { boxes, actions, command, logs };
}

function startPlugin(daemonEnv: NodeJS.ProcessEnv) {
  const h = createHarness({ infisicalUrl: "http://127.0.0.1:9", projectId: "" });
  const logs: string[] = [];
  const stop = createPlugin(h.server, {
    hostId: "testhost-1234",
    daemonEnv,
    log: boundChecked((m) => logs.push(m)),
    dataDir: join(h.dir, "data"),
    time: manualClock().clock,
  });
  return { h, stop, logs };
}

test("B27: without a box command, the list is Podman's boxes in the box command's form, with no profiles and no log line", async () => {
  const dir = runDir();
  const port = (box: string, value: unknown) => ({ Labels: { [BOX_LABEL]: box, [PREVIEW_PORT_LABEL]: value } });
  writeFileSync(
    join(dir, "podman-ps.json"),
    JSON.stringify([
      container("web", port("web", "47100")),
      container("db", { State: "exited", Image: "localhost/paseo-agent-vault-box:old", ...port("db", "47199") }),
      // A preview port label outside PREVIEW_PORTS, or not written as the plugin writes one, gives no preview.
      container("low", port("low", "47099")),
      container("high", port("high", "47200")),
      container("zero", port("zero", "047100")),
      container("space", port("space", " 47100")),
      container("num", port("num", 47100)),
      container("text", port("text", "4710a")),
      container("none"),
      // Not a built-in box: a name that is not the label's container, no label, a state the list does not take.
      container("odd", { Names: ["odd"] }),
      container("two", { Names: [containerName("two"), "alias"] }),
      { ...container("bare"), Labels: {} },
      container("loud", { State: "Running Now" }),
      "not an object",
    ]),
  );
  const { boxes, logs } = parts(env(dir));
  const answer = await boxes.read();
  assert.equal(answer.available, true);
  assert.deepEqual(answer.boxes, [
    {
      name: "web",
      state: "running",
      imageCurrent: true,
      preview: "http://127.0.0.1:47100/",
      role: null,
      profile: null,
      memory: null,
    },
    {
      name: "db",
      state: "exited",
      imageCurrent: false,
      preview: "http://127.0.0.1:47199/",
      role: null,
      profile: null,
      memory: null,
    },
    ...["low", "high", "zero", "space", "num", "text", "none"].map((name) => ({
      name,
      state: "running",
      imageCurrent: true,
      preview: null,
      role: null,
      profile: null,
      memory: null,
    })),
  ]);
  assert.equal(answer.skipped, 5);
  // No profile and memory block: the built-in way offers none, which is no fault.
  assert.equal(answer.profiles, null);
  assert.deepEqual(logs, []);
  // Only the list ran, with exactly its argv, no shell, in /, with only the allowed variables.
  const seen = runs(dir);
  assert.deepEqual(
    seen.map((r) => r.argv),
    [[...PODMAN_LIST_ARGV]],
  );
  assert.equal(seen[0]?.cwd, "/");
  assert.deepEqual(seen[0]?.env, { PATH, XDG_RUNTIME_DIR: dir, LANG: "C.UTF-8" });
});

test("B27: without Podman on the PATH there is no box list and no log line; a Podman that fails gives one without its output", async () => {
  const dir = runDir();
  const absent = parts({ PATH: nodeFolder(), XDG_RUNTIME_DIR: dir });
  const none = await absent.boxes.read();
  assert.deepEqual(
    { ...none, checkedAt: "" },
    { available: false, boxes: [], skipped: 0, profiles: null, checkedAt: "", previewBase: DEFAULT_PREVIEW_BASE },
  );
  assert.deepEqual(absent.logs, []);

  writeFileSync(join(dir, "podman-ps.json"), `${MARKER} not json`);
  const failing = parts(env(dir));
  assert.equal((await failing.boxes.read()).available, false);
  assert.deepEqual(failing.logs, ["box command: output is not valid JSON"]);

  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify({ marker: MARKER }));
  failing.logs.length = 0;
  assert.equal((await failing.boxes.read()).available, false);
  assert.deepEqual(failing.logs, ["box command: output is not a JSON array"]);
});

test("B27: without Podman, a PATH folder the program check would refuse gives no log line either", async () => {
  const dir = runDir();
  const open = mkdtempSync(join(tmpdir(), "av-podman-open-"));
  chmodSync(open, 0o777);
  const { boxes, actions, logs } = parts({ PATH: `${open}:${nodeFolder()}`, XDG_RUNTIME_DIR: dir });
  assert.equal((await boxes.read()).available, false);
  assert.deepEqual(logs, []);
  assert.deepEqual(actions.start({ action: "stop", name: "web" }), { ok: true });
  await actions.settled();
  assert.deepEqual(
    actions.list().map((j) => [j.state, j.reason]),
    [["failed", "could not start"]],
  );
});

test("B27: a Podman the program check refuses starts nothing, and the log names its path and why", async () => {
  const dir = runDir();
  const unsafe = mkdtempSync(join(tmpdir(), "av-podman-unsafe-"));
  copyFileSync(join(podmanFolder(), "podman"), join(unsafe, "podman"));
  chmodSync(join(unsafe, "podman"), 0o757);
  const { boxes, actions, logs } = parts({ PATH: `${unsafe}:${nodeFolder()}`, XDG_RUNTIME_DIR: dir });
  assert.equal((await boxes.read()).available, false);
  assert.deepEqual(logs, [`box command: ${join(unsafe, "podman")} is writable by group or others`]);
  assert.deepEqual(actions.start({ action: "stop", name: "web" }), { ok: true });
  await actions.settled();
  assert.deepEqual(
    actions.list().map((j) => [j.state, j.reason]),
    [["failed", "could not start"]],
  );
  assert.equal(logs[1], `box action: ${join(unsafe, "podman")} is writable by group or others`);
  assert.deepEqual(runs(dir), []);
});

test("B27: Stop and Start run Podman on the box's container as jobs; a refusal says refused, never Podman's output", async () => {
  const dir = runDir();
  const { actions, logs } = parts(env(dir));
  assert.deepEqual(actions.start({ action: "stop", name: "web" }), { ok: true });
  assert.deepEqual(actions.start({ action: "start", name: "db" }), { ok: true });
  assert.deepEqual(actions.start({ action: "stop", name: "refuse-web" }), { ok: true });
  await actions.settled();
  assert.deepEqual(
    actions
      .list()
      .map((j) => [j.action, j.name, j.state, j.reason])
      .sort(),
    [
      ["start", "db", "done", null],
      ["stop", "refuse-web", "refused", null],
      ["stop", "web", "done", null],
    ],
  );
  assert.deepEqual(
    runs(dir)
      .map((r) => r.argv)
      .sort(),
    [
      ["start", containerName("db")],
      ["stop", containerName("refuse-web")],
      ["stop", containerName("web")],
    ],
  );
  assert.deepEqual(logs.sort(), [
    "box action: start db: done",
    "box action: stop refuse-web: refused",
    "box action: stop web: done",
  ]);
  assert.ok(!JSON.stringify(actions.list()).includes(MARKER));
});

test("B27: what the built-in way does not offer yet fails as could not start and runs nothing; busy and full hold as for a box command", async () => {
  const dir = runDir();
  const { actions, logs } = parts(env(dir));
  // New, Set Up Again and Delete are B29's and B30's (`server/built-in-boxes.ts`); without it here, they too fail
  // as could not start.
  for (const request of [
    { action: "new", name: "web" },
    { action: "renew", name: "db" },
    { action: "rm", name: "shop", data: true },
    { action: "profile", name: "app", profile: "lean" },
    { action: "memory", name: "api", memory: "8g" },
  ]) {
    assert.deepEqual(actions.start(request), { ok: true }, JSON.stringify(request));
    await actions.settled();
  }
  assert.ok(actions.list().every((j) => j.state === "failed" && j.reason === "could not start"));
  assert.ok(logs.includes("box action: new web: failed (the built-in way does not offer new)"));
  assert.deepEqual(runs(dir), []);

  // Jobs under way: a second action for a box is busy; past four at once, full; the plugin's stop ends them.
  const hanging = parts(env(dir));
  try {
    for (const name of ["hang-a", "hang-b", "hang-c", "hang-d"]) {
      assert.deepEqual(hanging.actions.start({ action: "stop", name }), { ok: true });
    }
    assert.deepEqual(hanging.actions.start({ action: "start", name: "hang-a" }), { ok: false, reason: "busy" });
    assert.deepEqual(hanging.actions.start({ action: "start", name: "web" }), { ok: false, reason: "full" });
    await until(() => runs(dir).length === 4, "the jobs' Podman noted their starts");
  } finally {
    // Also when an assert or the wait fails, so the stand-ins that never end do not outlive the test.
    hanging.command.stop();
  }
  await hanging.actions.settled();
  assert.ok(hanging.actions.list().every((j) => j.state === "failed" && j.reason === "stopped with the plugin"));
  assert.equal(hanging.actions.list().length, 4);
});

test("B27: with a box command set, Podman is never run", async () => {
  const dir = runDir();
  const { boxes, actions } = parts({ ...env(dir), AGENT_VAULT_BOX_COMMAND: boxFixture("box-act.mjs") });
  assert.equal((await boxes.read()).available, true);
  assert.deepEqual(actions.start({ action: "stop", name: "web" }), { ok: true });
  await actions.settled();
  assert.deepEqual(runs(dir), []);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "runs"), "utf8").split("\n")[0] ?? "").argv, ["stop", "web"]);
});

test("B91: through the plugin, the boxes answer names the preview base of the daemon's environment and lists each preview at it", async () => {
  const dir = runDir();
  const ported = { Labels: { [BOX_LABEL]: "web", [PREVIEW_PORT_LABEL]: "47100" } };
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web", ported)]));
  const { h, stop, logs } = startPlugin({ ...env(dir), [PREVIEW_BASE_VAR]: "https://box.example.com" });
  const answer = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
  await stop();
  assert.equal(answer.previewBase, "https://box.example.com");
  assert.deepEqual(
    answer.boxes.map((b) => [b.name, b.preview]),
    [["web", "https://box.example.com:47100/"]],
  );
  assert.deepEqual(
    logs.filter((line) => line.includes("preview base")),
    [],
  );
});

test("B91: a preview base the plugin does not take is logged once at the start, and the default stands", async () => {
  const dir = runDir();
  const ported = { Labels: { [BOX_LABEL]: "web", [PREVIEW_PORT_LABEL]: "47100" } };
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web", ported)]));
  const { h, stop, logs } = startPlugin({ ...env(dir), [PREVIEW_BASE_VAR]: "http://user@box.example.com/path" });
  const first = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
  const again = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
  await stop();
  for (const answer of [first, again]) {
    assert.equal(answer.previewBase, "http://127.0.0.1");
    assert.equal(answer.boxes[0]?.preview, "http://127.0.0.1:47100/");
  }
  const lines = logs.filter((line) => line.includes("preview base"));
  assert.equal(lines.length, 1, logs.join("\n"));
  assert.match(lines[0]!, /AGENT_VAULT_PREVIEW_BASE .*previews use http:\/\/127\.0\.0\.1/);
  assert.doesNotMatch(lines[0]!, /user@/);
});

test("B27: through the plugin, the boxes answer lists the built-in boxes and Stop runs as a job", async () => {
  const dir = runDir();
  writeFileSync(join(dir, "podman-ps.json"), JSON.stringify([container("web")]));
  const { h, stop } = startPlugin(env(dir));
  const answer = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {}));
  assert.equal(answer.available, true);
  assert.deepEqual(
    answer.boxes.map((b) => [b.name, b.state]),
    [["web", "running"]],
  );
  assert.equal(answer.profiles, null);
  assert.deepEqual(await h.rpc("agent-vault.boxes.action", { action: "stop", name: "web" }), { ok: true });
  await until(async () => {
    const jobs = boxesRpc.output.parse(await h.rpc("agent-vault.boxes", {})).jobs;
    return jobs.some((j) => j.state === "done");
  }, "the stop job is done");
  await stop();
  assert.ok(runs(dir).some((r) => r.argv.join(" ") === `stop ${containerName("web")}`));
});
