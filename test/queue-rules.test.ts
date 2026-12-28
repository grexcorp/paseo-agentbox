// The rules of the queue of tasks (server/queue/rules.ts): what is next and what holds it up, which step is possible in
// which state, and what the entries wait for after each. The store that runs them in turn: test/queue-store.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLOSED_KEPT,
  DETAIL_MAX,
  EMPTY,
  MAX_ENTRIES,
  MAX_FILE_BYTES,
  parseQueue,
  queueText,
  TEXT_MAX,
  TITLE_MAX,
  TOLD,
  type Entry,
  type Queue,
  type Told,
} from "../server/queue/format";
import {
  applyStart,
  applyStep,
  nextUp,
  placesHeld,
  QUESTIONS,
  whatHolds,
  type Answers,
  type Refusal,
  type StartStep,
  type Step,
} from "../server/queue/rules";
import { add, again, line, next, ORDER, ROOM } from "./queue-fixtures";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const idsOf = (n: number) => ({ agentId: uuid(n), key: uuid(1000 + n) });
/** A start with these IDs, whose task no send has begun for. */
const startOf = (n: number, order = ORDER) => ({ ...order, ...idsOf(n), sent: false });

/** The queue after `steps`, each of which must be taken; what comes out must be one a file may hold. */
function after(queue: Queue, ...steps: Step[]): Queue {
  for (const step of steps) {
    const made = applyStep(queue, step, 5);
    assert.ok(made.ok, `${JSON.stringify(step)}: ${JSON.stringify(made)}`);
    queue = made.queue;
    assert.deepEqual(parseQueue(queueText(queue)), queue, "a file may hold it");
  }
  return queue;
}

function start(queue: Queue, step: StartStep, n: number, answers = ROOM, unsaved = false) {
  return applyStart(queue, unsaved, answers, step, idsOf(n), 6);
}

function started(queue: Queue, number: number, n = number): Queue {
  const made = start(queue, next(number), n);
  assert.ok(made.ok, JSON.stringify(made));
  return made.queue;
}

const refusalOf = (queue: Queue, step: Step): Refusal["why"] | null => {
  const made = applyStep(queue, step, 5);
  return made.ok ? null : made.refusal.why;
};

const sends = (n: number): Step => ({ do: "sends", agentId: uuid(n) });
const works = (n: number): Step => ({ do: "works", agentId: uuid(n) });
const rests = (n: number): Step => ({ do: "yourTurn", agentId: uuid(n), why: "rests" });
const three = after(EMPTY, add("a"), add("b"), add("c"));

test("Q4: a new entry waits for the one above it, or for none when the owner says so", () => {
  assert.deepEqual(line(three), ["1 settled", "2 entry 1", "3 entry 2"]);
  assert.deepEqual(line(after(three, add("d", "none"), add("e"))).slice(3), ["4 none", "5 entry 4"]);
});

test("Q4: only Merged and Done, and Skip with the others to start, let the waiting entry start", () => {
  const resting = after(started(three, 1), works(1), rests(1));
  assert.equal(nextUp(resting), null);
  for (const how of ["merged", "done"] as const) {
    const done = after(resting, { do: "close", number: 1, how });
    assert.deepEqual(line(done), ["2 settled", "3 entry 2"]);
    assert.deepEqual(done.closed, [{ number: 1, title: "a", text: null, how, at: 5, agentId: uuid(1) }]);
  }
  const freed = after(resting, { do: "skip", number: 1, others: "start" });
  assert.deepEqual(line(freed), ["2 settled", "3 entry 2"]);
  const stays = after(resting, { do: "skip", number: 1, others: "stay" });
  assert.deepEqual(line(stays), ["2 skipped 1", "3 entry 2"]);
  assert.equal(nextUp(stays), null);
  assert.equal(stays.closed[0]?.how, "skipped");
  // Until the owner changes what it waits for: neither its text nor its place frees it.
  const touched = after(
    stays,
    { do: "edit", number: 2, text: "Something else." },
    { do: "move", number: 2, before: null },
  );
  assert.deepEqual(line(touched), ["3 skipped 1", "2 skipped 1"]);
  assert.deepEqual(line(after(stays, { do: "edit", number: 2, waits: "none" })), ["2 none", "3 entry 2"]);
  assert.deepEqual(line(after(stays, { do: "edit", number: 2, waits: "above" })), ["2 settled", "3 entry 2"]);
});

