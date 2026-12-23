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

In every dark built-in theme the card lines are mixed from the border as it shows and read on a card at 1.4:1 or more,
above the border; the faint lines (`faintLineColor`: between the rows inside a card, L7, and on the map) at 1.15:1 or
more, below a card line.
Where a fixed share falls short (in themes whose border is faint, as some of 0.21.2's derived ones), the colour steps
further toward the text colour until it reaches its floor; in the dark themes of 0.20.3 the share alone reaches it.
In a dark theme every colour of `client/colors.ts` but the grey button's and the muted, pending and active pills' (a tint
without an edge as the others', L17) is the one it was before the light theme got more contrast, and the views draw
Paseo's muted text and border as the theme gives them.
In every light built-in theme (one `darkTheme` does not count as dark) the plugin reads clearly on white: its quiet
text (`strongerColors().quietText`, `quietTextColor`, `mutedTextColor`, a quiet state word) at 7:1 or more on the page,
a card and the raised surface, and a muted pill's word on the pill's own tint over each of them; its lines (`line`, a
card's edge in every tab, `themeLineColor`, an unchosen tile's edge) at 3:1 or more on a card (`LIGHT_FLOORS`).
So in a light theme a tab of `paseo` lines draws the plugin's cards in the strong line too, while Paseo's own cards
beside them stay pale (L7).
The faint lines read at 1.6:1 or more on a card there, not at 3:1: darker, the lines inside a card would stand out more
than what they divide, and on the map a selected line in an account's colour would no longer stand apart from them
(2.5:1).
A side button has no edge of its own: it shows as a button by its fill, the grey Paseo fills its own quiet buttons with,
which stands out from the page, a card and a row under the mouse in every theme (`SIDE_FILL`).
A line drawn dimmed while it is locked (`dimmedOpacity`) keeps its quiet text and its title at 4.5:1 or more on each
of the three surfaces in a light theme, and its pill undimmed, so its word reads at 4.5:1 too; in a dark theme all of
it stays at the opacity it had.
No client file but `client/colors.ts` draws text or a line in the theme's `foregroundMuted` or `border`: the views take
`mutedTextColor`, `quietTextColor`, `themeLineColor` or a building block (the edges block's `chipEdge`), found with the
type checker as L7's check finds the border.

**Test:**

- "T2: in each of Paseo 0.21.2's themes the card lines and the faint lines are mixed from the real border and reach
  their targets"
- "T2: in Paseo 0.20.3's dark themes the fixed share alone reaches the floor, so the card lines look as before"
- "in every Paseo theme a card's edge stands out more than the border, and the lines between its rows less than its edge"
- "in every Paseo theme a grey button shows as one by its fill: it stands out from the page, a card and a row under the
  mouse"
- "the map's lines: faint ones faint but there, strong ones in the text colour or an account's mark, clearly apart in
  every Paseo theme"
- "T2: in every dark Paseo theme each colour of client/colors.ts is the one it was before the light theme got more
  contrast", against `test/fixtures/dark-theme-colors.json`
- "T2: in every light Paseo theme the plugin's quiet text reads at 7:1 or more on the page, a card and the raised
  surface, and its lines at 3:1 or more on a card"
- "T2: a locked line, drawn dimmed, still reads in every light Paseo theme: its quiet text and its title at
  4.5:1 or more on the page, a card and the raised surface, its pill's word on the page and a card, where a pill stands"
- "T2: no client file but client/colors.ts draws text or a line in the theme's muted text or border: the views take
  mutedTextColor, quietTextColor, themeLineColor or a building block", with its patterns checked by "T2: the
  quiet-by-hand check finds the theme's muted text and border on a colour style or prop, and not what client/colors.ts
  gives"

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

Every colour of the plugin comes from Paseo's theme (`theme.colors`), mixed in `client/colors.ts`, but these of its own,
each written there once with its reason, because Paseo hands plugins no such colour: the six colours of the Claude
accounts' marks for a light and a dark theme with their letters (`MARKS`, `MARK_LETTERS`: Paseo's theme has one accent
and three status colours, and a status colour on a mark would say a state it does not have), the white thumb of a
switch that is off with the shadow under it (`THUMB_OFF`, `THUMB_SHADOW`, as Paseo's own switch draws them in every
theme), and the yellow line of a route that does not work, for a light and a dark theme (`WARNING_LINES`: Paseo's warning
colour is made for words, and as a thin line its brown can't be told from the grey ones). No other colour is written in `client/colors.ts`; T1 keeps every other file from writing one.

**Test:**

- In `test/visuals.test.ts`: "T4: every colour written in client/colors.ts is one of the plugin's own, each named with
  its reason: the accounts' marks and their letters, the switch's thumb and its shadow, the line of a route that does not
  work"

