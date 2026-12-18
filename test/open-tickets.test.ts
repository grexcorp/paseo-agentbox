// scripts/open-tickets.ts (`npm run tickets`), the answer to "what is open": run on a small `.scratch/` folder with a
// stand-in for GitHub's pull requests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { report, type PullRequest, type Pulls } from "../scripts/open-tickets";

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
  const root = mkdtempSync(join(tmpdir(), "open-tickets-"));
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