test("Q4: what waited for a removed entry waits for what that one waited for", () => {
  assert.deepEqual(line(after(three, { do: "remove", number: 2 })), ["1 settled", "3 entry 1"]);
  assert.deepEqual(line(after(three, { do: "remove", number: 1 })), ["2 settled", "3 entry 2"]);
  const beside = after(three, { do: "edit", number: 2, waits: "none" });
  assert.deepEqual(
    line(after(beside, { do: "remove", number: 2 })),
    ["1 settled", "3 entry 1"],
    "or for the one above it, when that one didn't wait",
  );
});

test("Q4: a moved entry leaves the line and joins it at its new place, so what ran one after another still does", () => {
  const move = (number: number, before: number | null) => line(after(three, { do: "move", number, before }));
  assert.deepEqual(move(3, 2), ["1 settled", "3 entry 1", "2 entry 3"]);
  assert.deepEqual(move(1, null), ["2 settled", "3 entry 2", "1 entry 3"]);
  assert.deepEqual(move(3, 1), ["3 settled", "1 entry 3", "2 entry 1"]);
  const free = after(three, { do: "edit", number: 3, waits: "none" }, { do: "move", number: 3, before: 1 });
  assert.deepEqual(line(free), ["3 none", "1 settled", "2 entry 1"], "one that doesn't wait joins no line");
  for (const [number, before] of [
    [1, 2],
    [2, 2],
    [3, null],
  ] as const)
    assert.equal(after(three, { do: "move", number, before }), three, "already there");
  assert.equal(refusalOf(three, { do: "move", number: 1, before: 9 }), "unknownEntry");
});

test("Q4: an entry that waits further up keeps that when another is put right above it", () => {
  const queue = after(three, add("d"), { do: "edit", number: 3, waits: "none" });
  // 4, which waits for 3, right above 2: it waits for 1, and 2 waits for it.
  assert.deepEqual(line(after(queue, { do: "move", number: 4, before: 2 })), [
    "1 settled",
    "4 entry 1",
    "2 entry 4",
    "3 none",
  ]);
  // 3, which doesn't wait, right above 2: 2 waits for 1 still, also with 4 put between them.
  const between = after(queue, { do: "move", number: 3, before: 2 });
  assert.deepEqual(line(between), ["1 settled", "3 none", "2 entry 1", "4 entry 2"]);
  assert.deepEqual(line(after(between, { do: "move", number: 4, before: 2 })), [
    "1 settled",
    "3 none",
    "4 entry 3",
    "2 entry 1",
  ]);
});

test("Q5: every answer must be room: none and unknown each hold a start up, and are told apart", () => {
  assert.deepEqual(whatHolds(three, false, ROOM), []);
  for (const by of QUESTIONS)
    for (const answer of ["none", "unknown"] as const) {
      const answers = { ...ROOM, [by]: answer };
      assert.deepEqual(whatHolds(three, false, answers), [{ by, answer }]);
      const made = start(three, next(1), 1, answers);
      assert.deepEqual(made, { ok: false, refusal: { why: "held", holds: [{ by, answer }] } });
    }
  // An answer left out, or one no caller may give, is unknown, never room.
  for (const answer of [undefined, null, true, "yes"])
    assert.deepEqual(whatHolds(three, false, { ...ROOM, chats: answer } as unknown as Answers), [
      { by: "chats", answer: "unknown" },
    ]);
});

