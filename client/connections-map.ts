import { BOX_TEXTS } from "./boxes-texts";
import type { Dot } from "./boxes-view";
import { MAP, mapGaps } from "./connections-layout";
import { JUMPS, markOf, moreView, noticesOf, type Jump, type Mark, type MoreView, type Notice } from "./connections-list";
import type { ConnectionsModel, ModelProject } from "./connections-model";
import { CONNECTION_TEXTS } from "./connections-texts";

/*
 * The Connections tab as a map, made from the model (`client/connections-model.ts`), like the list:
 * three columns (Claude accounts, projects, services) with a line from each project to its account
 * and to each of its services. Pressing a node selects it: what belongs to it stays lit, its lines
 * are drawn strong, the rest is dimmed, and a card below says what it is. View only, names only, as
 * the list; the details of a project are the list's More (`moreView`), its jumps the list's
 * (`JUMPS`). The screen only draws this; where a line runs comes from `routes`.
 */

export type MapKind = "account" | "project" | "service";

/** What is selected: an account by its name, a project by its ID, a service by its entry (a service name or `bundle:NAME`). */
export interface Selection {
  kind: MapKind;
  key: string;
}

export interface MapNode {
  /** `account:NAME`, `project:ID` or `service:ENTRY`. */
  id: string;
  kind: MapKind;
  key: string;
  /** The display name, title or label. */
  label: string;
  /** An account's mark; null for the others. */
  mark: Mark | null;
  /** A project's box dot; null without one, and for the others. */
  dot: Dot | null;
  /** How many projects an account or a service has; null for a project. */
  count: string | null;
  selected: boolean;
  dimmed: boolean;
  /** What it is and what it relates to, for a screen reader. */
  accessibilityLabel: string;
}

/** What a column says instead of its nodes: still loading, cannot be read, or that there is none. */
export interface MapNote {
  text: string;
  hint: string | null;
  jump: Jump | null;
}

export interface MapColumn {
  key: "accounts" | "projects" | "services";
  title: string;
  nodes: MapNode[];
  note: MapNote | null;
}

/** A line, always from a node of a column to one of the next: an account to a project, a project to a service. */
export interface MapEdge {
  from: string;
  to: string;
  kind: "account" | "service";
  /** An account line's colour: its account's mark slot; null for a service line. */
  slot: number | null;
  strong: boolean;
}

export type MapCard =
  | { kind: "project"; id: string; title: string; more: MoreView }
  | {
      kind: "account" | "service";
      title: string;
      mark: Mark | null;
      /** "2 projects". */
      count: string;
      extra: string | null;
      /** Its projects; pressing one selects it. */
      chips: { id: string; title: string }[];
      /** What it says without projects. */
      empty: string | null;
      jump: Jump;
    };

export interface MapView {
  /** The selection as shown: null when nothing is selected or its item has gone. */
  selection: Selection | null;
  columns: MapColumn[];
  /** Whether projects keep a place for a box dot: only with a box overview, also while it loads. */
  dots: boolean;
  edges: MapEdge[];
  legend: { box: string | null; uses: string };
  /** What to do, without a selection. */
  hint: string | null;
  /** The words of the button that clears the selection; null without one. */
  clear: string | null;
  /** The box list's sentence when it cannot be had; the settings' sentences stand in their columns. */
  notices: Notice[];
  /** One plain sentence instead of the map: no projects. */
  empty: { label: string; hint: string | null } | null;
  /** What is selected, below the map; null without a selection. */
  card: MapCard | null;
  /** The gap before each column, wide enough for its lanes. */
  gaps: ReturnType<typeof mapGaps>;
}

const idOf = (kind: MapKind, key: string) => `${kind}:${key}`;

/** What a node is, read aloud before its name; a project is said by its title alone. */
const KIND_WORDS: Record<MapKind, string | null> = { account: CONNECTION_TEXTS.claude, project: null, service: CONNECTION_TEXTS.service };

/** A node pressed: selected, or cleared when it was the one selected. */
export function select(current: Selection | null, pressed: Selection): Selection | null {
  return current !== null && current.kind === pressed.kind && current.key === pressed.key ? null : pressed;
}

