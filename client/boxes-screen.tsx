import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  Modal,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import type { BoxAction, BoxActionAnswer } from "../shared/box-actions";
import {
  boxGroupsDefinition,
  deleteGroup,
  EMPTY_GROUPS,
  GROUP_NAME_FIELD_MAX,
  type BoxGroups,
  type GroupsChange,
} from "../shared/box-groups";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { claudeSettingsDefinition, type ClaudeSettings } from "../shared/claude-settings";
import { boxActionRpc, boxImageBuildRpc, boxModeSetupRpc, statusRpc, type BoxesResult } from "../shared/rpc";
import { boxSent, useBoxList } from "./box-list";
import {
  addCheck,
  clearGroupsDialog,
  doneCheck,
  editGroupsDialog,
  moveCheck,
  moveDialog,
  writeGroups,
  type MoveChoice,
} from "./box-groups-dialogs";
import { BOX_TEXTS } from "./boxes-texts";
import { collapsedIn, setCollapsed } from "./collapsed";
import { SoftPart } from "./soft";
import { quietTextColor } from "./colors";
import { cardDivider } from "./edges";
import {
  boxesView,
  changeDialog,
  claudeProjectView,
  dialogShown,
  builtInBoxes,
  deleteDialog,
  imageBuildDialog,
  imageLine,
  newBoxCheck,
  NO_TAB_STATE,
  openPreview,
  refusalOf,
  setUpDialog,
  vaultView,
  type BoxesView,
  type BoxRow,
  type CallRefusal,
  type ChoiceView,
  type ConfirmDialog,
  type GroupsState,
  type ImageLineView,
  type Section,
  type TabProject,
  type TabRequest,
  type TabState,
} from "./boxes-view";
import { useClaudeStatus } from "./claude-screen";
import { BOXES_KEY, CLAUDE_STATUS_KEY, SETUP_KEY, STATUS_KEY, statusKey } from "./keys";
import { SetupSection } from "./setup-section";
import { boxModeDialog } from "./setup-view";
import { useSetup } from "./setup-read";
import { useDeviceSetting, useSettingsUpdater } from "./settings-store";
import { useDialogWrite } from "./dialog-write";
import { resetDocument, resetOffered, type ResetOffer } from "./settings-update";
import { loaded, type Known } from "./known";
import { PROJECT_MARK } from "./shapes";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { Field, grow, Words } from "./words";
import {
  AccountPiece,
  AttentionCard,
  Button,
  Choice,
  Facts,
  type Fact,
  FoldingSection,
  Meter,
  Notice,
  ProjectMark,
  QUIET_INSET,
  RowNotice,
  StateLine,
  StatusPill,
  SummaryLine,
} from "./visuals";
import { messageOf } from "../shared/one-line";

/**
 * The Boxes tab: each project of this host with its box (found by the project's folder name) and
 * one button for the next step, the boxes no project uses, and the rest behind "More". What it
 * shows and every request it sends come from the view model (`client/boxes-view.ts`); every value
 * from the box list is shown as plain text, and a preview opens only through `openPreview`. Own
 * groups only sort the rows into sections; they are saved in their own settings document, and
 * which sections are folded away in this device's settings.
 */
export function BoxesScreen(props: PluginSurfaceProps) {
  return <Boxes key={props.host.id} {...props} />;
}

type Dialog =
  | { kind: "setUp"; name: string }
  | { kind: "delete"; name: string }
  /** A profile or memory change, as the view model made it when the value was chosen. */
  | { kind: "change"; dialog: ConfirmDialog }
  | { kind: "new" }
  | { kind: "move"; group: string; title: string }
  | { kind: "groups" }
  | { kind: "clearGroups" }
  /** The box image's build, asked before it starts. */
  | { kind: "image" }
  /** Box mode's setup, asked before it starts (what happens, the restart, the way back). */
  | { kind: "boxMode"; unit: string | null }
  | null;

const NOTICE_LABELS = { details: BOX_TEXTS.details, hide: BOX_TEXTS.less, dismiss: BOX_TEXTS.dismiss } as const;

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V | null): Map<K, V> {
  const next = new Map(map);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}

