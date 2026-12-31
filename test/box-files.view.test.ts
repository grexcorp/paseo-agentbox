// The Files screen (B43): what it shows and says (client/box-files-view.ts), and a file's way between this device and
// a box, part by part (client/box-files-transfer.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import {
  FILE_MAX_BYTES,
  FILE_PART_BYTES,
  FILE_REFUSALS,
  TREE_MAX,
  type FileEntry,
  type FileKind,
  type FileRefusal,
  type NotWhole,
} from "../shared/box-files";
import { boxSettingsSchema } from "../shared/box-settings";
import { BOX_TEXTS } from "../client/boxes-texts";
import * as transfer from "../client/box-files-transfer";
import {
  AGAIN_TIMES,
  ANSWERED_TIMES,
  alreadyThere,
  doEach,
  download,
  downloadEach,
  dropZone,
  fromBase64,
  joined,
  pickFolder,
  readDropped,
  SAVES_APART_MS,
  toBase64,
  upload,
  uploadEach,
  uploadId,
  uploadTree,
  type EachEnded,
  type Marked,
  type PickedFile,
  type DroppedEntry,
  type TransferCalls,
  type Tree,
} from "../client/box-files-transfer";
import * as view from "../client/box-files-view";
import {
  above,
  archiveName,
  beginAt,
  boxAgainMs,
  boxToShow,
  carriedTo,
  isSame,
  isWithin,
  downloadName,
  eachText,
  FILE_LIMIT_OPTIONS,
  fileLimitIn,
  FILES_TEXTS,
  folderName,
  folderView,
  into,
  markedDownload,
  missedText,
  nameRefusal,
  namesText,
  packText,
  placesView,
  REFUSAL_TEXTS,
  removeText,
  replaced,
  shown,
  sizeText,
  treeText,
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

test("B43: a workspace's tab shows the box of its project, found by all projects as in Boxes, or says why there is none", () => {
  const projects = [
    { id: "shop", rootPath: "/projects/web-shop" },
    { id: "odd", rootPath: "/projects/Web Shop" },
    { id: "a", rootPath: "/a/api" },
    { id: "b", rootPath: "/b/api" },
  ];
  const why = (id: string | null) => boxToShow(projects, id);
  assert.deepEqual(why("shop"), { box: "web-shop", why: null });
  assert.deepEqual(why("odd"), {
    box: null,
    why: "This project has no box, as its folder name can't be a box name.",
  });
  // The box could be the other project's, so its files are not shown.
  assert.deepEqual(why("a"), { box: null, why: "Two projects have this folder name, so no box is shown." });
  assert.deepEqual(why(null), { box: null, why: "This workspace belongs to no project, so it has no box." });
  // Not read yet: nothing is said of it.
  assert.equal(why("new"), null);
});

test("B43: a workspace's tab begins in the workspace's own folder, a worktree in its own, and with the places where none holds it", () => {
  const places = [
    { place: "project" as const, folder: "/projects/web-shop" },
    { place: "worktrees" as const, folder: "/paseo/worktrees/ab12" },
    { place: "home" as const, folder: "/home/node" },
  ];
  assert.deepEqual(beginAt(places, "/projects/web-shop/"), { place: "project", path: [] });
  assert.deepEqual(beginAt(places, "/projects/web-shop/apps/web"), { place: "project", path: ["apps", "web"] });
  assert.deepEqual(beginAt(places, "/paseo/worktrees/ab12/fix-cart"), { place: "worktrees", path: ["fix-cart"] });
  // A folder that only begins with the same letters, one elsewhere, and one of the host called as the box's home.
  for (const folder of ["/projects/web-shop-2", "/projects", "/home/node/code"])
    assert.equal(beginAt(places, folder), null, folder);
  const within = [places[0]!, { place: "worktrees" as const, folder: "/projects/web-shop/trees" }];
  assert.deepEqual(beginAt(within, "/projects/web-shop/trees/x"), { place: "worktrees", path: ["x"] });
});

test("B43: a project's box that was never made is offered to be created in Boxes, and a box that is missing or stopped is asked for again by itself", () => {
  const none = { state: "read" as const, value: { ok: false as const, why: "noBox" as const } };
  assert.deepEqual(placesView(none, true), {
    state: "refused",
    why: "This project has no box yet. Create it in Boxes.",
    boxes: true,
  });
  assert.deepEqual(placesView(none), { state: "refused", why: REFUSAL_TEXTS.noBox, boxes: true });
  const again = FILE_REFUSALS.filter((why) => boxAgainMs({ ok: false, why }) !== false);
  assert.deepEqual(again.toSorted(), ["noBox", "notRunning"]);
  assert.deepEqual([boxAgainMs({ ok: true }), boxAgainMs(undefined)], [false, false]);
  // The places fail only where Podman gives no answer, which says nothing of a box.
  const failed = { ok: false as const, why: "failed" as const };
  assert.deepEqual(placesView({ state: "read", value: failed }, true), {
    state: "refused",
    why: "Podman didn't answer. Boxes says why.",
    boxes: true,
  });
  assert.notEqual(boxAgainMs(failed, true), false);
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
  // How several folders go up at once, only where the app can take them.
  const hint = (transfers: boolean) => {
    const shown = folderView(listing([]), TOP, transfers);
    return shown.state === "read" ? shown.said[0]!.text : null;
  };
  assert.deepEqual([hint(true), hint(false)], ["Drag files and folders here to upload them", null]);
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
      ...{
        put: () => assert.fail("no folder goes up"),
        there: () => assert.fail("nothing is looked up"),
        ...{ pause: noPause, now: () => 0 },
      },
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
  assert.deepEqual(await run({ b: "lost" }), {
    wrote: ["a", ...Array<string>(AGAIN_TIMES + 1).fill("b")],
    ended: { did: 1, stayed: [], early: "unread" },
  });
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
  return filesScreenWith({}, ...more);
}

/** The same with what a workspace's tab hands it besides. */
function filesScreenWith(tab: { beginsIn?: string; onHolds?(holds: boolean): void }, ...more: string[]) {
  const waiting: Record<
    "change" | "changeEach" | "read" | "write" | "put" | "there",
    Array<(answer: object) => void>
  > = { change: [], changeEach: [], read: [], write: [], put: [], there: [] };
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
  const trees: Array<(tree: Tree) => void> = [];
  const pickFolder = () => new Promise<Tree>((go) => trees.push(go));
  type Zone = Parameters<typeof transfer.dropZone>[1];
  let zone: Zone | null = null;
  const dropZone = (_: unknown, handlers: Zone) => void (zone = handlers);
  const pickFiles = () => new Promise<readonly PickedFile[]>((go) => picks.push(go));
  const calls = {
    ...view,
    ...transfer,
    pickFiles,
    pickFolder,
    dropZone,
    known,
    change: wait("change"),
    changeEach: wait("changeEach"),
  };
  const draw = mounted<[object], Drawn>("client/box-files-screen.tsx", "Files", {
    ...calls,
    ...{ filePlacesRpc: null, fileListRpc: null, fileReadRpc: wait("read"), fileWriteRpc: wait("write") },
    ...{ filePutRpc: wait("put"), fileThereRpc: wait("there") },
    ...{ fileChangeRpc: calls.change, fileEntriesRpc: calls.changeEach, useRpc: (call: unknown) => call },
    ...{ BOX_FILES_KEY: "files", FILES_KEYS: [], SPACE: {}, readAgainHead: () => null, useReadAgain: () => null },
    ...{ boxPlacesKey: () => "places", boxFolderKey: () => "folder", useNav: () => ({}) },
    useQueryClient: () => ({ invalidateQueries: async () => undefined }),
    useQuery: ({ queryKey }: { queryKey: keyof typeof reads }) => ({ data: reads[queryKey], isSuccess: true }),
  });
  const shows = () =>
    draw({ ...tab, box: "web-shop", zone: { current: null }, theme: {}, layout: { platform: "web", compact: false } });
  const rows = () => drawnIn(shows(), "List")[0]!.props.rows as ListRow[];
  const row = (title: string) => rows().find((one) => one.title === title)!;
  const press = (title: string, label: string) => {
    const { more, below } = row(title);
    const { actions } = ((more ?? below) as unknown as Drawn).props as { actions: RowAction[] };
    actions.find((action) => action.label === label)!.onPress();
  };
  const dialog = <Props>(tag: string) => drawnIn(shows(), tag)[0]!.props as Props;
  /** *Delete* in its dialog, which closes. */
  const confirmed = () => {
    const { close, remove } = dialog<{ close(): void; remove(): void }>("RemoveModal");
    close();
    remove();
  };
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
      confirmed();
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
    /** *Upload Folder…* in the folder shown, and what the reader picks for it once `pick` is called. */
    uploadFolder() {
      press("This folder", "Upload Folder…");
      return { pick: async (tree: Tree) => (trees.shift()!(tree), await turn()) };
    },
    /** What is dragged over the screen now, and dropped there. */
    zone: () => (shows(), zone!),
    leave: () => draw.leave(),
    /** How many calls wait for an answer. */
    waits: () => Object.values(waiting).reduce((sum, calls) => sum + calls.length, 0),
    dialogs: () => ["LargeModal", "ReplaceModal"].filter((tag) => drawnIn(shows(), tag).length > 0),
    dialog,
    press,
    removeMarked: () => confirmed(),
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

test("B43: a workspace's tab opens its folder once, and tells Paseo while an upload runs, so the tab stays and asks before it closes", async () => {
  const told: boolean[] = [];
  const screen = filesScreenWith({ beginsIn: "/projects/web-shop/src", onHolds: (holds) => void told.push(holds) });
  assert.equal(screen.row("This folder").line!.text, "Project folder / src");
  // The way up is free: it isn't led back.
  screen.go("Up to Project folder");
  screen.go("All folders");
  assert.deepEqual(
    screen.rows().map(({ title }) => title),
    ["Project folder"],
  );
  screen.go("Project folder");
  assert.equal(told.includes(true), false);
  const { pick } = screen.upload();
  await pick({ name: "a.txt", size: 1, slice: () => new Blob(["a"]) } as unknown as PickedFile);
  screen.rows();
  assert.equal(told.at(-1), true);
  // What went wrong stays told until it is dismissed.
  await screen.answer("write", { ok: false, why: "full" });
  // The upload given up is taken away.
  await screen.answer("change", { ok: true });
  assert.equal(screen.told().length, 1);
  assert.equal(told.at(-1), true);
  screen.dismiss("This folder");
  screen.rows();
  assert.equal(told.at(-1), false);
  // So does an upload that waits for an answer to its question.
  const again = screen.upload();
  await again.pick({ name: "old", size: 1, slice: () => new Blob(["a"]) } as unknown as PickedFile);
  assert.deepEqual(screen.dialogs(), ["ReplaceModal"]);
  assert.equal(told.at(-1), true);
  screen.leave();
  assert.equal(told.at(-1), false);
});

test("B43: a workspace's tab keeps its files while they hold something, also when the project's box can't be told any more", () => {
  const shop = { id: "shop", rootPath: "/a/api" };
  let projects = [shop];
  let workspace: object | null = { projectId: "shop", directory: "/a/api" };
  const modified: boolean[] = [];
  const draw = mounted<[object], Drawn>("client/box-files-panel.tsx", "BoxFilesPanel", {
    ...{ boxToShow, FILES_TEXTS, useWorkspace: () => workspace, useTabProjects: () => ({ projects }) },
    useCallback: (fn: unknown) => fn,
  });
  const shows = () =>
    draw({ host: { id: "h" }, workspaceId: "w", tab: { setModified: (is: boolean) => void modified.push(is) } });
  const files = () => drawnIn(shows(), "BoxFiles")[0]?.props as { key: string; onHolds(is: boolean): void } | undefined;
  const { key } = files()!;
  files()!.onHolds(true);
  projects = [shop, { id: "other", rootPath: "/b/api" }];
  assert.equal(files()?.key, key);
  workspace = null;
  assert.equal(files()?.key, key);
  files()!.onHolds(false);
  assert.equal(files(), undefined);
  assert.equal(drawnIn(shows(), "ReadingSection").length, 1);
  workspace = { projectId: "shop", directory: "/a/api" };
  assert.match(String(drawnIn(shows(), "Notice")[0]!.props.text), /^Two projects/);
  assert.deepEqual(modified, [true, false]);
});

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
    [100 * 1024 * 1024, "100 MB"],
    [5.99 * 1024 ** 3, "5.9 GB"],
    [2048 * 1024 ** 4, "2048 TB"],
  ];
  for (const [bytes, text] of sizes) assert.equal(sizeText(bytes), text);
});

