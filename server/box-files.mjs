// What the Files screen does in a box (invariant B43): the one program the plugin runs there for it, as the box's user
// (`podmanFilesArgv` in server/podman-boxes.ts), so a link the box plants leads nowhere but into the box. The request
// comes on its input, `<bytes of the JSON> <bytes of the data>`, a line break, the JSON and the data, so no name and no
// path is ever an argument; it answers one line of JSON, `{ok: true, …}` or `{ok: false, why}`, and ends by itself.
// Plain JavaScript that imports only Node's own modules, which nothing in the box's folders can replace; its text goes
// to the box as server/box-files-source.ts, made from it by scripts/starter-sources.mjs, with the call after it.
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, link, lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink } from "node:fs/promises";

/** Claude's and Codex's own files in the box's home, their logins and chats among them: neither shown nor touched. */
const KEPT = /^\.(?:claude|codex)/;
/** An upload under way, beside its place; one older than a day was cut off. */
const UPLOAD = /^\.agentbox-upload-[0-9a-f]{16}$/;
const CUT_OFF_MS = 86_400_000;
/** How long a call sent again may be on its way to the host: longer than Paseo's app waits for one (60 s). */
const SENT_AGAIN_MS = 75_000;
/**
 * How long a request for many entries begins with one more, and of what time it has left: the app asks again for the
 * rest, and the last one begun can end in time.
 */
const SPELL_MS = 5_000;
const SPELL_SHARE = 1 / 3;
/** How many calls a deleted folder has under way at once: what was begun still happens after the program's answer. */
const AT_ONCE = 8;
/** What `tar` leaves of the program's time, to take away what it did not finish. */
const AFTER_TAR_MS = 3_000;

/** A refusal the app has words for (`FILE_REFUSALS` in shared/box-files.ts). */
class Refusal extends Error {
  constructor(why) {
    super(why);
    this.why = why;
  }
}

const WHY = {
  ENOENT: "gone",
  EACCES: "denied",
  EPERM: "denied",
  EROFS: "denied",
  EBUSY: "denied",
  EEXIST: "exists",
  ENOTEMPTY: "exists",
  ENOTDIR: "otherKind",
  EISDIR: "otherKind",
  ELOOP: "otherKind",
  ENXIO: "otherKind",
  ENOSPC: "full",
  EDQUOT: "full",
  ENAMETOOLONG: "badName",
  EXDEV: "otherDisk",
};
const whyOf = (error) => (error instanceof Refusal ? error.why : (WHY[error?.code] ?? "failed"));

/** The request and its data, once they are there in full: Podman may not pass on its input's end. */
async function request(input) {
  const parts = [];
  let size = 0;
  let head = null;
  for await (const part of input) {
    parts.push(part);
    size += part.length;
    if (head === null) {
      const start = Buffer.concat(parts);
      const end = start.indexOf(10);
      if (end < 0) continue;
      const [json, data] = start.subarray(0, end).toString("latin1").split(" ").map(Number);
      head = { at: end + 1, json, data };
    }
    if (size >= head.at + head.json + head.data) break;
  }
  const all = Buffer.concat(parts);
  if (head === null || all.length < head.at + head.json + head.data) throw new Refusal("failed");
  const json = head.at + head.json;
  return { ...JSON.parse(all.subarray(head.at, json).toString("utf8")), data: all.subarray(json, json + head.data) };
}

/** The folder `path` names below the place `root`; never one behind a link on the way. */
async function folderAt(root, path) {
  const folder = [await realpath(root), ...path].join("/");
  if ((await realpath(folder)) !== folder || !(await lstat(folder)).isDirectory()) throw new Refusal("otherKind");
  return folder;
}

const kindOf = (stat) =>
  stat.isDirectory() ? "folder" : stat.isFile() ? "file" : stat.isSymbolicLink() ? "link" : "other";

/** By name as people read it, small and capital letters together; the same order for the same names every time. */
function byName(a, b) {
  const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
  return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : 1;
}

/** Ends an upload that was cut off a day ago or more, in the folder a new one goes into. */
async function endCutOff(folder, now) {
  for (const name of await readdir(folder)) {
    if (!UPLOAD.test(name)) continue;
    const at = `${folder}/${name}`;
    const stat = await lstat(at).catch(() => null);
    if (stat?.isFile() && now() - stat.mtimeMs > CUT_OFF_MS) await unlink(at).catch(() => undefined);
  }
}

