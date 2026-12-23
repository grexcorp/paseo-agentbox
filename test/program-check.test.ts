import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import fc from "fast-check";
import {
  checkProgram,
  checkStartFile,
  REFUSAL,
  START_FILE_REFUSAL,
  cannotBeChecked,
  type IdMapFacts,
  type LinkFacts,
  type PartFacts,
  type ProgramCheck,
} from "../server/program-check";
import { propertyOptions } from "./property";

/*
 * Invariant B26: the rule of server/program-check.ts, over a file system kept in memory, for what a test user cannot
 * make on disk (another owner, root, a sticky folder, a stat error, no user ID). Through Podman's runs on
 * disk: test/boxes-interface.test.ts; a stop during the check: test/child-run.test.ts.
 */

const params = propertyOptions({ seed: 20261219, numRuns: 300 });

const ME = 1000;
const OTHER = 1001;

/** One entry of the file system in memory; `error` makes every stat of it fail with that code. */
type Node =
  | { type: "file" | "directory" | "other"; uid: number; mode: number }
  | { type: "symlink"; uid: number; target: string }
  | { error: string };

/** A file system in memory: absolute path to entry; the folders above an entry have to be there too. */
type Tree = Record<string, Node>;

const dir = (uid = 0, mode = 0o755): Node => ({ type: "directory", uid, mode });
const file = (uid = ME, mode = 0o755): Node => ({ type: "file", uid, mode });
const link = (target: string, uid = ME): Node => ({ type: "symlink", uid, target });

/**
 * The file facts of `tree`, as the disk reader gives them: stat follows symlinks, lstat not in the last part. `idMap`
 * is what reading the user namespace's uid map gives; without it the facts read none (no namespace).
 */
function memoryFacts(tree: Tree, idMap?: IdMapFacts): LinkFacts {
  type Walk = { ok: true; path: string; node: Node } | { ok: false; code: string };
  const walk = (path: string, followLast: boolean): Walk => {
    let hops = 0;
    let parts = path.split("/").filter(Boolean);
    let at = "/";
    for (let i = 0; i < parts.length; i++) {
      const next = posix.join(at, parts[i]!);
      const node = tree[next];
      if (!node) return { ok: false, code: "ENOENT" };
      if ("error" in node) return { ok: false, code: node.error };
      const last = i === parts.length - 1;
      if (node.type === "symlink" && (!last || followLast)) {
        if (++hops > 40) return { ok: false, code: "ELOOP" };
        const target = posix.resolve(at, node.target);
        parts = [...target.split("/").filter(Boolean), ...parts.slice(i + 1)];
        at = "/";
        i = -1;
        continue;
      }
      if (!last && node.type !== "directory") return { ok: false, code: "ENOTDIR" };
      at = next;
    }
    const node = tree[at] ?? dir();
    return { ok: true, path: at, node };
  };
  const facts = (w: Walk): PartFacts =>
    !w.ok
      ? { ok: false, code: w.code }
      : "error" in w.node
        ? { ok: false, code: w.node.error }
        : w.node.type === "symlink"
          ? { ok: true, type: "symlink", uid: w.node.uid, mode: 0o777 }
          : { ok: true, type: w.node.type, uid: w.node.uid, mode: w.node.mode, id: w.path };
  return {
    stat: (path) => Promise.resolve(facts(walk(path, true))),
    lstat: (path) => Promise.resolve(facts(walk(path, false))),
    realpath: (path) => {
      const w = walk(path, true);
      return Promise.resolve(w.ok ? { ok: true, path: w.path } : { ok: false, code: w.code });
    },
    readlink: (path) => {
      const w = walk(path, false);
      return Promise.resolve(w.ok && "target" in w.node ? w.node.target : null);
    },
    executable: (path) => {
      const w = walk(path, true);
      return Promise.resolve(w.ok && !("error" in w.node) && w.node.type === "file" && (w.node.mode & 0o111) !== 0);
    },
    ...(idMap === undefined ? {} : { idMap: () => Promise.resolve(idMap) }),
  };
}

/** A tree with `/`, `/opt` and the program `/opt/box`, all safe for `ME`, with `changes` over it. */
const optTree = (changes: Tree = {}): Tree => ({ "/opt": dir(), "/opt/box": file(), ...changes });

const check = (tree: Tree, program: string, uid: number = ME, pathValue?: string) =>
  checkProgram({ program, uid, ...(pathValue === undefined ? {} : { pathValue }) }, memoryFacts(tree));