function Boxes({ theme, host }: PluginSurfaceProps) {
  const queryClient = useQueryClient();
  const act = useRpc(boxActionRpc);
  const buildImage = useRpc(boxImageBuildRpc);
  const setUpBoxMode = useRpc(boxModeSetupRpc);
  /** Whether box mode's setup call is under way, so its button says so until the answer comes. */
  const [boxModeSent, setBoxModeSent] = useState(false);
  /** Whether the build call is under way, so the image line says so until the answer shows the build. */
  const [imageSent, setImageSent] = useState(false);
  // The actions sent are the box list's (`useBoxList`), so the Connections tab shows a box as busy alike.
  const [kept, setTab] = useState<Omit<TabState, "pending">>(NO_TAB_STATE);
  const [dialog, setDialog] = useState<Dialog>(null);
  const calls = useRef(0);
  const { query: boxes, answer, pending } = useBoxList(host.id);
  const tab: TabState = { ...kept, pending };
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const groupSettings = useSettings(boxGroupsDefinition);
  const updateGroups = useSettingsUpdater<BoxGroups>(groupSettings);
  const folded = useDeviceSetting("collapsedGroups");
  const toast = useToast();
  const claudeStatus = useClaudeStatus();
  const { projects, refs } = useTabProjects(host.id);
  const setup = useSetup();

  const now = Date.now();
  // A ready document without values holds no groups yet.
  const savedGroups = loaded<BoxGroups>(
    groupSettings.status === "ready"
      ? { status: "ready", values: groupSettings.values ?? EMPTY_GROUPS }
      : groupSettings,
  );
  const saved = savedGroups.state === "read" ? savedGroups.value : null;
  // Only invalid groups may be cleared, and only what was offered: the notice and the Clear dialog come from the
  // offer alone; a failed read is read again (D5).
  const clearOffer = resetOffered(groupSettings);
  const groups: GroupsState = {
    saved: savedGroups,
    clear: clearOffer,
    collapsed: collapsedIn(folded.value, host.id),
  };
  const view = boxesView(projects, answer, now, tab, groups);
  const settings = claudeSettings.status === "ready" && claudeSettings.values ? claudeSettings.values : null;
  const usage = claudeStatus.data ?? null;
  const shared: Shared = { theme, settings, usage, now: usage?.now ?? now };

  /** The one place an action is sent: a request the view model made, nothing else. */
  async function send(request: TabRequest) {
    const name = request.name;
    const action: BoxAction = request.action;
    boxSent(host.id, name, action);
    setTab((t) => ({ ...t, refusals: withEntry<string, CallRefusal>(t.refusals, name, null) }));
    let result: BoxActionAnswer | Error;
    try {
      result = await act(request);
    } catch (error) {
      result = error instanceof Error ? error : new Error(String(error));
    }
    const refusal = refusalOf(result, ++calls.current);
    // The job is in the next read; until it is, the row says the action is under way.
    if (refusal === null) await queryClient.refetchQueries({ queryKey: BOXES_KEY }).catch(() => undefined);
    boxSent(host.id, name, null);
    setTab((t) => ({ ...t, refusals: withEntry(t.refusals, name, refusal) }));
  }
  /** The one place the image build is sent: only from the build dialog's confirm. A refusal shows as a toast. */
  async function sendBuild() {
    setImageSent(true);
    let refusal: CallRefusal | null;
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
    setImageSent(false);
    if (refusal !== null) toast.error(BOX_TEXTS.image.refusals[refusal.reason]);
  }
  /** The one place box mode's setup is sent: only from the box mode dialog's confirm. A refusal shows as a toast. */
  async function sendBoxMode() {
    const refusals = BOX_TEXTS.setup.boxMode.refusals;
    setBoxModeSent(true);
    let refusal: string | null;
    try {
      const result = await setUpBoxMode({});
      refusal = result.ok ? null : refusals[result.reason];
    } catch {
      refusal = refusals.error;
    }
    // Also after a refusal or an error: the setup may have started all the same, and the line then says so.
    await queryClient.refetchQueries({ queryKey: SETUP_KEY }).catch(() => undefined);
    setBoxModeSent(false);
    if (refusal !== null) toast.error(refusal);
  }
  const image = imageLine(answer, imageSent);
  const dismiss = (key: string) => setTab((t) => ({ ...t, dismissed: new Set([...t.dismissed, key]) }));
  const rowProps = { shared, refs, send: (r: TabRequest) => void send(r), ask: setDialog, dismiss };
  /**
   * Writes a change of the groups to the groups as saved by then; says so when it could not, or changed nothing.
   * Answers true once it is written, so a dialog keeps its input until then.
   */
  const changeGroups = async (change: GroupsChange): Promise<boolean> => {
    if (saved === null) return false;
    const message = await writeGroups(saved, change, updateGroups);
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
  const toggle = (section: Section) => {
    if (section.id === null) return;
    const id = section.id;
    folded.change((list) => setCollapsed(list, host.id, id, !section.collapsed));
  };

  return (
    <>
      <TopLine
        theme={theme}
        view={view}
        loading={answer.state === "reading"}
        refreshing={boxes.isFetching}
        onRefresh={() => {
          void boxes.refetch();
          void setup.query.refetch();
          void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
          void queryClient.invalidateQueries({ queryKey: CLAUDE_STATUS_KEY });
        }}
        onNew={() => setDialog({ kind: "new" })}
        onGroups={() => setDialog({ kind: "groups" })}
      />
      <SetupSection
        answer={setup.answer}
        building={imageSent}
        settingUp={boxModeSent}
        theme={theme}
        onBuild={() => setDialog({ kind: "image" })}
        onSetUpBoxMode={() => {
          const line =
            setup.answer.state === "read" ? setup.answer.value.lines.find((l) => l.check === "boxMode") : null;
          setDialog({ kind: "boxMode", unit: line?.daemonUnit ?? null });
        }}
      />
      {image !== null ? <ImageLine line={image} theme={theme} onBuild={() => setDialog({ kind: "image" })} /> : null}
      {view.groupsNotice !== null ? (
        <GroupsNotice
          notice={view.groupsNotice}
          theme={theme}
          onClear={() => setDialog({ kind: "clearGroups" })}
          onReload={() => void groupSettings.reload()}
        />
      ) : null}
      {view.sections.map((section) => (
        <ListSection key={section.id ?? section.title} section={section} theme={theme} onToggle={() => toggle(section)}>
          {section.rows.map((row) => (
            <Row key={row.key} row={row} {...rowProps} />
          ))}
        </ListSection>
      ))}
      {dialog?.kind === "setUp" ? (
        <SetUpModal
          name={dialog.name}
          builtIn={builtInBoxes(answer)}
          theme={theme}
          close={() => setDialog(null)}
          send={rowProps.send}
        />
      ) : null}
      {dialog?.kind === "change" ? (
        <ConfirmModal dialog={dialog.dialog} theme={theme} close={() => setDialog(null)} send={rowProps.send} />
      ) : null}
      {dialog?.kind === "delete" ? (
        <DeleteModal
          key={dialog.name}
          name={dialog.name}
          builtIn={builtInBoxes(answer)}
          theme={theme}
          close={() => setDialog(null)}
          send={rowProps.send}
        />
      ) : null}
      {dialog?.kind === "new" ? (
        <NewBoxModal
          projects={projects}
          answer={answer}
          tab={tab}
          theme={theme}
          close={() => setDialog(null)}
          send={rowProps.send}
        />
      ) : null}
      {dialog?.kind === "move" && saved !== null ? (
        <MoveModal
          key={dialog.group}
          saved={saved}
          group={dialog.group}
          title={dialog.title}
          theme={theme}
          close={() => setDialog(null)}
          apply={changeGroups}
        />
      ) : null}
      {dialog?.kind === "clearGroups" && clearOffer !== null ? (
        <ClearGroupsModal offer={clearOffer} theme={theme} close={() => setDialog(null)} clear={clearGroups} />
      ) : null}
      {dialog?.kind === "image" ? (
        <ImageModal
          theme={theme}
          own={answer.state === "read" && answer.value.image?.own === true}
          close={() => setDialog(null)}
          build={() => void sendBuild()}
        />
      ) : null}
      {dialog?.kind === "boxMode" ? (
        <BoxModeModal unit={dialog.unit} theme={theme} close={() => setDialog(null)} setUp={() => void sendBoxMode()} />
      ) : null}
      {dialog?.kind === "groups" && saved !== null ? (
        <GroupsModal saved={saved} theme={theme} close={() => setDialog(null)} apply={changeGroups} />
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

/** Counts, when the list was read, Refresh, or why there are no boxes; the groups button and New Box on the right. */
function TopLine({
  theme,
  view,
  loading,
  refreshing,
  onRefresh,
  onNew,
  onGroups,
}: {
  theme: PluginTheme;
  view: BoxesView;
  loading: boolean;
  refreshing: boolean;
  onRefresh(): void;
  onNew(): void;
  onGroups(): void;
}) {
  // One piece: without a box overview the note replaces the counts, never the buttons.
  return (
    <View style={{ gap: 6, marginTop: 8, marginBottom: 10 }}>
      <SummaryLine
        counts={view.note === null ? (loading ? BOX_TEXTS.loading : (view.counts ?? "")) : null}
        updated={view.updated}
        refreshing={refreshing}
        onRefresh={onRefresh}
        theme={theme}
      >
        {view.groupsButton !== null ? (
          <Button kind="plain" label={view.groupsButton} onPress={onGroups} theme={theme} />
        ) : null}
        {view.canCreate ? <Button label={BOX_TEXTS.newBox} onPress={onNew} theme={theme} /> : null}
      </SummaryLine>
      {view.starter !== null ? (
        <AttentionCard theme={theme} lines="strong" tone={view.starter.tone}>
          <SettingsRow label={view.starter.text} hint={view.starter.hint} />
        </AttentionCard>
      ) : null}
      {view.note !== null ? (
        <SettingsSection title={BOX_TEXTS.tab}>
          <AttentionCard theme={theme} lines="strong" tone="neutral">
            <SettingsRow label={view.note} hint={BOX_TEXTS.noOverviewHint} />
          </AttentionCard>
        </SettingsSection>
      ) : null}
      {view.skipped !== null ? (
        <Words theme={theme} size="small" style={{ color: quietTextColor(theme.colors), paddingHorizontal: 4 }}>
          {view.skipped}
        </Words>
      ) : null}
    </View>
  );
}

/** The box image line of the built-in Podman way: whether it is built, a build under way or why the last failed. */
function ImageLine({ line, theme, onBuild }: { line: ImageLineView; theme: PluginTheme; onBuild(): void }) {
  return (
    <View style={{ marginBottom: 10 }}>
      <AttentionCard theme={theme} lines="strong" tone={line.tone}>
        <SettingsRow label={line.label} hint={line.hint}>
          <Button
            kind="plain"
            label={line.button.label}
            disabled={line.button.disabled}
            onPress={onBuild}
            theme={theme}
          />
        </SettingsRow>
      </AttentionCard>
    </View>
  );
}

/** Saved groups that cannot be read: one quiet sentence, and the one way out: Clear Groups when they are invalid, Reload when their read failed. */
function GroupsNotice({
  notice,
  theme,
  onClear,
  onReload,
}: {
  notice: NonNullable<BoxesView["groupsNotice"]>;
  theme: PluginTheme;
  onClear(): void;
  onReload(): void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 12,
        rowGap: 6,
        paddingHorizontal: 4,
        marginBottom: 10,
      }}
    >
      <Words theme={theme} size="small" line="small" style={{ color: quietTextColor(theme.colors), flexShrink: 1 }}>
        {notice.text}
      </Words>
      {"clear" in notice ? (
        <Button kind="plain" label={notice.clear} onPress={onClear} theme={theme} />
      ) : (
        <Button kind="plain" label={notice.reload} onPress={onReload} theme={theme} />
      )}
    </View>
  );
}

/**
 * A section of the list: without groups a plain section ("Projects", "Other boxes"), with groups a
 * folding one with its count. Its rows in one card, or what it says without rows.
 */
function ListSection({
  section,
  theme,
  onToggle,
  children,
}: {
  section: Section;
  theme: PluginTheme;
  onToggle(): void;
  children: ReactNode;
}) {
  const body =
    section.rows.length > 0 ? (
      <AttentionCard theme={theme} lines="strong" tone="neutral">
        {children}
      </AttentionCard>
    ) : section.empty !== null ? (
      <AttentionCard theme={theme} lines="strong" tone="neutral">
        <SettingsRow label={section.empty.label} hint={section.empty.hint ?? undefined} />
      </AttentionCard>
    ) : null;
  if (body === null) return null;
  if (section.id === null || section.count === null)
    return <SettingsSection title={section.title}>{body}</SettingsSection>;
  return (
    <FoldingSection
      title={section.title}
      count={section.count}
      collapsed={section.collapsed}
      label={BOX_TEXTS.showGroup(section.title, section.count)}
      onToggle={onToggle}
      soft
      theme={theme}
    >
      {body}
    </FoldingSection>
  );
}

/** One project or box: its mark, title and state, Preview, the one main button and More; its notices; More's content. */
function Row({
  row,
  shared,
  refs,
  send,
  ask,
  dismiss,
}: {
  row: BoxRow;
  shared: Shared;
  refs: ProjectRefs;
  send(request: TabRequest): void;
  ask(dialog: Dialog): void;
  dismiss(key: string): void;
}) {
  const { theme } = shared;
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const quietText = quietTextColor(theme.colors);
  const scale = grow(theme);
  const line = cardDivider(theme, "strong");
  const name = row.name;
  const group = row.group;
  const choices = row.more.choices;
  /** A select's choice opens the view model's dialog for it; the current value, or one it refuses, opens none. */
  const choose = (change: ConfirmDialog | null) =>
    change === null ? undefined : ask({ kind: "change", dialog: change });
  return (
    <View>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: 12,
          rowGap: 10,
          paddingHorizontal: 16,
          paddingVertical: 12,
          minHeight: 56,
        }}
      >
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: scale.px(140), gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: PROJECT_MARK.gap }}>
            <ProjectMark id={row.projectId} refs={refs} theme={theme} />
            <Words
              theme={theme}
              size="base"
              style={{ flexShrink: 1, color: theme.colors.foreground, fontWeight: "600" }}
            >
              {row.title}
            </Words>
          </View>
          {row.state !== null || row.hint !== null ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10 }}>
              {row.state !== null ? <StateLine word={row.state.word} dot={row.state.dot} theme={theme} /> : null}
              {row.hint !== null ? (
                <Words theme={theme} size="small" line="small" style={{ color: quietText }}>
                  {row.hint}
                </Words>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" }}>
          {row.preview !== null && name !== null ? (
            <Button
              kind="plain"
              label={BOX_TEXTS.preview}
              icon="ExternalLink"
              accessibilityLabel={BOX_TEXTS.previewLabel(name)}
              onPress={() =>
                openPreview(row.preview, openExternalUrl)?.catch(() => toast.error(BOX_TEXTS.previewFailed))
              }
              theme={theme}
            />
          ) : null}
          {row.main !== null ? (
            <Button
              kind={row.main.kind}
              label={row.main.label}
              disabled={row.main.request === null}
              onPress={() => {
                if (row.main?.request) send(row.main.request);
              }}
              theme={theme}
            />
          ) : null}
          <Button
            kind="plain"
            label={open ? BOX_TEXTS.less : BOX_TEXTS.more}
            icon={open ? "ChevronUp" : "ChevronDown"}
            expanded={open}
            accessibilityLabel={BOX_TEXTS.moreLabel(row.title)}
            onPress={() => setOpen(!open)}
            theme={theme}
          />
        </View>
      </View>
      {row.notices.map((notice) => (
        <View key={notice.key} style={line}>
          <RowNotice
            text={notice.text}
            tone={notice.tone}
            details={notice.details}
            labels={NOTICE_LABELS}
            onDismiss={() => dismiss(notice.key)}
            theme={theme}
          />
        </View>
      ))}
      <SoftPart open={open}>
        <View style={{ paddingBottom: 2 }}>
          {row.projectId !== null ? (
            <ProjectFacts projectId={row.projectId} facts={row.more.facts} {...shared} />
          ) : (
            <Facts facts={row.more.facts} lines="strong" theme={theme} />
          )}
          {choices !== null ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
              <View style={{ gap: 8 }}>
                <ChoiceCard
                  choice={choices.profile}
                  onChoose={(value) => choose(changeDialog(row, "profile", value))}
                  theme={theme}
                />
                {choices.note !== null ? (
                  <Words theme={theme} size="small" line="small" style={{ color: quietText }}>
                    {choices.note}
                  </Words>
                ) : null}
                {/* Pulled in so the toggle's text starts at the cards' edge. */}
                <View style={{ flexDirection: "row", marginLeft: -QUIET_INSET }}>
                  <Button
                    kind="plain"
                    label={advanced ? BOX_TEXTS.less : BOX_TEXTS.advanced}
                    icon={advanced ? "ChevronUp" : "ChevronDown"}
                    expanded={advanced}
                    onPress={() => setAdvanced(!advanced)}
                    theme={theme}
                  />
                </View>
              </View>
              {/* The space above sits inside the part, so closing ends without a jump. */}
              <SoftPart open={advanced}>
                <View style={{ paddingTop: 8 }}>
                  <ChoiceCard
                    choice={choices.memory}
                    onChoose={(value) => choose(changeDialog(row, "memory", value))}
                    theme={theme}
                  />
                </View>
              </SoftPart>
            </View>
          ) : null}
          {row.move !== null || row.more.setUp !== null || row.more.remove !== null || row.more.sharedNote !== null ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                {row.move !== null && group !== null ? (
                  <Button
                    label={row.move}
                    onPress={() => ask({ kind: "move", group, title: row.title })}
                    theme={theme}
                  />
                ) : null}
                {row.more.setUp !== null && name !== null ? (
                  <Button
                    label={row.more.setUp.label}
                    disabled={row.more.setUp.disabled}
                    onPress={() => ask({ kind: "setUp", name })}
                    theme={theme}
                  />
                ) : null}
                {row.more.remove !== null && name !== null ? (
                  <Button
                    kind="redText"
                    label={row.more.remove.label}
                    disabled={row.more.remove.disabled}
                    onPress={() => ask({ kind: "delete", name })}
                    theme={theme}
                  />
                ) : null}
                {row.more.sharedNote !== null ? (
                  <Words theme={theme} size="small" style={{ color: quietText }}>
                    {row.more.sharedNote}
                  </Words>
                ) : null}
              </View>
              {row.more.setUpLine !== null ? (
                <Words theme={theme} size="small" line="small" style={{ color: quietText }}>
                  {row.more.setUpLine}
                </Words>
              ) : null}
            </View>
          ) : null}
        </View>
      </SoftPart>
    </View>
  );
}

