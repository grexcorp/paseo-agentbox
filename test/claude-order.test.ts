import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  accountAtOpen,
  accountNow,
  carriedOver,
  CHECK_ERRORS,
  decideSwitch,
  homeAccount,
  HOUR,
  MINUTE,
  resumeAccount,
  stateFor,
  SWITCH_COOLDOWN_MS,
  type CheckError,
  type MadeUnder,
  type ModelChecks,
  type Move,
  type Place,
  type Reading,
  type Standing,
} from "../shared/claude-model";
import {
  accountOrder,
  addAccount,
  claudeSettingsSchema,
  MAX_ORDER,
  removeAccount,
  setAccountOrder,
  setProjectAccount,
  useAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import { ClaudeStore } from "../server/claude-store";
import { DataFolder } from "../server/data-dir";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * The order in which accounts are used up at a limit: what the settings mean for a project, what a change of them does,
 * and where agents go on by it. See invariants C4, C5, C7 and C11.
 */

const params = propertyOptions({ seed: 20261227, numRuns: 150 });
const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);
const FABLE = "claude-fable-5-2";

function settings(names: string, patch: Partial<Record<keyof ClaudeSettings, unknown>> = {}): ClaudeSettings {
  return claudeSettingsSchema.parse({
    accounts: [...names].map((name) => ({ name })),
    activeAccount: names[0] ?? "",
    autoSwitch: true,
    ...patch,
  });
}
const namesOf = (s: ClaudeSettings, projectId: string | null = null) => accountOrder(s, projectId).names?.join("");

const check = (used: number, until = NOW + 2 * HOUR, at = NOW): Reading => ({
  at,
  kind: "ok",
  fiveHour: { used, resetsAt: until },
  week: { used: 0.3, resetsAt: at + 72 * HOUR },
  rejected: used >= 1,
});
/** Each account's checks: a capital is one at its limit. */
const histories = (letters: string) =>
  Object.fromEntries([...letters].map((l) => [l.toLowerCase(), [check(l === l.toLowerCase() ? 0.2 : 1)]]));

/** A judgment for agents without a project, with `letters` for the checks. */
const base = (s: ClaudeSettings, letters: string) => ({
  standing: standing(s),
  autoSwitch: true,
  accounts: s.accounts,
  histories: histories(letters),
  now: NOW,
});

/** The settings with the account `name` never chosen by itself. */
const neverBy = (s: ClaudeSettings, name: string): ClaudeSettings => ({
  ...s,
  accounts: s.accounts.map((a) => (a.name === name ? { ...a, autoSelect: false } : a)),
});

const standing = (s: ClaudeSettings, projectId: string | null = null, over: Partial<Standing> = {}): Standing => ({
  order: accountOrder(s, projectId),
  place: null,
  override: null,
  left: {},
  ...over,
});

test("a project follows the order for all, starts it with an account of its own, or has an order of its own, and goes back", () => {
  const all = settings("abcd", { accountOrder: ["c", "b"], projectAccounts: { fixed: "d" } });
  assert.equal(namesOf(all), "acb");
  assert.equal(namesOf(all, "none set"), "acb", "nothing set: the order for all");
  assert.equal(namesOf(all, "fixed"), "dacb", "its account first, then the order for all");
  const set = setAccountOrder(all, "own", ["b", "d"]);
  assert.equal(set.problem, null);
  assert.equal(namesOf(set.values, "own"), "bd", "only its own");
  const changed = setAccountOrder(set.values, null, ["d", "c"]).values;
  assert.equal(namesOf(changed, "own"), "bd", "a change of the one for all changes nothing there");
  assert.equal(namesOf(changed, "none set"), "dc", "and holds at once elsewhere");
  const back = setAccountOrder(changed, "own", null).values;
  assert.equal(namesOf(back, "own"), "dc");
  assert.deepEqual([back.projectAccounts, back.projectOrders], [{ fixed: "d" }, {}], "nothing of it is left");
  const chosen = setAccountOrder(back, null, null).values;
  assert.equal(namesOf(chosen), undefined, "the plugin chooses again");
  assert.equal(chosen.activeAccount, "d");
});

test("an order of one account alone: its agents wait for it, also while another has room", () => {
  const s = setAccountOrder(settings("abc"), "p", ["b"]).values;
  assert.equal(namesOf(s, "p"), "b");
  const base = { autoSwitch: true, accounts: s.accounts, histories: histories("aBc"), now: NOW };
  const decision = decideSwitch({ ...base, from: "b", standing: standing(s, "p") });
  assert.deepEqual(decision, {
    kind: "all-full",
    limitedUntil: NOW + 2 * HOUR,
    firstFree: { name: "b", at: NOW + 2 * HOUR },
  });
  assert.equal(resumeAccount({ ...base, from: "b", standing: standing(s, "p") }), null);
  assert.equal(resumeAccount({ ...base, from: "b", standing: standing(s) })?.account, "a");
});