const refused = (path: string, reason: string): ProgramCheck => ({ ok: false, kind: "refused", path, reason });
/** Started at `path`, with `found` (the path as written or as found on PATH, by default `path`) as its argv[0]. */
const started = (path: string, found = path): ProgramCheck => ({ ok: true, path, found });

test("B26: a program owned by the daemon's user or root, in folders of root or that user nobody else may write, is started at its path", async () => {
  assert.deepEqual(await check(optTree(), "/opt/box"), started("/opt/box"));
  assert.deepEqual(await check(optTree({ "/opt/box": file(0) }), "/opt/box"), started("/opt/box"));
  assert.deepEqual(await check(optTree({ "/opt": dir(ME, 0o700) }), "/opt/box"), started("/opt/box"));
  // A folder of root that others may write, with the sticky bit, such as /tmp.
  assert.deepEqual(await check({ "/tmp": dir(0, 0o1777), "/tmp/box": file() }, "/tmp/box"), started("/tmp/box"));
});

test("B26: another owner, a part group or others may write, or no regular file is refused, naming the part", async () => {
  const cases: Array<[Tree, ProgramCheck]> = [
    [optTree({ "/opt/box": file(OTHER) }), refused("/opt/box", REFUSAL.otherUser)],
    [optTree({ "/opt": dir(OTHER) }), refused("/opt", REFUSAL.otherUser)],
    [optTree({ "/opt/box": file(ME, 0o775) }), refused("/opt/box", REFUSAL.writable)],
    [optTree({ "/opt/box": file(ME, 0o757) }), refused("/opt/box", REFUSAL.writable)],
    [optTree({ "/opt": dir(0, 0o775) }), refused("/opt", REFUSAL.writable)],
    [optTree({ "/opt": dir(0, 0o777) }), refused("/opt", REFUSAL.writable)],
    // The sticky bit counts only on a folder of root.
    [optTree({ "/opt": dir(ME, 0o1777) }), refused("/opt", REFUSAL.writable)],
    [optTree({ "/opt": dir(OTHER, 0o1777) }), refused("/opt", REFUSAL.otherUser)],
    [optTree({ "/opt/box": dir(ME) }), refused("/opt/box", REFUSAL.notRegular)],
    [optTree({ "/opt/box": { type: "other", uid: ME, mode: 0o755 } }), refused("/opt/box", REFUSAL.notRegular)],
    [optTree({ "/opt": { error: "EACCES" } }), refused("/opt", cannotBeChecked("EACCES"))],
    [optTree({ "/opt/box": { error: "EIO" } }), refused("/opt/box", cannotBeChecked("EIO"))],
  ];
  for (const [tree, expected] of cases) assert.deepEqual(await check(tree, "/opt/box"), expected, JSON.stringify(tree));
});

test("B26: without the daemon's user ID every program is refused", async () => {
  const facts = memoryFacts(optTree());
  for (const uid of [undefined, -1, 1.5, Number.NaN])
    assert.deepEqual(
      await checkProgram({ program: "/opt/box", uid }, facts),
      refused("/opt/box", REFUSAL.ownerUnknown),
    );
  assert.deepEqual(
    await checkProgram({ program: "paseo", pathValue: "/opt", uid: undefined }, facts),
    refused("paseo", REFUSAL.ownerUnknown),
  );
});

