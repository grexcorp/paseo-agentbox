// What other apps can write (the settings documents) is refused past a cap before any item is read,
// and no change the app makes passes a cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { collapsedSchema, MAX_COLLAPSED } from "../client/collapsed";
import { boxGroupsSchema, MAX_GROUPS, MAX_MEMBERSHIPS } from "../shared/box-groups";
import {
  ACCOUNT_NAME,
  ACCOUNT_NAME_MAX,
  accountNameSchema,
  addAccount,
  canAddAccount,
  claudeSettingsSchema,
  MAX_ACCOUNTS,
  setProjectAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import {
  MAX_ENTRIES,
  MAX_PROJECTS,
  OWN_LIST_TEXTS,
  SESSION_TTL_MAX_HOURS,
  sessionTtlProblem,
  setAssignment,
  setDefaultServices,
  settingsSchema,
  type Settings,
} from "../shared/settings";
import { refusedAtKeyCost, watched } from "./cap-cost";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261215, numRuns: 200 });

const CAPPED: Array<{
  name: string;
  schema: z.ZodType;
  max: number;
  item: (i: number) => unknown;
  as: "array" | "record";
  doc: (value: unknown) => unknown;
}> = [
  {
    name: "groups",
    schema: boxGroupsSchema,
    max: MAX_GROUPS,
    item: (i) => ({ id: `g${i}`, name: `Group ${i}` }),
    as: "array",
    doc: (groups) => ({ groups }),
  },
  {
    name: "memberships",
    schema: boxGroupsSchema,
    max: MAX_MEMBERSHIPS,
    item: () => "ga",
    as: "record",
    doc: (memberOf) => ({ groups: [], memberOf }),
  },
  {
    name: "collapsed sections",
    schema: collapsedSchema,
    max: MAX_COLLAPSED,
    item: (i) => ({ host: `h${i}`, section: "other" }),
    as: "array",
    doc: (list) => list,
  },
  {
    name: "Claude accounts",
    schema: claudeSettingsSchema,
    max: MAX_ACCOUNTS,
    item: (i) => ({ name: `work${i}`, tokenCreated: "2026-01-02" }),
    as: "array",
    doc: (accounts) => ({ accounts }),
  },
  {
    name: "providers",
    schema: claudeSettingsSchema,
    max: 20,
    item: () => " claude ",
    as: "array",
    doc: (providers) => ({ providers }),
  },
  {
    name: "Git URLs",
    schema: settingsSchema,
    max: 50,
    item: () => " https://git.example/ ",
    as: "array",
    doc: (gitUrls) => ({ gitUrls }),
  },
  {
    name: "default services",
    schema: settingsSchema,
    max: MAX_ENTRIES,
    item: () => "github",
    as: "array",
    doc: (defaultServices) => ({ defaultServices }),
  },
  {
    name: "a project's services",
    schema: settingsSchema,
    max: MAX_ENTRIES,
    item: () => "github",
    as: "array",
    doc: (list) => ({ assignments: { p1: list } }),
  },
  {
    name: "projects with own services",
    schema: settingsSchema,
    max: MAX_PROJECTS,
    item: () => ["github"],
    as: "record",
    doc: (assignments) => ({ assignments }),
  },
  {
    name: "projects with own account",
    schema: claudeSettingsSchema,
    max: MAX_PROJECTS,
    item: () => "work",
    as: "record",
    doc: (projectAccounts) => ({ projectAccounts }),
  },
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

test("a huge groups document is refused at the cost of listing its keys: 20k groups, 100k memberships, 200k collapsed sections", () => {
  const groups = Array.from({ length: 20_000 }, (_, i) => ({ id: `g${i.toString(36)}`, name: `n${i}` }));
  const memberOf = Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`box:b${i}`, "ga"]));
  const collapsed = Array.from({ length: 200_000 }, (_, i) => ({ host: `h${i}`, section: "other" }));
  refusedAtKeyCost("20k groups", groups, () => boxGroupsSchema.safeParse({ groups, memberOf: {} }).success);
  refusedAtKeyCost("100k memberships", memberOf, () => boxGroupsSchema.safeParse({ groups: [], memberOf }).success);
  refusedAtKeyCost("200k collapsed sections", collapsed, () => collapsedSchema.parse(collapsed).length > 0);
});

