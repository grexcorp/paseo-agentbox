import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsRow } from "@getpaseo/plugin/client/ui";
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
import { CONNECTION_TEXTS } from "./connections-texts";
import { useCopy } from "./copy";
import { SB_SCHEDULES_KEY } from "./keys";
import { List, ReadingSection, RowMore, Section, type ListRow, type RowAction, type RowLine } from "./list";
import { useNav } from "./nav";
import { readAgainHead, useReadAgain } from "./read-again";
import { useJobStatus } from "./sb-job-reads";
import { phaseWorded } from "./sb-phase";
import { loaded } from "./known";
import { dotsHeld, RUNS_TEXTS, runsView, type LookRow, type RunRow } from "./sb-runs-view";
import { useSettingsUpdater } from "./settings-store";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { CORNERS } from "./edges";
import { SPACE } from "./shapes";
import { deviceZone } from "./clock";
import { SAVE_TEXTS } from "./ui-texts";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { Words } from "./words";
import { AttentionCard, Button, Facts, Notice, ProjectName, Prose, Toggle, type Fact } from "./visuals";

/*
 * The Scheduled runs tab: Switchboard's Schedules tab in the plugin's look. What it shows comes from the view model
 * (`client/sb-runs-view.ts`); every change is a function applied to the messages document as saved by then
 * (`shared/switchboard/settings.ts`), one write at a time, and every control that writes is locked while one runs or
 * while this plugin does not do the job. What became of a write stands in the row it was asked for in. It acts only on a
 * document that is ready; one that cannot be read is read again.
 */

export function SbRunsScreen(props: PluginSurfaceProps) {
  return <ScheduledRuns key={props.host.id} {...props} />;
}

/** What Check Again reads again: Paseo's schedules, whatever is set to tidy up. */
const RUNS_KEYS = [SB_SCHEDULES_KEY];

/** The schedules while they are read for the first time. */
const GREY = { rows: 3, lines: "strong" } as const;

/** What every row of the tab needs. */
interface Shared {
  theme: PluginTheme;
  refs: ProjectRefs;
  /** A write runs, or the job is not here: nothing that writes can be pressed. */
  locked: boolean;
  /** Writes a change asked for in the row `key`, which says that it runs and why it failed. */
  write(key: string, change: (doc: Settings) => MessagesChange): void;
  copy(): void;
  /** Every schedule ID Paseo lists now, for Hide Question. */
  listed: readonly string[];
  openConnections(): void;
}

