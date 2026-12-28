// The one sheet of a project (client/project-sheet.tsx): how it opens at a row, that Done always closes it, and that
// what is still being written ends without it and says at the project's row in Boxes when it failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { keep, keptOn, nextId } from "../client/box-kept";
import { NO_TAB_STATE } from "../client/boxes-view";
import { SHEET_PARTS, type SheetPart } from "../client/project-sheet-view";
import type { SheetState } from "../client/project-sheet";
import { SETTINGS_TEXTS, updateChanged } from "../client/settings-update";
import { drawnIn, functionIn, initializers, jsxIn, mounted, nodesIn, printed, type Drawn } from "./source-code";
import { sourcesIn } from "./sources";

const FILE = "client/project-sheet.tsx";
const PROJECT = { id: "p1", title: "Web shop", rootPath: "/home/user/projects/web-shop" };

const opened = (sheet: SheetState) => (sheet.at === null ? null : [sheet.at.id, [...sheet.at.open].sort()]);

test("the sheet opens at the row it was asked for, its rows open and close each by itself, and closed the focus goes back to the row it came from", async () => {
  const use = mounted<[], SheetState>(FILE, "useProjectSheet", {});
  const focused: string[] = [];
  const rowOf = (id: string) => ({ focus: () => focused.push(id) }) as never;
  for (const id of ["p1", "p2"]) use().pressOf(id)(rowOf(id));
  assert.equal(opened(use()), null);
  use().open("p1", "box");
  assert.deepEqual(opened(use()), ["p1", ["box"]]);
  use().toggle("services");
  assert.deepEqual(opened(use()), ["p1", ["box", "services"]]);
  use().toggle("box");
  assert.deepEqual(opened(use()), ["p1", ["services"]]);
  use().close();
  assert.equal(opened(use()), null);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(focused, ["p1"]);
  // Opened again it starts at the row asked for; a row gone meanwhile takes no focus, and nothing breaks.
  use().open("p2", "account");
  assert.deepEqual(opened(use()), ["p2", ["account"]]);
  use().pressOf("p2")(null);
  use().close();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(focused, ["p1"]);
});

/** `ProjectSheet` drawn with documents a test answers for, and what it asked of its tab. */
function sheetOf(hostId: string) {
  const writes: ((ok: boolean) => void)[] = [];
  const toasts: string[] = [];
  const closed: string[] = [];
  const documents = { status: "ready", values: {} };
  const draw = mounted<[object], Drawn>(FILE, "ProjectSheet", {
    useVaultSettings: () => documents,
    useSettings: () => documents,
    claudeSettingsDefinition: {},
    // A write under way until the test answers it, as one that waits for the daemon.
    useSettingsUpdater: () => (change: (values: object) => object) => {
      change({});
      return new Promise<boolean>((resolve) => writes.push(resolve));
    },
    useToast: () => ({ error: (text: string) => toasts.push(text) }),
    keep,
    nextId,
    updateChanged,
    SETTINGS_TEXTS,
  });
  let at: SheetState["at"] = null;
  const props = {
    projects: [PROJECT],
    asking: false,
  };
  const render = () =>
    draw({
      hostId,
      sheet: { at, close: () => (closed.push(at?.id ?? ""), (at = null)) },
      work: { projects: props.projects, asking: props.asking },
      lines: "strong",
      theme: {},
    });
  return {
    render,
    props,
    writes,
    toasts,
    closed,
    open: (part: SheetPart) => (at = { id: PROJECT.id, open: new Set([part]) }),
    close: () => (at = null),
    sheet: () => drawnIn(render(), "Sheet")[0],
  };
}

