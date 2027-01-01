# Look

Code: `client/visuals.tsx`, `client/list.tsx`, `client/ui-texts.ts`, `client/shapes.ts`, `client/colors.ts`, `client/edges.ts`, `client/tab-projects.ts`, `client/type-scale.ts`, `client/words.tsx`, `client/motion.ts`, `client/soft.tsx`, `client/paseo-rows.tsx`, `client/settings-tabs.tsx`

One thing looks one way in every tab: the shared pieces of `client/visuals.tsx` and the one list of `client/list.tsx`
(L26) draw it, the numbers they share live in `client/shapes.ts`, the label casing in `client/ui-texts.ts`, the lines in `client/colors.ts` and the text sizes in
`client/type-scale.ts`. Most of these checks read the screens' code (`test/look.test.ts`); the radius, the
labels, the card lines, the project mark and the text sizes read it parsed. A size below is the one at
Paseo's default Interface size on the web (scale 1); what holds text is drawn at the Interface size (L10).

### L1

Every More is one panel (`Facts`): inside the card, under the faint line of a card's rows (L7), inset by the card's
padding, on the card's own fill (no fill of its own).
Each fact is a line at least `MORE_LINE` (44 px) high, with that same faint line between lines: the label in quiet
text in a column of `moreLabel` (`MORE_LABEL`, 150 px at scale 1), then the value, its pill and its action at the
line's right end. The Details row of `LearnMore` is at least as high.
A line that leads to another tab is one button (`FactLine`): read as its label, its value and the tab it opens (*Set up
by: An agent of Alpha. Delete it in Connections.
Open in Connections*), the raised surface while pressed (every text on it at 4.5:1 or more), and only a chevron at
its right end (`JumpChevron`), no jump words; a button that does something else keeps its words.
What such a line reads is worked out once per line by `spokenLine` (`client/ui-texts.ts`), the same wide and stacked,
the tab named by `openIn`.
A value drawn as a piece carries its words (`spoken`), which the type `Fact` needs wherever such a value has a jump, so
no line is read as the tab alone.
What the rows of a project's sheet open, what a box without a project opens in Boxes, what the rows of Queue open, what a schedule's row opens in
Scheduled runs and what *Everything works* opens in Messages draw it, and what *Settings* opens there stands line by line under its faint line (`Facts` without a fact); no tab draws
a More line of its own: no client file but `client/visuals.tsx` reaches `MORE_LINE`,
`MORE_LABEL`, `moreLabel` or another measure of a More line (L12), and in the Boxes, Queue, Files, Connections, Scheduled runs,
Messages and threads screens a More's lines, found by type, go only to `Facts`.

**Test:**

- "L1: every More is the one panel: inset by the card's padding, on the card's fill, the label in a MORE_LABEL column,
  lines MORE_LINE high with a hairline between"
- "L1: the More check finds a More's lines drawn by hand or handed elsewhere"
- "L1: no hand-drawn More line: every More panel in Boxes, Connections, Scheduled runs, Messages and the threads screen
  is a Facts"
- in `test/import-allowlist.test.ts`: "L12: the import allowlist keeps the More line's, the pills' and the account
  mark's measures to the building blocks, in every form a view sized as a More line took", "L12: the import allowlist
  gives the More line's measures to client/visuals.tsx alone: another building block that sizes a view as a More line
  is refused, however it takes the name"
- "L1: the Details row is at least as high as a More line (MORE_LINE, 44 px), as in the sheet, in every tab that has
  one"
- "L1: a More line that leads to another tab is pressed as a whole, read with its
  label, its value and the tab it opens, and shows only a chevron at its right end", "L1: a More line that leads to
  another tab says its label, its value and the tab it opens, wide and stacked alike", "L1: a More line whose value is a
  piece cannot lead to another tab without its spoken value: the type needs it"
- in `test/visuals.test.ts`: "L1: a pressed More line: in every Paseo theme each text on it reads at 4.5:1 or more on
  the raised surface it takes"

### L2

