import { Fragment, useEffect, useRef, useState } from "react";
import { useToast } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useOpenedRow } from "./box-programs-read";
import { missingLanguages } from "./box-languages-view";
import { BoxSettingsSection } from "./box-settings";
import { useBoxWork } from "./box-work";
import { BOX_MODE_TEXTS } from "./box-mode-texts";
import { boxModeRow } from "./box-mode-view";
import { BOX_TEXTS } from "./boxes-texts";
import { duringImageWork, weeklyHint, type BoxRow, type BoxSection, type RunRow, type SaidRow } from "./boxes-view";
import { collapsedIn, setCollapsed } from "./collapsed";
import { BOXES_KEY, CLAUDE_STATUS_KEY, SETUP_KEY, STATUS_KEY } from "./keys";
import { List, RowMore, Section, type HeadAction, type ListRow, type RowAction } from "./list";
import { BOX_MODE_ICON, RESOURCES_ICON, useNav } from "./nav";
import { ProjectSheet, useProjectSheet } from "./project-sheet";
import { readAgainHead, useReadAgain } from "./read-again";
import { RESOURCES_TEXTS } from "./resources-texts";
import { useDeviceSetting, useSettingsUpdater, useVaultSettings } from "./settings-store";
import { useSetup } from "./setup-read";
import { SetupSection } from "./setup-section";
import { setupLeads, setupView } from "./setup-view";
import { SPACE } from "./shapes";
import { Facts } from "./visuals";

/**
 * The Boxes tab: each project of this host with its box (found by the project's folder name), a row each with what it
 * is doing and at most one button, for what comes next, and a press on it opens the project's sheet; the boxes no
 * project uses; and the setup checklist, above them while something does not work without it. What it shows comes from
 * the view models (`client/boxes-view.ts`, `client/setup-view.ts`), what is done with a box from `client/box-work.tsx`;
 * every value from the box list is shown as plain text. Own groups only sort the rows into sections; they are saved in their own settings
 * document, and which sections are folded away in this device's settings.
 */
export function BoxesScreen(props: PluginSurfaceProps) {
  return <Boxes key={props.host.id} {...props} />;
}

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

function Boxes({ theme, host }: PluginSurfaceProps) {
  const folded = useDeviceSetting("collapsedGroups");
  const work = useBoxWork({ hostId: host.id, lines: "strong", theme }, collapsedIn(folded.value, host.id));
  const { answer, last, view, refs, asked, press, actionOf, notesOf, boxSettings } = work;
  const sheet = useProjectSheet();
  const nav = useNav();
  const checks = useSetup();
  const again = duringImageWork(useReadAgain(BOXES_TAB_KEYS), answer, Date.now());
  /** How *Not Needed* goes (B293): said in its step, which goes once the checks are read again. */
  const [away, setAway] = useState<"saving" | "failed" | null>(null);
  const toast = useToast();
  const here = useRef(true);
  useEffect(() => () => void (here.current = false), []);
  const setup = setupView(checks.answer, answer, { ...asked, away });
  const updateVault = useSettingsUpdater(useVaultSettings());
  const putVaultAway = async () => {
    setAway("saving");
    if (!(await updateVault((values) => ({ ...values, notNeeded: true })))) {
      setAway("failed");
      // The tab was left meanwhile, so no row says it.
      if (!here.current) toast.error(BOX_TEXTS.setup.notPutAway);
      return;
    }
    await checks.query.refetch();
    setAway(null);
  };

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
    ...openedBy(row),
  });
  /** A project's row opens its sheet; a box no project uses has none, so its row opens in the list. */
  const openedBy = (row: BoxRow): Pick<ListRow, "press" | "go"> | Pick<ListRow, "more"> => {
    const id = row.projectId;
    if (id !== null) return { press: sheet.pressOf(id), go: () => sheet.open(id, "box") };
    return row.facts.length + row.buttons.length === 0
      ? {}
      : { more: <Opened row={row} actions={row.buttons.map(actionOf)} theme={theme} /> };
  };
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
      onBuild={work.openImage}
      onTurnOffAgentTools={work.openAgentTools}
      onGitIdentity={work.openGitIdentity}
      onNotNeeded={() => void putVaultAway()}
      onDismiss={(of) => (of === "notNeeded" ? setAway(null) : work.dismissSetup(of))}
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
  return (
    <>
      {setupLeads(checks.last, last) ? [setupPart, boxesPart] : [boxesPart, setupPart]}
      <View style={{ marginBottom: SPACE.xl }}>
        <List
          rows={[
            {
              key: "boxMode",
              lead: { icon: BOX_MODE_ICON },
              title: BOX_MODE_TEXTS.title,
              line: boxModeRow(checks.last),
              go: nav.openBoxMode,
            },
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
        hostMemory={work.hostMemory}
        memorySaved={work.readMemory}
        languagesMissing={missingLanguages(answer)}
        changeLanguages={work.openLanguages}
        changeGit={work.openGitIdentity}
        theme={theme}
      />
      <ProjectSheet hostId={host.id} sheet={sheet} work={work} lines="strong" theme={theme} />
      {work.dialogs}
    </>
  );
}

/** The opened row of a box no project uses: its facts, with what is only read while it is open (`useOpenedRow`), then what can be done with it. */
function Opened({ row: closed, actions, theme }: { row: BoxRow; actions: readonly RowAction[]; theme: PluginTheme }) {
  const row = useOpenedRow(closed);
  return (
    <RowMore actions={actions} theme={theme}>
      {row.facts.length > 0 ? <Facts facts={row.facts} theme={theme} /> : null}
    </RowMore>
  );
}