/** Gives `from` the name `to` in one step, never over what is there. */
async function place(from, to) {
  try {
    await link(from, to);
  } catch (error) {
    // A file system without hard links, or a file the kernel lets only its owner link: looked at, then renamed.
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(error?.code)) throw error;
    if ((await lstat(to).catch(() => null)) !== null) throw new Refusal("exists");
    await rename(from, to);
    return;
  }
  try {
    await unlink(from);
  } catch (error) {
    // Another call for the same upload took it away already: it is in its place alone.
    if (error?.code === "ENOENT") return;
    // It may not leave where it is, so it is not in both.
    await unlink(to).catch(() => undefined);
    throw error;
  }
}

/** What the folder holds: folders first, each with its size and date, up to `shown`; how many more, and unnamable. */
async function list({ root, path, home, shown }) {
  const folder = await folderAt(root, path);
  const all = [];
  let unnamable = 0;
  let kept = 0;
  for (const entry of await readdir(folder, { withFileTypes: true, encoding: "buffer" })) {
    const name = entry.name.toString("utf8");
    // A name that is no text can't be sent back as it is, so nothing can be done with its file.
    if (!Buffer.from(name, "utf8").equals(entry.name)) unnamable++;
    else if (home && path.length === 0 && KEPT.test(name)) kept++;
    else all.push({ name, kind: kindOf(entry) });
  }
  all.sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || byName(a, b));
  const entries = [];
  for (const { name, kind } of all.slice(0, shown)) {
    const stat = await lstat(`${folder}/${name}`).catch(() => null);
    if (stat !== null) entries.push({ name, kind, size: stat.size, at: Math.round(stat.mtimeMs) });
  }
  return { entries, more: Math.max(0, all.length - shown), unnamable, kept };
}

/** One part of a file, and what tells whether it is still the same file at the next part. */
async function read({ file, offset, stamp, max, part }) {
  // Without waiting for a pipe's other end, and never through a link.
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Refusal("otherKind");
    const now = [stat.dev, stat.ino, stat.size, stat.mtimeNs].join("-");
    if (stamp !== null && stamp !== now) throw new Refusal("changed");
    if (stat.size > BigInt(max)) throw new Refusal("tooBig");
    const size = Number(stat.size);
    const data = Buffer.alloc(Math.max(0, Math.min(part, size - offset)));
    for (let done = 0; done < data.length;) {
      const { bytesRead } = await handle.read(data, done, data.length - done, offset + done);
      if (bytesRead === 0) throw new Refusal("changed");
      done += bytesRead;
    }
    return { size, stamp: now, data: data.toString("base64") };
  } finally {
    await handle.close();
  }
}

/** What tells a file from every other, under whatever name; the time it was made, as a number is given again. */
const markOf = ({ dev, ino, birthtimeNs }) => `${dev}-${ino}-${birthtimeNs}`;

/**
 * Whether the last part of an upload, sent again, had put its file in its place before, and its answer was lost: by the
 * mark the part before was answered with, whatever became of the file since, or, where all of it is in this part, by what
 * the file holds.
 */
async function isPlaced({ beside, file, offset, size, data, again }) {
  if (!again || offset + data.length !== size) return false;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (handle === null) return false;
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) return false;
    if (offset > 0 && again.mark !== markOf(stat)) return false;
    if (offset === 0 && (stat.size !== BigInt(size) || !(await handle.readFile()).equals(data))) return false;
    // Ended between its two names, or this call's own copy beside what the call before placed meanwhile.
    await unlink(beside).catch(() => undefined);
    return true;
  } finally {
    await handle.close();
  }
}

/**
 * One part of an upload, into a file beside its place; the last part puts it there in one step. Over a file that is
 * there only with `replace`, whose rights it takes over, and until then only the box's user reads what came in; never
 * over anything else. `again`: the part was sent before, without an answer, so some of it, all of it or nothing may be
 * there, and the call before may still be at it, with the same bytes. `tidied`: the folders looked through already for
 * uploads that were cut off.
 */
