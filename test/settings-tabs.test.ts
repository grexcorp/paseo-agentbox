// The plugin's one settings page and its tabs (client/settings-tabs.tsx, client/nav.tsx, invariant L30).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { SCHEDULE_PUSH_KIND } from "../shared/switchboard/rpc";
import {
  chosenTab,
  isPage,
  navOf,
  openPushTab,
  SETTINGS_PAGE,
  SETTINGS_TABS,
  settingsTabs,
  tabTitle,
  type TabId,
} from "../client/nav";
import { TARGET } from "../client/shapes";
import { typeScale } from "../client/type-scale";
import { drawnIn, functionIn, jsxIn, mounted, nodesIn, objectOf, parseSource, type Drawn } from "./source-code";
import { ROOT } from "./sources";

const PAGE = "client/settings-tabs.tsx";
const entry = parseSource("index.client.tsx", readFileSync(join(ROOT, "index.client.tsx"), "utf8"));

/** What a host's app does with the plugin's ways: an ID it does not know throws, as Paseo's openSettings does. */
function app() {
  const opened: string[] = [];
  return {
    opened,
    openSettings: (id: string) => {
      if (id !== "settings") throw new Error(`Plugin settings screen is unavailable: ${id}`);
      opened.push(id);
    },
    openScreen: ({ screenId }: { screenId: string }) => void opened.push(`screen ${screenId}`),
  };
}

test("L30: the plugin registers one settings page, under the ID the first tab always had, so Paseo draws no tab bar of its own and a link to it still opens", () => {
  const added = nodesIn(entry).filter(
    (n): n is ts.CallExpression => ts.isCallExpression(n) && n.expression.getText().endsWith(".addSettingsScreen"),
  );
  assert.equal(added.length, 1);
  assert.equal(objectOf(added[0]!.arguments[0]).get("id"), "SETTINGS_PAGE");
  assert.equal(SETTINGS_PAGE, "settings");
  // Once, not once for each of a list.
  for (let at: ts.Node = added[0]!.parent; !ts.isSourceFile(at); at = at.parent)
    assert.ok(!ts.isArrowFunction(at) && !ts.isIterationStatement(at, false), at.getText().slice(0, 80));
});

test("L30: every way to a tab opens the one page with that tab, also when the page is open already, and each host keeps its own; the first tab is the Overview", () => {
  const [a, b] = [chosenTab(), chosenTab()];
  const [here, there] = [app(), app()];
  assert.deepEqual([a.get(), b.get()], ["settings", "settings"]);
  assert.equal(settingsTabs[0], "settings");
  const seen: string[] = [];
  const stop = a.subscribe(() => seen.push(a.get()));
  for (const id of settingsTabs.slice(1)) {
    navOf(here, a).openTab(id);
    assert.equal(a.get(), id);
  }
  assert.deepEqual(
    here.opened,
    settingsTabs.slice(1).map(() => "settings"),
  );
  assert.deepEqual(seen, settingsTabs.slice(1));
  stop();
  navOf(here, a).openTab("vault");
  assert.equal(seen.length, settingsTabs.length - 1);
  // The Connections page is no tab: the page behind it keeps the one it has.
  navOf(here, a).openTab("connections");
  assert.deepEqual([a.get(), here.opened.at(-1)], ["vault", "screen connections"]);
  // The push about a schedule set by an agent.
  const push = { kind: SCHEDULE_PUSH_KIND };
  openPushTab({ event: { data: push }, openSettings: navOf(there, b).openTab });
  assert.deepEqual([b.get(), there.opened, a.get()], ["messages", ["settings"], "vault"]);
});

