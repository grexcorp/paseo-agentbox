// The files in a box (B43): the program that runs in the box (server/box-files.mjs) on real files of a temp folder, and
// the server's part (server/box-files.ts) with Podman's stand-in, where the box is this machine. No test here asks the
// stand-in for a box's home: that would be the real home of who runs the tests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  DEFAULT_FILE_LIMIT_MB,
  FILE_MAX_BYTES,
  FILE_PART_BYTES,
  fileChangeRpc,
  fileListRpc,
  type FileLimitMb,
  mbBytes,
  isEntryName,
  isNewName,
  PACK_NAME_CHARS,
  PACK_NAMED_MAX,
  TREE_MAX,
} from "../shared/box-files";
import type { BoxRecord } from "../shared/box-record";
import { BoxCommand, type RunResult } from "../server/box-command";
import { BoxFiles } from "../server/box-files";
import { filesInBox } from "../server/box-files.mjs";
import { BOX_FILES_SOURCE } from "../server/box-files-source";
import { hostProfile } from "../server/host-profile";
import { Lifetime } from "../server/lifetime";
import { outside } from "../server/log-text";
import {
  BOX_HOME,
  containerName,
  fileAnswer,
  filesProgram,
  podmanFilesArgv,
  type PodmanArgv,
} from "../server/podman-boxes";
import { nodeFolder, notes } from "./box-fixtures";
import { until } from "./harness";
import { tempDir } from "./temp-dir";

const ID = "0123456789abcdef";
const UPLOAD = `.agentbox-upload-${ID}`;

/** Runs the program as a box does, with `raw` on its input, and gives its output. */
function program(raw: Buffer, limitMs = 15_000, holdOpen = false): Promise<string> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", filesProgram(limitMs)], {
    cwd: "/",
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
  child.stdin.on("error", () => undefined);
  if (holdOpen) child.stdin.write(raw);
  else child.stdin.end(raw);
  return new Promise((resolve) => child.on("close", () => resolve(out)));
}

const framed = (request: object, data: Buffer = Buffer.alloc(0)) => {
  // Its end is far off but in the tests of it, so a slow start of the program takes none of its time.
  const json = Buffer.from(JSON.stringify({ until: Date.now() + 3_600_000, ...request }), "utf8");
  return Buffer.concat([Buffer.from(`${json.length} ${data.length}\n`), json, data]);
};

type Answer = { ok: boolean; why?: string } & Record<string, any>;

/** The program in the folder `root`, asked as the server asks it. */
function programIn(root: string, home = false) {
  const ask = async (request: object, data?: Buffer) =>
    JSON.parse(await program(framed({ root, home, path: [], ...request }, data))) as Answer;
  return {
    ask,
    list: (...path: string[]) => ask({ does: "list", path, shown: 1000 }),
    names: async (...path: string[]) =>
      (await ask({ does: "list", path, shown: 1000 })).entries.map((e: { name: string }) => e.name) as string[],
    read: (path: string[], more: object = {}) =>
      ask({ does: "read", path, offset: 0, stamp: null, max: FILE_MAX_BYTES, part: FILE_PART_BYTES, ...more }),
    write: (path: string[], text: string, more: object = {}) =>
      ask(
        { does: "write", path, id: ID, offset: 0, size: Buffer.byteLength(text), replace: false, ...more },
        Buffer.from(text),
      ),
    /** Removes one entry: done, or why it stayed. */
    remove: async (path: string[], kind: string) => {
      const answer = await ask({ does: "remove", path: path.slice(0, -1), entries: [{ name: path.at(-1), kind }] });
      if (!answer.ok) return answer;
      assert.equal(answer.did, 1);
      return answer.stayed.length === 0 ? DONE : no(answer.stayed[0].why);
    },
    entries: (does: string, path: string[], names: Record<string, string>, more: object = {}) =>
      ask({ does, path, entries: Object.entries(names).map(([name, kind]) => ({ name, kind })), ...more }),
    rename: (path: string[], to: string) => ask({ does: "rename", path, to }),
    makeFolder: (...path: string[]) => ask({ does: "makeFolder", path }),
    there: (path: string[], ...paths: string[]) =>
      ask({ does: "there", path, paths: paths.map((below) => below.split("/")) }),
    /** Puts folders ("a/") and files (their text) into the folder `path`; `over` names those that may replace one. */
    put: (path: string[], things: Record<string, string>, ...over: string[]) => {
      const put = Object.entries(things).map(([name, text]) =>
        name.endsWith("/")
          ? { kind: "folder", path: name.slice(0, -1).split("/") }
          : { kind: "file", path: name.split("/"), size: Buffer.byteLength(text), replace: over.includes(name) },
      );
      return ask({ does: "put", path, things: put }, Buffer.from(Object.values(things).join("")));
    },
  };
}

const writeEmpty = (path: string) => (writeFileSync(path, ""), path);

const DONE = { ok: true };
/** A part that is not the last: done, with the mark of the file it went into. */
const mark = (answer: Answer): string => {
  assert.deepEqual(Object.keys(answer), ["ok", "mark"]);
  assert.match(answer.mark, /^\d+-\d+-\d+$/);
  return answer.mark;
};
const no = (why: string) => ({ ok: false, why });

test("B43: the program for a box's files is server/box-files.mjs as it is, and imports only Node's own modules", () => {
  const source = readFileSync(join(import.meta.dirname, "..", "server", "box-files.mjs"), "utf8");
  assert.equal(
    BOX_FILES_SOURCE,
    source,
    "server/box-files-source.ts is made again with node scripts/starter-sources.mjs",
  );
  const imports = [...source.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]!);
  assert.deepEqual(imports, ["node:crypto", "node:fs", "node:fs/promises"]);
  assert.doesNotMatch(source, /import\(|require\(|child_process/);
  // The one program it starts, with words of its own alone.
  assert.deepEqual(source.match(/\bstart\([^,]+, \[[^\]]*\]/g), [
    'start("/usr/bin/tar", ["--create", "--gzip", "--null", "--verbatim-files-from", "--files-from=-"]',
  ]);
});

test("B43: a folder's list has folders first, then by name, with kind, size and date; links and names that are no text are told apart", async () => {
  const root = tempDir("av-files-");
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "Docs"));
  writeFileSync(join(root, "b.txt"), "four");
  writeFileSync(join(root, "A.txt"), "");
  writeFileSync(join(root, "two\nlines"), "x");
  symlinkSync("/etc", join(root, "etc"));
  writeFileSync(Buffer.concat([Buffer.from(`${root}/`), Buffer.from([0xff, 0xfe])]), "x");
  utimesSync(join(root, "b.txt"), 1_700_000_000, 1_700_000_000);
  const files = programIn(root);
  const listed = await files.list();
  assert.deepEqual(
    listed.entries.map((e: { name: string; kind: string }) => `${e.kind} ${e.name}`),
    ["folder Docs", "folder src", "file A.txt", "file b.txt", "link etc", "file two\nlines"],
  );
  const b = listed.entries.find((e: { name: string }) => e.name === "b.txt");
  assert.deepEqual([b.size, b.at], [4, 1_700_000_000_000]);
  assert.deepEqual([listed.more, listed.unnamable, listed.kept], [0, 1, 0]);
  const some = await files.ask({ does: "list", shown: 2 });
  assert.deepEqual([some.entries.length, some.more], [2, 4]);
});

test("B43: nothing follows a link: not the folder asked for, not one on the way, not the file, whatever is done", async () => {
  const outer = tempDir("av-files-outer-");
  mkdirSync(join(outer, "sub"));
  writeFileSync(join(outer, "secret"), "secret");
  const root = tempDir("av-files-");
  symlinkSync(outer, join(root, "way"));
  symlinkSync(join(outer, "secret"), join(root, "file"));
  symlinkSync(join(outer, "new"), join(root, "dangling"));
  const files = programIn(root);
  for (const answer of [
    await files.list("way"),
    await files.list("way", "sub"),
    await files.read(["way", "secret"]),
    await files.read(["file"]),
    await files.write(["way", "new"], "x"),
    await files.write(["file"], "x", { replace: true }),
    await files.write(["dangling"], "x", { replace: true }),
    await files.makeFolder("way", "new"),
    await files.rename(["way", "secret"], "other"),
    await files.remove(["way", "secret"], "file"),
  ])
    assert.deepEqual(answer, no("otherKind"));
  assert.deepEqual(await files.write(["dangling"], "x"), no("exists"));
  assert.deepEqual(readdirSync(outer).sort(), ["secret", "sub"]);
  assert.equal(readFileSync(join(outer, "secret"), "utf8"), "secret");
  // The link itself is an entry like any other: renamed and removed, never what it points to.
  assert.deepEqual(await files.rename(["way"], "road"), DONE);
  assert.deepEqual(await files.remove(["road"], "folder"), no("changed"));
  assert.deepEqual(await files.remove(["road"], "link"), DONE);
  assert.deepEqual(readdirSync(outer).sort(), ["secret", "sub"]);
  assert.deepEqual(readdirSync(root).sort(), ["dangling", "file"]);
});

test("B43: a deleted folder goes with all in it, but never with what a link in it points to", async () => {
  const outer = tempDir("av-files-outer-");
  writeFileSync(join(outer, "kept"), "x");
  const root = tempDir("av-files-");
  mkdirSync(join(root, "full", "deep"), { recursive: true });
  symlinkSync(outer, join(root, "full", "deep", "way"));
  assert.deepEqual(await programIn(root).remove(["full"], "folder"), DONE);
  assert.deepEqual([readdirSync(root), readdirSync(outer)], [[], ["kept"]]);
});

