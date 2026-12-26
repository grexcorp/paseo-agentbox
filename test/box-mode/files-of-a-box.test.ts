// Invariant B43 with a real rootless Podman: the Files screen's calls (`BoxFiles`) list, read, write, rename and remove
// in a running box as its user, a full part of a file goes both ways unchanged, also over Podman's socket as in box
// mode, and a link in the box leads to no file of the host. The image is a stand-in for the plugin's. Fails, never skips,
// without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BoxFiles } from "../../server/box-files";
import { ownImageName } from "../../server/box-image";
import { BoxWork } from "../../server/box-work";
import { boxStateFolder, BuiltInBoxes, type BuiltInBoxesOptions } from "../../server/built-in-boxes";
import { DataFolder } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import {
  BOX_HOME,
  containerName,
  fileAnswer,
  onlyIdles,
  podmanFilesArgv,
  podmanProcessesArgv,
} from "../../server/podman-boxes";
import { FILE_MAX_BYTES, FILE_PART_BYTES } from "../../shared/box-files";
import { NO_UNIT } from "../box-fixtures";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { BOX_IMAGE_BASE, sh, testPreviewPort } from "./daemon";

const NAME = `b43-${process.pid}`;
/** The stand-in's tag, one of this run's own in the form `podmanRunArgv` takes. */
const IMAGE = ownImageName(`b43 ${process.pid}`);
const LIMIT_MS = 180_000;
let base = "";
let service: ChildProcess | undefined;

