// The snapshots of a box (B46): the program that takes one and brings it back (server/box-snapshots.mjs), on real files of
// a temp folder and with a store of its own.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs, {
  linkSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import fc from "fast-check";
import { boxSnapshots, type SnapshotRequest } from "../server/box-snapshots.mjs";
import { BOX_SNAPSHOTS_SOURCE } from "../server/box-snapshots-source";
import { SNAPSHOTS_PROGRAM } from "../server/podman-boxes";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const params = propertyOptions({ seed: 20261226, numRuns: 60 });

interface Shot {
  id: string;
  at: number;
  why: string;
  files: number;
  bytes: number;
  added: number;
  big: number;
  unread: number;
}
type Answer = { ok: boolean; why?: string; shots: Shot[]; used: number } & Record<string, any>;
type Does = SnapshotRequest extends infer R
  ? R extends { does: unknown }
    ? Pick<R, "does"> & Partial<R>
    : never
  : never;

/** A box with its three folders and a store. `ahead` moves its clock: at 0 every file here counts as just written. */
function box() {
  const dir = tempDir("av-snapshots-");
  const store = join(dir, "store");
  const at = (path: string) => join(dir, "box", path);
  for (const folder of [store, at("project"), at("worktrees"), at("home")]) mkdirSync(folder, { recursive: true });
  const world = {
    free: 1000 * 1024 * MB,
    ahead: 0,
    looked: 0,
    /** Runs as the program looks at the clock: at its start, and before each file it reads. */
    clock: () => undefined as void,
    synced: () => undefined as void,
  };
  const options = {
    of: "/projects/web",
    places: [
      { place: "project" as const, at: at("project") },
      { place: "worktrees" as const, at: at("worktrees") },
      { place: "chats" as const, at: at("home"), only: [".claude/projects", ".codex/sessions"] },
    ],
    limitMs: 60_000,
    entriesMax: 100_000,
    fileMax: 3 * MB,
    limit: 100 * MB,
    freeMin: 10 * MB,
    youngMs: 60 * 60_000,
    offsetMs: 0,
    ownMax: 10,
    latest: 6,
    days: 7,
    floor: 3,
  };
  const ask = (request: Does): Answer =>
    boxSnapshots({ ...options, ...request } as SnapshotRequest, {
      store,
      now: () => {
        world.looked += 1;
        world.clock();
        return Date.now() + world.ahead;
      },
      free: () => world.free,
      sync: () => world.synced(),
    }) as Answer;
  const put = (path: string, text: string | Buffer, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
    chmodSync(at(path), mode);
  };
  const take = (why: "own" | "auto" | "restore" = "own"): string => {
    const answer = ask({ does: "take", why });
    assert.ok(answer.ok, JSON.stringify(answer));
    return (answer.taken ?? answer.same) as string;
  };
  return {
    at,
    ask,
    put,
    take,
    world,
    options,
    store,
    text: (path: string) => readFileSync(at(path), "utf8"),
    restore: (id: string, groups: string[] = ["project"]): Answer => {
      const answer = ask({ does: "restore", id, groups });
      return { ...answer, ...answer.done };
    },
    parts: () => readdirSync(join(store, "parts"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()),
  };
}

test("B46: the program of the snapshots is server/box-snapshots.mjs as it is, imports only Node's own modules, and starts nothing but sync", () => {
  const source = readFileSync(join(import.meta.dirname, "..", "server", "box-snapshots.mjs"), "utf8");
  assert.equal(
    BOX_SNAPSHOTS_SOURCE,
    source,
    "server/box-snapshots-source.ts is made again with node scripts/starter-sources.mjs",
  );
  assert.ok(SNAPSHOTS_PROGRAM.startsWith(source));
  const imports = [...source.matchAll(/^} from "(.*)";$|^import .* from "(.*)";$/gm)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(imports, ["node:crypto", "node:fs", "node:path", "node:zlib"]);
  assert.doesNotMatch(source, /import\(|require\(|child_process/);
  assert.deepEqual(SNAPSHOTS_PROGRAM.match(/\bspawnSync\([^)]*\)/g), ['spawnSync("sync", ["-f", store])']);
});

test("B46: a snapshot brings back what was changed, removed or made since: files with their rights, links and folders", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("project/run.sh", "#!/bin/sh\n", 0o755);
  b.put("project/deep/er/b.txt", "deep");
  b.put("project/.env", "KEY=1", 0o600);
  mkdirSync(b.at("project/empty"), { mode: 0o750 });
  symlinkSync("a.txt", b.at("project/link"));
  const id = b.take();

  b.put("project/a.txt", "changed");
  chmodSync(b.at("project/run.sh"), 0o644);
  rmSync(b.at("project/deep"), { recursive: true });
  rmSync(b.at("project/.env"));
  rmSync(b.at("project/empty"), { recursive: true });
  rmSync(b.at("project/link"));
  symlinkSync("/etc/passwd", b.at("project/link"));
  b.put("project/new/one.txt", "new");

  assert.deepEqual(b.ask({ does: "compare", id }).groups, [
    { name: "project", back: 3, gone: 1, again: 2, folders: 4, stays: 0 },
    { name: "chats", back: 0, gone: 0, again: 0, folders: 0, stays: 0 },
  ]);
  const done = b.restore(id);
  assert.deepEqual([done.ok, done.back, done.gone, done.again, done.folders, done.stays], [true, 3, 1, 2, 4, 0]);
  assert.equal(b.text("project/a.txt"), "one");
  assert.equal(statSync(b.at("project/run.sh")).mode & 0o777, 0o755);
  assert.equal(b.text("project/deep/er/b.txt"), "deep");
  assert.deepEqual([b.text("project/.env"), statSync(b.at("project/.env")).mode & 0o777], ["KEY=1", 0o600]);
  assert.equal(statSync(b.at("project/empty")).mode & 0o777, 0o750);
  assert.equal(readlinkSync(b.at("project/link")), "a.txt");
  assert.ok(!existsSync(b.at("project/new")));

  // And back again: the one from right before has all of it.
  const before = done.shots.find((shot) => shot.why === "restore")!.id;
  b.restore(before);
  assert.equal(b.text("project/a.txt"), "changed");
  assert.equal(b.text("project/new/one.txt"), "new");
  assert.ok(!existsSync(b.at("project/deep")));
});

test("B46: a snapshot costs only what is new: each piece once, whatever file holds it, and nothing when nothing changed", () => {
  const b = box();
  const big = randomBytes(2 * MB + 5);
  b.put("project/a.bin", big);
  b.put("project/copy.bin", big);
  const [first] = b.ask({ does: "take", why: "own" }).shots;
  assert.ok(first!.added > 2 * MB && first!.added < 2.2 * MB, `${first!.added}`);
  assert.equal(b.parts().length, 3);
  // Only the last piece of a file that grew is another one.
  b.put("project/a.bin", Buffer.concat([big, Buffer.from("more")]));
  const grown = b.ask({ does: "take", why: "own" });
  // On the disk that piece and the list take a whole block of 4 KB each.
  assert.equal(grown.shots[0]!.added, 2 * 4096);
  assert.equal(grown.shots[0]!.bytes, 4 * MB + 14);
  const same = b.ask({ does: "take", why: "own" });
  assert.deepEqual([same.ok, same.same, same.shots.length], [true, grown.taken, 2]);
  // What one that goes alone held goes with it; the rest stays.
  b.ask({ does: "remove", ids: [first!.id] });
  assert.equal(b.parts().length, 4);
  b.ask({ does: "remove", ids: [grown.taken] });
  assert.deepEqual([b.parts().length, readdirSync(join(b.store, "lists"))], [0, []]);
});

test("B46: a file is read again only when it may have changed: one just written, or with another stamp or size", () => {
  const b = box();
  for (let i = 0; i < 200; i++) b.put(`project/${i}`, "text");
  /** How often the clock is looked at, which is before each file that is read. */
  const reads = () => {
    b.world.looked = 0;
    b.take();
    return b.world.looked;
  };
  assert.ok(reads() >= 200);
  assert.ok(reads() >= 200, "just written: a change in the same moment would have the same stamp");
  b.world.ahead = 10_000;
  b.put("project/new", "x");
  assert.ok(reads() >= 200);
  b.put("project/new", "xx");
  const once = reads();
  assert.ok(once < 20, `${once}`);
});

test("B46: what a command makes again, Git's own folder and a file too large stay out of a snapshot, and are not touched when one is brought back", () => {
  const b = box();
  b.put("project/a.txt", "one");
  for (const path of [
    "node_modules/x/i.js",
    ".git/HEAD",
    "sub/.git/config",
    "env/bin/python",
    "target/debug/app",
    "web/.next/c",
  ])
    b.put(`project/${path}`, "made");
  b.put("project/env/pyvenv.cfg", "home = /usr");
  b.put("project/target/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55\n# cache");
  b.put("project/kept/CACHEDIR.TAG", "just a name");
  // Only its first bytes count, however large the box makes it.
  b.put("project/huge/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55");
  truncateSync(b.at("project/huge/CACHEDIR.TAG"), 3 * 1024 * MB);
  b.put("project/model.bin", "");
  truncateSync(b.at("project/model.bin"), 3 * MB + 1);
  // A worktree's own pointer is a file: it comes back with it.
  b.put("worktrees/fix/.git", "gitdir: /somewhere");
  b.put("worktrees/fix/a.txt", "one");
  const id = b.take();
  const [shot] = b.ask({ does: "read" }).shots;
  assert.deepEqual([shot!.files, shot!.big], [4, 1]);

  b.put("project/node_modules/y/i.js", "newer");
  b.put("project/.git/HEAD", "newer");
  b.put("project/model.bin", "small now");
  rmSync(b.at("worktrees/fix"), { recursive: true });
  // A folder made since that holds what no snapshot has stays, with only that in it.
  b.put("project/new/a.txt", "new");
  b.put("project/new/node_modules/z.js", "made");
  // A file that grew past the limit since is in no snapshot: it stays too.
  truncateSync(b.at("project/a.txt"), 3 * MB + 1);
  const said = b.ask({ does: "compare", id });
  assert.deepEqual(said.groups[0], { name: "project", back: 0, gone: 1, again: 0, folders: 0, stays: 1 });
  const done = b.restore(id, ["project", "worktree/fix"]);
  assert.deepEqual([done.gone, done.again, done.stays], [1, 2, 1]);
  assert.deepEqual([b.text("project/.git/HEAD"), b.text("project/node_modules/y/i.js")], ["newer", "newer"]);
  assert.equal(b.text("project/model.bin"), "small now", "it was there, though not in the snapshot");
  assert.equal(statSync(b.at("project/a.txt")).size, 3 * MB + 1);
  assert.deepEqual(readdirSync(b.at("project/new")), ["node_modules"]);
  assert.equal(b.text("worktrees/fix/.git"), "gitdir: /somewhere");
});

test("B46: nothing is overwritten or removed that is not in a snapshot as it is, also when it changes while one is brought back", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("project/b.txt", "one");
  const id = b.take();
  b.put("project/a.txt", "two");
  b.put("project/b.txt", "two");
  b.put("project/c.txt", "new");
  // An agent goes on working once the one from right before is on the disk, with its list and its head.
  let synced = 0;
  b.world.synced = () => {
    if (++synced !== 2) return;
    b.put("project/a.txt", "three");
    b.put("project/c.txt", "newer");
    b.put("project/d.txt", "just made");
  };
  const done = b.restore(id);
  assert.deepEqual([done.back, done.gone, done.stays], [1, 0, 3]);
  assert.deepEqual(
    ["a", "b", "c", "d"].map((name) => b.text(`project/${name}.txt`)),
    ["three", "one", "newer", "just made"],
  );
});

