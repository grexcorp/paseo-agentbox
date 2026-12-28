import { Fragment, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ExternalLink, SettingsCard, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import type { BoxAction, BoxActionAnswer, Forceable, HomeChoice } from "../shared/box-actions";
import {
  boxGroupsDefinition,
  EMPTY_GROUPS,
  GROUP_NAME_FIELD_MAX,
  type BoxGroups,
  type GroupsChange,
} from "../shared/box-groups";
import type { BoxSettings } from "../shared/box-settings";
import type { BoxUpdateAnswer, BoxUpdateInput } from "../shared/box-updates";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { claudeSettingsDefinition, type ClaudeSettings } from "../shared/claude-settings";
import { messageOf } from "../shared/one-line";
import {
  boxActionRpc,
  boxImageBuildRpc,
  boxModeSetupRpc,
  boxUpdateRpc,
  statusRpc,
  type HomeWithoutRecord,
} from "../shared/rpc";
import {
  clearGroupsDialog,
  draftsOver,
  editGroupsDialog,
  groupDrafts,
  moveCheck,
  moveDialog,
  saveCheck,
  writeGroups,
  type MoveChoice,
} from "./box-groups-dialogs";
import { boxSent, useBoxList } from "./box-list";
import { withKeepRunning } from "./box-idle-view";
import { MemoryModal } from "./box-memory";
import { useServers } from "./box-ports-read";
import { otherDevicesDialog } from "./box-ports-view";
import { BoxSettingsSection, useBoxSettings } from "./box-settings";
import { BOX_TEXTS, type CallRefusalReason } from "./boxes-texts";
import {
  ALL_BOXES,
  boxesView,
  claudeProjectView,
  createDialog,
  deleteDialog,
  dialogShown,
  NO_TAB_STATE,
  openPreview,
  refusalOf,
  sentNow,
  forceDialog,
  setUpDialog,
  updateDialog,
  weeklyHint,
  withoutTaken,
  vaultView,
  type BoxRow,
  type BoxSection,
  type CallRefusal,
  type GroupsState,
  type PreviewLink,
  type RowAct,
  type RowButton,
  type RowNotice,
  type RunRow,
  type SaidRow,
  type TabRequest,
  type TabState,
} from "./boxes-view";
import { useClaudeStatus } from "./claude-status";
import { collapsedIn, setCollapsed } from "./collapsed";
import { mutedTextColor } from "./colors";
import { useCopy } from "./copy";
import { useDialogWrite } from "./dialog-write";
import { BOXES_KEY, CLAUDE_STATUS_KEY, SETUP_KEY, STATUS_KEY, statusKey } from "./keys";
import { loaded } from "./known";
import { List, RowMore, Section, type HeadAction, type ListRow, type RowAction } from "./list";
import { RESOURCES_ICON, useNav } from "./nav";
import { readAgainHead, useReadAgain } from "./read-again";
import { RESOURCES_TEXTS } from "./resources-texts";
import { useDeviceSetting, useSettingsUpdater } from "./settings-store";
import { resetDocument, resetOffered, type ResetOffer } from "./settings-update";
import { useSetup } from "./setup-read";
import { SetupSection } from "./setup-section";
import {
  boxModeDialog,
  imageBuildDialog,
  setupLeads,
  setupView,
  type SetupRequest,
  type SetupSent,
} from "./setup-view";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import {
  AccountPiece,
  Button,
  Choice,
  Dialog,
  DialogButtons,
  DialogFacts,
  DialogText,
  Facts,
  Meter,
  Notice,
  StatusPill,
  type Fact,
} from "./visuals";
import { Field, grow, Words } from "./words";

/**
 * The Boxes tab: each project of this host with its box (found by the project's folder name), a row each with what it
 * is doing and at most one button, for what comes next; the boxes no project uses; and the setup checklist, above them
 * while something does not work without it. What it shows and every request it sends come from the view models
 * (`client/boxes-view.ts`, `client/setup-view.ts`); every value from the box list is shown as plain text, and a preview
 * opens only through `openPreview`. Own groups only sort the rows into sections; they are saved in their own settings
 * document, and which sections are folded away in this device's settings.
 */
export function BoxesScreen(props: PluginSurfaceProps) {
  return <Boxes key={props.host.id} {...props} />;
}

type Dialog =
  | Extract<
      RowAct,
      {
        kind:
          | "create"
          | "setUp"
          | "force"
          | "delete"
          | "update"
          | "updateAll"
          | "move"
          | "memory"
          | "otherDevices"
          | "image"
          | "clearGroups";
      }
    >
  | { kind: "groups" }
  /** Box mode's setup, asked before it starts (what happens, the restart, the way back). */
  | { kind: "boxMode"; unit: string | null }
  | null;

/** What the tab shows, read again together (the head's Check Again, and the setup's Try Again). */
const BOXES_TAB_KEYS = [BOXES_KEY, SETUP_KEY, STATUS_KEY, CLAUDE_STATUS_KEY];

/**
 * Every button a row of the list may have, so each section's buttons are equally wide and none moves when its word changes.
 * Not the rare and longest ones that force a box (B47): a list makes room for its rows' own words anyway, and always
 * counted they would leave every row's quiet line less of a phone's width.
 */
const ROW_BUTTONS = [
  { label: BOX_TEXTS.start },
  { label: BOX_TEXTS.restart },
  { label: BOX_TEXTS.update },
  { label: BOX_TEXTS.create },
  { label: BOX_TEXTS.createAsk },
  { label: BOX_TEXTS.preview, outside: true },
];

/** The mark of *Update All*, at the list's head and in its row. */
const UPDATE_ICON = "CircleArrowUp";

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V | null): Map<K, V> {
  const next = new Map(map);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}