test("a huge record of projects is refused at the cost of listing its keys: 200k with own services, 200k with own account", () => {
  const projects = <T>(value: T) => Object.fromEntries(Array.from({ length: 200_000 }, (_, i) => [`p${i}`, value]));
  const assignments = projects(["github"]);
  const projectAccounts = projects("work");
  refusedAtKeyCost("200k with own services", assignments, () => settingsSchema.safeParse({ assignments }).success);
  refusedAtKeyCost(
    "200k with own account",
    projectAccounts,
    () => claudeSettingsSchema.safeParse({ projectAccounts }).success,
  );
});

test("the settings documents cap their lists and records only through shared/capped.ts, which checks the cap first", () => {
  for (const file of [
    "shared/settings.ts",
    "shared/claude-settings.ts",
    "shared/box-groups.ts",
    "shared/switchboard/settings.ts",
    "client/collapsed.ts",
    "client/nav.tsx",
  ]) {
    const source = readFileSync(join(import.meta.dirname, "..", file), "utf8");
    assert.doesNotMatch(source, /\bz\s*\.array\(/, file);
    assert.doesNotMatch(source, /\bz\s*\.record\(/, file);
    // A cap written again by hand (a check of a length or a key count) is a second way that this test cannot see.
    assert.doesNotMatch(source, /\bz\s*\.custom\b/, file);
    for (const pattern of HAND_CAPS) assert.doesNotMatch(source, pattern, file);
  }
});

/**
 * Other ways to write a list, a record or a cap by hand: a list in method form, the other collections, a check or
 * preprocessing step, and a refinement that counts (a length, keys, a size). A refinement that checks something
 * else (a date, each name once) stays allowed.
 */
const HAND_CAPS = [
  /\.array\(\s*\)/,
  /\bz\s*\.(?:map|set|tuple|preprocess)\(/,
  /\.check\(/,
  /\.(?:refine|superRefine)\([^;]*?(?:\.length\b|\.size\b|Object\.(?:keys|entries|values)\b)/s,
];

test("the caps source check sees a list, record or cap written by hand in any of the usual forms", () => {
  const caught = (code: string) =>
    HAND_CAPS.some((pattern) => pattern.test(code)) || /\bz\s*\.(?:array|record|custom)\b/.test(code);
  for (const code of [
    "allowed: approvedSchema.array().max(MAX_APPROVED).default([]),",
    "pairs: z.map(z.string(), pairSchema),",
    "pairs: z.set(z.string()),",
    "pair: z.tuple([z.string(), z.string()]),",
    "rules: z.preprocess((value) => value, rulesSchema),",
    "rules: rulesSchema.check(z.maxLength(50)),",
    "rules: z.unknown().refine((value) => (value as { allowed: unknown[] }).allowed.length <= MAX_APPROVED).pipe(rulesSchema),",
    'rules: z.unknown().superRefine((value, ctx) => {\n  if (Object.keys(value as object).length > 1000) ctx.addIssue({ code: "custom" });\n}),',
  ]) {
    assert.ok(caught(code), code);
  }
  for (const code of [
    'date: z.string().refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "Not a date"),',
    "accounts: cappedArray(claudeAccountSchema, MAX_ACCOUNTS).superRefine(namedOnce).default([]),",
  ]) {
    assert.ok(!caught(code), code);
  }
});

// ---- Changes that add a project ------------------------------------------------------------------

const has = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);
/** A record with `n` projects, `p0` to `p<n-1>`. */
const projects = <T>(n: number, value: T): Record<string, T> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, value]));
/** Mostly at or just below the cap, sometimes nearly empty. */
const sizeArb = fc.oneof(fc.constant(MAX_PROJECTS), fc.constant(MAX_PROJECTS - 1), fc.nat(3));
/** A project of the record, or a new one. */
const projectArb = (n: number) =>
  fc.oneof(
    fc.nat(Math.max(n - 1, 0)).map((i) => `p${i}`),
    fc.constantFrom("new", "other"),
  );
/** Short lists, and lists around `MAX_ENTRIES`; null: back to the defaults. */
const listArb = fc.option(
  fc.oneof(
    fc.array(fc.constantFrom("github", "gitlab", "npm", "bundle:dev"), { maxLength: 5 }),
    fc.integer({ min: MAX_ENTRIES - 1, max: MAX_ENTRIES + 1 }).map((n) => Array.from({ length: n }, (_, i) => `s${i}`)),
  ),
  { nil: null },
);

test("a change of a project's services keeps the settings valid: past a cap it changes nothing and says why", () => {
  fc.assert(
    fc.property(
      sizeArb.chain((n) => fc.tuple(fc.constant(n), projectArb(n), listArb)),
      ([n, id, list]) => {
        const before: Settings = settingsSchema.parse({ assignments: projects(n, ["github"]) });
        const { values, problem } = setAssignment(before, id, list);
        assert.ok(settingsSchema.safeParse(values).success);
        const tidy = list === null ? null : [...new Set(list)].sort();
        const tooMany = tidy !== null && tidy.length > MAX_ENTRIES;
        const refused = tooMany || (tidy !== null && !has(before.assignments, id) && n >= MAX_PROJECTS);
        if (refused) {
          assert.equal(values, before);
          assert.deepEqual(problem, { kind: tooMany ? "too-many-entries" : "own-lists-full" });
          // The Agent Vault tab says it in one sentence that names the cap.
          assert.match(OWN_LIST_TEXTS[problem!.kind], /^[^.\n]*\bat most \d+ [^.\n]+$/i);
          return;
        }
        assert.equal(problem, null);
        assert.deepEqual(values.assignments[id], tidy ?? undefined);
        assert.equal(has(values.assignments, id), tidy !== null);
        for (const key of Object.keys(before.assignments))
          if (key !== id) assert.equal(values.assignments[key], before.assignments[key]);
        assert.ok(Object.keys(values.assignments).length <= MAX_PROJECTS);
      },
    ),
    params,
  );
});

test("a change of the default services keeps the settings valid: past the cap it changes nothing and says why", () => {
  fc.assert(
    fc.property(listArb, (list) => {
      const before: Settings = settingsSchema.parse({ defaultServices: ["github"], assignments: { p1: ["npm"] } });
      const { values, problem } = setDefaultServices(before, list ?? []);
      assert.ok(settingsSchema.safeParse(values).success);
      if ((list ?? []).length > MAX_ENTRIES) {
        assert.equal(values, before);
        assert.match(problem ?? "", /^The defaults hold at most \d+ [^.\n]+$/);
        return;
      }
      assert.equal(problem, null);
      assert.deepEqual(values.defaultServices, list ?? []);
      assert.equal(values.assignments, before.assignments);
    }),
    params,
  );
});

test("a change of a project's account keeps the settings valid: past the cap it changes nothing and says why", () => {
  fc.assert(
    fc.property(
      sizeArb.chain((n) => fc.tuple(fc.constant(n), projectArb(n), fc.constantFrom(null, "work", "home"))),
      ([n, id, account]) => {
        const before: ClaudeSettings = claudeSettingsSchema.parse({ projectAccounts: projects(n, "work") });
        const { values, problem } = setProjectAccount(before, id, account);
        assert.ok(claudeSettingsSchema.safeParse(values).success);
        if (account !== null && !has(before.projectAccounts, id) && n >= MAX_PROJECTS) {
          assert.equal(values, before);
          assert.match(problem ?? "", /^[^.\n]*\bat most \d+ [^.\n]+$/i);
          return;
        }
        assert.equal(problem, null);
        assert.equal(values.projectAccounts[id], account ?? undefined);
        assert.equal(has(values.projectAccounts, id), account !== null);
        for (const key of Object.keys(before.projectAccounts))
          if (key !== id) assert.equal(values.projectAccounts[key], before.projectAccounts[key]);
        assert.ok(Object.keys(values.projectAccounts).length <= MAX_PROJECTS);
      },
    ),
    params,
  );
});

/** `n` accounts, `a0` to `a<n-1>`. */
const accounts = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `a${i}` }));

