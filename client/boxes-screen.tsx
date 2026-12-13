import { useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  openExternalUrl,
  useRpc,
  useSettings,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import { Modal, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { BoxAction, BoxActionAnswer } from "../shared/box-actions";
import { boxGroupsDefinition, deleteGroup, EMPTY_GROUPS, GROUP_NAME_MAX, type BoxGroups } from "../shared/box-groups";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { claudeSettingsDefinition, type ClaudeSettings } from "../shared/claude-settings";
import { boxActionRpc, statusRpc } from "../shared/rpc";
import { useBoxList } from "./box-list";
import { addCheck, clearGroupsDialog, doneCheck, editGroupsDialog, moveCheck, moveDialog, writeGroups, type GroupsChange, type MoveChoice } from "./box-groups-view";
import { BOX_TEXTS } from "./boxes-texts";
import { collapsedIn, setCollapsed } from "./collapsed";
import { strongerColors } from "./colors";
import {
  boxesView,
  changeDialog,
  claudeProjectView,
  deleteDialog,
  newBoxCheck,
  NO_TAB_STATE,
  openPreview,
  refusalOf,
  setUpDialog,
  vaultView,
  type BoxesAnswer,
  type BoxesView,
  type BoxRow,
  type CallRefusal,
  type ChangeDialog,
  type SetUpDialog,
  type GroupsState,
  type Section,
  type TabProject,
  type TabRequest,
  type TabState,
} from "./boxes-view";
import { useClaudeStatus } from "./claude-screen";
import { BOXES_KEY, CLAUDE_STATUS_KEY, STATUS_KEY, statusKey } from "./keys";
import { deviceSettings, type DeviceSettings } from "./nav";
import { useSettingsUpdater } from "./settings-store";
import { useTabProjects } from "./tab-projects";
import {
  AttentionCard,
  BASE,
  BASE_LINE,
  Button,
  Choice,
  Facts,
  FoldingSection,
  Meter,
  Notice,
  RowNotice,
  SMALL,
  SMALL_LINE,
  StateLine,
  StatusPill,
} from "./visuals";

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
  | { kind: "change"; dialog: ChangeDialog }
  | { kind: "new" }
  | { kind: "move"; group: string; title: string }
  | { kind: "groups" }
  | { kind: "clearGroups" }
  | null;

const NOTICE_LABELS = { details: BOX_TEXTS.details, hide: BOX_TEXTS.hideDetails, dismiss: BOX_TEXTS.dismiss };

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V | null): Map<K, V> {
  const next = new Map(map);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}

function Boxes({ theme, host }: PluginSurfaceProps) {
  const queryClient = useQueryClient();
  const act = useRpc(boxActionRpc);
  const [tab, setTab] = useState<TabState>(NO_TAB_STATE);
  const [dialog, setDialog] = useState<Dialog>(null);
  const tabNow = useRef(tab);
  tabNow.current = tab;
  const calls = useRef(0);
  const { query: boxes, answer } = useBoxList(tabNow);
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const groupSettings = useSettings(boxGroupsDefinition);
  const updateGroups = useSettingsUpdater<BoxGroups>(groupSettings);
  const device = useSettings(deviceSettings);
  const updateDevice = useSettingsUpdater<DeviceSettings>(device);
  const toast = useToast();
  const claudeStatus = useClaudeStatus();
  const projects = useTabProjects(host.id);

  const now = Date.now();
  const saved: BoxGroups | null = groupSettings.status === "ready" ? (groupSettings.values ?? EMPTY_GROUPS) : null;
  const groups: GroupsState = {
    saved: groupSettings.status === "invalid" || groupSettings.status === "error" ? "unreadable" : saved,
    collapsed: device.status === "ready" && device.values ? collapsedIn(device.values.collapsedGroups, host.id) : new Set(),
  };
  const view = boxesView(projects, answer, now, tab, groups);
  const settings = claudeSettings.status === "ready" && claudeSettings.values ? claudeSettings.values : null;
  const usage = claudeStatus.data ?? null;
  const shared: Shared = { theme, settings, usage, now: usage?.now ?? now };

  /** The one place an action is sent: a request the view model made, nothing else. */
  async function send(request: TabRequest) {
    const name = request.name;
    const action: BoxAction = request.action;
    setTab((t) => ({ ...t, pending: withEntry(t.pending, name, action), refusals: withEntry<string, CallRefusal>(t.refusals, name, null) }));
    let result: BoxActionAnswer | Error;
    try {
      result = await act(request);
    } catch (error) {
      result = error instanceof Error ? error : new Error(String(error));
    }
    const refusal = refusalOf(result, ++calls.current);
    // The job is in the next read; until it is, the row says the action is under way.
    if (refusal === null) await queryClient.refetchQueries({ queryKey: BOXES_KEY }).catch(() => undefined);
    setTab((t) => ({ ...t, pending: withEntry(t.pending, name, null), refusals: withEntry(t.refusals, name, refusal) }));
  }
  const dismiss = (key: string) => setTab((t) => ({ ...t, dismissed: new Set([...t.dismissed, key]) }));
  const rowProps = { shared, send: (r: TabRequest) => void send(r), ask: setDialog, dismiss };
  /** Writes a change of the groups to the groups as saved by then; says so when it could not, or changed nothing. */
  const changeGroups = (change: GroupsChange) => {
    if (saved === null) return;
    void writeGroups(saved, change, updateGroups).then((message) => (message === null ? undefined : toast.error(message)));
  };
  const toggle = (section: Section) => {
    if (section.id === null) return;
    const id = section.id;
    void updateDevice((values) => ({ ...values, collapsedGroups: setCollapsed(values.collapsedGroups, host.id, id, !section.collapsed) }));
  };

  return (
    <>
      <TopLine
        theme={theme}
        view={view}
        loading={answer === "loading"}
        refreshing={boxes.isFetching}
        onRefresh={() => {
          void boxes.refetch();
          void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
          void queryClient.invalidateQueries({ queryKey: CLAUDE_STATUS_KEY });
        }}
        onNew={() => setDialog({ kind: "new" })}
        onGroups={() => setDialog({ kind: "groups" })}
      />
      {view.groupsNotice !== null ? <GroupsNotice notice={view.groupsNotice} theme={theme} onClear={() => setDialog({ kind: "clearGroups" })} /> : null}
      {view.sections.map((section) => (
        <ListSection key={section.id ?? section.title} section={section} theme={theme} onToggle={() => toggle(section)}>
          {section.rows.map((row) => (
            <Row key={row.key} row={row} {...rowProps} />
          ))}
        </ListSection>
      ))}
      {dialog?.kind === "setUp" ? <SetUpModal name={dialog.name} theme={theme} close={() => setDialog(null)} send={rowProps.send} /> : null}
      {dialog?.kind === "change" ? <ConfirmModal dialog={dialog.dialog} theme={theme} close={() => setDialog(null)} send={rowProps.send} /> : null}
      {dialog?.kind === "delete" ? <DeleteModal key={dialog.name} name={dialog.name} theme={theme} close={() => setDialog(null)} send={rowProps.send} /> : null}
      {dialog?.kind === "new" ? (
        <NewBoxModal projects={projects} answer={answer} tab={tab} theme={theme} close={() => setDialog(null)} send={rowProps.send} />
      ) : null}
      {dialog?.kind === "move" && saved !== null ? (
        <MoveModal key={dialog.group} saved={saved} group={dialog.group} title={dialog.title} theme={theme} close={() => setDialog(null)} apply={changeGroups} />
      ) : null}
      {dialog?.kind === "clearGroups" ? (
        <ClearGroupsModal
          theme={theme}
          close={() => setDialog(null)}
          clear={() => void groupSettings.reset().then((ok) => (ok ? undefined : toast.error(BOX_TEXTS.groupsNotSaved)))}
        />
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
  const quiet = { color: strongerColors(theme.colors).quietText, fontSize: SMALL + 1 };
  // One piece: without a box overview the note replaces the counts, never the buttons.
  return (
    <View style={{ gap: 6, marginTop: 8, marginBottom: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 18, rowGap: 8, paddingHorizontal: 4 }}>
        {view.note === null ? (
          <>
            <Text style={{ ...quiet, color: theme.colors.foreground }}>{loading ? BOX_TEXTS.loading : view.counts}</Text>
            {view.updated !== null ? <Text style={quiet}>{view.updated}</Text> : null}
            <Pressable accessibilityRole="button" disabled={refreshing} onPress={onRefresh}>
              <Text style={{ ...quiet, textDecorationLine: "underline" }}>{refreshing ? BOX_TEXTS.refreshing : BOX_TEXTS.refresh}</Text>
            </Pressable>
          </>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" }}>
          {view.groupsButton !== null ? <Button kind="plain" label={view.groupsButton} onPress={onGroups} theme={theme} /> : null}
          {view.canCreate ? <Button label={BOX_TEXTS.newBox} onPress={onNew} theme={theme} /> : null}
        </View>
      </View>
      {view.note !== null ? (
        <SettingsSection title={BOX_TEXTS.tab}>
          <AttentionCard theme={theme} tone="neutral" strongLines>
            <SettingsRow label={view.note} hint={BOX_TEXTS.noOverviewHint} />
          </AttentionCard>
        </SettingsSection>
      ) : null}
      {view.skipped !== null ? <Text style={{ ...quiet, fontSize: SMALL, paddingHorizontal: 4 }}>{view.skipped}</Text> : null}
    </View>
  );
}

/** Saved groups that cannot be read: one quiet sentence, and the one way out, Clear Groups. */
function GroupsNotice({ notice, theme, onClear }: { notice: NonNullable<BoxesView["groupsNotice"]>; theme: PluginTheme; onClear(): void }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6, paddingHorizontal: 4, marginBottom: 10 }}>
      <Text style={{ color: strongerColors(theme.colors).quietText, fontSize: SMALL, lineHeight: SMALL_LINE, flexShrink: 1 }}>{notice.text}</Text>
      <Button kind="plain" label={notice.clear} onPress={onClear} theme={theme} />
    </View>
  );
}

/**
 * A section of the list: without groups a plain section ("Projects", "Other boxes"), with groups a
 * folding one with its count. Its rows in one card, or what it says without rows.
 */
function ListSection({ section, theme, onToggle, children }: { section: Section; theme: PluginTheme; onToggle(): void; children: ReactNode }) {
  const body =
    section.rows.length > 0 ? (
      <AttentionCard theme={theme} tone="neutral" strongLines>
        {children}
      </AttentionCard>
    ) : section.empty !== null ? (
      <AttentionCard theme={theme} tone="neutral" strongLines>
        <SettingsRow label={section.empty.label} hint={section.empty.hint ?? undefined} />
      </AttentionCard>
    ) : null;
  if (body === null) return null;
  if (section.id === null || section.count === null) return <SettingsSection title={section.title}>{body}</SettingsSection>;
  return (
    <FoldingSection
      title={section.title}
      count={section.count}
      collapsed={section.collapsed}
      label={BOX_TEXTS.showGroup(section.title, section.count)}
      onToggle={onToggle}
      theme={theme}
    >
      {body}
    </FoldingSection>
  );
}

/** One project or box: title and state, Preview, the one main button and More; its notices; More's content. */
function Row({
  row,
  shared,
  send,
  ask,
  dismiss,
}: {
  row: BoxRow;
  shared: Shared;
  send(request: TabRequest): void;
  ask(dialog: Dialog): void;
  dismiss(key: string): void;
}) {
  const { theme } = shared;
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const { quietText, line: lineColor } = strongerColors(theme.colors);
  const line = { borderTopWidth: 1, borderTopColor: lineColor };
  const name = row.name;
  const group = row.group;
  const choices = row.more.choices;
  /** A select's choice opens the view model's dialog for it; the current value, or one it refuses, opens none. */
  const choose = (change: ChangeDialog | null) => (change === null ? undefined : ask({ kind: "change", dialog: change }));
  return (
    <View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 10, paddingHorizontal: 16, paddingVertical: 12, minHeight: 56 }}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, gap: 3 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{row.title}</Text>
          {row.state !== null || row.hint !== null ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10 }}>
              {row.state !== null ? <StateLine word={row.state.word} dot={row.state.dot} theme={theme} /> : null}
              {row.hint !== null ? <Text style={{ color: quietText, fontSize: SMALL, lineHeight: SMALL_LINE }}>{row.hint}</Text> : null}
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
              onPress={() => openPreview(row.preview, openExternalUrl)?.catch(() => toast.error(BOX_TEXTS.previewFailed))}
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
            label={BOX_TEXTS.more}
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
      {open ? (
        <View style={{ ...line, backgroundColor: theme.colors.surface0 }}>
          {row.projectId !== null ? (
            <ProjectFacts projectId={row.projectId} facts={row.more.facts} {...shared} />
          ) : (
            <Facts facts={row.more.facts} theme={theme} />
          )}
          {choices !== null ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
              <AttentionCard theme={theme} tone="neutral" strongLines>
                <SettingsSelect
                  label={choices.profile.label}
                  hint={choices.profile.hint ?? undefined}
                  value={choices.profile.value}
                  options={choices.profile.options}
                  disabled={choices.profile.disabled}
                  onValueChange={(value) => choose(changeDialog(row, "profile", value))}
                />
              </AttentionCard>
              {choices.note !== null ? <Text style={{ color: quietText, fontSize: SMALL, lineHeight: SMALL_LINE }}>{choices.note}</Text> : null}
              <View style={{ flexDirection: "row" }}>
                <Button
                  kind="plain"
                  label={BOX_TEXTS.advanced}
                  icon={advanced ? "ChevronUp" : "ChevronDown"}
                  expanded={advanced}
                  onPress={() => setAdvanced(!advanced)}
                  theme={theme}
                />
              </View>
              {advanced ? (
                <AttentionCard theme={theme} tone="neutral" strongLines>
                  <SettingsSelect
                    label={choices.memory.label}
                    hint={choices.memory.hint ?? undefined}
                    value={choices.memory.value}
                    options={choices.memory.options}
                    disabled={choices.memory.disabled}
                    onValueChange={(value) => choose(changeDialog(row, "memory", value))}
                  />
                </AttentionCard>
              ) : null}
            </View>
          ) : null}
          {row.move !== null || row.more.setUp !== null || row.more.remove !== null || row.more.sharedNote !== null ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                {row.move !== null && group !== null ? (
                  <Button label={row.move} onPress={() => ask({ kind: "move", group, title: row.title })} theme={theme} />
                ) : null}
                {row.more.setUp !== null && name !== null ? (
                  <Button label={row.more.setUp.label} disabled={row.more.setUp.disabled} onPress={() => ask({ kind: "setUp", name })} theme={theme} />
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
                {row.more.sharedNote !== null ? <Text style={{ color: quietText, fontSize: SMALL }}>{row.more.sharedNote}</Text> : null}
              </View>
              {row.more.setUpLine !== null ? (
                <Text style={{ color: quietText, fontSize: SMALL, lineHeight: SMALL_LINE }}>{row.more.setUpLine}</Text>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** More's facts, for a project with its Agent Vault services and Claude account, read only while More is open. */
function ProjectFacts({ projectId, facts, theme, settings, usage, now }: Shared & { projectId: string; facts: BoxRow["more"]["facts"] }) {
  const getStatus = useRpc(statusRpc);
  const status = useQuery({
    queryKey: statusKey(projectId),
    queryFn: () => getStatus({ projectId }),
    refetchInterval: 60_000,
  });
  const vault = vaultView(status.data, status.isError ? (status.error as Error) : null);
  const claude = claudeProjectView(settings, usage, projectId, now);
  const all: Array<{ label: string; value: string; after?: ReactNode }> = [...facts, { label: BOX_TEXTS.facts.services, value: vault.line }];
  if (claude?.kind === "none") all.push({ label: BOX_TEXTS.facts.claude, value: claude.text });
  if (claude?.kind === "account") {
    all.push({
      label: BOX_TEXTS.facts.claude,
      value: `${claude.title} · ${claude.how}`,
      after: <StatusPill tone={claude.pill.tone} label={claude.pill.word} theme={theme} />,
    });
  }
  return (
    <>
      <Facts facts={all} theme={theme} />
      {vault.dropped !== null ? <Notice text={vault.dropped} theme={theme} /> : null}
      {claude?.kind === "account"
        ? claude.meters.map((m) => <Meter key={m.label} label={m.label} percent={m.percent} line={m.line} tone={m.tone} theme={theme} />)
        : null}
      {claude?.kind === "account" && claude.notice !== null ? <Notice text={claude.notice.text} tone={claude.notice.tone} theme={theme} /> : null}
    </>
  );
}

/** Cancel first, then the verb. */
function Actions({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>{children}</View>;
}

function Body({ text, theme }: { text: string; theme: PluginTheme }) {
  return <Text style={{ color: theme.colors.foreground, fontSize: BASE, lineHeight: BASE_LINE }}>{text}</Text>;
}

interface ModalProps {
  theme: PluginTheme;
  close(): void;
  send(request: TabRequest): void;
}

function SetUpModal({ name, ...props }: ModalProps & { name: string }) {
  const dialog = setUpDialog(name);
  return dialog === null ? null : <ConfirmModal dialog={dialog} {...props} />;
}

/** Set Up Again, or a profile or memory change: what happens, then Cancel or the verb; sends the request of the dialog shown. */
function ConfirmModal({ dialog, theme, close, send }: ModalProps & { dialog: SetUpDialog | ChangeDialog }) {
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

function DeleteModal({ name, theme, close, send }: ModalProps & { name: string }) {
  const [withData, setWithData] = useState(false);
  const dialog = deleteDialog(name, withData);
  if (dialog === null) return null;
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.text} theme={theme} />
        <SettingsCard>
          <SettingsSwitch label={dialog.option} hint={dialog.optionHint} value={withData} onValueChange={setWithData} />
        </SettingsCard>
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="danger"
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

/** A one-line text field of the dialogs, outlined in the danger color while what it holds is refused. */
function fieldStyle(theme: PluginTheme, error: boolean) {
  return {
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: error ? theme.colors.statusDanger : theme.colors.border,
    backgroundColor: theme.colors.surface1,
    color: theme.colors.foreground,
    paddingHorizontal: 12,
    fontSize: BASE,
  };
}

/** A sentence under a field: what is wrong in the danger color, else a quiet hint. */
function FieldLine({ text, error, theme }: { text: string; error: boolean; theme: PluginTheme }) {
  return <Text style={{ color: error ? theme.colors.statusDanger : strongerColors(theme.colors).quietText, fontSize: SMALL, lineHeight: SMALL_LINE }}>{text}</Text>;
}

function NewBoxModal({ projects, answer, tab, theme, close, send }: ModalProps & { projects: readonly TabProject[]; answer: BoxesAnswer; tab: TabState }) {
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
          <TextInput
            value={value}
            onChangeText={setValue}
            onSubmitEditing={create}
            placeholder={BOX_TEXTS.namePlaceholder}
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel={BOX_TEXTS.nameLabel}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            style={fieldStyle(theme, check.error)}
          />
          <FieldLine text={check.message} error={check.error} theme={theme} />
        </View>
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button kind="primary" label={BOX_TEXTS.create} disabled={check.request === null} onPress={create} theme={theme} />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}

/** Asks before the saved groups that cannot be read are cleared; the boxes do not change. */
function ClearGroupsModal({ theme, close, clear }: { theme: PluginTheme; close(): void; clear(): void }) {
  const dialog = clearGroupsDialog();
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.text} theme={theme} />
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button
            kind="danger"
            label={dialog.confirm}
            onPress={() => {
              close();
              clear();
            }}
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
  /** Writes a change to the groups as saved by then. */
  apply(change: GroupsChange): void;
}

/** Move a row to a group, to none, or to a new group named here. Only the list changes, never the box. */
function MoveModal({ saved, group, title, theme, close, apply }: GroupsModalProps & { group: string; title: string }) {
  const dialog = moveDialog(saved, { title, group });
  const [choice, setChoice] = useState<string | null | "new">(dialog.current);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const move = () => {
    const picked: MoveChoice = choice === "new" ? { kind: "new", name } : { kind: "group", id: choice };
    const check = moveCheck(saved, group, picked);
    if (check.change === null) return setError(check.error);
    close();
    apply(check.change);
  };
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <View accessibilityRole="radiogroup" style={{ gap: 2 }}>
          {dialog.choices.map((c) => (
            <Choice key={c.id ?? "none"} label={c.label} chosen={choice === c.id} onChoose={() => (setChoice(c.id), setError(null))} theme={theme} />
          ))}
          <Choice label={dialog.newChoice} chosen={choice === "new"} onChoose={() => (setChoice("new"), setError(null))} theme={theme}>
            <TextInput
              value={name}
              onChangeText={(text) => (setName(text), setError(null))}
              onFocus={() => setChoice("new")}
              onSubmitEditing={move}
              placeholder={dialog.newPlaceholder}
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel={BOX_TEXTS.groupName}
              maxLength={GROUP_NAME_MAX}
              style={{ ...fieldStyle(theme, error !== null && choice === "new"), flex: 1, minWidth: 120 }}
            />
          </Choice>
        </View>
        {error !== null ? <FieldLine text={error} error theme={theme} /> : null}
        <FieldLine text={dialog.hint} error={false} theme={theme} />
        <Actions>
          <Button label={BOX_TEXTS.cancel} onPress={close} theme={theme} />
          <Button kind="primary" label={dialog.confirm} onPress={move} theme={theme} />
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
  const add = () => {
    const check = addCheck(saved, addText);
    if (check.change === null) return setError({ text: check.error ?? "", field: "add" });
    apply(check.change);
    setAddText("");
    setError(null);
  };
  const done = () => {
    const check = doneCheck(saved, drafts, addText);
    if (check.change === null) return setError({ text: check.error ?? "", field: check.field });
    close();
    apply(check.change);
  };
  return (
    <Modal title={dialog.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={dialog.intro} theme={theme} />
        {dialog.groups.length > 0 ? (
          <View style={{ gap: 8 }}>
            {dialog.groups.map((g) => (
              <View key={g.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <TextInput
                  value={drafts.get(g.id) ?? g.name}
                  onChangeText={(text) => (setDrafts(new Map(drafts).set(g.id, text)), setError(null))}
                  accessibilityLabel={BOX_TEXTS.groupName}
                  maxLength={GROUP_NAME_MAX}
                  style={{ ...fieldStyle(theme, error?.field === g.id), flex: 1 }}
                />
                <Button
                  kind="redText"
                  label={BOX_TEXTS.deleteGroup}
                  accessibilityLabel={BOX_TEXTS.deleteGroupLabel(g.name)}
                  onPress={() => apply((latest) => deleteGroup(latest, g.id))}
                  theme={theme}
                />
              </View>
            ))}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <TextInput
            value={addText}
            onChangeText={(text) => (setAddText(text), setError(null))}
            onSubmitEditing={add}
            placeholder={dialog.addPlaceholder}
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel={BOX_TEXTS.groupName}
            maxLength={GROUP_NAME_MAX}
            autoFocus={dialog.groups.length === 0}
            style={{ ...fieldStyle(theme, error?.field === "add"), flex: 1 }}
          />
          <Button label={BOX_TEXTS.addGroup} onPress={add} theme={theme} />
        </View>
        {error !== null ? <FieldLine text={error.text} error theme={theme} /> : null}
        {dialog.deleteHint !== null ? <FieldLine text={dialog.deleteHint} error={false} theme={theme} /> : null}
        <Actions>
          <Button label={dialog.cancel} onPress={close} theme={theme} />
          <Button kind="primary" label={dialog.confirm} onPress={done} theme={theme} />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}