/** One of More's selects, in a card of its own, as the view model shows it. */
function ChoiceCard({
  choice,
  onChoose,
  theme,
}: {
  choice: ChoiceView;
  onChoose(value: string): void;
  theme: PluginTheme;
}) {
  return (
    <AttentionCard theme={theme} lines="strong" tone="neutral">
      <SettingsSelect
        label={choice.label}
        hint={choice.hint ?? undefined}
        value={choice.value}
        options={choice.options}
        disabled={choice.disabled}
        onValueChange={onChoose}
      />
    </AttentionCard>
  );
}

/** More's facts, for a project with its Agent Vault services and Claude account, read only while More is open. */
function ProjectFacts({
  projectId,
  facts,
  theme,
  settings,
  usage,
  now,
}: Shared & { projectId: string; facts: BoxRow["more"]["facts"] }) {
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
      pill: <StatusPill tone={claude.pill.tone} label={claude.pill.word} theme={theme} />,
    });
  }
  return (
    <>
      <Facts facts={all} lines="strong" theme={theme} />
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

/** Cancel first, then the verb. */
function Actions({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
      {children}
    </View>
  );
}

function Body({ text, theme }: { text: string; theme: PluginTheme }) {
  return (
    <Words theme={theme} size="base" line="base" style={{ color: theme.colors.foreground }}>
      {text}
    </Words>
  );
}

interface ModalProps {
  theme: PluginTheme;
  close(): void;
  send(request: TabRequest): void;
}

function SetUpModal({ name, builtIn, ...props }: ModalProps & { name: string; builtIn: boolean }) {
  const dialog = setUpDialog(name, builtIn);
  return dialog === null ? null : <ConfirmModal dialog={dialog} {...props} />;
}

/** Set Up Again, or a profile or memory change: what happens, then Cancel or the verb; sends the request of the dialog shown. */
function ConfirmModal({ dialog, theme, close, send }: ModalProps & { dialog: ConfirmDialog }) {
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.text} theme={theme} />
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="primary"
            label={dialog.confirm}
            onPress={() => {
              close();
              send(dialog.request);
            }}
            theme={theme}
          />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}

