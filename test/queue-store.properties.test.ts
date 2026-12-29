// The queue of tasks over random sequences of what happens to it: the owner's presses (some decided on an old queue),
// starts with random answers and a press meanwhile, what is seen of the chats, writes that fail, ends of the process
// before or after any write, restarts, and a file nobody can read. After each event the file is compared with the one
// before: every change must be one the event asked for, and each start handed out one the queue allowed
// (docs/invariants.md, Q1 to Q7). The single cases: test/queue-store.test.ts and test/queue-rules.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import fc from "fast-check";
import { EMPTY, parseQueue, TOLD, type Entry, type Queue, type Waits } from "../server/queue/format";
import {
  QUESTIONS,
  type Answers,
  type OwnerStep,
  type SeenStep,
  type StartStep,
  type Step,
  type ToldStep,
} from "../server/queue/rules";
import type { StartOrder } from "../server/queue/store";
import { sameData } from "../shared/same-data";
import { propertyOptions } from "./property";
import { again as tryAgain, disk, next, noStart, ORDER, ROOM, type Fate } from "./queue-fixtures";

const params = propertyOptions({ seed: 20261228, numRuns: 150 });

// ---- The events ----

/** A step of the owner or a sight of a chat, made for the queue as it is then. */
type Press = { make: (queue: Queue) => Step; old: boolean };
type Event =
  | { is: "press"; press: Press; fates: Fate[] }
  | {
      is: "start";
      again: boolean;
      /** Whether the entry is one that waits for another, if there is one. */
      early: boolean;
      /** A question without room right before the write, and one right after it. */
      lacks: [number | null, number | null];
      meanwhile: Press | null;
      fates: Fate[];
    }
  | { is: "restart" }
  | { is: "breaks"; how: "cut off" | "open to others" };

/** `often` in all but one of `of` cases, else `rarely`. */
const mostly = <T, U>(of: number, often: fc.Arbitrary<T>, rarely: fc.Arbitrary<U>): fc.Arbitrary<T | U> =>
  fc.oneof({ weight: of - 1, arbitrary: often }, { weight: 1, arbitrary: rarely });
const pickArb = fc.noBias(fc.nat(999));

/** The entry `pick` names among those in one of `states`, or among all when none is. */
function among(queue: Queue, states: readonly Entry["state"][], pick: number): Entry | undefined {
  const fitting = queue.entries.filter((e) => states.includes(e.state));
  const of = fitting.length > 0 ? fitting : queue.entries;
  return of[pick % (of.length || 1)];
}
/** Its number, or one that no open entry has. */
const numberOf = (entry: Entry | undefined): number => entry?.number ?? 1;

type MakeOwner = (queue: Queue, pick: number, other: number) => OwnerStep | ToldStep;
const waitingAt = (queue: Queue, pick: number) => numberOf(among(queue, ["waiting"], pick));
const OWNER: { weight: number; make: MakeOwner }[] = [
  { weight: 4, make: () => ({ do: "add", title: "t", text: "Build it.", waits: "above" }) },
  { weight: 2, make: () => ({ do: "add", title: "t", text: "Build it.", waits: "none" }) },
  { weight: 1, make: (queue, pick) => ({ do: "edit", number: waitingAt(queue, pick), text: "Other." }) },
  { weight: 1, make: (queue, pick) => ({ do: "edit", number: waitingAt(queue, pick), waits: "none" }) },
  { weight: 2, make: (queue, pick) => ({ do: "edit", number: waitingAt(queue, pick), waits: "above" }) },
  {
    weight: 4,
    make: (queue, pick, other) => ({
      do: "move",
      number: waitingAt(queue, pick),
      before: queue.entries[other % (queue.entries.length + 1)]?.number ?? null,
    }),
  },
  { weight: 2, make: (queue, pick) => ({ do: "remove", number: waitingAt(queue, pick) }) },
  {
    weight: 1,
    make: (queue, pick, other) => ({
      do: "told",
      numbers: [numberOf(among(queue, ["yourTurn", "needsYou", "notStarted"], pick))],
      what: TOLD[other % TOLD.length]!,
    }),
  },
  { weight: 1, make: () => ({ do: "pause", paused: true }) },
  { weight: 3, make: () => ({ do: "pause", paused: false }) },
  {
    weight: 6,
    make: (queue, pick, other) => ({
      do: "close",
      number: numberOf(among(queue, ["yourTurn", "needsYou"], pick)),
      how: other % 2 === 0 ? "merged" : "done",
    }),
  },
  {
    weight: 4,
    make: (queue, pick, other) => ({
      do: "skip",
      number: numberOf(among(queue, ["yourTurn", "needsYou", "notStarted"], pick)),
      others: other % 2 === 0 ? "stay" : "start",
    }),
  },
];

