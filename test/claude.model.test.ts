import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { inTime } from "../shared/claude-texts";
import {
  accountAtOpen,
  accountState,
  classify,
  DAY,
  decideSwitch,
  failedCheck,
  hasRoom,
  HOUR,
  keepLimitChecks,
  limitedUntil,
  limitEnded,
  limitModel,
  MINUTE,
  MODEL_ID,
  modelOfAgent,
  PROBE_MODEL,
  recommend,
  resumeAccount,
  runsOutAt,
  SWITCH_COOLDOWN_MS,
  stateFor,
  tokenExpiry,
  type CheckAnswer,
  type ModelChecks,
  type Reading,
  type Standing,
} from "../shared/claude-model";
import { linearOnLongText } from "./linear-cost";
import {
  chosenAccount,
  claudeSettingsSchema,
  gatewayUrlProblem,
  gatewayRoute,
  probeUrl,
  removeAccount,
  type ClaudeAccount,
} from "../shared/claude-settings";
import { programOf } from "./program-of";
import { ClaudeStore } from "../server/claude-store";
import { DataFolder } from "../server/data-dir";
import { ROOT } from "./sources";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * The Claude account model: what a check's answer means (C1), the pace and the limit, the token's
 * end, and the choice of an account (C4, C5). See invariants C1, C4 and C5. The seed is fixed so a run is
 * reproducible; set FC_SEED and FC_RUNS to explore further.
 */

const params = propertyOptions({ seed: 20261211, numRuns: 400 });

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

/** What an agent has when its project starts with `first`, no order is set and nothing was moved but what `over` says. */
const standing = (first: string | null, over: Partial<Standing> = {}): Standing => ({
  order: { first, names: null, own: false, fixed: false },
  place: null,
  override: null,
  left: {},
  ...over,
});
const sec = (ms: number) => String(Math.round(ms / 1000));

function rateHeaders(fiveHour: number, week: number, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "request-id": "req_1",
    "anthropic-ratelimit-unified-5h-utilization": String(fiveHour),
    "anthropic-ratelimit-unified-5h-reset": sec(NOW + 2 * HOUR),
    "anthropic-ratelimit-unified-7d-utilization": String(week),
    "anthropic-ratelimit-unified-7d-reset": sec(NOW + 3 * DAY),
    "anthropic-ratelimit-unified-status": "allowed",
    ...extra,
  };
}

function ok(at: number, fiveHour: number, week = 0.2, rejected = false): Reading {
  return {
    at,
    kind: "ok",
    fiveHour: { used: fiveHour, resetsAt: NOW + 2 * HOUR },
    week: { used: week, resetsAt: NOW + 3 * DAY },
    rejected,
  };
}

const account = (name: string, over: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
  name,
  label: "",
  tokenCreated: "",
  autoSelect: true,
  ...over,
});

test("C1: a check's answer: numbers from Anthropic's headers, else the error the answer shows", () => {
  const cases: Array<[string, Parameters<typeof classify>[0], Partial<Reading>]> = [
    ["numbers", { status: 200, headers: rateHeaders(0.42, 0.61) }, { kind: "ok", rejected: false }],
    ["refused with numbers", { status: 429, headers: rateHeaders(1, 0.61) }, { kind: "ok", rejected: true }],
    [
      "status rejected",
      { status: 200, headers: rateHeaders(0.5, 1, { "anthropic-ratelimit-unified-status": "rejected" }) },
      { kind: "ok", rejected: true },
    ],
    ["no answer", { failure: "unreachable" }, { kind: "error", error: "unreachable" }],
    ["too slow", { failure: "timeout" }, { kind: "error", error: "timeout" }],
    ["gateway does not know the account", { status: 404, headers: {} }, { kind: "error", error: "unknown-account" }],
    ["way behind the gateway broken", { status: 502, headers: {} }, { kind: "error", error: "route-broken" }],
    [
      "proxy: session invalid",
      { status: 403, headers: { "x-agent-vault-error": "session_invalid" } },
      { kind: "error", error: "session-invalid" },
    ],
    // Not documented for the proxy, so no guess: a plain gateway error with its status.
    ["407 without a proxy error", { status: 407, headers: {} }, { kind: "error", error: "gateway", status: 407 }],
    [
      "a 404 the proxy passed on is not the gateway's",
      { status: 404, headers: { "x-agent-vault-decision": "blocked" } },
      { kind: "error", error: "gateway", status: 404 },
    ],
    [
      "a 502 the proxy passed on is not the way behind the gateway",
      { status: 502, headers: { "x-agent-vault-decision": "error" } },
      { kind: "error", error: "gateway", status: 502 },
    ],
    [
      "proxy: Claude service missing",
      { status: 403, headers: { "x-agent-vault-error": "host_not_allowed" } },
      { kind: "error", error: "service-missing" },
    ],
    [
      "token no longer accepted",
      { status: 401, headers: { "request-id": "req_2" } },
      { kind: "error", error: "token-rejected" },
    ],
    [
      "limit without numbers",
      { status: 429, headers: { "request-id": "r", "retry-after": "120" } },
      { kind: "error", error: "limited", retryAt: NOW + 120_000 },
    ],
    [
      "Anthropic overloaded",
      { status: 529, headers: { "anthropic-organization-id": "x" } },
      { kind: "error", error: "anthropic", status: 529 },
    ],
    ["other gateway answer", { status: 500, headers: {} }, { kind: "error", error: "gateway", status: 500 }],
    [
      "a 404 from Anthropic is not the gateway's",
      { status: 404, headers: { "request-id": "r" } },
      { kind: "error", error: "anthropic", status: 404 },
    ],
  ];
  for (const [name, answer, expected] of cases) {
    const reading = classify(answer, NOW);
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual((reading as Record<string, unknown>)[key], value, `${name}: ${key}`);
    }
  }
  const numbers = classify({ status: 200, headers: rateHeaders(0.42, 0.61) }, NOW);
  assert.deepEqual(numbers, {
    at: NOW,
    kind: "ok",
    fiveHour: { used: 0.42, resetsAt: NOW + 2 * HOUR },
    week: { used: 0.61, resetsAt: NOW + 3 * DAY },
    rejected: false,
  });
});

test("C1: a reading holds no text of the answer, whatever the headers say", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 100, max: 599 }),
      fc.dictionary(
        fc.string({ maxLength: 30 }).map((k) => k.toLowerCase()),
        fc.string({ maxLength: 40 }),
      ),
      (status, headers) => {
        const reading = classify({ status, headers }, NOW);
        const allowed =
          reading.kind === "ok"
            ? ["at", "kind", "fiveHour", "week", "rejected"]
            : ["at", "kind", "error", "status", "retryAt"];
        assert.deepEqual(Object.keys(reading).sort(), [...allowed].sort());
        for (const value of Object.values(reading)) {
          assert.ok(
            value === null ||
              ["number", "boolean", "object"].includes(typeof value) ||
              value === reading.kind ||
              value === (reading as { error?: string }).error,
          );
        }
      },
    ),
    params,
  );
});

test("the limit: a full window until its reset, a refusal until the earliest reset ahead, else not", () => {
  assert.equal(limitedUntil(ok(NOW, 0.5), NOW), null);
  assert.equal(limitedUntil(ok(NOW, 1), NOW), NOW + 2 * HOUR);
  assert.equal(limitedUntil(ok(NOW, 0.4, 1), NOW), NOW + 3 * DAY, "the week's limit counts until the week's reset");
  assert.equal(limitedUntil(ok(NOW, 0.4, 0.5, true), NOW), NOW + 2 * HOUR);
  assert.equal(limitedUntil(ok(NOW, 1), NOW + 3 * HOUR), null, "free again after the reset");
  assert.equal(
    limitedUntil({ at: NOW, kind: "error", error: "limited", status: 429, retryAt: NOW + 5 * MINUTE }, NOW),
    NOW + 5 * MINUTE,
  );
  assert.equal(limitedUntil({ at: NOW, kind: "error", error: "timeout", status: null, retryAt: null }, NOW), null);
});

