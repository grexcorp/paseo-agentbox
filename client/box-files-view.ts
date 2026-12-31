import type { z } from "zod";
import { NO_BOX } from "../shared/box-actions";
import {
  FILE_LIMITS_MB,
  type FileLimitMb,
  mbBytes,
  type FileEntry,
  type fileListRpc,
  type filePlacesRpc,
  type FileKind,
  type FilePlace,
  type FileRefusal,
  FILES_LISTED_MAX,
  isNewName,
  type NotWhole,
} from "../shared/box-files";
import { boxesForProjects, boxNameOf } from "../shared/boxes";
import { oneLine } from "../shared/one-line";
import { BOX_TEXTS } from "./boxes-texts";
import { DOWNLOADS_MAX, leavesOf, type EachEnded, type Marked, type Tree } from "./box-files-transfer";
import { yearClock } from "./clock";
import { count } from "./count";
import type { Known } from "./known";
import { asWritten, quoted } from "./ui-texts";

/*
 * What the Files screen (`client/box-files-screen.tsx`) says and shows of the files in one box, without React: the
 * places, a folder's rows, its dialogs, and what became of a press. Names come from the box: they are shown on one line
 * (`shown`), so none reads as something else, and go back to the box as they came.
 */

/** The screen's ID; the Boxes tab opens it with the box's name as its one parameter. */
export const FILES_SCREEN = "files";
/** The ID of the same as a tab of a workspace. */
export const FILES_PANEL = "box-files";

type Places = z.output<typeof filePlacesRpc.output>;
type Listing = z.output<typeof fileListRpc.output>;

/** Where the screen stands: a place of the box and the names from it to a folder; null before a place is chosen. */
export interface At {
  place: FilePlace;
  path: readonly string[];
}

/** An entry something is done to: where it is, and what it was when it was shown. */
export interface Target {
  at: At;
  kind: FileKind;
}

/** What the dialog that asks for a name says. */
export interface NameTexts {
  title: string;
  label: string;
  confirm: string;
  working: string;
}

/** Things as a sentence names them: one by its name, several by how many they are. */
const these = (things: readonly { name: string }[], one = "entry", many = "entries"): string =>
  things.length === 1 ? quoted(shown(things[0]!.name)) : count(things.length, one, many);

