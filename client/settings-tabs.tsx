import { Component, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useHosts, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { List } from "./list";
import {
  DRAWN_ANEW_MS,
  isPage,
  NavProvider,
  settingsTabs,
  tabTitle,
  useChosenTab,
  useHostOpen,
  type ChosenTab,
  type Nav,
  type SettingsTab,
} from "./nav";
import { useOverview } from "./overview";
import { HOST_CHECKING, HOST_UNCHECKED, hostVerdict, OVERVIEW_TEXTS, type HostVerdict } from "./overview-view";
import { SPACE } from "./shapes";
import { TAB_FAILED_TEXTS } from "./ui-texts";
import { Page, Segments } from "./visuals";

/** The screen of each tab. */
export type TabScreens = Readonly<Record<SettingsTab, (props: PluginSurfaceProps) => ReactElement>>;

/** How the web brings a view into sight, scrolling whatever holds it; the phone app has nothing like it. */
type Scrolls = { scrollIntoView?(how: { block: "nearest" | "start" }): void };
/** How the web gives a view the focus and leaves the page where it stands. */
type Focuses = { focus(how: { preventScroll: true }): void };

/** What stands in the place of a tab that failed while it was drawn. */
function TabFailed({ onAgain, theme }: { onAgain(): void; theme: PluginTheme }) {
  return (
    <View style={{ marginBottom: SPACE.xl }}>
      <List
        lines="paseo"
        theme={theme}
        rows={[
          {
            key: "failed",
            lead: { tone: "danger" },
            title: TAB_FAILED_TEXTS.title,
            line: { text: TAB_FAILED_TEXTS.line },
            action: { label: TAB_FAILED_TEXTS.again, onPress: onAgain },
          },
        ]}
      />
    </View>
  );
}

/**
 * Holds a failure of the tab drawn in it, so the bar beside it stays: without it Paseo puts an error in the place of the
 * whole page, with no way to another tab. `instead` stands in the place of what failed, else `TabFailed`. React hands such
 * a failure to a class alone, hence the one class here.
 */
class Caught extends Component<
  { onAgain(): void; theme: PluginTheme; instead?: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.instead !== undefined) return this.props.instead;
    const again = () => {
      this.setState({ failed: false });
      this.props.onAgain();
    };
    return <TabFailed onAgain={again} theme={this.props.theme} />;
  }
}

/** Tells the host's row `verdict`, and again when it is another. */
function Tell({ verdict, tell }: { verdict: HostVerdict; tell(verdict: HostVerdict): void }) {
  const { line, pill } = verdict;
  useEffect(() => tell(verdict), [line, pill?.word, pill?.tone]);
  return null;
}

/** Reads what the Overview reads and tells the host's row how the host is; it draws nothing. */
function Watch({ host, tell }: Pick<PluginSurfaceProps, "host"> & { tell(verdict: HostVerdict): void }) {
  const { rows, reading } = useOverview(host);
  return <Tell verdict={hostVerdict(rows, reading)} tell={tell} />;
}

/**
 * The row of one of several hosts, which opens and folds its settings (B307). Folded it says how the host is, by the
 * Overview's rows; open they say it themselves, and nothing is read for the row. The reads stand beside the row, held on
 * their own, so whatever becomes of them the row can be pressed, and it keeps the keyboard's focus.
 */
function HostRow({
  label,
  open,
  onToggle,
  host,
  theme,
}: { label: string; open: boolean; onToggle(): void } & Pick<PluginSurfaceProps, "host" | "theme">) {
  const [verdict, setVerdict] = useState(HOST_CHECKING);
  return (
    <>
      <List
        lines="paseo"
        theme={theme}
        rows={[
          {
            key: "host",
            title: OVERVIEW_TEXTS.host(label),
            line: open ? null : { text: verdict.line },
            pill: open ? null : verdict.pill,
            more: null,
            opened: { open, held: false, onToggle },
          },
        ]}
      />
      {open ? null : (
        <Caught onAgain={() => undefined} theme={theme} instead={<Tell verdict={HOST_UNCHECKED} tell={setVerdict} />}>
          <Watch host={host} tell={setVerdict} />
        </Caught>
      )}
    </>
  );
}