/** The image build: what it does and about how long it takes, then Cancel or Build Image; only its confirm builds. */
function ImageModal({ theme, own, close, build }: { theme: PluginTheme; own: boolean; close(): void; build(): void }) {
  const dialog = imageBuildDialog(own);
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.text} theme={theme} />
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="primary"
            label={dialog.confirm}
            onPress={() => {
              close();
              build();
            }}
            theme={theme}
          />
        </Actions>
      </Modal.Content>
    </Modal>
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
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        {dialog.paragraphs.map((text) => (
          <Body key={text} text={text} theme={theme} />
        ))}
        <ExternalLink href={dialog.back.href}>{dialog.back.label}</ExternalLink>
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="primary"
            label={dialog.confirm}
            onPress={() => {
              close();
              setUp();
            }}
            theme={theme}
          />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}

/**
 * Delete, with *Also delete files and chats* as the only way to data. With the option on, the button stays disabled
 * until the box name is typed exactly (B25); switching the option clears what was typed, and closing unmounts the
 * dialog, so an old entry never unlocks a later delete.
 */
function DeleteModal({ name, builtIn, theme, close, send }: ModalProps & { name: string; builtIn: boolean }) {
  const [withData, setWithData] = useState(false);
  const [typed, setTyped] = useState("");
  const dialog = deleteDialog(name, withData, typed, builtIn);
  if (dialog === null) return null;
  const confirm = () => {
    if (dialog.request === null) return;
    close();
    send(dialog.request);
  };
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.text} theme={theme} />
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
          <View style={{ gap: 6 }}>
            <FieldLine text={dialog.typeName.hint} error={false} theme={theme} />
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
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="danger"
            label={dialog.confirm}
            disabled={dialog.request === null}
            onPress={confirm}
            theme={theme}
          />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}

