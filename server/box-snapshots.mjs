// The snapshots of one box (invariant B46): takes one of the box's folders, says what bringing one back would change,
// brings it back, and keeps their number and size within bounds. It runs as a program of its own in a throwaway
// container (`SNAPSHOTS_PROGRAM` in server/podman-boxes.ts) that has the box's folders and the box's store and nothing
// else, as the box's user: whatever a link in those folders points to is the container's own, never the host's. Nor is a
// link there ever followed (`reach`), which could lead into the store.
//
// The store holds `parts/`, each 1 MB piece of a file once, packed, by its SHA-256; `lists/<id>.gz`, what one snapshot
// holds, piece by piece; `heads/<id>.json`, written last: a snapshot without its head is none; and `of`, the project
// folder they are all of. What no list names is removed.
//
// The rule everything here keeps: nothing in the box's folders is overwritten or removed that is not in a snapshot as it
// is. What a snapshot leaves out (`x` below) is never touched when one is brought back.
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const PART = 1024 * 1024;
/** Opens only the place itself, whatever its rights are; Node has no name for it. */
const O_PATH = 0o10000000;
/** Opens a folder, never a link to one. */
const FOLDER = O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW;
/** The most bytes a path may have, about as many as Linux takes of one. */
const PATH_MAX = 4_000;
/** What a file takes on the disk, which holds whole blocks: many small files take more than their bytes. */
const onDisk = (size) => Math.ceil(size / 4096) * 4096;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How often what is free on the disk is looked at while pieces are written, in bytes. */
const LOOK = 64 * PART;
/** Folders a command makes again, by name; others by what lies in them (`madeAgain`). */
const MADE_AGAIN = new Set([
  "node_modules",
  "bower_components",
  "__pycache__",
  ".cache",
  ".gradle",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".parcel-cache",
  ".pnpm-store",
  ".pytest_cache",
  ".ruff_cache",
  ".terraform",
  ".tox",
  ".turbo",
]);
const CACHE_TAG = "Signature: 8a477f597d28d172789f06886806bc55";
/** The worktrees taken in, by name; `snapshotGroup` in shared/box-snapshots.ts takes the same. */
const WORKTREE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

/** Why nothing was done; the store and the box's folders are as before. */
class Refused extends Error {
  constructor(why) {
    super(why);
    this.why = why;
  }
}
/** The store's list of a snapshot can't be read as one. */
class Broken extends Error {}

const errno = (error) => (error instanceof Error && "code" in error ? error.code : undefined);
/** Paths are held in latin1, so each byte of a name is one character, also of a name that is no text. */
const raw = (path) => Buffer.from(path, "latin1");
const within = (root, path) => (path === "" ? root : `${root}/${path}`);
const parentOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const deepestFirst = (paths) => paths.sort((a, b) => b.split("/").length - a.split("/").length);

/**
 * Does what `request` asks for, and answers how it went with the snapshots there are now. `now` is the wall clock, `free`
 * says how many bytes are free on the store's disk, `sync` has the disk hold what was written.
 */