test("B26: a symlink is checked along the path as written and along the file it points to, and the file it points to is started", async () => {
  const base: Tree = { "/opt": dir(), "/srv": dir(), "/srv/real": file() };
  // The resolved path is started, the one checked: no link is followed again between the check and the start.
  assert.deepEqual(
    await check({ ...base, "/opt/box": link("/srv/real") }, "/opt/box"),
    started("/srv/real", "/opt/box"),
  );
  assert.deepEqual(
    await check({ ...base, "/opt/box": link("../srv/real", 0) }, "/opt/box"),
    started("/srv/real", "/opt/box"),
  );
  // A folder of the path as written that is a link in someone else's hands, even in root's sticky folder.
  assert.deepEqual(
    await check({ ...base, "/tmp": dir(0, 0o1777), "/tmp/l": link("/srv", OTHER) }, "/tmp/l/real"),
    refused("/tmp/l", REFUSAL.otherUser),
  );
  assert.deepEqual(
    await check({ ...base, "/tmp": dir(0, 0o1777), "/tmp/l": link("/srv") }, "/tmp/l/real"),
    started("/srv/real", "/tmp/l/real"),
  );
  // The link itself in someone else's hands, or in a folder others may write.
  assert.deepEqual(
    await check({ ...base, "/opt/box": link("/srv/real", OTHER) }, "/opt/box"),
    refused("/opt/box", REFUSAL.otherUser),
  );
  assert.deepEqual(
    await check({ ...base, "/opt": dir(0, 0o777), "/opt/box": link("/srv/real") }, "/opt/box"),
    refused("/opt", REFUSAL.writable),
  );
  // What it points to, or a folder on the way there.
  assert.deepEqual(
    await check({ ...base, "/srv/real": file(ME, 0o777), "/opt/box": link("/srv/real") }, "/opt/box"),
    refused("/srv/real", REFUSAL.writable),
  );
  assert.deepEqual(
    await check({ ...base, "/srv": dir(OTHER), "/opt/box": link("/srv/real") }, "/opt/box"),
    refused("/srv", REFUSAL.otherUser),
  );
  // A folder of the path that is a symlink: the folder it points to and the folders above that.
  assert.deepEqual(
    await check(
      { "/home": dir(0, 0o777), "/home/x": dir(), "/home/x/box": file(), "/opt": link("/home/x", 0) },
      "/opt/box",
    ),
    refused("/home", REFUSAL.writable),
  );
  // A link that points nowhere is a program that is not there.
  assert.deepEqual(await check({ ...base, "/opt/box": link("/srv/gone") }, "/opt/box"), {
    ok: false,
    kind: "notFound",
    code: "ENOENT",
  });
  assert.deepEqual(
    await check({ ...base, "/opt/box": link("/opt/box") }, "/opt/box"),
    refused("/opt/box", cannotBeChecked("ELOOP")),
  );
});

test("B26: a program that is not there is no refusal but a program that cannot start", async () => {
  assert.deepEqual(await check(optTree(), "/opt/none"), { ok: false, kind: "notFound", code: "ENOENT" });
  assert.deepEqual(await check(optTree(), "/srv/none"), { ok: false, kind: "notFound", code: "ENOENT" });
  assert.deepEqual(await check(optTree(), "/opt/box/x"), { ok: false, kind: "notFound", code: "ENOTDIR" });
  // An unsafe folder above it is still a refusal.
  assert.deepEqual(await check(optTree({ "/opt": dir(0, 0o777) }), "/opt/none"), refused("/opt", REFUSAL.writable));
});

const pathTree: Tree = {
  "/a": dir(),
  "/b": dir(),
  "/b/paseo": file(),
  "/c": dir(),
  "/c/paseo": file(),
  "/bad": dir(0, 0o777),
  "/badp": dir(0, 0o777),
  "/badp/paseo": file(),
  "/n": dir(),
  "/n/paseo": file(ME, 0o644),
};

test("B26: a bare name is looked up on PATH like execvp, and every PATH folder is checked", async () => {
  assert.deepEqual(await check(pathTree, "paseo", ME, "/a:/b:/c"), started("/b/paseo"));
  // A file that is not executable is passed over, as execvp does; a folder that is not there holds nothing.
  assert.deepEqual(await check(pathTree, "paseo", ME, "/n:/gone:/c"), started("/c/paseo"));
  // An empty or relative entry anywhere, before the match or after it: the program gets the whole PATH.
  assert.deepEqual(await check(pathTree, "paseo", ME, "/a::/b"), refused("", REFUSAL.notAbsoluteEntry));
  assert.deepEqual(await check(pathTree, "paseo", ME, "bin:/b"), refused("bin", REFUSAL.notAbsoluteEntry));
  assert.deepEqual(await check(pathTree, "paseo", ME, "/b:bin"), refused("bin", REFUSAL.notAbsoluteEntry));
  assert.deepEqual(await check(pathTree, "paseo", ME, "/b:"), refused("", REFUSAL.notAbsoluteEntry));
  // A match in a later folder after a bad one, a bad folder with a paseo in it, and a bad folder after the match,
  // where `#!/usr/bin/env node` would look for node.
  assert.deepEqual(await check(pathTree, "paseo", ME, "/bad:/b"), refused("/bad", REFUSAL.writable));
  assert.deepEqual(await check(pathTree, "paseo", ME, "/badp:/b"), refused("/badp", REFUSAL.writable));
  assert.deepEqual(await check(pathTree, "paseo", ME, "/b:/bad"), refused("/bad", REFUSAL.writable));
  assert.deepEqual(await check(pathTree, "paseo", ME, "/b:/c:/badp"), refused("/badp", REFUSAL.writable));
  // Found nowhere: no refusal, the program cannot start.
  assert.deepEqual(await check(pathTree, "paseo", ME, "/a"), { ok: false, kind: "notFound", code: "ENOENT" });
  assert.deepEqual(await check(pathTree, "paseo", ME), { ok: false, kind: "notFound", code: "ENOENT" });
  // A PATH folder of root that others may write, with the sticky bit, such as /tmp: anybody may add a `paseo` or a
  // `node` to it, the sticky bit only keeps others from removing one. A folder above an entry may be one.
  const sticky: Tree = { ...pathTree, "/tmp": dir(0, 0o1777), "/tmp/mine": dir(ME) };
  assert.deepEqual(await check(sticky, "paseo", ME, "/tmp:/b"), refused("/tmp", REFUSAL.writable));
  assert.deepEqual(await check(sticky, "paseo", ME, "/b:/tmp"), refused("/tmp", REFUSAL.writable));
  assert.deepEqual(await check(sticky, "paseo", ME, "/tmp/mine:/b"), started("/b/paseo"));
});

