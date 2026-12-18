import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
  HOUR,
  keepLimitChecks,
  limitedUntil,
  limitEnded,
  MINUTE,
  MODEL_ID,
  modelOfAgent,
  overrideHolds,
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
} from "../shared/claude-model";
import { underOnLongText } from "./linear-cost";
import {
  chosenAccount,
  claudeSettingsSchema,
  gatewayUrlProblem,
  probeUrl,
  type ClaudeAccount,
} from "../shared/claude-settings";
import { nodesIn, parseSource } from "./source-code";
import { programOf } from "./client-program";
import { ClaudeStore } from "../server/claude-store";
import { DataFolder } from "../server/data-dir";
import { ROOT, sourcesIn } from "./sources";
import { propertyOptions } from "./property";

/*
 * The Claude account model: what a check's answer means (C1), the pace and the limit, the token's
 * end, and the choice of an account (C4, C5). See invariants C1, C4 and C5. The seed is fixed so a run is
 * reproducible; set FC_SEED and FC_RUNS to explore further.
 */

const params = propertyOptions({ seed: 20261211, numRuns: 400 });

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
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

test("C5: a switch only with automatic switching on, only off a full account, at most once per cooldown, never to the same account", () => {
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.constantFrom(0.5, 1),
      fc.option(fc.integer({ min: 0, max: 2 * SWITCH_COOLDOWN_MS }), { nil: null }),
      fc.array(fc.constantFrom(0.2, 1), { minLength: 0, maxLength: 3 }),
      (autoSwitch, fromUsed, sinceSwitch, others) => {
        const accounts = [account("from"), ...others.map((_, i) => account(`o${i}`))];
        const histories = {
          from: [ok(NOW, fromUsed)],
          ...Object.fromEntries(others.map((u, i) => [`o${i}`, [ok(NOW, u)]])),
        };
        const decision = decideSwitch({
          from: "from",
          autoSwitch,
          accounts,
          histories,
          lastSwitchAt: sinceSwitch === null ? null : NOW - sinceSwitch,
          now: NOW,
        });
        if (!autoSwitch) return assert.equal(decision.kind, "off");
        if (fromUsed < 1) return assert.equal(decision.kind, "not-limited");
        if (sinceSwitch !== null && sinceSwitch < SWITCH_COOLDOWN_MS) return assert.equal(decision.kind, "cooldown");
        const free = others.map((u, i) => (u < 1 ? `o${i}` : null)).filter(Boolean);
        if (free.length === 0) return assert.equal(decision.kind, "all-full");
        assert.equal(decision.kind, "switch");
        if (decision.kind === "switch") {
          assert.ok(free.includes(decision.to));
          assert.notEqual(decision.to, "from");
          assert.equal(decision.limitedUntil, NOW + 2 * HOUR);
        }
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
    lastSwitchAt: null,
    now: NOW,
  });
  assert.deepEqual(decision, {
    kind: "all-full",
    limitedUntil: NOW + 2 * HOUR,
    firstFree: { name: "a", at: NOW + 2 * HOUR },
  });
});

test("opening: the agent's switched account while the one it left is full; with switching on, a full chosen account is passed over", () => {
  const accounts = [account("a"), account("b")];
  const histories = { a: [ok(NOW, 1)], b: [ok(NOW, 0.2)] };
  const base = { chosen: "a", override: null, accounts, histories, now: NOW };
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: false }), { account: "a", newOverride: null });
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: true }), {
    account: "b",
    newOverride: { account: "b", from: "a", until: NOW + 2 * HOUR, at: NOW },
  });
  const override = { account: "b", from: "a", until: NOW + HOUR, at: NOW - HOUR };
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: false, override }), { account: "b", newOverride: null });
  assert.deepEqual(
    accountAtOpen({ ...base, autoSwitch: false, override: { ...override, until: NOW - 1 } }),
    { account: "a", newOverride: null },
    "after the reset the usual account again",
  );
  assert.deepEqual(accountAtOpen({ ...base, chosen: null, autoSwitch: true }), { account: null, newOverride: null });
});

