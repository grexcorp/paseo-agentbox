import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsRow, SidebarRow } from "@getpaseo/plugin/client/ui";
import { threadsRpc } from "../shared/switchboard/rpc";
import { settingsDefinition } from "../shared/switchboard/settings";
import { strongerColors } from "./colors";
import { CONNECTION_TEXTS } from "./connections-texts";
import { SB_THREADS_KEY } from "./keys";
import { useNav } from "./nav";
import { useJobStatus } from "./sb-job-reads";
import { known } from "./sb-route-reads";
import {
  THREAD_WORDS,
  threadLegend,
  THREADS_TEXTS,
  threadsRead,
  threadsView,
  type ThreadLine,
} from "./sb-threads-view";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { typeScale } from "./type-scale";
import {
  AttentionCard,
  Button,
  FoldingSection,
  LearnMore,
  Notice,
  Page,
  ProjectName,
  Prose,
  StatusPill,
  SummaryLine,
  usePhone,
  WordSlot,
} from "./visuals";

/*
 * The threads screen (Switchboard's "Threads screen"): the threads of the last 7 days, open ones first, finished ones
 * folded away; a press on one opens its message agent. A screen of Paseo's main window, opened from a row in the
 * sidebar's footer and from the command center. What it shows comes from the view model (`client/sb-threads-view.ts`),
 * which the Messages tab's Threads card shares. It only reads, so it offers no change whoever does the job; while this
 * plugin does not do it, it says so in the phase's one sentence.
 */

/** The screen's ID: the sidebar row, the command center entry and the Messages tab's card open it. */
export const THREADS_SCREEN = "threads";

/** The Lucide icon of the screen's entries, the Messages tab's. */
export const THREADS_ICON = "MessagesSquare";

/**
 * The sidebar footer row that opens the screen, labelled with the item's registered title. Always registered: the
 * owner can hide it in Paseo's sidebar settings.
 */
export function ThreadsSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon={THREADS_ICON}
      active={currentScreen?.screenId === THREADS_SCREEN}
      onPress={() => openScreen({ screenId: THREADS_SCREEN })}
    />
  );
}

export function SbThreadsScreen(props: PluginScreenProps) {
  return (
    <ScrollView contentContainerStyle={{ padding: 16 }}>
      <View style={{ width: "100%", maxWidth: 860, alignSelf: "center" }}>
        <Page compact={props.layout.compact}>
          <Threads key={props.host.id} {...props} />
        </Page>
      </View>
    </ScrollView>
  );
}