async function write(part) {
  const mine = { ...part, beside: `${part.folder}/.agentbox-upload-${part.id}` };
  if (await isPlaced(mine)) return {};
  try {
    return await writePart(mine);
  } catch (error) {
    // The call before may have ended at any point of this one.
    if (await isPlaced(mine)) return {};
    throw error;
  }
}

async function writePart(part) {
  const {
    beside,
    folder,
    file,
    offset,
    size,
    replace,
    data,
    now,
    asked,
    umask,
    again = null,
    tidied = new Set(),
  } = part;
  const there = await lstat(file).catch(() => null);
  if (there !== null && !replace) throw new Refusal("exists");
  if (there !== null && !there.isFile()) throw new Refusal("otherKind");
  // An upload of one part has no mark to know its file by. One changed since it was sent may be it, worked on by then: the
  // one the user agreed to replace is gone. So may one changed since the host was asked, by the call sent after this one.
  const whole = offset === 0 && data.length === size;
  const sent = asked - (again ? again.since + SENT_AGAIN_MS : 0);
  if (whole && there !== null && there.ctimeMs > sent) throw new Refusal("changed");
  if (offset === 0 && !tidied.has(folder)) await endCutOff(folder, now);
  tidied.add(folder);
  const begin = offset > 0 ? 0 : again ? constants.O_CREAT : constants.O_CREAT | constants.O_EXCL;
  const flags = constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | begin;
  const handle = await open(beside, flags, there === null ? 0o666 : 0o600);
  let mark;
  try {
    try {
      const stat = await handle.stat({ bigint: true });
      mark = markOf(stat);
      if (!stat.isFile() || stat.size < offset || stat.size > size) throw new Refusal("changed");
      // There already: this one was sent again, or is the first of the two and late.
      if (offset + data.length < size && stat.size >= offset + data.length) return { mark };
      for (let done = 0; done < data.length;)
        done += (await handle.write(data, done, data.length - done, offset + done)).bytesWritten;
      if (offset + data.length < size) return { mark };
      // The rights of the file it replaces; a new file's if that one is gone by now.
      if (replace) await handle.chmod(there === null ? 0o666 & ~umask : there.mode & 0o777);
    } finally {
      await handle.close();
    }
    if (replace) await rename(beside, file);
    else await place(beside, file);
    return {};
  } catch (error) {
    await unlink(beside).catch(() => undefined);
    throw error;
  }
}

/** Ends an upload the app gave up. */
async function drop({ folder, id }) {
  await unlink(`${folder}/.agentbox-upload-${id}`);
  return {};
}

async function makeFolder({ file }) {
  await mkdir(file);
  return {};
}

/** Gives an entry another name or folder, never over what is there: a folder takes the place of an empty one made for it. */
async function moveTo(from, target) {
  if (!(await lstat(from)).isDirectory()) return place(from, target);
  await mkdir(target);
  try {
    await rename(from, target);
  } catch (error) {
    await rmdir(target).catch(() => undefined);
    throw error;
  }
}

async function renameTo({ folder, file, to }) {
  await moveTo(file, `${folder}/${to}`);
  return {};
}

/**
 * Does `one` to each entry in turn, but begins with none once its spell is over (`SPELL_MS`). `far` holds how many it came to, from
 * the first on, and which of them were not done and why, each as `told` names it; it is the answer too when the program's
 * time ends at a later one.
 */
async function each(entries, { now, far, limitMs }, one, told = ({ name }) => ({ name })) {
  const end = now() + Math.min(SPELL_MS, limitMs * SPELL_SHARE);
  for (const entry of entries) {
    if (far.did > 0 && now() > end) break;
    await one(entry).catch((error) => far.stayed.push({ ...told(entry), why: whyOf(error) }));
    far.did++;
  }
  return far;
}

const NOT_EMPTY = new Set(["ENOTEMPTY", "EEXIST"]);

/**
 * The folder at `path`, held open, never one behind a link. What is in it is reached through `itself`, so it does not
 * matter what stands at `path` later. `there` answers whether it still has a place, there or elsewhere.
 */
async function holdFolder(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  return {
    itself: `/proc/self/fd/${handle.fd}`,
    there: async () => (await handle.stat()).nlink > 0,
    close: () => handle.close(),
  };
}

