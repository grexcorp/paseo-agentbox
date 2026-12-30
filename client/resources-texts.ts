import { count } from "./count";

/*
 * The words of the *Resources* screen (invariant B45), its rows on the Overview and in the Boxes tab and its entry in the search.
 */

/** `bytes` in GB. What changes while one looks at it keeps its decimal, so nothing jumps; a limit drops one that is 0. */
const gb = (bytes: number, live: boolean): string => {
  const said = (bytes / 1024 ** 3).toFixed(1);
  return live ? said : said.replace(/\.0$/, "");
};

const NO_BOXES = "No box is running" as const;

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
  /** On the Overview, in place of a figure, whose row says why. */
  unknown: "Not known",
  noBoxes: NO_BOXES,
  /** On the Overview, how many boxes run. */
  running: (boxes: number) => (boxes === 0 ? NO_BOXES : `${count(boxes, "box", "boxes")} running`),
  noList: { title: "Boxes not shown", why: "Podman gives no box list; the Boxes tab says why" },
  /** In a host's row, in place of its picture. */
  failed: "Can't be read right now; this page goes on asking",
  /** Where the app has more than one host. */
  hosts: {
    /** The choice of which are shown, read aloud, and the first of it. */
    label: "Hosts shown",
    all: "All hosts",
    off: "Not connected",
    coming: "Connecting…",
    /**
     * The app runs no plugin for that host that can be asked: not installed or turned off there, not allowed in this app,
     * of a version that can't be asked from another host yet, or only just starting.
     */
    missing: "Agentbox may be missing there, off, older or not allowed in this app",
    version: "Another version of Agentbox runs there; update the older one",
  },
  /** For a screen reader, after a figure: what its bars show. */
  most: (amount: string) => `Highest bar: ${amount}`,
  about: {
    label: "How to Read This",
    what: (several: boolean) =>
      several
        ? "What each host and its running boxes use, live. A press on a box opens the Boxes tab of its host."
        : "What this host and each running box use, live. A press on a box opens the Boxes tab.",
    memory: "What the programs hold. A box's bars reach the top at its limit, the host's when nothing is left.",
    processor: "How many cores are busy. The bars of a host's boxes share one scale, so a higher one is a busier box.",
    lines: "A thicker line is more memory, faster dots are more work for the processor.",
    time: (barMs: number, bars: number) =>
      `Each bar is ${barMs / 1000} seconds, all of them the last ${(bars * barMs) / 60_000} minutes. Nothing is measured while this page and the Overview are closed.`,
    line: "A line",
    bars: "The bars",
  },
} as const;
