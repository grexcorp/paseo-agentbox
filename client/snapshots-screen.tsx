import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { snapshotsDoRpc, snapshotsRpc, type SnapshotsDo } from "../shared/box-snapshots";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import { boxSnapshotsKey, BOX_SNAPSHOTS_KEY } from "./keys";
import { List, RowMore, Section, type ListRow, type RowNote } from "./list";
import { useNav } from "./nav";
import { SettingsRow, SettingsSwitch } from "./paseo-rows";
import { readAgainHead, useReadAgain } from "./read-again";
import { known } from "./sb-route-reads";
import { SPACE } from "./shapes";
import {
  endedText,
  missedText,
  nothingText,
  restoreGroups,
  SNAPSHOT_REFUSAL_TEXTS,
  SNAPSHOTS_TEXTS as T,
  snapshotsPace,
  snapshotsView,
  type SnapshotRow,
  type SnapshotsShown,
} from "./snapshots-view";
import { AttentionCard, Button, Dialog, DialogButtons, DialogFacts, DialogText, Facts, Notice, Page } from "./visuals";

/*
 * The Snapshots screen: the snapshots of one box, with taking one, bringing one back and deleting (invariant B46). A
 * screen of Paseo's main window, opened from the box's row in the Boxes tab. What it shows and says comes from
 * `client/snapshots-view.ts`. The daemon does the work, one job of a box at a time, and goes on when the screen is gone.
 */

export function SnapshotsScreen(props: PluginScreenProps) {
  const { box = "" } = props.params;
  return (
    <ScrollView contentContainerStyle={{ padding: SPACE.l }}>
      <View style={{ width: "100%", maxWidth: 860, alignSelf: "center" }}>
        <Page compact={props.layout.compact}>
          <Snapshots key={`${props.host.id} ${box}`} box={box} theme={props.theme} />
        </Page>
      </View>
    </ScrollView>
  );
}

/** What Check Again reads again. */
const KEYS = [BOX_SNAPSHOTS_KEY];

type SnapshotsDialog = { kind: "restore" | "remove"; row: SnapshotRow };

function Snapshots({ box, theme }: { box: string; theme: PluginTheme }) {
  const nav = useNav();
  const queryClient = useQueryClient();
  const again = useReadAgain(KEYS);
  const [dialog, setDialog] = useState<SnapshotsDialog | null>(null);
  /** When what the last job came to was dismissed, or was there already when the screen opened. */
  const [seen, setSeen] = useState<number | null | undefined>(undefined);
  /** When the one that is none was due, once its note was dismissed. */
  const [seenMissed, setSeenMissed] = useState<number | null>(null);
  /** Why the last press began nothing. */
  const [unbegun, setUnbegun] = useState<string | null>(null);

  const get = useRpc(snapshotsRpc);
  const begin = useRpc(snapshotsDoRpc);
  const query = useQuery({
    queryKey: boxSnapshotsKey(box),
    queryFn: () => get({ box }),
    refetchInterval: (q) => snapshotsPace(q.state.data),
  });
  /** Begins a job; why it did not begin, or null once it did and the list knows of it. */
  const ask = async (job: SnapshotsDo): Promise<string | null> => {
    const answer = await begin(job).catch(() => null);
    await queryClient.invalidateQueries({ queryKey: boxSnapshotsKey(box) });
    if (answer === null) return T.noAnswer;
    return answer.ok ? null : SNAPSHOT_REFUSAL_TEXTS[answer.why];
  };
  const press = async (job: SnapshotsDo): Promise<true> => {
    setUnbegun(null);
    setUnbegun(await ask(job));
    return true;
  };

  const shown: SnapshotsShown | null = query.data?.ok === true ? query.data : null;
  const last = shown?.last ?? null;
  // What ended before the screen was there is said only when it asks for a look: it may be a day old.
  useEffect(() => {
    if (shown !== null && seen === undefined) setSeen(last?.outcome.ok === true ? last.at : null);
  }, [shown === null]);

  const view = snapshotsView(known(query));
  const busy = view.state === "read" && view.top.doing !== null;
  const ended = last === null || last.at === seen || last.does === "compare" ? null : endedText(last, Date.now());
  const missed = shown === null || shown.missed?.at === seenMissed ? null : missedText(shown, Date.now());
  const notes: RowNote[] = [
    ...(unbegun === null
      ? []
      : [{ key: "unbegun", tone: "danger" as const, text: unbegun, onDismiss: () => setUnbegun(null) }]),
    ...(ended === null || busy ? [] : [{ key: "ended", ...ended, onDismiss: () => setSeen(last!.at) }]),
    ...(missed === null || busy
      ? []
      : [{ key: "missed", ...missed, onDismiss: () => setSeenMissed(shown!.missed!.at) }]),
  ];
  const rows: ListRow[] =
    view.state !== "read"
      ? []
      : [
          {
            key: "top",
            lead: { icon: "Camera" },
            title: view.top.title,
            line: {
              state: view.top.doing === null ? null : { word: view.top.doing, dot: "busy" },
              text: view.top.text,
            },
            action: { label: T.take, disabled: busy, onPress: () => void press({ does: "take", box }) },
            notes,
            more: (
              <RowMore
                notes={[T.holds, T.keeps]}
                actions={[{ label: CONNECTION_TEXTS.openIn("boxes"), onPress: () => nav.openTab("boxes") }]}
                theme={theme}
              />
            ),
          },
          ...view.rows.map((row): ListRow => ({
            key: row.id,
            lead: { icon: "History" },
            title: row.title,
            line: { text: row.text },
            more: (
              <RowMore
                actions={[
                  { label: T.restore, disabled: busy, onPress: () => setDialog({ kind: "restore", row }) },
                  { label: T.remove, disabled: busy, onPress: () => setDialog({ kind: "remove", row }) },
                ]}
                theme={theme}
              >
                <Facts facts={row.facts} theme={theme} />
              </RowMore>
            ),
          })),
        ];
  const close = () => setDialog(null);
  return (
    <View style={{ marginBottom: SPACE.xl }}>
      <Section
        title={T.open}
        action={readAgainHead(again)}
        reading={view.state === "reading" ? { rows: 3, lines: "strong" } : null}
        theme={theme}
      >
        {view.state === "refused" ? (
          <AttentionCard theme={theme} lines="strong">
            {query.data === undefined ? (
              <Notice text={view.why} theme={theme} />
            ) : (
              <SettingsRow label={view.why}>
                <Button
                  label={CONNECTION_TEXTS.openIn("boxes")}
                  icon="ChevronRight"
                  onPress={() => nav.openTab("boxes")}
                  theme={theme}
                />
              </SettingsRow>
            )}
          </AttentionCard>
        ) : rows.length > 0 ? (
          <List rows={rows} lines="strong" theme={theme} />
        ) : null}
      </Section>
      {dialog?.kind === "restore" && shown !== null ? (
        <RestoreModal
          row={dialog.row}
          shown={shown}
          look={() => ask({ does: "compare", box, id: dialog.row.id })}
          restore={(groups) => press({ does: "restore", box, id: dialog.row.id, groups })}
          close={close}
          theme={theme}
        />
      ) : null}
      {dialog?.kind === "remove" ? (
        <RemoveModal
          row={dialog.row}
          remove={() => press({ does: "remove", box, ids: [dialog.row.id] })}
          close={close}
          theme={theme}
        />
      ) : null}
    </View>
  );
}

