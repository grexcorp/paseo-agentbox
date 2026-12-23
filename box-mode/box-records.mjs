// Box mode's setup and the boxes' records (box-mode/setup.sh, `box_records`): which containers box mode made, and which
// project a box home belongs to. Both are told only by the records (`box.json`) in PASEO_HOME and, for the containers of
// an older version, in the folders `off` moved aside (LIB/handed). Never by anything in a box home: a box writes that.
// No box mounts PASEO_HOME, a folder aside or LIB. The records' form is the plugin's own (shared/box-record.ts); each is
// read strictly: a file of yours, below folders that are no links.
//
// Usage: node box-records.mjs left <PASEO_HOME> <handed>
//   Takes `<container id> <container name>` per line on stdin. Prints `remove <id>` for a container of a box recorded in
//   a folder aside and not as there in PASEO_HOME (no record, or one marked missing, as a creation its name refused
//   leaves), `keep <box>` for every other: it cannot be told, so it stays.
// Usage: node box-records.mjs homes <PASEO_HOME> <box homes' folder>
//   As a round of box mode ends: takes the names in the box homes' folder on stdin, one per line, and prints the owners'
//   file (LIB/homes): the full path of each home PASEO_HOME has a record of, with its project and preview port.
// Usage: node box-records.mjs take <PASEO_HOME> <box homes' folder> <owners' file>
//   As the next round begins: takes the names as `homes` does and settles in PASEO_HOME's records whose each home is:
//   the project the owners' file names; else no record names a project, so the plugin hands the home to none (invariant
//   B29), and its name is printed. A record from outside box mode speaks of the home in the data folder, never of this.
// Usage: node box-records.mjs mark <PASEO_HOME>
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

const RECORD_MAX_BYTES = 64 * 1024;
const OWNERS_MAX_BYTES = 16 * 1024 * 1024;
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

/** The text of the file `path`, which must be a file of yours, no link, of at most `max` bytes; else it throws. */
function textOf(path, max) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(file);
    if (!st.isFile() || st.uid !== uid || st.size > max) throw new Error("not a file of yours");
    return readFileSync(file, "utf8");
  } finally {
    closeSync(file);
  }
}

/** The record in `text` of the box `name`, or null when it is not one, or its project folder is not one of that name. */
function recordOf(text, name) {
  const record = parseBoxRecord(text, name);
  const project = record?.project ?? null;
  if (project !== null && (!isAbsolute(project) || normalize(project) !== project || basename(project) !== name))
    return null;
  return record;
}

/** The record of the box `name` in the Paseo home `home`: "none", "unclear" (there, but not one), or the record. */
function recordIn(home, name) {
  try {
    const boxes = boxesIn(home);
    if (boxes === null) return "none";
    const box = stat(join(boxes, name));
    if (box === null) return "none";
    if (!box.isDirectory() || box.uid !== uid) return "unclear";
    const path = join(boxes, name, RECORD_FILE);
    return stat(path) === null ? "none" : (recordOf(textOf(path, RECORD_MAX_BYTES), name) ?? "unclear");
  } catch {
    return "unclear";
  }
}

/** The folders `off` moved PASEO_HOME `home` aside to, of those still there: noted in `handed`, yours, closed to others. */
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
    .filter((folder) => {
      const st = stat(folder);
      return st !== null && st.isDirectory() && st.uid === uid && (st.mode & 0o077) === 0;
    });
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

function left(lines, home, handed) {
  const aside = foldersAside(home, handed);
  for (const { id, name } of containers(lines)) {
    const there = name === "" ? [] : aside.map((folder) => recordIn(folder, name)).filter((r) => r !== "none");
    let boxModes = false;
    if (there.length > 0 && !there.includes("unclear")) {
      const now = recordIn(home, name);
      boxModes = now === "none" || (now !== "unclear" && markIn(home, name).startsWith(CREATE_MISSING));
    }
    // A container of another name shows as its id: the name is whatever its maker chose.
    process.stdout.write(boxModes ? `remove ${id}\n` : `keep ${name || id.slice(0, 12)}\n`);
  }
}

/** The names in `lines` of homes that belong to a project: the neutral box has none, its home is no one else's. */
const projectHomes = (lines) => lines.filter((name) => BOX_NAME_PATTERN.test(name) && name !== NO_BOX);

function homes(lines, home, boxHomes) {
  const owners = {};
  for (const name of projectHomes(lines)) {
    const record = recordIn(home, name);
    if (typeof record === "object") owners[join(boxHomes, name)] = { project: record.project, port: record.port };
  }
  process.stdout.write(`${JSON.stringify(owners)}\n`);
}

/** What the owners' file `path` says, by a home's path; nothing when it is not there or not one. */
function ownersIn(path) {
  try {
    const owners = JSON.parse(textOf(path, OWNERS_MAX_BYTES));
    return new Map(typeof owners === "object" && owners !== null ? Object.entries(owners) : []);
  } catch {
    return new Map();
  }
}

/** Writes `text` as the new file `file` of the box folder `box` in the Paseo home `home`, over what is there. */
function put(home, box, file, text) {
  if (boxesIn(home) === null || !stat(box)?.isDirectory()) throw new Error("not a folder of yours");
  rmSync(join(box, file), { recursive: true, force: true });
  writeFileSync(join(box, file), text, { mode: 0o600, flag: "wx" });
}

function take(lines, home, boxHomes, ownersFile) {
  const owners = ownersIn(ownersFile);
  for (const name of projectHomes(lines)) {
    const said = owners.get(join(boxHomes, name));
    const owner = said === undefined ? null : recordOf(JSON.stringify(said), name);
    const now = recordIn(home, name);
    const box = join(home, DATA_FOLDER, BOXES_FOLDER, name);
    if (owner === null) {
      process.stdout.write(`${name}\n`);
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
}

function mark(lines, home) {
  const there = new Set(containers(lines).map(({ name }) => name));
  const boxes = boxesIn(home);
  if (boxes === null) return;
  for (const name of readdirSync(boxes)) {
    if (!BOX_NAME_PATTERN.test(name) || there.has(name) || typeof recordIn(home, name) !== "object") continue;
    if (stat(join(boxes, name, CREATING_FILE)) === null) put(home, join(boxes, name), CREATING_FILE, CREATE_MISSING);
  }
}

const [how, ...args] = process.argv.slice(2);
const step = { left, homes, take, mark }[how];
if (step === undefined || args.length !== step.length - 1 || args.includes("")) throw new Error("usage");
step(readFileSync(0, "utf8").split("\n").filter(Boolean), ...args);
