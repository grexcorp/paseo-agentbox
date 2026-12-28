import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { queueTextRpc, type QueueAnswer, type QueueRead, type QueueSetting, type QueueStep } from "../shared/queue-rpc";
import { QUEUE_LIMITS, type EntryStatus } from "../shared/queue-status";
import { accountMark } from "./claude-view";
import { useSbLists } from "./connections-sheet-reads";
import { CONNECTION_TEXTS } from "./connections-texts";
import { inTime } from "./hosts";
import { QUEUE_KEY, queueTextKey } from "./keys";
import { loaded } from "./known";
import {
  List,
  ReadingSection,
  RowMore,
  Section,
  type HeadInfo,
  type ListRow,
  type RowAction,
  type RowNote,
} from "./list";
import { useNav } from "./nav";
import { useAbout } from "./queue-about";
import { QueueDialog, type Asking } from "./queue-dialogs";
import { useQueue } from "./queue-read";
import { claudeLists, QueueSettingsSection, SetUpSection, type Choices } from "./queue-settings";
import { QUEUE_TEXTS } from "./queue-texts";
import {
  closedViews,
  entrySaid,
  entryView,
  firstSteps,
  locked,
  nextOf,
  settingSaid,
  setsUp,
  saidHolds,
  statusSaid,
  statusView,
  unreadIn,
  withoutChat,
  type EntryPress,
  type EntryView,
  type Said,
  type StatusPress,
} from "./queue-view";
import { readAgainHead, useReadAgain } from "./read-again";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { headCount, LIST_TEXTS, titleCase } from "./ui-texts";
import { AccountPiece, AttentionCard, Facts, Prose, type Fact } from "./visuals";
import { grow, Words } from "./words";

/*
 * The *Queue* tab: how the queue of tasks stands, its entries, the closed ones and its settings. It derives nothing of
 * the queue itself: the daemon says every state and `client/queue-view.ts` has its words. Each press goes to the daemon
 * with the revision shown, one at a time, and what became of it stands where it was made.
 */

const T = QUEUE_TEXTS;
const QUEUE_KEYS = [QUEUE_KEY];

export function QueueScreen(props: PluginSurfaceProps) {
  // Another host has a queue of its own.
  return <QueuePage key={props.host.id} {...props} />;
}

/** Where a press was made: at the status, under the settings, or at an entry in the state it had then. */
type Place = "status" | "settings" | `entry ${string}`;
const placeOf = ({ number, word }: Pick<EntryView, "number" | "word">): Place => `entry ${number} ${word}`;

/** The one press under way; `word` says what it does, `row` in which row of the settings it was made. */
interface Work {
  place: Place;
  word: string;
  row?: string;
}
/** What to say of a press; `below`: its button is only there while its row is open. */
type Note = Said & { below: boolean };

/** The presses of the tab, one at a time, and what became of the last one at each place. */
function usePresses() {
  const running = useRef(false);
  const [work, setWork] = useState<Work | null>(null);
  const [notes, setNotes] = useState<ReadonlyMap<Place, Note>>(new Map());
  const note = (place: Place, what: Note | null) =>
    setNotes((all) => {
      const next = new Map(all);
      if (what === null) next.delete(place);
      else next.set(place, what);
      return next;
    });
  /** Sends one and answers what came of it; null where one was under way already, so nothing was sent. */
  const press = async (
    work: Work,
    send: () => Promise<QueueAnswer>,
    say: (answer: QueueAnswer) => Said | null,
    below = false,
  ): Promise<QueueAnswer | null> => {
    if (running.current) return null;
    running.current = true;
    setWork(work);
    note(work.place, null);
    const answer = await send();
    const said = say(answer);
    running.current = false;
    setWork(null);
    if (said !== null) note(work.place, { ...said, below });
    return answer;
  };
  return { work, notes, press, dismiss: (place: Place) => note(place, null) };
}

