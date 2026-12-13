// What other apps can write (the settings documents) is refused past a cap before any item is read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { collapsedSchema, MAX_COLLAPSED } from "../client/collapsed";
import { boxGroupsSchema, MAX_GROUPS, MAX_MEMBERSHIPS } from "../shared/box-groups";
import { claudeSettingsSchema, MAX_ACCOUNTS } from "../shared/claude-settings";
import { MAX_ENTRIES, MAX_PROJECTS, settingsSchema } from "../shared/settings";

/** `n` copies of `item`, as an array or a record, counting how often an item is read. */
function watched(n: number, item: (i: number) => unknown, as: "array" | "record") {
  let reads = 0;
  const value: unknown[] | Record<string, unknown> = as === "array" ? new Array<unknown>(n) : {};
  for (let i = 0; i < n; i++) {
    Object.defineProperty(value, as === "array" ? i : `box:b${i}`, {
      enumerable: true,
      get: () => {
        reads++;
        return item(i);
      },
    });
  }
  return { value, reads: () => reads };
}

const CAPPED: Array<{ name: string; schema: z.ZodType; max: number; item: (i: number) => unknown; as: "array" | "record"; doc: (value: unknown) => unknown }> = [
  { name: "groups", schema: boxGroupsSchema, max: MAX_GROUPS, item: (i) => ({ id: `g${i}`, name: `Group ${i}` }), as: "array", doc: (groups) => ({ groups }) },
  { name: "memberships", schema: boxGroupsSchema, max: MAX_MEMBERSHIPS, item: () => "ga", as: "record", doc: (memberOf) => ({ groups: [], memberOf }) },
  { name: "collapsed sections", schema: collapsedSchema, max: MAX_COLLAPSED, item: (i) => ({ host: `h${i}`, section: "other" }), as: "array", doc: (list) => list },
  {
    name: "Claude accounts",
    schema: claudeSettingsSchema,
    max: MAX_ACCOUNTS,
    item: (i) => ({ name: `work${i}`, tokenCreated: "2026-01-02" }),
    as: "array",
    doc: (accounts) => ({ accounts }),
  },
  { name: "providers", schema: claudeSettingsSchema, max: 20, item: () => " claude ", as: "array", doc: (providers) => ({ providers }) },
  { name: "Git URLs", schema: settingsSchema, max: 50, item: () => " https://git.example/ ", as: "array", doc: (gitUrls) => ({ gitUrls }) },
  { name: "default services", schema: settingsSchema, max: MAX_ENTRIES, item: () => "github", as: "array", doc: (defaultServices) => ({ defaultServices }) },
  { name: "a project's services", schema: settingsSchema, max: MAX_ENTRIES, item: () => "github", as: "array", doc: (list) => ({ assignments: { p1: list } }) },
  { name: "projects with own services", schema: settingsSchema, max: MAX_PROJECTS, item: () => ["github"], as: "record", doc: (assignments) => ({ assignments }) },
  { name: "projects with own account", schema: claudeSettingsSchema, max: MAX_PROJECTS, item: () => "work", as: "record", doc: (projectAccounts) => ({ projectAccounts }) },
];

test("a settings document past a cap is refused before any item of it is read", () => {
  for (const { name, schema, max, item, as, doc } of CAPPED) {
    const within = watched(max, item, as);
    assert.ok(schema.safeParse(doc(within.value)).success, `${name}: ${max} are taken`);
    assert.ok(within.reads() >= max, name);
    const over = watched(max + 1, item, as);
    const result = schema.safeParse(doc(over.value));
    // The device's collapsed sections read as none; everything else is refused.
    if (result.success) assert.deepEqual(result.data, [], name);
    assert.equal(over.reads(), 0, `${name}: items read past the cap`);
  }
});

test("a huge groups document is refused in well under 100 ms: 20k groups, 100k memberships, 200k collapsed sections", () => {
  const timed = (parse: () => boolean) => {
    const started = performance.now();
    const ok = parse();
    return { ok, ms: performance.now() - started };
  };
  const groups = Array.from({ length: 20_000 }, (_, i) => ({ id: `g${i.toString(36)}`, name: `n${i}` }));
  const memberOf = Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`box:b${i}`, "ga"]));
  const collapsed = Array.from({ length: 200_000 }, (_, i) => ({ host: `h${i}`, section: "other" }));
  for (const [name, run] of [
    ["20k groups", () => boxGroupsSchema.safeParse({ groups, memberOf: {} }).success],
    ["100k memberships", () => boxGroupsSchema.safeParse({ groups: [], memberOf }).success],
    ["200k collapsed sections", () => collapsedSchema.parse(collapsed).length > 0],
  ] as const) {
    const { ok, ms } = timed(run);
    assert.equal(ok, false, name);
    assert.ok(ms < 100, `${name}: ${ms.toFixed(0)} ms`);
  }
});

test("a huge record of projects is refused in well under 100 ms: 200k with own services, 200k with own account", () => {
  const projects = <T>(value: T) => Object.fromEntries(Array.from({ length: 200_000 }, (_, i) => [`p${i}`, value]));
  const assignments = projects(["github"]);
  const projectAccounts = projects("work");
  for (const [name, run] of [
    ["200k with own services", () => settingsSchema.safeParse({ assignments }).success],
    ["200k with own account", () => claudeSettingsSchema.safeParse({ projectAccounts }).success],
  ] as const) {
    const started = performance.now();
    const ok = run();
    const ms = performance.now() - started;
    assert.equal(ok, false, name);
    assert.ok(ms < 100, `${name}: ${ms.toFixed(0)} ms`);
  }
});

test("the settings documents cap their lists and records only with cappedArray and cappedRecord, which check the cap first", () => {
  for (const file of ["shared/settings.ts", "shared/claude-settings.ts", "shared/box-groups.ts", "client/collapsed.ts", "client/nav.tsx"]) {
    const source = readFileSync(join(import.meta.dirname, "..", file), "utf8");
    assert.doesNotMatch(source, /z\.array\(/, file);
    assert.doesNotMatch(source, /z\.record\(/, file);
  }
});
