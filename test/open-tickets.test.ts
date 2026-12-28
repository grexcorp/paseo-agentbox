// scripts/open-tickets.ts (`npm run tickets`), the answer to "what is open": run on a small `.scratch/` folder with a
// stand-in for GitHub's pull requests, and the last stress run of main on a stand-in for GitHub's runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  report,
  stressReport,
  type Annotation,
  type PullRequest,
  type Pulls,
  type StressRuns,
} from "../scripts/open-tickets";
import { tempDir } from "./temp-dir";

const PREFIXES = [
  "| Prefix | Folder | Also written |",
  "| --- | --- | --- |",
  "| A | `.scratch/alpha/` | Alpha |",
  "| S6 | `.scratch/s6/` | |",
  "| B | `.scratch/beta/` | Backlog |",
  "| A16 | `.scratch/alpha16/` | |",
].join("\n");

const TICKETS: Record<string, string> = {
  "alpha/issues/01-first.md": "# 01: First\n\n**Status:** resolved\n",
  "alpha/issues/02-second.md": [
    "# 02: Second | with a bar",
    "",
    "**Blocked by:** 01",
    "",
    "**Parallel mit:** 03, S6 01",
    "",
    "**Große Dateien:** keine",
    "",
    "**Status:** ready-for-agent",
  ].join("\n"),
  "alpha/issues/03-third.md":
    "# 03: Third\n\n**Blocked by:** 02, Backlog-Ticket 01 und 02\n\n**Status:** needs-triage\n",
  "alpha/issues/04-fourth.md": [
    "# 04: Fourth",
    "",
    "**Blocked by:** Alpha 01 ([overview](../overview.md)), Host-Fix",
    "für A01 (owner)",
    "",
    "**Status:** ready-for-human. Not for an agent",
  ].join("\n"),
  "alpha/issues/06-lists/a.md": "a list, not a ticket\n",
  "alpha/overview.md": "# not a ticket\n",
  "beta/issues/01-merged-pr.md":
    "# 01: Merged PR\n\n**Blocked by:** None (can start)\n\n**Status:** ready-for-agent (PR #12)\n",
  "beta/issues/02-after-pr.md":
    "# 02: After PR\n\n**Blocked by:** Merge von #11, A01 ([note](../a (b).md))\n\n**Status:** ready-for-agent\n",
  "beta/issues/03-done.md": "# 03: Done\n\n**Status:** wontfix\n",
  "beta/issues/04-resolved.md": "# 04: Resolved\n\n**Status:** resolved\n",
  "beta/issues/05-middle.md": "# 05: Middle\n\n**Status:** ready-for-agent\n",
  "beta/issues/06-resolved.md": "# 06: Resolved\n\n**Status:** resolved\n",
  "s6/issues/01-range.md": "# 01: Range\n\n**Blocked by:** Alpha 01 bis 02\n\n**Status:** needs-info\n",
  "s6/issues/02-glued-range.md": "# 02: Glued range\n\n**Blocked by:** B04 bis B06\n\n**Status:** ready-for-agent\n",
  "s6/issues/03-glued-then-bare.md":
    "# 03: Glued then bare\n\n**Blocked by:** B04 und 05\n\n**Status:** ready-for-agent\n",
  "s6/issues/04-prefix-or-ticket.md": "# 04: Prefix or ticket\n\n**Blocked by:** A16\n\n**Status:** ready-for-agent\n",
  "gamma/issues/01-plain.md": "# 01: Plain lines\n\nStatus: resolved\n",
  "gamma/issues/02-no-prefix.md": "# 02: No prefix\n\nBlocked by: 01\n\nStatus: ready-for-agent\n",
  "delta/spec.md": "# a folder without tickets\n",
};

function pulls(list: PullRequest[]): Pulls {
  return {
    open: () => list.filter((pull) => pull.state === "OPEN"),
    get: (number) => list.find((pull) => pull.number === number),
  };
}

const GITHUB = pulls([
  { number: 10, title: "a draft", state: "OPEN", isDraft: true },
  { number: 11, title: "merged before", state: "MERGED", isDraft: false },
  { number: 12, title: "merged, ticket not closed", state: "MERGED", isDraft: true },
  { number: 13, title: "ready", state: "OPEN", isDraft: false },
]);

