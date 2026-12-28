import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useHosts, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useProjectsOf } from "./host-projects";
import { openBoxesOf } from "./hosts";
import { RESOURCES_KEY } from "./keys";
import { List, Section } from "./list";
import { useNav } from "./nav";
import { readAgainHead, useReadAgain } from "./read-again";
import { ResourcesPicture } from "./resources-picture";
import { useHostsTried, useResources } from "./resources-read";
import { RESOURCES_TEXTS } from "./resources-texts";
import {
  BAR_MS,
  BARS,
  boxTitles,
  firstRead,
  hostLine,
  hostsView,
  resourcesPlace,
  resourcesView,
  ALL_HOSTS,
} from "./resources-view";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { AttentionCard, Facts, Page, Prose, Segments } from "./visuals";
import { grow } from "./words";

/*
 * The *Resources* screen (invariant B45): what this host and each running box use right now and over the last minutes,
 * live while it is open, and where the app has more hosts, the same of each of them (B50). It only shows; what a box may
 * use is set in the Boxes tab, where a press on a box leads. What it shows comes from `client/resources-view.ts`, the
 * picture from `client/resources-picture.tsx`.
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
  const [choice, setChoice] = useState(ALL_HOSTS);
  const { options, chosen, shown } = hostsView(useHostsTried(useHosts(), seen), host, choice);
  const reads = useResources(shown, seen);
  const { projects, refs } = useTabProjects(host.id);
  const others = shown.filter(({ own, link }) => !own && link === "on").map(({ id }) => id);
  const theirs = useProjectsOf(others, seen);
  const again = useReadAgain(RESOURCES_KEYS);
  const [explained, setExplained] = useState(false);
  const { factor } = grow(theme);
  const parts = shown.map((of, i) => {
    const read = reads[i]!;
    const view = resourcesView(read.answers, boxTitles(of.own ? projects : (theirs[others.indexOf(of.id)] ?? [])));
    const place = width === null ? null : resourcesPlace(width, factor, view?.boxes?.length ?? 0);
    return { ...of, view, place, line: hostLine(of, read), waits: firstRead(of, read) };
  });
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
          {options.length === 0 ? null : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              accessibilityLabel={T.hosts.label}
              // It cuts off what stands over its edge: room for what a finger hits above and below the pills.
              contentContainerStyle={{ paddingVertical: SPACE.m }}
              style={{ flexGrow: 0, marginTop: -SPACE.m, marginBottom: SPACE.xl - SPACE.m }}
            >
              <Segments
                options={options.map(({ id }) => id)}
                chosen={chosen}
                label={(id) => options.find((option) => option.id === id)?.title ?? id}
                onChoose={setChoice}
                theme={theme}
              />
            </ScrollView>
          )}
          <Section
            title={T.now}
            action={readAgainHead(again)}
            info={{
              label: T.about.label,
              open: explained,
              onToggle: () => setExplained(!explained),
              children: (
                <AttentionCard theme={theme} lines="strong">
                  <Prose key="what" lines={[T.about.what(options.length > 0)]} theme={theme} />
                  <Facts
                    key="facts"
                    facts={[
                      { label: T.memory, value: T.about.memory },
                      { label: T.processor, value: T.about.processor },
                      ...(parts.some(({ place }) => place !== null && place.sides !== 0)
                        ? [{ label: T.about.line, value: T.about.lines }]
                        : []),
                      { label: T.about.bars, value: T.about.time(BAR_MS, BARS) },
                    ]}
                    theme={theme}
                  />
                </AttentionCard>
              ),
            }}
            reading={parts.every(({ waits }) => waits) ? { rows: 3, lines: "strong" } : null}
            theme={theme}
          >
            {/* A host and its boxes stand closer together than two hosts. */}
            <View style={{ gap: SPACE.xl }}>
              {parts.map(({ id, own, title, view, place, line }) =>
                line !== null || view === null ? (
                  <List
                    key={id}
                    rows={[{ key: "host", lead: { icon: "Server" }, title, line }]}
                    lines="strong"
                    theme={theme}
                  />
                ) : place === null ? null : (
                  <ResourcesPicture
                    key={id}
                    view={view}
                    title={title}
                    place={place}
                    refs={own ? refs : null}
                    theme={theme}
                    onBox={() => (own ? nav.openTab("boxes") : void openBoxesOf(id))}
                  />
                ),
              )}
            </View>
          </Section>
        </Page>
      </View>
    </ScrollView>
  );
}