test("C8: a refusal ends with the reset that was ahead at the check, not with a later one", () => {
  // Refused with the 5-hour window full: after its reset the week's reset does not keep it limited.
  assert.equal(limitedUntil(ok(NOW, 1, 0.5, true), NOW + 3 * HOUR), null);
  assert.equal(
    limitedUntil(ok(NOW, 0.4, 0.5, true), NOW + 3 * HOUR),
    null,
    "refused without a full window: the earliest reset ahead at the check",
  );
  assert.equal(
    limitedUntil(ok(NOW, 0.4, 1, true), NOW + 3 * HOUR),
    NOW + 3 * DAY,
    "a full week stays full until its reset",
  );
});

test("C8: a limit that ended since the last check is no longer known: the account counts as unchecked until checked again", () => {
  assert.equal(limitEnded([ok(NOW, 1)], NOW + HOUR), false, "still limited");
  assert.equal(limitEnded([ok(NOW, 1)], NOW + 2 * HOUR + MINUTE), true, "the reset passed");
  assert.equal(limitEnded([ok(NOW, 0.5)], NOW + 3 * HOUR), false, "was not limited");
  assert.equal(limitEnded([], NOW), false);
  assert.equal(accountState([ok(NOW, 1)], NOW + 2 * HOUR + MINUTE).kind, "unknown");
  // A check made after the reset it names is no stale one: checking again would only repeat it.
  assert.equal(limitEnded([ok(NOW + 3 * HOUR, 1)], NOW + 3 * HOUR), false);
});

test("the pace: a window that rises runs out before its reset; a flat one lasts", () => {
  const rising = [ok(NOW - 40 * MINUTE, 0.2), ok(NOW - 20 * MINUTE, 0.3), ok(NOW, 0.4)];
  // 0.2 per 40 minutes: the remaining 0.6 last 120 minutes, which is the reset itself, so it lasts.
  assert.equal(runsOutAt(rising, "fiveHour"), null);
  const fast = [ok(NOW - 20 * MINUTE, 0.2), ok(NOW, 0.5)];
  assert.equal(runsOutAt(fast, "fiveHour"), NOW + Math.round((0.5 / 0.3) * 20 * MINUTE));
  assert.equal(runsOutAt([ok(NOW - 30 * MINUTE, 0.5), ok(NOW, 0.5)], "fiveHour"), null, "flat");
  assert.equal(runsOutAt([ok(NOW - 5 * MINUTE, 0.2), ok(NOW, 0.5)], "fiveHour"), null, "too close together");
  assert.equal(runsOutAt([ok(NOW - 2 * HOUR, 0.1), ok(NOW, 0.5)], "fiveHour"), null, "older than the hour looked at");
});

test("the pace never puts the end before the last check or after the reset", () => {
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.integer({ min: 0, max: 120 }), fc.double({ min: 0, max: 1.2, noNaN: true })), {
        minLength: 1,
        maxLength: 12,
      }),
      (points) => {
        const history = [...points]
          .sort((a, b) => b[0] - a[0])
          .map(([minutesAgo, used]) => ok(NOW - minutesAgo * MINUTE, used));
        for (const which of ["fiveHour", "week"] as const) {
          const end = runsOutAt(history, which);
          if (end === null) continue;
          const last = history.at(-1)!;
          assert.ok(end >= last.at, "not before the last check");
          assert.ok(end < (last.kind === "ok" ? last[which]!.resetsAt : Infinity), "before the reset");
        }
      },
    ),
    params,
  );
});

test("a token ends a year after it was made: a warning under 30 days, danger once ended", () => {
  assert.equal(tokenExpiry("", NOW), null);
  const fresh = tokenExpiry("2026-11-02", NOW)!;
  assert.equal(fresh.expiresAt, Date.UTC(2027, 10, 2));
  assert.equal(fresh.tone, "ok");
  assert.equal(tokenExpiry("2026-01-01", NOW)!.tone, "warning");
  assert.equal(tokenExpiry("2025-12-01", NOW)!.tone, "danger");
});

test("B296: a gateway at localhost is refused, as no box reaches it", () => {
  for (const host of ["localhost:8080", "127.0.0.1", "[::1]:8080"]) {
    const url = `http://${host}/account/{account}`;
    assert.equal(gatewayUrlProblem(url), "No box reaches localhost; enter the gateway's address in your network");
    assert.equal(probeUrl(url, "a"), null, "and never called");
  }
  assert.equal(gatewayUrlProblem("http://192.0.2.10:8080/account/{account}"), null);
});

test("the gateway address: {account} once in the path, nothing else is ever called", () => {
  assert.equal(gatewayUrlProblem("https://gateway.example/account/{account}"), null);
  assert.equal(gatewayUrlProblem(""), null);
  assert.match(gatewayUrlProblem("https://gateway.example/")!, /\{account\}/);
  assert.match(gatewayUrlProblem("https://{account}.gateway.example/")!, /path/);
  assert.match(gatewayUrlProblem("https://user:pw@gateway.example/{account}")!, /credentials/);
  assert.match(gatewayUrlProblem("https://gateway.example/{account}?x=1")!, /\?/);
  assert.match(gatewayUrlProblem("ftp://gateway.example/{account}")!, /https/);
  assert.equal(
    probeUrl("https://gateway.example/account/{account}", "a"),
    "https://gateway.example/account/a/v1/messages",
  );
  assert.equal(
    probeUrl("https://gateway.example/account/{account}/", "a"),
    "https://gateway.example/account/a/v1/messages",
  );
  assert.equal(
    gatewayRoute("https://gateway.example/account/{account}/", "a"),
    "https://gateway.example/account/a",
    "the check's address without its path",
  );
  assert.equal(gatewayRoute("https://gateway.example/", "a"), null);
  assert.equal(probeUrl("https://gateway.example/account/{account}", "../x"), null, "a name outside the pattern");
  assert.equal(probeUrl("https://gateway.example/", "a"), null, "an address without {account}");
});

test("C3: only names of the pattern go into the settings, the address and the variable", () => {
  fc.assert(
    fc.property(fc.oneof(fc.string({ maxLength: 40 }), fc.stringMatching(/^[a-z0-9-]{1,34}$/)), (name) => {
      const parsed = claudeSettingsSchema.safeParse({ accounts: [{ name }], activeAccount: name });
      // The gateway and the launcher take lowercase letters and digits only.
      const valid = /^[a-z0-9]{1,32}$/.test(name);
      assert.equal(parsed.success, valid);
      const url = probeUrl("https://gateway.example/a/{account}", name);
      assert.equal(url !== null, valid);
      if (url) assert.ok(url.startsWith("https://gateway.example/a/") && url.endsWith("/v1/messages"));
    }),
    params,
  );
  assert.equal(
    claudeSettingsSchema.safeParse({ accounts: [{ name: "a" }, { name: "a" }] }).success,
    false,
    "listed twice",
  );
});

test("removing an account takes it off the list and from the projects that had it; the active one leaves none active, another's place stays", () => {
  const s = claudeSettingsSchema.parse({
    accounts: [{ name: "a" }, { name: "b", label: "Studio" }],
    activeAccount: "a",
    projectAccounts: { p1: "a", p2: "b", p3: "b" },
  });
  const withoutB = removeAccount(s, "b");
  assert.deepEqual(
    [withoutB.accounts.map((a) => a.name), withoutB.activeAccount, withoutB.projectAccounts],
    [["a"], "a", { p1: "a" }],
  );
  assert.equal(chosenAccount(withoutB, "p2"), "a");
  const withoutA = removeAccount(s, "a");
  assert.deepEqual([withoutA.activeAccount, withoutA.projectAccounts], ["", { p2: "b", p3: "b" }]);
  assert.equal(chosenAccount(withoutA, "p1"), null);
  assert.deepEqual(removeAccount(s, "gone"), s);
});

test("a project's own account wins over the active one; an account not listed is none", () => {
  const s = claudeSettingsSchema.parse({
    accounts: [{ name: "a" }, { name: "b" }],
    activeAccount: "a",
    projectAccounts: { p2: "b", p3: "gone" },
  });
  assert.equal(chosenAccount(s, "p1"), "a");
  assert.equal(chosenAccount(s, "p2"), "b");
  assert.equal(chosenAccount(s, "p3"), null);
  assert.equal(chosenAccount(s, null), "a");
});