function Threads({ theme, host, navigation }: PluginScreenProps) {
  const settings = useSettings(settingsDefinition);
  const values = settings.status === "ready" ? (settings.values ?? null) : null;
  const status = useJobStatus(values, settings.status === "ready" ? (settings.revision ?? null) : null);
  const getThreads = useRpc(threadsRpc);
  // The key the Messages tab and the Overview read the threads under, so the three show one read.
  const threads = useQuery({ queryKey: SB_THREADS_KEY, queryFn: () => getThreads({}) });
  const nav = useNav();
  const { refs } = useTabProjects(host.id);
  // Finished starts folded; each section folds on this page only.
  const [folded, setFolded] = useState({ open: false, finished: true });
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;
  const view = threadsView({
    values,
    loading: settings.status === "loading",
    status: known(status),
    read: threadsRead(threads),
    now: new Date(),
  });
  const item = (line: ThreadLine) => (
    <ThreadItem key={line.agentId} line={line} refs={refs} theme={theme} navigation={navigation} />
  );

  return (
    <View style={{ gap: 14, marginTop: 8, marginBottom: 24 }}>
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
          {THREADS_TEXTS.title}
        </Text>
        <Text style={{ color: quiet, fontSize: scale.base, lineHeight: scale.baseLine }}>{THREADS_TEXTS.intro}</Text>
      </View>
      {view.note !== null ? (
        <AttentionCard theme={theme} lines="strong" tone="neutral">
          <SettingsRow label={view.note}>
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
        refreshing={threads.isFetching}
        onRefresh={() => void threads.refetch()}
        theme={theme}
      />
      {view.notice !== null ? (
        <AttentionCard theme={theme} lines="strong" tone="warning">
          <Notice text={view.notice} theme={theme} />
        </AttentionCard>
      ) : null}
      {view.empty !== null ? (
        <AttentionCard theme={theme} lines="strong" tone="neutral">
          <SettingsRow label={view.empty} />
        </AttentionCard>
      ) : null}
      {view.open.length > 0 || view.noneOpen !== null ? (
        <Section
          title={THREADS_TEXTS.open}
          count={view.open.length}
          collapsed={folded.open}
          onToggle={() => setFolded({ ...folded, open: !folded.open })}
          theme={theme}
        >
          <AttentionCard theme={theme} lines="strong" tone="neutral">
            {view.noneOpen !== null ? <SettingsRow label={view.noneOpen} /> : null}
            {view.open.map(item)}
          </AttentionCard>
        </Section>
      ) : null}
      {view.finished.length > 0 ? (
        <Section
          title={THREADS_TEXTS.finished}
          count={view.finished.length}
          collapsed={folded.finished}
          onToggle={() => setFolded({ ...folded, finished: !folded.finished })}
          theme={theme}
        >
          <AttentionCard theme={theme} lines="strong" tone="neutral">
            {view.finished.map(item)}
          </AttentionCard>
        </Section>
      ) : null}
      <About theme={theme} />
    </View>
  );
}

/** A section of the screen with its count after its title, the whole head pressed to fold it. */
function Section({
  title,
  count,
  collapsed,
  onToggle,
  theme,
  children,
}: {
  title: string;
  count: number;
  collapsed: boolean;
  onToggle(): void;
  theme: PluginTheme;
  children: ReactNode;
}) {
  return (
    <FoldingSection
      title={title}
      count={count}
      collapsed={collapsed}
      label={THREADS_TEXTS.sectionLabel(title, count)}
      onToggle={onToggle}
      theme={theme}
    >
      {children}
    </FoldingSection>
  );
}

/** A thread's two projects, each with its mark, the arrow between them; read as "Alpha to Beta". */
function Route({ line, refs, theme }: { line: ThreadLine; refs: ProjectRefs; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return (
    <View
      accessible
      accessibilityLabel={THREADS_TEXTS.route(line.from.name, line.to.name)}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}
    >
      <ProjectName project={line.from} refs={refs} theme={theme} />
      <Icon name="ArrowRight" size={scale.px(13)} color={strongerColors(theme.colors).quietText} />
      <ProjectName project={line.to} refs={refs} theme={theme} />
    </View>
  );
}

/**
 * One thread: its title, its route and hint; at the right its pill, in a slot as wide as the widest state word, and a
 * chevron where the app can open its agent, which a press on the whole row does. On a phone the text across the width,
 * then one line with the pill at the left and the chevron at the right.
 */
function ThreadItem({
  line,
  refs,
  theme,
  navigation,
}: {
  line: ThreadLine;
  refs: ProjectRefs;
  theme: PluginTheme;
  navigation: PluginScreenProps["navigation"];
}) {
  const phone = usePhone();
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;
  const sizers = THREAD_WORDS.map((word) => <StatusPill key={word} tone="muted" label={word} theme={theme} />);
  const row = {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
    rowGap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 56,
  } as const;
  const content = (
    <>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: phone ? "100%" : scale.px(200), gap: 3 }}>
        <Text
          numberOfLines={1}
          style={{
            color: theme.colors.foreground,
            fontSize: scale.base,
            lineHeight: scale.baseLine,
            fontWeight: "600",
          }}
        >
          {line.title}
        </Text>
        <Route line={line} refs={refs} theme={theme} />
        <Text numberOfLines={1} style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>
          {line.hint}
        </Text>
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
          <WordSlot
            sizers={sizers}
            shown={<StatusPill tone={line.pill.tone} label={line.pill.word} theme={theme} />}
            align={phone ? "flex-start" : "flex-end"}
          />
        </View>
        {navigation ? <Icon name="ChevronRight" size={scale.base} color={quiet} /> : null}
      </View>
    </>
  );
  // Apps without Paseo's navigation can't open the agent: the row is no button there.
  if (!navigation) return <View style={row}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={line.spoken}
      onPress={() => navigation.openAgent({ agentId: line.agentId })}
      style={({ pressed }) => ({ ...row, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}
    >
      {content}
    </Pressable>
  );
}

/** What a thread is, in one line; behind Learn More how threads start and end and what each state means. */
function About({ theme }: { theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  const { about } = THREADS_TEXTS;
  const sizers = THREAD_WORDS.map((word) => <StatusPill key={word} tone="muted" label={word} theme={theme} />);
  return (
    <AttentionCard theme={theme} lines="strong" tone="neutral">
      <SettingsRow label={about.title} hint={about.hint} />
      <LearnMore theme={theme}>
        <Prose key="what" lines={[about.what, about.when]} theme={theme} />
        <View key="legend" style={{ paddingHorizontal: 16, paddingVertical: 14, gap: 10 }}>
          {threadLegend().map((entry) => (
            <View key={entry.word} style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              <WordSlot
                sizers={sizers}
                shown={<StatusPill tone={entry.tone} label={entry.word} theme={theme} />}
                align="flex-start"
              />
              <Text
                style={{ flex: 1, color: theme.colors.foreground, fontSize: scale.small, lineHeight: scale.smallLine }}
              >
                {entry.meaning}
              </Text>
            </View>
          ))}
        </View>
        <Prose key="senders" lines={[about.senders]} theme={theme} />
      </LearnMore>
    </AttentionCard>
  );
}
