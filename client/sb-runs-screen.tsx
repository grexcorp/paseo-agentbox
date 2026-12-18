import { useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Switch, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { copyText, Loading, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import { schedulesRpc } from "../shared/switchboard/rpc";
import {
  confirmSilent,
  removeSchedule,
  setPush,
  setSchedule,
  settingsDefinition,
  type MessagesChange,
  type Settings,
} from "../shared/switchboard/settings";
import { strongerColors } from "./colors";
import { CONNECTION_TEXTS } from "./connections-texts";
import { SB_SCHEDULES_KEY } from "./keys";
import { SETTINGS_TABS, useNav } from "./nav";
import { useJobStatus } from "./sb-job-reads";
import { phaseWorded } from "./sb-phase";
import { known } from "./sb-route-reads";
import {
  LOOK_WORDS,
  RUNS_TEXTS,
  runsView,
  TIDY_WORDS,
  type LookRow,
  type RunProject,
  type RunRow,
} from "./sb-runs-view";
import { useSettingsUpdater } from "./settings-store";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { SMALL_RADIUS } from "./shapes";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { typeScale } from "./type-scale";
import {
  AttentionCard,
  Button,
  Facts,
  FoldingSection,
  LearnMore,
  Notice,
  ProjectName,
  Prose,
  QUIET_INSET,
  StatusPill,
  SummaryLine,
  usePhone,
  WordSlot,
  type Fact,
} from "./visuals";

/*
 * The Scheduled runs tab: Switchboard's Schedules tab in the plugin's look. What it shows comes from the view model
 * (`client/sb-runs-view.ts`); every change is a function applied to the messages document as saved by then
 * (`shared/switchboard/settings.ts`), one write at a time, and every control that writes is locked while one runs or
 * while this plugin does not do the job. It acts only on a document that is ready; one that cannot be read is read again.
 */

const TITLE_TEXT = SETTINGS_TABS.find((tab) => tab.id === "runs")!.title;

export function SbRunsScreen(props: PluginSurfaceProps) {
  return <ScheduledRuns key={props.host.id} {...props} />;
}

/** The device's time zone: a schedule's times name their zone unless it is this one. */
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What every row of the tab needs. */
interface Shared {
  theme: PluginTheme;
  refs: ProjectRefs;
  /** A write runs, or the job is not here: nothing that writes can be pressed. */
  locked: boolean;
  write(change: (doc: Settings) => MessagesChange): void;
  copy(): void;
  openConnections(): void;
}

function ScheduledRuns({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const fetchSchedules = useRpc(schedulesRpc);
  const toast = useToast();
  const nav = useNav();
  const { refs } = useTabProjects(host.id);
  const [writing, setWriting] = useState(false);
  const running = useRef(false);
  const values = settings.status === "ready" ? (settings.values ?? null) : null;
  const jobStatus = useJobStatus(values, settings.status === "ready" ? (settings.revision ?? null) : null);
  const update = useSettingsUpdater<Settings>(settings);
  // The list is read again when the schedules set to tidy up here change, and on Refresh; never on a timer, since each
  // read runs Paseo's CLI (as Switchboard's tab).
  const ids = values === null ? "" : values.schedules.map((s) => s.scheduleId).join("\n");
  const list = useQuery({
    queryKey: [...SB_SCHEDULES_KEY, ids],
    queryFn: () => fetchSchedules({}),
    placeholderData: (previous) => previous,
  });
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;

  const header = (
    <View style={{ gap: 4, paddingHorizontal: 4 }}>
      <Text
        accessibilityRole="header"
        style={{
          color: theme.colors.foreground,
          fontSize: scale.title,
          lineHeight: scale.titleLine,
          fontWeight: "700",
        }}
      >
        {TITLE_TEXT}
      </Text>
      <Text style={{ color: quiet, fontSize: scale.base, lineHeight: scale.baseLine }}>{RUNS_TEXTS.intro}</Text>
    </View>
  );
  if (settings.status === "loading") return <Loading />;
  if (values === null) {
    // A document whose read failed, or that does not fit, is only read again here: never reset from this tab.
    return (
      <View style={{ gap: 14, marginTop: 8, marginBottom: 24 }}>
        {header}
        <AttentionCard theme={theme} lines="strong" tone="warning">
          <Notice text={RUNS_TEXTS.unreadSettings} theme={theme} />
          <View style={{ flexDirection: "row", paddingHorizontal: 16, paddingBottom: 12 }}>
            <Button label={RUNS_TEXTS.reload} onPress={() => void settings.reload()} theme={theme} />
          </View>
        </AttentionCard>
      </View>
    );
  }

  /** Writes one change at a time; says a refusal or a failed write in one toast. */
  const write = async (change: (doc: Settings) => MessagesChange) => {
    if (running.current) return;
    running.current = true;
    setWriting(true);
    // A refusal because the job is not here is said in the phase's words (MT1).
    const said = await updateChanged(update, phaseWorded(change, known(jobStatus)), SETTINGS_TEXTS.notSaved);
    running.current = false;
    setWriting(false);
    if (said !== null) toast.error(said);
  };
  const copy = () => {
    copyText(RUNS_TEXTS.sentence).then(
      () => toast.show(RUNS_TEXTS.copied),
      () => toast.error(RUNS_TEXTS.notCopied),
    );
  };
  const view = runsView({
    values,
    list: list.data ?? null,
    failed: list.isError ? (list.error instanceof Error ? list.error.message : RUNS_TEXTS.unreadSummary) : null,
    updatedAt: list.dataUpdatedAt > 0 ? list.dataUpdatedAt : null,
    now: new Date(),
    zone: deviceZone(),
    status: known(jobStatus),
  });
  const shared: Shared = {
    theme,
    refs,
    locked: writing || !view.active,
    write: (change) => void write(change),
    copy,
    openConnections: () => nav.openTab("connections"),
  };

  return (
    <View style={{ gap: 14, marginTop: 8, marginBottom: 24 }}>
      {header}
      {view.phase !== null ? (
        <AttentionCard theme={theme} lines="strong" tone="neutral">
          <SettingsRow label={view.phase}>
            {/* The Messages tab is the way on in every phase (`phaseView`). */}
            <Button
              kind="plain"
              label={CONNECTION_TEXTS.openIn("messages")}
              icon="ChevronRight"
              onPress={() => nav.openTab("messages")}
              theme={theme}
            />
          </SettingsRow>
        </AttentionCard>
      ) : null}
      <SummaryLine
        counts={view.counts}
        updated={view.updated}
        refreshing={list.isFetching}
        onRefresh={() => void list.refetch()}
        theme={theme}
      />
      {view.notices.map((notice) => (
        <AttentionCard key={notice.key} theme={theme} lines="strong" tone="warning">
          <Notice text={notice.text} theme={theme} />
        </AttentionCard>
      ))}
      {view.empty !== null ? (
        <AttentionCard theme={theme} lines="strong" tone="neutral">
          <SettingsRow label={view.empty} />
        </AttentionCard>
      ) : null}
      {view.looks.length > 0 ? (
        <Section title={RUNS_TEXTS.looksTitle} count={view.looks.length} theme={theme}>
          <AttentionCard theme={theme} lines="strong" tone="neutral">
            {view.looks.map((look) => (
              <LookLine key={look.key} look={look} listed={view.listed} {...shared} />
            ))}
          </AttentionCard>
        </Section>
      ) : null}
      {view.runs.length > 0 ? (
        <Section title={RUNS_TEXTS.listTitle} count={view.runs.length} theme={theme}>
          <AttentionCard theme={theme} lines="strong" tone="neutral">
            {view.runs.map((row) => (
              <RunLine key={row.id} row={row} {...shared} />
            ))}
          </AttentionCard>
        </Section>
      ) : null}
      <Steps theme={theme} copy={copy} />
    </View>
  );
}

/** A section of the tab with its count after its title, folded on this page only. */
function Section({
  title,
  count,
  theme,
  children,
}: {
  title: string;
  count: number;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <FoldingSection
      title={title}
      count={count}
      collapsed={collapsed}
      label={RUNS_TEXTS.sectionLabel(title, count)}
      onToggle={() => setCollapsed(!collapsed)}
      theme={theme}
    >
      {children}
    </FoldingSection>
  );
}

/** A row's second line: its project with its mark, then the rest of the hint. */
function HintLine({
  project,
  hint,
  refs,
  theme,
}: {
  project: RunProject | null;
  hint: string;
  refs: ProjectRefs;
  theme: PluginTheme;
}) {
  const scale = typeScale(theme.fontSize);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}>
      {project !== null ? <ProjectName project={project} refs={refs} theme={theme} /> : null}
      <Text
        style={{
          flexShrink: 1,
          color: strongerColors(theme.colors).quietText,
          fontSize: scale.small,
          lineHeight: scale.smallLine,
        }}
      >
        {project !== null ? `· ${hint}` : hint}
      </Text>
    </View>
  );
}

/** The More toggle of a row: More while closed, Less while open; `disabled` only as a slot's sizer. */
function MoreToggle({
  open,
  name,
  theme,
  disabled = false,
  onPress,
}: {
  open: boolean;
  name: string;
  theme: PluginTheme;
  disabled?: boolean;
  onPress(): void;
}) {
  return (
    <Button
      kind="plain"
      label={open ? RUNS_TEXTS.less : RUNS_TEXTS.more}
      icon={open ? "ChevronUp" : "ChevronDown"}
      expanded={open}
      disabled={disabled}
      accessibilityLabel={RUNS_TEXTS.moreLabel(name)}
      onPress={onPress}
      theme={theme}
    />
  );
}

/** A switch in the theme's accent, locked while it cannot be changed. */
function Toggle({
  on,
  label,
  disabled,
  theme,
  onChange,
}: {
  on: boolean;
  label: string;
  disabled: boolean;
  theme: PluginTheme;
  onChange(on: boolean): void;
}) {
  return (
    <Switch
      value={on}
      disabled={disabled}
      accessibilityLabel={label}
      trackColor={{ true: theme.colors.accent }}
      onValueChange={onChange}
    />
  );
}

/**
 * One schedule of Paseo's list: its name, its project and hint; at the right the slot of Waits for first run, the
 * switch's word, the switch and More. On a phone the text across the width, then the slot on a line of its own while
 * it has one (`waitSlot`: kept empty while it never ran, so switching Tidy up does not add or remove the line), then
 * the word, the switch and More at the right end.
 */
function RunLine({ row, theme, refs, locked, write, openConnections }: Shared & { row: RunRow }) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;
  const waitPill = <StatusPill tone="muted" label={RUNS_TEXTS.waitsFirstRun} theme={theme} />;
  const wait = (
    <WordSlot
      sizers={[waitPill]}
      shown={row.wait === "pill" ? waitPill : null}
      align={phone ? "flex-start" : "flex-end"}
    />
  );
  const word = (text: string) => (
    <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{text}</Text>
  );
  const facts: Fact[] = [
    { label: RUNS_TEXTS.facts.nextRun, value: row.more.nextRun },
    row.more.project === null
      ? { label: RUNS_TEXTS.facts.project, value: RUNS_TEXTS.noProject }
      : {
          label: RUNS_TEXTS.facts.project,
          value: <ProjectName project={row.more.project} refs={refs} theme={theme} value />,
          spoken: row.more.project.name,
        },
    row.more.setUpBy.jump
      ? {
          label: RUNS_TEXTS.facts.setUpBy,
          value: row.more.setUpBy.text,
          jump: { label: CONNECTION_TEXTS.openIn("connections"), onPress: openConnections },
        }
      : { label: RUNS_TEXTS.facts.setUpBy, value: row.more.setUpBy.text },
  ];
  if (row.more.firstRun !== null) facts.push({ label: RUNS_TEXTS.facts.firstRun, value: row.more.firstRun });
  if (row.more.remind !== null) facts.push({ label: RUNS_TEXTS.facts.remind, value: row.more.remind });
  const push = row.more.push;
  if (push !== null) {
    facts.push({
      label: RUNS_TEXTS.facts.push,
      value: push.text,
      action: (
        <Toggle
          on={push.on}
          label={RUNS_TEXTS.pushLabel}
          disabled={locked}
          theme={theme}
          onChange={(on) => write((doc) => setPush(doc, { id: row.id, agent: row.agent }, on))}
        />
      ),
    });
  }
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
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: phone ? "100%" : scale.px(140), gap: 3 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>
            {row.name}
          </Text>
          <HintLine project={row.project} hint={row.hint} refs={refs} theme={theme} />
        </View>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "flex-end",
            columnGap: 8,
            rowGap: 8,
            marginLeft: "auto",
            ...(phone ? { width: "100%" } : {}),
          }}
        >
          {phone ? row.wait === "none" ? null : <View style={{ width: "100%" }}>{wait}</View> : wait}
          <WordSlot sizers={TIDY_WORDS.map((w) => word(w))} shown={word(row.tidy.word)} align="flex-end" />
          <Toggle
            on={row.tidy.on}
            label={RUNS_TEXTS.tidy.label(row.name)}
            disabled={row.tidy.locked || locked}
            theme={theme}
            onChange={(on) => write((doc) => setSchedule(doc, row.id, on, new Date()))}
          />
          <MoreToggle open={open} name={row.name} theme={theme} onPress={() => setOpen(!open)} />
        </View>
      </View>
      {open ? (
        <View style={{ paddingBottom: 2 }}>
          <Facts facts={facts} lines="strong" theme={theme} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * One row of Needs a look: its name, its project and last run, the question, and what to do about it (Copy the
 * Sentence, Remove); at the right its pill, in a slot as wide as the widest, and More where the question has more.
 */
function LookLine({
  look,
  listed,
  theme,
  refs,
  locked,
  write,
  copy,
}: Shared & { look: LookRow; listed: readonly string[] }) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const scale = typeScale(theme.fontSize);
  const pill = <StatusPill tone={look.pill.tone} label={look.pill.word} theme={theme} />;
  const sizers = LOOK_WORDS.map((word) => <StatusPill key={word} tone="muted" label={word} theme={theme} />);
  // The room of More on a row without one: its two words as sizers, which cannot be pressed or focused.
  const room = (opened: boolean) => (
    <MoreToggle disabled open={opened} name={look.title} theme={theme} onPress={() => undefined} />
  );
  const silent = look.silent;
  const scheduleId = look.scheduleId;
  return (
    <View>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "flex-start",
          columnGap: 12,
          rowGap: 10,
          paddingHorizontal: 16,
          paddingVertical: 12,
          minHeight: 56,
        }}
      >
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: phone ? "100%" : scale.px(200), gap: 3 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: scale.base, fontWeight: "600" }}>
            {look.title}
          </Text>
          {look.hint !== null ? <HintLine project={look.project} hint={look.hint} refs={refs} theme={theme} /> : null}
          <Text
            style={{
              marginTop: 4,
              color: theme.colors.foreground,
              fontSize: scale.smallPlus,
              lineHeight: scale.px(19),
            }}
          >
            {look.text}
          </Text>
          {silent !== null ? (
            <View style={{ flexDirection: "row", marginTop: 8 }}>
              <Button label={RUNS_TEXTS.copy} icon="Copy" onPress={copy} theme={theme} />
            </View>
          ) : null}
          {look.kind === "gone" ? (
            <View style={{ flexDirection: "row", marginTop: 8, marginLeft: -QUIET_INSET }}>
              <Button
                kind="redText"
                label={RUNS_TEXTS.look.remove}
                disabled={locked}
                onPress={() => write((doc) => removeSchedule(doc, scheduleId))}
                theme={theme}
              />
            </View>
          ) : null}
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            marginLeft: "auto",
            ...(phone ? { width: "100%" } : {}),
          }}
        >
          <View style={phone ? { marginRight: "auto" } : {}}>
            <WordSlot sizers={sizers} shown={pill} align={phone ? "flex-start" : "flex-end"} />
          </View>
          {silent !== null ? (
            <MoreToggle open={open} name={look.title} theme={theme} onPress={() => setOpen(!open)} />
          ) : (
            <WordSlot sizers={[room(false), room(true)]} shown={null} align="flex-end" />
          )}
        </View>
      </View>
      {open && silent !== null ? (
        <View style={{ paddingBottom: 2 }}>
          <Facts
            facts={[
              { label: RUNS_TEXTS.facts.sentence, value: <Sentence theme={theme} />, spoken: RUNS_TEXTS.sentence },
              {
                label: RUNS_TEXTS.facts.confirm,
                value: RUNS_TEXTS.look.confirmHint,
                action: (
                  <Button
                    label={RUNS_TEXTS.look.hide}
                    disabled={locked}
                    onPress={() => write((doc) => confirmSilent(doc, scheduleId, silent.lastRunAt, listed))}
                    theme={theme}
                  />
                ),
              },
            ]}
            lines="strong"
            theme={theme}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The sentence for silent runs, set apart as text to copy. */
function Sentence({ theme }: { theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View
      style={{
        flexShrink: 1,
        borderRadius: SMALL_RADIUS.chip,
        backgroundColor: theme.colors.surface2,
        paddingHorizontal: 12,
        paddingVertical: 8,
      }}
    >
      <Text
        selectable
        style={{
          color: theme.colors.foreground,
          fontSize: scale.small,
          lineHeight: scale.smallLine,
          fontFamily: "monospace",
        }}
      >
        {RUNS_TEXTS.sentence}
      </Text>
    </View>
  );
}

/** How to set up a schedule: what it is in one line, the three steps and the details behind Learn More. */
function Steps({ theme, copy }: { theme: PluginTheme; copy(): void }) {
  const { steps } = RUNS_TEXTS;
  return (
    <AttentionCard theme={theme} lines="strong" tone="neutral">
      <SettingsRow label={steps.title} hint={steps.hint} />
      <LearnMore theme={theme}>
        <Prose key="step1" title={`1. ${steps.lines[0]}`} lines={[steps.silentNote]} theme={theme}>
          <Sentence theme={theme} />
          <View style={{ flexDirection: "row" }}>
            <Button label={RUNS_TEXTS.copy} icon="Copy" onPress={copy} theme={theme} />
          </View>
        </Prose>
        <Prose key="step2" title={`2. ${steps.lines[1]}`} lines={[steps.archiveNote]} theme={theme} />
        <Prose key="step3" title={`3. ${steps.lines[2]}`} lines={[RUNS_TEXTS.info]} theme={theme} />
      </LearnMore>
    </AttentionCard>
  );
}
