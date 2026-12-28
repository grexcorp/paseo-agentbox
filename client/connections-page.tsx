import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { useBoxList } from "./box-list";
import { mapLineColors, quietTextColor } from "./colors";
import { listedServices } from "./connection-state";
import { useClaudeStatus } from "./claude-status";
import { useChanging } from "./connections-changing";
import { asLeft, chose, focusView, KINDS, leave, type FocusState, type Thing } from "./connections-focus";
import { noticesOf } from "./connections-list";
import { connectionsModel } from "./connections-model";
import { BackLine, Picks } from "./connections-picks";
import { Picture } from "./connections-picture";
import { division } from "./connections-place";
import { useSbLists } from "./connections-sheet-reads";
import { idLabel, removedLines } from "./connections-sheet-view";
import { useFromTop, useKeptInSight } from "./connections-spots";
import { CONNECTION_TEXTS, thought } from "./connections-texts";
import { BOXES_KEY, CATALOG_KEY, SB_JOB_KEY, SB_LISTENER_KEY, SB_PAIR_NOTES_KEY } from "./keys";
import { loaded } from "./known";
import { List, Section, type HeadAction } from "./list";
import { CONNECTIONS_ICON, CONNECTIONS_SCREEN, useNav, type TabId } from "./nav";
import { ProjectSheetHere, useProjectSheet } from "./project-sheet";
import { readAgainHead, useReadAgain } from "./read-again";
import { useJobStatus } from "./sb-job-reads";
import { known, notesRead, useListenerStatus, usePairNotes } from "./sb-route-reads";
import { useServices } from "./services";
import { useVaultSettings } from "./settings-store";
import { SPACE } from "./shapes";
import { SoftPart } from "./soft";
import { useTabProjects } from "./tab-projects";
import { Page, Segments, ToneIcon } from "./visuals";
import { grow, SearchField, Words } from "./words";

/*
 * The Connections page: one project, service or account in the middle, at its left who may message it, at its right what
 * it uses and whom it may message, and beside it the list to choose from. A screen of Paseo's main window, opened from
 * the sidebar's footer, the command center and every line that leads to Connections. What it shows comes from the view
 * (`client/connections-focus.ts`), where things stand from `client/connections-place.ts`. It writes nothing itself but a
 * connection (`client/connections-changing.tsx`): the cross beside a row takes it away, and *Change…* at a service, an
 * account or *Can be messaged by* opens the choice of the projects. Every other *Change…* opens the project's sheet
 * (`client/project-sheet.tsx`), as every tab does.
 */

const T = CONNECTION_TEXTS.page;
const READS = [BOXES_KEY, CATALOG_KEY, SB_JOB_KEY, SB_LISTENER_KEY, SB_PAIR_NOTES_KEY] as const;

/** The sidebar footer row that opens the page, labelled with the item's registered title; the owner can hide it. */
export function ConnectionsSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon={CONNECTIONS_ICON}
      active={currentScreen?.screenId === CONNECTIONS_SCREEN}
      onPress={() => openScreen({ screenId: CONNECTIONS_SCREEN })}
    />
  );
}

export function ConnectionsPage(props: PluginScreenProps) {
  // Another host has other projects: what is chosen on one is not chosen on the next.
  return <Connections key={props.host.id} {...props} />;
}

