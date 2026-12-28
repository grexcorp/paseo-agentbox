// The start of a chat over random sequences: starts, looks, *Try Again* and *Skip* with random fates of every call and
// write, ends of the process and of Paseo's daemon, creates and sends that stay under way, a Paseo that says no, puts
// the chat elsewhere or forgets what it kept, and an owner who writes into the chat, archives or deletes it. After
// every event the fake Paseo is counted: never two chats of an entry, never its task twice, a deleted chat's too. At the
// end nothing goes wrong any more, and every entry comes to its chat with its task, or is closed, or stays unclear for
// a reason in `stays`, and then *Skip* closes it (Q9 to Q12). The single cases: test/queue-start.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { propertyOptions } from "./property";
import type { Fate as WriteFate } from "./queue-fixtures";
import { prompt } from "./fake-host";
import {
  again,
  chatsOf,
  ELSEWHERE,
  FATES,
  next,
  ORDER,
  stage,
  tasksOf,
  triedHome,
  type Fate,
  type Stage,
} from "./queue-start-stage";

const params = propertyOptions({ seed: 20261228, numRuns: 150 });

/** `often` in all but one of `of` cases, else `rarely`. */
const mostly = <T>(of: number, often: T, rarely: fc.Arbitrary<T>): fc.Arbitrary<T> =>
  fc.oneof({ weight: of - 1, arbitrary: fc.constant(often) }, { weight: 1, arbitrary: rarely });
const fatesArb = fc.array(mostly<Fate>(4, "comes", fc.constantFrom(...FATES)), { minLength: 6, maxLength: 6 });
const diskArb = fc.array(
  mostly<WriteFate>(12, "lands", fc.constantFrom<WriteFate>("fails", "cutBefore", "cutAfter", "landsAndFails")),
  { minLength: 3, maxLength: 3 },
);
/** What Paseo does with a create or a send while it lasts: goes on, stays under way, or fails there. */
type Pace = "goes on" | "stays" | "fails";
const paceArb = mostly<Pace>(3, "goes on", fc.constantFrom("stays", "fails"));

type OwnEvent =
  | "restart"
  | "daemon dies"
  | "goes on"
  | "forgets"
  | "owner writes"
  | "owner archives"
  | "owner deletes"
  | "turn ends"
  | "text only";
type Event =
  | { is: "start" | "again" | "look"; fates: Fate[]; disk: WriteFate[] }
  | { is: "skip"; fates: Fate[]; disk: WriteFate[] }
  | { is: "paseo"; before: Pace; after: Pace; sends: Pace; elsewhere: boolean }
  | { is: OwnEvent };
const asked = <I extends string>(is: I) => fc.record({ is: fc.constant(is), fates: fatesArb, disk: diskArb });
const plain = <I extends string>(is: I) => fc.constant({ is });
const eventArb: fc.Arbitrary<Event> = fc.oneof(
  { weight: 8, arbitrary: asked("start") },
  { weight: 12, arbitrary: asked("again") },
  { weight: 5, arbitrary: asked("look") },
  { weight: 1, arbitrary: asked("skip") },
  {
    weight: 5,
    arbitrary: fc.record({
      is: fc.constant("paseo" as const),
      before: paceArb,
      after: paceArb,
      sends: paceArb,
      elsewhere: mostly(4, false, fc.constant(true)),
    }),
  },
  { weight: 2, arbitrary: plain("restart") },
  { weight: 2, arbitrary: plain("daemon dies") },
  { weight: 3, arbitrary: plain("goes on") },
  { weight: 1, arbitrary: plain("forgets") },
  { weight: 1, arbitrary: plain("owner writes") },
  { weight: 1, arbitrary: plain("owner archives") },
  { weight: 2, arbitrary: plain("owner deletes") },
  { weight: 1, arbitrary: plain("turn ends") },
  { weight: 1, arbitrary: plain("text only") },
);
const eventsArb = fc.array(eventArb, { minLength: 1, maxLength: 25, size: "max" });

/** How many entries the queue has: each starts once the one before it is closed. */
const TITLES = ["A", "B", "C"];
const textOf = (title: string) => `Build ${title}.`;

/** Whatever happened so far: no entry has two chats in its project, and no task was given twice. */
function counted(on: Stage, story: () => string): void {
  for (const title of TITLES) {
    assert.ok(chatsOf(on, title).length <= 1, `one chat of ${title}: ${story()}`);
    assert.ok(tasksOf(on, textOf(title)) <= 1, `one task of ${title}: ${story()}`);
  }
}

