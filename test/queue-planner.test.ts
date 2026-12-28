// The queue's planner as a whole (server/queue/planner.ts): when it looks, what it starts and when, what it finds after a
// restart, what it tells the owner, and what holds when a write, a call or a process doesn't go on. The single parts:
// test/queue-store.test.ts, queue-start, queue-room and queue-watch; the same over random sequences:
// test/queue-planner.properties.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { BEAT_MS, REST_MS, SETTLES_MS, UNREAD_MS } from "../server/queue/planner";
import { WRITE_LIMIT_MS } from "../server/queue/store";
import { CONTINUE_PROMPT } from "../shared/claude-texts";
import { GB } from "../shared/box-memory";
import { answer, prompt } from "./fake-host";
import { until } from "./harness";
import { closes, ON, stage, tasksOf, type Stage } from "./queue-planner-stage";
import { ORDER } from "./queue-fixtures";

const HOUR = 3_600_000;

/** A queue that is on, with these entries, and all that comes of it at once. */
async function withEntries(...titles: string[]): Promise<Stage> {
  const on = stage();
  await on.quiet();
  await on.add(...titles);
  await on.passes(1_000);
  return on;
}

const heldBy = (made: unknown): unknown[] => {
  const { refusal } = made as { refusal?: { holds?: { by: string; answer?: string }[] } };
  return refusal?.holds?.map((h) => (h.answer === undefined ? h.by : `${h.by} ${h.answer}`)) ?? [];
};

test("Q19: an entry starts a moment after it was added, the next one once the one before is closed and two minutes have passed", async () => {
  const on = await withEntries("a", "b");
  assert.deepEqual(on.line(), ["1 working", "2 waiting"]);
  assert.equal(tasksOf(on, "a"), 1);
  await on.passes(REST_MS);
  await on.turnEnds(on.chat(1));
  assert.deepEqual(on.line(), ["1 yourTurn rests", "2 waiting"], "a finished chat starts nothing");
  await on.passes(10 * BEAT_MS);
  assert.equal(on.creates.length, 1);

  await on.press({ do: "close", number: 1, how: "merged" });
  await on.passes(1_000);
  assert.deepEqual(on.line(), ["2 working"]);
  await on.add("c");
  await on.press({ do: "edit", number: 3, waits: "none" });
  const rested = on.now();
  await on.passes(REST_MS - 3_000);
  assert.equal(on.creates.length, 2, "it rests after a start");
  const { entries } = await on.status();
  assert.equal(entries?.[1]?.state === "waiting" && entries[1].reason.why, "rests");
  await on.passes(BEAT_MS);
  assert.equal(on.creates.length, 3);
  assert.ok(on.creates[2]!.at - rested < REST_MS + 2_000, "not later than it has to");
});

test("Q19: off or outside box mode it reads nothing, asks nobody and has no timer", async () => {
  for (const [settings, options, asked] of [
    [{ ...ON, on: false }, {}, ["settings"]],
    [ON, { boxMode: false }, []],
  ] as const) {
    const on = stage(settings, options);
    await on.quiet();
    for (let i = 0; i < 3; i++) await on.hears();
    await on.passes(10 * BEAT_MS);
    assert.deepEqual(on.calls, asked, "whether it is on, once");
    assert.deepEqual([on.process.pending(), on.on.text(), on.logs], [0, null, []]);
    if (asked.length > 0) continue;
    assert.deepEqual(await on.run((planner) => planner.press(0, { do: "pause", paused: true })), { is: "notHere" });
    const { state, first } = await on.status();
    assert.deepEqual([state, first], ["notHere", ["boxMode"]]);
    assert.deepEqual([on.calls, on.on.text()], [[], null]);
  }
});

test("Q19: turned off or emptied it goes quiet, and on again it goes on", async () => {
  const on = await withEntries("a");
  await on.set({ on: false });
  assert.equal(on.process.pending(), 0);
  on.calls.length = 0;
  await on.turnEnds(on.chat(1));
  assert.deepEqual([on.calls, on.line()], [[], ["1 working"]], "nothing is asked, nothing is written");
  await on.set({ on: true });
  assert.deepEqual(on.line(), ["1 yourTurn rests"]);
  assert.ok(on.process.pending() > 0);
  await on.press({ do: "close", number: 1, how: "done" });
  await on.passes(BEAT_MS);
  assert.equal(on.process.pending(), 0, "no entry, no beat");
});

