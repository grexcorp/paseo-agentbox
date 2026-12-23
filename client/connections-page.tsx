import { useMemo, useState, type ReactNode } from "react";
import { Pressable, View, type LayoutChangeEvent } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsRow, SidebarRow } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition } from "../shared/claude-settings";
import { settingsDefinition as messagesDefinition } from "../shared/switchboard/settings";
import { useBoxList } from "./box-list";
import { accountLineColor, quietTextColor, routeLineColor } from "./colors";
import { AccountDialog, ServicesDialog, TroublesDialog } from "./connections-dialogs";
import {
  FIRST,
  focusView,
  KINDS,
  type FocusState,
  type Group,
  type Link,
  type Middle,
  type Offered,
  type Pick,
  type Thing,
} from "./connections-focus";
import { CurvesFrame } from "./connections-frame";
import { connectionsModel } from "./connections-model";
import { curves, division, PICTURE_PADDING, type Division, type End, type Place } from "./connections-place";
import { ConnectionsSheet } from "./connections-sheet";
import { useSbLists } from "./connections-sheet-reads";
import { idLabel, removedLines } from "./connections-sheet-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import { cardDivider, cardEdge, CORNERS } from "./edges";
import { BOXES_KEY, CATALOG_KEY, SB_JOB_KEY, SB_LISTENER_KEY, SB_PAIR_NOTES_KEY } from "./keys";
import { loaded } from "./known";
import { CONNECTIONS_ICON, CONNECTIONS_SCREEN, useNav, type TabId } from "./nav";
import { useReadAgain } from "./read-again";
import { useJobStatus } from "./sb-job-reads";
import { known, notesRead, useListenerStatus, usePairNotes } from "./sb-route-reads";
import { useCatalog } from "./service-list";
import { useVaultSettings } from "./settings-store";
import { SPACE } from "./shapes";
import { useTabProjects, type ProjectRefs } from "./tab-projects";
import { AccountMark, AttentionCard, Button, Page, ProjectMark, Segments, StateDot, ToneIcon } from "./visuals";
import { SearchField, Words } from "./words";

/*
 * The Connections page: one project, service or account in the middle, at its left who may message it, at its right what
 * it uses and whom it may message, and beside it the list to choose from. A screen of Paseo's main window, opened from
 * the sidebar's footer, the command center and every line that leads to Connections. What it shows comes from the view
 * (`client/connections-focus.ts`), where things stand from `client/connections-place.ts`; the curves are a picture behind
 * the cards (`client/connections-frame.tsx`). It changes a project's services, account and routes in dialogs.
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
  // Another host has other projects: nothing chosen on one stays for the next.
  return <Connections key={props.host.id} {...props} />;
}

/** The dialog that is open, and the project it is about. */
type Open = { what: "services" | "account" | "routes"; project: string } | { what: "troubles" } | null;

/** What every piece of the page takes. */
interface Look {
  theme: PluginTheme;
  quiet: string;
  refs: ProjectRefs;
  /** Touch-high rows: the page has one column. */
  tall: boolean;
}