test("B43: a file is read in parts, each from the same file as the first, and one that is no file is not opened", async () => {
  const root = tempDir("av-files-");
  writeFileSync(join(root, "text"), "0123456789");
  const files = programIn(root);
  const first = await files.read(["text"], { part: 4 });
  assert.deepEqual([first.size, Buffer.from(first.data, "base64").toString()], [10, "0123"]);
  const last = await files.read(["text"], { offset: 8, stamp: first.stamp, part: 4 });
  assert.equal(Buffer.from(last.data, "base64").toString(), "89");
  writeFileSync(join(root, "text"), "9876543210+");
  assert.deepEqual(await files.read(["text"], { offset: 4, stamp: first.stamp, part: 4 }), no("changed"));
  assert.deepEqual(await files.read(["text"], { max: 10 }), no("tooBig"));
  mkdirSync(join(root, "folder"));
  assert.deepEqual(await files.read(["folder"]), no("otherKind"));
  assert.deepEqual(await files.read(["gone"]), no("gone"));
  // A pipe nobody writes to would hold whoever opens it.
  const made = spawn("mkfifo", [join(root, "pipe")]);
  await new Promise((resolve) => made.on("close", resolve));
  assert.deepEqual(await files.read(["pipe"]), no("otherKind"));
  assert.deepEqual(await files.remove(["pipe"], "other"), DONE);
});

test("B43: an upload shows under its name only once all of it is there, and takes a file's place only when asked to", async () => {
  const root = tempDir("av-files-");
  const files = programIn(root);
  mark(await files.write(["new"], "abc", { size: 5 }));
  assert.deepEqual(readdirSync(root), [UPLOAD]);
  assert.deepEqual(await files.write(["new"], "de", { offset: 3, size: 5 }), DONE);
  assert.deepEqual(readdirSync(root), ["new"]);
  assert.equal(readFileSync(join(root, "new"), "utf8"), "abcde");
  chmodSync(join(root, "new"), 0o750);
  assert.deepEqual(await files.write(["new"], "xyz"), no("exists"));
  assert.equal(readFileSync(join(root, "new"), "utf8"), "abcde");
  assert.deepEqual(await files.write(["new"], "xyz", { replace: true }), DONE);
  assert.equal(readFileSync(join(root, "new"), "utf8"), "xyz");
  assert.equal(lstatSync(join(root, "new")).mode & 0o777, 0o750, "with the rights of the file it replaced");
  // One only its owner may read is not open to others while its next content comes in.
  chmodSync(join(root, "new"), 0o600);
  mark(await files.write(["new"], "abc", { size: 5, replace: true }));
  assert.equal(lstatSync(join(root, UPLOAD)).mode & 0o777, 0o600);
  // The file it was to replace is gone by the end: the new one is a file as any other.
  rmSync(join(root, "new"));
  assert.deepEqual(await files.write(["new"], "de", { offset: 3, size: 5, replace: true }), DONE);
  assert.deepEqual(await files.write(["empty"], ""), DONE);
  assert.equal(lstatSync(join(root, "new")).mode, lstatSync(join(root, "empty")).mode);
  assert.deepEqual(await files.write(["new", "below"], "x"), no("otherKind"));
  mkdirSync(join(root, "folder"));
  assert.deepEqual(await files.write(["folder"], "x", { replace: true }), no("otherKind"));
  assert.deepEqual(readdirSync(root).sort(), ["empty", "folder", "new"], "no refused upload leaves a rest");
});

test("B43: a file made under the name while its upload ran stays, and the upload is refused without a rest", async () => {
  const root = tempDir("av-files-");
  const files = programIn(root);
  mark(await files.write(["new"], "abc", { size: 5 }));
  writeFileSync(join(root, "new"), "mine");
  assert.deepEqual(await files.write(["new"], "de", { offset: 3, size: 5 }), no("exists"));
  assert.equal(readFileSync(join(root, "new"), "utf8"), "mine");
  // The app gives the upload up after any refusal.
  assert.deepEqual(await files.ask({ does: "drop", path: ["new"], id: ID }), DONE);
  assert.deepEqual(readdirSync(root), ["new"]);
});

test("B43: a part that does not follow the ones before it ends the upload, also one a link took the place of", async () => {
  const outer = tempDir("av-files-outer-");
  writeFileSync(join(outer, "secret"), "abc");
  const root = tempDir("av-files-");
  const files = programIn(root);
  mark(await files.write(["new"], "abc", { size: 9 }));
  assert.deepEqual(await files.write(["new"], "ghi", { offset: 6, size: 9 }), no("changed"));
  assert.deepEqual(readdirSync(root), []);
  assert.deepEqual(await files.write(["new"], "def", { offset: 3, size: 6 }), no("gone"));
  symlinkSync(join(outer, "secret"), join(root, UPLOAD));
  assert.deepEqual(await files.write(["new"], "def", { offset: 3, size: 6 }), no("otherKind"));
  assert.equal(readFileSync(join(outer, "secret"), "utf8"), "abc");
  // Nor does a pipe nobody reads hold the program up.
  unlinkSync(join(root, UPLOAD));
  execFileSync("mkfifo", [join(root, UPLOAD)]);
  assert.deepEqual(await files.write(["new"], "def", { offset: 3, size: 6 }), no("otherKind"));
});

test("B43: a part sent again, as its answer was lost, is taken whether the box had none, some or all of it, and the late first of the two ends nothing", async () => {
  const root = tempDir("av-files-");
  const files = programIn(root);
  const beside = join(root, UPLOAD);
  const first = { size: 9 };
  const again = (mark: string | null) => ({ again: { mark, since: 0 } });
  // The box had none of it, all of it, and a piece of it.
  const m = mark(await files.write(["new"], "abc", { ...first, ...again(null) }));
  assert.equal(mark(await files.write(["new"], "abc", { ...first, ...again(null) })), m);
  const second = { offset: 3, size: 9 };
  writeFileSync(beside, "abcd");
  assert.equal(mark(await files.write(["new"], "def", { ...second, ...again(m) })), m);
  assert.equal(mark(await files.write(["new"], "def", { ...second, ...again(m) })), m);
  assert.equal(mark(await files.write(["new"], "abc", { offset: 0, size: 9, ...again(null) })), m, "a late one");
  assert.equal(readFileSync(beside, "utf8"), "abcdef");
  assert.equal(mark(await files.write(["new"], "def", second)), m, "the first of the two");
  const last = { offset: 6, size: 9, ...again(m) };
  assert.deepEqual(await files.write(["new"], "ghi", last), DONE);
  assert.deepEqual(await files.write(["new"], "ghi", last), DONE, "it was in its place already");
  assert.deepEqual([readdirSync(root), readFileSync(join(root, "new"), "utf8")], [["new"], "abcdefghi"]);
  // Ended between its two names.
  linkSync(join(root, "new"), beside);
  assert.deepEqual(await files.write(["new"], "ghi", last), DONE);
  assert.deepEqual(readdirSync(root), ["new"]);
});

test("B43: a last part sent again takes no other file for its own, whatever that holds", async () => {
  const root = tempDir("av-files-");
  const files = programIn(root);
  const m = mark(await files.write(["new"], "abc", { size: 6 }));
  // The upload was given up or refused, and a file of the same end and length is there.
  unlinkSync(join(root, UPLOAD));
  writeFileSync(join(root, "new"), "xyzdef");
  const last = { offset: 3, size: 6, again: { mark: m, since: 0 } };
  assert.deepEqual(await files.write(["new"], "def", last), no("exists"));
  assert.deepEqual(await files.write(["new"], "def", { ...last, replace: true }), no("gone"));
  assert.deepEqual(await files.write(["new"], "abcdef", { again: { mark: null, since: 0 } }), no("exists"));
  assert.equal(readFileSync(join(root, "new"), "utf8"), "xyzdef");
  symlinkSync(join(root, "new"), join(root, "link"));
  assert.deepEqual(await files.write(["link"], "xyzdef", { again: { mark: null, since: 0 } }), no("exists"));
});

test("B43: an upload of one part and folders sent again say what is there already is done, also while the first call is still at it", async () => {
  const root = tempDir("av-files-");
  const files = programIn(root);
  const again = { again: { mark: null, since: 0 } };
  assert.deepEqual(await files.write(["one"], "text"), DONE);
  assert.deepEqual(await files.write(["one"], "text", again), DONE);
  assert.deepEqual(await files.write(["one"], "text"), no("exists"), "without it nothing takes a file's place");
  const text = "x".repeat(200_000);
  const both = await Promise.all(Array.from({ length: 6 }, () => files.write(["two"], text, again)));
  assert.deepEqual(both, Array(6).fill(DONE));
  assert.equal(readFileSync(join(root, "two"), "utf8"), text);
  const things = [
    { kind: "folder", path: ["shop"] },
    { kind: "file", path: ["shop", "a"], size: 3, replace: false },
    { kind: "file", path: ["shop", "b"], size: 3, replace: false },
  ];
  const put = (more: object) => files.ask({ does: "put", path: [], things, ...more }, Buffer.from("onetwo"));
  assert.deepEqual(await put({}), { ok: true, did: 3, stayed: [] });
  rmSync(join(root, "shop", "b"));
  assert.deepEqual(await put(again), { ok: true, did: 3, stayed: [] });
  assert.equal(readFileSync(join(root, "shop", "b"), "utf8"), "two");
  assert.deepEqual(readdirSync(root).sort(), ["one", "shop", "two"]);
});

