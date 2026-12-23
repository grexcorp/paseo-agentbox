import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DataFolder } from "../server/data-dir";
import { tempDir } from "./temp-dir";

/*
 * `DataFolder.copyTree` and `moveFolder` (server/data-dir.ts), with which box mode takes a box's old home over (invariant
 * B29); that they land under the plugin's stop as every write: test/stop.test.ts (P3).
 */

function folders() {
  const root = tempDir("av-data-dir-");
  const from = join(root, "from");
  mkdirSync(from);
  const data = new DataFolder(join(root, "data"), { land: (write) => write() });
  return { root, from, to: join(root, "to"), data };
}

test("B166: a copied tree keeps modes, times, bytes and names, copies links as links and leaves sockets and pipes out", async () => {
  const { root, from, to, data } = folders();
  const big = Buffer.alloc(2 * 1024 * 1024 + 7, "paseo");
  mkdirSync(join(from, "read-only"));
  writeFileSync(join(from, "read-only", "big"), big, { mode: 0o640 });
  // A name that is no UTF-8.
  const odd = Buffer.concat([Buffer.from(`${from}/`), Buffer.from([0x61, 0xff])]);
  writeFileSync(odd, "odd");
  writeFileSync(join(root, "outside"), "outside");
  for (const [name, target] of [
    ["absolute", join(root, "outside")],
    ["relative", "../outside"],
    ["folder", root],
    ["dangling", "no-such"],
  ] as const)
    symlinkSync(target, join(from, name));
  execFileSync("mkfifo", [join(from, "pipe")]);
  utimesSync(join(from, "read-only", "big"), 1_000_000, 1_000_001.5);
  chmodSync(join(from, "read-only"), 0o555);
  utimesSync(join(from, "read-only"), 1_000_000, 1_000_002);
  try {
    await data.copyTree(
      from,
      to,
      () => true,
      () => true,
    );
    assert.deepEqual(
      readdirSync(to, { encoding: "buffer" })
        .map((name) => name.toString("latin1"))
        .sort(),
      ["absolute", "a\xff", "dangling", "folder", "read-only", "relative"],
    );
    for (const name of ["absolute", "relative", "folder", "dangling"])
      assert.equal(readlinkSync(join(to, name)), readlinkSync(join(from, name)));
    assert.deepEqual(readFileSync(join(to, "read-only", "big")), big);
    for (const path of ["read-only", "read-only/big", "absolute"]) {
      const [was, is] = [lstatSync(join(from, path)), lstatSync(join(to, path))];
      assert.equal(is.mode, was.mode, path);
      assert.ok(Math.abs(is.mtimeMs - was.mtimeMs) < 0.01, `${path}: ${is.mtimeMs} ${was.mtimeMs}`);
    }
    // Removed whole too, the odd name and the read-only folder with it.
    await data.removeTree(to, () => true);
    assert.ok(!existsSync(to));
  } finally {
    chmodSync(join(from, "read-only"), 0o755);
  }
});

test("B166: a copy that may not go on, also in the middle of a file, rejects with ETIMEDOUT and leaves nothing; one onto something that is there leaves that", async () => {
  const { from, to, data } = folders();
  writeFileSync(join(from, "a"), Buffer.alloc(3 * 1024 * 1024));
  for (const checks of [0, 1, 2]) {
    let left = checks;
    await assert.rejects(
      data.copyTree(
        from,
        to,
        () => left-- > 0,
        () => true,
      ),
      { code: "ETIMEDOUT" },
    );
    assert.ok(!existsSync(to), String(checks));
  }
  // The clean-up goes on only while it may: the plugin's stop waits for it.
  let copied = 1;
  await assert.rejects(
    data.copyTree(
      from,
      to,
      () => copied-- > 0,
      () => false,
    ),
    { code: "ETIMEDOUT" },
  );
  assert.ok(existsSync(to));
  await data.removeTree(to, () => true);
  mkdirSync(to);
  writeFileSync(join(to, "kept"), "");
  await assert.rejects(
    data.copyTree(
      from,
      to,
      () => true,
      () => true,
    ),
    { code: "EEXIST" },
  );
  assert.deepEqual(readdirSync(to), ["kept"]);
});

test("B166: a folder is moved only to where nothing is, also not over an empty folder", async () => {
  const { from, to, data } = folders();
  writeFileSync(join(from, "a"), "");
  mkdirSync(to);
  await assert.rejects(data.moveFolder(from, to), { code: "EEXIST" });
  assert.deepEqual(readdirSync(to), []);
  await data.removeFolder(to);
  await data.moveFolder(from, to);
  assert.deepEqual(readdirSync(to), ["a"]);
  assert.ok(!existsSync(from));
});
