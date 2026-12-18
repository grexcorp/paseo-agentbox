// The shared texts of the Switchboard part (`server/switchboard/texts.ts`): a log line that describes an
// error carries its code, or else its class name, when that is a plain word, and nothing of its message.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { PAIR_NOTE_KINDS } from "../shared/switchboard/rpc";
import { carriesScreenText, errorCode, pairNoteText, rpcError, rpcText, storeError } from "../server/switchboard/texts";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261216, numRuns: 300 });

const CANARY = "canary-4d1e8b72-from-the-error";
/** An error as Paseo or Node might raise it: the canary in its message, and a code when given. */
const marked = (code?: unknown) =>
  Object.assign(new Error(`something failed, ${CANARY}`), code === undefined ? {} : { code });

for (const [what, code, logged] of [
  ["a plain code", "EACCES", "error (EACCES)"],
  ["a whole number", 404, "error (404)"],
  ["a code that is not a plain word", `E ${CANARY}`, "error (Error)"],
  ["no code", undefined, "error (Error)"],
] as const) {
  test(`an RPC that fails with ${what}: the log line ends in "${logged}"`, () => {
    assert.equal(
      rpcText.failed("agent-vault.sb.lists", marked(code)),
      `switchboard: agent-vault.sb.lists failed: ${logged}`,
    );
  });
}

test("no log line carries anything of an error's message, whatever it throws", () => {
  fc.assert(
    fc.property(fc.anything(), fc.string(), (code, message) => {
      const error = Object.assign(new Error(`${CANARY} ${message}`), { code });
      for (const line of [
        rpcText.failed("agent-vault.sb.lists", error),
        rpcText.runsUnread("agent-vault.sb.schedules", error),
      ]) {
        assert.doesNotMatch(line, new RegExp(CANARY));
        assert.match(
          line,
          /^switchboard: agent-vault\.sb\.[a-z.-]+(?: failed|: the runs could not be read): error(?: \([A-Za-z0-9_-]+\))?$/,
        );
      }
    }),
    params,
  );
});

test("a log line is built even for an error whose code or name cannot be read, and carries nothing of what reading it threw", () => {
  const throwing = () => {
    throw new Error(CANARY);
  };
  const codeThrows = Object.defineProperty(marked(), "code", { get: throwing });
  const nameThrows = Object.defineProperty(marked(), "name", { get: throwing });
  const nameNotText = Object.assign(marked(), { name: { toString: throwing } });
  const trapsThrow = new Proxy({}, { get: throwing, getPrototypeOf: throwing, has: throwing });
  for (const [error, logged] of [
    [codeThrows, "error (Error)"],
    [nameThrows, "error"],
    [nameNotText, "error"],
    [trapsThrow, "error"],
  ] as const) {
    assert.equal(rpcText.failed("agent-vault.sb.lists", error), `switchboard: agent-vault.sb.lists failed: ${logged}`);
    assert.equal(
      rpcText.runsUnread("agent-vault.sb.schedules", error),
      `switchboard: agent-vault.sb.schedules: the runs could not be read: ${logged}`,
    );
    assert.equal(errorCode(error), null);
  }
});

test("errorCode gives a code only when it is a plain word", () => {
  assert.equal(errorCode(marked("EADDRINUSE")), "EADDRINUSE");
  for (const code of [undefined, 98, "", `E ${CANARY}`, "x".repeat(65)])
    assert.equal(errorCode(marked(code)), null, String(code));
  assert.equal(errorCode("EACCES"), null);
});

test("the screen's errors carry their fixed text; no other error does", () => {
  for (const [name, make] of Object.entries(rpcError)) {
    const error = make();
    assert.equal(carriesScreenText(error), true, name);
    assert.match(error.message, /^[A-Z][^\n]+[^.]$/, name);
  }
  assert.equal(carriesScreenText(marked("SCREEN_TEXT")), false);
  assert.equal(carriesScreenText(storeError.malformed("/home/<user>/secret")), false);
});

test("every reason a pair rule cannot work has one sentence", () => {
  assert.deepEqual(Object.keys(pairNoteText).sort(), [...PAIR_NOTE_KINDS].sort());
  for (const kind of PAIR_NOTE_KINDS) assert.match(pairNoteText[kind], /^[A-Z][^\n]*\.$/, kind);
});