function QueuePage({ theme, host, navigation }: PluginSurfaceProps) {
  const queue = useQueue();
  const { read, failed } = queue;
  const { projects, refs } = useTabProjects(host.id);
  const { lists } = useSbLists(true);
  const presses = usePresses();
  const [asking, setAsking] = useState<Asking | null>(null);
  const again = useReadAgain(QUEUE_KEYS, read !== undefined && unreadIn(read));
  const pressAgain = () => {
    queue.lookAnew();
    again.press();
  };
  const head = readAgainHead({ ...again, press: pressAgain });
  const leaving = useLeaving(read?.entries ?? null);

  const page = () => {
    if (read === undefined)
      return failed ? (
        <Section title={T.status} action={head} theme={theme}>
          <List
            next="unread"
            rows={[
              {
                key: "unread",
                lead: { tone: "danger" },
                title: T.unread,
                line: { text: T.unreadHint },
                action: { label: T.reload, disabled: again.disabled, onPress: pressAgain },
              },
            ]}
            lines="strong"
            theme={theme}
          />
        </Section>
      ) : (
        <>
          <ReadingSection title={T.status} rows={1} lines="strong" theme={theme} />
          <Section title={T.entries} reading={{ rows: 3, lines: "strong" }} theme={theme}>
            {null}
          </Section>
        </>
      );
    if (read.first.includes("paseo"))
      return (
        <Section title={T.status} theme={theme}>
          <AttentionCard lines="strong" theme={theme}>
            <Prose lines={[`${T.needsPaseo}.`]} theme={theme} />
          </AttentionCard>
        </Section>
      );
    const choices: Choices = { projects, ...claudeLists(lists) };
    const off = presses.work !== null || locked(read);
    const settings = {
      read,
      choices,
      off,
      work: presses.work?.place === "settings" ? presses.work : null,
      note: presses.notes.get("settings") ?? null,
      set: (setting: QueueSetting, word: string) => {
        const { settings: now } = read;
        const work = { place: "settings" as const, word, row: setting.do };
        return presses.press(
          work,
          () => (now.is === "unread" ? Promise.resolve({ is: "unreadable" }) : queue.set(now.revision, setting)),
          settingSaid,
        );
      },
      reload: { reading: again.disabled, press: pressAgain },
      theme,
    };
    const setUp = setsUp(read);
    return (
      <>
        <First read={read} theme={theme} />
        {setUp ? (
          <SetUpSection {...settings} />
        ) : (
          <Status read={read} head={head} refs={refs} queue={queue} presses={presses} theme={theme} />
        )}
        {read.entries === null || (setUp && read.entries.length === 0) ? null : (
          <Entries
            read={read}
            entries={read.entries}
            choices={choices}
            presses={presses}
            change={queue.change}
            ask={setAsking}
            leaving={leaving}
            openChat={navigation === undefined ? null : (agentId) => navigation.openAgent({ agentId })}
            theme={theme}
          />
        )}
        <Closed read={read} theme={theme} />
        {setUp ? null : <QueueSettingsSection {...settings} />}
      </>
    );
  };
  return (
    <>
      {page()}
      {
        // Beside what is read, so nothing typed goes when that is drawn anew or can't be read.
        asking === null || read === undefined ? null : (
          <QueueDialog
            asking={asking}
            read={read}
            change={queue.change}
            gone={(number) => leaving.from(number)}
            close={() => setAsking(null)}
            theme={theme}
          />
        )
      }
    </>
  );
}

type Presses = ReturnType<typeof usePresses>;

/** What is to be done in another tab before the queue can start anything; each line leads there. */
function First({ read, theme }: { read: QueueRead; theme: PluginTheme }) {
  const nav = useNav();
  const { steps, title } = firstSteps(read);
  if (steps.length === 0) return null;
  return (
    <Section title={title} theme={theme}>
      <List
        rows={steps.map((step) => ({
          key: step.key,
          lead: { tone: "danger" as const },
          title: step.title,
          line: { text: step.line },
          go: () => nav.openTab(step.tab),
        }))}
        lines="strong"
        theme={theme}
      />
    </Section>
  );
}