type Seen = (agentId: string) => SeenStep;
const WORKS: Seen = (agentId) => ({ do: "works", agentId });
const RESTS: Seen = (agentId) => ({ do: "yourTurn", agentId, why: "rests" });
const ARCHIVED: Seen = (agentId) => ({ do: "yourTurn", agentId, why: "archived" });
const ASKS: Seen = (agentId) => ({ do: "needsYou", agentId, why: "question", detail: "Which?" });
const GONE: Seen = (agentId) => ({ do: "yourTurn", agentId, why: "gone" });
const UNCLEAR: Seen = (agentId) => ({ do: "needsYou", agentId, why: "unclear", detail: null });
const not =
  (outcome: "failed" | "spent" | "unclear"): Seen =>
  (agentId) => ({ do: "notStarted", agentId, outcome, detail: "no box" });
/** What is seen of a chat in each state of its entry; now and then anything is (`anything`). */
const SEEN: Record<Exclude<Entry["state"], "waiting">, Seen[]> = {
  starting: [WORKS, WORKS, WORKS, not("failed"), not("spent"), not("unclear")],
  notStarted: [WORKS],
  working: [RESTS, RESTS, RESTS, ARCHIVED, ASKS, ASKS, UNCLEAR],
  needsYou: [WORKS, RESTS, ASKS],
  yourTurn: [WORKS, ARCHIVED, GONE, RESTS],
};
const ANY_SEEN = Object.values(SEEN).flat();
const CHATS = ["starting", "notStarted", "working", "needsYou", "yourTurn"] as const;

/** What is seen of the entry's chat; for one that waits, of a chat the queue does not know. */
function sight(entry: Entry | undefined, roll: number, anything: boolean): SeenStep {
  if (entry === undefined || entry.state === "waiting") return WORKS("11111111-1111-4111-8111-111111111111");
  const seen = anything ? ANY_SEEN : SEEN[entry.state];
  return seen[roll % seen.length]!(entry.start.agentId);
}

const makeArb: fc.Arbitrary<Press["make"]> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc
      .tuple(fc.oneof(...OWNER.map(({ weight, make }) => ({ weight, arbitrary: fc.constant(make) }))), pickArb, pickArb)
      .map(
        ([make, pick, other]) =>
          (queue: Queue) =>
            make(queue, pick, other),
      ),
  },
  {
    weight: 5,
    arbitrary: fc.tuple(pickArb, pickArb, mostly(8, fc.constant(false), fc.constant(true))).map(
      ([pick, roll, anything]) =>
        (queue: Queue) =>
          sight(among(queue, CHATS, pick), roll, anything),
    ),
  },
);
const pressArb: fc.Arbitrary<Press> = fc.record({
  make: makeArb,
  old: mostly(20, fc.constant(false), fc.constant(true)),
});
const fateArb = mostly(
  15,
  fc.constant<Fate>("lands"),
  fc.constantFrom<Fate>("fails", "cutBefore", "cutAfter", "landsAndFails"),
);
const fatesArb: fc.Arbitrary<Fate[]> = fc.tuple(fateArb, fateArb, fateArb);
const lackArb = mostly(10, fc.constant(null), fc.nat(2 * QUESTIONS.length - 1));
const eventArb: fc.Arbitrary<Event> = fc.oneof(
  { weight: 24, arbitrary: fc.record({ is: fc.constant("press" as const), press: pressArb, fates: fatesArb }) },
  {
    weight: 12,
    arbitrary: fc.record({
      is: fc.constant("start" as const),
      again: fc.boolean(),
      early: mostly(6, fc.constant(false), fc.constant(true)),
      lacks: fc.tuple(lackArb, lackArb),
      meanwhile: mostly(6, fc.constant(null), pressArb),
      fates: fatesArb,
    }),
  },
  { weight: 1, arbitrary: fc.constant<Event>({ is: "restart" }) },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom("cut off" as const, "open to others" as const)
      .map((how): Event => ({ is: "breaks", how })),
  },
);
/** Long stories: `size` keeps fast-check from making most of them a handful of events. */
const eventsArb = fc.array(eventArb, { minLength: 1, maxLength: 80, size: "max" });