test("Q19: each question without room, or without an answer, holds the start up and says so, and the next look goes on", async () => {
  const cases: [string, (on: Stage) => void, string][] = [
    ["setup", ({ world }) => (world.setup = [closes()]), "stopped setup"],
    ["setup late", ({ world }) => (world.setup = [closes(true)]), "setupUnknown"],
    ["memory", ({ world }) => (world.memory = { free: GB, all: 20 * GB }), "hostMemory"],
    ["memory unread", ({ world }) => (world.memory = { free: 0, all: 0 }), "hostMemoryUnknown"],
    ["box", ({ world }) => (world.box = { is: "running", has: 6 * GB, uses: 5 * GB }), "boxMemory"],
    ["box unread", ({ world }) => (world.box = { is: "unknown", why: "no" as never }), "boxMemoryUnknown"],
    ["account", ({ world }) => (world.account = { answer: "none", account: "a", why: "runningLow" }), "account"],
    [
      "account without numbers",
      ({ world }) => (world.account = { answer: "unknown", account: "a", why: "noNumbers" }),
      "accountUnknown lasting",
    ],
    ["chats", (on) => ["x", "y", "z"].forEach((id) => on.byHand(id)), "chats"],
    ["chats unread", ({ host }) => (host.fail["agents.list"] = true), "chatsUnknown"],
    ["project", ({ host }) => host.projects.clear(), "stopped project"],
    ["projects unread", ({ host }) => (host.fail["projects.list"] = true), "projectUnknown"],
    ["gateway", ({ world }) => (world.gateway = false), "stopped gateway"],
  ];
  for (const [what, breaks, says] of cases) {
    const on = stage();
    await on.quiet();
    breaks(on);
    // Without a gateway the account is never known.
    if (what === "gateway") on.world.account = { answer: "unknown", why: "noGateway" };
    await on.add("a");
    await on.passes(3 * BEAT_MS);
    assert.equal(on.creates.length, 0, what);
    const { entries, state, allKnown } = await on.status();
    const entry = entries![0]!;
    assert.ok(entry.state === "waiting");
    const { reason } = entry;
    const said = [
      reason.why,
      ...(reason.why === "stopped" ? [reason.cause.why] : []),
      ...("lasting" in reason && reason.lasting ? ["lasting"] : []),
    ].join(" ");
    assert.equal(said, says, what);
    assert.equal(state, says.startsWith("stopped") ? "stopped" : "running", what);
    if (says.includes("Unknown")) assert.equal(allKnown, false, what);

    Object.assign(on.world, stage().world);
    on.host.agents.clear();
    on.host.fail["agents.list"] = false;
    on.host.fail["projects.list"] = false;
    on.host.projects.set(ORDER.projectId, { projectId: ORDER.projectId, name: "Alpha", rootPath: ORDER.folder });
    await on.passes(BEAT_MS);
    assert.deepEqual(on.line(), ["1 working"], `${what}: by itself, with the next look`);
  }
});

test("Q19: an emptied queue no longer tells what Paseo said of its projects before, and a look at it asks anew", async () => {
  const on = stage();
  await on.quiet();
  on.host.projects.clear();
  await on.add("a");
  await on.passes(BEAT_MS);
  assert.deepEqual((await on.status()).cause, { why: "project" });
  await on.press({ do: "remove", number: 1 });
  on.host.projects.set(ORDER.projectId, { projectId: ORDER.projectId, name: "Alpha", rootPath: ORDER.folder });
  await on.passes(BEAT_MS);
  const { state, cause } = await on.status();
  assert.deepEqual([state, cause, on.process.pending()], ["running", null, 0]);
  const looked = (await on.run((planner) => planner.look()))!;
  assert.deepEqual([looked.cause, looked.project?.name], [null, "Alpha"]);
});

test("Q19: a queue that goes quiet keeps its project's name and says of nothing that it isn't known, until Paseo doesn't answer", async () => {
  const quiet: [string, (on: Stage) => Promise<unknown>, string][] = [
    ["turned off", (on) => on.set({ on: false }), "off"],
    ["the only entry deleted", (on) => on.press({ do: "remove", number: 1 }), "running"],
  ];
  for (const [what, quiets, state] of quiet) {
    const on = stage();
    await on.quiet();
    // It is measured, and nothing starts.
    on.world.memory = { free: GB, all: 20 * GB };
    await on.add("a");
    await on.passes(BEAT_MS);
    const seen = async () => {
      const { state, project, allKnown } = await on.status();
      return [state, project?.name, allKnown];
    };
    assert.deepEqual(await seen(), ["running", "Alpha", true], what);
    await quiets(on);
    await on.passes(BEAT_MS);
    assert.deepEqual([await seen(), on.process.pending()], [[state, "Alpha", true], 0], what);
    // Once more, as by another change of the settings.
    await on.set({ chats: 4 });
    assert.deepEqual(await seen(), [state, "Alpha", true], what);
    // What Paseo doesn't say when it is asked is not known.
    on.host.fail["projects.list"] = true;
    await on.run((planner) => planner.look());
    assert.deepEqual(await seen(), [state, null, false], what);
  }
});

test("Q19: what changes while the slow questions are asked holds the start: the settings, a pause, the host's memory", async () => {
  for (const what of ["off", "model", "pause", "memory"] as const) {
    const on = stage();
    await on.quiet();
    await on.add("a");
    const account = on.world.account;
    let asked = 0;
    Object.defineProperty(on.world, "account", {
      get() {
        if (asked++ === 0) {
          if (what === "off") void on.set({ on: false });
          if (what === "model") void on.set({ model: "claude-opus-6" });
          if (what === "pause") void on.planner.press(on.queue().revision, { do: "pause", paused: true });
          if (what === "memory") on.world.memory = { free: GB, all: 20 * GB };
        }
        return account;
      },
    });
    await on.passes(1_000);
    if (what === "model") {
      await on.passes(BEAT_MS);
      const entry = on.entry(1)!;
      assert.equal("start" in entry && entry.start.model, "claude-opus-6", "it starts with the settings of now");
    } else {
      await on.passes(3 * BEAT_MS);
      assert.equal(on.creates.length, 0, what);
      assert.deepEqual(on.line(), ["1 waiting"]);
    }
  }
});

