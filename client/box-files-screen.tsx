import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView, SettingsRow } from "@getpaseo/plugin/client/ui";
import {
  fileChangeRpc,
  fileEntriesRpc,
  fileListRpc,
  filePlacesRpc,
  fileReadRpc,
  fileWriteRpc,
} from "../shared/box-files";
import {
  doEach,
  download,
  pickFiles,
  saveFile,
  upload,
  type Marked,
  type PickedFile,
  type TransferCalls,
} from "./box-files-transfer";
import {
  above,
  archiveName,
  carriedTo,
  doingText,
  downloadName,
  eachText,
  FILES_TEXTS,
  folderName,
  folderView,
  into,
  markedAt,
  nameRefusal,
  namesText,
  pathText,
  placesView,
  REFUSAL_TEXTS,
  removeText,
  replaced,
  shown,
  type At,
  type Carried,
  type EntryRow,
  type NameTexts,
  type SaidRow,
  type Target,
} from "./box-files-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import { BOX_FILES_KEY, boxFolderKey, boxPlacesKey } from "./keys";
import { List, RowMore, Section, type ListRow, type RowAction, type RowNote } from "./list";
import { useNav } from "./nav";
import { readAgainHead, useReadAgain } from "./read-again";
import { known } from "./sb-route-reads";
import { SPACE } from "./shapes";
import { AttentionCard, Button, Dialog, DialogButtons, DialogFacts, DialogText, Notice, Page } from "./visuals";
import { Field } from "./words";

/*
 * The Files screen: the files in one box, folder by folder, with upload, download, new folders, rename and delete
 * (invariant B43). A screen of Paseo's main window, opened from the box's row in the Boxes tab. What it shows and says
 * comes from `client/box-files-view.ts`; how a file gets to the box and back is `client/box-files-transfer.ts`. It
 * holds where it stands itself, so no folder's name gets into the app's address.
 */

export function BoxFilesScreen(props: PluginScreenProps) {
  const { box = "" } = props.params;
  return (
    <ScrollView contentContainerStyle={{ padding: SPACE.l }}>
      <View style={{ width: "100%", maxWidth: 860, alignSelf: "center" }}>
        <Page compact={props.layout.compact}>
          <Files key={`${props.host.id} ${box}`} box={box} {...props} />
        </Page>
      </View>
    </ScrollView>
  );
}

/** What Check Again reads again. */
const FILES_KEYS = [BOX_FILES_KEY];

/** What is under way (an upload, a download, entries deleted or moved): one at a time, shown in every folder. */
interface Moving {
  title: string;
  /** Which of several files it is, or null for one alone. */
  nth: string | null;
  percent: number;
}

/** What became of the last of these, until it is dismissed or the next one begins. */
type Outcome = Pick<RowNote, "tone" | "text">;

type FilesDialog =
  | { kind: "newFolder"; at: At }
  | { kind: "rename"; target: Target }
  | { kind: "remove"; from: At; entries: Marked[] }
  | { kind: "pack"; at: At; entries: Marked[] }
  | { kind: "replace"; at: At; picked: PickedFile[]; names: string[] };

