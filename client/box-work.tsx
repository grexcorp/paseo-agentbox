import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc, useSettings } from "@getpaseo/plugin/client";
import { ExternalLink, useToast } from "@getpaseo/plugin/client/ui";
import type { ChosenGit } from "../shared/git-identity";
import type { BoxAction, BoxActionAnswer, Forceable, HomeChoice } from "../shared/box-actions";
import {
  boxGroupsDefinition,
  EMPTY_GROUPS,
  GROUP_NAME_FIELD_MAX,
  type BoxGroups,
  type GroupsChange,
} from "../shared/box-groups";
import type { BoxImageLine } from "../shared/box-image";
import type { BoxSettings } from "../shared/box-settings";
import type { BoxUpdateAnswer, BoxUpdateInput } from "../shared/box-updates";
import { agentToolsOffRpc, boxActionRpc, boxImageBuildRpc, boxUpdateRpc, type HomeWithoutRecord } from "../shared/rpc";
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
import { useHolds } from "./box-programs-read";
import { withKeepRunning } from "./box-idle-view";
import { keep, nextId, useBoxKept } from "./box-kept";
import { boxSent, useBoxList } from "./box-list";
import { LanguageOffer, LanguagesModal, useBuildLanguages } from "./box-languages";
import { afterLoads, languageLoads, missingLanguages } from "./box-languages-view";
import { MemoryModal } from "./box-memory";
import { otherDevicesDialog } from "./box-ports-view";
import { useBoxSettings } from "./box-settings-read";
import { BOX_TEXTS, type CallRefusalReason } from "./boxes-texts";
import {
  ALL_BOXES,
  boxesView,
  createDialog,
  deleteDialog,
  dialogShown,
  openPreview,
  refusalOf,
  sentNow,
  forceDialog,
  forceUpdateDialog,
  giveDialog,
  setUpDialog,
  takeBackDialog,
  updateDialog,
  withoutTaken,
  type CallRefusal,
  type ConfirmDialog,
  type FilesAfter,
  type GroupsState,
  type PreviewLink,
  type RowAct,
  type RowButton,
  type RowNotice,
  type TabRequest,
  type TabState,
} from "./boxes-view";
import { mutedTextColor, type CardLines } from "./colors";
import { useCopy } from "./copy";
import { useDialogWrite } from "./dialog-write";
import { BOXES_KEY, SETUP_KEY } from "./keys";
import { loaded } from "./known";
import { GitIdentityModal } from "./git-identity";
import { chosenGit } from "./git-identity-view";
import type { RowAction } from "./list";
import { useNav } from "./nav";
import { SettingsSwitch } from "./paseo-rows";
import { useSettingsUpdater } from "./settings-store";
import { resetDocument, resetOffered, type ResetOffer } from "./settings-update";
import { agentToolsDialog, imageBuildDialog, type SetupRequest, type SetupSent } from "./setup-view";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { AttentionCard, Button, Choice, Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";
import { Field, grow, Words } from "./words";

/*
 * The boxes of a host and everything that is done with them, as the Boxes tab and a project's sheet use it: the one
 * place an action, an update, an image build or box mode's setup is sent and the groups and a box's settings are
 * written, and the dialogs that ask first. The view models make every request (`client/boxes-view.ts`,
 * `client/setup-view.ts`); a preview opens only through `openPreview`.
 */

type BoxDialog =
  | Extract<
      RowAct,
      {
        kind:
          | "create"
          | "give"
          | "takeBack"
          | "setUp"
          | "force"
          | "forceUpdate"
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
  /** Turning off Paseo's agent tools, asked first (what goes, what stays, the way back). */
  | { kind: "agentTools" }
  /** The languages the boxes get. */
  | { kind: "languages" }
  /** The Git name and e-mail of commits in the boxes. */
  | { kind: "gitIdentity" }
  | null;

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V | null): Map<K, V> {
  const next = new Map(map);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}

const NONE_FOLDED: ReadonlySet<string> = new Set();

/**
 * `lines`: the card line of the tab the work stands in (L7), for the cards in its dialogs. `collapsed`: the groups folded
 * away on this device, for the tab that shows them.
 */
export function useBoxWork(
  { hostId, lines, theme }: { hostId: string; lines: CardLines; theme: PluginTheme },
  collapsed = NONE_FOLDED,
) {
  const queryClient = useQueryClient();
  const act = useRpc(boxActionRpc);
  const askUpdates = useRpc(boxUpdateRpc);
  const buildImage = useRpc(boxImageBuildRpc);
  const turnOffAgentTools = useRpc(agentToolsOffRpc);
  /** Whether the groups are being read again, so their row says so until then. */
  const [groupsAgain, setGroupsAgain] = useState(false);
  const [asksFor, setDialog] = useState<BoxDialog>(null);
  // The actions sent are the box list's (`useBoxList`), so the Connections tab shows a box as busy alike; what became
  // of them is the app's too (`client/box-kept.ts`), so the Boxes tab says it wherever it was pressed.
  const { query, answer, last, pending, pace } = useBoxList(hostId);
  const { tab: kept, setup: asked } = useBoxKept(hostId);
  const setTab = (change: (tab: Omit<TabState, "pending">) => Omit<TabState, "pending">) =>
    keep(hostId, (all) => {
      const next = change(all.tab);
      return next === all.tab ? all : { ...all, tab: next };
    });
  const setAsked = (change: (asked: SetupSent) => SetupSent) =>
    keep(hostId, (all) => ({ ...all, setup: change(all.setup) }));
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
  const groupSettings = useSettings(boxGroupsDefinition);
  const updateGroups = useSettingsUpdater<BoxGroups>(groupSettings);
  const toast = useToast();
  const nav = useNav();
  const { projects, refs } = useTabProjects(hostId);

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
    collapsed,
  };
  const boxSettings = useBoxSettings();
  const boxesSet = boxSettings.saved.state === "read" ? boxSettings.saved.value : null;
  /** The daemon builds no image then, but takes the last one (B53). */
  const noImage = boxSettings.saved.state === "failed";
  const hostMemory = answer.state === "read" ? answer.value.memory.host : null;
  const view = boxesView(projects, answer, tab, groups, boxesSet);

  /** The one place an action is sent: a request the view model made, nothing else. */
  async function send(request: TabRequest) {
    const name = request.name;
    const action: BoxAction = request.action;
    const sent = sentNow(request, last);
    boxSent(hostId, name, action);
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
    const refusal = refusalOf(result, nextId(), sent);
    // The job is in the next read; until it is, the row says the action is under way. Also after an error: the daemon
    // may have taken it all the same.
    if (refusal === null || refusal.reason === "error")
      await queryClient.refetchQueries({ queryKey: BOXES_KEY }).catch(() => undefined);
    boxSent(hostId, name, null);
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
    const refusal = refusalOf(result, nextId(), sent);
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
      note(nextId());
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
      refusal = refusalOf(await buildImage({}), nextId());
    } catch (error) {
      refusal = refusalOf(error instanceof Error ? error : new Error(String(error)), nextId());
    }
    if (refusal === null) {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: BOXES_KEY }),
        queryClient.refetchQueries({ queryKey: SETUP_KEY }),
      ]).catch(() => undefined);
    }
    noteAsked("build", false, refusal === null ? undefined : BOX_TEXTS.image.refusals[refusal.reason]);
  }
  /** The one place that turns off Paseo's agent tools: only from its dialog's confirm. */
  async function sendAgentToolsOff() {
    const refusals = BOX_TEXTS.setup.agentTools.refusals;
    noteAsked("agentTools", true);
    let refusal: string | undefined;
    try {
      const result = await turnOffAgentTools({});
      refusal = result.ok ? undefined : refusals[result.reason];
    } catch {
      refusal = refusals.error;
    }
    // Also without an answer: they may be off all the same, and the checks then say so.
    await queryClient.refetchQueries({ queryKey: SETUP_KEY }).catch(() => undefined);
    noteAsked("agentTools", false, refusal);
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
  /** Saves the boxes' Git name and e-mail, and has the setup read again, whose step they are. */
  const changeGit = async ({ name, email }: ChosenGit): Promise<boolean> => {
    const ok = await changeSettings((settings) => ({ ...settings, gitName: name, gitEmail: email }));
    if (ok) void queryClient.refetchQueries({ queryKey: SETUP_KEY }).catch(() => undefined);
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
  // The dialog drawn, and so the one a project's sheet makes room for. One whose document can't be drawn from any more is
  // dropped (`dialogShown`), also after it unmounted during its own write, so it never reopens unasked.
  const dialog = dialogShown(asksFor, { clear: clearOffer, groups: saved, settings: boxesSet });
  const dropped = asksFor !== null && dialog === null;
  useEffect(() => {
    if (dropped) setDialog(null);
  }, [dropped]);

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
  const close = () => setDialog(null);
  const dialogs: ReactNode = (
    <>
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
      {dialog?.kind === "give" ? (
        <AskModal dialog={giveDialog(dialog.name, dialog.project)} {...{ theme, close }} send={(r) => void send(r)} />
      ) : null}
      {dialog?.kind === "takeBack" ? (
        <AskModal
          dialog={takeBackDialog(dialog.name, dialog.project)}
          {...{ theme, close }}
          send={(r) => void send(r)}
        />
      ) : null}
      {dialog?.kind === "setUp" ? (
        <AskModal dialog={setUpDialog(dialog.name, noImage)} {...{ theme, close }} send={(r) => void send(r)} />
      ) : null}
      {dialog?.kind === "force" ? (
        <AskModal dialog={forceDialog(dialog.action, dialog.name)} {...{ theme, close }} send={(r) => void send(r)} />
      ) : null}
      {dialog?.kind === "forceUpdate" ? (
        <ForceUpdateModal
          name={dialog.name}
          noImage={noImage}
          theme={theme}
          close={close}
          ask={(input) => void ask(input)}
        />
      ) : null}
      {dialog?.kind === "update" || dialog?.kind === "updateAll" ? (
        <UpdateModal
          name={dialog.kind === "update" ? dialog.name : null}
          settings={boxesSet}
          noImage={noImage}
          theme={theme}
          close={close}
          ask={(input) => void ask(input)}
        />
      ) : null}
      {dialog?.kind === "delete" ? (
        <DeleteModal
          key={dialog.name}
          name={dialog.name}
          back={dialog.back}
          lines={lines}
          theme={theme}
          close={close}
          send={(r) => void send(r)}
        />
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
          image={answer.state === "read" ? answer.value.image : null}
          close={close}
          lines={lines}
          build={() => void sendBuild()}
        />
      ) : null}
      {dialog?.kind === "agentTools" ? (
        <AgentToolsModal theme={theme} close={close} turnOff={() => void sendAgentToolsOff()} />
      ) : null}
      {dialog?.kind === "languages" ? (
        <LanguagesModal missing={missingLanguages(answer)} close={close} lines={lines} theme={theme} />
      ) : null}
      {dialog?.kind === "gitIdentity" ? (
        <GitIdentityModal saved={chosenGit(boxesSet)} write={changeGit} close={close} theme={theme} />
      ) : null}
    </>
  );
  return {
    answer,
    last,
    tab,
    view,
    projects,
    refs,
    /** The setup's requests under way or refused. */
    asked,
    dismissSetup: (of: SetupRequest) => noteAsked(of, asked[of]),
    openImage: () => setDialog({ kind: "image" }),
    openAgentTools: () => setDialog({ kind: "agentTools" }),
    openLanguages: () => setDialog({ kind: "languages" }),
    openGitIdentity: () => setDialog({ kind: "gitIdentity" }),
    /** How often the boxes are read now, for a read that goes with them. */
    pace,
    boxSettings,
    hostMemory,
    readMemory,
    press,
    actionOf,
    notesOf,
    /** Whether one of the dialogs is open, which the sheet makes room for. */
    asking: dialog !== null,
    /** The dialogs, drawn once by whoever uses this. */
    dialogs,
  };
}
export type BoxWork = ReturnType<typeof useBoxWork>;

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

/** A dialog that only asks: what happens and what else it means, then Cancel or the verb, which sends its request. */
function AskModal({ dialog, theme, close, send }: ModalProps & { dialog: ConfirmDialog | null }) {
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

interface AskUpdateProps {
  theme: PluginTheme;
  close(): void;
  ask(input: BoxUpdateInput): void;
}

/** *Force Update* of the box `name`: what runs in it now and ends, then Cancel or the verb; `noImage` as in `UpdateModal`. */
function ForceUpdateModal({ name, noImage, ...props }: AskUpdateProps & { name: string; noImage: boolean }) {
  return <AskUpdateModal dialog={forceUpdateDialog(name, useHolds(name, true), Date.now(), noImage)} {...props} />;
}

/** *Update* of a box (`name`) or *Update All* (null), whose build loads the languages chosen in `settings` too, null while those aren't read; `noImage`: as they can't be. */
function UpdateModal({
  name,
  settings,
  noImage,
  ...props
}: AskUpdateProps & { name: string | null; settings: BoxSettings | null; noImage: boolean }) {
  const dialog = updateDialog(name, noImage);
  const facts = afterLoads(dialog.facts, languageLoads(settings?.languages ?? null));
  return <AskUpdateModal dialog={{ ...dialog, facts }} {...props} />;
}

/** What an update does, then Cancel or the verb; asks for what the dialog said. */
function AskUpdateModal({ dialog, theme, close, ask }: AskUpdateProps & { dialog: ReturnType<typeof updateDialog> }) {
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

/**
 * The image build: what it does and about how long it takes, the first time with the languages for the boxes, then Cancel
 * or Build Image; only its confirm builds, once the choice is saved.
 */
function ImageModal({
  image,
  close,
  build,
  lines,
  theme,
}: {
  image: BoxImageLine | null;
  close(): void;
  build(): void;
  lines: CardLines;
  theme: PluginTheme;
}) {
  const dialog = imageBuildDialog(image?.own);
  const languages = useBuildLanguages(image, close);
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={afterLoads(dialog.facts, languages.loads)} theme={theme} />
      <LanguageOffer languages={languages} lines={lines} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        disabled={languages.unread}
        work={{ word: BOX_TEXTS.languages.working, now: languages.busy }}
        onConfirm={() => languages.confirm(build)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** Turning off Paseo's agent tools, asked first. */
function AgentToolsModal({ theme, close, turnOff }: { theme: PluginTheme; close(): void; turnOff(): void }) {
  const dialog = agentToolsDialog();
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons confirm={dialog.confirm} onConfirm={() => (close(), turnOff())} close={close} theme={theme} />
    </Dialog>
  );
}

/**
 * Delete, with *Also delete the box's chats and settings* as the only way to data; what goes is said for the option as
 * it stands (BX5). With the option on, the button stays disabled
 * until the box name is typed exactly (B25); switching the option clears what was typed, and closing unmounts the
 * dialog, so an old entry never unlocks a later delete.
 */
function DeleteModal({
  name,
  back,
  lines,
  theme,
  close,
  send,
}: ModalProps & { name: string; back: FilesAfter | null; lines: CardLines }) {
  const [withData, setWithData] = useState(false);
  const [takes, setTakes] = useState(false);
  const [typed, setTyped] = useState("");
  const dialog = deleteDialog(name, withData, typed, back === null ? null : { ...back, takes });
  if (dialog === null) return null;
  const confirm = () => {
    if (dialog.request === null) return;
    close();
    send(dialog.request);
  };
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <AttentionCard lines={lines} theme={theme}>
        <SettingsSwitch
          label={dialog.option}
          hint={dialog.optionHint}
          value={withData}
          onValueChange={(on) => {
            setWithData(on);
            setTyped("");
          }}
        />
        {dialog.back !== null && dialog.back.option !== null ? (
          <SettingsSwitch
            label={dialog.back.option.label}
            hint={dialog.back.option.hint}
            value={takes}
            onValueChange={setTakes}
          />
        ) : null}
      </AttentionCard>
      {dialog.back !== null && dialog.back.facts.length > 0 ? (
        <DialogFacts facts={dialog.back.facts} theme={theme} />
      ) : null}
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