/** A sentence under a field: what is wrong in the danger color, else a quiet hint. */
function FieldLine({ text, error, theme }: { text: string; error: boolean; theme: PluginTheme }) {
  return (
    <Words
      theme={theme}
      size="small"
      line="small"
      style={{ color: error ? theme.colors.statusDanger : quietTextColor(theme.colors) }}
    >
      {text}
    </Words>
  );
}

function NewBoxModal({
  projects,
  answer,
  tab,
  theme,
  close,
  send,
}: ModalProps & { projects: readonly TabProject[]; answer: Known<BoxesResult>; tab: TabState }) {
  const [value, setValue] = useState("");
  const check = newBoxCheck(value, projects, answer, tab);
  const create = () => {
    if (check.request === null) return;
    close();
    send(check.request);
  };
  return (
    <Modal title={BOX_TEXTS.newTitle} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={BOX_TEXTS.newWhat} theme={theme} />
        <View style={{ gap: 6 }}>
          <Field
            theme={theme}
            value={value}
            onChangeText={setValue}
            onSubmitEditing={create}
            placeholder={BOX_TEXTS.namePlaceholder}
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel={BOX_TEXTS.nameLabel}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            error={check.error}
          />
          <FieldLine text={check.message} error={check.error} theme={theme} />
        </View>
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="primary"
            label={BOX_TEXTS.create}
            disabled={check.request === null}
            onPress={create}
            theme={theme}
          />
        </Actions>
      </Modal.Content>
    </Modal>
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
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.text} theme={theme} />
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="danger"
            label={dialog.confirm}
            disabled={busy}
            onPress={() => submit(() => clear(offer))}
            theme={theme}
          />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}