test("the recommendation: the account that lasts longest, ties to the lower weekly share", () => {
  const accounts = [account("a"), account("b"), account("c")];
  const histories = {
    a: [ok(NOW - 20 * MINUTE, 0.2), ok(NOW, 0.5)],
    b: [ok(NOW, 0.6, 0.5)],
    c: [ok(NOW, 0.1, 0.3)],
  };
  assert.deepEqual(recommend(accounts, histories, NOW), { kind: "pick", name: "c", lastsUntil: null });
  const withoutC = recommend(accounts, histories, NOW, ["c"]);
  assert.equal(withoutC.kind === "pick" ? withoutC.name : null, "b", "a runs out before its reset, b does not");
  const full = { a: [ok(NOW, 1)], b: [ok(NOW, 0.3, 1)] };
  assert.deepEqual(recommend([account("a"), account("b")], full, NOW), {
    kind: "none",
    firstFree: { name: "a", at: NOW + 2 * HOUR },
  });
});

// The active account at its limit; a runs low (75 percent of five hours) with the lower weekly share, b has room.
const lowAndRoom = {
  accounts: [account("active"), account("a"), account("b")],
  histories: { active: [ok(NOW, 1)], a: [ok(NOW, 0.75, 0.1)], b: [ok(NOW, 0.1, 0.5)] },
};

test("the recommendation passes over no account with room: one at 70 percent of its five hours runs low, whatever its week", () => {
  const { accounts, histories } = lowAndRoom;
  assert.equal(hasRoom(stateFor(histories, "a", NOW)), false);
  assert.equal(hasRoom(stateFor(histories, "b", NOW)), true);
  assert.deepEqual(recommend(accounts, histories, NOW, ["active"]), { kind: "pick", name: "b", lastsUntil: null });
  const withoutB = recommend(accounts, histories, NOW, ["active", "b"]);
  assert.equal(
    withoutB.kind === "pick" ? withoutB.name : null,
    "a",
    "without room, an account running low still serves",
  );
});

test("a switch passes over no account with room for one running low", () => {
  const { accounts, histories } = lowAndRoom;
  const decision = decideSwitch({
    from: "active",
    autoSwitch: true,
    accounts,
    histories,
    standing: standing("active"),
    now: NOW,
  });
  assert.ok(decision.kind === "switch");
  assert.deepEqual([decision.move.account, decision.move.until], ["b", NOW + 2 * HOUR]);
});

test("an open passes over no account with room for one running low", () => {
  const { accounts, histories } = lowAndRoom;
  const opened = accountAtOpen({ standing: standing("active"), autoSwitch: true, accounts, histories, now: NOW });
  assert.equal(opened.account, "b");
});

test("C4: the recommendation never picks an account that is flagged, full, failing, unchecked or about to lose its token", () => {
  const state = fc.constantFrom("ok", "full", "error", "stale", "none");
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          state,
          autoSelect: fc.boolean(),
          token: fc.constantFrom("", "2026-12-12", "2025-12-15", "2026-11-01"),
        }),
        {
          minLength: 1,
          maxLength: 5,
        },
      ),
      (specs) => {
        const accounts = specs.map((s, i) => account(`a${i}`, { autoSelect: s.autoSelect, tokenCreated: s.token }));
        const histories = Object.fromEntries(
          specs.map((s, i) => [
            `a${i}`,
            s.state === "ok"
              ? [ok(NOW, 0.3)]
              : s.state === "full"
                ? [ok(NOW, 1)]
                : s.state === "error"
                  ? [{ at: NOW, kind: "error" as const, error: "timeout" as const, status: null, retryAt: null }]
                  : s.state === "stale"
                    ? [ok(NOW - 2 * HOUR, 0.3)]
                    : [],
          ]),
        );
        const pick = recommend(accounts, histories, NOW);
        if (pick.kind !== "pick") return;
        const spec = specs[Number(pick.name.slice(1))]!;
        assert.equal(spec.state, "ok");
        assert.equal(spec.autoSelect, true);
        const expiry = tokenExpiry(spec.token, NOW);
        assert.ok(!expiry || expiry.daysLeft >= 7);
      },
    ),
    params,
  );
});

test("C5: a switch only with automatic switching on, only off a full account, never to an account it left within the cooldown, never to the same account", () => {
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.constantFrom(0.5, 1),
      fc.array(
        fc.record({
          used: fc.constantFrom(0.2, 1),
          left: fc.option(fc.integer({ min: 0, max: 2 * SWITCH_COOLDOWN_MS }), { nil: null }),
        }),
        { minLength: 0, maxLength: 3 },
      ),
      (autoSwitch, fromUsed, others) => {
        const accounts = [account("from"), ...others.map((_, i) => account(`o${i}`))];
        const histories = {
          from: [ok(NOW, fromUsed)],
          ...Object.fromEntries(others.map(({ used }, i) => [`o${i}`, [ok(NOW, used)]])),
        };
        const decision = decideSwitch({
          from: "from",
          autoSwitch,
          accounts,
          histories,
          standing: standing("from", {
            left: Object.fromEntries(others.flatMap(({ left }, i) => (left === null ? [] : [[`o${i}`, NOW - left]]))),
          }),
          now: NOW,
        });
        if (!autoSwitch) return assert.equal(decision.kind, "off");
        if (fromUsed < 1) return assert.equal(decision.kind, "not-limited");
        const free = others.flatMap(({ used, left }, i) =>
          used < 1 && (left === null || left >= SWITCH_COOLDOWN_MS) ? [`o${i}`] : [],
        );
        if (free.length === 0) return assert.equal(decision.kind, "all-full");
        assert.ok(decision.kind === "switch");
        assert.ok(free.includes(decision.move.account));
        assert.equal(decision.move.until, NOW + 2 * HOUR);
      },
    ),
    params,
  );
});

test("all full: the account free first may be the agent's own", () => {
  const later = (at: number): Reading => ({
    at,
    kind: "ok",
    fiveHour: { used: 1, resetsAt: NOW + 4 * HOUR },
    week: { used: 0.2, resetsAt: NOW + 3 * DAY },
    rejected: true,
  });
  const decision = decideSwitch({
    from: "a",
    autoSwitch: true,
    accounts: [account("a"), account("b")],
    histories: { a: [ok(NOW, 1)], b: [later(NOW)] },
    standing: standing("a"),
    now: NOW,
  });
  assert.deepEqual(decision, {
    kind: "all-full",
    limitedUntil: NOW + 2 * HOUR,
    firstFree: { name: "a", at: NOW + 2 * HOUR },
  });
});

test("opening: its project's account, also moved; with switching on, one at its limit is passed over and the project moves", () => {
  const accounts = [account("a"), account("b")];
  const histories = { a: [ok(NOW, 1)], b: [ok(NOW, 0.2)] };
  const base = { standing: standing("a"), accounts, histories, now: NOW };
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: false }), { account: "a", move: null });
  const place = { account: "b", from: "a", at: NOW, order: ["a"], own: false, fixed: false };
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: true }), {
    account: "b",
    move: { account: "b", from: "a", until: NOW + 2 * HOUR, at: NOW, goes: { with: "project", place } },
  });
  const moved = standing("a", { place });
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: false, standing: moved }), { account: "b", move: null });
  const freed = { a: [ok(NOW, 0.1)], b: [ok(NOW, 0.9)] };
  assert.deepEqual(
    accountAtOpen({ ...base, autoSwitch: true, histories: freed, standing: moved }),
    { account: "b", move: null },
    "the project stays there when the account it left is free again",
  );
  assert.deepEqual(accountAtOpen({ ...base, standing: standing(null), autoSwitch: true }), {
    account: null,
    move: null,
  });
});

test("opening: a move from before there were orders holds until the reset it named", () => {
  const accounts = [account("a"), account("b")];
  const histories = { a: [ok(NOW, 1)], b: [ok(NOW, 0.2)] };
  const override = { account: "b", from: "a", until: NOW + HOUR, at: NOW - HOUR };
  const base = { autoSwitch: false, accounts, histories, now: NOW };
  assert.deepEqual(accountAtOpen({ ...base, standing: standing("a", { override }) }), { account: "b", move: null });
  assert.deepEqual(
    accountAtOpen({ ...base, standing: standing("a", { override: { ...override, until: NOW - 1 } }) }),
    { account: "a", move: null, endOverride: true },
    "after the reset the usual account again",
  );
});

