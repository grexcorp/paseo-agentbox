# A layout decision taken from a fixed or partial input instead of everything it depends on

**How it is handled:**

One pure function decides the columns, `columns(s, tab, shown)` in `client/connections-layout.ts`, from the type
scale, the tab's measured width (null before it is measured) and the columns shown; nothing else works out a compact
width, and its widths are whole pixels, so a rounding in the layout cannot push a line past a fractional tab.
A parsed check asserts that the screen calls it once, with the scale, the measured width and the shown columns, and
that the header line and every row read its result.

**Covered by:**

- N8
- "N8: compact, the columns follow the type scale, the tab's measured width and the columns shown: the account gets
  all the width the others leave, the services take a third line only where it is too little"
  (`test/connections.layout.test.ts`, over every Interface size, tab and combination of columns shown, fractional tabs
  too)
- "by projects, the header line and every row take their column widths from one function of the type scale, More and
  Less too" (`test/connections.list.test.ts`)
