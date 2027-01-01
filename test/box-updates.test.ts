import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { BoxActions } from "../server/box-actions";
import type { BoxCommand } from "../server/box-command";
import type { FreshImage } from "../server/box-image";
import { aloneOnBox, JOB_FILE, sessionHolds, SESSIONS_FOLDER } from "../server/box-lock";
import type { BoxSource } from "../server/box-source";
import { BoxWeekly, hostDate, WEEKLY_LOOK_MS, weeklyAfter, weeklyBefore } from "../server/box-weekly";
import { BoxUpdates, CANNOT_WAIT_MS, UPDATE_LOOK_MS, UPDATE_TRY_AGAIN_MS, UPDATES_FILE } from "../server/box-updates";
import { Boxes, boxStateFolder } from "../server/boxes";
import type { BoxOutcome, BuiltInBoxes } from "../server/built-in-boxes";
import { BOX_CA_FILE, type CaFileNow } from "../server/ca-file";
import { DataFolder } from "../server/data-dir";
import { hostProfile } from "../server/host-profile";
import { Lifetime } from "../server/lifetime";
import { holderOf } from "../server/lock-reader.mjs";
import { outside } from "../server/log-text";
import { containerName } from "../server/podman-boxes";
import { BUILD_FAILED, boxActionPlan, PODMAN_STEP_REFUSED } from "../shared/box-actions";
import { BOX_IMAGE } from "../server/box-image";
import { boxWeeklySchema, boxUpdatesSchema, WEEKLY_AFTER_START_MS, type BoxUpdateInput } from "../shared/box-updates";
import { agreeToBuilds, NO_UNIT, nodeFolder, podmanFolder } from "./box-fixtures";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * Invariant B40: *Update* and *Update All*. The queue (`server/box-updates.ts`) with the real jobs (`BoxActions`), the
 * real lock (`server/box-lock.ts`) and a real data folder; only what Podman does is a stand-in here: a build, and a swap
 * that notes when the box was in use. The last tests of B40 run all of it with the Podman stand-in. After them the
 * weekly update (B41, `server/box-weekly.ts`) on the same stand-ins, with a clock the test sets.
 */

const params = propertyOptions({ seed: 20261224, numRuns: 60 });

/** The host, which outlives the plugin: its boxes with the image each runs, their sessions, and the data folder. */
function host(names: readonly string[]) {
  const dir = tempDir("av-box-updates-");
  const boxes = new Map(names.map((name) => [name, 0]));
  const h = {
    dir,
    boxes,
    /** The newest image, each build makes the next. */
    image: 0,
    builds: 0,
    /** How often an image was asked for, each a build or one joined. */
    asks: 0,
    swaps: [] as string[],
    /** The boxes swapped while in use: never any. */
    broken: [] as string[],
    /** The boxes in which a forced update ended what ran, each time it did (B316). */
    ended: [] as string[],
    /** Boxes in which a program without a session runs. */
    byHand: new Set<string>(),
    noFolder: new Set<string>(),
    /** Holds each look for a box's project folder until opened, and how many looks there were. */
    folderGate: Promise.resolve(),
    folderLooks: 0,
    failing: new Map<string, BoxOutcome>(),
    /** Whether the proxy's CA can be had, the boxes that have it, and how often an update wanted it in vain. */
    ca: true,
    withCa: new Set<string>(),
    noCa: 0,
    buildFails: false,
    /** Holds each build, or each swap, until opened. */
    buildGate: Promise.resolve(),
    swapGate: Promise.resolve(),
    /** Holds each update that found no session, before it looks any further, until opened. */
    tryGate: Promise.resolve(),
    mostAtOnce: 0,
    state: (name: string) => join(dir, "boxes", name),
    session: (name: string) => join(dir, "boxes", name, SESSIONS_FOLDER, String(process.pid)),
    /** A start in the box, as the own starter does it: its file first, then the look for a job; false when it has to wait. */
    use(name: string): boolean {
      mkdirSync(join(h.state(name), SESSIONS_FOLDER), { recursive: true });
      writeFileSync(h.session(name), holderOf(process.pid)!);
      if (!existsSync(join(h.state(name), JOB_FILE))) return true;
      rmSync(h.session(name));
      return false;
    },
    leave: (name: string) => rmSync(h.session(name), { force: true }),
    /** What the setting says; null while it can't be read. */
    weekly: false as boolean | null,
    /** Whether the user agreed to builds. */
    agreed: true,
    noList: false,
    file: () => JSON.parse(readFileSync(join(dir, UPDATES_FILE), "utf8")) as Record<string, unknown>,
  };
  return h;
}
type Host = ReturnType<typeof host>;

/**
 * The plugin started on `h`; `wall`: with the weekly update, at that time of the host's clock; `hold`: before its
 * settings were read.
 */
async function plugin(h: Host, { wall, hold = false }: { wall?: number; hold?: boolean } = {}) {
  const time = manualClock(wall === undefined ? {} : { wall });
  const lifetime = new Lifetime({ clock: time.clock });
  const logs: string[] = [];
  const p = { diskFull: false, dead: false, clockOff: 0 };
  const data = new DataFolder(h.dir, {
    land: (write) => (p.dead || p.diskFull ? Promise.reject(new Error("no write")) : lifetime.land(write)),
  });
  let building: Promise<FreshImage> | null = null;
  const stopped: FreshImage = { ok: false, failure: "stopped with the plugin" };
  const fresh = (): Promise<FreshImage> => {
    h.asks++;
    return (building ??= (async (): Promise<FreshImage> => {
      h.builds++;
      await h.buildGate;
      if (p.dead) return stopped;
      if (h.buildFails) return { ok: false, failure: BUILD_FAILED };
      h.image++;
      return { ok: true, image: String(h.image) };
    })().finally(() => (building = null)));
  };
  let swapping = 0;
  const renew = async (
    name: string,
    _ms: number,
    from: string,
    _makes: boolean,
    force = false,
  ): Promise<BoxOutcome> => {
    const held = force ? null : await sessionHolds(h.state(name));
    if (held !== null) return held;
    await h.tryGate;
    if (!h.boxes.has(name)) return { kind: "failed", failure: "noContainer", reason: outside("no container") };
    if (!h.ca && h.withCa.has(name)) {
      h.noCa++;
      return { kind: "failed", failure: "noCa", reason: outside("no CA") };
    }
    if (from === "build" || h.image === 0) {
      const built = await fresh();
      if (!built.ok)
        return { kind: "failed", failure: "imageBuildFailed", reason: outside("image build"), build: true };
    }
    return aloneOnBox(
      h.state(name),
      async () => {
        if (force && (existsSync(h.session(name)) || h.byHand.has(name))) {
          h.ended.push(name);
          h.leave(name);
          h.byHand.delete(name);
        }
        if (h.byHand.has(name)) return { kind: "inUse" };
        h.mostAtOnce = Math.max(h.mostAtOnce, ++swapping);
        const inUse = () => {
          if (existsSync(h.session(name))) h.broken.push(name);
        };
        inUse();
        await h.swapGate;
        await new Promise((resolve) => setImmediate(resolve));
        swapping--;
        if (p.dead) return { kind: "failed", failure: "stopped", reason: outside("stopped") };
        const failing = h.failing.get(name);
        if (failing !== undefined) return failing;
        h.swaps.push(name);
        h.boxes.set(name, h.image);
        return { kind: "done" };
      },
      { starts: "wait", sessions: force ? "end" : "keep" },
    );
  };
  const builtIn = {
    renew,
    remove: async (name: string) => {
      if (h.failing.has(name)) return h.failing.get(name);
      h.boxes.delete(name);
      return { kind: "done" };
    },
    create: async (name: string) => {
      h.boxes.set(name, h.image);
      return { kind: "done" };
    },
    alreadyThere: async () => null,
    caReady: async () => h.ca,
    notUpdatable: async (name: string) => {
      h.folderLooks++;
      await h.folderGate;
      return !h.boxes.has(name) ? "noRecord" : h.noFolder.has(name) ? "noProjectFolder" : null;
    },
  } as unknown as BuiltInBoxes;
  const source = {
    read: async () => ({ available: !h.noList, boxes: [...h.boxes.keys()].map((name) => ({ name })) }),
  } as unknown as BoxSource;
  const command = {
    get stopping() {
      return p.dead;
    },
  } as BoxCommand;
  const now = () => time.clock.wall().getTime() + p.clockOff;
  const log = (line: string) => void logs.push(line);
  const actions: BoxActions = new BoxActions({
    command,
    source,
    builtIn,
    stateFolder: h.state,
    log,
    now,
    ended: (job, outcome) => updates.ended(job, outcome),
  });
  const updates = new BoxUpdates({
    actions,
    image: { fresh },
    source,
    builtIn,
    stateFolder: h.state,
    data,
    lifetime,
    log,
    now,
  });
  const weekly =
    wall === undefined
      ? null
      : new BoxWeekly({
          updates,
          consent: { given: async () => h.agreed },
          setting: async () => h.weekly,
          lifetime,
          now,
        });
  const running = () => actions.list().filter(({ state }) => state === "running");
  /** Until nothing goes on by itself: no look, build, write or job. */
  const quiet = async () => {
    do {
      await weekly?.settled();
      await updates.settled();
      await actions.settled();
      await updates.settled();
    } while (running().length > 0);
  };
  const view = async () => {
    const answer = await updates.answer([...h.boxes.keys()]);
    assert.ok(answer);
    return boxUpdatesSchema.parse(answer);
  };
  if (!hold) await updates.begin();
  return Object.assign(p, {
    updates,
    actions,
    logs,
    running,
    quiet,
    view,
    now,
    /** The setting saved as `on`. */
    set: async (on: boolean | null) => {
      h.weekly = on;
      weekly!.changed();
      await quiet();
    },
    /** The weekly update as the boxes answer has it. */
    week: async () => boxWeeklySchema.parse(await weekly!.answer()),
    ask: (input: BoxUpdateInput) => updates.ask(input),
    /** The next look, or `ms` of them, and what follows. */
    /** How many timers of the queue wait to fire. */
    timers: () => time.pending(),
    /** `ms` pass, whatever still goes on. */
    skip: (ms: number) => time.advance(ms),
    pass: async (ms = UPDATE_LOOK_MS) => {
      time.advance(ms);
      await quiet();
    },
    /** The daemon ends: nothing of it lands any more. What it held goes on into nothing. */
    end: () => {
      p.dead = true;
      lifetime.begin();
    },
  });
}