test("C4: with an order, the first account from the top that has room, whatever lasts longer; one that may not be chosen is passed over", () => {
  const s = settings("abcd", { accountOrder: ["b", "c", "d"] });
  const goesTo = (values: ClaudeSettings, checks: string, from = "a") => {
    const decision = decideSwitch({
      from,
      standing: standing(values),
      autoSwitch: true,
      accounts: values.accounts,
      histories: { ...histories(checks), ...(checks.includes("b") ? { b: [check(0.95)] } : {}) },
      now: NOW,
    });
    return decision.kind === "switch" ? decision.move.account : decision.kind;
  };
  assert.equal(goesTo(s, "Abcd"), "b", "also one running low");
  assert.equal(goesTo(s, "ABcd"), "c");
  assert.equal(goesTo(s, "AbCd", "c"), "b", "from the top, not on from where it was");
  const never = { ...s, accounts: s.accounts.map((a) => (a.name === "b" ? { ...a, autoSelect: false } : a)) };
  assert.equal(goesTo(never, "Abcd"), "c", "never chosen by itself");
  assert.equal(goesTo(s, "Acd"), "c", "b was never checked");
  assert.equal(goesTo(settings("abcd", { accountOrder: ["d"] }), "AbcD"), "all-full", "only those of the order");
});

test("C7: the account named as free first may be one the agent left in the last 30 minutes: once it may go back and that one has room", () => {
  const s = settings("ab");
  const at = NOW + 10 * MINUTE;
  const freeFirst = (a: Reading, b: Reading) => {
    const decision = decideSwitch({
      from: "b",
      standing: standing(s, "p", { left: { a: NOW } }),
      autoSwitch: true,
      accounts: s.accounts,
      histories: { a: [a], b: [b] },
      now: at,
    });
    return decision.kind === "all-full" ? decision.firstFree : decision.kind;
  };
  const full = check(1, NOW + 5 * HOUR, at);
  assert.deepEqual(freeFirst(check(1, NOW + 2 * HOUR, at), full), { name: "a", at: NOW + 2 * HOUR });
  assert.deepEqual(freeFirst(check(1, NOW + 15 * MINUTE, at), full), { name: "a", at: NOW + SWITCH_COOLDOWN_MS });
  assert.deepEqual(freeFirst(check(1, NOW + 6 * HOUR, at), full), { name: "b", at: NOW + 5 * HOUR });
});

test("C5: a project's move ends as its account may no longer be chosen by itself, so no agent follows it there; the account the user put first is taken in any case", () => {
  const s = settings("abc", { accountOrder: ["b", "c"] });
  const place = { account: "b", from: "a", at: NOW - HOUR, order: ["a", "b", "c"], own: false, fixed: false };
  const goesTo = (values: ClaudeSettings, from: string, checks: string, over: Partial<Standing>) => {
    const judged = { ...base(values, checks), standing: standing(values, "p", over), from };
    const decision = decideSwitch(judged);
    const moved = decision.kind === "switch" ? decision.move.account : decision.kind;
    return [moved, resumeAccount(judged)?.account ?? null];
  };
  assert.deepEqual(goesTo(s, "a", "Abc", { place }), ["b", "b"]);
  const never = neverBy(s, "b");
  assert.deepEqual(goesTo(never, "a", "Abc", { place }), ["c", "c"]);
  assert.deepEqual(goesTo(never, "a", "AbC", { place }), ["all-full", null], "none may take it");
  assert.deepEqual(goesTo(never, "a", "abC", { place }), ["not-limited", "a"], "its own has room again");
  assert.deepEqual(goesTo(neverBy(s, "a"), "b", "aBc", {}), ["a", "a"], "chosen by the user");
});

test("C7: the account named as free first may be the project's own, also where that is never chosen by itself", () => {
  const s = neverBy(settings("ab"), "a");
  const judged = { ...base(s, "AB"), standing: standing(s, "p"), from: "b" };
  const checks = { a: [check(1, NOW + HOUR)], b: [check(1, NOW + 4 * HOUR)] };
  const decision = decideSwitch({ ...judged, histories: checks });
  assert.deepEqual(decision.kind === "all-full" && decision.firstFree, { name: "a", at: NOW + HOUR });
  assert.equal(resumeAccount({ ...judged, histories: histories("aB") })?.account, "a");
});

