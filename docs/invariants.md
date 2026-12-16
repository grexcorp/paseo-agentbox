# Invariants and the tests that check them

What the tests check today, one file per area in `docs/invariants/`.
Where a test checks less than the invariant first planned, the entry says so and why.
Each invariant is a section of its area's file: its ID as the heading, its text with each sentence starting a line
of its own, and its tests as a list, one item per test or group of them with their file.
Lines stay short (at most 400 characters, `test/doc-test-names.test.ts` checks it), so two pull requests that change
one invariant meet in a line only when they change the same sentence.
Test names are quoted exactly as in the test files: every quote in an invariant's test list and in the prose, but a
section's name or an invariant's own text, is a test's name (an ellipsis standing for any text), in the file its list
item names for it. `test/doc-test-names.test.ts` checks that in these files and in the Covered by lists of the Known
classes of [CONTRIBUTING.md](../CONTRIBUTING.md).
A reference to an invariant names its ID alone (invariant SR8), never an area's file, so it cannot point at the wrong
file; `grep -rn '^### SR8$' docs/invariants/` finds it. `test/doc-test-names.test.ts` checks both.

## Areas

- [Assignment](invariants/assignment.md): A1 to A8
- [Sessions](invariants/sessions.md): S1 to S7
- [Stop](invariants/stop.md): P1 to P5
- [Request budget](invariants/request-budget.md): RB1 to RB4
- [Projects in the settings documents](invariants/settings-projects.md): R1 to R2
- [Settings drafts and saves](invariants/settings-drafts.md): D1 to D5
- [Host lock and shared reads](invariants/host-lock.md): H1 to H4
- [Log lines](invariants/log-lines.md): LG1 to LG3
- [Text from outside](invariants/outside-text.md): OT1 to OT2
- [Claude accounts](invariants/claude-accounts.md): C1 to C12
- [Boxes](invariants/boxes.md): B1 to B23
- [Own groups](invariants/own-groups.md): G1 to G7
- [Connections](invariants/connections.md): N1 to N16
- [Theme colours](invariants/theme-colours.md): T1 to T3
- [Look](invariants/look.md): L1 to L10
- [Messages settings document](invariants/messages-settings.md): SB1 to SB6, RW1 to RW2
- [Paseo CLI](invariants/paseo-cli.md): PC1 to PC7
- [Switchboard keys](invariants/switchboard-keys.md): SK1 to SK7
- [Switchboard part](invariants/switchboard-part.md): SC1 to SC6
- [Taking over from Switchboard](invariants/takeover.md): TK1 to TK8
- [Scheduled runs, stage 1](invariants/scheduled-runs.md): SR1 to SR11
- [The Scheduled runs tab](invariants/scheduled-runs-tab.md): RT1 to RT6
- [The Messages tab](invariants/messages-tab.md): MT1 to MT6
- [The threads screen](invariants/threads-screen.md): TH1 to TH3
- [Messages, the parts that decide](invariants/messages-decide.md): SM1 to SM5
- [Messages, the listener and the badge](invariants/messages-listener.md): SL1 to SL8
- [Messages and replies](invariants/messages-replies.md): SN1 to SN8
- [Schedules set by agents](invariants/agent-schedules.md): SS1 to SS9
- [Across stages 2 and 3](invariants/across-stages.md): SX1 to SX7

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
`FC_RUNS`. Run the session model and the request model alone, not within `npm test`: next to other busy
processes, file access can end at another point and change the interleaving, so the same seed may take another
path.