test("opening: a switched account that is full itself is passed over too, with switching on", () => {
  const accounts = [account("a"), account("b"), account("c")];
  const histories = { a: [ok(NOW, 1)], b: [ok(NOW, 1, 0.9)], c: [ok(NOW, 0.1)] };
  const place = { account: "b", from: "a", at: NOW - HOUR, order: ["a"], own: false, fixed: false };
  const base = { standing: standing("a", { place }), accounts, histories, now: NOW };
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: true }), {
    account: "c",
    move: {
      account: "c",
      from: "b",
      until: NOW + 2 * HOUR,
      at: NOW,
      goes: { with: "project", place: { ...place, account: "c", from: "b", at: NOW } },
    },
  });
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: false }), { account: "b", move: null }, "off: no choice made");
});

test("a stale check says nothing, except a limit that has not ended", () => {
  assert.equal(accountState([ok(NOW - 2 * HOUR, 0.3)], NOW).kind, "unknown");
  assert.deepEqual(accountState([ok(NOW - HOUR, 1)], NOW).kind, "limited");
  assert.equal(accountState([], NOW).kind, "unknown");
});

test("how long, in words: minutes, hours and minutes, days and hours", () => {
  assert.equal(inTime(20_000), "in 1 min");
  assert.equal(inTime(0), "in less than a minute");
  assert.equal(inTime(2 * HOUR + 3 * MINUTE), "in 2 h 3 min");
  assert.equal(inTime(2 * HOUR), "in 2 h");
  assert.equal(inTime(DAY + 5 * HOUR + 10 * MINUTE), "in 1 day 5 h");
  assert.equal(inTime(-MINUTE), "in less than a minute");
});

const FABLE = "claude-fable-5-2";

/** Headers of an answer refused for a model's own weekly window, with the general windows below their limits. */
function modelRefused(at = NOW): Record<string, string> {
  return rateHeaders(0.15, 0.54, {
    "anthropic-ratelimit-unified-status": "rejected",
    "anthropic-ratelimit-unified-representative-claim": "seven_day_overage_included",
    "anthropic-ratelimit-unified-overage-status": "rejected",
    "anthropic-ratelimit-unified-overage-disabled-reason": "org_level_disabled",
    "anthropic-ratelimit-unified-7d_oi-status": "rejected",
    "anthropic-ratelimit-unified-7d_oi-utilization": "1.0",
    "anthropic-ratelimit-unified-7d_oi-reset": sec(at + 4 * DAY),
  });
}

test("C10: every unified window of an answer is read, with whether it refused; only windows have numbers", () => {
  const reading = classify({ status: 429, headers: modelRefused() }, NOW);
  assert.equal(reading.kind, "ok");
  if (reading.kind !== "ok") return;
  assert.deepEqual(reading.fiveHour, { used: 0.15, resetsAt: NOW + 2 * HOUR });
  assert.deepEqual(reading.others, [{ key: "7d_oi", used: 1, resetsAt: NOW + 4 * DAY, rejected: true }]);
  assert.equal(reading.rejected, true);
  // The refusal ends with the window that refused, not with the 5-hour reset.
  assert.equal(limitedUntil(reading, NOW), NOW + 4 * DAY);
  // A window that is full but did not refuse this request belongs to another model: it limits nothing here.
  const other = classify(
    {
      status: 200,
      headers: rateHeaders(0.15, 0.54, {
        "anthropic-ratelimit-unified-7d_oi-utilization": "1.0",
        "anthropic-ratelimit-unified-7d_oi-reset": sec(NOW + 4 * DAY),
      }),
    },
    NOW,
  );
  assert.equal(limitedUntil(other, NOW), null);
  assert.deepEqual(other.kind === "ok" && other.others, [{ key: "7d_oi", used: 1, resetsAt: NOW + 4 * DAY }]);
});

test("C10: an account full for one model is full for that model only", () => {
  const histories = { a: [ok(NOW, 0.15, 0.54)], b: [ok(NOW, 0.3, 0.3)] };
  const fableRefused = classify({ status: 429, headers: modelRefused() }, NOW);
  const models: ModelChecks = { a: { [FABLE]: [fableRefused] } };
  assert.equal(stateFor(histories, "a", NOW).kind, "ok", "without a model: the general check");
  assert.equal(stateFor(histories, "a", NOW, { model: FABLE, checks: models }).kind, "limited");
  assert.equal(stateFor(histories, "a", NOW, { model: "claude-opus-5-5", checks: models }).kind, "ok");
  const accounts = [account("a"), account("b")];
  const fable = { model: FABLE, checks: models };
  // a has more room by the general check, but not for the agent's model.
  const histories2 = { a: [ok(NOW, 0.1, 0.1)], b: [ok(NOW, 0.5, 0.6)] };
  const general = recommend(accounts, histories2, NOW);
  assert.equal(general.kind === "pick" && general.name, "a");
  const pick = recommend(accounts, histories2, NOW, [], fable);
  assert.equal(pick.kind === "pick" && pick.name, "b");
  // Opening on a with that model: moved to b; with another model: stays.
  const base = { standing: standing("a"), autoSwitch: true, accounts, histories: histories2, now: NOW };
  assert.equal(accountAtOpen({ ...base, model: FABLE, modelChecks: models }).account, "b");
  assert.equal(accountAtOpen({ ...base, model: "claude-opus-5-5", modelChecks: models }).account, "a");
  // A turn failed on a: for that model it is full, and the agent moves to b.
  const decision = decideSwitch({
    from: "a",
    autoSwitch: true,
    accounts,
    histories: histories2,
    standing: standing("a"),
    now: NOW,
    model: FABLE,
    modelChecks: models,
  });
  assert.equal(decision.kind, "switch");
  assert.equal(decision.kind === "switch" && decision.move.account, "b");
});

test("C10: the model an agent is checked with: its model as Paseo reports it, only a Claude model id", () => {
  assert.equal(modelOfAgent({ model: FABLE }), FABLE);
  assert.equal(
    modelOfAgent({ model: "claude-opus-5-5", runtimeInfo: { model: `${FABLE}[1m]` } }),
    FABLE,
    "the model it runs with wins",
  );
  assert.equal(modelOfAgent({ model: "opus" }), null, "an alias names no model to check with");
  assert.equal(modelOfAgent({ model: null }), null);
  assert.equal(modelOfAgent({ model: PROBE_MODEL }), null, "the general check is made with that model already");
  assert.equal(modelOfAgent({ model: 'claude-x"; rm' }), null);
});

// docs/classes/more-than-linear-work.md: the model name comes from Paseo, so its suffix is dropped at a cost linear in
// it.
// Input shapes of the C10 cost test (docs/classes/more-than-linear-work.md): a text, no list, so only its runs apply:
// a run of brackets, the piece the suffix starts with, and one bracket before a long run, so the end is found last.
// Shared keys, duplicates and chains do not apply: the name is one text with no lookup. A regex for the suffix passes
// too, rightly: the name is cut at 128 characters before it is read.
test("C10: a model name from Paseo is read at a cost linear in it: up to 1e6 brackets, or one bracket and 1e6 characters", () => {
  linearOnLongText(
    "modelOfAgent on brackets",
    (n) => `${FABLE}${"[".repeat(n)}`,
    (model) => modelOfAgent({ model }),
    10,
  );
  linearOnLongText(
    "modelOfAgent on a long suffix",
    (n) => `${FABLE}[${"x".repeat(n)}`,
    (model) => modelOfAgent({ model }),
    10,
  );
  assert.equal(
    modelOfAgent({ model: `${FABLE}[${"x".repeat(1_000)}]` }),
    null,
    "a name past its length is no model id",
  );
  assert.equal(modelOfAgent({ model: `${FABLE}[a[b]` }), FABLE, "the suffix starts at the first [ after the last ]");
  assert.equal(modelOfAgent({ model: `${FABLE}[a]b]` }), null);
  assert.equal(modelOfAgent({ model: `${FABLE}]` }), null);
  // The suffix is the one the regex it replaces took off, on names short enough for that regex.
  fc.assert(
    fc.property(fc.array(fc.constantFrom("claude-a", "-1", "[", "]", "1m", "x"), { maxLength: 12 }), (parts) => {
      const model = parts.join("");
      const stripped = model.replace(/\[[^\]]*\]$/, "");
      const expected = model !== "" && MODEL_ID.test(stripped) && stripped !== PROBE_MODEL ? stripped : null;
      assert.equal(modelOfAgent({ model }), expected, model);
    }),
    params,
  );
});