test("Q5: a pause, a failed write, a start under way, a start not made and a chat nobody knows finished hold all the planner's starts up; of these only a pause holds Try Again", () => {
  const free = after(three, { do: "edit", number: 2, waits: "none" });
  const paused = after(free, { do: "pause", paused: true });
  const starting = started(free, 1);
  const failed = after(starting, { do: "notStarted", agentId: uuid(1), outcome: "failed", detail: null });
  const unclear = after(starting, works(1), { do: "needsYou", agentId: uuid(1), why: "unclear", detail: null });
  for (const [queue, unsaved, hold] of [
    [paused, false, { by: "paused" }],
    [free, true, { by: "unsaved" }],
    [starting, false, { by: "starting", number: 1 }],
    [failed, false, { by: "notStarted", number: 1 }],
    [unclear, false, { by: "unclear", number: 1 }],
  ] as const) {
    assert.deepEqual(whatHolds(queue, unsaved, ROOM), [hold]);
    const number = nextUp(queue)?.number ?? 0;
    assert.deepEqual(start(queue, next(number), 9, ROOM, unsaved), {
      ok: false,
      refusal: { why: "held", holds: [hold] },
    });
  }
  // A failed turn, a question or an interrupted chat holds its own place only.
  for (const why of ["question", "failed", "interrupted"] as const) {
    const asks = after(starting, works(1), { do: "needsYou", agentId: uuid(1), why, detail: null });
    assert.deepEqual(whatHolds(asks, false, ROOM), []);
    assert.deepEqual(placesHeld(asks, null), [uuid(1)]);
  }
  assert.deepEqual(whatHolds(after(failed, { do: "skip", number: 1, others: "stay" }), false, ROOM), []);
  assert.deepEqual(placesHeld(after(failed, { do: "skip", number: 1, others: "stay" }), null), []);
  // Try Again is the owner's own press on the start not made, whatever else waits for him.
  const both = after(
    started(after(starting, works(1)), 2),
    { do: "notStarted", agentId: uuid(2), outcome: "failed", detail: null },
    { do: "needsYou", agentId: uuid(1), why: "unclear", detail: null },
  );
  const holds = [
    { by: "unclear", number: 1 },
    { by: "notStarted", number: 2 },
  ];
  assert.deepEqual(whatHolds(both, false, ROOM), holds);
  assert.deepEqual(start(after(both, add("d", "none")), next(4), 9), {
    ok: false,
    refusal: { why: "held", holds },
  });
  for (const unsaved of [false, true]) assert.equal(start(both, again(2), 9, ROOM, unsaved).ok, true);
  assert.deepEqual(start(after(both, { do: "pause", paused: true }), again(2), 9), {
    ok: false,
    refusal: { why: "held", holds: [{ by: "paused" }] },
  });
});

test("Q5: an entry holds its place until it is closed, but none against its own start", () => {
  const two = after(started(after(three, { do: "edit", number: 2, waits: "none" }), 1), works(1));
  const not = after(started(two, 2), { do: "notStarted", agentId: uuid(2), outcome: "failed", detail: null });
  assert.deepEqual(placesHeld(not, null), [uuid(1), uuid(2)]);
  assert.deepEqual(placesHeld(not, 2), [uuid(1)]);
  assert.deepEqual(placesHeld(not, 3), [uuid(1), uuid(2)], "one that waits holds none");
});

test("Q5: only the first entry that waits for none starts, with the values of its start whole", () => {
  const free = after(three, { do: "edit", number: 3, waits: "none" });
  assert.deepEqual(start(free, next(3), 1), { ok: false, refusal: { why: "notNext" } });
  assert.deepEqual(start(free, next(2), 1), { ok: false, refusal: { why: "notNext" } });
  assert.deepEqual(start(free, next(9), 1), { ok: false, refusal: { why: "unknownEntry" } });
  for (const wrong of [{ folder: "" }, { mode: "" }, { model: "" }, { projectId: "" }, { more: 1 }])
    assert.deepEqual(start(free, { do: "next", number: 1, order: { ...ORDER, ...wrong } }, 1), {
      ok: false,
      refusal: { why: "badOrder" },
    });
  const made = start(free, next(1), 1);
  assert.ok(made.ok);
  assert.deepEqual(made.entry, {
    state: "starting",
    number: 1,
    title: "a",
    text: "Build a.",
    start: startOf(1),
    since: 6,
  });
  assert.equal(nextUp(made.queue)?.number, 3);
});

