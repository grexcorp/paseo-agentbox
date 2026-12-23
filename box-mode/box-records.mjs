// Box mode's setup and the boxes' records (box-mode/setup.sh, `box_records`): which project a box home belongs to, and
// which containers box mode made, told only by the records (`box.json`) in PASEO_HOME and in the folders `off` moved
// aside, whose paths setup itself noted (LIB/handed). Never by anything in a box home: a box writes that. No box mounts
// PASEO_HOME or a folder aside. The records' form is the plugin's own (shared/box-record.ts); each is read strictly: a
// file of yours, below folders that are no links.
//
// Usage: node box-records.mjs left --home <PASEO_HOME> --handed <file>
//   Takes `<container id> <container name>` per line on stdin. Prints `remove <id>` for a container of a box recorded in
//   a folder aside and not as there in PASEO_HOME (no record, or one marked missing, as a creation its name refused
//   leaves), `keep <box>` for every other: it cannot be told, so it stays.
// Usage: node box-records.mjs take --home <PASEO_HOME> --handed <file> --box-homes <folder>
//   Takes the names in the box homes' folder on stdin, one per line, and settles for each whose home it is, in
//   PASEO_HOME's records: the project the folders aside name (`ownerOf`) gets it back; else no record names a project,
//   so the plugin hands the home to none (invariant B29). A record from outside box mode speaks of the home in the data
//   folder, never of this one. Then notes PASEO_HOME's records as settled for that folder (HOMES_FILE).
// Usage: node box-records.mjs mark --home <PASEO_HOME> --handed <file>
//   Takes the containers there are as `left` does, and marks every box PASEO_HOME records without one as missing, so its
//   next start makes it.
// Prints nothing else; an error ends it with 1.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, normalize } from "node:path";
import {
  BOXES_FOLDER,
  BOX_NAME_PATTERN,
  boxRecordText,
  CONTAINER_PREFIX,
  CREATE_MISSING,
  CREATING_FILE,
  DATA_FOLDER,
  NO_BOX,
  parseBoxRecord,
  RECORD_FILE,
} from "../shared/box-record.ts";

/**
 * In PASEO_HOME while box mode is on, and so in the folder `off` moves aside: whether its records say whose the box homes
 * are, and of which box homes' folder. setup.sh writes "pending" with its copy of PASEO_HOME, `take` "settled" and that
 * folder. A folder of an `on` that failed before holds the records from outside box mode. One of an older version has no
 * such file.
 */
const HOMES_FILE = "box-mode-homes";
const settledFor = (boxHomes) => `settled ${boxHomes}\n`;
const RECORD_MAX_BYTES = 64 * 1024;
const uid = process.getuid();