test("C7: the account named as free first may be the project's own, never chosen by itself, that the agent left in the last 30 minutes", () => {
  const s = neverBy(settings("ab"), "a");
  const override = { account: "b", from: "a", at: NOW, until: NOW + HOUR, order: ["a"], own: false, fixed: false };
  const st = standing(s, "p", { left: { a: NOW }, override: { ...override, projectId: "p" } });
  const at = NOW + 10 * MINUTE;
  const free = NOW + SWITCH_COOLDOWN_MS;
  const b = check(1, NOW + 4 * HOUR, at);
  for (const [a, when] of [
    [check(1, NOW + HOUR, at), NOW + HOUR],
    [check(1, NOW + 15 * MINUTE, at), free],
    [check(0.2, NOW + HOUR, at), free],
  ] as const) {
    const judged = { standing: st, autoSwitch: true, accounts: s.accounts, from: "b" };
    const decision = decideSwitch({ ...judged, histories: { a: [a], b: [b] }, now: at });
    assert.deepEqual(decision.kind === "all-full" && decision.firstFree, { name: "a", at: when });
    const then = { a: [check(0.1, when + HOUR, when)], b: [b] };
    assert.equal(
      resumeAccount({ ...judged, histories: then, now: when })?.account,
      "a",
      "it goes on with the one named",
    );
  }
  // One whose check failed tells nothing of when it is free, so the notice names the one that does.
  const failed: Reading = { at, kind: "error", error: "timeout", status: null, retryAt: null };
  const decision = decideSwitch({
    ...{ standing: st, autoSwitch: true, accounts: s.accounts, from: "b", now: at },
    histories: { a: [failed], b: [b] },
  });
  assert.deepEqual(decision.kind === "all-full" && decision.firstFree, { name: "b", at: NOW + 4 * HOUR });
});

/** The errors of a check that say the account can't be used until someone repairs it. */
const REFUSED = ["token-rejected", "session-invalid", "service-missing", "unknown-account"];
const failing = (error: CheckError, at = NOW): Reading => ({ at, kind: "error", error, status: 401, retryAt: null });

test("C7: while the account a waiting agent would go on with is refused for good, it goes on with the next one that has room, never while its check only got no answer", () => {
  const s = settings("abc");
  const place: Place = { account: "b", from: "a", at: NOW - HOUR, order: ["a"], own: false, fixed: false };
  const st = standing(s, "p", { place });
  const goesOn = (from: string, checks: Record<string, Reading[]>, over: Partial<Standing> = {}, values = s) =>
    resumeAccount({
      ...{ standing: { ...st, order: accountOrder(values, "p"), ...over }, autoSwitch: true, from, now: NOW },
      ...{ accounts: values.accounts, histories: checks },
    });
  const full = check(1);
  const room = check(0.2);
  for (const error of CHECK_ERRORS) {
    const refused = REFUSED.includes(error);
    // It stopped on a while its project was on b already, or on b, which its project was moved to.
    for (const from of ["a", "b"]) {
      const on = goesOn(from, { a: [room], b: [failing(error)], c: [full] });
      // A refusal of the check itself is a limit: then it moves as off any account at its limit.
      assert.equal(on?.account ?? null, refused || error === "limited" ? "a" : null, `${error}, from ${from}`);
      assert.equal(on?.move?.failed, refused ? error : undefined, error);
    }
  }
  const b = [failing("token-rejected")];
  const { move } = goesOn("a", { a: [room], b, c: [full] })!;
  assert.ok(move?.goes.with === "agent", "it alone: the project stays on b");
  assert.deepEqual([move.from, move.account], ["b", "a"]);
  const after = { ...st, override: move.goes.override };
  const next = { standing: after, accounts: s.accounts, histories: { a: [room], b }, now: NOW };
  assert.equal(accountNow(next), "a", "its next open gives it the same");
  // Room is only what a check says: neither a failed one, none, an old one nor a limit is that. A third account counts.
  for (const a of [[failing("timeout")], b, [], [check(0.2, NOW + HOUR, NOW - HOUR)], [full]]) {
    assert.equal(goesOn("a", { a, b, c: [full] }), null);
    const third = goesOn("a", { a, b, c: [room] });
    assert.deepEqual([third?.account, third?.move?.failed, third?.move?.goes.with], ["c", "token-rejected", "agent"]);
  }
  // The project's first account itself, refused since the agent stopped there.
  const first = goesOn("a", { a: b, b: [room] }, { place: null });
  assert.deepEqual([first?.account, first?.move?.from, first?.move?.goes.with], ["b", "a", "agent"]);
  const inOrder = { ...s, accountOrder: ["b", "c"] };
  assert.equal(goesOn("c", { a: [room], b, c: [room] }, {}, inOrder)?.account, "a", "the first of the order with room");
  // An old refusal tells nothing any more, and one before a check that found room neither.
  assert.equal(goesOn("a", { a: [room], b: [failing("token-rejected", NOW - HOUR)] }), null);
  assert.equal(goesOn("a", { a: [room], b: [failing("token-rejected", NOW - MINUTE), room] })?.account, "b");
  // Not within 30 minutes of its move off it, nor one that may not be chosen or is not in the order.
  assert.equal(goesOn("b", { a: [room], b }, { left: { a: NOW - 10 * MINUTE } }), null);
  // The refused one it left itself lately, and another agent brought the project back there: it does not wait those out.
  assert.equal(goesOn("a", { a: [room], b }, { left: { b: NOW - 5 * MINUTE } })?.account, "a");
  assert.equal(goesOn("c", { a: [full], b, c: [room] })?.account, "c");
  assert.equal(goesOn("c", { a: [full], b, c: [room] }, {}, neverBy(s, "c")), null);
  assert.equal(goesOn("c", { a: [full], b, c: [room] }, {}, { ...s, accountOrder: ["b"] }), null);
  assert.equal(goesOn("a", { a: [room], b }, {}, neverBy(s, "a"))?.account, "a", "the first is taken in any case");
  // The one it alone was moved to is refused: back with its project.
  const override = { account: "b", from: "a", at: NOW - HOUR, until: NOW, order: ["a"], own: false, fixed: false };
  const alone = goesOn("b", { a: [room], b }, { place: null, override: { ...override, projectId: "p" } });
  assert.deepEqual([alone?.account, alone?.move?.goes.with], ["a", "home"]);
});