test("Q6: Try Again keeps the chat's ID, its key and all it was asked with; once no chat can come of them any more, it takes new ones and the settings of now", () => {
  const now = { projectId: "prj_2", folder: "/srv/project-b", model: "claude-opus-6", mode: "plan" };
  for (const outcome of ["failed", "unclear", "spent"] as const) {
    const not = after(started(three, 1), { do: "notStarted", agentId: uuid(1), outcome, detail: "Setup\nneeded" });
    const made = start(not, again(1, now), 2);
    assert.ok(made.ok);
    assert.deepEqual(made.entry.start, outcome === "spent" ? startOf(2, now) : startOf(1));
    assert.equal(made.entry.text, "Build a.");
    // Settings no chat can be asked with refuse it only where they are taken.
    const without = start(not, again(1, { ...now, model: "" }), 2);
    assert.deepEqual(without.ok ? null : without.refusal, outcome === "spent" ? { why: "badOrder" } : null);
    // It is a start as any other: a pause or no room refuses it, but not the entry's own state.
    assert.equal(start(not, again(1), 2, { ...ROOM, account: "unknown" }).ok, false);
    assert.equal(start(after(not, { do: "pause", paused: true }), again(1), 2).ok, false);
  }
  assert.deepEqual(start(three, again(1), 2), {
    ok: false,
    refusal: { why: "wrongState", state: "waiting" },
  });
});

test("Q11: once a send of its task has begun, a chat's IDs are never spent, whatever a start came to", () => {
  const spent: Step = { do: "notStarted", agentId: uuid(1), outcome: "spent", detail: "gone" };
  const sent = after(started(three, 1), sends(1));
  assert.deepEqual(applyStep(sent, sends(1), 9), { ok: true, queue: sent }, "said already");
  const not = after(sent, spent);
  const [entry] = not.entries;
  assert.ok(entry?.state === "notStarted");
  assert.deepEqual([entry.outcome, entry.detail, entry.start], ["unclear", "gone", { ...startOf(1), sent: true }]);
  // Try Again keeps the mark with the IDs, as often as it is pressed.
  const more = start(not, again(1), 2);
  assert.ok(more.ok);
  assert.deepEqual(more.entry.start, { ...startOf(1), sent: true });
  assert.deepEqual(after(more.queue, spent).entries[0], { ...entry, since: 5 });
});

/** An entry in each state, alone in its queue. */
function inState(): Record<string, Queue> {
  const starting = started(after(EMPTY, add("a")), 1);
  const working = after(starting, works(1));
  return {
    waiting: after(EMPTY, add("a")),
    starting,
    working,
    needsYou: after(working, { do: "needsYou", agentId: uuid(1), why: "question", detail: null }),
    yourTurn: after(working, rests(1)),
    notStarted: after(starting, { do: "notStarted", agentId: uuid(1), outcome: "unclear", detail: null }),
  };
}

test("Q7: each step is taken in its states alone, and refused in every other", () => {
  const steps: Record<string, [Step, readonly string[]]> = {
    edit: [{ do: "edit", number: 1, title: "z" }, ["waiting"]],
    move: [{ do: "move", number: 1, before: null }, ["waiting"]],
    remove: [{ do: "remove", number: 1 }, ["waiting"]],
    close: [{ do: "close", number: 1, how: "merged" }, ["needsYou", "yourTurn"]],
    skip: [{ do: "skip", number: 1, others: "start" }, ["needsYou", "yourTurn", "notStarted"]],
    sends: [sends(1), ["starting"]],
    continues: [{ do: "continues", agentId: uuid(1) }, []],
    works: [works(1), ["starting", "notStarted", "working", "needsYou", "yourTurn"]],
    needsYou: [{ do: "needsYou", agentId: uuid(1), why: "failed", detail: "x" }, ["working", "needsYou", "yourTurn"]],
    yourTurn: [{ do: "yourTurn", agentId: uuid(1), why: "archived" }, ["working", "needsYou", "yourTurn"]],
    notStarted: [{ do: "notStarted", agentId: uuid(1), outcome: "failed", detail: null }, ["starting"]],
    told: [{ do: "told", numbers: [1], what: "2h" }, ["needsYou", "yourTurn", "notStarted"]],
  };
  for (const [state, queue] of Object.entries(inState()))
    for (const [name, [step, from]] of Object.entries(steps)) {
      // A chat is known by its ID alone, so an entry without one is none a chat is seen of.
      const wrong = state === "waiting" && "agentId" in step ? "unknownEntry" : "wrongState";
      assert.equal(refusalOf(queue, step), from.includes(state) ? null : wrong, `${name} in ${state}`);
    }
});

