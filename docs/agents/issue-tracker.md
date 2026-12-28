# Issue tracker: Local Markdown

Issues and specs for this repo live as markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file; a new ticket takes the next free number in its folder, so no number appears twice in one folder
- Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings); a ticket built in a pull request becomes `resolved` only after that pull request is merged ([AGENTS.md](../../AGENTS.md), "Ticket chats and subagents")
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

## Prefixes

Every feature folder has a prefix. A reference to a ticket always names prefix and number (`B27`, `LT03`, `R08`),
also inside its own folder, because the same number exists in many folders. A new folder gets its prefix here when it
is made. The third column holds the names older tickets use for a folder; `npm run tickets` reads both.

`npm run tickets` answers "what is open": one table of every open ticket (prefix and number, title, status,
`Blocked by`, `Parallel mit`, `Große Dateien`), marked `yes` when every ticket and pull request it is blocked by is
resolved or merged; the next free number in each folder; and the open pull requests and those an open ticket names,
in their state on GitHub (draft, open, merged). It runs in the project folder and in a worktree, and reads the
project folder's `.scratch/` (scripts/open-tickets.ts). Last it names the last finished stress run on `main`: green or
red, its date and link, and when red, since when and the red tests with their seeds; "Not known" when GitHub gave no
answer.

| Prefix | Folder | Also written (older tickets) |
| --- | --- | --- |
| B | `.scratch/backlog/` | Backlog |
| LT | `.scratch/log-text/` | Log-Text |
| LF | `.scratch/lifetime/` | Lifetime |
| PF | `.scratch/paseo-fake/` | Paseo-Nachbau |
| S5 | `.scratch/s5-rootless-box/` | |
| S6 | `.scratch/s6-hardening/` | |
| S7 | `.scratch/s7-network-per-box/` | |
| Ein-Zustand | `.scratch/one-state-per-thing/` | |
| FR | `.scratch/fix-review-2.0/` | |
| PN | `.scratch/paseo-nativ/` | |
| R16 | `.scratch/retro-2026-12-16/` | |
| R | `.scratch/retro-2026-12-18/` | |
| AQ | `.scratch/agent-queue/` | |
| MH | `.scratch/messages-between-hosts/` | |

## Order and parallel work

The order of all open tickets across features stands in `.scratch/plan.md`; the waves inside one feature stand in its
`overview.md`. Each ticket has a `Parallel mit:` line, decided by the files it changes:

- Tickets that change the same place run one after the other.
- A large shared file (`AGENTS.md`, `CONTRIBUTING.md`, `test/import-allowlist.test.ts`) is changed by at most one open
  ticket at a time, also when the tickets touch different sections of it (owner, 2026-12-18).
- Each ticket names the large shared files it changes in a `Große Dateien:` line (`keine` when it changes none).

## When a step goes wrong

A ticket whose work takes several steps, or waits for an answer from outside (Podman, Paseo, Infisical, a file, another
app), has a section `## Wenn es schiefgeht` with one row per step, filled in before the first code:

| Schritt | bricht danach ab | schlägt fehl | keine oder späte Antwort | zweite Aktion zugleich |
| --- | --- | --- | --- | --- |

Each cell says what the next run finds and what the user then sees and can do, or why the case cannot happen. "Unknown"
is an answer of its own, never "no", "done" or "empty".

A ticket that decides what may leave a process, run on the host or be reached from a box lists what is allowed;
everything else is refused.

## Backlog

An open point that belongs to no feature (a review finding left unfixed that is a blocker or a fix by
[docs/review.md](../review.md), a decision the owner still has to take) is one ticket file in
`.scratch/backlog/issues/`, with `Status: needs-triage` until the owner decides. `wontfix` closes a point that
will not be done. A ticket still `needs-triage` after 60 days is closed as `wontfix` by whoever opens the backlog
next. Every open point is a ticket; their order stands in `.scratch/plan.md`.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `.scratch/<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
- **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `resolved`.
- **Frontier**: scan `.scratch/<effort>/issues/` for files that are open, unblocked, and unclaimed; first by number wins.
- **Claim**: set `Status: claimed` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