How old what a tab shows is, and the press that reads it again, stand in one place of it.
In the Overview that is the head of *Status*; *Resources* above it reads by itself and says in its own line when it can't (B45). In Claude accounts that of *Accounts*, which says how old the
oldest of their latest checks is.
In Boxes that is the head of its first section of boxes, *Projects* or a group, also where the setup stands above it
(whose head has *Copy Report*): at the head's right end *Updated …* and ↻, one press for both, read out as *Check Again* with how old the list is; while it is read, *Checking…* and a spinner in the
icon's place (`readAgainHead` in `client/read-again.ts`, drawn by the list's `Section`, L26).
While the box image is worked on, the list shown counts with when it was read, there as in the Overview's and
Connections' head (`boxListRead` in `client/box-state.ts`), and in Boxes *Working on the box image* stands after what
else the head says; *Checking…* and *Not everything could be read* stay (MT2, `duringImageWork` in
`client/boxes-view.ts`, B10).
In Messages, Scheduled runs and the threads screen it is the head of their first section, the same way; what there is to
count stands in that section's title.
In Resources it is the head of its one section; the screen reads by itself every 2 seconds (B45), so there it mostly tells that it does.
In Agent Vault it is the head of *Status*: a press reads all the tab asks the plugin for (the services, where the client
ID and secret are, and the proxy's CA) and runs a connection test that failed again, since what it found may have been
put right outside Paseo. A test that passed reads the services anew from Infisical too (`useConnectionTest` in
`client/connection-test.tsx`): the plugin's answer of the last minute can still name a failure that is over.
The summary line (`SummaryLine`, `client/visuals.tsx`), which stood above a tab's cards and which no screen draws now,
keeps its shape: the counts, *Updated …*, then *Refresh* right after it as a side button (L13), never a text link.
The words of both live in `SUMMARY_TEXTS` (`client/ui-texts.ts`).

**Test:**

- "L2's check reads code, not text: a rule kept only in a comment and replaced fails it, and so does reading again by
  hand beside a head that does not"
- "L2: Messages, Scheduled runs and the threads screen say how old they are and read again once, in the head of their
  first section, and nowhere else; the summary line, which no screen draws, keeps the counts, Updated, then Refresh as
  a side button"
- "L2: Boxes says how old it is and reads it again once, in the head of its first section, whichever that is, and
  nowhere else"
- "L2: Agent Vault says how old its services are and reads them again once, in the head of Status"

### L3

Every rectangular card, notice and the card in the middle of Connections has the radius `CARD_RADIUS` (8 px); a pill is
fully round (9999).
The raw radii live in `client/shapes.ts`, which only the building blocks reach (L12): a card, a notice and the card in
the middle take their edge from the edges block (`cardEdge`, `openEdge` in `client/edges.ts`), and a small shape a screen draws (a chip, a tick's box, a field's corners) its corners from its
`CORNERS`.
No radius in `client/` is written by hand: a small shape (a dot, a mark, a radio, a meter's track, a chip, a text field)
takes its radius by name from `SMALL_RADIUS`; a shape that grows with the text (an account's mark, a
radio's ring) takes the type scale's `px` of its named radius.
The track pills stand on (`Segments`) has half of one line of it as its radius (`PILL_TRACK`, 16 px at scale 1), so it is
round around one line and does not cut into its pills where it breaks into several.
The check follows a radius by the declaration it stands for, with the type checker (`CARD_RADIUS`, `SMALL_RADIUS.*`, `PILL_TRACK`,
9999, and `TypeScale.px` of one of them), through import names, consts, shorthands and props, never by its text. It
stays beside the allowlist: an import list cannot refuse a radius written as a number.

**Test:**

- "L3: the radius check finds a hand-written radius on a card or a notice, however it is written"
- "L3: every card, notice and the card in the middle of Connections has the one radius of 8; a pill keeps its own, small
  shapes are named"
- In `test/visuals.test.ts`: "L3, L7: the edges block gives each card the radius and line it had, in every Paseo theme
  and Interface size: 8 in the tab's line or an opened card's edge"
- In `test/import-allowlist.test.ts`: "L12: a screen reaches no radius and no card line: the raw radii and the line
  colours are refused in every form, the edges block passes"

### L4

Wherever an account's name stands its mark stands before it: as the mark of its row or line on the Claude accounts tab
(L26) and on the Connections page, in the same column as every other mark there, and else as the account piece
(`AccountPiece`): its mark, its name, then how it is used in quiet text: the fact *New agents get* in a project's sheet.
Its mark is the one the Connections page draws; no piece in `client/` is drawn with `mark` left out, null or undefined
(a piece without an account gets a null mark only from its data, as *No account*).
Limit: the choice of a project's account in its sheet is Paseo's `SettingsSelect`, which takes plain strings, so it shows the
account's name without its mark; so does a row's quiet line, which is text alone (*Always Studio*).

**Test:**

- "L4: an account's name stands with its mark: as a row's mark on the Claude accounts tab, and as the account piece in
  what a project's sheet says of its account"
- in `test/claude.view.test.ts`: "L4: each account's mark is the one the Connections tab draws: its title's initial, on
  the colour of its place in the list"
- in `test/boxes.view.test.ts`: "a project's Claude account: its own or the active one, with the latest 5-hour and
  weekly share as on the accounts tab"

### L5

On a page narrower than `PHONE_MAX` (600 px) a More line of the plugin's panel puts the text across the width,
then the pill at the left and the action at the right (a jump line's chevron stays
at the line's right end); no pill of these stands at a line's right end.
In a card of a dialog, which Paseo draws outside the page, the window's width says it (`DialogPage`), as in a project's
sheet.
The row of a list has its pill at the right at every width, before its button and its chevron (L26).
Pills inside Paseo's own settings rows (`SettingsRow`) are left to Paseo, which lays them out.

**Test:**

- "L5: on a phone a More line puts the pill at the left, under the text and before the action, never at the right end"
- "L5: the rows of a project's sheet take a phone's lines where the window is a phone's, as no page around a dialog says so"

### L6

Every button, toggle and jump label and every dialog's title is in Title Case, as Apple writes it (a dialog opens
only through `Dialog` in `client/visuals.tsx`, which draws Paseo's `Modal`, so its title is a prop the check reads),
and the check follows each to its text, also through a shorthand property, a name taken apart from an object, and into
a More line's jump (`FactJump.label`), a row's button (`RowAction.label`), a section head's (`HeadAction.label`) and the
verb of a dialog (`DialogButtons`' `confirm`); a literal given to `titleCase` or `asWritten` is checked as written; a label it cannot follow (a
template placeholder that is no text, a spread, a `let`, an object without a type) fails.
Every disclosure toggle says *Less* while open and *More*, or what it opens (*Choose*, *Details*), while
closed, in each screen: a `Button` with `expanded` (also on a negated state) and any choice between two disclosure words
without it; a choice on another state than the toggle's fails as one the check cannot follow. `LearnMore`'s words are
fixed (L19). A row of a list and a section that folds away need no such word: a chevron says it, and a screen reader
says whether it is open (L26).
State words stay in sentence case ("UI texts" in [CONTRIBUTING.md](../../CONTRIBUTING.md)).

**Test:**

- In `test/ui-texts.test.ts`: "L6: Title Case as Apple writes it: every word capitalised but a, an, the, and, or, of,
  in, on, to, for inside", "L6: the label check follows a label to its text through a view model's interface and a texts
  module, and finds sentence case", "L6: the label check cannot be passed by a placeholder, a spread, a reassigned let
  or an untyped object: each is a label it cannot follow", "L6: the label check reads a literal given to titleCase or
  asWritten as written, follows a shorthand, and follows a More line's jump", "L6: the label check follows a label
  taken apart from an object to that object's values, and one a piece hands on to where the piece is drawn", "L6: every button, toggle and jump label
  in client/ is in Title Case, and each can be followed to its text", "L6: the toggle check finds each toggle's open
  word: on its state and in a Paseo settings row", "L6: the toggle check finds a toggle without
  expanded, an inverted one and one on another state", "L6: every disclosure toggle says Less while open, checked in
  each screen"
- in `test/boxes.view.test.ts`: "B19: while a job runs its row's line says so with a spinner, its button keeps its word,
  and nothing can be started there"

### L7

A card's edge is the strong card line (`cardLineColor(colors, "strong")`) only in the tabs made of plugin cards alone
(Boxes, Queue, Connections, Scheduled runs, Messages), Box mode, the Files screen, the Snapshots screen, the threads screen and Resources; every plugin card elsewhere takes Paseo's border
as the plugin draws a line (`themeLineColor`).
That holds in a dark theme; in a light one both kinds are the strong line, also beside Paseo's pale cards (T2).
Inside a card, between its rows and the lines of what a row opens, stands one faint line (`cardDivider`,
`rowLineColor`), never stronger than the card's edge, so a card reads as one group: `faintLineColor`, and in a dark
theme beside Paseo's own cards the theme's border, which is the edge there and the line between the rows of Paseo's.
What stands in a card takes its line from the card itself (`CardLinesContext` in `client/visuals.tsx`), so no screen
hands on another.
A tab is its screen's import graph: a client file only the strong tabs' screens reach, however deep, is theirs (a new
file `boxes-screen.tsx` imports counts as Boxes), one only the other screens reach takes Paseo's border, and one both
reach is shared and takes the tab's line as its `lines` prop.
Screens take a card's line only through the building blocks: the card pieces (a `List` with the line as its `lines`),
and the edges block's `cardEdge` (the line as its second argument) and `openEdge` (an opened card's edge); the line between rows is the pieces' to draw. `cardDivider`, `cardLineColor`, `faintLineColor`,
`rowLineColor`, `openCardEdge`, `themeLineColor` and the stronger colours are for the blocks alone (L12), and a screen's quiet text is
`quietTextColor` or `mutedTextColor`.
A card piece, `cardLineColor` and the edges block's functions count under any import name, a namespace import or a
const that stands for them. The check stays beside the allowlist: a line named by a literal (`"strong"` in a tab of
Paseo's border) is no import.
The stronger colours' line, also through a name that holds them, and an opened card's edge are read only in a strong
tab; elsewhere the stronger colours handed on (an argument, a return, a property) are refused as untraceable.
No client file of the Boxes, Queue, Files, Connections, Scheduled runs, Messages, threads and Resources screens' import graph draws a card edge
in the theme's border by hand, found with the type checker through any name that holds the theme's colours (a prop
`colors`, a parameter `theme.colors` is passed to, a copy, a const, a shorthand).

**Test:**

- In `test/visuals.test.ts`: "L7: the card line check finds a card in Boxes or Connections without the strong line, and
  a card elsewhere with it", "L7: the strong tabs are the import graphs of the Boxes, Connections, Scheduled runs,
  Messages and threads screens: a file only they import is theirs, one both kinds import is shared", "L7: the strong
  card line only in Boxes, Connections, Scheduled runs, Messages and the threads screen, Paseo's border on the plugin's
  cards in every other tab", "the card line check finds the theme's border however it is written, and only the theme's",
  "the strong tabs draw no card edge in the theme's border by hand, in any client file they import", "L3, L7: the edges block gives each card the radius and line it had,
  in every Paseo theme and Interface size: 8 in the tab's line or an opened card's edge", "an opened card's edge: the text colour in a light theme, a light grey in a dark one; in every Paseo theme
  clearly stronger than a card's border", "in every Paseo theme a card's edge stands out more than the border, and the
  lines between its rows less than its edge", "L7: the line between a card's rows is there and never stronger than the
  card's edge, in every Paseo theme, in a tab of strong lines and beside Paseo's own cards"
- In `test/import-allowlist.test.ts`: "L12: a screen reaches no radius and no card line: the raw radii and the line
  colours are refused in every form, the edges block passes"

### L8

No head has a pill for its count: in a section of the plugin's one list (L26) and in a group of Connections' list the
count follows the title after a dot (*Clients · 4*), in the title's own quiet text. It is held to the title's last word
(`headCount` in `client/ui-texts.ts`), so where a long title breaks the number never stands alone on a line; without
anything under the title there is none.

**Test:**

- In `test/ui-texts.test.ts`: "L8: the number after a section's title never stands alone on a line: it is held to the
  title's last word, and without anything under it there is none"

### L9

A project's mark stands before its name in every list of the Boxes, Claude accounts, Connections and Scheduled runs tabs,
the threads screen and Resources that names a project: Connections' list and the lists of its picture, the rows of Boxes and Resources, the Claude
accounts tab's projects (also those its one row for all the others opens) and Agent Vault's projects (rows of the one
list, L26), and what a row of Scheduled runs opens (`ProjectName`, `client/visuals.tsx`).
It stands before the name in the head of the project's sheet too, larger (`PROJECT_MARK.head`), in the slot Paseo's
dialog has for an icon.
A row of Scheduled runs starts with the mark of its schedule's project, one of the threads screen with that of the
project its agent works in; the project's name follows in the row's quiet line.
One component draws it (`ProjectMark`, `client/visuals.tsx`), the only place Paseo's `ProjectIcon` is used: at
`PROJECT_MARK.size` (`client/shapes.ts`) at the type scale, found by the project's ID among the references
`useTabProjects` keeps beside the plain projects (`client/tab-projects.ts`), hidden from screen readers
(`accessibilityElementsHidden`, `importantForAccessibility="no-hide-descendants"`, `aria-hidden`), since the name stands
beside it and the icon's fallback initial would be read.
Without a reference its slot stays empty at the same size, so the names line up and a row never shifts.
On the Connections page its corner carries the state of the project's box as a dot (`BoxDot`), which takes no room; who
draws it reads the state aloud with the name.
It cuts no name: the row of a list (L26) and a line of Connections' list wrap theirs beside it and cut none.
The icon check reads code parsed, finds `ProjectIcon` under another import name, re-exported, through a namespace
import, a run-time `import()` or `require()` or an `export *` of Paseo's UI module, and outside `ProjectMark`.

**Test:**

- In `test/project-mark.test.ts`: "L9: Paseo's ProjectIcon is drawn only inside ProjectMark", "L9: the icon check finds
  ProjectIcon however it is reached: another file, a renamed import, the UI module as a namespace, at run time or
  re-exported, a use outside ProjectMark", "L9: ProjectMark is the project icon at its size, hidden from screen readers,
  in a slot of the same size with or without a reference", "L9: ProjectMark stands before a project's name in every
  list: Connections' list, a row of the one list, Boxes' rows, the Claude accounts tab's projects, Agent Vault's
  projects and ProjectName", "L9: Scheduled runs' More names its project through ProjectName, so with its mark; a row of
  Scheduled runs and of the threads screen starts with its project's", "L9: useTabProjects keeps each project's
  reference by its ID, outside the plain projects the view models read", "L9: the mark cuts no name: a row of the one
  list and a line of Connections' list break a long one into lines beside it"

### L10

The plugin's text is drawn in Paseo's own sizes and follows Paseo's Interface size (Settings > Appearance), as Paseo's
own does: one type scale (`typeScale` in `client/type-scale.ts`) reads Paseo's sizes from the theme (`theme.fontSize`,
which Paseo before 0.21 does not give): small text is Paseo's `sm` (12 at 14), a row's text `base` (14), a tab's title
and a big number `4xl` (26, Paseo's own titles), a command to copy `code` (12, which follows Paseo's Code size
alone, 9 to 22, not the Interface size, with a line height of 1.5 times it, Paseo's own factor).
Its base, kept within Paseo's range (10 to 21), scales the rest by it over 14, each rounded as Paseo rounds its own
(`Math.round(X * base / 14)`): the line heights (small 18, base 20, title and number 32), which Paseo hands plugins
not, the letter of an account's mark (10, sized to its mark as Paseo sizes a project icon's letter), and `px` of any
other size. A size Paseo does not give, or gives as no positive number, is Paseo's default at that base; a size
beyond Paseo's range of it is kept at its end. Without sizes every size is the one at 14 (the code's 12/18).
Every `fontSize` and `lineHeight` in `client/` comes from the scale, never a number or one of the old fixed sizes
(`SMALL`, `BASE`, `TITLE`, `NUMBER` and their line heights, gone from `client/visuals.tsx`); a number stands only as the
one argument of the scale's `px`, and a `fontSize` never holds `px`: a text size is one of Paseo's, named by the scale.
The pieces and screens read the scale from the theme they are given, so they redraw at a new size.
Screens never reach the scale (the import allowlist, L12, refuses `client/type-scale.ts`, react-native's `Text` and
Paseo's `TextInput` to them): they draw text and text fields through the blocks in `client/words.tsx`. `Words` names a
size and a line of the scale (`size="small" line="small"`; without `line` no line height, as before; `size="code"` in
the code font, L24), `Field` and `SearchField` take their text size and height from the
scale, and `grow` hands a screen and its layouts only the sizes that grow with text (`px` and the factor), not the text
sizes. Their style types refuse a `fontSize`, a `lineHeight` (and `Words`' the keys of L24) and a field's `height`,
`minHeight` or `maxHeight`, so the
type checker refuses a size written by hand in a screen in every form; a key set to undefined, which these types let
through, changes nothing, as the block's own keys stand over the caller's style. The two pattern checks stay: a screen
can still hold a field in a view or a Pressable of its own height (an animated text is refused to it, as `Animated` is
`client/soft.tsx`'s alone, L12), and a block is not refused.
What holds text grows with it: a button's height, an account's and a project's mark, a radio's ring, a
dialog's icon, the height of every text field and of the view that holds it (the search field, the Boxes dialogs'
fields), the width from which a notice's jump wraps under its sentence, a dialog field's least
width, the chevron's column, a list row's mark, chevron and widest text (L26) and the columns of the Connections page
(N8); paddings, gaps, lanes, hairlines and card radii stay.
A field of several lines (`lines`) is as high as so many of the scale's lines, and scrolls inside.
Where touch leads a text field and the search field are at least as high as what a finger hits (44, `TARGET`).

**Test:**

- In `test/type-scale.test.ts`: "L10: without Paseo's sizes, or with sizes it cannot read, every size is Paseo's default
  on the web", "L10: at Paseo's default Interface size on the web (base 14) every text size is Paseo's own: sm, base,
  4xl, code", "L10: for every Interface size Paseo offers (base 10 to 21), every text size is Paseo's own and every other
  size Paseo's rounding of its default", "L10: the scale reads each of Paseo's sizes: one it cannot read is its default
  at the base, the code's Paseo's default", "L10: code follows Paseo's Code size (9 to 22) apart from the Interface
  size, its line height grown with it, never below its size", "L10: an Interface size outside Paseo's range clamps to its end,
  and so does each of Paseo's sizes", "L10: at every Interface size Paseo offers, a text's named size and line are the
  scale's, a text without a line has no line height, and code is in the code font", "L10: at every Interface size Paseo offers, a text field's height and the
  search field's grow with its text, at the scale's base size, and are 44 or more where a finger presses them", "L10: a
  text field's style keeps the scale's text size
  and height and the block's border over its caller's style, also where that style sets them to undefined"
- in `test/import-allowlist.test.ts`: "L10: in a screen, the allowlist or the type checker refuses each form of the L10
  checks' self-tests but a field held by a view or a Pressable of a fixed height; a field's size or height set to
  undefined is let through"
- in `test/look.test.ts`: "L10: the type size check finds a text size or line height written by hand, however it is
  written", "L10: every text size and line height in client/ comes from the type scale of Paseo's Interface size, and
  the old fixed sizes are gone", "L10: the field height check finds a text field whose height does not grow with its
  text, however its style is written", "L10: every text field in client/ grows with its text: its height and its
  holder's come from the type scale"

### L11

These move softly, nothing else: what a row of a list or a section's info sign opens and a section of lists that folds
away (`client/list.tsx`: a box's row, the setup's last one, an own group of the Boxes tab, a schedule's row, *Settings*
in Messages, the threads screen's sections), what needs a look under the head of the Connections page, and what a row of
the Agent Vault tab's settings opens and More settings under its form. Dialogs, the sheet and the settings under a host's row
(L30) change at once.
Apart from these, the dots on the lines of the Resources screen move for as long as a box works (B45): they run in the
frame's own page (N12), change no place of anything, and stand under Reduce Motion.
One home moves a value: `client/soft.tsx` (`SoftPart` for a part that opens and closes, `useGlide` for a value between
0 and 1), the only file the import allowlist (L12) lets take `Animated`,
hands `Animated.timing` the length and curve of `client/motion.ts`: 250 ms, eased out as `Easing.out(Easing.cubic)`,
only height and opacity, never on the native driver. Under the system's Reduce Motion every move takes 0 ms
(`AccessibilityInfo`, read once for every user and followed on a change).
The open or closed state flips at once; only the drawing follows. A move ends exactly at its target, and at rest a part
is drawn as without a move: open with no height or opacity set, closed not drawn at all. A second click during a move
turns it back from where it stands, at the same speed. The opened height is the content's own, measured, so it follows
the Interface size (L10). A part on its way closed is neither reached nor read (hidden on iOS, Android and the web).
No `SoftPart` stands in a container that spaces its children with a gap: the spacing above a part is inside it, so
closing ends without a jump and nothing above the part moves.

**Test:**

- In `test/motion.test.ts`: "L11: the move's length and curve come from one place: 250 ms, eased out as
  Easing.out(Easing.cubic)", "L11: under Reduce Motion every move takes 0 ms and stands at its target at once", "L11: a
  move ends exactly at its target, and a part at rest is drawn as without a move: open free, closed not there", "L11: a
  second click during a move turns it back from where it stands, at the same speed, and it ends at its target"
- in `test/look.test.ts`: "L11: client/soft.tsx moves a value by one Animated.timing, with client/motion.ts's length
  and curve, and Reduce Motion turns it off", "L11: what a list's row opens, and a section that folds away, open and
  close as a SoftPart, not at once", "L11: what needs a look opens and closes softly under the Connections page's head;
  no tab has a folding section of its own, Scheduled runs, Messages and the threads screen take the list's", "L11: the
  Agent Vault tab's settings, and More settings under its form while not connected, open and close as a SoftPart, not at
  once", "L11: the gap check finds a SoftPart in a container that spaces its children with a gap", "L11: no SoftPart
  stands in a container with a gap, so closing ends without a jump: the spacing is inside the part"

### L12

Each file of `client/` is in exactly one group: building blocks (the display modules: the shared pieces, the words made
for display and the raw values of shape, type size, colour and motion), state modules (the modules that read or write
the raw status and settings documents and hold what a tab keeps) or screens and view models (the rest); a file in no
group fails.
Each group uses only the modules and, per module, the names listed for it (also from `react-native` and Paseo's UI
module), however a name is taken: renamed, by default, as a namespace or its member, re-exported, through another
client file, or from what `require()` or `import()` returns, as a member or destructured (in place, through a variable
set from it, or in the callback of `import().then`). A value handed on under a name of its own (`const P = Path`) is
counted at the file that imports it. No group may use `react-native-svg` or an intrinsic element (`<svg>`,
`<path>`): the client draws with plain views. A name can have one home inside its group: `Animated` only in
`client/soft.tsx` (L11), so no screen and no other building block starts a move; Paseo's settings rows only in
`client/paseo-rows.tsx` (L29); React's `Component` only in `client/settings-tabs.tsx` (L30); React Native's `Easing` is listed for
no group. The lists hold today's imports; narrowing them is how a screen loses a raw value. Screens reach no radius and
no card line (L3, L7): not `CARD_RADIUS`, `SMALL_RADIUS`, `cardLineColor`, `faintLineColor`,
`openCardEdge`, `themeLineColor` or `strongerColors`, only the edges block without its `cardDivider`, `quietTextColor`
and `mutedTextColor` (T2). A button's, a choice's, a pill's and the
switch's colours and sizes (`buttonColors`, `selectionColors`, `segmentTrack`, `pillColors`, `switchColors`, `BUTTON`,
`BUTTON_HEIGHT`, `SWITCH`, `controlSizing`) are the building blocks' alone (L13, L14, L16, L17), and so are a row's
measures and the least height of what a press hits (`ROW`, `TARGET`, L26); React Native's `Switch` is listed for no
group (L16).
The measures of a More line (`MORE_LINE`, `MORE_LABEL`, `moreLabel`, `MORE_GAP`, `MORE_CHEVRON`, `MORE_BLEED`) are
`client/visuals.tsx`'s alone, not even another building block's; a pill's colours (`pillColors`) and an account's mark
(`markColors`, `ACCOUNT_MARK`) are the building blocks' alone. A screen draws them as `Facts`, `StatusPill`,
`ToneIcon` (a state's icon in its pill's colour), `AccountMark` or `AccountPiece`, and takes an account's line as
`accountLineColor`.
The raw status of a route, a Claude account, a box and its image, the Agent Vault connection's last test, the setup
lines and the Messages switch (the fields of the RPC answers and documents its state comes from, `RAW_FIELDS`) is read
only in that thing's state modules, however the field is read: a member, a literal key, a
destructured name, and any field for a key that is no literal or a rest element. A home can be one function of a file.
The one exception to drawing with plain views are the curves of the Connections page and of Resources in Paseo's
`HtmlFrame`: they stand with their reason in [connections.md](connections.md) (N12), not here.

**Test:**

- In `test/import-allowlist.test.ts`: "L12: every client file is in exactly one group of the import allowlist", "L12:
  the import allowlist refuses a client file in no group", "L12: every client file uses only the modules and names its
  group's allowlist names, and none draws with SVG", "L12: the import allowlist finds a name or module a screen may not
  use, however it is reached: renamed, by a namespace or its member, re-exported, through another client file, by
  require or import()", "L12: the import allowlist refuses SVG in every form: react-native-svg imported (for an element
  too), renamed, required or loaded, an intrinsic svg element", "L12: the import allowlist keeps Animated to
  client/soft.tsx, the one home that moves a value (L11): every form of a move or of Easing is refused in a screen and
  in another building block", "L12: a screen reaches no radius and no card line: the raw radii and the line colours are
  refused in every form, the edges block passes", "L12: the import allowlist keeps the More line's, the pills' and the
  account mark's measures to the building blocks, in every form a view sized as a More line took", "L12: the import
  allowlist gives the More line's measures to client/visuals.tsx alone: another building block that sizes a view as a
  More line is refused, however it takes the name", "L12: the raw status of a route, a Claude account, a box and its
  image, the Agent Vault connection's last test, the setup lines and the Messages switch is read only in the thing's
  state module", "L12: a client file that reads the raw status of a route, a Claude account, a box, the connection test,
  the setup lines or the Messages switch outside the thing's state module is refused, however the field is read; other
  fields and look-alikes pass", "L12: a
  home of a raw field that is one function lets that function read it and refuses every other in its file", "L12: the
  import allowlist keeps a button's, a choice's and a pill's colours, a button's height and a row's measures to the
  building blocks, and react-native's Switch to no group, in every form"

### L13

Every button of the plugin is a `Button` (`client/visuals.tsx`) of one of two kinds or the one exception
(`ButtonKind`, `client/colors.ts`): *main*, filled in Paseo's accent, for the one thing to do next, at most one in a
card; *side*, filled grey as Paseo's own quiet buttons, for every other action (Start, Stop, Refresh, More, and a delete
entry too: the confirmation says the danger); *delete*, filled red, only for the button that confirms a deletion. It has
one of two sizes, as Paseo's own (`ButtonSize`, `client/shapes.ts`): *small* in the row of a list and in what a row
opens, *normal* everywhere else. A settings row
that takes something away for good (an account, the stored client ID and secret, the lists of removed projects, a
settings document that can't be read) is `RemoveRow` (`client/remove-row.tsx`): its button (*Remove…*, *Delete…*,
*Clean Up…*, *Reset…*) only opens a dialog that names the thing, says what goes and, where agents have it, what that
means for running ones, and writes from its red button alone. A button's kind
is written as a literal, so a check can count the main ones per card (the cards of L22): none is drawn once per item of
a list, no card holds two, and a function that draws one outside a card of its own counts as a main one in the card it
is drawn in (so it is never drawn per item, twice in one card, or beside another main one). A `List` holds one at most,
that of the row it names (L26), and the end of a dialog, `DialogButtons` (*Cancel*, then the verb), counts as the
dialog's. Where a line has several buttons that move it (the dialog that orders
the Claude accounts), each is an `IconButton`, only its icon, with the whole deed and its thing read aloud, and the lines
are the list's `PlaceList`. No `Text` takes a press: what opens outside Paseo because it is the thing to do there (a box's preview, the
page that says how a step is done) is a button too, with ↗ after its word and read as a link (`outside`); what only
tells more is *Learn More* (L19). No `Pressable` outside `client/visuals.tsx` and `client/list.tsx` takes
the role *button* or *switch* (or a role the check cannot read): a button is `Button`, a switch `Toggle`, and what
opens something a row or a section's head of the list (L26). Paseo's own `SettingsAction` stands nowhere (L29), since it
draws its button with an edge and the plugin's are filled: a row of Paseo's takes a `Button`. One whole row that opens what it names is named and keeps the button role for a
screen reader: a line of Connections' list (`Line` in `client/connections-picks.tsx`, its least height from
`usePressHeight`). Every button is at least as high as Paseo's own at its size (`BUTTON_HEIGHT` in `client/shapes.ts`):
*normal* 44 touch-sized and 32 pointer-sized, as Paseo's `SettingsAction`, *small* 32 and 28, sized as Paseo sizes its
controls (`controlSizing`: touch-sized in a window narrower than 600 or where touch is the primary input). A least
height, as Paseo's, so a label at a large Interface size still fits. What a press hits is at least 44 touch-sized and 24
pointer-sized (`TARGET`), also where less is drawn: that room is the pressable's own height, which the web hits too
(`hitSlop` does nothing there), and takes none in the layout. So it is with the switch (`Toggle`), a segment
(`Segments`) and the head of a list's section: padding of their own, which their margin takes
back, never a `hitSlop`. Where the
head's room reaches over the card under it, it lies above that card, so it is hit there too.
A red button takes no press in its first half second (`usePress`): it may come up right under the press that asks, and
the second press of a double click must not answer the question.