test("B26: a program named by an absolute path is started only when every folder of the PATH it gets is safe", async () => {
  const tree = { ...pathTree, ...optTree() };
  // No PATH: nothing to look a name up on, nothing more to check.
  assert.deepEqual(await check(tree, "/opt/box"), started("/opt/box"));
  assert.deepEqual(await check(tree, "/opt/box", ME, "/a:/b:/gone"), started("/opt/box"));
  assert.deepEqual(await check(tree, "/opt/box", ME, "/a:/bad"), refused("/bad", REFUSAL.writable));
  assert.deepEqual(await check(tree, "/opt/box", ME, "/a:rel"), refused("rel", REFUSAL.notAbsoluteEntry));
  assert.deepEqual(await check(tree, "/opt/box", ME, "/a:"), refused("", REFUSAL.notAbsoluteEntry));
  // An empty PATH is one empty entry, as execvp reads it.
  assert.deepEqual(await check(tree, "/opt/box", ME, ""), refused("", REFUSAL.notAbsoluteEntry));
  // A PATH folder that is not there passes only when the nearest folder above it that is there lets nobody else
  // make it, the sticky bit no exception; a symlink on the way that points nowhere is refused, as whoever may make
  // its target could fill it.
  const missing: Tree = {
    ...tree,
    "/tmp": dir(0, 0o1777),
    "/home": dir(),
    "/home/me": dir(ME),
    "/home/other": dir(OTHER),
    "/dangling": link("/home/other/bin", 0),
    "/tolink": link("/tmp", 0),
    "/tmp/f": file(OTHER),
    "/home/other/f": file(OTHER),
    "/home/me/l": link("/tmp/f"),
    "/home/me/m": link("/home/other/f"),
  };
  assert.deepEqual(await check(missing, "/opt/box", ME, "/home/me/.local/bin"), started("/opt/box"));
  assert.deepEqual(await check(missing, "/opt/box", ME, "/home/me/a/b"), started("/opt/box"));
  assert.deepEqual(await check(missing, "/opt/box", ME, "/tmp/x"), refused("/tmp", REFUSAL.writable));
  assert.deepEqual(await check(missing, "/opt/box", ME, "/tolink/x"), refused("/tmp", REFUSAL.writable));
  assert.deepEqual(await check(missing, "/opt/box", ME, "/dangling"), refused("/dangling", cannotBeChecked("ENOENT")));
  assert.deepEqual(
    await check(missing, "/opt/box", ME, "/dangling/x"),
    refused("/dangling", cannotBeChecked("ENOENT")),
  );
  // A symlink on the way that points to a file: whoever may replace the file with a folder could fill the entry.
  for (const entry of ["/home/me/l/x", "/home/me/m/x", "/home/me/m"])
    assert.deepEqual(
      await check(missing, "/opt/box", ME, entry),
      refused(entry.slice(0, 10), cannotBeChecked("ENOTDIR")),
    );
  // A PATH folder behind a symlink is judged by the folder it points to, naming the entry.
  const linked = { ...tree, "/l": link("/bad", 0) };
  assert.deepEqual(await check(linked, "/opt/box", ME, "/l"), refused("/l", REFUSAL.writable));
});

/** A part's owner and mode, safe or not. */
const partArb = fc.record({
  uid: fc.constantFrom(0, ME, OTHER),
  mode: fc.constantFrom(0o700, 0o755, 0o775, 0o757, 0o777, 0o1777, 0o1755),
});

