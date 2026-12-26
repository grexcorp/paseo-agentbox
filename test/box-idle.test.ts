import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoxIdle, IDLE_LOOK_MS } from "../server/box-idle";
import type { BoxSource } from "../server/box-source";
import { SESSIONS_FOLDER } from "../server/box-lock";
import { Lifetime } from "../server/lifetime";
import { holderOf } from "../server/lock-reader.mjs";
import { idleHoursOf, idleStoppedSchema, type IdleChoice, type IdleHours } from "../shared/box-idle";
import { boxSettingsSchema } from "../shared/box-settings";
import type { Box } from "../shared/boxes";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";

/*
 * The boxes the daemon stops as nothing runs in them (invariant B48): the looks (`server/box-idle.ts`) at real session files,
 * against a box list and a *Stop* the test holds. The job itself, with the stand-in for Podman: test/built-in-boxes.test.ts;
 * through the plugin: test/boxes-interface.test.ts; what the tab says: test/boxes.view.test.ts.
 */

const HOUR = 60 * 60_000;
const LOOKS = HOUR / IDLE_LOOK_MS;
const off = (choice: Partial<IdleChoice> = {}): IdleChoice => ({ idleHours: 0, keepRunning: {}, ...choice });
const after = (idleHours: IdleHours, ...keep: string[]): IdleChoice => ({
  idleHours,
  keepRunning: Object.fromEntries(keep.map((name) => [name, true as const])),
});

/** The looks at boxes with these states, whose *Stop* ends as `outcome` says. */
function looks(states: Record<string, string>, choice: IdleChoice | null) {
  const time = manualClock({ wall: Date.parse("2026-12-26T12:00:00Z") });
  const boxes = tempDir("av-idle-");
  const state = (name: string) => join(boxes, name);
  for (const name of Object.keys(states)) mkdirSync(join(state(name), SESSIONS_FOLDER), { recursive: true });
  const logs: string[] = [];
  const stops: string[] = [];
  const now = { choice, listed: true, taken: true, reads: 0, whileRead: () => undefined as void };
  const source: Pick<BoxSource, "read"> = {
    read: async () => {
      now.reads++;
      now.whileRead();
      return { available: now.listed, boxes: list(), skipped: 0, checkedAt: "", previewBase: DEFAULT_PREVIEW_BASE };
    },
  };
  const list = () =>
    Object.entries(states).map(([name, at]): Box => ({ name, state: at, imageCurrent: true, preview: null }));
  const idle = new BoxIdle({
    source,
    actions: {
      stopIdle: (name) => {
        if (!now.taken) return { ok: false, reason: "full" };
        stops.push(name);
        return { ok: true };
      },
    },
    boxes,
    stateFolder: state,
    choice: async () => now.choice,
    lifetime: new Lifetime({ clock: time.clock }),
    log: (line) => logs.push(line),
    now: () => time.clock.wall().getTime(),
  });
  const session = (name: string) => join(state(name), SESSIONS_FOLDER, String(process.pid));
  let changes = 0;
  /** The sessions' folder has another time than before, also when both changes fall into one tick of the kernel's clock. */
  const changed = (name: string) => utimesSync(join(state(name), SESSIONS_FOLDER), 0, ++changes);
  /** The next look, a minute later. */
  const look = async () => {
    time.advance(IDLE_LOOK_MS);
    await idle.settled();
  };
  return {
    idle,
    logs,
    now,
    states,
    look,
    /** The looks of `hours`, one a minute. */
    async pass(hours: number) {
      for (let i = 0; i < Math.round(hours * LOOKS); i++) await look();
    },
    begin(name: string) {
      writeFileSync(session(name), holderOf(process.pid)!);
      changed(name);
    },
    end(name: string) {
      rmSync(session(name));
      changed(name);
    },
    /** A session that began and ended between two looks: only its folder's time tells of it. */
    brief: (name: string) => changed(name),
    /** The boxes asked to stop since the last call. */
    stopped: () => stops.splice(0),
    /** The job of `stopIdle` ended. */
    done(name: string, done = true) {
      if (done) states[name] = "exited";
      idle.ended(name, done, true);
    },
    answer: () => idle.answer(list(), time.clock.wall().toISOString()),
  };
}