**Test:**

- In `test/look.test.ts`: "L13: the button check finds a kind it cannot count, a spread, a main button per item or
  twice in a card (and lets one in each of two cards of a function pass), and a text link by hand, however the button
  is named", "L13: every button of the client is a main, a side or the delete confirmation, at most one main in a card
  and none per item, and no text link by hand", "L13: every button is at least as high as Paseo's own at its size, and
  what a press hits at least 44 touch-sized and 24 pointer-sized, read from client/shapes.ts", "L13: the hand-made button
  check finds a pressable with the button or switch role outside visuals.tsx, under any name or with a role it cannot read,
  and lets other roles pass", "L13: no button or switch of the client is a pressable built by hand: Button, Toggle and
  the list draw them, and only the named rows and chips take the button role", "L13: the Agent Vault tab has one main
  button at a time: the form's in every state of it, and connected the status row's while something is wrong, or Save
  while something typed is not saved"
- In `test/honest-actions.tree.test.ts`: "L13: a settings row that takes something away for good asks first: no
  SettingsAction of the client says so itself, only RemoveRow, whose write runs from its dialog's red button alone"
- In `test/visuals.test.ts`: "L13: the second press of a double click on what asks answers nothing: a red button takes
  none in its first half second, every other one at once", "L13: what a press hits of the switch, of a segment and of a section's head is room
  of its own, at least 44 touch-sized and 24 pointer-sized, never a hitSlop, takes none in the layout and lies above the
  card under it",
  "F7: in every Paseo theme, light and dark, a disabled button's label reads at 4.5:1 or more on its fill, and it is
  drawn without fading", "in every Paseo theme a grey button shows as one by its fill: it
  stands out from the page, a card and a row under the mouse"

