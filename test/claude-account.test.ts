// A Claude account's standing (client/claude-account.ts), and that every surface shows that one standing.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { accountJudge, type Standing } from "../client/claude-account";
import { claudeProjectView } from "../client/boxes-view";
import { accountRows, claudeTile, recommendationView } from "../client/claude-view";
import { CHECK_ERRORS, HOUR, MINUTE, recommend, type CheckError, type Reading } from "../shared/claude-model";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { claudeSettingsSchema, type ClaudeSettings } from "../shared/claude-settings";
import { checkErrorShort, checkErrorText, NO_GATEWAY, notChecked } from "../shared/claude-texts";
import { propertyOptions } from "./property";

const NOW = Date.UTC(2026, 11, 11, 12, 0);
const GATEWAY = "http://gateway.example.com/account/{account}";
const FABLE = "claude-fable-5-2";

function settings(patch: Partial<ClaudeSettings> = {}): ClaudeSettings {
  return claudeSettingsSchema.parse({
    gatewayUrl: GATEWAY,
    accounts: [{ name: "work" }, { name: "private" }],
    activeAccount: "work",
    ...patch,
  });
}

function status(histories: ClaudeStatus["histories"], models: ClaudeStatus["models"] = {}): ClaudeStatus {
  return { histories, models, agents: [], switches: [], waiting: [], places: [], checking: false, now: NOW };
}

const ok = (fiveHour: number, week: number, at = NOW - MINUTE): Reading => ({
  at,
  kind: "ok",
  fiveHour: { used: fiveHour, resetsAt: NOW + 2 * HOUR },
  week: { used: week, resetsAt: NOW + 3 * 24 * HOUR },
  rejected: false,
});

const failed = (error: CheckError, at = NOW - MINUTE): Reading => ({
  at,
  kind: "error",
  error,
  status: null,
  retryAt: null,
});

const standingOf = (histories: ClaudeStatus["histories"] | null, s = settings()) =>
  accountJudge(s, histories === null ? null : status(histories), NOW)("work");

test("the account module judges an account by its checks: room, running low, at its limit, a problem, not checked", () => {
  const cases: [string, ClaudeStatus["histories"] | null, Standing, string | null, string | null][] = [
    ["below 70 percent", { work: [ok(0.42, 0.61)] }, "room", null, null],
    ["above 70 percent", { work: [ok(0.75, 0.2)] }, "low", "Needs a look", "warning"],
    [
      "running out before the reset",
      { work: [ok(0.1, 0.1, NOW - 40 * MINUTE), ok(0.6, 0.1)] },
      "low",
      "Needs a look",
      "warning",
    ],
    ["at its limit", { work: [ok(1, 0.5)] }, "limited", "At limit", "warning"],
    ["a failed check", { work: [failed("token-rejected")] }, "problem", "Not working", "danger"],
    [
      "a failed check after the limit",
      { work: [ok(1, 0.5, NOW - 5 * MINUTE), failed("timeout")] },
      "problem",
      "Not working",
      "danger",
    ],
    ["a stale check", { work: [ok(0.1, 0.1, NOW - 2 * HOUR)] }, "unchecked", "Not checked", "muted"],
    ["no check", {}, "unchecked", "Not checked", "muted"],
    ["no status yet", null, "unchecked", "Not checked", "muted"],
  ];
  for (const [what, histories, standing, word, tone] of cases) {
    const judged = standingOf(histories);
    assert.equal(judged.standing, standing, what);
    assert.deepEqual(judged.pill, word === null ? null : { word, tone }, what);
  }
});