/** `holdFolder` with the folder's entries, their names as they are, also those that are no text. */
async function openFolder(path) {
  const handle = await holdFolder(path);
  try {
    return { ...handle, entries: await readdir(handle.itself, { withFileTypes: true, encoding: "buffer" }) };
  } catch (error) {
    await handle.close();
    // One of its entries went while it was read, not the folder.
    throw error?.code === "ENOENT" ? new Refusal("changed") : error;
  }
}

/**
 * Removes the folder `folder` with all in it, a link itself, and goes on past what can't go. Answers whether all of it went.
 * Of its calls only `AT_ONCE` are under way at any time: Node's own `rm` begins them all, and its process ends only once
 * each has been done, so the folder would lose files long after the app was told that the time is over.
 */
async function removeFolder(folder) {
  let whole = true;
  let free = AT_ONCE;
  const waiting = [];
  // The last to come goes first, so a folder that was read is finished before more are, and few are held open.
  const inTurn = async (call) => {
    if (free > 0) free--;
    else await new Promise((go) => waiting.push(go));
    try {
      return await call();
    } catch (error) {
      if (error?.code !== "ENOENT") whole = false;
      return null;
    } finally {
      if (waiting.length > 0) waiting.pop()();
      else free++;
    }
  };
  const gone = async (path) => {
    // An empty folder goes at once.
    const opened = await inTurn(() =>
      rmdir(path).then(
        () => null,
        (error) => (NOT_EMPTY.has(error?.code) ? openFolder(path) : Promise.reject(error)),
      ),
    );
    if (opened === null) return;
    await Promise.all(
      opened.entries.map((entry) => {
        const inIt = Buffer.concat([Buffer.from(`${opened.itself}/`), entry.name]);
        return entry.isDirectory() ? gone(inIt) : inTurn(() => unlink(inIt));
      }),
    );
    await inTurn(async () => {
      try {
        await rmdir(path);
      } catch (error) {
        // Moved elsewhere meanwhile it is empty, but not gone.
        if (error?.code !== "ENOENT" || (await opened.there())) whole = false;
      } finally {
        await opened.close();
      }
    });
  };
  await gone(folder);
  return whole;
}

/**
 * Removes what the app showed, a folder with all in it, a link itself; not another kind of thing in its place. What is
 * gone already is as good as removed.
 */
async function remove({ folder, entries, ...world }) {
  const { itself, close } = await holdFolder(folder);
  try {
    return await each(entries, world, async ({ name, kind }) => {
      const file = `${itself}/${name}`;
      const stat = await lstat(file).catch((error) => (error?.code === "ENOENT" ? null : Promise.reject(error)));
      if (stat === null) return;
      if (kindOf(stat) !== kind) throw new Refusal("changed");
      if (kind !== "folder") return rm(file, { force: true });
      // Where nothing may leave, what it holds stays too.
      await access(itself, constants.W_OK | constants.X_OK);
      if (!(await removeFolder(file))) throw new Refusal("partly");
    });
  } finally {
    await close();
  }
}

/** Moves entries into another folder of the same place, each under its own name. */
async function move({ folder, root, entries, into, ...world }) {
  const target = await folderAt(root, into);
  return each(entries, world, async ({ name }) => {
    const from = `${folder}/${name}`;
    if (`${target}/`.startsWith(`${from}/`)) throw new Refusal("intoItself");
    await moveTo(from, `${target}/${name}`);
  });
}

/** Answers which of `paths`, each from the folder `path` on, are there, and of what kind. */
async function there({ root, path, home, paths, ...world }) {
  const { far } = world;
  far.found = [];
  const nth = () => ({ nth: far.did });
  return each(
    paths,
    world,
    async (below) => {
      const whole = [...path, ...below];
      if (home && KEPT.test(whole[0])) throw new Refusal("kept");
      const folder = await folderAt(root, whole.slice(0, -1));
      far.found.push({ ...nth(), kind: kindOf(await lstat(`${folder}/${whole.at(-1)}`)) });
    },
    nth,
  );
}

/**
 * Puts folders and whole files into the folder `path` and folders of it; a folder that is there already is as good as
 * made. `id`: the batch's; an app from before it sends none.
 */
