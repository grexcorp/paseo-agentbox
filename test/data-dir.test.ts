import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DataFolder, NotOwnFile } from "../server/data-dir";
import { tempDir } from "./temp-dir";

/*
 * `DataFolder.keep`, by which a start finds its starter (LW3), `DataFolder.copyTree` and `moveFolder` (server/data-dir.ts), with which box mode takes a box's old home over (invariant
 * B29); that they land under the plugin's stop as every write: test/stop.test.ts (P3).
 */

function folders(uid?: number) {
  const root = tempDir("av-data-dir-");
  const from = join(root, "from");
  mkdirSync(from);
  const data = new DataFolder(join(root, "data"), { land: (write) => write() }, uid);
  return { root, from, to: join(root, "to"), data };
}

test("LW3: a file that is to be kept stays when it is as asked for, else it is written anew: another text, mode or user, a link, or none", async () => {
  const { root, data } = folders();
  const path = join(data.dir, "starter.mjs");
  const keep = () => data.keep(path, "today\u00e9\n", 0o600);
  const ino = () => lstatSync(path).ino;
  await keep();
  const first = ino();
  await keep();
  assert.equal(ino(), first, "nothing was written");
  assert.deepEqual(readdirSync(data.dir), ["starter.mjs"]);

  const outside = join(root, "outside");
  writeFileSync(outside, "today\u00e9\n", { mode: 0o600 });
  for (const change of [
    () => writeFileSync(path, "older\u00e9\n"),
    () => writeFileSync(path, "longer than today"),
    () => chmodSync(path, 0o644),
    () => rmSync(path),
    () => {
      rmSync(path);
      symlinkSync(outside, path);
    },
  ]) {
    change();
    await keep();
    const st = lstatSync(path);
    assert.deepEqual([st.isFile(), st.mode & 0o7777, readFileSync(path, "utf8")], [true, 0o600, "today\u00e9\n"]);
  }
  const before = ino();
  await folders((process.getuid?.() ?? 0) + 1).data.keep(path, "today\u00e9\n", 0o600);
  assert.notEqual(ino(), before, "another user's is not taken for the daemon's own");
});

test("a written file is on the disk whole before it takes its name", async (t) => {
  const { data } = folders();
  const path = join(data.dir, "note");
  await data.write(path, "before", 0o600);
  const handle = await open(path);
  const files = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  const synced: string[] = [];
  const sync = files.sync;
  t.mock.method(files, "sync", function (this: typeof handle) {
    const under = readlinkSync(`/proc/self/fd/${this.fd}`);
    if (dirname(under) === data.dir) synced.push(`${readFileSync(under, "utf8")}, ${readFileSync(path, "utf8")} there`);
    return sync.call(this);
  });
  await data.write(path, "after", 0o600);
  assert.deepEqual(synced, ["after, before there"]);
  assert.equal(readFileSync(path, "utf8"), "after");
});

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

/** A tree with one file linked to `outside/f`, beside `from`; `goesOn` counts its calls and runs `at` before the nth. */
function linkedTree(text = "outside", uid?: number) {
  const w = folders(uid);
  const far = join(w.root, "outside");
  mkdirSync(far);
  mkdirSync(join(w.from, "sub"));
  writeFileSync(join(far, "f"), text, { mode: 0o640 });
  utimesSync(join(far, "f"), 1_000_000, 1_000_001.5);
  linkSync(join(far, "f"), join(w.from, "sub", "f"));
  return { ...w, far, file: join(w.from, "sub", "f") };
}
const always = () => true;
const changed = (error: unknown) => error instanceof NotOwnFile && error.why === "changed meanwhile";

test("B188: every hard link in a folder becomes a file of its own, with content, mode and times, also two links of one file and a name that is no UTF-8; other files and links stay", async () => {
  const big = "paseo".repeat(300_000);
  const { root, from, far, file, data } = linkedTree(big);
  const odd = Buffer.concat([Buffer.from(`${from}/`), Buffer.from([0x61, 0xff])]);
  linkSync(join(far, "f"), odd);
  linkSync(join(far, "f"), join(from, "second"));
  writeFileSync(join(from, "single"), "single");
  const single = lstatSync(join(from, "single"));
  // Links out of the folder are not followed, neither to a file nor to a folder with hard links.
  mkdirSync(join(root, "tree"));
  writeFileSync(join(root, "tree", "a"), "a");
  linkSync(join(root, "tree", "a"), join(root, "tree", "b"));
  symlinkSync(join(root, "tree"), join(from, "folder"));
  symlinkSync(join(root, "tree", "a"), join(from, "link"));
  const was = lstatSync(join(far, "f"));
  await data.ownFiles(from, always);
  for (const path of [file, odd, join(from, "second")]) {
    const is = lstatSync(path);
    assert.equal(is.nlink, 1);
    assert.equal(is.mode, was.mode);
    assert.ok(Math.abs(is.mtimeMs - was.mtimeMs) < 0.01);
    assert.equal(readFileSync(path, "utf8"), big);
  }
  assert.equal(new Set([file, odd, join(from, "second"), join(far, "f")].map((path) => lstatSync(path).ino)).size, 4);
  assert.equal(lstatSync(join(from, "single")).ino, single.ino);
  assert.equal(lstatSync(join(root, "tree", "a")).nlink, 2);
  assert.equal(readlinkSync(join(from, "folder")), join(root, "tree"));
  assert.equal(readdirSync(from).length, 6);
  assert.deepEqual(readdirSync(join(from, "sub")), ["f"]);
});

