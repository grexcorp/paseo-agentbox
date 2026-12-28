import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { queueTextRpc, type QueueAnswer, type QueueRead, type QueueStep } from "../shared/queue-rpc";
import { QUEUE_LIMITS, type EntryStatus } from "../shared/queue-status";
import { mutedTextColor } from "./colors";
import { listOf } from "./count";
import { useDialogWrite } from "./dialog-write";
import { inTime } from "./hosts";
import { PlaceList, type PlaceButton } from "./list";
import { QUEUE_TEXTS } from "./queue-texts";
import { aboveOf, dialogSaid, entryView, moveView, nameOf, removeFacts, skipText, waitsOf } from "./queue-view";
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

/** What is typed of an entry. `waits` null: not chosen yet. */
interface Typed {
  title: string;
  text: string;
  waits: "above" | "none" | null;
}

/** The fields of an entry. `text` null: its task is still read, or can't be. */
function EntryFields({
  typed,
  text,
  above,
  busy,
  onChange,
  theme,
}: {
  typed: Typed;
  text: "read" | "reading" | "failed";
  /** The entry it waits for if it is to wait; null where none is above it, so there is nothing to choose. */
  above: string | null;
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
      {above === null ? null : (
        <Labelled label={D.start} theme={theme}>
          {(["above", "none"] as const).map((waits) => (
            <Choice
              key={waits}
              label={waits === "above" ? T.reasons.after(above) : D.beside}
              chosen={typed.waits === waits}
              disabled={busy}
              onChoose={() => onChange({ ...typed, waits })}
              theme={theme}
            />
          ))}
        </Labelled>
      )}
    </>
  );
}

const tooLong = ({ title, text }: Typed) =>
  [title.trim().length > QUEUE_LIMITS.title, text.length > QUEUE_LIMITS.text] as const;
/** Whether an entry can be made of it. */
const whole = (typed: Typed) => typed.title.trim() !== "" && typed.text.trim() !== "" && !tooLong(typed).includes(true);

function AddDialog(given: Given) {
  const { read, close, theme } = given;
  const [typed, setTyped] = useState<Typed>({ title: "", text: "", waits: "above" });
  const { busy, said, send } = useStep(given, "add");
  const { title, text } = typed;
  return (
    <Dialog title={D.add.title} close={() => (busy ? undefined : close())}>
      <EntryFields
        typed={typed}
        text="read"
        above={aboveOf(read.entries ?? [], null)}
        busy={busy}
        onChange={setTyped}
        theme={theme}
      />
      <Said text={said} theme={theme} />
      <DialogButtons
        confirm={D.add.confirm}
        disabled={!whole(typed)}
        work={{ word: D.add.busy, now: busy }}
        onConfirm={() => send({ do: "add", title, text, waits: typed.waits ?? "above" })}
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
  const waitsNow = (of: EntryStatus) => (of.state === "waiting" ? waitsOf(of.waits) : "none");
  /** What the queue had when it was last shown here; the text is null until it was read. */
  const [was, setWas] = useState<{ title: string; text: string | null; waits: Typed["waits"] }>({
    title: opened.title,
    text: null,
    waits: waitsNow(opened),
  });
  const [failed, setFailed] = useState(false);
  const [typed, setTyped] = useState<Typed>({ title: opened.title, text: "", waits: was.waits });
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
    const text = await inTime(() => ask.current({ number })).then(
      (answer) => answer.text,
      () => null,
    );
    if (text === null) return T.after.unreadable;
    const now = { title: entry.title, text, waits: waitsNow(entry) };
    if (now.title === was.title && now.text === was.text && now.waits === was.waits) return null;
    setWas(now);
    return D.staleText;
  };
  const skipped = entry.state === "waiting" && entry.waits.on === "skipped";
  const { title, text, waits } = typed;
  const step: QueueStep = {
    do: "edit",
    number,
    ...(title === was.title ? {} : { title }),
    ...(text === was.text ? {} : { text }),
    ...(waits === was.waits || waits === null ? {} : { waits }),
  };
  const same = Object.keys(step).length === 2;
  return (
    <Dialog title={D.edit.title} close={() => (busy ? undefined : close())}>
      {skipped ? <DialogText text={D.skippedBefore} theme={theme} /> : null}
      <EntryFields
        typed={typed}
        text={was.text !== null ? "read" : failed ? "failed" : "reading"}
        above={aboveOf(read.entries ?? [], number)}
        busy={busy}
        onChange={setTyped}
        theme={theme}
      />
      <Said text={said} theme={theme} />
      <DialogButtons
        confirm={D.edit.confirm}
        disabled={was.text === null || same || waits === null || !whole(typed)}
        work={{ word: D.edit.busy, now: busy }}
        onConfirm={() => send(step, undefined, check)}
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
