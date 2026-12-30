// B52 with a real rootless Podman: the two `chown`s that give a project's files to the box's user and back, as the
// plugin starts them, over what a stand-in for Podman can't show: a link that leads outside, a file of another sub-uid,
// folders nobody may enter. No root needed. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { podmanChownArgv, podmanFirstOwnedArgv, podmanTakeBackArgv } from "../../server/podman-boxes";
import { tempDir } from "../temp-dir";
import { sh } from "./daemon";

const folders: string[] = [];
after(() => {
  for (const folder of folders) spawnSync("podman", ["unshare", "rm", "-rf", folder]);
});

const MINE = process.getuid!();

test("B52: Take Project Back gives back what the box's user owns, also in folders nobody may enter, follows no link and leaves another user's file theirs", () => {
  const root = tempDir("b52-take-back-");
  folders.push(root);
  const project = join(root, "project");
  const outside = join(root, "outside");
  for (const dir of [join(project, "src"), join(project, "locked"), outside]) mkdirSync(dir, { recursive: true });
  const inside = {
    env: join(project, ".env"),
    code: join(project, "src", "a.js"),
    deep: join(project, "locked", "b"),
    linked: join(project, "src", "a-too.js"),
  };
  for (const file of [inside.env, inside.code, inside.deep, join(outside, "own")]) writeFileSync(file, "x");
  chmodSync(inside.env, 0o600);
  linkSync(inside.code, inside.linked);
  const link = join(project, "way-out");
  symlinkSync(outside, link);

  const left = (owner: "box" | "host") => sh("podman", [...podmanFirstOwnedArgv(owner, [project])]).trim();
  assert.deepEqual([left("host"), left("box")], [project, ""]);
  sh("podman", [...podmanChownArgv([project])]);
  assert.deepEqual([left("host"), left("box")], ["", project]);
  const box = lstatSync(project).uid;
  assert.notEqual(box, MINE, "the project is the box's");
  for (const path of [inside.code, inside.env, link]) assert.equal(lstatSync(path).uid, box, path);
  // As in the box: the box's user locks a folder, and a database of another container has a file here.
  sh("podman", ["unshare", "chmod", "000", join(project, "locked")]);
  const foreign = join(project, "src", "database");
  sh("podman", ["unshare", "touch", foreign]);
  sh("podman", ["unshare", "chown", "999:999", foreign]);
  const other = lstatSync(foreign).uid;
  assert.ok(other !== MINE && other !== box);

  // One entry of the box's deep inside is found as well, in the locked folder too.
  sh("podman", ["unshare", "chown", "0:0", project, join(project, "src"), join(project, "locked")]);
  assert.ok(left("box").startsWith(`${project}/`));

  sh("podman", [...podmanTakeBackArgv(project)]);
  assert.equal(left("box"), "");
  assert.equal(lstatSync(join(project, "locked")).mode & 0o777, 0, "its rights stay");
  chmodSync(join(project, "locked"), 0o700);
  for (const path of [project, link, ...Object.values(inside)]) assert.equal(lstatSync(path).uid, MINE, path);
  assert.equal(lstatSync(foreign).uid, other, "another user's file stays theirs");
  for (const path of [outside, join(outside, "own")]) assert.equal(lstatSync(path).uid, MINE, path);
  assert.equal(lstatSync(inside.env).mode & 0o777, 0o600);
  // Again there is nothing to give back, and it ends well.
  sh("podman", [...podmanTakeBackArgv(project)]);
});