test("C7: a third account named as free first is the one a waiting agent goes on with once it has room, as an agent that stops then does", () => {
  for (const s of [settings("abc"), settings("abc", { accountOrder: ["b", "c"] })]) {
    const place: Place = { account: "b", from: "a", at: NOW - HOUR, order: ["a"], own: false, fixed: false };
    const under = { ...place, order: accountOrder(s, "p").names ?? ["a"] };
    const judged = { standing: standing(s, "p", { place: under }), autoSwitch: true, accounts: s.accounts, from: "a" };
    const a = [check(1, NOW + 100 * HOUR)];
    const refused = [failing("token-rejected")];
    const at = NOW + HOUR;
    const stopped = decideSwitch({ ...judged, histories: { a, b: refused, c: [check(1, at)] }, now: NOW });
    assert.deepEqual(stopped.kind === "all-full" && stopped.firstFree, { name: "c", at });
    const then = { a, b: [failing("token-rejected", at)], c: [check(0.1, at + HOUR, at)] };
    const decision = decideSwitch({ ...judged, histories: then, now: at });
    assert.equal(decision.kind === "switch" && decision.move.account, "c");
    const resumed = resumeAccount({ ...judged, histories: then, now: at });
    assert.equal(resumed?.account, "c");
    // It leaves the account it stopped on, as the agent that stops then does, and not the one it never ran on.
    assert.deepEqual(resumed?.move?.leaves, "a");
  }
});

/** What the checks of an account say in the test below; `full`: until it is free, in tens of minutes. */
const told = fc.oneof(
  { weight: 5, arbitrary: fc.record({ full: fc.integer({ min: 1, max: 30 }) }) },
  { weight: 2, arbitrary: fc.constant("token-rejected" as const) },
  { weight: 1, arbitrary: fc.constantFrom("timeout" as const, "route-broken" as const, "anthropic" as const) },
);