test("B48: a running box is stopped once no session was in it for the hours chosen, counted from the first look or its last session", async () => {
  const w = looks({ web: "running", used: "running" }, after(1));
  w.begin("used");
  await w.look();
  await w.pass(1 - 1 / LOOKS);
  assert.deepEqual(w.stopped(), []);
  assert.equal(w.now.reads, 0, "Podman is not asked before a box's time has come");
  await w.look();
  assert.deepEqual(w.stopped(), ["web"]);
  w.done("web");
  assert.deepEqual(w.logs, ["box web: stopped, as no session was in it for 1 hour"]);
  await w.pass(5);
  assert.deepEqual(w.stopped(), [], "a session holds the other one, however long");
  w.end("used");
  await w.look();
  await w.pass(1 - 1 / LOOKS);
  assert.deepEqual(w.stopped(), []);
  await w.look();
  assert.deepEqual(w.stopped(), ["used"]);
});

test("B48: a session between two looks, a call for its files and a job begin a box's time anew", async () => {
  for (const use of ["session", "used", "job"] as const) {
    const w = looks({ web: "running" }, after(1));
    await w.look();
    await w.pass(1 - 1 / LOOKS);
    if (use === "session") w.brief("web");
    else if (use === "used") w.idle.used("web");
    else w.idle.ended("web", true, false);
    await w.look();
    await w.pass(1 - 1 / LOOKS);
    assert.deepEqual(w.stopped(), [], use);
    await w.look();
    assert.deepEqual(w.stopped(), ["web"], use);
  }
});

test("B48: a fetch of Paseo's own in a box is no use of it, also while a look comes; a session beside it is", async () => {
  const w = looks({ web: "running" }, after(1));
  /** A fetch with a session of its own, over `looked` looks; `meanwhile` runs in it. */
  const fetch = (looked: number, meanwhile = () => undefined as void) =>
    w.idle.fetch("web", async () => {
      w.begin("web");
      for (let i = 0; i < looked; i++) await w.look();
      w.end("web");
      meanwhile();
    });
  await w.look();
  for (let minutes = 0; minutes < LOOKS - 4; minutes += 4) {
    await fetch(0);
    await w.look();
    await fetch(2);
    await w.look();
  }
  await w.pass(3 / LOOKS);
  assert.deepEqual(w.stopped(), []);
  await w.look();
  assert.deepEqual(w.stopped(), ["web"], "the hour is over as without them");

  w.done("web", false);
  await w.pass(59 / LOOKS);
  // Someone goes in while it fetches.
  await fetch(1, () => w.begin("web"));
  await w.look();
  w.end("web");
  await w.pass(59 / LOOKS);
  assert.deepEqual(w.stopped(), []);
  await w.look();
  assert.deepEqual(w.stopped(), []);
  await w.look();
  assert.deepEqual(w.stopped(), ["web"]);
});

test("B48: a box used while a look asks Podman is not stopped by it", async () => {
  const w = looks({ web: "running" }, after(1));
  await w.look();
  w.now.whileRead = () => w.idle.used("web");
  await w.pass(1);
  assert.equal(w.now.reads, 1);
  assert.deepEqual(w.stopped(), []);
});

