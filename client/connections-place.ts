/*
 * Where things stand on the Connections page (`client/connections-page.tsx`), worked out without React: how the page
 * is divided at its width, and the curves between the card in the middle and what it is connected to. The curves are
 * drawn by `client/connections-frame.tsx`; only numbers and colours are in them, never a name.
 */

/** The widths at which the page is divided another way: the least width of each division. */
export const DIVISIONS = { three: 1340, two: 820, one: 600 } as const;

/** The page's division: its columns' widths, the gap the curves run in, and whether there are curves at all. */
export interface Division {
  /**
   * `three`: the list, who reaches the thing, the thing, what it reaches. `two`: the list, the thing with who reaches
   * it below, what it reaches. `one`: the list and one column. `phone`: the list, or one thing with a way back.
   */
  kind: "three" | "two" | "one" | "phone";
  /** The list's width; null where it has the page to itself. */
  list: number | null;
  /** The column of who reaches the thing; 0 where that stands in another column. */
  incoming: number;
  gap: number;
  /** The thing's own column; null where it takes what is there. */
  middle: number | null;
  /** The widest the column of what it reaches gets; it takes what the others leave. */
  right: number | null;
  curves: boolean;
}

/** Around the picture beside the list. */
export const PICTURE_PADDING = 24;

/** From here on the picture beside the list has room for the full widths; below, the columns and gaps are narrower. */
const ROOMY = { three: 1120, two: 860 } as const;

/** How the page is divided at `width`. */
export function division(width: number): Division {
  if (width >= DIVISIONS.three) {
    const roomy = width - 352 - 2 * PICTURE_PADDING >= ROOMY.three;
    return {
      kind: "three",
      list: 352,
      incoming: roomy ? 272 : 244,
      gap: roomy ? 120 : 84,
      middle: 316,
      right: 560,
      curves: true,
    };
  }
  if (width >= DIVISIONS.two) {
    const list = width >= 1100 ? 352 : 232;
    const roomy = width - list - 2 * PICTURE_PADDING >= ROOMY.two;
    return {
      kind: "two",
      list,
      incoming: 0,
      gap: roomy ? 112 : 56,
      middle: roomy ? 316 : 260,
      right: 560,
      curves: true,
    };
  }
  const alone = { incoming: 0, gap: 0, middle: null, right: null, curves: false };
  return width >= DIVISIONS.one ? { kind: "one", list: 232, ...alone } : { kind: "phone", list: null, ...alone };
}

export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a curve leads to: the row at one side of the card, in the order of its column. */
export interface End {
  side: "left" | "right";
  at: Place;
  color: string;
  /** A message: its arrow points at who gets it. A use ends in a dot. */
  arrow: boolean;
}

export interface Curve {
  /** At the card. */
  from: { x: number; y: number };
  /** At the row. */
  to: { x: number; y: number };
  /** How far the curve runs level at each end. */
  bend: number;
  color: string;
  /** Where its arrow stands: at the card for who reaches it, else at the row; null for a dot at the row. */
  arrow: "from" | "to" | null;
}

/** The furthest apart two curves leave the card, and how far the first and last stay from its corners. */
const PORT = { step: 10, corner: 20 } as const;

/**
 * The curves from `card` to `ends`. At each side they leave the card in the order of their rows, all with the same
 * bend, so at every point across the gap they keep that order and no two of them cross.
 */
export function curves(card: Place, ends: readonly End[]): Curve[] {
  return (["left", "right"] as const).flatMap((side) => {
    const rows = ends.filter((end) => end.side === side).sort((a, b) => a.at.y - b.at.y);
    if (rows.length === 0) return [];
    const corner = Math.min(PORT.corner, card.height / 4);
    const room = card.height - 2 * corner;
    const step = rows.length === 1 ? 0 : Math.min(PORT.step, room / (rows.length - 1));
    const middle = (at: Place) => at.y + at.height / 2;
    // The first leaves level with its row where the card is that high, so a single curve is a straight line.
    const top = card.y + corner;
    const first = Math.min(Math.max(middle(rows[0]!.at), top), top + room - step * (rows.length - 1));
    const x = side === "left" ? card.x : card.x + card.width;
    return rows.map(({ at, color, arrow }, i) => {
      const to = { x: side === "left" ? at.x + at.width : at.x, y: middle(at) };
      const from = { x, y: first + i * step };
      const points = arrow ? (side === "left" ? "from" : "to") : null;
      return { from, to, bend: Math.abs(to.x - from.x) / 2, color, arrow: points } satisfies Curve;
    });
  });
}