test("C7: the account named as free first is the one a waiting agent goes on with, not before and not another, and the one an agent that stops then goes on with", () => {
  const names = [..."abcd"];
  let named = 0;
  const four = <T>(of: fc.Arbitrary<T>) => fc.tuple(of, of, of, of);
  const account = fc.constantFrom(...names);
  fc.assert(
    fc.property(
      fc.record({
        told: four(told),
        never: four(fc.nat({ max: 3 }).map((n) => n === 0)),
        /** How long ago the agent was moved off each, so that no two are over at once, nor with a limit. */
        left: four(fc.option(fc.integer({ min: 0, max: 5 }), { nil: null, freq: 1 })),
        order: fc.option(fc.uniqueArray(account, { minLength: 1 }), { nil: null }),
        from: account,
        place: fc.option(account, { nil: null }),
        override: fc.option(account, { nil: null, freq: 1 }),
      }),
      ({ told, never, left, order, from, place, override }) => {
        const s = {
          ...settings("abcd", order === null ? {} : { activeAccount: order[0], accountOrder: order.slice(1) }),
          accounts: names.map((name, i) => ({ ...settings("abcd").accounts[i]!, name, autoSelect: !never[i] })),
        };
        const under = accountOrder(s, "p");
        const made = { from: "z", at: NOW - HOUR, own: false, fixed: false, order: under.names ?? [under.first!] };
        const has = standing(s, "p", {
          place: place === null ? null : { ...made, account: place },
          override: override === null ? null : { ...made, account: override, until: NOW, projectId: "p" },
          left: Object.fromEntries(
            names.flatMap((name, i) => (left[i] === null ? [] : [[name, NOW - (left[i]! * 4 + 1 + i) * MINUTE + i]])),
          ),
        });
        // No two limits end at once: then there would be two that are free first.
        const until = (i: number) => {
          const t = told[i]!;
          return typeof t === "string" ? null : NOW + (t.full * 10 + i / 10) * MINUTE;
        };
        const at = (now: number) =>
          Object.fromEntries(
            names.map((name, i): [string, Reading[]] => {
              const t = told[i]!;
              if (typeof t === "string") return [name, [failing(t, now)]];
              return [name, [until(i)! > now ? check(1, until(i)!, now) : check(0.2, now + 5 * HOUR, now)]];
            }),
          );
        const judged = { standing: has, autoSwitch: true, accounts: s.accounts, from };
        const goesOn = (now: number) => resumeAccount({ ...judged, histories: at(now), now });
        const stopped = decideSwitch({ ...judged, histories: at(NOW), now: NOW });
        fc.pre(stopped.kind === "all-full");
        const first = stopped.kind === "all-full" ? stopped.firstFree : null;
        if (first === null) {
          for (let m = 0; m <= 310; m += 5) assert.equal(goesOn(NOW + m * MINUTE + 1000), null, "none was named");
          return;
        }
        named++;
        for (let now = NOW; now < first.at; now += 5 * MINUTE) assert.equal(goesOn(now), null, "not before");
        assert.equal(goesOn(first.at - 1), null, "not before");
        assert.equal(goesOn(first.at)?.account, first.name);
        const stops = decideSwitch({ ...judged, histories: at(first.at), now: first.at });
        // None stops on an account that has room again.
        if (stops.kind !== "not-limited") assert.equal(stops.kind === "switch" && stops.move.account, first.name);
      },
    ),
    { ...params, numRuns: Math.max(params.numRuns, 1000) },
  );
  assert.ok(named > 100, `${named} named one`);
});

test("C5: a waiting agent whose own move was taken off does not go on with its project's account within 30 minutes of leaving it", () => {
  const s = settings("ab");
  const after = (minutes: number) =>
    resumeAccount({ ...base(s, "aB"), from: "b", standing: standing(s, "p", { left: { a: NOW - minutes * MINUTE } }) });
  assert.deepEqual([after(10), after(30)?.account], [null, "a"]);
});

test("C7: with every account of the order full and another with room, the agent waits, and goes on with the first of the order that is free again", () => {
  const s = settings("abcd", { accountOrder: ["b", "c"] });
  const base = { autoSwitch: true, accounts: s.accounts, now: NOW, standing: standing(s) };
  assert.equal(decideSwitch({ ...base, from: "a", histories: histories("ABCd") }).kind, "all-full");
  assert.equal(resumeAccount({ ...base, from: "a", histories: histories("ABCd") }), null, "d is not in the order");
  const resumed = resumeAccount({ ...base, from: "a", histories: histories("Abcd") });
  assert.deepEqual([resumed?.account, resumed?.move?.goes.with], ["b", "project"]);
});

test("Use, a project's account and an order change the places without losing an account", () => {
  const s = settings("abcd", { accountOrder: ["b", "c"], projectAccounts: { p: "b" }, projectOrders: { p: ["d"] } });
  assert.equal(namesOf(useAccount(s, "c")), "cab", "c moves up, a behind it");
  assert.equal(namesOf(useAccount(s, "d")), "dabc", "d comes in at the top");
  assert.equal(useAccount(settings("ab"), "b").accountOrder, undefined, "no order set: none made");
  assert.equal(namesOf(setProjectAccount(s, "p", "d").values, "p"), "db");
  assert.equal(namesOf(setProjectAccount(s, "p", null).values, "p"), "abc", "the order for all again");
});

test("an account removed at the first place, in the middle and at the end, for all and in a project's own order", () => {
  const s = settings("abcd", {
    accountOrder: ["b", "c"],
    projectAccounts: { p: "b", q: "c", only: "b" },
    projectOrders: { p: ["c", "d"], only: [] },
  });
  const after = (name: string) => {
    const values = claudeSettingsSchema.parse(removeAccount(s, name));
    return [namesOf(values), values.activeAccount, namesOf(values, "p"), namesOf(values, "q")];
  };
  assert.deepEqual(after("a"), ["bc", "b", "bcd", "cb"], "the next one is active");
  assert.deepEqual(after("b"), ["ac", "a", "cd", "ca"], "the next one leads the project's own");
  assert.deepEqual(
    after("c"),
    ["ab", "a", "bd", "ab"],
    "a project with an account alone follows the one for all again",
  );
  assert.deepEqual(after("d"), ["abc", "a", "bc", "cab"]);
  const gone = removeAccount(s, "b");
  assert.deepEqual([gone.projectAccounts.only, gone.projectOrders.only], [undefined, undefined], "nothing left of it");
  assert.equal(removeAccount(settings("abc"), "a").activeAccount, "", "without an order none is active, as before");
});