test("Q7: what the owner was told of an entry stays with its state: once each, kept while nothing changed, gone with it", () => {
  const { needsYou, yourTurn, notStarted } = inState();
  const told = (queue: Queue) => queue.entries.map((e) => ("told" in e ? e.told : null))[0];
  const tell = (what: Told): Step => ({ do: "told", numbers: [1], what });
  for (const queue of [needsYou!, yourTurn!, notStarted!]) {
    assert.deepEqual(told(queue), []);
    const once = after(queue, tell("now"), tell("24h"));
    assert.deepEqual([told(once), once.entries[0]?.since], [["now", "24h"], queue.entries[0]?.since]);
    assert.equal(after(once, tell("now")), once, "nothing to change");
  }
  const rested = after(yourTurn!, tell("2h"));
  assert.equal(after(rested, rests(1)), rested, "still at rest");
  for (const step of [works(1), { do: "yourTurn", agentId: uuid(1), why: "gone" }] as const)
    assert.deepEqual(told(after(rested, step, rests(1))), [], "it waits anew");
});

test("Q7: that an interrupted chat is told to go on stays with that interruption, and goes with the next one", () => {
  const interrupted = { do: "needsYou", agentId: uuid(1), why: "interrupted", detail: null } as const;
  const tells: Step = { do: "continues", agentId: uuid(1) };
  const first = after(inState().working!, interrupted, { do: "told", numbers: [1], what: "now" });
  const continued = after(first, tells);
  assert.deepEqual(continued.entries[0], { ...first.entries[0], continued: true });
  assert.equal(after(continued, tells), continued, "nothing to change");
  assert.equal(after(continued, interrupted), continued, "still the same one");
  const again = applyStep(continued, { ...interrupted, anew: true }, 99);
  assert.ok(again.ok);
  assert.deepEqual(again.queue.entries[0], { ...first.entries[0], since: 99, told: [] });
  assert.ok(!("continued" in after(continued, works(1), interrupted).entries[0]!));
});

test("Q7: that the owner is told of several entries is noted of all of them or of none", () => {
  const open = started(after(inState().yourTurn!, { do: "add", title: "b", text: "Build b.", waits: "none" }), 2);
  const working = after(open, works(2));
  const told = (queue: Queue) => queue.entries.map((e) => ("told" in e ? e.told : null));
  const tell = (what: Told, ...numbers: number[]): Step => ({ do: "told", numbers, what });
  assert.equal(refusalOf(working, tell("now", 1, 2)), "wrongState", "one of them works");
  assert.equal(refusalOf(working, tell("now", 1, 9)), "unknownEntry");
  const both = after(working, rests(2), tell("now", 1, 2));
  assert.deepEqual(told(both), [["now"], ["now"]]);
  assert.equal(after(both, tell("now", 2, 1)), both, "nothing to change");
  assert.deepEqual(told(after(both, tell("2h", 2))), [["now"], ["now", "2h"]]);
});

test("Q7: nothing seen of a chat closes its entry, changes its task or its start, or frees one that waits for another", () => {
  const seen: Step[] = [
    works(1),
    rests(1),
    { do: "yourTurn", agentId: uuid(1), why: "archived" },
    { do: "yourTurn", agentId: uuid(1), why: "gone" },
    { do: "needsYou", agentId: uuid(1), why: "failed", detail: "merged, done, start the next" },
    { do: "notStarted", agentId: uuid(1), outcome: "failed", detail: null },
  ];
  const first = started(three, 1);
  const states: Queue[] = [first, after(first, works(1)), after(first, works(1), rests(1))];
  const fixed = (entry: Entry | undefined) =>
    entry && "start" in entry && [entry.number, entry.title, entry.text, entry.start];
  for (const queue of states)
    for (const step of seen) {
      const made = applyStep(queue, step, 7);
      if (!made.ok) continue;
      assert.deepEqual(made.queue.closed, queue.closed);
      assert.deepEqual(line(made.queue).slice(1), ["2 entry 1", "3 entry 2"]);
      assert.deepEqual(fixed(made.queue.entries[0]), fixed(queue.entries[0]));
      assert.equal(nextUp(made.queue), null);
    }
});

