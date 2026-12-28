import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import type { ClaudeSettings } from "../shared/claude-settings";
import { statusRpc } from "../shared/rpc";
import type { Settings as VaultSettings } from "../shared/settings";
import type { Settings as MessagesSettings } from "../shared/switchboard/settings";
import { projectWrite, useBoxKept } from "./box-kept";
import {
  connectionKey,
  deciding,
  partOf,
  type ChangeInputs,
  type Connection,
  type Deciding,
  type Making,
  type Write,
} from "./connections-change";
import { choiceView } from "./connections-choice";
import type { Thing } from "./connections-focus";
import type { ConnectionsModel } from "./connections-model";
import { CONNECTION_TEXTS } from "./connections-texts";
import { tracked } from "./connections-undo";
import { useDialogWrite } from "./dialog-write";
import { inTime } from "./hosts";
import { List, type ListRow, type RowCross } from "./list";
import { phaseWorded } from "./sb-phase";
import { useSettingsUpdater } from "./settings-store";
import { SETTINGS_TEXTS, updateChanged, type Updatable } from "./settings-update";
import { SPACE } from "./shapes";
import type { ProjectRefs } from "./tab-projects";
import { LIST_TEXTS } from "./ui-texts";
import { Dialog, DialogButtons, DialogDone, DialogFacts, DialogText } from "./visuals";

/*
 * Changing a connection on the Connections page itself: the cross beside a row takes it away, the choice of projects
 * gives and takes. Every change is one that `deciding` allows, with its write, saved at once through `projectWrite` on
 * the document as saved by then, one at a time. What became of it stands in one line of the page, with *Undo*, until the
 * next change or until it is dismissed. It asks first where agents at work lose a service or a route has settings of its
 * own. This is the one place of the page that writes (N7).
 */

const T = CONNECTION_TEXTS.change;

/** How long (ms) a cross takes no press after a change: the row under it is another one by then (`usePress` in `client/visuals.tsx`). */
const TAKEN_AFTER = 500;

/** A change on its way: one of a connection, or the one that takes the last one back. */
interface Step extends Pick<Making, "does" | "says" | "note" | "loses" | "lost" | "write"> {
  connection: Connection;
  /** Null for Undo, which is made as it was kept. */
  on: boolean | null;
  /** Made in the choice of projects, whose rows stay: the page moves no focus for it. */
  inChoice: boolean;
}

/** What became of the last change, or what is under way. */
type Said = { title: string } & (
  | { state: "busy"; word: string }
  | { state: "saved"; text: string | null; undo: Step | null }
  | { state: "failed"; text: string; undo: Step | null }
);

export interface Changing {
  /** The cross that takes a connection away; null where it can't be, and the choice of projects says why. */
  crossOf(c: Connection): RowCross | null;
  /** Opens the choice of the projects connected to what is in the middle. */
  choose(to: Thing): void;
  /** The last connection changed beside the middle, or asked about and kept: the focus goes to its row. */
  landed: { connection: Connection; n: number } | null;
  /** What became of the last change, for the page's end; it is drawn also while there is nothing to say. */
  line: ReactNode;
  /** Whether that line says something, so it needs room around it. */
  said: boolean;
  /** The question or the choice that is open. */
  dialog: ReactNode;
}

/** The settings as the page reads them; it writes them only with what is here. */
export interface ChangedDocuments {
  vault: Updatable<VaultSettings>;
  claude: Updatable<ClaudeSettings>;
  messages: Updatable<MessagesSettings>;
}

