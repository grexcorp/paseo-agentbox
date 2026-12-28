// The Files screen (B43): what it shows and says (client/box-files-view.ts), and a file's way between this device and
// a box, part by part (client/box-files-transfer.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import {
  FILE_MAX_BYTES,
  FILE_PART_BYTES,
  FILE_REFUSALS,
  type FileEntry,
  type FileKind,
  type FileRefusal,
  type NotWhole,
} from "../shared/box-files";
import * as transfer from "../client/box-files-transfer";
import {
  doEach,
  download,
  downloadEach,
  fromBase64,
  SAVES_APART_MS,
  toBase64,
  upload,
  uploadEach,
  uploadId,
  type EachEnded,
  type Marked,
  type PickedFile,
  type TransferCalls,
} from "../client/box-files-transfer";
import * as view from "../client/box-files-view";
import {
  above,
  archiveName,
  carriedTo,
  isSame,
  isWithin,
  downloadName,
  eachText,
  FILES_TEXTS,
  folderName,
  folderView,
  into,
  markedDownload,
  nameRefusal,
  namesText,
  packText,
  placesView,
  REFUSAL_TEXTS,
  removeText,
  replaced,
  shown,
  sizeText,
  type At,
  type Carried,
} from "../client/box-files-view";
import type { ListRow, RowAction } from "../client/list";
import { known } from "../client/sb-route-reads";
import { nth } from "./harness";
import { drawnIn, mounted, type Drawn } from "./source-code";

const TOP: At = { place: "project", path: [] };
const SRC: At = { place: "project", path: ["src"] };
const file = (name: string, more: Partial<FileEntry> = {}): FileEntry => ({
  name,
  kind: "file",
  size: 1536,
  at: Date.UTC(2026, 11, 24, 12),
  ...more,
});
const listing = (entries: FileEntry[], more = 0, unnamable = 0, kept = 0) =>
  ({ state: "read", value: { ok: true, entries, more, unnamable, kept } }) as const;

test("B43: the places of a box lead to its folders, each with where it lies", () => {
  const places = [
    { place: "project" as const, folder: "/projects/web-shop" },
    { place: "home" as const, folder: "/home/node" },
  ];
  assert.deepEqual(placesView({ state: "read", value: { ok: true, places } }), {
    state: "read",
    rows: [
      { key: "project", title: "Project folder", text: "/projects/web-shop" },
      { key: "home", title: "Home", text: "/home/node" },
    ],
    said: [],
  });
});

test("B43: a folder's rows open the folders and offer files for download, never a link or a thing that is no file", () => {
  const read = listing([
    file("docs", { kind: "folder", size: 4096 }),
    file("a.txt"),
    file("etc", { kind: "link" }),
    file("pipe", { kind: "other" }),
  ]);
  const view = folderView(read, SRC, true);
  assert.ok(view.state === "read");
  assert.deepEqual(
    view.rows.map((row) => [row.title, row.icon, row.opens, row.downloads]),
    [
      ["docs", "Folder", true, false],
      ["a.txt", "File", false, true],
      ["etc", "Link", false, false],
      ["pipe", "File", false, false],
    ],
  );
  assert.match(nth(view.rows, 1).text, /^1\.5 KB · .*2026/);
  assert.equal(nth(view.rows, 2).text, "Link, not followed");
  assert.deepEqual(nth(view.rows, 0).target, { at: { place: "project", path: ["src", "docs"] }, kind: "folder" });
  assert.deepEqual(view.said, []);
});

test("B43: what a list leaves out is said, and an app that can't pick or save files says so instead of offering it", () => {
  const said = (...of: Parameters<typeof listing>) => {
    const view = folderView(listing(...of), TOP, true);
    return view.state === "read" ? view.said.map((row) => row.title) : [];
  };
  assert.deepEqual(said([]), ["Nothing in here yet"]);
  assert.deepEqual(said([file("a")], 12, 1), ["12 more", "1 entry can't be shown"]);
  assert.deepEqual(said([], 0, 0, 3), ["Claude's and Codex's own files"]);
  const phone = folderView(listing([file("a")]), TOP, false);
  assert.ok(phone.state === "read");
  assert.deepEqual([nth(phone.rows, 0).downloads, phone.said[0]?.key], [false, "noTransfer"]);
});

test("B43: why nothing is shown stands in plain words, and only a box that is gone or stopped leads to Boxes", () => {
  assert.deepEqual(folderView({ state: "reading" }, TOP, true), { state: "reading" });
  const why = (refusal: FileRefusal) => {
    const view = folderView({ state: "read", value: { ok: false, why: refusal } }, TOP, true);
    assert.ok(view.state === "refused");
    return [view.why, view.boxes];
  };
  assert.deepEqual(why("notRunning"), ["The box isn't running. Start it in Boxes.", true]);
  assert.deepEqual(why("gone"), ["It isn't there any more.", false]);
  assert.deepEqual(
    FILE_REFUSALS.filter((refusal) => why(refusal)[1]),
    ["noBox", "notRunning"],
  );
  assert.deepEqual(folderView({ state: "failed" }, TOP, true), {
    state: "refused",
    why: FILES_TEXTS.unread,
    boxes: false,
  });
  for (const text of Object.values(REFUSAL_TEXTS)) assert.match(text, /^[A-Z].*[^.]\.$/);
});

test("B43: a name shows on one line without what would turn it round, and goes back to the box as it came", () => {
  const name = "a\nb\u202egpj.exe";
  const view = folderView(listing([file(name)]), TOP, true);
  assert.ok(view.state === "read");
  assert.equal(nth(view.rows, 0).title, "a b gpj.exe");
  assert.deepEqual(nth(view.rows, 0).target.at.path, [name]);
  assert.equal(shown("\n"), "(blank name)");
  assert.equal(downloadName(name), "a b gpj.exe");
  assert.equal(downloadName('../a:b\\c"?'), ".._a_b_c__");
  for (const none of ["..", ".", "\n", ""]) assert.equal(downloadName(none), "download");
});

test("B43: the way up ends at the places, and a folder is called as its place or by its name", () => {
  const deep = into(SRC, "app");
  assert.deepEqual([folderName(deep), folderName(SRC), folderName(TOP)], ["app", "src", "Project folder"]);
  assert.deepEqual([above(deep), above(SRC), above(TOP)], [SRC, TOP, null]);
});

