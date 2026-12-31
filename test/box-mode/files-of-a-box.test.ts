// Invariant B43 with a real rootless Podman: the Files screen's calls (`BoxFiles`) list, read, write, rename and remove
// in a running box as its user, a full part of a file goes both ways unchanged, also over Podman's socket as in box
// mode, and a link in the box leads to no file of the host. The image is a stand-in for the plugin's. Fails, never skips,
// without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BoxFiles } from "../../server/box-files";
import { ownImageName } from "../../server/box-image";
import {
  BOX_HOME,
  containerName,
  fileAnswer,
  onlyIdles,
  podmanFilesArgv,
  podmanProcessesArgv,
} from "../../server/podman-boxes";
import { FILE_MAX_BYTES, FILE_PART_BYTES } from "../../shared/box-files";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { sh } from "./daemon";
import { buildStandIn, LIMIT_MS, madeBox, removeAll } from "./made-box";

const NAME = `b43-${process.pid}`;
/** The stand-in's tag, one of this run's own in the form `podmanRunArgv` takes. */
const IMAGE = ownImageName(`b43 ${process.pid}`);
let base = "";
let service: ChildProcess | undefined;

before(() => {
  base = tempDir("b43-");
  buildStandIn(base, IMAGE);
});

after(() => {
  service?.kill("SIGTERM");
  removeAll(base, IMAGE, [NAME]);
});

const DONE = { ok: true };
const no = (why: string) => ({ ok: false, why });

test("B43 with a real Podman: files go into a box and out of it unchanged, as the box's user, and no link in it leads to the host's; also over Podman's socket", async () => {
  const { boxes, command, project, log, said, inBox } = await madeBox(base, NAME, IMAGE);
  // The host's own file, beside the project folder: no box mounts it.
  const secret = join(dirname(project), "secret");
  writeFileSync(secret, "the host's");
  const files = new BoxFiles({
    ...{ command, record: (name) => boxes.record(name), used: () => undefined, limitMb: async () => null, log },
  });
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
    const wrote = await files.write(upload);
    assert.ok(wrote.ok, said());
    assert.equal(wrote.mark === undefined, offset > 0, "a part that is not the last is told the file it went into");
  }
  assert.equal(inBox(`stat -c '%u %a' '${project}/up load'`), "1000 644");
  const first = await files.read({ ...at, path: ["up load"], offset: 0, stamp: null });
  assert.ok(first.ok, said());
  const second = await files.read({ ...at, path: ["up load"], offset: FILE_PART_BYTES, stamp: first.stamp });
  assert.ok(second.ok, said());
  assert.ok(Buffer.concat([first, second].map((part) => Buffer.from(part.data, "base64"))).equals(bytes));

  // What the box's user may not do there, nobody does for them; and a link of the box's leads nowhere.
  inBox(`mkdir -p '${project}/closed/in' && chmod 0 '${project}/closed'`);
  assert.deepEqual(await files.list({ ...at, path: ["closed"] }), no("denied"));
  assert.deepEqual(await files.change({ ...at, does: "makeFolder", path: ["closed", "a"] }), no("denied"));
  inBox(`cd '${project}' && ln -s '${secret}' host && ln -s /etc/passwd own && ln -s '${dirname(project)}' way`);
  for (const link of ["host", "own"])
    assert.deepEqual(await files.read({ ...at, path: [link], offset: 0, stamp: null }), no("otherKind"));
  assert.equal((await files.read({ ...at, path: ["way", "secret"], offset: 0, stamp: null })).ok, false);
  // Folders with what is in them, in one call; what would go through a link stays out, and the host's file as it was.
  const small = { kind: "file" as const, size: 3, replace: true };
  const things = [
    { kind: "folder" as const, path: ["tree"] },
    ...[["tree", "a b"], ["way", "secret"], ["host"]].map((path) => ({ ...small, path })),
  ];
  const put = await files.put({ ...at, path: [], things, data: Buffer.from("oneTWOsix").toString("base64") });
  assert.ok(put.ok, said());
  assert.deepEqual([put.did, put.stayed.map(({ nth }) => nth)], [4, [2, 3]]);
  assert.equal(
    inBox(`cd '${project}/tree' && stat -c '%u %a' 'a b' && cat 'a b' && cd .. && rm -r tree`),
    "1000 644\none",
  );
  assert.equal(readFileSync(secret, "utf8"), "the host's");
  assert.deepEqual(await files.there({ ...at, path: [], paths: [["host"], ["tree"]] }), {
    ...{ ok: true, did: 2, stayed: [{ nth: 1, why: "gone" }], found: [{ nth: 0, kind: "link" }] },
  });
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
    // As the plugin's own requests are: with the time its answer is waited for.
    const always = { root: project, home: false, path: ["remote"], until: Date.now() + 15_000 };
    const json = Buffer.from(JSON.stringify({ ...always, ...request }));
    const input = Buffer.concat([Buffer.from(`${json.length} ${part.length}\n`), json, part]);
    const limits = { env, input, timeout: 60_000, maxBuffer: 1 << 24 };
    const r = spawnSync("podman", [...podmanFilesArgv(NAME, 15_000)], limits);
    assert.equal(r.status, 0, String(r.stderr));
    return String(r.stdout);
  };
  const full = randomBytes(FILE_PART_BYTES);
  const upload = { does: "write", id, offset: 0, size: full.length, replace: false };
  assert.deepEqual(fileAnswer(remote(upload, full), "written"), DONE);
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