test("the account module gives the reason beside the pill: what went wrong, when a limit ends, or that nothing is checked", () => {
  assert.equal(standingOf({ work: [ok(0.42, 0.61)] }).reason, null, "room needs no reason");
  assert.deepEqual(standingOf({}).reason, { text: notChecked(true), tone: "warning" });
  assert.deepEqual(standingOf({ work: [ok(0.1, 0.1)] }, settings({ gatewayUrl: "" })).reason, {
    text: NO_GATEWAY,
    tone: "warning",
  });
  // In the pill's colour: a limit asks for a look, and a failed check after it is what does not work.
  const limited = standingOf({ work: [ok(1, 0.5)] }).reason!;
  assert.equal(limited.tone, "warning");
  assert.match(limited.text, /^Limit reached, free again at /);
  assert.equal(standingOf({ work: [ok(1, 0.5, NOW - 5 * MINUTE), failed("timeout")] }).reason!.tone, "danger");
  const problem = standingOf({ work: [failed("token-rejected")] }).reason!;
  assert.equal(problem.tone, "danger");
  assert.equal(problem.text, checkErrorText("token-rejected", null, true));
});

test("the account module: without a usable gateway address nothing counts as checked, whatever the checks say", () => {
  for (const gatewayUrl of ["", "http://gateway.example.com/no-placeholder"]) {
    const judged = standingOf({ work: [ok(0.1, 0.1)] }, settings({ gatewayUrl }));
    assert.equal(judged.standing, "unchecked", gatewayUrl);
    assert.equal(judged.state.kind, "ok", "the checks' state stays as the shared model says");
  }
});

test("the account module judges without a model, as the recommendation does: a model at its own limit leaves the account's standing", () => {
  const models: ClaudeStatus["models"] = { work: { [FABLE]: [ok(1, 0.5)] } };
  const judged = accountJudge(settings(), status({ work: [ok(0.2, 0.2)] }, models), NOW)("work");
  assert.equal(judged.standing, "room");
});

// A share in whole percent, evenly: `fc.double` draws mostly small numbers, so "Needs a look" (from 70 percent) hardly
// came up, nor one account with room beside one that needs a look.
const share = fc.integer({ min: 0, max: 99 }).map((percent) => percent / 100);

const check = fc.record({
  minutesAgo: fc.integer({ min: 0, max: 120 }),
  told: fc.constantFrom("room", "room", "full", "error"),
  fiveHour: share,
  week: share,
  error: fc.constantFrom(...CHECK_ERRORS),
});
type Check = typeof check extends fc.Arbitrary<infer T> ? T : never;

function readings(checks: readonly Check[]): Reading[] {
  return [...checks]
    .sort((a, b) => b.minutesAgo - a.minutesAgo)
    .map(({ minutesAgo, told, fiveHour, week, error }) => {
      const at = NOW - minutesAgo * MINUTE;
      if (told === "error") return failed(error, at);
      return ok(told === "full" ? 1 : fiveHour, week, at);
    });
}

const NAMES = ["work", "private", "spare"] as const;