test("Done and X close the sheet also while something is written; the write goes on, and what became of it stands at the project's row in Boxes", async () => {
  const host = "host-closed";
  const one = sheetOf(host);
  one.open("account");
  const save = one.sheet()!.props.saveAccount as (change: (v: object) => object) => Promise<boolean>;
  const saving = save((values) => ({ values, problem: null }));
  assert.equal(one.writes.length, 1);
  one.close();
  assert.equal(one.sheet(), undefined, "nothing holds it open");
  assert.equal(keptOn(host).tab.unsaved.size, 0, "not known yet, so nothing is said");
  one.writes[0]!(false);
  assert.equal(await saving, false);
  assert.deepEqual(one.toasts, [SETTINGS_TEXTS.notSaved]);
  assert.deepEqual(
    [...keptOn(host).tab.unsaved].map(([key, { said }]) => [key, said]),
    [["account:p1", SETTINGS_TEXTS.notSaved]],
  );
  // The next write of the same part that is saved takes it away, one of another part does not.
  one.open("account");
  (one.sheet()!.props.wroteServices as (said: string | null) => void)(null);
  assert.equal(keptOn(host).tab.unsaved.size, 1);
  const again = (one.sheet()!.props.saveAccount as typeof save)((values) => ({ values, problem: null }));
  one.writes[1]!(true);
  assert.equal(await again, true);
  assert.equal(keptOn(host).tab.unsaved.size, 0);
  assert.deepEqual(keptOn("another-host").tab, NO_TAB_STATE);
});

test("a refused change of the account is said with its own reason, and nothing is written", async () => {
  const host = "host-refused";
  const one = sheetOf(host);
  one.open("account");
  const save = one.sheet()!.props.saveAccount as (change: (v: object) => object) => Promise<boolean>;
  const saving = save((values) => ({ values, problem: "That account is gone." }));
  one.writes[0]!(true);
  assert.equal(await saving, false);
  assert.deepEqual(
    [...keptOn(host).tab.unsaved.values()].map(({ said }) => said),
    ["That account is gone."],
  );
});

test("a project that goes away closes its sheet without a word", () => {
  const one = sheetOf("host-gone");
  one.open("box");
  assert.ok(one.sheet());
  one.props.projects = [];
  assert.equal(one.sheet(), undefined);
  assert.deepEqual([one.closed, one.toasts], [["p1"], []]);
  assert.equal(one.sheet(), undefined);
});

test("one dialog at a time: while a dialog of the box or the order is open the sheet waits, its rows as they were", () => {
  const one = sheetOf("host-asking");
  one.open("more");
  assert.equal(one.sheet()!.props.open, true);
  one.props.asking = true;
  assert.equal(one.sheet()!.props.open, false);
  one.props.asking = false;
  assert.deepEqual([one.sheet()!.props.open, [...(one.sheet()!.props.parts as Set<string>)]], [true, ["more"]]);
  (one.sheet()!.props.order as () => void)();
  assert.equal(one.sheet()!.props.open, false);
  const [dialog] = drawnIn(one.render(), "OrderDialog");
  (dialog!.props.close as () => void)();
  assert.equal(one.sheet()!.props.open, true);
});

test("the sheet's end only closes it: no write holds Done or X back, and its rows stand in one card in their order", () => {
  const sheet = functionIn(FILE, "Sheet");
  const [dialog] = jsxIn(sheet, "Dialog");
  assert.equal(dialog!.attributes.get("close"), "sheet.close");
  assert.deepEqual(
    jsxIn(sheet, "DialogDone").map((end) => [end.attributes.get("says"), end.attributes.get("close")]),
    [['"Changes save right away"', "sheet.close"]],
  );
  const done = jsxIn(functionIn("client/visuals.tsx", "DialogDone"), "Button");
  assert.deepEqual(
    done.map((b) => [b.attributes.get("onPress"), b.attributes.has("disabled"), b.attributes.has("work")]),
    [["close", false, false]],
  );
  const rows = printed(initializers(sheet, "rows")[0]!);
  const places = SHEET_PARTS.map((part) => rows.search(new RegExp(`part\\(\\s*"${part}"`)));
  assert.ok(
    places.every((place, i) => place >= 0 && (i === 0 || place > places[i - 1]!)),
    places.join(),
  );
  assert.equal(jsxIn(sheet, "List").length, 1);
});

test("one sheet for a project: Boxes opens it at its box, Agent Vault at its services, Claude accounts at its account", () => {
  const opens = sourcesIn(["client"]).flatMap(([file, code]) =>
    [...code.matchAll(/sheet\.open\(id, "(\w+)"\)/g)].map((m) => [file, m[1]]),
  );
  assert.deepEqual(opens, [
    ["client/boxes-screen.tsx", "box"],
    ["client/claude-screen.tsx", "account"],
    ["client/project-services.tsx", "services"],
  ]);
  // Its services and its account are written by the functions the tabs had, no others.
  const names = nodesIn(functionIn(FILE, "Sheet")).map((n) => n.getText());
  assert.ok(names.includes("ProjectServicesEditor") && names.includes("ProjectAccount"));
});
