import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import {
  fileChangeRpc,
  fileEntriesRpc,
  fileListRpc,
  filePlacesRpc,
  filePutRpc,
  fileReadRpc,
  fileThereRpc,
  fileWriteRpc,
} from "../shared/box-files";
import {
  alreadyThere,
  doEach,
  downloadEach,
  dropZone,
  joined,
  keyOf,
  pickFiles,
  pickFolder,
  readDropped,
  saveFile,
  uploadEach,
  uploadTree,
  type DroppedEntry,
  type EachEnded,
  type Going,
  type Marked,
  type PickedFile,
  type Reading,
  type TransferCalls,
  type Tree,
} from "./box-files-transfer";
import {
  above,
  archiveName,
  beginAt,
  boxAgainMs,
  carriedRenamed,
  carriedTo,
  doingText,
  downloadName,
  eachText,
  FILES_TEXTS,
  folderName,
  folderView,
  into,
  isSame,
  isWithin,
  markedAt,
  markedDownload,
  missedText,
  nameRefusal,
  namesText,
  outcomeKey,
  packText,
  pathText,
  placesView,
  REFUSAL_TEXTS,
  removeText,
  renamedIn,
  replaced,
  shown,
  topsOf,
  treeText,
  type At,
  type Carried,
  type EntryRow,
  type NameTexts,
  type OutcomeOf,
  type SaidRow,
  type Target,
} from "./box-files-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import { BOX_FILES_KEY, boxFolderKey, boxPlacesKey } from "./keys";
import { List, RowMore, Section, type ListRow, type RowAction, type RowLine, type RowNote } from "./list";
import { useNav } from "./nav";
import { SettingsRow } from "./paseo-rows";
import { readAgainHead, useReadAgain } from "./read-again";
import { known } from "./sb-route-reads";
import { DIALOG_NAMES, SPACE } from "./shapes";
import { AttentionCard, Button, Dialog, DialogButtons, DialogFacts, DialogText, Notice, Page } from "./visuals";
import { Field } from "./words";

/*
 * The Files screen: the files in one box, folder by folder, with upload, download, new folders, rename and delete
 * (invariant B43). A screen of Paseo's main window, opened from the box's row in the Boxes tab, and the same as a tab of a
 * workspace (`client/box-files-panel.tsx`). What it shows and says
 * comes from `client/box-files-view.ts`; how a file gets to the box and back is `client/box-files-transfer.ts`. It
 * holds where it stands itself, so no folder's name gets into the app's address.
 */

export function BoxFilesScreen({ params: { box = "" }, host, theme, layout }: PluginScreenProps) {
  return <BoxFiles key={`${host.id} ${box}`} box={box} theme={theme} layout={layout} />;
}

type Surface = Pick<PluginSurfaceProps, "theme" | "layout">;

interface BoxFilesProps extends Surface {
  box: string;
  /** The folder on the host it opens first, where a place of the box holds it; without one it begins with the places. */
  beginsIn?: string;
  /** Is told whether something would be lost if this went: what runs, an upload it asks about, or what went wrong and wasn't dismissed. */
  onHolds?(holds: boolean): void;
}

/** The files of a box, as the screen and as a workspace's tab. */
export function BoxFiles(props: BoxFilesProps) {
  // The whole screen takes what is dropped, however few rows it shows.
  const zone = useRef<View>(null);
  return (
    <FilesPage zone={zone} layout={props.layout}>
      <Files zone={zone} {...props} />
    </FilesPage>
  );
}

/** The page the files stand on, which scrolls. */
export function FilesPage({
  zone,
  layout,
  children,
}: Pick<Surface, "layout"> & { zone?: RefObject<View | null>; children: ReactNode }) {
  return (
    <View ref={zone} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: SPACE.l }}>
        <View style={{ width: "100%", maxWidth: 860, alignSelf: "center" }}>
          <Page compact={layout.compact}>{children}</Page>
        </View>
      </ScrollView>
    </View>
  );
}

/** What Check Again reads again. */
const FILES_KEYS = [BOX_FILES_KEY];

/** Where a press was made: in the row of the entry `on`, or, null, in that of the folder `folder`. */
interface Pressed {
  folder: At;
  on: At | null;
}

/** What is under way (an upload, a download, entries deleted or moved): one at a time, shown in every folder. */
interface Moving extends Pressed {
  title: string;
  /** What it does, for the row of the entry it does it to. */
  now: string;
  /** Which of several files it is, or null for one alone. */
  nth: string | null;
  /** Null where nobody knows how much there is to do. */
  percent: number | null;
  /** No answer comes for now. */
  waits: boolean;
}