test("C11: a move from before there were orders ends once the account it left has room again by a check, not only at the reset it named", () => {
  const accounts = [account("a"), account("b")];
  const override = { account: "b", from: "a", until: NOW + 2 * HOUR, at: NOW - HOUR };
  const base = { standing: standing("a", { override }), autoSwitch: true, accounts, now: NOW };
  // a is still full: the agent stays on b.
  assert.deepEqual(accountAtOpen({ ...base, histories: { a: [ok(NOW - MINUTE, 1)], b: [ok(NOW, 0.2)] } }), {
    account: "b",
    move: null,
  });
  // a was reset early and a check found room: back to a, and the move is over.
  const freed = {
    a: [ok(NOW - HOUR, 1), { ...ok(NOW - MINUTE, 0.02), fiveHour: { used: 0.02, resetsAt: NOW + 5 * HOUR } }],
    b: [ok(NOW, 0.2)],
  };
  assert.deepEqual(accountAtOpen({ ...base, histories: freed }), {
    account: "a",
    move: null,
    endOverride: true,
  });
  // A move for a model's limit ends when a check with that model finds room.
  const fableOverride = { ...override, model: FABLE };
  const fableFull: ModelChecks = { a: { [FABLE]: [classify({ status: 429, headers: modelRefused() }, NOW - MINUTE)] } };
  const general = { a: [ok(NOW - MINUTE, 0.15, 0.54)], b: [ok(NOW, 0.2)] };
  assert.equal(
    accountAtOpen({
      ...base,
      standing: standing("a", { override: fableOverride }),
      histories: general,
      model: FABLE,
      modelChecks: fableFull,
    }).account,
    "b",
  );
  assert.equal(
    accountAtOpen({
      ...base,
      standing: standing("a", { override: fableOverride }),
      histories: general,
      model: null,
      modelChecks: fableFull,
    }).account,
    "b",
    "the model of the move counts when the agent's is not known now",
  );
  const fableFree: ModelChecks = { a: { [FABLE]: [ok(NOW - MINUTE, 0.15, 0.54)] } };
  assert.equal(
    accountAtOpen({
      ...base,
      standing: standing("a", { override: fableOverride }),
      histories: general,
      model: FABLE,
      modelChecks: fableFree,
    }).account,
    "a",
  );
});

test("C8: a model's limit that ended since its check is no longer known: no room for that model until it is checked with it again", () => {
  const accounts = [account("a"), account("b")];
  // The general check finds room on a; b is full for every model.
  const histories = { a: [ok(NOW - MINUTE, 0.15, 0.54)], b: [ok(NOW - MINUTE, 1)] };
  // An hour ago a refused the agent's model; that window's reset has passed since, a minute ago.
  const refused = classify(
    { status: 429, headers: { ...modelRefused(), "anthropic-ratelimit-unified-7d_oi-reset": sec(NOW - MINUTE) } },
    NOW - HOUR,
  );
  const ended: ModelChecks = { a: { [FABLE]: [refused] } };
  const fable = { model: FABLE, checks: ended };
  const base = { from: "a", standing: standing("a"), autoSwitch: true, accounts, histories, now: NOW };
  assert.notEqual(stateFor(histories, "a", NOW, fable).kind, "ok", "a reset that passed is no check");
  assert.equal(resumeAccount({ ...base, model: FABLE, modelChecks: ended })?.account ?? null, null);
  assert.equal(recommend(accounts, histories, NOW, [], fable).kind, "none");
  assert.equal(
    resumeAccount({ ...base, model: "claude-opus-5-5", modelChecks: ended })?.account ?? null,
    "a",
    "other models are judged by the general check",
  );
  // Checked with the model again, with room: a has room for it.
  const checked: ModelChecks = {
    a: { [FABLE]: [refused, classify({ status: 200, headers: rateHeaders(0.15, 0.54) }, NOW)] },
  };
  assert.equal(resumeAccount({ ...base, model: FABLE, modelChecks: checked })?.account ?? null, "a");
  const pick = recommend(accounts, histories, NOW, [], { model: FABLE, checks: checked });
  assert.equal(pick.kind === "pick" && pick.name, "a");
});

test("C10: a check with an agent's model that failed tells nothing of its limit: a refusal before it still holds for that model", () => {
  const accounts = [account("a"), account("b")];
  // The general check finds room on both accounts.
  const histories = { a: [ok(NOW - MINUTE, 0.15, 0.54)], b: [ok(NOW - MINUTE, 0.2, 0.3)] };
  const refused = classify({ status: 429, headers: modelRefused(NOW - 10 * MINUTE) }, NOW - 10 * MINUTE);
  // The next checks with the model failed: Anthropic overloaded, or no answer in time.
  const overloaded = classify({ status: 529, headers: { "request-id": "req_1" } }, NOW);
  const slow = classify({ failure: "timeout" }, NOW);
  const failed: ModelChecks = { a: { [FABLE]: [refused, overloaded] }, b: { [FABLE]: [refused, slow] } };
  const fable = { model: FABLE, checks: failed };
  assert.equal(stateFor(histories, "a", NOW, fable).kind, "limited");
  const base = { from: "a", standing: standing("a"), autoSwitch: true, accounts, histories, now: NOW };
  assert.equal(
    resumeAccount({ ...base, model: FABLE, modelChecks: failed })?.account ?? null,
    null,
    "a waiting agent does not go on",
  );
  assert.equal(recommend(accounts, histories, NOW, [], fable).kind, "none", "no account is picked for the model");
  const move = { account: "b", from: "a", until: NOW + 4 * DAY, at: NOW - 10 * MINUTE, model: FABLE };
  assert.equal(
    accountAtOpen({ ...base, standing: standing("a", { override: move }), model: FABLE, modelChecks: failed }).account,
    "b",
    "a move made at the model's limit holds",
  );
  assert.equal(
    resumeAccount({ ...base, model: "claude-opus-5-5", modelChecks: failed })?.account ?? null,
    "a",
    "other models are judged by the general check",
  );
});

test("C10: for an agent's model, an account has room only when the newest check with that model that answered found room (or none did), whatever failed after it", () => {
  type Told = "room" | "refused" | "limited" | "failed";
  const failures: CheckAnswer[] = [
    { failure: "timeout" },
    { failure: "unreachable" },
    { status: 529, headers: { "request-id": "req_1" } },
    { status: 502, headers: {} },
  ];
  const check = fc.record({
    minutesAgo: fc.integer({ min: 0, max: (3 * DAY) / MINUTE }),
    told: fc.constantFrom<Told>("room", "refused", "limited", "failed"),
    // How long after the check its limit ends, in minutes.
    lasts: fc.integer({ min: 1, max: (5 * DAY) / MINUTE }),
    failure: fc.integer({ min: 0, max: failures.length - 1 }),
  });
  fc.assert(
    fc.property(fc.array(check, { maxLength: 6 }), (generated) => {
      const checks = [...generated].sort((x, y) => y.minutesAgo - x.minutesAgo);
      const readings = checks.map(({ minutesAgo, told, lasts, failure }) => {
        const at = NOW - minutesAgo * MINUTE;
        if (told === "room") return classify({ status: 200, headers: rateHeaders(0.15, 0.54) }, at);
        if (told === "refused") {
          const headers = { ...modelRefused(at), "anthropic-ratelimit-unified-7d_oi-reset": sec(at + lasts * MINUTE) };
          return classify({ status: 429, headers }, at);
        }
        if (told === "limited")
          return classify({ status: 429, headers: { "request-id": "req_1", "retry-after": String(lasts * 60) } }, at);
        return classify(failures[failure]!, at);
      });
      const histories = { a: [ok(NOW - MINUTE, 0.15, 0.54)] };
      const state = stateFor(histories, "a", NOW, { model: FABLE, checks: { a: { [FABLE]: readings } } });
      const newest = checks.filter((c) => c.told !== "failed").at(-1);
      if (!newest || newest.told === "room") assert.equal(state.kind, "ok");
      else if (NOW - newest.minutesAgo * MINUTE + newest.lasts * MINUTE > NOW) assert.equal(state.kind, "limited");
      else assert.equal(state.kind, "unknown", "a limit that ended since: unchecked for the model");
    }),
    params,
  );
});

