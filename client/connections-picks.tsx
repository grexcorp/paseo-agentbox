import { useState, type ReactNode, type Ref } from "react";
import { Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { quietTextColor } from "./colors";
import type { FocusView, Pick, PickSection, Thing } from "./connections-focus";
import { CONNECTION_TEXTS } from "./connections-texts";
import { CORNERS } from "./edges";
import { SPACE } from "./shapes";
import type { ProjectRefs } from "./tab-projects";
import { AccountMark, ProjectMark, ToneIcon } from "./visuals";
import { grow, Words } from "./words";

/*
 * The list at the left of the Connections page: every project under its account, every service, every account, or what
 * a search finds, each a line that puts its thing in the middle. A line is lower than a row of the plugin's lists and
 * has no card around it, as in Paseo's own sidebar: it leads through the page and says nothing but a name and its signs.
 */

const T = CONNECTION_TEXTS.page;

export function Picks({
  sections,
  empty,
  marked,
  touch,
  refs,
  theme,
  line,
  onPick,
}: {
  sections: readonly PickSection[];
  empty: FocusView["empty"];
  /** Whether the thing in the middle is marked; not on a phone before one is chosen, where nothing is in the middle yet. */
  marked: boolean;
  /** Lines as high as a finger needs. */
  touch: boolean;
  refs: ProjectRefs;
  theme: PluginTheme;
  /** The chosen line, which the list keeps in sight. */
  line: Ref<View>;
  onPick(thing: Thing): void;
}) {
  const quiet = quietTextColor(theme.colors);
  if (empty !== null)
    return (
      <View style={{ paddingHorizontal: SPACE.s, gap: SPACE.xs }}>
        <Words theme={theme} size="base" style={{ color: theme.colors.foreground }}>
          {empty.label}
        </Words>
        {empty.hint === null ? null : (
          <Words theme={theme} size="small" line="small" style={{ color: quiet }}>
            {empty.hint}
          </Words>
        )}
      </View>
    );
  return (
    <View style={{ gap: SPACE.l }}>
      {sections.map((section) => (
        <View key={section.key}>
          {section.title === null ? null : (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE.m,
                paddingHorizontal: SPACE.s,
                marginBottom: SPACE.xs,
              }}
            >
              {section.account === null ? null : (
                <View style={{ width: grow(theme).px(16), alignItems: "center" }}>
                  <AccountMark mark={section.account.mark} theme={theme} />
                </View>
              )}
              <Words
                theme={theme}
                size="small"
                line="small"
                accessibilityRole="header"
                style={{ flex: 1, color: quiet }}
              >
                {section.title}
              </Words>
              <Words theme={theme} size="small" line="small" style={{ color: quiet }}>
                {section.picks.length}
              </Words>
            </View>
          )}
          {section.picks.map((pick) => {
            const chosen = marked && pick.chosen;
            return (
              <PickLine
                key={`${pick.thing.kind} ${pick.thing.key}`}
                pick={{ ...pick, chosen, linked: marked && pick.linked }}
                touch={touch}
                refs={refs}
                theme={theme}
                line={chosen ? line : undefined}
                onPress={() => onPick(pick.thing)}
              />
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** One line of the list. */
function PickLine({
  pick,
  touch,
  refs,
  theme,
  line,
  onPress,
}: {
  pick: Pick;
  touch: boolean;
  refs: ProjectRefs;
  theme: PluginTheme;
  line: Ref<View> | undefined;
  onPress(): void;
}) {
  const quiet = quietTextColor(theme.colors);
  const { px } = grow(theme);
  return (
    <Line
      lead={
        pick.account !== null ? (
          <AccountMark mark={pick.account.mark} theme={theme} />
        ) : pick.thing.kind === "service" ? (
          <Icon name="KeyRound" size={px(16)} color={quiet} />
        ) : (
          <ProjectMark id={pick.thing.key} refs={refs} theme={theme} />
        )
      }
      title={pick.title}
      said={T.said(pick.title, pick.linked, pick.needsLook)}
      chosen={pick.chosen}
      touch={touch}
      theme={theme}
      line={line}
      onPress={onPress}
    >
      {/* Room for both signs also without one, so a sign that comes or goes breaks no name anew. */}
      <View
        style={{
          width: 2 * px(14) + SPACE.xs,
          marginLeft: -SPACE.xs,
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: SPACE.xs,
        }}
      >
        {pick.linked ? <Icon name="Check" size={px(14)} color={quiet} /> : null}
        {pick.needsLook ? <ToneIcon tone="warning" size={px(14)} theme={theme} /> : null}
      </View>
    </Line>
  );
}

/** The way back to the list where one thing has the page to itself (a phone): a line of the list that points back. */
export function BackLine({ theme, onPress }: { theme: PluginTheme; onPress(): void }) {
  return (
    <Line
      lead={<Icon name="ChevronLeft" size={grow(theme).px(16)} color={quietTextColor(theme.colors)} />}
      title={T.back}
      touch
      theme={theme}
      onPress={onPress}
    />
  );
}

/** What is pressed: a mark, a name, which breaks into lines where it is long, and its signs. */
function Line({
  lead,
  title,
  said = title,
  chosen = false,
  touch,
  theme,
  line,
  onPress,
  children,
}: {
  lead: ReactNode;
  title: string;
  /** Its name as it is read out, with what its signs say. */
  said?: string;
  chosen?: boolean;
  touch: boolean;
  theme: PluginTheme;
  line?: Ref<View>;
  onPress(): void;
  children?: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const { colors } = theme;
  return (
    <Pressable
      ref={line}
      accessibilityRole="button"
      accessibilityLabel={said}
      accessibilityState={{ selected: chosen }}
      aria-current={chosen ? true : undefined}
      onPress={onPress}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE.m,
        paddingHorizontal: SPACE.s,
        paddingVertical: touch ? SPACE.m : SPACE.s,
        ...CORNERS.field,
        backgroundColor: chosen || pressed ? colors.surface2 : over ? colors.surface1 : "transparent",
      })}
    >
      <View style={{ width: grow(theme).px(16), alignItems: "center" }}>{lead}</View>
      <Words theme={theme} size="base" line="base" style={{ flex: 1, color: colors.foreground }}>
        {title}
      </Words>
      {children}
    </Pressable>
  );
}
