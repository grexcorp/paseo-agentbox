import { SPACE } from "./shapes";

/*
 * Where things stand on the Connections page (`client/connections-page.tsx`), worked out without React: how the page
 * is divided at its width, and the curves between the card in the middle and what it is connected to. The curves are
 * drawn by `client/connections-frame.tsx`; only numbers and colours are in them, never a name. The *Resources* screen
 * (`client/resources-picture.tsx`) takes its curves from here too, each with a stream.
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
  /** The column of who reaches the thing; null where that stands in another column. */
  incoming: number | null;
  /** Between two columns, where the curves run. */
  gap: number;
  /** The thing's own column; null where it takes what is there. */
  middle: number | null;
  /** The widest the column of what it reaches gets; it takes what the others leave. */
  right: number | null;
  /** The room at the left and the right of what stands beside the list. */
  beside: number;
  curves: boolean;
}

/** The list where the page has room for its long names, and the least one: as wide as the choice above it needs. */
const LIST = { wide: 352, least: 280 } as const;

/** The columns of a page at least `from` wide; what the thing reaches takes the rest, at least 200. */
interface Columns {
  from: number;
  list: number;
  incoming: number | null;
  gap: number;
  middle: number;
  beside: number;
}

const COLUMNS: readonly Columns[] = [
  { from: 1520, list: LIST.wide, incoming: 272, gap: 120, middle: 316, beside: SPACE.xl },
  { from: DIVISIONS.three, list: LIST.least, incoming: 244, gap: 84, middle: 316, beside: SPACE.xl },
  { from: 1188, list: LIST.least, incoming: null, gap: 112, middle: 316, beside: SPACE.xl },
  { from: 928, list: LIST.least, incoming: null, gap: 68, middle: 300, beside: SPACE.xl },
  { from: DIVISIONS.two, list: LIST.least, incoming: null, gap: 56, middle: 252, beside: SPACE.l },
];

/** The widest a column of rows gets, so the mark at a row's one end is not far from its button at the other. */
const WIDEST = 560;

/**
 * How the page is divided at `width`. `factor` is that of Paseo's Interface size (`grow`): larger text needs wider
 * columns, so the page is divided as one that much narrower would be, and each column is that much wider. Smaller text
 * makes no column narrower: the room around it stays, and the choice above the list would run out of its column.
 */
export function division(width: number, factor = 1): Division {
  const grown = Math.max(1, factor);
  const room = width / grown;
  const px = (n: number) => Math.round(n * grown);
  const at = COLUMNS.find(({ from }) => room >= from);
  if (at !== undefined)
    return {
      kind: at.incoming === null ? "two" : "three",
      list: px(at.list),
      incoming: at.incoming === null ? null : px(at.incoming),
      gap: px(at.gap),
      middle: px(at.middle),
      right: px(WIDEST),
      beside: at.beside,
      curves: true,
    };
  const alone = { incoming: null, gap: 0, middle: null, right: null, beside: SPACE.l, curves: false };
  return room >= DIVISIONS.one
    ? { kind: "one", list: px(LIST.least), ...alone }
    : { kind: "phone", list: null, ...alone };
}

/** Where a card or a row stands in the picture. */
export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a curve leads to: a row at one side of the card. */
export interface End {
  side: "left" | "right";
  at: Place;
  color: string;
  /** A message, whose arrow points at who gets it. A use ends in a dot. */
  arrow: boolean;
  /** What flows from the card to the row, in place of an arrow or a dot. */
  stream?: Stream;
}

/** How much flows on a curve: its width in px, and how fast its dots move from the card to the row, in px a second. */
export interface Stream {
  width: number;
  speed: number;
}

/** One curve as it is drawn: numbers and a colour, nothing else. */
export interface Curve {
  /** Its x and y in turn: where it starts, the two points it bends by, where the bend ends, and where it ends, level. */
  line: readonly number[];
  color: string;
  /** The three corners of its arrow, x and y in turn; null for a use. */
  arrow: readonly number[] | null;
  /** The middle of the dot a use ends in; null for a message. */
  dot: readonly number[] | null;
  /** Its width and the speed of its dots along `line`, below 0 against it; null for one that stands still. */
  stream: readonly [width: number, speed: number] | null;
}