test("B188: a copy is on the disk whole before it takes the place of the linked file", async (t) => {
  const { from, far, file, data } = linkedTree("from outside");
  linkSync(join(far, "f"), join(from, "second"));
  const handle = await open(file);
  const files = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  const synced: string[] = [];
  const sync = files.sync;
  t.mock.method(files, "sync", function (this: typeof handle) {
    const path = readlinkSync(`/proc/self/fd/${this.fd}`);
    synced.push(
      `${basename(dirname(path))}: ${basename(path).replace(/[0-9a-f]{16}/, "…")} ${readFileSync(path, "utf8")}`,
    );
    return sync.call(this);
  });
  await data.ownFiles(from, always);
  assert.deepEqual(synced.sort(), ["from: .agentbox-….tmp from outside", "sub: .agentbox-….tmp from outside"]);
});

test("B188: a copy the end of the process left beside its file goes the next time the folder is gone over, and nothing else does", async () => {
  const { from, far, data } = linkedTree();
  const left = ".agentbox-0123456789abcdef.tmp";
  const others = [".agentbox-0123456789abcdef.tmp.old", ".agentbox-mine.tmp", "agentbox-0123456789abcdef.tmp"];
  for (const folder of [from, join(from, "sub")])
    for (const name of [left, ...others]) writeFileSync(join(folder, name), "part");
  // A folder and a link of that name are none it left.
  mkdirSync(join(from, "deep", left), { recursive: true });
  symlinkSync(join(far, "f"), join(from, "deep", ".agentbox-00000000000000ff.tmp"));
  await data.ownFiles(from, always);
  assert.deepEqual(readdirSync(from).sort(), [...others, "deep", "sub"].sort());
  assert.deepEqual(readdirSync(join(from, "sub")).sort(), [...others, "f"].sort());
  assert.deepEqual(readdirSync(join(from, "deep")).sort(), [".agentbox-00000000000000ff.tmp", left].sort());
  // Nor is another user's.
  const another = linkedTree("outside", process.getuid!() + 1);
  writeFileSync(join(another.from, left), "part");
  await another.data.ownFiles(another.from, always);
  assert.ok(existsSync(join(another.from, left)));
});

test("B188: whatever is swapped or changed while the links are replaced, nothing outside the folder is read into it or changed, and nothing is left beside the file", async () => {
  type Tree = ReturnType<typeof linkedTree>;
  const swaps: Record<string, (w: Tree) => void> = {
    "the file for a link": (w) => {
      rmSync(w.file);
      symlinkSync(join(w.root, "secret"), w.file);
    },
    "the file for another hard link": (w) => {
      rmSync(w.file);
      linkSync(join(w.root, "secret"), w.file);
    },
    "its folder for a link": (w) => {
      renameSync(join(w.from, "sub"), join(w.from, "moved"));
      symlinkSync(w.far, join(w.from, "sub"));
    },
    "the file's content": (w) => writeFileSync(join(w.far, "f"), "changed!"),
  };
  for (const [what, swap] of Object.entries(swaps)) {
    let ended = false;
    // Before each check in turn, until a run is over before its turn comes.
    for (let turn = 1; !ended; turn++) {
      const w = linkedTree();
      writeFileSync(join(w.root, "secret"), "secret");
      const names = readdirSync(w.far);
      let checks = 0;
      let swapped = false;
      await w.data
        .ownFiles(w.from, () => {
          if (++checks === turn) {
            swap(w);
            swapped = true;
          }
          return true;
        })
        .catch((error: unknown) => assert.ok(changed(error), `${what}, ${turn}: ${String(error)}`));
      ended = !swapped;
      const label = `${what} before check ${turn}`;
      assert.equal(readFileSync(join(w.root, "secret"), "utf8"), "secret", label);
      assert.deepEqual(readdirSync(w.far), names, label);
      assert.ok(["outside", "changed!"].includes(readFileSync(join(w.far, "f"), "utf8")), label);
      for (const sub of ["sub", "moved"].map((name) => join(w.from, name)).filter((path) => existsSync(path)))
        assert.deepEqual(readdirSync(sub), ["f"], label);
      assert.ok(turn < 50);
    }
  }
});

