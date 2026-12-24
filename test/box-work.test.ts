import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { BoxWork, type BoxLease } from "../server/box-work";

/* Invariant B28: what waits for what while an image is made ready or old ones go (`server/box-work.ts`). */

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

test("B214: the first container of an image waits for the steps under way, not for an action that waits for the image, and actions that begin wait for it", async () => {
  const work = new BoxWork();
  const [stop, creation] = [await work.begin(), await work.begin()];
  creation.pause();
  const said: string[] = [];
  const container = gate();
  const alone = work.alone(
    async () => {
      said.push("container");
      await container.opened;
      said.push("ready");
    },
    (idle) => idle,
  );
  await turn();
  assert.equal(said.join(), "", "a step is under way");
  const late = Promise.resolve(work.begin()).then((lease: BoxLease) => {
    said.push("late");
    lease.end();
  });
  stop.end();
  await turn();
  assert.equal(said.join(), "container");
  const resumed = creation.resume().then(() => said.push("creation"));
  await turn();
  assert.equal(said.join(), "container", "nothing goes on beside it");
  container.open();
  await Promise.all([alone, late, resumed]);
  assert.deepEqual(said.slice(0, 2), ["container", "ready"]);
  assert.deepEqual(said.slice(2).sort(), ["creation", "late"]);
  // With nothing in its way an action begins at once, and a failure opens the way again.
  assert.ok(!(work.begin() instanceof Promise));
  await assert.rejects(
    work.alone(
      () => Promise.reject(new Error("planted")),
      () => Promise.resolve(),
    ),
  );
  assert.ok(!(work.begin() instanceof Promise));
});

test("B214: old images go only once no action is under way", async () => {
  let freed = 0;
  const work = new BoxWork(() => freed++);
  const [one, two] = [await work.begin(), await work.begin()];
  one.end();
  one.end();
  two.pause();
  assert.deepEqual([work.none, freed], [false, 0], "one that waits for an image is about to use it");
  await two.resume();
  two.end();
  assert.deepEqual([work.none, freed], [true, 1]);
});