/** Whether a folder with these facts is safe for `ME`, as the rule says in words. */
const folderSafe = ({ uid, mode }: { uid: number; mode: number }) =>
  (uid === 0 || uid === ME) && ((mode & 0o022) === 0 || ((mode & 0o1000) !== 0 && uid === 0));

test("B26: for any owners and modes along /x/y/box, the program starts exactly when every part is safe, else the first unsafe part from the top is named", async () => {
  await fc.assert(
    fc.asyncProperty(partArb, partArb, partArb, async (x, y, box) => {
      const tree: Tree = { "/x": dir(x.uid, x.mode), "/x/y": dir(y.uid, y.mode), "/x/y/box": file(box.uid, box.mode) };
      const result = await check(tree, "/x/y/box");
      const parts: Array<[string, { uid: number; mode: number }, boolean]> = [
        ["/x", x, true],
        ["/x/y", y, true],
        ["/x/y/box", box, false],
      ];
      for (const [path, facts, folder] of parts) {
        const owner = facts.uid === 0 || facts.uid === ME;
        const safe = folder ? folderSafe(facts) : owner && (facts.mode & 0o022) === 0;
        if (safe) continue;
        assert.deepEqual(result, refused(path, owner ? REFUSAL.writable : REFUSAL.otherUser));
        return;
      }
      assert.deepEqual(result, started("/x/y/box"));
    }),
    params,
  );
});

test("B26: for any PATH, the match is started exactly when no entry of it is empty, relative or unsafe, else the first such entry is named", async () => {
  const entries = ["/a", "/b", "/c", "/bad", "/badp", "/n", "/gone", "", "rel"] as const;
  await fc.assert(
    fc.asyncProperty(fc.array(fc.constantFrom(...entries), { maxLength: 6 }), async (list) => {
      const result = await check(pathTree, "paseo", ME, list.join(":"));
      // An empty PATH is one empty entry, as execvp reads it.
      const all = list.join(":").split(":");
      for (const entry of all) {
        if (entry === "" || entry === "rel") return assert.deepEqual(result, refused(entry, REFUSAL.notAbsoluteEntry));
        if (entry === "/bad" || entry === "/badp") return assert.deepEqual(result, refused(entry, REFUSAL.writable));
      }
      const match = all.find((entry) => entry === "/b" || entry === "/c");
      assert.deepEqual(result, match ? started(`${match}/paseo`) : { ok: false, kind: "notFound", code: "ENOENT" });
    }),
    params,
  );
});

/*
 * In box mode the daemon runs in the host user's rootless user namespace (`podman unshare`) as the box's uid, and a
 * stat call gives the owner as the namespace sees it: the host user as 0, a sub-UID as its place in the map, and every
 * owner the map leaves out (root and every other user of the host) as the overflow uid.
 */
const HOST_USER = 0;
const BOX = 1001;
const SUB = 5;
const OVERFLOW = 65534;
/** A uid the map below leaves out, stat'ed by a kernel that does not munge it (the overflow uid is what stat gives). */
const BEYOND = 70000;
const UNSHARE: IdMapFacts = {
  ok: true,
  uidMap: "         0       1000          1\n         1     100000      65536\n",
  overflowUid: "65534\n",
};
const IDENTITY: IdMapFacts = { ok: true, uidMap: "         0          0 4294967295\n", overflowUid: "65534\n" };

const nsCheck = (tree: Tree, program: string, idMap: IdMapFacts = UNSHARE, pathValue?: string, uid = BOX) =>
  checkProgram({ program, uid, ...(pathValue === undefined ? {} : { pathValue }) }, memoryFacts(tree, idMap));

/** /usr/bin/box with /usr and /usr/bin of root (the overflow uid in the namespace), the file of `owner`. */
const usrTree = (owner: number, mode = 0o755, folders = OVERFLOW): Tree => ({
  "/usr": dir(folders),
  "/usr/bin": dir(folders),
  "/usr/bin/box": file(owner, mode),
});

