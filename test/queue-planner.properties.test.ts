// The whole planner over random sequences: the owner's presses and changes of the settings, chats that end, fail, ask,
// are stopped, archived, deleted or written into, room that comes and goes in each question, calls that are slow, late,
// lost or fail, writes that fail, hang or are cut off, processes that end, are loaded anew beside the old one or die with
// the daemon, and time. At every creation of a chat the world is asked again: there must be room in each question, by
// what is so then, nothing unknown or unclear in the queue, and no more chats than places. Never two chats of an entry,
// never its task twice, nothing told twice. At the end nothing goes wrong any more, and the owner's presses alone bring
// every entry to its end (Q16 to Q22). The single cases: test/queue-planner.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { BEAT_MS, REST_MS, UNREAD_MS } from "../server/queue/planner";
import type { Queue } from "../server/queue/format";
import { MEASURE_COUNTS_MS } from "../server/queue/status";
import type { QueueSettings } from "../shared/queue-settings";
import { GB } from "../shared/box-memory";
import { prompt, type FakeAgent } from "./fake-host";
import { propertyOptions } from "./property";
import type { Fate as WriteFate } from "./queue-fixtures";
import { closes, FATES, ON, stage, tasksOf, type Fate, type Stage } from "./queue-planner-stage";

const params = propertyOptions({ seed: 20261228, numRuns: 60 });

const HOUR = 3_600_000;

/** `often` in all but one of `of` cases, else `rarely`. */
const mostly = <T>(of: number, often: T, rarely: fc.Arbitrary<T>): fc.Arbitrary<T> =>
  fc.oneof({ weight: of - 1, arbitrary: fc.constant(often) }, { weight: 1, arbitrary: rarely });
const fatesArb = fc.array(mostly<Fate>(25, "comes", fc.constantFrom(...FATES)), { minLength: 14, maxLength: 14 });
const diskArb = fc.array(
  mostly<WriteFate>(
    20,
    "lands",
    fc.constantFrom<WriteFate>("fails", "cutBefore", "cutAfter", "landsAndFails", "hangs", "hangsAndFails"),
  ),
  { minLength: 5, maxLength: 5 },
);
const pickArb = fc.noBias(fc.nat(99));

/** What breaks one question, and what it is asked by at a creation (`roomNow`). */
const LACKS = {
  memory: ({ world }) => (world.memory = { free: GB, all: 20 * GB }),
  memoryUnread: ({ world }) => (world.memory = { free: Number.NaN, all: 20 * GB }),
  box: ({ world }) => (world.box = { is: "running", has: 6 * GB, uses: 5 * GB }),
  boxUnread: ({ world }) => (world.box = { is: "unknown", why: "no numbers" as never }),
  account: ({ world }) => (world.account = { answer: "none", account: "a", why: "runningLow" }),
  accountUnread: ({ world }) => (world.account = { answer: "unknown", account: "a", why: "noNumbers" }),
  setup: ({ world }) => (world.setup = [closes()]),
  setupLate: ({ world }) => (world.setup = [closes(true)]),
  projectGone: ({ host }) => host.projects.clear(),
  projectsUnread: ({ host }) => (host.fail["projects.list"] = true),
} satisfies Record<string, (on: Stage) => unknown>;
type Lack = keyof typeof LACKS;

type ChatEvent =
  "ends" | "fails" | "stopped" | "asks" | "answered" | "written" | "background" | "archived" | "deleted" | "account";
type Press =
  | "add"
  | "addFree"
  | "close"
  | "skip"
  | "skipStart"
  | "pause"
  | "resume"
  | "again"
  | "continue"
  | "free"
  | "move"
  | "remove"
  | "save";
type Event =
  | { is: "time"; ms: number; fates: Fate[]; disk: WriteFate[] }
  | { is: "press"; press: Press; pick: number; fates: Fate[]; disk: WriteFate[]; meanwhile: boolean }
  | { is: "chat"; what: ChatEvent; pick: number }
  | { is: "lacks"; lack: Lack }
  | { is: "room" | "reload" | "restart" | "daemon dies" | "lets go" | "by hand" | "by hand ends" }
  | { is: "settings"; values: Partial<QueueSettings> | "invalid" }
  | { is: "jump"; hours: number }
  /** Something stands in the way, for one look nobody can say so, then it is told as before. */
  | { is: "blinks"; lack: "setup" | "projectGone" };

