# Theme colours

Code: `client/colors.ts`

Paseo hands a plugin its theme as CSS colour strings, whose form changes between versions (0.21 derives the
built-in themes' `border` as an `rgba()` colour; a theme another plugin contributes may give any colour alpha).
`client/colors.ts` mixes the plugin's own colours from them. The
contrast tests in `test/visuals.test.ts` run against every built-in theme of Paseo 0.20.3 and of
0.21.2, with their real borders.

### T1

One reader of theme colours (`solid`): it reads `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`; a colour
with alpha is painted over the surface it sits on (`surface0` unless the caller names another), and each result is
six-digit hex.
A base surface with alpha counts by its own colour, alpha dropped, since what lies under the page is unknown.
A colour it cannot read (also a value that is not a string), or one with alpha over a surface it cannot read, is
returned as it is (luminance: NaN; dark theme: no), never an error.
No other file of the app parses, builds or compares a colour: no hex digits read or written, no alpha byte put after a
colour, no colour or CSS colour function written in a string, no theme colour compared, tested with a pattern or taken
apart as text.
The source check reads code as text and knows a theme colour by its name in `colors` (`colors.border`, `colors?.border`,
`colors["border"]`); one first put into a name of its own (`const { border } = theme.colors`) is beyond it and left to
review.

**Test:**

- "T1: the colour parser reads #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(), and paints a colour with alpha over
  the surface below"
- "T1: a colour the parser cannot read stays as it is, and nothing throws"
- "T1: random colours with alpha over random surfaces: painted channel by channel, the same in every form, and measured
  and mixed as painted"
- "T1: any text given as a colour comes back unchanged or as a six-digit hex colour, never an error"
- "T1: a theme value that is not a string (a host breaking its type) counts as a colour that cannot be read, and nothing
  throws"
- "T1: a contributed theme whose base surface has alpha counts by the surface's own colour, since what lies under the
  page is unknown"
- "T1: one reader of theme colours: no file of the app but client/colors.ts parses or builds a colour by hand", with its
  patterns checked by "T1: the source check knows every way a colour is read or built by hand, and leaves colours handed
  on as they are"

### T2

In every built-in theme the card lines and a button's outline are mixed from the border as it shows and read on a card
at 1.4:1 and 2:1 or more, above the border and the line; the map's faint lines at 1.15:1 or more, below a line.
Where a fixed share falls short (in themes whose border is faint, as some of 0.21.2's derived ones), the colour steps
further toward the text colour until it reaches its floor; in the themes of 0.20.3 the shares alone reach it.

**Test:**

- "T2: in each of Paseo 0.21.2's themes the card lines, a button's outline and the map's faint lines are mixed from the
  real border and reach their targets"
- "T2: in Paseo 0.20.3's themes the fixed shares alone reach the floors, so the card lines and outlines look as before"
- "in every Paseo theme dividers and card edges stand out more than the border, and a button's outline more still"
- "the map's lines: faint ones faint but there, strong ones in the text colour or an account's mark, clearly apart in
  every Paseo theme"

### T3

A filled button's label (main, delete) reads at 4.5:1 or more on its fill in every built-in theme.
The label is the theme's; where it does not read on the theme's fill (white on the orange accent of Paseo's Claude
theme, 3.12:1), the fill moves toward black or white, whichever the label stands out from more, only as far as it takes
(`filled` in `client/colors.ts`); a fill on which the label already reads stays the theme's colour as it is.
An opaque label always gets to 4.5:1 this way; a label with alpha (a contributed theme's) that reads below it even on
black and white keeps the theme's fill, so a danger button stays red.

**Test:**

- "T3: in every Paseo theme every button's label is readable on what is behind it (4.5:1 or more)"
- "T3: a button's fill keeps the theme's colour where its label already reads, and is moved away from the label only
  where it does not"
- "T3: a main button's label reads at 4.5:1 or more on its fill for any accent and any opaque label, the fill kept
  where the label already reads, else moved toward black under a light label and toward white under a dark one"
- "T3: a label with alpha that cannot read at 4.5:1 on any fill keeps the theme's fill, so a danger button stays red"
- "T3: for any label with alpha, the fill is moved only when that makes the label read at 4.5:1, else it stays the
  theme's"

### T4

Every colour of the plugin comes from Paseo's theme (`theme.colors`), mixed in `client/colors.ts`, but three of its own,
each written there once with its reason, because Paseo hands plugins no such colour: the six colours of the Claude
accounts' marks for a light and a dark theme with their letters (`MARKS`, `MARK_LETTERS`: Paseo's theme has one accent
and three status colours, and a status colour on a mark would say a state it does not have), and the white thumb of a
switch that is off with the shadow under it (`THUMB_OFF`, `THUMB_SHADOW`, as Paseo's own switch draws them in every
theme). No other colour is written in `client/colors.ts`; T1 keeps every other file from writing one.

**Test:**

- In `test/visuals.test.ts`: "T4: every colour written in client/colors.ts is one of the plugin's own, each named with
  its reason: the accounts' marks and their letters, the switch's thumb and its shadow"