/** The rows' own notes as a list draws them. */
const notesOf = (presses: Presses, place: Place): RowNote[] => {
  const note = presses.notes.get(place);
  return note === undefined
    ? []
    : [{ key: "said", tone: note.tone, text: note.text, onDismiss: () => presses.dismiss(place) }];
};

function Status({
  read,
  head,
  refs,
  queue,
  presses,
  theme,
}: {
  read: QueueRead;
  head: ReturnType<typeof readAgainHead>;
  refs: ReturnType<typeof useTabProjects>["refs"];
  queue: ReturnType<typeof useQueue>;
  presses: Presses;
  theme: PluginTheme;
}) {
  const nav = useNav();
  const view = statusView(read);
  const accounts = loaded(useSettings(claudeSettingsDefinition));
  // By what it says, so a new cause opens what it has to say also where the one before was closed.
  const says = read.cause?.why ?? read.state;
  const [opened, setOpened] = useState<{ says: string; open: boolean } | null>(null);
  const open = opened?.says === says ? opened.open : view.opens;
  const { entries, closed } = read;
  const info = useAbout(T.status, T.info, entries?.length === 0 && closed?.length === 0, theme);
  const working = presses.work?.place === "status" ? presses.work.word : null;
  const { press } = view;
  const { notes, dismiss } = presses;
  useEffect(() => {
    const said = notes.get("status");
    if (said !== undefined && !saidHolds(said, press)) dismiss("status");
  }, [notes, press, dismiss]);
  const facts: Fact[] = [...view.facts];
  if (view.account !== null) {
    const { name, title, how } = view.account;
    const slot = accounts.state === "read" ? accounts.value.accounts.findIndex((account) => account.name === name) : -1;
    facts.push({
      label: T.facts.account,
      value: <AccountPiece mark={slot === -1 ? null : accountMark(title, slot)} name={title} how={how} theme={theme} />,
      spoken: how === null ? title : `${title}, ${how}`,
      jump: { label: CONNECTION_TEXTS.openIn(T.facts.openIn), onPress: () => nav.openTab(T.facts.openIn) },
    });
  }
  const tells = facts.length + view.notes.length > 0;
  const row: ListRow = {
    key: "queue",
    lead: view.project === null ? { icon: "ListOrdered" } : { project: view.project, refs },
    title: view.title,
    line: working === null ? view.line : { state: { word: working, dot: "busy" } },
    action:
      press === null
        ? null
        : {
            label: T.presses[press].label,
            disabled: presses.work !== null || (locked(read) && press !== "readAgain"),
            onPress: () => void pressed(press),
          },
    notes: notesOf(presses, "status"),
    ...(tells
      ? {
          opened: { open, held: false, onToggle: () => setOpened({ says, open: !open }) },
          more: (
            <RowMore actions={[]} notes={view.notes} theme={theme}>
              {facts.length === 0 ? null : <Facts facts={facts} theme={theme} />}
            </RowMore>
          ),
        }
      : {}),
  };
  const pressed = (does: StatusPress) => {
    const send = async (): Promise<QueueAnswer> => {
      if (does === "readAgain") return queue.readAgain();
      if (does === "turnOn") {
        const { settings } = read;
        return settings.is === "read" ? queue.set(settings.revision, { do: "on", on: true }) : { is: "unreadable" };
      }
      // A queue that was not read has none to change.
      if (read.revision === null) return { is: "unreadable" };
      const step: QueueStep = does === "saveAgain" ? { do: "saveAgain" } : { do: "pause", paused: does === "pause" };
      return queue.change(read.revision, step);
    };
    return presses.press({ place: "status", word: T.presses[does].busy }, send, (answer) => statusSaid(answer, does));
  };
  return (
    <Section title={T.status} info={info} action={head} theme={theme}>
      <List rows={[row]} next={view.main ? "queue" : null} lines="strong" theme={theme} />
    </Section>
  );
}