test("C11: a project's move outlives an account taken off the list, also the first one, and ends as the project goes back to the account for all", () => {
  const moved = (s: ClaudeSettings, account: string) => {
    const { move } = accountAtOpen({
      standing: standing(s, "p"),
      autoSwitch: true,
      accounts: s.accounts,
      histories: histories([..."abcd"].map((n) => (n === account ? n : n.toUpperCase())).join("")),
      now: NOW,
    });
    assert.ok(move?.goes.with === "project");
    // One change of the settings after the other, as the daemon applies them.
    return (...changes: ClaudeSettings[]) => {
      let place: Place | null = move.goes.with === "project" ? move.goes.place : null;
      for (const s of changes) {
        const under = place && carriedOver(place, accountOrder(s, "p"), s.accounts);
        place = place && under && { ...place, ...under };
      }
      const last = changes.at(-1)!;
      return homeAccount(standing(last, "p", { place }), last.accounts);
    };
  };
  const all = settings("abc", { accountOrder: ["b", "c"] });
  const own = settings("abc", { projectAccounts: { p: "a" }, projectOrders: { p: ["b", "c"] } });
  for (const s of [all, own]) {
    const home = moved(s, "c");
    assert.equal(home(s), "c");
    assert.equal(home(removeAccount(s, "a")), "c");
    assert.equal(home(removeAccount(s, "b")), "c");
    assert.equal(home(removeAccount(s, "c")), "a");
  }
  // Also with changes before and after that end nothing: an order set or changed behind the first, the first added again.
  const none = settings("abc");
  const set = setAccountOrder(none, null, ["a", "b", "c"]).values;
  assert.equal(moved(none, "c")(set, removeAccount(set, "a")), "c");
  const other = setAccountOrder(all, null, ["a", "c", "b"]).values;
  assert.equal(moved(all, "c")(other, removeAccount(other, "a")), "c");
  const without = removeAccount(all, "a");
  assert.equal(moved(all, "c")(without, addAccount(without, "a").values), "c");
  const fixed = settings("bcda", { accountOrder: ["c", "d"], projectAccounts: { p: "a" } });
  assert.equal(moved(fixed, "d")(removeAccount(fixed, "a")), "d", "its own account taken off the list");
  assert.equal(moved(all, "b")(useAccount(removeAccount(all, "a"), "c")), "c", "a choice after the removal ends it");
  // Its own account was the active one, so nothing but the project's choice changes.
  const same = settings("abc", { projectAccounts: { p: "a" } });
  assert.equal(moved(same, "b")(same), "b");
  assert.equal(moved(same, "b")(setProjectAccount(same, "p", null).values), "a");
});

test("C11: with no order set, a project's move outlives its own account taken off the list, and ends with a choice made since", () => {
  const s = settings("xab", { projectAccounts: { p: "a" } });
  const place: Place = { account: "b", from: "a", at: NOW, order: ["a"], own: false, fixed: true };
  const home = (...changes: ClaudeSettings[]) => {
    let kept: Place | null = place;
    for (const s of changes) {
      const under: MadeUnder | null = kept && carriedOver(kept, accountOrder(s, "p"), s.accounts);
      kept = kept && under && { ...kept, ...under };
    }
    const last = changes.at(-1)!;
    return homeAccount(standing(last, "p", { place: kept }), last.accounts);
  };
  const without = removeAccount(s, "a");
  assert.equal(home(s), "b");
  assert.equal(home(without), "b");
  assert.equal(home(without, useAccount(addAccount(without, "c").values, "c")), "c", "another account for all");
  assert.equal(home(setProjectAccount(without, "p", "x").values), "x", "another account of its own");
  assert.equal(home(setProjectAccount(s, "p", null).values), "x", "back to the account for all, a still listed");
  assert.equal(home(removeAccount(s, "b")), "a", "the account it is on taken off the list");
});

test("C11: with no order set, a project's move outlives the account for all taken off the list, until another is chosen, as with an order", () => {
  for (const s of [settings("axb"), settings("axb", { accountOrder: ["x", "b"] })]) {
    const order = accountOrder(s, "p").names ?? ["a"];
    let place: Place | null = { account: "b", from: "a", at: NOW, order, own: false, fixed: false };
    const home = (s: ClaudeSettings) => {
      const under: MadeUnder | null = place && carriedOver(place, accountOrder(s, "p"), s.accounts);
      place = place && under && { ...place, ...under };
      return homeAccount(standing(s, "p", { place }), s.accounts);
    };
    const without = removeAccount(s, "a");
    assert.equal(home(without), "b");
    assert.equal(
      homeAccount(standing(without, "q"), without.accounts),
      s.accountOrder ? "x" : null,
      "not moved: as said",
    );
    assert.equal(home(useAccount(without, s.accountOrder ? "b" : "x")), s.accountOrder ? "b" : "x", "a choice ends it");
  }
  // Its own account taken off the list while none is active for all.
  const none = settings("ab", { activeAccount: "", projectAccounts: { p: "a" } });
  const place: Place = { account: "b", from: "a", at: NOW, order: ["a"], own: false, fixed: true };
  const without = removeAccount(none, "a");
  assert.equal(homeAccount(standing(without, "p", { place }), without.accounts), "b");
});