test("Q19: settings changed while the start is being written take it back before Paseo is asked", async () => {
  const on = stage();
  await on.quiet();
  await on.add("a");
  on.on.fates.push("hangs");
  on.process.advance(1_000);
  await until(() => on.on.hanging() === 1, "the start is being written");
  void on.set({ on: false });
  await on.letsGo();
  await on.passes(BEAT_MS);
  assert.deepEqual([on.creates.length, on.line()], [0, ["1 waiting"]]);
});

test("Q18: the first turn that fails needs its owner, though the entry had begun to work, and holds none of the others", async () => {
  const on = await withEntries("a", "b");
  await on.press({ do: "edit", number: 2, waits: "none" });
  await on.turnEnds(on.chat(1), "failed");
  assert.deepEqual(on.line(), ["1 needsYou failed", "2 waiting"]);
  await on.passes(REST_MS);
  assert.deepEqual(on.line(), ["1 needsYou failed", "2 working"]);
});

test("Q20: after a restart nothing starts before Paseo has said how every chat is, and a turn cut off is interrupted", async () => {
  const on = await withEntries("a", "b", "c");
  await on.press({ do: "edit", number: 2, waits: "none" });
  await on.passes(REST_MS);
  assert.deepEqual(on.line(), ["1 working", "2 working", "3 waiting"]);
  await on.turnEnds(on.chat(2));
  await on.press({ do: "close", number: 2, how: "done" });
  on.host.fail["agent.refresh"] = true;
  await on.daemonDies();
  await on.passes(REST_MS + BEAT_MS);
  assert.deepEqual([on.line(), on.creates.length], [["1 working", "3 waiting"], 2]);
  const { entries, allKnown } = await on.status();
  assert.equal(allKnown, false);
  const [first, third] = entries!;
  assert.ok(first!.state === "working" && first!.asOf !== null);
  assert.deepEqual(third!.state === "waiting" && third!.reason, { why: "chatUnknown", number: 1 });

  on.host.fail["agent.refresh"] = false;
  await on.passes(BEAT_MS);
  assert.deepEqual(on.line(), ["1 needsYou interrupted", "3 working"], "an interrupted one holds only its place");
});

test("Q20: a chat that goes on over a reload of the plugin alone is left alone, and one whose turn ended meanwhile rests", async () => {
  const on = await withEntries("a", "b");
  await on.press({ do: "edit", number: 2, waits: "none" });
  await on.passes(REST_MS);
  on.restart();
  await on.quiet();
  assert.deepEqual(on.line(), ["1 working", "2 working"]);
  const chat = on.chat(1);
  on.restart();
  await on.turnEnds(chat);
  assert.deepEqual(on.line(), ["1 yourTurn rests", "2 working"]);
});

test("Q20: a restart right after a start doesn't end the rest that follows it", async () => {
  const on = await withEntries("a", "b");
  await on.press({ do: "edit", number: 2, waits: "none" });
  await on.passes(BEAT_MS);
  on.restart();
  await on.passes(BEAT_MS / 2);
  const { entries } = await on.status();
  assert.equal(entries?.[1]?.state === "waiting" && entries[1].reason.why, "rests");
  assert.equal(on.creates.length, 1);
  await on.passes(BEAT_MS);
  assert.deepEqual(on.line(), ["1 working", "2 working"]);
});

test("Q20: Continue tells an interrupted chat to go on, once however often it is pressed, and nothing does it by itself", async () => {
  const on = await withEntries("a");
  await on.passes(REST_MS);
  await on.daemonDies();
  assert.deepEqual(on.line(), ["1 needsYou interrupted"]);
  await on.passes(5 * BEAT_MS);
  const sent = () => on.chat(1).timeline as { item: { type: string; text?: string } }[];
  const told = () => sent().filter(({ item }) => item.text === CONTINUE_PROMPT).length;
  assert.equal(told(), 0);
  const { revision } = on.queue();
  assert.equal((await on.run((planner) => planner.goOn(revision + 1, 1)))?.is, "refused");
  on.fates.push("comes", "comes", "lost");
  assert.equal((await on.run((planner) => planner.goOn(revision, 1)))?.is, "unknown", "Paseo didn't answer");
  on.chat(1).running = false;
  on.chat(1).lifecycle = "closed";
  const again = await on.run((planner) => planner.goOn(on.queue().revision, 1));
  assert.ok(again?.is === "saved" || again?.is === "refused", JSON.stringify(again));
  assert.equal(told(), 1);
});

