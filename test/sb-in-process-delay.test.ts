// The in-process fake `paseo`'s delay (`inProcess` in `test/switchboard/stage3.ts`) against the clock the RPC's one
// time limit reads: `MONOTONIC` in `server/deadline.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MONOTONIC } from "../server/deadline";
import { monotonicDelay } from "./switchboard/stage3";

test("the in-process fake's delay lasts its ms by the deadline's clock, even when Date.now() shows them passed sooner", async (t) => {
  const ms = 200;
  // `Date.now()` counts whole ms, so it can show a ms passed when only a part of one has, by the monotonic clock; here
  // it shows all of `ms` passed right after the delay read it first, which a delay timed by `Date.now()` takes as done.
  const realNow = Date.now.bind(Date);
  let reads = 0;
  t.mock.method(Date, "now", () => realNow() + (reads++ === 0 ? 0 : ms));
  const started = MONOTONIC.now();
  await monotonicDelay(ms);
  const took = MONOTONIC.now() - started;
  assert.ok(took >= ms, `the delay took ${took} ms by the deadline's clock, not at least ${ms}`);
});