/** A gate and what opens it. */
function gate(): { shut: Promise<void>; open: () => void } {
  let open = () => {};
  const shut = new Promise<void>((resolve) => (open = resolve));
  return { shut, open };
}

const all = { ask: "updateAll" } as const;
const one = (name: string) => ({ ask: "update", name }) as const;
const many = (n: number) => Array.from({ length: n }, (_, i) => `box-${i}`);
const refusedRun: BoxOutcome = { kind: "refused", step: "run", why: outside("exit 125") };

test("B40: Update All builds once and updates every box nothing runs in, two at once; those in use wait and follow without another build", async () => {
  const h = host(many(41));
  const used = ["box-0", "box-7", "box-40"];
  for (const name of used) assert.ok(h.use(name));
  const p = await plugin(h);
  const held = gate();
  h.swapGate = held.shut;
  assert.deepEqual(await p.ask(all), { ok: true });
  await until(() => h.mostAtOnce === 2, "two boxes are being swapped");
  // A second click meanwhile starts nothing new, and says so.
  assert.deepEqual(await p.ask(all), { ok: false, reason: "underWay" });
  held.open();
  await p.quiet();
  let { run, waiting } = await p.view();
  assert.equal(h.builds, 1);
  assert.equal(h.swaps.length, 38);
  assert.equal(new Set(h.swaps).size, 38);
  assert.equal(h.mostAtOnce, 2);
  assert.deepEqual([run?.phase, run?.total, run?.updated, run?.waiting, run?.inUse], ["swap", 41, 38, 3, used]);
  assert.deepEqual(
    waiting,
    used.map((name) => ({ name, for: "use" })),
  );
  h.leave("box-7");
  await p.pass();
  assert.deepEqual([h.builds, h.swaps.length, h.swaps.at(-1)], [1, 39, "box-7"]);
  h.leave("box-0");
  h.leave("box-40");
  await p.pass();
  ({ run, waiting } = await p.view());
  assert.deepEqual([h.builds, h.swaps.length, waiting], [1, 41, []]);
  assert.deepEqual([run?.phase, run?.updated, run?.waiting], ["done", 41, 0]);
  assert.ok(run?.endedAt);
  await p.pass();
  assert.equal(p.timers(), 0, "with nothing to wait for no look is set");
  assert.deepEqual(h.broken, []);
});

test("B40: Update takes one box, also one that is in use waits, and a click on one that waits changes nothing", async () => {
  const h = host(["a", "b"]);
  h.image = 1;
  h.use("a");
  const p = await plugin(h);
  assert.deepEqual(await p.ask(one("a")), { ok: true });
  assert.deepEqual(await p.ask(one("a")), { ok: true });
  assert.deepEqual(await p.ask(one("b")), { ok: true });
  await p.quiet();
  assert.deepEqual(h.swaps, ["b"]);
  assert.deepEqual((await p.view()).waiting, [{ name: "a", for: "use" }]);
  h.leave("a");
  await p.pass();
  assert.deepEqual([h.swaps, (await p.view()).waiting, h.builds], [["b", "a"], [], 0]);
  // The refused: a box without a record, and one whose project folder is gone.
  h.noFolder.add("b");
  assert.deepEqual(await p.ask(one("c")), { ok: false, reason: "noRecord" });
  assert.deepEqual(await p.ask(one("b")), { ok: false, reason: "noProjectFolder" });
});

const forceOne = (name: string) => ({ ask: "force", name }) as const;
const notInUse = { ok: false, reason: "notInUse" };

test("B316 B40: Force Update ends what runs in the one box that waits for that, a session or a program without one; a box that waits for nothing or for anything else is refused and nothing in it ends", async () => {
  const h = host(["a", "b", "c", "d"]);
  h.image = 1;
  h.withCa.add("d");
  h.ca = false;
  h.use("a");
  h.byHand.add("b");
  h.use("c");
  const p = await plugin(h);
  for (const name of ["a", "b", "d"]) assert.deepEqual(await p.ask(one(name)), { ok: true });
  await p.quiet();
  assert.deepEqual((await p.view()).waiting, [
    { name: "a", for: "use" },
    { name: "b", for: "use" },
    { name: "d", for: "ca" },
  ]);
  // Nobody asked for an update of `c`, and `d` waits for the proxy's CA.
  h.use("d");
  for (const name of ["c", "d", "gone"]) assert.deepEqual(await p.ask(forceOne(name)), notInUse, name);
  await p.quiet();
  assert.deepEqual([h.swaps, h.ended], [[], []]);
  assert.deepEqual(await p.ask(forceOne("a")), { ok: true });
  await p.quiet();
  assert.deepEqual([h.swaps, h.ended], [["a"], ["a"]]);
  assert.deepEqual(await p.ask(forceOne("b")), { ok: true });
  await p.quiet();
  assert.deepEqual(
    [h.swaps, h.ended],
    [
      ["a", "b"],
      ["a", "b"],
    ],
  );
  assert.deepEqual(await p.ask(forceOne("a")), notInUse, "it waits no more");
  assert.deepEqual((await p.view()).waiting, [{ name: "d", for: "ca" }]);
  p.end();

  // Neither while the queue is on hold, nor while the run's image is built.
  const h2 = host(["a"]);
  h2.use("a");
  const held = await plugin(h2, { hold: true });
  assert.deepEqual(await held.ask(one("a")), { ok: true });
  assert.deepEqual(await held.ask(forceOne("a")), notInUse);
  assert.deepEqual(await held.ask({ ask: "stopWaiting", name: "a" }), { ok: true });
  await held.updates.begin();
  const building = gate();
  h2.buildGate = building.shut;
  assert.deepEqual(await held.ask(all), { ok: true });
  assert.deepEqual((await held.view()).waiting, [{ name: "a", for: "build" }]);
  assert.deepEqual(await held.ask(forceOne("a")), notInUse);
  building.open();
  await held.quiet();
  assert.deepEqual((await held.view()).waiting, [{ name: "a", for: "use" }]);
  assert.deepEqual([h2.swaps, h2.ended], [[], []], "Update All forces nothing");
  // A box of the run is forced as one a click asked for.
  assert.deepEqual(await held.ask(forceOne("a")), { ok: true });
  await held.quiet();
  assert.deepEqual([h2.swaps, h2.ended, (await held.view()).run?.phase], [["a"], ["a"], "done"]);
});

test("B316 B40: Force Update ends nothing before the new image is there, and nothing at all when its build fails", async () => {
  const h = host(["a"]);
  h.use("a");
  const p = await plugin(h);
  assert.deepEqual(await p.ask(one("a")), { ok: true });
  await p.quiet();
  const building = gate();
  h.buildGate = building.shut;
  h.buildFails = true;
  assert.deepEqual(await p.ask(forceOne("a")), { ok: true });
  await until(() => h.builds === 1, "the image is being built");
  assert.ok(existsSync(h.session("a")), "the session goes on meanwhile");
  building.open();
  await p.quiet();
  const { waiting, failures } = await p.view();
  assert.deepEqual([h.ended, h.swaps, waiting], [[], [], []]);
  assert.deepEqual([failures[0]?.name, failures[0]?.reason], ["a", BUILD_FAILED]);
  assert.ok(existsSync(h.session("a")));
  // The next update of it is none that forces.
  h.buildFails = false;
  assert.deepEqual(await p.ask(one("a")), { ok: true });
  await p.quiet();
  assert.deepEqual([h.ended, (await p.view()).waiting], [[], [{ name: "a", for: "use" }]]);
});

test("B316 B40: a Force Update that still waits for its turn goes with a restart, with Stop Waiting and with a new Update All; the box then waits for what runs in it as before", async () => {
  for (const by of ["restart", "restart while it builds", "Stop Waiting", "Update All", "its failed build"] as const) {
    const h = host(["a", "b", "c", "d"]);
    if (by !== "restart while it builds") h.image = 1;
    h.use("d");
    let p = await plugin(h);
    assert.deepEqual(await p.ask(one("d")), { ok: true });
    await p.quiet();
    const swapping = gate();
    const building = gate();
    if (by === "restart while it builds") {
      h.buildGate = building.shut;
      assert.deepEqual(await p.ask(forceOne("d")), { ok: true });
      await until(() => h.builds === 1, "the image is being built");
    } else {
      // Three swaps hold all the places there are.
      h.swapGate = swapping.shut;
      for (const name of ["a", "b", "c"]) assert.deepEqual(await p.ask(one(name)), { ok: true });
      await until(() => h.mostAtOnce === 3, "three boxes are being swapped");
      assert.deepEqual(await p.ask(forceOne("d")), { ok: true });
      assert.deepEqual((await p.view()).waiting, [{ name: "d", for: "turn" }], by);
      assert.deepEqual(await p.ask(forceOne("d")), { ok: true }, `${by}: pressed again, it is kept already`);
    }
    if (by === "restart" || by === "restart while it builds") {
      p.end();
      swapping.open();
      building.open();
      await p.quiet();
      p = await plugin(h);
    } else if (by === "Stop Waiting") {
      assert.deepEqual(await p.ask({ ask: "stopWaiting", name: "d" }), { ok: true });
      assert.deepEqual(await p.ask(one("d")), { ok: true });
    } else {
      h.buildFails = by === "its failed build";
      assert.deepEqual(await p.ask(all), { ok: true });
    }
    swapping.open();
    await p.quiet();
    await p.pass();
    assert.deepEqual([h.ended, h.swaps.includes("d")], [[], false], by);
    assert.deepEqual((await p.view()).waiting, [{ name: "d", for: "use" }], by);
    p.end();
  }
});

