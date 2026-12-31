import {
  canBeBelow,
  FILE_MAX_BYTES,
  FILE_PART_BYTES,
  type FileKind,
  type FilePlace,
  type FileRefusal,
  isNewName,
  TREE_MAX,
} from "../shared/box-files";

/*
 * What the Files screen does in more than one call: files between this device and a box, part by part
 * (`FILE_PART_BYTES`), folders with all in them, as many small files per call as fit in one part, and many entries
 * deleted or moved, as many per call as its time allows. The one place of the client that reaches for the page itself: a
 * browser's own file dialog to pick, what is dropped on the screen, and the browser's own download to save. What comes
 * from a box is saved as plain bytes under the browser's rules for downloads; it is never shown, opened or run here.
 */

/** A file picked on this device: what is used of the browser's `File`. */
export interface PickedFile {
  name: string;
  size: number;
  slice(from: number, to: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** A file of a picked folder, with the names from that folder on in one text. */
type FileInFolder = PickedFile & { webkitRelativePath: string };

/** A file or folder dropped on the page, as every browser hands it out: a folder's entries come some at a time. */
export interface DroppedEntry {
  name: string;
  isDirectory: boolean;
  file(done: (file: PickedFile) => void, failed: (error: unknown) => void): void;
  createReader(): {
    readEntries(done: (some: DroppedEntry[]) => void, failed: (error: unknown) => void): void;
  };
}

interface DragEvent {
  preventDefault(): void;
  /** Whether what heard it before took it. */
  defaultPrevented?: boolean;
  /** Where the pointer goes to, at `dragleave`; null outside the page. */
  relatedTarget: object | null;
  dataTransfer: {
    types: Iterable<string>;
    dropEffect: string;
    items: Iterable<{ webkitGetAsEntry(): DroppedEntry | null }>;
  } | null;
}
interface Hears {
  addEventListener(event: string, then: (event: DragEvent) => void): void;
  removeEventListener(event: string, then: (event: DragEvent) => void): void;
}
interface DropTarget extends Hears {
  /** The whole page, also what lies beside the screen, as Paseo's dialogs do. */
  ownerDocument: Hears;
  contains(other: object | null): boolean;
}

/** What is used of the page; the client is built without the browser's types, as it runs in the phone app too. */
interface Page {
  Blob: new (parts: readonly Uint8Array[], kind: { type: string }) => object;
  URL: { createObjectURL(blob: object): string; revokeObjectURL(url: string): void };
  document: {
    createElement(kind: "input"): {
      type: string;
      multiple: boolean;
      webkitdirectory: boolean;
      files: Iterable<FileInFolder> | null;
      addEventListener(event: "change" | "cancel", then: () => void): void;
      click(): void;
    };
    createElement(kind: "a"): { href: string; download: string; click(): void };
  };
}

const page = () => globalThis as unknown as Page;

/** Opens the browser's file dialog, from a press; none when it was closed without one. */
function pick(folder: boolean): Promise<FileInFolder[]> {
  const input = page().document.createElement("input");
  input.type = "file";
  input.multiple = !folder;
  input.webkitdirectory = folder;
  return new Promise((resolve) => {
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

export const pickFiles = (): Promise<PickedFile[]> => pick(false);
/**
 * One folder with all in it, as the dialog takes no more at once; the browser names no empty folder and no link. One that
 * knows no such dialog, as on some phones, opens that for files and names no folder: then those go up.
 */
export const pickFolder = async (): Promise<Tree> =>
  treeOf((await pick(true)).map((file) => ({ path: (file.webkitRelativePath || file.name).split("/"), file })));

/**
 * Takes what is dropped on `target`, a view of the screen in a browser; answers how to stop. While `takes` says no, or
 * anywhere else on the page that takes no files itself, a drop does nothing: without this the browser would open the file,
 * in Paseo's place or beside it.
 */
export function dropZone(
  target: unknown,
  { takes, over, drop }: { takes(): boolean; over(is: boolean): void; drop(entries: DroppedEntry[]): void },
): () => void {
  const node = target as DropTarget | null;
  if (typeof node?.addEventListener !== "function") return () => undefined;
  const withFiles = (then: (event: DragEvent, from: NonNullable<DragEvent["dataTransfer"]>) => void) => {
    return (event: DragEvent) => {
      if (event.dataTransfer === null || ![...event.dataTransfer.types].includes("Files")) return;
      event.preventDefault();
      then(event, event.dataTransfer);
    };
  };
  const heard = {
    dragover: withFiles((_, from) => {
      from.dropEffect = takes() ? "copy" : "none";
      over(takes());
    }),
    dragleave: withFiles((event) => {
      if (!node.contains(event.relatedTarget)) over(false);
    }),
    drop: withFiles((_, from) => {
      over(false);
      // Asked for right now: once the event is over, the browser gives none of them.
      if (takes()) drop([...from.items].map((item) => item.webkitGetAsEntry()).filter((entry) => entry !== null));
    }),
  };
  // Heard last, once every part of the page had its say.
  const refuse = (event: DragEvent) => {
    if (event.defaultPrevented === true) return;
    withFiles((_, from) => void (from.dropEffect = "none"))(event);
  };
  const beside = { dragover: refuse, drop: refuse };
  const page = node.ownerDocument;
  for (const [event, then] of Object.entries(heard)) node.addEventListener(event, then);
  for (const [event, then] of Object.entries(beside)) page.addEventListener(event, then);
  return () => {
    for (const [event, then] of Object.entries(heard)) node.removeEventListener(event, then);
    for (const [event, then] of Object.entries(beside)) page.removeEventListener(event, then);
  };
}

/** A file on its way into a box, with its names from the open folder on. */
interface TreeFile {
  path: string[];
  file: PickedFile;
}
/** What was picked or dropped, each with its names from the open folder on. */
export interface Tree {
  /** Each before what is in it. */
  folders: string[][];
  files: TreeFile[];
  /** What this device did not let the page read. */
  unread: string[][];
  /** The folders of `LARGE_FOLDERS` in it, which the reader is asked about first: nothing of them is in the rest. */
  large: { path: string[]; read(going: Reading): Promise<Tree> }[];
}
/** How the reading of dropped folders goes on: whether it was given up, and how many files it found. */
export interface Reading {
  given(): boolean;
  found(files: number): void;
}

/** Folders that often hold thousands of small files. One that was itself picked or dropped goes without a question. */
export const LARGE_FOLDERS: ReadonlySet<string> = new Set(["node_modules", ".git"]);
/** One text for a path, as no name holds a slash. */
export const keyOf = (path: readonly string[]): string => path.join("/");

/** Two or more read on their own, as one; a folder more than one of them has is there once. */
export function joined(trees: readonly Tree[]): Tree {
  const folders = new Map(trees.flatMap((tree) => tree.folders.map((path) => [keyOf(path), path])));
  return {
    folders: [...folders.values()],
    files: trees.flatMap(({ files }) => files),
    unread: trees.flatMap(({ unread }) => unread),
    large: trees.flatMap(({ large }) => large),
  };
}

/** The folders behind a picked folder's files, those in a large one apart unless `whole`. */
function treeOf(files: readonly TreeFile[], whole = false): Tree {
  const folders = new Map<string, string[]>();
  const large = new Map<string, { path: string[]; inIt: TreeFile[] }>();
  const here: TreeFile[] = [];
  for (const one of files) {
    const at = whole
      ? -1
      : one.path.findIndex((name, i) => i > 0 && i < one.path.length - 1 && LARGE_FOLDERS.has(name));
    const above = at < 0 ? one.path.length - 1 : at;
    for (let i = 1; i <= above; i++) {
      const path = one.path.slice(0, i);
      folders.set(keyOf(path), path);
    }
    if (at < 0) {
      here.push(one);
      continue;
    }
    const path = one.path.slice(0, at + 1);
    const same = large.get(keyOf(path));
    if (same === undefined) large.set(keyOf(path), { path, inIt: [one] });
    else same.inIt.push(one);
  }
  return {
    folders: [...folders.values()],
    files: here,
    unread: [],
    large: [...large.values()].map(({ path, inIt }) => ({ path, read: async () => treeOf(inIt, true) })),
  };
}

/** How often a reading that waits for this device looks whether it was given up. */
const GIVEN_LOOK_MS = 200;
/** What `work` answers, or null once it was given up: a device that gives no answer holds up nothing after that. */
function orGiven<T>(work: Promise<T>, { given }: Pick<Going, "given">): Promise<T | null> {
  let look: ReturnType<typeof setInterval> | undefined;
  const over = new Promise<null>((done) => {
    look = setInterval(() => given() && done(null), GIVEN_LOOK_MS);
  });
  return Promise.race([work, over]).finally(() => clearInterval(look));
}

/** Reads what was dropped, folder by folder; a large folder is left for later unless `whole`. */
export async function readDropped(
  dropped: readonly DroppedEntry[],
  going: Reading,
  within: readonly string[] = [],
  whole = false,
): Promise<Tree> {
  const tree: Tree = { folders: [], files: [], unread: [], large: [] };
  const next: { path: string[]; entry: DroppedEntry }[] = [];
  const take = async (entries: readonly DroppedEntry[], above: readonly string[]) => {
    const all = Promise.all(
      entries.map(async (entry) => {
        const path = [...above, entry.name];
        if (entry.isDirectory) return void next.push({ path, entry });
        try {
          tree.files.push({ path, file: await new Promise<PickedFile>((done, failed) => entry.file(done, failed)) });
        } catch {
          tree.unread.push(path);
        }
      }),
    );
    if ((await orGiven(all, going)) !== null) going.found(tree.files.length);
  };
  await take(dropped, within);
  while (next.length > 0 && !going.given()) {
    const { path, entry } = next.pop()!;
    if (!whole && path.length > 1 && LARGE_FOLDERS.has(entry.name)) {
      tree.large.push({ path, read: (going) => readDropped([entry], going, path.slice(0, -1), true) });
      continue;
    }
    tree.folders.push(path);
    // The box takes no such folder, so what is in it is not looked for; this ends a folder that leads into itself too.
    if (!canBeBelow([], path)) continue;
    const reader = entry.createReader();
    try {
      for (;;) {
        const read = new Promise<DroppedEntry[]>((done, failed) => reader.readEntries(done, failed));
        const some = await orGiven(read, going);
        if (some === null || some.length === 0 || going.given()) break;
        await take(some, path);
      }
    } catch {
      tree.unread.push(path);
    }
  }
  return tree;
}

/** The files of `tree`, the folders nothing is in and what could not be read: what an upload of it is counted in. */
export function leavesOf(tree: Tree): { name: string; folder: boolean }[] {
  const { empty } = foldersOf(tree);
  return [
    ...[...tree.unread, ...tree.files.map(({ path }) => path)].map((path) => ({ name: keyOf(path), folder: false })),
    ...empty.map((path) => ({ name: keyOf(path), folder: true })),
  ];
}
function foldersOf({ folders, files, unread }: Tree) {
  const holds = new Set(
    [...folders, ...files.map(({ path }) => path), ...unread].map((path) => keyOf(path.slice(0, -1))),
  );
  // One that could not be read is counted as that.
  for (const path of unread) holds.add(keyOf(path));
  return { holds, empty: folders.filter((path) => !holds.has(keyOf(path))) };
}

/** Hands `parts` to the browser as a download: as bytes of no kind, so the browser shows none of it. */
export function saveFile(name: string, parts: readonly Uint8Array<ArrayBuffer>[]): void {
  const { Blob, URL, document } = page();
  const url = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The browser has begun reading it by then, or holds it while it asks the reader whether several files may come.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const CHUNK = 0x8000;

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  // In pieces, as a call takes only so many arguments.
  for (let at = 0; at < bytes.length; at += CHUNK) text += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const DIGITS = "0123456789abcdef";

/** What tells an upload's parts from another's. */
export function uploadId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => DIGITS[byte % 16]).join("");
}

type Refused = { ok: false; why: FileRefusal };
/** A call that is sent again: the mark the part before was answered with, and how long ago it was first sent (`fileWriteRpc`). */
type Again = { mark: string | null; since: number };
type Done = { ok: true } | Refused;
interface Entry {
  box: string;
  place: FilePlace;
  path: string[];
}

/** The calls a transfer makes; a call that fails rejects. */
export interface TransferCalls {
  read(
    input: Entry & { offset: number; stamp: string | null },
  ): Promise<{ ok: true; size: number; stamp: string; data: string } | Refused>;
  write(
    input: Entry & { id: string; offset: number; size: number; replace: boolean; again?: Again; data: string },
  ): Promise<{ ok: true; mark?: string } | Refused>;
  drop(input: Entry & { id: string }): Promise<Done>;
  put(
    input: Entry & {
      things: ({ kind: "folder"; path: string[] } | { kind: "file"; path: string[]; size: number; replace: boolean })[];
      id: string;
      again?: Again;
      data: string;
    },
  ): Promise<{ ok: true; did: number; stayed: { nth: number; why: FileRefusal }[] } | Refused>;
  there(
    input: Entry & { paths: string[][] },
  ): Promise<{ ok: true; did: number; found: { nth: number; kind: FileKind }[] } | Refused>;
  pause(ms: number): Promise<void>;
  /** The time now, in milliseconds. */
  now(): number;
}

/** How a transfer goes on: whether it was given up, and what is told of it. */
export interface Going {
  given(): boolean;
  /** The share done, from 0 to 1; `waits`: no answer came, and it is asked again. */
  progress(share: number, waits?: boolean): void;
}

/** How a transfer ended; `cancelled`: given up before its end, with nothing of it left. */
export type Ended<T = null> = { ok: true; value: T } | { ok: false; why: FileRefusal | "cancelled" };

/** How often what got no answer is sent again, so for about an hour while the connection is gone. */
export const AGAIN_TIMES = 360;
/** The longest pause before it, in seconds; the first is one second, each after it one longer. */
const AGAIN_PAUSE = 10;
/** How often at most what was answered, but with an error or that the box had no time: long enough to load the plugin again. */
export const ANSWERED_TIMES = 12;
/** The errors the host or this app's own check of an answer gives, by name: the connection is there. */
const ANSWERED: readonly string[] = ["DaemonRpcError", "ZodError", "$ZodError"];

/**
 * Asks until an answer comes: a call that fails (the connection is gone, the plugin is loaded again), or that the box had
 * no time for, is sent again, as the box takes the same part twice (`again`: with how long ago it was first sent). One that
 * is answered so again and again is soon taken at its word (`ANSWERED_TIMES`). Any other refusal is an answer. Rejects as
 * the last call did; `cancelled` once it is given up meanwhile: whether the call was carried out isn't known then.
 */
async function untilAnswered<T extends { ok: true }>(
  { pause, now }: Pick<TransferCalls, "pause" | "now">,
  going: Going,
  share: number,
  call: (since: number | null) => Promise<T | Refused>,
): Promise<T | Refused | { ok: false; why: "cancelled" }> {
  const first = now();
  let answered = 0;
  for (let times = 0; ; times++) {
    try {
      const answer = await call(times > 0 ? Math.max(0, Math.round(now() - first)) : null);
      if (answer.ok || answer.why !== "late" || ++answered > ANSWERED_TIMES) return answer;
    } catch (error) {
      if (error instanceof Error && ANSWERED.includes(error.name)) answered++;
      if (times >= AGAIN_TIMES || answered > ANSWERED_TIMES) throw error;
    }
    going.progress(share, true);
    for (let second = 0; second < Math.min(times + 1, AGAIN_PAUSE); second++) {
      if (going.given()) return { ok: false, why: "cancelled" };
      await pause(1_000);
    }
    if (going.given()) return { ok: false, why: "cancelled" };
  }
}

/**
 * Uploads one file, part by part; whatever ends it early, what came of it so far is removed. While no answer comes it
 * waits and goes on at the same part (`untilAnswered`). Rejects as its calls do, and once it is given up while the part that
 * puts the file in its place has no answer, unless what came of it could still be removed: the file may be there.
 */
export async function upload(
  calls: TransferCalls,
  to: Entry,
  file: PickedFile,
  replace: boolean,
  going: Going,
): Promise<Ended> {
  if (!isNewName(file.name)) return { ok: false, why: "badName" };
  if (file.size > FILE_MAX_BYTES) return { ok: false, why: "tooBig" };
  const { size } = file;
  const id = uploadId();
  const give = async (why: FileRefusal | "cancelled"): Promise<Ended> => {
    await calls.drop({ ...to, id }).catch(() => undefined);
    return { ok: false, why };
  };
  let mark: string | null = null;
  try {
    // An empty file is one part too.
    for (let offset = 0; offset === 0 || offset < size; offset += FILE_PART_BYTES) {
      if (going.given()) return await give("cancelled");
      const part = file.slice(offset, Math.min(offset + FILE_PART_BYTES, size));
      // Null, or shorter, for a file that was changed or taken away on this device since it was picked.
      const read = await part.arrayBuffer().catch(() => null);
      if (read?.byteLength !== Math.min(FILE_PART_BYTES, size - offset)) return await give("changed");
      const bytes = new Uint8Array(read);
      const input = { ...to, id, offset, size, replace, data: toBase64(bytes) };
      const done = await untilAnswered(calls, going, size === 0 ? 0 : offset / size, (since) =>
        calls.write(since === null ? input : { ...input, again: { mark, since } }),
      );
      if (!done.ok && done.why === "cancelled" && offset + bytes.length === size) {
        const gone = await calls.drop({ ...to, id }).catch(() => null);
        // One that is all in this part may be made anew by a call that is still on its way.
        if (gone?.ok && offset > 0) return { ok: false, why: "cancelled" };
        throw new Error("given up without an answer");
      }
      if (!done.ok) return await give(done.why);
      mark = done.mark ?? null;
      going.progress(size === 0 ? 1 : Math.min(1, (offset + bytes.length) / size));
    }
    return { ok: true, value: null };
  } catch (error) {
    await give("failed");
    throw error;
  }
}

/** Reads one file of the box, part by part. */
export async function download(
  calls: Pick<TransferCalls, "read">,
  from: Entry,
  going: Going,
): Promise<Ended<Uint8Array<ArrayBuffer>[]>> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let stamp: string | null = null;
  for (let offset = 0, size = 1; offset < size; offset += FILE_PART_BYTES) {
    if (going.given()) return { ok: false, why: "cancelled" };
    const part = await calls.read({ ...from, offset, stamp });
    if (!part.ok) return { ok: false, why: part.why };
    ({ size, stamp } = part);
    const bytes = fromBase64(part.data);
    // The box's word is checked before what it sent is saved as the whole file.
    if (bytes.length !== Math.min(FILE_PART_BYTES, size - offset)) return { ok: false, why: "changed" };
    parts.push(bytes);
    going.progress(size === 0 ? 1 : Math.min(1, (offset + bytes.length) / size));
  }
  return { ok: true, value: parts };
}

/**
 * The least time between two files handed to the browser: Chromium drops, without a word, whatever a page hands over
 * beyond ten within a second. Firefox and WebKit take them at any pace.
 */
export const SAVES_APART_MS = 150;
/**
 * The most files downloaded at once: while Chromium asks whether a page may download several, it keeps 50 waiting and
 * drops what comes after them without a word, also once that is allowed.
 */
export const DOWNLOADS_MAX = 50;

/** An entry of a folder as it was shown. */
export interface Marked {
  name: string;
  kind: FileKind;
}

/**
 * What became of many things: how many it came to, which of them were not done (`notSaved`: read, but this app could
 * not save it; `notRead`: this device did not let it be read), and why it ended early.
 */
export interface EachEnded {
  did: number;
  stayed: readonly { name: string; why: FileRefusal | "notSaved" | "notRead" }[];
  /**
   * Null at its end. What comes after `did` was not begun, but the first of it may be half done; with `unread`, where the
   * box's answer did not come, more of it may be done.
   */
  early: FileRefusal | "cancelled" | "unread" | null;
}

/**
 * Uploads one file after the other; one the box refuses holds up none after it. Of two that go to one place, as files of
 * several folders can be picked or dropped together, only the first goes: `replace` was asked for what was there before.
 */
export async function uploadEach(
  calls: TransferCalls,
  files: readonly PickedFile[],
  /** Where a file goes, and whether over the one that is there. */
  to: (file: PickedFile) => { entry: Entry; replace: boolean },
  going: (file: PickedFile, index: number) => Going,
): Promise<EachEnded> {
  const stayed: EachEnded["stayed"][number][] = [];
  const names = new Set<string>();
  for (const [did, file] of files.entries()) {
    if (names.has(file.name)) {
      stayed.push({ name: file.name, why: "exists" });
      continue;
    }
    names.add(file.name);
    const { entry, replace } = to(file);
    const ended = await upload(calls, entry, file, replace, going(file, did)).catch(() => null);
    if (ended === null) return { did, stayed, early: "unread" };
    if (ended.ok) continue;
    if (ended.why === "cancelled") return { did, stayed, early: "cancelled" };
    stayed.push({ name: file.name, why: ended.why });
  }
  return { did: files.length, stayed, early: null };
}

/** The files of `tree` that would take the place of one that is there; `to`: the open folder, by the names of now. */
export async function alreadyThere(
  calls: Pick<TransferCalls, "there">,
  tree: Tree,
  to: () => Entry,
  going: Going,
): Promise<{ ok: true; value: string[] } | { ok: false; why: FileRefusal | "cancelled" | "unread" }> {
  const { path: open } = to();
  const files = new Map(tree.files.map(({ path }) => [keyOf(path), path]));
  const paths = [...files.values()].filter((path) => canBeBelow(open, path));
  const kinds = new Map<string, FileKind>();
  const look = async (paths: readonly string[][]): Promise<FileRefusal | "cancelled" | "unread" | null> => {
    for (let did = 0; did < paths.length;) {
      if (going.given()) return "cancelled";
      const asked = paths.slice(did, did + TREE_MAX);
      const answer = await calls.there({ ...to(), paths: asked }).catch(() => null);
      if (answer === null) return "unread";
      if (!answer.ok) return answer.why;
      for (const { nth, kind } of answer.found) if (asked[nth] !== undefined) kinds.set(keyOf(asked[nth]), kind);
      did += answer.did;
      going.progress(Math.min(1, did / paths.length));
    }
    return null;
  };
  // Most folders are new: then nothing in them is asked for.
  const tops = [...new Set(paths.map(([top]) => top!))].map((top) => [top]);
  const why =
    (await look(tops)) ?? (await look(paths.filter((path) => path.length > 1 && kinds.get(path[0]!) === "folder")));
  if (why !== null) return { ok: false, why };
  return { ok: true, value: paths.map(keyOf).filter((key) => kinds.get(key) === "file") };
}

/** What a folder or an empty file counts in an upload's progress, in bytes. */
const THING_WEIGHT = 4096;

/**
 * Uploads folders with all in them: as many folders and small files in one call as one part holds, a larger file part by
 * part. One the box refuses holds up none after it; a refused folder gives its reason to all that is in it. `over`: the
 * files that may take the place of one that is there. Counts what `leavesOf` names.
 */
export async function uploadTree(
  calls: TransferCalls,
  tree: Tree,
  to: () => Entry,
  over: ReadonlySet<string>,
  going: Going,
): Promise<EachEnded> {
  type Thing = { path: string[]; file: PickedFile | null };
  const things: Thing[] = [...tree.folders.map((path) => ({ path, file: null })), ...tree.files];
  const weightOf = ({ file }: Thing) => THING_WEIGHT + (file?.size ?? 0);
  const total = things.reduce((sum, thing) => sum + weightOf(thing), 0);
  const { path: open } = to();
  const { holds } = foldersOf(tree);
  const stayed: EachEnded["stayed"][number][] = tree.unread.map((path) => ({ name: keyOf(path), why: "notRead" }));
  let did = stayed.length;
  let weight = 0;
  const refused = new Map<string, FileRefusal>();
  /** Why a folder above `path` was refused. */
  const above = (path: readonly string[]): FileRefusal | null => {
    for (let i = 1; i < path.length; i++) {
      const why = refused.get(keyOf(path.slice(0, i)));
      if (why !== undefined) return why;
    }
    return null;
  };
  const settle = (thing: Thing, said: FileRefusal | null) => {
    weight += weightOf(thing);
    const name = keyOf(thing.path);
    const why = above(thing.path) ?? said;
    if (thing.file === null) {
      if (why !== null) refused.set(name, why);
      if (holds.has(name)) return;
    }
    did++;
    if (why !== null) stayed.push({ name, why });
  };
  // Of two files for one place only the first goes, as in `uploadEach`.
  const places = new Map<string, PickedFile>();
  for (const { path, file } of tree.files) if (!places.has(keyOf(path))) places.set(keyOf(path), file);
  const wrong = ({ path, file }: Thing): FileRefusal | null => {
    const why = above(path);
    if (why !== null) return why;
    if (!canBeBelow(open, path)) return "badName";
    if (file === null) return null;
    if (places.get(keyOf(path)) !== file) return "exists";
    return file.size > FILE_MAX_BYTES ? "tooBig" : null;
  };

  for (let next = 0; next < things.length;) {
    if (going.given()) return { did, stayed, early: "cancelled" };
    const batch: Thing[] = [];
    for (let size = 0; next < things.length && batch.length < TREE_MAX; next++) {
      const thing = things[next]!;
      const why = wrong(thing);
      if (why !== null) {
        settle(thing, why);
        continue;
      }
      size += thing.file?.size ?? 0;
      if (size > FILE_PART_BYTES) break;
      batch.push(thing);
    }
    const alone = things[next];
    if (batch.length === 0 && alone?.file) {
      const { file, path } = alone;
      const entry = to();
      const ended = await upload(calls, { ...entry, path: [...entry.path, ...path] }, file, over.has(keyOf(path)), {
        given: going.given,
        progress: (share, waits) => going.progress((weight + share * file.size) / total, waits),
      }).catch(() => null);
      if (ended === null) return { did, stayed, early: "unread" };
      if (!ended.ok && ended.why === "cancelled") return { did, stayed, early: "cancelled" };
      settle(alone, ended.ok ? null : (ended.why as FileRefusal));
      next++;
      continue;
    }
    const read = await Promise.all(
      batch.map(async (thing) => {
        const { file } = thing;
        if (file === null) return { thing, bytes: new Uint8Array(0) };
        const bytes = await file
          .slice(0, file.size)
          .arrayBuffer()
          .catch(() => null);
        return { thing, bytes: bytes?.byteLength === file.size ? new Uint8Array(bytes) : null };
      }),
    );
    let rest: { thing: Thing; bytes: Uint8Array }[] = [];
    for (const { thing, bytes } of read)
      if (bytes === null) settle(thing, "changed");
      else rest.push({ thing, bytes });
    while (rest.length > 0) {
      if (going.given()) return { did, stayed, early: "cancelled" };
      const data = new Uint8Array(rest.reduce((sum, { bytes }) => sum + bytes.length, 0));
      let at = 0;
      for (const { bytes } of rest) {
        data.set(bytes, at);
        at += bytes.length;
      }
      const asked = rest.map(({ thing: { path, file } }) =>
        file === null
          ? { kind: "folder" as const, path }
          : { kind: "file" as const, path, size: file.size, replace: over.has(keyOf(path)) },
      );
      const batch = { things: asked, id: uploadId(), data: toBase64(data) };
      const answer = await untilAnswered(calls, going, weight / total, (since) =>
        calls.put({ ...to(), ...batch, ...(since === null ? {} : { again: { mark: null, since } }) }),
      ).catch(() => null);
      // Given up without an answer: more than `did` may be there.
      if (answer === null || (!answer.ok && answer.why === "cancelled")) return { did, stayed, early: "unread" };
      if (!answer.ok) return { did, stayed, early: answer.why };
      const whys = new Map(answer.stayed.map(({ nth, why }) => [nth, why]));
      for (const [nth, { thing }] of rest.slice(0, answer.did).entries()) settle(thing, whys.get(nth) ?? null);
      rest = rest.slice(answer.did);
      going.progress(weight / total);
    }
  }
  return { did, stayed, early: null };
}

/**
 * Downloads one file after the other and hands each to the browser with `save` once all of it is here, so what was
 * saved before one that is refused, or before Cancel, stays.
 */
export async function downloadEach(
  calls: Pick<TransferCalls, "read">,
  names: readonly string[],
  from: (name: string) => Entry,
  save: (name: string, parts: readonly Uint8Array<ArrayBuffer>[]) => void,
  going: (name: string, index: number) => Going,
): Promise<EachEnded> {
  const stayed: EachEnded["stayed"][number][] = [];
  let apart = Promise.resolve();
  for (const [did, name] of names.entries()) {
    const mine = going(name, did);
    const ended = await download(calls, from(name), mine).catch(() => null);
    if (ended === null) return { did, stayed, early: "unread" };
    if (!ended.ok) {
      if (ended.why === "cancelled") return { did, stayed, early: "cancelled" };
      stayed.push({ name, why: ended.why });
      continue;
    }
    await apart;
    if (mine.given()) return { did, stayed, early: "cancelled" };
    try {
      save(name, ended.value);
    } catch {
      stayed.push({ name, why: "notSaved" });
      continue;
    }
    apart = new Promise((resolve) => setTimeout(resolve, SAVES_APART_MS));
  }
  return { did: names.length, stayed, early: null };
}

/** Has `ask` do something to all of `entries`, call after call, each from where the last one ended. */
export async function doEach(
  ask: (entries: Marked[]) => Promise<({ ok: true } & Pick<EachEnded, "did" | "stayed">) | Refused>,
  entries: readonly Marked[],
  going: Going,
): Promise<EachEnded> {
  const stayed: EachEnded["stayed"][number][] = [];
  let did = 0;
  while (did < entries.length) {
    if (going.given()) return { did, stayed, early: "cancelled" };
    const answer = await ask(entries.slice(did)).catch(() => null);
    if (answer === null) return { did, stayed, early: "unread" };
    if (!answer.ok) return { did, stayed, early: answer.why };
    did += answer.did;
    stayed.push(...answer.stayed);
    going.progress(did / entries.length);
  }
  return { did, stayed, early: null };
}
