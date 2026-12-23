// Two rules over every screen of the client: what takes something away for good asks first, and what reads again says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { functionIn, initializers, jsxIn, nodesIn, parseSource, printed } from "./source-code";
import { sourcesIn } from "./sources";

/** The words that take something away, as a settings row's button would say them. */
const TAKES_AWAY = /["'`](Remove|Delete|Clean Up|Clear|Forget|Reset)\b/;

test("L13: a settings row that takes something away for good asks first: no SettingsAction of the client says so itself, only RemoveRow, whose write runs from its dialog's red button alone", () => {
  const rows = sourcesIn(["client"]).flatMap(([file, code]) =>
    jsxIn(parseSource(file, code), "SettingsAction")
      .filter((row) => TAKES_AWAY.test(row.attributes.get("actionLabel") ?? ""))
      .map((row) => `${file}: ${row.attributes.get("actionLabel")}`),
  );
  assert.deepEqual(rows, []);
  // The row's own press only opens the dialog, which is handed the write.
  const row = functionIn("client/remove-row.tsx", "RemoveRow");
  assert.deepEqual(
    jsxIn(row, "SettingsAction").map((a) => a.attributes.get("onPress")),
    ["() => setAsking(true)"],
  );
  assert.deepEqual(
    jsxIn(row, "RemoveAsk").map((a) => a.attributes.get("write")),
    ["write"],
  );
  assert.equal(
    nodesIn(row).filter((n) => ts.isIdentifier(n) && n.text === "write").length,
    4,
    "declared, typed, handed",
  );
  // There the red button alone writes; Cancel and closing work also while it does (D4).
  const ask = functionIn("client/remove-row.tsx", "RemoveAsk");
  assert.deepEqual(jsxIn(jsxIn(ask, "Dialog")[0]!.node, "Button"), []);
  assert.deepEqual(
    jsxIn(jsxIn(ask, "Dialog")[0]!.node, "DialogButtons").map((b) =>
      ["kind", "work", "onConfirm", "close"].map((name) => b.attributes.get(name)),
    ),
    [['"delete"', "{ word: dialog.working, now: busy }", "() => send(write)", "close"]],
  );
  // The dialog's end, every dialog's: Cancel only closes and is never disabled, the other button confirms.
  assert.deepEqual(
    jsxIn(functionIn("client/visuals.tsx", "DialogButtons"), "Button").map((b) =>
      ["kind", "work", "disabled", "onPress"].map((name) => b.attributes.get(name)),
    ),
    [
      [undefined, undefined, "aside.disabled", "aside.onPress"],
      [undefined, undefined, undefined, "close"],
      ['"delete"', "work", "disabled", "onConfirm"],
      ['"main"', "work", "disabled", "onConfirm"],
    ],
  );
  assert.equal(jsxIn(ask, "Dialog")[0]!.attributes.get("close"), "close");
  assert.equal(nodesIn(ask).filter((n) => ts.isIdentifier(n) && n.text === "write").length, 3, "declared, typed, sent");
});

test("MT2, F23: every Check Again says what it does: Overview and Messages take its label, its lock, its press and the time from useReadAgain, and no other file writes its words", () => {
  /** Every button of `screen` whose press reads again: its label, its lock and its press. */
  const buttons = (screen: ts.Node) =>
    [...jsxIn(screen, "SettingsAction"), ...jsxIn(screen, "Button")]
      .filter((b) => /again/i.test(b.attributes.get("onPress") ?? ""))
      .map((b) => [
        b.attributes.get("actionLabel") ?? b.attributes.get("label"),
        b.attributes.get("disabled"),
        b.attributes.get("onPress"),
      ]);
  const overview = functionIn("client/overview.tsx", "Overview");
  assert.deepEqual(buttons(overview), [["again.label", "again.disabled", "again.press"]]);
  assert.ok(
    nodesIn(overview).some((n) => ts.isPropertyAccessExpression(n) && printed(n) === "again.hint"),
    "the time stands beside it",
  );
  // Where a section is read again, its head says all of it (`readAgainHead`), and no button beside it does.
  for (const [file, component] of [
    ["client/sb-messages-screen.tsx", "Messages"],
    ["client/sb-runs-screen.tsx", "ScheduledRuns"],
    ["client/sb-threads-screen.tsx", "Threads"],
  ] as const) {
    const screen = functionIn(file, component);
    assert.deepEqual(buttons(screen), [], file);
    assert.deepEqual(
      jsxIn(screen, "Section").flatMap((e) => (e.attributes.has("action") ? [e.attributes.get("action")] : [])),
      ["readAgainHead(again)"],
      file,
    );
    assert.match(initializers(screen, "again").map(printed).join(), /^useReadAgain\(\w+\)$/, file);
  }
  const said = sourcesIn(["client"]).filter(([file, code]) =>
    nodesIn(parseSource(file, code)).some((n) => ts.isStringLiteralLike(n) && n.text === "Check Again"),
  );
  assert.deepEqual(
    said.map(([file]) => file),
    ["client/read-again.ts"],
  );
});