/** `lstat`, or null when nothing is there; any other error throws. */
function stat(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** The boxes' folder in the Paseo home `home`: its path, null when it is not there; throws when it is reached by a link. */
function boxesIn(home) {
  let path = home;
  for (const part of ["", ...DATA_FOLDER.split("/"), BOXES_FOLDER]) {
    path = join(path, part);
    const st = stat(path);
    if (st === null) return null;
    if (!st.isDirectory() || st.uid !== uid) throw new Error("not a folder of yours");
  }
  return path;
}

/** The record of the box `name` in the Paseo home `home`: "none", "unclear" (there, but not one), or the record. */
function recordIn(home, name) {
  let file;
  try {
    const boxes = boxesIn(home);
    if (boxes === null) return "none";
    const box = stat(join(boxes, name));
    if (box === null) return "none";
    if (!box.isDirectory() || box.uid !== uid) return "unclear";
    const path = join(boxes, name, RECORD_FILE);
    if (stat(path) === null) return "none";
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(file);
    if (!st.isFile() || st.uid !== uid || st.size > RECORD_MAX_BYTES) return "unclear";
    const record = parseBoxRecord(readFileSync(file, "utf8"), name);
    if (record === null) return "unclear";
    const { project } = record;
    if (project !== null && (!isAbsolute(project) || normalize(project) !== project || basename(project) !== name))
      return "unclear";
    return record;
  } catch {
    return "unclear";
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** What the folder aside `folder` says of the box homes: `settledFor` a folder, "pending", "older" (nothing), or "gone". */
function homesIn(folder) {
  const st = stat(folder);
  if (st === null || !st.isDirectory() || st.uid !== uid || (st.mode & 0o077) !== 0) return "gone";
  const file = join(folder, HOMES_FILE);
  const said = stat(file);
  if (said === null) return "older";
  if (!said.isFile() || said.uid !== uid || said.size > RECORD_MAX_BYTES) return "pending";
  const text = readFileSync(file, "utf8");
  return text.startsWith("settled ") ? text : "pending";
}

/** The folders `off` moved PASEO_HOME `home` aside to, as noted in `handed`, the newest first. */
function foldersAside(home, handed) {
  let noted;
  try {
    noted = readFileSync(handed, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const start = `${home}-box-mode-`;
  return noted
    .split("\n")
    .filter((line) => line.startsWith(start) && /^\d{4}-\d\d-\d\d-\d{6}-[A-Za-z0-9]{6}$/.test(line.slice(start.length)))
    .sort()
    .reverse()
    .map((folder) => ({ folder, homes: homesIn(folder) }));
}

/** The box names and ids in `lines`, `<container id> <container name>` each; the name "" for another container. */
function containers(lines) {
  return lines.map((line) => {
    const [id = "", container = "", more] = line.split(" ");
    if (more !== undefined || !/^[0-9a-f]{64}$/.test(id)) throw new Error("not a container list");
    const name = container.startsWith(CONTAINER_PREFIX) ? container.slice(CONTAINER_PREFIX.length) : "";
    return { id, name: BOX_NAME_PATTERN.test(name) ? name : "" };
  });
}

/** The creation mark of the box `name` in the Paseo home `home`, "" without one that can be read. */
function markIn(home, name) {
  const file = join(home, DATA_FOLDER, BOXES_FOLDER, name, CREATING_FILE);
  const st = stat(file);
  return st !== null && st.isFile() && st.size <= RECORD_MAX_BYTES ? readFileSync(file, "utf8") : "";
}

function left(home, aside, lines) {
  const folders = aside.filter(({ homes }) => homes !== "pending" && homes !== "gone");
  for (const { id, name } of containers(lines)) {
    const there = name === "" ? [] : folders.map(({ folder }) => recordIn(folder, name)).filter((r) => r !== "none");
    let boxModes = false;
    if (there.length > 0 && !there.includes("unclear")) {
      const now = recordIn(home, name);
      boxModes = now === "none" || (now !== "unclear" && markIn(home, name).startsWith(CREATE_MISSING));
    }
    // A container of another name shows as its id: the name is whatever its maker chose.
    process.stdout.write(boxModes ? `remove ${id}\n` : `keep ${name || id.slice(0, 12)}\n`);
  }
}

/**
 * The record of the box `name` that says whose its home in the folder `boxHomes` is, or null when that cannot be told:
 * every folder aside with a record of it must name the same project. One settled for another box homes' folder speaks of
 * another home, so it counts for nothing. With the newest of the others gone, an older one could name an owner from
 * before the home was made anew, so none is.
 */
function ownerOf(aside, name, boxHomes) {
  const folders = aside.filter(({ homes }) => homes === "older" || homes === "gone" || homes === settledFor(boxHomes));
  if (folders[0]?.homes === "gone") return null;
  const records = folders
    .filter(({ homes }) => homes !== "gone")
    .map(({ folder }) => recordIn(folder, name))
    .filter((record) => record !== "none");
  const [first] = records;
  return first !== undefined &&
    !records.includes("unclear") &&
    records.every(({ project }) => project === first.project)
    ? first
    : null;
}

/** Writes `text` as the new file `file` of the box folder `box` in the Paseo home `home`, over what is there. */
function put(home, box, file, text) {
  if (boxesIn(home) === null || !stat(box)?.isDirectory()) throw new Error("not a folder of yours");
  rmSync(join(box, file), { recursive: true, force: true });
  writeFileSync(join(box, file), text, { mode: 0o600, flag: "wx" });
}

function take(home, aside, names, boxHomes) {
  // The neutral box has no project: its home is no one else's, and the plugin takes it without a record.
  for (const name of names.filter((n) => BOX_NAME_PATTERN.test(n) && n !== NO_BOX)) {
    const owner = ownerOf(aside, name, boxHomes);
    const now = recordIn(home, name);
    const box = join(home, DATA_FOLDER, BOXES_FOLDER, name);
    if (owner === null) {
      if (now === "none") continue;
      if (boxesIn(home) === null || !stat(box)?.isDirectory()) throw new Error("not a folder of yours");
      rmSync(join(box, RECORD_FILE), { recursive: true, force: true });
    } else if (typeof now !== "object" || now.project !== owner.project) {
      mkdirSync(box, { recursive: true, mode: 0o700 });
      // Marked first: a box of another project there now is never started for this one.
      put(home, box, CREATING_FILE, CREATE_MISSING);
      put(home, box, RECORD_FILE, boxRecordText({ ...owner, worktrees: null }));
    }
  }
  rmSync(join(home, HOMES_FILE), { recursive: true, force: true });
  writeFileSync(join(home, HOMES_FILE), settledFor(boxHomes), { mode: 0o600, flag: "wx" });
}

function mark(home, lines) {
  const there = new Set(containers(lines).map(({ name }) => name));
  const boxes = boxesIn(home);
  if (boxes === null) return;
  for (const name of readdirSync(boxes)) {
    if (!BOX_NAME_PATTERN.test(name) || there.has(name) || typeof recordIn(home, name) !== "object") continue;
    if (stat(join(boxes, name, CREATING_FILE)) === null) put(home, join(boxes, name), CREATING_FILE, CREATE_MISSING);
  }
}

const [how, homeFlag, home, handedFlag, handed, ...rest] = process.argv.slice(2);
const [boxHomesFlag, boxHomes] = rest;
if (
  !["left", "take", "mark"].includes(how) ||
  homeFlag !== "--home" ||
  handedFlag !== "--handed" ||
  !handed ||
  (how === "take" ? rest.length !== 2 || boxHomesFlag !== "--box-homes" || !boxHomes : rest.length > 0)
)
  throw new Error("usage");
const aside = foldersAside(home, handed);
const lines = readFileSync(0, "utf8").split("\n").filter(Boolean);
if (how === "left") left(home, aside, lines);
else if (how === "take") take(home, aside, lines, boxHomes);
else mark(home, lines);