const timed = { fates: fatesArb, disk: diskArb };
const eventArb: fc.Arbitrary<Event> = fc.oneof(
  {
    weight: 14,
    arbitrary: fc.record({
      is: fc.constant("time" as const),
      ms: fc.constantFrom(1_000, 1_000, BEAT_MS, BEAT_MS, REST_MS + BEAT_MS),
      ...timed,
    }),
  },
  {
    weight: 14,
    arbitrary: fc.record({
      is: fc.constant("press" as const),
      press: fc.oneof(
        ...(
          [
            [6, "add"],
            [4, "addFree"],
            [8, "close"],
            [2, "skip"],
            [2, "skipStart"],
            [1, "pause"],
            [3, "resume"],
            [6, "again"],
            [4, "continue"],
            [3, "free"],
            [2, "move"],
            [1, "remove"],
            [1, "save"],
          ] as [number, Press][]
        ).map(([weight, press]) => ({ weight, arbitrary: fc.constant(press) })),
      ),
      pick: pickArb,
      ...timed,
      meanwhile: mostly(4, false, fc.constant(true)),
    }),
  },
  {
    weight: 12,
    arbitrary: fc.record({
      is: fc.constant("chat" as const),
      what: fc.oneof(
        { weight: 6, arbitrary: fc.constant<ChatEvent>("ends") },
        {
          weight: 8,
          arbitrary: fc.constantFrom<ChatEvent>(
            "fails",
            "stopped",
            "asks",
            "answered",
            "written",
            "background",
            "archived",
            "deleted",
            "account",
          ),
        },
      ),
      pick: pickArb,
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      is: fc.constant("lacks" as const),
      lack: fc.constantFrom(...(Object.keys(LACKS) as Lack[])),
    }),
  },
  { weight: 6, arbitrary: fc.constant<Event>({ is: "room" }) },
  {
    weight: 6,
    arbitrary: fc
      .constantFrom("reload" as const, "restart", "daemon dies", "lets go", "by hand", "by hand ends")
      .map((is): Event => ({ is })),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      is: fc.constant("settings" as const),
      values: fc.constantFrom<Partial<QueueSettings> | "invalid">(
        { on: false },
        ON,
        ON,
        { chats: 1 },
        { chats: 2 },
        { chats: 3 },
        { model: "claude-opus-6" },
        ON,
        ON,
        { mode: null },
        "invalid",
      ),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      is: fc.constant("blinks" as const),
      lack: fc.constantFrom("setup" as const, "projectGone" as const),
    }),
  },
  { weight: 1, arbitrary: fc.record({ is: fc.constant("jump" as const), hours: fc.constantFrom(2, 24) }) },
);
const added = (press: Press): Event => ({ is: "press", press, pick: 0, fates: [], disk: [], meanwhile: false });
/** Some entries first, as a queue without any has nothing to go wrong with. */
const eventsArb = fc
  .tuple(
    fc.array(fc.constantFrom(added("add"), added("addFree")), { minLength: 1, maxLength: 4 }),
    fc.array(eventArb, { minLength: 1, maxLength: 40, size: "max" }),
  )
  .map(([first, then]) => [...first, ...then]);

/** The entries of `queue` whose chats take a place, but for the chat `id`. */
const placesBut = (queue: Queue, id: string) =>
  queue.entries.filter((e) => e.state !== "waiting" && e.start.agentId !== id);