/** Looks what bringing the snapshot back would change, says it, and asks which of it is wanted. */
function RestoreModal({
  row,
  shown: { doing, compared, last },
  look,
  restore,
  close,
  theme,
}: {
  row: SnapshotRow;
  shown: SnapshotsShown;
  look(): Promise<string | null>;
  restore(groups: string[]): Promise<true>;
  close(): void;
  theme: PluginTheme;
}) {
  const texts = T.restoreDialog;
  /** Whether what the daemon says now is an answer to this dialog: it was asked, and the list is of after that. */
  const [asked, setAsked] = useState(false);
  const [unasked, setUnasked] = useState<string | null>(null);
  /** What the user switched, over what is chosen to begin with. */
  const [switched, setSwitched] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { busy, send } = useDialogWrite(close);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const changes = asked && doing === null && compared?.id === row.id ? compared.groups : null;
  const failed =
    asked && doing === null && changes === null && last?.does === "compare" && !last.outcome.ok
      ? SNAPSHOT_REFUSAL_TEXTS[last.outcome.why]
      : null;
  // Asked once nothing else is being done, and again when something else, such as one taken by itself, came between.
  const toAsk = doing === null && changes === null && failed === null && unasked === null;
  useEffect(() => {
    if (!toAsk) return;
    void look().then((why) => {
      if (!mounted.current) return;
      setAsked(true);
      setUnasked(why === SNAPSHOT_REFUSAL_TEXTS.busy ? null : why);
    });
  }, [toAsk]);

  const wrong = unasked ?? failed;
  const groups = changes === null ? null : restoreGroups(changes);
  const isOn = ({ name, chosen }: { name: string; chosen: boolean }) => switched.get(name) ?? chosen;
  const wanted = (groups ?? []).filter(isOn).map(({ name }) => name);
  return (
    <Dialog title={texts.title} close={close}>
      <DialogText text={texts.text(row.title)} theme={theme} />
      {wrong !== null ? (
        <DialogText text={wrong} tone="wrong" theme={theme} />
      ) : groups === null ? (
        <DialogText text={texts.looking} tone="quiet" theme={theme} />
      ) : groups.length === 0 ? (
        <DialogText text={nothingText(changes ?? [])} tone="quiet" theme={theme} />
      ) : (
        <AttentionCard lines="strong" theme={theme}>
          {groups.map((group) => (
            <SettingsSwitch
              key={group.name}
              label={group.title}
              hint={group.text}
              value={isOn(group)}
              onValueChange={(on) => setSwitched(new Map(switched).set(group.name, on))}
            />
          ))}
        </AttentionCard>
      )}
      <DialogFacts facts={texts.facts} theme={theme} />
      <DialogButtons
        confirm={texts.confirm}
        disabled={wanted.length === 0}
        work={{ word: texts.working, now: busy }}
        onConfirm={() => send(() => restore(wanted))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Asks before a snapshot goes for good. */
function RemoveModal({
  row,
  remove,
  close,
  theme,
}: {
  row: SnapshotRow;
  remove(): Promise<true>;
  close(): void;
  theme: PluginTheme;
}) {
  const texts = T.removeDialog;
  const { busy, send } = useDialogWrite(close);
  return (
    <Dialog title={texts.title} close={close}>
      <DialogText text={texts.text(row.title)} theme={theme} />
      <DialogButtons
        kind="delete"
        confirm={texts.confirm}
        work={{ word: texts.working, now: busy }}
        onConfirm={() => send(remove)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