test("B43: a part sent again never takes the place of a file that was worked on since the upload was first sent", async () => {
  const root = tempDir("av-files-");
  const files = programIn(root);
  const file = join(root, "a");
  // As the host asks: the program has 15 s from then on.
  const until = () => Date.now() + 15_000;
  const over = { replace: true, again: { mark: null, since: 5_000 } };
  writeFileSync(file, "old");
  assert.deepEqual(await files.write(["a"], "new", { replace: true }), DONE);
  writeFileSync(file, "worked on");
  assert.deepEqual(await files.write(["a"], "new", { ...over, until: until() }), no("changed"));
  const things = [{ kind: "file", path: ["a"], size: 3, replace: true }];
  const put = await files.ask(
    { does: "put", path: [], id: ID, things, again: over.again, until: until() },
    Buffer.from("new"),
  );
  assert.deepEqual(put, { ok: true, did: 1, stayed: [{ nth: 0, why: "changed" }] });
  assert.equal(readFileSync(file, "utf8"), "worked on");
  // The first call, long under way while the one after it placed the file.
  assert.deepEqual(await files.write(["a"], "new", { replace: true, until: until() - 5_000 }), no("changed"));
  assert.equal(readFileSync(file, "utf8"), "worked on");
  // The file from before the upload is replaced: its time is long before the one it was sent at.
  const early = { replace: true, again: { mark: null, since: -120_000 }, until: until() };
  assert.deepEqual(await files.write(["a"], "new", early), DONE);
  assert.equal(readFileSync(file, "utf8"), "new");
  // One of several parts is known by its mark, whatever it holds by now.
  const m = mark(await files.write(["b"], "abc", { size: 6 }));
  const last = { offset: 3, size: 6, replace: true };
  assert.deepEqual(await files.write(["b"], "def", last), DONE);
  writeFileSync(join(root, "b"), "worked on");
  assert.deepEqual(await files.write(["b"], "def", { ...last, again: { mark: m, since: 0 } }), DONE);
  assert.equal(readFileSync(join(root, "b"), "utf8"), "worked on");
  assert.deepEqual(readdirSync(root).sort(), ["a", "b"]);
});

test("B43: the call before may put the file in its place at any point of the one sent again, which then says it is done", async () => {
  const again = { mark: null, since: 0 };
  // What the call before does while the later one stands at `at`.
  const held = async (at: string, first: string, request: object, left = "") => {
    const root = tempDir("av-files-");
    if (left !== "") writeFileSync(join(root, UPLOAD), left);
    const source = filesProgram(15_000);
    const does = first.replaceAll("BESIDE", join(root, UPLOAD)).replaceAll("FILE", join(root, "a"));
    const held = source.replace(at, `(await import("node:fs")).${does}; ${at}`);
    assert.notEqual(held, source);
    const asked = { root, home: false, does: "write", path: ["a"], id: ID, replace: false, again, ...request };
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", held], {
      input: framed(asked, Buffer.from("text")),
      encoding: "utf8",
    });
    assert.deepEqual([JSON.parse(child.stdout), readdirSync(root)], [DONE, ["a"]], at);
  };
  const [opens, places] = ["const handle = await open(beside", "if (replace) await rename(beside, file)"];
  for (const at of [opens, places]) await held(at, 'writeFileSync("FILE", "text")', { offset: 0, size: 4 });
  // The last of several parts: the file it goes on with is in its place by then.
  const last = async (at: string) => {
    const root = tempDir("av-files-");
    const files = programIn(root);
    const m = mark(await files.write(["a"], "abcd", { size: 8 }));
    const does = `renameSync(${JSON.stringify(join(root, UPLOAD))}, ${JSON.stringify(join(root, "a"))})`;
    const held = filesProgram(15_000).replace(at, `(await import("node:fs")).${does}; ${at}`);
    const asked = { root, home: false, does: "write", path: ["a"], id: ID, replace: false, offset: 4, size: 8 };
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", held], {
      input: framed({ ...asked, again: { mark: m, since: 0 } }, Buffer.from("text")),
      encoding: "utf8",
    });
    assert.deepEqual([JSON.parse(child.stdout), readdirSync(root)], [DONE, ["a"]], at);
  };
  for (const at of ["const there = await lstat(file)", opens]) await last(at);
});

test("B43: a batch sent again goes on with the hidden files the call before left, and leaves none", async () => {
  const root = tempDir("av-files-");
  const files = programIn(root);
  const things = ["a", "b"].map((name) => ({ kind: "file", path: [name], size: 3, replace: false }));
  // Ended while it wrote the second.
  const name = createHash("sha256").update(`${ID}-1`).digest("hex").slice(0, 16);
  writeFileSync(join(root, `.agentbox-upload-${name}`), "tw");
  const put = { does: "put", path: [], id: ID, things, again: { mark: null, since: 0 } };
  assert.deepEqual(await files.ask(put, Buffer.from("onetwo")), { ok: true, did: 2, stayed: [] });
  assert.deepEqual(readdirSync(root).sort(), ["a", "b"]);
  assert.equal(readFileSync(join(root, "b"), "utf8"), "two");
});

test("B43: what a cut-off upload left goes at the next one in its folder, a day later at the earliest", async () => {
  const root = tempDir("av-files-");
  const old = join(root, `.agentbox-upload-${"a".repeat(16)}`);
  const young = join(root, `.agentbox-upload-${"b".repeat(16)}`);
  const other = join(root, ".agentbox-upload-notes");
  for (const file of [old, young, other]) writeFileSync(file, "x");
  const day = Date.now() / 1000 - 86_400 - 60;
  for (const file of [old, other]) utimesSync(file, day, day);
  assert.deepEqual(await programIn(root).write(["new"], "x"), DONE);
  assert.deepEqual([existsSync(old), existsSync(young), existsSync(other)], [false, true, true]);
});

test("B43: folders and small files go up in one request, each on its own: a folder that is there is filled, a file is replaced only when asked to, and no link is gone through", async () => {
  const root = tempDir("av-files-");
  const outside = tempDir("av-files-");
  const files = programIn(root);
  mkdirSync(join(root, "open", "shop"), { recursive: true });
  writeFileSync(join(root, "open", "shop", "old"), "old");
  writeFileSync(join(root, "open", "shop", "run"), "old", { mode: 0o755 });
  writeFileSync(join(root, "open", "plain"), "file");
  symlinkSync(outside, join(root, "open", "away"));
  symlinkSync(join(outside, "x"), join(root, "open", "shop", "dangling"));
  const things = {
    ...{
      "shop/": "",
      "shop/src/": "",
      "shop/src/a": "one",
      "shop/src/empty": "",
      "shop/old": "new",
      "shop/run": "new",
    },
    ...{ "plain/": "", "plain/b": "x", "away/": "", "away/c": "x", "shop/dangling": "x", "none/d": "x", e: "last" },
  };
  const answer = await files.put(["open"], things, "shop/run", "shop/dangling");
  const why = (name: string, why: string) => ({ nth: Object.keys(things).indexOf(name), why });
  assert.deepEqual(answer, {
    ...{ ok: true, did: 13 },
    stayed: [
      ...[
        why("shop/old", "exists"),
        why("plain/", "otherKind"),
        why("plain/b", "otherKind"),
        why("away/", "otherKind"),
      ],
      ...[why("away/c", "otherKind"), why("shop/dangling", "otherKind"), why("none/d", "gone")],
    ],
  });
  const text = (...path: string[]) => readFileSync(join(root, "open", ...path), "utf8");
  assert.deepEqual(
    [text("shop", "src", "a"), text("shop", "src", "empty"), text("shop", "old"), text("shop", "run"), text("e")],
    ["one", "", "old", "new", "last"],
  );
  assert.equal(lstatSync(join(root, "open", "shop", "run")).mode & 0o777, 0o755);
  assert.deepEqual(readdirSync(outside), []);
  // Nothing of any of them is left beside its place.
  const left = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.includes(".agentbox-"));
  assert.deepEqual(left, []);
  assert.deepEqual(await files.put(["away"], { a: "x" }), no("gone"));
  assert.deepEqual(await files.put(["open", "away"], { a: "x" }), no("otherKind"));
});

test("B43: what is there of the paths asked for is told with its kind, and nothing behind a link", async () => {
  const root = tempDir("av-files-");
  const outside = tempDir("av-files-");
  writeFileSync(join(outside, "x"), "");
  mkdirSync(join(root, "shop"));
  writeFileSync(join(root, "shop", "a"), "");
  symlinkSync(outside, join(root, "away"));
  const answer = await programIn(root).there([], "shop", "shop/a", "shop/none", "none/a", "away", "away/x");
  assert.deepEqual(answer, {
    ...{ ok: true, did: 6 },
    stayed: [
      { nth: 2, why: "gone" },
      { nth: 3, why: "gone" },
      { nth: 5, why: "otherKind" },
    ],
    found: [
      { nth: 0, kind: "folder" },
      { nth: 1, kind: "file" },
      { nth: 4, kind: "link" },
    ],
  });
});