test("an order goes with the last account beside the active one, so accounts added later are used", () => {
  let s = removeAccount(settings("ab", { accountOrder: ["b"] }), "b");
  assert.deepEqual([s.activeAccount, s.accountOrder], ["a", undefined]);
  s = addAccount(s, "c").values;
  assert.equal(resumeAccount({ ...base(s, "Ac"), from: "a" })?.account, "c");
});

test("an order that names an account twice, one that is not in the list, or too many: the document stays valid or is refused as a whole", () => {
  const s = settings("abc", {
    accountOrder: ["gone", "b", "a", "b", "c"],
    projectAccounts: { p: "c" },
    projectOrders: { p: ["c", "x", "a"], stray: ["b"] },
  });
  assert.equal(namesOf(s), "abc");
  assert.equal(namesOf(s, "p"), "ca");
  assert.equal(namesOf(s, "stray"), "abc", "places without a first account are none of its own");
  assert.equal(namesOf(settings("ab", { accountOrder: ["b"], activeAccount: "" })), "b");
  const unknown = settings("abc", {
    activeAccount: "gone",
    accountOrder: ["b", "c"],
    projectAccounts: { p: "gone", q: "gone" },
    projectOrders: { p: ["c", "b"] },
  });
  const firsts = [null, "p", "q"].map((id) => accountOrder(unknown, id).first);
  assert.deepEqual(firsts, ["b", "c", "b"], "one not listed is passed over at the top too");
  const long = (n: number) => ({ accountOrder: Array.from({ length: n }, (_, i) => `x${i}`) });
  assert.ok(claudeSettingsSchema.safeParse(long(MAX_ORDER - 1)).success);
  assert.ok(!claudeSettingsSchema.safeParse(long(MAX_ORDER)).success);
});

test("C4: settings of 1.0.0 read as before: no order, the same first account, and the account that lasts longest at a limit", () => {
  const old = {
    gatewayUrl: "https://gateway.example.com/account/{account}",
    accounts: [{ name: "a" }, { name: "b" }, { name: "c", label: "Third", tokenCreated: "", autoSelect: true }],
    activeAccount: "a",
    projectAccounts: { p: "b" },
    autoSwitch: true,
  };
  const s = claudeSettingsSchema.parse(old);
  assert.deepEqual([namesOf(s), namesOf(s, "p")], [undefined, undefined]);
  assert.deepEqual([accountOrder(s, null).first, accountOrder(s, "p").first], ["a", "b"]);
  const { move } = accountAtOpen({
    standing: standing(s),
    autoSwitch: true,
    accounts: s.accounts,
    histories: { a: [check(1)], b: [check(0.8)], c: [check(0.1)] },
    now: NOW,
  });
  assert.equal(move?.account, "c");
});

/** The changes made to a project's or everyone's order between two moves. */
const change = fc.oneof(
  fc.record({ kind: fc.constant("use" as const), name: fc.constantFrom("a", "b", "c", "d") }),
  fc.record({
    kind: fc.constant("order" as const),
    project: fc.constantFrom(null, "p", "q"),
    names: fc.option(fc.uniqueArray(fc.constantFrom("a", "b", "c", "d"), { minLength: 1 }), { nil: null }),
  }),
);
const TOKEN_REJECTED = -1;
const NO_ANSWER = -2;
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;
const step = fc.record({
  minutes: fc.integer({ min: 1, max: 25 }),
  /** What checks find now: until when each account is full, in minutes; 0: it has room; or why the check failed. */
  full: fc.tuple(...Array.from({ length: 4 }, () => fc.constantFrom(0, 0, 5, 40, 200, TOKEN_REJECTED, NO_ANSWER))),
  /** The same for the model of agent 1 and 3 alone. */
  model: fc.tuple(...Array.from({ length: 4 }, () => fc.constantFrom(0, 0, 0, 60))),
  agent: fc.integer({ min: 0, max: 3 }),
  opens: fc.boolean(),
  change: fc.option(change, { nil: null, freq: 5 }),
});

/** One step of the test below, a minute long: what checks find for each account, and what the agent does. */
const does = (agent: number, full: Step["full"], opens = false): Step => ({
  ...{ minutes: 1, full, model: [0, 0, 0, 0], agent, opens, change: null },
});
/** Agent 0 is moved off a, agent 1 brings the project back there, someone opens agent 0 on it, and it stops there. */
const BACK_ON_A = [
  does(0, [200, 0, 200, 200]),
  does(1, [200, 0, 200, 200], true),
  does(1, [0, 200, 200, 200]),
  does(0, [0, 200, 200, 200], true),
  does(0, [200, 200, 200, 200]),
];