test("B316 B40: a Force Update pressed while the queue itself tries the box again is kept: it ends what that try finds, and nothing when the try goes through, ends otherwise or the box waits no more", async () => {
  for (const by of ["a program", "a session", "nothing", "no CA", "Stop Waiting"] as const) {
    const h = host(["a"]);
    h.image = 1;
    if (by === "a session") h.use("a");
    else h.byHand.add("a");
    const p = await plugin(h);
    assert.deepEqual(await p.ask(one("a")), { ok: true });
    await p.quiet();
    assert.deepEqual((await p.view()).waiting, [{ name: "a", for: "use" }], by);
    h.leave("a");
    const trying = gate();
    h.tryGate = trying.shut;
    void p.pass();
    await until(() => p.running().length === 1, "the queue tries the box again");
    assert.deepEqual(await p.ask(forceOne("a")), { ok: true }, by);
    assert.deepEqual(await p.ask(forceOne("a")), { ok: true }, `${by}: pressed again, it is kept already`);
    if (by === "a session") h.use("a");
    if (by === "nothing") h.byHand.clear();
    if (by === "no CA") {
      h.withCa.add("a");
      h.ca = false;
    }
    if (by === "Stop Waiting") {
      assert.deepEqual(await p.ask({ ask: "stopWaiting", name: "a" }), { ok: true });
      assert.deepEqual(await p.ask(one("a")), { ok: true });
      assert.deepEqual(await p.ask(forceOne("a")), notInUse, "the new click's own try is still to come");
    }
    trying.open();
    await p.quiet();
    const forced = by === "a program" || by === "a session";
    assert.deepEqual([h.swaps, h.ended], [forced || by === "nothing" ? ["a"] : [], forced ? ["a"] : []], by);
    // What the press was for is over: the box's next update ends nothing.
    h.ca = true;
    h.byHand.add("a");
    assert.deepEqual(await p.ask(one("a")), { ok: true });
    await p.quiet();
    await p.pass();
    assert.deepEqual([h.ended.length, (await p.view()).waiting], [forced ? 1 : 0, [{ name: "a", for: "use" }]], by);
    p.end();
  }

  // The first try of a box: nobody knows of anything in it yet.
  const h = host(["a"]);
  h.image = 1;
  const trying = gate();
  h.tryGate = trying.shut;
  const p = await plugin(h);
  assert.deepEqual(await p.ask(one("a")), { ok: true });
  await until(() => p.running().length === 1, "the box is tried");
  assert.deepEqual(await p.ask(forceOne("a")), notInUse);
  h.byHand.add("a");
  trying.open();
  await p.quiet();
  assert.deepEqual([h.ended, (await p.view()).waiting], [[], [{ name: "a", for: "use" }]]);
});

test("B40: Update All names the boxes it can't update, and starts nothing when there is none it can", async () => {
  const h = host(["a", "b"]);
  h.noFolder.add("b");
  const p = await plugin(h);
  await p.ask(all);
  await p.quiet();
  const { run } = await p.view();
  assert.deepEqual([run?.total, run?.updated, run?.skipped], [1, 1, [{ name: "b", why: "noProjectFolder" }]]);
  h.noFolder.add("a");
  assert.deepEqual(await p.ask(all), { ok: false, reason: "noBoxes" });
  assert.equal(h.builds, 1);
});

test("B40: the answer names the boxes that can't be updated as they are now; a project folder that doesn't answer holds neither an answer nor more than one look", async () => {
  const h = host(["a", "b", "c"]);
  const p = await plugin(h);
  assert.deepEqual((await p.view()).cannot, []);
  h.noFolder.add("b");
  const gone = [{ name: "b", why: "noProjectFolder" }];
  assert.deepEqual((await p.view()).cannot, gone);
  // The drive of the folders hangs: each answer says after its time what was found last.
  const drive = gate();
  h.folderGate = drive.shut;
  h.noFolder.clear();
  const looks = h.folderLooks;
  for (let n = 0; n < 3; n++) {
    const answer = p.view();
    await until(() => p.timers() > 0, "the answer waits");
    assert.equal(h.folderLooks, looks + 1);
    await p.pass(CANNOT_WAIT_MS);
    assert.deepEqual((await answer).cannot, gone);
  }
  drive.open();
  await until(async () => (await p.view()).cannot.length === 0, "the folders answer again");
});

test("B40: an update that ends, failed or not, after the box list was read is under way in that answer, so its box never shows as gone in the swap", async () => {
  const h = host(["a", "b"]);
  const p = await plugin(h);
  h.failing.set("a", refusedRun);
  const { ends } = p.actions;
  for (const name of h.boxes.keys()) await p.ask(one(name));
  await p.quiet();
  const listed = (since?: number) => p.actions.list(since).map(({ name, state, endedAt }) => [name, state, endedAt]);
  assert.deepEqual(listed(ends).toSorted(), [
    ["a", "running", null],
    ["b", "running", null],
  ]);
  assert.deepEqual(
    listed().map(([name, state]) => [name, state]),
    [["b", "done"]],
  );
  assert.deepEqual(
    (await p.view()).failures.map(({ name }) => name),
    ["a"],
  );
});

test("B40: what waits outlives a restart: the box in use is updated once it is free, without another build", async () => {
  const h = host(["a", "b", "c"]);
  h.use("a");
  h.use("b");
  let p = await plugin(h);
  await p.ask(all);
  await p.quiet();
  assert.deepEqual(h.swaps, ["c"]);
  p.end();
  p = await plugin(h);
  await p.quiet();
  assert.deepEqual(
    (await p.view()).waiting.map(({ name }) => name),
    ["a", "b"],
  );
  h.leave("a");
  h.leave("b");
  await p.pass();
  assert.deepEqual([h.builds, h.swaps.slice(1).sort()], [1, ["a", "b"]]);
  assert.equal((await p.view()).run?.phase, "done");
});

test("B40: a restart during the build begins the run anew with a build, and no box was touched before", async () => {
  const h = host(["a", "b"]);
  const held = gate();
  h.buildGate = held.shut;
  let p = await plugin(h);
  await p.ask(all);
  assert.deepEqual((await p.view()).waiting, [
    { name: "a", for: "build" },
    { name: "b", for: "build" },
  ]);
  p.end();
  held.open();
  await p.quiet();
  assert.deepEqual([h.swaps, h.image], [[], 0]);
  p = await plugin(h);
  await p.quiet();
  assert.deepEqual([h.builds, h.image, h.swaps.sort()], [2, 1, ["a", "b"]]);
  assert.equal((await p.view()).run?.phase, "done");
});

test("B40: a restart during the swap goes on with the boxes that are left, and the one cut off is no failure", async () => {
  const h = host(many(5));
  const held = gate();
  let p = await plugin(h);
  h.swapGate = held.shut;
  await p.ask(all);
  await until(() => p.running().length === 2, "two boxes are being swapped");
  const { run } = await p.view();
  assert.deepEqual([run?.updating, run?.waiting], [2, 3]);
  p.end();
  held.open();
  await p.quiet();
  assert.deepEqual(h.swaps, []);
  p = await plugin(h);
  await p.quiet();
  assert.deepEqual([h.builds, h.swaps.sort()], [1, many(5)]);
  assert.deepEqual((await p.view()).failures, []);
});

test("B40: a box that fails doesn't hold up the others; its reason and time stay over a restart, are not tried again by themselves, and go with the next success", async () => {
  const h = host(["a", "b", "c"]);
  h.failing.set("a", refusedRun);
  let p = await plugin(h);
  await p.ask(all);
  await p.quiet();
  const failure = { name: "a", reason: PODMAN_STEP_REFUSED.run, at: "2026-01-01T00:00:00.000Z" };
  let view = await p.view();
  assert.deepEqual([h.swaps.sort(), view.failures], [["b", "c"], [failure]]);
  assert.deepEqual([view.run?.phase, view.run?.updated, view.run?.failed], ["done", 2, 1]);
  p.end();
  p = await plugin(h);
  h.failing.delete("a");
  await p.pass(3 * UPDATE_TRY_AGAIN_MS);
  view = await p.view();
  assert.deepEqual([h.swaps.length, view.failures], [2, [failure]]);
  await p.ask(one("a"));
  await p.quiet();
  view = await p.view();
  assert.deepEqual([h.swaps.at(-1), view.failures, view.run?.updated, view.run?.failed], ["a", [], 3, 0]);
  // The job list says nothing of a failed update a second time.
  h.failing.set("b", refusedRun);
  await p.ask(one("b"));
  await p.quiet();
  assert.ok(!p.actions.list().some(({ name }) => name === "b"));
  // *Set Up Again* that ends well is a new image too.
  h.failing.delete("b");
  assert.deepEqual(p.actions.start({ action: "renew", name: "b" }), { ok: true });
  await p.quiet();
  assert.deepEqual((await p.view()).failures, []);
});