/** Checks, as the chat `id` is asked for, that the start was one the queue allows by all that is so now. */
function startAllowed(on: Stage, id: string, before: ReadonlySet<string>, story: () => string): void {
  const { world, host } = on;
  const queue = on.queue();
  const own = queue.entries.find((e) => "start" in e && e.start.agentId === id);
  assert.ok(own?.state === "starting", `reserved in the file first: ${story()}`);
  const settings = on.settings();
  assert.ok(settings.on && !queue.paused, `on and not paused: ${story()}`);
  assert.ok(world.memory.free >= settings.memoryGb * GB, `the host has memory: ${story()}`);
  assert.ok(world.box.is === "atRest", `the box has memory: ${story()}`);
  assert.equal(world.account.answer, "room", `the account has room: ${story()}`);
  assert.deepEqual(world.setup, [], `setup lets chats start: ${story()}`);
  const others = new Set(placesBut(queue, id).map((e) => ("start" in e ? e.start.agentId : "")));
  for (const agent of host.agents.values())
    if (agent.id !== id && !agent.archivedAt && (agent.running || agent.pendingPermissions.length > 0))
      others.add(agent.id);
  assert.ok(others.size < settings.chats, `${others.size} of ${settings.chats} places are taken: ${story()}`);
  // A second try is the owner's own press, which another entry does not hold.
  if (before.has(id)) return;
  for (const e of placesBut(queue, id))
    assert.ok(e.state !== "starting" && e.state !== "notStarted", `another start is not known: ${story()}`);
}