test("B43: an upload asks before it takes the place of a listed file, and Delete says what goes, each with every name", () => {
  const view = folderView(listing([file("a.txt"), file("docs", { kind: "folder" })]), TOP, true);
  assert.ok(view.state === "read");
  assert.deepEqual(replaced([{ name: "a.txt" }, { name: "docs" }, { name: "new" }], view.rows), ["a.txt"]);
  const { replaceDialog } = FILES_TEXTS;
  assert.deepEqual(
    [replaceDialog.title(["a.txt"]), replaceDialog.title(["a", "b"])],
    ["Replace “a.txt”?", "Replace These Files?"],
  );
  const marked = (kind: FileKind): Marked => ({ name: "src", kind });
  assert.match(removeText([marked("folder")]), /everything in it/);
  assert.match(removeText([marked("link")]), /What it points to stays/);
  assert.match(removeText([marked("file"), marked("folder")]), /^2 entries .*folders with everything in them/);
  assert.equal(FILES_TEXTS.removeDialog.title([marked("folder")]), "Delete “src”?");
  assert.equal(namesText(["a", "b\nc"]), "a, b c");
  const many = Array.from({ length: 1000 }, (_, i) => `f${i}`);
  assert.deepEqual(namesText(many).split(", "), many);
  assert.deepEqual(
    [nameRefusal("a.txt"), nameRefusal("a/b"), nameRefusal("..")],
    [null, REFUSAL_TEXTS.badName, REFUSAL_TEXTS.badName],
  );
});

test("B43: what is marked goes only to another folder of its place, and never into itself", () => {
  const carried: Carried = {
    from: SRC,
    entries: [
      { name: "app", kind: "folder" },
      { name: "x", kind: "file" },
    ],
  };
  const T = FILES_TEXTS.carriedTo;
  const cases: [At | null, string | null][] = [
    [null, T.open],
    [SRC, T.open],
    [{ place: "home", path: ["src"] }, "Only within Project folder"],
    [into(SRC, "app"), T.itself],
    [into(into(SRC, "app"), "deep"), T.itself],
    [TOP, null],
    [into(SRC, "other"), null],
    [into(into(TOP, "docs"), "app"), null],
  ];
  for (const [at, why] of cases) assert.equal(carriedTo(carried, at), why, JSON.stringify(at));
  // The same tells whether the screen stands in a folder that was deleted, and in which row something was pressed.
  const within = [SRC, into(SRC, "app"), TOP, into(TOP, "sr"), { place: "home", path: ["src"] } as const, null];
  assert.deepEqual(
    within.map((at) => [isWithin(at, SRC), isSame(at, SRC)]),
    [[true, true], [true, false], ...Array.from({ length: 4 }, () => [false, false])],
  );
  assert.equal(FILES_TEXTS.carried(carried.entries), "Move 2 entries");
  assert.equal(FILES_TEXTS.carried(carried.entries.slice(1)), "Move “x”");
});

test("B43: what is marked can be downloaded once it is only files; else the screen names both steps with Compress…, or says that a thing can't be downloaded, and an app that can't save offers nothing", () => {
  const marked = (...kinds: FileKind[]): Marked[] => kinds.map((kind, i) => ({ name: `${i}`, kind }));
  const steps = "Compress…, then download the archive";
  const never = "Sockets, pipes and devices can't be downloaded";
  assert.deepEqual(markedDownload(marked("file"), true), { ready: true, why: null });
  assert.deepEqual(markedDownload(marked("file", "file"), true), { ready: true, why: null });
  assert.deepEqual(markedDownload([], true), { ready: false, why: null });
  for (const kind of ["folder", "link"] as const)
    assert.deepEqual(markedDownload(marked("file", kind), true), { ready: false, why: steps }, kind);
  // An archive leaves a socket out, so Compress… is no way for these, whatever else is marked.
  for (const kinds of [["other"], ["file", "other"], ["folder", "other"]] as const)
    assert.deepEqual(markedDownload(marked(...kinds), true), { ready: false, why: never }, kinds.join());
  assert.equal(markedDownload(marked("file", "folder"), false), null);
  assert.ok(steps.startsWith(FILES_TEXTS.pack) && Math.max(steps.length, never.length) <= 80);
});

test("B43: at most 50 files are downloaded at once, as Chromium keeps no more waiting while it asks; with more the screen says so and names both steps with Compress…", () => {
  const files = (n: number): Marked[] => Array.from({ length: n }, (_, i) => ({ name: `${i}`, kind: "file" }));
  assert.deepEqual(markedDownload(files(50), true), { ready: true, why: null });
  const why = "Over 50 files: Compress…, then download the archive";
  assert.deepEqual(markedDownload(files(51), true), { ready: false, why });
  assert.ok(why.length <= 80);
  const folder: Marked = { name: "src", kind: "folder" };
  assert.equal(markedDownload([...files(51), folder], true)?.why, "Compress…, then download the archive");
});

test("B43: an archive is offered the name of its one entry or of the folder, and never one that can't be used", () => {
  const one = (name: string): Marked[] => [{ name, kind: "folder" }];
  const two = [...one("a"), ...one("b")];
  assert.deepEqual(
    [archiveName(one("shop"), TOP), archiveName(two, SRC), archiveName(two, TOP), archiveName(one("a\nb"), TOP)],
    ["shop.tar.gz", "src.tar.gz", "files.tar.gz", "files.tar.gz"],
  );
  assert.equal(archiveName(one("x".repeat(250)), TOP), "files.tar.gz");
});

test("B43: many entries are asked for again and again until all are dealt with, and Cancel ends between two calls", async () => {
  const entries: Marked[] = ["a", "b", "c", "d", "e"].map((name) => ({ name, kind: "file" }));
  const names = (list: readonly Marked[]) => list.map(({ name }) => name).join("");
  const LATE = { ok: false, why: "late" } as const;
  const run = async (give: number, answers: (typeof LATE | "lost" | null)[] = []) => {
    const asked: string[] = [];
    const shares: number[] = [];
    const ended = await doEach(
      async (rest) => {
        asked.push(names(rest));
        const refused = answers[asked.length - 1];
        if (refused === "lost") throw new Error("the connection to Paseo closed");
        if (refused) return refused;
        const stayed = rest.slice(0, 2).filter(({ name }) => name === "b");
        return { ok: true, did: Math.min(2, rest.length), stayed: stayed.map(({ name }) => ({ name, why: "exists" })) };
      },
      entries,
      { given: () => asked.length === give, progress: (share) => shares.push(share) },
    );
    return { asked, shares, ended };
  };
  const stayed = [{ name: "b", why: "exists" }];
  assert.deepEqual(await run(9), {
    asked: ["abcde", "cde", "e"],
    shares: [0.4, 0.8, 1],
    ended: { did: 5, stayed, early: null },
  });
  assert.deepEqual((await run(1)).ended, { did: 2, stayed, early: "cancelled" });
  assert.deepEqual((await run(9, [null, LATE])).ended, { did: 2, stayed, early: "late" });
  assert.deepEqual((await run(9, [null, "lost"])).ended, { did: 2, stayed, early: "unread" });
});

