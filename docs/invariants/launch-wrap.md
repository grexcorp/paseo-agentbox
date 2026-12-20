# Launch wrap

Code: `server/launch-wrap.ts`, the three launch hooks in `server/plugin.ts`, the answer in `server/program-check.ts`.
Through the plugin and the fake Paseo host, with a test script as the hardened starter, in `test/launch-wrap.test.ts`;
the tab's line in `test/boxes.view.test.ts`.

### LW1

With `AGENT_VAULT_BOX_STARTER` set in the daemon's environment, every start of `agent.open.before` (each reason and
purpose, also to read the history), `terminal.create.before` (each source, also without a command) and
`command.run.before` gets the wrap `[starter, "--wrap", "--"]`, the starter as the program check resolved it.
Nothing else of the request changes but the agent instructions an interactive open gets (invariant AI3): no variable name, no project, no argument of the plugin's.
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
The check is held to the hook's own bound, and the session's wait ends by the same bound; a check that does not end
in time is such a failure.
While a starter is named, a start that comes once the plugin's stop has begun is refused too, never let through
without its wrap.
A provider that cannot start behind a wrap fails the open in Paseo.

**Test:**

- "LW2: a starter the check refuses starts nothing in any hook: the one sentence to Paseo, the fixed reason in the
  log, no session", "LW2: an error while the wrap is built refuses the start too", "LW2: a provider that cannot start
  behind a wrap fails the open in Paseo", "LW2: a check that does not end within the hook's bound refuses the start",
  "LW2: with a starter, a start that comes once the plugin's stop has begun is refused, never let through unwrapped"
  (`test/launch-wrap.test.ts`)

### LW3

Without a starter (the variable unset or empty) nothing is wrapped, with or without a box command, and the tab shows
no starter line.

**Test:**

- "LW3: without a starter nothing is wrapped, with or without a box command, and the tab shows no starter line"
  (`test/launch-wrap.test.ts`)

### LW4

The tab says hardened only when the starter passed the check and every part the check judged belongs to root (the
answer of invariant B26), every interpreter its `#!` line leads to (and theirs in turn, as deep as Linux follows)
passes the same check with every part root's, and the daemon does not run as root.
Judged in a user namespace (box mode, B26), the check inside never finds a part root's, so there the tab says hardened
only when the daemon's environment names, as `AGENT_VAULT_BOX_STARTER_HARDENED`, the same file the check inside
resolved the starter to: box mode's starter sets it only for a starter it found hardened by this same rule outside the
namespace, as the host user (BM15). Without a namespace that variable counts for nothing.
Otherwise a starter that passed the check shows the Stage 1 boundary; a refused one shows the refusal in the danger
tone.

**Test:**

- "LW4: a starter that passed the check with a part of the daemon's user shows the Stage 1 boundary, not hardened",
  "LW4: the host mode from the variable and the check's answer: hardened only when every part is root's", "LW4: for
  any variable, check answer and facts, the tab says hardened exactly when the check passed with every part root's,
  the interpreters too, and the daemon is not root; in a namespace exactly when the check outside found the same
  starter hardened", "LW4: in a user namespace the starter is hardened only when the daemon's starter found that same
  file hardened outside it, never by the check inside", "LW4: a starter that is a script is hardened only when every
  interpreter its #! line leads to passes the check with every part root's" (`test/launch-wrap.test.ts`)
- "LW4: the tab's starter line: hardened or the Stage 1 boundary calm, a refused starter in the danger tone, none
  without a starter" (`test/boxes.view.test.ts`)

### LW5

With a starter named, a start whose request comes with a wrap another plugin set (one that runs before the vault)
starts nothing in any of the three hooks: the hook throws the one sentence `WRAP_CONFLICT` (starting "Agent Vault:",
`server/launch-wrap.ts`), the log gets `<hook>: another plugin set a wrap, nothing starts`, no session is made, and
the workspace's project gets the sentence's reason as its last error.
A plugin that sets its wrap after the vault fails the start in Paseo; the vault does not see it, so the *Boxes* tab's
starter line says in general that such a plugin stops every open.
A plugin that sets no wrap changes nothing, before or after the vault; without a starter another plugin's wrap goes
through as it is.

**Test:**

- "LW5: a start that comes with another plugin's wrap starts nothing in any hook: the one sentence to Paseo, the
  problem under the project, no session", "LW5: another plugin that sets its wrap after the vault fails the start in
  Paseo (checked on the fake host; the vault does not see it)", "LW5: another plugin that sets no wrap changes
  nothing, before or after the vault", "LW5: without a starter the vault sets no wrap, so another plugin's wrap goes
  through as it is" (`test/launch-wrap.test.ts`)
- "LW5: while agents start through the box starter, the tab's line says that a plugin with its own wrapper stops every
  open" (`test/boxes.view.test.ts`)