test("B40: a build that fails stands once at the run, also after a restart, and no box is touched", async () => {
  const h = host(["a", "b"]);
  h.buildFails = true;
  let p = await plugin(h);
  await p.ask(all);
  await p.quiet();
  p.end();
  p = await plugin(h);
  await p.pass();
  const { run, waiting, failures } = await p.view();
  assert.deepEqual([run?.phase, run?.reason, run?.left, waiting, failures], ["failed", BUILD_FAILED, 2, [], []]);
  assert.deepEqual([h.swaps, h.builds], [[], 1]);
});

test("B40: a run whose image went meanwhile and can't be built again ends once at the run, not at each box", async () => {
  const h = host(many(6));
  for (const name of many(6)) h.use(name);
  const p = await plugin(h);
  await p.ask(all);
  await p.quiet();
  h.image = 0;
  h.buildFails = true;
  const held = gate();
  h.buildGate = held.shut;
  const before = h.asks;
  for (const name of many(6)) h.leave(name);
  const passed = p.pass();
  await until(() => h.asks === before + 2, "both boxes wait for the one build");
  held.open();
  await passed;
  const { run, waiting, failures } = await p.view();
  assert.deepEqual([run?.phase, waiting, failures, h.swaps], ["failed", [], [], []]);
  assert.equal(h.builds, 2);
});

test("B40: waiting ends for one box and for all, and those boxes stay as they are", async () => {
  const h = host(["a", "b", "c"]);
  for (const name of ["a", "b", "c"]) h.use(name);
  const p = await plugin(h);
  await p.ask(all);
  await p.quiet();
  assert.deepEqual(await p.ask({ ask: "stopWaiting", name: "a" }), { ok: true });
  assert.deepEqual(
    (await p.view()).waiting.map(({ name }) => name),
    ["b", "c"],
  );
  // One that waits by a click of its own is not the run's.
  assert.deepEqual(await p.ask(one("a")), { ok: true });
  await p.quiet();
  const clicked = await p.view();
  assert.deepEqual([clicked.waiting.length, clicked.run?.waiting, clicked.run?.inUse], [3, 2, ["b", "c"]]);
  assert.deepEqual(await p.ask({ ask: "stopWaitingAll" }), { ok: true });
  const { run, waiting } = await p.view();
  assert.deepEqual([run?.phase, run?.left, waiting], ["done", 3, []]);
  for (const name of ["a", "b", "c"]) h.leave(name);
  await p.pass();
  assert.deepEqual(h.swaps, []);
});

test("B40: a deleted box leaves the queue, and a new one of its name inherits neither its waiting nor its failure", async () => {
  const h = host(["a", "b", "c"]);
  h.noFolder.add("c");
  h.failing.set("b", refusedRun);
  h.byHand.add("a");
  const p = await plugin(h);
  await p.ask(all);
  await p.quiet();
  assert.equal((await p.view()).failures.length, 1);
  h.failing.clear();
  for (const name of ["a", "b", "c"]) p.actions.start({ action: "rm", name });
  await p.quiet();
  const { run, waiting, failures } = await p.view();
  assert.deepEqual([run?.total, run?.skipped, waiting, failures], [0, [], [], []]);
  for (const name of ["a", "b"]) p.actions.start({ action: "new", name, project: `prj_${name}` });
  await p.quiet();
  h.byHand.clear();
  await p.pass(3 * UPDATE_TRY_AGAIN_MS);
  assert.deepEqual([h.swaps, (await p.view()).failures], [[], []]);
});

test("B40: a delete that ends halfway is not followed by an update of the box, and its reason stays", async () => {
  const h = host(["a", "b"]);
  h.image = 1;
  h.byHand.add("a");
  const p = await plugin(h);
  await p.ask(one("a"));
  await p.quiet();
  h.byHand.clear();
  h.failing.set("a", { kind: "refused", step: "removeHome", why: outside("exit 125") });
  assert.deepEqual(p.actions.start({ action: "rm", name: "a", data: true }), { ok: true });
  await p.quiet();
  h.failing.clear();
  await p.pass();
  assert.deepEqual([h.swaps, (await p.view()).waiting], [[], []]);
  assert.deepEqual(
    p.actions.list().map(({ action, reason }) => [action, reason]),
    [["rm", PODMAN_STEP_REFUSED.removeHome]],
  );
});

test("B40: a queue that could not be read at the start goes on once it can be, also with a run cut off in its build", async () => {
  const h = host(["a"]);
  const held = gate();
  h.buildGate = held.shut;
  let p = await plugin(h);
  await p.ask(all);
  p.end();
  held.open();
  await p.quiet();
  const file = join(h.dir, UPDATES_FILE);
  const kept = readFileSync(file, "utf8");
  rmSync(file);
  mkdirSync(file);
  p = await plugin(h);
  await p.pass();
  assert.equal(h.builds, 1);
  rmSync(file, { recursive: true });
  writeFileSync(file, kept);
  await p.pass();
  assert.deepEqual([h.builds, h.swaps, (await p.view()).run?.phase], [2, ["a"], "done"]);
});

test("B40: the user's own actions go on during a run: a job stays free, and a box with another job is updated after it", async () => {
  const h = host(many(6));
  const p = await plugin(h);
  const held = gate();
  h.swapGate = held.shut;
  await p.ask(all);
  await p.ask(one("box-5"));
  await until(() => p.running().length === 2, "the run has its two");
  assert.deepEqual(p.actions.start({ action: "rm", name: "box-4" }), { ok: true });
  assert.deepEqual(p.actions.start({ action: "renew", name: "box-3" }), { ok: true });
  held.open();
  await p.quiet();
  assert.deepEqual([...new Set(h.swaps)].sort(), ["box-0", "box-1", "box-2", "box-3", "box-5"]);
  assert.equal((await p.view()).run?.phase, "done");
});

test("B40: a program without a session is asked for seldom, not at every look, and the box follows once it ended", async () => {
  const h = host(["a"]);
  h.image = 1;
  h.byHand.add("a");
  const p = await plugin(h);
  await p.ask(one("a"));
  await p.quiet();
  await p.pass();
  const tries = () => p.logs.filter((line) => line === "box action: update a: in use").length;
  assert.equal(tries(), 2);
  for (let i = 0; i < 12; i++) await p.pass();
  assert.equal(tries(), 2);
  assert.deepEqual((await p.view()).waiting, [{ name: "a", for: "use" }]);
  h.byHand.clear();
  await p.pass(UPDATE_TRY_AGAIN_MS);
  assert.deepEqual(h.swaps, ["a"]);
});

test("B40: a click that can't be written is refused and changes nothing; what happened to a box is written once that works again", async () => {
  const h = host(["a", "b"]);
  h.image = 1;
  h.use("a");
  let p = await plugin(h);
  p.diskFull = true;
  assert.deepEqual(await p.ask(one("a")), { ok: false, reason: "notSaved" });
  assert.deepEqual(await p.ask(all), { ok: false, reason: "notSaved" });
  assert.deepEqual([(await p.view()).waiting, (await p.view()).run, h.builds], [[], null, 0]);
  p.diskFull = false;
  await p.ask(one("a"));
  p.diskFull = true;
  h.leave("a");
  await p.pass();
  assert.deepEqual([h.swaps, (await p.view()).waiting], [["a"], []]);
  p.diskFull = false;
  await p.pass();
  assert.deepEqual(h.file().clicks, []);
  p.end();
  p = await plugin(h);
  await p.quiet();
  assert.deepEqual(h.swaps, ["a"]);
});

test("B40: a file that is no queue is none, with a log line; one that can't be read is not written over", async () => {
  const h = host(["a"]);
  writeFileSync(join(h.dir, UPDATES_FILE), "{");
  let p = await plugin(h);
  assert.deepEqual(await p.view(), { run: null, waiting: [], cannot: [], failures: [] });
  assert.deepEqual(p.logs, ["box updates: the queue's file is not one, so no box waits any more"]);
  p.end();
  rmSync(join(h.dir, UPDATES_FILE));
  mkdirSync(join(h.dir, UPDATES_FILE));
  p = await plugin(h);
  assert.equal(await p.updates.answer([]), null);
  assert.deepEqual(await p.ask(all), { ok: false, reason: "notSaved" });
  assert.equal(h.builds, 0);
});

test("B40: a file of version 1.0.1 with a failure whose text the plugin has shown since then still holds the queue", async () => {
  const h = host(["a", "b"]);
  h.use("a");
  // As 1.0.1 wrote it: the text is part of the file.
  const failure =
    "systemd-run is not on the daemon's PATH: without it the box would lose its network when Paseo restarts";
  const at = new Date(0).toISOString();
  const file = { run: null, clicks: [{ name: "a", since: at }], failures: [{ name: "b", reason: failure, at }] };
  writeFileSync(join(h.dir, UPDATES_FILE), JSON.stringify(file));
  const p = await plugin(h);
  const { waiting, failures } = await p.view();
  assert.deepEqual([waiting.map(({ name }) => name), failures], [["a"], [{ name: "b", reason: failure, at }]]);
  assert.deepEqual(p.logs, []);
});

/** Another version of the plugin wrote `file`; what the plugin makes of it once it runs on `h`. */
async function fromAnotherVersion(h: Host, file: object) {
  writeFileSync(join(h.dir, UPDATES_FILE), JSON.stringify(file));
  const p = await plugin(h);
  await p.quiet();
  return p;
}
const LEFT_OUT = ["box updates: the queue's file has something this version doesn't know, which is left out"];