async function put({ root, path, home, id: batch, things, data, asked, umask, again, ...world }) {
  const { far, now } = world;
  const batchId = batch ?? randomBytes(8).toString("hex");
  const tidied = new Set();
  let at = 0;
  return each(
    things,
    world,
    async ({ kind, path: below, size = 0, replace }) => {
      const mine = data.subarray(at, at + size);
      at += size;
      const whole = [...path, ...below];
      if (home && KEPT.test(whole[0])) throw new Refusal("kept");
      const folder = await folderAt(root, whole.slice(0, -1));
      const file = `${folder}/${whole.at(-1)}`;
      if (kind === "file") {
        // The same for a thing of a batch sent again, so what the call before left is gone on with.
        const id = createHash("sha256").update(`${batchId}-${far.did}`).digest("hex").slice(0, 16);
        return write({ folder, file, id, offset: 0, size, replace, data: mine, now, asked, umask, again, tidied });
      }
      await mkdir(file).catch(async (error) => {
        if (error?.code !== "EEXIST") throw error;
        if (!(await lstat(file)).isDirectory()) throw new Refusal("otherKind");
      });
    },
    () => ({ nth: far.did }),
  );
}

const TAR_SAYS = [
  [/No space left|Disk quota/, "full"],
  [/Permission denied/, "denied"],
  [/No such file/, "gone"],
];
/**
 * What `tar` says of an entry it leaves out, or packs not as it is, and still ends well. A name can't hold such a word of
 * its own: `tar` writes one on one line, with a backslash before each colon in it.
 */
const NOT_WHOLE = [
  [/^\/usr\/bin\/tar: (.*): socket ignored$/, "socket"],
  [/^\/usr\/bin\/tar: (.*): File removed before we read it$/, "gone"],
  [/^\/usr\/bin\/tar: (.*): (?:file changed as we read it|File shrank by \d+ bytes?; padding with zeros)$/, "changed"],
];
const ESCAPED = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
/** A name as it is, from how `tar` writes it: a backslash before a letter, three digits of a byte, or the character itself. */
function nameOf(written) {
  const bytes = written.replace(/\\([0-7]{3}|.)/g, (_, sign) =>
    sign.length === 3 ? String.fromCharCode(parseInt(sign, 8)) : (ESCAPED[sign] ?? sign),
  );
  return Buffer.from(bytes, "latin1").toString("utf8");
}

/**
 * Listens to `tar`: `hear` takes what it says, as it comes. `notWhole` then has for each reason the first `tell` names,
 * each with at most `tellChars` of its end, and how many more; `sockets` counts the entries themselves that are one.
 */
function listener({ tell, tellChars }) {
  const heard = { notWhole: [], sockets: 0, else: "" };
  let begun = "";
  const line = (said) => {
    const [words, why] = NOT_WHOLE.find(([words]) => words.test(said)) ?? [];
    if (why === undefined) {
      if (heard.else.length < 10_000) heard.else += `${said}\n`;
      return;
    }
    const name = nameOf(words.exec(said)[1]);
    if (why === "socket" && !name.includes("/")) heard.sockets++;
    let same = heard.notWhole.find((lack) => lack.why === why);
    if (same === undefined) heard.notWhole.push((same = { why, names: [], more: 0 }));
    const signs = [...name];
    if (same.names.length >= tell) same.more++;
    else same.names.push(signs.length > tellChars ? `…${signs.slice(-tellChars).join("")}` : name);
  };
  const hear = (text) => {
    const lines = (begun + text).split("\n");
    begun = lines.pop();
    lines.forEach(line);
  };
  return { heard, hear };
}

/** Why there is no archive, null when there is one, whole or with what it lacks in `notWhole`. */
function whyNoTar(code, signal, { notWhole, else: said }) {
  if (signal !== null) return "tooMuch";
  if (code === 0 || code === 1) {
    // It says that something is not as it should be, but not in words known here: never told as done.
    const unknown = /^\/usr\/bin\/tar: /m.test(said) || (code === 1 && notWhole.length === 0);
    return unknown ? "failed" : null;
  }
  const [, why = "failed"] = TAR_SAYS.find(([words]) => words.test(said)) ?? [];
  return why;
}

/**
 * Packs entries into one archive `as` beside them, which shows under its name only once it is whole. The box's own
 * `tar`, with fixed words, does it: the names go in on its input, and it packs a link as a link. What it leaves out or
 * could not pack as it is stands in the answer (`notWhole`); what it can't read ends the packing.
 */