function Connections({ theme, host }: PluginScreenProps) {
  const nav = useNav();
  const { answer, pending, pace } = useBoxList(host.id);
  const vaultSettings = useVaultSettings();
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const messagesDocument = useSettings(messagesDefinition);
  const messages = loaded(messagesDocument);
  const jobStatus = useJobStatus(
    messages,
    messagesDocument.status === "ready" ? (messagesDocument.revision ?? null) : null,
  );
  const notes = usePairNotes(messages, pace);
  const listener = useListenerStatus(messages, jobStatus, pace);
  const catalog = useCatalog().data;
  const again = useReadAgain(READS);
  const { projects, refs } = useTabProjects(host.id);
  const [state, setState] = useState<FocusState>(FIRST);
  const [width, setWidth] = useState<number | null>(null);
  const [open, setOpen] = useState<Open>(null);
  // On a phone the page is the list, or what was chosen from it.
  const [away, setAway] = useState(false);

  const vault = loaded(vaultSettings);
  const model = connectionsModel({
    projects,
    boxes: answer,
    boxesSent: pending,
    vault,
    claude: loaded(claudeSettings),
    messages,
    notes: notesRead(notes),
    listener: known(listener),
    jobStatus,
    now: Date.now(),
  });
  const offered = useMemo<Offered | null>(
    () =>
      catalog === undefined || catalog.error !== null || catalog.fetchedAt === null
        ? null
        : {
            services: new Set(catalog.services.map((s) => s.name)),
            bundles: new Set(catalog.services.flatMap((s) => s.bundles)),
          },
    [catalog],
  );
  const view = focusView(model, offered, state);
  const editable = messages.state === "read" && model.job?.settingsWritable === true;
  const { latest } = useSbLists(editable);
  const removed = editable && messages.state === "read" ? removedLines(messages.value, latest, projects) : [];

  const place = width === null ? null : division(width);
  const phone = place?.kind === "phone";
  const look: Look = { theme, quiet: quietTextColor(theme.colors), refs, tall: place?.curves === false };
  const choose = (thing: Thing) => {
    setState((s) => ({ ...s, chosen: thing }));
    setAway(true);
  };
  const titleOf = (id: string) => model.projects.find((p) => p.id === id)?.title ?? id;
  const close = () => setOpen(null);

  const list = (
    <View style={{ gap: SPACE.l, padding: SPACE.l }}>
      <SearchField
        theme={theme}
        width="100%"
        value={state.search}
        placeholder={T.search}
        accessibilityLabel={T.search}
        onChangeText={(search) => setState((s) => ({ ...s, search }))}
      />
      {view.found === null ? (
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
        <Words theme={theme} size="small" style={{ color: look.quiet }} accessibilityLiveRegion="polite">
          {view.found}
        </Words>
      )}
      {view.empty === null ? null : (
        <AttentionCard theme={theme} lines="strong">
          <SettingsRow label={view.empty.label} hint={view.empty.hint ?? undefined} />
        </AttentionCard>
      )}
      {view.sections.map((section) => (
        <View key={section.key} style={{ gap: SPACE.xs }}>
          {section.title === null ? null : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.s, paddingHorizontal: SPACE.s }}>
              {section.account === null ? null : <AccountMark mark={section.account.mark} theme={theme} />}
              <Words theme={theme} size="small" accessibilityRole="header" style={{ flexShrink: 1, color: look.quiet }}>
                {T.groupTitle(section.title, section.picks.length)}
              </Words>
            </View>
          )}
          {section.picks.map((pick) => (
            <PickRow
              key={`${pick.thing.kind} ${pick.thing.key}`}
              pick={phone ? { ...pick, chosen: false } : pick}
              look={look}
              onPress={() => choose(pick.thing)}
            />
          ))}
        </View>
      ))}
      {state.kind === "project" && view.found === null && removed.length > 0 ? (
        <View style={{ gap: SPACE.xs }}>
          <Words theme={theme} size="small" accessibilityRole="header" style={{ color: look.quiet }}>
            {CONNECTION_TEXTS.removedTitle}
          </Words>
          <AttentionCard theme={theme} lines="strong">
            {removed.map(({ id, left }) => (
              <SettingsRow key={id} label={idLabel(id)} hint={left}>
                <Button
                  size="small"
                  label={T.change}
                  accessibilityLabel={CONNECTION_TEXTS.changeLabel(idLabel(id))}
                  onPress={() => setOpen({ what: "routes", project: id })}
                  theme={theme}
                />
              </SettingsRow>
            ))}
          </AttentionCard>
        </View>
      ) : null}
    </View>
  );

  const picture =
    place === null ? null : (
      <View style={{ padding: place.curves ? PICTURE_PADDING : SPACE.l, gap: SPACE.l }}>
        {phone ? (
          <View style={{ flexDirection: "row" }}>
            <Button label={T.back} onPress={() => setAway(false)} theme={theme} />
          </View>
        ) : null}
        {view.notices.map((notice) => (
          <AttentionCard key={notice.key} theme={theme} lines="strong">
            <SettingsRow label={notice.text} hint={notice.hint}>
              {notice.jump === null ? null : (
                <Button
                  label={notice.jump.label}
                  icon="ChevronRight"
                  onPress={() => nav.openTab(notice.jump!.tab)}
                  theme={theme}
                />
              )}
            </SettingsRow>
          </AttentionCard>
        ))}
        {view.middle === null ? null : (
          <Picture
            middle={view.middle}
            place={place}
            look={look}
            onPick={choose}
            onOpen={(what) => setOpen({ what, project: view.middle!.thing.key })}
            onJump={(tab) => nav.openTab(tab)}
          />
        )}
      </View>
    );

  const bar = (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: SPACE.m,
        paddingHorizontal: SPACE.l,
        paddingTop: SPACE.l,
      }}
    >
      {view.troubles.length === 0 ? null : (
        <View style={{ marginRight: "auto" }}>
          <Button
            size="small"
            label={T.needLook(view.troubles.length)}
            icon="CircleAlert"
            onPress={() => setOpen({ what: "troubles" })}
            theme={theme}
          />
        </View>
      )}
      {again.hint === null ? null : (
        <Words theme={theme} size="small" style={{ color: look.quiet }}>
          {again.hint}
        </Words>
      )}
      <Button
        size="small"
        label={again.label}
        icon="RotateCw"
        disabled={again.disabled}
        onPress={again.press}
        theme={theme}
      />
    </View>
  );

  const about = open !== null && open.what !== "troubles" ? { id: open.project, title: titleOf(open.project) } : null;
  return (
    <View style={{ flex: 1 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {place === null ? null : <Page compact={phone}>{bar}</Page>}
      {place === null ? null : phone ? (
        <ScrollView style={{ flex: 1 }}>{away ? picture : list}</ScrollView>
      ) : (
        <View style={{ flex: 1, flexDirection: "row" }}>
          <ScrollView style={{ width: place.list!, flexGrow: 0, flexShrink: 0 }}>{list}</ScrollView>
          <ScrollView style={{ flex: 1 }}>{picture}</ScrollView>
        </View>
      )}
      {open?.what === "services" && about !== null ? (
        <ServicesDialog project={about} theme={theme} close={close} />
      ) : null}
      {open?.what === "account" && about !== null ? (
        <AccountDialog project={about} theme={theme} close={close} />
      ) : null}
      {open?.what === "troubles" ? (
        <TroublesDialog
          troubles={view.troubles}
          onPick={(id) => {
            close();
            choose({ kind: "project", key: id });
          }}
          theme={theme}
          close={close}
        />
      ) : null}
      {open?.what === "routes" && messages.state === "read" ? (
        <ConnectionsSheet
          key={open.project}
          projectId={open.project}
          projects={projects}
          messages={messages.value}
          vault={vault}
          routes={model.routes ?? []}
          theme={theme}
          close={close}
          onJump={(tab) => {
            close();
            nav.openTab(tab);
          }}
        />
      ) : null}
    </View>
  );
}

/** What stands before a thing's name: a project's mark, an account's, a service's key. */
function Lead({ thing, account, look }: { thing: Thing | null; account: Pick["account"]; look: Look }) {
  if (account !== null) return <AccountMark mark={account.mark} theme={look.theme} />;
  if (thing?.kind === "service") return <Icon name="KeyRound" size={16} color={look.quiet} />;
  return <ProjectMark id={thing?.key ?? null} refs={look.refs} theme={look.theme} />;
}

/** One line of the list: pressed, its thing goes to the middle. */
function PickRow({ pick, look, onPress }: { pick: Pick; look: Look; onPress(): void }) {
  const { theme } = look;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={T.said(pick.title, pick.linked, pick.needsLook)}
      accessibilityState={{ selected: pick.chosen }}
      aria-current={pick.chosen ? true : undefined}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE.m,
        paddingHorizontal: SPACE.s,
        paddingVertical: look.tall ? SPACE.m : SPACE.s,
        ...CORNERS.field,
        backgroundColor: pick.chosen ? theme.colors.surface2 : pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Lead thing={pick.thing} account={pick.account} look={look} />
      <Words
        theme={theme}
        size="base"
        weight={pick.chosen ? "semibold" : undefined}
        style={{ flex: 1, color: theme.colors.foreground }}
      >
        {pick.title}
      </Words>
      {pick.linked ? <Icon name="Check" size={14} color={look.quiet} /> : null}
      {pick.needsLook ? <ToneIcon tone="warning" size={14} theme={theme} /> : null}
    </Pressable>
  );
}