test("C10: a limit found with an agent's model holds until its reset, also while the general check is stale or failed", () => {
  const accounts = [account("a"), account("b")];
  const refused = classify({ status: 429, headers: modelRefused(NOW - MINUTE) }, NOW - MINUTE);
  const models: ModelChecks = { a: { [FABLE]: [refused] } };
  const fable = { model: FABLE, checks: models };
  const b = [ok(NOW - MINUTE, 0.2, 0.3)];
  // The general check of a is older than half an hour, or its newest one failed.
  const stale = { a: [ok(NOW - 40 * MINUTE, 0.15, 0.54)], b };
  const failed = {
    a: [ok(NOW - 40 * MINUTE, 0.15, 0.54), classify({ status: 529, headers: { "request-id": "req_1" } }, NOW - MINUTE)],
    b,
  };
  for (const histories of [stale, failed]) {
    const state = stateFor(histories, "a", NOW, fable);
    assert.equal(state.kind, "limited");
    assert.equal(state.kind === "limited" && state.until, NOW - MINUTE + 4 * DAY);
    const base = { standing: standing("a"), autoSwitch: true, accounts, histories, now: NOW };
    assert.equal(
      accountAtOpen({ ...base, model: FABLE, modelChecks: models }).account,
      "b",
      "an agent with the model opens elsewhere",
    );
    assert.equal(
      accountAtOpen({ ...base, model: "claude-opus-5-5", modelChecks: models }).account,
      "a",
      "other models: the general check",
    );
    assert.notEqual(stateFor(histories, "a", NOW).kind, "limited", "without a model: the general check alone");
  }
});

test("C8: keeping only the newest checks never changes what they tell, in general and for a model, however many failed after a limit", () => {
  const failures: CheckAnswer[] = [{ failure: "timeout" }, { status: 529, headers: { "request-id": "req_1" } }];
  const check = fc.record({
    minutesAgo: fc.integer({ min: 0, max: (3 * DAY) / MINUTE }),
    told: fc.constantFrom("room", "refused", "failed", "failed", "failed"),
    lasts: fc.integer({ min: 1, max: (5 * DAY) / MINUTE }),
    failure: fc.integer({ min: 0, max: failures.length - 1 }),
  });
  fc.assert(
    fc.property(fc.array(check, { maxLength: 40 }), fc.integer({ min: 2, max: 12 }), (generated, length) => {
      const readings = [...generated]
        .sort((x, y) => y.minutesAgo - x.minutesAgo)
        .map(({ minutesAgo, told, lasts, failure }) => {
          const at = NOW - minutesAgo * MINUTE;
          if (told === "room") return classify({ status: 200, headers: rateHeaders(0.15, 0.54) }, at);
          if (told === "refused") {
            return classify(
              {
                status: 429,
                headers: { ...modelRefused(at), "anthropic-ratelimit-unified-7d_oi-reset": sec(at + lasts * MINUTE) },
              },
              at,
            );
          }
          return classify(failures[failure]!, at);
        });
      const kept = keepLimitChecks(readings, length);
      assert.ok(kept.length <= length, "no more than the length");
      assert.deepEqual(
        kept,
        readings.filter((r) => kept.includes(r)),
        "in the order made",
      );
      assert.deepEqual(kept.slice(-1), readings.slice(-1), "the newest check stays");
      const histories = { a: [ok(NOW - MINUTE, 0.15, 0.54)] };
      const judged = (list: readonly Reading[]) =>
        stateFor(histories, "a", NOW, { model: FABLE, checks: { a: { [FABLE]: list } } });
      assert.deepEqual(judged(kept), judged(readings));
      // Kept as the general checks: the same state and limit (the pace reads only the newest ones anyway).
      const general = (list: readonly Reading[]) => {
        const state = accountState(list, NOW);
        return state.kind === "limited"
          ? { kind: state.kind, until: state.until, failed: state.failed }
          : { kind: state.kind };
      };
      assert.deepEqual(general(kept), general(readings), "in general");
    }),
    params,
  );
});

test("C8: a limit a general check found holds through any run of failed checks until its end; only after it does the newest failed check decide", () => {
  type Told = "room" | "full" | "refused" | "limited" | "failed";
  const failures: CheckAnswer[] = [
    { failure: "timeout" },
    { failure: "unreachable" },
    { status: 529, headers: { "request-id": "req_1" } },
    { status: 502, headers: {} },
    { status: 401, headers: { "request-id": "req_1" } },
  ];
  const check = fc.record({
    minutesAgo: fc.integer({ min: 0, max: (3 * DAY) / MINUTE }),
    told: fc.constantFrom<Told>("room", "full", "refused", "limited", "failed", "failed", "failed"),
    // How long after the check its limit ends, in minutes.
    lasts: fc.integer({ min: 1, max: (5 * DAY) / MINUTE }),
    failure: fc.integer({ min: 0, max: failures.length - 1 }),
  });
  fc.assert(
    fc.property(fc.array(check, { maxLength: 30 }), (generated) => {
      const checks = [...generated].sort((x, y) => y.minutesAgo - x.minutesAgo);
      const readings = checks.map(({ minutesAgo, told, lasts, failure }) => {
        const at = NOW - minutesAgo * MINUTE;
        const end = sec(at + lasts * MINUTE);
        if (told === "room") return classify({ status: 200, headers: rateHeaders(0.15, 0.54) }, at);
        if (told === "full")
          return classify(
            { status: 200, headers: rateHeaders(0.15, 1, { "anthropic-ratelimit-unified-7d-reset": end }) },
            at,
          );
        if (told === "refused")
          return classify(
            { status: 429, headers: { ...modelRefused(at), "anthropic-ratelimit-unified-7d_oi-reset": end } },
            at,
          );
        if (told === "limited")
          return classify({ status: 429, headers: { "request-id": "req_1", "retry-after": String(lasts * 60) } }, at);
        return classify(failures[failure]!, at);
      });
      const state = accountState(readings, NOW);
      const told = checks.filter((c) => c.told !== "failed").at(-1);
      const end = told && told.told !== "room" ? NOW - told.minutesAgo * MINUTE + told.lasts * MINUTE : null;
      const latest = readings.at(-1);
      if (end !== null && end > NOW) {
        assert.equal(state.kind, "limited", "the limit holds until its end, whatever failed after it");
        assert.equal(state.kind === "limited" && state.until, end);
        // The newest check failing is still told, beside the limit, while it is as recent as one told without a limit.
        const current = latest?.kind === "error" && latest.error !== "limited" && NOW - latest.at <= 30 * MINUTE;
        const failed = current ? { error: latest.error, status: latest.status, at: latest.at } : undefined;
        assert.deepEqual(state.kind === "limited" && state.failed, failed);
      } else if (!latest || NOW - latest.at > 30 * MINUTE)
        assert.equal(state.kind, "unknown", "a stale check says nothing");
      else if (checks.at(-1)!.told === "failed")
        assert.equal(state.kind, "error", "after the limit's end, the failed check decides");
      else if (end !== null) assert.equal(state.kind, "unknown", "a limit that ended since: unchecked");
      else assert.equal(state.kind, "ok");
    }),
    params,
  );
});