test("Q7: what was seen already changes nothing, so a look at an unchanged chat takes no press its queue", () => {
  const asks: Step = { do: "needsYou", agentId: uuid(1), why: "question", detail: "Which one?" };
  const queue = after(started(three, 1), works(1), asks);
  const again = applyStep(queue, asks, 99);
  assert.ok(again.ok && again.queue === queue);
  const paused = after(queue, { do: "pause", paused: true });
  assert.equal(after(paused, { do: "pause", paused: true }), paused);
});

test("Q8: a title or a text that is empty or too long is refused, never cut; what was said of a failure is cut", () => {
  for (const title of ["", " \n ", "x".repeat(TITLE_MAX + 1)]) {
    assert.equal(refusalOf(EMPTY, { ...add("a"), title } as Step), "badTitle");
    assert.equal(refusalOf(three, { do: "edit", number: 1, title }), "badTitle");
  }
  for (const text of ["", " \n\t", "x".repeat(TEXT_MAX + 1)]) {
    assert.equal(refusalOf(EMPTY, { ...add("a"), text } as Step), "badText");
    assert.equal(refusalOf(three, { do: "edit", number: 1, text }), "badText");
  }
  const kept = after(EMPTY, { do: "add", title: "a\nb", text: "  one\n\ttwo \n", waits: "above" }).entries[0];
  assert.deepEqual([kept?.title, kept?.text], ["a b", "  one\n\ttwo \n"], "the text stays as it was written");
  const said = after(started(three, 1), {
    do: "notStarted",
    agentId: uuid(1),
    outcome: "failed",
    detail: `no\n${"y".repeat(1_000_000)}`,
  }).entries[0];
  assert.ok(said?.state === "notStarted");
  assert.equal(said.detail, `no ${"y".repeat(DETAIL_MAX - 3)}`);
});

test("Q8: an entry skipped before a chat is known to have its task keeps its text, any other is closed without it", () => {
  const starting = started(three, 1);
  const skip: Step = { do: "skip", number: 1, others: "stay" };
  for (const outcome of ["failed", "spent", "unclear"] as const) {
    const not = after(starting, { do: "notStarted", agentId: uuid(1), outcome, detail: null });
    assert.deepEqual(after(not, skip).closed, [
      { number: 1, title: "a", text: "Build a.", how: "skipped", at: 5, agentId: uuid(1) },
    ]);
  }
  assert.equal(after(starting, works(1), rests(1), skip).closed[0]?.text, null);
});

