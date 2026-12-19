# Launch wrap

Code: `server/launch-wrap.ts`, the three launch hooks in `server/plugin.ts`, the answer in `server/program-check.ts`.
Through the plugin and the fake Paseo host, with a test script as the hardened starter, in `test/launch-wrap.test.ts`;
the tab's line in `test/boxes.view.test.ts`.

### LW1

With `AGENT_VAULT_BOX_STARTER` set in the daemon's environment, every start of `agent.open.before` (each reason and
purpose, also to read the history), `terminal.create.before` (each source, also without a command) and
`command.run.before` gets the wrap `[starter, "--wrap", "--"]`, the starter as the program check resolved it.
Nothing else of the request changes: no variable name, no project, no argument of the plugin's.
The command behind the wrap may be the starter itself.
The Switchboard part runs after the vault and leaves the wrap as it is.

**Test:**

- "LW1: with a starter, every start of the three launch hooks runs as [starter, --wrap, --], and nothing else of the
  request changes", "LW1: the command behind the wrap may be the starter itself; the plugin does not refuse it", "LW1:
  the Switchboard part runs after the vault and leaves its wrap as it is" (`test/launch-wrap.test.ts`)

### LW2

A starter the program check refuses (invariant B26), a value that is no absolute path, a starter that is not there, or
any failure while the wrap is built starts nothing in any of the three hooks: the hook throws the one sentence
starting "Agent Vault:", the log gets `<hook>: box starter refused, nothing starts: <reason>`, and no session is
made.
A provider that cannot start behind a wrap fails the open in Paseo.

**Test:**

- "LW2: a starter the check refuses starts nothing in any hook: the one sentence to Paseo, the fixed reason in the
  log, no session", "LW2: an error while the wrap is built refuses the start too", "LW2: a provider that cannot start
  behind a wrap fails the open in Paseo" (`test/launch-wrap.test.ts`)

### LW3

Without a starter (the variable unset or empty) nothing is wrapped, with or without a box command, and the tab shows
no starter line.

**Test:**

- "LW3: without a starter nothing is wrapped, with or without a box command, and the tab shows no starter line"
  (`test/launch-wrap.test.ts`)

### LW4

The tab says hardened only when the starter passed the check and every part the check judged belongs to root (the
answer of invariant B26); a starter that passed with a part of the daemon's user shows the Stage 1 boundary, a refused
one the refusal in the danger tone.

**Test:**

- "LW4: a starter that passed the check with a part of the daemon's user shows the Stage 1 boundary, not hardened",
  "LW4: the host mode from the variable and the check's answer: hardened only when every part is root's", "LW4: for
  any variable and check answer, the tab says hardened exactly when the check passed with every part root's"
  (`test/launch-wrap.test.ts`)
- "LW4: the tab's starter line: hardened or the Stage 1 boundary calm, a refused starter in the danger tone, none
  without a starter" (`test/boxes.view.test.ts`)