test("B43: a new name never takes the place of what is there, for a file as for a folder", async () => {
  const root = tempDir("av-files-");
  writeFileSync(join(root, "a"), "a");
  writeFileSync(join(root, "b"), "b");
  mkdirSync(join(root, "one"));
  mkdirSync(join(root, "two"));
  writeFileSync(join(root, "one", "in"), "x");
  const files = programIn(root);
  assert.deepEqual(await files.rename(["a"], "b"), no("exists"));
  assert.deepEqual(await files.rename(["a"], "two"), no("exists"));
  assert.deepEqual(await files.rename(["one"], "two"), no("exists"));
  assert.deepEqual(await files.rename(["one"], "b"), no("exists"));
  assert.deepEqual(await files.makeFolder("two"), no("exists"));
  assert.deepEqual(readdirSync(root).sort(), ["a", "b", "one", "two"]);
  assert.equal(readFileSync(join(root, "b"), "utf8"), "b");
  assert.deepEqual(await files.rename(["a"], "c"), DONE);
  assert.deepEqual(await files.rename(["one"], "three"), DONE);
  assert.deepEqual(await files.makeFolder("three", "new"), DONE);
  assert.deepEqual(await files.names("three"), ["new", "in"]);
  assert.deepEqual(await files.rename(["gone"], "d"), no("gone"));
  assert.deepEqual(readdirSync(root).sort(), ["b", "c", "three", "two"]);
});

test("B43: several entries are deleted or moved in one request, each on its own: what can't be stays and is named, and nothing takes another's place", async () => {
  const root = tempDir("av-files-");
  const outer = tempDir("av-files-outer-");
  mkdirSync(join(outer, "in"));
  for (const dir of ["to", "to/taken", "full", "full/deep"]) mkdirSync(join(root, dir));
  for (const file of ["a", "taken", "full/deep/x", "c"]) writeFileSync(join(root, file), file);
  symlinkSync(outer, join(root, "way"));
  const files = programIn(root);
  const into = (...path: string[]) => ({ into: path });
  const moved = await files.entries("move", [], { a: "file", taken: "file", gone: "file", full: "folder" }, into("to"));
  assert.deepEqual(moved, {
    ...{ ok: true, did: 4 },
    stayed: [
      { name: "taken", why: "exists" },
      { name: "gone", why: "gone" },
    ],
  });
  assert.deepEqual(readdirSync(join(root, "to")).sort(), ["a", "full", "taken"]);
  assert.equal(readFileSync(join(root, "to", "full", "deep", "x"), "utf8"), "full/deep/x");
  assert.deepEqual(readdirSync(root).sort(), ["c", "taken", "to", "way"]);
  // Not into itself nor what is in it, and never through a link; the link itself goes as any entry.
  const itself = { ok: true, did: 1, stayed: [{ name: "to", why: "intoItself" }] };
  assert.deepEqual(await files.entries("move", [], { to: "folder" }, into("to")), itself);
  assert.deepEqual(await files.entries("move", [], { to: "folder" }, into("to", "full", "deep")), itself);
  assert.deepEqual(await files.entries("move", [], { c: "file" }, into("way", "in")), no("otherKind"));
  assert.deepEqual(await files.entries("move", ["way"], { in: "folder" }, into()), no("otherKind"));
  assert.deepEqual(await files.entries("move", [], { way: "link" }, into("to")), { ok: true, did: 1, stayed: [] });
  assert.ok(lstatSync(join(root, "to", "way")).isSymbolicLink());

  const removed = await files.entries("remove", ["to"], { a: "file", way: "folder", gone: "file", full: "folder" });
  assert.deepEqual(removed, { ok: true, did: 4, stayed: [{ name: "way", why: "changed" }] });
  assert.deepEqual([readdirSync(join(root, "to")).sort(), readdirSync(outer)], [["taken", "way"], ["in"]]);
});

test("B43: an entry that can't leave its folder is not left in both, and a folder that can't go whole is told apart from one that stayed", async () => {
  const root = tempDir("av-files-");
  for (const dir of ["ro", "to", "half", "half/ro"]) mkdirSync(join(root, dir));
  for (const file of ["ro/a", "half/x", "half/ro/y"]) writeFileSync(join(root, file), "");
  const closed = ["ro", "half/ro"].map((dir) => join(root, dir));
  for (const dir of closed) chmodSync(dir, 0o555);
  try {
    const files = programIn(root);
    const denied = { ok: true, did: 1, stayed: [{ name: "a", why: "denied" }] };
    assert.deepEqual(await files.entries("move", ["ro"], { a: "file" }, { into: ["to"] }), denied);
    assert.deepEqual([readdirSync(join(root, "ro")), readdirSync(join(root, "to"))], [["a"], []]);
    assert.deepEqual(await files.remove(["half"], "folder"), no("partly"));
    assert.deepEqual(readdirSync(join(root, "half")), ["ro"]);
    // One in a folder nothing may leave stays with all in it, and for that folder's rights, not for what it holds.
    chmodSync(join(root, "ro"), 0o755);
    mkdirSync(join(root, "ro/full"));
    writeFileSync(join(root, "ro/full/z"), "");
    chmodSync(join(root, "ro"), 0o555);
    assert.deepEqual(await files.remove(["ro", "full"], "folder"), no("denied"));
    assert.deepEqual(readdirSync(join(root, "ro/full")), ["z"]);
  } finally {
    for (const dir of closed) chmodSync(dir, 0o755);
  }
});

test("B43: a deletion whose time is over goes on with no more than the few calls under way, which the program's end waits for", async () => {
  const root = tempDir("av-files-");
  const big = join(root, "big");
  mkdirSync(big);
  // Far more than go in one round of Node's event loop, so the time is over in the middle.
  const files = 2_000;
  for (let i = 0; i < files; i++) writeFileSync(join(big, `${i}`), "");
  const left = () => readdirSync(big).length;
  let timeUp = () => {};
  let atEnd: number | null = null;
  let after = 0;
  const answered = new Promise<string>((end) =>
    filesInBox({
      limitMs: 15_000,
      input: [framed({ root, home: false, does: "remove", path: [], entries: [{ name: "big", kind: "folder" }] })],
      end: (line) => {
        // The program is gone then; here it goes on and ends with a second line.
        if (atEnd !== null) return;
        atEnd = left();
        // As at the program's end, none of its code runs any more: what it began still happens, until nothing changes.
        for (let was = atEnd, looks = 0; looks < 500; looks++) {
          const now = left();
          if (now !== was) looks = 0;
          was = now;
        }
        after = left();
        end(line);
      },
      after: (then) => (timeUp = then),
      now: Date.now,
      start: () => assert.fail("nothing is started"),
      umask: 0o022,
    }),
  );
  const begun = () => (left() === files ? void setImmediate(begun) : timeUp());
  begun();
  assert.deepEqual(JSON.parse(await answered), no("late"));
  assert.ok(atEnd !== null && atEnd > 8, `its time was over in the middle, with ${atEnd} left`);
  assert.ok(atEnd - after <= 8, `${atEnd - after} more went after the answer`);
  await until(() => !existsSync(big), "the program, which goes on here, is done with it");
});

test("B43: a deletion never goes through a link that takes the place of a folder it is in", async () => {
  const root = tempDir("av-files-");
  const [big, shared] = [join(root, "p", "big"), join(root, "shared")];
  for (const dir of [big, shared]) {
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 2_000; i++) writeFileSync(join(dir, `${i}`), "");
  }
  const answered = programIn(root).remove(["p"], "folder");
  await until(() => readdirSync(big).length < 2_000, "the deletion is in the folder", { everyMs: 1 });
  renameSync(big, join(root, "away"));
  symlinkSync(shared, big);
  await answered;
  assert.equal(readdirSync(shared).length, 2_000);
});

test("B43: a deletion never goes through a link that takes the place of the folder its entries lie in", async () => {
  const root = tempDir("av-files-");
  const [place, shared] = [join(root, "p"), join(root, "shared")];
  const big = join(place, "a");
  for (const dir of [big, join(place, "b"), join(shared, "b")]) {
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 2_000; i++) writeFileSync(join(dir, `${i}`), "");
  }
  const answered = programIn(root).entries("remove", ["p"], { a: "folder", b: "folder" });
  await until(() => readdirSync(big).length < 2_000, "the deletion is at the first", { everyMs: 1 });
  renameSync(place, join(root, "away"));
  symlinkSync(shared, place);
  assert.deepEqual(await answered, { ok: true, did: 2, stayed: [] });
  assert.equal(readdirSync(join(shared, "b")).length, 2_000);
  assert.deepEqual(readdirSync(join(root, "away")), []);
});

test("B43: a folder that is moved elsewhere while it is deleted is not said to be gone", async () => {
  const root = tempDir("av-files-");
  const big = join(root, "p", "big");
  mkdirSync(big, { recursive: true });
  for (let i = 0; i < 2_000; i++) writeFileSync(join(big, `${i}`), "");
  const answered = programIn(root).entries("remove", [], { p: "folder" });
  await until(() => readdirSync(big).length < 2_000, "the deletion is in the folder", { everyMs: 1 });
  renameSync(big, join(root, "away"));
  assert.deepEqual(await answered, { ok: true, did: 1, stayed: [{ name: "p", why: "partly" }] });
  assert.ok(existsSync(join(root, "away")));
});

