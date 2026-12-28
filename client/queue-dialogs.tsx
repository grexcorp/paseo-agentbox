import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { queueTextRpc, type QueueAnswer, type QueueRead, type QueueStep } from "../shared/queue-rpc";
import type { LineWaits } from "../shared/queue-order";
import type { EntryStatus } from "../shared/queue-status";
import { sameData } from "../shared/same-data";
import { mutedTextColor } from "./colors";
import { listOf } from "./count";
import { useDialogWrite } from "./dialog-write";
import { inTime } from "./hosts";
import { PlaceList, type PlaceButton } from "./list";
import { QUEUE_TEXTS } from "./queue-texts";
import {
  addStep,
  dialogSaid,
  editStep,
  entryView,
  moveView,
  nameOf,
  removeFacts,
  skipText,
  startOf,
  startOptions,
  tooLong,
  whole,
  type Typed,
} from "./queue-view";
import { SPACE } from "./shapes";
import { Choice, Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";
import { Field } from "./words";

/*
 * The dialogs of the Queue tab, each of which makes one change of the queue, the one shown at the press. What was typed
 * stays in the dialog whatever became of a save and however often the tab reads the queue meanwhile; only an answer that
 * it is saved closes it.
 */

const T = QUEUE_TEXTS;
const D = T.dialog;

/** Which dialog is open; `entry` as it was then. */
export type Asking = { does: "add" } | { does: "edit" | "move" | "skip" | "remove"; entry: EntryStatus };

interface Given {
  read: QueueRead;
  change(revision: number, step: QueueStep): Promise<QueueAnswer>;
  /** Called once the entry `number` is closed or deleted. */
  gone(number: number): void;
  close(): void;
  theme: PluginTheme;
}

export function QueueDialog({ asking, ...given }: Given & { asking: Asking }) {
  if (asking.does === "add") return <AddDialog {...given} />;
  // As it is by now; one that is gone stays as it was until the press, which says so.
  const entry = given.read.entries?.find(({ number }) => number === asking.entry.number) ?? asking.entry;
  switch (asking.does) {
    case "edit":
      return <EditDialog {...given} opened={asking.entry} entry={entry} />;
    case "move":
      return <MoveDialog {...given} entry={entry} />;
    case "skip":
      return <SkipDialog {...given} entry={entry} />;
    case "remove":
      return <RemoveDialog {...given} entry={entry} />;
  }
}

/** The one write of a dialog: `send` makes the change, closes once it is done, else says why not (`said`). */
function useStep({ read, change, close }: Given, dialog: Parameters<typeof dialogSaid>[1]) {
  const { busy, send } = useDialogWrite(close);
  const [said, setSaid] = useState<string | null>(null);
  return {
    busy,
    said,
    /** `check` answers what stands against the change, null for nothing. */
    send: (step: QueueStep, then?: () => void, check: () => Promise<string | null> = () => Promise.resolve(null)) => {
      setSaid(null);
      send(
        async () => {
          const against = await check();
          if (against !== null) {
            setSaid(against);
            return false;
          }
          // A queue that can't be read by now has none to change.
          const answer: QueueAnswer = read.revision === null ? { is: "unreadable" } : await change(read.revision, step);
          setSaid(dialogSaid(answer, dialog));
          return answer.is === "done";
        },
        { then },
      );
    },
  };
}

/** A label over what it names, as near to it as a hint under it. */
function Labelled({ label, theme, children }: { label: string; theme: PluginTheme; children: ReactNode }) {
  return (
    <View style={{ gap: SPACE.xs }}>
      <DialogText text={label} tone="quiet" theme={theme} />
      {children}
    </View>
  );
}

const Said = ({ text, theme }: { text: string | null; theme: PluginTheme }) =>
  text === null ? null : <DialogText text={text} tone="wrong" theme={theme} />;

/** How many lines of a task are in sight; more is scrolled to. */
const TASK_LINES = 6;

/** The fields of an entry. `text` null: its task is still read, or can't be. */
function EntryFields({
  typed,
  text,
  options,
  busy,
  onChange,
  theme,
}: {
  typed: Typed;
  text: "read" | "reading" | "failed";
  options: ReturnType<typeof startOptions>;
  busy: boolean;
  onChange(typed: Typed): void;
  theme: PluginTheme;
}) {
  const quiet = mutedTextColor(theme.colors);
  const [longTitle, longTask] = tooLong(typed);
  return (
    <>
      <Labelled label={D.name} theme={theme}>
        <Field
          theme={theme}
          value={typed.title}
          onChangeText={(title) => onChange({ ...typed, title })}
          accessibilityLabel={D.name}
          placeholder={D.nameExample}
          placeholderTextColor={quiet}
          editable={!busy}
          error={longTitle}
        />
        <Said text={longTitle ? D.longTitle : null} theme={theme} />
      </Labelled>
      <Labelled label={D.task} theme={theme}>
        <Field
          theme={theme}
          lines={TASK_LINES}
          value={typed.text}
          onChangeText={(task) => onChange({ ...typed, text: task })}
          accessibilityLabel={D.task}
          placeholder={D.taskExample}
          placeholderTextColor={quiet}
          editable={!busy && text === "read"}
          error={longTask}
        />
        {longTask ? (
          <Said text={D.longTask} theme={theme} />
        ) : text === "failed" ? (
          <Said text={D.taskUnread} theme={theme} />
        ) : (
          <DialogText text={text === "reading" ? D.taskReading : D.taskHint} tone="quiet" theme={theme} />
        )}
      </Labelled>
      {options.length === 0 ? null : (
        <Labelled label={D.start} theme={theme}>
          {options.map(({ is, label }) => (
            <Choice
              key={is}
              label={label}
              chosen={typed.start === is}
              disabled={busy}
              onChoose={() => onChange({ ...typed, start: is })}
              theme={theme}
            />
          ))}
        </Labelled>
      )}
    </>
  );
}

function AddDialog(given: Given) {
  const { read, close, theme } = given;
  const entries = read.entries ?? [];
  const [typed, setTyped] = useState<Typed>({ title: "", text: "", start: startOf(entries, null) });
  const { busy, said, send } = useStep(given, "add");
  const options = startOptions(entries, null);
  return (
    <Dialog title={D.add.title} close={() => (busy ? undefined : close())}>
      <EntryFields typed={typed} text="read" options={options} busy={busy} onChange={setTyped} theme={theme} />
      <Said text={said} theme={theme} />
      <DialogButtons
        confirm={D.add.confirm}
        disabled={!whole(typed, options)}
        work={{ word: D.add.busy, now: busy }}
        onConfirm={() => send(addStep(typed))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

function EditDialog({ opened, entry, ...given }: Given & { opened: EntryStatus; entry: EntryStatus }) {
  const { read, close, theme } = given;
  const getText = useRpc(queueTextRpc);
  const { number } = entry;
  const entries = read.entries ?? [];
  const waitsNow = (of: EntryStatus) => (of.state === "waiting" ? of.waits : null);
  /** What the queue had when it was last shown here; the text is null until it was read. */
  const [was, setWas] = useState<{ title: string; text: string | null; waits: LineWaits | null }>({
    title: opened.title,
    text: null,
    waits: waitsNow(opened),
  });
  const [failed, setFailed] = useState(false);
  const [typed, setTyped] = useState<Typed>({ title: opened.title, text: "", start: startOf(entries, number) });
  const { busy, said, send } = useStep(given, "edit");
  const ask = useRef(getText);
  ask.current = getText;
  useEffect(() => {
    let shown = true;
    inTime(() => ask.current({ number })).then(
      ({ text }) => {
        if (!shown) return;
        if (text === null) return setFailed(true);
        setWas((before) => ({ ...before, text }));
        setTyped((now) => ({ ...now, text }));
      },
      () => shown && setFailed(true),
    );
    return () => void (shown = false);
  }, [number]);
  /** Says so where another window changed the entry since it was shown here; the next press then goes over that. */
  const check = async (): Promise<string | null> => {
    const answer = await inTime(() => ask.current({ number })).catch(() => null);
    if (answer === null) return T.after.unreadable;
    const { text } = answer;
    // The entry is gone, or the queue can't be read: the daemon's answer to the change says which.
    if (text === null) return null;
    const now = { title: entry.title, text, waits: waitsNow(entry) };
    if (sameData(now, was)) return null;
    setWas(now);
    return D.staleText;
  };
  const skipped = entry.state === "waiting" && entry.waits.on === "skipped";
  const options = startOptions(entries, number);
  const step = editStep(number, typed, was);
  return (
    <Dialog title={D.edit.title} close={() => (busy ? undefined : close())}>
      {skipped ? <DialogText text={D.skippedBefore} theme={theme} /> : null}
      <EntryFields
        typed={typed}
        text={was.text !== null ? "read" : failed ? "failed" : "reading"}
        options={options}
        busy={busy}
        onChange={setTyped}
        theme={theme}
      />
      <Said text={said} theme={theme} />
      <DialogButtons
        confirm={D.edit.confirm}
        disabled={was.text === null || step === null || !whole(typed, options)}
        work={{ word: D.edit.busy, now: busy }}
        onConfirm={() => (step === null ? undefined : send(step, undefined, check))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Moves one entry by one place at a press, as the order of accounts (`OrderDialog`); only *Move* writes. */
function MoveDialog({ entry, ...given }: Given & { entry: EntryStatus }) {
  const { read, close, theme } = given;
  const { number } = entry;
  const entries = read.entries ?? [];
  // Undefined until it was moved, so a change made elsewhere meanwhile still shows.
  const [before, setBefore] = useState<number | null | undefined>(undefined);
  const { busy, said, send } = useStep(given, "other");
  const buttons = useRef(new Map<"up" | "down", View>());
  const [pressed, setPressed] = useState<{ way: "up" | "down" } | null>(null);
  useEffect(() => {
    // At an end its button can't be pressed any more: the other one then.
    if (pressed !== null)
      (buttons.current.get(pressed.way) ?? buttons.current.get(pressed.way === "up" ? "down" : "up"))?.focus();
  }, [pressed]);
  const names = { models: new Map<string, string>(), modes: new Map<string, string>() };
  const words = new Map(entries.map((e) => [e.number, entryView(e, read, names).word]));
  const view = moveView(entries, number, before, words);
  const button = (way: "up" | "down", to: { before: number | null } | null): PlaceButton => ({
    icon: way === "up" ? "ArrowUp" : "ArrowDown",
    label: D[way](nameOf(entry)),
    disabled: busy || to === null,
    onPress: () => {
      if (to === null) return;
      setBefore(to.before);
      setPressed({ way });
    },
    held: (view) => {
      if (view === null || to === null) buttons.current.delete(way);
      else buttons.current.set(way, view);
    },
  });
  return (
    <Dialog title={D.moveTitle(entry.title)} close={() => (busy ? undefined : close())}>
      <DialogText text={D.moveText} theme={theme} />
      {view === null ? null : (
        <>
          <PlaceList
            rows={view.rows.map(({ number: of, title, line, moves }) => ({
              key: String(of),
              title,
              line,
              strong: moves,
              buttons: moves ? [button("up", view.up), button("down", view.down)] : [],
            }))}
            theme={theme}
          />
          <DialogFacts facts={view.facts} theme={theme} />
        </>
      )}
      <Said text={said ?? (view === null ? T.refused.wrongState : null)} theme={theme} />
      <DialogButtons
        confirm={D.move.confirm}
        disabled={view?.moved !== true}
        work={{ word: D.move.busy, now: busy }}
        onConfirm={() => send({ do: "move", number, before: view?.before ?? null })}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

function SkipDialog({ entry, ...given }: Given & { entry: EntryStatus }) {
  const { read, gone, close, theme } = given;
  const { number, waitedForBy } = entry;
  const [others, setOthers] = useState<"stay" | "start">("stay");
  const { busy, said, send } = useStep(given, "other");
  const { text, facts } = skipText(entry);
  const waiting = (read.entries ?? []).filter((e) => waitedForBy.includes(e.number));
  const many = waiting.length > 1;
  return (
    <Dialog title={D.skipTitle(entry.title)} close={() => (busy ? undefined : close())}>
      <DialogText text={text} theme={theme} />
      <DialogFacts facts={facts} theme={theme} />
      {waiting.length === 0 ? null : (
        <Labelled label={D.waitFor(listOf(waiting.map(nameOf)), many)} theme={theme}>
          {(["stay", "start"] as const).map((what) => (
            <Choice
              key={what}
              label={what === "stay" ? D.stay(many) : D.mayStart(many)}
              chosen={others === what}
              disabled={busy}
              onChoose={() => setOthers(what)}
              theme={theme}
            />
          ))}
        </Labelled>
      )}
      <Said text={said} theme={theme} />
      <DialogButtons
        confirm={D.skip.confirm}
        work={{ word: D.skip.busy, now: busy }}
        onConfirm={() => send({ do: "skip", number, others }, () => gone(number))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

function RemoveDialog({ entry, ...given }: Given & { entry: EntryStatus }) {
  const { read, gone, close, theme } = given;
  const { number } = entry;
  const { busy, said, send } = useStep(given, "other");
  const facts = removeFacts(read.entries ?? [], number);
  return (
    <Dialog title={D.removeTitle(entry.title)} close={() => (busy ? undefined : close())}>
      <DialogText text={D.removeText} theme={theme} />
      <DialogFacts facts={facts.map((fact, i) => ({ ...fact, id: String(i) }))} theme={theme} />
      <Said text={said} theme={theme} />
      <DialogButtons
        kind="delete"
        confirm={D.remove.confirm}
        work={{ word: D.remove.busy, now: busy }}
        onConfirm={() => send({ do: "remove", number }, () => gone(number))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