before(() => {
  base = tempDir("b43-");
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
  spawnSync("podman", ["rm", "--force", "--time=0", "--ignore", containerName(NAME)]);
  spawnSync("podman", ["rmi", "--force", IMAGE]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

const DONE = { ok: true };
const no = (why: string) => ({ ok: false, why });

test("B43 with a real Podman: files go into a box and out of it unchanged, as the box's user, and no link in it leads to the host's; also over Podman's socket", async () => {
  const home = join(base, "home");
  const project = join(base, "code", NAME);
  for (const dir of [home, project]) mkdirSync(dir, { recursive: true });
  // The host's own file, beside the project folder: no box mounts it.
  const secret = join(base, "code", "secret");
  writeFileSync(secret, "the host's");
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
  const log = (line: string) => void logs.push(line);
  const boxes = new BuiltInBoxes({ command, data, image, daemonEnv, profile, caFile: async () => null, log });
  const state = boxStateFolder(data, NAME);
  mkdirSync(state, { recursive: true });
  const record = { port: await testPreviewPort(), project, worktrees: null };
  writeFileSync(join(state, "box.json"), JSON.stringify(record));
  const made = await boxes.create(NAME, "prj", async () => [{ id: "prj", rootPath: project }], LIMIT_MS);
  assert.equal(made.kind, "done", `${JSON.stringify(made)}\n${logs.join("\n")}`);

  const inBox = (script: string, user = "1000:1000") =>
    sh("podman", ["exec", `--user=${user}`, containerName(NAME), "sh", "-c", script]).trim();
  const files = new BoxFiles({ command, record: (name) => boxes.record(name), used: () => undefined, log });
  const at = { box: NAME, place: "project" as const };
  const worktrees = (await boxes.record(NAME))!.worktrees!;
  assert.deepEqual(await files.places({ box: NAME }), {
    ok: true,
    places: [
      { place: "project", folder: project },
      { place: "worktrees", folder: worktrees },
      { place: "home", folder: BOX_HOME },
    ],
  });
  assert.deepEqual(await files.list({ box: NAME, place: "worktrees", path: [] }), {
    ...{ ok: true, entries: [], more: 0, unnamable: 0, kept: 0 },
  });

  // Up and down, in more than one part, and it is the box user's.
  const bytes = randomBytes(FILE_PART_BYTES + 1000);
  const id = "0123456789abcdef";
  for (const offset of [0, FILE_PART_BYTES]) {
    const part = bytes.subarray(offset, offset + FILE_PART_BYTES).toString("base64");
    const upload = { ...at, path: ["up load"], id, offset, size: bytes.length, replace: false, data: part };
    assert.deepEqual(await files.write(upload), DONE, logs.join("\n"));
  }
  assert.equal(inBox(`stat -c '%u %a' '${project}/up load'`), "1000 644");
  const first = await files.read({ ...at, path: ["up load"], offset: 0, stamp: null });
  assert.ok(first.ok, logs.join("\n"));
  const second = await files.read({ ...at, path: ["up load"], offset: FILE_PART_BYTES, stamp: first.stamp });
  assert.ok(second.ok, logs.join("\n"));
  assert.ok(Buffer.concat([first, second].map((part) => Buffer.from(part.data, "base64"))).equals(bytes));

  // What the box's user may not do there, nobody does for them; and a link of the box's leads nowhere.
  inBox(`mkdir -p '${project}/closed/in' && chmod 0 '${project}/closed'`);
  assert.deepEqual(await files.list({ ...at, path: ["closed"] }), no("denied"));
  assert.deepEqual(await files.change({ ...at, does: "makeFolder", path: ["closed", "a"] }), no("denied"));
  inBox(`cd '${project}' && ln -s '${secret}' host && ln -s /etc/passwd own && ln -s '${join(base, "code")}' way`);
  for (const link of ["host", "own"])
    assert.deepEqual(await files.read({ ...at, path: [link], offset: 0, stamp: null }), no("otherKind"));
  assert.equal((await files.read({ ...at, path: ["way", "secret"], offset: 0, stamp: null })).ok, false);
  const all = (did: number) => ({ ok: true, did, stayed: [] });
  // Packed by the image's own tar, a link as a link: the host's file is not in it.
  const both = [
    { name: "up load", kind: "file" as const },
    { name: "host", kind: "link" as const },
  ];
  assert.deepEqual(await files.change({ ...at, does: "pack", path: [], entries: both, as: "all.tar.gz" }), DONE);
  assert.equal(
    inBox(`cd '${project}' && tar -tvzf all.tar.gz | cut -c1 | tr -d '\\n' && tar -xOzf all.tar.gz host | wc -c`),
    "-l0",
  );
  assert.deepEqual(await files.change({ ...at, does: "makeFolder", path: ["sub"] }), DONE);
  assert.deepEqual(await files.entries({ ...at, does: "move", path: [], entries: both, into: ["sub"] }), all(2));
  assert.deepEqual(await files.entries({ ...at, does: "remove", path: ["sub"], entries: both.slice(1) }), all(1));
  assert.ok(existsSync(secret));

  assert.deepEqual(await files.change({ ...at, does: "rename", path: ["sub", "up load"], to: "b" }), DONE);
  const rest = [
    { name: "sub", kind: "folder" as const },
    { name: "all.tar.gz", kind: "file" as const },
  ];
  assert.deepEqual(await files.entries({ ...at, does: "remove", path: [], entries: rest }), all(2));
  const listed = await files.list({ ...at, path: [] });
  assert.deepEqual(listed.ok && listed.entries.map((e) => e.name).sort(), ["closed", "own", "way"]);
  const atHome = await files.list({ ...at, place: "home", path: [] });
  assert.equal(atHome.ok && atHome.kept, 1, "Claude's folder is counted, not named");
  assert.ok(onlyIdles(sh("podman", [...podmanProcessesArgv(NAME)])), "nothing of it is left running in the box");

  // Over the socket, as in box mode: the program's input and its answer, each a full part.
  const socket = join(base, "podman.sock");
  service = spawn("podman", ["system", "service", "--time=0", `unix://${socket}`], { stdio: "ignore" });
  await until(() => existsSync(socket), "the Podman service's socket", { timeoutMs: 30_000, everyMs: 100 });
  const env = { ...process.env, CONTAINER_HOST: `unix://${socket}` };
  const remote = (request: object, part: Buffer = Buffer.alloc(0)) => {
    const json = Buffer.from(JSON.stringify({ root: project, home: false, path: ["remote"], ...request }));
    const input = Buffer.concat([Buffer.from(`${json.length} ${part.length}\n`), json, part]);
    const limits = { env, input, timeout: 60_000, maxBuffer: 1 << 24 };
    const r = spawnSync("podman", [...podmanFilesArgv(NAME, 15_000)], limits);
    assert.equal(r.status, 0, String(r.stderr));
    return String(r.stdout);
  };
  const full = randomBytes(FILE_PART_BYTES);
  const upload = { does: "write", id, offset: 0, size: full.length, replace: false };
  assert.deepEqual(fileAnswer(remote(upload, full), "done"), DONE);
  const reading = { does: "read", offset: 0, stamp: null, max: FILE_MAX_BYTES, part: FILE_PART_BYTES };
  // Again and again: an answer cut off at the run's end would show only now and then.
  for (let i = 0; i < 10; i++) {
    const part = fileAnswer(remote(reading), "part");
    assert.ok(part?.ok, `round ${i}`);
    assert.ok(Buffer.from(part.data, "base64").equals(full), `round ${i}`);
  }

  assert.equal((await boxes.setState("stop", NAME, LIMIT_MS)).kind, "done");
  assert.deepEqual(await files.places({ box: NAME }), no("notRunning"));
  assert.deepEqual(await files.list({ ...at, path: [] }), no("notRunning"));
  sh("podman", ["rm", "--force", containerName(NAME)]);
  assert.deepEqual(await files.list({ ...at, path: [] }), no("noBox"));
});