/** Room but for the question `lack` names: none of it for the first half, unknown for the second. */
function answersOf(lack: number | null): Answers {
  if (lack === null) return ROOM;
  const by = QUESTIONS[lack % QUESTIONS.length]!;
  return { ...ROOM, [by]: lack < QUESTIONS.length ? "none" : "unknown" };
}

/** The settings by the time of a *Try Again*. */
const SINCE_CHANGED = { ...ORDER, folder: "/srv/project-b", model: "claude-opus-6" };

// ---- What a change of the file may be ----

const waitsOf = (queue: Queue, number: number): Waits | null => {
  const entry = queue.entries.find((e) => e.number === number);
  return entry?.state === "waiting" ? entry.waits : null;
};
const free = (waits: Waits | null) => waits?.on === "none" || waits?.on === "settled";

/** Whether the entry `n`, which waited for `was` in `before`, may be let go of it, wholly or for another, by `step`. */
function mayLetGo(before: Queue, after: Queue, n: number, was: Waits, step: Step | StartStep): boolean {
  if (step.do === "edit" && step.number === n) return step.waits !== undefined;
  if (was.on !== "entry") return false;
  const now = waitsOf(after, n)!;
  const m = was.number;
  if (step.do === "close") return step.number === m && free(now);
  if (step.do === "skip")
    return step.number === m && (step.others === "start" ? free(now) : now.on === "skipped" && now.number === m);
  if (step.do !== "remove" && step.do !== "move") return false;
  const first = (number: number, { entries }: Queue) => entries[0]?.number === number;
  if (step.number === m) {
    // It takes over what the one taken out waited for, or waits for one above that: free only when that one was.
    const its = waitsOf(before, m)!;
    if (free(now)) return its.on === "settled" || (its.on === "none" && first(m, before));
    return its.on === "skipped" ? now.on === "skipped" && now.number === its.number : now.on === "entry";
  }
  // The moved one itself, or the one right below its new place.
  return step.do === "move" && (free(now) ? step.number === n && first(n, after) : now.on === "entry");
}