test("B26: in a user namespace an owner counts as the host sees it: root, the host user and the daemon's user (the box's uid) may own a program, another sub-UID not", async () => {
  const ns = (path: string) => started(path);
  // Root of the host, or another user of the host: the map leaves both out, so the owner is the overflow uid.
  assert.deepEqual(await nsCheck(usrTree(OVERFLOW), "/usr/bin/box"), ns("/usr/bin/box"));
  // The host user, who made the namespace: its root.
  assert.deepEqual(await nsCheck(usrTree(HOST_USER), "/usr/bin/box"), ns("/usr/bin/box"));
  assert.deepEqual(await nsCheck(usrTree(HOST_USER, 0o755, HOST_USER), "/usr/bin/box"), ns("/usr/bin/box"));
  // The box's uid, the daemon's own, as outside a namespace.
  assert.deepEqual(await nsCheck(usrTree(BOX), "/usr/bin/box"), ns("/usr/bin/box"));
  assert.deepEqual(await nsCheck(usrTree(OVERFLOW, 0o755, BOX), "/usr/bin/box"), ns("/usr/bin/box"));
  // Another sub-UID: some container's user.
  assert.deepEqual(await nsCheck(usrTree(SUB), "/usr/bin/box"), refused("/usr/bin/box", REFUSAL.otherUser));
  // A uid the map leaves out counts as the overflow uid, whatever number stat gives.
  assert.deepEqual(await nsCheck(usrTree(BEYOND), "/usr/bin/box"), ns("/usr/bin/box"));
  // The overflow uid counts as left out even where a range of the map covers it (here 1 to 65536).
  assert.deepEqual(await nsCheck(usrTree(OVERFLOW), "/usr/bin/box", UNSHARE, undefined, OVERFLOW), ns("/usr/bin/box"));
});

test("B26: in a user namespace an owner the map leaves out may own a program only when neither group nor others may write it or a folder above it, a sticky folder no exception", async () => {
  assert.deepEqual(await nsCheck(usrTree(OVERFLOW, 0o775), "/usr/bin/box"), refused("/usr/bin/box", REFUSAL.writable));
  assert.deepEqual(
    await nsCheck({ ...usrTree(OVERFLOW), "/usr/bin": dir(OVERFLOW, 0o757) }, "/usr/bin/box"),
    refused("/usr/bin", REFUSAL.writable),
  );
  // Root's /tmp, or another user's sticky folder: the namespace cannot tell them apart.
  assert.deepEqual(
    await nsCheck({ "/tmp": dir(OVERFLOW, 0o1777), "/tmp/box": file(HOST_USER) }, "/tmp/box"),
    refused("/tmp", REFUSAL.writable),
  );
  // The host user's sticky folder: the namespace's root stands in for root. The box's uid's: no exception.
  assert.deepEqual(
    await nsCheck({ "/tmp": dir(HOST_USER, 0o1777), "/tmp/box": file(HOST_USER) }, "/tmp/box"),
    started("/tmp/box"),
  );
  assert.deepEqual(
    await nsCheck({ "/tmp": dir(BOX, 0o1777), "/tmp/box": file(HOST_USER) }, "/tmp/box"),
    refused("/tmp", REFUSAL.writable),
  );
  // The same tree outside a namespace: root's sticky folder passes, as before.
  assert.deepEqual(
    await nsCheck({ "/tmp": dir(0, 0o1777), "/tmp/box": file(ME) }, "/tmp/box", IDENTITY, undefined, ME),
    started("/tmp/box"),
  );
  // A PATH entry of root's is held to the same rule.
  const tree: Tree = { ...usrTree(OVERFLOW), "/opt": dir(OVERFLOW, 0o775) };
  assert.deepEqual(await nsCheck(tree, "/usr/bin/box", UNSHARE, "/usr/bin:/opt"), refused("/opt", REFUSAL.writable));
  assert.deepEqual(await nsCheck(tree, "/usr/bin/box", UNSHARE, "/usr/bin"), started("/usr/bin/box"));
});

test("B26: in a user namespace that maps root of the host, root's parts and root's sticky folder pass as root's", async () => {
  const rootMapped: IdMapFacts = { ok: true, uidMap: "0 0 1\n1 100000 65536\n", overflowUid: "65534" };
  const tree: Tree = {
    "/usr": dir(0),
    "/usr/bin": dir(0),
    "/usr/bin/box": file(0),
    "/tmp": dir(0, 0o1777),
    "/tmp/box": file(0),
  };
  assert.deepEqual(await nsCheck(tree, "/usr/bin/box", rootMapped), started("/usr/bin/box"));
  assert.deepEqual(await nsCheck(tree, "/tmp/box", rootMapped), started("/tmp/box"));
});