/** Where the rows and the card stand, measured as they are drawn: each in what holds it. */
function useSpots(): { spots: ReadonlyMap<string, Place>; spot(key: string): (event: LayoutChangeEvent) => void } {
  const [spots, setSpots] = useState<ReadonlyMap<string, Place>>(new Map());
  return {
    spots,
    spot:
      (key) =>
      ({ nativeEvent: { layout } }) => {
        const { x, y, width, height } = layout;
        setSpots((held) => {
          const was = held.get(key);
          if (was?.x === x && was.y === y && was.width === width && was.height === height) return held;
          return new Map(held).set(key, { x, y, width, height });
        });
      },
  };
}

const rowKey = (group: Group, link: Link) => `row ${group.key} ${link.key}`;

/** The thing in the middle with what it is connected to, and the curves between them where there is room. */
function Picture({
  middle,
  place,
  look,
  onPick,
  onOpen,
  onJump,
}: {
  middle: Middle;
  place: Division;
  look: Look;
  onPick(thing: Thing): void;
  onOpen(what: "services" | "routes" | "account"): void;
  onJump(tab: TabId): void;
}) {
  const { spots, spot } = useSpots();
  const { colors } = look.theme;
  const colorOf = ({ line, needsLook }: Link): string => {
    if (needsLook) return routeLineColor("warning", true, colors);
    if ("message" in line) return routeLineColor(line.message, line.message === "success", colors);
    return line.use === null ? look.quiet : accountLineColor(line.use, colors);
  };
  const three = place.kind === "three";
  const ends = (side: End["side"], groups: readonly Group[]): End[] =>
    groups.flatMap((group) =>
      group.links.flatMap((link) => {
        const column = spots.get(side);
        const holder = spots.get(`group ${group.key}`);
        const row = spots.get(rowKey(group, link));
        if (column === undefined || holder === undefined || row === undefined) return [];
        const at = { ...row, x: column.x + holder.x + row.x, y: column.y + holder.y + row.y };
        return [{ side, at, color: colorOf(link), arrow: "message" in link.line }];
      }),
    );
  const holder = spots.get("middle");
  const inner = spots.get("card");
  const drawn =
    !place.curves || holder === undefined || inner === undefined
      ? []
      : curves({ ...inner, x: holder.x + inner.x, y: holder.y + inner.y }, [
          ...(three ? ends("left", middle.incoming) : []),
          ...ends("right", middle.outgoing),
        ]);
  const groups = (list: readonly Group[]) =>
    list.map((group) => (
      <GroupCards
        key={group.key}
        group={group}
        of={middle.title}
        look={look}
        spot={spot}
        onPick={onPick}
        onChange={onOpen}
      />
    ));
  // The card begins where the first row beside it does: under a heading.
  const card = (
    <View onLayout={spot("card")} style={{ marginTop: place.curves ? HEAD + SPACE.s : 0 }}>
      <MiddleCard middle={middle} look={look} onOpen={onOpen} onJump={onJump} />
    </View>
  );
  if (!place.curves)
    return (
      <View style={{ gap: SPACE.xl }}>
        {card}
        {groups([...middle.outgoing, ...middle.incoming])}
      </View>
    );
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: place.gap }}>
      <CurvesFrame curves={drawn} />
      {three ? (
        <View onLayout={spot("left")} style={{ width: place.incoming, gap: SPACE.xl }}>
          {groups(middle.incoming)}
        </View>
      ) : null}
      <View onLayout={spot("middle")} style={{ width: place.middle!, gap: SPACE.xl }}>
        {card}
        {three ? null : groups(middle.incoming)}
      </View>
      <View onLayout={spot("right")} style={{ flex: 1, maxWidth: place.right!, gap: SPACE.xl }}>
        {groups(middle.outgoing)}
      </View>
    </View>
  );
}