/** For a project its account and services; for an account its projects and their services; for a service its projects and their accounts. */
function relatedTo(model: ConnectionsModel, sel: Selection): Set<string> {
  const lit = new Set([idOf(sel.kind, sel.key)]);
  const uses = (p: ModelProject, account: boolean, services: boolean) => {
    lit.add(idOf("project", p.id));
    if (account && p.account !== null) lit.add(idOf("account", p.account.name));
    if (services) for (const e of p.entries ?? []) lit.add(idOf("service", e.entry));
  };
  for (const p of model.projects) {
    if (sel.kind === "project" && p.id === sel.key) uses(p, true, true);
    if (sel.kind === "account" && p.account?.name === sel.key) uses(p, false, true);
    if (sel.kind === "service" && p.entries?.some((e) => e.entry === sel.key)) uses(p, true, false);
  }
  return lit;
}

export function mapView(model: ConnectionsModel, wanted: Selection | null): MapView {
  const users = (kind: "account" | "service", key: string) =>
    model.projects.filter((p) => (kind === "account" ? p.account?.name === key : p.entries?.some((e) => e.entry === key)));
  const listed = model.accounts.length > 0;
  const dots = model.boxes === "ready" || model.boxes === "loading";

  const edges: Omit<MapEdge, "strong">[] = model.projects.flatMap((p) => [
    ...(p.account === null ? [] : [{ from: idOf("account", p.account.name), to: idOf("project", p.id), kind: "account" as const, slot: p.account.slot }]),
    ...(p.entries ?? []).map((e) => ({ from: idOf("project", p.id), to: idOf("service", e.entry), kind: "service" as const, slot: null })),
  ]);
  const nodeIds = new Set([
    ...model.accounts.map((a) => idOf("account", a.name)),
    ...model.projects.map((p) => idOf("project", p.id)),
    ...(model.entries ?? []).map((e) => idOf("service", e.entry)),
  ]);
  const selection = wanted !== null && nodeIds.has(idOf(wanted.kind, wanted.key)) ? wanted : null;
  const lit = selection === null ? null : relatedTo(model, selection);
  /** A line between two lit nodes is one of the selection's: by `relatedTo`, two lit nodes are joined only through it. */
  const strongLine = (e: Omit<MapEdge, "strong">) => lit !== null && lit.has(e.from) && lit.has(e.to);

  const node = (kind: MapKind, key: string, label: string, patch: Partial<MapNode>, parts: string[]): MapNode => {
    const id = idOf(kind, key);
    return {
      id,
      kind,
      key,
      label,
      mark: null,
      dot: null,
      count: null,
      selected: selection !== null && selection.kind === kind && selection.key === key,
      dimmed: lit !== null && !lit.has(id),
      accessibilityLabel: CONNECTION_TEXTS.nodeLabel(KIND_WORDS[kind], label, parts),
      ...patch,
    };
  };
  const counted = (kind: "account" | "service", key: string, label: string, patch: Partial<MapNode>) => {
    const n = users(kind, key).length;
    return node(kind, key, label, { count: String(n), ...patch }, [CONNECTION_TEXTS.projectCount(n)]);
  };

  const note = (text: string, hint: string | null = null, jump: Jump | null = null): MapNote => ({ text, hint, jump });
  const accounts: MapColumn = {
    key: "accounts",
    title: CONNECTION_TEXTS.tiles.accounts,
    nodes: model.accounts.map((a) => counted("account", a.name, a.label, { mark: markOf(a).mark })),
    note:
      model.claude === "loading"
        ? note(CONNECTION_TEXTS.checking)
        : model.claude === "unreadable"
          ? note(CONNECTION_TEXTS.claudeUnreadable, CONNECTION_TEXTS.saysWhy("claude"), JUMPS.claudeTab)
          : listed
            ? null
            : note(CONNECTION_TEXTS.noAccounts, null, JUMPS.addAccount),
  };
  const projects: MapColumn = {
    key: "projects",
    title: CONNECTION_TEXTS.tiles.projects,
    nodes: model.projects.map((p) => {
      const parts = [
        ...(model.claude === "ready" && listed ? [p.account?.label ?? CONNECTION_TEXTS.noAccount] : []),
        ...(p.entries === null ? [] : [CONNECTION_TEXTS.serviceCount(p.entries.length)]),
        ...(p.box === null ? [] : [p.box.word]),
      ];
      return node("project", p.id, p.title, { dot: p.box?.dot ?? null }, parts);
    }),
    note: null,
  };
  const services: MapColumn = {
    key: "services",
    title: CONNECTION_TEXTS.tiles.services,
    nodes: (model.entries ?? []).map((e) => counted("service", e.entry, e.label, {})),
    note:
      model.vault === "loading"
        ? note(CONNECTION_TEXTS.checking)
        : model.vault === "unreadable"
          ? note(CONNECTION_TEXTS.vaultUnreadable, CONNECTION_TEXTS.saysWhy("vault"), JUMPS.vaultTab)
          : model.entries?.length === 0
            ? note(CONNECTION_TEXTS.noServices)
            : null,
  };

  return {
    selection,
    columns: [accounts, projects, services],
    dots,
    edges: edges.map((e) => ({ ...e, strong: strongLine(e) })),
    legend: { box: dots ? CONNECTION_TEXTS.boxRunning : null, uses: CONNECTION_TEXTS.uses },
    hint: selection === null ? CONNECTION_TEXTS.pick : null,
    clear: selection === null ? null : CONNECTION_TEXTS.showAll,
    notices: noticesOf(model).filter((n) => n.key === "boxes"),
    empty: model.projects.length === 0 ? { label: CONNECTION_TEXTS.noProjects, hint: CONNECTION_TEXTS.noProjectsHint } : null,
    gaps: mapGaps(model.accounts.length, model.entries?.length ?? 0),
    card: selection === null ? null : cardOf(model, selection, users(selection.kind === "account" ? "account" : "service", selection.key)),
  };
}