test("B43: of several uploads a file that is refused holds up none after it, and Cancel and a lost answer end them all", async () => {
  const run = async (answers: Record<string, "exists" | "lost">, cancelAt?: string) => {
    const wrote: string[] = [];
    const files = ["a", "b", "c", "d"].map((name): PickedFile => ({
      name,
      size: 1,
      slice: () => ({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) }),
    }));
    const calls: TransferCalls = {
      read: () => assert.fail("nothing is read"),
      write: ({ path, replace }) => {
        const name = path.at(-1)!;
        wrote.push(replace ? `${name} over` : name);
        const answer = answers[name];
        if (answer === "lost") return Promise.reject(new Error("the connection to Paseo closed"));
        return Promise.resolve(answer === undefined ? { ok: true } : { ok: false, why: answer });
      },
      drop: () => Promise.resolve({ ok: true }),
    };
    const ended = await uploadEach(
      calls,
      files,
      ({ name }) => ({ entry: { box: "a", place: "project", path: [name] }, replace: name === "c" }),
      ({ name }) => ({ given: () => name === cancelAt, progress: () => undefined }),
    );
    return { wrote, ended };
  };
  assert.deepEqual(await run({ b: "exists" }), {
    wrote: ["a", "b", "c over", "d"],
    ended: { did: 4, stayed: [{ name: "b", why: "exists" }], early: null },
  });
  assert.deepEqual(await run({}, "c"), { wrote: ["a", "b"], ended: { did: 2, stayed: [], early: "cancelled" } });
  assert.deepEqual(await run({ b: "lost" }), { wrote: ["a", "b"], ended: { did: 1, stayed: [], early: "unread" } });
});

const NAMES = ["a", "b", "c", "d"];
/** Downloads `NAMES`, each one byte, and notes what was asked of the box and what the browser got. */
function downloads(
  answers: Record<string, FileRefusal | "lost" | "notSaved">,
  given: (name: string, read: string[]) => boolean,
) {
  const read: string[] = [];
  const saved: string[] = [];
  const ended = downloadEach(
    {
      read: ({ path }) => {
        const name = path.at(-1)!;
        read.push(name);
        const answer = answers[name];
        if (answer === "lost") return Promise.reject(new Error("the connection to Paseo closed"));
        if (answer !== undefined && answer !== "notSaved") return Promise.resolve({ ok: false, why: answer });
        return Promise.resolve({ ok: true, size: 1, stamp: "s", data: toBase64(Buffer.from(name)) });
      },
    },
    NAMES,
    (name) => ({ box: "a", place: "project", path: ["src", name] }),
    (name, parts) => {
      if (answers[name] === "notSaved") throw new Error("the page can't make the Blob");
      saved.push(`${name}=${Buffer.concat(parts).toString()}`);
    },
    (name) => ({ given: () => given(name, read), progress: () => undefined }),
  );
  return { read, saved, ended };
}

test("B43: of several downloads a file that is refused holds up none after it, and Cancel and a lost answer end them all but keep what was saved", async () => {
  const run = async (...of: Parameters<typeof downloads>) => {
    const { read, saved, ended } = downloads(...of);
    return { ended: await ended, read: read.join(""), saved };
  };
  const never = () => false;
  assert.deepEqual(await run({ a: "tooBig", b: "changed", d: "gone" }, never), {
    ended: {
      did: 4,
      stayed: [
        { name: "a", why: "tooBig" },
        { name: "b", why: "changed" },
        { name: "d", why: "gone" },
      ],
      early: null,
    },
    read: "abcd",
    saved: ["c=c"],
  });
  assert.deepEqual(await run({ b: "lost" }, never), {
    ended: { did: 1, stayed: [], early: "unread" },
    read: "ab",
    saved: ["a=a"],
  });
  const cancelled = { did: 1, stayed: [], early: "cancelled" };
  assert.deepEqual(await run({}, (name) => name === "b"), { ended: cancelled, read: "a", saved: ["a=a"] });
  // Pressed once the last part is here, while it waits for its turn.
  const late = await run({}, (_, read) => read.includes("b"));
  assert.deepEqual(late, { ended: cancelled, read: "ab", saved: ["a=a"] });
});