/** Moves the keyboard's focus to the row that stands where an entry stood that was closed or deleted. */
function useLeaving(entries: readonly EntryStatus[] | null) {
  const rows = useRef(new Map<string, View>());
  const [left, setLeft] = useState<{ number: number; at: number } | null>(null);
  useEffect(() => {
    if (left === null || entries === null || entries.some(({ number }) => number === left.number)) return;
    setLeft(null);
    const next = entries[Math.min(left.at, entries.length - 1)];
    (rows.current.get(String(next?.number)) ?? rows.current.get("add"))?.focus();
  }, [left, entries]);
  return {
    /** The view of the row `key`, which takes the focus. */
    held: (key: string) => (view: View | null) =>
      void (view === null ? rows.current.delete(key) : rows.current.set(key, view)),
    from: (number: number) => {
      const at = (entries ?? []).findIndex((entry) => entry.number === number);
      setLeft({ number, at: Math.max(at, 0) });
    },
  };
}

/** The presses that change the queue at once; the others open a dialog or a chat. */
type Direct = Extract<EntryPress, "goOn" | "tryAgain" | "merged" | "done">;
const stepOf = (press: Direct, number: number): QueueStep =>
  press === "goOn" || press === "tryAgain" ? { do: press, number } : { do: "close", number, how: press };

function Entries({
  read,
  entries,
  choices,
  presses,
  change,
  ask,
  leaving,
  openChat,
  theme,
}: {
  read: QueueRead;
  entries: readonly EntryStatus[];
  choices: Choices;
  presses: Presses;
  change(revision: number, step: QueueStep): Promise<QueueAnswer>;
  ask(asking: Asking): void;
  leaving: ReturnType<typeof useLeaving>;
  /** Null in an app that gives a tab no way to a chat. */
  openChat: ((agentId: string) => void) | null;
  theme: PluginTheme;
}) {
  /** Whether a row was opened or closed, by its entry and state: another state opens and closes by itself again. */
  const [opened, setOpened] = useState<ReadonlyMap<Place, boolean>>(new Map());
  const views = entries.map((entry) => {
    const view = entryView(entry, read, choices.names);
    return openChat === null ? withoutChat(view) : view;
  });
  const { revision } = read;
  const off = presses.work !== null || locked(read) || revision === null;
  const blocked = locked(read);
  const act = (entry: EntryStatus, view: EntryView, press: EntryPress) => {
    const { number } = entry;
    switch (press) {
      case "openChat":
        if (entry.state !== "waiting") openChat?.(entry.agentId);
        return;
      case "edit":
      case "move":
      case "skip":
      case "remove":
        ask({ does: press, entry });
        return;
      default: {
        if (revision === null) return;
        const closes = press === "merged" || press === "done";
        void presses
          .press(
            { place: placeOf(view), word: T.presses[press].busy },
            () => change(revision, stepOf(press, number)),
            (answer) => entrySaid(answer, press, view, read),
            press !== view.press,
          )
          .then((answer) => (closes && answer?.is === "done" ? leaving.from(number) : undefined));
      }
    }
  };
  const rows = entries.map((entry, i): ListRow => {
    const view = views[i]!;
    const place = placeOf(view);
    const note = presses.notes.get(place);
    const { work } = presses;
    const action = (press: EntryPress): RowAction => ({
      label: T.presses[press].label,
      disabled: press !== "openChat" && off,
      onPress: () => act(entry, view, press),
    });
    const open = opened.get(place) ?? view.opens;
    return {
      key: String(view.number),
      lead: view.lead,
      title: view.title,
      line: work?.place === place ? { state: { word: work.word, dot: "busy" } } : view.line,
      action: view.press === null ? null : action(view.press),
      notes: notesOf(presses, place),
      press: leaving.held(String(view.number)),
      opened: {
        open,
        // What was said names a button in what the row opens, so that stays in sight.
        held: note?.below === true,
        onToggle: () => setOpened((all) => new Map(all).set(place, !open)),
      },
      more: (
        <RowMore actions={view.presses.map(action)} notes={view.notes} theme={theme}>
          <Facts facts={view.facts} theme={theme} />
        </RowMore>
      ),
    };
  });
  const first = blocked ? firstSteps(read).doFirst : null;
  const full = entries.length >= QUEUE_LIMITS.entries ? T.full : null;
  const add = () => ask({ does: "add" });
  if (rows.length === 0)
    return (
      <Section title={T.entries} theme={theme}>
        <List
          next={first === null && !statusView(read).main ? "none" : null}
          rows={[
            {
              key: "none",
              title: T.empty.title,
              line: { text: first ?? T.empty.line },
              action: { label: T.presses.add.label, disabled: first !== null || revision === null, onPress: add },
            },
          ]}
          lines="strong"
          theme={theme}
        />
      </Section>
    );
  const next = nextOf(read, views);
  const says = first ?? full;
  const addRow = { key: "add", lead: { icon: "Plus" }, title: T.presses.add.label, press: leaving.held("add") };
  return (
    <Section title={headCount(T.entries, rows.length)} theme={theme}>
      <List
        rows={[
          ...rows,
          says === null && revision !== null ? { ...addRow, go: add } : { ...addRow, line: { text: says } },
        ]}
        next={next === null ? null : String(next)}
        room={[{ label: T.presses.openChat.label }]}
        lines="strong"
        theme={theme}
      />
    </Section>
  );
}