export function useChanging({
  hostId,
  documents,
  inputs,
  model,
  refs,
  theme,
}: {
  hostId: string;
  documents: ChangedDocuments;
  inputs: ChangeInputs;
  model: ConnectionsModel;
  refs: ProjectRefs;
  theme: PluginTheme;
}): Changing {
  const updateVault = useSettingsUpdater<VaultSettings>(documents.vault);
  const updateClaude = useSettingsUpdater<ClaudeSettings>(documents.claude);
  const updateMessages = useSettingsUpdater<MessagesSettings>(documents.messages);
  const getStatus = useRpc(statusRpc);
  const { writing } = useBoxKept(hostId);
  const by = deciding(inputs);
  // What an answer that comes later is decided by: the settings as last drawn, not those of the press.
  const now = useRef({ by, jobStatus: inputs.jobStatus });
  now.current = { by, jobStatus: inputs.jobStatus };
  // `confirmed`: the change that was asked about is on its way or made, so its question closes by itself, without a word.
  const run = useRef({ busy: false, confirmed: false, shown: true, done: 0 });
  useEffect(() => {
    run.current.shown = true;
    return () => {
      run.current.shown = false;
    };
  }, []);
  const [said, setSaid] = useState<Said | null>(null);
  const [asked, setAsked] = useState<{ step: Step; working: number | null } | null>(null);
  const [choosing, setChoosing] = useState<Thing | null>(null);
  const [landed, setLanded] = useState<Changing["landed"]>(null);
  const land = ({ connection, inChoice }: Step) =>
    inChoice ? undefined : setLanded((last) => ({ connection, n: (last?.n ?? 0) + 1 }));

  const save = (write: Write): Promise<string | null> =>
    projectWrite(hostId, write.part, write.project, () => {
      switch (write.part) {
        case "services":
          return updateChanged(updateVault, write.make, SETTINGS_TEXTS.notSaved);
        case "account":
          return updateChanged(updateClaude, write.make, SETTINGS_TEXTS.notSaved);
        case "messages":
          return updateChanged(updateMessages, phaseWorded(write.make, now.current.jobStatus), SETTINGS_TEXTS.notSaved);
      }
    });
  /** The step as the settings are now, or why it can't be made any more. */
  const still = (step: Step, decide: Deciding): Step | string => {
    if (step.on === null) return { ...step, loses: decide.losing(step.write) };
    const decision = decide.decide(step.connection, step.on);
    return decision.no === null ? { ...step, ...decision } : decision.no;
  };
  /** Saves the step and says what became of it; answers whether it was saved. */
  const make = async (step: Step): Promise<boolean> => {
    if (run.current.busy) return false;
    run.current.busy = true;
    setSaid({ state: "busy", title: step.does, word: T.saving });
    const { connection, on } = step;
    const kept = tracked(step.write, connection.kind === "message" ? connection.to : null);
    const why = await save(kept.write);
    run.current = { ...run.current, busy: false, done: Date.now() };
    // Gone by now, the project's row in Boxes says it (`projectWrite`).
    if (!run.current.shown) return why === null;
    if (why !== null) {
      // What wasn't saved for a reason that may pass can be tried again; what was changed since can't be undone.
      setSaid({
        state: "failed",
        title: step.does,
        text: why,
        undo: on === null && why === SETTINGS_TEXTS.notSaved ? step : null,
      });
      return false;
    }
    const back = on === null ? null : kept.undo();
    const undo: Step | null =
      back === null
        ? null
        : {
            ...step,
            on: null,
            does: T.undoes(now.current.by.nameOf(connection.project)),
            says: T.undone(now.current.by.nameOf(connection.project)),
            note: null,
            lost: [],
            write: back,
          };
    setSaid({ state: "saved", title: step.says, text: step.note, undo });
    land(step);
    return true;
  };
  /** Makes the step, or asks first; the agents at work are counted only where they would lose something. */
  const start = async (pressed: Step): Promise<void> => {
    if (run.current.busy) return;
    const step = still(pressed, now.current.by);
    if (typeof step === "string") return setSaid({ state: "failed", title: pressed.does, text: step, undo: null });
    if (step.lost.length > 0) {
      setSaid(null);
      return setAsked({ step, working: null });
    }
    if (step.loses.length === 0) return void (await make(step));
    run.current.busy = true;
    setSaid({ state: "busy", title: step.does, word: T.counting });
    const working = await inTime(() => getStatus({ projectId: step.connection.project, countAgents: true })).then(
      (status) => status.working,
      () => null,
    );
    run.current.busy = false;
    if (!run.current.shown) return;
    const next = still(step, now.current.by);
    if (typeof next === "string") return setSaid({ state: "failed", title: step.does, text: next, undo: null });
    if (working === 0 || next.loses.length === 0) return void (await make(next));
    setSaid(null);
    setAsked({ step: next, working });
  };
  const change = (connection: Connection, on: boolean, inChoice: boolean) => {
    const decision = by.decide(connection, on);
    if (decision.no === null) void start({ ...decision, connection, on, inChoice });
  };

  const question = asked === null ? null : still(asked.step, by);
  // What it asks about went or was changed elsewhere: there is nothing left to ask.
  const over = asked !== null && typeof question === "string" ? question : null;
  useEffect(() => {
    if (over === null || asked === null || run.current.confirmed) return;
    setAsked(null);
    setSaid({ state: "failed", title: asked.step.does, text: over, undo: null });
  }, [over]);

  const line = <ChangeLine said={said} onUndo={(step) => void start(step)} close={() => setSaid(null)} theme={theme} />;
  const view = choosing === null ? null : choiceView(choosing, model, by);
  const inChoice = view !== null;
  const dialog =
    asked !== null ? (
      <Ask
        question={by.question(
          asked.step.connection,
          typeof question === "string" ? asked.step : question!,
          asked.working,
        )}
        failed={said?.state === "failed" ? said.text : null}
        onConfirm={async () => {
          run.current.confirmed = true;
          return (run.current.confirmed = await make(typeof question === "string" ? asked.step : question!));
        }}
        close={() => {
          run.current.confirmed = false;
          setAsked(null);
          land(asked.step);
        }}
        theme={theme}
      />
    ) : view !== null ? (
      <Dialog title={view.title} close={() => setChoosing(null)}>
        {view.above === null ? null : <DialogText text={view.above} tone="quiet" theme={theme} />}
        <List
          rows={view.rows.map(({ project, title, at, line: under, locked, says, connection }): ListRow => {
            const held = locked || writing.has(`${partOf(connection)}:${project}`);
            return {
              key: project,
              lead: { project, refs },
              title,
              line: under,
              ...(at === "set"
                ? {
                    action: {
                      label: T.remove,
                      disabled: held,
                      onPress: () => change(connection, false, true),
                    },
                  }
                : {
                    toggle: {
                      on: at === "on",
                      label: says,
                      disabled: held,
                      onChange: (on) => change(connection, on, true),
                    },
                  }),
            };
          })}
          lines="strong"
          theme={theme}
        />
        {line}
        <DialogDone says={T.saves} close={() => setChoosing(null)} theme={theme} />
      </Dialog>
    ) : null;
  return {
    crossOf: (connection) => {
      const decision = by.decide(connection, false);
      if (decision.no !== null) return null;
      return {
        label: decision.does,
        busy: said?.state === "busy" || writing.has(`${partOf(connection)}:${connection.project}`),
        onPress: () => {
          if (Date.now() - run.current.done >= TAKEN_AFTER) change(connection, false, false);
        },
      };
    },
    choose: (to) => {
      setSaid(null);
      setChoosing(to);
    },
    landed,
    line: inChoice ? null : line,
    said: said !== null && !inChoice,
    dialog,
  };
}