function Connections({ theme, host, layout }: PluginScreenProps) {
  const nav = useNav();
  const { answer, pending, pace } = useBoxList(host.id);
  const vaultSettings = useVaultSettings();
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const claudeStatus = useClaudeStatus();
  const messagesDocument = useSettings(messagesDefinition);
  const messages = loaded(messagesDocument);
  const jobStatus = useJobStatus(
    messages,
    messagesDocument.status === "ready" ? (messagesDocument.revision ?? null) : null,
  );
  const notes = usePairNotes(messages, pace);
  const listener = useListenerStatus(messages, jobStatus, pace);
  const listed = listedServices(useServices());
  const again = useReadAgain(READS);
  const { projects, refs } = useTabProjects(host.id);
  const before = asLeft(host.id);
  const [state, setState] = useState<FocusState>(before.state);
  const [width, setWidth] = useState<number | null>(null);
  const sheet = useProjectSheet();
  // What needs a look, opened under the head.
  const [looking, setLooking] = useState(false);
  // On a phone the page is the list, or what was chosen from it.
  const [away, setAway] = useState(before.away);
  useEffect(() => leave(host.id, { state, away }), [host.id, state, away]);
  // The card in the middle takes the focus after a press beside the list, since what was pressed is gone with it.
  const card = useRef<View>(null);
  const [toCard, setToCard] = useState(0);
  useEffect(() => {
    if (toCard > 0) card.current?.focus();
  }, [toCard]);

  const vault = loaded(vaultSettings);
  const claude = loaded(claudeSettings);
  const model = connectionsModel({
    projects,
    boxes: answer,
    boxesSent: pending,
    vault,
    claude,
    claudeStatus: claudeStatus.data ?? null,
    messages,
    notes: notesRead(notes),
    listener: known(listener),
    jobStatus,
    now: Date.now(),
  });
  const view = focusView(model, listed, state);
  const editable = messages.state === "read" && model.job?.settingsWritable === true;
  const { lists, latest } = useSbLists(editable);
  const changing = useChanging({
    hostId: host.id,
    documents: { vault: vaultSettings, claude: claudeSettings, messages: messagesDocument },
    inputs: { projects, vault, catalog: listed, claude, messages, jobStatus, lists },
    model,
    refs,
    theme,
  });
  const removed = editable && messages.state === "read" ? removedLines(messages.value, latest, projects) : [];

  const { middle } = view;
  const chosen = middle === null ? "" : `${middle.thing.kind} ${middle.thing.key}`;
  const fromTop = useFromTop(chosen);
  const place = width === null ? null : division(width, grow(theme).factor);
  const phone = place === null ? layout.compact : place.kind === "phone";
  const alone = phone && away;
  // Also once a search ends: its line stood high among the few found, and stands far down in the whole list.
  const kept = useKeptInSight(`${state.kind} ${chosen} ${view.found === null ? "all" : "found"}`, !alone);

  const pick = (thing: Thing, beside: boolean) => {
    setState((s) => chose(s, thing, beside));
    setLooking(false);
    setAway(true);
    if (beside || phone) setToCard((n) => n + 1);
  };
  const jump = (tab: TabId) => nav.openTab(tab);

  const search = (
    <SearchField
      theme={theme}
      width="100%"
      value={state.search}
      placeholder={T.search}
      accessibilityLabel={T.search}
      onChangeText={(text) => setState((s) => ({ ...s, search: text }))}
    />
  );
  const kinds =
    view.found === null ? (
      <View style={{ flexDirection: "row" }} accessibilityLabel={T.kindsLabel}>
        <Segments
          options={KINDS}
          chosen={state.kind}
          label={(kind) => T.kinds[kind]}
          onChoose={(kind) => setState((s) => ({ ...s, kind }))}
          theme={theme}
        />
      </View>
    ) : (
      <Words
        theme={theme}
        size="small"
        line="small"
        style={{ paddingVertical: SPACE.s, paddingHorizontal: SPACE.s, color: quietTextColor(theme.colors) }}
        accessibilityLiveRegion="polite"
      >
        {view.found}
      </Words>
    );
  const picks = (
    <View style={{ gap: SPACE.xl }}>
      <Picks
        sections={view.sections}
        empty={view.empty}
        marked={!phone || state.chosen !== null}
        refs={refs}
        theme={theme}
        line={kept.line}
        onPick={(thing) => pick(thing, false)}
      />
      {state.kind === "project" && view.found === null && removed.length > 0 ? (
        <Section title={CONNECTION_TEXTS.removedTitle} theme={theme}>
          <List
            rows={removed.map(({ id, left }) => ({
              key: id,
              title: idLabel(id),
              line: { text: left },
              press: sheet.pressOf(id),
              go: () => sheet.openLeft(id),
            }))}
            lines="strong"
            theme={theme}
          />
        </Section>
      ) : null}
    </View>
  );
  const updated = readAgainHead(again);
  const troubled = view.troubles.length > 0;
  const head = (
    <Head
      title={view.head}
      signed={troubled}
      fold={troubled ? { open: looking, onToggle: () => setLooking(!looking) } : null}
      action={updated}
      theme={theme}
    >
      <List
        rows={view.troubles.map(({ key, project, title, reason }) => ({
          key,
          lead: { tone: "warning" as const },
          title,
          line: { look: reason },
          go: () => pick({ kind: "project", key: project }, true),
        }))}
        lines="strong"
        theme={theme}
      />
    </Head>
  );
  const unread = noticesOf(model);
  const notices =
    unread.length === 0 ? null : (
      <List
        rows={unread.map(({ key, text, hint, tab }) => ({
          key,
          lead: { tone: "warning" as const },
          title: thought(text),
          line: { text: thought(hint) },
          go: () => jump(tab),
        }))}
        lines="strong"
        theme={theme}
      />
    );
  const picture =
    place === null || middle === null ? null : (
      <Picture
        middle={middle}
        place={place}
        refs={refs}
        theme={theme}
        card={(view) => {
          card.current = view;
          // Where the focus goes back to from the sheet *Change…* opened.
          if (middle.thing.kind === "project") sheet.pressOf(middle.thing.key)(view);
        }}
        action={phone ? updated : null}
        changing={changing}
        onPick={(thing) => pick(thing, true)}
        onChange={(part) => sheet.open(middle.thing.key, part)}
        onJump={jump}
      />
    );

  // Pinned under what scrolls: a change far down a long page is said in sight, and nothing moves for it.
  const became =
    place === null ? null : (
      <View style={{ paddingHorizontal: place.beside, paddingVertical: changing.said ? SPACE.m : 0 }}>
        {changing.line}
      </View>
    );

  // Hidden behind another screen the page has no width; it stands as it was when it is shown again.
  const measured = (now: number) => {
    if (now > 0) setWidth(now);
  };
  return (
    <View style={{ flex: 1 }} onLayout={(event) => measured(event.nativeEvent.layout.width)}>
      {place === null ? null : phone ? (
        <>
          <ScrollView {...kept.list} style={{ flex: 1, display: alone ? "none" : "flex" }}>
            <View ref={kept.content} style={{ padding: place.beside, gap: SPACE.l }}>
              {search}
              {head}
              {notices}
              {kinds}
              {picks}
            </View>
          </ScrollView>
          {alone ? (
            <ScrollView ref={fromTop} style={{ flex: 1 }}>
              <View style={{ padding: place.beside, gap: SPACE.l }}>
                <BackLine theme={theme} onPress={() => setAway(false)} />
                {notices}
                {picture}
              </View>
            </ScrollView>
          ) : null}
          {became}
        </>
      ) : (
        <View style={{ flex: 1, flexDirection: "row" }}>
          <View
            style={{
              width: place.list!,
              borderRightWidth: 1,
              borderRightColor: mapLineColors(theme.colors).faint,
              paddingTop: SPACE.xl,
              gap: SPACE.l,
            }}
          >
            <View style={{ paddingLeft: SPACE.xl, paddingRight: SPACE.m, gap: SPACE.l }}>
              {search}
              {kinds}
            </View>
            <ScrollView {...kept.list} style={{ flex: 1 }}>
              <View
                ref={kept.content}
                style={{ paddingLeft: SPACE.xl, paddingRight: SPACE.m, paddingBottom: SPACE.xl }}
              >
                {picks}
              </View>
            </ScrollView>
          </View>
          <View style={{ flex: 1 }}>
            <ScrollView ref={fromTop} style={{ flex: 1 }}>
              <View
                style={{
                  paddingHorizontal: place.beside,
                  paddingTop: SPACE.xl + SPACE.s,
                  gap: SPACE.xl,
                }}
              >
                {head}
                {notices}
                {picture}
              </View>
            </ScrollView>
            {became}
          </View>
        </View>
      )}
      {/* `Page` tells what a dialog holds whether the page is a phone's; it takes no room and no press here. */}
      <View style={{ position: "absolute", top: 0, right: 0, left: 0, pointerEvents: "none" }}>
        <Page compact={phone}>
          <ProjectSheetHere hostId={host.id} sheet={sheet} lines="strong" theme={theme} />
          {changing.dialog}
        </Page>
      </View>
    </View>
  );
}

/**
 * The page's head, a section's own (`Section`) with the sign of the list and the rows before it: how many things need a
 * look, which opens them below it, and how old what the page shows is.
 */
function Head({
  title,
  signed,
  fold,
  action,
  theme,
  children,
}: {
  title: string;
  signed: boolean;
  fold: { open: boolean; onToggle(): void } | null;
  action: HeadAction;
  theme: PluginTheme;
  children: ReactNode;
}) {
  return (
    <View>
      {/* The section's own room goes: whoever draws the head says what stands how far below it. */}
      <View style={{ flexDirection: "row", gap: SPACE.xs, marginBottom: -(SPACE.m + SPACE.xl) }}>
        {signed ? <ToneIcon tone="warning" size={grow(theme).px(14)} theme={theme} /> : null}
        <View style={{ flex: 1 }}>
          <Section title={title} fold={fold} action={action} theme={theme}>
            {null}
          </Section>
        </View>
      </View>
      <SoftPart open={fold?.open === true}>
        <View style={{ paddingTop: SPACE.m }}>{children}</View>
      </SoftPart>
    </View>
  );
}
