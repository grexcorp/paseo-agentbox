// The client's one load type (client/known.ts): what a screen has of a settings document or a read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loaded, type Known } from "../client/known";

test("a settings document as Paseo hands it: loading while it loads; an error, values that do not match or no values cannot be read", () => {
  const values = { a: 1 };
  assert.deepEqual(loaded({ status: "ready", values }), { state: "read", value: values });
  assert.deepEqual(loaded({ status: "loading" }), { state: "reading" });
  for (const status of ["error", "invalid", "ready"]) assert.deepEqual(loaded({ status }), { state: "failed" }, status);
});

test("N1: a document's or a read's value is reached only after the check that it was read: still read or not readable has none", () => {
  // What the type checker refuses (`npm run typecheck` reads this file); never run.
  const refused = (known: Known<{ accounts: string[] }>) => {
    // @ts-expect-error Not checked: it may still be read or not readable, and then it has no value.
    void known.value;
    if (known.state === "failed") {
      // @ts-expect-error A document that can't be read has no value to show as empty.
      void known.value;
      return;
    }
    if (known.state !== "read") {
      // @ts-expect-error Nor has one still being read.
      void known.value.accounts;
      return;
    }
    void known.value.accounts;
  };
  assert.equal(typeof refused, "function");
});