/** The arrow's length and half its height, and how far its tip stays from the edge it points at. */
const ARROW = { long: 10, half: 5.5, off: 1 } as const;

/** How far apart two curves meet the card at most (arrows need more room than lines), and how far they stay from its corners. */
const PORT = { line: 10, arrow: 14, stream: 24, corner: 20 } as const;

/**
 * The curves from `card` to `ends`, each from left to right: from who reaches it to the card, from the card to what it
 * reaches. At each side they meet the card in the order of their rows, and all of a side bend over the same stretch: at
 * every point of it they keep that order, so no two of them cross.
 */
export function curves(card: Place, ends: readonly End[]): Curve[] {
  return (["left", "right"] as const).flatMap((side) => {
    const rows = ends.filter((end) => end.side === side).sort((a, b) => a.at.y - b.at.y);
    if (rows.length === 0) return [];
    const corner = Math.min(PORT.corner, card.height / 4);
    const room = card.height - 2 * corner;
    const kind = rows.some(({ stream }) => stream !== undefined) ? "stream" : side === "left" ? "arrow" : "line";
    const step = rows.length === 1 ? 0 : Math.min(PORT[kind], room / (rows.length - 1));
    const level = (at: Place) => at.y + at.height / 2;
    // The first is level with its row where the card is that high, so a single one is a straight line.
    const top = card.y + corner;
    const first = Math.min(Math.max(level(rows[0]!.at), top), top + room - step * (rows.length - 1));
    return rows.map(({ at, color, arrow, stream }, i) => {
      const port = first + i * step;
      const drawn =
        side === "left"
          ? curve(at.x + at.width, level(at), card.x, port, color, arrow)
          : curve(card.x + card.width, port, at.x, level(at), color, arrow);
      if (stream === undefined) return drawn;
      // Every curve is drawn from left to right, so what flows from the card to a row at its left flows against it.
      return { ...drawn, dot: null, stream: [stream.width, side === "left" ? -stream.speed : stream.speed] as const };
    });
  });
}

/** A curve from `x0`, `y0` to `x1`, `y1`; the stretch it bends over does not depend on how it ends. */
function curve(x0: number, y0: number, x1: number, y1: number, color: string, arrow: boolean): Curve {
  const tip = x1 - ARROW.off;
  const level = tip - ARROW.long;
  const bend = (level - x0) / 2;
  return {
    line: [x0, y0, x0 + bend, y0, level - bend, y1, level, y1, arrow ? level : x1, y1],
    color,
    arrow: arrow ? [tip, y1, level, y1 - ARROW.half, level, y1 + ARROW.half] : null,
    dot: arrow ? null : [x1, y1],
    stream: null,
  };
}

/**
 * The one arrow up into `card` from the first of the rows under it, where who reaches the thing stands below it (two
 * columns). It runs between the words of the rows' head and its *Change…* at the right end.
 */
export function up(card: Place, row: Place, color: string): Curve {
  const x = card.x + (card.width * 4) / 7;
  const tip = card.y + card.height + ARROW.off;
  const level = tip + ARROW.long;
  return {
    line: [x, row.y, x, row.y, x, level, x, level, x, level],
    color,
    arrow: [x, tip, x - ARROW.half, level, x + ARROW.half, level],
    dot: null,
    stream: null,
  };
}

/** How much of a list stays in sight above or below a line it scrolls to. */
const KEPT = 24;

/** Where a list scrolls to so that `line` is seen in it, as little as it can; null while it is. Both by the list's content. */
export function kept(line: Pick<Place, "y" | "height">, seen: Pick<Place, "y" | "height">): number | null {
  if (line.y < seen.y) return Math.max(0, line.y - KEPT);
  if (line.y + line.height > seen.y + seen.height) return Math.max(0, line.y + line.height + KEPT - seen.height);
  return null;
}