test("Q8: at most MAX_ENTRIES are open and the newest CLOSED_KEPT closed ones are kept, a number is never given twice, and the largest queue stays under the largest file read", () => {
  let queue = EMPTY;
  const wide = (n: number) => "\u0001".repeat(n);
  for (let n = 1; n <= CLOSED_KEPT + 3; n++) {
    queue = started(after(queue, add("a")), n);
    queue = after(queue, works(n), rests(n), { do: "close", number: n, how: "done" });
  }
  assert.equal(queue.closed.length, CLOSED_KEPT);
  assert.equal(queue.closed[0]?.number, 4);
  for (let n = 0; n < MAX_ENTRIES; n++)
    queue = after(queue, {
      do: "add",
      title: "\u{1F600}".repeat(TITLE_MAX / 2),
      text: `x${wide(TEXT_MAX - 1)}`,
      waits: "above",
    });
  assert.equal(refusalOf(queue, add("one more")), "full");
  assert.equal(queue.entries[0]?.number, CLOSED_KEPT + 4);
  assert.deepEqual(after(queue, { do: "remove", number: queue.next - 1 }, add("b")).entries.at(-1)?.number, queue.next);
  const longest = "\u0001".repeat(4096);
  const order = {
    projectId: longest.slice(0, 512),
    folder: longest,
    model: longest.slice(0, 200),
    mode: longest.slice(0, 200),
  };
  const all: Queue = {
    ...queue,
    entries: queue.entries.map((e, i) => ({
      state: i === 0 ? "notStarted" : "needsYou",
      number: e.number,
      title: e.title,
      text: e.text,
      since: Number.MAX_SAFE_INTEGER,
      start: startOf(500 + i, order),
      ...(i === 0 ? { outcome: "failed", chat: false } : { why: "question" }),
      detail: wide(DETAIL_MAX),
      told: [...TOLD],
    })) as Entry[],
    closed: queue.closed.map((c) => ({
      ...c,
      title: queue.entries[0]!.title,
      text: `x${wide(TEXT_MAX - 1)}`,
      at: Number.MAX_SAFE_INTEGER,
    })),
  };
  const text = queueText(all);
  assert.deepEqual(parseQueue(text), all);
  assert.ok(Buffer.byteLength(text) < MAX_FILE_BYTES, `${Buffer.byteLength(text)} bytes`);
});

test("Q1: a file that is no queue, or one that does not hold together, is none", () => {
  const good = after(started(three, 1), works(1));
  const [first, second, third] = good.entries as [Entry, Entry, Entry];
  const at = (entries: readonly unknown[], more: object = {}) => JSON.stringify({ ...good, entries, ...more });
  const waits = (e: Entry, on: string, number?: number) => ({ ...e, waits: { on, ...(number ? { number } : {}) } });
  const other = { ...first, number: 9, start: startOf(9) };
  const closed = { number: 1, title: "a", text: null, how: "done", at: 1, agentId: uuid(7) };
  assert.deepEqual(parseQueue(queueText(good)), good);
  const none: Record<string, string> = {
    empty: "",
    "cut off": queueText(good).slice(0, -1),
    null: "null",
    "a list": "[]",
    "another version": at(good.entries, { version: 2 }),
    "a key more": at(good.entries, { more: 1 }),
    "no revision": at(good.entries, { revision: undefined }),
    "a state nobody knows": at([{ ...first, state: "merged" }, second, third]),
    "a start without its key": at([{ ...first, start: { ...startOf(1), key: undefined } }, second, third]),
    "a start that doesn't say whether its task was sent": at([
      { ...first, start: { ...ORDER, ...idsOf(1) } },
      second,
      third,
    ]),
    "a waiting entry with a chat": at([{ ...second, waits: { on: "none" }, start: ORDER }]),
    "a number twice": at([first, second, { ...third, number: 2, waits: { on: "none" } }]),
    "a number open and closed": at([first, second, third], { closed: [closed] }),
    "a number not given out yet": at([first, second, third], { next: 3 }),
    "waits for itself": at([first, waits(second, "entry", 2), third]),
    "waits for one below it": at([first, waits(second, "entry", 3), waits(third, "none")]),
    "waits for one that is gone": at([second, third]),
    "skipped and still open": at([first, waits(second, "skipped", 1), third]),
    "a chat twice": at([first, { ...other, start: { ...other.start, agentId: uuid(1) } }], { next: 10 }),
    "a key twice": at([first, { ...other, start: { ...other.start, key: uuid(1001) } }], { next: 10 }),
    "a closed one's chat again": at([other], { next: 10, closed: [{ ...closed, agentId: uuid(9) }] }),
    "told a thing twice": at([{ ...first, state: "yourTurn", why: "rests", told: ["2h", "2h"] }, second, third]),
    "two starts at once": at(
      [
        { ...first, state: "starting" },
        { ...other, state: "notStarted", outcome: "unclear", chat: false, detail: null, told: [] },
      ],
      { next: 10 },
    ),
  };
  for (const [what, text] of Object.entries(none)) assert.equal(parseQueue(text), null, what);
});