export const FILES_TEXTS = {
  title: (box: string) =>
    box === "" ? BOX_TEXTS.files : `${BOX_TEXTS.files} of ${box === NO_BOX ? "the shared box" : box}`,
  /** The tab's name, as Paseo's own beside it is called Files. */
  panel: "Box files",
  /** Why a workspace's tab shows no box. */
  noBoxHere: {
    noProject: "This workspace belongs to no project, so it has no box.",
    noName: "This project has no box, as its folder name can't be a box name.",
    ambiguous: `${BOX_TEXTS.ambiguous}.`,
    notMade: "This project has no box yet. Create it in Boxes.",
  },
  noPodman: "Podman didn't answer. Boxes says why.",
  folders: "Folders",
  places: { project: "Project folder", worktrees: "Worktrees", home: "Home" } satisfies Record<FilePlace, string>,
  up: (name: string) => `Up to ${name}`,
  upToPlaces: "All folders",
  here: "This folder",
  upload: "Upload…",
  uploadFolder: "Upload Folder…",
  dropHere: "Drop to upload here",
  newFolder: "New Folder…",
  download: "Download",
  rename: "Rename…",
  remove: "Delete…",
  cancel: "Cancel",
  select: "Select",
  selectAll: "Select All",
  selectNone: "Select None",
  done: "Done",
  marked: (n: number) => (n === 0 ? "Nothing selected" : `${n} selected`),
  move: "Move",
  moveHere: "Move Here",
  pack: "Compress…",
  carried: (entries: readonly Marked[]) => `Move ${these(entries)}`,
  from: "From",
  carriedTo: {
    open: "Open the folder to move to",
    otherPlace: (name: string) => `Only within ${name}`,
    itself: "Not into itself",
  },
  link: "Link, not followed",
  other: "Neither a file nor a folder",
  empty: "Nothing in here yet",
  emptyText: "Drag files and folders here to upload them",
  moreTitle: (n: number) => `${n} more`,
  moreText: `Only the first ${FILES_LISTED_MAX} entries are listed`,
  unnamable: (n: number) => `${count(n, "entry", "entries")} can't be shown`,
  unnamableText: "The name isn't readable text; use a terminal in the box",
  kept: "Claude's and Codex's own files",
  keptText: "Not shown, as their logins and chats are among them",
  noTransfer: "No upload or download in this app",
  noTransferText: "Open Paseo in a browser for them",
  unread: "The box didn't answer.",
  notSaved: "This app couldn't save it.",
  notRead: "This device didn't let it be read.",
  /** What goes on before folders are uploaded, and its word in the row. */
  reading: { title: "Reading the folders", now: "Reading" },
  lookingUp: "Checking what is there already",
  files: (n: number) => count(n, "file"),
  uploading: (name: string) => `Uploading ${name}`,
  downloading: "Downloading",
  deleting: "Deleting",
  progress: (percent: number) => `${percent}%`,
  /** While a part of an upload gets no answer, and is sent again until one comes. */
  waits: "No answer yet, trying again",
  /** One of several files, after its name. */
  nth: (nth: number, of: number) => `${nth} of ${of}`,
  /** Why what is marked can't be downloaded, in place of the folder's path. */
  notDownloaded: {
    folders: "Compress…, then download the archive",
    many: `Over ${DOWNLOADS_MAX} files: Compress…, then download the archive`,
    others: "Sockets, pipes and devices can't be downloaded",
  },
  /**
   * After any download: a browser may ask, or refuse, from the second file since the page was loaded on. Until it is
   * allowed there, it holds back every later one, one alone too, and tells the page nothing of it.
   */
  ifMissing: "If a file handed over is missing, allow several downloads for Paseo and press Download again.",
  newFolderDialog: {
    title: "Create a Folder",
    label: "Name",
    confirm: "Create",
    working: "Creating…",
  } satisfies NameTexts,
  renameDialog: (name: string): NameTexts => ({
    title: `Rename ${quoted(name)}`,
    label: "New name",
    confirm: "Rename",
    working: "Renaming…",
  }),
  packDialog: (entries: readonly Marked[]): NameTexts => ({
    title: entries.length === 1 ? `Compress ${quoted(shown(entries[0]!.name))}` : "Compress the Selection",
    label: "Name of the archive",
    confirm: "Compress",
    working: "Compressing…",
  }),
  /** What stands after *Compress…* when the archive lacks something. */
  packed: (name: string) => `Compressed into ${quoted(shown(name))}.`,
  notWhole: {
    socket: "Not in it, as sockets can't be compressed",
    gone: "Not in it, as no longer there",
    changed: "Changed meanwhile, so perhaps not whole in it",
  } satisfies Record<NotWhole["why"], string>,
  removeDialog: {
    title: (entries: readonly Marked[]) =>
      entries.length === 1 ? `Delete ${quoted(shown(entries[0]!.name))}?` : "Delete the Selection?",
    file: "The file is gone for good.",
    folder: "The folder and everything in it are gone for good.",
    link: "The link is gone for good. What it points to stays.",
    several: (n: number) => `${n} entries are gone for good, folders with everything in them.`,
    names: "Deleted",
    confirm: "Delete",
  },
  largeDialog: {
    title: "Upload Large Folders",
    text: "These folders often hold thousands of small files. Leave them out, or upload them too.",
    names: "Folders",
    all: "Upload All",
    leave: "Leave Out",
  },
  replaceDialog: {
    title: (names: readonly string[]) =>
      names.length === 1 ? `Replace ${quoted(shown(names[0]!))}?` : "Replace These Files?",
    text: (names: readonly string[]) =>
      names.length === 1
        ? "A file with this name is there already. What it holds now is gone for good."
        : "Files with these names are there already. What they hold now is gone for good.",
    names: "Replaced",
    confirm: "Replace",
  },
} as const;

