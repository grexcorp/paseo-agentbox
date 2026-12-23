// Two rules over every screen of the client: what takes something away for good asks first, and what reads again says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { functionIn, jsxIn, nodesIn, parseSource, printed } from "./source-code";
import { sourcesIn } from "./sources";

/** The words that take something away, as a settings row's button would say them. */
const TAKES_AWAY = /["'`](Remove|Delete|Clean Up|Clear|Forget)\b/;

test("L13: a settings row that takes something away for good asks first: no SettingsAction of the client says so itself, only RemoveRow, whose write runs from its dialog's red button alone", () => {
  const rows = sourcesIn(["client"]).flatMap(([file, code]) =>
    jsxIn(parseSource(file, code), "SettingsAction")
      .filter((row) => TAKES_AWAY.test(row.attributes.get("actionLabel") ?? ""))
      .map((row) => `${file}: ${row.attributes.get("actionLabel")}`),
  );
  assert.deepEqual(rows, []);
  const row = functionIn("client/remove-row.tsx", "RemoveRow");
  const writes = jsxIn(row, "Button").filter((b) => /\bwrite\b/.test(b.attributes.get("onPress") ?? ""));
  assert.deepEqual(
    writes.map((b) => [b.attributes.get("kind"), b.attributes.get("onPress")]),
    [['"delete"', "() => send(write)"]],
  );
  // The dialog holds that button, and the row's own press only opens it.
  assert.equal(jsxIn(jsxIn(row, "Dialog")[0]!.node, "Button").length, 2);
  assert.deepEqual(
    jsxIn(row, "SettingsAction").map((a) => a.attributes.get("onPress")),
    ["() => setAsking(true)"],
  );
  assert.equal(nodesIn(row).filter((n) => ts.isIdentifier(n) && n.text === "write").length, 3, "declared, typed, sent");
});

test("MT2, F23: every Check Again says what it does: Overview and Messages take its label, its lock, its press and the time from useReadAgain, and no other file writes its words", () => {
  for (const [file, component] of [
    ["client/overview.tsx", "Overview"],
    ["client/sb-messages-screen.tsx", "Messages"],
  ] as const) {
    const screen = functionIn(file, component);
    const buttons = [...jsxIn(screen, "SettingsAction"), ...jsxIn(screen, "Button")].filter((b) =>
      /again/i.test(b.attributes.get("onPress") ?? ""),
    );
    assert.deepEqual(
      buttons.map((b) => [
        b.attributes.get("actionLabel") ?? b.attributes.get("label"),
        b.attributes.get("disabled"),
        b.attributes.get("onPress"),
      ]),
      [["again.label", "again.disabled", "again.press"]],
      file,
    );
    assert.ok(
      nodesIn(screen).some((n) => ts.isPropertyAccessExpression(n) && printed(n) === "again.hint"),
      `${file}: the time stands beside it`,
    );
  }
  const said = sourcesIn(["client"]).filter(([file, code]) =>
    nodesIn(parseSource(file, code)).some((n) => ts.isStringLiteralLike(n) && n.text === "Check Again"),
  );
  assert.deepEqual(
    said.map(([file]) => file),
    ["client/read-again.ts"],
  );
});
