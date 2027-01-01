# A value format assumed from Paseo

Switchboard's *Round trip*: a value the plugin sent compared after Paseo stored it in another form

**How it is handled:**

Theme colours are read in one place, `solid` in `client/colors.ts`: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`
and `rgba()`, a colour with alpha painted over the surface it sits on (`surface0` unless a caller names another; a
`surface0` with alpha, which a theme another plugin contributes may have, counts by its own colour), every result
six-digit hex.
A colour it cannot read, also a value that is not a string, is returned as it is, never an error.
Every colour function reads through it; no other file of the app parses, builds or compares a colour, and styles get
Paseo's colour strings as they are.
The card lines reach a floor on a card in any theme (`strongerColors`).
A filled button's label, when opaque, reaches 4.5:1 on its fill: where the theme's pair falls short, the fill moves
away from the label only as far as it takes (`filled`); a label with alpha that reads below 4.5:1 even on black and
white keeps the theme's fill.
The contrast tests run against every built-in theme of Paseo 0.20.3 and of 0.21.2 with their real borders and accents,
and Paseo's theme files (built-in and contributed themes, `HexColorSchema`) are in the upstream watch, so a new format
shows up there.
The Switchboard part reads a push answer's status in one place, `pushStatus` in `server/switchboard/writes.ts`: a
status it does not know becomes one fixed word, never a failure and never retried.
The part compares nothing it sent through Paseo but the signed mark at the end of an agent schedule's name (SS2):
Paseo's trim cannot change it, as the name starts with `Switchboard: ` and ends in a hex digit (`scheduleName` in
`server/switchboard/agent-schedules.ts`), and every text reaches the CLI in the form Node passes on (`asArgument` in
`server/paseo-cli.ts`).
The fake Paseo trims and replaces as Paseo does.
Paseo's model references and points in time are read and written in one module, `shared/paseo-values.ts` (N16): a
reference split at its first slash, as Paseo splits it, with the whole rest as the model ID, and a point in time read
as an instant and shown only through the client's clock or as a span; no other file splits or joins a reference at a
slash, but an explicit short list of slashes that are no model reference, and none reads a point in time Paseo gives
with `Date.parse` or `new Date`.
What the plugin assumes of Paseo's output and order stands in the upstream watch: `PASEO_ANY` in `collect.sh` takes
the lines that make each field the server reads from `paseo schedule ls --json`, SKILL.md names every name `PASEO_ANY`
takes, and every invariant that says what Paseo does as of a version names its premise in SKILL.md by a key, where the
premise names the files in Paseo's repository it rests on, each of them diffed by `collect.sh`.

**Covered by:**

- T1, T2, T3 (`test/visuals.test.ts`), with the source check "T1: one reader of theme colours: no file of the app but
  client/colors.ts parses or builds a colour by hand", whose patterns are checked against the known shapes (an alpha
  byte after a theme colour, a colour in a string or put together in one, a hex digit class, a theme colour compared,
  tested with a pattern or taken apart) by "T1: the source check knows every way a colour is read or built by hand,
  and leaves colours handed on as they are"
- A theme colour first put into a name of its own (`const { border } = theme.colors`) is beyond a check by text and
  left to review
- SR4 (`test/sb-push.test.ts`), "a push status a later Paseo adds is logged with fixed words and not retried"
- "a name or prompt sent with an unpaired surrogate reaches the CLI with U+FFFD in its place; the mark arrives whole
  and the schedule is an agent schedule" (`test/sb-stage3-marks.test.ts`)
- "create keeps the name and the prompt trimmed at both ends and otherwise as given; a blank name is none"
  (`test/sb-fake-paseo.test.ts`)
- N16 (`test/connections.sheet.test.ts`, `test/paseo-values.test.ts`, `test/paseo-values.tree.test.ts`), with the source check "N16: no file but
  shared/paseo-values.ts splits or joins a model reference: no split, search or cut at a slash and no `${a}/${b}` in
  the app, the shared code and the Switchboard part, but the listed slashes that are no model reference" and its own
  test "N16: the model reference check finds a split, a search and a cut at a slash and a join, in every form, and
  none in the module", and the source check "N16: no file but shared/paseo-values.ts reads a point in time Paseo
  gives: no Date.parse or new Date of a schedule's or an agent's time in the app, the shared code and the Switchboard
  part" with its own test "N16: the time check finds a Paseo time read by Date.parse or new Date, directly or through
  a function's parameter, and leaves the plugin's own times and the module"
- The watch tests in `test/upstream-watch.test.ts`: "KE: every field the server reads from `paseo schedule ls --json`
  is a hit of the watch, changed in a line of Paseo 0.21.2 that makes it, and named in SKILL.md with both cadence
  forms", "KE: the order a failed create relies on (Paseo registers an agent only after its open) is a hit of the
  watch", "KE: every name the watch's Paseo pattern takes is named in SKILL.md, so a hit has a premise to be checked
  against" (with "KE: the pattern's names are read as awk reads them: top-level choices, plain groups written out,
  word boundaries kept"), and "KE: every invariant that says what Paseo does as of a version names a premise the watch
  holds in SKILL.md" (with "KE: an invariant's premise is found with the key before its clause ends, and one whose key
  comes only after it counts as none"), and "every premise SKILL.md holds names the Paseo files it rests on, and
  collect.sh diffs each of them" (with "a premise's files are read after its key, and collect.sh's diff paths across
  continued lines")