function cardOf(model: ConnectionsModel, sel: Selection, users: ModelProject[]): MapCard {
  if (sel.kind === "project") {
    const p = model.projects.find((q) => q.id === sel.key)!;
    return { kind: "project", id: p.id, title: p.title, more: moreView(p, model.vault) };
  }
  const chips = users.map((p) => ({ id: p.id, title: p.title }));
  const count = CONNECTION_TEXTS.projectCount(chips.length);
  if (sel.kind === "account") {
    const a = model.accounts.find((b) => b.name === sel.key)!;
    return {
      kind: "account",
      title: a.label,
      mark: markOf(a).mark,
      count,
      extra: a.active ? BOX_TEXTS.activeAccount : null,
      chips,
      empty: chips.length === 0 ? CONNECTION_TEXTS.accountUnused : null,
      jump: JUMPS.claudeTab,
    };
  }
  const e = model.entries!.find((f) => f.entry === sel.key)!;
  return { kind: "service", title: e.label, mark: null, count, extra: null, chips, empty: null, jump: JUMPS.vaultTab };
}

/** A node's place in the map, as measured on screen. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** A straight piece of a line, across or down; or a corner where it turns, drawn as two borders of a square with one round end. */
export type Piece =
  | { kind: "bar"; left: number; top: number; width: number; height: number }
  | { kind: "corner"; left: number; top: number; size: number; corner: Corner };
export type Corner = "TopLeft" | "TopRight" | "BottomLeft" | "BottomRight";

/**
 * A line as drawn: from its source's right edge middle across to its owner's lane, along the lane,
 * and across into its target's left edge middle (`points`), as bars and rounded corners (`pieces`).
 */
export interface Route extends MapEdge {
  points: Point[];
  lane: number;
  thickness: number;
  /** The thickness as drawn, in whole device pixels: a corner's borders take it. */
  stroke: number;
  pieces: Piece[];
}

export type ColumnKey = MapColumn["key"];

/** A node of the map now, measured: its column and its place in the map. */
export interface Placed {
  column: ColumnKey;
  rect: Rect;
}

/** The lines of one gap: from the column before it to the column after it, each owned by a node of one of them. */
interface Gap {
  left: number;
  right: number;
  /** Where its lanes may lie. */
  from: number;
  to: number;
  /** Whose lane a line runs on: an account's (it fans out to its projects) or a service's (its projects come to it). */
  owner(e: MapEdge): string;
}