function ScheduledRuns({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const fetchSchedules = useRpc(schedulesRpc);
  const copyText = useCopy();
  const nav = useNav();
  const { refs } = useTabProjects(host.id);
  // The row whose write runs, and why the last one asked for in a row failed.
  const [writing, setWriting] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const running = useRef(false);
  /** Whether the steps are shown, once someone chose; until then only while Paseo lists no schedule. */
  const [explained, setExplained] = useState<boolean | null>(null);
  const again = useReadAgain(RUNS_KEYS);
  const document = loaded(settings);
  const jobStatus = useJobStatus(document, settings.status === "ready" ? (settings.revision ?? null) : null);
  const update = useSettingsUpdater<Settings>(settings);
  // The list is read again when the schedules set to tidy up here change, and on Check Again; never on a timer, since each
  // read runs Paseo's CLI (as Switchboard's tab).
  const ids = document.state === "read" ? document.value.schedules.map((s) => s.scheduleId).join("\n") : "";
  const list = useQuery({
    queryKey: [...SB_SCHEDULES_KEY, ids],
    queryFn: () => fetchSchedules({}),
    placeholderData: (previous) => previous,
  });

  if (document.state === "reading") return <ReadingSection title={RUNS_TEXTS.listTitle} {...GREY} theme={theme} />;
  if (document.state === "failed") {
    // A document whose read failed, or that does not fit, is only read again here: never reset from this tab.
    return (
      <View style={{ marginBottom: SPACE.xl }}>
        <AttentionCard theme={theme} lines="strong">
          <Notice text={RUNS_TEXTS.unreadSettings} theme={theme} />
          <View style={{ flexDirection: "row", paddingHorizontal: SPACE.l, paddingBottom: SPACE.m }}>
            <Button label={RUNS_TEXTS.reload} onPress={() => void settings.reload()} theme={theme} />
          </View>
        </AttentionCard>
      </View>
    );
  }
  const values = document.value;

  /** Writes one change at a time; a refusal or a failed write is said under the row `key`. */
  const write = async (key: string, change: (doc: Settings) => MessagesChange) => {
    if (running.current) return;
    running.current = true;
    setWriting(key);
    setFailed(null);
    // A refusal because the job is not here is said in the phase's words (MT1).
    const said = await updateChanged(update, phaseWorded(change, jobStatus), SETTINGS_TEXTS.notSaved);
    running.current = false;
    setWriting(null);
    if (said !== null) setFailed({ key, text: said });
  };
  /** A row with what becomes of a write asked for in it: that it runs in its line, and under it why it failed. */
  const answered = (row: ListRow): ListRow => ({
    ...row,
    line: writing === row.key ? { state: { word: SAVE_TEXTS.saving, dot: "busy" } } : row.line,
    notes:
      failed?.key === row.key
        ? [{ key: "failed", tone: "danger", text: failed.text, onDismiss: () => setFailed(null) }]
        : [],
  });
  const copy = () => copyText(RUNS_TEXTS.sentence, RUNS_TEXTS.copied, RUNS_TEXTS.notCopied);
  const view = runsView({
    values,
    list: list.data ?? null,
    failed: list.isError ? (list.error instanceof Error ? list.error.message : RUNS_TEXTS.unreadSummary) : null,
    now: new Date(),
    zone: deviceZone(),
    status: jobStatus,
  });
  const shared: Shared = {
    theme,
    refs,
    locked: writing !== null || !view.active,
    write: (key, change) => void write(key, change),
    copy,
    listed: view.listed,
    openConnections: () => nav.openTab("connections"),
  };

  // Without a schedule what to do is open by itself, and says there is none itself: one card, not two.
  const steps = explained ?? view.empty !== null;
  const title = [RUNS_TEXTS.listTitle, ...(view.counts === null ? [] : [view.counts])].join(" · ");
  const rows = view.entries.map((entry) =>
    answered(entry.run === null ? goneRow(entry.look, shared) : runRow(entry, shared)),
  );
  return (
    <View style={{ marginBottom: SPACE.xl }}>
      {view.phase !== null ? (
        <View style={{ marginBottom: SPACE.xl }}>
          <AttentionCard theme={theme} lines="strong">
            <SettingsRow label={view.phase}>
              {/* The Messages tab is the way on in every phase (`phaseView`). */}
              <Button
                label={CONNECTION_TEXTS.openIn("messages")}
                icon="ChevronRight"
                onPress={() => nav.openTab("messages")}
                theme={theme}
              />
            </SettingsRow>
          </AttentionCard>
        </View>
      ) : null}
      <Section
        title={dotsHeld(title)}
        action={readAgainHead(again)}
        info={{
          label: RUNS_TEXTS.steps.label,
          open: steps,
          onToggle: () => setExplained(!steps),
          children: <Steps empty={view.empty} theme={theme} copy={copy} />,
        }}
        reading={view.reading ? GREY : null}
        theme={theme}
      >
        <View style={{ gap: SPACE.m }}>
          {view.notices.map((notice) => (
            <AttentionCard key={notice.key} theme={theme} lines="strong">
              <Notice text={notice.text} theme={theme} />
            </AttentionCard>
          ))}
          {view.empty !== null && !steps ? (
            <AttentionCard theme={theme} lines="strong">
              <SettingsRow label={view.empty} />
            </AttentionCard>
          ) : null}
          {rows.length > 0 ? (
            <List rows={rows} over={view.runs.length > 0 ? RUNS_TEXTS.tidy.word : null} lines="strong" theme={theme} />
          ) : null}
        </View>
      </Section>
    </View>
  );
}

/** What a row's second line says about what needs a look: red where the last run failed, else yellow. */
const lookLine = (look: LookRow): RowLine =>
  look.kind === "error" ? { state: { word: look.advice, dot: "bad" } } : { look: look.advice };

/** One schedule Paseo lists: its switch at the right, and opened its facts and what there is to do about it. */
function runRow({ run, look }: { run: RunRow; look: LookRow | null }, shared: Shared): ListRow {
  const { refs, locked, write } = shared;
  return {
    key: run.id,
    lead: { project: run.project?.id ?? "", refs },
    title: run.name,
    line: look === null ? { text: dotsHeld(run.hint) } : lookLine(look),
    toggle: {
      on: run.tidy.on,
      label: run.tidy.label,
      disabled: run.tidy.locked || locked,
      onChange: (on) => write(run.id, (doc) => setSchedule(doc, run.id, on, new Date())),
    },
    more: <RunMore run={run} look={look} shared={shared} />,
  };
}

/** A schedule set to tidy up here that Paseo no longer has: only cleared here. */
function goneRow(look: LookRow, { theme, refs, locked, write }: Shared): ListRow {
  const remove: RowAction = {
    label: RUNS_TEXTS.look.remove,
    disabled: locked,
    onPress: () => write(look.key, (doc) => removeSchedule(doc, look.scheduleId)),
  };
  return {
    key: look.key,
    lead: { project: "", refs },
    title: look.title,
    line: lookLine(look),
    action: remove,
    more: <RowMore notes={[look.text]} actions={[]} theme={theme} />,
  };
}

/** What a schedule's row opens: its facts, the question about it in full, and for the one about silent its two ways on. */
function RunMore({ run, look, shared }: { run: RunRow; look: LookRow | null; shared: Shared }) {
  const { theme, locked, write, copy, listed } = shared;
  const silent = look?.silent ?? null;
  const actions: RowAction[] =
    silent === null
      ? []
      : [
          { label: RUNS_TEXTS.copy, onPress: copy },
          {
            label: RUNS_TEXTS.look.hide,
            disabled: locked,
            onPress: () => write(run.id, (doc) => confirmSilent(doc, run.id, silent.lastRunAt, listed)),
          },
        ];
  const notes = look === null ? [] : silent === null ? [look.text] : [look.text, RUNS_TEXTS.look.confirmHint];
  return (
    <RowMore notes={notes} actions={actions} theme={theme}>
      <RunFacts row={run} sentence={silent !== null} hint={look !== null} {...shared} />
    </RowMore>
  );
}

/** A schedule's facts; its hint is one of them while the row's second line says what needs a look (`hint`). */
function RunFacts({
  row,
  sentence,
  hint,
  theme,
  refs,
  locked,
  write,
  openConnections,
}: Shared & { row: RunRow; sentence: boolean; hint: boolean }) {
  const facts: Fact[] = [
    ...(hint ? [{ label: RUNS_TEXTS.facts.schedule, value: dotsHeld(row.hint) }] : []),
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
          onChange={(on) => write(row.id, (doc) => setPush(doc, { id: row.id, agent: row.agent }, on))}
        />
      ),
    });
  }
  if (sentence)
    facts.push({
      label: RUNS_TEXTS.facts.sentence,
      value: <Sentence theme={theme} />,
      spoken: RUNS_TEXTS.sentence,
    });
  return <Facts facts={facts} theme={theme} />;
}