test("B46: a file that changes while its older content is written beside it stays as it is", (t) => {
  const b = box();
  b.put("project/a.txt", "one");
  const id = b.take();
  b.put("project/a.txt", "two");
  const { fchmodSync } = fs;
  // The last step before the older content takes its place.
  t.mock.method(fs, "fchmodSync", (fd: number, mode: number) => {
    b.put("project/a.txt", "three");
    fchmodSync(fd, mode);
  });
  syncBuiltinESMExports();
  try {
    const done = b.restore(id);
    assert.deepEqual([done.back, done.stays], [0, 1]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(b.text("project/a.txt"), "three");
  assert.deepEqual(readdirSync(b.at("project")), ["a.txt"], "nothing half-written is left");
});

test("B46: a file made since that changes right after it was looked at is not removed", (t) => {
  const b = box();
  const id = b.take();
  b.put("project/log.txt", "one\n");
  let synced = 0;
  b.world.synced = () => void (synced += 1);
  const { readSync } = fs;
  // The one from right before is on the disk by then; what is read is the file about to go.
  t.mock.method(fs, "readSync", ((...args: Parameters<typeof readSync>) => {
    const got = readSync(...args);
    if (got === 0 && synced >= 2) b.put("project/log.txt", "one\ntwo\n");
    return got;
  }) as never);
  syncBuiltinESMExports();
  try {
    const done = b.restore(id);
    assert.deepEqual([done.gone, done.stays], [0, 1]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(b.text("project/log.txt"), "one\ntwo\n");
});

test("B46: a file or link comes back where a folder stands now, unless that holds what no snapshot has", () => {
  const b = box();
  b.put("project/a", "file");
  symlinkSync("a", b.at("project/link"));
  b.put("project/kept", "file");
  const id = b.take();
  for (const name of ["a", "link", "kept"]) {
    rmSync(b.at(`project/${name}`));
    b.put(`project/${name}/in/it.txt`, "now");
  }
  b.put("project/kept/node_modules/x.js", "made");
  const said = b.ask({ does: "compare", id }).groups[0];
  assert.deepEqual([said.again, said.gone, said.stays], [2, 3, 1], "said beforehand");
  const done = b.restore(id);
  assert.deepEqual([done.again, done.gone, done.stays], [2, 3, 1]);
  assert.deepEqual([b.text("project/a"), readlinkSync(b.at("project/link"))], ["file", "a"]);
  assert.equal(b.text("project/kept/node_modules/x.js"), "made");
  b.restore(done.saved);
  assert.deepEqual(
    ["a", "link", "kept"].map((name) => b.text(`project/${name}/in/it.txt`)),
    ["now", "now", "now"],
  );
});

test("B46: a link the box puts in the place of a folder leads a snapshot and a restore nowhere, least of all into the store", (t) => {
  const b = box();
  const heads = join(b.store, "heads");
  const chats = "home/.claude/projects";
  b.put(`${chats}/evil.json`, JSON.stringify({ v: 1, id: "evil", at: 1, why: "own" }));
  b.put("project/a.txt", "one");
  b.put("project/closed/b.txt", "one");
  chmodSync(b.at("project/closed"), 0o500);
  const id = b.take();

  // One that stands there already: the folder of the chats, and the one it lies in.
  for (const folder of [chats, "home/.claude"]) {
    renameSync(b.at(folder), b.at("home/aside"));
    symlinkSync(folder === chats ? heads : b.at("home/aside"), b.at(folder));
    const there = b.ask({ does: "compare", id }).groups.at(-1);
    assert.deepEqual([there.again, there.stays], [0, 1], folder);
    const done = b.restore(id, ["chats"]);
    assert.deepEqual([done.again, done.stays], [0, 1], folder);
    rmSync(b.at(folder));
    renameSync(b.at("home/aside"), b.at(folder));
  }
  assert.ok(!existsSync(join(heads, "evil.json")));

  // One that takes a folder's place while the snapshot is brought back.
  chmodSync(b.at("project/closed"), 0o755);
  b.put("project/a.txt", "two");
  const { fchmodSync } = fs;
  t.mock.method(fs, "fchmodSync", (fd: number, mode: number) => {
    renameSync(b.at("project/closed"), b.at("project/moved"));
    symlinkSync(heads, b.at("project/closed"));
    fchmodSync(fd, mode);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(b.restore(id).back, 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(statSync(heads).mode & 0o777, 0o700);
  assert.ok(!existsSync(join(heads, "b.txt")));
});

test("B46: what can't be looked at is said to be so, never taken for gone: nothing in it is removed later, or counted as brought back", () => {
  const b = box();
  b.put("project/top.txt", "one");
  b.put("project/in/a.txt", "one");
  b.put("project/in/b.txt", "one");
  const good = b.take();
  // Its names can be read, what they name can't.
  chmodSync(b.at("project/in"), 0o600);
  const taken = b.ask({ does: "take", why: "own" });
  assert.deepEqual([taken.shots[0]!.files, taken.shots[0]!.unread], [1, 2]);
  const said = b.ask({ does: "compare", id: good }).groups[0];
  assert.deepEqual([said.again, said.folders, said.stays], [0, 1, 2]);
  // The first restore gives the folder its rights back, so the next one finds what is in it.
  assert.deepEqual([b.restore(good).stays, b.restore(good).stays, b.text("project/in/a.txt")], [2, 0, "one"]);
  const done = b.restore(taken.taken);
  assert.deepEqual([done.gone, done.stays], [0, 0]);
  chmodSync(b.at("project/in"), 0o755);
  assert.equal(b.text("project/in/b.txt"), "one");
});

test("B46: a file nobody may read, and one that goes away while a snapshot is taken, are left out, and the rest is in it", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("project/secret", "key", 0o000);
  b.put("project/z.txt", "gone in a moment");
  let first = true;
  b.world.clock = () => {
    if (!first) rmSync(b.at("project/z.txt"), { force: true });
    first = false;
  };
  const taken = b.ask({ does: "take", why: "auto" });
  assert.ok(taken.ok, JSON.stringify(taken));
  assert.deepEqual([taken.shots[0]!.files, taken.shots[0]!.unread], [1, 1]);
  b.put("project/a.txt", "two");
  const done = b.restore(taken.taken);
  assert.deepEqual([done.ok, done.back, done.stays, b.text("project/a.txt")], [true, 1, 0, "one"]);
});

test("B46: a worktree that goes away while a snapshot is taken is not in it, and is no reason for none", (t) => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("worktrees/fix/a.txt", "one");
  const { readdirSync: read } = fs;
  // As the project folder is looked at, which comes first.
  t.mock.method(fs, "readdirSync", ((path: string, options?: object) => {
    const names = read(path, options as never) as unknown as string[];
    if (names.includes("a.txt")) rmSync(b.at("worktrees/fix"), { recursive: true, force: true });
    return names;
  }) as never);
  syncBuiltinESMExports();
  try {
    const taken = b.ask({ does: "take", why: "auto" });
    assert.ok(taken.ok, JSON.stringify(taken));
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  const [shot] = b.ask({ does: "read" }).shots;
  assert.equal(shot!.files, 1);
  assert.deepEqual(
    b.ask({ does: "compare", id: shot!.id }).groups.map(({ name }: { name: string }) => name),
    ["project", "chats"],
  );
});

test("B46: a change of folders alone is one: an empty one that is gone or new, and other rights; a file in a worktree's place stays", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("project/rights/a.txt", "one");
  mkdirSync(b.at("project/empty"));
  b.put("worktrees/fix/a.txt", "one");
  const id = b.take();
  rmSync(b.at("project/empty"), { recursive: true });
  mkdirSync(b.at("project/new"));
  chmodSync(b.at("project/rights"), 0o500);
  rmSync(b.at("worktrees/fix"), { recursive: true });
  b.put("worktrees/fix", "a file");
  const none = { back: 0, gone: 0, again: 0 };
  const said = b.ask({ does: "compare", id }).groups;
  assert.deepEqual(said[0], { name: "project", ...none, folders: 3, stays: 0 });
  assert.deepEqual(said[1], { name: "worktree/fix", ...none, folders: 0, stays: 1 });
  const done = b.restore(id, ["project", "worktree/fix"]);
  assert.deepEqual([done.ok, done.done], [true, { ...none, folders: 3, stays: 1 }]);
  assert.deepEqual(readdirSync(b.at("project")).sort(), ["a.txt", "empty", "rights"]);
  assert.deepEqual([statSync(b.at("project/rights")).mode & 0o777, b.text("worktrees/fix")], [0o755, "a file"]);
});

test("B46: each name of a file with several is brought back, and a snapshot with as many entries as there may be can be compared", () => {
  const b = box();
  b.put("project/a", "one");
  linkSync(b.at("project/a"), b.at("project/b"));
  for (let i = 0; i < 20; i++) b.put(`project/more/${i}`, `${i}`);
  Object.assign(b.options, { entriesMax: 25 });
  const id = b.take();
  writeFileSync(b.at("project/a"), "two");
  assert.equal(b.ask({ does: "compare", id }).groups?.[0].back, 2);
  const done = b.restore(id);
  assert.deepEqual([done.back, done.stays, b.text("project/a"), b.text("project/b")], [2, 0, "one", "one"]);
});

test("B46: other rights of a file with two names are set back once, and count for both", () => {
  const b = box();
  b.put("project/a", "one", 0o644);
  linkSync(b.at("project/a"), b.at("project/b"));
  const id = b.take();
  chmodSync(b.at("project/a"), 0o600);
  assert.equal(b.ask({ does: "compare", id }).groups?.[0].back, 2);
  const done = b.restore(id);
  assert.deepEqual([done.back, done.stays, statSync(b.at("project/b")).mode & 0o777], [2, 0, 0o644]);
});

test("B46: a group that can't be read any more once the restore began stays as it is, and the others are brought back", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("worktrees/fix/a.txt", "one");
  const id = b.take();
  b.put("project/a.txt", "two");
  b.put("worktrees/fix/a.txt", "two");
  let synced = 0;
  b.world.synced = () => {
    if (++synced === 2) chmodSync(b.at("worktrees/fix"), 0o000);
  };
  const done = b.restore(id, ["project", "worktree/fix"]);
  chmodSync(b.at("worktrees/fix"), 0o755);
  assert.deepEqual([done.ok, done.back, done.stays], [true, 1, 1]);
  assert.deepEqual([b.text("project/a.txt"), b.text("worktrees/fix/a.txt")], ["one", "two"]);
});

test("B46: of the chats only those come back that are missing; none is changed or removed", () => {
  const b = box();
  b.put("home/.claude/projects/-p/one.jsonl", "1");
  b.put("home/.claude/projects/-p/two.jsonl", "1");
  b.put("home/.codex/sessions/2026/x.jsonl", "1");
  b.put("home/.claude/.credentials.json", "a login");
  b.put("home/notes.txt", "mine");
  const id = b.take();
  assert.equal(b.ask({ does: "read" }).shots[0]!.files, 3, "no login and nothing else of the home");
  b.put("home/.claude/projects/-p/one.jsonl", "12");
  rmSync(b.at("home/.claude/projects/-p/two.jsonl"));
  rmSync(b.at("home/.codex"), { recursive: true });
  b.put("home/.claude/projects/-p/three.jsonl", "1");
  assert.deepEqual(b.ask({ does: "compare", id }).groups.at(-1), {
    name: "chats",
    back: 0,
    gone: 0,
    again: 2,
    folders: 0,
    stays: 0,
  });
  b.restore(id, ["chats"]);
  const chats = b.at("home/.claude/projects/-p");
  assert.deepEqual(readdirSync(chats).sort(), ["one.jsonl", "three.jsonl", "two.jsonl"]);
  assert.equal(readFileSync(join(chats, "one.jsonl"), "utf8"), "12");
  assert.equal(b.text("home/.codex/sessions/2026/x.jsonl"), "1");
});

test("B46: each worktree is brought back by itself; one made since is not touched, and only what was asked for changes", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("worktrees/x/a.txt", "one");
  b.put("worktrees/y/a.txt", "one");
  const id = b.take();
  for (const path of ["project", "worktrees/x", "worktrees/y", "worktrees/z"]) b.put(`${path}/a.txt`, "two");
  const said = b.ask({ does: "compare", id });
  assert.deepEqual(
    said.groups.map(({ name, back }: { name: string; back: number }) => [name, back]),
    [
      ["project", 1],
      ["worktree/x", 1],
      ["worktree/y", 1],
      ["chats", 0],
    ],
  );
  b.restore(id, ["worktree/x", "worktree/z", "worktree/../..", "elsewhere"]);
  const read = ["project", "worktrees/x", "worktrees/y", "worktrees/z"].map((path) => b.text(`${path}/a.txt`));
  assert.deepEqual(read, ["two", "one", "two", "two"]);
});

test("B46: automatic snapshots never pile up: the latest 6 and the last of each of the latest 7 days stay, the user's own all of them", () => {
  const b = box();
  b.world.ahead = -20 * DAY;
  b.put("project/own.txt", "own");
  const own = b.take("own");
  const taken: { id: string; day: number }[] = [];
  const count = () => b.ask({ does: "read" }).shots.length;
  for (let i = 0; i < 20 * 6; i++) {
    b.world.ahead += DAY / 6;
    b.put("project/a.txt", `${i}`);
    taken.push({ id: b.take("auto"), day: Math.floor((Date.now() + b.world.ahead) / DAY) });
    assert.ok(count() <= 6 + 7 + 1, `${count()}`);
  }
  const left = b.ask({ does: "read" }).shots;
  const latest = taken.slice(-6).map(({ id }) => id);
  const days = [...new Set(taken.map(({ day }) => day))].slice(-7);
  const ofDays = days.map((day) => taken.filter((shot) => shot.day === day).at(-1)!.id);
  assert.deepEqual(new Set(left.map(({ id }) => id)), new Set([own, ...latest, ...ofDays]));
  // A day begins at the host's midnight.
  assert.equal(b.ask({ does: "take", why: "auto" }).young, left[0]!.id, "none sooner than an hour after the last one");
  for (let i = 0; i < 9; i++) {
    b.put("project/a.txt", `own ${i}`);
    b.take("own");
  }
  b.put("project/a.txt", "one more");
  assert.deepEqual([b.ask({ does: "take", why: "own" }).why, count()], ["own", left.length + 9]);
});

test("B46: at the limit the oldest automatic ones make room, but the newest 3 and the user's own stay; one that does not fit then is none, and takes no space", () => {
  const b = box();
  b.options.limit = 10.5 * MB;
  const [ids, HOUR]: [string[], number] = [[], 60 * 60_000 + 1];
  const next = (why: "own" | "auto") => {
    b.world.ahead += HOUR;
    for (const name of ["a", "b"]) b.put(`project/${name}.bin`, randomBytes(MB - ids.length));
    return b.ask({ does: "take", why });
  };
  ids.push(next("own").taken);
  for (let i = 0; i < 5; i++) ids.push(next("auto").taken);
  // 2 MB each: the sixth took the place of the oldest automatic one.
  assert.deepEqual(
    b
      .ask({ does: "read" })
      .shots.map(({ id }) => id)
      .reverse(),
    [ids[0], ...ids.slice(2)],
  );
  // Too large even without the older ones: all of them stay, and nothing is left of it.
  const { used } = b.ask({ does: "read" });
  b.world.ahead += HOUR;
  for (let i = 0; i < 4; i++) b.put(`project/more-${i}.bin`, randomBytes(2 * MB));
  const refused = b.ask({ does: "take", why: "auto" });
  assert.deepEqual([refused.ok, refused.why, refused.used, refused.shots.length], [false, "full", used, 5]);
  assert.ok(used <= b.options.limit);
  // A limit set lower counts from the next one on, also for one that takes nothing by itself.
  for (let i = 0; i < 4; i++) rmSync(b.at(`project/more-${i}.bin`));
  for (const name of ["a", "b"]) rmSync(b.at(`project/${name}.bin`));
  b.options.limit = 8.5 * MB;
  const less = b.ask({ does: "take", why: "auto" });
  assert.deepEqual([less.ok, less.shots.length], [true, 5]);
  assert.ok(less.used <= b.options.limit, `${less.used}`);
});

test("B46: bringing one back begins with one of how it is now, for which the one asked for never makes room, and then goes through whatever its limits", () => {
  const b = box();
  const [put, HOUR] = [(text: string) => b.put("project/a.txt", text), 60 * 60_000 + 1];
  const ids = Array.from({ length: 9 }, (_, i) => {
    put(`${i}`);
    b.world.ahead += HOUR / 100;
    return b.take("restore");
  });
  const oldest = b.ask({ does: "read" }).shots.at(-1)!.id;
  assert.notEqual(oldest, ids[0], "the older ones are gone");
  put("now");
  for (let i = 0; i < 20; i++) b.put(`project/more/${i}.txt`, "more");
  // As many entries as there may be, and its time is over once the one from right before is on the disk.
  Object.assign(b.options, { entriesMax: 24 });
  b.world.synced = () => void (b.world.ahead += b.options.limitMs);
  const done = b.restore(oldest);
  assert.deepEqual([done.ok, done.why, done.gone, done.stays], [true, undefined, 20, 0]);
  assert.equal(b.text("project/a.txt"), `${ids.indexOf(oldest)}`);
  const left = b.ask({ does: "read" }).shots.map(({ id }) => id);
  assert.ok(left.includes(oldest) && left[0] === done.saved, "both stay");
  b.world.synced = () => undefined;
  assert.equal(b.restore(done.saved).ok && b.text("project/a.txt"), "now");
  // Without one of how it is now nothing is brought back.
  b.world.free = 0;
  put("later");
  const refused = b.restore(done.saved);
  assert.deepEqual([refused.why, b.text("project/a.txt")], ["disk", "later"]);
});

test("B46: none is taken with little left on the disk, with too many entries or past its time, and nothing is left of one cut off", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.world.free = 9 * MB;
  assert.equal(b.ask({ does: "take", why: "own" }).why, "disk");
  b.world.free = 100 * MB;
  for (let i = 0; i < 300; i++) b.put(`project/many/${i}`, `${i}`);
  assert.equal(b.ask({ does: "take", why: "own", entriesMax: 200 }).why, "many");
  assert.equal(b.ask({ does: "take", why: "own", limitMs: -1 }).why, "late");
  assert.deepEqual([b.parts().length, b.ask({ does: "read" }).shots], [0, []]);
  const id = b.take();
  // Cut off after some pieces: they are nobody's, and one of them is only half there.
  const half = join(b.store, "parts", "ab");
  mkdirSync(half, { recursive: true });
  writeFileSync(join(half, "c".repeat(62)), "half");
  writeFileSync(join(b.store, "lists", "20260101T000000-cut.gz"), "half");
  writeFileSync(join(b.store, "taking"), "");
  b.put("project/a.txt", "two");
  b.take();
  assert.ok(!existsSync(join(half, "c".repeat(62))));
  assert.equal(readdirSync(join(b.store, "lists")).length, 2);
  b.restore(id);
  assert.equal(b.text("project/a.txt"), "one");
});

test("B46: a piece that is damaged brings nothing back: the file it belongs to stays as it is; a list that is damaged says so", () => {
  const b = box();
  b.put("project/a.txt", "one");
  b.put("project/b.txt", "other");
  const id = b.take();
  b.put("project/a.txt", "two");
  b.put("project/b.txt", "another");
  for (const part of b.parts()) {
    const path = join(part.parentPath, part.name);
    if (readFileSync(path).equals(readFileSync(path)) && statSync(path).size < 30) writeFileSync(path, "damaged");
  }
  const done = b.restore(id);
  assert.deepEqual([done.back, done.stays, b.text("project/a.txt")], [0, 2, "two"]);
  assert.deepEqual(readdirSync(b.at("project")).sort(), ["a.txt", "b.txt"], "nothing half-written is left");
  writeFileSync(join(b.store, "lists", `${id}.gz`), "damaged");
  assert.equal(b.ask({ does: "compare", id }).why, "broken");
  assert.equal(b.ask({ does: "compare", id: "never" }).why, "broken");
});

test("B46: a folder nobody may write into is brought back too, with its rights, and names that are no text", () => {
  const b = box();
  b.put("project/closed/a.txt", "one", 0o444);
  chmodSync(b.at("project/closed"), 0o555);
  const odd = Buffer.concat([Buffer.from(`${b.at("project")}/odd-`), Buffer.from([0xff, 0xfe])]);
  writeFileSync(odd, "odd");
  const id = b.take();
  chmodSync(b.at("project/closed"), 0o755);
  rmSync(b.at("project/closed/a.txt"));
  b.put("project/closed/new.txt", "new");
  chmodSync(b.at("project/closed"), 0o555);
  rmSync(odd);
  const done = b.restore(id);
  assert.deepEqual([done.stays, done.gone, done.again], [0, 1, 2]);
  assert.deepEqual([b.text("project/closed/a.txt"), statSync(b.at("project/closed")).mode & 0o777], ["one", 0o555]);
  assert.equal(readFileSync(odd, "utf8"), "odd");
});

/** What lies in the project folder, as text. */
function tree(root: string, path = ""): string[] {
  return readdirSync(join(root, path))
    .sort()
    .flatMap((name) => {
      const at = join(path, name);
      const st = lstatSync(join(root, at));
      if (st.isDirectory()) return [`${at}/ ${(st.mode & 0o777).toString(8)}`, ...tree(root, at)];
      if (st.isSymbolicLink()) return [`${at} -> ${readlinkSync(join(root, at))}`];
      return [`${at} ${(st.mode & 0o777).toString(8)} ${readFileSync(join(root, at), "utf8")}`];
    });
}

test("B46: whatever is done to the folder, a snapshot brings it back whole, and the one from right before undoes that", () => {
  const name = fc.oneof({ weight: 6, arbitrary: fc.constantFrom("a", "b") }, fc.constant("node_modules"));
  const path = fc.array(name, { minLength: 1, maxLength: 3 }).map((names) => names.join("/"));
  const step = fc.oneof(
    fc.record({
      do: fc.constant("file" as const),
      path,
      text: fc.constantFrom("", "x", "yy"),
      mode: fc.constantFrom(0o644, 0o755),
    }),
    fc.record({ do: fc.constant("link" as const), path, to: fc.constantFrom("a", "/nowhere") }),
    fc.record({ do: fc.constant("folder" as const), path }),
    fc.record({ do: fc.constant("remove" as const), path }),
    fc.record({ do: fc.constant("move" as const), path, to: path }),
  );
  type Step = typeof step extends fc.Arbitrary<infer S> ? S : never;
  const steps = fc.array(step, { maxLength: 12 });
  fc.assert(
    fc.property(steps, steps, (first, then) => {
      const b = box();
      const root = b.at("project");
      const apply = (all: readonly Step[]) => {
        for (const one of all)
          try {
            const at = join(root, one.path);
            if (one.do === "remove") rmSync(at, { recursive: true, force: true });
            else {
              mkdirSync(dirname(at), { recursive: true });
              if (one.do === "file") {
                writeFileSync(at, one.text);
                chmodSync(at, one.mode);
              } else if (one.do === "link") symlinkSync(one.to, at);
              else if (one.do === "folder") mkdirSync(at);
              else renameSync(at, join(root, one.to));
            }
          } catch {
            // Not possible as the folder stands.
          }
      };
      // What a command makes again is left as it is, so what stands around it may differ: only that is compared then.
      const inMade = /(^|\/)node_modules\//;
      const seen = () => tree(root).filter((line) => !inMade.test(line));
      const made = () => tree(root).filter((line) => inMade.test(line));
      apply(first);
      const [was, wasMade, id] = [seen(), made(), b.take()];
      apply(then);
      const [between, others] = [seen(), made()];
      const done = b.restore(id);
      assert.deepEqual(made(), others);
      if (others.length > 0 || wasMade.length > 0) return;
      assert.equal(done.stays, 0);
      assert.deepEqual(seen(), was);
      b.restore(done.shots.find((shot) => shot.why === "restore")?.id ?? id);
      assert.deepEqual(seen(), between);
    }),
    params,
  );
});

test("B46: the snapshots of another project folder, whose box had the name before, are neither shown nor brought back, and stay as they are", () => {
  const b = box();
  b.put("project/a.txt", "theirs");
  const id = b.take();
  b.options.of = "/elsewhere/web";
  b.put("project/a.txt", "ours");
  for (const request of [
    { does: "read" },
    { does: "take", why: "own" },
    { does: "compare", id },
    { does: "restore", id, groups: ["project"] },
    { does: "remove", ids: [id] },
  ] as Does[])
    assert.deepEqual(b.ask(request), { ok: false, why: "other", code: "", shots: [], used: 0 }, request.does);
  assert.equal(b.text("project/a.txt"), "ours");
  b.options.of = "/projects/web";
  assert.equal(b.restore(id).ok, true);
  assert.equal(b.text("project/a.txt"), "theirs");
});