const middle = (r: Rect) => r.y + r.height / 2;
const ROW = 2 * MAP.ports.step;
/** Where a line leaves a node: the even row nearest its middle. */
const exitAt = (r: Rect) => ROW * Math.round(middle(r) / ROW);
/** Where a line reaches a node: the odd row nearest its middle, never an even one. */
const entryAt = (r: Rect) => ROW * Math.round((middle(r) - MAP.ports.step) / ROW) + MAP.ports.step;

/**
 * Where each line runs, only across and down, leaving its source on an even row near its middle and
 * reaching its target on an odd one (`MAP.ports`): every account has a lane of its own between the
 * accounts and the projects, every service one near the services, so each reads as a small tree.
 * The lanes of a gap lie evenly apart inside it, a margin from the nodes, in the order of their
 * owners down the column or the reverse, whichever makes fewer lines cross. A line whose nodes are
 * not both measured yet is left out. Pieces lie on whole device pixels, `ratio` of them to a point.
 */
export function routes(edges: readonly MapEdge[], nodes: ReadonlyMap<string, Placed>, ratio = 1): Route[] {
  const rects = new Map([...nodes].map(([id, n]) => [id, n.rect]));
  const measured = edges.filter((e) => rects.has(e.from) && rects.has(e.to));
  const edgeOf = (column: ColumnKey, side: "left" | "right") => {
    const xs = [...nodes.values()].filter((n) => n.column === column).map(({ rect: r }) => (side === "right" ? r.x + r.width : r.x));
    return side === "right" ? Math.max(...xs) : Math.min(...xs);
  };
  const gapOf = (kind: MapEdge["kind"]): Gap => {
    const [before, after] = kind === "account" ? (["accounts", "projects"] as const) : (["projects", "services"] as const);
    const left = edgeOf(before, "right");
    const right = edgeOf(after, "left");
    const from = left + MAP.lanes.margin + (kind === "service" ? MAP.lanes.lead : 0);
    return { left, right, from, to: right - MAP.lanes.margin, owner: (e) => (kind === "account" ? e.from : e.to) };
  };
  const lanes = new Map<string, number>();
  for (const kind of ["account", "service"] as const) {
    const lines = measured.filter((e) => e.kind === kind);
    if (lines.length === 0) continue;
    const gap = gapOf(kind);
    const owners = [...new Set(lines.map(gap.owner))].sort((a, b) => middle(rects.get(a)!) - middle(rects.get(b)!) || (a < b ? -1 : 1));
    const place = (order: string[]) => new Map(order.map((o, i) => [o, gap.from + ((i + 0.5) * (gap.to - gap.from)) / order.length]));
    const down = place(owners);
    const up = place([...owners].reverse());
    const chosen = crossings(lines, rects, gap, up) < crossings(lines, rects, gap, down) ? up : down;
    for (const [owner, x] of chosen) lanes.set(owner, x);
  }
  return measured.map((e) => {
    const start = { x: rects.get(e.from)!.x + rects.get(e.from)!.width, y: exitAt(rects.get(e.from)!) };
    const end = { x: rects.get(e.to)!.x, y: entryAt(rects.get(e.to)!) };
    const lane = lanes.get(e.kind === "account" ? e.from : e.to)!;
    const thickness = e.strong ? MAP.line.strong : MAP.line.faint;
    return { ...e, points: [start, { x: lane, y: start.y }, { x: lane, y: end.y }, end], lane, thickness, stroke: strokeOf(thickness, ratio), pieces: pieces(start, end, lane, thickness, ratio) };
  });
}