test("C5: over limits, resets, models and changed orders, no agent is moved, or goes on after a wait, to an account it was moved off at a limit in the last 30 minutes, and none is moved to one at its limit", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 5, maxLength: 25 }), async (steps) => {
      const store = new ClaudeStore(
        new DataFolder(tempDir("av-claude-order-"), { land: (write) => write() }),
        () => undefined,
      );
      let s = settings("abcd");
      let now = NOW;
      const agents = [0, 1, 2, 3].map((i) => ({
        id: `agent-${i}`,
        projectId: i < 2 ? "p" : i === 2 ? "q" : null,
        model: i % 2 === 1 ? FABLE : null,
        account: "a",
        left: new Map<string, number>(),
        waits: false,
      }));
      /** When the settings were changed last: the user's choice may lead an agent back at once. */
      let changedAt = 0;
      for (const { minutes, full, model, agent: i, opens, change } of steps) {
        now += minutes * MINUTE;
        if (change?.kind === "use") s = useAccount(s, change.name);
        if (change?.kind === "order") s = setAccountOrder(s, change.project, change.names).values;
        if (change !== null) changedAt = now;
        const reading = (until: number) =>
          until < 0
            ? [failing(until === TOKEN_REJECTED ? "token-rejected" : "timeout", now)]
            : [check(until === 0 ? 0.2 : 1, now + (until || 120) * MINUTE, now)];
        const by = (list: readonly number[]) => Object.fromEntries([..."abcd"].map((n, k) => [n, reading(list[k]!)]));
        const checks = by(full);
        const modelChecks: ModelChecks = Object.fromEntries(
          Object.entries(by(model)).map(([name, history]) => [name, { [FABLE]: history }]),
        );
        const agent = agents[i]!;
        const has: Standing = {
          order: accountOrder(s, agent.projectId),
          place: store.place(agent.projectId),
          override: store.override(agent.id),
          left: store.left(agent.id),
        };
        const input = {
          standing: has,
          autoSwitch: true,
          accounts: s.accounts,
          histories: checks,
          now,
          model: agent.model,
          modelChecks,
        };
        const early = (account: string) => {
          const leftAt = agent.left.get(account);
          return leftAt !== undefined && now - leftAt < SWITCH_COOLDOWN_MS;
        };
        let move: Move | null = null;
        let stays = false;
        /** The account it ran on until its move, or is given and leaves as it opens. */
        let leaves = agent.account;
        if (agent.waits) {
          const resumed = resumeAccount({ ...input, from: agent.account });
          if (resumed === null) continue;
          // Where it stopped it was opened again since it left that one, so it stays there, and is not moved back.
          stays = resumed.account === agent.account;
          const chosen = changedAt >= (agent.left.get(resumed.account) ?? now);
          assert.ok(stays || !early(resumed.account) || chosen, "goes on there too soon");
          agent.waits = false;
          move = resumed.move;
          if (move === null) agent.account = resumed.account;
        } else if (opens) {
          const opened = accountAtOpen(input);
          move = opened.move;
          leaves = move?.from ?? leaves;
          if (move === null) agent.account = opened.account!;
          else assert.equal(opened.account, move.account);
        } else {
          const decision = decideSwitch({ ...input, from: agent.account });
          if (decision.kind === "switch") move = decision.move;
          agent.waits = decision.kind === "all-full";
        }
        if (move === null) continue;
        const view = agent.model === null ? null : { model: agent.model, checks: modelChecks };
        assert.equal(stateFor(checks, move.account, now, view).kind, "ok", "moved only to one with room");
        assert.ok(has.order.names?.includes(move.account) !== false, "moved only within the order");
        assert.ok(stays || !early(move.account), `back on ${move.account} too soon`);
        await store.addMove(agent.id, agent.projectId, move);
        if (!stays) agent.left.set(leaves, now);
        agent.account = move.account;
        assert.equal(
          accountNow({
            ...input,
            standing: { ...has, place: store.place(agent.projectId), override: store.override(agent.id) },
          }),
          move.account,
          "its next open gives it the same",
        );
      }
    }),
    {
      ...{ ...params, numRuns: Math.min(params.numRuns ?? 150, 1000) },
      examples: [
        [[...BACK_ON_A, does(0, [0, 200, 200, 200])]],
        // The project moves on to c, whose token is refused by the time a has room again.
        [[...BACK_ON_A, does(1, [200, 200, 0, 200]), does(0, [0, 200, TOKEN_REJECTED, 200])]],
      ],
    },
  );
});