test("adding an account keeps the settings valid: past the cap, or a name in the list or not valid, it changes nothing and says why", () => {
  fc.assert(
    fc.property(
      fc.oneof(fc.constant(MAX_ACCOUNTS), fc.constant(MAX_ACCOUNTS - 1), fc.nat(3)),
      fc.constantFrom("a0", "a1", "new", "other", "Not valid", ""),
      fc.constantFrom("", "a0"),
      (n, name, activeAccount) => {
        const before: ClaudeSettings = claudeSettingsSchema.parse({ accounts: accounts(n), activeAccount });
        const { values, problem } = addAccount(before, name);
        assert.ok(claudeSettingsSchema.safeParse(values).success);
        const full = n >= MAX_ACCOUNTS;
        assert.equal(canAddAccount(before), full ? `At most ${MAX_ACCOUNTS} accounts` : null);
        if (full || !ACCOUNT_NAME.test(name) || before.accounts.some((a) => a.name === name)) {
          assert.equal(values, before);
          assert.match(problem ?? "", /^[^.\n]+$/);
          if (full) assert.equal(problem, canAddAccount(before));
          return;
        }
        assert.equal(problem, null);
        assert.deepEqual(values.accounts.slice(0, -1), before.accounts);
        assert.equal(values.accounts.at(-1)?.name, name);
        assert.equal(values.activeAccount, activeAccount || name);
        assert.ok(values.accounts.length <= MAX_ACCOUNTS);
      },
    ),
    params,
  );
});