test("one standing per Claude account on every tab: the accounts tab's row, the overview's tile, Boxes; and no account is recommended whose pill says At limit or Not working, nor one that needs a look while another has room, nor one worse than the active one, over random checks and checks with a model", () => {
  const account = fc.record({
    checks: fc.array(check, { maxLength: 5 }),
    modelChecks: fc.array(check, { maxLength: 3 }),
    autoSelect: fc.boolean(),
  });
  fc.assert(
    fc.property(
      fc.tuple(account, account, account),
      fc.constantFrom(...NAMES, ""),
      fc.constantFrom(GATEWAY, ""),
      (generated, active, gatewayUrl) => {
        const s = settings({
          gatewayUrl,
          accounts: NAMES.map((name, i) => ({
            name,
            autoSelect: generated[i]!.autoSelect,
          })) as ClaudeSettings["accounts"],
          activeAccount: active,
          projectAccounts: { "/p/work": "work", "/p/private": "private", "/p/spare": "spare" },
        });
        const histories = Object.fromEntries(NAMES.map((name, i) => [name, readings(generated[i]!.checks)]));
        const models = Object.fromEntries(
          NAMES.map((name, i) => [name, { [FABLE]: readings(generated[i]!.modelChecks) }]),
        );
        const st = status(histories, models);
        const judge = accountJudge(s, st, NOW);
        for (const row of accountRows(s, st, NOW)) {
          const judged = judge(row.name);
          // Room needs no word of its own, and not being checked asks for nothing: the active one says that it is active.
          const calm = judged.standing === "room" || judged.standing === "unchecked";
          const own = judged.standing === "room" ? null : judged.pill;
          const said = row.name === active && calm ? { tone: "success", word: "Active" } : own;
          assert.deepEqual(row.shown, said, `the row of ${row.name}`);
          assert.equal(row.standing, judged.standing, `the row of ${row.name}`);
          // Without a gateway its section says so once for all of them.
          const why = gatewayUrl === "" || judged.reason === null ? [] : [judged.reason];
          assert.deepEqual(row.notes.slice(row.models.length), why, `the row of ${row.name}`);
          const box = claudeProjectView(s, st, `/p/${row.name}`, NOW);
          assert.equal(box?.kind, "account");
          if (box?.kind === "account") {
            assert.deepEqual(box.pill, judged.pill, `Boxes, the project of ${row.name}`);
            assert.deepEqual(box.notice, judged.reason, `Boxes, the project of ${row.name}`);
          }
        }
        const tile = claudeTile({ state: "read", value: s }, st, NOW);
        const standings = NAMES.map((name) => judge(name).standing);
        const room = standings.filter((x) => x === "room" || x === "low").length;
        const failing = NAMES.find((name) => judge(name).standing === "problem");
        // Two sentences at most (L27): what fails first and who gets new agents, else that one and how many have room.
        if (failing !== undefined) {
          const what = `${failing}: ${checkErrorShort(judge(failing).checkError!)}. New agents get `;
          assert.ok(tile.line.startsWith(what), `the overview's problem: ${tile.line}`);
        } else if (standings.every((x) => x === "unchecked"))
          assert.match(tile.line, /\. No account is checked\.$/, "the overview's count");
        else
          assert.match(
            tile.line,
            new RegExp(`\\. ${room} of ${NAMES.length} accounts have room\\.$`),
            "the overview's count",
          );
        if (standings.includes("problem")) assert.equal(tile.pill, "Not working", "the overview's pill");
        else if (active === "") assert.equal(tile.pill, "Needs a look", "the overview's pill");
        else if (judge(active).standing === "limited") assert.equal(tile.pill, "At limit", "the overview's pill");
        else if (judge(active).standing === "low") assert.equal(tile.pill, "Needs a look", "the overview's pill");
        else if (standings.every((x) => x === "unchecked")) assert.equal(tile.pill, "Not checked");
        else assert.equal(tile.pill, null);
        const shown = recommendationView(s, st, NOW);
        const pick = recommend(s.accounts, histories, NOW);
        for (const name of [shown.kind === "use" ? shown.name : null, pick.kind === "pick" ? pick.name : null]) {
          if (name === null) continue;
          const pill = judge(name).pill?.word ?? null;
          assert.ok(
            pill !== "At limit" && pill !== "Not working",
            `${name} is recommended while its pill says ${pill}`,
          );
          const roomy = s.accounts.find((a) => a.autoSelect && judge(a.name).standing === "room");
          if (roomy) {
            assert.equal(
              judge(name).standing,
              "room",
              `${name} is recommended (${pill}) over ${roomy.name}, which has room`,
            );
          }
        }
        if (shown.kind === "use" && active !== "") {
          const { standing } = judge(active);
          assert.ok(standing !== "room" && standing !== "unchecked", `${shown.name} is recommended over ${standing}`);
          // Between the two alone, also where the active one is never chosen automatically.
          const two = s.accounts.filter((a) => a.name === active || a.name === shown.name);
          const best = recommend(
            two.map((a) => ({ ...a, autoSelect: true })),
            histories,
            NOW,
          );
          assert.equal(best.kind === "pick" ? best.name : null, shown.name, `${shown.name} is better than ${active}`);
        }
      },
    ),
    propertyOptions({ seed: 808, numRuns: 300 }),
  );
});

test("an account named constructor that the status does not know yet counts as not checked", () => {
  const judged = accountJudge(
    settings({ accounts: [{ name: "constructor" }] as never }),
    status({}),
    NOW,
  )("constructor");
  assert.equal(judged.state.kind, "unknown");
  assert.equal(judged.checkedAt, null);
});