test("B40: a file of another version costs at most the entry this one doesn't know, never the waiting of the other boxes", async () => {
  const h = host(["a", "b", "c", "d"]);
  h.image = 1;
  h.use("a");
  h.use("b");
  const at = new Date(0).toISOString();
  const run = {
    id: "run",
    phase: "swap",
    reason: "a later text",
    startedAt: at,
    endedAt: null,
    boxes: [
      { name: "b", state: "waiting" },
      { name: "c", state: "a later state" },
      { name: "Not a name", state: "waiting" },
    ],
    skipped: [
      { name: "e", why: "a later why" },
      { name: "f", why: "noRecord" },
    ],
  };
  const file = {
    run,
    clicks: [{ name: "a", since: at }, { name: "d" }, "a later entry"],
    failures: [
      { name: "c", reason: "a later text", at },
      { name: "d", reason: "timed out", port: "a later port", at },
    ],
    weekly: { on: true, done: "2026-01-04", last: { at, result: "a later result" } },
  };
  const p = await fromAnotherVersion(h, file);
  const { run: shown, waiting, failures } = await p.view();
  assert.deepEqual(
    waiting.map(({ name }) => name),
    ["a", "b"],
  );
  assert.deepEqual([shown?.phase, shown?.reason, shown?.total, shown?.left], ["swap", null, 2, 1]);
  assert.deepEqual(shown?.skipped, [{ name: "f", why: "noRecord" }]);
  assert.deepEqual(
    failures.map(({ name, reason }) => [name, reason]),
    [
      ["c", "could not start"],
      ["d", "timed out"],
    ],
  );
  assert.deepEqual(await p.updates.weekly(), { on: true, done: "2026-01-04", last: null });
  assert.deepEqual(p.logs, LEFT_OUT);
  h.leave("a");
  h.leave("b");
  await p.pass();
  assert.deepEqual(h.swaps.toSorted(), ["a", "b"]);
  assert.equal(h.builds, 0);
});

test("B40: a run in a phase this version doesn't know builds anew while it is under way; one with no box left to wait for has ended", async () => {
  const at = new Date(0).toISOString();
  const run = { id: "run", phase: "a later phase", reason: null, startedAt: at, endedAt: null, skipped: [] };
  const file = { run: { ...run, boxes: [{ name: "a", state: "waiting" }] }, clicks: [], failures: [] };
  let h = host(["a"]);
  await fromAnotherVersion(h, file);
  assert.deepEqual([h.builds, h.swaps], [1, ["a"]]);
  h = host(["a"]);
  let p = await fromAnotherVersion(h, { ...file, run: { ...file.run, endedAt: at } });
  assert.deepEqual([h.builds, (await p.view()).run?.phase], [0, "done"]);
  h = host(["a"]);
  p = await fromAnotherVersion(h, { ...file, run: { ...run, phase: "swap", boxes: [{ name: "a", state: "later" }] } });
  assert.deepEqual([h.builds, (await p.view()).run?.phase], [0, "done"]);
  // A weekly update it doesn't know is as one that was never on.
  h = host(["a"]);
  p = await fromAnotherVersion(h, { run: "a later run", clicks: "later", failures: 1, weekly: { on: true } });
  assert.deepEqual(await p.view(), { run: null, waiting: [], cannot: [], failures: [] });
  assert.deepEqual(await p.updates.weekly(), { on: false, done: null, last: null });
  assert.deepEqual(p.logs, LEFT_OUT);
});

test("B40: an update is no action a request can name", () => {
  assert.deepEqual(boxActionPlan({ action: "update", name: "a" }), { ok: false });
});

const names = ["a", "b", "c", "d"];
const box = fc.constantFrom(...names);
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant("use" as const), box }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("leave" as const), box }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("update" as const), box }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("look" as const) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("turns" as const), n: fc.nat(6) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("force" as const), box }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("updateAll" as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("restart" as const) }) },
);

test("B40: starts, ends, clicks and restarts in any order: no box is swapped while in use but by a Force Update of its own, and each that waits has its turn", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 40 }), async (steps) => {
      const h = host(names);
      h.image = 1;
      let p = await plugin(h);
      /** The swaps each box had when it was last asked for: it gets one more. */
      const asked = new Map<string, number>();
      const times = (all: string[], name: string) => all.filter((one) => one === name).length;
      const swapsOf = (name: string) => times(h.swaps, name);
      const forced: string[] = [];
      for (const s of steps) {
        if (s.do === "use") h.use(s.box);
        else if (s.do === "leave") h.leave(s.box);
        else if (s.do === "update") {
          const busy = p.running().some(({ name }) => name === s.box);
          const before = swapsOf(s.box);
          assert.deepEqual(await p.ask(one(s.box)), { ok: true });
          if (!busy) asked.set(s.box, before);
        } else if (s.do === "force") {
          const answer = await p.ask(forceOne(s.box));
          if (answer.ok) forced.push(s.box);
          else assert.deepEqual(answer, notInUse);
        } else if (s.do === "updateAll") {
          const idle = !["build", "swap"].includes((await p.view()).run?.phase ?? "");
          const before = names.map((name) => [name, swapsOf(name)] as const);
          const answer = await p.ask(all);
          if (!answer.ok) assert.deepEqual([answer.reason, idle], ["underWay", false]);
          if (idle) for (const [name, n] of before) asked.set(name, n);
        } else if (s.do === "look") void p.pass();
        else if (s.do === "turns") for (let i = 0; i < s.n; i++) await new Promise((r) => setImmediate(r));
        else {
          p.end();
          await p.quiet();
          p = await plugin(h);
        }
      }
      for (const name of names) h.leave(name);
      await p.quiet();
      await p.pass();
      await p.pass();
      const { run, waiting, failures } = await p.view();
      assert.deepEqual([h.broken, waiting, failures], [[], [], []]);
      for (const name of names) assert.ok(times(h.ended, name) <= times(forced, name), `${name}: ended only as asked`);
      assert.ok(run === null || run.phase === "done", run?.phase);
      for (const [name, before] of asked) assert.ok(swapsOf(name) > before, `${name} had its turn`);
      p.end();
    }),
    params,
  );
});

test("B40: a box an update would take the proxy's CA from waits for it, is not tried at each look, and follows once it is there, also over a restart; the others go on", async () => {
  const h = host(["a", "b", "c"]);
  h.ca = false;
  h.withCa.add("a").add("b");
  let p = await plugin(h);
  assert.deepEqual(await p.ask({ ask: "updateAll" }), { ok: true });
  await p.quiet();
  const waits = [
    { name: "a", for: "ca" },
    { name: "b", for: "ca" },
  ];
  const stays = async () => {
    const { run, waiting, failures } = await p.view();
    assert.deepEqual([h.swaps, run?.phase, run?.inUse, waiting, failures], [["c"], "swap", [], waits, []]);
  };
  await stays();
  assert.equal(h.noCa, 2);
  for (let i = 0; i < 5; i++) await p.pass();
  await stays();
  assert.equal(h.noCa, 2, "no box is tried while there is no CA");
  p.end();
  p = await plugin(h);
  await p.quiet();
  await stays();
  // A click tries at once and changes nothing; its end leaves the box as it is.
  assert.deepEqual(await p.ask({ ask: "update", name: "a" }), { ok: true });
  await p.quiet();
  await stays();
  assert.deepEqual(await p.ask({ ask: "stopWaiting", name: "b" }), { ok: true });
  h.ca = true;
  await p.pass();
  const { run, waiting, failures } = await p.view();
  assert.deepEqual([h.swaps, run?.phase, waiting, failures], [["c", "a"], "done", [], []]);
  p.end();
});