function Boxes({ theme, host }: PluginSurfaceProps) {
  const queryClient = useQueryClient();
  const act = useRpc(boxActionRpc);
  const askUpdates = useRpc(boxUpdateRpc);
  const buildImage = useRpc(boxImageBuildRpc);
  const setUpBoxMode = useRpc(boxModeSetupRpc);
  /** The setup's own requests: whether a call is under way, so its row says so until an answer does, and its refusal. */
  const [asked, setAsked] = useState<SetupSent>({ build: false, boxMode: false });
  /** Whether the groups are being read again, so their row says so until then. */
  const [groupsAgain, setGroupsAgain] = useState(false);
  // The actions sent are the box list's (`useBoxList`), so the Connections tab shows a box as busy alike.
  const [kept, setTab] = useState<Omit<TabState, "pending">>(NO_TAB_STATE);
  const [dialog, setDialog] = useState<Dialog>(null);
  const calls = useRef(0);
  const { query, answer, last, pending } = useBoxList(host.id);
  const tab: TabState = { ...kept, pending };
  // What a call without an answer did all the same is in a later read, maybe only once the connection is back.
  useEffect(
    () =>
      setTab((t) => {
        const refusals = withoutTaken(t.refusals, last);
        return refusals === t.refusals ? t : { ...t, refusals };
      }),
    [query.data, kept.refusals],
  );
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const groupSettings = useSettings(boxGroupsDefinition);
  const updateGroups = useSettingsUpdater<BoxGroups>(groupSettings);
  const folded = useDeviceSetting("collapsedGroups");
  const toast = useToast();
  const nav = useNav();
  const claudeStatus = useClaudeStatus();
  const { projects, refs } = useTabProjects(host.id);
  const checks = useSetup();
  const again = useReadAgain(BOXES_TAB_KEYS);

  // A ready document without values holds no groups yet.
  const savedGroups = loaded<BoxGroups>(
    groupSettings.status === "ready"
      ? { status: "ready", values: groupSettings.values ?? EMPTY_GROUPS }
      : groupSettings,
  );
  const saved = savedGroups.state === "read" ? savedGroups.value : null;
  // Only invalid groups may be cleared, and only what was offered: the row that says so and the Clear dialog come from
  // the offer alone; a failed read is read again (D5).
  const clearOffer = resetOffered(groupSettings);
  const groups: GroupsState = {
    saved: savedGroups,
    again: groupsAgain,
    clear: clearOffer,
    collapsed: collapsedIn(folded.value, host.id),
  };
  const boxSettings = useBoxSettings();
  const boxesSet = boxSettings.saved.state === "read" ? boxSettings.saved.value : null;
  const hostMemory = answer.state === "read" ? answer.value.memory.host : null;
  const view = boxesView(projects, answer, tab, groups, boxesSet);
  const setup = setupView(checks.answer, answer, asked);
  const settings = claudeSettings.status === "ready" && claudeSettings.values ? claudeSettings.values : null;
  const usage = claudeStatus.data ?? null;
  const shared: Shared = { theme, settings, usage, now: usage?.now ?? Date.now() };

  /** The one place an action is sent: a request the view model made, nothing else. */
  async function send(request: TabRequest) {
    const name = request.name;
    const action: BoxAction = request.action;
    const sent = sentNow(request, last);
    boxSent(host.id, name, action);
    setTab((t) => ({
      ...t,
      refusals: withEntry<string, CallRefusal>(t.refusals, name, null),
      unopened: withEntry(t.unopened, name, null),
    }));
    let result: BoxActionAnswer | Error;
    try {
      result = await act(request);
    } catch (error) {
      result = error instanceof Error ? error : new Error(String(error));
    }
    const refusal = refusalOf(result, ++calls.current, sent);
    // The job is in the next read; until it is, the row says the action is under way. Also after an error: the daemon
    // may have taken it all the same.
    if (refusal === null || refusal.reason === "error")
      await queryClient.refetchQueries({ queryKey: BOXES_KEY }).catch(() => undefined);
    boxSent(host.id, name, null);
    setTab((t) => ({ ...t, refusals: withEntry(t.refusals, name, refusal) }));
  }
  /** The one place the updates are asked for something (B40): of one box, or of all (`ALL_BOXES`). */
  async function ask(input: BoxUpdateInput) {
    const of = "name" in input ? input.name : ALL_BOXES;
    const sent = sentNow(input, last);
    setTab((t) => ({
      ...t,
      asked: withEntry(t.asked, of, input.ask),
      refusals: withEntry<string, CallRefusal>(t.refusals, of, null),
    }));
    let result: BoxUpdateAnswer | Error;
    try {
      result = await askUpdates(input);
    } catch (error) {
      result = error instanceof Error ? error : new Error(String(error));
    }
    const refusal = refusalOf(result, ++calls.current, sent);
    // What was asked for is in the next read; until it is, the row says that it was asked. Also after a refusal or an
    // error: the plugin may have taken it all the same, and the list then says so.
    await queryClient.refetchQueries({ queryKey: BOXES_KEY }).catch(() => undefined);
    setTab((t) => ({
      ...t,
      asked: withEntry<string, BoxUpdateInput["ask"]>(t.asked, of, null),
      refusals: withEntry<string, CallRefusal>(t.refusals, of, refusal),
    }));
  }
  /** Opens a box's preview; one that did not open says so under its row until the next press there. */
  async function showPreview(name: string, link: PreviewLink) {
    const note = (failed: number | null) => setTab((t) => ({ ...t, unopened: withEntry(t.unopened, name, failed) }));
    note(null);
    try {
      await openPreview(link, openExternalUrl);
    } catch {
      note(++calls.current);
    }
  }
  /** Notes one of the setup's requests as sent (`true`) or answered; a refusal stands under its row until dismissed. */
  const noteAsked = (of: SetupRequest, sent: boolean, refusal?: string) =>
    setAsked((a) => ({ ...a, [of]: sent, refused: { ...a.refused, [of]: refusal } }));
  /** The one place the image build is sent: only from the build dialog's confirm. */
  async function sendBuild() {
    noteAsked("build", true);
    let refusal: CallRefusal<CallRefusalReason> | null;
    try {
      refusal = refusalOf(await buildImage({}), ++calls.current);
    } catch (error) {
      refusal = refusalOf(error instanceof Error ? error : new Error(String(error)), ++calls.current);
    }
    if (refusal === null) {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: BOXES_KEY }),
        queryClient.refetchQueries({ queryKey: SETUP_KEY }),
      ]).catch(() => undefined);
    }
    noteAsked("build", false, refusal === null ? undefined : BOX_TEXTS.image.refusals[refusal.reason]);
  }
  /** The one place box mode's setup is sent: only from the box mode dialog's confirm. */
  async function sendBoxMode() {
    const refusals = BOX_TEXTS.setup.boxMode.refusals;
    noteAsked("boxMode", true);
    let refusal: string | undefined;
    try {
      const result = await setUpBoxMode({});
      refusal = result.ok ? undefined : refusals[result.reason];
    } catch {
      refusal = refusals.error;
    }
    // Also after a refusal or an error: the setup may have started all the same, and the checks then say so.
    await queryClient.refetchQueries({ queryKey: SETUP_KEY }).catch(() => undefined);
    noteAsked("boxMode", false, refusal);
  }
  /** The next read says what the running boxes made of a new memory limit (B44). */
  const readMemory = () => void queryClient.refetchQueries({ queryKey: BOXES_KEY }).catch(() => undefined);
  /** Saves what was chosen for one box; says so when it could not. Answers true once it is written. */
  const changeSettings = async (change: (saved: BoxSettings) => BoxSettings): Promise<boolean> => {
    const ok = await boxSettings.update(change);
    if (!ok) toast.error(BOX_TEXTS.settings.notSaved);
    return ok;
  };
  const changeMemory = async (change: (saved: BoxSettings) => BoxSettings): Promise<boolean> => {
    const ok = await changeSettings(change);
    if (ok) readMemory();
    return ok;
  };
  const dismiss = (key: string) => setTab((t) => ({ ...t, dismissed: new Set([...t.dismissed, key]) }));
  const readGroups = async () => {
    setGroupsAgain(true);
    await groupSettings.reload().catch(() => undefined);
    setGroupsAgain(false);
  };
  /**
   * Writes a change of the groups a dialog showed (`shown`) to the groups as saved by then; says so when it could not, or
   * changed nothing. Answers true once it is written, so a dialog keeps its input until then.
   */
  const changeGroups = async (shown: BoxGroups, change: GroupsChange): Promise<boolean> => {
    const message = await writeGroups(shown, change, updateGroups);
    if (message !== null) toast.error(message);
    return message === null;
  };
  /** Clears the groups offered (`resetDocument`); says so when it could not. Answers true once they are cleared. */
  const clearGroups = async (offer: ResetOffer): Promise<boolean> => {
    const ok = await resetDocument(offer);
    if (!ok) toast.error(BOX_TEXTS.groupsNotSaved);
    return ok;
  };
  // The Clear dialog is dropped once its offer is gone (`dialogShown`): cleared, read again, or written by another app;
  // also after it unmounted during its own reset, so it never reopens unasked. Each render makes a new offer, so this
  // runs when one comes or goes.
  const offerGone = clearOffer === null;
  useEffect(() => {
    setDialog((d) => dialogShown(d, clearOffer));
  }, [offerGone]);

  /** What a press on a button of a row does. */
  const press = (does: RowAct) => {
    if (does.kind === "send") return void send(does.request);
    if (does.kind === "ask") return void ask(does.input);
    if (does.kind === "readGroups") return void readGroups();
    if (does.kind === "preview") return void showPreview(does.name, does.link);
    if (does.kind === "files") return nav.openFiles(does.name);
    if (does.kind === "snapshots") return nav.openSnapshots(does.name);
    if (does.kind === "keepRunning") return void changeSettings(withKeepRunning(does.name, does.keep));
    return setDialog(does);
  };
  const actionOf = ({ label, act: does }: RowButton): RowAction => ({
    label,
    outside: does?.kind === "preview",
    disabled: does === null,
    onPress: () => (does === null ? undefined : press(does)),
  });
  const notesOf = (notices: readonly RowNotice[]) =>
    notices.map((notice) => ({ ...notice, onDismiss: () => dismiss(notice.key) }));
  const saidRow = ({ key, tone, title, line, button }: SaidRow): ListRow => ({
    key,
    ...(tone === null ? {} : { lead: { tone } }),
    title,
    line,
    action: button === null ? null : actionOf(button),
  });
  const runRow = ({ tone, title, line, button, notices, facts }: RunRow): ListRow => ({
    key: "run",
    lead: tone === null ? { icon: UPDATE_ICON } : { tone },
    title,
    line,
    action: button === null ? null : actionOf(button),
    notes: notesOf(notices),
    ...(facts.length === 0
      ? {}
      : {
          more: (
            <RowMore actions={[]} theme={theme}>
              <Facts facts={facts} theme={theme} />
            </RowMore>
          ),
        }),
  });
  const boxRow = (row: BoxRow): ListRow => ({
    key: row.key,
    // A box no project uses has no project's mark.
    lead: row.projectId === null ? { icon: "Box" } : { project: row.projectId, refs },
    title: row.title,
    line: row.line,
    action: row.button === null ? null : actionOf(row.button),
    notes: notesOf(row.notices),
    ...(row.projectId === null && row.facts.length + row.buttons.length === 0
      ? {}
      : { more: <Opened row={row} actions={row.buttons.map(actionOf)} {...shared} /> }),
  });
  const head = readAgainHead(again);
  const { updateAll } = view;
  const updateHead: HeadAction | null =
    updateAll === null
      ? null
      : {
          label: updateAll.label,
          icon: UPDATE_ICON,
          onPress: () => (updateAll.act === null ? undefined : press(updateAll.act)),
        };
  const foldOf = (section: BoxSection) => {
    const { id } = section;
    if (id === null) return null;
    const onToggle = () => folded.change((list) => setCollapsed(list, host.id, id, !section.collapsed));
    return { open: !section.collapsed, onToggle };
  };
  const setupPart = (
    <SetupSection
      key="setup"
      view={setup}
      again={again}
      theme={theme}
      onBuild={() => setDialog({ kind: "image" })}
      onSetUpBoxMode={() => setDialog({ kind: "boxMode", unit: setup.boxModeUnit })}
      onDismiss={(of) => noteAsked(of, asked[of])}
    />
  );
  const boxesPart = (
    <Fragment key="boxes">
      {view.run === null ? null : (
        <Section title={BOX_TEXTS.updateAll.section} theme={theme}>
          <List rows={[runRow(view.run)]} room={ROW_BUTTONS} lines="strong" theme={theme} />
        </Section>
      )}
      {view.sections.map((section, index) => (
        <Section
          key={section.id ?? section.title}
          title={section.title}
          action={index === 0 ? head : null}
          before={index === 0 ? updateHead : null}
          fold={foldOf(section)}
          theme={theme}
        >
          <List
            rows={[...section.said.map(saidRow), ...section.rows.map(boxRow)]}
            room={ROW_BUTTONS}
            lines="strong"
            theme={theme}
          />
        </Section>
      ))}
    </Fragment>
  );
  const close = () => setDialog(null);
  return (
    <>
      {setupLeads(checks.last, last) ? [setupPart, boxesPart] : [boxesPart, setupPart]}
      <View style={{ marginBottom: SPACE.xl }}>
        <List
          rows={[
            {
              key: "resources",
              lead: { icon: RESOURCES_ICON },
              title: RESOURCES_TEXTS.title,
              line: { text: RESOURCES_TEXTS.row },
              go: nav.openResources,
            },
          ]}
          lines="strong"
          theme={theme}
        />
      </View>
      <BoxSettingsSection
        {...boxSettings}
        updatesHint={(updates) => weeklyHint(updates, answer)}
        hostMemory={hostMemory}
        memorySaved={readMemory}
        theme={theme}
      />
      {dialog?.kind === "create" ? (
        <CreateModal
          key={dialog.home.name}
          project={dialog.project}
          home={dialog.home}
          theme={theme}
          close={close}
          send={(r) => void send(r)}
        />
      ) : null}
      {dialog?.kind === "setUp" ? (
        <SetUpModal name={dialog.name} theme={theme} close={close} send={(r) => void send(r)} />
      ) : null}
      {dialog?.kind === "force" ? (
        <ForceModal action={dialog.action} name={dialog.name} theme={theme} close={close} send={(r) => void send(r)} />
      ) : null}
      {dialog?.kind === "update" || dialog?.kind === "updateAll" ? (
        <UpdateModal
          name={dialog.kind === "update" ? dialog.name : null}
          theme={theme}
          close={close}
          ask={(input) => void ask(input)}
        />
      ) : null}
      {dialog?.kind === "delete" ? (
        <DeleteModal key={dialog.name} name={dialog.name} theme={theme} close={close} send={(r) => void send(r)} />
      ) : null}
      {dialog?.kind === "move" && saved !== null ? (
        <MoveModal
          key={dialog.group}
          saved={saved}
          group={dialog.group}
          title={dialog.title}
          theme={theme}
          close={close}
          apply={changeGroups}
          onEdit={() => setDialog({ kind: "groups" })}
        />
      ) : null}
      {dialog?.kind === "memory" && boxesSet !== null ? (
        <MemoryModal
          key={dialog.name}
          name={dialog.name}
          title={dialog.title}
          settings={boxesSet}
          host={hostMemory}
          apply={changeMemory}
          close={close}
          theme={theme}
        />
      ) : null}
      {dialog?.kind === "otherDevices" ? (
        <OtherDevicesModal title={dialog.title} ports={dialog.ports} theme={theme} close={close} />
      ) : null}
      {dialog?.kind === "groups" && saved !== null ? (
        <GroupsModal saved={saved} theme={theme} close={close} apply={changeGroups} />
      ) : null}
      {dialog?.kind === "clearGroups" && clearOffer !== null ? (
        <ClearGroupsModal offer={clearOffer} theme={theme} close={close} clear={clearGroups} />
      ) : null}
      {dialog?.kind === "image" ? (
        <ImageModal
          theme={theme}
          own={answer.state === "read" && answer.value.image?.own === true}
          close={close}
          build={() => void sendBuild()}
        />
      ) : null}
      {dialog?.kind === "boxMode" ? (
        <BoxModeModal unit={dialog.unit} theme={theme} close={close} setUp={() => void sendBoxMode()} />
      ) : null}
    </>
  );
}