/** What became of the last change, in one row of a card, with *Undo*; read aloud as it comes. */
function ChangeLine({
  said,
  onUndo,
  close,
  theme,
}: {
  said: Said | null;
  onUndo(step: Step): void;
  close(): void;
  theme: PluginTheme;
}) {
  const undo = said === null || said.state === "busy" ? null : said.undo;
  return (
    <View accessibilityLiveRegion="polite">
      {said === null ? null : (
        <List
          rows={[
            {
              key: "change",
              title: said.title,
              ...(said.state === "busy"
                ? { line: { state: { word: said.word, dot: "busy" } } }
                : {
                    lead: { tone: said.state === "saved" ? "success" : "danger" },
                    line: said.state === "saved" ? { text: said.text } : { look: said.text },
                    cross: { label: LIST_TEXTS.dismiss, busy: false, onPress: close },
                  }),
              ...(undo === null ? {} : { action: { label: T.undo, onPress: () => onUndo(undo) } }),
            },
          ]}
          lines="strong"
          theme={theme}
        />
      )}
    </View>
  );
}

/** The question before a change; it stays open while the change is saved, and says why it was not (D4). */
function Ask({
  question,
  failed,
  onConfirm,
  close,
  theme,
}: {
  question: ReturnType<Deciding["question"]>;
  failed: string | null;
  onConfirm(): Promise<boolean>;
  close(): void;
  theme: PluginTheme;
}) {
  const { busy, send } = useDialogWrite(close);
  return (
    <Dialog title={question.title} close={() => (busy ? undefined : close())}>
      <DialogText text={question.text} theme={theme} />
      <DialogFacts facts={question.facts} theme={theme} />
      {failed === null ? null : <DialogText text={failed} tone="wrong" theme={theme} />}
      <DialogButtons
        kind="delete"
        confirm={question.confirm}
        work={{ word: T.taking, now: busy }}
        disabled={busy}
        onConfirm={() => send(onConfirm)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