test("B43: of several downloads a file this app can't save holds up none after it, and is counted and named with words of its own", async () => {
  const { saved, ended } = downloads({ b: "notSaved" }, () => false);
  assert.deepEqual(await ended, { did: 4, stayed: [{ name: "b", why: "notSaved" }], early: null });
  assert.deepEqual(saved, ["a=a", "c=c", "d=d"]);
  const said = (names: string[]) =>
    eachText(
      "download",
      names.map((name) => ({ name })),
      { did: names.length, stayed: [{ name: "b", why: "notSaved" }], early: null },
    );
  assert.match(said(NAMES).text, /^3 of 4 files handed over for saving\. “b”: This app couldn't save it\. /);
  assert.deepEqual(said(["b"]), { tone: "danger", text: "“b” wasn't downloaded. This app couldn't save it." });
});

test("B43: several downloads reach the browser so far apart that Chromium, which takes ten within a second, drops none", async (t) => {
  assert.ok(10 * SAVES_APART_MS > 1000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { saved, ended } = downloads({}, () => false);
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  await settled();
  for (const [i] of NAMES.entries()) {
    assert.equal(saved.length, i + 1);
    t.mock.timers.tick(SAVES_APART_MS - 1);
    await settled();
    assert.equal(saved.length, i + 1, "not before its time");
    t.mock.timers.tick(1);
    await settled();
  }
  assert.deepEqual((await ended).early, null);
});

test("B43: what became of several things says how many were done, also after Cancel, and each reason why others were not", () => {
  const entries: Marked[] = ["a", "b", "c"].map((name) => ({ name, kind: "file" }));
  const text = (n: number, ended: Partial<EachEnded>) => {
    const some = entries.slice(0, n);
    const { tone, text } = eachText("move", some, { did: n, stayed: [], early: null, ...ended });
    return `${tone}: ${text}`;
  };
  const stay = (name: string, why: FileRefusal = "exists") => ({ name, why });
  const { exists, denied } = REFUSAL_TEXTS;
  assert.deepEqual(
    [
      text(1, {}),
      text(3, {}),
      text(1, { stayed: [stay("a")] }),
      text(3, { stayed: [stay("b")] }),
      text(3, { stayed: [stay("b"), stay("c")] }),
      text(3, { stayed: [stay("a"), stay("b", "denied"), stay("c")] }),
      text(1, { did: 0, early: "late" }),
      text(3, { did: 1, early: "notRunning" }),
      text(1, { did: 0, early: "cancelled" }),
      text(3, { did: 1, early: "cancelled" }),
      text(3, { did: 2, stayed: [stay("b")], early: "cancelled" }),
      text(1, { did: 0, early: "unread" }),
      text(3, { did: 1, early: "unread" }),
    ],
    [
      "success: Moved “a”.",
      "success: Moved 3 entries.",
      `danger: “a” wasn't moved. ${exists}`,
      `danger: 2 of 3 entries moved. “b”: ${exists}`,
      `danger: 1 of 3 entries moved. “b” and 1 more: ${exists}`,
      `danger: 0 of 3 entries moved. “a” and 1 more: ${exists} “b”: ${denied}`,
      `danger: “a” wasn't moved. ${REFUSAL_TEXTS.late}`,
      `danger: 1 of 3 entries moved. ${REFUSAL_TEXTS.notRunning}`,
      "warning: “a” wasn't moved.",
      "warning: Stopped: 1 of 3 entries moved.",
      `danger: Stopped: 1 of 3 entries moved. “b”: ${exists}`,
      "danger: The box didn't answer. Look in the list whether “a” was moved.",
      "danger: 1 of 3 entries moved. Then the box didn't answer, so more may be moved. Look in the list.",
    ],
  );
  assert.equal(eachText("remove", entries, { did: 3, stayed: [], early: null }).text, "Deleted 3 entries.");
  assert.equal(
    eachText("upload", entries, { did: 1, stayed: [], early: "cancelled" }).text,
    "Stopped: 1 of 3 files uploaded.",
  );
  // Whether a file was kept is never told, not of one alone either, so it is only said to be handed over.
  const got = (n: number, ended: Partial<EachEnded>) => {
    const { tone, text } = eachText("download", entries.slice(0, n), { did: n, stayed: [], early: null, ...ended });
    return `${tone}: ${text}`;
  };
  const asks = "If a file handed over is missing, allow several downloads for Paseo and press Download again.";
  assert.deepEqual(
    [
      got(1, {}),
      got(3, {}),
      got(3, { stayed: [stay("b", "tooBig")] }),
      got(3, { stayed: [stay("a", "gone"), stay("b", "changed")] }),
      got(3, { did: 1, early: "cancelled" }),
      got(3, { did: 0, early: "cancelled" }),
      got(1, { did: 0, early: "cancelled" }),
      got(1, { did: 0, early: "unread" }),
      got(3, { did: 1, early: "unread" }),
      got(1, { stayed: [stay("a", "gone")] }),
    ],
    [
      `success: “a” handed over for saving. ${asks}`,
      `success: 3 of 3 files handed over for saving. ${asks}`,
      `danger: 2 of 3 files handed over for saving. “b”: ${REFUSAL_TEXTS.tooBig} ${asks}`,
      `danger: 1 of 3 files handed over for saving. “a”: ${REFUSAL_TEXTS.gone} “b”: ${REFUSAL_TEXTS.changed} ${asks}`,
      `warning: Stopped: 1 of 3 files handed over for saving. ${asks}`,
      "warning: Stopped: 0 of 3 files handed over for saving.",
      "warning: “a” wasn't downloaded.",
      "danger: “a” wasn't downloaded. The box didn't answer.",
      `danger: 1 of 3 files handed over for saving. Then the box didn't answer. ${asks}`,
      `danger: “a” wasn't downloaded. ${REFUSAL_TEXTS.gone}`,
    ],
  );
});

test("B43: an archive that lacks something says so with its name, what is not in it and why; one that holds everything says nothing", () => {
  const text = (...notWhole: NotWhole[]) => packText("shop.tar.gz", notWhole);
  assert.equal(text(), null);
  assert.equal(packText("shop.tar.gz", undefined), null);
  assert.deepEqual(text({ why: "socket", names: ["run/a.sock"], more: 0 }), {
    tone: "warning",
    text: "Compressed into “shop.tar.gz”. Not in it, as sockets can't be compressed: “run/a.sock”.",
  });
  // Names from the box stand on one line, and what turned them round is gone.
  assert.equal(
    text({ why: "gone", names: ["a\nb", "c\u202e"], more: 0 }, { why: "changed", names: ["log"], more: 12 })?.text,
    "Compressed into “shop.tar.gz”. Not in it, as no longer there: “a b”, “c”. " +
      "Changed meanwhile, so perhaps not whole in it: “log” and 12 more.",
  );
});

/**
 * The Files screen itself over folders that each hold `src`, `old` and the files `more`; a call that changes, reads or
 * writes waits until the test answers it.
 */
function filesScreen(...more: string[]) {
  const waiting: Record<"change" | "changeEach" | "read" | "write", Array<(answer: object) => void>> = {
    ...{ change: [], changeEach: [], read: [], write: [] },
  };
  const asked: Array<{ path: string[]; into?: string[] }> = [];
  const wait = (which: keyof typeof waiting) => (request: { path: string[] }) => {
    asked.push(request);
    return new Promise<object>((go) => waiting[which].push(go));
  };
  const picks: Array<(files: readonly PickedFile[]) => void> = [];
  const reads = {
    places: { ok: true, places: [{ place: "project", folder: "/projects/web-shop" }] },
    folder: listing([file("src", { kind: "folder" }), file("old"), ...more.map((name) => file(name))]).value,
  };
  const pickFiles = () => new Promise<readonly PickedFile[]>((go) => picks.push(go));
  const calls = { ...view, ...transfer, pickFiles, known, change: wait("change"), changeEach: wait("changeEach") };
  const draw = mounted<[object], Drawn>("client/box-files-screen.tsx", "Files", {
    ...calls,
    ...{ filePlacesRpc: null, fileListRpc: null, fileReadRpc: wait("read"), fileWriteRpc: wait("write") },
    ...{ fileChangeRpc: calls.change, fileEntriesRpc: calls.changeEach, useRpc: (call: unknown) => call },
    ...{ BOX_FILES_KEY: "files", FILES_KEYS: [], SPACE: {}, readAgainHead: () => null, useReadAgain: () => null },
    ...{ boxPlacesKey: () => "places", boxFolderKey: () => "folder", useNav: () => ({}) },
    useQueryClient: () => ({ invalidateQueries: async () => undefined }),
    useQuery: ({ queryKey }: { queryKey: keyof typeof reads }) => ({ data: reads[queryKey], isSuccess: true }),
  });
  const shows = () => draw({ box: "web-shop", theme: {}, layout: { platform: "web", compact: false } });
  const rows = () => drawnIn(shows(), "List")[0]!.props.rows as ListRow[];
  const row = (title: string) => rows().find((one) => one.title === title)!;
  const press = (title: string, label: string) => {
    const { more, below } = row(title);
    const { actions } = ((more ?? below) as unknown as Drawn).props as { actions: RowAction[] };
    actions.find((action) => action.label === label)!.onPress();
  };
  const dialog = <Props>(tag: string) => drawnIn(shows(), tag)[0]!.props as Props;
  return {
    rows,
    row,
    /** The path of the box the last such call named, and where it moves to. */
    askedAt: () => asked.at(-1)!.path,
    askedInto: () => asked.at(-1)!.into,
    go: (title: string) => row(title).go!(),
    /** What each row tells, by its title. */
    told: () =>
      rows().flatMap(({ title, notes = [] }) => (notes.length === 0 ? [] : [[title, ...notes.map((n) => n.text)]])),
    dismiss: (title: string) => row(title).notes![0]!.onDismiss(),
    /** *Compress…* of `src` into `as`, its dialog closed by Cancel while it goes on. */
    pack(as: string) {
      press("This folder", "Select");
      row("src").tick!.onToggle();
      press("1 selected", "Compress…");
      const { send, close } = dialog<{ send(as: string): Promise<unknown>; close(): void }>("NameModal");
      void send(as);
      close();
      row("1 selected").action!.onPress!();
    },
    remove(name: string) {
      press(name, "Delete…");
      dialog<{ remove(): void }>("RemoveModal").remove();
    },
    /** Marks the entry `name` in the folder shown and presses `label`. */
    marked(name: string, label: string) {
      press("This folder", "Select");
      // Not the row of a folder something is told of, which may have the same title.
      rows()
        .find((one) => one.title === name && one.tick)!
        .tick!.onToggle();
      press("1 selected", label);
    },
    /** *Upload* in the folder shown, and the files the reader picks for it once `pick` is called. */
    upload() {
      row("This folder").action!.onPress!();
      return { pick: async (...files: PickedFile[]) => (picks.shift()!(files), await turn()) };
    },
    dialog,
    press,
    removeMarked: () => dialog<{ remove(): void }>("RemoveModal").remove(),
    moveHere: () => row("Move “src”").action!.onPress!(),
    /** *Rename…* of `title`'s row to `to`, its dialog closed by Cancel while it goes on. */
    rename(title: string, to: string) {
      press(title, "Rename…");
      const { send, close } = dialog<{ send(to: string): Promise<unknown>; close(): void }>("NameModal");
      void send(to);
      close();
    },
    /** Answers what has waited longest, or what came `after` so many others. */
    async answer(which: keyof typeof waiting, answer: object, after = 0) {
      waiting[which].splice(after, 1)[0]!(answer);
      await turn();
    },
  };
}

test("B43: what an archive lacks and what became of another action stand side by side, whichever ends first, until each is dismissed", async () => {
  const lacks = { ok: true, notWhole: [{ why: "socket", names: ["src/a.sock"], more: 0 }] };
  const text = (as: string) => packText(as, lacks.notWhole as NotWhole[])!.text;
  const stayed: EachEnded["stayed"] = [{ name: "old", why: "denied" }];
  const kept = { ok: true, did: 1, stayed };
  const denied = eachText("remove", [{ name: "old" }], { did: 1, stayed, early: null }).text;
  const screen = filesScreen();
  screen.go("Project folder");
  // The archive's answer comes while another action runs, whose end leaves it there; so does the next one's start.
  screen.pack("a.tar.gz");
  screen.remove("old");
  await screen.answer("change", lacks);
  assert.deepEqual(screen.told(), [["This folder", text("a.tar.gz")]]);
  await screen.answer("changeEach", kept);
  const both = [
    ["This folder", text("a.tar.gz")],
    ["old", denied],
  ];
  assert.deepEqual(screen.told(), both);
  screen.remove("old");
  assert.deepEqual(screen.told(), [["This folder", text("a.tar.gz")]]);
  await screen.answer("changeEach", kept);
  // The other way round: an archive's late answer leaves what another action, or another archive, said.
  screen.pack("b.tar.gz");
  await screen.answer("change", lacks);
  assert.deepEqual(screen.told(), [["This folder", text("a.tar.gz"), text("b.tar.gz")], both[1]]);
  screen.dismiss("This folder");
  assert.deepEqual(screen.told(), [["This folder", text("b.tar.gz")], both[1]]);
  // An archive made anew under a name says what it lacks itself.
  screen.pack("b.tar.gz");
  await screen.answer("change", { ok: true });
  assert.deepEqual(screen.told(), [both[1]]);
  // Read where they stood they are gone with the folder; what comes later stands in the folder's row, which leads there.
  screen.pack("c.tar.gz");
  screen.pack("d.tar.gz");
  screen.go("src");
  assert.deepEqual(screen.told(), []);
  await screen.answer("change", lacks);
  await screen.answer("change", lacks);
  assert.deepEqual(screen.told(), [["Project folder", text("c.tar.gz"), text("d.tar.gz")]]);
  const keys = screen.rows().map(({ key }) => key);
  assert.equal(new Set(keys).size, keys.length);
});

test("B43: what an archive lacks is told no more once its folder is deleted or moved away", async () => {
  const lacks = { ok: true, notWhole: [{ why: "socket", names: ["a.sock"], more: 0 }] };
  for (const from of ["inside", "its parent"]) {
    const screen = filesScreen();
    screen.go("Project folder");
    screen.go("src");
    screen.pack("a.tar.gz");
    await screen.answer("change", lacks);
    const said = packText("a.tar.gz", lacks.notWhole as NotWhole[])!.text;
    assert.deepEqual(screen.told(), [["This folder", said]]);
    if (from === "its parent") {
      // Its answer comes once the reader left, so it stands in the folder's row.
      screen.pack("b.tar.gz");
      screen.go("Up to Project folder");
      await screen.answer("change", lacks);
      screen.marked("src", "Delete…");
      screen.removeMarked();
    } else screen.remove("This folder");
    await screen.answer("changeEach", { ok: true, did: 1, stayed: [] });
    const { text } = eachText("remove", [{ name: "src" }], { did: 1, stayed: [], early: null });
    assert.deepEqual(screen.told(), [["This folder", text]], from);
  }
  const screen = filesScreen();
  for (const to of ["Project folder", "src", "src"]) screen.go(to);
  screen.pack("a.tar.gz");
  screen.go("Up to src");
  await screen.answer("change", lacks);
  assert.equal(screen.told().length, 1);
  screen.marked("src", "Move");
  screen.go("Up to Project folder");
  screen.moveHere();
  await screen.answer("changeEach", { ok: true, did: 1, stayed: [] });
  const { text } = eachText("move", [{ name: "src" }], { did: 1, stayed: [], early: null });
  assert.deepEqual(screen.told(), [["This folder", text]]);
});

test("B43: once a folder is renamed, what is told of it or a folder in it and what is on its way out of it go along, and so does the screen", async () => {
  const lacks = { ok: true, notWhole: [{ why: "socket", names: ["a.sock"], more: 0 }] };
  const text = (as: string) => packText(as, lacks.notWhole as NotWhole[])!.text;
  const stayed: EachEnded["stayed"] = [{ name: "old", why: "denied" }];
  const denied = eachText("remove", [{ name: "old" }], { did: 1, stayed, early: null }).text;
  const screen = filesScreen();
  const lineOf = (title: string) => screen.rows().find((row) => row.title === title)?.line?.text;
  for (const to of ["Project folder", "src", "src"]) screen.go(to);
  screen.marked("old", "Move");
  screen.pack("a.tar.gz");
  screen.pack("b.tar.gz");
  screen.go("Up to src");
  await screen.answer("change", lacks);
  screen.remove("old");
  await screen.answer("changeEach", { ok: true, did: 1, stayed });
  // The second archive's answer comes only after the new name.
  screen.rename("This folder", "lib");
  await screen.answer("change", { ok: true }, 1);
  assert.equal(lineOf("This folder"), "Project folder / lib");
  assert.equal(lineOf("Move “old”"), "From Project folder / lib / src");
  await screen.answer("change", lacks);
  assert.deepEqual(screen.told(), [
    ["src", text("a.tar.gz"), text("b.tar.gz")],
    ["old", denied],
  ]);
  assert.equal(lineOf("src"), "Project folder / lib / src");
  screen.go("src");
  assert.equal(lineOf("This folder"), "Project folder / lib / src");
  // One made anew says itself what it lacks, also of a folder that was called otherwise.
  screen.go("Up to lib");
  screen.pack("c.tar.gz");
  await screen.answer("change", lacks);
  screen.rename("This folder", "src");
  await screen.answer("change", { ok: true });
  assert.deepEqual(screen.told()[0], ["This folder", text("c.tar.gz")]);
  screen.pack("c.tar.gz");
  await screen.answer("change", { ok: true });
  assert.ok(!screen.told().some(([title]) => title === "This folder"));
});

test("B43: what is on its way to another folder has its new name there once it is renamed; a refused rename changes nothing", async () => {
  const screen = filesScreen();
  const carried = () => screen.rows().find(({ key }) => key === "carried")!;
  screen.go("Project folder");
  screen.marked("old", "Move");
  screen.rename("old", "new");
  await screen.answer("change", { ok: false, why: "exists" });
  assert.equal(carried().title, "Move “old”");
  screen.rename("old", "new");
  await screen.answer("change", { ok: true });
  assert.deepEqual([carried().title, carried().line?.text], ["Move “new”", FILES_TEXTS.carriedTo.open]);
});

/** The Files screen in the folder `src` of the project folder. */
function filesInSrc(...more: string[]) {
  const screen = filesScreen(...more);
  screen.go("Project folder");
  screen.go("src");
  return { ...screen, lineOf: (title: string) => screen.rows().find((row) => row.title === title)?.line };
}

test("B43: a rename that ends while entries are deleted leads how that goes on, what becomes of it and its next request to the new name", async () => {
  const stayed: EachEnded["stayed"] = [{ name: "old", why: "denied" }];
  const denied = eachText("remove", [{ name: "old" }], { did: 1, stayed, early: null }).text;
  const busy = { word: FILES_TEXTS.deleting, dot: "busy" };

  // Pressed in an entry's row, how it goes on stays in that row, and so does what became of it.
  const inRow = filesInSrc();
  inRow.rename("This folder", "lib");
  inRow.remove("old");
  await inRow.answer("change", { ok: true });
  assert.deepEqual(inRow.lineOf("old"), { state: busy, text: null });
  await inRow.answer("changeEach", { ok: true, did: 1, stayed });
  assert.deepEqual(inRow.told(), [["old", denied]]);

  // What is gone is told in the folder it was in, by its new name; the next request names it so, too.
  const several = filesInSrc();
  several.rename("This folder", "lib");
  several.press("This folder", "Select");
  several.press(FILES_TEXTS.marked(0), FILES_TEXTS.selectAll);
  several.press("2 selected", "Delete…");
  several.removeMarked();
  assert.deepEqual(several.askedAt(), ["src"]);
  await several.answer("change", { ok: true });
  await several.answer("changeEach", { ok: true, did: 1, stayed: [] });
  assert.deepEqual(several.askedAt(), ["lib"]);
  await several.answer("changeEach", { ok: true, did: 1, stayed: [] });
  const both = eachText("remove", [{ name: "src" }, { name: "old" }], { did: 2, stayed: [], early: null }).text;
  assert.deepEqual(several.told(), [["This folder", both]]);

  // The folder shown goes, in one that got a new name meanwhile: the screen goes up to that one.
  const up = filesInSrc();
  up.rename("This folder", "lib");
  up.go("src");
  up.remove("This folder");
  await up.answer("change", { ok: true });
  await up.answer("changeEach", { ok: true, did: 1, stayed: [] });
  assert.equal(up.lineOf("This folder")?.text, "Project folder / lib");
  const gone = eachText("remove", [{ name: "src" }], { did: 1, stayed: [], early: null }).text;
  assert.deepEqual(up.told(), [["This folder", gone]]);
});

test("B43: a rename that ends while files are moved, uploaded or downloaded leads the next request to the new name", async () => {
  const twoMarked = (screen: ReturnType<typeof filesInSrc>, label: string) => {
    screen.press("This folder", "Select");
    for (const name of ["old", "log"]) screen.row(name).tick!.onToggle();
    screen.press("2 selected", label);
  };
  // Once out of the renamed folder, and once into it.
  for (const way of ["out", "in"]) {
    const screen = filesInSrc("log");
    if (way === "in") screen.go("Up to Project folder");
    twoMarked(screen, "Move");
    if (way === "in") screen.go("src");
    screen.rename("This folder", "lib");
    if (way === "out") screen.go("Up to Project folder");
    screen.row("Move 2 entries").action!.onPress!();
    await screen.answer("change", { ok: true });
    await screen.answer("changeEach", { ok: true, did: 1, stayed: [] });
    assert.deepEqual([screen.askedAt(), screen.askedInto()], way === "out" ? [["lib"], []] : [[], ["lib"]]);
  }
  // What was told of a moved folder is told no more, also in a folder that got a new name meanwhile.
  const told = filesInSrc();
  told.go("src");
  told.pack("a.tar.gz");
  told.go("Up to src");
  await told.answer("change", { ok: true, notWhole: [{ why: "socket", names: ["a.sock"], more: 0 }] });
  assert.equal(told.told().length, 1);
  told.marked("src", "Move");
  told.rename("This folder", "lib");
  told.go("Up to Project folder");
  told.moveHere();
  await told.answer("change", { ok: true });
  await told.answer("changeEach", { ok: true, did: 1, stayed: [] });
  const moved = eachText("move", [{ name: "src" }], { did: 1, stayed: [], early: null }).text;
  assert.deepEqual(told.told(), [["This folder", moved]]);

  const uploads = filesInSrc();
  uploads.rename("This folder", "lib");
  await uploads.upload().pick(picked("a", some(1)), picked("b", some(1)));
  assert.deepEqual(uploads.askedAt(), ["src", "a"]);
  await uploads.answer("change", { ok: true });
  await uploads.answer("write", { ok: true });
  assert.deepEqual(uploads.askedAt(), ["lib", "b"]);
  const downloads = filesInSrc("log");
  downloads.rename("This folder", "lib");
  twoMarked(downloads, FILES_TEXTS.download);
  assert.deepEqual(downloads.askedAt(), ["src", "old"]);
  await downloads.answer("change", { ok: true });
  await downloads.answer("read", { ok: false, why: "gone" });
  assert.deepEqual(downloads.askedAt(), ["lib", "log"]);
  // How a download goes on stays in its file's row.
  const large = filesInSrc();
  large.rename("This folder", "lib");
  large.press("old", FILES_TEXTS.download);
  await large.answer("change", { ok: true });
  const part = toBase64(new Uint8Array(FILE_PART_BYTES));
  await large.answer("read", { ok: true, size: 2 * FILE_PART_BYTES, stamp: "1", data: part });
  const half = { state: { word: FILES_TEXTS.downloading, dot: "busy" }, text: FILES_TEXTS.progress(50) };
  assert.deepEqual(large.lineOf("old"), half);
});

test("B43: a rename that ends while a dialog is open or another rename runs gives what they are about its new name", async () => {
  // Two renames, the outer one's answer first.
  const two = filesInSrc();
  two.go("src");
  two.rename("This folder", "in");
  two.go("Up to src");
  two.rename("This folder", "lib");
  two.go("src");
  await two.answer("change", { ok: true }, 1);
  assert.equal(two.lineOf("This folder")?.text, "Project folder / lib / src");
  await two.answer("change", { ok: true });
  assert.equal(two.lineOf("This folder")?.text, "Project folder / lib / in");

  // A dialog that is open, and the browser's own to pick files.
  const open = filesInSrc();
  open.rename("This folder", "lib");
  open.press("old", "Delete…");
  await open.answer("change", { ok: true });
  open.removeMarked();
  assert.deepEqual(open.askedAt(), ["lib"]);
  await open.answer("changeEach", { ok: true, did: 1, stayed: [{ name: "old", why: "denied" }] });
  type Name = { send(name: string): Promise<unknown>; close(): void };
  for (const [to, title, label] of [
    ["docs", "This folder", "New Folder…"],
    ["app", "old", "Rename…"],
    ["bin", "2 selected", "Compress…"],
  ] as const) {
    open.rename("This folder", to);
    if (label === "Compress…") {
      open.press("This folder", "Select");
      open.press(FILES_TEXTS.marked(0), FILES_TEXTS.selectAll);
    }
    open.press(title, label);
    await open.answer("change", { ok: true });
    void open.dialog<Name>("NameModal").send("a");
    assert.equal(open.askedAt()[0], to, label);
    open.dialog<Name>("NameModal").close();
    await open.answer("change", { ok: false, why: "exists" });
  }
  open.row("2 selected").action!.onPress!();
  const picking = filesInSrc();
  const files = picking.upload();
  picking.rename("This folder", "lib");
  await picking.answer("change", { ok: true });
  await files.pick(picked("a", some(1)));
  assert.deepEqual(picking.askedAt(), ["lib", "a"]);
  const { pick } = open.upload();
  open.rename("This folder", "web");
  await open.answer("change", { ok: true });
  await pick(picked("old", some(1)));
  open.dialog<{ replace(): void }>("ReplaceModal").replace();
  await turn();
  assert.equal(open.askedAt()[0], "web");
});

test("B43: once a file takes the name of one that is gone, what was told of that one is told no more, and each notice is dismissed alone", async () => {
  const lacks = { ok: true, notWhole: [{ why: "socket", names: ["a.sock"], more: 0 }] };
  const text = (as: string) => packText(as, lacks.notWhole as NotWhole[])!.text;
  const screen = filesScreen();
  screen.go("Project folder");
  for (const as of ["old", "src"]) {
    screen.pack(as);
    await screen.answer("change", lacks);
  }
  screen.marked("src", "Delete…");
  screen.removeMarked();
  await screen.answer("changeEach", { ok: true, did: 1, stayed: [] });
  const gone = eachText("remove", [{ name: "src" }], { did: 1, stayed: [], early: null }).text;
  screen.rename("old", "src");
  await screen.answer("change", { ok: true });
  assert.deepEqual(screen.told(), [["This folder", text("old"), gone]]);
  screen.dismiss("This folder");
  assert.deepEqual(screen.told(), [["This folder", gone]]);
  // The same for what became of an action in the row of a file, or in a folder, that went without the screen.
  const inRow = filesInSrc("log");
  inRow.remove("old");
  await inRow.answer("changeEach", { ok: true, did: 1, stayed: [{ name: "old", why: "denied" }] });
  assert.equal(inRow.told()[0]?.[0], "old");
  inRow.rename("log", "old");
  await inRow.answer("change", { ok: true });
  assert.deepEqual(inRow.told(), []);
  const inFolder = filesInSrc("log");
  await inFolder.upload().pick(picked("a", some(1)));
  inFolder.go("Up to Project folder");
  await inFolder.answer("write", { ok: true });
  assert.equal(inFolder.told()[0]?.[0], "src");
  inFolder.rename("log", "src");
  await inFolder.answer("change", { ok: true });
  assert.deepEqual(inFolder.told(), []);
});

test("B43: a size reads in steps of 1024, rounded down, so a file at the limit never seems over it", () => {
  const sizes: [number, string][] = [
    [0, "0 bytes"],
    [1, "1 byte"],
    [1023, "1023 bytes"],
    [1024, "1 KB"],
    [1536, "1.5 KB"],
    [1024 * 1024 - 1, "1023 KB"],
    [FILE_MAX_BYTES, "100 MB"],
    [5.99 * 1024 ** 3, "5.9 GB"],
    [2048 * 1024 ** 4, "2048 TB"],
  ];
  for (const [bytes, text] of sizes) assert.equal(sizeText(bytes), text);
});

/** A file of this device with `bytes`. */
const picked = (name: string, bytes: Uint8Array): PickedFile => ({
  name,
  size: bytes.length,
  slice: (from, to) => ({ arrayBuffer: async () => new Uint8Array(bytes.subarray(from, to)).buffer }),
});
const some = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 7 + (i >> 8)) % 256);
const TO = { box: "web-shop", place: "project" as const, path: ["a"] };