test("B43: a request that reaches the box when its time is over does nothing, and one that is late has only what is left", async () => {
  const root = tempDir("av-files-");
  writeFileSync(join(root, "a"), "");
  const ask = async (left: number) => {
    const times: number[] = [];
    const line = await new Promise<string>((end) =>
      filesInBox({
        limitMs: 15_000,
        input: [framed({ root, home: false, does: "list", path: [], shown: 10, until: 60_000 + left })],
        end,
        after: (_then, ms) => times.push(ms),
        now: () => 60_000,
        start: () => assert.fail("nothing is started"),
        umask: 0o022,
      }),
    );
    return [times, JSON.parse(line).ok];
  };
  assert.deepEqual(await ask(20_000), [[15_000, 15_000], true]);
  assert.deepEqual(await ask(4_000), [[15_000, 4_000], true]);
  assert.deepEqual(await ask(0), [[15_000], false]);
  // Podman was long to start the program: the entry the app was told nothing of is still there.
  const raw = framed({ root, home: false, does: "remove", path: [], entries: [{ name: "a", kind: "file" }], until: 1 });
  assert.deepEqual(JSON.parse(await program(raw)), no("late"));
  assert.deepEqual(readdirSync(root), ["a"]);
  // Too little of it is left for an archive, which would have to be taken away again.
  const files = programIn(root);
  const packed = await files.entries("pack", [], { a: "file" }, { as: "a.tar.gz", until: Date.now() + 3_000 });
  assert.deepEqual(packed, no("late"));
  assert.deepEqual(readdirSync(root), ["a"]);
});

test("B43: a request for many entries that takes too long at one of them says how far it came, so the next begins with that one", async () => {
  const root = tempDir("av-files-");
  const entries = ["a", "b", "c"].map((name) => ({ name, kind: "file" }));
  for (const late of [2, 1]) {
    for (const { name } of entries) writeFileSync(join(root, name), "");
    let timeUp = () => {};
    let looks = 0;
    const line = await new Promise<string>((end) =>
      filesInBox({
        limitMs: 15_000,
        input: [framed({ root, home: false, does: "remove", path: [], entries })],
        end,
        after: (then) => (timeUp = then),
        // The first look is for the request's own time. Then the time is up before a second entry is begun, or right at the start.
        now: () => (looks++ === late && timeUp(), 0),
        start: () => assert.fail("nothing is started"),
        umask: 0o022,
      }),
    );
    assert.deepEqual(JSON.parse(line), late === 1 ? no("late") : { ok: true, did: 1, stayed: [] });
  }
});

test("B43: a request for many entries begins with none of them once its time is over, and says how far it came", async () => {
  const root = tempDir("av-files-");
  const entries = ["a", "b", "c", "d"].map((name) => ({ name, kind: "file" }));
  for (const { name } of entries) writeFileSync(join(root, name), "");
  // Each look at the clock is 3 s after the last one.
  let clock = 0;
  const line = await new Promise<string>((end) =>
    filesInBox({
      limitMs: 15_000,
      input: [framed({ root, home: false, does: "remove", path: [], entries })],
      end,
      after: () => undefined,
      now: () => (clock += 3_000),
      start: () => assert.fail("nothing is started"),
      umask: 0o022,
    }),
  );
  assert.deepEqual(JSON.parse(line), { ok: true, did: 2, stayed: [] });
  assert.deepEqual(readdirSync(root), ["c", "d"]);
});

test("B43: a request for many entries that has only a little time left begins with none it may not end", async () => {
  const root = tempDir("av-files-");
  const names = Array.from({ length: 20 }, (_, i) => `f${10 + i}`);
  const things = names.map((name) => ({ kind: "file", path: [name], size: 1, replace: false }));
  // Podman was long to start the program: 3 s are left, and each look at the clock is 0.4 s after the last one.
  let clock = 0;
  const line = await new Promise<string>((end) =>
    filesInBox({
      limitMs: 15_000,
      input: [framed({ root, home: false, does: "put", path: [], things, until: 3_400 }, Buffer.alloc(20))],
      end,
      after: () => undefined,
      now: () => (clock += 400),
      start: () => assert.fail("nothing is started"),
      umask: 0o022,
    }),
  );
  const { did } = JSON.parse(line) as { did: number };
  assert.ok(did >= 1 && clock <= 2_800, `${did} done, ended at ${clock} ms`);
  assert.deepEqual(readdirSync(root), names.slice(0, did));
});

test("B43: marked entries go into one archive, links as links, which shows only once it is whole and never over what is there", async () => {
  const root = tempDir("av-files-");
  const outer = tempDir("av-files-outer-");
  writeFileSync(join(outer, "secret"), "the outer secret");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "x"), "x");
  // Names tar would take for options, for more than one, or for a pattern.
  const odd = ["--checkpoint-action=exec=touch planted", "two\nlines", "*", "-C"];
  for (const name of odd) writeFileSync(join(root, name), name);
  symlinkSync(join(outer, "secret"), join(root, "link"));
  writeFileSync(join(root, "not marked"), "");
  const files = programIn(root);
  const marked = { src: "folder", link: "link", ...Object.fromEntries(odd.map((name) => [name, "file"])) };
  assert.deepEqual(await files.entries("pack", [], marked, { as: "all.tar.gz" }), DONE);
  const before = ["all.tar.gz", "link", "not marked", "src", ...odd].sort();
  assert.deepEqual(readdirSync(root).sort(), before);
  const out = tempDir("av-files-out-");
  execFileSync("/usr/bin/tar", ["-xzf", join(root, "all.tar.gz"), "-C", out]);
  assert.deepEqual(readdirSync(out).sort(), ["link", "src", ...odd].sort());
  assert.ok(lstatSync(join(out, "link")).isSymbolicLink());
  assert.equal(readFileSync(join(out, "src", "x"), "utf8"), "x");
  // The name is taken, or an entry is gone: no archive, and nothing of it left.
  const whole = readFileSync(join(root, "all.tar.gz"));
  assert.deepEqual(await files.entries("pack", [], { src: "folder" }, { as: "all.tar.gz" }), no("exists"));
  assert.ok(readFileSync(join(root, "all.tar.gz")).equals(whole));
  assert.deepEqual(await files.entries("pack", [], { src: "folder", gone: "file" }, { as: "b.tar.gz" }), no("gone"));
  // A box without `tar`: nothing is packed, and the entries are not said to be gone.
  const entries = [{ name: "src", kind: "folder" }];
  const line = await new Promise<string>((end) =>
    filesInBox({
      limitMs: 15_000,
      input: [framed({ root, home: false, does: "pack", path: [], entries, as: "b.tar.gz" })],
      end,
      after: () => undefined,
      now: Date.now,
      start: (_command, args, options) => spawn(join(root, "no-tar"), args, options),
      umask: 0o022,
    }),
  );
  assert.deepEqual(JSON.parse(line), no("failed"));
  assert.deepEqual(readdirSync(root).sort(), before);
});

/** A socket at `path`, as a program in the box makes one. */
async function socketAt(t: TestContext, path: string): Promise<void> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(path, resolve));
  t.after(() => server.close());
}

/** Packs `names` of `root` with the real `tar`, which gets the words `more` too, or with the program `tar`. */
async function packedWith(root: string, names: string[], more: string[], tar = "/usr/bin/tar"): Promise<Answer> {
  const entries = names.map((name) => ({ name, kind: "folder" }));
  const line = await new Promise<string>((end) =>
    filesInBox({
      limitMs: 15_000,
      input: [framed({ root, home: false, does: "pack", path: [], entries, as: "a.tar.gz", tell: 9, tellChars: 99 })],
      end,
      after: () => undefined,
      now: Date.now,
      start: (_command, args, options) => spawn(tar, [...args, ...more], options),
      umask: 0o022,
    }),
  );
  return JSON.parse(line) as Answer;
}
const inArchive = (path: string) =>
  execFileSync("/usr/bin/tar", ["-tzf", path], { encoding: "utf8" }).split("\n").slice(0, -1).sort();

test("B43: a socket, which tar leaves out, is named as not in the archive, by its path and only so many, the rest counted; a pipe is in it", async (t) => {
  const root = tempDir("av-files-");
  mkdirSync(join(root, "src", "run"), { recursive: true });
  writeFileSync(join(root, "src", "x"), "x");
  execFileSync("/usr/bin/mkfifo", [join(root, "src", "pipe")]);
  const files = programIn(root);
  const pack = (names: Record<string, string>, as: string, tell = 5, tellChars = 300) =>
    files.entries("pack", [], names, { as, tell, tellChars });
  assert.deepEqual(await pack({ src: "folder" }, "whole.tar.gz"), DONE);
  // A name in which tar's own words stand is still one name, and read as it is.
  const odd = "src/run/ö: socket ignored\n\\ x";
  await socketAt(t, join(root, odd));
  const left = (names: string[], more = 0) => ({ ok: true, notWhole: [{ why: "socket", names, more }] });
  assert.deepEqual(await pack({ src: "folder" }, "one.tar.gz"), left([odd]));
  assert.deepEqual(inArchive(join(root, "one.tar.gz")), ["src/", "src/pipe", "src/run/", "src/x"]);
  assert.deepEqual(await pack({ src: "folder" }, "cut.tar.gz", 5, 3), left(["…\\ x"]));
  await socketAt(t, join(root, "top.sock"));
  await socketAt(t, join(root, "src", "b.sock"));
  const many = await pack({ "top.sock": "other", src: "folder" }, "many.tar.gz", 1);
  assert.deepEqual(many, left(["top.sock"], 2));
  // Nothing but sockets: an archive of nothing is none.
  assert.deepEqual(await pack({ "top.sock": "other" }, "none.tar.gz"), no("otherKind"));
  assert.ok(!existsSync(join(root, "none.tar.gz")));
  assert.deepEqual(
    readdirSync(root).filter((name) => name.startsWith(".")),
    [],
  );
});