function Files({ box, theme, layout }: PluginScreenProps & { box: string }) {
  const nav = useNav();
  const queryClient = useQueryClient();
  const again = useReadAgain(FILES_KEYS);
  const [at, setAt] = useState<At | null>(null);
  const [dialog, setDialog] = useState<FilesDialog | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // The names marked in the folder shown, null while nothing is to be marked; and what is on its way to another folder.
  const [marks, setMarks] = useState<ReadonlySet<string> | null>(null);
  const [carried, setCarried] = useState<Carried | null>(null);
  // Given up by Cancel, and once the screen is gone, as nothing could say what became of it then.
  const given = useRef(false);
  // Whether one runs, as told at once: a file dialog that was open meanwhile still knows the screen from before it.
  const runs = useRef(false);
  useEffect(() => {
    given.current = false;
    return () => {
      given.current = true;
    };
  }, []);

  const getPlaces = useRpc(filePlacesRpc);
  const getList = useRpc(fileListRpc);
  const read = useRpc(fileReadRpc);
  const write = useRpc(fileWriteRpc);
  const change = useRpc(fileChangeRpc);
  const changeEach = useRpc(fileEntriesRpc);
  const calls: TransferCalls = { read, write, drop: (input) => change({ does: "drop", ...input }) };

  // Paseo's own web view, in a browser or its desktop app: only there can a file be picked and saved.
  const transfers = layout.platform === "web";
  const places = useQuery({
    queryKey: boxPlacesKey(box),
    queryFn: () => getPlaces({ box }),
    enabled: at === null,
  });
  const list = useQuery({
    queryKey: boxFolderKey(box, at),
    queryFn: () => getList({ box, place: at!.place, path: [...at!.path] }),
    enabled: at !== null,
  });
  const readFiles = () => queryClient.invalidateQueries({ queryKey: BOX_FILES_KEY });

  const entryAt = ({ place, path }: At) => ({ box, place, path: [...path] });
  const going = (title: string, nth: string | null) => {
    setMoving({ title, nth, percent: 0 });
    return {
      given: () => given.current,
      progress: (share: number) => setMoving({ title, nth, percent: Math.floor(share * 100) }),
    };
  };
  /** Runs one of these at a time; what it says stands under the row of the folder shown. */
  const move = async (run: () => Promise<Outcome | null>) => {
    if (runs.current) return;
    runs.current = true;
    given.current = false;
    setOutcome(null);
    let said: Outcome | null;
    try {
      said = await run();
    } catch {
      said = { tone: "danger", text: REFUSAL_TEXTS.failed };
    }
    runs.current = false;
    setMoving(null);
    setOutcome(said);
    void readFiles();
  };
  const uploadAll = (to: At, picked: readonly PickedFile[], replacing: readonly string[]) =>
    void move(async () => {
      for (const [index, file] of picked.entries()) {
        const name = shown(file.name);
        const nth = picked.length === 1 ? null : FILES_TEXTS.nth(index + 1, picked.length);
        const wrong = (why: string): Outcome => ({ tone: "danger", text: FILES_TEXTS.notUploaded(name, why) });
        try {
          const target = entryAt(into(to, file.name));
          const replace = replacing.includes(file.name);
          const ended = await upload(calls, target, file, replace, going(FILES_TEXTS.uploading(name), nth));
          if (!ended.ok) return ended.why === "cancelled" ? null : wrong(REFUSAL_TEXTS[ended.why]);
        } catch {
          return wrong(FILES_TEXTS.unread);
        }
      }
      return { tone: "success", text: FILES_TEXTS.uploaded(picked.map(({ name }) => shown(name))) };
    });
  const downloadOne = ({ at: from }: Target) =>
    void move(async () => {
      const name = from.path.at(-1)!;
      const wrong = (why: string): Outcome => ({
        tone: "danger",
        text: FILES_TEXTS.notDownloaded(shown(name), why),
      });
      try {
        const ended = await download(calls, entryAt(from), going(FILES_TEXTS.downloading(shown(name)), null));
        if (!ended.ok) return ended.why === "cancelled" ? null : wrong(REFUSAL_TEXTS[ended.why]);
        saveFile(downloadName(name), ended.value);
        return null;
      } catch {
        return wrong(FILES_TEXTS.unread);
      }
    });
  const pick = async (to: At, entries: readonly EntryRow[]) => {
    const picked = await pickFiles();
    if (picked.length === 0) return;
    const names = replaced(picked, entries);
    if (names.length === 0) return uploadAll(to, picked, []);
    setDialog({ kind: "replace", at: to, picked, names });
  };

  const busy = moving !== null;
  const ask = (does: FilesDialog) => ({ disabled: busy, onPress: () => setDialog(does) });
  const targetActions = (target: Target): RowAction[] => [
    { label: FILES_TEXTS.rename, ...ask({ kind: "rename", target }) },
    { label: FILES_TEXTS.remove, ...ask({ kind: "remove", from: above(target.at)!, entries: [markedAt(target)] }) },
  ];
  const goTo = (to: At | null) => {
    // Among the places nothing says what became of a press, so that stays until a folder does.
    if (at !== null) setOutcome(null);
    setMarks(null);
    setAt(to);
  };
  const removeAll = (from: At, entries: readonly Marked[]) =>
    void move(async () => {
      const request = { does: "remove" as const, ...entryAt(from) };
      const ended = await doEach(
        (rest) => changeEach({ ...request, entries: rest }),
        entries,
        going(doingText("remove", entries), null),
      );
      setMarks(null);
      // The folder the screen stands in is gone.
      if (at !== null && at.path.length > from.path.length && ended.did > 0 && ended.stayed.length === 0) goTo(from);
      return eachText("remove", entries, ended);
    });
  const moveAll = ({ from, entries }: Carried, to: At) =>
    void move(async () => {
      const request = { does: "move" as const, ...entryAt(from), into: [...to.path] };
      const ended = await doEach(
        (rest) => changeEach({ ...request, entries: rest }),
        entries,
        going(doingText("move", entries), null),
      );
      setCarried(null);
      return eachText("move", entries, ended);
    });
  const mark = (name: string) => {
    const now = new Set(marks);
    if (!now.delete(name)) now.add(name);
    setMarks(now);
  };
  const entryRow = ({ key, icon, title, text, target, opens, downloads }: EntryRow): ListRow => {
    const row = { key, lead: { icon }, title, line: { text } };
    const name = target.at.path.at(-1)!;
    if (marks !== null) return { ...row, tick: { on: marks.has(name), onToggle: () => mark(name) } };
    if (opens) return { ...row, go: () => goTo(target.at) };
    const save: RowAction = { label: FILES_TEXTS.download, disabled: busy, onPress: () => downloadOne(target) };
    return {
      ...row,
      more: <RowMore actions={[...(downloads ? [save] : []), ...targetActions(target)]} theme={theme} />,
    };
  };
  const saidRow = ({ key, title, text }: SaidRow): ListRow => ({ key, title, line: { text } });
  const outcomeNotes: RowNote[] =
    outcome === null ? [] : [{ key: "outcome", ...outcome, onDismiss: () => setOutcome(null) }];
  const movingRow = ({ title, nth, percent }: Moving): ListRow => ({
    key: "moving",
    lead: { icon: "ArrowUpDown" },
    title,
    line: { state: { word: FILES_TEXTS.progress(percent), dot: "busy" }, text: nth },
    action: { label: FILES_TEXTS.cancel, onPress: () => (given.current = true) },
  });

  const placesShown = at === null ? placesView(known(places)) : null;
  const folder = at === null ? null : folderView(known(list), at, transfers);
  const entries = folder?.state === "read" ? folder.rows : [];
  // What was marked and is there no more is marked no more.
  const chosen = entries.map(({ target }) => markedAt(target)).filter(({ name }) => marks?.has(name) === true);
  const hereRow = (here: At): ListRow => ({
    key: "here",
    lead: { icon: "FolderOpen" },
    title: FILES_TEXTS.here,
    line: { text: pathText(here) },
    action: transfers ? { label: FILES_TEXTS.upload, disabled: busy, onPress: () => void pick(here, entries) } : null,
    notes: outcomeNotes,
    more: (
      <RowMore
        actions={[
          ...(entries.length === 0
            ? []
            : [{ label: FILES_TEXTS.select, disabled: busy, onPress: () => setMarks(new Set()) } satisfies RowAction]),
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
    return {
      key: "marks",
      lead: { icon: "ListChecks" },
      title: FILES_TEXTS.marked(chosen.length),
      line: { text: pathText(here) },
      action: { label: FILES_TEXTS.done, onPress: () => setMarks(null) },
      notes: outcomeNotes,
      opened: { open: true, held: true, onToggle: () => undefined },
      more: (
        <RowMore
          actions={[
            {
              label: all ? FILES_TEXTS.selectNone : FILES_TEXTS.selectAll,
              onPress: () => setMarks(new Set(all ? [] : entries.map(({ target }) => target.at.path.at(-1)!))),
            },
            {
              label: FILES_TEXTS.move,
              disabled: none,
              onPress: () => (setMarks(null), setCarried({ from: here, entries: chosen })),
            },
            {
              label: FILES_TEXTS.pack,
              disabled: none,
              onPress: () => setDialog({ kind: "pack", at: here, entries: chosen }),
            },
            {
              label: FILES_TEXTS.remove,
              disabled: none,
              onPress: () => setDialog({ kind: "remove", from: here, entries: chosen }),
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
      opened: { open: true, held: true, onToggle: () => undefined },
      more: (
        <RowMore
          actions={[{ label: FILES_TEXTS.cancel, disabled: busy, onPress: () => setCarried(null) }]}
          theme={theme}
        />
      ),
    };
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
  const rows: ListRow[] = [
    ...(at === null ? [] : [upRow(at)]),
    ...(at === null || folder?.state !== "read" ? [] : [marks === null ? hereRow(at) : marksRow(at, chosen)]),
    ...(carried === null || moving !== null ? [] : [carriedRow(carried)]),
    ...(moving === null ? [] : [movingRow(moving)]),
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
  const close = () => setDialog(null);
  /** Sends a change; its refusal's words, or null once it is done and the list is read again. */
  const send = async (request: Parameters<typeof change>[0]): Promise<string | null> => {
    const answer = await change(request).catch(() => null);
    void readFiles();
    if (answer === null) return FILES_TEXTS.unread;
    return answer.ok ? null : REFUSAL_TEXTS[answer.why];
  };
  /** Whether the screen stands in what `target` names, so it has to follow it. */
  const inside = (target: Target) => at !== null && at.path.length === target.at.path.length;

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
          send={(to) => send({ does: "rename", ...entryAt(dialog.target.at), to })}
          then={(name) => (inside(dialog.target) ? goTo(into(above(dialog.target.at)!, name)) : undefined)}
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
          name={archiveName(dialog.entries, dialog.at)}
          theme={theme}
          close={close}
          send={(as) => send({ does: "pack", ...entryAt(dialog.at), entries: dialog.entries, as })}
          then={() => setMarks(null)}
        />
      ) : null}
      {dialog?.kind === "replace" ? (
        <ReplaceModal
          names={dialog.names}
          theme={theme}
          close={close}
          replace={() => uploadAll(dialog.at, dialog.picked, dialog.names)}
        />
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

/** Asks before entries go for good; that they go, and what stayed, shows in the list. */
function RemoveModal({ entries, theme, close, remove }: FilesModalProps & { entries: Marked[]; remove(): void }) {
  const texts = FILES_TEXTS.removeDialog;
  return (
    <Dialog title={texts.title(entries)} close={close}>
      <DialogText text={removeText(entries)} theme={theme} />
      {entries.length === 1 ? null : (
        <DialogFacts
          facts={[{ label: texts.names, value: namesText(entries.map(({ name }) => name)) }]}
          theme={theme}
        />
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

/** Asks before uploads take the place of files that are there; the upload itself shows in the list. */
function ReplaceModal({ names, theme, close, replace }: FilesModalProps & { names: string[]; replace(): void }) {
  const texts = FILES_TEXTS.replaceDialog;
  return (
    <Dialog title={texts.title(names)} close={close}>
      <DialogText text={texts.text(names)} theme={theme} />
      {names.length === 1 ? null : (
        <DialogFacts facts={[{ label: texts.names, value: namesText(names) }]} theme={theme} />
      )}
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