test("B188: a folder whose files get new links each time it is gone over ends as changed", async () => {
  const { from, far, file, data } = linkedTree();
  await assert.rejects(
    data.ownFiles(from, () => {
      if (lstatSync(file).nlink === 1) {
        rmSync(join(far, "f"));
        linkSync(file, join(far, "f"));
      }
      return true;
    }),
    changed,
  );
});

test("B188: a file that cannot get its copy, a pipe with two links and a folder that cannot be read say which and why; one out of time ends as ETIMEDOUT; each leaves the file as it was", async () => {
  const { root, from, far, file, data } = linkedTree();
  const why = (path: string, code: string) => (error: unknown) =>
    error instanceof NotOwnFile && error.path === path && error.why === code;
  chmodSync(join(from, "sub"), 0o555);
  await assert.rejects(data.ownFiles(from, always), why(file, "no copy: EACCES"));
  chmodSync(join(from, "sub"), 0o000);
  await assert.rejects(data.ownFiles(from, always), why(join(from, "sub"), "EACCES"));
  chmodSync(join(from, "sub"), 0o755);
  for (const checks of [0, 1, 2, 3, 4]) {
    let left = checks;
    await assert.rejects(
      data.ownFiles(from, () => left-- > 0),
      { code: "ETIMEDOUT" },
      String(checks),
    );
  }
  assert.equal(lstatSync(file).ino, lstatSync(join(far, "f")).ino);
  assert.deepEqual(readdirSync(join(from, "sub")), ["f"]);
  execFileSync("mkfifo", [join(root, "pipe")]);
  linkSync(join(root, "pipe"), join(from, "pipe"));
  await assert.rejects(data.ownFiles(from, always), why(join(from, "pipe"), "no regular file"));
  symlinkSync(from, join(root, "to-from"));
  await assert.rejects(data.ownFiles(join(root, "to-from"), always), changed);
});

test("B188: what another user owns and the daemon cannot read is skipped and named, and the rest still gets its copies; one of the daemon's own is refused", async () => {
  // No second user is to be had in a test: the folder is told that the daemon is another one.
  const other = process.getuid!() + 1;
  for (const [mode, name] of [
    [0o000, "no right at all"],
    [0o400, "no way into it"],
  ] as const) {
    const { from, far, file, data } = linkedTree("outside", other);
    linkSync(join(far, "f"), join(from, "z"));
    chmodSync(join(from, "sub"), mode);
    assert.deepEqual(await data.ownFiles(from, always), [join(from, "sub")], name);
    chmodSync(join(from, "sub"), 0o755);
    assert.equal(lstatSync(join(from, "z")).nlink, 1);
    assert.equal(lstatSync(file).ino, lstatSync(join(far, "f")).ino);
  }
  const locked = linkedTree("outside", other);
  chmodSync(locked.file, 0o000);
  assert.deepEqual(await locked.data.ownFiles(locked.from, always), [locked.file]);
  // Readable, but in a folder that takes no copy: not skipped.
  const full = linkedTree("outside", other);
  chmodSync(join(full.from, "sub"), 0o555);
  await assert.rejects(full.data.ownFiles(full.from, always), (error) => error instanceof NotOwnFile);
  chmodSync(join(full.from, "sub"), 0o755);
  const own = linkedTree();
  chmodSync(own.file, 0o000);
  await assert.rejects(own.data.ownFiles(own.from, always), (error) => error instanceof NotOwnFile);
});

test("B188: a folder that goes away while the links are replaced is no fault, and a tree deeper than any project's ends as too deep, with few folders open", async () => {
  const { from, file, data } = linkedTree();
  mkdirSync(join(from, "cache"));
  let checks = 0;
  await data.ownFiles(from, () => {
    if (++checks === 2) rmSync(join(from, "cache"), { recursive: true });
    return true;
  });
  assert.equal(lstatSync(file).nlink, 1);
  const deep = join(from, ...Array<string>(300).fill("d"));
  mkdirSync(deep, { recursive: true });
  let open = 0;
  await assert.rejects(
    data.ownFiles(from, () => {
      open = Math.max(open, readdirSync("/proc/self/fd").length);
      return true;
    }),
    (error) => error instanceof NotOwnFile && error.why === "too deep",
  );
  assert.ok(open < 280, String(open));
});

test("B188: a folder with a hard link that is moved while the links are replaced, also to where was looked already, gets its copies all the same", async () => {
  let ended = false;
  for (let turn = 1; !ended; turn++) {
    const { from, file, data } = linkedTree();
    mkdirSync(join(from, "a"));
    let checks = 0;
    await data.ownFiles(from, () => {
      if (++checks === turn) renameSync(dirname(file), join(from, "a", "sub"));
      return true;
    });
    ended = checks < turn;
    assert.equal(lstatSync(ended ? file : join(from, "a", "sub", "f")).nlink, 1, `moved before check ${turn}`);
    assert.ok(turn < 50);
  }
});