test("Q9 to Q12 over random starts, looks, Try Again, Skip, cuts, restarts, and a Paseo that is slow, silent, refuses or forgets: never two chats, never a task twice, never a dead end", async () => {
  await fc.assert(
    fc.asyncProperty(eventsArb, async (events) => {
      const on = stage();
      const { host } = on;
      for (const title of TITLES) await on.change({ do: "add", title, text: textOf(title), waits: "none" });
      let held: (() => void)[] = [];
      /** How often all was let go: a creation begun before keeps the paces of then, and none of those stays any more. */
      let letGo = 0;
      const paced = (pace: Pace) => {
        const at = letGo;
        return async () => {
          if (pace === "fails") throw new Error("it went wrong");
          if (pace === "stays" && at === letGo) await new Promise<void>((resolve) => held.push(resolve));
        };
      };
      const ready = () => {
        letGo++;
        host.creating.before = host.creating.after = host.sending.before = paced("goes on");
        host.placement.created = null;
        for (const release of held.splice(0)) release();
      };
      const story = () => JSON.stringify(events);
      /** The chat of the entry under way, if Paseo has it. */
      const chat = async () => {
        const entry = await on.entry();
        return entry && entry.state !== "waiting" ? host.agents.get(entry.start.agentId) : undefined;
      };

      /** The chats whose task still waited when the owner archived them: Paseo dropped it. By their IDs, as all here. */
      const withdrawn = new Set<string>();
      /** The chats whose creation Paseo has forgotten, so it refuses to be asked for them again. */
      const forgotten = new Set<string>();
      /** The chats the owner wrote into and did not archive: nobody else archives them. */
      const owners = new Set<string>();
      /** Whether the entry of the chat `id` may stay unclear however often *Try Again* is pressed. */
      const stays = (id: string): boolean => {
        const there = host.agents.get(id);
        if (there === undefined) return on.deleted.some((a) => a.id === id);
        const elsewhere = host.workspaces.get(there.workspaceId ?? "")?.projectId === ELSEWHERE.projectId;
        return forgotten.has(id) || (elsewhere && there.timeline.length > 0);
      };

      for (const event of events) {
        if ("fates" in event) {
          const entries = (await on.queue()).entries;
          on.fates.push(...event.fates);
          on.on.fates.push(...event.disk);
          if (event.is === "start") {
            const waiting = entries.find((e) => e.state === "waiting");
            await on.start(next(waiting?.number ?? 1));
          } else if (event.is === "again") {
            const stuck = entries.find((e) => e.state === "notStarted");
            await on.start(again(stuck?.number ?? 1, { ...ORDER, model: "claude-opus-6" }));
          } else if (event.is === "look") await on.look();
          else {
            const stuck = entries.find((e) => e.state === "notStarted" || e.state === "starting");
            await on.skip(stuck?.number ?? 1);
          }
          on.fates.length = 0;
          on.on.fates.length = 0;
        } else if (event.is === "paseo") {
          host.creating.before = paced(event.before);
          host.creating.after = paced(event.after);
          // A send Paseo refuses before it kept it, or keeps waiting.
          host.sending.before = paced(event.sends);
          host.placement.created = event.elsewhere ? () => ELSEWHERE : null;
        } else if (event.is === "restart") on.restart();
        else if (event.is === "daemon dies") {
          held = [];
          await host.receipts.daemonDies();
        } else if (event.is === "goes on") ready();
        else if (event.is === "forgets") {
          // By then nothing is under way any more.
          ready();
          await new Promise((resolve) => setImmediate(resolve));
          host.receipts.forget();
          for (const id of host.agents.keys()) forgotten.add(id);
        } else {
          const agent = await chat();
          if (agent === undefined || agent.timeline === "unreadable") continue;
          if (event.is === "owner writes") {
            // As Paseo: a message opens an archived chat again.
            agent.archivedAt = null;
            agent.timeline.push(prompt("Hello?"));
            agent.running = true;
            owners.add(agent.id);
          } else if (event.is === "owner deletes") on.deletes(agent.id);
          else if (event.is === "owner archives") {
            if (host.receipts.waiting().some((m) => m.agentId === agent.id)) withdrawn.add(agent.id);
            on.archives(agent.id);
            owners.delete(agent.id);
          } else if (event.is === "turn ends") {
            agent.running = false;
            await host.receipts.deliver(agent.id);
          } else for (const { item } of agent.timeline) if (item.type === "user_message") delete item.clientMessageId;
        }
        counted(on, story);
        for (const id of owners)
          assert.ok(!host.agents.get(id)?.archivedAt, `the owner's chat is left open: ${story()}`);
      }

      ready();
      await new Promise((resolve) => setImmediate(resolve));
      for (const title of TITLES) {
        const { entries, closed } = await on.queue();
        const { number } = [...entries, ...closed].find((e) => e.title === title)!;
        if (closed.some((e) => e.number === number)) continue;
        const stuck = entries.find((e) => e.state === "starting" || e.state === "notStarted");
        if (stuck && (await triedHome(on)) === null) {
          const left = (await on.entry())!;
          assert.ok(left.state === "notStarted" && left.outcome === "unclear", story());
          assert.ok(stays(left.start.agentId), `${title} is a dead end: ${story()}`);
          assert.equal((await on.skip(left.number))?.made.is, "saved", `Skip is the way out: ${story()}`);
          counted(on, story);
          if (left.number === number) continue;
        }
        const entry = (await on.queue()).entries.find((e) => e.number === number);
        if (entry?.state === "waiting") {
          await on.saves();
          await on.start(next(number));
        }
        const done = (await on.queue()).entries.find((e) => e.number === number)!;
        assert.ok(done.state === "working", `${title} works at the end: ${story()}`);
        const { agentId } = done.start;
        // One deleted before its task was sent may be made anew under its own ID.
        const gone = !host.agents.has(agentId);
        assert.ok(!gone || on.deleted.some((a) => a.id === agentId), story());
        assert.equal(chatsOf(on, title).length, gone ? 0 : 1, story());
        if (!gone && !withdrawn.has(agentId)) assert.equal(tasksOf(on, textOf(title)), 1, story());
      }
    }),
    params,
  );
});
