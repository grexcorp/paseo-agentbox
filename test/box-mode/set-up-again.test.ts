// Invariant B30 with a real rootless Podman: *Set Up Again* (`BuiltInBoxes.renew`) stops the old container and puts it
// aside, starts the new one on the same ports and home and only then removes the old one; a new one that does not start,
// as another program holds one of its preview ports, brings the old one back. The image is a stand-in for the plugin's.
// The renames and the list of a box's containers are also run over Podman's socket, as in box mode. Fails, never skips,
// without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BoxWork } from "../../server/box-work";
import { ownImageName } from "../../server/box-image";
import { boxStateFolder, BuiltInBoxes, type BuiltInBoxesOptions } from "../../server/built-in-boxes";
import type { CaFileNow } from "../../server/ca-file";
import { DataFolder } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import {
  asideName,
  boxContainers,
  containerName,
  mountsCa,
  onlyIdles,
  podmanBoxContainersArgv,
  podmanMountsArgv,
  podmanProcessesArgv,
  podmanRenameArgv,
} from "../../server/podman-boxes";
import { previewPorts } from "../../shared/box-record";
import { NO_UNIT } from "../box-fixtures";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { BOX_IMAGE_BASE, sh, testPreviewPort } from "./daemon";

const NAME = `b213-${process.pid}`;
/** The stand-in's tag, one of this run's own in the form `podmanRunArgv` takes. */
const IMAGE = ownImageName(`b213 ${process.pid}`);
const LIMIT_MS = 180_000;
let base = "";
let service: ChildProcess | undefined;

before(() => {
  base = tempDir("b213-");
  const build = join(base, "build");
  mkdirSync(build);
  writeFileSync(
    join(build, "Containerfile"),
    `FROM ${BOX_IMAGE_BASE}\nRUN mkdir -p /home/node/.claude/projects\nUSER 1000:1000\nWORKDIR /home/node\nCMD ["sleep", "infinity"]\n`,
  );
  sh("podman", ["build", "--quiet", `--tag=${IMAGE}`, build]);
});

after(() => {
  service?.kill("SIGTERM");
  spawnSync("podman", ["rm", "--force", "--time=0", "--ignore", containerName(NAME), asideName(NAME)]);
  spawnSync("podman", ["rmi", "--force", IMAGE]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

/** The id and state of the container `name`. */
const inspect = (name: string) => sh("podman", ["inspect", "--format", "{{.Id}} {{.State.Status}}", name]).trim();
const gone = (name: string) => spawnSync("podman", ["container", "exists", name]).status === 1;

test("B30 with a real Podman: Set Up Again swaps the container and removes the old one; with a preview port taken the old one runs again; a stopped box stays stopped, one in which a program started by hand runs stays as it is", async () => {
  const home = join(base, "home");
  const project = join(base, "code", NAME);
  for (const dir of [home, project]) mkdirSync(dir, { recursive: true });
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: join(base, "paseo"),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  };
  const profile = hostProfile(daemonEnv);
  const command = new BoxCommand({ daemonEnv, profile, lifetime: new Lifetime(), cgroup: async () => NO_UNIT });
  const data = new DataFolder(join(base, "data"), { land: (write) => write() });
  const image: BuiltInBoxesOptions["image"] = {
    fresh: async () => ({ ok: true, image: IMAGE }),
    job: () => null,
    target: async () => ({ ok: true, image: IMAGE, own: null }),
    recent: async () => true,
    ready: async () => null,
    missed: () => null,
    work: new BoxWork(),
    tidy: () => undefined,
  };
  const logs: string[] = [];
  let previews = 1;
  let caFile: CaFileNow = null;
  const boxes = new BuiltInBoxes({
    command,
    data,
    image,
    daemonEnv,
    profile,
    caFile: async () => caFile,
    previews: async () => previews,
    log: (line) => logs.push(line),
  });
  const state = boxStateFolder(data, NAME);
  const port = await testPreviewPort();
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "box.json"), JSON.stringify({ port, project, worktrees: null }));
  const said = () => logs.join("\n");
  const made = await boxes.create(NAME, "prj", async () => [{ id: "prj", rootPath: project }], LIMIT_MS);
  assert.equal(made.kind, "done", `${JSON.stringify(made)}\n${said()}`);
  const first = inspect(containerName(NAME));
  assert.match(first, / running$/);

  // The way back: the new container wants a second port, which another program holds.
  const record = readFileSync(join(state, "box.json"), "utf8");
  previews = 2;
  const taken = createServer();
  await new Promise<void>((done, fail) => {
    taken.once("error", fail);
    taken.listen(previewPorts(port, 2)[1], "127.0.0.1", done);
  });
  const refused = await boxes.renew(NAME, LIMIT_MS);
  await new Promise((done) => taken.close(done));
  assert.equal(refused.kind === "failed" && refused.failure, "portTaken", `${JSON.stringify(refused)}\n${said()}`);
  assert.equal(inspect(containerName(NAME)), first, "the old container runs again");
  assert.ok(gone(asideName(NAME)));
  assert.equal(readFileSync(join(state, "box.json"), "utf8"), record);
  assert.ok(!readdirSync(state).some((file) => ["creating", "swap.json"].includes(file)));

  // The way there.
  const renewed = await boxes.renew(NAME, LIMIT_MS);
  assert.equal(renewed.kind, "done", `${JSON.stringify(renewed)}\n${said()}`);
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
  caFile = "missing";
  assert.equal((await boxes.renew(NAME, LIMIT_MS, "there", false)).kind, "done", said());
  const own = join(base, "ca.pem");
  copyFileSync(join(import.meta.dirname, "..", "fixtures", "ca-a.pem"), own);
  caFile = { path: own, fetched: false };
  assert.equal((await boxes.renew(NAME, LIMIT_MS, "there", false)).kind, "done", said());
  const withCa = inspect(containerName(NAME));
  caFile = "missing";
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
  const listed = () => boxContainers(remote(podmanBoxContainersArgv(NAME)), NAME);
  remote(podmanRenameArgv(NAME, "aside"));
  assert.deepEqual(listed(), { box: null, aside: "exited" });
  remote(podmanRenameArgv(NAME, "back"));
  assert.deepEqual(listed(), { box: "exited", aside: null });
  remote(["start", containerName(NAME)]);
  assert.ok(onlyIdles(remote(podmanProcessesArgv(NAME))), "nothing runs in it, over the socket too");
});