/**
 * The plugin's one settings page (invariant L30): the bar with all its tabs, and under it the screen of the chosen one
 * (`chosen`, the host's). A line of a tab that leads to another tab changes this page and never opens it once more: a
 * second page over this one would draw the same chosen tab, so going back would seem to do nothing. On the web the page
 * then begins at its bar again and the keyboard goes on in the new tab.
 *
 * With several hosts Paseo draws such a page for each, one under the other: each is folded to one row to begin with
 * (`HostRow`) and opens by a press or by any way to one of its tabs. What was drawn once stays, only out of sight, so
 * nothing typed is lost by folding.
 */
export function SettingsTabs({
  chosen,
  screens,
  nav,
  ...props
}: PluginSurfaceProps & { chosen: ChosenTab; screens: TabScreens; nav: Nav }) {
  const tab = useChosenTab(chosen);
  const hosts = useHosts();
  const several = hosts.length > 1;
  const open = useHostOpen(chosen);
  const shown = !several || open;
  const [drawn, setDrawn] = useState(shown);
  if (shown && !drawn) setDrawn(true);
  const whole = useRef<View>(null);
  const bar = useRef<View>(null);
  const part = useRef<View>(null);
  // How often a line led to a tab here, or the tab was tried again, so that each time is seen: what was pressed is gone.
  const [led, setLed] = useState(0);
  const lead = () => setLed((times) => times + 1);
  const here: Nav = {
    ...nav,
    openTab: (id) => {
      if (isPage(id)) return nav.openTab(id);
      chosen.choose(id);
      lead();
    },
  };
  useEffect(() => {
    const start = bar.current as Scrolls | null;
    if (led === 0 || start?.scrollIntoView === undefined) return;
    // Where the bar is in sight already, the page stays as it stands.
    (part.current as Focuses | null)?.focus({ preventScroll: true });
    start.scrollIntoView({ block: "nearest" });
  }, [led]);
  useEffect(() => {
    if (!several) return chosen.alone();
    // Open because it was the only one: from here on that is as if the user had opened it.
    chosen.setOpen(chosen.isOpen());
    return undefined;
  }, [chosen, several]);
  // How often a way from elsewhere led to this host among several: its row then stands at the top.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const show = () => {
      if (chosen.takeAsked() && several) setAsked((times) => times + 1);
    };
    show();
    // Paseo opens a page of its own for each way, over this one: that one shows it. Only without one it is this page's.
    let late: ReturnType<typeof setTimeout> | undefined;
    const stop = chosen.subscribe(() => {
      clearTimeout(late);
      late = setTimeout(show, DRAWN_ANEW_MS);
    });
    return () => {
      clearTimeout(late);
      stop();
    };
  }, [chosen, several]);
  useEffect(() => {
    const start = whole.current as Scrolls | null;
    if (asked === 0 || start?.scrollIntoView === undefined) return;
    (part.current as Focuses | null)?.focus({ preventScroll: true });
    start.scrollIntoView({ block: "start" });
  }, [asked]);
  const Screen = screens[tab];
  return (
    <NavProvider value={here}>
      <Page compact={props.layout.compact}>
        {several ? (
          <View ref={whole} style={{ marginBottom: shown ? SPACE.l : 0 }}>
            <HostRow
              label={hosts.find(({ serverId }) => serverId === props.host.id)?.label ?? props.host.id}
              open={shown}
              onToggle={() => chosen.setOpen(!shown)}
              host={props.host}
              theme={props.theme}
            />
          </View>
        ) : null}
        {drawn ? (
          <View style={shown ? undefined : { display: "none" }}>
            <View
              ref={bar}
              // The room above it belongs to it, so a page that begins here again keeps it.
              style={{ alignItems: "flex-start", marginTop: -SPACE.s, paddingTop: SPACE.s, marginBottom: SPACE.xl }}
            >
              <Segments<SettingsTab>
                options={settingsTabs}
                chosen={tab}
                label={tabTitle}
                onChoose={chosen.choose}
                theme={props.theme}
              />
            </View>
            <View ref={part} role="tabpanel" aria-label={tabTitle(tab)} tabIndex={-1}>
              <Caught key={tab} onAgain={lead} theme={props.theme}>
                <Screen {...props} />
              </Caught>
            </View>
          </View>
        ) : null}
      </Page>
    </NavProvider>
  );
}