test("B43: what goes or changes while tar packs it is named as not in the archive or perhaps not whole in it", async () => {
  // Real changes at a set moment: once its first record is written, tar itself runs the command and waits for it.
  const whilePacked = async (names: string[], command: string) => {
    const root = tempDir("av-files-");
    mkdirSync(join(root, "src"));
    for (const name of ["src/a", "src/b", "big"]) writeFileSync(join(root, name), Buffer.alloc(100_000, "x"));
    const more = ["--checkpoint=1", `--checkpoint-action=exec=[ "$TAR_CHECKPOINT" != 1 ] || { ${command}; }`];
    const { notWhole, ...answer } = await packedWith(root, names, more);
    assert.deepEqual(answer, DONE);
    return { notWhole, holds: inArchive(join(root, "a.tar.gz")) };
  };
  const changed = (name: string) => ({ why: "changed", names: [name], more: 0 });
  assert.deepEqual((await whilePacked(["big"], "echo more >> big")).notWhole, [changed("big")]);
  // tar fills up with zeros what a shorter file lacks.
  assert.deepEqual((await whilePacked(["big"], "truncate -s 20000 big")).notWhole, [changed("big")]);
  assert.deepEqual((await whilePacked(["src"], "echo new > src/new")).notWhole, [changed("src")]);
  // Of the two files the one tar did not have open yet is not in it.
  const { notWhole, holds } = await whilePacked(["src"], "rm src/a src/b");
  const gone = ["src/a", "src/b"].filter((name) => !holds.includes(name));
  assert.equal(gone.length, 1);
  assert.deepEqual(notWhole, [{ why: "gone", names: gone, more: 0 }, changed("src")]);
});

test("B43: an archive tar could not read all of, or of which it says what the program doesn't know, is refused, and nothing of it is left", async () => {
  const root = tempDir("av-files-");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "mine"), "");
  chmodSync(join(root, "src", "mine"), 0);
  // Root reads every file, so there the box's user is played by a `tar` that says it.
  const says = (words: string, code: number) => {
    const tar = join(tempDir("av-files-tar-"), "tar");
    writeFileSync(tar, `#!/bin/sh\ncat > /dev/null\necho '${words}' >&2\nexit ${code}\n`, { mode: 0o755 });
    return packedWith(root, ["src"], [], tar);
  };
  const real = await packedWith(root, ["src"], []);
  if (process.getuid!() !== 0) assert.deepEqual(real, no("denied"));
  rmSync(join(root, "a.tar.gz"), { force: true });
  assert.deepEqual(await says("/usr/bin/tar: src/mine: Cannot open: Permission denied", 2), no("denied"));
  assert.deepEqual(await says("/usr/bin/tar: src/mine: left at home", 0), no("failed"));
  assert.deepEqual(await says("something differs", 1), no("failed"));
  assert.deepEqual(readdirSync(root), ["src"]);
  // What another program says beside a whole archive is no word of tar's.
  assert.deepEqual(await says("ld.so: a word of the image", 0), DONE);
  // Neither is one without an entry that was marked itself and went before tar came to it.
  const marked = tempDir("av-files-");
  for (const name of ["a", "b"]) writeFileSync(join(marked, name), Buffer.alloc(100_000, "x"));
  const goes = `--checkpoint-action=exec=[ "$TAR_CHECKPOINT" != 1 ] || rm b`;
  assert.deepEqual(await packedWith(marked, ["a", "b"], ["--checkpoint=1", goes]), no("gone"));
  assert.deepEqual(readdirSync(marked), ["a"]);
});

test("B43: an archive that takes too long is given up in time, without a rest", async () => {
  const root = tempDir("av-files-");
  // A pipe nobody writes to would not hold tar up; a file without end does.
  truncateSync(writeEmpty(join(root, "huge")), 2 ** 40);
  const answer = JSON.parse(
    await program(
      framed({ root, home: false, does: "pack", path: [], entries: [{ name: "huge", kind: "file" }], as: "a.tar.gz" }),
      3_500,
    ),
  );
  assert.deepEqual(answer, no("tooMuch"));
  assert.deepEqual(readdirSync(root), ["huge"]);
});

test("B43: Claude's and Codex's own files in the home are not listed, read, changed, made or taken; elsewhere such names are files as any", async () => {
  const root = tempDir("av-files-");
  mkdirSync(join(root, ".claude"));
  mkdirSync(join(root, ".codex"));
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, ".claude.json"), "{}");
  writeFileSync(join(root, ".claude", ".credentials.json"), "login");
  writeFileSync(join(root, ".bashrc"), "");
  const home = programIn(root, true);
  const listed = await home.list();
  assert.deepEqual([listed.entries.map((e: { name: string }) => e.name), listed.kept], [["sub", ".bashrc"], 3]);
  for (const answer of [
    await home.list(".claude"),
    await home.read([".claude.json"]),
    await home.read([".claude", ".credentials.json"]),
    await home.write([".claude", "settings.json"], "{}"),
    await home.write([".claude.json"], "{}", { replace: true }),
    await home.rename([".codex"], "codex"),
    await home.rename([".bashrc"], ".claude-new"),
    await home.remove([".claude"], "folder"),
    await home.makeFolder(".codex-new"),
    await home.entries("remove", [], { ".bashrc": "file", ".claude.json": "file" }),
    await home.entries("move", [], { ".codex": "folder" }, { into: ["sub"] }),
    await home.entries("move", ["sub"], { ".claude-x": "folder" }, { into: [] }),
    await home.entries("move", [], { ".bashrc": "file" }, { into: [".claude"] }),
    await home.entries("pack", [], { ".claude": "folder" }, { as: "mine.tar.gz" }),
    await home.entries("pack", [], { ".bashrc": "file" }, { as: ".claude.tar.gz" }),
  ])
    assert.deepEqual(answer, no("kept"));
  // Of an upload only those are held back, and what is there of them is not told.
  const kept = [
    { nth: 0, why: "kept" },
    { nth: 1, why: "kept" },
  ];
  assert.deepEqual(await home.put([], { ".claude/": "", ".claude/settings.json": "{}", "sub/.codex/": "" }), {
    ...{ ok: true, did: 3, stayed: kept },
  });
  assert.deepEqual(await home.there([], ".claude", ".claude/.credentials.json", "sub/.codex"), {
    ...{ ok: true, did: 3, stayed: kept, found: [{ nth: 2, kind: "folder" }] },
  });
  assert.deepEqual(await home.put([".claude"], { a: "x" }), no("kept"));
  assert.deepEqual(await home.makeFolder("sub", ".claude"), DONE);
  assert.deepEqual(await programIn(root).names(), [".claude", ".codex", "sub", ".bashrc", ".claude.json"]);
});

test("B43: the program answers once the whole request is there, without its input's end, and ends by itself in time", async () => {
  const root = tempDir("av-files-");
  writeFileSync(join(root, "a"), "a");
  const raw = framed({ root, home: false, path: [], does: "list", shown: 10 });
  assert.equal(JSON.parse(await program(raw, 15_000, true)).entries.length, 1);
  assert.deepEqual(JSON.parse(await program(raw.subarray(0, 20), 300, true)), no("late"));
  assert.deepEqual(JSON.parse(await program(raw.subarray(0, 20))), no("failed"));
});

/** The stand-in that runs an `exec`'s command on this machine (test/fixtures/podman-exec.mjs), on a PATH of its own. */
function boxHere(
  record: BoxRecord | null,
  state: string | null = "running",
  limitMb: () => Promise<FileLimitMb | null> = () => assert.fail("a small file asks for no settings"),
) {
  const programs = tempDir("av-podman-exec-");
  copyFileSync(join(import.meta.dirname, "fixtures", "podman-exec.mjs"), join(programs, "podman"));
  chmodSync(join(programs, "podman"), 0o755);
  const run = tempDir("av-run-");
  const containers = state === null ? [] : [{ Names: [containerName("web-shop")], State: state }];
  writeFileSync(join(run, "podman-ps"), JSON.stringify(containers));
  const daemonEnv = { PATH: `${programs}:${nodeFolder()}`, XDG_RUNTIME_DIR: run };
  const logs: string[] = [];
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  const files = new BoxFiles({
    command,
    record: async () => record,
    used: () => undefined,
    limitMb,
    log: (line) => logs.push(line),
  });
  const argvs = () => notes<{ argv: string[] }>(join(run, "podman-runs")).map(({ argv }) => argv);
  return { files, logs, argvs, command };
}
const recordOf = (project: string | null, worktrees: string | null = null): BoxRecord => ({
  port: 47100,
  project,
  worktrees,
});