const UNITS = ["KB", "MB", "GB", "TB"] as const;

/** A size as people read it, in steps of 1024 and rounded down, with one decimal below 10. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return count(bytes, "byte");
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? Math.floor(value * 10) / 10 : Math.floor(value)} ${UNITS[unit]!}`;
}

/** What the largest file can be set to, as the boxes' settings offer it. */
export const FILE_LIMIT_OPTIONS = FILE_LIMITS_MB.map((mb) => ({ label: sizeText(mbBytes(mb)), value: String(mb) }));
/** The choice behind `value`, none for a value that is none. */
export const fileLimitIn = (value: string): FileLimitMb | undefined =>
  FILE_LIMITS_MB.find((mb) => String(mb) === value);

/** Why nothing was done, or not all of it, each one or two sentences. */
export const REFUSAL_TEXTS: Readonly<Record<FileRefusal, string>> = {
  noBox: "This box or folder isn't there any more.",
  notRunning: "The box isn't running. Start it in Boxes.",
  gone: "It isn't there any more.",
  otherKind: "It isn't a plain file or folder, or a link leads to it.",
  denied: "The box's own user isn't allowed to do that there.",
  exists: "Something with this name is there already.",
  changed: "It changed meanwhile. Look at it again first.",
  tooBig: `It's over the limit: ${quoted(BOX_TEXTS.settings.fileLimit)} in the settings of Boxes.`,
  full: "There is no room left on the disk.",
  kept: "Claude's and Codex's own files stay as they are.",
  badName: "This name can't be used.",
  otherDisk: "It lies on another disk. Move it in a terminal of the box.",
  intoItself: "A folder can't go into itself.",
  partly: "Something in it can't be deleted. The rest of it may be gone.",
  tooMuch: "It's too much to compress here. Use a terminal in the box.",
  late: "It took too long and may be half done. Look at it again.",
  failed: "It didn't work. The daemon log says why.",
};

/** A name of the box as a row or a sentence shows it: on one line, or as its code would look when nothing is left. */
export function shown(name: string): string {
  const line = oneLine(name);
  return line === "" ? "(blank name)" : line;
}