test("Q20: a chat interrupted once more before it was noted that it goes on can be told to go on again", async () => {
  const on = await withEntries("a");
  await on.passes(REST_MS);
  await on.daemonDies();
  await on.passes(2 * BEAT_MS);
  assert.equal(on.pushes.length, 1);
  const sent = () => on.chat(1).timeline as { item: { text?: string } }[];
  const told = () => sent().filter(({ item }) => item.text === CONTINUE_PROMPT).length;
  const goOn = () => on.run((planner) => planner.goOn(on.queue().revision, 1));
  // Paseo delivers it, and the daemon ends before the plugin has its answer.
  on.fates.push("comes", "comes", "cutAfter");
  await goOn();
  await on.daemonDies();
  await on.passes(3 * BEAT_MS);
  assert.deepEqual([on.line(), told(), on.pushes.length], [["1 needsYou interrupted"], 1, 2]);
  assert.equal((await goOn())?.is, "saved");
  assert.deepEqual([on.line(), told()], [["1 working"], 2]);
  // Without a press nothing begins anew: the owner isn't told of one interruption at every restart.
  await on.passes(REST_MS);
  await on.daemonDies();
  const { since } = on.entry(1)!;
  on.restart();
  await on.passes(BEAT_MS);
  assert.deepEqual([on.line(), on.entry(1)?.since], [["1 needsYou interrupted"], since]);
});

test("Q20: Continue sends nothing while it can't be noted that it does", async () => {
  const on = await withEntries("a");
  await on.passes(REST_MS);
  await on.daemonDies();
  on.on.fates.push("fails");
  on.calls.length = 0;
  assert.equal((await on.run((planner) => planner.goOn(on.queue().revision, 1)))?.is, "unsaved");
  assert.ok(!on.calls.includes("send"));
  await on.passes(BEAT_MS);
  assert.equal((await on.run((planner) => planner.goOn(on.queue().revision, 1)))?.is, "saved");
  assert.deepEqual(on.line(), ["1 working"]);
});

test("Q20: a chat a restart interrupted is told as such also when that couldn't be written at first", async () => {
  const on = await withEntries("a");
  await on.passes(REST_MS);
  Object.assign(on.chat(1), { running: false, lifecycle: "closed" });
  on.restart();
  on.on.fates.push("fails");
  await on.quiet();
  assert.deepEqual([on.line(), on.on.fates.length], [["1 working"], 0]);
  await on.passes(BEAT_MS);
  assert.deepEqual(on.line(), ["1 needsYou interrupted"]);
});

test("Q18: a look that comes to its end late never puts a newer state of the entry back", async () => {
  const on = await withEntries("a");
  await on.passes(REST_MS);
  await on.daemonDies();
  assert.deepEqual(on.line(), ["1 needsYou interrupted"]);
  // The settings, the projects, and the look at the chat, which sees it before Continue and answers after it.
  on.fates.push("comes", "comes", "slow");
  on.calls.length = 0;
  on.planner.soon();
  on.process.advance(1_000);
  await until(() => on.calls.includes("refresh"), "the look asks for the chat");
  assert.equal((await on.planner.goOn(on.queue().revision, 1)).is, "saved");
  const { revision } = on.queue();
  await on.quiet();
  assert.deepEqual([on.line(), on.queue().revision], [["1 working"], revision], "not even for a moment");
});

test("Q20: a start the end of the process cut off is looked into first, holds the queue, and Try Again brings it home", async () => {
  for (const [fates, left] of [
    [["cutBefore"], "notStarted unclear"],
    [["cutAfter"], "notStarted unclear"],
  ] as const) {
    const on = stage();
    await on.quiet();
    await on.add("a", "b");
    on.host.creating.before = async () => undefined;
    // The calls before the create: settings, projects, setup, list, account, box, settings.
    on.fates.push(...Array.from({ length: 7 }, () => "comes" as const), ...fates);
    await on.passes(1_000);
    assert.equal(on.creates.length, 1);
    await on.passes(REST_MS + BEAT_MS);
    assert.deepEqual(on.line(), [`1 ${left}`, "2 waiting"]);
    assert.equal(on.creates.length, 1, "nothing is asked for again by itself");
    assert.deepEqual(on.pushes, ["Alpha: the queue has stopped at entry 1"]);
    const { state, cause } = await on.status();
    assert.deepEqual([state, cause], ["stopped", { why: "startUnclear", number: 1 }]);
    for (let i = 0; i < 2 && on.entry(1)?.state === "notStarted"; i++)
      await on.run((planner) => planner.tryAgain(on.queue().revision, 1));
    await on.quiet();
    assert.deepEqual(on.line(), ["1 working", "2 waiting"]);
    assert.equal(tasksOf(on, "a"), 1);
  }
});

test("Q20: a start that was cut off is looked into also while the queue is off or its settings are not valid, once its owner looks", async () => {
  for (const settings of [{ on: false }, "invalid"] as const) {
    const on = stage();
    await on.quiet();
    await on.add("a");
    // The calls before the create: settings, projects, setup, list, account, box, settings.
    on.fates.push(...Array.from({ length: 7 }, () => "comes" as const), "cutBefore");
    await on.passes(1_000);
    await on.set(settings);
    on.restart();
    await on.passes(5 * BEAT_MS);
    assert.deepEqual(on.line(), ["1 starting"], "by itself it looks at nothing");
    const { entries } = (await on.run((planner) => planner.look()))!;
    assert.equal(entries?.[0]?.state, "startUnclear");
    assert.deepEqual(on.line(), ["1 notStarted unclear"]);
    assert.equal((await on.press({ do: "skip", number: 1, others: "stay" }))?.is, "saved");
    assert.equal(on.creates.length, 1);
  }
});

