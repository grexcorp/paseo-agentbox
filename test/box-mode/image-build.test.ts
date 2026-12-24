// Invariant B28 with a real rootless Podman: a build has the owners of the image's files rewritten before it counts as
// done, so the first box finds that done; a second build makes the box out of date by its image's id; and the old image
// goes once no box uses it, a foreign one without a name never, also when a helper container Podman never started keeps it. Podman runs on a storage of this test's own, as other
// test files use the plugin's image name at the same time, and builds a small stand-in for the plugin's Containerfile.
// Fails, never skips, without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BOX_IMAGE, BoxImage } from "../../server/box-image";
import { BoxSource } from "../../server/box-source";
import { boxStateFolder, BuiltInBoxes } from "../../server/built-in-boxes";
import { DataFolder } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import { containerName, HELPER_LABEL, podmanOwnReadArgv } from "../../server/podman-boxes";
import { NO_UNIT } from "../box-fixtures";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { BOX_IMAGE_BASE, sh, testPreviewPort } from "./daemon";

const NAMES = [`b214-a-${process.pid}`, `b214-b-${process.pid}`] as const;
const LIMIT_MS = 180_000;
let base = "";
let podman = "";
const started: ChildProcess[] = [];
const relays: Server[] = [];

before(() => {
  base = tempDir("b214-");
  const bin = join(base, "bin");
  mkdirSync(bin);
  podman = join(bin, "podman");
  const standIn = join(base, "Containerfile");
  writeFileSync(
    standIn,
    `FROM ${BOX_IMAGE_BASE}\nRUN mkdir -p /home/node/.claude/projects && date +%N > /home/node/built\nUSER 1000:1000\nWORKDIR /home/node\nCMD ["sleep", "infinity"]\n`,
  );
  // The plugin's own calls, on the storage here; only a build's Containerfile is the stand-in's.
  writeFileSync(
    podman,
    `#!/bin/sh
for a do
  shift
  case "$a" in --file=*) a="--file=${standIn}" ;; --pull=newer) a="--pull=missing" ;; esac
  set -- "$@" "$a"
done
exec /usr/bin/podman --root "${join(base, "storage")}" --runroot "${join(base, "run")}" "$@"
`,
    { mode: 0o755 },
  );
});