/** The height of a heading beside the card, with or without its button, so the card and the rows begin at one line. */
const HEAD = 32;

/** The card in the middle: its name, then a project's box and account with what a press does there. */
function MiddleCard({
  middle,
  look,
  onOpen,
  onJump,
}: {
  middle: Middle;
  look: Look;
  onOpen(what: "account"): void;
  onJump(tab: TabId): void;
}) {
  const { theme, quiet } = look;
  const project = middle.thing.kind === "project";
  const edge = cardEdge(theme, "strong");
  return (
    <View
      style={{
        ...edge,
        borderColor:
          middle.account === null ? edge.borderColor : accountLineColor(middle.account.mark.slot, theme.colors),
        backgroundColor: theme.colors.surface1,
      }}
    >
      <CardRow>
        <Lead thing={middle.thing} account={project ? null : middle.account} look={look} />
        <Words
          theme={theme}
          size="base"
          weight="semibold"
          accessibilityRole="header"
          style={{ flex: 1, color: theme.colors.foreground }}
        >
          {middle.title}
        </Words>
        {middle.needsLook ? <ToneIcon tone="warning" size={16} theme={theme} /> : null}
      </CardRow>
      {project ? (
        <>
          <CardRow divider={theme}>
            {middle.box?.dot ? <StateDot dot={middle.box.dot} theme={theme} /> : null}
            <Two title={middle.box?.word ?? T.noBox} line={CONNECTION_TEXTS.box} look={look} />
            <Button
              size="small"
              label={CONNECTION_TEXTS.openIn("boxes")}
              icon="ChevronRight"
              onPress={() => onJump("boxes")}
              theme={theme}
            />
          </CardRow>
          <CardRow divider={theme}>
            {middle.account === null ? null : <AccountMark mark={middle.account.mark} theme={theme} />}
            <Two
              title={middle.account?.name ?? CONNECTION_TEXTS.noAccount}
              line={middle.how ?? T.account}
              look={look}
            />
            <Button
              size="small"
              label={T.change}
              accessibilityLabel={T.changeSaid(T.account, middle.title)}
              onPress={() => onOpen("account")}
              theme={theme}
            />
          </CardRow>
        </>
      ) : (
        <CardRow divider={theme}>
          <Words theme={theme} size="small" style={{ flex: 1, color: quiet }}>
            {middle.about}
          </Words>
          <Button
            size="small"
            label={CONNECTION_TEXTS.openIn(middle.thing.kind === "service" ? "vault" : "claude")}
            icon="ChevronRight"
            onPress={() => onJump(middle.thing.kind === "service" ? "vault" : "claude")}
            theme={theme}
          />
        </CardRow>
      )}
    </View>
  );
}