test("B48: nothing is stopped while the setting is off or can't be read, a box is one that keeps running, or its sessions or the list can't be read", async () => {
  for (const [what, change] of [
    ["off", (w: ReturnType<typeof looks>) => void (w.now.choice = off())],
    ["not read", (w: ReturnType<typeof looks>) => void (w.now.choice = null)],
    ["keeps running", (w: ReturnType<typeof looks>) => void (w.now.choice = after(1, "web"))],
    ["no list", (w: ReturnType<typeof looks>) => void (w.now.listed = false)],
    ["busy", (w: ReturnType<typeof looks>) => void (w.now.taken = false)],
  ] as const) {
    const w = looks({ web: "running" }, after(1));
    change(w);
    await w.look();
    await w.pass(3);
    assert.deepEqual(w.stopped(), [], what);
    Object.assign(w.now, { choice: after(1), listed: true, taken: true });
    await w.look();
    // Turned on now, its time begins now; else the box has been idle all the while.
    assert.deepEqual(w.stopped(), what === "off" || what === "not read" ? [] : ["web"], what);
    await w.pass(1);
    assert.deepEqual(w.stopped().slice(0, 1), ["web"], what);
  }
  const w = looks({ web: "running" }, after(1));
  // A folder the daemon can't read as one: whether a session is in it can't be told.
  await w.look();
  rmSync(join(w.idle["options"].boxes, "web", SESSIONS_FOLDER), { recursive: true });
  writeFileSync(join(w.idle["options"].boxes, "web", SESSIONS_FOLDER), "");
  await w.pass(3);
  assert.deepEqual(w.stopped(), []);
});

test("B48: a choice of fewer hours counts the time that has passed, and a stop that failed or found a session is tried again only after as long", async () => {
  const w = looks({ web: "running" }, after(24));
  await w.look();
  await w.pass(3);
  assert.deepEqual(w.stopped(), []);
  w.now.choice = after(2);
  await w.look();
  assert.deepEqual(w.stopped(), ["web"]);
  w.done("web", false);
  assert.deepEqual([w.logs, w.answer()], [[], []]);
  await w.look();
  await w.pass(2 - 1 / LOOKS);
  assert.deepEqual(w.stopped(), []);
  await w.look();
  assert.deepEqual(w.stopped(), ["web"]);
});

test("B48: Podman is asked about a box that stands still already only once in the hours chosen", async () => {
  const w = looks({ web: "exited", none: "exited" }, after(1));
  await w.look();
  await w.pass(4);
  assert.deepEqual([w.stopped(), w.now.reads], [[], 4]);
});

test("B48: the answer names a box as stopped when idle while it stands still, until it runs again or another action ended at it", async () => {
  const stopped = async () => {
    const w = looks({ web: "running", shop: "exited" }, after(1));
    await w.look();
    await w.pass(1);
    assert.deepEqual(w.answer(), [], "the stop is under way");
    w.done("web");
    const answer = w.answer();
    assert.deepEqual(answer, [{ name: "web", at: "2026-12-26T13:01:00.000Z", hours: 1 }]);
    assert.deepEqual(idleStoppedSchema.parse(answer), answer);
    return w;
  };
  const again = await stopped();
  // A list from before the stop says nothing.
  assert.deepEqual(again.idle.answer([{ name: "web", state: "running", imageCurrent: true, preview: null }], ""), []);
  assert.equal(again.answer().length, 1);
  await again.look();
  again.states.web = "running";
  assert.deepEqual(again.answer(), []);
  again.states.web = "exited";
  assert.deepEqual(again.answer(), [], "stopped otherwise since");
  const other = await stopped();
  other.idle.ended("web", true, false);
  assert.deepEqual(other.answer(), []);
});

test("B48: the settings hold the hours to choose from and the boxes that keep running, off in a document from before", () => {
  const before = boxSettingsSchema.parse({ previews: 2 });
  assert.deepEqual([before.idleHours, before.keepRunning], [0, {}]);
  assert.equal(idleHoursOf(before, "web"), 0);
  assert.equal(idleHoursOf(after(4, "web"), "web"), 0);
  assert.equal(idleHoursOf(after(4, "web"), "shop"), 4);
  assert.equal(idleHoursOf(after(4), "constructor"), 4);
  for (const wrong of [
    { idleHours: 3 },
    { idleHours: -1 },
    { keepRunning: { web: false } },
    { keepRunning: { "No Box": true } },
  ])
    assert.ok(!boxSettingsSchema.safeParse(wrong).success, JSON.stringify(wrong));
});
