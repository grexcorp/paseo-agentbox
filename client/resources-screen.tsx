import { useState } from "react";
import { ScrollView, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { RESOURCES_KEY } from "./keys";
import { Section } from "./list";
import { useNav } from "./nav";
import { readAgainHead, useReadAgain } from "./read-again";
import { ResourcesPicture } from "./resources-picture";
import { useResources } from "./resources-read";
import { RESOURCES_TEXTS } from "./resources-texts";
import { BAR_MS, BARS, boxTitles, resourcesPlace, resourcesView } from "./resources-view";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { AttentionCard, Facts, Notice, Page, Prose } from "./visuals";
import { grow } from "./words";

/*
 * The *Resources* screen (invariant B45): what this host and each running box use right now and over the last minutes,
 * live while it is open. It only shows; what a box may use is set in the Boxes tab, where a press on a box leads. What it
 * shows comes from `client/resources-view.ts`, the picture from `client/resources-picture.tsx`.
 */

const T = RESOURCES_TEXTS;
const RESOURCES_KEYS = [RESOURCES_KEY];

export function ResourcesScreen(props: PluginScreenProps) {
  // Another host has boxes and a time of its own.
  return <ResourcesPage key={props.host.id} {...props} />;
}

function ResourcesPage({ theme, host, layout }: PluginScreenProps) {
  const nav = useNav();
  const [width, setWidth] = useState<number | null>(null);
  // Hidden behind another screen the page has no width: then it asks for nothing, and stands as it was when it is back.
  const [seen, setSeen] = useState(true);
  const { answers, failed } = useResources(seen);
  const { projects, refs } = useTabProjects(host.id);
  const again = useReadAgain(RESOURCES_KEYS);
  const [explained, setExplained] = useState(false);
  const view = resourcesView(answers, boxTitles(projects));
  const place = width === null ? null : resourcesPlace(width, grow(theme).factor, view?.boxes?.length ?? 0);
  const measured = (now: number) => {
    setSeen(now > 0);
    if (now > 0) setWidth(now);
  };
  return (
    <ScrollView contentContainerStyle={{ padding: SPACE.l }}>
      <View
        style={{ width: "100%", maxWidth: 1320, alignSelf: "center" }}
        onLayout={(event) => measured(event.nativeEvent.layout.width)}
      >
        <Page compact={layout.compact}>
          <Section
            title={T.now}
            action={readAgainHead(again)}
            info={{
              label: T.about.label,
              open: explained,
              onToggle: () => setExplained(!explained),
              children: (
                <AttentionCard theme={theme} lines="strong">
                  <Prose key="what" lines={[T.about.what]} theme={theme} />
                  <Facts
                    key="facts"
                    facts={[
                      { label: T.memory, value: T.about.memory },
                      { label: T.processor, value: T.about.processor },
                      ...(place === null || place.sides === 0 ? [] : [{ label: T.about.line, value: T.about.lines }]),
                      { label: T.about.bars, value: T.about.time(BAR_MS, BARS) },
                    ]}
                    theme={theme}
                  />
                </AttentionCard>
              ),
            }}
            reading={view === null && !failed ? { rows: 3, lines: "strong" } : null}
            theme={theme}
          >
            {view === null ? (
              <AttentionCard theme={theme} lines="strong">
                <Notice text={T.failed} theme={theme} />
              </AttentionCard>
            ) : place === null ? null : (
              <ResourcesPicture
                view={view}
                title={host.label}
                place={place}
                refs={refs}
                theme={theme}
                onBox={() => nav.openTab("boxes")}
              />
            )}
          </Section>
        </Page>
      </View>
    </ScrollView>
  );
}