test("Q19: Try Again is held by a pause and by missing room, asked anew, and not by the rest after a start", async () => {
  const on = stage();
  await on.quiet();
  on.host.creating.before = async () => {
    throw new Error("no such mode");
  };
  await on.add("a");
  await on.passes(1_000);
  assert.equal(on.entry(1)?.state, "notStarted");
  const press = () => on.run((planner) => planner.tryAgain(on.queue().revision, 1));
  on.host.creating.before = async () => undefined;
  on.world.memory = { free: GB, all: 20 * GB };
  assert.deepEqual(heldBy(await press()), ["hostMemory none"]);
  on.world.memory = { free: 9 * GB, all: 20 * GB };
  await on.press({ do: "pause", paused: true });
  assert.deepEqual(heldBy(await press()), ["paused"]);
  await on.press({ do: "pause", paused: false });
  await on.set({ on: false });
  assert.deepEqual(heldBy(await press()), ["on none"]);
  await on.set({ on: true });
  for (let i = 0; i < 2 && on.entry(1)?.state === "notStarted"; i++) await press();
  assert.deepEqual(on.line(), ["1 working"]);
});

test("Q19: Try Again that can't be made says what is missing or not known, and never that the queue is off while it is on", async () => {
  const on = stage();
  await on.quiet();
  on.host.creating.before = async () => {
    throw new Error("no such mode");
  };
  await on.add("a", "b");
  await on.passes(1_000);
  assert.deepEqual(on.line(), ["1 notStarted spent", "2 waiting"]);
  const press = (number = 1) => on.run((planner) => planner.tryAgain(on.queue().revision, number));
  assert.deepEqual((await press(9)) as object, { is: "refused", refusal: { why: "unknownEntry" }, queue: on.queue() });
  const waits = (await press(2)) as { refusal?: unknown };
  assert.deepEqual(waits.refusal, { why: "wrongState", state: "waiting" });
  const stale = (await on.run((planner) => planner.tryAgain(on.queue().revision - 1, 1))) as { refusal?: unknown };
  assert.deepEqual(stale.refusal, { why: "stale" });

  await on.set({ mode: null });
  assert.deepEqual(heldBy(await press()), ["choices"]);
  await on.set(ON);
  on.host.fail["projects.list"] = true;
  await on.passes(BEAT_MS);
  assert.deepEqual(heldBy(await press()), ["projectUnknown"]);
  // The same holds of an entry that isn't there: no order is needed to say so.
  assert.deepEqual(((await press(9)) as { refusal?: unknown }).refusal, { why: "unknownEntry" });
  await on.set({ on: false });
  assert.deepEqual(heldBy(await press()), ["on none"], "off it is");
  await on.set({ on: true });
  on.host.fail["projects.list"] = false;
  on.host.projects.clear();
  on.host.workspaces.clear();
  await on.passes(BEAT_MS);
  assert.deepEqual(heldBy(await press()), ["project"]);
  assert.equal(on.creates.length, 1);
});

test("Q21: a write that fails holds the starts, the planner writes the queue once more, and it goes on", async () => {
  const on = stage();
  await on.quiet();
  await on.add("a");
  on.on.fates.push("fails", "fails");
  await on.passes(1_000);
  assert.equal(on.creates.length, 0);
  const { state, cause } = await on.status();
  assert.deepEqual([state, cause], ["stopped", { why: "unsaved" }]);
  await on.passes(2 * BEAT_MS);
  assert.deepEqual(on.line(), ["1 working"]);
  assert.deepEqual(on.pushes, [], "what passes by itself is no news");
});

test("Q21: a write that never answers holds neither the planner nor the stop, and once it ends the queue goes on", async () => {
  const on = stage();
  await on.quiet();
  await on.add("a");
  on.on.fates.push("hangs");
  await on.passes(1_000);
  assert.equal(on.creates.length, 0, "a start that could not be noted is not made");
  assert.equal((await on.status()).cause?.why, "unsaved");
  assert.equal((await on.press({ do: "pause", paused: true }))?.is, "unsaved");
  await on.passes(3 * BEAT_MS);
  assert.deepEqual([on.creates.length, on.pushes], [0, ["Alpha: the queue has stopped"]]);
  await on.letsGo();
  await on.passes(2 * BEAT_MS);
  assert.deepEqual(on.line(), ["1 working"]);
  assert.equal(on.creates.length, 1);
  assert.ok(WRITE_LIMIT_MS < BEAT_MS);
});

test("Q21: a write that never answers in the middle of a start leaves no task sent twice and no chat made twice", async () => {
  for (const nth of [2, 3]) {
    const on = stage();
    await on.quiet();
    await on.add("a");
    on.on.fates.push(...Array.from({ length: nth - 1 }, () => "lands" as const), "hangs");
    await on.passes(1_000);
    await on.passes(2 * BEAT_MS);
    await on.letsGo();
    await on.passes(3 * BEAT_MS);
    for (let i = 0; i < 3 && on.entry(1)?.state === "notStarted"; i++)
      await on.run((planner) => planner.tryAgain(on.queue().revision, 1));
    assert.deepEqual(on.line(), ["1 working"], `write ${nth}`);
    assert.equal(tasksOf(on, "a"), 1);
    assert.equal(on.host.agents.size, 1);
  }
});

