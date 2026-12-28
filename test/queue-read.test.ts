import { test } from "node:test";
import assert from "node:assert/strict";
import { answerOf, LOOK_MS, queueReader, readAgainAnswer } from "../client/queue-read";
import type { QueueRead } from "../shared/queue-rpc";

/** A daemon that answers each read with the next of `answers`, whether it still looks, and a clock that `wait` moves. */
function reads(answers: (boolean | "fails")[]) {
  let now = 1_000_000;
  const asked: unknown[] = [];
  const reader = queueReader(
    (input) => {
      asked.push(input);
      const looking = answers.shift() ?? false;
      return looking === "fails" ? Promise.reject(new Error("gone")) : Promise.resolve({ looking } as QueueRead);
    },
    () => now,
    (ms) => {
      now += ms;
      return Promise.resolve();
    },
  );
  return { reader, asked, pass: (ms: number) => void (now += ms) };
}
const plain = { look: false, again: false };

test("QT8: the tab has the queue looked at when it opens and once a minute after, and asks without it between", async () => {
  const { reader, asked, pass } = reads(["fails"]);
  await assert.rejects(reader.read());
  // One that was not answered is no look.
  await reader.read();
  await reader.read();
  pass(LOOK_MS - 1);
  await reader.read();
  pass(1);
  await reader.read();
  const look = { look: true, again: false };
  assert.deepEqual(asked, [look, look, plain, plain, look]);
});

test("QT8: Check Again looks anew, also at a file that could not be read, and ends once that is done, or not at all when it takes too long", async () => {
  const { reader, asked } = reads([false, "fails", true, true, false]);
  await reader.read();
  reader.press();
  await assert.rejects(reader.read());
  // The press is still to be answered.
  assert.equal((await reader.read()).looking, false);
  const pressed = { look: true, again: true };
  assert.deepEqual(asked, [{ look: true, again: false }, pressed, pressed, plain, plain]);
  await reader.read();
  assert.deepEqual(asked.at(-1), plain);

  const slow = reads(Array<boolean>(100).fill(true));
  slow.reader.press();
  assert.equal((await slow.reader.read()).looking, true);
  assert.ok(slow.asked.length < 30);
  // A tab that is closed meanwhile asks no more.
  const left = reads(Array<boolean>(100).fill(true));
  left.reader.press();
  const closed = new AbortController();
  closed.abort();
  await left.reader.read(closed.signal);
  assert.equal(left.asked.length, 1);
});

test("QT8: a change without an answer is not known, never done and never undone", async () => {
  assert.deepEqual(await answerOf(() => Promise.resolve({ is: "done" })), { is: "done" });
  assert.deepEqual(await answerOf(() => Promise.reject(new Error("connection lost"))), { is: "unknown" });
});

test("QT5: Read Again went through only where the queue could be read then", () => {
  const read = (cause: QueueRead["cause"]) => readAgainAnswer({ cause } as QueueRead);
  assert.deepEqual(read({ why: "unreadable" }), { is: "unreadable" });
  assert.deepEqual(readAgainAnswer(undefined), { is: "unreadable" }, "no answer");
  assert.deepEqual([read(null), read({ why: "setup" })], [{ is: "done" }, { is: "done" }], "its row says the rest");
});
