// Box mode's setup and the boxes' records (box-mode/setup.sh, `box_records`): which project a box home belongs to, and
// which containers box mode made, told only by the records (`box.json`) in PASEO_HOME and in the folders `off` moved
// aside, whose paths setup itself noted (LIB/handed). Never by anything in a box home: a box writes that. No box mounts
// PASEO_HOME or a folder aside. The records' form is the plugin's own (shared/box-record.ts); each is read strictly: a
// file of yours, below folders that are no links.
//
// Usage: node box-records.mjs left --home <PASEO_HOME> --handed <file>
//   Takes `<container id> <container name>` per line on stdin. Prints `remove <id>` for a container of a box recorded in
//   a folder aside and in no way in PASEO_HOME, `keep <box>` for every other: it cannot be told, so it stays.
// Usage: node box-records.mjs take --home <PASEO_HOME> --handed <file>
//   Takes the names in the box homes' folder on stdin, one per line, and settles for each whose home it is, in
//   PASEO_HOME's records: the project every folder aside that has a record of the box agrees on gets it back; else no
//   record names a project, so the plugin hands the home to none (invariant B29). A record from outside box mode speaks
//   of the home in the data folder, never of this one.
// Prints nothing else; an error ends it with 1.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, normalize } from "node:path";
import {
  BOXES_FOLDER,
  BOX_NAME_PATTERN,
  boxRecordText,
  CREATE_MISSING,
  CREATING_FILE,
  DATA_FOLDER,
  NO_BOX,
  parseBoxRecord,
  RECORD_FILE,
} from "../shared/box-record.ts";

const CONTAINER_PREFIX = "paseo-agentbox-";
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

function left(home, aside, lines) {
  for (const line of lines) {
    const [id = "", container = "", more] = line.split(" ");
    const name = container.startsWith(CONTAINER_PREFIX) ? container.slice(CONTAINER_PREFIX.length) : "";
    if (more !== undefined || !/^[0-9a-f]{64}$/.test(id)) throw new Error("not a container list");
    const isBox = BOX_NAME_PATTERN.test(name);
    const there = isBox ? aside.map((folder) => recordIn(folder, name)).filter((record) => record !== "none") : [];
    const boxModes = there.length > 0 && !there.includes("unclear") && recordIn(home, name) === "none";
    // A container of another name shows as its id: the name is whatever its maker chose.
    process.stdout.write(boxModes ? `remove ${id}\n` : `keep ${isBox ? name : id.slice(0, 12)}\n`);
  }
}

function take(home, aside, names) {
  // The neutral box has no project: its home is no one else's, and the plugin takes it without a record.
  for (const name of names.filter((n) => BOX_NAME_PATTERN.test(n) && n !== NO_BOX)) {
    const there = aside.map((folder) => recordIn(folder, name)).filter((record) => record !== "none");
    const record = there.at(-1);
    const agreed =
      record !== undefined && !there.includes("unclear") && there.every(({ project }) => project === record.project);
    const now = recordIn(home, name);
    if (agreed && typeof now === "object" && now.project === record.project) continue;
    if (!agreed && now === "none") continue;
    const box = join(home, DATA_FOLDER, BOXES_FOLDER, name);
    if (!agreed) {
      if (boxesIn(home) === null || !stat(box).isDirectory()) throw new Error("not a folder of yours");
      rmSync(join(box, RECORD_FILE), { recursive: true, force: true });
      continue;
    }
    mkdirSync(box, { recursive: true, mode: 0o700 });
    if (boxesIn(home) === null || !stat(box).isDirectory()) throw new Error("not a folder of yours");
    // The box itself is gone: the mark has the first start in its project make it, on the home kept.
    for (const [file, text] of [
      [CREATING_FILE, CREATE_MISSING],
      [RECORD_FILE, boxRecordText({ ...record, worktrees: null })],
    ]) {
      rmSync(join(box, file), { recursive: true, force: true });
      writeFileSync(join(box, file), text, { mode: 0o600, flag: "wx" });
    }
  }
}

const [how, homeFlag, home, handedFlag, handed, ...rest] = process.argv.slice(2);
if (!["left", "take"].includes(how) || homeFlag !== "--home" || handedFlag !== "--handed" || !handed || rest.length > 0)
  throw new Error("usage");
const aside = foldersAside(home, handed).sort();
const lines = readFileSync(0, "utf8").split("\n").filter(Boolean);
if (how === "left") left(home, aside, lines);
else take(home, aside, lines);
