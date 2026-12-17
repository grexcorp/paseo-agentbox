/*
 * The soft transitions' length and curve, in one place (invariant L11): every part that opens or closes and every
 * highlight on the Connections map moves for MOTION_MS, eased out as Easing.out(Easing.cubic), and not at all under
 * Reduce Motion. Pure, for the tests; client/soft.tsx hands these numbers to Animated.timing.
 */

/** How long a whole move takes, in ms (the owner's choice "Calm"). */
export const MOTION_MS = 250;

/** Easing.out(Easing.cubic) as a plain function: 1 - (1 - t) ** 3. */
export function motionEasing(t: number): number {
  return 1 - (1 - t) ** 3;
}

/** 0 under Reduce Motion, else MOTION_MS. */
export function motionMs(reduced: boolean): number {
  return reduced ? 0 : MOTION_MS;
}

/**
 * Length of a move from `from` to `to` when the whole way is `span`: MOTION_MS * |to - from| / span, at most
 * MOTION_MS, 0 when reduced or from === to. A move turned back part way so keeps the speed of a whole one.
 */
export function moveMs(from: number, to: number, span: number, reduced: boolean): number {
  if (reduced || from === to || !(span > 0)) return 0;
  return motionMs(reduced) * Math.min(1, Math.abs(to - from) / span);
}

/** Where a move stands `elapsed` ms after it began; exactly `to` when ms <= 0 or elapsed >= ms. */
export function valueAt(from: number, to: number, ms: number, elapsed: number): number {
  if (ms <= 0 || elapsed >= ms) return to;
  return from + (to - from) * motionEasing(Math.max(0, elapsed) / ms);
}

/** How a part that opens is drawn: not at all, free (no height or opacity, as without a move), or moving. */
export type PartLook = { kind: "none" } | { kind: "free" } | { kind: "moving"; hidden: boolean };

/** none = closed at rest (not drawn), free = open at rest, moving: hidden while on its way closed. */
export function partLook(open: boolean, moving: boolean): PartLook {
  if (moving) return { kind: "moving", hidden: !open };
  return open ? { kind: "free" } : { kind: "none" };
}