function withScratch(check: (scratch: string) => void): void {
  const root = tempDir("open-tickets-");
  try {
    for (const [path, text] of Object.entries(TICKETS)) {
      const file = join(root, path);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
    }
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("lists every open ticket with its fields, the next free number per folder and the pull requests in their real state", () => {
  withScratch((scratch) => {
    assert.equal(
      report(scratch, PREFIXES, GITHUB),
      [
        "## Open tickets",
        "",
        "Free: yes when every ticket and pull request it is blocked by is resolved or merged, check when the line names more.",
        "",
        "| Ticket | Title | Status | Blocked by | Parallel mit | Große Dateien | Free |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        "| A02 | Second \\| with a bar | ready-for-agent | 01 | 03, S6 01 | keine | yes |",
        "| A03 | Third | needs-triage | 02, Backlog-Ticket 01 und 02 |  |  | no |",
        "| A04 | Fourth | ready-for-human | Alpha 01 ([overview](../overview.md)), Host-Fix für A01 (owner) |  |  | check |",
        "| B01 | Merged PR | ready-for-agent | None (can start) |  |  | yes |",
        "| B02 | After PR | ready-for-agent | Merge von #11, A01 ([note](../a (b).md)) |  |  | yes |",
        "| B05 | Middle | ready-for-agent |  |  |  | yes |",
        "| S6 01 | Range | needs-info | Alpha 01 bis 02 |  |  | no |",
        "| S6 02 | Glued range | ready-for-agent | B04 bis B06 |  |  | no |",
        "| S6 03 | Glued then bare | ready-for-agent | B04 und 05 |  |  | no |",
        "| S6 04 | Prefix or ticket | ready-for-agent | A16 |  |  | check |",
        "| gamma 02 | No prefix | ready-for-agent | 01 |  |  | yes |",
        "",
        "## Next free number",
        "",
        "| Prefix | Folder | Next |",
        "| --- | --- | --- |",
        "| A | alpha | 07 |",
        "| B | beta | 07 |",
        "| S6 | s6 | 05 |",
        "| gamma | gamma | 03 |",
        "",
        "## Pull requests",
        "",
        "| PR | State | Title | Named in |",
        "| --- | --- | --- | --- |",
        "| #10 | draft | a draft |  |",
        "| #11 | merged | merged before | B02 |",
        "| #12 | merged | merged, ticket not closed | B01 |",
        "| #13 | open | ready |  |",
        "",
      ].join("\n"),
    );
  });
});

test("when GitHub cannot be asked, the tickets still show and a ticket waiting on a pull request is check", () => {
  withScratch((scratch) => {
    const failing: Pulls = {
      open: () => {
        throw new Error("gh: not reachable");
      },
      get: () => {
        throw new Error("gh: not reachable");
      },
    };
    const text = report(scratch, PREFIXES, failing);
    assert.ok(
      text.includes("| B02 | After PR | ready-for-agent | Merge von #11, A01 ([note](../a (b).md)) |  |  | check |"),
    );
    assert.match(text, /## Pull requests\n\nGitHub could not be asked: gh: not reachable\n$/);
  });
});

/** Each run of CI on `main`, newest first, by its stress jobs' conclusions; `undefined`: the run is not finished. */
function runs(list: (string[] | undefined)[], annotations: Record<number, Annotation[]> = {}): StressRuns {
  return {
    list: () =>
      list.map((conclusions, index) => ({
        id: index + 1,
        event: "push",
        status: conclusions ? "completed" : "in_progress",
        created_at: `2026-01-${20 - index}T03:17:00Z`,
        html_url: `https://example.com/runs/${index + 1}`,
      })),
    jobs: (run) => [
      { id: run * 10, name: "build", conclusion: "success" },
      ...(list[run - 1] ?? []).map((conclusion, index) => ({
        id: run * 10 + index + 1,
        name: `stress (1, --part=${index + 1})`,
        conclusion,
      })),
    ],
    annotations: (job) => annotations[job] ?? [],
  };
}

function refused(): never {
  throw new Error("gh: not reachable");
}

const EXIT: Annotation = {
  path: ".github",
  annotation_level: "failure",
  title: "",
  message: "Process completed with exit code 1.",
};
/** What GitHub says of a job it calls cancelled: past its time limit, or by a person. The runner adds the second line. */
const runnerSays = (message: string): Annotation[] => [
  { ...EXIT, message },
  { ...EXIT, message: "The operation was canceled." },
];
const OVERTIME = runnerSays("The job has exceeded the maximum execution time of 15m0s");
const BY_HAND = runnerSays("The run was canceled by @someone.");

test("the last stress run of main is green with its date and link when every stress job passed", () => {
  assert.equal(
    stressReport(runs([["success", "success"], ["failure"]])),
    ["## Last stress run on main", "", "Green: 2026-01-20 03:17 UTC, https://example.com/runs/1", ""].join("\n"),
  );
});

test("a red stress run names the first red run after the last green one, and its red tests with their seeds", () => {
  const annotations = {
    12: [
      EXIT,
      {
        path: "test/a.model.test.ts",
        annotation_level: "failure",
        title: "a model | holds",
        message: "Property failed after 205 tests, seed -7502, round 1: S2",
      },
      { path: "test/b.test.ts", annotation_level: "failure", title: "b waits", message: "timed out" },
      { path: ".github", annotation_level: "notice", title: "Round 1", message: "FC_SEED=-7502" },
    ],
    13: [EXIT],
    21: BY_HAND,
  };
  // Between the red runs one was cancelled, and one behind the last green run is red again.
  const list = [["success", "failure", "failure"], ["cancelled"], ["failure"], ["skipped"], ["success"], ["failure"]];
  assert.equal(
    stressReport(runs(list, annotations)),
    [
      "## Last stress run on main",
      "",
      "Red: 2026-01-20 03:17 UTC, https://example.com/runs/1",
      "Red since: 2026-01-18 03:17 UTC, https://example.com/runs/3",
      "",
      "| Red test | File | Seed |",
      "| --- | --- | --- |",
      "| a model \\| holds | test/a.model.test.ts | -7502 |",
      "| b waits | test/b.test.ts | -7502 |",
      "| (GitHub names no test for the job stress (1, --part=3)) |  |  |",
      "",
    ].join("\n"),
  );
});

test("a stress job past its time limit, which GitHub calls cancelled, is red with the tests it named", () => {
  const annotations = {
    12: [
      ...OVERTIME,
      {
        path: "test/a.model.test.ts",
        annotation_level: "failure",
        title: "a model holds",
        message: "Property failed after 215 tests, seed -1342, round 1: S1",
      },
      { path: ".github", annotation_level: "notice", title: "Round 1", message: "FC_SEED=-1342" },
    ],
    13: BY_HAND,
    21: OVERTIME,
  };
  const text = stressReport(runs([["success", "cancelled", "cancelled"], ["cancelled"], ["success"]], annotations));
  assert.match(text, /^Red: 2026-01-20 .*\nRed since: 2026-01-19 .*\/2$/m);
  assert.match(text, /\| --- \|\n\| a model holds \| test\/a\.model\.test\.ts \| -1342 \|\n$/);
});

test("a cancelled stress job whose annotations cannot be read is not known, and leaves a red run red", () => {
  const refusing = (list: string[][]) => ({ ...runs(list), annotations: refused });
  const failure = "GitHub could not be asked: gh: not reachable";
  assert.equal(
    stressReport(refusing([["success", "cancelled"], ["success"]])),
    `## Last stress run on main\n\nNot known: ${failure}\n`,
  );
  const text = stressReport(refusing([["cancelled", "failure"], ["cancelled"], ["success"]]));
  assert.match(text, new RegExp(`^Red: 2026-01-20 .*\nRed since: not known, ${failure}$`, "m"));
  for (const part of [1, 2])
    assert.match(text, new RegExp(`could not be asked for the job stress \\(1, --part=${part}\\)`));
});

test("a stress run that is running, cancelled or skipped is neither green nor red, and so is a pull request's", () => {
  for (const newer of [undefined, ["success", "cancelled"], ["skipped"], []])
    assert.match(
      stressReport(runs([newer, ["success"]], { 11: BY_HAND, 12: BY_HAND })),
      /^Green: 2026-01-19 /m,
      String(newer),
    );
  const pullRequest = runs([["success"], ["failure"]]);
  const list = pullRequest.list().map((run) => (run.id === 1 ? { ...run, event: "pull_request" } : run));
  assert.match(stressReport({ ...pullRequest, list: () => list }), /^Red: 2026-01-19 /m);
  for (const none of [runs([]), runs([undefined, ["cancelled"]])]) {
    const text = stressReport(none);
    assert.match(text, /\n\nNot known: no finished stress run among the last \d+ runs of CI on main\.\n$/);
    assert.doesNotMatch(text, /green|red:/i);
  }
});

test("a stress run red in every run GitHub lists is red at least since the oldest", () => {
  assert.match(stressReport(runs([["failure"], ["failure"]])), /^Red since: 2026-01-19 .*\/2 or earlier$/m);
});

test("what GitHub cannot be asked about the stress run is said so, and is never green", () => {
  const known = runs([["failure"], ["success"]]);
  const jobsOf = (failing: number) => (run: number) => (run === failing ? refused() : known.jobs(run));
  for (const runsRefused of [
    { ...known, list: refused },
    { ...known, jobs: jobsOf(1) },
  ])
    assert.equal(
      stressReport(runsRefused),
      "## Last stress run on main\n\nNot known: GitHub could not be asked: gh: not reachable\n",
    );
  // What was answered stands: the run is red.
  const since = stressReport({ ...known, jobs: jobsOf(2) });
  assert.match(since, /^Red: 2026-01-20 /m);
  assert.match(since, /^Red since: not known, GitHub could not be asked: gh: not reachable$/m);
  const tests = stressReport({ ...known, annotations: refused });
  assert.match(tests, /^Red since: 2026-01-20 /m);
  assert.match(tests, /^\| \(GitHub could not be asked for the job stress \(1, --part=1\): gh: not reachable\) \|/m);
});
