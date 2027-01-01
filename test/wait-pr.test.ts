// The wait for a pull request's checks and its merge (scripts/wait-pr.mjs): what each state GitHub can show means, and
// that every wait ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODES, NoPullRequest, wait, type MainRun, type PullRequest } from "../scripts/wait-pr.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const RUN = { url: "https://github.com/example/repo/actions/runs/1" };

type Check = { name: string; conclusion: string | null };

/** An open pull request whose newest commit `oid` has a workflow run in `status` with `checks`. */
function open(status: string | null, checks: Check[], more: Partial<PullRequest> = {}, oid = HEAD): PullRequest {
  return {
    state: "OPEN",
    isInMergeQueue: false,
    mergeStateStatus: "BLOCKED",
    headRefOid: oid,
    autoMergeRequest: null,
    commits: {
      nodes: [
        {
          commit: {
            oid,
            // The suite without a run is another app's: it stays queued for good.
            checkSuites: {
              nodes: [{ status: "QUEUED", workflowRun: null }, ...(status ? [{ status, workflowRun: RUN }] : [])],
            },
            statusCheckRollup: checks.length > 0 ? { contexts: { nodes: checks } } : null,
          },
        },
      ],
    },
    ...more,
  };
}

const GREEN = { name: "quick-checks", conclusion: "SUCCESS" };
const SKIPPED = { name: "stress", conclusion: "SKIPPED" };
const RUNNING = { name: "build", conclusion: null };
const RED = { name: "test-costs", conclusion: "FAILURE" };