export function boxSnapshots(request, { store, now, free, sync }) {
  const began = now();
  const folder = (name) => join(store, name);
  const CUT = folder("taking");
  for (const name of ["parts", "lists", "heads"]) mkdirSync(folder(name), { recursive: true, mode: 0o700 });
  // Another project whose box got the name of this one's sees none of its snapshots, and brings none back.
  if (!existsSync(folder("of"))) {
    writeFileSync(folder("of.new"), request.of);
    renameSync(folder("of.new"), folder("of"));
  }
  if (readFileSync(folder("of"), "utf8") !== request.of)
    return { ok: false, why: "other", code: "", shots: [], used: 0 };

  /** Whether the time and the number of entries are held to their limits: not while one is brought back. */
  let bounded = true;
  const inTime = () => {
    if (bounded && now() - began > request.limitMs) throw new Refused("late");
  };
  let looks = 0;
  /** `inTime` for what is done many times. */
  const nowAndThen = () => {
    if (++looks % 256 === 0) inTime();
  };

  // ---- The store ----

  const partFile = (hash) => join(folder("parts"), hash.slice(0, 2), hash.slice(2));
  const listFile = (id) => join(folder("lists"), `${id}.gz`);
  const headFile = (id) => join(folder("heads"), `${id}.json`);

  /** The snapshots, newest first. A head that can't be read as one is none; any other error ends the run. */
  function heads() {
    const read = [];
    for (const name of readdirSync(folder("heads"))) {
      if (!name.endsWith(".json")) continue;
      try {
        const head = JSON.parse(readFileSync(folder(`heads/${name}`), "utf8"));
        if (head.v === 1 && `${head.id}.json` === name) read.push(head);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return read.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  }

  /** What the snapshot `id` holds: by group, by path, `[kind, mode, size, stamp, parts or target]`. */
  function load(id) {
    let text;
    try {
      text = readFileSync(listFile(id));
    } catch (error) {
      if (errno(error) === "ENOENT") throw new Broken();
      throw error;
    }
    try {
      const { groups } = JSON.parse(gunzipSync(text).toString("latin1"));
      return new Map(
        Object.entries(groups).map(([group, entries]) => [
          group,
          new Map(entries.map(([path, ...rest]) => [path, rest])),
        ]),
      );
    } catch {
      throw new Broken();
    }
  }

  /** What the newest of `there` holds, which only spares reading a file again: nothing when its list can't be read. */
  function newestOf([newest]) {
    try {
      return newest === undefined ? new Map() : load(newest.id);
    } catch (error) {
      if (error instanceof Broken) return new Map();
      throw error;
    }
  }

  function writeWhole(path, bytes) {
    const fresh = `${path}.new`;
    const fd = openSync(fresh, "w", 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(fresh, path);
  }

  /** Whether one is being taken, or was until it was cut off. */
  const isTaking = () => statSync(CUT, { throwIfNoEntry: false }) !== undefined;

  function drop(id) {
    rmSync(headFile(id), { force: true });
    rmSync(listFile(id), { force: true });
  }

  const partsIn = (groups, into) => {
    for (const entries of groups.values())
      for (const [kind, , , , parts] of entries.values()) if (kind === "f") for (const hash of parts) into.add(hash);
    return into;
  };

  /** The pieces there are, by hash with what each takes. */
  function pieces() {
    const have = new Map();
    for (const start of readdirSync(folder("parts")))
      for (const rest of readdirSync(folder(`parts/${start}`)))
        have.set(start + rest, onDisk(statSync(folder(`parts/${start}/${rest}`)).size));
    return have;
  }

  const listsSize = () =>
    readdirSync(folder("lists")).reduce((all, name) => all + onDisk(statSync(folder(`lists/${name}`)).size), 0);
  const sizeOf = (have) => [...have.values()].reduce((all, size) => all + size, listsSize());

  /** Removes every piece and list no snapshot names; one whose list can't be read goes itself. Answers what is there. */
  function tidy() {
    const named = new Set();
    const ids = new Set();
    for (const { id } of heads()) {
      try {
        partsIn(load(id), named);
        ids.add(id);
      } catch (error) {
        if (!(error instanceof Broken)) throw error;
        drop(id);
      }
    }
    for (const name of readdirSync(folder("lists")))
      if (!ids.has(name.replace(/\.gz$/, ""))) rmSync(folder(`lists/${name}`), { force: true });
    const have = pieces();
    for (const hash of have.keys())
      if (!named.has(hash)) {
        rmSync(partFile(hash), { force: true });
        have.delete(hash);
      }
    rmSync(CUT, { force: true });
    return have;
  }

  // ---- The box's folders ----

  /** The groups of the box now, by name (`placeOf`): its project folder, each of its worktrees, and its chats. */
  function groupsNow() {
    const groups = new Map();
    for (const { place, at, only } of request.places) {
      if (place !== "worktrees") {
        groups.set(place, { root: at, under: "", only });
        continue;
      }
      const names = namesIn({ root: at, under: "" }, "");
      if (names === null) throw new Refused("unread");
      for (const name of names) {
        const group = { root: at, under: name };
        if (WORKTREE.test(name) && isThere(group)) groups.set(`worktree/${name}`, group);
      }
    }
    return groups;
  }

  /**
   * Where the group `name` of a snapshot stands in the box, also when it is not there now: the mounted folder `root`, the
   * folder `under` in it, and with `only` no more than these of it. Null for one of no place.
   */
  function placeOf(name) {
    const [place, worktree] = name.split("/");
    const found = request.places.find((one) => one.place === (worktree === undefined ? place : "worktrees"));
    return found === undefined ? null : { root: found.at, under: worktree ?? "", only: found.only };
  }

  /** The folder last reached, held open: most of what is done next is done in the same one. */
  let reached = { root: "", dir: "", fd: null };
  function leave() {
    if (reached.fd !== null) closeSync(reached.fd);
    reached = { root: "", dir: "", fd: null };
  }

  /**
   * The path at which the kernel finds `path` of the group and nothing else: the folder it is in, opened step by step and
   * never through a link, and its name there. So where the box puts a link in the place of a folder, also at this very
   * moment, nothing is read, written or removed at the link's other end.
   */
  function reach({ root, under }, path) {
    const steps = [under, path].filter((part) => part !== "").join("/");
    if (steps === "") return root;
    const dir = parentOf(steps);
    if (reached.fd === null || reached.root !== root || reached.dir !== dir) {
      leave();
      let fd = openSync(raw(root), FOLDER);
      for (const step of dir === "" ? [] : dir.split("/")) {
        const above = fd;
        try {
          fd = openSync(raw(`/proc/self/fd/${above}/${step}`), FOLDER);
        } finally {
          closeSync(above);
        }
      }
      reached = { root, dir, fd };
    }
    return `/proc/self/fd/${reached.fd}/${steps.slice(dir === "" ? 0 : dir.length + 1)}`;
  }

  /** What stands at `path`: null for nothing, undefined when that can't be told. */
  function stand(group, path) {
    try {
      return lstatSync(raw(reach(group, path)), { bigint: true });
    } catch (error) {
      return ["ENOENT", "ENOTDIR"].includes(errno(error)) ? null : undefined;
    }
  }

  /** Whether the group's folder is there; one that can't be looked at counts, and is refused once it is read. */
  function isThere(group) {
    const st = stand(group, "");
    return st === undefined || st?.isDirectory() === true;
  }

  /** The names in the folder `path`; null when they can't be read. */
  function namesIn(group, path) {
    let fd = null;
    try {
      fd = openSync(raw(reach(group, path)), FOLDER);
      return readdirSync(`/proc/self/fd/${fd}`, { encoding: "latin1" });
    } catch {
      return null;
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }

  /** Sets the rights of the folder or file at `path`, never of what a link there points to. */
  function allow(group, path, mode, isFolder) {
    const fd = openSync(raw(reach(group, path)), isFolder ? FOLDER : O_PATH | constants.O_NOFOLLOW);
    try {
      chmodSync(`/proc/self/fd/${fd}`, mode);
    } finally {
      closeSync(fd);
    }
  }

  /** Opens the file at `path` for reading, never a link, and without waiting for one that writes into a pipe. */
  const openFile = (group, path) =>
    openSync(raw(reach(group, path)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  /** Whether a folder with these `names` is one a command makes again: a Python environment, or a tagged cache. */
  function madeAgain(group, path, names) {
    if (names.includes("pyvenv.cfg")) return true;
    if (!names.includes("CACHEDIR.TAG")) return false;
    let fd = null;
    try {
      fd = openFile(group, within(path, "CACHEDIR.TAG"));
      const begins = Buffer.alloc(CACHE_TAG.length);
      return fstatSync(fd).isFile() && begins.toString("latin1", 0, readSync(fd, begins)) === CACHE_TAG;
    } catch {
      return false;
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }

  /** What a snapshot leaves out, with why. */
  const leftOut = (why) => ["x", 0, 0, "", why];

  /** What a snapshot holds of `st`, which stands at `path`: `f` a file, without its pieces, `l` a link, `d` a folder, or `leftOut`. */
  function entryOf(group, path, st) {
    if (st === undefined || path.length > PATH_MAX) return leftOut("unread");
    const [mode, stamp] = [Number(st.mode) & 0o7777, `${st.ctimeNs}`];
    if (st.isFile()) return st.size > request.fileMax ? leftOut("big") : ["f", mode, Number(st.size), stamp, null];
    if (st.isDirectory()) return ["d", mode, 0, "", null];
    if (!st.isSymbolicLink()) return leftOut("other");
    try {
      return ["l", 0, 0, stamp, readlinkSync(raw(reach(group, path)), { encoding: "latin1" })];
    } catch {
      return leftOut("unread");
    }
  }

  let counted = 0;

  /** What lies in the group's folder now, by path, each as `entryOf` has it; null when the folder is not there. */
  function walk(group) {
    const { only } = group;
    const found = new Map();
    leave();
    const look = (path, name) => {
      if (++counted > request.entriesMax && bounded) throw new Refused("many");
      nowAndThen();
      const st = stand(group, path);
      if (st === null) return;
      const entry = entryOf(group, path, st);
      found.set(path, entry);
      if (entry[0] !== "d") return;
      const byName = only === undefined && (name === ".git" || MADE_AGAIN.has(name));
      const names = byName ? [] : namesIn(group, path);
      if (names === null) found.set(path, leftOut("unread"));
      else if (byName || (only === undefined && madeAgain(group, path, names))) found.set(path, leftOut("again"));
      else open.push([path, names]);
    };
    const open = [];
    if (only === undefined) {
      const names = namesIn(group, "");
      if (names === null && stand(group, "") === null) return null;
      if (names === null) throw new Refused("unread");
      open.push(["", names]);
    } else
      for (const path of only) {
        const above = [];
        for (let dir = parentOf(path); dir !== ""; dir = parentOf(dir)) if (stand(group, dir) !== null) above.push(dir);
        for (const dir of above) found.set(dir, ["d", 0o755, 0, "", null]);
        // Behind a link, or anything else that is no folder, nothing is looked at.
        const barred = above.some((dir) => namesIn(group, dir) === null);
        if (barred) found.set(path, leftOut("unread"));
        else look(path, path.slice(path.lastIndexOf("/") + 1));
      }
    for (let next = open.pop(); next !== undefined; next = open.pop())
      for (const name of next[1]) look(next[0] === "" ? name : `${next[0]}/${name}`, name);
    return found;
  }

  const buffer = Buffer.allocUnsafe(PART);
  const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

  /** The pieces of the file at `path`, each handed to `each` by its hash; null when it can't be read, or is a larger one by now. */
  function read(group, path, each = () => undefined) {
    let fd;
    try {
      fd = openFile(group, path);
    } catch {
      return null;
    }
    try {
      const st = fstatSync(fd, { bigint: true });
      if (!st.isFile()) return null;
      const parts = [];
      for (let size = 0; ;) {
        let filled = 0;
        while (filled < PART) {
          let got;
          try {
            got = readSync(fd, buffer, filled, PART - filled, null);
          } catch {
            return null;
          }
          if (got === 0) break;
          filled += got;
        }
        if (filled > 0) {
          const bytes = buffer.subarray(0, filled);
          const hash = hashOf(bytes);
          each(hash, bytes);
          parts.push(hash);
          size += filled;
        }
        if (size > request.fileMax) return null;
        // Its stamp from before it was read: one changed meanwhile is read again the next time.
        if (filled < PART) return { parts, size, stamp: `${st.ctimeNs}` };
      }
    } finally {
      closeSync(fd);
    }
  }

  // ---- Taking one ----

  /** Which of the automatic ones `shots` (newest first) stay: the latest, and the last one of each of the latest days. */
  function thinned(shots) {
    const dayOf = (at) => Math.floor((at + request.offsetMs) / DAY_MS);
    const today = dayOf(now());
    const days = new Set();
    return shots.filter(({ at }, i) => {
      const day = dayOf(at);
      const first = !days.has(day);
      days.add(day);
      return i < request.latest || (first && today - day < request.days);
    });
  }

  const same = (one, other) => {
    if (one.size !== other.size) return false;
    for (const [group, entries] of one) {
      const others = other.get(group);
      if (others === undefined || others.size !== entries.size) return false;
      for (const [path, entry] of entries) {
        const its = others.get(path);
        if (its === undefined || [0, 1, 2].some((i) => its[i] !== entry[i])) return false;
        if (`${its[4]}` !== `${entry[4]}`) return false;
      }
    }
    return true;
  };

  /** Takes one, for `why`; `keep` is the snapshot that stays whatever else goes to make room for it. */
  function take(why, keep) {
    const there = heads();
    const [newest] = there;
    if (why === "auto" && newest !== undefined && began - newest.at < request.youngMs && newest.at <= began)
      return { young: newest.id };
    if (why === "own" && there.filter((head) => head.why === "own").length >= request.ownMax) throw new Refused("own");
    if (free() < request.freeMin) throw new Refused("disk");
    let have = isTaking() ? tidy() : pieces();
    writeWhole(CUT, "");
    let used = sizeOf(have);
    const last = newestOf(there);

    const groups = new Map();
    for (const [name, group] of groupsNow()) {
      const entries = walk(group);
      // A worktree that went away meanwhile is none.
      if (entries !== null) groups.set(name, { ...group, entries });
    }
    const listed = () => new Map([...groups].map(([name, { entries }]) => [name, entries]));
    let [added, looked] = [0, 0];
    /** The pieces that did not fit, by what they take, once one did not, or the limit was set lower: the rest is only counted. */
    let over = used > request.limit ? new Map() : null;
    const put = (hash, bytes) => {
      if (have.has(hash) || over?.has(hash)) return;
      const packed = gzipSync(bytes, { level: 1 });
      const size = onDisk(packed.length);
      if (over === null && used + size > request.limit) over = new Map();
      if (over !== null) return void over.set(hash, size);
      if ((looked += size) > LOOK) {
        looked = 0;
        if (free() < request.freeMin) throw new Refused("disk");
      }
      const file = partFile(hash);
      mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
      const fresh = folder("fresh");
      writeFileSync(fresh, packed, { mode: 0o600 });
      renameSync(fresh, file);
      have.set(hash, size);
      used += size;
      added += size;
    };
    const fill = (wanted) => {
      for (const [name, { entries, ...group }] of groups)
        for (const [path, entry] of entries) {
          if (entry[0] !== "f" || !wanted(entry)) continue;
          const [, , size, stamp] = entry;
          const before = last.get(name)?.get(path);
          if (before?.[0] === "f" && before[3] !== "" && before[3] === stamp && before[2] === size) {
            if (before[4].every((hash) => have.has(hash))) {
              entry[4] = before[4];
              continue;
            }
          }
          inTime();
          const now = read(group, path, put);
          if (now === null) entries.set(path, leftOut(stand(group, path) === null ? "gone" : "unread"));
          else [entry[2], entry[3], entry[4]] = [now.size, now.stamp, now.parts];
        }
      // A file that went away meanwhile is none.
      for (const { entries } of groups.values())
        for (const [path, entry] of entries) if (entry[0] === "x" && entry[4] === "gone") entries.delete(path);
    };
    fill(() => true);
    if (over !== null) {
      // Older ones make room, but only when that is enough: else each stays, and the new one is none.
      makeRoom(listed(), have, used + [...over.values()].reduce((all, size) => all + size, 0), keep);
      have = tidyFor(listed());
      used = sizeOf(have);
      over = null;
      fill((entry) => entry[4].some((hash) => !have.has(hash)));
      if (over !== null) throw new Refused("full");
    }
    if (same(listed(), last)) return { same: newest.id };

    let [files, bytes, big, unread] = [0, 0, 0, 0];
    /** From when on a change may have come after the look without another stamp: such a file is read again next time. */
    const unsure = BigInt(Math.floor(began) - 2_000) * 1_000_000n;
    const out = {};
    for (const [name, entries] of listed()) {
      out[name] = [...entries].map(([path, [kind, mode, size, stamp, of]]) => {
        if (kind === "f") [files, bytes] = [files + 1, bytes + size];
        if (kind === "x") [big, unread] = [big + (of === "big" ? 1 : 0), unread + (of === "unread" ? 1 : 0)];
        return [path, kind, mode, size, stamp !== "" && BigInt(stamp) < unsure ? stamp : "", of];
      });
    }
    const id = `${new Date(began).toISOString().slice(0, -".000Z".length).replace(/[-:]/g, "")}-${randomBytes(4).toString("hex")}`;
    const list = gzipSync(Buffer.from(JSON.stringify({ groups: out }), "latin1"), { level: 6 });
    if (used + onDisk(list.length) > request.limit) {
      makeRoom(listed(), have, used + onDisk(list.length), keep);
      tidyFor(listed());
    }
    writeWhole(listFile(id), list);
    sync();
    const head = { v: 1, id, at: began, why, files, bytes, added: added + onDisk(list.length), big, unread };
    writeWhole(headFile(id), JSON.stringify(head));
    sync();
    rmSync(CUT, { force: true });
    const automatic = heads().filter((shot) => shot.why !== "own");
    const stay = new Set(thinned(automatic).map((shot) => shot.id));
    const old = automatic.filter((shot) => !stay.has(shot.id) && shot.id !== keep);
    for (const shot of old) drop(shot.id);
    if (old.length > 0) tidy();
    return { taken: id };
  }

  /** The pieces there are once what neither a snapshot nor the one being taken names is gone. */
  function tidyFor(taking) {
    const named = partsIn(taking, new Set());
    for (const { id } of heads()) partsIn(load(id), named);
    const have = pieces();
    for (const hash of have.keys())
      if (!named.has(hash)) {
        rmSync(partFile(hash), { force: true });
        have.delete(hash);
      }
    return have;
  }

  /**
   * Drops the oldest automatic snapshots until `need` bytes, what the store would hold with the one being taken, are
   * within the limit. The newest `request.floor` stay whatever comes, so one that is too large never takes the way back,
   * and so does `keep`.
   */
  function makeRoom(taking, have, need, keep) {
    const there = heads();
    const old = there
      .filter(({ why }) => why !== "own")
      .slice(request.floor)
      .filter(({ id }) => id !== keep)
      .reverse();
    const uses = new Map();
    const partsOf = new Map();
    for (const { id } of there) {
      const named = partsIn(load(id), new Set());
      partsOf.set(id, named);
      for (const hash of named) uses.set(hash, (uses.get(hash) ?? 0) + 1);
    }
    for (const hash of partsIn(taking, new Set())) uses.set(hash, (uses.get(hash) ?? 0) + 1);
    const go = [];
    for (const { id } of old) {
      if (need <= request.limit) break;
      go.push(id);
      need -= onDisk(statSync(listFile(id)).size);
      for (const hash of partsOf.get(id)) {
        const left = uses.get(hash) - 1;
        uses.set(hash, left);
        if (left === 0) need -= have.get(hash) ?? 0;
      }
    }
    if (need > request.limit) throw new Refused("full");
    for (const id of go) drop(id);
  }

  // ---- Bringing one back ----

  /** Whether `path` is, or lies in, one of `kinds` in `entries`: with `x` in what is left out there. */
  const isIn = (entries, path, kinds) => {
    for (let at = path; at !== ""; at = parentOf(at)) if (kinds.includes(entries.get(at)?.[0])) return true;
    return false;
  };

  /** Whether the file or link `path` of the group holds now what `then` says; `known` are entries read before. */
  function holds(group, path, entry, then, known) {
    if (then === undefined || then[0] !== entry[0]) return false;
    if (entry[0] === "l") return then[4] === entry[4];
    if (then[2] !== entry[2]) return false;
    for (const one of [then, known])
      if (one?.[0] === "f" && one[3] !== "" && one[3] === entry[3] && one[2] === entry[2])
        return `${one[4]}` === `${then[4]}`;
    return `${read(group, path)?.parts}` === `${then[4]}`;
  }

  /**
   * What bringing the group back from `now` to `then` takes: which files and links to remove, to write and to set the
   * rights of, which folders to remove, to make and to set the rights of, and which files and links stay as they are.
   */
  function plan(group, then, now, known) {
    const { only } = group;
    const [remove, write, modes, stays] = [[], [], [], []];
    const folders = { remove: [], make: [], modes: [] };
    /** The folders with something in them that no snapshot has. */
    const holding = new Set();
    if (only === undefined) {
      for (const [path, [kind]] of now)
        if (kind === "x") for (let dir = parentOf(path); dir !== ""; dir = parentOf(dir)) holding.add(dir);
      for (const [path, entry] of now) {
        if (entry[0] === "x" || isIn(then, path, "x")) continue;
        const its = then.get(path);
        if (entry[0] === "d") {
          if (its?.[0] !== "d" && !holding.has(path)) folders.remove.push(path);
        } else if (its === undefined || its[0] === "d") remove.push(path);
      }
    }
    for (const [path, entry] of then) {
      if (entry[0] === "x") continue;
      nowAndThen();
      const its = now.get(path);
      // Of the chats nothing makes room: what lies in the way of a folder there stays.
      const barred = isIn(now, path, "x") || (only !== undefined && isIn(now, parentOf(path), "fl"));
      if (entry[0] === "d") {
        if (barred) continue;
        if (its?.[0] !== "d") folders.make.push(path);
        else if (only === undefined && its[1] !== entry[1]) folders.modes.push(path);
      } else if (barred || (its?.[0] === "d" && (only !== undefined || holding.has(path)))) stays.push(path);
      else if (its === undefined || its[0] === "d") write.push(path);
      else if (only !== undefined) continue;
      else if (!holds(group, path, its, entry, known?.get(path))) write.push(path);
      else if (entry[0] === "f" && entry[1] !== its[1]) modes.push(path);
    }
    return { remove, write, modes, stays, folders };
  }

  /** Whether `entries` has a file or link at `path`: where there is none now, one that is written comes back. */
  const hasFile = (entries, path) => ["f", "l"].includes(entries.get(path)?.[0]);
  const filesIn = (entries) => [...entries.keys()].filter((path) => hasFile(entries, path)).length;

  function compare(id) {
    const then = load(id);
    const last = newestOf(heads());
    const groups = [];
    for (const [name, entries] of then) {
      const place = placeOf(name);
      if (place === null) continue;
      if (!isThere(place) && stand(place, "") !== null) {
        // Something else has the worktree's place, and stays there.
        groups.push({ name, back: 0, gone: 0, again: 0, folders: 0, stays: filesIn(entries) });
        continue;
      }
      const now = (isThere(place) && walk(place)) || new Map();
      const { remove, write, modes, stays, folders } = plan(place, entries, now, last.get(name));
      const again = write.filter((path) => !hasFile(now, path)).length;
      groups.push({
        name,
        back: write.length - again + modes.length,
        gone: remove.length,
        again,
        // Of the chats those that are made say nothing beside the files that need them.
        folders: place.only === undefined ? folders.remove.length + folders.make.length + folders.modes.length : 0,
        stays: stays.length,
      });
    }
    return { groups };
  }

  /** Brings the groups `names` back to the snapshot `id`, once there is one of how they are right before: none, no change. */
  function restore(id, names) {
    const then = load(id);
    const { taken, same: unchanged } = take("restore", id);
    const saved = taken ?? unchanged;
    const before = load(saved);
    // From here on it goes through: cut off by a limit, some files would be brought back and others not.
    bounded = false;
    const done = { back: 0, gone: 0, again: 0, folders: 0, stays: 0 };
    for (const name of names) {
      const [place, entries, kept] = [placeOf(name), then.get(name), before.get(name) ?? new Map()];
      if (place === null || entries === undefined) continue;
      restoreGroup(place, entries, kept, done);
    }
    sync();
    return { saved, done };
  }

  function restoreGroup(group, then, kept, done) {
    const { only } = group;
    leave();
    let now = null;
    // Where something else has the worktree's place, or it can't be read any more, that stays, and the other groups go on.
    if (isThere(group) || worked(() => mkdirSync(raw(reach(group, "")))))
      try {
        now = walk(group);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
      }
    if (now === null) return void (done.stays += filesIn(then));
    const { remove, write, modes, stays, folders } = plan(group, then, now, kept);
    done.stays += stays.length;
    /** The stamp of what stands at `path`, "" for nothing. */
    const stampOf = (path) => `${stand(group, path)?.ctimeNs ?? ""}`;
    /**
     * `stampOf`, when the snapshot from right before has that as it is, else null. A file with another stamp is read
     * again: the stamp changes too when another name of the same file goes.
     */
    const keptAt = (path) => {
      const st = stand(group, path);
      if (st === null) return "";
      const [entry, was] = [entryOf(group, path, st), kept.get(path)];
      if (entry[0] !== "f" && entry[0] !== "l") return null;
      return was?.[1] === entry[1] && holds(group, path, entry, was) ? entry[3] : null;
    };
    const attempt = (path, count, work) => {
      const did = worked(() => {
        const stamp = keptAt(path);
        if (stamp === null) throw new Error("in no snapshot");
        work(() => stampOf(path) === stamp);
      });
      done[did ? count : "stays"] += 1;
    };
    // A folder nobody may write into takes no change: open to its owner until its own rights are set below.
    const opened = [];
    if (only === undefined)
      for (const [path, [kind, mode]] of now)
        if (kind === "d" && (mode & 0o700) !== 0o700 && worked(() => allow(group, path, 0o700, true)))
          opened.push(path);
    for (const path of remove)
      attempt(path, "gone", (asKept) => {
        const file = raw(reach(group, path));
        if (!asKept()) throw new Error("changed meanwhile");
        unlinkSync(file);
      });
    // Folders made since go once they are empty: one an agent put something into meanwhile stays.
    for (const path of deepestFirst(folders.remove))
      if (worked(() => rmdirSync(raw(reach(group, path))))) done.folders += 1;
    const made = deepestFirst(folders.make)
      .reverse()
      .filter((path) => worked(() => mkdirSync(raw(reach(group, path)), 0o700)));
    for (const path of write)
      attempt(path, hasFile(now, path) ? "back" : "again", (asKept) => writeEntry(group, path, then.get(path), asKept));
    for (const path of modes) {
      const [, mode] = then.get(path);
      // Set already with another name of the same file.
      if ((Number(stand(group, path)?.mode ?? -1) & 0o7777) === mode) done.back += 1;
      else attempt(path, "back", () => allow(group, path, mode, false));
    }
    if (only === undefined) done.folders += made.length;
    const ownRights = new Set(folders.modes);
    for (const path of deepestFirst([...new Set([...made, ...ownRights, ...opened])])) {
      const [, mode] = (then.get(path)?.[0] === "d" ? then : now).get(path);
      if (worked(() => allow(group, path, mode, true)) && ownRights.has(path)) done.folders += 1;
    }
  }

  /**
   * Writes the file or link beside its place first, each piece checked, and then puts it there in one step, unless what
   * stands there changed while it was written (`asKept`).
   */
  function writeEntry(group, path, [kind, mode, , , of], asKept) {
    const file = reach(group, path);
    const fresh = `${parentOf(file)}/.agentbox-${randomBytes(6).toString("hex")}`;
    try {
      if (kind === "l") symlinkSync(raw(of), raw(fresh));
      else {
        const fd = openSync(raw(fresh), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
        try {
          for (const hash of of) {
            const bytes = gunzipSync(readFileSync(partFile(hash)));
            if (hashOf(bytes) !== hash) throw new Broken();
            for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
          }
          fchmodSync(fd, mode);
        } finally {
          closeSync(fd);
        }
      }
      if (!asKept()) throw new Error("changed meanwhile");
      renameSync(raw(fresh), raw(file));
    } catch (error) {
      worked(() => unlinkSync(raw(fresh)));
      throw error;
    }
  }

  // ---- What was asked for ----

  /** Whether `work` went through; what fails leaves what it is for as it is. */
  function worked(work) {
    try {
      work();
      return true;
    } catch {
      return false;
    }
  }

  function run() {
    switch (request.does) {
      case "read":
        return {};
      case "take":
        return take(request.why);
      case "compare":
        return compare(request.id);
      case "restore":
        return restore(request.id, request.groups);
      case "remove":
        for (const id of request.ids) drop(id);
        tidy();
        return {};
      default:
        throw new Refused("failed");
    }
  }

  let done;
  try {
    done = { ok: true, ...run() };
  } catch (error) {
    const why = error instanceof Refused ? error.why : error instanceof Broken ? "broken" : "failed";
    done = { ok: false, why, code: String(errno(error) ?? "") };
    // What was written of one that is none goes, so it takes no space.
    if (isTaking()) worked(tidy);
  }
  leave();
  const shots = heads().map(({ v: _, ...head }) => head);
  return { ...done, shots, used: sizeOf(pieces()) };
}
