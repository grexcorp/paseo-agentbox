import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { BOX_ACTIONS, boxActionArgv, NO_BOX } from "../shared/box-actions";
import { BOX_NAME_PATTERN } from "../shared/boxes";

/*
 * Invariants B11 to B16 of the box actions: the one argv builder, the one module that starts the box
 * command, how an action's outcome is told without passing its output on, the jobs, and the stop.
 * See docs/invariants.md. The seed is fixed so a run is reproducible; set FC_SEED and FC_RUNS to
 * explore further.
 */

const params = {
  seed: Number(process.env.FC_SEED ?? 20261213),
  numRuns: Number(process.env.FC_RUNS ?? 400),
};

const nameArb = fc.oneof(
  fc.stringMatching(BOX_NAME_PATTERN),
  fc.constantFrom(NO_BOX, "web-shop", "research-notes", "", "Web", "-x", "a b", "a;rm -rf /", "--data", "a".repeat(64)),
  fc.string(),
);
const actionArb = fc.oneof(fc.constantFrom(...BOX_ACTIONS), fc.constantFrom("ls", "rm --data", "RM", "", "exec"), fc.string());
const dataArb = fc.oneof(fc.boolean(), fc.constant(undefined), fc.constantFrom("--data", 1, 0, null, "true"));
const inputArb = fc.oneof(
  fc.record(
    {
      action: actionArb,
      name: nameArb,
      data: dataArb,
      extra: fc.oneof(fc.string(), fc.constant(["--data"])),
      program: fc.constantFrom("/bin/sh", "/usr/bin/env"),
    },
    { requiredKeys: ["action", "name"] },
  ),
  fc.anything(),
);

test("B11: the argv is exactly [action, name] or [rm, name, --data], or the request is refused", () => {
  fc.assert(
    fc.property(inputArb, (input) => {
      const out = boxActionArgv(input);
      if (!out.ok) return;
      const { action, name, data } = input as { action: string; name: string; data?: unknown };
      assert.ok((BOX_ACTIONS as readonly string[]).includes(action));
      assert.match(name, BOX_NAME_PATTERN);
      assert.deepEqual(out.argv, data === true ? ["rm", name, "--data"] : [action, name]);
      assert.deepEqual([out.action, out.name, out.data], [action, name, data === true]);
      // Nothing beyond the fields the input allows.
      assert.deepEqual(Object.keys(input as object).filter((k) => !["action", "name", "data"].includes(k)), []);
      assert.ok(Object.isFrozen(out.argv));
    }),
    params,
  );
});

test("B11: rm of none is always refused, and data with any action but rm", () => {
  fc.assert(
    fc.property(fc.constantFrom(...BOX_ACTIONS), fc.stringMatching(BOX_NAME_PATTERN), fc.option(fc.boolean(), { nil: undefined }), (action, name, data) => {
      const out = boxActionArgv({ action, name, ...(data === undefined ? {} : { data }) });
      const refused = (action === "rm" && name === NO_BOX) || (data === true && action !== "rm");
      // A well-formed request is refused for these two rules only.
      assert.equal(out.ok, !refused, JSON.stringify({ action, name, data }));
    }),
    params,
  );
  for (const data of [undefined, false, true]) assert.equal(boxActionArgv({ action: "rm", name: NO_BOX, data }).ok, false);
});

test("B11: examples", () => {
  const argv = (input: unknown) => {
    const out = boxActionArgv(input);
    return out.ok ? [...out.argv] : null;
  };
  assert.deepEqual(argv({ action: "new", name: "web-shop" }), ["new", "web-shop"]);
  assert.deepEqual(argv({ action: "renew", name: "research-notes", data: false }), ["renew", "research-notes"]);
  assert.deepEqual(argv({ action: "rm", name: "web-shop" }), ["rm", "web-shop"]);
  assert.deepEqual(argv({ action: "rm", name: "web-shop", data: true }), ["rm", "web-shop", "--data"]);
  assert.deepEqual(argv({ action: "stop", name: NO_BOX }), ["stop", NO_BOX]);
  for (const refused of [
    { action: "rm", name: "none" },
    { action: "rm", name: "none", data: true },
    { action: "start", name: "web-shop", data: true },
    { action: "rm", name: "web-shop", data: "--data" },
    { action: "rm", name: "Web-Shop" },
    { action: "rm", name: "web-shop --data" },
    { action: "ls", name: "web-shop" },
    { action: "rm", name: "web-shop", program: "/bin/sh" },
    { action: "rm" },
    null,
    "rm web-shop",
    ["rm", "web-shop"],
  ]) {
    assert.equal(argv(refused), null, JSON.stringify(refused));
  }
});
