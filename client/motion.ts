/*
 * The soft transitions' length and curve, in one place (invariant L11): every part that opens or closes and every
 * highlight on the Connections map moves for MOTION_MS, eased out as Easing.out(Easing.cubic), and not at all under
 * Reduce Motion. Pure, for the tests; client/soft.tsx asks glideFrom for each move and hands it to Animated.timing.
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

/**
 * The move useGlide starts when its target is `target` and the value stands at `now` (0 to 1): none when it stands
 * there already, else to exactly `target`, over the way left (moveMs with the whole way 0 to 1).
 */
export function glideFrom(now: number, target: 0 | 1, reduced: boolean): { toValue: 0 | 1; duration: number } | null {
  if (now === target) return null;
  return { toValue: target, duration: moveMs(now, target, 1, reduced) };
}

/** How a part that opens is drawn: not at all, free (no height or opacity, as without a move), or moving. */
export type PartLook = { kind: "none" } | { kind: "free" } | { kind: "moving"; hidden: boolean };

/** none = closed at rest (not drawn), free = open at rest, moving: hidden while on its way closed. */
export function partLook(open: boolean, moving: boolean): PartLook {
  if (moving) return { kind: "moving", hidden: !open };
  return open ? { kind: "free" } : { kind: "none" };
}