async function pack({ folder, entries, as, start, limitMs, ...bounds }) {
  if (limitMs <= AFTER_TAR_MS) throw new Refusal("late");
  if ((await lstat(`${folder}/${as}`).catch(() => null)) !== null) throw new Refusal("exists");
  const beside = `${folder}/.agentbox-upload-${randomBytes(8).toString("hex")}`;
  const handle = await open(beside, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o666);
  let notWhole = [];
  try {
    try {
      const tar = start("/usr/bin/tar", ["--create", "--gzip", "--null", "--verbatim-files-from", "--files-from=-"], {
        cwd: folder,
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
        stdio: ["pipe", handle.fd, "pipe"],
        timeout: limitMs - AFTER_TAR_MS,
        killSignal: "SIGKILL",
      });
      const { heard, hear } = listener(bounds);
      tar.stderr.setEncoding("utf8").on("data", hear);
      tar.stdin.on("error", () => undefined).end(entries.map(({ name }) => `${name}\0`).join(""));
      const why = await new Promise((resolve) => {
        // A box without this `tar` can't pack; none of the entries is gone for it.
        tar.on("error", () => resolve("failed")).on("close", (code, signal) => resolve(whyNoTar(code, signal, heard)));
      });
      if (why !== null) throw new Refusal(why);
      // Sockets alone: an archive with nothing in it is none.
      if (heard.sockets === entries.length) throw new Refusal("otherKind");
      ({ notWhole } = heard);
    } finally {
      await handle.close();
    }
    await place(beside, `${folder}/${as}`);
    return notWhole.length === 0 ? {} : { notWhole };
  } catch (error) {
    await unlink(beside).catch(() => undefined);
    throw error;
  }
}

/** What is done in the folder `path` names, and what to the one entry it names. */
const IN_FOLDER = { remove, move, pack, there, put };
const TO_ENTRY = { read, write, drop, makeFolder, rename: renameTo };

/** Every path a request names, from its place on. */
function named({ does, path, to, entries = [], into, as }) {
  const folders = into === undefined ? [path] : [path, into];
  return [
    ...folders,
    ...(does === "rename" ? [[...path.slice(0, -1), to]] : []),
    ...folders.flatMap((folder) => entries.map(({ name }) => [...folder, name])),
    ...(as === undefined ? [] : [[...path, as]]),
  ];
}

async function run({ input, limitMs, over, ...rest }) {
  const inFull = await request(input);
  // Podman may have been long to start it: then its time is over before `limitMs`, as the host waits no longer.
  const left = Math.min(limitMs, inFull.until - rest.now());
  if (!(left > 0)) throw new Refusal("late");
  over(left);
  // `asked`: when the host was, as it gives a request `limitMs` from then on.
  const asked = { ...inFull, ...rest, limitMs: left, asked: inFull.until - limitMs };
  const { does, root, path, home } = asked;
  // At the home's top the names of Claude's and Codex's own files are nobody's to list, to read, to change or to take.
  if (home && named(asked).some(([top]) => KEPT.test(top ?? ""))) throw new Refusal("kept");
  if (does === "list") return list(asked);
  if (does in IN_FOLDER) return IN_FOLDER[does]({ ...asked, folder: await folderAt(root, path) });
  const folder = await folderAt(root, path.slice(0, -1));
  return TO_ENTRY[does]({ ...asked, folder, file: `${folder}/${path.at(-1)}` });
}

/**
 * Reads the one request from `input`, does what it asks for and answers with one line; says so in any case `limitMs`
 * after its start and at the request's `until`, whichever is first. `end` writes the line and ends the program. `after` is the
 * program's `setTimeout`, `now` its `Date.now`, `start` its `spawn`, `umask` what its new files are not open for.
 */
export function filesInBox({ limitMs, input, end, after, now, start, umask }) {
  const answer = (value) => end(`${JSON.stringify(value)}\n`);
  const far = { did: 0, stayed: [] };
  const over = (ms) => after(() => answer(far.did > 0 ? { ok: true, ...far } : { ok: false, why: "late" }), ms);
  over(limitMs);
  run({ input, now, start, umask, limitMs, far, over }).then(
    (result) => answer({ ok: true, ...result }),
    (error) => answer({ ok: false, why: whyOf(error) }),
  );
}