test("Q21: a file that can't be read is left as it is, told, read again with each look, and the queue goes on with it", async () => {
  const on = await withEntries("a", "b");
  await on.press({ do: "edit", number: 2, waits: "none" });
  const text = on.on.text();
  chmodSync(on.on.path, 0o644);
  on.restart();
  await on.quiet();
  assert.equal((await on.status()).cause?.why, "unreadable");
  await on.passes(REST_MS);
  assert.deepEqual([on.on.text(), on.pushes, on.creates.length], [text, ["Alpha: the queue has stopped"], 1]);
  chmodSync(on.on.path, 0o600);
  await on.passes(BEAT_MS + REST_MS);
  assert.deepEqual(on.line(), ["1 working", "2 working"]);
});

test("Q17: while the old process of a reload still runs the new one starts nothing, and takes over once it has stopped", async () => {
  const on = stage();
  await on.quiet();
  await on.add("a", "b");
  const old = on.beside();
  await on.quiet();
  assert.equal((await on.status()).cause?.why, "elsewhere");
  // Both hear of the same thing and look at the same moment.
  old.planner.soon();
  on.planner.soon();
  old.advance(1_000);
  on.process.advance(1_000);
  await Promise.all([on.quiet(old), on.quiet()]);
  assert.equal(on.creates.length, 1);
  await on.stop(old);
  await on.passes(BEAT_MS);
  assert.deepEqual(on.line(), ["1 working", "2 waiting"]);
  assert.equal((await on.status()).cause, null);
  assert.deepEqual(await old.planner.press(1, { do: "pause", paused: true }), { is: "stopped" });
});

test("Q17: the old process of a reload keeps the queue until its last write of the settings has ended, also past its stop", async () => {
  const on = stage();
  await on.quiet();
  await on.add("a");
  const old = on.beside();
  const lands = on.settingsHang();
  await on.stop(old);
  await on.passes(BEAT_MS);
  assert.equal((await on.status()).cause?.why, "elsewhere");
  lands();
  await on.passes(BEAT_MS);
  assert.equal((await on.status()).cause, null);
  assert.deepEqual(on.line(), ["1 working"]);
});

test("Q21: the stop ends a start under way and writes what is known of it; the next process finds out the rest", async () => {
  const on = stage();
  await on.quiet();
  await on.add("a");
  on.fates.push(...Array.from({ length: 7 }, () => "comes" as const), "deaf");
  on.process.advance(1_000);
  await until(() => on.creates.length > 0, "the chat is asked for");
  assert.equal(on.creates.length, 1);
  await on.stop();
  assert.deepEqual(on.line(), ["1 notStarted unclear"]);
  on.restart();
  await on.passes(BEAT_MS);
  assert.deepEqual([on.line(), on.creates.length], [["1 notStarted unclear"], 1]);
});

test("Q22: an entry that waits for its owner is told after 2 and after 24 hours, once each, also over restarts", async () => {
  const on = await withEntries("a");
  await on.turnEnds(on.chat(1));
  await on.passes(BEAT_MS);
  assert.deepEqual(on.pushes, []);
  on.jump(2 * HOUR);
  await on.passes(3 * BEAT_MS);
  on.restart();
  await on.passes(2 * BEAT_MS);
  assert.deepEqual(on.pushes, ["Alpha: entry 1 has waited for you for 2 hours"]);
  on.jump(22 * HOUR);
  await on.passes(BEAT_MS);
  on.jump(100 * HOUR);
  await on.passes(2 * BEAT_MS);
  assert.deepEqual(on.pushes.slice(1), ["Alpha: entry 1 has waited for you for 24 hours"]);
});

test("Q22: nothing is told that couldn't be noted, so it isn't told again with every look", async () => {
  const on = await withEntries("a");
  await on.turnEnds(on.chat(1));
  on.jump(2 * HOUR);
  on.on.fates.push("fails");
  await on.hears();
  assert.deepEqual(on.pushes, []);
  await on.passes(3 * BEAT_MS);
  assert.deepEqual(on.pushes, ["Alpha: entry 1 has waited for you for 2 hours"]);
});

test("Q22: chats a restart interrupted are told once, together, and only while they are", async () => {
  const on = await withEntries("a", "b");
  await on.press({ do: "edit", number: 2, waits: "none" });
  await on.passes(2 * REST_MS);
  await on.daemonDies();
  assert.deepEqual(on.line(), ["1 needsYou interrupted", "2 needsYou interrupted"]);
  assert.deepEqual(on.pushes, [], "Paseo may let them go on by itself");
  await on.passes(3 * BEAT_MS);
  assert.deepEqual(on.pushes, ["Alpha: a restart interrupted 2 entries"]);
  assert.ok(SETTLES_MS < BEAT_MS);
});