test("opening: a switched account that is full itself is passed over too, with switching on", () => {
  const accounts = [account("a"), account("b"), account("c")];
  const histories = { a: [ok(NOW, 1)], b: [ok(NOW, 1, 0.9)], c: [ok(NOW, 0.1)] };
  const override = { account: "b", from: "a", until: NOW + 2 * HOUR, at: NOW - HOUR };
  const base = { chosen: "a", override, accounts, histories, now: NOW };
  assert.deepEqual(accountAtOpen({ ...base, autoSwitch: true }), {
    account: "c",
    newOverride: { account: "c", from: "b", until: NOW + 2 * HOUR, at: NOW },
  });
  assert.deepEqual(
    accountAtOpen({ ...base, autoSwitch: false }),
    { account: "b", newOverride: null },
    "off: no choice made",
  );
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

test("C9: no clock time is made on the daemon: server/ and shared/ never format one", () => {
  const files = sourcesIn(["server", "shared"]);
  assert.ok(
    files.some(([file]) => file.startsWith(join("shared", "switchboard"))),
    "the files of subfolders are read",
  );
  for (const [file, text] of files) {
    assert.doesNotMatch(text, /toLocaleTimeString|getHours|getMinutes|hour12|hourCycle/, file);
  }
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
  const base = { chosen: "a", override: null, autoSwitch: true, accounts, histories: histories2, now: NOW };
  assert.equal(accountAtOpen({ ...base, model: FABLE, modelChecks: models }).account, "b");
  assert.equal(accountAtOpen({ ...base, model: "claude-opus-5-5", modelChecks: models }).account, "a");
  // A turn failed on a: for that model it is full, and the agent moves to b.
  const decision = decideSwitch({
    from: "a",
    autoSwitch: true,
    accounts,
    histories: histories2,
    lastSwitchAt: null,
    now: NOW,
    model: FABLE,
    modelChecks: models,
  });
  assert.equal(decision.kind, "switch");
  assert.equal(decision.kind === "switch" && decision.to, "b");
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
test("C10: a model name from Paseo is read at a cost linear in it: up to 1e6 brackets, or one bracket and 1e6 characters, under 100 ms", () => {
  underOnLongText(
    "modelOfAgent on brackets",
    (n) => `${FABLE}${"[".repeat(n)}`,
    (model) => modelOfAgent({ model }),
  );
  underOnLongText(
    "modelOfAgent on a long suffix",
    (n) => `${FABLE}[${"x".repeat(n)}`,
    (model) => modelOfAgent({ model }),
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

test("C11: a move ends once the account it left has room again by a check, not only at the reset it named", () => {
  const accounts = [account("a"), account("b")];
  const override = { account: "b", from: "a", until: NOW + 2 * HOUR, at: NOW - HOUR };
  const base = { chosen: "a", override, autoSwitch: true, accounts, now: NOW };
  // a is still full: the agent stays on b.
  assert.deepEqual(accountAtOpen({ ...base, histories: { a: [ok(NOW - MINUTE, 1)], b: [ok(NOW, 0.2)] } }), {
    account: "b",
    newOverride: null,
  });
  // a was reset early and a check found room: back to a, and the move is over.
  const freed = {
    a: [ok(NOW - HOUR, 1), { ...ok(NOW - MINUTE, 0.02), fiveHour: { used: 0.02, resetsAt: NOW + 5 * HOUR } }],
    b: [ok(NOW, 0.2)],
  };
  assert.deepEqual(accountAtOpen({ ...base, histories: freed }), {
    account: "a",
    newOverride: null,
    endOverride: true,
  });
  // A move for a model's limit ends when a check with that model finds room.
  const fableOverride = { ...override, model: FABLE };
  const fableFull: ModelChecks = { a: { [FABLE]: [classify({ status: 429, headers: modelRefused() }, NOW - MINUTE)] } };
  const general = { a: [ok(NOW - MINUTE, 0.15, 0.54)], b: [ok(NOW, 0.2)] };
  assert.equal(
    accountAtOpen({ ...base, override: fableOverride, histories: general, model: FABLE, modelChecks: fableFull })
      .account,
    "b",
  );
  assert.equal(
    accountAtOpen({ ...base, override: fableOverride, histories: general, model: null, modelChecks: fableFull })
      .account,
    "b",
    "the model of the move counts when the agent's is not known now",
  );
  const fableFree: ModelChecks = { a: { [FABLE]: [ok(NOW - MINUTE, 0.15, 0.54)] } };
  assert.equal(
    accountAtOpen({ ...base, override: fableOverride, histories: general, model: FABLE, modelChecks: fableFree })
      .account,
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
  const waiting = { projectId: null, projectName: null, from: "a", since: NOW - HOUR };
  const base = { waiting, chosen: "a", override: null, autoSwitch: true, accounts, histories, now: NOW };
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
  const waiting = { projectId: null, projectName: null, from: "a", since: NOW - 10 * MINUTE };
  const base = { waiting, chosen: "a", override: null, autoSwitch: true, accounts, histories, now: NOW };
  assert.equal(
    resumeAccount({ ...base, model: FABLE, modelChecks: failed })?.account ?? null,
    null,
    "a waiting agent does not go on",
  );
  assert.equal(recommend(accounts, histories, NOW, [], fable).kind, "none", "no account is picked for the model");
  const move = { account: "b", from: "a", until: NOW + 4 * DAY, at: NOW - 10 * MINUTE, model: FABLE };
  assert.equal(
    accountAtOpen({ ...base, override: move, model: FABLE, modelChecks: failed }).account,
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
    const base = { chosen: "a", override: null, autoSwitch: true, accounts, histories, now: NOW };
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
    chosen: "a",
    override: null,
    autoSwitch: true,
    accounts,
    histories,
    now: NOW,
    model: FABLE,
    modelChecks,
  });
  assert.deepEqual(
    opened.newOverride,
    { account: "b", from: "a", until: NOW + 3 * DAY, at: NOW },
    "the move holds until the weekly reset",
  );
  const decision = decideSwitch({ from: "a", autoSwitch: true, accounts, histories, lastSwitchAt: null, now: NOW });
  assert.deepEqual(
    decision,
    { kind: "switch", to: "b", limitedUntil: NOW + 3 * DAY },
    "other models: the weekly limit too",
  );
});

test("C10: one place gives the model an agent is judged for: no code but modelFor in server/claude-accounts.ts reads agentModels", () => {
  const files = sourcesIn(["server", "shared"]);
  const accounts = files.find(([file]) => file === join("server", "claude-accounts.ts"));
  assert.ok(accounts, "server/claude-accounts.ts is read");
  const modelFor = /\n( *)function modelFor\([^)]*\)[^{]*\{\n[\s\S]*?\n\1\}\n/.exec(accounts[1]);
  assert.ok(modelFor && /agentModels\.get\(/.test(modelFor[0]), "modelFor reads agentModels");
  for (const [file, text] of files) {
    const rest = file === accounts[0] ? text.replace(modelFor[0], "\n") : text;
    // Code only: comments may name it.
    const code = rest.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    // Writing it (what Paseo said), and making it, are no judgment.
    const reads = code
      .replace(/\bconst agentModels = new Map<[^>]*>\(\)/g, "")
      .replace(/\bagentModels\.(set|delete)\(/g, "");
    assert.doesNotMatch(reads, /\bagentModels\b/, `${file} reads agentModels for a judgment; use modelFor`);
  }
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
    lastSwitchAt: null,
    now: NOW,
    model: FABLE,
    modelChecks,
  });
  assert.deepEqual(decision, {
    kind: "all-full",
    limitedUntil: NOW + 4 * DAY,
    firstFree: { name: "b", at: NOW + DAY },
  });
  // With room on b for FABLE, the move holds until FABLE's reset on a, and notes the model.
  const room: ModelChecks = { ...modelChecks, b: { [FABLE]: [fableLimit(null)] } };
  const opened = accountAtOpen({
    chosen: "a",
    override: null,
    autoSwitch: true,
    accounts,
    histories,
    now: NOW,
    model: FABLE,
    modelChecks: room,
  });
  assert.deepEqual(opened.newOverride, { account: "b", from: "a", until: NOW + 4 * DAY, at: NOW, model: FABLE });
  // After the 5-hour reset the general check finds room on a; the move still holds for FABLE.
  const later = NOW + 2 * HOUR + MINUTE;
  const freed = {
    ...histories,
    a: [
      generalLimit(NOW + 2 * HOUR),
      { ...ok(later - MINUTE, 0.02, 0.5), fiveHour: { used: 0.02, resetsAt: later + 5 * HOUR } },
    ],
  };
  assert.deepEqual(
    accountAtOpen({
      chosen: "a",
      override: opened.newOverride,
      autoSwitch: true,
      accounts,
      histories: freed,
      now: later,
      model: FABLE,
      modelChecks: room,
    }),
    { account: "b", newOverride: null },
  );
});

test("C10: for an agent's model, an account at a general limit and the model's own counts as full until the later one, when moving, waiting and ending a move", () => {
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
        lastSwitchAt: null,
        now: NOW,
        model: FABLE,
        modelChecks,
      });
      if (endA === null) return assert.equal(decision.kind, "not-limited");
      if (endB !== null) {
        const firstFree = endB < endA ? { name: "b", at: endB } : { name: "a", at: endA };
        return assert.deepEqual(decision, { kind: "all-full", limitedUntil: endA, firstFree });
      }
      assert.deepEqual(decision, { kind: "switch", to: "b", limitedUntil: endA });
      const { newOverride } = accountAtOpen({
        chosen: "a",
        override: null,
        autoSwitch: true,
        accounts,
        histories,
        now: NOW,
        model: FABLE,
        modelChecks,
      });
      // The model is noted when its limit is what ends last, so the end of the move is judged with it.
      const byModel = a.model !== null && (a.general === null || a.model > a.general);
      assert.deepEqual(newOverride, {
        account: "b",
        from: "a",
        until: endA,
        at: NOW,
        ...(byModel ? { model: FABLE } : {}),
      });
      assert.ok(
        overrideHolds(newOverride!, { accounts, histories, now: endA - 1, model: null, modelChecks }),
        "the move holds until then",
      );
    }),
    params,
  );
});

/** The functions whose every await is a step of a decision about an agent (`step` in server/claude-accounts.ts). */
const DECIDING = ["onTurnFailed", "resumeWaiting", "accountForOpen", "goOn"];
/** The functions that act on a decision about an agent, each taking it first and checking it still holds. */
const ACTING = ["move", "wait", "goOn"];

/**
 * What breaks the rule that a decision about an agent is acted on only while it holds, in `code` (the text of
 * server/claude-accounts.ts): only `decidedNow` makes a `Decided`. The type holds most of that: `Decided` is a
 * class of the file, not exported, with a private field, so an object literal or a copy spread from an older
 * decision is a type error (the C12 test "... is no Decided to the typecheck" shows it), and `staleBecause` refuses
 * any other copy at run time (the C12 tests "... is refused at run time ..." in test/claude.plugin.test.ts); this
 * check reads that it is such a class, that `new Decided` stands only in `decidedNow` and that no assertion to
 * `Decided` stands anywhere. Only `goOn` opens an agent again or tells it to go on (the reopen RPC opens the
 * agents the owner asks for, decided as the request comes); a move is recorded only by `move` (taking one off,
 * with null, needs no decision; who writes a wait is `waitingWriteProblems`'s); each of `move`, `wait` and `goOn`
 * takes a `Decided` first and asks `staleBecause`; and every await of a decision goes through `step`.
 */
function decisionProblems(code: string): string[] {
  const source = parseSource("claude-accounts.ts", code);
  const nodes = nodesIn(source);
  const named = (name: string) =>
    nodes.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === name);
  const within = (node: ts.Node, test: (n: ts.Node) => boolean) => {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) if (test(p)) return true;
    return false;
  };
  const inFunction = (node: ts.Node, ...names: string[]) =>
    within(node, (p) => ts.isFunctionDeclaration(p) && !!p.name && names.includes(p.name.text));
  const inReopenRpc = (node: ts.Node) =>
    within(
      node,
      (p) =>
        ts.isCallExpression(p) &&
        p.expression.getText() === "host.handle" &&
        p.arguments[0]?.getText() === "claudeReopenRpc",
    );
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const problems: string[] = [];
  for (const name of [...ACTING, "decidedNow", "staleBecause", ...DECIDING])
    if (!named(name)) problems.push(`no function ${name}`);
  const decided = nodes.find((n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === "Decided");
  if (!decided) problems.push("Decided is no class of this file");
  else {
    if (decided.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) problems.push("Decided is exported");
    if (!decided.members.some((m) => m.name !== undefined && ts.isPrivateIdentifier(m.name)))
      problems.push("Decided has no private field");
  }
  for (const node of nodes) {
    if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && node.type.getText() === "Decided") {
      problems.push(`line ${line(node)}: an assertion to Decided`);
    }
    if (ts.isNewExpression(node) && node.expression.getText() === "Decided" && !inFunction(node, "decidedNow")) {
      problems.push(`line ${line(node)}: a Decided made outside decidedNow`);
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) continue;
    const method = node.expression.name.text;
    if ((method === "reload" || method === "send") && !inFunction(node, "goOn") && !inReopenRpc(node)) {
      problems.push(`line ${line(node)}: .${method}( outside goOn`);
    }
    const value = node.arguments[1];
    const clears = value !== undefined && value.kind === ts.SyntaxKind.NullKeyword;
    if (method === "setOverride" && !clears && !inFunction(node, "move")) {
      problems.push(`line ${line(node)}: .${method}( with a value outside move`);
    }
  }
  for (const name of ACTING) {
    const fn = named(name);
    if (!fn) continue;
    if (fn.parameters[0]?.type?.getText() !== "Decided" && fn.parameters[1]?.type?.getText() !== "Decided") {
      problems.push(`${name} takes no Decided`);
    }
    if (!nodesIn(fn).some((n) => ts.isCallExpression(n) && n.expression.getText() === "staleBecause"))
      problems.push(`${name} does not ask staleBecause`);
  }
  for (const name of DECIDING) {
    const fn = named(name);
    if (!fn) continue;
    for (const node of nodesIn(fn)) {
      if (!ts.isAwaitExpression(node)) continue;
      const awaited = node.expression;
      if (!ts.isCallExpression(awaited) || awaited.expression.getText() !== "step")
        problems.push(`line ${line(node)}: an await in ${name} not through step`);
    }
  }
  return problems;
}

