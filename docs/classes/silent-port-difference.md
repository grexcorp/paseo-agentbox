# A port that refuses, or reads otherwise, what the original took, without saying so

A check made on a value as written before the schema reshapes it (trims it, leaves a copy out), or over the whole
state instead of what a change adds, so a state the original could leave cannot be left here

**How it is handled:**

A deviation is decided and written into the invariant, never left to a test name.
A check of a written value works on the form the schema reads (for approvals `approvalKey`, tied to the schema by a
property test), and a write checks only what its change adds (before against after), so every change can leave any
document the schema takes.

**Covered by:**

- SB1 (`test/sb-settings.test.ts`), RW1 (`test/sb-route-writes.test.ts`)