test("B43: every request runs the same command in the box, as its user and from its top folder; a name is in no argument and no log line", async () => {
  const project = tempDir("av-files-");
  const { files, logs, argvs } = boxHere(recordOf(project));
  const at = { box: "web-shop", place: "project" as const };
  const NAME = "$(touch planted) -rf ;secret";
  const data = (text: string) => Buffer.from(text).toString("base64");
  const upload = { ...at, id: ID, offset: 0, size: 3, replace: false, data: data("abc") };
  assert.deepEqual(await files.change({ ...at, does: "makeFolder", path: [NAME] }), DONE);
  assert.deepEqual(await files.write({ ...upload, path: [NAME, "a"] }), DONE);
  assert.deepEqual(await files.write({ ...upload, path: [NAME, "a"] }), no("exists"));
  const read = await files.read({ ...at, path: [NAME, "a"], offset: 0, stamp: null });
  assert.equal(read.ok && Buffer.from(read.data, "base64").toString(), "abc");
  assert.deepEqual(await files.change({ ...at, does: "rename", path: [NAME, "a"], to: "b" }), DONE);
  const listed = await files.list({ ...at, path: [NAME] });
  assert.deepEqual(listed.ok && listed.entries.map((e) => e.name), ["b"]);
  const entries = [{ name: NAME, kind: "folder" as const }];
  assert.deepEqual(await files.change({ ...at, does: "pack", path: [], entries, as: "p.tar.gz" }), DONE);
  const gone = [...entries, { name: "p.tar.gz", kind: "folder" as const }];
  assert.deepEqual(await files.entries({ ...at, does: "remove", path: [], entries: gone }), {
    ...{ ok: true, did: 2, stayed: [{ name: "p.tar.gz", why: "changed" }] },
  });
  assert.deepEqual(readdirSync(project), ["p.tar.gz"]);
  const thing = { kind: "file" as const, path: [NAME], size: 3, replace: false };
  const put = { ...at, path: [], things: [thing, thing], data: data("abcdef") };
  assert.deepEqual(await files.put(put), { ok: true, did: 2, stayed: [{ nth: 1, why: "exists" }] });
  assert.deepEqual(await files.there({ ...at, path: [], paths: [[NAME]] }), {
    ...{ ok: true, did: 1, stayed: [], found: [{ nth: 0, kind: "file" }] },
  });
  const fixed = [
    ...["exec", "--interactive", "--user=1000:1000", "--workdir=/", "paseo-agentbox-web-shop"],
    ...["node", "--input-type=module", "-e", filesProgram(15_000)],
  ];
  assert.ok(filesProgram(15_000).startsWith(`${BOX_FILES_SOURCE}\nimport { spawn }`));
  assert.deepEqual([...podmanFilesArgv("web-shop", 15_000)], fixed);
  assert.deepEqual(argvs(), Array(10).fill(fixed));
  assert.deepEqual(logs, [
    "box files: web-shop: made a folder in the project folder",
    "box files: web-shop: uploaded a file in the project folder",
    "box files: web-shop: uploaded a file in the project folder: refused (exists)",
    "box files: web-shop: renamed an entry in the project folder",
    "box files: web-shop: packed an archive in the project folder",
    "box files: web-shop: deleted 1 of 2 entries in the project folder",
    "box files: web-shop: uploaded 1 of 2 entries in the project folder",
  ]);
});

test("B43: a place is only one the box's record has, its home without a record too, and a box that is not there or does not run is told", async () => {
  const project = tempDir("av-files-");
  const places = (files: BoxFiles) => files.places({ box: "web-shop" });
  const all = boxHere(recordOf(project, "/worktrees/web-shop"));
  assert.deepEqual(await places(all.files), {
    ok: true,
    places: [
      { place: "project", folder: project },
      { place: "worktrees", folder: "/worktrees/web-shop" },
      { place: "home", folder: BOX_HOME },
    ],
  });
  const bare = boxHere(null);
  assert.deepEqual(await places(bare.files), { ok: true, places: [{ place: "home", folder: BOX_HOME }] });
  const asked = { box: "web-shop", place: "project", path: [] };
  assert.deepEqual(await bare.files.list(asked), no("noBox"));
  assert.deepEqual(await places(boxHere(recordOf(project), "exited").files), no("notRunning"));
  assert.deepEqual(await places(boxHere(recordOf(project), null).files), no("noBox"));
  // Without Podman's answer no home is offered, as nobody knows whether there is a box.
  assert.deepEqual(await places(answering([exit(125)], null).files), no("failed"));
});

/** The server's part over a Podman that answers `results` in turn, with what it was asked. */
function answering(results: RunResult[], record: BoxRecord | null = recordOf("/projects/web-shop")) {
  const runs: { argv: PodmanArgv; input: Buffer | undefined; timeoutMs: number }[] = [];
  const logs: string[] = [];
  const podman = async (argv: PodmanArgv, { timeoutMs }: { timeoutMs: number }, input?: Buffer) => {
    runs.push({ argv, input, timeoutMs });
    const result = results.shift();
    assert.ok(result, "no more runs than answers");
    return result;
  };
  const command = { podman } as unknown as BoxCommand;
  return {
    runs,
    logs,
    files: new BoxFiles({
      ...{ command, record: async () => record, used: () => undefined, limitMb: async () => null },
      log: (line) => logs.push(line),
    }),
  };
}
const exit = (code: number, stdout = ""): RunResult => ({ ok: true, code, stdout, stderr: "" });
const state = (...states: string[]) =>
  exit(0, JSON.stringify(states.map((State) => ({ Names: [containerName("web-shop")], State }))));
const LISTING = { box: "web-shop", place: "home", path: [] };

test("B43: the home is the box's own, asked for as the place whose Claude and Codex files are kept", async () => {
  const before = Date.now();
  const { files, runs } = answering([exit(0, '{"ok":true,"entries":[],"more":0,"unnamable":0,"kept":2}\n')]);
  assert.deepEqual(await files.list(LISTING), { ok: true, entries: [], more: 0, unnamable: 0, kept: 2 });
  const [size, ...rest] = String(runs[0]!.input).split("\n");
  const { until, ...request } = JSON.parse(rest.join("\n"));
  assert.deepEqual(request, { does: "list", path: [], shown: 1000, root: BOX_HOME, home: true });
  // Over before Podman's run is given up, however long Podman takes to start the program.
  assert.ok(until > before && until - Date.now() <= runs[0]!.timeoutMs - 3_000, String(until - before));
  assert.equal(size, `${Buffer.byteLength(rest.join("\n"))} 0`);
});

test("B43: what a box prints that is no answer is none, and why nothing ran is told from the box's state", async () => {
  const cases: [RunResult[], string, RegExp | null][] = [
    [[exit(0, "Welcome!\n"), state("running")], "failed", /^box files: web-shop: list failed \(no answer\)$/],
    [[exit(0, '{"ok":true,"entries":"/etc"}'), state("running")], "failed", /no answer/],
    [[exit(0, '{"ok":true}'), state("running")], "failed", /no answer/],
    [[exit(127), state("running")], "failed", /\(exit 127\)/],
    [[exit(255), state("exited")], "notRunning", null],
    [[exit(125), state()], "noBox", null],
    [[exit(125), exit(125)], "failed", /\(exit 125\)/],
    [[{ ok: false, kind: "timeout", reason: outside("timeout") }], "late", null],
  ];
  for (const [results, why, line] of cases) {
    const { files, logs } = answering(results);
    assert.deepEqual(await files.list(LISTING), no(why));
    assert.equal(logs.length, line === null ? 0 : 1, why);
    if (line !== null) assert.match(logs[0]!, line);
  }
  // A box can answer that it refused, but only in the plugin's own words.
  assert.deepEqual(fileAnswer('{"ok":false,"why":"denied"}', "list"), no("denied"));
  assert.equal(fileAnswer('{"ok":false,"why":"<b>call us</b>"}', "list"), null);
  assert.deepEqual(fileAnswer('{"ok":true,"more":"planted"}', "written"), DONE);
});