/** Checks that `after` came of `before` by `step` alone, or by nothing. */
function explained(before: Queue, after: Queue, step: Step | StartStep): void {
  const story = () => `${JSON.stringify(step)}\n${JSON.stringify(before)}\n${JSON.stringify(after)}`;
  const closed = after.closed.filter((c) => !before.closed.some((b) => b.number === c.number));
  assert.ok(
    closed.every((c) => (step.do === "close" || step.do === "skip") && step.number === c.number),
    `closed by its press alone: ${story()}`,
  );
  for (const { number, text } of closed) {
    const was = before.entries.find((e) => e.number === number);
    assert.equal(text, was?.state === "notStarted" ? was.text : null, `its text kept without a chat: ${story()}`);
  }
  for (const was of before.entries) {
    const now = after.entries.find((e) => e.number === was.number);
    if (now === undefined) {
      const gone = step.do === "remove" || step.do === "close" || step.do === "skip";
      assert.ok(gone && step.number === was.number, `gone by its press alone: ${story()}`);
    } else if (was.state === "waiting" && now.state === "waiting") {
      const same = JSON.stringify(was.waits) === JSON.stringify(now.waits);
      const bound = was.waits.on === "entry" || was.waits.on === "skipped";
      assert.ok(same || !bound || mayLetGo(before, after, was.number, was.waits, step), `let go: ${story()}`);
    } else if (was.state === "waiting") {
      assert.ok(now.state === "starting" && step.do === "next" && step.number === was.number, `started: ${story()}`);
      assert.ok(free(was.waits), `started before the one it waits for was closed: ${story()}`);
    } else {
      assert.ok(now.state !== "waiting", `back to waiting though it was handed out: ${story()}`);
      const spent = was.state === "notStarted" && was.outcome === "spent" && step.do === "again";
      assert.deepEqual([now.title, now.text], [was.title, was.text]);
      const { agentId, key, sent, ...asked } = now.start;
      if (spent) assert.deepEqual([asked, sent], [step.order, false], `the settings of now: ${story()}`);
      else assert.deepEqual(now.start, was.start, `another chat: ${story()}`);
      const asIs = "told" in was && sameData({ ...now, told: was.told, since: was.since }, was);
      if (asIs && "told" in now)
        assert.deepEqual(now.told.slice(0, was.told.length), was.told, `told, then forgotten: ${story()}`);
    }
  }
}

// ---- The run ----