/** Where something leads by the names of now. */
type Lead = (was: At) => At;

type Said = Pick<RowNote, "tone" | "text">;
/**
 * What became of a press, until it is dismissed or the next of its kind says something. An archive's names it, as its
 * answer may come while one of those that run one at a time does; so may a pick's, which is then not uploaded.
 */
type Outcome = Pressed & Said & { of: OutcomeOf };

type FilesDialog =
  | { kind: "newFolder"; at: At }
  | { kind: "rename"; target: Target }
  | { kind: "remove"; from: At; entries: readonly Marked[] }
  | { kind: "pack"; from: At; entries: readonly Marked[] }
  | { kind: "large"; at: At; tree: Tree }
  | { kind: "replace"; at: At; names: string[]; upload(to: At): void };

function Files({ box, beginsIn, onHolds, zone, theme, layout }: BoxFilesProps & { zone: RefObject<View | null> }) {
  const nav = useNav();
  const queryClient = useQueryClient();
  const again = useReadAgain(FILES_KEYS);
  const [at, setAt] = useState<At | null>(null);
  // Whether the folder it is to begin in is still to be opened: once, as soon as the box says where its places lie.
  const [begins, setBegins] = useState(beginsIn !== undefined);
  const [dialog, setDialog] = useState<FilesDialog | null>(null);
  // Whether a dialog is open, as told at once.
  const asks = useRef(false);
  const show = (what: FilesDialog | null) => {
    asks.current = what !== null;
    setDialog(what);
  };
  const [moving, setMoving] = useState<Moving | null>(null);
  const [outcomes, setOutcomes] = useState<readonly Outcome[]>([]);
  const setOutcome = (of: OutcomeOf, said: (Pressed & Said) | null) =>
    setOutcomes((now) => [
      ...now.filter((one) => outcomeKey(one.of) !== outcomeKey(of)),
      ...(said === null ? [] : [{ ...said, of }]),
    ]);
  // Where each rename led what it renamed, for what began before it and ends after it.
  const renames = useRef<Lead[]>([]);
  /** Leads what is known now through the renames that end from now on, up to when it is asked. */
  const sinceNow = (): Lead => {
    const before = renames.current.length;
    return (was) => renames.current.slice(before).reduce((at, rename) => rename(at), was);
  };
  // The names marked in the folder shown, null while nothing is to be marked; and what is on its way to another folder.
  const [marks, setMarks] = useState<ReadonlySet<string> | null>(null);
  const [carried, setCarried] = useState<Carried | null>(null);
  // Given up by Cancel, and once the screen is gone, as nothing could say what became of it then.
  const given = useRef(false);
  const left = useRef(false);
  // Whether something runs, as told at once: a file dialog that was open meanwhile still knows the screen from before it.
  const runs = useRef(false);
  useEffect(() => {
    given.current = false;
    left.current = false;
    return () => {
      given.current = true;
      left.current = true;
    };
  }, []);

  const getPlaces = useRpc(filePlacesRpc);
  const getList = useRpc(fileListRpc);
  const read = useRpc(fileReadRpc);
  const write = useRpc(fileWriteRpc);
  const change = useRpc(fileChangeRpc);
  const changeEach = useRpc(fileEntriesRpc);
  const put = useRpc(filePutRpc);
  const there = useRpc(fileThereRpc);
  // An upload goes on over a lost connection, so each of its calls goes by the one of now.
  const latest = useRef({ write, put, change });
  latest.current = { write, put, change };
  const calls: TransferCalls = {
    read,
    there,
    write: (input) => latest.current.write(input),
    put: (input) => latest.current.put(input),
    drop: (input) => latest.current.change({ does: "drop", ...input }),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };

  // Paseo's own web view, in a browser or its desktop app: only there can a file be picked and saved.
  const transfers = layout.platform === "web";
  const places = useQuery({
    queryKey: boxPlacesKey(box),
    queryFn: () => getPlaces({ box }),
    enabled: at === null,
    refetchInterval: ({ state }) => boxAgainMs(state.data, true),
  });
  const list = useQuery({
    queryKey: boxFolderKey(box, at),
    queryFn: () => getList({ box, place: at!.place, path: [...at!.path] }),
    enabled: at !== null,
    refetchInterval: ({ state }) => boxAgainMs(state.data),
  });
  const readFiles = () => queryClient.invalidateQueries({ queryKey: BOX_FILES_KEY });

  const entryAt = ({ place, path }: At) => ({ box, place, path: [...path] });
  const led = ({ folder, on }: Pressed, now: Lead): Pressed => ({ folder: now(folder), on: on && now(on) });
  /**
   * Runs one of these at a time; how it goes on and what it says stands where it was pressed, by the names of now. `next`
   * is its next step, begun at once, so nothing comes between the two.
   */
  const move = async (
    pressed: Pressed,
    run: (
      going: (title: string, doing: string, nth?: string | null, share?: number | null) => Going,
      now: Lead,
    ) => Promise<(Said & Partial<Pressed>) | null>,
    next: () => void = () => undefined,
  ) => {
    if (runs.current || left.current) return;
    const now = sinceNow();
    const going = (title: string, doing: string, nth: string | null = null, begun: number | null = 0): Going => {
      const progress = (share: number | null, waits = false) =>
        setMoving({
          ...led(pressed, now),
          ...{ title, now: doing, nth, waits, percent: share === null ? null : Math.floor(share * 100) },
        });
      progress(begun);
      return { given: () => given.current, progress };
    };
    runs.current = true;
    given.current = false;
    setOutcome("moved", null);
    let said: Awaited<ReturnType<typeof run>>;
    try {
      said = await run(going, now);
    } catch {
      said = { tone: "danger", text: REFUSAL_TEXTS.failed };
    }
    runs.current = false;
    setMoving(null);
    setOutcome("moved", said && { ...said, ...led({ ...pressed, ...said }, now) });
    void readFiles();
    next();
  };
  /** Whether what was picked for the folder `to` can go up now; else that it doesn't is told there. */
  const taken = (to: At, picked: readonly Marked[]): boolean => {
    if (picked.length === 0 || left.current) return false;
    const missed = runs.current || asks.current;
    setOutcome("missed", missed ? { folder: to, on: null, ...missedText(picked) } : null);
    return !missed;
  };
  const uploadAll = (to: At, picked: readonly PickedFile[], replacing: readonly string[]) => {
    const here: Pressed = { folder: to, on: null };
    const nth = (index: number) => (picked.length === 1 ? null : FILES_TEXTS.nth(index + 1, picked.length));
    void move(here, async (going, now) => {
      const ended = await uploadEach(
        calls,
        picked,
        ({ name }) => ({ entry: entryAt(into(now(to), name)), replace: replacing.includes(name) }),
        ({ name }, index) => going(FILES_TEXTS.uploading(shown(name)), "", nth(index)),
      );
      return eachText("upload", picked, ended);
    });
  };
  /** Downloads files of the folder `from`; `on`: the one whose row it was pressed in, which says what fails. */
  const downloadAll = (from: At, files: readonly { name: string }[], on: At | null = null) => {
    const here: Pressed = { folder: from, on };
    const names = files.map(({ name }) => name);
    const nth = (index: number) => (names.length === 1 ? null : FILES_TEXTS.nth(index + 1, names.length));
    void move(here, async (going, now) => {
      const ended = await downloadEach(
        calls,
        names,
        (name) => entryAt(into(now(from), name)),
        (name, parts) => saveFile(downloadName(name), parts),
        (name, index) => going(`${FILES_TEXTS.downloading} ${shown(name)}`, FILES_TEXTS.downloading, nth(index)),
      );
      const said = eachText("download", files, ended);
      // The browser shows what is downloaded in a file's own row, unless it holds it back (docs/limits.md); Cancel was
      // the reader's own.
      return on !== null && said.tone !== "danger" ? null : said;
    });
  };
  const pick = async (to: At, entries: readonly EntryRow[]) => {
    const now = sinceNow();
    const picked = await pickFiles();
    const files = picked.map(({ name }): Marked => ({ name, kind: "file" }));
    if (!taken(now(to), files)) return;
    const names = replaced(picked, entries);
    if (names.length === 0) return uploadAll(now(to), picked, []);
    show({ kind: "replace", at: now(to), names, upload: (to) => uploadAll(to, picked, names) });
  };
  /*
   * Folders from this device go in steps of their own, as a dialog may stand between two: they are read, asked about
   * where large ones are among them, looked up in the box, asked about where they replace files, and only then uploaded.
   */
  const readIn = async (to: At, read: (going: Reading) => Promise<Tree>, then: (to: At, tree: Tree) => unknown) => {
    const now = sinceNow();
    const got: { tree?: Tree } = {};
    const reads = async (going: (title: string, doing: string, nth: string, share: null) => Going) => {
      const T = FILES_TEXTS.reading;
      const found = (files: number) => void going(T.title, T.now, FILES_TEXTS.files(files), null);
      found(0);
      got.tree = await read({ given: () => given.current, found });
      return null;
    };
    await move({ folder: to, on: null }, reads, () => {
      if (got.tree !== undefined && !given.current) then(now(to), got.tree);
    });
  };
  const askLarge = (to: At, tree: Tree) =>
    tree.large.length > 0 ? show({ kind: "large", at: to, tree }) : void lookUp(to, tree);
  const pickTree = async (to: At) => {
    const now = sinceNow();
    const tree = await pickFolder();
    if (taken(now(to), topsOf(tree))) askLarge(now(to), tree);
  };
  const readLarge = (to: At, tree: Tree) =>
    readIn(
      to,
      async (going) => {
        const trees = [tree];
        let before = tree.files.length;
        for (const { read } of tree.large) {
          if (going.given()) break;
          const more = await read({ given: going.given, found: (files) => going.found(before + files) });
          before += more.files.length;
          trees.push(more);
        }
        return { ...joined(trees), large: [] };
      },
      lookUp,
    );
  const lookUp = async (to: At, tree: Tree) => {
    if (topsOf(tree).length === 0) return;
    const now = sinceNow();
    const got: { names?: string[] } = {};
    const looks = async (going: (title: string, doing: string) => Going, now: Lead) => {
      const looked = await alreadyThere(calls, tree, () => entryAt(now(to)), going(FILES_TEXTS.lookingUp, ""));
      if (looked.ok) got.names = looked.value;
      if (looked.ok || looked.why === "cancelled") return null;
      return {
        tone: "danger",
        text: looked.why === "unread" ? FILES_TEXTS.unread : REFUSAL_TEXTS[looked.why],
      } as const;
    };
    await move({ folder: to, on: null }, looks, () => {
      const { names } = got;
      if (names === undefined || given.current) return;
      const upload = (to: At) => putAll(to, tree, names);
      if (names.length === 0) return upload(now(to));
      show({ kind: "replace", at: now(to), names, upload });
    });
  };
  const putAll = (to: At, tree: Tree, names: readonly string[]) =>
    void move({ folder: to, on: null }, async (going, now) => {
      const title = doingText("uploadAll", topsOf(tree));
      const how = going(title, "", FILES_TEXTS.files(tree.files.length));
      return treeText(tree, await uploadTree(calls, tree, () => entryAt(now(to)), new Set(names), how));
    });

  const busy = moving !== null;
  const asksToUpload = dialog?.kind === "large" || dialog?.kind === "replace";
  const holds = busy || asksToUpload || outcomes.some(({ tone }) => tone === "danger" || tone === "warning");
  useEffect(() => {
    onHolds?.(holds);
    return () => onHolds?.(false);
  }, [holds, onHolds]);
  const ask = (does: FilesDialog) => ({ disabled: busy, onPress: () => show(does) });
  const targetActions = (target: Target): RowAction[] => [
    { label: FILES_TEXTS.rename, ...ask({ kind: "rename", target }) },
    { label: FILES_TEXTS.remove, ...ask({ kind: "remove", from: above(target.at)!, entries: [markedAt(target)] }) },
  ];
  const goTo = (to: At | null) => {
    // Read where it stood; elsewhere it stays until it is dismissed.
    setOutcomes((now) => now.filter(({ folder }) => !isSame(at, folder)));
    setMarks(null);
    setAt(to);
  };
  /** Those of `entries` that are in the folder `from` no more, with what was told of folders in them. */
  const goneFrom = (from: At, entries: readonly Marked[], ended: EachEnded) => {
    const stayed = new Set(ended.stayed.map(({ name }) => name));
    const gone = entries.slice(0, ended.did).filter(({ name }) => !stayed.has(name));
    setOutcomes((now) => now.filter(({ folder }) => !gone.some(({ name }) => isWithin(folder, into(from, name)))));
    return gone;
  };
  /** The entry `of` is called `name` now: all that the screen holds of it or what lies in it goes along. */
  const renamed = (of: At, name: string) => {
    const now: Lead = (was) => renamedIn(was, of, name);
    renames.current.push(now);
    // The box gives no name that is taken, so what was told of one with this name before is about what is gone.
    const gone = (was: At | null) => isWithin(was, now(of));
    setOutcomes((all) =>
      all
        .filter(({ folder, on, of }) => !gone(folder) && !gone(on) && !(typeof of === "object" && gone(of)))
        .map((one) => ({ ...one, ...led(one, now), of: typeof one.of === "string" ? one.of : now(one.of) })),
    );
    setMoving((what) => what && { ...what, ...led(what, now) });
    setCarried((what) => what && carriedRenamed(what, of, name));
    setDialog((open) => {
      if (open === null) return null;
      if (open.kind === "rename") return { ...open, target: { ...open.target, at: now(open.target.at) } };
      if (open.kind === "remove" || open.kind === "pack") return { ...open, ...carriedRenamed(open, of, name) };
      return { ...open, at: now(open.at) };
    });
    setAt((was) => was && now(was));
  };
  const removeAll = (from: At, entries: readonly Marked[]) => {
    const alone = entries.length === 1 ? into(from, entries[0]!.name) : null;
    const here: Pressed =
      alone !== null && isSame(at, alone)
        ? { folder: alone, on: null }
        : { folder: from, on: marks === null ? alone : null };
    void move(here, async (going, now) => {
      const ended = await doEach(
        (rest) => changeEach({ does: "remove", ...entryAt(now(from)), entries: rest }),
        entries,
        going(doingText("remove", entries), FILES_TEXTS.deleting),
      );
      setMarks(null);
      const left = now(from);
      const gone = goneFrom(left, entries, ended);
      setAt((stands) => (gone.some(({ name }) => isWithin(stands, into(left, name))) ? left : stands));
      // What is gone has no row to say it in.
      return { ...eachText("remove", entries, ended), ...(gone.length > 0 ? { folder: from, on: null } : {}) };
    });
  };
  const moveAll = ({ from, entries }: Carried, to: At) => {
    const here: Pressed = { folder: to, on: null };
    void move(here, async (going, now) => {
      const ended = await doEach(
        (rest) => changeEach({ does: "move", ...entryAt(now(from)), into: [...now(to).path], entries: rest }),
        entries,
        going(doingText("move", entries), ""),
      );
      setCarried(null);
      goneFrom(now(from), entries, ended);
      return eachText("move", entries, ended);
    });
  };
  const mark = (name: string) => {
    const now = new Set(marks);
    if (!now.delete(name)) now.add(name);
    setMarks(now);
  };
  const cancel: RowAction = { label: FILES_TEXTS.cancel, onPress: () => (given.current = true) };
  const notesOf = (told: readonly Outcome[]): RowNote[] =>
    told.map(({ of, tone, text }) => ({
      key: outcomeKey(of),
      tone,
      text,
      onDismiss: () => setOutcome(of, null),
    }));
  const entryRow = ({ key, icon, title, text, target, opens, downloads }: EntryRow): ListRow => {
    const name = target.at.path.at(-1)!;
    const thing = { key, lead: { icon }, title };
    if (marks !== null) return { ...thing, line: { text }, tick: { on: marks.has(name), onToggle: () => mark(name) } };
    const mine = moving !== null && isSame(target.at, moving.on) ? moving : null;
    const share = mine === null || !mine.percent ? null : FILES_TEXTS.progress(mine.percent);
    const line: RowLine = mine === null ? { text } : { state: { word: mine.now, dot: "busy" }, text: share };
    const notes = notesOf(outcomes.filter(({ on }) => isSame(target.at, on)));
    const row = { ...thing, line, action: mine === null ? null : cancel, notes };
    if (opens) return { ...row, go: () => goTo(target.at) };
    const save: RowAction = {
      label: FILES_TEXTS.download,
      disabled: busy,
      onPress: () => downloadAll(above(target.at)!, [{ name }], target.at),
    };
    return {
      ...row,
      more: <RowMore actions={[...(downloads ? [save] : []), ...targetActions(target)]} theme={theme} />,
    };
  };
  const saidRow = ({ key, title, text }: SaidRow): ListRow => ({ key, title, line: { text } });
  const movingRow = (moving: Moving): ListRow => ({
    key: "moving",
    lead: { icon: "ArrowUpDown" },
    title: moving.title,
    line: {
      state: { word: moving.percent === null ? moving.now : FILES_TEXTS.progress(moving.percent), dot: "busy" },
      text: moving.waits ? FILES_TEXTS.waits : moving.nth,
    },
    action: cancel,
  });

  if (begins && beginsIn !== undefined && places.data?.ok) {
    setBegins(false);
    setAt(beginAt(places.data.places, beginsIn));
  }
  const placesShown = at === null ? placesView(known(places), beginsIn !== undefined) : null;
  const folder = at === null ? null : folderView(known(list), at, transfers);
  const entries = folder?.state === "read" ? folder.rows : [];
  // What was marked and is there no more is marked no more.
  const chosen = entries.map(({ target }) => markedAt(target)).filter(({ name }) => marks?.has(name) === true);
  /** Whether the row of the entry `on` shows here, so what was pressed in it stands there. */
  const inRow = (on: At | null) => marks === null && entries.some(({ target }) => isSame(target.at, on));
  const hereNotes = notesOf(outcomes.filter(({ folder, on }) => isSame(at, folder) && !inRow(on)));
  // What the listeners on the screen ask at each event, as they were made once: where a drop goes now, null for nowhere.
  const dropsTo = folder?.state === "read" && transfers && !busy && dialog === null && marks === null ? at : null;
  const taking = useRef<((dropped: DroppedEntry[]) => void) | null>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    taking.current =
      dropsTo === null ? null : (dropped) => void readIn(dropsTo, (going) => readDropped(dropped, going), askLarge);
  });
  useEffect(
    () =>
      dropZone(zone.current, {
        takes: () => taking.current !== null,
        over: setOver,
        drop: (dropped) => taking.current?.(dropped),
      }),
    [zone],
  );
  const hereRow = (here: At): ListRow => ({
    key: "here",
    lead: { icon: "FolderOpen" },
    title: FILES_TEXTS.here,
    line: { text: over && dropsTo !== null ? FILES_TEXTS.dropHere : pathText(here) },
    action: transfers ? { label: FILES_TEXTS.upload, disabled: busy, onPress: () => void pick(here, entries) } : null,
    notes: hereNotes,
    more: (
      <RowMore
        actions={[
          ...(entries.length === 0
            ? []
            : [{ label: FILES_TEXTS.select, disabled: busy, onPress: () => setMarks(new Set()) } satisfies RowAction]),
          ...(transfers
            ? [
                {
                  label: FILES_TEXTS.uploadFolder,
                  disabled: busy,
                  onPress: () => void pickTree(here),
                } satisfies RowAction,
              ]
            : []),
          { label: FILES_TEXTS.newFolder, ...ask({ kind: "newFolder", at: here }) },
          ...(here.path.length === 0 ? [] : targetActions({ at: here, kind: "folder" })),
        ]}
        theme={theme}
      />
    ),
  });
  /** Stands in the folder's row's place while entries are marked: how many, and what can be done with them. */
  const marksRow = (here: At, chosen: Marked[]): ListRow => {
    const none = busy || chosen.length === 0;
    const all = chosen.length === entries.length;
    const saves = markedDownload(chosen, transfers);
    return {
      key: "marks",
      lead: { icon: "ListChecks" },
      title: FILES_TEXTS.marked(chosen.length),
      line: { text: saves?.why ?? pathText(here) },
      action: { label: FILES_TEXTS.done, onPress: () => setMarks(null) },
      notes: hereNotes,
      below: (
        <RowMore
          actions={[
            {
              label: all ? FILES_TEXTS.selectNone : FILES_TEXTS.selectAll,
              onPress: () => setMarks(new Set(all ? [] : entries.map(({ target }) => target.at.path.at(-1)!))),
            },
            ...(saves === null
              ? []
              : [
                  {
                    label: FILES_TEXTS.download,
                    disabled: busy || !saves.ready,
                    onPress: () => (setMarks(null), downloadAll(here, chosen)),
                  } satisfies RowAction,
                ]),
            {
              label: FILES_TEXTS.move,
              disabled: none,
              onPress: () => (setMarks(null), setCarried({ from: here, entries: chosen })),
            },
            {
              label: FILES_TEXTS.pack,
              disabled: none,
              onPress: () => show({ kind: "pack", from: here, entries: chosen }),
            },
            {
              label: FILES_TEXTS.remove,
              disabled: none,
              onPress: () => show({ kind: "remove", from: here, entries: chosen }),
            },
          ]}
          theme={theme}
        />
      ),
    };
  };
  const carriedRow = (what: Carried): ListRow => {
    const why = carriedTo(what, at);
    return {
      key: "carried",
      lead: { icon: "FolderInput" },
      title: FILES_TEXTS.carried(what.entries),
      line: { text: why ?? `${FILES_TEXTS.from} ${pathText(what.from)}` },
      action: {
        label: FILES_TEXTS.moveHere,
        disabled: busy || why !== null,
        onPress: () => at !== null && moveAll(what, at),
      },
      below: (
        <RowMore
          actions={[{ label: FILES_TEXTS.cancel, disabled: busy, onPress: () => setCarried(null) }]}
          theme={theme}
        />
      ),
    };
  };
  /** What became of presses in a folder that isn't shown now, in that folder's row, which leads there. */
  const elsewhereRow = (folder: At): ListRow => {
    const row = {
      key: `elsewhere:${JSON.stringify(folder)}`,
      lead: { icon: "FolderOpen" },
      title: folderName(folder),
      line: { text: pathText(folder) },
      notes: notesOf(outcomes.filter((one) => isSame(one.folder, folder))),
    };
    return isSame(at, folder) ? row : { ...row, go: () => goTo(folder) };
  };
  const upRow = (here: At): ListRow => {
    const to = above(here);
    return {
      key: "up",
      lead: { icon: "CornerLeftUp" },
      title: to === null ? FILES_TEXTS.upToPlaces : FILES_TEXTS.up(folderName(to)),
      go: () => goTo(to),
    };
  };
  const view = placesShown ?? folder!;
  const isRead = at !== null && folder?.state === "read";
  /** The folders something is told of that isn't shown in the one that is, each once. */
  const elsewhere = outcomes
    .map(({ folder }) => folder)
    .filter((folder, i, all) => all.findIndex((one) => isSame(one, folder)) === i)
    .filter((folder) => !(isRead && isSame(at, folder)));
  const rows: ListRow[] = [
    ...(at === null ? [] : [upRow(at)]),
    ...(isRead ? [marks === null ? hereRow(at) : marksRow(at, chosen)] : []),
    ...elsewhere.map(elsewhereRow),
    ...(carried === null || moving !== null ? [] : [carriedRow(carried)]),
    ...(moving === null || inRow(moving.on) ? [] : [movingRow(moving)]),
    ...(placesShown?.state === "read"
      ? placesShown.rows.map(({ key, title, text }): ListRow => ({
          key,
          lead: { icon: key === "home" ? "House" : "Folder" },
          title,
          line: { text },
          go: () => goTo({ place: key, path: [] }),
        }))
      : []),
    ...entries.map(entryRow),
    ...(view.state === "read" ? view.said.map(saidRow) : []),
  ];
  const close = () => show(null);
  type Changed = Extract<Awaited<ReturnType<typeof change>>, { ok: true }>;
  /** Sends a change; its refusal's words, or null once it is done and the list is read again. `done` gets the answer. */
  const send = async (
    request: Parameters<typeof change>[0],
    done?: (answer: Changed) => void,
  ): Promise<string | null> => {
    const answer = await change(request).catch(() => null);
    void readFiles();
    if (answer === null) return FILES_TEXTS.unread;
    if (!answer.ok) return REFUSAL_TEXTS[answer.why];
    done?.(answer);
    return null;
  };
  /** Packs `entries` of the folder `at`; what the archive lacks stands under that folder's row. */
  const pack = (at: At, entries: readonly Marked[], as: string) => {
    const now = sinceNow();
    return send({ does: "pack", ...entryAt(at), entries: [...entries], as }, ({ notWhole }) => {
      const said = packText(as, notWhole);
      setOutcome(now(into(at, as)), said === null ? null : { folder: now(at), on: null, ...said });
    });
  };
  /** Calls the entry `of` `to`; its answer may come after that of a rename above it that began later. */
  const rename = (of: At, to: string) => {
    const now = sinceNow();
    return send({ does: "rename", ...entryAt(of), to }, () => renamed(now(of), to));
  };

  return (
    <View style={{ marginBottom: SPACE.xl }}>
      <Section
        title={at === null ? FILES_TEXTS.folders : folderName(at)}
        action={readAgainHead(again)}
        reading={view.state === "reading" ? { rows: 3, lines: "strong" } : null}
        theme={theme}
      >
        <View style={{ gap: SPACE.m }}>
          {view.state === "refused" ? (
            <AttentionCard theme={theme} lines="strong">
              {view.boxes ? (
                <SettingsRow label={view.why}>
                  <Button
                    label={CONNECTION_TEXTS.openIn("boxes")}
                    icon="ChevronRight"
                    onPress={() => nav.openTab("boxes")}
                    theme={theme}
                  />
                </SettingsRow>
              ) : (
                <Notice text={view.why} theme={theme} />
              )}
            </AttentionCard>
          ) : null}
          {rows.length > 0 ? <List rows={rows} lines="strong" theme={theme} /> : null}
        </View>
      </Section>
      {dialog?.kind === "newFolder" ? (
        <NameModal
          texts={FILES_TEXTS.newFolderDialog}
          name=""
          theme={theme}
          close={close}
          send={(name) => send({ does: "makeFolder", ...entryAt(into(dialog.at, name)) })}
        />
      ) : null}
      {dialog?.kind === "rename" ? (
        <NameModal
          texts={FILES_TEXTS.renameDialog(folderName(dialog.target.at))}
          name={dialog.target.at.path.at(-1)!}
          renames
          theme={theme}
          close={close}
          send={(to) => rename(dialog.target.at, to)}
        />
      ) : null}
      {dialog?.kind === "remove" ? (
        <RemoveModal
          entries={dialog.entries}
          theme={theme}
          close={close}
          remove={() => removeAll(dialog.from, dialog.entries)}
        />
      ) : null}
      {dialog?.kind === "pack" ? (
        <NameModal
          texts={FILES_TEXTS.packDialog(dialog.entries)}
          name={archiveName(dialog.entries, dialog.from)}
          theme={theme}
          close={close}
          send={(as) => pack(dialog.from, dialog.entries, as)}
          then={() => setMarks(null)}
        />
      ) : null}
      {dialog?.kind === "large" ? (
        <LargeModal
          names={dialog.tree.large.map(({ path }) => keyOf(path))}
          theme={theme}
          close={close}
          leave={() => void lookUp(dialog.at, dialog.tree)}
          all={() => void readLarge(dialog.at, dialog.tree)}
        />
      ) : null}
      {dialog?.kind === "replace" ? (
        <ReplaceModal names={dialog.names} theme={theme} close={close} replace={() => dialog.upload(dialog.at)} />
      ) : null}
    </View>
  );
}