test("B26: without a namespace nothing changes: the identity map and no map at all judge alike, and a map that cannot be read or makes no sense refuses every program", async () => {
  const tree = optTree({ "/opt/box": file(0) });
  assert.deepEqual(await nsCheck(tree, "/opt/box", IDENTITY, undefined, ME), started("/opt/box"));
  assert.deepEqual(await nsCheck(optTree(), "/opt/box", IDENTITY, undefined, ME), started("/opt/box"));
  assert.deepEqual(
    await nsCheck(optTree({ "/opt/box": file(OTHER) }), "/opt/box", IDENTITY, undefined, ME),
    refused("/opt/box", REFUSAL.otherUser),
  );
  // The identity map with an overflow uid that cannot be read (a masked /proc/sys): still no namespace.
  assert.deepEqual(
    await nsCheck(optTree(), "/opt/box", { ...IDENTITY, overflowUid: "" }, undefined, ME),
    started("/opt/box"),
  );
  // No uid map on this system (no /proc, or a kernel without user namespaces): no namespace.
  assert.deepEqual(
    await nsCheck(optTree(), "/opt/box", { ok: false, code: "ENOENT" }, undefined, ME),
    started("/opt/box"),
  );
  for (const idMap of [
    { ok: false, code: "EACCES" },
    { ok: true, uidMap: "", overflowUid: "65534" },
    { ok: true, uidMap: "0 1000\n", overflowUid: "65534" },
    { ok: true, uidMap: "0 1000 x\n", overflowUid: "65534" },
    { ok: true, uidMap: "0 1000 1\n", overflowUid: "" },
  ] as IdMapFacts[])
    assert.deepEqual(
      await nsCheck(optTree(), "/opt/box", idMap, undefined, ME),
      refused("/opt/box", REFUSAL.ownerUnknown),
      JSON.stringify(idMap),
    );
});

/** A part's owner and mode in the namespace of UNSHARE. */
const nsPartArb = fc.record({
  uid: fc.constantFrom(HOST_USER, BOX, SUB, OVERFLOW, BEYOND),
  mode: fc.constantFrom(0o700, 0o755, 0o775, 0o757, 0o777, 0o1777, 0o1755),
});

test("B26: in a user namespace, for any owners and modes along /x/y/box, the program starts exactly when every part belongs to the host user, the daemon's user or no uid of the map and neither group nor others may write it (but a sticky folder of the host user), else the first such part from the top is named", async () => {
  await fc.assert(
    fc.asyncProperty(nsPartArb, nsPartArb, nsPartArb, async (x, y, box) => {
      const tree: Tree = { "/x": dir(x.uid, x.mode), "/x/y": dir(y.uid, y.mode), "/x/y/box": file(box.uid, box.mode) };
      const result = await nsCheck(tree, "/x/y/box");
      for (const [path, facts, folder] of [
        ["/x", x, true],
        ["/x/y", y, true],
        ["/x/y/box", box, false],
      ] as const) {
        const owner = facts.uid !== SUB;
        const sticky = folder && facts.uid === HOST_USER && (facts.mode & 0o1000) !== 0;
        if (owner && ((facts.mode & 0o022) === 0 || sticky)) continue;
        assert.deepEqual(result, refused(path, owner ? REFUSAL.writable : REFUSAL.otherUser));
        return;
      }
      assert.deepEqual(result, started("/x/y/box"));
    }),
    params,
  );
});

test("B26: the refusals are the documented fixed words", () => {
  // B26's page in docs/invariants/ lists the reasons, each in quotes, as the one place the docs give them.
  const folder = join(import.meta.dirname, "..", "docs", "invariants");
  const pages = readdirSync(folder).map((name) => readFileSync(join(folder, name), "utf8"));
  const doc = pages.find((page) => page.includes("\n### B26\n")) ?? "";
  const b26 = doc.slice(doc.indexOf("### B26"), doc.indexOf("**Test:**", doc.indexOf("### B26")));
  const listed = [...b26.replace(/\s+/g, " ").matchAll(/"([^"]+)"|`(cannot be checked \(<code>\))`/g)].map(
    (m) => m[1] ?? m[2],
  );
  assert.deepEqual([...listed].sort(), [...Object.values(REFUSAL), "cannot be checked (<code>)"].sort());
  assert.equal(cannotBeChecked("EACCES"), "cannot be checked (EACCES)");
  // A code that is no plain word never reaches the log as it is.
  assert.equal(cannotBeChecked("a\nb"), "cannot be checked (unknown)");
});

/** A home with `changes` over it, beside a data folder of the boxes and one of a box's user. */
const BOX_OWNER = 101000;
const homeTree = (changes: Tree = {}): Tree => ({
  "/home": dir(),
  "/home/u": dir(ME, 0o700),
  "/home/u/dots": dir(ME),
  "/home/u/dots/profile": file(ME, 0o644),
  "/tmp": dir(0, 0o1777),
  "/srv": dir(),
  "/srv/data": dir(ME),
  "/srv/data/shop": dir(ME),
  "/srv/data/shop/profile": file(ME, 0o644),
  "/srv/boxed": dir(BOX_OWNER),
  "/srv/boxed/profile": file(BOX_OWNER, 0o644),
  ...changes,
});
const PROFILE = "/home/u/.profile";
const startFile = (changes: Tree, name = PROFILE, uid: number | undefined = ME) =>
  checkStartFile({ file: name, uid, closed: ["/srv/data", "/srv/none"] }, memoryFacts(homeTree(changes)));