test("at the cap, a project's own entry can still change or go, and then another project can take its place", () => {
  let settings: Settings = settingsSchema.parse({ assignments: projects(MAX_PROJECTS, ["github"]) });
  assert.deepEqual(setAssignment(settings, "new", ["npm"]).problem, { kind: "own-lists-full" });
  assert.equal(
    OWN_LIST_TEXTS["own-lists-full"],
    `At most ${MAX_PROJECTS} projects can have their own list; switch another project back to the defaults first`,
  );
  settings = setAssignment(settings, "p0", ["npm"]).values;
  assert.deepEqual(settings.assignments.p0, ["npm"]);
  settings = setAssignment(settings, "p1", null).values;
  settings = setAssignment(settings, "new", ["npm"]).values;
  assert.deepEqual(settings.assignments.new, ["npm"]);
  assert.equal(Object.keys(settings.assignments).length, MAX_PROJECTS);

  let claude: ClaudeSettings = claudeSettingsSchema.parse({ projectAccounts: projects(MAX_PROJECTS, "work") });
  assert.equal(
    setProjectAccount(claude, "new", "home").problem,
    `At most ${MAX_PROJECTS} projects can have their own account; set another project back to the active account first`,
  );
  claude = setProjectAccount(claude, "p0", "home").values;
  assert.equal(claude.projectAccounts.p0, "home");
  claude = setProjectAccount(claude, "p1", null).values;
  claude = setProjectAccount(claude, "new", "home").values;
  assert.equal(claude.projectAccounts.new, "home");
  assert.equal(Object.keys(claude.projectAccounts).length, MAX_PROJECTS);
});

test("the number in a session lifetime's and an account name's refusal comes from its constant, the one the settings check with", () => {
  assert.equal(sessionTtlProblem(String(SESSION_TTL_MAX_HOURS)), null);
  assert.equal(settingsSchema.safeParse({ sessionTtlHours: SESSION_TTL_MAX_HOURS }).success, true);
  assert.equal(settingsSchema.safeParse({ sessionTtlHours: SESSION_TTL_MAX_HOURS + 1 }).success, false);
  for (const typed of ["0", String(SESSION_TTL_MAX_HOURS + 1), "1.5", ""]) {
    assert.equal(sessionTtlProblem(typed), `Whole hours from 1 to ${SESSION_TTL_MAX_HOURS}`, typed);
  }
  assert.equal(ACCOUNT_NAME.test("a".repeat(ACCOUNT_NAME_MAX)), true);
  const tooLong = accountNameSchema.safeParse("a".repeat(ACCOUNT_NAME_MAX + 1));
  assert.equal(tooLong.success, false);
  assert.equal(tooLong.error?.issues[0]?.message, `Lowercase letters and digits, at most ${ACCOUNT_NAME_MAX}`);
});