/** Waits while GitHub answers with `answers` one after the other, the last one for good; `asked` counts them. */
async function waitOn(...[what, answers]: ["ci" | "merge", (PullRequest | Error)[]] | ["main", (MainRun[] | Error)[]]) {
  let asked = 0;
  let clock = 0;
  const next = <T>(all: (T | Error)[]): T => {
    const answer = all[Math.min(asked++, all.length - 1)]!;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const end = await wait({
    ...(what === "main" ? { what, ask: () => next(answers) } : { what, head: HEAD, ask: () => next(answers) }),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
  });
  return { ...end, asked };
}

test("the checks are green only once the whole run of the pushed commit ended: not on the last commit's, on none, or while a job others wait for is not listed yet", async () => {
  const end = await waitOn("ci", [
    open("COMPLETED", [GREEN], {}, OLD),
    open(null, []),
    open("QUEUED", [GREEN, RUNNING]),
    open("IN_PROGRESS", [GREEN, SKIPPED]),
    open("COMPLETED", [GREEN, SKIPPED]),
  ]);
  assert.equal(end.code, CODES.good);
  assert.equal(end.asked, 5);
});

test("a red check ends the wait with its name once all others ended, a run without any check too", async () => {
  const red = await waitOn("ci", [open("IN_PROGRESS", [RED, RUNNING]), open("COMPLETED", [RED, GREEN])]);
  assert.equal(red.code, CODES.bad);
  assert.equal(red.asked, 2);
  assert.match(red.text, /^red: test-costs: https/);
  assert.equal((await waitOn("ci", [open("COMPLETED", [])])).code, CODES.bad);
});

test("a merge is told as merged, also when the pull request left the queue a moment before", async () => {
  const queued = open("COMPLETED", [GREEN], { isInMergeQueue: true });
  const left = open("COMPLETED", [GREEN]);
  const merged = open("COMPLETED", [GREEN], { state: "MERGED" });
  assert.equal((await waitOn("merge", [left, queued, left, merged])).code, CODES.good);
});

test("a pull request the queue dropped, one closed, and one whose checks are red before the queue end the wait", async () => {
  const queued = open("COMPLETED", [GREEN], { isInMergeQueue: true });
  const dropped = await waitOn("merge", [queued, open("COMPLETED", [GREEN])]);
  assert.deepEqual([dropped.code, dropped.dropped, dropped.asked], [CODES.bad, true, 3]);
  const conflict = await waitOn("merge", [open("COMPLETED", [GREEN], { mergeStateStatus: "DIRTY" })]);
  assert.match(conflict.text, /conflict with main/);
  assert.equal((await waitOn("merge", [open("COMPLETED", [GREEN], { state: "CLOSED" })])).code, CODES.bad);
  const auto = { autoMergeRequest: { enabledAt: "2026-01-01T00:00:00Z" } };
  const red = await waitOn("merge", [open("IN_PROGRESS", [GREEN], auto), open("COMPLETED", [RED], auto)]);
  assert.match(red.text, /^red: test-costs/);
});

test("the checks of another commit than the one checked out are never the answer: a merged pull request, one that never gets the commit, one pushed to meanwhile", async () => {
  const merged = await waitOn("ci", [open("COMPLETED", [GREEN], { state: "MERGED" }, OLD)]);
  assert.deepEqual([merged.code, merged.asked], [CODES.usage, 1]);
  assert.match(merged.text, /at bbbbbbb, .* aaaaaaa/);
  const never = await waitOn("ci", [open("COMPLETED", [GREEN], {}, OLD)]);
  assert.deepEqual([never.code, never.asked], [CODES.usage, 4]);
  const pushed = await waitOn("ci", [open("IN_PROGRESS", [RUNNING]), open("COMPLETED", [GREEN], {}, OLD)]);
  assert.deepEqual([pushed.code, pushed.asked], [CODES.usage, 2]);
  assert.equal((await waitOn("ci", [open("COMPLETED", [GREEN], { state: "MERGED" })])).code, CODES.good);
});

test("a conflict with main ends both waits, as no run starts and no merge follows, but not at the first look", async () => {
  const auto = { autoMergeRequest: { enabledAt: "2026-01-01T00:00:00Z" } };
  const dirty = { mergeStateStatus: "DIRTY" };
  for (const end of [
    await waitOn("ci", [open(null, [], dirty)]),
    await waitOn("merge", [open("COMPLETED", [GREEN], { ...auto, ...dirty })]),
  ]) {
    assert.deepEqual([end.code, end.asked], [CODES.bad, 2]);
    assert.match(end.text, /conflict with main/);
  }
  const passing = await waitOn("ci", [open(null, [], dirty), open("COMPLETED", [GREEN])]);
  assert.equal(passing.code, CODES.good);
});

test("a pull request closed at the commit checked out is told as closed, whatever its checks say, and one merged without a run ends the wait", async () => {
  for (const pr of [open("COMPLETED", [GREEN], { state: "CLOSED" }), open(null, [], { state: "CLOSED" })]) {
    const end = await waitOn("ci", [open("IN_PROGRESS", [RUNNING]), pr]);
    assert.deepEqual([end.code, end.text, end.asked], [CODES.bad, "closed without a merge", 2]);
  }
  const merged = await waitOn("ci", [open(null, [], { state: "MERGED" })]);
  assert.deepEqual([merged.code, merged.asked], [CODES.bad, 1]);
});

test("a number without a pull request ends the wait at once", async () => {
  const end = await waitOn("ci", [new NoPullRequest("no such pull request")]);
  assert.deepEqual([end.code, end.asked], [CODES.usage, 1]);
});

test("a lost connection does not end the wait, GitHub out of reach for good and a run that never ends do", async () => {
  const lost = new Error("broken pipe");
  const green = open("COMPLETED", [GREEN]);
  assert.equal((await waitOn("ci", [lost, lost, lost, lost, green])).code, CODES.good);
  const gone = await waitOn("ci", [lost]);
  assert.equal(gone.code, CODES.noAnswer);
  assert.match(gone.text, /broken pipe/);
  assert.equal((await waitOn("ci", [open("IN_PROGRESS", [RUNNING])])).code, CODES.timeUp);
});

/** The run of a commit's push to `main`. */
const mainRun = (status: string, conclusion: string | null): MainRun => ({
  id: 1,
  status,
  conclusion,
  html_url: RUN.url,
});

test("a commit on main is green only once its run ended well, the stress job with it: not before the run is there, and not while it runs", async () => {
  const end = await waitOn("main", [[], [mainRun("queued", null)], [mainRun("completed", "success")]]);
  assert.deepEqual([end.code, end.asked], [CODES.good, 3]);
  assert.equal((await waitOn("main", [[mainRun("in_progress", null)]])).code, CODES.timeUp);
});

test("a commit on main whose run ended in any other way than well is red, with the run named", async () => {
  for (const conclusion of ["failure", "cancelled", "timed_out", "skipped", null]) {
    const end = await waitOn("main", [[mainRun("completed", conclusion)]]);
    assert.equal(end.code, CODES.bad, String(conclusion));
    assert.ok(end.text.includes(RUN.url), end.text);
    assert.equal(end.red?.id, 1);
  }
});

test("a commit that never gets a run on main, as one of another branch or one the queue merged with a later one, is never green, and the answer says so", async () => {
  const end = await waitOn("main", [[]]);
  assert.deepEqual([end.code, end.asked], [CODES.bad, 5]);
  assert.match(end.text, /together with a later pull request/);
});

test("of two runs on main for one commit both must end well", async () => {
  const good = mainRun("completed", "success");
  assert.equal((await waitOn("main", [[good, mainRun("completed", "failure")]])).code, CODES.bad);
  const end = await waitOn("main", [
    [good, mainRun("in_progress", null)],
    [good, good],
  ]);
  assert.deepEqual([end.code, end.asked], [CODES.good, 2]);
});
