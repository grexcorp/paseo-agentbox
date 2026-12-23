# A layout decision taken from a fixed or partial input instead of everything it depends on

**How it is handled:**

One pure function divides the Connections page, `division(width, factor)` in `client/connections-place.ts`, from the
page's measured width (null before it is measured: then nothing is drawn) and the factor of Paseo's Interface size;
nothing else decides a column, and its widths are whole pixels, so a rounding in the layout cannot push a column past a
fractional page.
What stands on the page is no input of it, so another thing in the middle moves no column.
A parsed check asserts that the page calls it once, with the measured width and the factor, and that the list and the
picture's columns read its result.

**Covered by:**

- N8
- "the page is divided by its width: 600, 820 and 1340 px each begin another division, with curves from 820 px on" and
  "a larger Interface size divides the page as a narrower one, each of its columns that much wider"
  (`test/connections-focus.test.ts`)
- "N8: the page is divided by one call, from its measured width and Paseo's Interface size, and every column's width is
  what that says" (`test/connections-page.test.ts`)