interface GroupsModalProps {
  saved: BoxGroups;
  theme: PluginTheme;
  close(): void;
  /** Writes a change to the groups as saved by then; answers true once it is written (D4: the input stays until then, `useDialogWrite`). */
  apply(change: GroupsChange): Promise<boolean>;
}

/** Move a row to a group, to none, or to a new group named here. Only the list changes, never the box. */
function MoveModal({ saved, group, title, theme, close, apply }: GroupsModalProps & { group: string; title: string }) {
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
    submit(() => apply(change));
  };
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <View accessibilityRole="radiogroup" style={{ gap: 2 }}>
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
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel={BOX_TEXTS.groupName}
              maxLength={GROUP_NAME_FIELD_MAX}
              error={error !== null && choice === "new"}
              style={{ flex: 1, minWidth: grow(theme).px(120) }}
            />
          </Choice>
        </View>
        {error !== null ? <FieldLine text={error} error theme={theme} /> : null}
        <FieldLine text={dialog.hint} error={false} theme={theme} />
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button kind="primary" label={dialog.confirm} disabled={busy} onPress={move} theme={theme} />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}

/**
 * Edit Groups: rename each group (saved with Done, dropped with Cancel), delete one (at once; its
 * rows go to "Other"), add one (at once). Without groups it is the New group dialog, with the field ready to type in.
 */