### L14

A choice among a few is drawn by a block, never by a screen: a row of segments is `Segments` (Paseo's segmented control: the chosen one a light
pill on the grey track). A choice in a whole settings row is Paseo's own `SettingsSelect` (a project's sheet,
Messages, Claude accounts); `Segments` stands only where none fits: as the tabs of the settings page (L30), above the list
of the Connections page and above the hosts of the Resources screen, since Paseo hands plugins no bare segmented control. Their colours come from `selectionColors` and `segmentTrack`
(`client/colors.ts`), their
words read at 4.5:1. No `Pressable` outside `client/visuals.tsx` takes the theme's text colour or accent as its fill or
edge, however the colour is reached (read with the type checker, as the card line check of L7).

**Test:**

- In `test/visuals.test.ts`: "F8: in every Paseo theme
  a chosen segment is a light pill on the grey track, as Paseo's segmented control, its word at 4.5:1 and the others'
  on the track"
- In `test/look.test.ts`: "L14: the fill check finds a pressable filled by hand with the theme's text colour or accent,
  however the colour is reached, and lets the blocks and other colours pass", "L14: no pressable of the client is
  filled by hand with the theme's text colour or accent: a choice is Segments, a filled button is Button"

### L15

Every clock time and date of the client is written by `client/clock.ts`, in the device's language and the reader's
zone (12 or 24 hours as the device writes them), each format made once, not per call. No other client file uses a
`Date`'s `toLocaleTimeString`, `toLocaleDateString` or `toLocaleString`, or `Intl.DateTimeFormat`, however it is
reached (called, held, renamed, destructured, by a string key, through `prototype`; read with the type checker); a
number's `toLocaleString` passes. No client file builds a clock time by hand from a `Date`'s parts (`getHours`,
`getMinutes`, `getUTC…` and the like); the files of `shared/` the client reaches are read too, and there a part is
refused where it is written into a text (a template, `String()`, `.padStart`, `.toString`), so a date the client
shows is never written by shared code (the daemon writes the token's day, `server/claude-usage.ts`).

**Test:**

- In `test/claude.view.test.ts`: "F5: the clock writes 12 or 24 hours as the device's language does, and the client's
  clock is the device's"
- In `test/look.test.ts`: "L15: the time check finds a date or clock time written outside clock.ts, however it is
  reached, and lets a number's toLocaleString pass", "L15: every date and clock time of the client is written by
  client/clock.ts, nowhere else"

### L16

A switch is Paseo's `SettingsSwitch` where a whole settings row fits (Claude accounts); at the right end of a list's row
(Messages, Scheduled runs) and in a line of the plugin's own it is `Toggle` (`client/visuals.tsx`), the plugin's one
switch, drawn as Paseo's: its sizes `SWITCH`
(`client/shapes.ts`, Paseo's touch and pointer switch), its colours `switchColors` (on, the accent track with the
thumb reading on it at 4.5:1; off, a white thumb on a grey track that shows on a card). Paseo hands plugins no bare
switch (its `Toggle` is for the composer only). React Native's `Switch` is listed for no group (L12).

**Test:**

- In `test/visuals.test.ts`: "F6: the plugin's one switch is sized as Paseo's and drawn by Toggle alone: on, the thumb
  reads on the accent track at 4.5:1; off, a white thumb on a grey track that shows on a card, in every Paseo theme"

### L17

A pill says a state with one word of one list, `PILL_WORDS` (`client/ui-texts.ts`), in sentence case: `StatusPill`,
a list row's pill and every view's pill take its type, `PillWord`, never a `string`, so a word outside the list does not
compile. What is fine has no pill. A pill says one of eleven words: *Active*, *Needs a look*, *Not set up*, *At
limit*, *Not working*, *Blocked*, *Off*, *Busy*, *Archived*, *Checking*, *Not checked*. Whatever doesn't work says *Not
working*. The Overview repeats the word of each tab.
A pill of every tone is a tint of its colour without an edge, 22 px high at scale 1, and reads at 4.5:1 on its fill in
every Paseo theme, light and dark (`pillColors`); in a light theme the muted one reads at 7:1, as all quiet text (T2).
Every text of the client writes "…", never three dots, and its plurals out ("3 services", "1 service"), never "(s)".

**Test:**

- In `test/ui-texts.test.ts`: "F16: a pill says one of eleven words, in sentence case; what is fine has none, and
  whatever doesn't work says Not working", "F16: every pill takes its word from the list: a word outside
  it, or any string, does not compile in StatusPill, a list row's pill or a view's pill", "F17: the text check finds three dots
  and a plural in brackets in a literal, a template and JSX text, never in code", "F17: no text of the client writes
  three dots or a plural in brackets: the ellipsis and the plural written out"
- In `test/visuals.test.ts`: "L17: no tone gives a pill an edge: muted, pending and active pills are a tint of their own
  colour too, each with its own icon", "F7: in every Paseo theme, light and dark, a pill of every tone reads at 4.5:1 or more on
  its own fill"
- In `test/overview.view.test.ts`: "F23: with everything there the overview names no next step, also with Claude accounts
  and Messages off, and no pill for what is fine"

### L18

No settings tab and no screen draws a page title: the bar of tabs names the tab (L30), and Paseo writes a screen's title over it (the threads
screen's, in its main window). A sentence that says what the tab or the screen is for is the first sentence of its first
card (Messages while it is a form), or of the card behind the info sign of its first section (Messages, Scheduled runs,
the threads screen, Resources). No text of the client outside `client/visuals.tsx` is at the title size (`"title"` where a text
size or line goes, or `TypeScale.title`/`titleLine` read), and no screen takes `ScreenTitle`, the one text at that size.

**Test:**

- In `test/look.test.ts`: "L18: the title check finds text at the title size outside visuals.tsx, however it is
  written, and lets a title prop pass", "L18: no tab or screen draws a page title: no text of the client outside
  visuals.tsx is at the title size, and none takes ScreenTitle"

### L19

`LearnMore` (`client/visuals.tsx`) has two forms, and no other text of the client says their words: with `href` and
`about` it is Paseo's `ExternalLink` *Learn More* with ↗, a link out of Paseo; with children it is a *Details* row that
opens them in place (*Details* closed, *Less* open), read with what it is `about` where several stand on one screen, as
at each value of the form that connects Agent Vault. The words stand once, in `DISCLOSURE_TEXTS`
(`client/ui-texts.ts`).

**Test:**

- In `test/ui-texts.test.ts`: "L19: the word check finds Learn More and Details as a label in a literal, a template and
  JSX text, and lets other texts pass", "L19: Learn More and Details stand only in DISCLOSURE_TEXTS: no other text of the
  client says them, LearnMore says them"

### L20

Typed values are saved from one save line, `SaveLine` (`client/visuals.tsx`), which is there only while something typed is
not saved: Paseo's settings row saying *Not saved yet* and which fields, with *Discard* as a side button and *Save* as
the main one, at the end of the fields it saves, never between other cards. Once saved or discarded it is gone, which
says that it is done, and the plugin's own card (`AttentionCard`) keeps no line for it. Its words stand once, in
`SAVE_TEXTS` (`client/ui-texts.ts`); Agent Vault (the last row of its settings), Claude accounts (an opened account and
the gateway) and the typed values among Messages' *Settings* take it.

**Test:**

- In `test/visuals.test.ts`: "L20: the save line stands only while something is not saved, with Save and Discard, and
  leaves no empty row in the plugin's card"
- In `test/ui-texts.test.ts`: "L20: the save word check finds Saved, Not saved yet and the old words in a literal, a
  template and JSX text, and lets other texts pass", "L20: one save line says whether typed values are saved: its
  words stand only in SAVE_TEXTS, and Agent Vault, Claude and Messages take SaveLine"

### L21

Every placeholder of a text field reads as an example: *e.g.* and the example, short enough to show whole in Paseo's
input basis of 240 px (a UUID as "e.g. 2f9c41d0-1b7e-…"). The check follows a placeholder to its text through the
texts modules and the view models, and one a piece hands on (`WideField` of the Claude accounts tab) to where that piece
is drawn.

**Test:**

- In `test/ui-texts.test.ts`: "L21: the placeholder check follows a placeholder to its text through a texts module and
  a view model, and one a piece hands on to where the piece is drawn, and finds one without e.g.", "L21: every
  placeholder of a text field in client/ reads as an example: e.g. and the example"

### L22

Every action of the client (a `Button`) stands in a card: an `AttentionCard`, a `List` with what its rows open
(`RowMore`), a More panel's `Facts`, the `SummaryLine` (a line of its own above the cards), a `Dialog`,
or a view framed by `cardEdge` or `openEdge` (`client/edges.ts`). The check follows an action's
place through the code: up its JSX parents, through a const that holds it, through the function it stands in to each
place that function is drawn, and into a component it is handed to as a prop or as children, to where that component
draws it. What a press does for a whole section of lists stands in that section's head, which is no `Button` (L26).

**Test:**

- In `test/look.test.ts`: "L22: the card check finds an action no card holds, however it reaches its place, and lets
  one in a card pass", "L22: every action of the client stands in a card"

### L23

No card has an edge in a state's colour: colour stands in pills, and in a list's row in its mark, its state word, what
asks for a look and the note under it (L26). No `border…Color` of the client reads one of Paseo's `status…` colours,
however it is reached; `AttentionCard` takes no tone. A text field is no card: `Field`
(`client/words.tsx`) draws its edge in the danger colour while its value is wrong, as Paseo's own inputs do, and is
named and left out.

**Test:**

- In `test/look.test.ts`: "L23: the edge check finds an edge in a state's colour, however the colour is reached, and
  lets a fill and the card line pass", "L23: no card of the client has an edge in a state's colour: AttentionCard takes
  no tone, colour stands only in pills"

### L24

A text's look beside its size (its weight, its font, capitals, an underline) is set by the building blocks alone
(`client/visuals.tsx`, `client/words.tsx`), never by a screen: a screen names a weight to `Words` by Paseo's names
(`weight="semibold"`, `WEIGHTS` in `client/type-scale.ts`: `normal`, `medium` for a tab's title as Paseo's own titles,
`semibold` for a row's name and a section's title, `bold` for a big number), `caps` for a column's title, and `size="code"` for a command to copy, in Paseo's code font
(`codeFont`: Paseo's list of monospaced fonts on the web, Menlo on iOS, `monospace` on Android). Paseo hands plugins
neither its weights nor its fonts (`theme.fontWeight`, `theme.fontFamily`), so these stand once in
`client/type-scale.ts`, as Paseo's. `Words`' style type refuses `fontWeight`, `fontFamily`, `letterSpacing` and
`textTransform`; in the building blocks a weight is one of `WEIGHTS` and a font the code font of `textOf`, never a
literal of their own.

**Test:**

- In `test/look.test.ts`: "L24: the text look check finds a weight, a font or another look of a text set by hand,
  however it is written", "L24: no screen sets a text's weight, font or look of its own: only the building blocks do,
  from Paseo's names"
- in `test/boxes.view.test.ts`: "L24: the dialog for the box's other devices draws its two commands at the code size, to
  select, word for word as they are run and copied, each under its label once they cover several addresses"

### L25

A screen names what is missing, and only what the reader finds. What the Agent Vault connection lacks is told from the
settings as saved (`connectionState` in `client/connection-state.ts`), never from the service list read before them.
While anything the connection test reads is missing or wrong there (`testProblems` in `shared/settings.ts`, which the
test's own first step takes too) the tab shows the form that asks for it and nothing else (`asksToConnect`); once it is
there the tab shows how the connection is, the projects and the settings, whatever Infisical answers. What can only fail
does not try: *Connect* waits until all five values are there, and its row names those that are not (`connectLacks`);
*Test* waits while something typed is not saved, as it reads the saved values, and the status row says so. A new client
ID and secret drop the last test's result, which was for the ones before, and that of a test still running
(`forgetTest`, `testBegins`); a failed test is over once the services read after it show that what failed works again
(`outlived`). The address of a page of the project,
pasted as the URL or the project ID, fills in both (`projectAddress`), and any other text stays as typed. A proxy or gateway at an address that leads each computer to itself (`onlyHere` in `shared/settings.ts`:
`localhost`, the loopback, no address) counts as none, as no box reaches it: the form says so at its field, also of a
saved one before any press (`savedProblem`), a start names it, and the saved value stays. Where the proxy's name leads
to such an address, in box mode to any of this computer's, the connection test fails with that (`own-address`), and the
status row offers the address, not another try; a name nobody can look up says nothing. What says *Checking* is being checked: the service
list is asked for again until Infisical has answered, also while the one from before or an error is shown (`waiting` in the plugin's
answer, `useCatalog` in `client/service-list.ts`); a read that failed just before is that answer, so the asking ends.
A list read with other settings than those saved now counts as none there (`listFor`; the plugin's answer names them, `readWith`),
as after a save in another open app, of which this one hears only by the settings: it says neither *Connected* nor which
address failed, but *Checking* (or what those saved now lack), and is asked for again until it was read with those. A screen that shows or offers its
services (Messages, Connections, the projects on the Agent Vault tab, a workspace's panel) counts it as still being read
then (`useServices` in `client/services.ts`). On the Overview, settings that can't be read are not told as missing: the Agent Vault row
says so when the plugin started with them (one that runs goes on with
those it had, so its word holds), the Claude row always. The services of the list are known
only once Infisical gave one (`listedServices`), so before that no service counts as gone. A project counts as removed
only while Paseo's own list, read, does not hold it (`goneProjects` in `client/removed-projects.ts`). A row that leads
to a tab names the state and the tab, never a control on it (`vaultPart` in `client/overview-view.ts`).

**Test:**

- In `test/infisical-address.test.ts`: "B299: a pasted address of an Agent Vault project gives its Infisical and its
  project ID, with or without the organization, whatever page, query or fragment follows", "B299: any other text stays as
  typed: another product's project, plain http elsewhere, a user name in it, an ID half typed, a path before the project,
  no address"
- In `test/connection-state.test.ts`: "the status names what the saved settings lack, not what the service list read
  before them says: with the client ID and secret stored only the proxy URL is left, and with that saved too it is set
  up", "F20: the tab shows the form exactly while the connection test could only fail for what the settings lack; a
  failure to read the services or a wrong address for Git does not bring it back", "Connect waits and names what is still
  empty; blanks count as empty", "one state of the Agent Vault connection: for any settings, service list and last test,
  the Overview's pill and the tab's status row agree, and neither says it works after a failed test", "a failed test is
  over once the services were read after it, as far as that read proves it: an outage, the project, the identity's
  services; never the client ID and secret, as the plugin reads with the login it holds, nor the proxy or a session", "a
  new client ID and secret drop the last test's result, and that of a test still running, as it was for the ones before
  though no setting shows it", "the services of the list Infisical gave: an answer of the plugin before Infisical's first
  one is no empty list", "L25: after a save in another app, a service list the plugin read with the settings before says
  neither Connected nor which address failed: the connection is Checking, and the list is asked for until it was read
  with those saved now", "B296: a saved proxy at localhost shows as not set up, with the reason at its field until it is
  edited, and stays as saved", "B296: a proxy that answers at an address of this computer is put right by its address,
  also once it has answered before"
- In `test/units.test.ts`: "B296: a proxy at localhost, 127.0.0.1 or [::1] is refused, as no box reaches it"
- In `test/claude.model.test.ts`: "B296: a gateway at localhost is refused, as no box reaches it"
- In `test/connection-test.test.ts`: "B296: a proxy whose name leads to this computer alone fails with its own cause: by the
  loopback everywhere, by any address of it in box mode; a name nobody can look up says nothing"
- In `test/launch-wrap.test.ts`: "B296: with a saved proxy at localhost a start that needs its services is refused with
  the reason"
- In `test/plugin.test.ts`: "the service list names the settings it was read with, those of the connection as it is now"
- In `test/read-again.test.ts`: "the service list is asked for again while the plugin still waits for Infisical, whose
  answer can take longer than the plugin's; not once it is there, failed or can't be read"
- In `test/removed-projects.view.test.ts`: "removed projects: those that neither Paseo's project list, as read, nor the
  app's projects hold; none while that list is not read or could not be, whatever the app has loaded so far"
- In `test/overview.view.test.ts`: "L25: the Agent Vault row names no control of its tab: it gives the state's own words
  while it works, else the state and the tab that says what to do", "L25: settings that can't be read are never told as
  missing: the Agent Vault row says so when the plugin started with them, and the Claude row whenever its own can't be
  read"
- In `test/panel.test.ts`: "L25: the panel tells what the connection lacks from the saved settings, and that its status
  can't be read from the read itself"

### L26

A list is the plugin's one list (`client/list.tsx`): a `Section`, which is a head and a card, and in the card a `List` with
one row per thing. A row is drawn from its data alone (`ListRow`), so no screen gives one a padding, a height or a place
for its button of its own. Boxes and its setup, Queue, the Claude accounts tab, the workspace panel, Agent Vault, Messages,
Scheduled runs, the threads screen, the Files screen, the Snapshots screen, the Box mode screen and Resources are drawn by it; a tab's rows drawn before it are moved to it when the tab is. One
list is none of these: what the Connections page chooses from (`client/connections-picks.tsx`), lines without a card,
each a mark and a name with its signs, pressed as a whole (L13).
A row is built and measured as Paseo's own settings row (`ROW` in `client/shapes.ts`): the thing's mark in a slot of one
width, its name, one quiet line under it (a state with its dot, what asks for a look, then the rest), and at the right
at most one pill (`pill`, the word and tone of a `StatusPill`) and at most one small button, for what comes next. The
pill stands before the button and only where there is something to say: a thing that is fine says so quietly or not at
all. What a row always shows, such as an account's limits or a box's bars (`UseFigure`), stands under it also while it is closed (`below`), before its
notes and what it opens; it takes the row's grey under the pointer, and a press on it is one on the row, but on what
takes one itself.
What lies over the pressed part of a row takes no press itself (`OVER_ROW` in `client/list.tsx`); only the views around its
button and its switch do. A style knows no `box-none` on the web, so no other file writes it.
Where the row opens more or leads elsewhere all of it is pressed and a chevron stands at its right end, pointing right
while closed and where it leads elsewhere, down while open; the button lies beside what is pressed, never in it. Where a
screen holds whether a row is open (`opened`), the row is held open while something in it is not saved (D1), and its
quiet line says what settles it (`openingRow` in `client/settings-screen.tsx`).
What a row opens (`RowMore`) says what the row does not: facts, then what there is to explain, then what else can be done
with the thing, each a small button and all equally wide; where they break into lines, what a finger hits of two of them
does not overlap.
The buttons of a list are as wide as its widest and end at one edge (`buttonRoom` in `client/list-room.ts` finds their
words in one pass). At most one is the main one, that of the row the list names (`next`): the thing to do next.
A button keeps its word while what it does is under way and only cannot be pressed; the row's line says that it runs,
with a spinner in the dot's place, so nothing jumps. What became of it stands under the row until it is dismissed
(`RowNote`).
A section's head is as quiet as Paseo's own. What a press does for the whole section (`HeadAction`, such as reading it
again, L2) stands at its right end, where the rows of its card end, and under the title where a phone has no room for
both; a second press for the whole section stands left of it (`before`: *Update All…* in Boxes), and where the two
break into lines, what a finger hits of them does not overlap; so the chevron of a section that folds away stands
right after its title, as in Paseo's sidebar. While it runs it takes no press and says that it is busy, but it is not
disabled: a browser takes the keyboard's focus off a button that is, and whoever pressed it would start again at the top.
What opens and closes says so by `aria-expanded` beside `accessibilityState`, which the web drops.
What there is to explain about a section stands behind an info sign after its title (`HeadInfo`), closed at first, but
open where there is nothing else to show yet (the steps to a first schedule).
A row may have a switch in its button's place (`RowSwitch`): the word for all of them stands once over their column
(`over`), and a screen reader reads each with its full name.
A row may end with a cross (`RowCross`), before its chevron, where a press takes away at once what the row stands for and
the page offers *Undo* for it: always there, never only under the pointer, so it works by touch and by keyboard, and read
aloud in full (*Take stripe from web-shop*). What a finger hits of it makes no row higher; while it takes no press it is
not disabled, so the keyboard's focus stays on it.
Where several rows are marked for one press (`RowTick`), each is one checkbox, pressed over its whole line, with the
tick (`TickBox`) at its end in the chevron's place, so its mark and texts stay where they are; while the dialog it stands
in saves, it takes no press and says so. How many are marked and
what can be done with them stands in one row above them.
What takes a while and was started from a row (a file's download, an entry's deletion) says in that row how far it is, with
*Cancel* as its button, and under it what became of it. What was started for a folder (an upload, several entries), or from a
row that shows no more, has a row of its own above the entries while it runs; what became of it stands under the folder's row,
or, once another folder is open, under one that leads back there (`client/box-files-screen.tsx`).
A part that has to come first (the setup with a step no box starts without) stands at the top from the first answer
that says so, else in its place; a read that fails moves nothing (B10).
A page has the five distances of `SPACE` (`client/shapes.ts`, which says what each is for) and no others: a screen writes
no padding, margin, gap or least height as a number of its own. The inner shapes of the building blocks (a pill's, a field's) are left
out.

**Test:**

- In `test/look.test.ts`: "L26: a press on a row's words reaches the row on the web too: a style there knows no
  box-none, so what lies over the row takes none and its button and switch take theirs", "L26: a list's row is as Paseo's settings row, with one place each for its mark, its texts, its
  pill, its button and its chevron, and one main button at most, that of the row the list names", "L26: a list's switch
  stands at the row's end with its full name read aloud, its word once over the column and never read; an explanation
  stands behind the info sign after a section's title", "L26: a row that is marked for what is done with several is one
  checkbox, its tick at the row's end where a chevron stands else", "L26: a tick that can't be changed now, as its dialog
  saves, takes no press and says so", "L26: a row's cross stands before the chevron, says in
  full what goes, is as big as a finger needs, and keeps the keyboard's focus while it takes no press", "L26: the distance check
  finds a padding, a margin, a gap or a least height a file writes itself, however it is written, and lets SPACE and 0
  pass", "L26: a screen takes its distances from SPACE and writes none of its own",
  "L26: a choice of a dialog is pressed over its whole line, as high as the text field that may stand beside it",
  "L26: the web announces what is open and what is closed: whatever tells a native reader so by accessibilityState says
  it by aria-expanded too"
- In `test/visuals.test.ts`: "L26: where the presses of a section's head break into lines, what a finger hits of two of
  them does not overlap", "L26: a press at the right end of a section's head keeps the keyboard's focus while it runs: it
  is not disabled, says that it is busy, and a press does nothing until it is done", "L26: what a press at the right end
  of a section's head says breaks into lines where it is wider than a phone; no word is cut"
- In `test/import-allowlist.test.ts`: "L12: the import allowlist keeps a button's, a choice's and a pill's colours, a
  button's height and a row's measures to the building blocks, and react-native's Switch to no group, in every form"
- In `test/boxes.view.test.ts`: "a row has at most one button, for what comes next: Create Box where the box is missing,
  Start when stopped, its preview while it runs", "no row offers the same twice: the word of its button is not in the
  opened row too, for every box, job and action sent", "B19: while a job runs its row's line says so with a spinner, its
  button keeps its word, and nothing can be started there", "L26: buttons that are equally wide make room for each of
  their words once, one that opens outside Paseo apart from one that doesn't", "L26: the words a list's buttons make
  room for are found in linear time: 1000 and 30000 rows, half of them with a word that comes first in the middle"

### L27

What a list and a dialog say is short, so it is read.
A row's title has at most 40 characters and its quiet line at most 80, names someone gave left out; the line is one
thought without its full stop, or two sentences each with it.
A step of the setup begins its title with a verb, and its quiet line never says only where to read why or what else would
do.
A dialog says what happens in at most two sentences; what more there is to know before the press (how long it takes,
what stays, what goes) stands under them as facts (`DialogFacts`), each a label and a few words, on a phone the label
above them; without one there is no line. A list of names, which may be long, is under its label everywhere and scrolls by itself (`DIALOG_NAMES`);
commands that cover several addresses are under theirs everywhere too (B49).
Its title ends with a question mark only where something is deleted (its button is the red one).
The two are checked for every text of the Boxes tab and its setup, for the Box mode screen, for the Overview's own and for the Claude accounts tab,
the first also for that tab's row on the Overview, for the workspace panel and for the Agent Vault tab, and a row's for
the Resources screen and for what the Messages tab says under its switch; a tab drawn before them is moved to them when it is changed.

**Test:**

- In `test/claude.view.test.ts`: "L27: a row of the Claude accounts tab and of the workspace panel is short: its title
  has at most 40 characters, its quiet line at most 80; one sentence stands without its full stop, two each with it",
  "L27: the overview's row for the Claude accounts is short: a quiet line of at most 80 characters; one sentence stands
  without its full stop, two each with it", "L27: a dialog of the Claude accounts tab says what happens in at most two
  sentences; what stays stands under them"
- In `test/box-languages.view.test.ts`: "L27: the row of the languages is short, whatever is chosen, missing or not read: at
  most 80 characters, one thought without its full stop, two each with it"
- In `test/boxes.view.test.ts`: "L27: a row of the Boxes tab is short: a title of its own has at most 40 characters, the
  quiet line at most 80; one sentence stands without its full stop, two each with it", "L27: a dialog of the Boxes tab
  says what happens in at most two sentences, and its title asks only before something is deleted", "a step of the setup
  says what to do, not what was checked: its title begins with a verb, and its quiet line never says only where to
  read why or what else would do"
- In `test/visuals.test.ts`: "a dialog without a fact draws no line under its sentences, as the question about a route
  with nothing left to lose"
- In `test/sb-messages-view.test.ts`: "every row under the switch is short enough to read at a glance: a title of at
  most 40 characters, a line of at most 80 with a full stop only between two sentences, and no text speaks of Advanced
  or of a place on the page"
- In `test/box-mode-guide.test.ts`: "BM44: a row's title has at most 40 characters and its quiet line at most 80, and each
  dialog says what happens in at most two sentences"
- In `test/resources.view.test.ts`: "L27: what the Resources screen says in a row is short: a title of at most 40
  characters, a quiet line of at most 80 without a full stop"
- In `test/overview.view.test.ts`: "L27: the overview's own texts are short: a quiet line of at most 80 characters, a next
  step of at most 40; one thought stands without its full stop, two sentences each with it"
- In `test/look.test.ts`: "L27: a row of the Agent Vault tab is short: its name has at most 40 characters, its quiet
  line at most 80; one thought stands without its full stop, two sentences each with it", "L27: a dialog's facts are the
  lines of a More panel at the dialog's own edge, the label above
  its value where the window is a phone's, as no page around a dialog says so, and above a long list of names
  or commands for several addresses"

### L28

What is read for the first time shows where it will stand: a `Section` given `reading` (`client/list.tsx`) draws its head
as always and, in its card's place, as many grey rows as will most likely come, each as high as a list's row with a name
and a quiet line, since an empty one lies under it. A screen reader hears one word for them, *Checking…*. What was read
once stays shown while it is read again or a read fails; it is never grey again.
The Overview is drawn so (`client/overview.tsx`): its rows are grey until each read of the tab, that of the saved
settings too, has answered or failed once for this host, and not again when the tab is opened anew. What has to be done
next stands above them from the first answer that says so. The welcome never comes in above rows that stand. Between
these and the rows stand *Connections* and *Resources* (`Glance`), two pages without a tab, at once and as high as ever after.
The next step (`overviewRows` in `client/overview-view.ts`) is the first step of the setup that keeps agents from
starting (`keeps` of a step, `client/setup-view.ts`): one that closes every start, or that Paseo has no provider, by the
last answers that could be read. Then comes to connect Agent Vault, which is optional (B293): by the saved settings
alone, so not until they are read nor while they can't be, not before the setup was asked, and never once the user put
it away for this computer (*Not Needed*) with nothing of it entered.
Its line and its button lead to the tab where it is done. No next step is what passes by itself (Paseo
still looks for its providers), what is done by a newer answer (the service list, read after the setup said that
Infisical doesn't answer), and what is only worth doing or turned off.

**Test:**

- "L28: a section being read shows its title and grey rows, each as high as a list's row, and a screen reader hears one
  word instead of them"
- In `test/overview.view.test.ts`: "L28: the overview's rows are grey until each read they go by has answered or failed
  once, never again while those answers are kept, and the welcome never comes in above rows that stand", "L28: a read
  that failed and is asked for again changes no row back to Checking: the overview's schedules, setup and boxes stay as
  failed until they answer", "F23: with nothing set up the overview
  names first what keeps agents from starting, then Agent Vault as optional, and no Agent Vault once it is not needed",
  "B303: Boxes stands right after the Overview and first among its rows, and the welcome says first what a box is and that
  the rest is optional",
  "F23: where a start is refused without a session, the next step to connect Agent Vault says that agents can't start", "F23: connected, but with starts closed, the overview
  names the step of the setup that closes them", "F23: the next step's button leads to the tab where the step is done:
  Agent Vault where Infisical doesn't answer", "F23: the overview names no step that is done already or passes by itself,
  but what is open beside it", "F23: while it is read, or a read fails, the overview names no false next step", "F23: the
  overview shows its next step above all else as a list's one main button, which leads where it is done, then its tabs in
  one section"

### L29

Every row of Paseo (`SettingsRow`, `SettingsSelect`, `SettingsSwitch`, `SettingsInput`) stands in a card of the plugin with
the padding of its other rows (`ROW_PADDING`, 16 px at each side), in every tab, in the project's sheet and in every
dialog, whatever Paseo draws around the page. Paseo gives its rows that padding, but pulls them out by as much where a
card of its own holds others, as the card it draws for each of several hosts does: in a card of the plugin their text then lay
on the card's edge.
`client/paseo-rows.tsx` is the one place that takes these rows from Paseo (the import allowlist, L12), under the same names.
Each measures the room one of Paseo's rows has where it stands (`missingPadding` in `client/shapes.ts`) before it is seen,
and gets what is missing, so neither Paseo's version nor the number of hosts is asked.
The cards and the sections around them are the plugin's own (`AttentionCard`, `Section`): Paseo's `SettingsCard`, `SettingsSection` and
`SettingsAction` are listed for no group.

**Test:**

- In `test/paseo-rows.test.ts`: "L29: a row of Paseo gets what its place lacks of a card's padding: nothing where
  Paseo gives it all, all of it where Paseo pulls the row out to its own card's edge, the rest in between", "L29: the
  padding is measured before the row is seen, and once more when its place changes its size, so a row first drawn
  hidden is right too", "L29: every row of Paseo the plugin has is drawn inside the piece that measures, which takes
  it before the first paint, and its own measure is neither seen, read nor pressed"
- In `test/import-allowlist.test.ts`: "L29: the import allowlist gives Paseo's settings rows to client/paseo-rows.tsx
  alone, and its cards and sections to no file: a screen or another building block that takes one is refused, in every
  form"

### L30

The plugin registers one settings page with Paseo (`SETTINGS_PAGE` in `client/nav.tsx`), under the ID the first tab always
had, and draws the bar of its tabs itself (`client/settings-tabs.tsx`, the `Segments` of L14): Paseo's own bar, which it
draws from the second page on, cuts off the tabs that don't fit. Every tab is in sight at any width: where the bar
doesn't fit one line, it breaks into more. It keeps clear of what stands above and below it.
Every way to a tab (`openTab`, the panel, a tapped push, Paseo's search, the Connections page) chooses the tab and opens
that page, also when the page is open already. The chosen tab is kept for each host as long as the app runs; the first is the *Overview*.
A line that leads from one tab to another changes the page it stands on and never opens it once more: every page of a
host draws its one chosen tab, so going back from a second one would show the same tab again. On the web the bar comes
into sight again where it was not, and the focus goes to the tab's part; in the phone app, where a view can't be scrolled so, the page stays where it is.
A line there to the Connections page opens that.
A tab that fails while it is drawn takes neither the bar nor another tab with it: its part alone says so, with *Try Again*.
With several hosts Paseo draws such a page for each connected one, one under the other. Each is folded to one row to begin with, a List
row with the host's name that opens and folds it as a whole. Folded it says how the host is by the rows of its Overview:
the worst state as its pill and the tabs that need a look; what is not known never reads as fine. The row stays pressable
whatever becomes of those reads. Any way to a tab opens that host alone and scrolls its row to the top, as far as the page
is long enough by then (not in the phone app, as above). Open or folded
holds for each host as long as the app runs. What was drawn once stays drawn while it is folded, only out of sight
(`display: "none"`), so nothing typed is lost; so it opens at once, not softly (L11). With one host there is no such row, and
that host stays open when a second one comes while its page stands. A host the app knows counts also while it is not
connected, so none folds or opens by itself as a connection goes and comes.
The bar is a tab list to a screen reader and what stands under it the chosen tab's part. On the web the Tab key reaches the
chosen tab, the arrow keys go to the next and the one before, around at the ends, and Home and End to the first and the
last. A tab is as wide chosen as not, so choosing one moves none.

**Test:**

- In `test/settings-tabs.test.ts`: "L30: the plugin registers one settings page, under the ID the first tab always
  had, so Paseo draws no tab bar of its own and a link to it still opens", "L30: every way to a tab opens the one page
  with that tab, also when the page is open already, and each host keeps its own; the first tab is the Overview",
  "L30: the entry hands every way to a tab to the one that knows the tab: the panel, the push and the page itself",
  "L30: the page shows every tab by its title, the chosen one's screen under it, read as that tab's part; a press
  chooses another", "L30: a line that leads to another tab changes the page it stands on and never opens it once more;
  where a page can be scrolled so, its bar comes into sight and the focus goes to the tab's part", "L30: a tab that
  fails while it is drawn leaves the bar in place: its part alone says so with a way to try again, and another tab, or
  this one tried again, is drawn anew", "L30: the arrow keys go from tab
  to tab and around, Home and End to the first and the last; every other key, and a key with another held, is left to
  the app", "L30: every tab is in sight at any width: a row of segments breaks into lines, and a segment is as wide
  chosen as not, so choosing one moves none"
- In `test/search.test.ts`: "B302: every tab has an entry in Paseo's search that opens exactly that tab, also when the
  page is open already, and agentbox finds every entry of the plugin"
- In `test/settings-tabs.test.ts`: "B307: with several hosts each host's settings begin folded to one row that opens and
  folds them, and folding keeps the tab drawn; with one host nothing is added", "B307: every way to a tab opens that host
  alone and shows it at the top: the page Paseo opens for it, or the one that stands where it opens none", "B307: a second
  host that comes while the page stands folds nothing, also where Paseo draws the page anew; once the only host's page
  was left it is folded like every other", "B307: a folded host's row says how the host is, by reads that are held beside
  it: a failure of them leaves a row that can be pressed and says that not everything is checked"
- In `test/overview.view.test.ts`: "B307: a folded host says the worst state of its Overview and names the tabs that need
  a look, never fine while something is not known"