test("C8: a failed check after a limit is told beside it only while it is recent, as without the limit", () => {
  // a: refused at its weekly limit 50 hours ago, then a check whose token was refused 48 hours ago, nothing since.
  const full = classify({ status: 200, headers: rateHeaders(0.4, 1) }, NOW - 50 * HOUR);
  const rejected = classify({ status: 401, headers: { "request-id": "req_1" } }, NOW - 48 * HOUR);
  assert.equal(accountState([rejected], NOW).kind, "unknown", "without the limit, the old failure says nothing");
  const state = accountState([full, rejected], NOW);
  assert.equal(state.kind, "limited");
  assert.equal(failedCheck(state), null, "with the limit, the old failure says nothing either");
  const recent = classify({ status: 401, headers: { "request-id": "req_1" } }, NOW - 30 * MINUTE);
  assert.deepEqual(
    failedCheck(accountState([full, recent], NOW)),
    { error: "token-rejected", status: 401, at: NOW - 30 * MINUTE },
    "a recent one is told",
  );
});

test("C8: a weekly limit found before a failed general check counts for an agent's model whose own limit ends earlier", () => {
  // a: the weekly window full for three days, then a check that got no answer; FABLE refused on a for four hours. b has room.
  const accounts = [account("a"), account("b")];
  const weekly = classify({ status: 200, headers: rateHeaders(0.4, 1) }, NOW - 20 * MINUTE);
  const timeout = classify({ failure: "timeout" }, NOW - MINUTE);
  const histories = { a: [weekly, timeout], b: [ok(NOW - MINUTE, 0.2, 0.3)] };
  const modelChecks: ModelChecks = { a: { [FABLE]: [fableLimit(NOW + 4 * HOUR)] } };
  const fable = { model: FABLE, checks: modelChecks };
  const state = stateFor(histories, "a", NOW, fable);
  assert.equal(
    state.kind === "limited" && state.until,
    NOW + 3 * DAY,
    "free for FABLE at the weekly reset, not at FABLE's own",
  );
  assert.equal(accountState(histories.a, NOW).kind, "limited", "in general too");
  const opened = accountAtOpen({
    standing: standing("a"),
    autoSwitch: true,
    accounts,
    histories,
    now: NOW,
    model: FABLE,
    modelChecks,
  });
  assert.deepEqual(
    opened.move && [opened.move.account, opened.move.until, opened.move.goes.with],
    ["b", NOW + 3 * DAY, "project"],
    "the account itself is full until the weekly reset, so the project moves",
  );
  const decision = decideSwitch({
    from: "a",
    autoSwitch: true,
    accounts,
    histories,
    standing: standing("a"),
    now: NOW,
  });
  assert.ok(decision.kind === "switch");
  assert.deepEqual(
    [decision.move.account, decision.move.until],
    ["b", NOW + 3 * DAY],
    "other models: the weekly limit too",
  );
});

/** A general check made a minute ago: full until `until` (the 5-hour window, or the weekly one beyond five hours), or with room. */
function generalLimit(until: number | null): Reading {
  if (until === null) return ok(NOW - MINUTE, 0.3, 0.5);
  const fiveHour = until - NOW <= 5 * HOUR;
  return {
    at: NOW - MINUTE,
    kind: "ok",
    fiveHour: { used: fiveHour ? 1 : 0.3, resetsAt: fiveHour ? until : NOW + 2 * HOUR },
    week: { used: fiveHour ? 0.5 : 1, resetsAt: fiveHour ? NOW + 3 * DAY : until },
    rejected: true,
  };
}

/** A check with FABLE made a minute ago: refused for its own window until `until`, or with room. */
function fableLimit(until: number | null): Reading {
  if (until === null) return classify({ status: 200, headers: rateHeaders(0.15, 0.54) }, NOW - MINUTE);
  return classify(
    { status: 429, headers: { ...modelRefused(NOW - MINUTE), "anthropic-ratelimit-unified-7d_oi-reset": sec(until) } },
    NOW - MINUTE,
  );
}

test("C10: an account at both a general limit and its model's own is free for that model at the later of the two", () => {
  // a: the 5-hour window full for two hours, and FABLE refused for four days; b: FABLE refused for one day.
  const accounts = [account("a"), account("b")];
  const histories = { a: [generalLimit(NOW + 2 * HOUR)], b: [generalLimit(null)] };
  const modelChecks: ModelChecks = {
    a: { [FABLE]: [fableLimit(NOW + 4 * DAY)] },
    b: { [FABLE]: [fableLimit(NOW + DAY)] },
  };
  const fable = { model: FABLE, checks: modelChecks };
  const state = stateFor(histories, "a", NOW, fable);
  assert.equal(state.kind === "limited" && state.until, NOW + 4 * DAY);
  const decision = decideSwitch({
    from: "a",
    autoSwitch: true,
    accounts,
    histories,
    standing: standing("a"),
    now: NOW,
    model: FABLE,
    modelChecks,
  });
  assert.deepEqual(decision, {
    kind: "all-full",
    limitedUntil: NOW + 4 * DAY,
    firstFree: { name: "b", at: NOW + DAY },
  });
  // With room on b for FABLE it goes there, and as a itself is full its project goes with it.
  const room: ModelChecks = { ...modelChecks, b: { [FABLE]: [fableLimit(null)] } };
  const base = { autoSwitch: true, accounts, now: NOW, model: FABLE, modelChecks: room };
  const { move } = accountAtOpen({ ...base, standing: standing("a"), histories });
  assert.deepEqual([move?.account, move?.until, move?.goes.with], ["b", NOW + 4 * DAY, "project"]);
  // Once the 5-hour window is free, only FABLE is full on a: the agent goes alone, its move notes the model and holds
  // for the checks after it too.
  const freed = { ...histories, a: [generalLimit(null)] };
  const alone = accountAtOpen({ ...base, standing: standing("a"), histories: freed }).move;
  const override = {
    account: "b",
    from: "a",
    until: NOW + 4 * DAY,
    at: NOW,
    model: FABLE,
    order: ["a"],
    own: false,
    fixed: false,
  };
  assert.deepEqual(alone?.goes, { with: "agent", override });
  assert.deepEqual(
    accountAtOpen({
      ...base,
      standing: standing("a", { override }),
      histories: freed,
      modelChecks: { ...room, a: { [FABLE]: [fableLimit(null)] } },
    }),
    { account: "b", move: null },
    "also when a has room for FABLE again",
  );
});

test("C10: for an agent's model, an account at a general limit and the model's own counts as full until the later one, when moving and waiting, and only the agent moves while the account serves other models", () => {
  const minutes = fc.option(fc.integer({ min: 2, max: (7 * DAY) / MINUTE }), { nil: null });
  const limits = fc.record({ general: minutes, model: minutes });
  fc.assert(
    fc.property(limits, limits, (a, b) => {
      const at = (m: number | null) => (m === null ? null : NOW + m * MINUTE);
      const histories = { a: [generalLimit(at(a.general))], b: [generalLimit(at(b.general))] };
      const modelChecks: ModelChecks = {
        a: { [FABLE]: [fableLimit(at(a.model))] },
        b: { [FABLE]: [fableLimit(at(b.model))] },
      };
      const ends = (l: typeof a) => {
        const both = [at(l.general), at(l.model)].filter((t): t is number => t !== null);
        return both.length > 0 ? Math.max(...both) : null;
      };
      const [endA, endB] = [ends(a), ends(b)];
      const fable = { model: FABLE, checks: modelChecks };
      for (const [name, end] of [
        ["a", endA],
        ["b", endB],
      ] as const) {
        const state = stateFor(histories, name, NOW, fable);
        assert.equal(
          state.kind === "limited" ? state.until : null,
          end,
          `${name} is free for FABLE at the later limit`,
        );
      }
      const accounts = [account("a"), account("b")];
      const decision = decideSwitch({
        from: "a",
        autoSwitch: true,
        accounts,
        histories,
        standing: standing("a"),
        now: NOW,
        model: FABLE,
        modelChecks,
      });
      if (endA === null) return assert.equal(decision.kind, "not-limited");
      if (endB !== null) {
        const firstFree = endB < endA ? { name: "b", at: endB } : { name: "a", at: endA };
        return assert.deepEqual(decision, { kind: "all-full", limitedUntil: endA, firstFree });
      }
      assert.ok(decision.kind === "switch");
      assert.deepEqual([decision.move.account, decision.move.until], ["b", endA]);
      const { move } = accountAtOpen({
        standing: standing("a"),
        autoSwitch: true,
        accounts,
        histories,
        now: NOW,
        model: FABLE,
        modelChecks,
      });
      assert.deepEqual(move, decision.move, "an open decides the same");
      // Only the agent moves while a serves other models.
      assert.equal(move!.goes.with, a.general === null ? "agent" : "project");
      if (move!.goes.with === "agent") assert.equal(move!.goes.override.model, FABLE, "the model it was moved for");
    }),
    params,
  );
});

