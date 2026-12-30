import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { threadsRpc, threadsThereRpc } from "../shared/switchboard/rpc";
import { settingsDefinition } from "../shared/switchboard/settings";
import { CONNECTION_TEXTS } from "./connections-texts";
import { SB_THREADS_KEY, SB_THREADS_THERE_KEY } from "./keys";
import { List, Section, type ListRow } from "./list";
import { threadsHostsWith, useNav } from "./nav";
import { SettingsRow } from "./paseo-rows";
import { readAgainHead, useReadAgain } from "./read-again";
import { useJobStatus } from "./sb-job-reads";
import { THREADS_ICON, THREADS_SCREEN } from "./sb-threads-place";
import { useDeviceSetting } from "./settings-store";
import { loaded } from "./known";
import { dotsHeld } from "./sb-runs-view";
import { threadLegend, THREADS_TEXTS, threadsRead, threadsView, type ThreadLine } from "./sb-threads-view";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { SPACE } from "./shapes";
import { AttentionCard, Button, Facts, Notice, Page, Prose } from "./visuals";

/*
 * The threads screen (Switchboard's "Threads screen"): the threads of the last 7 days, open ones first, finished ones
 * folded away; a press on one opens its message agent. A screen of Paseo's main window, opened from a row in the
 * sidebar's footer and from Paseo's search (`threadsInSearch`), both there only while it has something to show. What it
 * shows comes from the view model (`client/sb-threads-view.ts`), which the Messages tab's row Threads shares. It only
 * reads, so it offers no change whoever does the job; while this plugin does not do it, it says so in the phase's one
 * sentence.
 */

/** How often the row asks again: the last thread of a job turned off leaves the list after some days. */
const THERE_MS = 60 * 60_000;

/**
 * Whether *Threads* has something to show on the host (`threadsThereRpc`), asked again on every saved change of the
 * messages settings; null until it was answered. A read that fails takes no answer back.
 */
function useThreadsThere(): boolean | null {
  const settings = useSettings(settingsDefinition);
  const getThere = useRpc(threadsThereRpc);
  const { data } = useQuery({
    queryKey: [...SB_THREADS_THERE_KEY, settings.status === "ready" ? (settings.revision ?? null) : null],
    queryFn: () => getThere({}),
    placeholderData: (previous) => previous,
    refetchInterval: THERE_MS,
    // Settings that can't be read turn nothing on, but the threads left still count: only the daemon tells.
    enabled: settings.status !== "loading",
  });
  return data?.there ?? null;
}

/**
 * The sidebar footer row that opens the screen, labelled with the item's registered title. Always registered, so the
 * owner's order and hiding of it in Paseo's sidebar settings stay; it draws nothing while there is nothing to see there
 * (B304). Until the host has answered it stands as it stood last on this device. `onThere` hears the answer.
 */
export function ThreadsSidebarRow({
  currentScreen,
  openScreen,
  host,
  onThere,
}: PluginSidebarItemProps & { onThere(there: boolean): void }) {
  const there = useThreadsThere();
  const last = useDeviceSetting("threadsHosts", { quiet: true });
  const stood = last.value.includes(host.id);
  useEffect(() => {
    if (there === null) return;
    onThere(there);
    if (last.ready && there !== stood) last.change((hosts) => threadsHostsWith(hosts, host.id, there));
  }, [there, last.ready, stood, host.id]);
  if (!(there ?? stood)) return null;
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
    <ScrollView contentContainerStyle={{ padding: SPACE.l }}>
      <View style={{ width: "100%", maxWidth: 860, alignSelf: "center" }}>
        <Page compact={props.layout.compact}>
          <Threads key={props.host.id} {...props} />
        </Page>
      </View>
    </ScrollView>
  );
}

/** What Check Again reads again. */
const THREADS_KEYS = [SB_THREADS_KEY];