/** A box that keeps one file, and notes every call; `refuse` answers in place of a call. */
function boxOf(
  file: Uint8Array = new Uint8Array(),
  refuse: (call: string, nth: number) => FileRefusal | null = () => null,
) {
  const made: string[] = [];
  const parts: Uint8Array[] = [];
  const answer = (call: string) => {
    made.push(call);
    return refuse(call, made.length);
  };
  const calls: TransferCalls = {
    read: async ({ offset, stamp }) => {
      const why = answer(`read ${offset} ${stamp ?? "-"}`);
      const data = toBase64(file.subarray(offset, offset + FILE_PART_BYTES));
      return why === null ? { ok: true, size: file.length, stamp: "s1", data } : { ok: false, why };
    },
    write: async ({ offset, size, replace, data }) => {
      const why = answer(`write ${offset} of ${size}${replace ? " over" : ""}`);
      if (why !== null) return { ok: false, why };
      parts.push(fromBase64(data));
      return { ok: true };
    },
    drop: async () => {
      answer("drop");
      return { ok: true };
    },
  };
  return { calls, made, whole: () => Buffer.concat(parts) };
}
/** A transfer nobody gives up before its call number `until`. */
function going(until = Infinity) {
  const shares: number[] = [];
  let asked = 0;
  return { shares, given: () => ++asked > until, progress: (share: number) => void shares.push(share) };
}