test("B26: a login shell's start file passes when nobody else may change it on the whole way, or make it where it is missing", async () => {
  const there = { ok: true, there: true };
  assert.deepEqual(await startFile({ [PROFILE]: file(ME, 0o644) }), there);
  assert.deepEqual(await startFile({ [PROFILE]: file(0, 0o644) }), there);
  assert.deepEqual(await startFile({ [PROFILE]: link("dots/profile") }), there);
  assert.deepEqual(await startFile({ [PROFILE]: link("/home/u/dots/../dots/./profile") }), there);
  assert.deepEqual(await startFile({}), { ok: true, there: false });
  assert.deepEqual(await startFile({}, "/etc/zsh/zshenv"), { ok: true, there: false });
  // A home below a link of root's, as on systems with /home in /var.
  const varHome: Tree = { "/h": link("/home", 0) };
  assert.deepEqual(await startFile({ ...varHome, [PROFILE]: file(ME, 0o644) }, "/h/u/.profile"), there);
  assert.deepEqual(await startFile(varHome, "/h/u/.profile"), { ok: true, there: false });
});

test("B26: a login shell's start file others may change or make, one in a folder boxes write, or a dead link is refused, naming the part", async () => {
  const cases: Array<[Tree, string, string]> = [
    [{ [PROFILE]: file(ME, 0o664) }, PROFILE, REFUSAL.writable],
    [{ [PROFILE]: file(OTHER, 0o644) }, PROFILE, REFUSAL.otherUser],
    [{ [PROFILE]: dir(ME) }, PROFILE, REFUSAL.notRegular],
    [{ [PROFILE]: link("dots/profile", OTHER) }, PROFILE, REFUSAL.otherUser],
    [{ [PROFILE]: link("dots/profile"), "/home/u/dots": dir(ME, 0o775) }, "/home/u/dots", REFUSAL.writable],
    [{ "/home/u": dir(ME, 0o770) }, "/home/u", REFUSAL.writable],
    // A file in a sticky folder: anyone may make one there while it is missing.
    [{ [PROFILE]: link("/tmp/p"), "/tmp/p": file(ME, 0o644) }, "/tmp", REFUSAL.writable],
    [{ [PROFILE]: link("/srv/data/shop/profile") }, "/srv/data", START_FILE_REFUSAL.boxFolder],
    // A link in the middle leads there, and out of it again.
    [
      { [PROFILE]: link("mid/../../../home/u/dots/profile"), "/home/u/mid": link("/srv/data/shop") },
      "/srv/data",
      START_FILE_REFUSAL.boxFolder,
    ],
    [{ [PROFILE]: link("dots/none") }, "/home/u/dots/none", START_FILE_REFUSAL.deadLink],
    [{ [PROFILE]: link(".profile") }, PROFILE, cannotBeChecked("ELOOP")],
    [{ [PROFILE]: { error: "EACCES" } }, PROFILE, cannotBeChecked("EACCES")],
  ];
  for (const [tree, path, reason] of cases) assert.deepEqual(await startFile(tree), { ok: false, path, reason });
  assert.deepEqual(await checkStartFile({ file: PROFILE, uid: undefined, closed: [] }, memoryFacts(homeTree())), {
    ok: false,
    path: PROFILE,
    reason: REFUSAL.ownerUnknown,
  });
});

test("B26: a start file a box wrote in a folder not named closed (PASEO_HOME, a project) is refused by its owner alone, as no box has the host user's uid", async () => {
  assert.deepEqual(await startFile({ [PROFILE]: link("/srv/boxed/profile") }), {
    ok: false,
    path: "/srv/boxed",
    reason: REFUSAL.otherUser,
  });
  // In a project folder of the host user's, the box can write only its own files.
  const tree: Tree = { "/srv/own": dir(ME), "/srv/own/profile": file(BOX_OWNER, 0o644) };
  assert.deepEqual(await startFile({ ...tree, [PROFILE]: link("/srv/own/profile") }), {
    ok: false,
    path: "/srv/own/profile",
    reason: REFUSAL.otherUser,
  });
});