function Threads({ theme, host, navigation }: PluginScreenProps) {
  const settings = useSettings(settingsDefinition);
  const document = loaded(settings);
  const status = useJobStatus(document, settings.status === "ready" ? (settings.revision ?? null) : null);
  const getThreads = useRpc(threadsRpc);
  // The key the Messages tab and the Overview read the threads under, so the three show one read.
  const threads = useQuery({ queryKey: SB_THREADS_KEY, queryFn: () => getThreads({}) });
  const again = useReadAgain(THREADS_KEYS);
  const nav = useNav();
  const { refs } = useTabProjects(host.id);
  // Finished starts folded; each section folds on this page only.
  const [folded, setFolded] = useState({ open: false, finished: true });
  const [explained, setExplained] = useState(false);
  const view = threadsView({ document, status, read: threadsRead(threads), now: new Date() });
  const rowOf = (line: ThreadLine) => threadRow(line, refs, navigation);
  const foldOf = (part: keyof typeof folded) => ({
    open: !folded[part],
    onToggle: () => setFolded({ ...folded, [part]: !folded[part] }),
  });
  const says = [view.empty, view.noneOpen].filter((text) => text !== null);

  return (
    <View style={{ marginBottom: SPACE.xl }}>
      {view.note !== null ? (
        <View style={{ marginBottom: SPACE.xl }}>
          <AttentionCard theme={theme} lines="strong">
            <SettingsRow label={view.note}>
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
        title={dotsHeld(view.title)}
        action={readAgainHead(again)}
        // Why the threads can't be read stands in it, so it can't be folded away then (TH1).
        fold={view.notice === null ? foldOf("open") : null}
        info={{
          label: THREADS_TEXTS.about.label,
          open: explained,
          onToggle: () => setExplained(!explained),
          children: <About theme={theme} />,
        }}
        reading={view.reading ? { rows: 3, lines: "strong" } : null}
        theme={theme}
      >
        <View style={{ gap: SPACE.m }}>
          {view.notice !== null ? (
            <AttentionCard theme={theme} lines="strong">
              <Notice text={view.notice} theme={theme} />
            </AttentionCard>
          ) : null}
          {says.map((text) => (
            <AttentionCard key={text} theme={theme} lines="strong">
              <SettingsRow label={text} />
            </AttentionCard>
          ))}
          {view.open.length > 0 ? <List rows={view.open.map(rowOf)} lines="strong" theme={theme} /> : null}
        </View>
      </Section>
      {view.finished.length > 0 ? (
        <Section title={dotsHeld(view.finishedTitle)} fold={foldOf("finished")} theme={theme}>
          <List rows={view.finished.map(rowOf)} lines="strong" theme={theme} />
        </Section>
      ) : null}
    </View>
  );
}

/**
 * One thread as a row: the mark of the project its agent works in, its title, its two projects and how it stands, and
 * its pill. A press on it opens its agent; an app without Paseo's navigation can't, so the row is no button there.
 */
function threadRow(line: ThreadLine, refs: ProjectRefs, navigation: PluginScreenProps["navigation"]): ListRow {
  const row = {
    key: line.agentId,
    lead: { project: line.to.id, refs },
    title: line.title,
    line: { text: dotsHeld(line.hint) },
    pill: line.pill,
  };
  if (!navigation) return row;
  return { ...row, go: () => navigation.openAgent({ agentId: line.agentId }) };
}

/** What a thread is, how threads start and end, and what each state means: behind the info sign of the first head. */
function About({ theme }: { theme: PluginTheme }) {
  const { about, intro } = THREADS_TEXTS;
  return (
    <AttentionCard theme={theme} lines="strong">
      <Prose key="what" lines={[intro, about.what, about.when]} theme={theme} />
      <Facts
        key="legend"
        facts={threadLegend().map(({ word, meaning }) => ({ label: word, value: meaning }))}
        theme={theme}
      />
      <Prose key="senders" lines={[about.senders]} theme={theme} />
    </AttentionCard>
  );
}