function GroupsModal({ saved, theme, close, apply }: GroupsModalProps) {
  const dialog = editGroupsDialog(saved);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [addText, setAddText] = useState("");
  const [error, setError] = useState<{ text: string; field: string | null } | null>(null);
  // One write at a time (the hook's `send`, here `submit`), every field and button but Cancel disabled meanwhile; the field is emptied and the dialog
  // closed only once the write answered true, else they stay and the toast says why (`useDialogWrite`, D4).
  const { busy, send: submit } = useDialogWrite(close);
  const add = () => {
    const check = addCheck(saved, addText);
    if (check.change === null) return setError({ text: check.error ?? "", field: "add" });
    const change = check.change;
    submit(() => apply(change), { stay: true, then: () => (setAddText(""), setError(null)) });
  };
  const done = () => {
    const check = doneCheck(saved, drafts, addText);
    if (check.change === null) return setError({ text: check.error ?? "", field: check.field });
    const change = check.change;
    submit(() => apply(change));
  };
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.intro} theme={theme} />
        {dialog.groups.length > 0 ? (
          <View style={{ gap: 8 }}>
            {dialog.groups.map((g) => (
              <View key={g.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Field
                  theme={theme}
                  value={drafts.get(g.id) ?? g.name}
                  editable={!busy}
                  onChangeText={(text) => (setDrafts(new Map(drafts).set(g.id, text)), setError(null))}
                  accessibilityLabel={BOX_TEXTS.groupName}
                  maxLength={GROUP_NAME_FIELD_MAX}
                  error={error?.field === g.id}
                  style={{ flex: 1 }}
                />
                <Button
                  kind="redText"
                  label={BOX_TEXTS.deleteGroup}
                  accessibilityLabel={BOX_TEXTS.deleteGroupLabel(g.name)}
                  disabled={busy}
                  onPress={() => submit(() => apply((latest) => deleteGroup(latest, g.id)), { stay: true })}
                  theme={theme}
                />
              </View>
            ))}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Field
            theme={theme}
            value={addText}
            editable={!busy}
            onChangeText={(text) => (setAddText(text), setError(null))}
            onSubmitEditing={add}
            placeholder={dialog.addPlaceholder}
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel={BOX_TEXTS.groupName}
            maxLength={GROUP_NAME_FIELD_MAX}
            autoFocus={dialog.groups.length === 0}
            error={error?.field === "add"}
            style={{ flex: 1 }}
          />
          <Button label={BOX_TEXTS.addGroup} disabled={busy} onPress={add} theme={theme} />
        </View>
        {error !== null ? <FieldLine text={error.text} error theme={theme} /> : null}
        {dialog.deleteHint !== null ? <FieldLine text={dialog.deleteHint} error={false} theme={theme} /> : null}
        <Actions>
          <Button label={dialog.cancel} onPress={close} theme={theme} />
          <Button kind="primary" label={dialog.confirm} disabled={busy} onPress={done} theme={theme} />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}
