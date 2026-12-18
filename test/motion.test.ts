// The soft transitions' timing and their end states (client/motion.ts): invariant L11. What runs on the screen
// (client/soft.tsx) asks glideFrom for each move and partLook for each drawing, and hands Animated.timing the move and
// motionEasing, so the tests check the moves the screen starts. Animated.timing runs from where the value stands to
// toValue along the curve: with the curve's ends at 0 and 1 and no overshoot, it ends exactly at toValue.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { glideFrom, MOTION_MS, motionEasing, motionMs, partLook } from "../client/motion";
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
    fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.constantFrom<0 | 1>(0, 1), (now, target) => {
      const move = glideFrom(now, target, true);
      assert.ok(
        move === null || (move.toValue === target && move.duration === 0),
        `${now} to ${target}: ${JSON.stringify(move)}`,
      );
    }),
    OPTIONS,
  );
});

test("L11: a move ends exactly at its target, and a part at rest is drawn as without a move: open free, closed not there", () => {
  // Opening and closing from rest: the whole way, MOTION_MS long, to exactly the target.
  assert.deepEqual(glideFrom(0, 1, false), { toValue: 1, duration: MOTION_MS });
  assert.deepEqual(glideFrom(1, 0, false), { toValue: 0, duration: MOTION_MS });
  // Standing at its target already: no move, the value is at rest.
  assert.equal(glideFrom(0, 0, false), null);
  assert.equal(glideFrom(1, 1, false), null);
  // The curve Animated.timing runs along starts where the value stands, ends at the target and never overshoots.
  assert.equal(motionEasing(0), 0);
  assert.equal(motionEasing(1), 1);
  for (let i = 1; i <= 1000; i++) {
    const [before, now] = [motionEasing((i - 1) / 1000), motionEasing(i / 1000)];
    assert.ok(now >= before && now <= 1, `t = ${i / 1000}: ${now}`);
  }
  // At rest no height, opacity or transform is left: open as without a move, closed not drawn at all.
  assert.deepEqual(partLook(true, false), { kind: "free" });
  assert.deepEqual(partLook(false, false), { kind: "none" });
  // While it moves, a part on its way closed is no longer reached or read; one on its way open is.
  assert.deepEqual(partLook(false, true), { kind: "moving", hidden: true });
  assert.deepEqual(partLook(true, true), { kind: "moving", hidden: false });
});

test("L11: a second click during a move turns it back from where it stands, at the same speed, and it ends at its target", () => {
  fc.assert(
    fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.constantFrom<0 | 1>(0, 1), (now, target) => {
      // Clicked again part way: the value stands at `now`, and the new move goes from there to the other end.
      const move = glideFrom(now, target, false);
      if (now === target) return assert.equal(move, null);
      assert.ok(move !== null);
      assert.equal(move.toValue, target);
      // The same speed: the way left over the whole way, of the whole length.
      assert.ok(move.duration > 0 && move.duration <= MOTION_MS, `duration ${move.duration}`);
      assert.ok(
        Math.abs(move.duration - MOTION_MS * Math.abs(target - now)) < 1e-9,
        `duration ${move.duration} for ${Math.abs(target - now)}`,
      );
    }),
    OPTIONS,
  );
});