/** The name a downloaded file is offered under: one the reader sees as it is and no system reads as a path. */
export function downloadName(name: string): string {
  const plain = oneLine(name).replace(/[\\/:*?"<>|]/g, "_");
  return plain === "" || /^\.+$/.test(plain) ? "download" : plain;
}

/** The name of the folder the screen stands in. */
export const folderName = ({ place, path }: At): string => {
  const last = path.at(-1);
  return last === undefined ? FILES_TEXTS.places[place] : asWritten(shown(last));
};

/** Where a folder is, from its place on. */
export const pathText = ({ place, path }: At): string => [FILES_TEXTS.places[place], ...path.map(shown)].join(" / ");

/** Where *Up* leads: the folder above, or the places. */
export const above = ({ place, path }: At): At | null =>
  path.length === 0 ? null : { place, path: path.slice(0, -1) };

export const into = ({ place, path }: At, name: string): At => ({ place, path: [...path, name] });

/** A row of the list; `opens` leads into a folder, else the row opens with what can be done with the entry. */
export interface EntryRow {
  key: string;
  icon: string;
  title: string;
  text: string;
  target: Target;
  opens: boolean;
  /** Whether it can be downloaded: a file, where the app can save one. */
  downloads: boolean;
}

/** A row that says something of the list itself. */
export interface SaidRow {
  key: string;
  title: string;
  text: string | null;
}

/** Why nothing of a box is shown; `boxes`: whether the Boxes tab is where to go on. */
type Unshown = { state: "refused"; why: string; boxes: boolean };

/** What the screen shows of a place or a folder: being read, why not, or its rows. */
export type FilesView<Row> = { state: "reading" } | Unshown | { state: "read"; rows: Row[]; said: SaidRow[] };

export interface PlaceRow {
  key: FilePlace;
  title: string;
  text: string;
}

/** Whether nothing is shown until something is done in the Boxes tab. */
const needsBox = (why: FileRefusal): boolean => why === "noBox" || why === "notRunning";
/** How often is asked again while the box has to be made or started first, which this screen doesn't hear of. */
const BOX_AGAIN_MS = 15_000;
/** When a read with the answer `last` is asked again by itself; `places`: one of the places, which fails only without Podman. */
export const boxAgainMs = (
  last: { ok: true } | { ok: false; why: FileRefusal } | undefined,
  places = false,
): number | false =>
  last?.ok === false && (needsBox(last.why) || (places && last.why === "failed")) ? BOX_AGAIN_MS : false;

/**
 * The box whose files a workspace's tab shows: that of its project, found by the projects as everywhere
 * (`boxesForProjects`); whether it is there says the box itself. Else why there is none, or null while the project isn't known.
 */
export function boxToShow(
  projects: ReadonlyArray<{ id: string; rootPath: string }>,
  projectId: string | null,
): { box: string; why: null } | { box: null; why: string } | null {
  const T = FILES_TEXTS.noBoxHere;
  if (projectId === null) return { box: null, why: T.noProject };
  const project = projects.find(({ id }) => id === projectId);
  if (project === undefined) return null;
  const { kind } = boxesForProjects(projects, []).projects.find(({ id }) => id === projectId)!.match;
  if (kind === "ambiguous") return { box: null, why: T.ambiguous };
  const box = boxNameOf(project.rootPath);
  return box === null ? { box: null, why: T.noName } : { box, why: null };
}

/** Where the folder `folder` of the host lies in a box with these `places`; null where none of them holds it. */
export function beginAt(places: ReadonlyArray<{ place: FilePlace; folder: string }>, folder: string): At | null {
  const names = (path: string) => path.split("/").filter((name) => name !== "");
  const wanted = names(folder);
  const holds = places
    // The box's own home is no folder of the host, whatever it is called.
    .filter(({ place }) => place !== "home")
    .map(({ place, folder }) => ({ place, base: names(folder) }))
    .filter(({ base }) => base.every((name, i) => name === wanted[i]))
    // The nearest, should one lie in the other.
    .sort((a, b) => b.base.length - a.base.length)[0];
  return holds === undefined ? null : { place: holds.place, path: wanted.slice(holds.base.length) };
}

/** The answer behind a read: its refusal's words, or the answer itself. */
function answered<T extends { ok: boolean }>(
  read: Known<T | { ok: false; why: FileRefusal }>,
): { state: "reading" } | Unshown | { state: "read"; value: Extract<T, { ok: true }> } {
  if (read.state === "reading") return read;
  if (read.state === "failed") return { state: "refused", why: FILES_TEXTS.unread, boxes: false };
  const { value } = read;
  if (!value.ok) {
    const { why } = value as { why: FileRefusal };
    return { state: "refused", why: REFUSAL_TEXTS[why], boxes: needsBox(why) };
  }
  return { state: "read", value: value as Extract<T, { ok: true }> };
}

/** The box's places; `ofProject`: whether it was found by a project, so one that isn't there may not be made yet. */
export function placesView(read: Known<Places>, ofProject = false): FilesView<PlaceRow> {
  const answer = answered(read);
  const why = read.state === "read" && !read.value.ok ? read.value.why : null;
  if (why === "failed") return { state: "refused", why: FILES_TEXTS.noPodman, boxes: true };
  if (ofProject && why === "noBox") return { state: "refused", why: FILES_TEXTS.noBoxHere.notMade, boxes: true };
  if (answer.state !== "read") return answer;
  const rows = answer.value.places.map(({ place, folder }) => ({
    key: place,
    title: FILES_TEXTS.places[place],
    text: folder,
  }));
  return { state: "read", rows, said: [] };
}

const ICONS: Readonly<Record<FileKind, string>> = { folder: "Folder", file: "File", link: "Link", other: "File" };

function entryText({ kind, size, at }: FileEntry): string {
  if (kind === "link") return FILES_TEXTS.link;
  if (kind === "other") return FILES_TEXTS.other;
  return kind === "folder" ? yearClock(at) : `${sizeText(size)} · ${yearClock(at)}`;
}

/** A folder's rows; `transfers`: whether this app can save and pick files (the browser and the desktop app). */
export function folderView(read: Known<Listing>, at: At, transfers: boolean): FilesView<EntryRow> {
  const answer = answered(read);
  if (answer.state !== "read") return answer;
  const { entries, more, unnamable, kept } = answer.value;
  const said: (SaidRow | false)[] = [
    entries.length + more + unnamable + kept === 0 && {
      key: "empty",
      title: FILES_TEXTS.empty,
      text: transfers ? FILES_TEXTS.emptyText : null,
    },
    more > 0 && { key: "more", title: FILES_TEXTS.moreTitle(more), text: FILES_TEXTS.moreText },
    unnamable > 0 && {
      key: "unnamable",
      title: FILES_TEXTS.unnamable(unnamable),
      text: FILES_TEXTS.unnamableText,
    },
    kept > 0 && { key: "kept", title: FILES_TEXTS.kept, text: FILES_TEXTS.keptText },
    !transfers && { key: "noTransfer", title: FILES_TEXTS.noTransfer, text: FILES_TEXTS.noTransferText },
  ];
  return {
    state: "read",
    rows: entries.map((entry) => ({
      key: `entry:${entry.name}`,
      icon: ICONS[entry.kind],
      title: asWritten(shown(entry.name)),
      text: entryText(entry),
      target: { at: into(at, entry.name), kind: entry.kind },
      opens: entry.kind === "folder",
      downloads: transfers && entry.kind === "file",
    })),
    said: said.filter((row) => row !== false),
  };
}

/** Why `name` can't be the new name of something here, null when it can be tried. */
export const nameRefusal = (name: string): string | null => (isNewName(name) ? null : REFUSAL_TEXTS.badName);

/** Which of the files picked for upload would take the place of one that is listed. */
export function replaced(picked: readonly { name: string }[], entries: readonly EntryRow[]): string[] {
  const files = new Set(entries.flatMap(({ target }) => (target.kind === "file" ? [target.at.path.at(-1)!] : [])));
  return picked.map(({ name }) => name).filter((name) => files.has(name));
}

/** What was picked or dropped, each once: the names in the open folder. */
export function topsOf({ folders, files, unread }: Tree): Marked[] {
  const tops = new Map<string, Marked>();
  for (const [name] of [...files.map(({ path }) => path), ...unread]) tops.set(name!, { name: name!, kind: "file" });
  for (const [name] of folders) tops.set(name!, { name: name!, kind: "folder" });
  return [...tops.values()];
}

/** What became of an upload of folders. */
export function treeText(tree: Tree, ended: EachEnded): ReturnType<typeof eachText> {
  const leaves = leavesOf(tree);
  return eachText(leaves.some(({ folder }) => folder) ? "uploadAll" : "upload", leaves, ended);
}

/** What stands after a pick that was not uploaded, as something else was under way when it came. */
export function missedText(picked: readonly Marked[]): { tone: "warning"; text: string } {
  const all = these(picked, ...DOING[picked.some(({ kind }) => kind === "folder") ? "uploadAll" : "upload"].things);
  const [were, them] = picked.length === 1 ? ["wasn't", "it"] : ["weren't", "them"];
  return {
    tone: "warning",
    text: `${all} ${were} uploaded, as something else was still under way. Pick ${them} again.`,
  };
}

/** What the Delete dialog says of what goes. */
export function removeText(entries: readonly Marked[]): string {
  const [first, ...more] = entries;
  if (more.length > 0) return FILES_TEXTS.removeDialog.several(entries.length);
  return FILES_TEXTS.removeDialog[first!.kind === "folder" ? "folder" : first!.kind === "link" ? "link" : "file"];
}

/** All the names a dialog asks about, so nothing goes that it did not name. */
export const namesText = (names: readonly string[]): string => names.map((name) => asWritten(shown(name))).join(", ");

/** The entry `target` names, as a request and a dialog take it. */
export const markedAt = ({ at, kind }: Target): Marked => ({ name: at.path.at(-1)!, kind });

/** *Download* for what is marked: null where the app saves nothing, else whether it can be pressed, and why not. */
export function markedDownload(
  marked: readonly Marked[],
  transfers: boolean,
): { ready: boolean; why: string | null } | null {
  if (!transfers) return null;
  const T = FILES_TEXTS.notDownloaded;
  const some = (...kinds: FileKind[]) => marked.some(({ kind }) => kinds.includes(kind));
  const why = some("other")
    ? T.others
    : some("folder", "link")
      ? T.folders
      : marked.length > DOWNLOADS_MAX
        ? T.many
        : null;
  return { ready: why === null && marked.length > 0, why };
}

/** What the archive `as` does not hold as it was marked, each reason once; null when it holds everything. */
export function packText(as: string, notWhole: readonly NotWhole[] = []): { tone: "warning"; text: string } | null {
  if (notWhole.length === 0) return null;
  const lacks = notWhole.map(({ why, names, more }) => {
    const others = more === 0 ? "" : ` and ${more} more`;
    return `${FILES_TEXTS.notWhole[why]}: ${names.map((name) => quoted(shown(name))).join(", ")}${others}.`;
  });
  return { tone: "warning", text: [FILES_TEXTS.packed(as), ...lacks].join(" ") };
}

/** What an outcome is of: an archive, what runs one at a time (`moved`), or a pick that came while that ran (`missed`). */
export type OutcomeOf = At | "moved" | "missed";
/** What tells one outcome from another. */
export const outcomeKey = (of: OutcomeOf): string => (typeof of === "string" ? of : `packed:${JSON.stringify(of)}`);

const ARCHIVE = ".tar.gz";
/** The name an archive of `entries` is offered: the one entry's, else the folder's. */
export function archiveName(entries: readonly Marked[], at: At): string {
  const name = entries.length === 1 ? entries[0]!.name : at.path.at(-1);
  const whole = `${name}${ARCHIVE}`;
  return name !== undefined && isNewName(whole) ? whole : `files${ARCHIVE}`;
}

/** Whether `at` is the folder or entry `of`, or lies below it. */
export const isWithin = (at: At | null, of: At): boolean =>
  at !== null && at.place === of.place && of.path.every((name, i) => at.path[i] === name);
export const isSame = (at: At | null, of: At | null): boolean =>
  of !== null && isWithin(at, of) && at!.path.length === of.path.length;

/** Where `at` leads once the entry `of` is called `name`: elsewhere only when it is that entry or lies below it. */
export const renamedIn = (at: At, of: At, name: string): At =>
  isWithin(at, of) ? { ...at, path: at.path.map((part, i) => (i === of.path.length - 1 ? name : part)) } : at;

/** Entries on their way to another folder of their place. */
export interface Carried {
  from: At;
  entries: readonly Marked[];
}

/** What is carried once the entry `of` is called `name` (`renamedIn`). */
export const carriedRenamed = ({ from, entries }: Carried, of: At, name: string): Carried => ({
  from: renamedIn(from, of, name),
  entries: entries.map((entry) => ({ ...entry, name: renamedIn(into(from, entry.name), of, name).path.at(-1)! })),
});

/** Whether what is carried can be put where the screen stands, and what to do or why not; null text: it can. */
export function carriedTo({ from, entries }: Carried, at: At | null): string | null {
  const T = FILES_TEXTS.carriedTo;
  if (at === null) return T.open;
  if (at.place !== from.place) return T.otherPlace(FILES_TEXTS.places[from.place]);
  if (isSame(at, from)) return T.open;
  return entries.some(({ name }) => isWithin(at, into(from, name))) ? T.itself : null;
}

/** Why one of several things was not done. */
type Stayed = EachEnded["stayed"][number]["why"];

const DOING = {
  remove: { now: FILES_TEXTS.deleting, done: "Deleted", not: "deleted", things: ["entry", "entries"] },
  move: { now: "Moving", done: "Moved", not: "moved", things: ["entry", "entries"] },
  upload: { now: "Uploading", done: "Uploaded", not: "uploaded", things: ["file", "files"] },
  /** With folders among them nothing is in. */
  uploadAll: { now: "Uploading", done: "Uploaded", not: "uploaded", things: ["entry", "entries"] },
  download: {
    now: FILES_TEXTS.downloading,
    done: "handed over for saving",
    not: "downloaded",
    things: ["file", "files"],
  },
} as const;

/** What stands in the list while entries are deleted or moved, or folders uploaded. */
export const doingText = (does: "remove" | "move" | "uploadAll", entries: readonly Marked[]): string =>
  `${DOING[does].now} ${these(entries)}`;

const STAYED_TEXTS = {
  ...REFUSAL_TEXTS,
  notSaved: FILES_TEXTS.notSaved,
  notRead: FILES_TEXTS.notRead,
} satisfies Record<Stayed, string>;

/** Which things were not done, each reason once: the first it holds for, and how many more. */
function stayedTexts(stayed: EachEnded["stayed"]): string[] {
  const names = new Map<Stayed, string[]>();
  for (const { name, why } of stayed) {
    const same = names.get(why);
    if (same === undefined) names.set(why, [name]);
    else same.push(name);
  }
  return [...names].map(([why, [first, ...more]]) => {
    const others = more.length === 0 ? "" : ` and ${more.length} more`;
    return `${quoted(shown(first!))}${others}: ${STAYED_TEXTS[why]}`;
  });
}

/** What became of doing something to things: how many were done, and why each of the others was not. */
export function eachText(
  does: keyof typeof DOING,
  things: readonly { name: string }[],
  { did, stayed, early }: EachEnded,
): { tone: "success" | "warning" | "danger"; text: string } {
  const { done, not } = DOING[does];
  const all = these(things, ...DOING[does].things);
  // Of a download only so much is known: whether it was kept, the browser or Paseo's desktop app never tells.
  const handed = does === "download";
  const whole = early === null && stayed.length === 0;
  if (whole && !handed) return { tone: "success", text: `${done} ${all}.` };
  const tone = whole ? "success" : early === "cancelled" && stayed.length === 0 ? "warning" : "danger";
  const why = early === null || early === "cancelled" || early === "unread" ? null : REFUSAL_TEXTS[early];
  if (things.length === 1) {
    if (whole) return { tone, text: `${all} ${done}. ${FILES_TEXTS.ifMissing}` };
    if (early === "unread" && does === "download") return { tone, text: `${all} wasn't ${not}. ${FILES_TEXTS.unread}` };
    if (early === "unread") return { tone, text: `The box didn't answer. Look in the list whether ${all} was ${not}.` };
    const because = why ?? (stayed.length === 0 ? null : STAYED_TEXTS[stayed[0]!.why]);
    return { tone, text: `${all} wasn't ${not}.${because === null ? "" : ` ${because}`}` };
  }
  const got = did - stayed.length;
  const sentences = [
    `${early === "cancelled" ? "Stopped: " : ""}${got} of ${all} ${handed ? done : not}.`,
    ...stayedTexts(stayed),
    ...(why === null ? [] : [why]),
    ...(early !== "unread"
      ? []
      : [`Then the box didn't answer${handed ? "." : `, so more may be ${not}. Look in the list.`}`]),
    ...(handed && got > 0 ? [FILES_TEXTS.ifMissing] : []),
  ];
  return { tone, text: sentences.join(" ") };
}
