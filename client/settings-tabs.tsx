import { useEffect, useRef, useState, type ReactElement } from "react";
import { View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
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
import { Page, Segments } from "./visuals";

/** The screen of each tab. */
export type TabScreens = Readonly<Record<SettingsTab, (props: PluginSurfaceProps) => ReactElement>>;

/** How the web brings a view into sight, scrolling whatever holds it; the phone app has nothing like it. */
type Scrolls = { scrollIntoView?(how: { block: "nearest" }): void };
/** How the web gives a view the focus and leaves the page where it stands. */
type Focuses = { focus(how: { preventScroll: true }): void };

/**
 * The plugin's one settings page (invariant L30): the bar with all its tabs, and under it the screen of the chosen one
 * (`chosen`, the host's). A line of a tab that leads to another tab changes this page instead of opening it once more:
 * the page begins at its bar again, and the keyboard goes on in the new tab.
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
  // How often a line led to a tab here, so that each time is seen.
  const [led, setLed] = useState(0);
  const here: Nav = {
    ...nav,
    openTab: (id) => {
      if (isPage(id)) return nav.openTab(id);
      if ((bar.current as Scrolls | null)?.scrollIntoView === undefined) return nav.openTab(id);
      chosen.choose(id);
      setLed((times) => times + 1);
    },
  };
  useEffect(() => {
    if (led === 0) return;
    // Where the bar is in sight already, the page stays as it stands.
    (part.current as Focuses | null)?.focus({ preventScroll: true });
    (bar.current as Scrolls | null)?.scrollIntoView?.({ block: "nearest" });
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
          <Screen {...props} />
        </View>
      </Page>
    </NavProvider>
  );
}