interface FilesModalProps {
  theme: PluginTheme;
  close(): void;
}

/** Asks for a name and sends it; why it was refused stands under the field, and the dialog stays. */
function NameModal({
  texts,
  name,
  renames = false,
  theme,
  close,
  send,
  then,
}: FilesModalProps & {
  texts: NameTexts;
  name: string;
  /** Whether `name` is what the thing is called now, so there is nothing to send while it stands. */
  renames?: boolean;
  send(name: string): Promise<string | null>;
  then?(name: string): void;
}) {
  const [typed, setTyped] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const { busy, send: submit } = useDialogWrite(close);
  const same = typed === "" || (renames && typed === name);
  const write = () => {
    if (same) return;
    const wrong = nameRefusal(typed);
    if (wrong !== null) return setError(wrong);
    submit(
      async () => {
        const refusal = await send(typed);
        setError(refusal);
        return refusal === null;
      },
      { then: () => then?.(typed) },
    );
  };
  return (
    <Dialog title={texts.title} close={close}>
      <Field
        theme={theme}
        value={typed}
        editable={!busy}
        onChangeText={(text) => (setTyped(text), setError(null))}
        onSubmitEditing={write}
        accessibilityLabel={texts.label}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        error={error !== null}
      />
      {error !== null ? <DialogText text={error} tone="wrong" theme={theme} /> : null}
      <DialogButtons
        confirm={texts.confirm}
        disabled={same}
        work={{ word: texts.working, now: busy }}
        onConfirm={write}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Every name a dialog asks about; many scroll by themselves, so its buttons stay in sight. */
function Names({ label, names, theme }: { label: string; names: readonly string[]; theme: PluginTheme }) {
  return (
    <ScrollView style={{ maxHeight: DIALOG_NAMES }} nestedScrollEnabled>
      <DialogFacts facts={[{ label, value: namesText(names) }]} stacked theme={theme} />
    </ScrollView>
  );
}

/** Asks before entries go for good; that they go, and what stayed, shows in the list. */
function RemoveModal({
  entries,
  theme,
  close,
  remove,
}: FilesModalProps & { entries: readonly Marked[]; remove(): void }) {
  const texts = FILES_TEXTS.removeDialog;
  return (
    <Dialog title={texts.title(entries)} close={close}>
      <DialogText text={removeText(entries)} theme={theme} />
      {entries.length === 1 ? null : (
        <Names label={texts.names} names={entries.map(({ name }) => name)} theme={theme} />
      )}
      <DialogButtons
        kind="delete"
        confirm={texts.confirm}
        onConfirm={() => (close(), remove())}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Asks whether folders that often hold thousands of files are uploaded too. */
function LargeModal({
  names,
  theme,
  close,
  leave,
  all,
}: FilesModalProps & { names: string[]; leave(): void; all(): void }) {
  const texts = FILES_TEXTS.largeDialog;
  return (
    <Dialog title={texts.title} close={close}>
      <DialogText text={texts.text} theme={theme} />
      <Names label={texts.names} names={names} theme={theme} />
      <DialogButtons
        aside={{ label: texts.leave, disabled: false, onPress: () => (close(), leave()) }}
        confirm={texts.all}
        onConfirm={() => (close(), all())}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Asks before uploads take the place of files that are there; the upload itself shows in the list. */
function ReplaceModal({ names, theme, close, replace }: FilesModalProps & { names: string[]; replace(): void }) {
  const texts = FILES_TEXTS.replaceDialog;
  return (
    <Dialog title={texts.title(names)} close={close}>
      <DialogText text={texts.text(names)} theme={theme} />
      {names.length === 1 ? null : <Names label={texts.names} names={names} theme={theme} />}
      <DialogButtons
        kind="delete"
        confirm={texts.confirm}
        onConfirm={() => (close(), replace())}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