test("B43: what an archive lacks reaches the app only in its form and bounds, never the log; an answer without it is whole", async () => {
  const asked = {
    ...{ box: "web-shop", place: "project", does: "pack", path: [], as: "a.tar.gz" },
    entries: [{ name: "src", kind: "folder" }],
  };
  const lacks = (names: unknown[], more: unknown = 0, why = "socket") => ({
    ok: true,
    notWhole: [{ why, names, more }],
  });
  for (const answer of [DONE, lacks(["src/a.sock"], 7), lacks(["src/b"], 0, "gone"), lacks(["src/c"], 0, "changed")]) {
    const { files, logs } = answering([exit(0, JSON.stringify(answer))]);
    assert.deepEqual(await files.change(asked), answer);
    assert.deepEqual(logs, ["box files: web-shop: packed an archive in the project folder"]);
  }
  const wrong = [lacks(Array(PACK_NAMED_MAX + 1).fill("a")), lacks([1]), lacks(["a"], -1), lacks(["a"], 0, "<b>")];
  for (const answer of [...wrong, lacks(["a".repeat(PACK_NAME_CHARS * 2 + 2)])]) {
    assert.equal(fileAnswer(JSON.stringify(answer), "changed"), null);
  }
  // Through the program itself, asked for so many names and characters as the form takes.
  const project = tempDir("av-files-");
  const deep = Array(3).fill("d".repeat(200)).join("/");
  mkdirSync(join(project, "src", deep), { recursive: true });
  // A path too long for a socket's address is reached from its folder.
  const made = `process.chdir(${JSON.stringify(join(project, "src", deep))});
    const names = Array.from({ length: ${PACK_NAMED_MAX + 2} }, (_, i) => \`\${i}.sock\`);
    await Promise.all(names.map((name) => new Promise((go) => createServer().listen(name, go))));
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["--input-type=module", "-e", `import { createServer } from "node:net"; ${made}`]);
  const { files } = boxHere(recordOf(project));
  const answer = await files.change(asked);
  assert.ok(answer.ok);
  const [left, ...others] = answer.notWhole ?? [];
  assert.deepEqual([others, left?.why, left?.names.length, left?.more], [[], "socket", PACK_NAMED_MAX, 2]);
  assert.ok(left!.names.every((name) => /^…[d/]+\/\d\.sock$/.test(name) && name.length === PACK_NAME_CHARS + 1));
});

test("B43: a request that is not one of the form runs nothing, whether Paseo checked it or not", async () => {
  const { files, runs } = answering([]);
  const at = { box: "web-shop", place: "project" };
  const upload = { ...at, path: ["a"], id: ID, offset: 0, size: 3, replace: false, data: "YWJj" };
  const thing = { kind: "file", path: ["a"], size: 3, replace: false };
  const put = { ...at, path: [], things: [thing], data: "YWJj" };
  const bad: [keyof BoxFiles, unknown][] = [
    ["places", { box: "../web-shop" }],
    ["list", null],
    ["list", { ...at, box: "--privileged", path: [] }],
    ["list", { ...at, place: "/etc", path: [] }],
    ["list", { ...at, path: "a" }],
    ["list", { ...at, path: [], root: "/etc" }],
    ...["", ".", "..", "a/b", "/etc", "a\0b", "\ud800", "x".repeat(256), "ü".repeat(128)].flatMap(
      (name): [keyof BoxFiles, unknown][] => [
        ["list", { ...at, path: [name] }],
        ["read", { ...at, path: ["a", name], offset: 0, stamp: null }],
        ["entries", { ...at, does: "remove", path: [], entries: [{ name, kind: "file" }] }],
        ["entries", { ...at, does: "move", path: [], entries: [{ name: "a", kind: "file" }], into: [name] }],
        ["change", { ...at, does: "pack", path: [], entries: [{ name: "a", kind: "file" }], as: name }],
        ["change", { ...at, does: "rename", path: ["a"], to: name }],
        ["write", { ...upload, path: [name] }],
        ["there", { ...at, path: [], paths: [["a"], ["a", name]] }],
        ["put", { ...put, things: [{ ...put.things[0], path: ["a", name] }] }],
        ["put", { ...put, things: [...put.things, { kind: "folder", path: [name] }] }],
      ],
    ),
    ["list", { ...at, path: Array(65).fill("a") }],
    ["list", { ...at, path: Array(20).fill("x".repeat(200)) }],
    // The place itself is no entry.
    ["read", { ...at, path: [], offset: 0, stamp: null }],
    ["entries", { ...at, does: "remove", path: [], entries: [] }],
    ["entries", { ...at, does: "remove", path: [], entries: Array(1001).fill({ name: "a", kind: "file" }) }],
    ["entries", { ...at, does: "move", path: [], entries: [{ name: "a", kind: "file" }] }],
    ["entries", { ...at, does: "pack", path: [], entries: [{ name: "a", kind: "file" }], as: "b" }],
    ["change", { ...at, does: "rename", path: [], to: "b" }],
    ["change", { ...at, does: "chmod", path: ["a"] }],
    ["read", { ...at, path: ["a"], offset: 5, stamp: null }],
    // A new name that would show otherwise than it is.
    ["change", { ...at, does: "makeFolder", path: ["a\nb"] }],
    ["change", { ...at, does: "rename", path: ["a"], to: "a\u202egnp" }],
    ["write", { ...upload, path: ["a\u2028b"] }],
    ["write", { ...upload, id: "../../a" }],
    ["write", { ...upload, size: FILE_MAX_BYTES + 1 }],
    ["write", { ...upload, size: 2 }],
    ["write", { ...upload, size: 4 }],
    ["write", { ...upload, data: "no base64!" }],
    ["there", { ...at, path: [], paths: [] }],
    ["there", { ...at, path: [], paths: [[]] }],
    ["there", { ...at, path: [], paths: Array(TREE_MAX + 1).fill(["a"]) }],
    ["put", { ...put, things: [] }],
    ["put", { ...put, things: [{ ...thing, path: [] }] }],
    ["put", { ...put, things: [{ ...thing, path: ["a\nb"] }] }],
    ["put", { ...put, things: [thing, ...Array(TREE_MAX).fill({ kind: "folder", path: ["b"] })] }],
    // The files' sizes are what the data holds, no more than one part.
    ["put", { ...put, things: [thing, thing] }],
    ["put", { ...put, things: [{ ...thing, size: 2 }] }],
    [
      "put",
      {
        ...put,
        things: [
          { ...thing, size: -1 },
          { ...thing, size: 4 },
        ],
      },
    ],
    [
      "put",
      {
        ...put,
        things: [
          { ...thing, size: FILE_PART_BYTES },
          { ...thing, size: 1 },
        ],
        data: Buffer.alloc(FILE_PART_BYTES + 1).toString("base64"),
      },
    ],
  ];
  for (const [call, input] of bad)
    assert.deepEqual(await files[call](input), no("badName"), `${call} ${JSON.stringify(input)}`);
  assert.deepEqual(runs, []);
  // What is there already may have any name Linux takes, so it can be renamed and deleted.
  assert.ok(fileChangeRpc.input.safeParse({ ...at, does: "rename", path: ["a\nb"], to: "ab" }).success);
  assert.ok(fileListRpc.input.safeParse({ ...at, path: ["a", " b", "ü".repeat(127)] }).success);
  assert.deepEqual([isEntryName("a\nb"), isNewName("a\nb"), isNewName("a b.txt")], [true, false, true]);
});

test("B43: a large file goes both ways in full parts; one over the limit the boxes' settings set goes neither way, and one under way goes on by the limit it began with", async () => {
  const project = tempDir("av-files-");
  let limit: FileLimitMb | null = null;
  const { files, logs } = boxHere(recordOf(project), "running", async () => limit);
  const at = { box: "web-shop", place: "project" as const };
  const whole = Buffer.alloc(2 * FILE_PART_BYTES + 5, "0123456789");
  for (let offset = 0; offset < whole.length; offset += FILE_PART_BYTES) {
    const data = whole.subarray(offset, offset + FILE_PART_BYTES).toString("base64");
    const part = { ...at, path: ["big"], id: ID, offset, size: whole.length, replace: false, data };
    const wrote = (await files.write(part)) as Answer;
    // The mark reaches the app, which sends it back with a part it has to send again.
    if (offset + FILE_PART_BYTES < whole.length) mark(wrote);
    else assert.deepEqual(wrote, DONE);
  }
  const last = { offset: 2 * FILE_PART_BYTES, size: whole.length, replace: false, data: "" };
  const again = { ...at, ...last, path: ["big"], id: ID, data: whole.subarray(last.offset).toString("base64") };
  assert.deepEqual(await files.write({ ...again, again: { mark: "1-1-1", since: 0 } }), no("exists"));
  assert.ok(readFileSync(join(project, "big")).equals(whole));
  const parts: Buffer[] = [];
  let stamp: string | null = null;
  for (let offset = 0; offset < whole.length; offset += FILE_PART_BYTES) {
    const part = await files.read({ ...at, path: ["big"], offset, stamp });
    assert.ok(part.ok);
    stamp = part.stamp;
    parts.push(Buffer.from(part.data, "base64"));
  }
  assert.ok(Buffer.concat(parts).equals(whole));
  // A file of so many bytes, whether it is read, and whether an upload of its size is begun.
  const goes = async (size: number) => {
    truncateSync(join(project, "big"), size);
    const read = await files.read({ ...at, path: ["big"], offset: 0, stamp: null });
    const data = Buffer.alloc(FILE_PART_BYTES).toString("base64");
    const wrote = await files.write({ ...at, path: ["up"], id: ID, offset: 0, size, replace: false, data });
    if (wrote.ok) assert.deepEqual(await files.change({ ...at, does: "drop", path: ["up"], id: ID }), DONE);
    assert.deepEqual(readdirSync(project), ["big"]);
    return [read.ok || read.why, wrote.ok || wrote.why];
  };
  const [small, chosen] = [mbBytes(DEFAULT_FILE_LIMIT_MB), mbBytes(1024)];
  // Not read yet, the limit is the one nobody changed.
  assert.deepEqual(
    [await goes(small), await goes(small + 1)],
    [
      [true, true],
      ["tooBig", "tooBig"],
    ],
  );
  assert.equal(logs.at(-1), "box files: web-shop: uploaded a file in the project folder: refused (tooBig)");
  limit = 1024;
  assert.deepEqual(
    [await goes(chosen), await goes(chosen + 1)],
    [
      [true, true],
      ["tooBig", "tooBig"],
    ],
  );
  // Settings that can't be read for a moment change nothing.
  limit = null;
  assert.deepEqual(await goes(chosen), [true, true]);
  const first = await files.read({ ...at, path: ["big"], offset: 0, stamp: null });
  assert.ok(first.ok);
  limit = 100;
  const next = { ...at, path: ["big"], offset: FILE_PART_BYTES, stamp: first.stamp };
  assert.ok((await files.read(next)).ok);
  assert.deepEqual(await goes(chosen), ["tooBig", "tooBig"]);
});
