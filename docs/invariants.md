# Invariants and the tests that check them

What the tests check today, one file per area in `docs/invariants/`.
Where a test checks less than the invariant first planned, the entry says so and why.
Each invariant is a section of its area's file: its ID as the heading, its text with each sentence starting a line
of its own, and its tests as a list, one item per test or group of them with their file.
Lines stay short (at most 400 characters, `test/doc-test-names.test.ts` checks it), so two pull requests that change
one invariant meet in a line only when they change the same sentence.
Test names are quoted exactly as in the test files: every quote in an invariant's test list and in the prose, but a
section's name or an invariant's own text, is a test's name (an ellipsis standing for any text), in the file its list
item names for it. `test/doc-test-names.test.ts` checks that in these files and in the Covered by lists of the known
classes in [docs/classes/](classes/).
A reference to an invariant names its ID alone (invariant SR8), never an area's file, so it cannot point at the wrong
file; `grep -rn '^### SR8$' docs/invariants/` finds it. `test/doc-test-names.test.ts` checks both.

## Areas

- [Assignment](invariants/assignment.md)
- [Sessions](invariants/sessions.md)
- [Stop](invariants/stop.md)
- [Request budget](invariants/request-budget.md)
- [Projects in the settings documents](invariants/settings-projects.md)
- [Settings drafts and saves](invariants/settings-drafts.md)
- [Host lock and shared reads](invariants/host-lock.md)
- [Log lines](invariants/log-lines.md)
- [Text from outside](invariants/outside-text.md)
- [Claude accounts](invariants/claude-accounts.md)
- [Boxes](invariants/boxes.md)
- [Box mode](invariants/box-mode.md)
- [Launch wrap](invariants/launch-wrap.md)
- [Agent instructions](invariants/agent-instructions.md)
- [Own groups](invariants/own-groups.md)
- [Connections](invariants/connections.md)
- [Theme colours](invariants/theme-colours.md)
- [Look](invariants/look.md)
- [Messages settings document](invariants/messages-settings.md)
- [Paseo CLI](invariants/paseo-cli.md)
- [Switchboard keys](invariants/switchboard-keys.md)
- [Switchboard part](invariants/switchboard-part.md)
- [Scheduled runs, stage 1](invariants/scheduled-runs.md)
- [The Scheduled runs tab](invariants/scheduled-runs-tab.md)
- [The Messages tab](invariants/messages-tab.md)
- [The threads screen](invariants/threads-screen.md)
- [Messages, the parts that decide](invariants/messages-decide.md)
- [Messages, the listener and the badge](invariants/messages-listener.md)
- [Messages and replies](invariants/messages-replies.md)
- [Messages between hosts](invariants/messages-hosts.md)
- [Schedules set by agents](invariants/agent-schedules.md)
- [Across stages 2 and 3](invariants/across-stages.md)
- [Queue of tasks](invariants/queue.md)
- [Room for a chat of the queue](invariants/queue-room.md)
- [The queue's planner](invariants/queue-planner.md)
- [The Queue tab](invariants/queue-tab.md)

## Other seeds and replaying a failure

Every random test takes its seed from `FC_SEED` and its number of runs from `FC_RUNS` through `propertyOptions`
(`test/property.ts`), which fails the test on a value out of range, with the default seed and runs named where its
file calls it, or its shared module does (`test/connections.fixtures.ts`); a few properties set or scale their runs
beside their call.

```bash
FC_SEED=1 FC_RUNS=1000 node --import tsx --test test/session.model.test.ts
```

A failure prints the seed and the counterexample; the session model also prints the events and what
happened, and so does the request model. To replay it, run the same file alone with the same `FC_SEED` and
`FC_RUNS`. The request model takes the same path next to other processes too: it waits for the process's file
access to end before the scheduler picks the next step. Only another process that takes its listen port changes
the story, and the story says so. Run the session model alone, not within `npm test`: next to
other busy processes, file access can end at another point and change the interleaving, so the same seed may take
another path.