interface Shared {
  theme: PluginTheme;
  settings: ClaudeSettings | null;
  usage: ClaudeStatus | null;
  now: number;
}

/**
 * An opened row: its facts, with what listens at a running box's previews, for a project with its services and its
 * Claude account, then what can be done with the box.
 */
function Opened({ row: closed, actions, ...shared }: Shared & { row: BoxRow; actions: readonly RowAction[] }) {
  const row = useServers(closed);
  return (
    <RowMore actions={actions} theme={shared.theme}>
      {row.projectId !== null ? (
        <ProjectFacts projectId={row.projectId} facts={row.facts} {...shared} />
      ) : row.facts.length > 0 ? (
        <Facts facts={row.facts} theme={shared.theme} />
      ) : null}
    </RowMore>
  );
}

/** A project's facts with its Agent Vault services and Claude account, read only while its row is open. */
function ProjectFacts({
  projectId,
  facts,
  theme,
  settings,
  usage,
  now,
}: Shared & { projectId: string; facts: BoxRow["facts"] }) {
  const getStatus = useRpc(statusRpc);
  const status = useQuery({
    queryKey: statusKey(projectId),
    queryFn: () => getStatus({ projectId }),
    refetchInterval: 60_000,
  });
  const vault = vaultView(status.data, status.isError ? messageOf(status.error) : null);
  const claude = claudeProjectView(settings, usage, projectId, now);
  const all: Fact[] = [...facts, { label: BOX_TEXTS.facts.services, value: vault.line }];
  if (claude?.kind === "none") all.push({ label: BOX_TEXTS.facts.claude, value: claude.text });
  if (claude?.kind === "account") {
    all.push({
      label: BOX_TEXTS.facts.claude,
      value: <AccountPiece mark={claude.mark} name={claude.title} how={claude.how} theme={theme} />,
      ...(claude.pill === null
        ? {}
        : { pill: <StatusPill tone={claude.pill.tone} label={claude.pill.word} theme={theme} /> }),
    });
  }
  return (
    <>
      <Facts facts={all} theme={theme} />
      {vault.dropped !== null ? <Notice text={vault.dropped} theme={theme} /> : null}
      {claude?.kind === "account"
        ? claude.meters.map((m) => (
            <Meter key={m.label} label={m.label} percent={m.percent} line={m.line} tone={m.tone} theme={theme} />
          ))
        : null}
      {claude?.kind === "account" && claude.notice !== null ? (
        <Notice text={claude.notice.text} tone={claude.notice.tone} theme={theme} />
      ) : null}
    </>
  );
}