function Closed({ read, theme }: { read: QueueRead; theme: PluginTheme }) {
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState<number | null>(null);
  const views = closedViews(read);
  if (views.length === 0) return null;
  return (
    <Section title={headCount(T.closed, views.length)} fold={{ open, onToggle: () => setOpen(!open) }} theme={theme}>
      <List
        rows={views.map((view): ListRow => {
          const shown = task === view.number;
          return {
            key: String(view.number),
            lead: { icon: view.icon },
            title: view.title,
            line: { text: view.line },
            ...(view.kept
              ? {
                  opened: { open: shown, held: false, onToggle: () => setTask(shown ? null : view.number) },
                  more: (
                    <RowMore actions={[]} theme={theme}>
                      <KeptTask number={view.number} on={shown} theme={theme} />
                    </RowMore>
                  ),
                }
              : {}),
          };
        })}
        lines="strong"
        theme={theme}
      />
    </Section>
  );
}

/** The most lines of a kept task that are shown at once; the rest of it is scrolled to. */
const TASK_LINES = 12;

/** The whole task of a skipped entry, of which the queue may have the only copy; read once its row is opened. */
function KeptTask({ number, on, theme }: { number: number; on: boolean; theme: PluginTheme }): ReactNode {
  const getText = useRpc(queueTextRpc);
  const { data, isError } = useQuery({
    queryKey: queueTextKey(number),
    queryFn: () => inTime(() => getText({ number })),
    enabled: on,
    retry: false,
  });
  const text = data === undefined ? (isError ? T.closedAs.taskUnread : T.closedAs.reading) : data.text;
  const value = (
    <ScrollView style={{ maxHeight: grow(theme).px(TASK_LINES * SPACE.xl) }} nestedScrollEnabled>
      <Words theme={theme} size="small" line="small" selectable style={{ color: theme.colors.foreground }}>
        {text ?? T.closedAs.taskUnread}
      </Words>
    </ScrollView>
  );
  return <Facts facts={[{ label: T.opened.task, value }]} theme={theme} />;
}
