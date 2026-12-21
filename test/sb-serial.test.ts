// createSerialQueue (server/switchboard/serial.ts): one queue per key, and a key leaves the queue's map once its work
// is done, also after a failure, so its keys (agent ids, projects) do not pile up (docs/classes/unbounded-client-keys.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { createSerialQueue } from "../server/switchboard/serial";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 119, numRuns: 200 });

/** Lets every promise callback queued so far run, a few rounds deep. */
async function drainTicks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("serial queue: work for one key runs one after another, different keys side by side", async () => {
  const queue = createSerialQueue();
  const events: string[] = [];
  const gates = new Map<string, () => void>();
  const work = (name: string) => () =>
    new Promise<string>((resolve) => {
      events.push(`start ${name}`);
      gates.set(name, () => {
        events.push(`end ${name}`);
        resolve(name);
      });
    });
  const a1 = queue.run("a", work("a1"));
  const a2 = queue.run("a", work("a2"));
  const b1 = queue.run("b", work("b1"));
  await drainTicks();
  assert.deepEqual(events, ["start a1", "start b1"]);
  gates.get("a1")!();
  await drainTicks();
  assert.deepEqual(events, ["start a1", "start b1", "end a1", "start a2"]);
  gates.get("b1")!();
  gates.get("a2")!();
  assert.deepEqual(await Promise.all([a1, a2, b1]), ["a1", "a2", "b1"]);
  await drainTicks();
  assert.equal(queue.size(), 0);
});

test("serial queue: a failed piece of work fails its own call only, the next for its key still runs, and the key leaves the map", async () => {
  const queue = createSerialQueue();
  const failed = queue.run("a", () => Promise.reject(new Error("boom")));
  const next = queue.run("a", () => Promise.resolve("after"));
  await assert.rejects(failed, /boom/);
  assert.equal(await next, "after");
  await drainTicks();
  assert.equal(queue.size(), 0);

  const alone = queue.run("b", () => Promise.reject(new Error("alone")));
  await assert.rejects(alone, /alone/);
  await drainTicks();
  assert.equal(queue.size(), 0);
});

test("serial queue: for any keys and outcomes, each key's work runs in order without overlap, and once all is done no key is left", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.record({ key: fc.integer({ min: 0, max: 30 }), fails: fc.boolean(), ticks: fc.nat(3) }), {
        maxLength: 60,
      }),
      async (jobs) => {
        const queue = createSerialQueue();
        const running = new Set<number>();
        const started: Array<{ key: number; index: number }> = [];
        const calls = jobs.map(({ key, fails, ticks }, index) =>
          queue.run(String(key), async () => {
            assert.ok(!running.has(key), `key ${key} runs twice at once`);
            running.add(key);
            started.push({ key, index });
            for (let i = 0; i < ticks; i++) await Promise.resolve();
            running.delete(key);
            if (fails) throw new Error(`job ${index}`);
            return index;
          }),
        );
        const results = await Promise.allSettled(calls);
        results.forEach((r, i) => assert.equal(r.status, jobs[i]!.fails ? "rejected" : "fulfilled"));
        for (const key of new Set(jobs.map((j) => j.key))) {
          const order = started.filter((s) => s.key === key).map((s) => s.index);
          assert.deepEqual(
            order,
            [...order].sort((x, y) => x - y),
          );
        }
        await drainTicks();
        assert.equal(queue.size(), 0, `keys left after ${jobs.length} jobs`);
      },
    ),
    params,
  );
});