after(() => {
  for (const child of started) child.kill("SIGKILL");
  for (const relay of relays) relay.close();
  if (podman !== "") spawnSync(podman, ["rm", "--force", "--time=0", "--ignore", ...NAMES.map(containerName)]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

test("B214 with a real Podman: a build leaves nothing to rewrite for the first box, a second build makes the box out of date, and the old image goes with its last box", async () => {
  const home = join(base, "home");
  mkdirSync(home);
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${join(base, "bin")}:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: join(base, "paseo"),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  };
  const profile = hostProfile(daemonEnv);
  const command = new BoxCommand({ daemonEnv, profile, lifetime: new Lifetime(), cgroup: async () => NO_UNIT });
  const data = new DataFolder(join(base, "data"), { land: (write) => write() });
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  const said = () => logs.join("\n");
  const image = new BoxImage({ command, data, log });
  const list = new BoxSource({ command, currentImage: () => image.currentId(), log });
  const boxes = new BuiltInBoxes({ command, data, image, daemonEnv, profile, caFile: async () => null, log });
  const projects = await Promise.all(
    NAMES.map(async (name) => {
      const project = join(base, "code", name);
      mkdirSync(project, { recursive: true });
      const state = boxStateFolder(data, name);
      mkdirSync(state, { recursive: true });
      const port = await testPreviewPort();
      writeFileSync(join(state, "box.json"), JSON.stringify({ port, project, worktrees: null }));
      return { id: name, rootPath: project };
    }),
  );
  const create = async (name: string) => {
    const made = await boxes.create(name, name, async () => projects, LIMIT_MS);
    assert.equal(made.kind, "done", `${JSON.stringify(made)}\n${said()}`);
  };
  const current = async () =>
    Object.fromEntries((await list.read()).boxes.map(({ name, imageCurrent }) => [name, imageCurrent]));
  const id = () => sh(podman, ["image", "inspect", "--format", "{{.Id}}", BOX_IMAGE]).trim();
  const there = (of: string) => spawnSync(podman, ["image", "exists", of]).status === 0;
  /** The layers with rewritten owners Podman keeps for the image `of`. */
  const rewritten = (of: string): string[] => {
    const file = join(base, "storage", "overlay-images", "images.json");
    const images = JSON.parse(readFileSync(file, "utf8")) as Array<{ id: string; "mapped-layers"?: string[] }>;
    return images.find((entry) => entry.id === of)?.["mapped-layers"] ?? [];
  };

  assert.deepEqual(image.build(), { ok: true });
  await image.settled();
  assert.equal(image.job()?.state, "done", said());
  const first = id();
  assert.equal(await image.currentId(), first);
  const layers = rewritten(first);
  assert.equal(layers.length, 1, "the build had the owners rewritten");
  for (const name of NAMES) await create(name);
  assert.deepEqual(rewritten(first), layers, "the first box had nothing rewritten");
  assert.deepEqual(await current(), { [NAMES[0]]: true, [NAMES[1]]: true });

  // An image without a name that is not the plugin's.
  const foreign = sh(podman, ["commit", "--quiet", containerName(NAMES[0])]).trim();

  const renewed = await boxes.renew(NAMES[0], LIMIT_MS);
  assert.equal(renewed.kind, "done", `${JSON.stringify(renewed)}\n${said()}`);
  await image.settled();
  const second = id();
  assert.notEqual(second, first);
  assert.deepEqual(await current(), { [NAMES[0]]: true, [NAMES[1]]: false });
  assert.ok(there(first), "the other box still runs from it");

  const swapped = await boxes.renew(NAMES[1], LIMIT_MS, "there");
  assert.equal(swapped.kind, "done", `${JSON.stringify(swapped)}\n${said()}`);
  await image.settled();
  assert.equal(id(), second, "no build");
  assert.deepEqual(await current(), { [NAMES[0]]: true, [NAMES[1]]: true });
  assert.ok(there(foreign), "a foreign image stays");
  // The foreign one is built on the first, so Podman keeps that until it is gone.
  sh(podman, ["rmi", foreign]);
  image.tidy();
  await image.settled();
  assert.ok(!there(first), "the old image is gone");
  assert.ok(there(second));
  assert.deepEqual(
    logs.filter((line) => line.includes("could not be removed")),
    [],
  );
});

test("B235 with a real Podman over its socket: a helper whose call ended before Podman made its container stays, never started; a later clean-up removes it and the old image, not a running or a foreign container", async () => {
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${join(base, "bin")}:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    HOME: join(base, "home"),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  };
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const data = new DataFolder(join(base, "data-left"), { land: (write) => write() });
  const logs: string[] = [];
  let ahead = 0;
  const image = new BoxImage({ command, data, log: (line) => logs.push(line), now: () => Date.now() + ahead });
  const build = async () => {
    assert.deepEqual(image.build(), { ok: true });
    await image.settled();
    assert.equal(image.job()?.state, "done", logs.join("\n"));
    return sh(podman, ["image", "inspect", "--format", "{{.Id}}", BOX_IMAGE]).trim();
  };
  const first = await build();

  const socket = join(base, "podman.sock");
  const service = spawn(podman, ["--log-level=info", "system", "service", "--time=0", `unix://${socket}`], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  started.push(service);
  let said = "";
  service.stderr.on("data", (chunk: Buffer) => (said += chunk.toString()));
  await until(() => existsSync(socket), "the Podman service's socket", { timeoutMs: 30_000, everyMs: 100 });
  // Podman is busy just as the container is asked for: its lock on the containers is held here from then on. Not before,
  // as the client's look at the image needs the same lock.
  const lock = join(base, "storage", "overlay-containers", "containers.lock");
  const program = `import fcntl, sys, time
f = open(sys.argv[1], "r+")
fcntl.lockf(f, fcntl.LOCK_EX)
print("held", flush=True)
time.sleep(600)`;
  let holder: ChildProcess | undefined;
  const hold = () =>
    new Promise<void>((resolve) => {
      const child = spawn("/usr/bin/python3", ["-c", program, lock], { stdio: ["ignore", "pipe", "inherit"] });
      child.stdout.once("data", () => resolve());
      started.push(child);
      holder = child;
    });
  // Between the client and the service: passes every byte on, and an end of the client as it comes.
  const between = join(base, "between.sock");
  const relay = createServer((from) => {
    const to = connect(socket);
    from.on("data", (chunk: Buffer) => {
      if (holder !== undefined || !/^POST \S+\/containers\/create/.test(chunk.toString("latin1")))
        return void to.write(chunk);
      from.pause();
      void hold().then(() => {
        to.write(chunk);
        from.resume();
      });
    });
    to.on("data", (chunk: Buffer) => from.write(chunk));
    for (const [one, other] of [
      [from, to],
      [to, from],
    ] as const)
      one.on("error", () => undefined).on("close", () => other.destroy());
  });
  relays.push(relay);
  await new Promise<void>((resolve) => relay.listen(between, resolve));
  const own = join(base, "own-containerfile");
  writeFileSync(own, "ARG BOX_IMAGE\n");
  const client = spawn("/usr/bin/podman", [...podmanOwnReadArgv(own, 64 * 1024)], {
    env: { ...daemonEnv, CONTAINER_HOST: `unix://${between}` },
    stdio: "ignore",
  });
  started.push(client);
  const inode = `:${statSync(lock).ino} `;
  await until(
    () =>
      readFileSync("/proc/locks", "utf8")
        .split("\n")
        .some((line) => holder !== undefined && line.includes("->") && line.includes(inode)),
    "the service waits for the lock",
    { timeoutMs: 60_000 },
  );
  // The call's time is over, as the plugin's runner ends it.
  client.kill("SIGKILL");
  await until(() => client.signalCode !== null, "the client ended");
  holder?.kill("SIGKILL");
  const helpers = () =>
    JSON.parse(sh(podman, ["ps", "--all", `--filter=label=${HELPER_LABEL}`, "--format=json"])) as Array<{
      Id: string;
      State: string;
      ImageID: string;
    }>;
  await until(() => helpers().length === 1, "the helper's container", { timeoutMs: 60_000, everyMs: 200 }).catch(
    (error: unknown) => assert.fail(`${String(error)}\n${said.slice(-4000)}`),
  );
  const [left] = helpers();
  assert.deepEqual([left!.State, left!.ImageID], ["created", first]);

  // One set up but not started, a running one, and a foreign one that never started.
  const make = (...args: string[]) => sh(podman, [...args, "--network=none", BOX_IMAGE, "sleep", "infinity"]).trim();
  const initialized = make("create", `--label=${HELPER_LABEL}`);
  sh(podman, ["init", initialized]);
  const second = await build();
  assert.ok(
    second !== first && spawnSync(podman, ["image", "exists", first]).status === 0,
    "a new one keeps its image",
  );
  assert.deepEqual(
    helpers()
      .map(({ Id }) => Id)
      .sort(),
    [left!.Id, initialized].sort(),
  );
  const running = make("run", "--detach", `--label=${HELPER_LABEL}`);
  const foreign = make("create");

  ahead = 2 * 60 * 60_000;
  image.tidy();
  await image.settled();
  assert.deepEqual(
    helpers().map(({ Id }) => Id),
    [running],
    logs.join("\n"),
  );
  assert.equal(spawnSync(podman, ["container", "exists", foreign]).status, 0);
  assert.equal(spawnSync(podman, ["image", "exists", first]).status, 1, "the old image is gone");
  assert.deepEqual(
    logs.filter((line) => line.includes("could not be removed")),
    [],
  );
  sh(podman, ["rm", "--force", "--time=0", running, foreign]);
});

test("B221 with a real Podman: a failed build says its step, Podman's reason and the step's last lines, never the step's text", async () => {
  writeFileSync(join(base, "Containerfile"), `FROM ${BOX_IMAGE_BASE}\nRUN echo printed-words; exit 7 # step-text\n`);
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${join(base, "bin")}:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    HOME: join(base, "home"),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  };
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const data = new DataFolder(join(base, "data-failed"), { land: (write) => write() });
  const logs: string[] = [];
  const image = new BoxImage({ command, data, log: (line) => logs.push(line) });
  assert.deepEqual(image.build(), { ok: true });
  await image.settled();
  const line = logs.find((said) => said.startsWith("box image: build: failed")) ?? "";
  assert.match(line, /\(step 2\/2 RUN, exit 7: .*exit status 7; last output: .*printed-words/, logs.join("\n"));
  assert.doesNotMatch(line, /step-text/);
});