test("Q22: chats one restart interrupted are told together also when Paseo says of one later, or one had only begun", async () => {
  const late = await withEntries("a", "b");
  await late.press({ do: "edit", number: 2, waits: "none" });
  await late.passes(2 * REST_MS);
  const chat = late.chat(2);
  const { timeline } = chat;
  chat.timeline = "unreadable";
  await late.daemonDies();
  await late.passes(2 * BEAT_MS);
  assert.deepEqual([late.line(), late.pushes], [["1 needsYou interrupted", "2 working"], []]);
  chat.timeline = timeline;
  await late.passes(3 * BEAT_MS);
  assert.deepEqual(late.pushes, ["Alpha: a restart interrupted 2 entries"]);

  const begun = await withEntries("a", "b");
  await begun.press({ do: "edit", number: 2, waits: "none" });
  await begun.passes(REST_MS);
  assert.deepEqual(begun.line(), ["1 working", "2 working"]);
  await begun.daemonDies();
  assert.deepEqual(begun.line(), ["1 needsYou interrupted", "2 working"]);
  await begun.passes(5 * BEAT_MS);
  assert.deepEqual(begun.pushes, ["Alpha: a restart interrupted 2 entries"]);
});

test("Q22: chats a restart interrupted are told together though Paseo never says how another one is", async () => {
  const on = await withEntries("a", "b");
  await on.press({ do: "edit", number: 2, waits: "none" });
  await on.passes(2 * REST_MS);
  on.chat(2).timeline = "unreadable";
  await on.daemonDies();
  await on.passes(UNREAD_MS + 2 * BEAT_MS);
  assert.deepEqual(on.line(), ["1 needsYou interrupted", "2 needsYou unclear"]);
  assert.deepEqual([...on.pushes].sort(), [
    "Alpha: a restart interrupted 1 entry",
    "Alpha: the queue has stopped at entry 2",
  ]);
});

test("Q22: no chat is counted in two pushes when noting that they are told fails", async () => {
  for (const fates of [["lands", "fails"], ["fails"]] as const) {
    const on = await withEntries("a", "b");
    await on.press({ do: "edit", number: 2, waits: "none" });
    await on.passes(2 * REST_MS);
    await on.daemonDies();
    on.on.fates.push(...fates);
    await on.passes(5 * BEAT_MS);
    assert.deepEqual(on.pushes, ["Alpha: a restart interrupted 2 entries"], fates.join());
  }
});

test("Q22: settings that become invalid while the queue runs are told once an entry could start, and then nothing beats", async () => {
  const on = await withEntries("a", "b");
  await on.press({ do: "edit", number: 2, waits: "none" });
  await on.set("invalid");
  await on.passes(5 * BEAT_MS);
  assert.deepEqual([on.pushes, on.process.pending()], [["Agentbox: the queue has stopped"], 0]);
  await on.set(ON);
  await on.passes(REST_MS);
  assert.deepEqual(on.line(), ["1 working", "2 working"]);

  const behind = await withEntries("a", "b");
  await behind.turnEnds(behind.chat(1));
  await behind.set("invalid");
  await behind.passes(3 * BEAT_MS);
  assert.deepEqual(behind.pushes, [], "nothing could start anyway");
  await behind.press({ do: "close", number: 1, how: "done" });
  await behind.passes(2 * BEAT_MS);
  assert.deepEqual(behind.pushes, ["Agentbox: the queue has stopped"]);
  // Whether it is on isn't known to a process that never saw it on.
  behind.restart();
  behind.calls.length = 0;
  await behind.passes(3 * BEAT_MS);
  assert.deepEqual([behind.pushes.length, behind.process.pending(), behind.calls], [1, 0, []]);

  // Nor does a queue its owner turned off stand still.
  const off = await withEntries("a", "b");
  await off.press({ do: "edit", number: 2, waits: "none" });
  await off.set({ on: false });
  await off.set("invalid");
  await off.passes(5 * BEAT_MS);
  assert.deepEqual([off.pushes, off.process.pending()], [[], 0]);
  await off.set(ON);
  await off.passes(REST_MS);
  assert.deepEqual(off.line(), ["1 working", "2 working"]);
});

test("Q22: that the queue stands still is told once for as long as it does, whatever one look can't say, and anew after a restart", async () => {
  // Without a gateway the account is never known.
  const noGateway = ({ world }: Stage) =>
    Object.assign(world, { gateway: false, account: { answer: "unknown", why: "noGateway" } });
  const breaks: [string, (on: Stage) => void, (on: Stage) => void][] = [
    ["setup", ({ world }) => (world.setup = [closes()]), ({ world }) => (world.setup = [closes(true)])],
    ["project", ({ host }) => host.projects.clear(), ({ host }) => (host.fail["projects.list"] = true)],
    ["settings", noGateway, ({ fates }) => fates.push("breaks")],
  ];
  for (const [what, stops, hides] of breaks) {
    const on = stage();
    await on.quiet();
    stops(on);
    await on.add("a");
    await on.passes(3 * BEAT_MS);
    const once = ["the queue has stopped"];
    const told = () => on.pushes.map((title) => title.replace(/^\w+: /, ""));
    assert.deepEqual(told(), once, what);
    hides(on);
    await on.passes(BEAT_MS);
    on.host.fail["projects.list"] = false;
    stops(on);
    await on.passes(3 * BEAT_MS);
    assert.deepEqual(told(), once, `${what}: one look that doesn't know is no end of it`);
    on.restart();
    await on.passes(3 * BEAT_MS);
    assert.deepEqual(told(), [...once, ...once], `${what}: a new process tells it once more`);
  }
  // What passes by itself is no news, also right after something else stood in the way.
  const passing = stage();
  await passing.quiet();
  noGateway(passing);
  await passing.add("a");
  await passing.passes(BEAT_MS / 2);
  passing.fates.push("breaks");
  await passing.passes(BEAT_MS);
  assert.equal(passing.calls.at(-1), "settings");
  assert.deepEqual(passing.pushes, []);

  const on = stage();
  await on.quiet();
  on.world.gateway = false;
  on.world.memory = { free: GB, all: 20 * GB };
  await on.add("a");
  await on.passes(3 * BEAT_MS);
  on.world.gateway = true;
  await on.passes(BEAT_MS);
  on.world.gateway = false;
  await on.passes(3 * BEAT_MS);
  assert.equal(on.pushes.length, 2, "it ended, and began anew");
});