test("Q16 to Q22 over random presses, chats, room, unknown answers, writes that fail or hang, cuts and restarts: never more chats than places, never two chats or two tasks of an entry, no start while something is unknown, nothing told twice, never a dead end", async () => {
  await fc.assert(
    fc.asyncProperty(eventsArb, async (events) => {
      const on = stage();
      const { host, world } = on;
      const story = () => JSON.stringify(events);
      let titles = 0;
      /** The chats asked for so far, and each entry's. */
      const asked = new Set<string>();
      const deleted = new Set<string>();
      on.onCreate((id) => {
        startAllowed(on, id, asked, story);
        asked.add(id);
      });
      /** The pushes that told something once more; checked after the event, as the plugin catches what a push throws. */
      const twice: string[] = [];
      /** What was told of each entry, with the state it was in: that goes only once a state. */
      const toldOf = new Set<string>();
      /** The processes that told that the queue stands still, since something may have ended that. */
      const stopTold = new Set<number>();
      /** Whether a call or a write may have failed since the last look that had all it asked for. */
      let faults = false;
      const failing = (event: Event): boolean =>
        "fates" in event && (event.fates.some((f) => f !== "comes") || event.disk.some((f) => f !== "lands"));
      // A chat started by hand brings the project back to Paseo.
      const mayEnd = (event: Event): boolean => ["room", "settings", "lets go", "by hand"].includes(event.is);
      const news = (key: string) => !toldOf.has(key) && toldOf.add(key);
      on.onPush((title, process) => {
        const { entries } = on.queue();
        const count = /interrupted (\d+) entr/.exec(title)?.[1];
        const number = /entry (\d+)/.exec(title)?.[1];
        if (count !== undefined) {
          const told = entries.filter(
            (e) => e.state === "needsYou" && e.why === "interrupted" && e.told.includes("now"),
          );
          const fresh = told.filter((e) => news(`interrupted ${e.number} ${e.since}`)).length;
          if (fresh !== Number(count)) twice.push(`${title}, of which ${fresh} are news`);
        } else if (number !== undefined) {
          const entry = entries.find((e) => e.number === Number(number));
          if (!news(`${title} ${entry?.state} ${entry?.since}`)) twice.push(title);
        } else if (stopTold.has(process) && !faults) twice.push(title);
        else stopTold.add(process);
      });
      const pick = <T>(of: readonly T[], n: number): T | undefined => of[n % (of.length || 1)];
      const chats = () =>
        (on.on.text() === null ? [] : on.queue().entries).flatMap((e) => {
          const chat = "start" in e ? host.agents.get(e.start.agentId) : undefined;
          return chat === undefined ? [] : [chat];
        });

      const counted = () => {
        for (let n = 0; n < titles; n++) {
          const title = `t${n}`;
          // One that came up in another project was archived without a word in it, and Try Again makes the right one.
          const used = (a: FakeAgent) => !a.archivedAt || a.timeline.length > 0;
          const made = [...host.agents.values()].filter((a) => a.title === title && used(a));
          assert.ok(made.length <= 1, `one chat of ${title}: ${story()}`);
          assert.ok(tasksOf(on, title) <= 1, `one task of ${title}: ${story()}`);
        }
        assert.equal(host.agents.size + deleted.size >= asked.size - on.creates.length, true);
        assert.deepEqual(twice, [], `told twice: ${story()}`);
        if (on.on.text() !== null && on.queue().entries.length === 0) stopTold.clear();
        assert.ok(
          on.logs.every((line) => !/Build t|"t\d/.test(line)),
          `no title, no text: ${on.logs.join("\n")}`,
        );
      };

      const press = async (what: Press, n: number): Promise<unknown> => {
        const text = on.on.text();
        const entries = text === null ? [] : on.queue().entries;
        const number = (states: string[]) => {
          const fitting = entries.filter((e) => states.includes(e.state));
          return (pick(fitting, n) ?? pick(entries, n))?.number ?? 1;
        };
        const revision = text === null ? 0 : on.queue().revision;
        const go = (step: Parameters<Stage["press"]>[0]) => on.planner.press(revision, step);
        switch (what) {
          case "add":
          case "addFree": {
            const title = `t${titles++}`;
            return go({ do: "add", title, text: `Build ${title}.`, waits: what === "add" ? "above" : "none" });
          }
          case "close":
            return go({ do: "close", number: number(["yourTurn", "needsYou"]), how: "merged" });
          case "skip":
          case "skipStart": {
            const others = what === "skip" ? "stay" : "start";
            return go({ do: "skip", number: number(["notStarted", "yourTurn", "needsYou"]), others });
          }
          case "pause":
          case "resume":
            return go({ do: "pause", paused: what === "pause" });
          case "free":
            return go({ do: "edit", number: number(["waiting"]), waits: "none" });
          case "move":
            return go({ do: "move", number: number(["waiting"]), before: pick(entries, n + 1)?.number ?? null });
          case "remove":
            return go({ do: "remove", number: number(["waiting"]) });
          case "save":
            return on.planner.saveAgain();
          case "again":
            return on.planner.tryAgain(revision, number(["notStarted"]));
          case "continue":
            return on.planner.goOn(revision, number(["needsYou"]));
        }
      };

      const happens = async (agent: FakeAgent, what: ChatEvent): Promise<void> => {
        const timeline = agent.timeline as Exclude<FakeAgent["timeline"], string>;
        if (what === "deleted") {
          deleted.add(agent.id);
          host.agents.delete(agent.id);
          host.receipts.withdraw(agent.id);
          return on.hears();
        }
        if (what === "archived") {
          Object.assign(agent, { archivedAt: "2026-01-01T00:00:00.000Z", running: false, pendingPermissions: [] });
          host.receipts.withdraw(agent.id);
          return on.hears();
        }
        if (agent.archivedAt) return;
        world.seesTo.delete(agent.id);
        agent.backgroundWork = undefined;
        if (what === "asks") Object.assign(agent, { pendingPermissions: [{}], running: true, lifecycle: undefined });
        else if (what === "answered") agent.pendingPermissions = [];
        else if (what === "background") agent.backgroundWork = { count: 1 };
        else if (what === "written") {
          timeline.push(prompt("And this?"));
          Object.assign(agent, { running: true, lifecycle: undefined, lastError: undefined });
        } else {
          agent.pendingPermissions = [];
          if (what === "account") world.seesTo.set(agent.id, "waits");
          return on.turnEnds(agent, what === "ends" ? "ended" : what === "stopped" ? "stopped" : "failed");
        }
        await on.hears();
      };

      const roomAgain = () => {
        Object.assign(world, stage().world);
        host.fail["projects.list"] = false;
        host.projects.set("prj_1", { projectId: "prj_1", name: "Alpha", rootPath: "/srv/project-a" });
      };

      for (const event of events) {
        if (mayEnd(event)) stopTold.clear();
        faults ||= failing(event);
        switch (event.is) {
          case "time":
            await on.quiet();
            on.fates.push(...event.fates);
            on.on.fates.push(...event.disk);
            await on.passes(event.ms);
            on.fates.length = 0;
            on.on.fates.length = 0;
            // All was read and written once more: what was told of a call or a write that failed is over.
            if (faults && !failing(event) && event.ms >= BEAT_MS && on.on.hanging() === 0) {
              faults = false;
              stopTold.clear();
            }
            break;
          case "blinks": {
            const hides = LACKS[event.lack === "setup" ? "setupLate" : "projectsUnread"];
            LACKS[event.lack](on);
            await on.passes(3 * BEAT_MS);
            hides(on);
            await on.passes(BEAT_MS);
            host.fail["projects.list"] = false;
            LACKS[event.lack](on);
            await on.passes(3 * BEAT_MS);
            break;
          }
          case "press":
            await on.quiet();
            // Never in the very moment of what came before: a state is known by when it began.
            on.process.advance(1);
            on.fates.push(...event.fates);
            on.on.fates.push(...event.disk);
            // Also in the middle of a look.
            if (event.meanwhile) on.planner.soon();
            if (event.meanwhile) on.process.advance(1_000);
            await on.run(() => press(event.press, event.pick));
            break;
          case "chat": {
            const agent = pick(chats(), event.pick);
            if (agent !== undefined) await happens(agent, event.what);
            break;
          }
          case "lacks":
            LACKS[event.lack](on);
            break;
          case "room":
            roomAgain();
            break;
          case "settings":
            await on.set(event.values);
            break;
          case "jump":
            on.jump(event.hours * HOUR);
            break;
          case "reload": {
            const old = on.beside();
            await on.quiet();
            old.planner.soon();
            on.planner.soon();
            old.advance(1_000);
            on.process.advance(1_000);
            await Promise.all([on.quiet(old), on.quiet()]);
            await on.stop(old);
            old.kill();
            break;
          }
          case "restart":
            on.restart();
            await on.quiet();
            break;
          case "daemon dies":
            world.seesTo.clear();
            await on.daemonDies();
            break;
          case "lets go":
            await on.letsGo();
            break;
          case "by hand":
            on.byHand("by-hand");
            break;
          case "by hand ends":
            host.agents.delete("by-hand");
        }
        counted();
      }

      // Nothing goes wrong any more: the owner does what each entry asks of him, and nothing else is needed.
      await on.quiet();
      roomAgain();
      stopTold.clear();
      host.agents.delete("by-hand");
      await on.letsGo();
      await on.set({ ...ON, chats: 3 });
      await on.passes(2 * BEAT_MS);
      if (on.on.text() === null) return;
      for (let i = 0; on.queue().paused; i++) {
        assert.ok(i < 3, `Resume goes: ${story()}`);
        await on.press({ do: "pause", paused: false });
      }
      let steps = 0;
      const tried = new Map<number, number>();
      /** The entry to see to next: one with a chat or a start first, as a waiting one may have been moved above it. */
      const next = () => {
        const { entries } = on.queue();
        const skipped = (e: Queue["entries"][number]) => e.state === "waiting" && e.waits.on === "skipped";
        return entries.find((e) => e.state !== "waiting") ?? entries.find(skipped) ?? entries[0];
      };
      for (let entry = next(); entry !== undefined; entry = next()) {
        assert.ok(steps++ < 12 * (titles + 1), `a dead end at ${JSON.stringify(on.line())}: ${story()}`);
        const { number } = entry;
        const chat = "start" in entry ? host.agents.get(entry.start.agentId) : undefined;
        if (entry.state === "notStarted") {
          const tries = (tried.get(number) ?? 0) + 1;
          tried.set(number, tries);
          if (tries <= 3) await on.run((planner) => planner.tryAgain(on.queue().revision, number));
          else assert.equal((await on.press({ do: "skip", number, others: "start" }))?.is, "saved", story());
        } else if (entry.state === "waiting" && entry.waits.on === "skipped") {
          await on.press({ do: "edit", number, waits: "none" });
        } else if (entry.state === "working" && chat !== undefined) {
          world.seesTo.delete(chat.id);
          Object.assign(chat, { pendingPermissions: [], backgroundWork: undefined });
          await on.turnEnds(chat);
        } else if (entry.state === "needsYou" || entry.state === "yourTurn") {
          assert.equal((await on.press({ do: "close", number, how: "done" }))?.is, "saved", story());
        }
        await on.passes(entry.state === "working" && chat === undefined ? UNREAD_MS : REST_MS + BEAT_MS);
        counted();
      }
      // A setup that closed the starts when a press asked for it last still counts for a while.
      await on.passes(MEASURE_COUNTS_MS);
      const { state, cause } = await on.status();
      assert.deepEqual([state, cause], ["running", null], story());
    }),
    params,
  );
});