/** A host with the Podman stand-in and the box `web` made on it; `start` starts the plugin's boxes anew. */
async function podmanHost(caFile: () => Promise<CaFileNow> = async () => null, logs: string[] = []) {
  const root = tempDir("av-box-updates-podman-");
  const run = join(root, "run");
  const home = join(root, "home");
  const web = join(root, "code", "web");
  for (const dir of [run, home, web, join(root, "paseo", "uploads")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(run, "podman-images"), `${BOX_IMAGE}\n`);
  writeFileSync(join(run, "podman-ps.json"), "live");
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${podmanFolder()}:${nodeFolder()}`,
    XDG_RUNTIME_DIR: run,
    HOME: home,
    PASEO_HOME: join(root, "paseo"),
  };
  const start = () => {
    const time = manualClock({ wall: Date.now() });
    const lifetime = new Lifetime({ clock: time.clock });
    const data = new DataFolder(join(root, "data"), lifetime);
    agreeToBuilds(data.dir);
    const boxes = new Boxes({
      data,
      daemonEnv,
      profile: hostProfile(daemonEnv),
      lifetime,
      caFile,
      log: (line) => logs.push(line),
      cgroup: async () => NO_UNIT,
    });
    return { boxes, time, lifetime, data };
  };
  const p = start();
  assert.deepEqual(
    p.boxes.act({ action: "new", name: "web", project: "prj_web" }, async () => [{ id: "prj_web", rootPath: web }]),
    { ok: true },
  );
  await p.boxes.settled();
  await p.boxes.goOnUpdating();
  return { p, start, root, run, web, file: join(root, "data", UPDATES_FILE) };
}

test("B40: with Podman's stand-in, a box in use is updated once its session ended, over a restart, from the one new image", async () => {
  const w = await podmanHost();
  let { p } = w;
  const { start, run } = w;
  const sessions = join(boxStateFolder(p.data, "web"), SESSIONS_FOLDER);
  mkdirSync(sessions, { recursive: true });
  const session = join(sessions, String(process.pid));
  writeFileSync(session, holderOf(process.pid)!);
  assert.deepEqual(await p.boxes.update(all), { ok: true });
  await p.boxes.settled();
  let answer = await p.boxes.answer();
  assert.deepEqual(answer.updates?.waiting, [{ name: "web", for: "use" }]);
  assert.equal(answer.boxes[0]?.imageCurrent, false);
  p.lifetime.begin();
  p = start();
  await p.boxes.goOnUpdating();
  await p.boxes.settled();
  assert.equal((await p.boxes.answer()).boxes[0]?.imageCurrent, false);
  rmSync(session);
  p.time.advance(UPDATE_LOOK_MS);
  await p.boxes.settled();
  answer = await p.boxes.answer();
  assert.deepEqual([answer.boxes[0]?.imageCurrent, answer.updates?.run?.phase], [true, "done"]);
  const builds = readFileSync(join(run, "podman-runs"), "utf8")
    .split("\n")
    .filter((line) => line.includes('"argv":["build"'));
  assert.equal(builds.length, 1);
});

test("B316 B40: with Podman's stand-in, what runs in a box is told only while its update waits for that, each program by its name and start, and its arguments reach neither an answer nor the log", async () => {
  const SECRET = "SECRET-MARKER-51c0";
  const logs: string[] = [];
  const { p, run } = await podmanHost(undefined, logs);
  const looks = () =>
    readFileSync(join(run, "podman-runs"), "utf8")
      .split("\n")
      .filter((line) => line.includes('"argv":["top"')).length;
  // One program, as Podman prints it: its words and its name hold line breaks, of which some look like another program's.
  writeFileSync(
    join(run, "podman-top"),
    `57 claude --api-key ${SECRET}\\ndo\\n  make test\\n2 make\\n58 make\\ndone\n`,
  );
  writeFileSync(join(run, "podman-top-names"), "57 2h0m0s claude\\n58 1s x\n");
  assert.deepEqual(await p.boxes.programsOf("web"), { holds: null });
  assert.equal(looks(), 0, "a box that waits for nothing is not looked into");
  const sessions = join(boxStateFolder(p.data, "web"), SESSIONS_FOLDER);
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, String(process.pid)), holderOf(process.pid)!);
  assert.deepEqual(await p.boxes.update(all), { ok: true });
  await p.boxes.settled();
  const answer = await p.boxes.answer();
  assert.deepEqual(answer.updates?.waiting, [{ name: "web", for: "use" }]);
  const { holds } = await p.boxes.programsOf("web");
  assert.deepEqual([holds?.programs.map(({ name }) => name), holds?.more, holds?.session], [["claude"], 0, true]);
  const since = Date.parse(holds!.programs[0]!.since!);
  assert.ok(Math.abs(Date.now() - since - 2 * 60 * 60_000) < 60_000, String(since));
  assert.ok(!`${JSON.stringify([answer, holds])}${logs.join("\n")}`.includes(SECRET));
  assert.deepEqual(await p.boxes.update({ ask: "stopWaitingAll" }), { ok: true });
  assert.deepEqual(await p.boxes.programsOf("web"), { holds: null });
  p.lifetime.begin();
});

test("B40: with Podman's stand-in, a deleted box that still stands in the queue's file is not made again", async () => {
  for (const data of [false, true]) {
    const { p: before, start, file, web, run } = await podmanHost();
    assert.deepEqual(
      before.boxes.act({ action: "rm", name: "web", data }, async () => []),
      { ok: true },
    );
    await before.boxes.settled();
    before.lifetime.begin();
    rmSync(web, { recursive: true });
    // As when the daemon ended before the queue was written.
    const clicks = [{ name: "web", since: "2026-01-01T00:00:00.000Z" }];
    writeFileSync(file, JSON.stringify({ run: null, clicks, failures: [] }));
    writeFileSync(join(run, "podman-image-created"), "1");
    const p = start();
    await p.boxes.goOnUpdating();
    await p.boxes.settled();
    const { boxes, updates, jobs, image } = await p.boxes.answer();
    assert.deepEqual([boxes, updates?.waiting, updates?.failures, jobs, image?.job], [[], [], [], [], null], `${data}`);
  }
});

test("B40: with Podman's stand-in, an update never takes the proxy's CA from a box: it stays as it is until there is one, also when that goes during the build; a box without one is updated, Set Up Again goes on", async () => {
  const own = join(tempDir("av-box-updates-ca-"), "ca.pem");
  writeFileSync(own, readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8"));
  const there: CaFileNow = { path: own, fetched: false };
  let now: CaFileNow = there;
  const logs: string[] = [];
  const { p, run } = await podmanHost(async () => now, logs);
  /** The box's container: which one, and what CA it mounts. */
  const container = () => {
    const [box, ...more] = readFileSync(join(run, "podman-containers"), "utf8").trim().split("\n");
    assert.deepEqual(more, []);
    const { name, state, image, mounts } = JSON.parse(box ?? "") as Record<string, string> & {
      mounts: { Source: string; Destination: string }[];
    };
    assert.deepEqual([name, state], [containerName("web"), "running"]);
    return { image, ca: mounts.filter((m) => m.Destination === own).map((m) => m.Source.split("/").at(-1)) };
  };
  const builds = () => readFileSync(join(run, "podman-runs"), "utf8").split('"argv":["build"').length - 1;
  const jobs = () => readFileSync(join(run, "podman-runs"), "utf8").split('"argv":["rename"').length - 1;
  const updates = async () => {
    const { updates } = await p.boxes.answer();
    return [updates?.waiting, updates?.failures];
  };
  const waits = [[{ name: "web", for: "ca" }], []];
  assert.deepEqual(container().ca, [BOX_CA_FILE]);
  // An old image, so each update would build one.
  writeFileSync(join(run, "podman-image-created"), "1");

  // None from the start, and an own file that is gone: no build, the box untouched.
  for (const none of ["missing", { path: `${own}.gone`, fetched: false }] as const) {
    now = none;
    assert.deepEqual(await p.boxes.update({ ask: "update", name: "web" }), { ok: true });
    await p.boxes.settled();
    assert.deepEqual([await updates(), container().ca, builds(), jobs()], [waits, [BOX_CA_FILE], 0, 0]);
  }
  // There when the update begins, gone once the image is built.
  now = there;
  writeFileSync(join(run, "podman-build"), "gate");
  p.time.advance(UPDATE_LOOK_MS);
  await until(() => builds() === 1, "the build runs");
  now = { path: `${own}.gone`, fetched: false };
  writeFileSync(join(run, "podman-build-go"), "");
  await p.boxes.settled();
  assert.ok(!logs.some((line) => line.includes("the proxy's CA file is not there")), logs.join("\n"));
  assert.deepEqual([await updates(), container().ca, jobs()], [waits, [BOX_CA_FILE], 0]);
  // There again.
  now = there;
  p.time.advance(UPDATE_LOOK_MS);
  await p.boxes.settled();
  assert.deepEqual([await updates(), container().ca, jobs()], [[[], []], [BOX_CA_FILE], 1]);

  // Set Up Again is the user's own choice, and leaves the box without one; from then on an update waits for none.
  now = "missing";
  assert.deepEqual(
    p.boxes.act({ action: "renew", name: "web" }, async () => []),
    { ok: true },
  );
  await p.boxes.settled();
  assert.deepEqual([container().ca, jobs()], [[], 2]);
  assert.deepEqual(await p.boxes.update({ ask: "update", name: "web" }), { ok: true });
  await p.boxes.settled();
  assert.deepEqual([await updates(), container().ca, jobs()], [[[], []], [], 3]);
});

test("B40: with Podman's stand-in, a box with the proxy's CA is updated without it once the settings name neither a proxy nor a CA", async () => {
  const own = join(tempDir("av-box-updates-no-proxy-"), "ca.pem");
  writeFileSync(own, readFileSync(join(import.meta.dirname, "fixtures/ca-a.pem"), "utf8"));
  let now: CaFileNow = { path: own, fetched: false };
  const { p, run } = await podmanHost(async () => now);
  assert.match(readFileSync(join(run, "podman-containers"), "utf8"), /box-proxy-ca\.pem/);
  now = null;
  assert.deepEqual(await p.boxes.update({ ask: "update", name: "web" }), { ok: true });
  await p.boxes.settled();
  const { updates } = await p.boxes.answer();
  assert.deepEqual([updates?.waiting, updates?.failures], [[], []]);
  assert.doesNotMatch(readFileSync(join(run, "podman-containers"), "utf8"), /proxy-ca\.pem/);
});

test("B229 B40: Update All builds nothing before the settings were read, says so, and goes on by itself once they are", async () => {
  const h = host(many(2));
  const p = await plugin(h, { hold: true });
  assert.deepEqual(await p.ask(all), { ok: true });
  await p.pass();
  assert.equal(h.asks, 0, "built while the settings were not read");
  const { run, waiting } = await p.view();
  assert.deepEqual(
    [run?.phase, waiting],
    ["build", many(2).map((name) => ({ name, for: "settings" }))],
    "the answer does not say what it waits for",
  );
  await p.updates.begin();
  await p.quiet();
  await p.pass();
  assert.deepEqual([h.asks, h.swaps.length, (await p.view()).run?.phase], [1, 2, "done"]);
});

test("B229 B40: a run a restart cut off in its build waits for the settings too, and builds anew once they are read", async () => {
  const h = host(many(2));
  const build = gate();
  h.buildGate = build.shut;
  let p = await plugin(h);
  await p.ask(all);
  assert.equal(h.builds, 1);
  p.end();
  h.buildGate = Promise.resolve();
  p = await plugin(h, { hold: true });
  await p.pass();
  assert.deepEqual(
    [(await p.view()).waiting, h.builds],
    [many(2).map((name) => ({ name, for: "settings" })), 1],
    "it says that it builds, or builds",
  );
  await p.updates.begin();
  await p.quiet();
  assert.deepEqual([h.builds, h.swaps.length], [2, 2]);
  build.open();
});

test("B40: Update All begins anew while the last one only waits for boxes in use or for the proxy's CA, and takes them over; not while it builds or swaps", async () => {
  const h = host(["a", "b", "c"]);
  h.use("a");
  h.ca = false;
  h.withCa.add("b");
  const p = await plugin(h);
  const build = gate();
  h.buildGate = build.shut;
  await p.ask(all);
  assert.deepEqual([await p.ask(all), h.asks], [{ ok: true }, 1], "a second one while it builds");
  const swap = gate();
  h.swapGate = swap.shut;
  build.open();
  await until(() => p.running().length > 0, "a box is swapped");
  assert.deepEqual([await p.ask(all), h.asks], [{ ok: false, reason: "underWay" }, 1], "a second one while it swaps");
  swap.open();
  await p.quiet();
  await p.pass();
  const { run: first, waiting } = await p.view();
  assert.deepEqual([first?.updated, waiting.map((w) => w.for)], [1, ["use", "ca"]]);
  // Only boxes that wait for something the queue can't hasten: a new build, and all boxes go into the new run.
  await p.ask(all);
  await p.quiet();
  const { run } = await p.view();
  assert.deepEqual([h.asks, run?.total, run?.updated, run?.waiting], [2, 3, 1, 2]);
  assert.deepEqual([h.boxes.get("a"), h.boxes.get("b"), h.boxes.get("c")], [0, 0, 2]);
  h.leave("a");
  h.ca = true;
  await p.pass();
  assert.deepEqual([h.boxes.get("a"), h.boxes.get("b"), h.asks], [2, 2, 2]);
  // Each once, from the newest image alone.
  assert.deepEqual(h.swaps.toSorted(), ["a", "b", "c", "c"]);
  assert.deepEqual([h.broken, (await p.view()).run?.phase], [[], "done"]);
});

test("B40: when the build of a new Update All fails, the boxes that waited before it go on waiting as they did, also over a restart", async () => {
  const h = host(["a", "b", "c", "d"]);
  for (const name of h.boxes.keys()) h.use(name);
  let p = await plugin(h);
  // The image is there for all; b is set up again meanwhile, c waits no more.
  await p.ask(all);
  await p.quiet();
  const build = gate();
  h.buildGate = build.shut;
  h.buildFails = true;
  await p.ask(all);
  await p.ask({ ask: "stopWaiting", name: "c" });
  p.updates.ended({ name: "b", action: "renew" } as never, { kind: "done" } as BoxOutcome);
  build.open();
  await p.quiet();
  const goesOn = async () => {
    const { run, waiting } = await p.view();
    assert.deepEqual([run?.phase, run?.reason, waiting.map(({ name }) => name)], ["failed", BUILD_FAILED, ["a", "d"]]);
  };
  await goesOn();
  p.end();
  p = await plugin(h);
  await p.pass();
  await goesOn();
  h.leave("a");
  h.leave("d");
  await p.pass();
  assert.deepEqual([[...h.boxes.values()], h.asks, (await p.view()).waiting], [[1, 0, 0, 1], 2, []]);
});

test("B40: a box whose update failed while a new Update All builds is not tried again when that build fails too", async () => {
  const h = host(["a", "b"]);
  h.failing.set("a", refusedRun);
  const [swap, build] = [gate(), gate()];
  h.swapGate = swap.shut;
  const p = await plugin(h);
  await p.ask(one("a"));
  await until(() => p.running().length > 0, "a is swapped");
  h.buildGate = build.shut;
  h.buildFails = true;
  await p.ask(all);
  h.swapGate = Promise.resolve();
  swap.open();
  await until(async () => (await p.view()).failures.length > 0, "its update failed");
  h.failing.clear();
  build.open();
  await p.quiet();
  await p.pass();
  const { run, waiting, failures } = await p.view();
  assert.deepEqual([run?.phase, waiting, failures.map(({ name }) => name), h.swaps], ["failed", [], ["a"], []]);
});

test("B229 B40: a click on Update All while the settings are just read builds once", async () => {
  const h = host(many(2));
  const p = await plugin(h, { hold: true });
  await Promise.all([p.ask(all), p.updates.begin()]);
  await p.quiet();
  assert.equal(h.asks, 1);
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Runs `work` with the host in the time zone `zone`. */
async function inZone(zone: string, work: () => unknown): Promise<void> {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    await work();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

test("B41: its time is Sunday at 3:00 in the host's zone, also in the week of a change to or from summer time", async () => {
  for (const [zone, at, before, after] of [
    ["Europe/Berlin", "2026-01-07T12:00:00Z", "2026-01-04T02:00:00Z", "2026-01-11T02:00:00Z"],
    // Summer time begins at 2:00 on 29 March and ends at 3:00 on 25 October there.
    ["Europe/Berlin", "2026-03-27T12:00:00Z", "2026-03-22T02:00:00Z", "2026-03-29T01:00:00Z"],
    ["Europe/Berlin", "2026-03-30T12:00:00Z", "2026-03-29T01:00:00Z", "2026-04-05T01:00:00Z"],
    ["Europe/Berlin", "2026-10-25T01:30:00Z", "2026-10-18T01:00:00Z", "2026-10-25T02:00:00Z"],
    ["America/New_York", "2026-03-07T12:00:00Z", "2026-03-01T08:00:00Z", "2026-03-08T07:00:00Z"],
    ["Asia/Kolkata", "2026-01-10T21:29:59Z", "2026-01-03T21:30:00Z", "2026-01-10T21:30:00Z"],
    // The time itself has come.
    ["UTC", "2026-01-11T03:00:00Z", "2026-01-11T03:00:00Z", "2026-01-18T03:00:00Z"],
  ] as const)
    await inZone(zone, () => {
      const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
      const now = Date.parse(at);
      assert.deepEqual([iso(weeklyBefore(now)), iso(weeklyAfter(now))], [before, after], `${zone} ${at}`);
    });
});

/** A Wednesday, and the next two times of the weekly update after it, in UTC. */
const WEDNESDAY = Date.parse("2026-01-07T12:00:00Z");
const FIRST = Date.parse("2026-01-11T03:00:00Z");
const SECOND = FIRST + 7 * DAY;
const inUtc = (work: () => Promise<void>) => inZone("UTC", work);

test("B41: Weekly updates all boxes once at its time, says when it ran last and runs next, and again a week later", () =>
  inUtc(async () => {
    const h = host(many(2));
    const p = await plugin(h, { wall: WEDNESDAY });
    await p.set(true);
    assert.deepEqual(await p.week(), { last: null, next: new Date(FIRST).toISOString() });
    await p.pass(FIRST - WEDNESDAY - 1);
    assert.equal(h.builds, 0, "began before its time");
    await p.pass(MINUTE);
    assert.equal(h.builds, 1);
    await p.pass(HOUR);
    assert.deepEqual([h.builds, [...h.boxes.values()]], [1, [1, 1]]);
    const { last, next } = await p.week();
    assert.equal(last?.result, "started");
    assert.ok(Date.parse(last.at) - FIRST <= WEEKLY_LOOK_MS, last.at);
    assert.equal(next, new Date(SECOND).toISOString());
    await p.pass(SECOND - p.now() + MINUTE);
    assert.equal(h.builds, 2);
  }));

test("B41: a restart just before or just after its time leaves one run a week", () =>
  inUtc(async () => {
    const h = host(many(2));
    let p = await plugin(h, { wall: WEDNESDAY });
    await p.set(true);
    const restart = async (wall: number) => {
      p.end();
      p = await plugin(h, { wall });
      await p.quiet();
    };
    await restart(FIRST - MINUTE);
    await p.pass(5 * MINUTE);
    assert.equal(h.builds, 0, "10 minutes after a start at the earliest");
    await p.pass(5 * MINUTE);
    assert.equal(h.builds, 1);
    for (const later of [12 * MINUTE, 40 * MINUTE, 3 * DAY]) {
      await restart(FIRST + later);
      await p.pass(HOUR);
      assert.equal(h.builds, 1, `again ${later} ms after its time`);
    }
  }));

test("B41: times missed while the plugin was off are made up for by one run, 10 minutes after its start", () =>
  inUtc(async () => {
    const h = host(many(2));
    const before = await plugin(h, { wall: WEDNESDAY });
    await before.set(true);
    before.end();
    const back = FIRST + 23 * DAY;
    const p = await plugin(h, { wall: back });
    assert.equal((await p.week()).next, new Date(back + WEEKLY_AFTER_START_MS).toISOString());
    await p.pass(WEEKLY_AFTER_START_MS - 1);
    assert.equal(h.builds, 0);
    await p.pass(1);
    assert.equal(h.builds, 1);
    await p.pass(DAY);
    assert.equal(h.builds, 1);
    assert.equal((await p.week()).next, new Date(FIRST + 28 * DAY).toISOString());
  }));

test("B41: a host's clock set back or forward leaves one run a week, and one that was years ahead does not hold it up", () =>
  inUtc(async () => {
    const h = host(many(1));
    const p = await plugin(h, { wall: WEDNESDAY });
    await p.set(true);
    await p.pass(FIRST - WEDNESDAY + MINUTE);
    assert.equal(h.builds, 1);
    // An hour, then three days back: the same Sunday comes again.
    for (const back of [HOUR, 3 * DAY]) {
      p.clockOff -= back;
      await p.pass(back + 5 * MINUTE);
      assert.equal(h.builds, 1, `${back} ms back`);
    }
    // Forward past the next one.
    p.clockOff += SECOND + HOUR - p.now();
    await p.pass(MINUTE);
    assert.equal(h.builds, 2);
    p.clockOff += 3 * 365 * DAY;
    await p.pass(MINUTE);
    assert.equal(h.builds, 3);
    p.clockOff -= 3 * 365 * DAY;
    // The date years ahead is replaced at the next look; nothing runs for it.
    await p.pass(MINUTE);
    assert.equal((await p.week()).next, new Date(SECOND + 7 * DAY).toISOString());
    await p.pass(7 * DAY);
    assert.equal(h.builds, 4);
  }));

test("B41: a date noted by a clock years ahead gives way to the last Sunday; nothing runs at once, then the next Sunday as ever", () =>
  inUtc(async () => {
    const h = host(many(1));
    let p = await plugin(h, { wall: WEDNESDAY + 3 * 365 * DAY });
    await p.set(true);
    p.end();
    // Set right on that Sunday at 1:00: it runs at 3:00.
    p = await plugin(h, { wall: FIRST - 2 * HOUR });
    await p.pass(HOUR);
    assert.deepEqual([h.builds, (await p.week()).next], [0, new Date(FIRST).toISOString()]);
    await p.pass(HOUR + MINUTE);
    assert.equal(h.builds, 1);
  }));

test("B41: in a time zone further west a Sunday already done doesn't come again, also after Off and Weekly", () =>
  inUtc(async () => {
    const h = host(many(1));
    let p = await plugin(h, { wall: FIRST - HOUR });
    await p.set(true);
    await p.pass(HOUR + MINUTE);
    assert.equal(h.builds, 1);
    await inZone("America/New_York", async () => {
      // Still Saturday there.
      p.end();
      p = await plugin(h, { wall: FIRST + HOUR });
      await p.set(false);
      await p.set(true);
      await p.pass(3 * DAY);
      assert.equal(h.builds, 1);
      assert.equal((await p.week()).next, "2026-01-18T08:00:00.000Z");
    });
  }));

test("B41: turned off and on while the clock is a day behind, a Sunday already done doesn't come again", () =>
  inUtc(async () => {
    const h = host(many(1));
    const p = await plugin(h, { wall: FIRST - HOUR });
    await p.set(true);
    await p.pass(HOUR + MINUTE);
    p.clockOff = -DAY;
    await p.set(false);
    await p.set(true);
    p.clockOff = 0;
    await p.pass(DAY);
    assert.equal(h.builds, 1);
  }));

test("B41: Off, a setting that can't be read, and no agreement to builds start nothing", () =>
  inUtc(async () => {
    const h = host(many(1));
    const p = await plugin(h, { wall: WEDNESDAY });
    await p.set(false);
    await p.pass(14 * DAY);
    assert.deepEqual([h.asks, h.swaps], [0, []]);
    await p.set(null);
    await p.pass(14 * DAY);
    assert.equal(h.asks, 0);

    // Turned on, it begins with the next time, not with those before.
    await p.set(true);
    await p.pass(DAY);
    assert.equal(h.asks, 0);
    // Not readable at its time: nothing, and it follows once it can be read.
    h.weekly = null;
    await p.pass(7 * DAY);
    assert.equal(h.asks, 0);
    h.weekly = true;
    await p.pass(HOUR);
    assert.equal(h.asks, 1);

    // Not agreed: that week is passed over and says so, also once the user agrees.
    h.agreed = false;
    await p.pass(7 * DAY);
    h.agreed = true;
    await p.pass(DAY);
    assert.deepEqual([h.asks, (await p.week()).last?.result], [1, "notAllowed"]);

    // Off and on again: what came in between is not made up for.
    await p.set(false);
    await p.pass(14 * DAY);
    await p.set(true);
    await p.pass(HOUR);
    assert.equal(h.asks, 1);
  }));

test("B41: a run that fails says so and waits for the next week; one that builds or swaps is not begun again", () =>
  inUtc(async () => {
    const h = host(many(2));
    const p = await plugin(h, { wall: WEDNESDAY });
    await p.set(true);
    const week = async () => {
      await p.pass(weeklyAfter(p.now()) - p.now() + MINUTE);
      const seen = [h.asks, (await p.week()).last?.result];
      await p.pass(3 * DAY);
      assert.equal(h.asks, seen[0], "tried again within the week");
      return seen;
    };
    h.buildFails = true;
    assert.deepEqual(await week(), [1, "buildFailed"]);
    h.buildFails = false;
    h.noList = true;
    assert.deepEqual(await week(), [1, "noList"]);
    h.noList = false;
    h.noFolder = new Set(many(2));
    assert.deepEqual(await week(), [1, "noBoxes"]);
    h.noFolder.clear();
    assert.deepEqual(await week(), [2, "started"]);
    // A swap that hangs over the next Sunday.
    const swap = gate();
    h.swapGate = swap.shut;
    await p.ask(one("box-0"));
    await p.ask(all);
    await until(() => p.running().length > 0, "a box is swapped");
    const asks = h.asks;
    const looks = Math.ceil((weeklyAfter(p.now()) - p.now() + MINUTE) / DAY);
    for (let day = 0; day < looks; day++) p.skip(DAY);
    await until(async () => (await p.week()).last?.result === "underWay", "the week is passed over");
    assert.equal(h.asks, asks);
    swap.open();
    await p.quiet();
  }));

test("B41: a box in use over two Sundays holds up no other: each week builds anew and updates the others, and it follows once with the newest image", () =>
  inUtc(async () => {
    const h = host(many(3));
    h.use("box-0");
    const p = await plugin(h, { wall: WEDNESDAY });
    await p.set(true);
    for (const n of [1, 2]) {
      await p.pass(weeklyAfter(p.now()) - p.now() + MINUTE);
      assert.deepEqual([h.asks, (await p.week()).last?.result], [n, "started"]);
      assert.deepEqual([...h.boxes.values()], [0, n, n]);
      const { run } = await p.view();
      assert.deepEqual([run?.phase, run?.updated, run?.inUse], ["swap", 2, ["box-0"]]);
    }
    assert.ok(!h.swaps.includes("box-0"));
    h.leave("box-0");
    await p.pass();
    await p.pass(DAY);
    assert.deepEqual([h.boxes.get("box-0"), h.asks, h.broken], [2, 2, []]);
    assert.equal(h.swaps.filter((name) => name === "box-0").length, 1);
  }));

test("B41: a week whose build fails takes no box its wait, by a click or in an Update All before it", () =>
  inUtc(async () => {
    for (const ask of [one("box-0"), all]) {
      const h = host(many(2));
      h.use("box-0");
      const p = await plugin(h, { wall: WEDNESDAY });
      await p.set(true);
      await p.ask(ask);
      await p.quiet();
      h.buildFails = true;
      await p.pass(weeklyAfter(p.now()) - p.now() + MINUTE);
      assert.deepEqual([(await p.week()).last?.result, h.swaps.includes("box-0")], ["buildFailed", false], ask.ask);
      h.buildFails = false;
      h.leave("box-0");
      await p.pass();
      assert.deepEqual([h.swaps.at(-1), (await p.view()).waiting], ["box-0", []], ask.ask);
    }
  }));

test("B41: a run that can't be noted doesn't begin, and follows once it can; a file from before it holds the queue as ever", () =>
  inUtc(async () => {
    const h = host(many(1));
    writeFileSync(join(h.dir, UPDATES_FILE), JSON.stringify({ run: null, clicks: [], failures: [] }));
    const p = await plugin(h, { wall: WEDNESDAY });
    await p.set(true);
    assert.equal(p.logs.length, 0, p.logs.join());
    p.diskFull = true;
    await p.pass(FIRST - WEDNESDAY + HOUR);
    assert.equal(h.asks, 0);
    p.diskFull = false;
    await p.pass(MINUTE);
    assert.equal(h.asks, 1);
  }));

test("B41: starts, ends, clock changes, time zones and saves of the setting in any order: at most one run for each Sunday", async () => {
  const step = fc.oneof(
    {
      weight: 6,
      arbitrary: fc.record({ kind: fc.constant("pass" as const), ms: fc.integer({ min: 1, max: 9 * DAY }) }),
    },
    fc.record({ kind: fc.constant("restart" as const), ms: fc.integer({ min: 0, max: 20 * DAY }) }),
    fc.record({ kind: fc.constant("set" as const), on: fc.constantFrom(true, false, null) }),
    // How far the clock is off, within the limit B41 draws (a date more than 8 days ahead is replaced), from now on, until a restart.
    fc.record({ kind: fc.constant("clock" as const), ms: fc.integer({ min: -2 * DAY, max: 2 * DAY }) }),
    fc.record({ kind: fc.constant("zone" as const), zone: fc.constantFrom("UTC", "America/New_York", "Asia/Tokyo") }),
  );
  await inZone("Europe/Berlin", () =>
    fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 14 }), async (steps) => {
        process.env.TZ = "Europe/Berlin";
        const h = host(many(1));
        let p = await plugin(h, { wall: Date.parse("2026-03-18T12:00:00Z") });
        await p.set(true);
        const sundays = new Set<string>();
        for (const s of steps) {
          const before = h.asks;
          if (s.kind === "pass") await p.pass(s.ms);
          else if (s.kind === "set") await p.set(s.on);
          else if (s.kind === "clock") p.clockOff = s.ms;
          else if (s.kind === "zone") process.env.TZ = s.zone;
          else {
            const wall = p.now() - p.clockOff + s.ms;
            p.end();
            p = await plugin(h, { wall });
            await p.quiet();
          }
          if (h.asks === before) continue;
          assert.equal(h.asks, before + 1);
          assert.equal(h.weekly, true, "began while not on");
          const sunday = hostDate(weeklyBefore(p.now()));
          assert.ok(!sundays.has(sunday), `a second run for ${sunday}`);
          sundays.add(sunday);
        }
        p.end();
      }),
      params,
    ),
  );
});