interface ModalProps {
  theme: PluginTheme;
  close(): void;
  send(request: TabRequest): void;
}

/** Create Box where a home without a record is there: whose it is, chosen here, then Cancel or the verb. */
function CreateModal({ project, home, theme, close, send }: ModalProps & { project: string; home: HomeWithoutRecord }) {
  const [choice, setChoice] = useState<HomeChoice | null>(null);
  const dialog = createDialog(project, home, choice);
  const confirm = () => {
    if (dialog.request === null) return;
    close();
    send(dialog.request);
  };
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <View accessibilityRole="radiogroup" style={{ gap: SPACE.xs }}>
        {dialog.choices.map(({ id, label }) => (
          <Choice key={id} label={label} chosen={choice === id} onChoose={() => setChoice(id)} theme={theme} />
        ))}
      </View>
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        disabled={dialog.request === null}
        onConfirm={confirm}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Set Up Again: what happens, then Cancel or the verb; sends the request of the dialog shown. */
function SetUpModal({ name, theme, close, send }: ModalProps & { name: string }) {
  const dialog = setUpDialog(name);
  if (dialog === null) return null;
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        onConfirm={() => (close(), send(dialog.request))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Force Stop or Force Restart: what ends with the box and what stays, then Cancel or the verb (B47). */
function ForceModal({ action, name, theme, close, send }: ModalProps & { action: Forceable; name: string }) {
  const dialog = forceDialog(action, name);
  if (dialog === null) return null;
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        onConfirm={() => (close(), send(dialog.request))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** *Update* of a box (`name`) or *Update All* (null): what happens, then Cancel or the verb; asks for what it said. */
function UpdateModal({
  name,
  theme,
  close,
  ask,
}: {
  name: string | null;
  theme: PluginTheme;
  close(): void;
  ask(input: BoxUpdateInput): void;
}) {
  const dialog = updateDialog(name);
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        onConfirm={() => (close(), ask(dialog.input))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** The command that opens a box's preview to the other devices in the tailnet (B49): only copied, never run. */
function OtherDevicesModal({
  title,
  ports,
  theme,
  close,
}: {
  title: string;
  ports: readonly number[];
  theme: PluginTheme;
  close(): void;
}) {
  const copy = useCopy();
  const dialog = otherDevicesDialog(title, ports);
  const { copied, notCopied } = BOX_TEXTS.servers.otherDevices;
  const facts = dialog.facts.map(({ label, value, command }) => ({
    label,
    value: command ? (
      <Words theme={theme} size="code" line="code" selectable style={{ flexShrink: 1, color: theme.colors.foreground }}>
        {value}
      </Words>
    ) : (
      value
    ),
  }));
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={facts} stacked={ports.length > 1} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        onConfirm={() => (close(), copy(dialog.command, copied, notCopied))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** The image build: what it does and about how long it takes, then Cancel or Build Image; only its confirm builds. */
function ImageModal({ theme, own, close, build }: { theme: PluginTheme; own: boolean; close(): void; build(): void }) {
  const dialog = imageBuildDialog(own);
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons confirm={dialog.confirm} onConfirm={() => (close(), build())} close={close} theme={theme} />
    </Dialog>
  );
}

/**
 * Box mode's setup, asked first: what box mode is, that Paseo restarts, the service it stops (`unit`, as the line named
 * it when the button was pressed), and how to go back (a link to the docs).
 */
function BoxModeModal({
  unit,
  theme,
  close,
  setUp,
}: {
  unit: string | null;
  theme: PluginTheme;
  close(): void;
  setUp(): void;
}) {
  const dialog = boxModeDialog(unit);
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={dialog.facts} theme={theme} />
      <ExternalLink href={dialog.back.href}>{dialog.back.label}</ExternalLink>
      <DialogButtons confirm={dialog.confirm} onConfirm={() => (close(), setUp())} close={close} theme={theme} />
    </Dialog>
  );
}

/**
 * Delete, with *Also delete the box's chats and settings* as the only way to data; what goes is said for the option as
 * it stands (BX5). With the option on, the button stays disabled
 * until the box name is typed exactly (B25); switching the option clears what was typed, and closing unmounts the
 * dialog, so an old entry never unlocks a later delete.
 */
function DeleteModal({ name, theme, close, send }: ModalProps & { name: string }) {
  const [withData, setWithData] = useState(false);
  const [typed, setTyped] = useState("");
  const dialog = deleteDialog(name, withData, typed);
  if (dialog === null) return null;
  const confirm = () => {
    if (dialog.request === null) return;
    close();
    send(dialog.request);
  };
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <SettingsCard>
        <SettingsSwitch
          label={dialog.option}
          hint={dialog.optionHint}
          value={withData}
          onValueChange={(on) => {
            setWithData(on);
            setTyped("");
          }}
        />
      </SettingsCard>
      {dialog.typeName !== null ? (
        <View style={{ gap: SPACE.xs }}>
          <DialogText text={dialog.typeName.hint} tone="quiet" theme={theme} />
          <Field
            theme={theme}
            value={typed}
            onChangeText={setTyped}
            onSubmitEditing={confirm}
            accessibilityLabel={dialog.typeName.label}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            error={false}
          />
        </View>
      ) : null}
      <DialogButtons
        kind="delete"
        confirm={dialog.confirm}
        disabled={dialog.request === null}
        onConfirm={confirm}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/**
 * Asks before the saved groups that cannot be read are cleared; the boxes do not change. Closes once they are cleared
 * (`useDialogWrite`, D4).
 */
function ClearGroupsModal({
  offer,
  theme,
  close,
  clear,
}: {
  offer: ResetOffer;
  theme: PluginTheme;
  close(): void;
  clear(offer: ResetOffer): Promise<boolean>;
}) {
  const dialog = clearGroupsDialog();
  const { busy, send: submit } = useDialogWrite(close);
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogButtons
        kind="delete"
        confirm={dialog.confirm}
        work={{ word: dialog.working, now: busy }}
        onConfirm={() => submit(() => clear(offer))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

interface GroupsModalProps {
  saved: BoxGroups;
  theme: PluginTheme;
  close(): void;
  /**
   * Writes a change of the groups the dialog checked it against (`shown`) to the groups as saved by then; answers true
   * once it is written (D4: the input stays until then, `useDialogWrite`).
   */
  apply(shown: BoxGroups, change: GroupsChange): Promise<boolean>;
}

/**
 * Move a row to a group, to none, or to a new group named here, or go on to the groups themselves (`onEdit`). Only the
 * list changes, never the box.
 */
function MoveModal({
  saved,
  group,
  title,
  theme,
  close,
  apply,
  onEdit,
}: GroupsModalProps & { group: string; title: string; onEdit(): void }) {
  const dialog = moveDialog(saved, { title, group });
  const [choice, setChoice] = useState<string | null | "new">(dialog.current);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { busy, send: submit } = useDialogWrite(close);
  const move = () => {
    const picked: MoveChoice = choice === "new" ? { kind: "new", name } : { kind: "group", id: choice };
    const check = moveCheck(saved, group, picked);
    if (check.change === null) return setError(check.error);
    const change = check.change;
    submit(() => apply(saved, change));
  };
  return (
    <Dialog title={dialog.title} close={close}>
      <View accessibilityRole="radiogroup" style={{ gap: SPACE.xs }}>
        {dialog.choices.map((c) => (
          <Choice
            key={c.id ?? "none"}
            label={c.label}
            chosen={choice === c.id}
            disabled={busy}
            onChoose={() => (setChoice(c.id), setError(null))}
            theme={theme}
          />
        ))}
        <Choice
          label={dialog.newChoice}
          chosen={choice === "new"}
          disabled={busy}
          onChoose={() => (setChoice("new"), setError(null))}
          theme={theme}
        >
          <Field
            theme={theme}
            value={name}
            editable={!busy}
            onChangeText={(text) => (setName(text), setError(null))}
            onFocus={() => setChoice("new")}
            onSubmitEditing={move}
            placeholder={dialog.newPlaceholder}
            placeholderTextColor={mutedTextColor(theme.colors)}
            accessibilityLabel={BOX_TEXTS.groupName}
            maxLength={GROUP_NAME_FIELD_MAX}
            error={error !== null && choice === "new"}
            style={{ flex: 1, minWidth: grow(theme).px(120) }}
          />
        </Choice>
      </View>
      {error !== null ? <DialogText text={error} tone="wrong" theme={theme} /> : null}
      <DialogText text={dialog.hint} tone="quiet" theme={theme} />
      <DialogButtons
        aside={dialog.edit === null ? null : { label: dialog.edit, disabled: busy, onPress: onEdit }}
        confirm={dialog.confirm}
        work={{ word: dialog.working, now: busy }}
        onConfirm={move}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/**
 * Edit Groups: rename, delete and add in the dialog alone; *Save* writes all of it at once, *Cancel* drops it. What
 * Save takes away stands under the list before it is pressed. When another app changes the groups meanwhile, the list
 * follows and keeps what was changed here (`draftsOver`), so Save never writes over what is not shown.
 */
function GroupsModal({ saved, theme, close, apply }: GroupsModalProps) {
  // The groups the drafts started from: only what was changed here is written, over what is saved by then.
  const [opened, setOpened] = useState(saved);
  const [drafts, setDrafts] = useState(() => groupDrafts(opened));
  const added = useRef(0);
  const [error, setError] = useState<{ text: string; field: string | null } | null>(null);
  const { busy, send: submit } = useDialogWrite(close);
  const dialog = editGroupsDialog(opened, drafts);
  const edit = (next: typeof drafts) => (setDrafts(next), setError(null));
  // Not while its own save runs, which brings the change it wrote and then closes it.
  const followed = busy ? null : draftsOver(saved, opened, drafts);
  if (followed !== null) {
    setOpened(saved);
    setDrafts(followed.drafts);
    setError(followed.said === null ? null : { text: followed.said, field: null });
  }
  const save = () => {
    const check = saveCheck(opened, drafts);
    if (check.change === null) return setError({ text: check.error ?? "", field: check.field });
    const change = check.change;
    submit(() => apply(opened, change));
  };
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.intro} theme={theme} />
      {drafts.length === 0 ? null : (
        <View style={{ gap: SPACE.s }}>
          {drafts.map((draft) => (
            <View key={draft.key} style={{ flexDirection: "row", alignItems: "center", gap: SPACE.s }}>
              <Field
                theme={theme}
                value={draft.name}
                editable={!busy}
                onChangeText={(name) => edit(drafts.map((d) => (d.key === draft.key ? { ...d, name } : d)))}
                onSubmitEditing={save}
                placeholder={draft.id === null ? BOX_TEXTS.newGroupName : undefined}
                placeholderTextColor={mutedTextColor(theme.colors)}
                accessibilityLabel={BOX_TEXTS.groupName}
                maxLength={GROUP_NAME_FIELD_MAX}
                autoFocus={draft.id === null}
                error={error?.field === draft.key}
                style={{ flex: 1 }}
              />
              <Button
                label={BOX_TEXTS.deleteGroup}
                accessibilityLabel={BOX_TEXTS.deleteGroupLabel(draft.name)}
                disabled={busy}
                onPress={() => edit(drafts.filter((d) => d.key !== draft.key))}
                theme={theme}
              />
            </View>
          ))}
        </View>
      )}
      <View style={{ flexDirection: "row" }}>
        <Button
          label={dialog.add}
          disabled={busy || !dialog.canAdd}
          onPress={() => edit([...drafts, { key: `added-${++added.current}`, id: null, name: "" }])}
          theme={theme}
        />
      </View>
      {error !== null ? <DialogText text={error.text} tone="wrong" theme={theme} /> : null}
      {dialog.goes === null ? null : <DialogText text={dialog.goes} tone="quiet" theme={theme} />}
      <DialogButtons
        confirm={dialog.confirm}
        work={{ word: dialog.working, now: busy }}
        onConfirm={save}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
