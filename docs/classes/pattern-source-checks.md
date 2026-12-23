# Source checks that read code by pattern miss shapes

(P5's check took a method named `with` or `for`, a quoted or computed method name, or brackets in a return type or
generic for no parameter list; N7 took an arrow helper after `updateDocument` for a part of it, and missed an import
in single quotes or one at run time; then, reading the parsed code, N7 missed a writer imported or re-exported under
another name, D4's reset check a reset reached by destructuring, and P5 an `await using` and an assignment to the
stop's signal through a type assertion or `!`; and the checks read only `.ts` and `.tsx` files, so a `.mts` file a
checked one imports went unread; OT2's regex check read a template's substitution as one plain character, so a pattern
held in a constant went unread; the count of fixed waits took a polling loop only with a count written in place or a
`for` that counts in its third part, so a named bound, a countdown, a break or the clock went uncounted)

**How it is handled:**

What a source check guards against: the usual ways a contributor writes the thing by mistake (another import form, a
renamed or re-exported name, a value handed on under a name of its own), not hostile code in the repo, which is for
the review ([docs/review.md](../review.md)); an exotic form (`Reflect.get`, a name built from parts) is no gap in a
check.
A source check reads code as the TypeScript compiler parses it (`parseSource` and `nodesIn` in `test/source-code.ts`):
it reads syntax, not text, so a comment or a string is no code to it, and a name counts however it is quoted, spaced
or nested.
Most read one file at a time without types; the checks that follow a name by what it stands for read the client as one
program with the type checker (`clientProgram` and `declaredAt` in `test/client-program.ts`).
A check reads every script file, not only `.ts` and `.tsx` (`sourcesIn` in `test/sources.ts`), and one that holds for
all of the plugin's code reads what its package ships (`shippedSources`).
Each follows a name only as far as its check says: settings writes are found by one reader, `writesIn` in
`test/source-code.ts`, which follows import and export aliases and destructuring but not a computed key or a value
handed on under a name of its own; JSX is read by `jsx`, `jsxIn`, `childrenOf` (an element's or a fragment's
children), `objectOf` and `printed` in the same file, an attribute or a style key by its name and a value as the
compiler prints it, so the order of attributes and keys, spacing and comments do not count; what each check sees is in
its comment.
P5's check of the stop path is gone: the stop is built so it can only wait through the stop's deadline
([stop-await-without-deadline](stop-await-without-deadline.md)).
Parsing now: OT2's check of every regex in the shipped code and the
scripts (`test/regex-source.test.ts`); N7's import graph and its settings writes, each with the top-level declaration
it lies in (`test/connections.list.test.ts`); "D4: every save or reset of a settings document in client/ goes through
updateDocument or resetDocument" and "one home per text: the failed settings save and reset are each written once, in
client/settings-update.ts", and with the type checker "D4: no screen acts on a write's answer itself: no function in
client/*.tsx both writes and closes its dialog or empties a field" (a write by the type of its answer, by the Boxes
dialogs' names `apply`, `clear` and `changeGroups`, or the dialog hook's `send`; a state setter by its type; a
callback chained on a write with then, catch or finally counts as the function's body; no branch is read) and "D5: a
screen shows a reset only from its offer: in client/ no offer taken with ! where there may be none, and no status
compared with the literal invalid outside client/settings-update.ts" (a non-null assertion by the type of what it
asserts, a status by its name; no branch is read) (`test/settings-update.test.ts`); "a change of several steps is
built with allOrNone: outside shared/box-groups.ts, no function in client/ or shared/ calls more than one change of
the groups" (`test/client.tree.test.ts`); the check of an opened card's edge against the theme's border, with the type
checker through any name that holds the theme's colours (`themeBorders`, over every client file of the Boxes,
Connections and Scheduled runs screens' import graph, `importGraph` in `test/source-code.ts`), and L7's card line
check, which follows a piece, `cardLineColor` or the edges block's functions under any import name, a namespace import
or a const, a name that holds the stronger colours, and refuses them handed on, with each file's line taken from the
screens' import graphs
(`cardLineFindings` and `lineKinds`, `test/visuals.test.ts`); L6's label check, with the TypeScript checker, also
through shorthands and a More line's jump (`test/ui-texts.test.ts`); L3's radius check, with the type checker by the
declaration a radius stands for, also through the type scale's `px`; L10's type size check, with the type checker
through the type scale's `px` and the variables a size names (in a screen the text and field blocks' style types and
the import allowlist also refuse a size by hand, L10's test in `test/import-allowlist.test.ts`); L1's More check (a
More's lines found by type and handed only to `Facts`); L1's shape of the
panel and of a line; L4's account piece without a mark; L8's map node name; the check that a `WordSlot` hides its
sizers and that none of them can be pressed or focused, following the consts its sizers name (`test/look.test.ts`);
L9's check that only `ProjectMark` draws Paseo's `ProjectIcon` (under any import name, through a namespace or run-time
import of Paseo's UI module), and its checks of the mark's shape and of the places it stands, also the places that
name a project through `ProjectName` (`test/project-mark.test.ts`); L12's import allowlist, which follows each name a
client file takes through renamed, default and namespace imports, a namespace's members, re-exports and other client
files, and a member or destructured name of what `require()` and `import()` return, to its module, keeps
`Animated` to `client/soft.tsx`, the one home that moves a value (L11), and keeps a More line's measures to
`client/visuals.tsx` and a pill's and an account mark's to the building blocks, so a view sized as a More line
anywhere else is refused by its import (`test/import-allowlist.test.ts`); TH3's check
of the threads screen's registration in `index.client.tsx` (`test/sb-threads-view.test.ts`); the count of fixed
waits in the tests (`test/harness.test.ts`,
the forms it sees and misses in the comment of `fixedWaits`); N8's check that the wide row's and a More line's
horizontal padding are the named constants the layout test reads, never a literal, and its check that a service chip
does not shrink (`test/connections.layout.test.ts`); L1's shape of a jump line and its check that a More line is read
as the view model's spoken value, worked out once by `spokenLine` for the wide and the stacked line, and the screen's
checks of the header line and the columns (worked out once at the scale, the tab's width and the columns shown), N8's
third line, the phone's tile labels, search and title, and the unreadable tile (`test/connections.list.test.ts`);
N12's check of the screen and its notice (`test/connections.choice.test.ts`); the check that the tabs and the
overview read the box list through one hook, by its calls (`test/client.tree.test.ts`); the map node's check, the lines' check
(but its ban on SVG in `client/`, see "Still by pattern") and N11's check that `MapLines` keeps its `routesOnce` and
the screen never calls `routes` (`test/connections.map.test.ts`); L2's checks of the heads and of the summary line,
and L10's field height check, with the type checker through a style's spreads, both sides of a choice, a const and the
function that returns it, for a text field and the field blocks (`Field`, `SearchField`) and the view that holds one,
and L11's checks of its five places and that no part
that opens stands in a container with a gap (`test/look.test.ts`).
Also parsed: L5's checks of a line of the Boxes setup list and a Connections route line; L13's count of main buttons per card (the card an action stands in found as L22 finds it) and
its check of a button or switch built by hand; L15's time check, also over the shared code the client reaches; L18's
title check and L23's edge check, with the type checker; L22's check that every action stands in a card, following
consts, props and call sites (`test/look.test.ts`); L19's and L20's word checks and their checks of `LearnMore` and of
the screens that take `SaveLine`, and L21's placeholder check, with the type checker (`test/ui-texts.test.ts`).
These read their functions by `functionIn`, which also takes code in hand, and are shown to fail on a rule kept only
in a comment and replaced (`commentedOut` in `test/source-code.ts`): the screen's checks of the header line and the
columns, N8's third line, the phone and the unreadable tile (`test/connections.list.test.ts`), N12's check
(`test/connections.choice.test.ts`), the map node's check, the lines' check and N11's `routesOnce` check
(`test/connections.map.test.ts`) and L2's check (`test/look.test.ts`), and TH3's check of the registration
(`test/sb-threads-view.test.ts`).
L1's checks of More's panel and lines, L9's checks of the mark and its places, and the checks of a jump line and of a
More line's spoken value read their functions by `functionIn` from the file as it is; the checks with the type checker
(the card edge, L7's card line, L6's labels, L3's radius, L10's type size, L1's More check and L10's field height
check, which reads every client file through the program) and the others read whole files or the program; where one is
shown to fail on code of its own, that test is named in the last column.
Still by pattern, each to move to the parser when it is next changed, except where said: N7's searches for requests,
links and settings documents, N12's check of the view hook, "one home
per text: Add an account, the Claude accounts title and Services are each written once" (both
`test/client.tree.test.ts`) and the other layout and texts checks that read the screen's code (`component` in
`test/connections.fixtures.ts`; `test/connections.list.test.ts`, `test/connections.map.test.ts`,
`test/connections.choice.test.ts`); the lines' ban on SVG anywhere in `client/` (`test/client.tree.test.ts`), deliberately a search of the text, stricter than a parse: a comment or a string that
names SVG fails it too, and it stays so (L12's import allowlist also refuses SVG by its module and its elements); B13
and "the fixed reasons also used as log text are each written once in the sources" (`test/shipped.tree.test.ts`); B9,
B18, G7 (`test/client.tree.test.ts`) and the texts and layout checks (`test/boxes.view.test.ts`); L4's
three named pieces, L5's checks of a More line, a tile and the Claude account head, and the map card's count pill of
L8 (`test/look.test.ts`); the
one helper of the device settings (`test/device-settings.test.ts`); BM25's search of the shell scripts' lines for
`podman unshare` and `chown`, which finds the scripts that hand `PASEO_HOME` over (`test/box-mode-read-whole.test.ts`).
Most search a whole file for a name, so a comment or string only makes them fail; they miss a name reached another
way. One home for counting words is held by the lint rule `invariant/count-words`
([lint-rules/count-words.mjs](../../lint-rules/count-words.mjs)), the dialogs' one home for the limits (G1) by
`invariant/g1-limits` ([lint-rules/g1-limits.mjs](../../lint-rules/g1-limits.mjs)), no clock time on the daemon (C9)
by `invariant/c9-clock-time` ([lint-rules/c9-clock-time.mjs](../../lint-rules/c9-clock-time.mjs)), raw time only in
the real time adapter by `invariant/raw-time` ([lint-rules/raw-time.mjs](../../lint-rules/raw-time.mjs)), caps only
through `shared/capped.ts` (SB2, R1) by `invariant/sb2-r1-caps`
([lint-rules/sb2-r1-caps.mjs](../../lint-rules/sb2-r1-caps.mjs)) and the words the Claude accounts texts avoid by
`invariant/claude-accounts-words` ([lint-rules/claude-accounts-words.mjs](../../lint-rules/claude-accounts-words.mjs)),
all run by `npm run lint`.

**Covered by:**

- "N7: the read-only check fails on a screen that adds a request through another module's hook", "N7: the read-only
  check fails on a settings write anywhere in the tab's graph, not only in its own modules", "the Connections screen's
  layout checks read code, not text: a rule kept only in a comment and replaced fails each"
  (`test/connections.list.test.ts`)
- "N12's check of the screen reads code, not text: a rule kept only in a comment and replaced fails it"
  (`test/connections.choice.test.ts`)
- "the map node's check reads code, not text: a rule kept only in a comment and replaced fails it", "the lines' check
  reads code, not text: a rule kept only in a comment and replaced fails it" and "N11: the lines are worked out once
  per change of what they read: MapLines keeps its routesOnce across drawings and the screen never calls routes
  itself" (`test/connections.map.test.ts`)
- "D4: the save and reset check finds a save or reset however it is reached", "D4: the write and act check finds a
  function that writes and then closes or empties a field itself: origin/main's Add, Done, Move and Clear, the shapes
  a data-flow check let pass, an act beside the hook, and one chained on a write", "D5: the offer check finds the
  reviewer's shape, an offer taken with ! where there may be none, and a status compared with the literal invalid
  however written" (`test/settings-update.test.ts`)
- "L6: the label check cannot be passed by a placeholder, a spread, a reassigned let or an untyped object: each is a
  label it cannot follow" (`test/ui-texts.test.ts`)
- "L7: the card line check finds a card in Boxes or Connections without the strong line, and a card elsewhere with it"
  (`test/visuals.test.ts`)
- "L3: the radius check finds a hand-written radius on a card, a tile or a notice, however it is written", "L10: the
  type size check finds a text size or line height written by hand, however it is written", "L10: the field height
  check finds a text field whose height does not grow with its text, however its style is written", "L2's check reads
  code, not text: a rule kept only in a comment and replaced fails it, and so does reading again by hand beside a head
  that does not", "L1: the More check finds a More's lines drawn by hand or handed elsewhere",
  "a WordSlot's sizers are hidden on the web (aria-hidden), on iOS and on Android, and none of them can be pressed or
  focused", "L11: the gap check finds a SoftPart in a container that spaces its children with a gap"
  (`test/look.test.ts`)
- "N8: the chip check reads a name however it is quoted: a quoted flex or width inside the chip, a quoted flexShrink
  on it" (`test/connections.layout.test.ts`)
- "L9: the icon check finds ProjectIcon however it is reached: another file, a renamed import, the UI module as a
  namespace, at run time or re-exported, a use outside ProjectMark", "L9: Scheduled runs' More, Connections' routes
  and Agent Vault's projects name each project through ProjectName, so with its mark; a row of Scheduled runs and of the
  threads screen starts with its project's" (`test/project-mark.test.ts`)
- "L12: the import allowlist finds a name or module a screen may not use, however it is reached: renamed, by a
  namespace or its member, re-exported, through another client file, by require or import()", "L12: the import
  allowlist refuses SVG in every form: react-native-svg imported (for an element too), renamed, required or loaded,
  an intrinsic svg element", "L12: the import allowlist refuses a client file in no group", "L12: the import allowlist
  keeps Animated to client/soft.tsx, the one home that moves a value (L11): every form of a move or of Easing is
  refused in a screen and in another building block", "L12: a screen reaches no radius and no card line: the raw radii
  and the line colours are refused in every form, the edges block passes", "L10: in a screen, the allowlist or the
  type checker refuses each form of the L10 checks' self-tests but a field held by a view or a Pressable of a fixed
  height; a field's size or height set to undefined is let through", "L12: the import allowlist keeps the More
  line's, the pills' and the account mark's measures to the building blocks, in every form a view sized as a More line
  took", "L12: the import allowlist gives the More line's measures to client/visuals.tsx alone: another building block
  that sizes a view as a More line is refused, however it takes the name"
  (`test/import-allowlist.test.ts`)
- "TH3's check of the registration reads code, not text: a registration kept only in a comment and replaced fails it,
  and one written in another key order passes" (`test/sb-threads-view.test.ts`)
- "L6: the label check reads a literal given to titleCase or asWritten as written, follows a shorthand, and follows a
  More line's jump", "L6: the toggle check finds a toggle without expanded, an inverted one and one on another state"
  (`test/ui-texts.test.ts`)
- "L7: the strong tabs are the import graphs of the Boxes, Connections, Scheduled runs, Messages and threads screens:
  a file only they import is theirs, one both kinds import is shared", "the card line check finds the theme's border
  however it is written, and only the theme's" (`test/visuals.test.ts`)
- "the source checks read every script file in a folder, whatever its module kind", "the plugin's shipped code is
  every script file its package lists, in a folder or by name", "the plugin's shipped code takes a folder named
  without a trailing slash, and fails on an entry it cannot read" (`test/sources.test.ts`)
- "the regex check finds each shape, inside a group, a string or a template too, and passes the linear ones" and "the
  cost check finds a regex that costs more than linear time on a run it repeats, anchored at $ or not, before or after
  another atom, and passes the linear ones" (`test/regex-source.test.ts`)
- "a fixed sleep is counted whatever the timer runs, one whose time is named or measured is not, and code in a string
  or a comment is no sleep", "a polling loop is counted like a fixed sleep: any for, while or do with a call of
  setTimeout or a sleep helper inside, however it ends; until's own is not" (`test/harness.test.ts`)
