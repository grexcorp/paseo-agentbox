// What the queue says of itself (`queueStatus` in server/queue/status.ts), of facts handed in: that what is not known
// says so, which reason of several is told, and what lasts and what doesn't. That the planner has the facts:
// test/queue-planner.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY, type Queue } from "../server/queue/format";
import { applyStep, type Step } from "../server/queue/rules";
import { MEASURE_COUNTS_MS, queueStatus, type Facts, type Measured, type QueueStatus } from "../server/queue/status";
import { GB } from "../shared/box-memory";
import { queueSettingsSchema } from "../shared/queue-settings";
import { setupRoom } from "../server/setup-checklist";
import { add, ORDER } from "./queue-fixtures";
import { closes } from "./queue-planner-stage";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");

const queue = (...steps: Step[]): Queue =>
  steps.reduce<Queue>((before, step) => {
    const made = applyStep(before, step, NOW);
    assert.ok(made.ok, JSON.stringify(step));
    return made.queue;
  }, EMPTY);

const ROOM: Measured = {
  at: NOW,
  setup: "room",
  room: {
    chats: { answer: "room", chats: 0, others: 0, most: 3 },
    boxMemory: { answer: "room", free: null, needs: 3 * GB },
    account: { answer: "room", account: "a" },
  },
  hostMemory: { answer: "room", free: 9 * GB, needs: 3 * GB },
};
const { projectId, model, mode } = ORDER;
const settings = (over: object = {}): Facts["settings"] => ({
  is: "read",
  values: queueSettingsSchema.parse({ on: true, projectId, model, mode, ...over }),
  revision: "1",
});
const held = (of: Queue, unsaved = false) => ({ is: "read", queue: of, unsaved }) as Facts["held"];

const facts = (over: Partial<Facts> = {}): Facts => ({
  here: "here",
  settings: settings(),
  held: held(queue(add("a"))),
  projects: [{ id: projectId, name: "Alpha", folder: ORDER.folder }],
  projectsBefore: null,
  gateway: true,
  chats: new Map(),
  measured: ROOM,
  setup: null,
  restsUntil: null,
  now: NOW,
  ...over,
});
const status = (over: Partial<Facts> = {}): QueueStatus => queueStatus(facts(over), (name) => `Account ${name}`);
const measured = (over: Partial<Measured["room"]> & Partial<Measured>): Partial<Facts> => {
  const { chats, boxMemory, account, ...rest } = over;
  const room = { ...ROOM.room, ...(chats && { chats }), ...(boxMemory && { boxMemory }), ...(account && { account }) };
  return { measured: { ...ROOM, ...rest, room } };
};
/** Why the first waiting entry doesn't start. */
const reason = (over: Partial<Facts>) => {
  const entry = status(over).entries?.find((e) => e.state === "waiting");
  return entry?.state === "waiting" ? entry.reason : undefined;
};

test("Q19: nothing asked yet is told as not known, never as room", () => {
  const {
    state,
    cause,
    revision,
    entries,
    allKnown,
    places,
    hostMemory,
    account,
    settings: read,
  } = status({
    settings: { is: "unread" },
    held: null,
    projects: null,
    gateway: null,
    measured: null,
  });
  assert.deepEqual(
    [state, cause, revision, entries, allKnown],
    ["stopped", { why: "settingsUnread" }, null, null, false],
  );
  assert.deepEqual([places.others, places.taken, hostMemory.is, account.is], [null, null, "notAsked", "notAsked"]);
  assert.equal(read.is, "unread");
});

test("Q19: projects Paseo didn't say are not known: no start is next, and not everything is known", () => {
  const { state, cause, allKnown, project } = status({ projects: null });
  assert.deepEqual([state, cause, allKnown, project?.name], ["running", null, false, null]);
  assert.deepEqual(reason({ projects: null }), { why: "projectUnknown" });
  assert.equal(status().allKnown, true);
});

test("Q19: an account whose numbers will never come is told apart from one that is only not checked yet", () => {
  for (const [why, lasting] of [
    ["noNumbers", true],
    ["modelNotChecked", true],
    ["notChecked", false],
  ] as const) {
    const over = measured({ account: { answer: "unknown", account: "a", why } as Measured["room"]["account"] });
    assert.deepEqual(status(over).account, { is: "unknown", account: "a", label: "Account a", why, lasting });
    assert.deepEqual(reason(over), { why: "accountUnknown", lasting });
    assert.equal(status(over).allKnown, false);
  }
});

test("Q19: of several reasons the one that has to go first is told", () => {
  const full = measured({
    account: { answer: "none", account: "a", why: "atLimit", until: NOW + 1 },
    hostMemory: { answer: "none", free: GB, needs: 3 * GB },
  });
  const paused = held(queue(add("a"), { do: "pause", paused: true }));
  assert.deepEqual(reason({ ...full, held: paused, settings: settings({ on: false }) }), { why: "off" });
  assert.deepEqual(reason({ ...full, held: paused }), { why: "paused" });
  assert.deepEqual(reason({ ...full, gateway: false }), { why: "stopped", cause: { why: "gateway" } });
  assert.deepEqual(reason(full), { why: "hostMemory", free: GB, needs: 3 * GB });
  assert.deepEqual(reason({ restsUntil: NOW + 5 }), { why: "rests", until: NOW + 5 });
  assert.deepEqual(reason({}), { why: "next" });
});

test("Q19: paused stays the state while something else stops the queue too, and that is told beside it", () => {
  const { state, cause } = status({ held: held(queue(add("a"), { do: "pause", paused: true }), true) });
  assert.deepEqual([state, cause], ["paused", { why: "unsaved" }]);
  assert.equal(status({ here: "boxMode" }).state, "notHere");
  assert.deepEqual(status({ here: "boxMode" }).first, ["boxMode"]);
});

test("Q19: a setup that closed the starts stops the queue only for as long as nobody could have asked again", () => {
  const closed = { ...ROOM, setup: "none" as const };
  const later = NOW + MEASURE_COUNTS_MS;
  assert.deepEqual(status({ measured: closed }).cause, { why: "setup" });
  assert.deepEqual(
    [status({ measured: closed, now: later }).cause, status({ measured: closed, now: later }).first],
    [null, []],
  );
  // Off nothing asks again by itself: what is still to be done stays on the list.
  assert.deepEqual(status({ measured: closed, now: later, settings: settings({ on: false }) }).first, ["setup"]);
});

test("Q19: a setup whose every closing line is only late is not known, not wrong", () => {
  assert.equal(setupRoom([]), "room");
  assert.equal(setupRoom([closes(true)]), "unknown");
  assert.equal(setupRoom([closes(true), closes()]), "none");
  assert.equal(setupRoom([{ ...closes(), closes: false }]), "room");
});