test("B43: a file goes up and comes down part by part, unchanged, an empty one too", async () => {
  for (const length of [0, 5, FILE_PART_BYTES, 2 * FILE_PART_BYTES + 3]) {
    const bytes = some(length);
    const box = boxOf(bytes);
    const up = going();
    assert.deepEqual(await upload(box.calls, TO, picked("a", bytes), false, up), { ok: true, value: null });
    assert.ok(box.whole().equals(bytes));
    const parts = Math.max(1, Math.ceil(length / FILE_PART_BYTES));
    assert.equal(box.made.length, parts);
    assert.equal(nth(up.shares, -1), 1);
    const down = going();
    const got = await download(box.calls, TO, down);
    assert.ok(got.ok && Buffer.concat(got.value).equals(bytes));
    assert.deepEqual([down.shares.length, nth(down.shares, -1)], [parts, 1]);
    assert.deepEqual(
      box.made.slice(parts).map((call) => call.split(" ")[2]),
      ["-", ...Array(parts - 1).fill("s1")],
      "every further part of the same file as the first",
    );
  }
});

test("B43: an upload that is refused, given up or fails leaves nothing of it in the box; a refused name or size is never sent", async () => {
  const bytes = some(2 * FILE_PART_BYTES);
  const refused = boxOf(undefined, (call, n) => (call.startsWith("write") && n === 2 ? "full" : null));
  assert.deepEqual(await upload(refused.calls, TO, picked("a", bytes), true, going()), { ok: false, why: "full" });
  assert.deepEqual(refused.made, [
    `write 0 of ${bytes.length} over`,
    `write ${FILE_PART_BYTES} of ${bytes.length} over`,
    "drop",
  ]);
  const given = boxOf();
  assert.deepEqual(await upload(given.calls, TO, picked("a", bytes), false, going(1)), { ok: false, why: "cancelled" });
  assert.deepEqual(given.made, [`write 0 of ${bytes.length}`, "drop"]);
  const lost = boxOf(undefined, (call) => {
    if (call.startsWith("write")) throw new Error("offline");
    return null;
  });
  await assert.rejects(upload(lost.calls, TO, picked("a", bytes), false, going()), /offline/);
  assert.equal(nth(lost.made, -1), "drop");
  // Shorter on this device than when it was picked.
  const cut = { ...picked("a", bytes.subarray(0, 10)), size: 20 };
  assert.deepEqual(await upload(boxOf().calls, TO, cut, false, going()), { ok: false, why: "changed" });
  const none = boxOf();
  assert.deepEqual(await upload(none.calls, TO, picked("a\nb", bytes), false, going()), { ok: false, why: "badName" });
  const large = { ...picked("a", bytes), size: FILE_MAX_BYTES + 1 };
  assert.deepEqual(await upload(none.calls, TO, large, false, going()), { ok: false, why: "tooBig" });
  assert.deepEqual(none.made, []);
});

test("B43: a download gives nothing when a part is refused, is not the size the box said, or it is given up", async () => {
  const bytes = some(2 * FILE_PART_BYTES);
  const changed = boxOf(bytes, (_, n) => (n === 2 ? "changed" : null));
  assert.deepEqual(await download(changed.calls, TO, going()), { ok: false, why: "changed" });
  assert.deepEqual(await download(boxOf(bytes).calls, TO, going(1)), { ok: false, why: "cancelled" });
  const short = { ...boxOf(bytes).calls, read: async () => ({ ok: true as const, size: 10, stamp: "s", data: "" }) };
  assert.deepEqual(await download(short, TO, going()), { ok: false, why: "changed" });
});

test("B43: each upload has a number of its own, in the form the box takes", () => {
  const ids = new Set(Array.from({ length: 50 }, uploadId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^[0-9a-f]{16}$/);
});