/** The sentence for silent runs, set apart as text to copy. */
function Sentence({ theme }: { theme: PluginTheme }) {
  return (
    <View
      style={{
        flexShrink: 1,
        ...CORNERS.chip,
        backgroundColor: theme.colors.surface2,
        paddingHorizontal: SPACE.m,
        paddingVertical: SPACE.s,
      }}
    >
      <Words theme={theme} size="code" line="code" selectable style={{ color: theme.colors.foreground }}>
        {RUNS_TEXTS.sentence}
      </Words>
    </View>
  );
}

/** What the tab does, and the three steps of setting up a schedule: behind the info sign of the list's head. */
function Steps({ empty, theme, copy }: { empty: string | null; theme: PluginTheme; copy(): void }) {
  const { steps } = RUNS_TEXTS;
  return (
    <AttentionCard theme={theme} lines="strong">
      {empty === null ? null : <SettingsRow key="empty" label={empty} />}
      <Prose key="lead" lines={[RUNS_TEXTS.intro]} theme={theme} />
      <Prose key="step1" title={`1. ${steps.lines[0]}`} lines={[steps.silentNote]} theme={theme}>
        <Sentence theme={theme} />
        <View style={{ flexDirection: "row" }}>
          <Button label={RUNS_TEXTS.copy} icon="Copy" onPress={copy} theme={theme} />
        </View>
      </Prose>
      <Prose key="step2" title={`2. ${steps.lines[1]}`} lines={[steps.archiveNote]} theme={theme} />
      <Prose key="step3" title={`3. ${steps.lines[2]}`} lines={[RUNS_TEXTS.info]} theme={theme} />
    </AttentionCard>
  );
}
