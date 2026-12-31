// Invariants B30 and B47 with a real rootless Podman: *Set Up Again* (`BuiltInBoxes.renew`) stops the old container and
// puts it aside, starts the new one on the same ports and home and only then removes the old one; a new one that does not
// start, as another program holds one of its preview ports, brings the old one back at an update and moves on at a press. A forced *Restart* lets the programs
// in the box end by themselves first, and so does a forced update, once Podman named them (B40). A box made so opens a file attached in Paseo only by its path (B29). The image is a stand-in for the plugin's. The renames and the list of a box's
// containers are also run over Podman's socket, as in box mode. Fails, never skips, without Podman. Not part of
// `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { ownImageName } from "../../server/box-image";
import { holdsFrom } from "../../server/box-programs";
import {
  asideName,
  boxContainers,
  containerName,
  mountsCa,
  onlyIdles,
  podmanBoxContainersArgv,
  podmanMountsArgv,
  podmanProcessesArgv,
  podmanProgramsArgv,
  podmanTimesArgv,
  podmanRenameArgv,
  podmanWorkdirArgv,
  workdirOf,
} from "../../server/podman-boxes";
import { previewPorts } from "../../shared/box-record";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { sh } from "./daemon";
import { buildStandIn, LIMIT_MS, madeBox, removeAll } from "./made-box";

const NAME = `b213-${process.pid}`;
const FORCED = `b254-${process.pid}`;
const UPDATED = `b316-${process.pid}`;
const ATTACHED = `b193-${process.pid}`;
/** The stand-in's tag, one of this run's own in the form `podmanRunArgv` takes. */
const IMAGE = ownImageName(`b213 ${process.pid}`);
let base = "";
let service: ChildProcess | undefined;

before(() => {
  base = tempDir("b213-");
  buildStandIn(base, IMAGE);
});

after(() => {
  service?.kill("SIGTERM");
  removeAll(base, IMAGE, [NAME, FORCED, UPDATED, ATTACHED]);
});

/** The id and state of the container `name`. */
const inspect = (name: string) => sh("podman", ["inspect", "--format", "{{.Id}} {{.State.Status}}", name]).trim();
const gone = (name: string) => spawnSync("podman", ["container", "exists", name]).status === 1;