function CardRow({ divider = null, children }: { divider?: PluginTheme | null; children: ReactNode }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE.m,
        padding: SPACE.l,
        ...(divider === null ? {} : cardDivider(divider, "strong")),
      }}
    >
      {children}
    </View>
  );
}

/** A value with its quiet line, the text part of a row. */
function Two({
  title,
  line,
  warns = false,
  look,
}: {
  title: string;
  line: string | null;
  warns?: boolean;
  look: Look;
}) {
  const { theme, quiet } = look;
  return (
    <View style={{ flex: 1, gap: SPACE.xs }}>
      <Words theme={theme} size="base" style={{ color: theme.colors.foreground }}>
        {title}
      </Words>
      {line === null ? null : (
        <Words theme={theme} size="small" style={{ color: warns ? theme.colors.statusWarning : quiet }}>
          {line}
        </Words>
      )}
    </View>
  );
}

/** One heading beside the middle with its rows, each a card a curve ends at. */
function GroupCards({
  group,
  of,
  look,
  spot,
  onPick,
  onChange,
}: {
  group: Group;
  of: string;
  look: Look;
  spot(key: string): (event: LayoutChangeEvent) => void;
  onPick(thing: Thing): void;
  onChange(what: "services" | "routes"): void;
}) {
  const { theme, quiet } = look;
  const card = { ...cardEdge(theme, "strong"), backgroundColor: theme.colors.surface1 } as const;
  const inside = {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.m,
    paddingHorizontal: SPACE.m,
    paddingVertical: SPACE.m,
  } as const;
  const { change } = group;
  return (
    <View onLayout={spot(`group ${group.key}`)} style={{ gap: SPACE.s }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.m, minHeight: HEAD }}>
        <Words theme={theme} size="small" accessibilityRole="header" style={{ flex: 1, color: quiet }}>
          {T.groupTitle(group.title, group.links.length)}
        </Words>
        {change === null ? null : (
          <Button
            size="small"
            label={T.change}
            accessibilityLabel={T.changeSaid(group.title, of)}
            onPress={() => onChange(change)}
            theme={theme}
          />
        )}
      </View>
      {group.empty === null ? null : (
        <View style={{ ...card, ...inside }}>
          <Words theme={theme} size="base" style={{ color: quiet }}>
            {group.empty}
          </Words>
        </View>
      )}
      {group.links.map((link) => {
        const { thing } = link;
        const content = (
          <>
            {thing === null ? null : <Lead thing={thing} account={null} look={look} />}
            <Two title={link.title} line={link.reason} warns look={look} />
            {link.needsLook ? <ToneIcon tone="warning" size={16} theme={theme} /> : null}
          </>
        );
        return (
          <View key={link.key} onLayout={spot(rowKey(group, link))} style={{ ...card, overflow: "hidden" }}>
            {thing === null ? (
              <View style={inside}>{content}</View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={link.reason === null ? link.title : `${link.title}, ${link.reason}`}
                onPress={() => onPick(thing)}
                style={({ pressed }) => ({ ...inside, backgroundColor: pressed ? theme.colors.surface2 : undefined })}
              >
                {content}
              </Pressable>
            )}
          </View>
        );
      })}
    </View>
  );
}