/** How often the lines of a gap cross, with its owners' lanes at `lanes`: a piece across meets another owner's lane where that lane runs. */
function crossings(lines: readonly MapEdge[], rects: ReadonlyMap<string, Rect>, gap: Gap, lanes: ReadonlyMap<string, number>): number {
  const spans = new Map<string, [number, number]>();
  for (const e of lines) {
    const ys = [exitAt(rects.get(e.from)!), entryAt(rects.get(e.to)!)];
    const [lo, hi] = spans.get(gap.owner(e)) ?? [Infinity, -Infinity];
    spans.set(gap.owner(e), [Math.min(lo, ...ys), Math.max(hi, ...ys)]);
  }
  // The pieces across, each once: the lines of one owner share the piece at their owner's node.
  const across = new Map<string, [string, number, number, number]>();
  for (const e of lines) {
    const own = gap.owner(e);
    const x = lanes.get(own)!;
    for (const piece of [[own, gap.left, x, exitAt(rects.get(e.from)!)], [own, x, gap.right, entryAt(rects.get(e.to)!)]] as const) {
      across.set(piece.join(" "), [...piece]);
    }
  }
  let count = 0;
  for (const [own, a, b, y] of across.values()) {
    for (const [other, [lo, hi]] of spans) {
      const at = lanes.get(other)!;
      if (other !== own && a < at && at < b && lo < y && y < hi) count++;
    }
  }
  return count;
}

/** A line's thickness in whole device pixels, at least one. */
const strokeOf = (thickness: number, ratio: number) => Math.max(1, Math.round(thickness * ratio)) / ratio;

/**
 * A line from `start` to `end` turning on `lane`, as bars and corners on whole device pixels
 * (`ratio` of them to a point), so every piece has one stroke width and meets the next flush: each
 * corner a square of the radius plus half the stroke, smaller where the line goes down less than
 * two of them. Rows are a step at least the strong stroke apart (`MAP.ports`), so there is always
 * room for both corners.
 */
function pieces(start: Point, end: Point, lane: number, thickness: number, ratio: number): Piece[] {
  const snap = (v: number) => Math.round(v * ratio) / ratio;
  const floor = (v: number) => Math.floor(v * ratio + 1e-9) / ratio;
  const t = strokeOf(thickness, ratio);
  const [sx, ex] = [snap(start.x), snap(end.x)];
  // The stroke's edges: the top of each row's stroke and the left of the lane's.
  const [top1, top2] = [snap(start.y - thickness / 2), snap(end.y - thickness / 2)];
  const left = snap(lane - thickness / 2);
  const across = (x1: number, x2: number, top: number): Piece => ({ kind: "bar", left: Math.min(x1, x2), top, width: Math.abs(x2 - x1), height: t });
  const along = (y1: number, y2: number): Piece => ({ kind: "bar", left, top: Math.min(y1, y2), width: t, height: Math.abs(y2 - y1) });
  if (top1 === top2) return [across(sx, ex, top1)];
  const size = Math.max(t, floor(Math.min(MAP.lanes.radius + t / 2, (Math.abs(top2 - top1) + t) / 2)));
  const turn = left + t - size;
  if (top2 > top1) {
    return [
      across(sx, turn, top1),
      { kind: "corner", left: turn, top: top1, size, corner: "TopRight" },
      along(top1 + size, top2 + t - size),
      { kind: "corner", left, top: top2 + t - size, size, corner: "BottomLeft" },
      across(left + size, ex, top2),
    ];
  }
  return [
    across(sx, turn, top1),
    { kind: "corner", left: turn, top: top1 + t - size, size, corner: "BottomRight" },
    along(top2 + size, top1 + t - size),
    { kind: "corner", left, top: top2, size, corner: "TopLeft" },
    across(left + size, ex, top2),
  ];
}

/**
 * Each node of the map now, measured, with its column and its place in the map: its column's place
 * plus its place in the column, as `onLayout` reports both. A node measured once but no longer in
 * the map, or whose column is not measured yet, has none, so a gone node never moves the lanes.
 */
export function placed(
  columns: readonly { key: ColumnKey; nodes: readonly { id: string }[] }[],
  at: Readonly<Partial<Record<ColumnKey, Point>>>,
  measured: Readonly<Record<string, Rect>>,
): Map<string, Placed> {
  return new Map(
    columns.flatMap(({ key, nodes }) => {
      const origin = at[key];
      if (origin === undefined) return [];
      return nodes.flatMap(({ id }) => {
        const rect = measured[id];
        return rect === undefined ? [] : [[id, { column: key, rect: { ...rect, x: rect.x + origin.x, y: rect.y + origin.y } }] as const];
      });
    }),
  );
}
