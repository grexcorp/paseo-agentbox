# A label's casing drifting per screen

**How it is handled:**

One rule, written once ("UI texts" in [CONTRIBUTING.md](../../CONTRIBUTING.md)), with one function for labels made from other texts (`titleCase` in
`client/ui-texts.ts`; the Connections jumps name their tab through it) and one for a name someone gave inside a label
(`asWritten`).
Labels live in the texts modules or at the button.

**Covered by:**

- invariant L6: "L6: every button, toggle and jump label in client/ is in Title
  Case, and each can be followed to its text" and "L6: every disclosure toggle says Less while open, checked in each
  screen: Connections' and Scheduled runs' More, Messages' More and Advanced, the Connections sheet's Details and its
  text too" in `test/ui-texts.test.ts`, with "L6: the label check follows a label to its text through a view
  model's interface and a texts module, and finds sentence case", "L6: the label check cannot be passed by a
  placeholder, a spread, a reassigned let or an untyped object: each is a label it cannot follow", "L6: the label
  check reads a literal given to titleCase or asWritten as written, follows a shorthand, and follows a More line's
  jump", "L6: the label check follows a label taken apart from an object to that object's values, and one a piece hands
  on to where the piece is drawn" and "L6: the toggle check finds a toggle without expanded, an inverted one and one on
  another state"
- A label drawn by a piece the check does not list (a `Pressable` with its own text) is left to review