test("L30: the entry hands every way to a tab to the one that knows the tab: the panel, the push and the page itself", () => {
  const code = entry.getText();
  assert.match(code, /openSettings=\{\(\) => nav\.openTab\("vault"\)\}/);
  assert.match(code, /openPushTab\(\{ event: push\.event, openSettings: navOf\(push, chosen\)\.openTab \}\)/);
  assert.doesNotMatch(code, /client\.openSettings\(/);
});

/** The page run with one host's chosen tab; `scrolls` as the web, else as the phone app. */
function page(scrolls: boolean) {
  const chosen = chosenTab();
  const outside: TabId[] = [];
  const done: string[] = [];
  const views = [
    { ...(scrolls ? { scrollIntoView: () => done.push("scrolled") } : {}) },
    { focus: (how?: { preventScroll?: boolean }) => done.push(how?.preventScroll ? "focused in place" : "focused") },
  ];
  let asked = 0;
  const draw = mounted<[object], Drawn>(PAGE, "SettingsTabs", {
    ...{ isPage, settingsTabs, tabTitle, SPACE: {} },
    useRef: () => ({ current: views[asked++ % 2] }),
    useChosenTab: (of: typeof chosen) => of.get(),
    Screen: "Screen",
    NavProvider: "NavProvider",
  });
  const screens = Object.fromEntries(settingsTabs.map((id) => [id, id]));
  const nav = { openTab: (id: TabId) => outside.push(id), openThreads: () => undefined };
  return {
    ...{ chosen, outside, done },
    draw: () => draw({ chosen, screens, nav, host: { id: "h" }, theme: {}, layout: { compact: false } }),
  };
}

const barOf = (drawn: Drawn) =>
  drawnIn(drawn, "Segments")[0]!.props as Record<string, never> & {
    options: string[];
    chosen: string;
    label(id: string): string;
    onChoose(id: string): void;
  };
const navIn = (drawn: Drawn) => drawnIn(drawn, "NavProvider")[0]!.props.value as { openTab(id: TabId): void };

test("L30: the page shows every tab by its title, the chosen one's screen under it, read as that tab's part; a press chooses another", () => {
  const { chosen, draw, outside } = page(true);
  const bar = barOf(draw());
  assert.deepEqual(
    bar.options.map(bar.label),
    SETTINGS_TABS.filter(({ id }) => !isPage(id)).map(({ title }) => title),
  );
  assert.equal(bar.chosen, "settings");
  bar.onChoose("boxes");
  assert.equal(chosen.get(), "boxes");
  const now = draw();
  assert.equal(barOf(now).chosen, "boxes");
  const [part] = drawnIn(now, "View").filter(({ props }) => props.role === "tabpanel");
  assert.equal(part!.props["aria-label"], "Boxes");
  assert.deepEqual(outside, []);
});

test("L30: a line that leads to another tab changes the page it stands on and begins at its top, with the focus on the tab's part; only where a page can't be scrolled so it opens anew", () => {
  const web = page(true);
  navIn(web.draw()).openTab("vault");
  web.draw();
  assert.deepEqual([web.chosen.get(), web.outside, web.done], ["vault", [], ["focused in place", "scrolled"]]);
  // Led there again, also to the tab that is open, it does so again.
  navIn(web.draw()).openTab("vault");
  web.draw();
  assert.equal(web.done.length, 4);
  // The Connections page is a page of its own.
  navIn(web.draw()).openTab("connections");
  assert.deepEqual([web.chosen.get(), web.outside], ["vault", ["connections"]]);
  const phone = page(false);
  navIn(phone.draw()).openTab("vault");
  assert.deepEqual([phone.outside, phone.done], [["vault"], []]);
});

test("L30: the arrow keys go from tab to tab and around, Home and End to the first and the last; every other key, and a key with another held, is left to the app", () => {
  const to = mounted<[object, number, number], number | null>("client/visuals.tsx", "arrowed", {});
  const key = (name: string, at = 0, held = {}) => to({ key: name, ...held }, at, 6);
  assert.deepEqual(
    ["ArrowRight", "ArrowLeft", "Home", "End"].map((name) => key(name)),
    [1, 5, 0, 5],
  );
  assert.deepEqual([key("ArrowRight", 5), key("ArrowLeft", 5)], [0, 4]);
  assert.deepEqual(
    ["Enter", " ", "Tab", "a"].map((name) => key(name)),
    [null, null, null, null],
  );
  for (const held of ["altKey", "ctrlKey", "metaKey", "shiftKey"])
    assert.equal(key("ArrowLeft", 1, { [held]: true }), null);
  // The bar chooses the tab a key leads to and gives it the focus; the chosen one alone is reached by the Tab key.
  const chosen: string[] = [];
  const focused: string[] = [];
  const colors = { text: "", quiet: "", edge: "", fill: "" };
  const drawn = mounted<[object], Drawn>("client/visuals.tsx", "Segments", {
    ...{ typeScale, TARGET, arrowed: to, PILL_TRACK: 0, WEIGHTS: {}, Platform: { OS: "web" } },
    ...{ useControlSizing: () => "pointer", selectionColors: () => colors, segmentTrack: () => "" },
    useRef: () => ({ current: { get: (id: string) => ({ focus: () => focused.push(id) }) } }),
    ...{ Pressable: "Pressable", Text: "Text", WordSlot: "WordSlot" },
  })({
    ...{ options: ["one", "two", "three"], chosen: "three", label: (id: string) => id, theme: {} },
    onChoose: (id: string) => chosen.push(id),
  });
  assert.deepEqual(
    drawnIn(drawn, "Pressable").map(({ props }) => props.tabIndex),
    [-1, -1, 0],
  );
  const [bar] = drawnIn(drawn, "View").filter(({ props }) => props.accessibilityRole === "tablist");
  const press = bar!.props.onKeyDown as (press: object) => void;
  let kept = 0;
  for (const name of ["ArrowRight", "Enter", "ArrowLeft"]) press({ key: name, preventDefault: () => kept++ });
  assert.deepEqual([chosen, focused, kept], [["one", "two"], ["one", "two"], 2]);
});

test("L30: every tab is in sight at any width: a row of segments breaks into lines, and a segment is as wide chosen as not, so choosing one moves none", () => {
  const segments = functionIn("client/visuals.tsx", "Segments");
  const [track] = jsxIn(segments, "View");
  assert.equal(objectOf(track!.values.get("style")).get("flexWrap"), '"wrap"');
  const [slot] = jsxIn(segments, "WordSlot");
  assert.equal(slot!.attributes.get("sizers"), "[word(true), word(false)]");
  assert.equal(slot!.attributes.get("shown"), "word(on)");
  assert.equal(jsxIn(functionIn(PAGE, "SettingsTabs"), "ScrollView").length, 0);
});
