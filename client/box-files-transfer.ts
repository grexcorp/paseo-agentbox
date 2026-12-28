import {
  FILE_MAX_BYTES,
  FILE_PART_BYTES,
  type FileKind,
  type FilePlace,
  type FileRefusal,
  isNewName,
} from "../shared/box-files";

/*
 * What the Files screen does in more than one call: files between this device and a box, part by part
 * (`FILE_PART_BYTES`), and many entries deleted or moved, as many per call as its time allows. The one place of the
 * client that reaches for the page itself: a browser's own file dialog to pick, and its own download to save. What comes
 * from a box is saved as plain bytes under the browser's rules for downloads; it is never shown, opened or run here.
 */

/** A file picked on this device: what is used of the browser's `File`. */
export interface PickedFile {
  name: string;
  size: number;
  slice(from: number, to: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** What is used of the page; the client is built without the browser's types, as it runs in the phone app too. */
interface Page {
  Blob: new (parts: readonly Uint8Array[], kind: { type: string }) => object;
  URL: { createObjectURL(blob: object): string; revokeObjectURL(url: string): void };
  document: {
    createElement(kind: "input"): {
      type: string;
      multiple: boolean;
      files: Iterable<PickedFile> | null;
      addEventListener(event: "change" | "cancel", then: () => void): void;
      click(): void;
    };
    createElement(kind: "a"): { href: string; download: string; click(): void };
  };
}

const page = () => globalThis as unknown as Page;

/** Opens the browser's file dialog, from a press; none when it was closed without one. */
export function pickFiles(): Promise<PickedFile[]> {
  const input = page().document.createElement("input");
  input.type = "file";
  input.multiple = true;
  return new Promise((resolve) => {
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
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
  write(input: Entry & { id: string; offset: number; size: number; replace: boolean; data: string }): Promise<Done>;
  drop(input: Entry & { id: string }): Promise<Done>;
}

/** How a transfer goes on: whether it was given up, and what is told of it. */
export interface Going {
  given(): boolean;
  /** The share done, from 0 to 1. */
  progress(share: number): void;
}

/** How a transfer ended; `cancelled`: given up before its end, with nothing of it left. */
export type Ended<T = null> = { ok: true; value: T } | { ok: false; why: FileRefusal | "cancelled" };

/** Uploads one file, part by part; whatever ends it early, what came of it so far is removed. Rejects as its calls do. */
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
  try {
    // An empty file is one part too.
    for (let offset = 0; offset === 0 || offset < size; offset += FILE_PART_BYTES) {
      if (going.given()) return await give("cancelled");
      const part = file.slice(offset, Math.min(offset + FILE_PART_BYTES, size));
      // Null, or shorter, for a file that was changed or taken away on this device since it was picked.
      const read = await part.arrayBuffer().catch(() => null);
      if (read?.byteLength !== Math.min(FILE_PART_BYTES, size - offset)) return await give("changed");
      const bytes = new Uint8Array(read);
      const done = await calls.write({ ...to, id, offset, size, replace, data: toBase64(bytes) });
      if (!done.ok) return await give(done.why);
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
 * not save it), and why it ended early.
 */
export interface EachEnded {
  did: number;
  stayed: readonly { name: string; why: FileRefusal | "notSaved" }[];
  /**
   * Null at its end. What comes after `did` was not begun, but the first of it may be half done; with `unread`, where the
   * box's answer did not come, more of it may be done.
   */
  early: FileRefusal | "cancelled" | "unread" | null;
}

/** Uploads one file after the other; one the box refuses holds up none after it. */
export async function uploadEach(
  calls: TransferCalls,
  files: readonly PickedFile[],
  /** Where a file goes, and whether over the one that is there. */
  to: (file: PickedFile) => { entry: Entry; replace: boolean },
  going: (file: PickedFile, index: number) => Going,
): Promise<EachEnded> {
  const stayed: EachEnded["stayed"][number][] = [];
  for (const [did, file] of files.entries()) {
    const { entry, replace } = to(file);
    const ended = await upload(calls, entry, file, replace, going(file, did)).catch(() => null);
    if (ended === null) return { did, stayed, early: "unread" };
    if (ended.ok) continue;
    if (ended.why === "cancelled") return { did, stayed, early: "cancelled" };
    stayed.push({ name: file.name, why: ended.why });
  }
  return { did: files.length, stayed, early: null };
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