test("C12: only decidedNow makes a decision about an agent, only goOn opens it again and tells it to go on, a move or a wait is recorded only with a decision that still holds, and every await of a decision goes through step", () => {
  const file = join(import.meta.dirname, "..", "server", "claude-accounts.ts");
  assert.deepEqual(decisionProblems(readFileSync(file, "utf8")), []);
});

test("C12: the decision rule's source check finds a decision made elsewhere, a reload or move outside its function and an await not through step", () => {
  const fine = `
    class Decided { readonly #byDecidedNow = true; constructor(readonly agentId: string) {} }
    function decidedNow(agentId: string): Decided { return new Decided(agentId); }
    function staleBecause(decided: Decided): string | null { return null; }
    function move(decided: Decided, override: Override) { if (staleBecause(decided)) return; return store.setOverride(decided.agentId, override); }
    function wait(decided: Decided, waiting: Waiting) { if (staleBecause(decided)) return; return store.replaceWaiting(decided.agentId, decided.waiting, waiting); }
    async function goOn(paseo: PaseoCalls, decided: Decided) { if (staleBecause(decided)) return; await step("a", paseo.agents.ref("x").reload()); }
    async function onTurnFailed() { await step("b", work()); store.setOverride("x", null); }
    async function resumeWaiting() {}
    async function accountForOpen() {}
    host.handle(claudeReopenRpc, async () => paseo.agents.ref("x").reload());
  `;
  assert.deepEqual(decisionProblems(fine), []);
  const broken: Record<string, string> = {
    "a Decided made outside decidedNow": fine.replace(
      "async function resumeWaiting() {}",
      "async function resumeWaiting() { const d = new Decided('x'); }",
    ),
    "an assertion to Decided": fine.replace("return new Decided(agentId);", "return { agentId } as Decided;"),
    "Decided is no class of this file": fine
      .replace("class Decided {", "interface Decided {")
      .replace("readonly #byDecidedNow = true; constructor(readonly agentId: string) {}", "readonly agentId: string;"),
    "Decided is exported": fine.replace("class Decided", "export class Decided"),
    "Decided has no private field": fine.replace("readonly #byDecidedNow = true; ", ""),
    ".reload( outside goOn": fine.replace(
      "async function resumeWaiting() {}",
      "async function resumeWaiting() { paseo.agents.ref('x').reload(); }",
    ),
    ".send( outside goOn": fine.replace(
      "async function accountForOpen() {}",
      "async function accountForOpen() { paseo.agents.ref('x').send('Continue.'); }",
    ),
    ".setOverride( with a value outside move": fine.replace(
      'store.setOverride("x", null)',
      'store.setOverride("x", next)',
    ),
    "an await in accountForOpen not through step": fine.replace(
      "async function accountForOpen() {}",
      "async function accountForOpen() { await ready; }",
    ),
    "move takes no Decided": fine.replace("function move(decided: Decided,", "function move(decided: string,"),
    "wait does not ask staleBecause": fine.replace(
      "function wait(decided: Decided, waiting: Waiting) { if (staleBecause(decided)) return;",
      "function wait(decided: Decided, waiting: Waiting) {",
    ),
  };
  for (const [problem, code] of Object.entries(broken)) {
    assert.ok(
      decisionProblems(code).some((p) => p.includes(problem)),
      `finds: ${problem} (${decisionProblems(code).join("; ")})`,
    );
  }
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

/**
 * What breaks the rule that the waiting record is written only by compare and set, in `accounts` (the text of
 * server/claude-accounts.ts) and `store` (server/claude-store.ts): the store keeps its waiting agents only in
 * `load` and `replaceWaiting` and has no other writer; in the accounts part only `wait`, `leave` and `endWait`
 * call `replaceWaiting`, `wait` and `leave` with the wait their decision saw (`<decision>.waiting`) as the
 * record expected, and only a message (the `agent.turn.before` hook) and an archive (`forget`) end whatever
 * wait there is (`endWait`).
 */
function waitingWriteProblems(accounts: string, store: string): string[] {
  const problems: string[] = [];
  const within = (node: ts.Node, test: (n: ts.Node) => boolean) => {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) if (test(p)) return true;
    return false;
  };
  const nameOf = (n: ts.Node) =>
    (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)
      ? n.name.text
      : null;
  const inFunction = (node: ts.Node, ...names: string[]) => within(node, (p) => names.includes(nameOf(p) ?? ""));
  const inHook = (node: ts.Node, hook: string) =>
    within(
      node,
      (p) =>
        ts.isCallExpression(p) &&
        p.expression.getText() === "host.addHook" &&
        p.arguments[0]?.getText() === JSON.stringify(hook),
    );
  const a = parseSource("claude-accounts.ts", accounts);
  const lineIn = (source: ts.SourceFile) => (node: ts.Node) =>
    source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const line = lineIn(a);
  const nodes = nodesIn(a);
  for (const node of nodes) {
    if (!ts.isCallExpression(node)) continue;
    const callee = node.expression;
    const method = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isIdentifier(callee)
        ? callee.text
        : "";
    if (method === "setWaiting")
      problems.push(`line ${line(node)}: .setWaiting( writes the waiting record without a compare`);
    if (method === "replaceWaiting") {
      const fn = ["wait", "leave", "endWait"].find((name) => inFunction(node, name));
      if (!fn) problems.push(`line ${line(node)}: .replaceWaiting( outside wait, leave and endWait`);
      if (fn === "wait" || fn === "leave") {
        const declared = nodes.find(
          (n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === fn,
        );
        const decision = declared?.parameters.find((p) => p.type?.getText() === "Decided")?.name.getText();
        if (!decision || node.arguments[1]?.getText() !== `${decision}.waiting`) {
          problems.push(`line ${line(node)}: ${fn} replaces a wait other than the one its decision saw`);
        }
      }
    }
    if (
      ts.isIdentifier(callee) &&
      callee.text === "endWait" &&
      !inFunction(node, "forget") &&
      !inHook(node, "agent.turn.before")
    ) {
      problems.push(`line ${line(node)}: endWait( outside forget and the agent.turn.before hook`);
    }
  }
  const s = parseSource("claude-store.ts", store);
  for (const node of nodesIn(s)) {
    if (ts.isMethodDeclaration(node) && nameOf(node) === "setWaiting") problems.push("the store has a setWaiting");
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.left.getText() === "this.waitingAgents" &&
      !inFunction(node, "load", "replaceWaiting")
    ) {
      problems.push(
        `claude-store.ts line ${lineIn(s)(node)}: the waiting agents written outside load and replaceWaiting`,
      );
    }
  }
  return problems;
}

test("C12: the waiting record is written only by compare and set: the store's one writer replaces a wait only while it is the one expected, and the accounts part hands it the wait its decision saw", () => {
  const read = (name: string) => readFileSync(join(import.meta.dirname, "..", "server", name), "utf8");
  assert.deepEqual(waitingWriteProblems(read("claude-accounts.ts"), read("claude-store.ts")), []);
});

test("C12: the store replaces an agent's wait only while the record there is the one expected, and keeps what it wrote", async () => {
  const dir = mkdtempSync(join(tmpdir(), "av-claude-store-"));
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

test("C12: the waiting record's source check finds a raw write, a write outside its functions, a compare with another record and a wait ended elsewhere", () => {
  const accounts = `
    function wait(decided: Decided, waiting: Waiting) { if (staleBecause(decided)) return; return store.replaceWaiting(decided.agentId, decided.waiting, waiting); }
    function leave(decided: Decided) { return store.replaceWaiting(decided.agentId, decided.waiting, null); }
    function endWait(agentId: string) { return store.replaceWaiting(agentId, store.waitingOf(agentId), null); }
    function forget(agentId: string) { void endWait(agentId); }
    async function resumeWaiting() {}
    host.addHook("agent.turn.before", async ({ agent }) => { await endWait(agent.id); });
  `;
  const store = `
    class ClaudeStore {
      async load() { this.waitingAgents = {}; }
      replaceWaiting(agentId: string, expected: Waiting | undefined, next: Waiting | null) { this.waitingAgents = {}; }
    }
  `;
  assert.deepEqual(waitingWriteProblems(accounts, store), []);
  const broken: Record<string, [string, string]> = {
    "writes the waiting record without a compare": [
      accounts.replace(
        "async function resumeWaiting() {}",
        "async function resumeWaiting() { await store.setWaiting('x', null); }",
      ),
      store,
    ],
    ".replaceWaiting( outside wait, leave and endWait": [
      accounts.replace(
        "async function resumeWaiting() {}",
        "async function resumeWaiting() { await store.replaceWaiting('x', store.waitingOf('x'), null); }",
      ),
      store,
    ],
    "leave replaces a wait other than the one its decision saw": [
      accounts.replace(
        "store.replaceWaiting(decided.agentId, decided.waiting, null)",
        "store.replaceWaiting(decided.agentId, store.waitingOf(decided.agentId), null)",
      ),
      store,
    ],
    "wait replaces a wait other than the one its decision saw": [
      accounts.replace("decided.waiting, waiting)", "undefined, waiting)"),
      store,
    ],
    "endWait( outside forget and the agent.turn.before hook": [
      accounts.replace("async function resumeWaiting() {}", "async function resumeWaiting() { await endWait('x'); }"),
      store,
    ],
    "the store has a setWaiting": [accounts, store.replace("async load()", "setWaiting() { } async load()")],
    "the waiting agents written outside load and replaceWaiting": [
      accounts,
      store.replace("async load()", "clear() { this.waitingAgents = {}; } async load()"),
    ],
  };
  for (const [problem, [a, s]] of Object.entries(broken)) {
    const found = waitingWriteProblems(a, s);
    assert.ok(
      found.some((p) => p.includes(problem)),
      `finds: ${problem} (${found.join("; ")})`,
    );
  }
});

test("C7: a waiting agent goes on only while automatic switching is on, and with the move its open would make", () => {
  const accounts = [account("a"), account("b")];
  // a is full; b has room.
  const histories = { a: [ok(NOW - MINUTE, 1, 0.5, true)], b: [ok(NOW - MINUTE, 0.2, 0.3)] };
  const waiting = { projectId: null, projectName: null, from: "a", since: NOW - HOUR };
  const base = { waiting, override: null, accounts, histories, model: null, modelChecks: {}, now: NOW };
  const moved = resumeAccount({ ...base, chosen: "a", autoSwitch: true });
  assert.equal(moved?.account, "b", "it goes on with b");
  assert.deepEqual(
    moved?.newOverride && { account: moved.newOverride.account, from: moved.newOverride.from },
    { account: "b", from: "a" },
    "as its move off a",
  );
  assert.deepEqual(
    resumeAccount({ ...base, chosen: "b", autoSwitch: true }),
    { account: "b", newOverride: null },
    "b is its own account: no move",
  );
  for (const chosen of ["a", "b"]) {
    assert.equal(
      resumeAccount({ ...base, chosen, autoSwitch: false }),
      null,
      `switching off: it waits, also when ${chosen}, its own account, has room`,
    );
  }
});