test("C12: a decision about an agent made outside decidedNow, by spreading an older one or as an object literal, is no Decided to the typecheck", () => {
  const file = join(ROOT, "server", "claude-accounts.ts");
  const anchor = '        const outcome = await step("resume: go on", goOn(paseo, decision));';
  const shipped = readFileSync(file, "utf8");
  assert.ok(shipped.includes(anchor), "the line the copies go before is there");
  const made = {
    spread: "{ ...decision, changes: changesOf(agentId), waiting: store.waitingOf(agentId) }",
    literal: "{ agentId, settings: decision.settings, changes: changesOf(agentId), waiting: store.waitingOf(agentId) }",
  };
  for (const [how, value] of Object.entries(made)) {
    const edited = shipped.replace(
      anchor,
      `        const fresh: Decided = ${value};\n${anchor.replace("goOn(paseo, decision)", "goOn(paseo, fresh)")}`,
    );
    const at = edited.split("\n").findIndex((l) => l.includes("const fresh: Decided"));
    const program = programOf([file], new Map([[file, edited]]));
    const errors = ts
      .getPreEmitDiagnostics(program, program.getSourceFile(file))
      .filter((d) => d.start !== undefined && d.file!.getLineAndCharacterOfPosition(d.start).line === at);
    assert.ok(errors.length > 0, `a Decided made by ${how} outside decidedNow is a type error`);
  }
});

test("C12: the store replaces an agent's wait only while the record there is the one expected, and keeps what it wrote", async () => {
  const dir = tempDir("av-claude-store-");
  const store = new ClaudeStore(new DataFolder(dir, { land: (write) => write() }), () => undefined);
  const first = { projectId: null, projectName: null, from: "a", since: 1 };
  const second = { ...first, since: 2 };
  assert.equal(await store.replaceWaiting("agent-1", first, null), false, "nothing to take off where it does not wait");
  assert.equal(await store.replaceWaiting("agent-1", undefined, first), true, "a wait where there was none");
  assert.equal(
    await store.replaceWaiting("agent-1", undefined, second),
    false,
    "not over a wait the caller did not see",
  );
  assert.equal(await store.replaceWaiting("agent-1", { ...first }, null), false, "a record like it is not the record");
  assert.equal(store.waitingOf("agent-1"), first);
  assert.equal(await store.replaceWaiting("agent-1", first, second), true, "the wait expected, replaced");
  assert.equal(
    await store.replaceWaiting("agent-1", first, null),
    false,
    "the old record no longer takes the new one off",
  );
  assert.equal(
    store.waitingOf("constructor"),
    undefined,
    "an agent ID that names a property of every object does not wait",
  );
  const again = new ClaudeStore(new DataFolder(dir, { land: (write) => write() }), () => undefined);
  await again.load();
  assert.deepEqual(again.waiting(), { "agent-1": second }, "the file holds the last record written");
});

test("C7: a waiting agent goes on only while automatic switching is on, and with the move its open would make", () => {
  const accounts = [account("a"), account("b")];
  // a is full; b has room.
  const histories = { a: [ok(NOW - MINUTE, 1, 0.5, true)], b: [ok(NOW - MINUTE, 0.2, 0.3)] };
  const base = { from: "a", accounts, histories, model: null, modelChecks: {}, now: NOW };
  const moved = resumeAccount({ ...base, standing: standing("a"), autoSwitch: true });
  assert.equal(moved?.account, "b", "it goes on with b");
  assert.deepEqual(
    moved,
    { account: "b", move: accountAtOpen({ ...base, standing: standing("a"), autoSwitch: true }).move },
    "as its move off a",
  );
  assert.deepEqual(
    resumeAccount({ ...base, standing: standing("b"), autoSwitch: true }),
    { account: "b", move: null },
    "b is its own account: no move",
  );
  for (const chosen of ["a", "b"]) {
    assert.equal(
      resumeAccount({ ...base, standing: standing(chosen), autoSwitch: false }),
      null,
      `switching off: it waits, also when ${chosen}, its own account, has room`,
    );
  }
});

test("C5: a waiting agent goes on with its own account or the next one, and with one it left only after 30 minutes", () => {
  const accounts = [account("a"), account("b"), account("c")];
  const full = ok(NOW - MINUTE, 1, 0.5, true);
  const room = ok(NOW - MINUTE, 0.2, 0.3);
  const at = (leftA: number, histories: Record<string, Reading[]>) =>
    resumeAccount({
      from: "b",
      standing: standing("a", {
        place: { account: "b", from: "a", at: leftA, order: ["a"], own: false, fixed: false },
        left: { a: leftA },
      }),
      autoSwitch: true,
      accounts,
      histories,
      now: NOW,
    })?.account;
  const recent = NOW - SWITCH_COOLDOWN_MS + 1;
  assert.equal(at(recent, { a: [full], b: [full], c: [room] }), "c", "on to the next one at once");
  assert.equal(at(recent, { a: [full], b: [room], c: [full] }), "b", "its own has room again");
  assert.equal(at(recent, { a: [room], b: [full], c: [full] }), undefined, "the one it was moved off: it waits");
  assert.equal(at(NOW - SWITCH_COOLDOWN_MS, { a: [room], b: [full], c: [full] }), "a", "after the 30 minutes");
  assert.equal(at(NOW + 3 * HOUR, { a: [room], b: [full], c: [full] }), "a", "the clock was set back since");
});

test("a refusal whose reset is past by this host's clock holds for ten minutes, whatever other windows' resets are ahead: the account has no room", () => {
  // The host's clock is ahead: the reset the answer names is still to come where it was made.
  const refused: Reading = {
    at: NOW,
    kind: "ok",
    fiveHour: { used: 1, resetsAt: NOW - 30_000, rejected: true },
    week: { used: 0.4, resetsAt: NOW + 3 * DAY },
    rejected: true,
  };
  const state = accountState([refused], NOW);
  assert.equal(state.kind, "limited");
  assert.equal(limitedUntil(refused, NOW), NOW + 10 * MINUTE);
  assert.equal(limitEnded([refused], NOW + 10 * MINUTE), true, "then it is checked again");
  const accounts = [account("a"), account("b")];
  assert.deepEqual(recommend(accounts, { a: [refused], b: [ok(NOW, 1)] }, NOW), {
    kind: "none",
    firstFree: { name: "a", at: NOW + 10 * MINUTE },
  });
  // The answer does not say which window refused, and one's reset is past: that may be the one.
  const unnamed: Reading = { ...refused, fiveHour: { used: 0.9, resetsAt: NOW - 30_000 } };
  assert.equal(limitedUntil(unnamed, NOW), NOW + 10 * MINUTE);
  // A window that refused and is still to end counts as before.
  const week: Reading = { ...refused, week: { used: 1, resetsAt: NOW + 3 * DAY, rejected: true } };
  assert.equal(limitedUntil(week, NOW), NOW + 3 * DAY);
});

test("an account named constructor has no checks until it is checked, and then its own", async () => {
  const dir = tempDir("claude-constructor-");
  const store = new ClaudeStore(new DataFolder(dir, { land: (write) => write() }), () => undefined);
  const name = "constructor";
  assert.deepEqual(store.history(name), []);
  assert.equal(stateFor(store.histories(), name, NOW).kind, "unknown");
  assert.deepEqual(limitModel({}, name, NOW, { model: PROBE_MODEL, checks: {} }), { model: PROBE_MODEL });
  const reading: Reading = { at: NOW, kind: "error", error: "timeout", status: null, retryAt: null };
  await store.addReading(name, reading);
  assert.deepEqual(store.history(name), [reading]);
});