test("Q22: a queue its owner paused isn't told to stand still; what still stops it once it goes on is told then", async () => {
  const on = stage();
  await on.quiet();
  await on.press({ do: "pause", paused: true });
  await on.add("a");
  Object.assign(on.world, { gateway: false, account: { answer: "unknown", why: "noGateway" } });
  await on.passes(5 * BEAT_MS);
  assert.deepEqual(on.pushes, []);
  await on.press({ do: "pause", paused: false });
  await on.passes(2 * BEAT_MS);
  assert.deepEqual(on.pushes, ["Alpha: the queue has stopped"]);

  // Its owner pauses it while a start is under way, which fails then.
  const failed = stage();
  await failed.quiet();
  failed.host.creating.before = async () => {
    await failed.planner.press(failed.queue().revision, { do: "pause", paused: true });
    throw new Error("no");
  };
  await failed.add("a");
  await failed.passes(3 * BEAT_MS);
  assert.deepEqual([failed.entry(1)?.state, failed.queue().paused, failed.pushes], ["notStarted", true, []]);
  await failed.press({ do: "pause", paused: false });
  await failed.passes(BEAT_MS);
  assert.deepEqual(failed.pushes, ["Alpha: the queue has stopped at entry 1"]);

  // A new process that can't read the queue doesn't know that it is paused.
  for (const why of ["unreadable", "elsewhere"] as const) {
    const unknown = stage();
    await unknown.quiet();
    await unknown.press({ do: "pause", paused: true });
    await unknown.add("a");
    if (why === "elsewhere") unknown.beside();
    else {
      chmodSync(unknown.on.path, 0o644);
      unknown.restart();
    }
    await unknown.passes(3 * BEAT_MS);
    assert.equal((await unknown.status()).cause?.why, why);
    assert.deepEqual(unknown.pushes, ["Alpha: the queue has stopped"], why);
  }
});

test("Q22: a push that can't be sent is logged and not tried again, and neither a push nor a log line holds a title or a text", async () => {
  const on = stage();
  await on.quiet();
  on.host.creating.before = async () => {
    throw new Error("no");
  };
  await on.press({ do: "add", title: "Secret title", text: "Secret text.", waits: "above" });
  on.fates.push(...Array.from({ length: 7 }, () => "comes" as const));
  await on.passes(3 * BEAT_MS);
  assert.deepEqual(on.pushes, ["Alpha: the queue has stopped at entry 1"]);
  assert.ok(
    on.logs.every((line) => !/Secret/.test(line)),
    on.logs.join("\n"),
  );
  assert.equal(JSON.stringify(on.planner), "{}");
});

test("Q20: a chat Paseo never says anything about, though it answers else, becomes unclear for its owner and is no dead end", async () => {
  for (const op of ["agentTimeline.refetch", "agent.refresh"] as const) {
    const on = await withEntries("a", "b");
    await on.passes(REST_MS);
    on.host.fail[op] = true;
    await on.turnEnds(on.chat(1));
    await on.passes(UNREAD_MS - 2 * BEAT_MS);
    assert.equal(on.line()[0], "1 working", op);
    await on.passes(3 * BEAT_MS);
    assert.equal(on.line()[0], "1 needsYou unclear", op);
    await on.press({ do: "close", number: 1, how: "done" });
    on.host.fail[op] = false;
    await on.passes(REST_MS);
    assert.deepEqual(on.line(), ["2 working"]);
  }
});

test("Q20: a chat that works again takes its entry back, and one its owner stopped or archived is his turn", async () => {
  const on = await withEntries("a");
  await on.passes(REST_MS);
  const chat = on.chat(1);
  await on.turnEnds(chat);
  (chat.timeline as unknown[]).push(prompt("And this?"));
  chat.running = true;
  await on.hears();
  assert.deepEqual(on.line(), ["1 working"]);
  (chat.timeline as unknown[]).push(answer("I look"));
  await on.passes(REST_MS);
  await on.turnEnds(chat, "stopped");
  assert.deepEqual(on.line(), ["1 yourTurn rests"]);
  chat.pendingPermissions = [{}];
  await on.hears();
  assert.deepEqual(on.line(), ["1 needsYou question"]);
  chat.pendingPermissions = [];
  chat.archivedAt = "2026-01-01T00:00:00.000Z";
  await on.hears();
  assert.deepEqual(on.line(), ["1 yourTurn archived"]);
  on.host.agents.clear();
  await on.hears();
  assert.deepEqual(on.line(), ["1 yourTurn gone"]);
});
