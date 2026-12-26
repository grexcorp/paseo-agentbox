/*
 * The words of the *Resources* screen (invariant B45), its row in the Boxes tab and its entry in the command center.
 */

/** `bytes` in GB. What changes while one looks at it keeps its decimal, so nothing jumps; a limit drops one that is 0. */
const gb = (bytes: number, live: boolean): string => {
  const said = (bytes / 1024 ** 3).toFixed(1);
  return live ? said : said.replace(/\.0$/, "");
};

export const RESOURCES_TEXTS = {
  /** The screen's title and what opens it. */
  title: "Resources",
  /** The row in the Boxes tab that leads to the screen. */
  row: "What this host and each running box use right now",
  /** The head over the picture. */
  now: "Right now",
  memory: "Memory",
  processor: "Processor",
  ofMemory: (uses: number, all: number) => `${gb(uses, true)} of ${gb(all, false)} GB`,
  memoryOnly: (uses: number) => `${gb(uses, true)} GB`,
  ofCores: (busy: number, all: number) => `${busy.toFixed(1)} of ${all} cores`,
  cores: (busy: number) => `${busy.toFixed(1)} cores`,
  /** The processor's figure until a second measurement says how busy it was between the two. */
  measuring: "Measuring…",
  boxes: "Boxes",
  rest: "Everything else",
  full: "Memory nearly full",
  unread: "Can't be read right now",
  noBoxes: "No box is running",
  noList: { title: "Boxes not shown", why: "Podman gives no box list; the Boxes tab says why" },
  failed: "The numbers can't be read right now. This page goes on asking for them.",
  /** For a screen reader, after a figure: what its bars show. */
  most: (amount: string) => `Highest bar: ${amount}`,
  about: {
    label: "How to Read This",
    what: "What this host and each running box use, live. A press on a box opens the Boxes tab.",
    memory: "What the programs hold. A box's bars reach the top at its limit, the host's when nothing is left.",
    processor: "How many cores are busy. The bars of all boxes share one scale, so a higher one is a busier box.",
    lines: "A thicker line is more memory, faster dots are more work for the processor.",
    time: (barMs: number, bars: number) =>
      `Each bar is ${barMs / 1000} seconds, all of them the last ${(bars * barMs) / 60_000} minutes. Nothing is measured while this page is closed.`,
    line: "A line",
    bars: "The bars",
  },
} as const;
