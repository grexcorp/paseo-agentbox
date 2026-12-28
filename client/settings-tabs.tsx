import { Component, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { List } from "./list";
import {
  isPage,
  NavProvider,
  settingsTabs,
  tabTitle,
  useChosenTab,
  type ChosenTab,
  type Nav,
  type SettingsTab,
} from "./nav";
import { SPACE } from "./shapes";
import { TAB_FAILED_TEXTS } from "./ui-texts";
import { Page, Segments } from "./visuals";

/** The screen of each tab. */
export type TabScreens = Readonly<Record<SettingsTab, (props: PluginSurfaceProps) => ReactElement>>;

/** How the web brings a view into sight, scrolling whatever holds it; the phone app has nothing like it. */
type Scrolls = { scrollIntoView?(how: { block: "nearest" }): void };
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
 * whole page, with no way to another tab. React hands such a failure to a class alone, hence the one class here.
 */
class Caught extends Component<{ onAgain(): void; theme: PluginTheme; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    const again = () => {
      this.setState({ failed: false });
      this.props.onAgain();
    };
    return <TabFailed onAgain={again} theme={this.props.theme} />;
  }
}

/**
 * The plugin's one settings page (invariant L30): the bar with all its tabs, and under it the screen of the chosen one
 * (`chosen`, the host's). A line of a tab that leads to another tab changes this page and never opens it once more: a
 * second page over this one would draw the same chosen tab, so going back would seem to do nothing. On the web the page
 * then begins at its bar again and the keyboard goes on in the new tab.
 */
export function SettingsTabs({
  chosen,
  screens,
  nav,
  ...props
}: PluginSurfaceProps & { chosen: ChosenTab; screens: TabScreens; nav: Nav }) {
  const tab = useChosenTab(chosen);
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
  const Screen = screens[tab];
  return (
    <NavProvider value={here}>
      <Page compact={props.layout.compact}>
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
      </Page>
    </NavProvider>
  );
}