test("B30 with a real Podman: Set Up Again swaps the container and removes the old one; with a preview port taken the old one runs again at an update, and a press gives the box the next free ports; a stopped box stays stopped, one in which a program started by hand runs stays as it is", async () => {
  const { boxes, state, port, said, now } = await madeBox(base, NAME, IMAGE);
  const first = inspect(containerName(NAME));
  assert.match(first, / running$/);

  // The way back: the new container wants a second port, which another program holds.
  const record = readFileSync(join(state, "box.json"), "utf8");
  now.previews = 2;
  const taken = createServer();
  await new Promise<void>((done, fail) => {
    taken.once("error", fail);
    taken.listen(previewPorts(port, 2)[1], "127.0.0.1", done);
  });
  const refused = await boxes.renew(NAME, LIMIT_MS, "there", false);
  assert.equal(refused.kind === "failed" && refused.failure, "portTaken", `${JSON.stringify(refused)}\n${said()}`);
  assert.equal(inspect(containerName(NAME)), first, "the old container runs again");
  assert.ok(gone(asideName(NAME)));
  assert.equal(readFileSync(join(state, "box.json"), "utf8"), record);
  assert.ok(!readdirSync(state).some((file) => ["creating", "swap.json"].includes(file)));

  // The way there: all its ports move (B314). Stopped, its port is another program's, which *Start* names.
  const renewed = await boxes.renew(NAME, LIMIT_MS);
  await new Promise((done) => taken.close(done));
  assert.equal(renewed.kind, "done", `${JSON.stringify(renewed)}\n${said()}`);
  assert.equal(renewed.moved?.from, port);
  const at = renewed.moved!.to;
  assert.equal((await boxes.setState("stop", NAME, LIMIT_MS)).kind, "done", said());
  const other = createServer();
  await new Promise<void>((done, fail) => {
    other.once("error", fail);
    other.listen(at, "127.0.0.1", done);
  });
  const start = await boxes.setState("start", NAME, LIMIT_MS);
  await new Promise((done) => other.close(done));
  assert.deepEqual(start.kind === "failed" && [start.failure, start.port], ["portTaken", at], JSON.stringify(start));
  assert.equal((await boxes.setState("start", NAME, LIMIT_MS)).kind, "done", said());
  const second = inspect(containerName(NAME));
  assert.match(second, / running$/);
  assert.notEqual(second, first);
  assert.ok(gone(asideName(NAME)));

  // A program started by hand has no session: the box stays as it is, also a paused one (B32).
  sh("podman", ["exec", "--detach", containerName(NAME), "sleep", "300"]);
  assert.equal((await boxes.renew(NAME, LIMIT_MS)).kind, "inUse", said());
  sh("podman", ["pause", containerName(NAME)]);
  assert.equal((await boxes.renew(NAME, LIMIT_MS)).kind, "inUse", said());
  assert.equal(inspect(containerName(NAME)), second.replace("running", "paused"));
  sh("podman", ["unpause", containerName(NAME)]);
  const running = () => sh("podman", [...podmanProcessesArgv(NAME)]);
  const pid = /^\s*([0-9]+)\s+sleep 300\s*$/m.exec(running())?.[1];
  assert.ok(pid, running());
  sh("podman", ["exec", containerName(NAME), "sh", "-c", `kill ${pid}`]);
  await until(() => onlyIdles(running()), "the program has ended");

  // A paused box, which Podman does not stop as it is.
  sh("podman", ["pause", containerName(NAME)]);
  const unpaused = await boxes.renew(NAME, LIMIT_MS);
  assert.equal(unpaused.kind, "done", `${JSON.stringify(unpaused)}\n${said()}`);
  assert.match(inspect(containerName(NAME)), / running$/);
  assert.notEqual(inspect(containerName(NAME)), second);

  // An update never takes the proxy's CA from a box (B40); one that has none is updated.
  now.caFile = "missing";
  assert.equal((await boxes.renew(NAME, LIMIT_MS, "there", false)).kind, "done", said());
  const own = join(base, "ca.pem");
  copyFileSync(join(import.meta.dirname, "..", "fixtures", "ca-a.pem"), own);
  now.caFile = { path: own, fetched: false };
  assert.equal((await boxes.renew(NAME, LIMIT_MS, "there", false)).kind, "done", said());
  const withCa = inspect(containerName(NAME));
  now.caFile = "missing";
  const kept = await boxes.renew(NAME, LIMIT_MS, "there", false);
  assert.equal(kept.kind === "failed" && kept.failure, "noCa", `${JSON.stringify(kept)}\n${said()}`);
  assert.equal(inspect(containerName(NAME)), withCa);

  // A stopped box is stopped again.
  assert.equal((await boxes.setState("stop", NAME, LIMIT_MS)).kind, "done");
  const again = await boxes.renew(NAME, LIMIT_MS);
  assert.equal(again.kind, "done", `${JSON.stringify(again)}\n${said()}`);
  assert.match(inspect(containerName(NAME)), / exited$/);
  assert.ok(gone(asideName(NAME)));

  // Over the socket, as in box mode: the same names, there and back.
  const socket = join(base, "podman.sock");
  service = spawn("podman", ["system", "service", "--time=0", `unix://${socket}`], { stdio: "ignore" });
  await until(() => existsSync(socket), "the Podman service's socket", { timeoutMs: 30_000, everyMs: 100 });
  const env = { ...process.env, CONTAINER_HOST: `unix://${socket}` };
  const remote = (argv: readonly string[]) => {
    const r = spawnSync("podman", argv, { encoding: "utf8", env, timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(mountsCa(remote(podmanMountsArgv(NAME))), false, "Set Up Again left it without the CA");
  const { project } = JSON.parse(readFileSync(join(state, "box.json"), "utf8")) as { project: string };
  assert.equal(workdirOf(remote(podmanWorkdirArgv(NAME))), project, "Podman says whose the box is");
  const listed = () => boxContainers(remote(podmanBoxContainersArgv(NAME)), NAME);
  remote(podmanRenameArgv(NAME, "aside"));
  assert.deepEqual(listed(), { box: null, aside: "exited" });
  remote(podmanRenameArgv(NAME, "back"));
  assert.deepEqual(listed(), { box: "exited", aside: null });
  remote(["start", containerName(NAME)]);
  assert.ok(onlyIdles(remote(podmanProcessesArgv(NAME))), "nothing runs in it, over the socket too");
  assert.match(remote(podmanTimesArgv(NAME)), /^\s*1\s+\S+s\s*$/m, "its first process, with its age");
  assert.match(remote(podmanProgramsArgv(NAME)), /^\s*1\s+\S/m, "and with its name");
});

/** Writes that it runs, and once asked to end takes a moment for its last write. */
const TIDY = `const { writeFileSync } = require("node:fs");
process.on("SIGTERM", () => setTimeout(() => { writeFileSync("/home/node/tidy", "ended"); process.exit(); }, 300));
setInterval(() => undefined, 1000);
writeFileSync("/home/node/tidy", "runs");`;
/** Runs on when it is asked to end. */
const STUBBORN = `process.on("SIGTERM", () => undefined);
setInterval(() => undefined, 1000);
require("node:fs").writeFileSync("/home/node/stubborn", "runs");`;

/** What of the box `name` a program's script wrote into `file` of its home, and how to begin such a program there. */
const programsIn = (name: string) => {
  const read = (file: string) =>
    spawnSync("podman", ["exec", containerName(name), "cat", `/home/node/${file}`], { encoding: "utf8" }).stdout;
  const begin = async (file: string, script: string) => {
    sh("podman", ["exec", containerName(name), "rm", "-f", `/home/node/${file}`]);
    sh("podman", ["exec", "--detach", containerName(name), "node", "-e", script]);
    await until(() => read(file) === "runs", `${file} runs`, { timeoutMs: 30_000, everyMs: 100 });
  };
  return { read, begin };
};

test("B47 with a real Podman: a forced Restart lets a program in the box write its last before it ends, one that ignores that ends with the box, and the box runs again with nothing else in it", async () => {
  const { boxes, said } = await madeBox(base, FORCED, IMAGE);
  const { read, begin } = programsIn(FORCED);
  const id = inspect(containerName(FORCED));

  // Without the force a program that has no session is cut off with the container.
  await begin("tidy", TIDY);
  assert.equal((await boxes.setState("restart", FORCED, LIMIT_MS)).kind, "done", said());
  assert.equal(read("tidy"), "runs");

  for (const programs of [[], ["stubborn"]]) {
    await begin("tidy", TIDY);
    for (const file of programs) await begin(file, STUBBORN);
    const forced = await boxes.setState("restart", FORCED, LIMIT_MS, "force");
    assert.equal(forced.kind, "done", `${JSON.stringify(forced)}\n${said()}`);
    assert.equal(read("tidy"), "ended");
    assert.equal(inspect(containerName(FORCED)), id, "the same container, running");
    assert.ok(onlyIdles(sh("podman", [...podmanProcessesArgv(FORCED)])), "nothing else runs in it");
  }
});

test("B316 with a real Podman: the programs that keep a box from its update are named with their start, and a forced update lets them write their last before the box is swapped", async () => {
  const { boxes, said } = await madeBox(base, UPDATED, IMAGE);
  const { read, begin } = programsIn(UPDATED);
  const before = Date.now();
  await begin("tidy", TIDY);
  await begin("stubborn", STUBBORN);
  const list = (argv: readonly string[]) => sh("podman", [...argv]);
  const lists = {
    times: list(podmanTimesArgv(UPDATED)),
    words: list(podmanProcessesArgv(UPDATED)),
    names: list(podmanProgramsArgv(UPDATED)),
  };
  const names = JSON.stringify(lists);
  const holds = holdsFrom(lists, false, Date.now());
  assert.deepEqual([holds?.programs.map(({ name }) => name), holds?.more], [["node", "node"], 0], names);
  for (const { since } of holds!.programs) {
    const at = Date.parse(since ?? "");
    assert.ok(at > before - 5_000 && at < Date.now() + 5_000, `${since}\n${names}`);
  }
  const id = inspect(containerName(UPDATED));
  assert.equal((await boxes.renew(UPDATED, LIMIT_MS, "there", false)).kind, "inUse", said());
  assert.equal(inspect(containerName(UPDATED)), id);
  assert.equal(read("tidy"), "runs");
  const forced = await boxes.renew(UPDATED, LIMIT_MS, "there", false, true);
  assert.equal(forced.kind, "done", `${JSON.stringify(forced)}\n${said()}`);
  assert.equal(read("tidy"), "ended");
  assert.match(inspect(containerName(UPDATED)), / running$/);
  assert.notEqual(inspect(containerName(UPDATED)), id);
  assert.ok(onlyIdles(list(podmanProcessesArgv(UPDATED))), "nothing else runs in it");
});

test("B29 with a real Podman: outside box mode a box opens a file attached in Paseo by its path, and can't list what else is attached", async () => {
  const uploads = join(base, ATTACHED, "paseo", "uploads");
  const file = join(uploads, "upload_1", "note.txt");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "attached\n");
  // As Paseo makes them with the usual umask.
  for (const folder of [uploads, dirname(file)]) chmodSync(folder, 0o755);
  chmodSync(file, 0o644);
  await madeBox(base, ATTACHED, IMAGE);
  const inBox = (...argv: string[]) =>
    spawnSync("podman", ["exec", "--user=1000:1000", containerName(ATTACHED), ...argv], { encoding: "utf8" });
  const read = inBox("cat", file);
  assert.equal(read.stdout, "attached\n", read.stderr);
  const listed = inBox("ls", uploads);
  assert.notEqual(listed.status, 0, listed.stdout);
  assert.match(listed.stderr, /Permission denied/);
  assert.deepEqual(readdirSync(uploads), ["upload_1"], "the daemon still lists it");
});
