// Paseo's settings rows in the plugin (client/paseo-rows.tsx, invariant L29): each keeps the padding of a card, also
// where Paseo pulls it out to the edge of a card of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { ROW_PADDING, missingPadding } from "../client/shapes";
import { CLIENT } from "./client-program";
import { functionIn, jsxIn, mounted, nodesIn, parseSource, type Drawn } from "./source-code";

const FILE = "client/paseo-rows.tsx";

/** What the web gives of a view: where it stands and how wide it is. */
const at = (left: number, width: number) => ({ getBoundingClientRect: () => ({ left, width }) });

/** The row's box, 600 wide at 100, and the mark at its right end, `room` from the box's edge, all drawn at `scale`. */
const placed = (room: number, scale = 1) => {
  const width = 600 * scale;
  return { box: { left: 100, width }, mark: { left: 100 + width - (room + 10) * scale, width: 10 * scale } };
};

test("L29: a row of Paseo gets what its place lacks of a card's padding: nothing where Paseo gives it all, all of it where Paseo pulls the row out to its own card's edge, the rest in between", () => {
  const missing = (room: number, scale?: number) => {
    const { box, mark } = placed(room, scale);
    return missingPadding(box, mark, 10);
  };
  assert.equal(ROW_PADDING, 16);
  assert.deepEqual([missing(16), missing(0), missing(8), missing(24)], [0, 16, 8, 0]);
  // A row pulled out further than its padding stands over the edge: that comes back too.
  assert.equal(missing(-4), 20);
  // A dialog that is still growing draws all of it smaller, and is measured as large as it will be.
  assert.deepEqual([missing(16, 0.95), missing(0, 0.95)], [0, 16]);
  // Where the row breaks into lines its end stands at the left, as far from that edge.
  assert.equal(missingPadding({ left: 100, width: 600 }, { left: 116, width: 10 }, 10), 0);
  assert.equal(missingPadding({ left: 100, width: 600 }, { left: 100, width: 10 }, 10), 16);
  // What is not laid out yet says nothing.
  assert.equal(missingPadding({ left: 0, width: 0 }, { left: 0, width: 0 }, 10), null);
});

/** The piece that measures, run with its two views standing where `where` says; answers how far in its row stands. */
function inset(where: () => { box: unknown; mark: unknown }) {
  let asked = 0;
  const draw = mounted<[object], Drawn>(FILE, "Inset", {
    ...{ missingPadding, MARK: 10, hidden: {} },
    placeOf: (view: { getBoundingClientRect(): object }, then: (place: object) => void) =>
      then(view.getBoundingClientRect()),
    useRef: () => {
      const which = asked++ % 2 === 0 ? "box" : "mark";
      return {
        get current() {
          return where()[which];
        },
      };
    },
    useLayoutEffect: firstTime(),
  });
  return () => {
    const outer = draw({ children: null });
    return {
      padding: (outer.children.at(-1)!.props.style as { paddingHorizontal: number }).paddingHorizontal,
      laidOut: outer.props.onLayout as () => void,
    };
  };
}

/** An effect without anything it reads: run once, right where it is asked for. */
function firstTime(): (effect: () => void) => void {
  let ran = false;
  return (effect) => {
    if (ran) return;
    ran = true;
    effect();
  };
}

test("L29: the padding is measured before the row is seen, and once more when its place changes its size, so a row first drawn hidden is right too", () => {
  const nested = inset(() => ({ box: at(100, 600), mark: at(690, 10) }));
  assert.equal(nested().padding, 16);
  const plain = inset(() => ({ box: at(100, 600), mark: at(674, 10) }));
  assert.equal(plain().padding, 0);
  let shown = false;
  const later = inset(() => (shown ? { box: at(100, 600), mark: at(690, 10) } : { box: at(0, 0), mark: at(0, 0) }));
  const first = later();
  assert.equal(first.padding, 0);
  shown = true;
  first.laidOut();
  assert.equal(later().padding, 16);
});

test("L29: every row of Paseo the plugin has is drawn inside the piece that measures, which takes it before the first paint, and its own measure is neither seen, read nor pressed", () => {
  const source = parseSource(FILE, readFileSync(join(CLIENT, "paseo-rows.tsx"), "utf8"));
  const rows = nodesIn(source).filter(
    (n): n is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(n) && (n.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  );
  assert.deepEqual(rows.map((row) => row.name!.text).sort(), [
    "SettingsInput",
    "SettingsRow",
    "SettingsSelect",
    "SettingsSwitch",
  ]);
  for (const row of rows) {
    const [outer, inner] = jsxIn(row);
    assert.deepEqual([outer!.tag, inner!.tag], ["Inset", row.name!.text.replace("Settings", "Paseo")]);
    assert.deepEqual(jsxIn(outer!.node).length, 2, row.name!.text);
  }
  const piece = functionIn(FILE, "Inset");
  assert.match(piece.getText(), /useLayoutEffect\(measure/);
  const [measure] = jsxIn(piece, "View").slice(1);
  assert.match(measure!.node.getText(), /\{\.\.\.hidden\}/);
  assert.match(measure!.node.getText(), /height: 0, overflow: "hidden"/);
  assert.equal(jsxIn(measure!.node, "PaseoRow").length, 1);
});
