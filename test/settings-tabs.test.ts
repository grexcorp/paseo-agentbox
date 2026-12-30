// The plugin's one settings page and its tabs (client/settings-tabs.tsx, client/nav.tsx, invariant L30).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { SCHEDULE_PUSH_KIND } from "../shared/switchboard/rpc";
import {
  chosenTab,
  DRAWN_ANEW_MS,
  isPage,
  navOf,
  openPushTab,
  SETTINGS_PAGE,
  SETTINGS_TABS,
  settingsTabs,
  tabTitle,
  type TabId,
} from "../client/nav";
import type { ListRow } from "../client/list";
import { SPACE, TARGET } from "../client/shapes";
import { typeScale } from "../client/type-scale";
import { HOST_CHECKING, HOST_UNCHECKED, OVERVIEW_TEXTS, type HostVerdict } from "../client/overview-view";
import { TAB_FAILED_TEXTS } from "../client/ui-texts";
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

/** The page run with one host's chosen tab, the app's only one but for `others`; `scrolls` as the web, else as the phone app. */
function page(scrolls: boolean, { chosen = chosenTab(), others = [] as string[] } = {}) {
  const outside: TabId[] = [];
  const done: string[] = [];
  const views = [
    { ...(scrolls ? { scrollIntoView: () => done.push("host scrolled") } : {}) },
    { ...(scrolls ? { scrollIntoView: () => done.push("scrolled") } : {}) },
    { focus: (how?: { preventScroll?: boolean }) => done.push(how?.preventScroll ? "focused in place" : "focused") },
  ];
  let asked = 0;
  let labels = ["h", ...others];
  const draw = mounted<[object], Drawn>(PAGE, "SettingsTabs", {
    ...{ isPage, settingsTabs, tabTitle, SPACE: {}, DRAWN_ANEW_MS },
    useRef: () => ({ current: views[asked++ % 3] }),
    useChosenTab: (of: typeof chosen) => of.get(),
    useHostOpen: (of: typeof chosen) => of.isOpen(),
    // The others are not connected: they count all the same, so none folds or opens as a connection goes and comes.
    useHosts: () =>
      labels.map((id) => ({ serverId: id, label: `server ${id}`, status: id === "h" ? "online" : "offline" })),
    Screen: "Screen",
    NavProvider: "NavProvider",
  });
  const screens = Object.fromEntries(settingsTabs.map((id) => [id, id]));
  const nav = { openTab: (id: TabId) => outside.push(id), openThreads: () => undefined };
  return {
    ...{ chosen, outside, done, leave: draw.leave },
    /** The app gets another host while the page stands. */
    joins: (id: string) => void (labels = [...labels, id]),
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

test("L30: a line that leads to another tab changes the page it stands on and never opens it once more; where a page can be scrolled so, its bar comes into sight and the focus goes to the tab's part", () => {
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
  // The phone app changes it in place too: a second page over this one would show the same tab when going back.
  const phone = page(false);
  navIn(phone.draw()).openTab("vault");
  assert.equal(barOf(phone.draw()).chosen, "vault");
  assert.deepEqual([phone.chosen.get(), phone.outside, phone.done], ["vault", [], []]);
});

test("L30: a tab that fails while it is drawn leaves the bar in place: its part alone says so with a way to try again, and another tab, or this one tried again, is drawn anew", () => {
  // The page draws the chosen tab's screen, and it alone, in the piece that catches, one of its own for each tab.
  const { chosen, draw, done } = page(true);
  const caught = () => {
    const drawn = draw();
    const [whole, one] = [drawnIn(drawn, "Caught"), drawnIn(drawn, "Caught")[0]!];
    assert.equal(whole.length, 1);
    assert.deepEqual([drawnIn(one, chosen.get()).length, drawnIn(one, "Segments").length], [1, 0]);
    return one.props;
  };
  assert.equal(caught().key, "settings");
  chosen.choose("vault");
  assert.equal(caught().key, "vault");
  // Tried again, the button that was pressed is gone: the focus goes to the tab's part.
  (caught().onAgain as () => void)();
  draw();
  assert.deepEqual(done, ["focused in place", "scrolled"]);

  // React hands a failure below it to `getDerivedStateFromError` and draws the piece with the state that gives.
  const piece = nodesIn(parseSource(PAGE, readFileSync(join(ROOT, PAGE), "utf8"))).find(
    (n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === "Caught",
  );
  const { outputText } = ts.transpileModule(`(${piece!.getText()})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: "element" },
  });
  type Piece = { state: object; props: object; render(): unknown };
  const Caught = (
    runInThisContext(`(({ Component, element, TabFailed }) => ${outputText.trim().replace(/;$/, "")})`) as (
      scope: object,
    ) => (new () => Piece) & { getDerivedStateFromError(error: unknown): object }
  )({
    Component: class {
      state = {};
      setState(next: object) {
        this.state = { ...this.state, ...next };
      }
    },
    element: (tag: string, props: object) => ({ tag, props }),
    TabFailed: "TabFailed",
  });
  const it = new Caught();
  let again = 0;
  it.props = { theme: "theme", children: "the tab", onAgain: () => again++ };
  assert.equal(it.render(), "the tab");
  it.state = Caught.getDerivedStateFromError(new Error("no"));
  const failed = it.render() as { tag: string; props: { theme: string; onAgain(): void } };
  assert.deepEqual([failed.tag, failed.props.theme], ["TabFailed", "theme"]);
  failed.props.onAgain();
  assert.deepEqual([it.render(), again], ["the tab", 1]);
  // Where something else is to stand in its place, that does.
  it.state = Caught.getDerivedStateFromError(new Error("no"));
  it.props = { ...it.props, instead: "something else" };
  assert.equal(it.render(), "something else");

  // What stands there then: one row that says it, whose button tries again.
  let pressed = 0;
  const drawn = mounted<[object], Drawn>(PAGE, "TabFailed", { SPACE, TAB_FAILED_TEXTS })({
    theme: {},
    onAgain: () => pressed++,
  });
  const rows = drawnIn(drawn, "List")[0]!.props.rows as ListRow[];
  assert.deepEqual(
    rows.map(({ title, line, action }) => [title, line?.text, action?.label]),
    [["This tab can't be shown", "Something went wrong here; the other tabs still work", "Try Again"]],
  );
  rows[0]!.action!.onPress();
  assert.equal(pressed, 1);
});

/** The host's row as the page draws it, null without one, and whether its tabs are out of sight or not there at all. */
function hostOf(drawn: Drawn) {
  const row = drawnIn(drawn, "HostRow")[0]?.props as { label: string; open: boolean; onToggle(): void } | undefined;
  const hidden = drawnIn(drawn, "View").some(
    ({ props, children }) =>
      (props.style as { display?: string } | undefined)?.display === "none" &&
      children.some((child) => drawnIn(child, "Segments").length > 0),
  );
  return { row: row ?? null, tabs: drawnIn(drawn, "Segments").length === 0 ? "none" : hidden ? "hidden" : "shown" };
}

test("B307: with several hosts each host's settings begin folded to one row that opens and folds them, and folding keeps the tab drawn; with one host nothing is added", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const alone = hostOf(page(true).draw());
  assert.deepEqual([alone.row, alone.tabs], [null, "shown"]);
  const { draw, chosen } = page(true, { others: ["b"] });
  const first = hostOf(draw());
  assert.deepEqual([first.row?.label, first.row?.open, first.tabs], ["server h", false, "none"]);
  first.row!.onToggle();
  const open = hostOf(draw());
  assert.deepEqual([open.row!.open, open.tabs], [true, "shown"]);
  chosen.choose("vault");
  open.row!.onToggle();
  // Still drawn, so what was typed there is kept, but out of sight.
  assert.deepEqual([hostOf(draw()).tabs, barOf(draw()).chosen], ["hidden", "vault"]);
  // Another page of the same host shows the same, one of another host is folded.
  chosen.setOpen(true);
  assert.equal(hostOf(page(true, { chosen, others: ["b"] }).draw()).tabs, "shown");
  assert.equal(hostOf(page(true, { others: ["b"] }).draw()).tabs, "none");
});

test("B307: every way to a tab opens that host alone and shows it at the top: the page Paseo opens for it, or the one that stands where it opens none", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const [a, b] = [page(true, { others: ["b"] }), page(true, { others: ["a"] })];
  a.draw();
  b.draw();
  navOf(app(), b.chosen).openTab("messages");
  assert.deepEqual([hostOf(a.draw()).tabs, hostOf(b.draw()).tabs], ["none", "shown"]);
  assert.equal(barOf(b.draw()).chosen, "messages");
  // The page over it shows the place once; the covered one takes neither the scroll nor the focus.
  const over = page(true, { chosen: b.chosen, others: ["a"] });
  over.draw();
  over.draw();
  t.mock.timers.tick(DRAWN_ANEW_MS);
  b.draw();
  assert.deepEqual([over.done, b.done, a.done], [["focused in place", "host scrolled"], [], []]);
  // Without a new page the one that stands does it.
  navOf(app(), b.chosen).openTab("vault");
  over.leave();
  t.mock.timers.tick(DRAWN_ANEW_MS);
  b.draw();
  assert.deepEqual(b.done, ["focused in place", "host scrolled"]);
  // The app's only host stays as it stands, and leaves nothing to be shown later.
  const one = page(true);
  navOf(app(), one.chosen).openTab("vault");
  one.draw();
  assert.deepEqual([one.done, one.chosen.takeAsked()], [[], false]);
});

test("B307: a second host that comes while the page stands folds nothing, also where Paseo draws the page anew; once the only host's page was left it is folded like every other", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const still = page(true);
  still.draw();
  still.joins("b");
  assert.equal(hostOf(still.draw()).tabs, "shown");
  t.mock.timers.tick(DRAWN_ANEW_MS);
  assert.equal(hostOf(still.draw()).row!.open, true);

  const before = page(true);
  before.draw();
  before.leave();
  const anew = page(true, { chosen: before.chosen, others: ["b"] });
  anew.draw();
  t.mock.timers.tick(DRAWN_ANEW_MS);
  assert.equal(hostOf(anew.draw()).tabs, "shown");

  // A way to a tab while it was the only one opens nothing for later either.
  const left = page(true);
  left.draw();
  navOf(app(), left.chosen).openTab("vault");
  const over = page(true, { chosen: left.chosen });
  over.draw();
  over.leave();
  t.mock.timers.tick(DRAWN_ANEW_MS);
  assert.equal(left.chosen.isOpen(), true, "a page below it still stands");
  left.leave();
  t.mock.timers.tick(DRAWN_ANEW_MS);
  assert.equal(hostOf(page(true, { chosen: left.chosen, others: ["b"] }).draw()).tabs, "none");
});

test("B307: a folded host's row says how the host is, by reads that are held beside it: a failure of them leaves a row that can be pressed and says that not everything is checked", () => {
  const pressed: string[] = [];
  const draw = mounted<[object], Drawn>(PAGE, "HostRow", { HOST_CHECKING, HOST_UNCHECKED, OVERVIEW_TEXTS });
  const row = (open: boolean) => {
    const drawn = draw({ label: "server-a", open, onToggle: () => pressed.push("row"), host: { id: "h" }, theme: {} });
    return { drawn, row: (drawnIn(drawn, "List")[0]!.props.rows as ListRow[])[0]! };
  };
  const first = row(false);
  assert.deepEqual(
    [first.row.title, first.row.line?.text, first.row.pill],
    ["Agentbox on server-a", "Checking…", null],
  );
  assert.deepEqual([first.row.opened?.open, first.row.opened?.held, first.row.more], [false, false, null]);
  first.row.opened!.onToggle();
  assert.deepEqual(pressed, ["row"]);
  // The reads are in the piece that catches, the row is not.
  const [caught] = drawnIn(first.drawn, "Caught");
  assert.deepEqual([drawnIn(caught!, "Watch").length, drawnIn(caught!, "List").length], [1, 0]);
  const told = drawnIn(first.drawn, "Watch")[0]!.props.tell as (verdict: HostVerdict) => void;
  told({ line: "Look at Boxes", pill: { word: "Not working", tone: "danger" } });
  assert.deepEqual([row(false).row.line?.text, row(false).row.pill?.word], ["Look at Boxes", "Not working"]);
  const instead = caught!.props.instead as Drawn;
  assert.deepEqual([instead.tag, instead.props.verdict], ["Tell", HOST_UNCHECKED]);
  // Open it says no more than its name, and nothing is read for it.
  const open = row(true);
  assert.deepEqual([open.row.line, open.row.pill, drawnIn(open.drawn, "Watch").length], [null, null, 0]);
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
