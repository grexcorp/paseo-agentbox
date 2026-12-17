// The soft transitions' timing and their end states (client/motion.ts): invariant L11. What runs on the screen
// (client/soft.tsx) hands Animated.timing these numbers and this curve, so the tests run the same move.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { MOTION_MS, motionEasing, motionMs, moveMs, partLook, valueAt } from "../client/motion";
import { propertyOptions } from "./property";

const OPTIONS = propertyOptions({ seed: 2112, numRuns: 300 });

test("L11: the move's length and curve come from one place: 250 ms, eased out as Easing.out(Easing.cubic)", () => {
  assert.equal(MOTION_MS, 250);
  assert.equal(motionMs(false), MOTION_MS);
  assert.equal(motionEasing(0), 0);
  assert.equal(motionEasing(1), 1);
  // Easing.out(f) is 1 - f(1 - t), and Easing.cubic is t ** 3.
  for (let i = 0; i <= 100; i++) {
    const t = i / 100;
    assert.ok(Math.abs(motionEasing(t) - (1 - (1 - t) ** 3)) < 1e-12, `t = ${t}`);
  }
});

test("L11: under Reduce Motion every move takes 0 ms and stands at its target at once", () => {
  assert.equal(motionMs(true), 0);
  fc.assert(
    fc.property(fc.double({ min: 0, max: 2000, noNaN: true }), fc.double({ min: 0, max: 2000, noNaN: true }), (from, to) => {
      assert.equal(moveMs(from, to, Math.max(1, Math.abs(to - from)), true), 0);
      assert.equal(valueAt(from, to, 0, 0), to);
    }),
    OPTIONS,
  );
});

test("L11: a move ends exactly at its target, and a part at rest is drawn as without a move: open free, closed not there", () => {
  fc.assert(
    fc.property(fc.double({ min: 1, max: 2000, noNaN: true }), fc.integer({ min: 0, max: 1000 }), (height, late) => {
      // Opening: the height from 0 to what the content measures, the content's opacity from 0 to 1; closing back.
      assert.equal(valueAt(0, height, MOTION_MS, MOTION_MS + late), height);
      assert.equal(valueAt(height, 0, MOTION_MS, MOTION_MS + late), 0);
      assert.equal(valueAt(0, 1, MOTION_MS, MOTION_MS + late), 1);
      assert.equal(valueAt(1, 0, MOTION_MS, MOTION_MS + late), 0);
      // It starts where it stands: no jump at its first frame.
      assert.equal(valueAt(0, height, MOTION_MS, 0), 0);
      assert.equal(valueAt(height, 0, MOTION_MS, 0), height);
    }),
    OPTIONS,
  );
  // At rest no height, opacity or transform is left: open as without a move, closed not drawn at all.
  assert.deepEqual(partLook(true, false), { kind: "free" });
  assert.deepEqual(partLook(false, false), { kind: "none" });
  // While it moves, a part on its way closed is no longer reached or read; one on its way open is.
  assert.deepEqual(partLook(false, true), { kind: "moving", hidden: true });
  assert.deepEqual(partLook(true, true), { kind: "moving", hidden: false });
});

test("L11: a second click during a move turns it back from where it stands, at the same speed, and it ends at its target", () => {
  fc.assert(
    fc.property(fc.double({ min: 1, max: 2000, noNaN: true }), fc.integer({ min: 1, max: MOTION_MS - 1 }), fc.boolean(), (span, after, opening) => {
      const [from, to] = opening ? [0, span] : [span, 0];
      const first = moveMs(from, to, span, false);
      assert.equal(first, MOTION_MS);
      // Clicked again part way: the new move starts where the first one stands and goes back.
      const here = valueAt(from, to, first, after);
      const back = moveMs(here, from, span, false);
      assert.ok(back > 0 && back <= MOTION_MS, `back ${back}`);
      // The same speed: the way left over the whole way, of the whole length.
      assert.ok(Math.abs(back - (MOTION_MS * Math.abs(from - here)) / span) < 1, `back ${back} for ${Math.abs(from - here)} of ${span}`);
      assert.equal(valueAt(here, from, back, 0), here);
      assert.equal(valueAt(here, from, back, back), from);
      // Each step lies between where it turned and where it goes: it never overshoots.
      for (let t = 0; t <= back; t += Math.max(1, back / 20)) {
        const v = valueAt(here, from, back, t);
        assert.ok(v >= Math.min(here, from) - 1e-9 && v <= Math.max(here, from) + 1e-9, `t ${t}: ${v}`);
      }
    }),
    OPTIONS,
  );
});
