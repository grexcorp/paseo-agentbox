# A variable Paseo sets that never reaches the box

The own starter passes named variables only, so whatever Paseo, its Agent SDK or a later release sets for a start is
missing in the box, without a message: a feature fails there that works without a box.

**How it is handled:**

One table, `START_ENV` in `server/start-env.mjs`, decides each name, also the ones left out on purpose, with the reason.
A test makes each kind of start with the real Paseo and compares the variables at the starter with the daemon's: a name
without a row fails, on every pull request and every night against Paseo's newest releases. So a new name is a decision
in the table, never a silent loss.
A value is let in only when it cannot be the host's: by its form, or by the name being absent from the daemon's
environment. OS10 names the two exceptions.
Its instances: the files' rewind, chat titles and a worktree's paths (B165); a service's port and address (B160).

**Covered by:**

- OS12 (`test/own-starter.test.ts`, `test/launch-wrap.test.ts`, `test/box-mode/own-starter.test.ts`)
- OS10 (`test/own-starter.test.ts`, `test/launch-wrap.test.ts`, `test/box-mode/own-starter.test.ts`)
- OS11 (`test/box-mode/start-env.test.ts`)
