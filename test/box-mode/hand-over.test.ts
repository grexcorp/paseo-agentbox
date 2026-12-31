// BM44 with a real rootless Podman: the two commands of box mode's guide that give folders to the boxes' user and back,
// as a shell of the user's runs them. No root needed. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { handOverCommand, takeBackCommand } from "../../shared/box-mode-commands";
import { tempDir } from "../temp-dir";
import { sh } from "./daemon";

const folders: string[] = [];
after(() => {
  for (const folder of folders) spawnSync("podman", ["unshare", "rm", "-rf", folder]);
});

const MINE = process.getuid!();

test("BM44: the command gives the folders to the boxes' user and the other gives them back, each file with a copy of its own where it had another link, and nothing outside changes", () => {
  const root = realpathSync(tempDir("bm44-hand-over-"));
  const paseoHome = join(root, ".paseo");
  mkdirSync(paseoHome);
  folders.push(root);
  const projects = join(root, "projects");
  const homes = join(root, "box-homes");
  const outside = join(root, "outside");
  for (const dir of [join(projects, "a"), outside]) mkdirSync(dir, { recursive: true });
  const secret = join(outside, "secret");
  writeFileSync(secret, "mine");
  chmodSync(secret, 0o600);
  const plain = join(projects, "a", "plain.js");
  writeFileSync(plain, "code");
  const linked = join(projects, "a", "it's $(linked) \n too");
  linkSync(secret, linked);
  const way = join(projects, "a", "way-out");
  symlinkSync(outside, way);

  sh("sh", ["-c", handOverCommand([projects, homes], paseoHome)]);
  const box = lstatSync(projects).uid;
  assert.notEqual(box, MINE, "the folders are the boxes' user's");
  for (const path of [homes, join(projects, "a"), plain, linked, way]) assert.equal(lstatSync(path).uid, box, path);
  assert.deepEqual([lstatSync(linked).nlink, lstatSync(linked).mode & 0o777], [1, 0o600]);
  for (const path of [outside, secret]) assert.equal(lstatSync(path).uid, MINE, path);
  assert.equal(lstatSync(secret).nlink, 1);

  // Cut off, or run twice: it goes on over what is the boxes' user's already.
  sh("sh", ["-c", handOverCommand([projects, homes], paseoHome)]);
  assert.equal(lstatSync(plain).uid, box);

  sh("sh", ["-c", takeBackCommand([projects, homes])]);
  for (const path of [projects, homes, plain, linked, way]) assert.equal(lstatSync(path).uid, MINE, path);
  assert.deepEqual([readFileSync(linked, "utf8"), readFileSync(secret, "utf8")], ["mine", "mine"]);
});
