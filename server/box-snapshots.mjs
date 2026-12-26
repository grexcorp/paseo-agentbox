// The snapshots of one box (invariant B46): takes one of the box's folders, says what bringing one back would change,
// brings it back, and keeps their number and size within bounds. It runs as a program of its own in a throwaway
// container (`SNAPSHOTS_PROGRAM` in server/podman-boxes.ts) that has the box's folders and the box's store and nothing
// else, as the box's user: whatever a link in those folders points to is the container's own, never the host's.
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

function lstat(path) {
  try {
    return lstatSync(raw(path), { bigint: true });
  } catch {
    return null;
  }
}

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
      writeSync(fd, bytes);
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

  /** The pieces there are, by hash with their size. */
  function pieces() {
    const have = new Map();
    for (const start of readdirSync(folder("parts")))
      for (const rest of readdirSync(folder(`parts/${start}`)))
        have.set(start + rest, statSync(folder(`parts/${start}/${rest}`)).size);
    return have;
  }

  const listsSize = () =>
    readdirSync(folder("lists")).reduce((all, name) => all + statSync(folder(`lists/${name}`)).size, 0);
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

  /** The groups of the box now: its project folder, each of its worktrees, and its chats. */
  function groupsNow() {
    const groups = new Map();
    for (const { place, at, only } of request.places) {
      if (place !== "worktrees") groups.set(place, { at, only });
      else
        for (const name of namesIn(at) ?? [])
          if (WORKTREE.test(name) && lstat(within(at, name))?.isDirectory())
            groups.set(`worktree/${name}`, { at: within(at, name) });
    }
    return groups;
  }

  /** Where the group `name` of a snapshot stands in the box, also when it is not there now; null for one of no place. */
  function placeOf(name) {
    const [place, worktree] = name.split("/");
    const found = request.places.find((one) => one.place === (worktree === undefined ? place : "worktrees"));
    if (found === undefined) return null;
    return worktree === undefined ? { at: found.at, only: found.only } : { at: within(found.at, worktree) };
  }

  function namesIn(path) {
    try {
      return readdirSync(raw(path), { encoding: "latin1" });
    } catch {
      return null;
    }
  }

  /** Whether a folder with these `names` is one a command makes again: a Python environment, or a tagged cache. */
  function madeAgain(path, names) {
    if (names.includes("pyvenv.cfg")) return true;
    if (!names.includes("CACHEDIR.TAG") || !lstat(within(path, "CACHEDIR.TAG"))?.isFile()) return false;
    try {
      return readFileSync(raw(within(path, "CACHEDIR.TAG")), "latin1").startsWith(CACHE_TAG);
    } catch {
      return false;
    }
  }

  let counted = 0;

  /**
   * What lies in the group's folder now, by path: `f` a file, without its pieces, `d` a folder, `l` a link, and `x` what
   * a snapshot leaves out, with why. Never through a link.
   */
  function walk({ at, only }) {
    const found = new Map();
    const left = (path, why) => found.set(path, ["x", 0, 0, "", why]);
    const look = (path, name) => {
      if (++counted > request.entriesMax && bounded) throw new Refused("many");
      if (counted % 256 === 0) inTime();
      const st = lstat(within(at, path));
      if (st === null) return;
      const mode = Number(st.mode) & 0o7777;
      const stamp = `${st.ctimeNs}`;
      if (st.isFile()) {
        if (st.size > request.fileMax) left(path, "big");
        else found.set(path, ["f", mode, Number(st.size), stamp, null]);
      } else if (st.isSymbolicLink()) {
        try {
          found.set(path, ["l", 0, 0, stamp, readlinkSync(raw(within(at, path)), { encoding: "latin1" })]);
        } catch {
          left(path, "unread");
        }
      } else if (!st.isDirectory()) left(path, "other");
      else if (only === undefined && (name === ".git" || MADE_AGAIN.has(name))) left(path, "again");
      else {
        const names = namesIn(within(at, path));
        if (names === null) return left(path, "unread");
        if (only === undefined && madeAgain(within(at, path), names)) return left(path, "again");
        found.set(path, ["d", mode, 0, "", null]);
        open.push([path, names]);
      }
    };
    const open = [];
    if (only === undefined) {
      const names = namesIn(at);
      if (names === null) throw new Refused("unread");
      open.push(["", names]);
    } else
      for (const path of only) {
        const steps = path.split("/");
        steps.slice(0, -1).forEach((_, i) => found.set(steps.slice(0, i + 1).join("/"), ["d", 0o755, 0, "", null]));
        look(path, steps.at(-1));
      }
    for (let next = open.pop(); next !== undefined; next = open.pop())
      for (const name of next[1]) look(next[0] === "" ? name : `${next[0]}/${name}`, name);
    return found;
  }

  const buffer = Buffer.allocUnsafe(PART);
  const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

  /** The file's pieces, each handed to `each` by its hash; null when it can't be read, or is a larger one by now. */
  function read(path, each = () => undefined) {
    let fd;
    try {
      fd = openSync(raw(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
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

    const groups = new Map([...groupsNow()].map(([name, group]) => [name, { ...group, entries: walk(group) }]));
    const listed = () => new Map([...groups].map(([name, { entries }]) => [name, entries]));
    let [added, looked] = [0, 0];
    /** The pieces that did not fit, by their size, once one did not, or the limit was set lower: the rest is only counted. */
    let over = used > request.limit ? new Map() : null;
    const put = (hash, bytes) => {
      if (have.has(hash) || over?.has(hash)) return;
      const packed = gzipSync(bytes, { level: 1 });
      if (over === null && used + packed.length > request.limit) over = new Map();
      if (over !== null) return void over.set(hash, packed.length);
      if ((looked += packed.length) > LOOK) {
        looked = 0;
        if (free() < request.freeMin) throw new Refused("disk");
      }
      const file = partFile(hash);
      mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
      const fresh = folder("fresh");
      writeFileSync(fresh, packed, { mode: 0o600 });
      renameSync(fresh, file);
      have.set(hash, packed.length);
      used += packed.length;
      added += packed.length;
    };
    const fill = (wanted) => {
      for (const [name, { at, entries }] of groups)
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
          const now = read(within(at, path), put);
          if (now === null) entries.set(path, ["x", 0, 0, "", lstat(within(at, path)) === null ? "gone" : "unread"]);
          else [entry[2], entry[3], entry[4]] = [now.size, now.stamp, now.parts];
        }
      // A file that went away meanwhile is none.
      for (const { entries } of groups.values())
        for (const [path, entry] of entries) if (entry[0] === "x" && entry[4] === "gone") entries.delete(path);
    };
    fill(() => true);
    if (over !== null) {
      // Older ones make room, but only when that is enough: else each stays, and the new one is none.
      makeRoom(there, listed(), have, used + [...over.values()].reduce((all, size) => all + size, 0), keep);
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
    writeWhole(listFile(id), list);
    sync();
    const head = { v: 1, id, at: began, why, files, bytes, added: added + list.length, big, unread };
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
  function makeRoom(there, taking, have, need, keep) {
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
      need -= statSync(listFile(id)).size;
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

  const isLeft = (entries, path) => {
    for (let at = path; at !== ""; at = parentOf(at)) if (entries.get(at)?.[0] === "x") return true;
    return false;
  };

  /** Whether the file or link `path` of the group holds now what `then` says; `known` are entries read before. */
  function holds(at, path, entry, then, known) {
    if (then === undefined || then[0] !== entry[0]) return false;
    if (entry[0] === "l") return then[4] === entry[4];
    if (then[2] !== entry[2]) return false;
    for (const one of [then, known])
      if (one?.[0] === "f" && one[3] !== "" && one[3] === entry[3] && one[2] === entry[2])
        return `${one[4]}` === `${then[4]}`;
    return `${read(within(at, path))?.parts}` === `${then[4]}`;
  }

  /** What bringing the group back to `then` takes: which files and links to remove and to write, and what stays. */
  function plan({ at, only }, then, now, known) {
    const [remove, write, modes, stays] = [[], [], [], []];
    if (only === undefined)
      for (const [path, entry] of now) {
        if (entry[0] === "d" || entry[0] === "x" || isLeft(then, path)) continue;
        const its = then.get(path);
        if (its === undefined || its[0] === "d") remove.push(path);
      }
    for (const [path, entry] of then) {
      if (entry[0] !== "f" && entry[0] !== "l") continue;
      if (counted++ % 256 === 0) inTime();
      const its = now.get(path);
      if (isLeft(now, path)) stays.push(path);
      else if (its === undefined || its[0] === "d") write.push(path);
      else if (only !== undefined) continue;
      else if (!holds(at, path, its, entry, known?.get(path))) write.push(path);
      else if (entry[0] === "f" && entry[1] !== its[1]) modes.push(path);
    }
    return { remove, write, modes, stays };
  }

  const isThere = (at) => lstat(at)?.isDirectory() === true;

  function compare(id) {
    const then = load(id);
    const last = newestOf(heads());
    const groups = [];
    for (const [name, entries] of then) {
      const place = placeOf(name);
      if (place === null) continue;
      const now = isThere(place.at) ? walk(place) : new Map();
      const { remove, write, modes, stays } = plan(place, entries, now, last.get(name));
      const again = write.filter((path) => !now.has(path)).length;
      groups.push({ name, back: write.length - again + modes.length, gone: remove.length, again, stays: stays.length });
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
    const done = { back: 0, gone: 0, again: 0, stays: 0 };
    for (const name of names) {
      const [place, entries, kept] = [placeOf(name), then.get(name), before.get(name) ?? new Map()];
      if (place === null || entries === undefined) continue;
      restoreGroup(place, entries, kept, done);
    }
    sync();
    return { saved, done };
  }

  function restoreGroup(place, then, kept, done) {
    const { at, only } = place;
    if (!isThere(at)) mkdirSync(raw(at), { recursive: true });
    const now = walk(place);
    const { remove, write, modes, stays } = plan(place, then, now, kept);
    done.stays += stays.length;
    /** Whether what stands at `path` is as it was looked at, and in the snapshot from right before. */
    const isKept = (path) => {
      const entry = now.get(path);
      const st = lstat(within(at, path));
      if (entry === undefined) return st === null;
      return st !== null && `${st.ctimeNs}` === entry[3] && holds(at, path, entry, kept.get(path));
    };
    const attempt = (path, count, work) => {
      try {
        if (isKept(path)) {
          work(within(at, path));
          done[count] += 1;
          return;
        }
      } catch {
        // It stays as it is.
      }
      done.stays += 1;
    };
    const folders = (entries) => [...entries].filter(([, entry]) => entry[0] === "d").map(([path]) => path);
    // A folder nobody may write into takes no change: open to its owner until its own rights are set below.
    const opened = folders(now).filter((path) => (now.get(path)[1] & 0o700) !== 0o700);
    if (only === undefined) for (const path of opened) quietly(() => chmodSync(raw(within(at, path)), 0o700));
    for (const path of remove) attempt(path, "gone", (file) => unlinkSync(raw(file)));
    // Folders made since go once they are empty: one that holds what no snapshot has stays.
    if (only === undefined)
      for (const path of deepestFirst(folders(now).filter((dir) => then.get(dir)?.[0] !== "d" && !isLeft(then, dir))))
        quietly(() => rmdirSync(raw(within(at, path))));
    const made = [];
    for (const path of deepestFirst(folders(then)).reverse())
      quietly(() => {
        mkdirSync(raw(within(at, path)), 0o700);
        made.push(path);
      });
    for (const path of write)
      attempt(path, now.has(path) && now.get(path)[0] !== "d" ? "back" : "again", (file) =>
        writeEntry(file, then.get(path)),
      );
    for (const path of modes) attempt(path, "back", (file) => chmodSync(raw(file), then.get(path)[1]));
    for (const path of deepestFirst(folders(then)))
      if (only === undefined ? then.get(path)[1] !== now.get(path)?.[1] || opened.includes(path) : made.includes(path))
        quietly(() => chmodSync(raw(within(at, path)), then.get(path)[1]));
  }

  /** Writes the file or link beside its place first, each piece checked, and then puts it there in one step. */
  function writeEntry(file, [kind, mode, , , of]) {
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
      renameSync(raw(fresh), raw(file));
    } catch (error) {
      quietly(() => unlinkSync(raw(fresh)));
      throw error;
    }
  }

  // ---- What was asked for ----

  function quietly(work) {
    try {
      work();
    } catch {
      // What it was for says itself how it went.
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
    if (isTaking()) quietly(tidy);
  }
  const shots = heads().map(({ v: _, ...head }) => head);
  return { ...done, shots, used: sizeOf(pieces()) };
}