test("B43: the largest file is one of a few sizes, 100 MB unless chosen, and what is over it names the setting as it stands in Boxes", () => {
  assert.deepEqual(
    FILE_LIMIT_OPTIONS.map(({ label }) => label),
    ["100 MB", "250 MB", "500 MB", "1 GB", "2 GB", "5 GB"],
  );
  assert.deepEqual([fileLimitIn("1024"), fileLimitIn("7"), fileLimitIn("")], [1024, undefined, undefined]);
  assert.equal(boxSettingsSchema.parse({}).fileLimitMb, 100);
  for (const fileLimitMb of [0, 99, 10240, "100", null])
    assert.equal(boxSettingsSchema.safeParse({ fileLimitMb }).success, false, String(fileLimitMb));
  const { fileLimit, fileLimitHint } = BOX_TEXTS.settings;
  assert.ok(REFUSAL_TEXTS.tooBig.includes(fileLimit));
  assert.ok(fileLimit.length <= 40 && fileLimitHint.length <= 80 && !fileLimitHint.endsWith("."));
});

/** An upload waits before it sends a part again: no time passes for that here. */
const noPause = () => Promise.resolve();
/** What Paseo throws for a call the host answered with an error. */
const answeredError = () => Object.assign(new Error("not there"), { name: "DaemonRpcError" });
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
    ...{
      put: () => assert.fail("no folder goes up"),
      there: () => assert.fail("nothing is looked up"),
      pause: noPause,
      now: () => 0,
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

/** A connection that is gone from call number `from` on, for `times` calls, which the box did or did not get. */
function lossy(calls: TransferCalls, from: number, times: number, got: boolean, why?: "late" | "error") {
  const sent: { offset: number; again: unknown }[] = [];
  const pauses: number[] = [];
  const write: TransferCalls["write"] = async (input) => {
    sent.push({ offset: input.offset, again: input.again });
    const gone = sent.length >= from && sent.length < from + times;
    if (!gone) return { ok: true, mark: `m${sent.length}` };
    if (got) await calls.write(input);
    if (why === "late") return { ok: false, why };
    if (why === "error") throw answeredError();
    throw new Error("offline");
  };
  const now = () => pauses.reduce((sum, ms) => sum + ms, 0);
  return { sent, pauses, calls: { ...calls, write, now, pause: async (ms: number) => void pauses.push(ms) } };
}

test("B43: an upload whose connection is lost, or whose box had no time, waits, says so and goes on at the same part, and Cancel ends the wait", async () => {
  const bytes = some(3 * FILE_PART_BYTES);
  for (const why of [undefined, "late", "error"] as const) {
    const box = lossy(boxOf().calls, 2, 3, false, why);
    const told: [number, boolean][] = [];
    const how = { given: () => false, progress: (share: number, waits = false) => void told.push([share, waits]) };
    assert.deepEqual(await upload(box.calls, TO, picked("a", bytes), false, how), { ok: true, value: null });
    const second = (since: number) => ({ offset: FILE_PART_BYTES, again: { mark: "m1", since } });
    assert.deepEqual(box.sent, [
      { offset: 0, again: undefined },
      { offset: FILE_PART_BYTES, again: undefined },
      ...[second(1_000), second(3_000), second(6_000)],
      { offset: 2 * FILE_PART_BYTES, again: undefined },
    ]);
    // One second, then two, then three.
    assert.deepEqual(box.pauses, Array(6).fill(1_000));
    const third = 1 / 3;
    assert.deepEqual(told, [
      [third, false],
      ...Array.from({ length: 3 }, () => [third, true] as [number, boolean]),
      [2 * third, false],
      [1, false],
    ]);
  }
  const box = boxOf();
  const gone = lossy(box.calls, 1, Infinity, false);
  let given = false;
  const pause = async () => void (given = true);
  const how = { given: () => given, progress: () => undefined };
  assert.deepEqual(await upload({ ...gone.calls, pause }, TO, picked("a", bytes), false, how), {
    ok: false,
    why: "cancelled",
  });
  assert.deepEqual([gone.sent.length, box.made], [1, ["drop"]]);
});

test("B43: what is answered with an error or no time again and again is soon taken at its word, a lost connection is not", async () => {
  const one = some(5);
  const late = lossy(boxOf().calls, 1, Infinity, false, "late");
  assert.deepEqual(await upload(late.calls, TO, picked("a", one), false, going()), { ok: false, why: "late" });
  const error = lossy(boxOf().calls, 1, Infinity, false, "error");
  await assert.rejects(upload(error.calls, TO, picked("a", one), false, going()), /not there/);
  const gone = lossy(boxOf().calls, 1, Infinity, false);
  await assert.rejects(upload(gone.calls, TO, picked("a", one), false, going()), /offline/);
  assert.deepEqual(
    [late, error, gone].map(({ sent }) => sent.length),
    [ANSWERED_TIMES + 1, ANSWERED_TIMES + 1, AGAIN_TIMES + 1],
  );
  // The last try is the last one, also when just that one is answered that there was no time.
  let tries = 0;
  const write: TransferCalls["write"] = async () => {
    if (++tries > AGAIN_TIMES + 10) return { ok: true };
    if (tries === AGAIN_TIMES + 1) return { ok: false, why: "late" };
    throw new Error("offline");
  };
  await assert.rejects(upload({ ...boxOf().calls, write }, TO, picked("a", one), false, going()), /offline/);
  assert.equal(tries, AGAIN_TIMES + 2);
});

test("B43: an upload given up while its last part has no answer says so only when nothing of it can be there", async () => {
  const run = async (dropped: { ok: true } | { ok: false; why: "gone" } | null, size = FILE_PART_BYTES + 5) => {
    let given = false;
    const calls: TransferCalls = {
      ...lossy(boxOf().calls, size > FILE_PART_BYTES ? 2 : 1, Infinity, true).calls,
      pause: async () => void (given = true),
      drop: async () => dropped ?? Promise.reject(new Error("offline")),
    };
    const how = { given: () => given, progress: () => undefined };
    return upload(calls, TO, picked("a", some(size)), true, how).catch(() => "unread");
  };
  assert.deepEqual(await run({ ok: true }), { ok: false, why: "cancelled" });
  // Placed already, or nobody can tell.
  assert.equal(await run({ ok: false, why: "gone" }), "unread");
  assert.equal(await run(null), "unread");
  // All of it in one part: a call still on its way makes it anew.
  assert.equal(await run({ ok: true }, 5), "unread");
});

test("B43: folders that go up while the connection is lost go on with the same batch, told that some of it may be there", async () => {
  const tree = treeOf({ "shop/a": some(5), "shop/b": some(5) });
  const { box, has } = treeBox();
  const asked: unknown[] = [];
  const ids = new Set<string>();
  const put: TransferCalls["put"] = async (input) => {
    asked.push(input.again);
    ids.add(input.id);
    if (asked.length < 3) throw new Error("offline");
    return box.put(input);
  };
  assert.deepEqual(await uploadTree({ ...box, put }, tree, OPEN, new Set(), going()), {
    did: 2,
    stayed: [],
    early: null,
  });
  const again = { mark: null, since: 0 };
  assert.deepEqual([asked, ids.size], [[undefined, again, again], 1]);
  // Given up meanwhile, more of it than was answered may be there.
  let given = false;
  const lost: TransferCalls = {
    ...box,
    put: async () => Promise.reject(new Error("offline")),
    pause: async () => void (given = true),
  };
  const how = { given: () => given, progress: () => undefined };
  assert.deepEqual(await uploadTree(lost, tree, OPEN, new Set(), how), { did: 0, stayed: [], early: "unread" });
  assert.deepEqual([...has.keys()], ["open/shop", "open/shop/a", "open/shop/b"]);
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

const bytesOf = (text: string) => new Uint8Array(Buffer.from(text));
/** What was read of `files`, each by its path, and of the folders above them and `empty`. */
function treeOf(files: Record<string, Uint8Array>, empty: string[] = []): Tree {
  const paths = Object.keys(files).map((path) => path.split("/"));
  const folders = new Set(paths.flatMap((path) => path.slice(0, -1).map((_, i) => path.slice(0, i + 1).join("/"))));
  return {
    folders: [...folders, ...empty].map((path) => path.split("/")),
    files: Object.entries(files).map(([path, bytes]) => ({
      path: path.split("/"),
      file: picked(path.split("/").at(-1)!, bytes),
    })),
    ...{ unread: [], large: [] },
  };
}

/** A box that keeps what is put into it by path; `refuse` answers for a path, `most` how many things a call comes to. */
function treeBox(refuse: Record<string, FileRefusal | "lost"> = {}, most = Infinity) {
  const has = new Map<string, Uint8Array | null>();
  const calls: { does: string; count: number; bytes: number }[] = [];
  const parts = new Map<string, Uint8Array[]>();
  const whole = (path: string[], below: string[]) => [...path, ...below].join("/");
  const box: TransferCalls = {
    read: () => assert.fail("nothing is read"),
    drop: async () => ({ ok: true }),
    pause: noPause,
    now: () => 0,
    write: async ({ path, offset, size, data }) => {
      const name = path.join("/");
      calls.push({ does: `write ${name}`, count: 1, bytes: size });
      const why = refuse[name];
      if (why !== undefined && why !== "lost") return { ok: false, why };
      parts.set(name, [...(offset === 0 ? [] : parts.get(name)!), fromBase64(data)]);
      has.set(name, new Uint8Array(Buffer.concat(parts.get(name)!)));
      return { ok: true };
    },
    there: async ({ path, paths }) => {
      calls.push({ does: "there", count: paths.length, bytes: 0 });
      const asked = paths.slice(0, most);
      if (asked.some((below) => refuse[whole(path, below)] === "lost")) throw new Error("offline");
      const found = asked.flatMap((below, nth) => {
        const it = has.get(whole(path, below));
        return it === undefined ? [] : [{ nth, kind: it === null ? ("folder" as const) : ("file" as const) }];
      });
      return { ok: true, did: asked.length, found };
    },
    put: async ({ path, things, data }) => {
      const bytes = fromBase64(data);
      calls.push({ does: "put", count: things.length, bytes: bytes.length });
      const stayed: { nth: number; why: FileRefusal }[] = [];
      let at = 0;
      const came = things.slice(0, most);
      for (const [nth, thing] of came.entries()) {
        const name = whole(path, thing.path);
        const mine = thing.kind === "file" ? bytes.slice(at, (at += thing.size)) : null;
        const why = refuse[name];
        if (why === "lost") throw new Error("offline");
        if (why !== undefined) stayed.push({ nth, why });
        else if (thing.kind === "file" && has.has(name) && !thing.replace) stayed.push({ nth, why: "exists" });
        // As the box says it where the folder is missing.
        else if (thing.path.length > 1 && has.get(whole(path, thing.path.slice(0, -1))) !== null)
          stayed.push({ nth, why: "gone" });
        else has.set(name, mine);
      }
      return { ok: true, did: came.length, stayed };
    },
  };
  return { box, has, calls };
}
const OPEN = () => ({ box: "web-shop", place: "project" as const, path: ["open"] });

test("B43: folders go up with all in them, many small files in one call, a large one part by part, each unchanged", async () => {
  const big = some(FILE_PART_BYTES + 3);
  const files = Object.fromEntries(
    Array.from({ length: TREE_MAX + 20 }, (_, i) => [`shop/src/f${i}`, bytesOf(`${i}`)]),
  );
  const tree = treeOf(
    { ...files, "shop/big": big, "docs/half": some(700_000), "docs/other": some(700_000), top: some(3) },
    ["docs/empty"],
  );
  const { box, has, calls } = treeBox({}, 300);
  const way = going();
  const ended = await uploadTree(box, tree, OPEN, new Set(), way);
  assert.deepEqual(ended, { did: tree.files.length + 1, stayed: [], early: null });
  assert.equal(treeText(tree, ended).text, `Uploaded ${tree.files.length + 1} entries.`);
  for (const { path, file } of tree.files) {
    const there = has.get(["open", ...path].join("/"))!;
    assert.deepEqual(Buffer.from(there), Buffer.from(await file.slice(0, file.size).arrayBuffer()), path.join("/"));
  }
  assert.equal(has.get("open/docs/empty"), null);
  const puts = calls.filter(({ does }) => does === "put");
  assert.ok(puts.length <= 6, `${puts.length} calls`);
  assert.ok(puts.every(({ count, bytes }) => count <= TREE_MAX && bytes <= FILE_PART_BYTES));
  assert.equal(calls.filter(({ does }) => does === "write open/shop/big").length, 2);
  assert.ok(way.shares.every((share, i) => share >= (way.shares[i - 1] ?? 0) && share <= 1));
  assert.equal(way.shares.at(-1), 1);
});

test("B43: of folders that go up, what is refused holds up nothing else, and a refused folder gives its reason to all in it", async () => {
  const tree = treeOf(
    {
      ...{
        "shop/a": bytesOf("a"),
        "shop/no/b": bytesOf("b"),
        "shop/no/deep/c": bytesOf("c"),
        "shop/there": bytesOf("d"),
      },
      ...{ "shop/over": bytesOf("new"), "shop/bad\nname": bytesOf("e"), "shop/e": bytesOf("e") },
    },
    ["shop/no/empty"],
  );
  tree.unread.push(["shop", "locked"]);
  tree.files.push({ path: ["shop", "huge"], file: { ...picked("huge", some(1)), size: FILE_MAX_BYTES + 1 } });
  tree.files.push({ path: ["shop", "cut"], file: { ...picked("cut", some(1)), size: 2 } });
  const { box, has } = treeBox({ "open/shop/no": "denied" });
  has.set("open/shop", null);
  for (const name of ["there", "over"]) has.set(`open/shop/${name}`, bytesOf("old"));
  const ended = await uploadTree(box, tree, OPEN, new Set(["shop/over"]), going());
  assert.equal(ended.early, null);
  assert.equal(ended.did, 11);
  assert.deepEqual(Object.fromEntries(ended.stayed.map(({ name, why }) => [name, why])), {
    ...{ "shop/locked": "notRead", "shop/no/b": "denied", "shop/no/deep/c": "denied", "shop/no/empty": "denied" },
    ...{ "shop/there": "exists", "shop/bad\nname": "badName", "shop/huge": "tooBig", "shop/cut": "changed" },
  });
  const text = (name: string) => Buffer.from(has.get(`open/shop/${name}`)!).toString();
  assert.deepEqual([text("a"), text("e"), text("over"), text("there")], ["a", "e", "new", "old"]);
  const { tone, text: said } = treeText(tree, ended);
  assert.equal(tone, "danger");
  assert.match(said, /^3 of 11 entries uploaded\. “shop\/locked”: This device didn't let it be read\./);
  assert.match(said, /“shop\/no\/empty” and 2 more: The box's own user isn't allowed/);
});

test("B43: of two files that go up under one name the second is told as there already, never put over the first", async () => {
  const twice = (text: string) => ({ path: ["shop", "x"], file: picked("x", bytesOf(text)) });
  const tree: Tree = { ...treeOf({}), folders: [["shop"]], files: [twice("one"), twice("two")] };
  const { box, has } = treeBox();
  has.set("open/shop", null);
  has.set("open/shop/x", bytesOf("old"));
  const looked = await alreadyThere(box, tree, OPEN, going());
  assert.deepEqual(looked, { ok: true, value: ["shop/x"] });
  const ended = await uploadTree(box, tree, OPEN, new Set(["shop/x"]), going());
  assert.deepEqual(ended, { did: 2, stayed: [{ name: "shop/x", why: "exists" }], early: null });
  assert.equal(Buffer.from(has.get("open/shop/x")!).toString(), "one");
  // The same for files picked one by one, as from a list of what a search found.
  const single = boxOf();
  const files = [picked("x", some(1)), picked("x", some(2))];
  const each = await uploadEach(
    single.calls,
    files,
    () => ({ entry: TO, replace: true }),
    () => going(),
  );
  assert.deepEqual(each, { did: 2, stayed: [{ name: "x", why: "exists" }], early: null });
  assert.deepEqual(single.made, ["write 0 of 1 over"]);
});

test("B43: Cancel and a lost answer end an upload of folders, and what was put there before stays and is counted", async () => {
  const files = Object.fromEntries(["a", "b", "c", "d"].map((name) => [`shop/${name}`, some(600_000)]));
  const tree = treeOf(files);
  const given = treeBox();
  // Asked before each batch is filled and again before it is sent.
  assert.deepEqual(await uploadTree(given.box, tree, OPEN, new Set(), going(4)), {
    did: 2,
    stayed: [],
    early: "cancelled",
  });
  assert.deepEqual([...given.has.keys()], ["open/shop", "open/shop/a", "open/shop/b"]);
  const lost = treeBox({ "open/shop/c": "lost" });
  assert.deepEqual(await uploadTree(lost.box, tree, OPEN, new Set(), going()), { did: 2, stayed: [], early: "unread" });
});

test("B43: before folders go up, only files that would take another's place are named, and nothing in a new folder is asked for", async () => {
  const tree = treeOf({
    "shop/a": some(1),
    "shop/src/b": some(1),
    "shop/kind": some(1),
    "new/a": some(1),
    top: some(1),
  });
  const { box, has, calls } = treeBox({}, 2);
  for (const name of ["shop", "shop/src", "shop/kind"]) has.set(`open/${name}`, null);
  for (const name of ["shop/src/b", "top"]) has.set(`open/${name}`, some(1));
  assert.deepEqual(await alreadyThere(box, tree, OPEN, going()), { ok: true, value: ["shop/src/b", "top"] });
  assert.deepEqual(
    calls.map(({ count }) => count),
    [3, 1, 3, 1],
  );
  assert.deepEqual(await alreadyThere(box, tree, OPEN, going(1)), { ok: false, why: "cancelled" });
  const lost = treeBox({ "open/new": "lost" });
  assert.deepEqual(await alreadyThere(lost.box, tree, OPEN, going()), { ok: false, why: "unread" });
});

/** A dropped entry: a folder of others, a file with its text, or, null, one that can't be read. */
type Dropped = { [name: string]: Dropped } | string | null;
function dropped(name: string, what: Dropped, read: string[] = []): DroppedEntry {
  const isDirectory = typeof what === "object" && what !== null;
  return {
    ...{ name, isDirectory },
    file: (done, failed) => (what === null ? failed(new Error("no")) : done(picked(name, bytesOf(String(what))))),
    createReader: () => {
      read.push(name);
      const left = Object.entries(isDirectory ? what : {}).map(([name, what]) => dropped(name, what, read));
      return {
        // Some at a time, as Chromium does, and none at the end.
        readEntries: (done, failed) => (name === "shut" ? failed(new Error("no")) : done(left.splice(0, 2))),
      };
    },
  };
}
const pathsOf = ({ folders, files, unread, large }: Tree) => ({
  folders: folders.map((path) => path.join("/")).sort(),
  files: files.map(({ path }) => path.join("/")).sort(),
  unread: unread.map((path) => path.join("/")).sort(),
  large: large.map(({ path }) => path.join("/")).sort(),
});

test("B43: what is dropped is read folder by folder, several at once; node_modules and .git below one wait for an answer", async () => {
  const read: string[] = [];
  const shop = {
    ...{ a: "1", b: "2", c: "3", empty: {}, locked: null, shut: { x: "" } },
    ...{ node_modules: { x: { ".git": { HEAD: "" }, "i.js": "" } }, src: { ".git": "gitdir: elsewhere", d: "4" } },
  };
  const found: number[] = [];
  const reading = { given: () => false, found: (files: number) => void found.push(files) };
  const tree = await readDropped(
    [dropped("shop", shop, read), dropped("docs", { e: "5" }, read), dropped("f", "6")],
    reading,
  );
  const seen = pathsOf(tree);
  assert.deepEqual(seen, {
    folders: ["docs", "shop", "shop/empty", "shop/shut", "shop/src"],
    files: ["docs/e", "f", "shop/a", "shop/b", "shop/c", "shop/src/.git", "shop/src/d"],
    unread: ["shop/locked", "shop/shut"],
    large: ["shop/node_modules"],
  });
  assert.equal(found.at(-1), 7);
  assert.ok(!read.includes("node_modules"), "it is read only once it is to go");
  const more = await tree.large[0]!.read(reading);
  const inLarge = ["shop/node_modules/x/.git/HEAD", "shop/node_modules/x/i.js"];
  assert.deepEqual(pathsOf(joined([tree, more])).files, [...seen.files, ...inLarge].sort());
  assert.deepEqual(more.large, []);
  // One that was itself dropped goes without a question.
  assert.deepEqual(pathsOf(await readDropped([dropped(".git", { HEAD: "" })], reading)).files, [".git/HEAD"]);
  // A device that gives no answer holds up neither Cancel nor what is started next.
  const silent = { ...dropped("silent", {}), createReader: () => ({ readEntries: () => undefined }) };
  const from = Date.now();
  await readDropped([silent], { ...reading, given: () => Date.now() - from > 20 });
  // A folder that leads into itself ends at the depth the box takes.
  const loop: Dropped = {};
  loop["again"] = loop;
  assert.equal((await readDropped([dropped("loop", loop)], reading)).folders.length, 65);
  assert.deepEqual(pathsOf(await readDropped([dropped("shop", shop)], { ...reading, given: () => true })).folders, []);
});

test("B43: a picked folder comes with its folders, each before what is in it, and its large ones apart", async (t) => {
  const page = globalThis as unknown as { document?: object };
  t.after(() => delete page.document);
  const paths = ["shop/src/deep/a", "shop/.git/HEAD", "shop/.git/refs/x", "shop/b", "shop/src/node_modules/x/i.js"];
  const input: Record<string, unknown> = {
    files: paths.map((path) => ({ ...picked(path.split("/").at(-1)!, some(1)), webkitRelativePath: path })),
    addEventListener: (event: string, then: () => void) => void (event === "change" && setImmediate(then)),
    click: () => undefined,
  };
  page.document = { createElement: () => input };
  const tree = await pickFolder();
  assert.deepEqual([input.type, input.webkitdirectory], ["file", true]);
  assert.deepEqual(tree.folders, [["shop"], ["shop", "src"], ["shop", "src", "deep"]]);
  assert.deepEqual(pathsOf(tree).files, ["shop/b", "shop/src/deep/a"]);
  assert.deepEqual(pathsOf(tree).large, ["shop/.git", "shop/src/node_modules"]);
  // A browser that knows no folder dialog picks files instead, and names no folder.
  input.files = [{ ...picked("photo.jpg", some(1)), webkitRelativePath: "" }];
  assert.deepEqual(pathsOf(await pickFolder()), { folders: [], files: ["photo.jpg"], unread: [], large: [] });
  const reading = { given: () => false, found: () => undefined };
  const all = joined([tree, ...(await Promise.all(tree.large.map(({ read }) => read(reading))))]);
  assert.deepEqual(pathsOf(all).files, [...paths].sort());
  assert.equal(new Set(pathsOf(all).folders).size, all.folders.length);
});

test("B43: files dragged over the screen are taken only where they can go, and never open in Paseo's place", () => {
  const heard = new Map<string, (event: object) => void>();
  const inside = {};
  /** What hears the event once the screen's view, or a dialog beside it, let it by. */
  const page = new Map<string, (event: object) => void>();
  const node = {
    ownerDocument: {
      addEventListener: (event: string, then: (event: object) => void) => void page.set(event, then),
      removeEventListener: (event: string) => void page.delete(event),
    },
    contains: (other: object | null) => other === inside,
    addEventListener: (event: string, then: (event: object) => void) => void heard.set(event, then),
    removeEventListener: (event: string) => void heard.delete(event),
  };
  let takes = true;
  const said: unknown[] = [];
  const stop = dropZone(node, {
    takes: () => takes,
    over: (is) => void said.push(is),
    drop: (entries) => void said.push(entries.map(({ name }) => name)),
  });
  const fire = (type: string, more: object = {}, types = ["Files"], where = heard) => {
    let stopped = false;
    const items = ["shop", null, "a"].map((name) => ({ webkitGetAsEntry: () => name && dropped(name, "") }));
    const dataTransfer = { types, items, dropEffect: "" };
    where.get(type)!({ preventDefault: () => (stopped = true), relatedTarget: null, dataTransfer, ...more });
    return [stopped, dataTransfer.dropEffect];
  };
  assert.deepEqual(fire("dragover"), [true, "copy"]);
  fire("dragleave", { relatedTarget: inside });
  fire("dragleave");
  fire("drop");
  assert.deepEqual(said.splice(0), [true, false, false, ["shop", "a"]]);
  takes = false;
  assert.deepEqual([fire("dragover"), fire("drop")[0]], [[true, "none"], true]);
  assert.deepEqual(said.splice(0), [false, false]);
  // Text dragged in a field is the field's own.
  assert.deepEqual(fire("drop", {}, ["text/plain"])[0], false);
  // Beside the screen, as over an open dialog, nothing is taken and the browser opens nothing; but where another part of
  // Paseo took it already, it goes on as that part said.
  takes = true;
  assert.deepEqual(
    [fire("dragover", {}, ["Files"], page), fire("drop", {}, ["Files"], page)[0]],
    [[true, "none"], true],
  );
  assert.deepEqual(fire("dragover", { defaultPrevented: true }, ["Files"], page), [false, ""]);
  assert.deepEqual(fire("drop", {}, ["text/plain"], page)[0], false);
  assert.deepEqual(said, []);
  stop();
  assert.deepEqual([heard.size, page.size], [0, 0]);
  // The phone app's views hear no such events.
  dropZone(null, { takes: () => true, over: () => undefined, drop: () => undefined })();
});

test("B43: folders go up only once large ones in them and files they replace were asked about, by the names of then", async () => {
  const modules = treeOf({ "shop/node_modules/i.js": bytesOf("js") });
  const shop = (): Tree => ({
    ...treeOf({ "shop/a": bytesOf("a") }),
    large: [{ path: ["shop", "node_modules"], read: async () => modules }],
  });
  const answers = { did: 1, stayed: [], ok: true };
  const screen = filesScreen();
  screen.go("Project folder");
  screen.go("src");
  // The folder it goes to is renamed meanwhile; the box answers that once a dialog is open.
  const folder = screen.uploadFolder();
  screen.rename("This folder", "lib");
  await folder.pick(shop());
  assert.deepEqual(screen.dialogs(), ["LargeModal"]);
  const large = screen.dialog<{ names: string[]; leave(): void; close(): void }>("LargeModal");
  assert.deepEqual(large.names, ["shop/node_modules"]);
  // While a dialog is open nothing more is taken.
  assert.equal(screen.zone().takes(), false);
  large.close();
  large.leave();
  await turn();
  await screen.answer("there", { ...answers, found: [{ nth: 0, kind: "folder" }] });
  await screen.answer("there", { ...answers, found: [{ nth: 0, kind: "file" }] });
  assert.deepEqual(screen.dialogs(), ["ReplaceModal"]);
  await screen.answer("change", { ok: true });
  const replace = screen.dialog<{ names: string[]; replace(): void; close(): void }>("ReplaceModal");
  assert.deepEqual(replace.names, ["shop/a"]);
  assert.deepEqual(screen.told(), []);
  replace.close();
  replace.replace();
  await turn();
  assert.deepEqual(screen.askedAt(), ["lib"]);
  await screen.answer("put", { ...answers, did: 2 });
  assert.deepEqual(screen.told(), [["This folder", "Uploaded “shop/a”."]]);
  // Dropped, with the large folder along: all of it goes in one upload.
  const drops = screen.zone();
  assert.equal(drops.takes(), true);
  drops.drop([dropped("shop", { a: "a", node_modules: { "i.js": "js" } })]);
  await turn();
  assert.equal(screen.zone().takes(), false);
  const all = screen.dialog<{ all(): void; close(): void }>("LargeModal");
  all.close();
  all.all();
  await turn();
  await screen.answer("there", { ...answers, found: [] });
  await screen.answer("put", { ...answers, did: 4 });
  assert.deepEqual(screen.told(), [["This folder", "Uploaded 2 files."]]);
  // What is there could not be looked up, so nothing goes up.
  drops.drop([dropped("b", "b")]);
  await turn();
  await screen.answer("there", { ok: false, why: "notRunning" });
  assert.deepEqual(screen.told(), [["This folder", REFUSAL_TEXTS.notRunning]]);
  assert.equal(screen.zone().takes(), true);
});

test("B43: what is picked while something else is under way is told as not uploaded, beside what became of that, and nothing is done once the screen is left", async () => {
  const one = treeOf({ a: bytesOf("a") });
  const missed = "“a” wasn't uploaded, as something else was still under way. Pick it again.";
  const done = { ok: true, did: 1, stayed: [] };
  for (const which of ["folder", "files"] as const) {
    const start = (screen: ReturnType<typeof filesScreen>) => {
      if (which === "folder") {
        const { pick } = screen.uploadFolder();
        return () => pick(one);
      }
      const { pick } = screen.upload();
      return () => pick(picked("a", some(1)));
    };
    const opened = () => {
      const screen = filesScreen();
      screen.go("Project folder");
      return { screen, pick: start(screen) };
    };
    // While entries are deleted: what stayed of them is told as well.
    const { screen, pick } = opened();
    screen.remove("old");
    await pick();
    assert.equal(screen.waits(), 1, "only the deletion runs");
    assert.deepEqual(screen.told(), [["This folder", missed]], which);
    await screen.answer("changeEach", { ...done, stayed: [{ name: "old", why: "denied" }] });
    assert.equal(screen.waits(), 0, which);
    const stayed = `“old” wasn't deleted. ${REFUSAL_TEXTS.denied}`;
    assert.deepEqual(screen.told().flat().sort(), ["This folder", "old", missed, stayed].sort(), which);
    // Picked again it goes up, and the notice is gone; picking nothing leaves it.
    await screen.upload().pick();
    assert.ok(screen.told().flat().includes(missed), which);
    await start(screen)();
    assert.ok(!screen.told().flat().includes(missed), which);
    // At each step of an upload of folders, also while it asks; that upload goes on as if nothing was picked.
    for (const step of ["read", "looked up", "asked", "put"] as const) {
      const { screen, pick } = opened();
      let give = () => {};
      const file = (then: (file: PickedFile) => void) => void (give = () => then(picked("old", some(1))));
      screen.zone().drop([{ ...dropped("old", ""), file } as DroppedEntry]);
      await turn();
      if (step === "read") await pick();
      give();
      await turn();
      if (step === "looked up") await pick();
      await screen.answer("there", { ...done, found: [{ nth: 0, kind: "file" }] });
      if (step === "asked") await pick();
      const { names, close, replace } = screen.dialog<{ names: string[]; close(): void; replace(): void }>(
        "ReplaceModal",
      );
      assert.deepEqual(names, ["old"], `${which} ${step}`);
      close();
      replace();
      await turn();
      if (step === "put") await pick();
      assert.equal(screen.waits(), 1, `${which} ${step}`);
      await screen.answer("put", done);
      const told = screen.told().flat().sort();
      assert.deepEqual(told, ["This folder", "Uploaded “old”.", missed].sort(), `${which} ${step}`);
    }
    const left = opened();
    left.screen.leave();
    await left.pick();
    assert.equal(left.screen.waits(), 0, which);
  }
});

test("B43: what was picked but not uploaded is named alone, else counted", () => {
  const [a, shop] = [
    { name: "a", kind: "file" },
    { name: "shop", kind: "folder" },
  ] as const;
  assert.equal(
    missedText([a, a]).text,
    "2 files weren't uploaded, as something else was still under way. Pick them again.",
  );
  assert.match(missedText([a, shop]).text, /^2 entries weren't uploaded/);
  assert.match(missedText([shop]).text, /^“shop” wasn't uploaded/);
});
