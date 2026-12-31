# A value the code decides, written again by hand in the docs, drifts from the code

**How it is handled:**

Such a value has one home in the code, and the docs show it in one place that a test compares with the code; other
docs link there.
The listener's refusals: one table, `REFUSAL_STATUS` in `server/switchboard/texts.ts`, the only file that builds a
`Response` (only its type leaves it, and a private field keeps an object literal or a spread from type-checking as
one), so no call site picks a status; docs/messages.md, "Status codes", shows that table (SL8).
The least Paseo version: `paseo-plugin.json`, which README, OVERVIEW, the guide and the setup name.
A text the plugin shows (the tabs, a log line, an agent's instructions) builds each such number from its constant
(`REPLY_LIMIT`, `RATE_LIMIT_DEFAULT`, `PORT_RETRY_MS`), and a test compares the text with the constant.
Numbers in the prose of docs/ that a reader needs (limits, sizes, intervals) stand there by hand on purpose and no
test checks them: a change of such a constant searches docs/ for its old value.
A test name the docs quote (in docs/invariants.md and docs/invariants/, and in the Covered by lists of docs/classes/) is
the name of a test in `test/`, in the file the docs name with it.
A fact about what a part may write, refuse or leave (the badge SL1 replaces, a reply after a stop SX7 allows, what the
Connections page writes N7 lists) stands at its invariant; docs/limits.md, docs/security.md and the CHANGELOG link
there.
The versions, addresses and checksums of the languages in the boxes have one home, `server/box-languages.ts`, which
writes them into the Containerfile and names the versions for the monthly look (`PINS`). The app may not import it, so
the hosts it names stand in `shared/box-languages.ts`, and a test compares them with the addresses, both ways (B53);
another holds the table in docs/security.md to them.
Its five plugins for Claude Code (a command, its arguments and the file endings) say what Claude Code's official ones
say, by hand: the monthly look compares the two (`.claude/skills/upstream-watch/pins.mjs`).
The seed list is one sentence (docs/invariants.md, "Other seeds and replaying a failure").
Which tests CI runs with a new seed and repeats is not listed by hand: its stress job runs the whole suite, with a
seed from the range `propertyOptions` takes.
The seed and runs of the random tests: one reader, `propertyOptions` in `test/property.ts`, which takes each file's
defaults and fails the test on a value out of range; the lint rule `invariant/seed-range`
([lint-rules/seed-range.mjs](../../lint-rules/seed-range.mjs)) reports any other read of `FC_SEED` or `FC_RUNS` in
`test/` and `scripts/` (a key built at run time it does not see).

**Covered by:**

- SL8 (`test/sb-answers.test.ts`, with the type test "SL8: a response is built only in server/switchboard/texts.ts: an
  object of status and body is none")
- "the least Paseo is 0.23.0 (the first release that gives the plugin a client of its own), and README, OVERVIEW,
  the guide and the setup name that version and no other" (`test/paseo-version.test.ts`)
- "every test name docs/invariants.md and docs/invariants/ quote is a test's name in test/, in the file its test list
  names for it" and "every test name the Covered by list of a class's file in docs/classes/ quotes is a test's name in
  test/"
  (`test/doc-test-names.test.ts`)
- "the numbers in the tab's and the listener's texts come from their constants: the port bounds, the rate limit and
  its default, the port retry" (`test/sb-messages-view.test.ts`), "the number in a session lifetime's and an account
  name's refusal comes from its constant, the one the settings check with" (`test/caps.test.ts`), "the tab says how
  often an agent is moved at most by the pause the move decision keeps" (`test/claude.view.test.ts`)
- invariants SL1, SX7 and N7
- B53: "B53: the hosts the app names for each language are those its build downloads from", "B53: docs/security.md
  names the hosts each language's build downloads from, and no other" and "B53: every file a build of the languages
  downloads comes over https from an address with its pinned version, and the next line checks its checksum, for each
  processor" (`test/box-languages.test.ts`)
- "FC_SEED is taken at each end of the seed range and refused one past it" and "the seed CI draws lies in the range
  propertyOptions takes" (`test/property-seed.test.ts`), and the lint rule `invariant/seed-range`
  ([lint-rules/seed-range.mjs](../../lint-rules/seed-range.mjs)), run by `npm run lint`