test("Q1 to Q7 over random presses, starts, failed writes, cuts and restarts: at most one start per reservation, none of an entry whose predecessor is not closed, and an unreadable file is never an empty one", async () => {
  await fc.assert(
    fc.asyncProperty(eventsArb, async (events) => {
      const on = disk();
      let store = on.open();
      /** The queue in the file after the last event. */
      let known: Queue = EMPTY;
      /** The chats handed out so far, and for each entry the one handed out of the IDs it has now, if they were. */
      const first = new Set<string>();
      const live = new Map<number, string>();

      /** `work`, or what an end of the process in one of its writes leaves: null, and a new process. */
      const run = async <T>(work: () => Promise<T>): Promise<T | null> => {
        let ends = (_: null) => {};
        const cut = new Promise<null>((resolve) => (ends = resolve));
        on.cut = () => ends(null);
        const done = await Promise.race([work(), cut]);
        if (done === null) store = on.open();
        on.fates.length = 0;
        on.before = () => Promise.resolve();
        return done;
      };
      const stored = (): Queue => {
        const text = on.text();
        const queue = text === null ? EMPTY : parseQueue(text);
        assert.ok(queue !== null, `the file holds a queue: ${text}`);
        return queue;
      };
      const revisionOf = (press: Press) => known.revision - (press.old ? 1 : 0);
      const stepOf = (press: Press) => press.make(known);

      for (const event of events) {
        if (event.is === "restart") {
          store = on.open();
        } else if (event.is === "breaks") {
          const whole = on.text();
          if (whole === null) continue;
          if (event.how === "cut off") writeFileSync(on.path, whole.slice(0, -1));
          else chmodSync(on.path, 0o644);
          const broken = on.text();
          store = on.open();
          assert.equal((await store.read()).is, "unreadable");
          assert.equal((await store.change(0, { do: "pause", paused: true })).is, "unreadable");
          const again = next(known.entries[0]?.number ?? 1);
          assert.equal((await store.start(known.revision, again, () => ROOM, noStart)).is, "unreadable");
          assert.equal(on.text(), broken, "nothing is written over it");
          writeFileSync(on.path, whole);
          chmodSync(on.path, 0o600);
          assert.equal((await store.readAgain()).is, "read");
        } else if (event.is === "press") {
          const { press } = event;
          const step = stepOf(press);
          on.fates.push(...event.fates);
          const made = await run(() => store.change(revisionOf(press), step));
          const now = stored();
          explained(known, now, step);
          if (made !== null) {
            assert.ok("queue" in made, made.is);
            assert.deepEqual(now, made.queue, "what is told is what the file holds");
            if (made.is !== "saved") assert.deepEqual(now, known, "nothing changed");
            if (press.old) assert.ok(made.is === "refused" && made.refusal.why === "stale");
          } else assert.ok(now.revision - known.revision <= 1, "the old file or the new one");
          known = now;
        } else {
          const { again, lacks, meanwhile } = event;
          const seen = known;
          const waits = seen.entries.find((e) => e.state === "waiting" && free(e.waits) !== event.early);
          const waiting = waits ?? seen.entries.find((e) => e.state === "waiting");
          const stuck = seen.entries.find((e) => e.state === "notStarted");
          const step: StartStep = again && stuck ? tryAgain(stuck.number, SINCE_CHANGED) : next(waiting?.number ?? 1);
          const other = meanwhile && { step: stepOf(meanwhile), revision: revisionOf(meanwhile) };
          const answers = lacks.map(answersOf);
          let asked = 0;
          let begun = 0;
          let pressed: Promise<unknown> | null = null;
          /** The file as each write begins: the queue before it. */
          const stages: Queue[] = [];
          on.before = async () => {
            stages.push(stored());
            if (other && !pressed) pressed = store.change(other.revision, other.step);
          };
          const begin = ({ entry, again: more }: StartOrder) => {
            begun++;
            const now = stored();
            assert.deepEqual(
              now.entries.find((e) => e.number === entry.number),
              entry,
              "reserved before it is handed out",
            );
            assert.deepEqual([...lacks, seen.paused, pressed], [null, null, false, null], "nothing spoke against it");
            const others = now.entries.filter((e: Entry) => e.state === "starting" || e.state === "notStarted");
            assert.equal(others.length, 1, "one start at a time");
            const unclear = now.entries.some((e) => e.state === "needsYou" && e.why === "unclear");
            assert.ok(more || !unclear, "a chat nobody knows finished holds the planner");
            const { agentId } = entry.start;
            assert.equal(more, step.do === "again");
            const before = live.get(entry.number);
            const spent = stuck?.state === "notStarted" && stuck.outcome === "spent";
            if (more && !spent) assert.equal(agentId, stuck?.start.agentId, "the chat the file holds once more");
            if (more && !spent && before !== undefined) assert.equal(agentId, before, "the same chat once more");
            else {
              assert.ok(!first.has(agentId), "a reservation is handed out once");
              assert.ok(before === undefined || (more && spent), "an entry has one chat");
              first.add(agentId);
            }
            live.set(entry.number, agentId);
          };
          on.fates.push(...event.fates);
          const made = await run(async () => {
            const answer = await store.start(seen.revision, step, () => answers[asked++] ?? ROOM, begin);
            await pressed;
            return answer;
          });
          const now = stored();
          assert.equal(begun, made?.is === "begun" ? 1 : 0);
          // Each write of the event by itself: the start's, then the press's on the queue the start left.
          const saved = [seen, ...stages.slice(1), now];
          for (let i = 1; i < saved.length; i++) {
            const [from, to] = [saved[i - 1]!, saved[i]!];
            if (JSON.stringify(from) === JSON.stringify(to)) continue;
            if (i === 1) explained(from, to, step);
            else if (JSON.stringify(to) !== JSON.stringify(seen)) explained(seen, to, other!.step);
          }
          // New IDs that a cut or a failed write left in the file, handed to nobody: the entry's chat is none of before.
          const left = now.entries.find((e) => e.number === step.number);
          if (left && "start" in left && left.start.agentId !== live.get(left.number)) live.delete(left.number);
          known = now;
        }
        const held = await store.read();
        assert.ok(held.is === "read");
        assert.deepEqual(held.queue, known);
      }
    }),
    params,
  );
});
