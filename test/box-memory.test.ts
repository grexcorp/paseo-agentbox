import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { memoryLine, ranOutLately, ranOutLine } from "../client/box-memory-view";
import { CGROUP_CALLS, readBoxUse, type BoxUse } from "../server/box-cgroup";
import type { BoxCommand, RunResult } from "../server/box-command";
import { BoxMemoryLimits, MEMORY_LOOK_MS, UNREAD_LOOKS } from "../server/box-memory";
import { RAN_OUT_FILE, RAN_OUT_NEWS_MS, RanOutBoxes, UNKNOWN_FOR_MS } from "../server/box-ran-out";
import { DataFolder } from "../server/data-dir";
import type { BoxSource } from "../server/box-source";
import { Lifetime } from "../server/lifetime";
import { logLine } from "../server/log-text";
import {
  boxCgroupsFromPodman,
  containerName,
  podmanCgroupsArgv,
  podmanMemoryArgv,
  type PodmanArgv,
} from "../server/podman-boxes";
import {
  BOX_MEMORY,
  boxMemoryViewSchema,
  DEFAULT_BOX_MEMORY,
  GB,
  MEMORY_FITS,
  memoryOf,
  memoryState,
  type BoxMemory,
  type MemoryChoice,
} from "../shared/box-memory";
import { boxSettingsSchema, DEFAULT_BOX_SETTINGS } from "../shared/box-settings";
import type { Box } from "../shared/boxes";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import { cgroupOf, putCgroup, setLimit } from "./box-cgroups";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";
import { tempDir } from "./temp-dir";

/*
 * How much memory a box may use (invariant B44): the choice (`shared/box-memory.ts`), Podman's arguments and answer for it
 * (`server/podman-boxes.ts`), the kernel's numbers (`server/box-cgroup.ts`), and the looks that bring it to the running
 * boxes (`server/box-memory.ts`), against a Podman and a folder of control groups the test holds. Through the plugin with
 * the stand-in for Podman: test/boxes-interface.test.ts; with a real Podman: test/box-mode/memory.test.ts.
 */

const params = propertyOptions({ seed: 20261226, numRuns: 300 });
const HOST = 40 * GB;

interface Running {
  /** Bytes of its programs' own memory. */
  uses: number;
  /** Bytes they share. */
  shared?: number;
  /** Bytes of both that Linux swapped out, and how many of them stand in memory too, read back. */
  swapped?: number | null | "unread";
  readBack?: number;
  limit: number;
  /** How many of its programs the kernel ended, null when it does not say. */
  ended?: number | null;
  state?: string;
  /** Podman does not say where it stands. */
  unread?: boolean;
}

/**
 * The looks at `boxes`, whose limits Podman's `update` changes and whose numbers the kernel shows; `calls` are Podman's
 * arguments, `podman` replaces an answer.
 */
function looks(
  boxes: Record<string, Running>,
  first: MemoryChoice | null,
  podman: (argv: PodmanArgv) => RunResult | null = () => null,
) {
  const time = manualClock();
  const logs: string[] = [];
  const calls: string[][] = [];
  const cgroups = tempDir("av-cgroups-");
  const now = { choice: first, listed: true, podman: true, skipped: 0 };
  const done = (stdout = ""): RunResult => ({ ok: true, code: 0, stdout, stderr: "" });
  const isRunning = ({ state = "running" }: Running) => state === "running";
  const command = {
    stopping: false,
    podman: async (argv: PodmanArgv) => {
      calls.push([...argv]);
      const other = podman(argv);
      if (other !== null) return other;
      if (argv[0] === "container") {
        const asked = Object.entries(boxes).filter(([name]) => argv.includes(containerName(name)));
        for (const [name, box] of asked)
          putCgroup(cgroups, containerName(name), isRunning(box) ? { ...box, own: box.uses } : null);
        return done(
          asked
            .map(
              ([name, box]) =>
                `${containerName(name)} ${isRunning(box) && !box.unread ? cgroupOf(containerName(name)) : ""}\n`,
            )
            .join(""),
        );
      }
      assert.equal(argv[0], "update");
      const [name, box] = Object.entries(boxes).find(([at]) => containerName(at) === argv.at(-1))!;
      box.limit = parseInt(argv[argv.indexOf("--memory") + 1]!, 10) * GB;
      setLimit(cgroups, containerName(name), box.limit);
      return done();
    },
  } as unknown as BoxCommand;
  const source: Pick<BoxSource, "read"> = {
    read: async () => ({
      available: now.listed,
      boxes: Object.entries(boxes).map(([name, { state = "running" }]): Box => ({
        name,
        state,
        imageCurrent: true,
        preview: null,
      })),
      caMissing: [],
      skipped: now.skipped,
      checkedAt: "",
      previewBase: DEFAULT_PREVIEW_BASE,
    }),
  };
  const lifetime = new Lifetime({ clock: time.clock });
  const limits = new BoxMemoryLimits({
    command,
    source,
    choice: async () => now.choice,
    podman: async () => now.podman,
    lifetime,
    log: (line) => logs.push(line),
    hostMemory: () => HOST,
    cgroups,
  });
  const running = () => Object.keys(boxes).filter((name) => isRunning(boxes[name]!));
  const answer = () => limits.answer(running());
  return {
    limits,
    answer,
    /** The opened row's line of the box `name`, by the choice as it is now. */
    line: async (name: string) => memoryLine({ ...DEFAULT_BOX_SETTINGS, ...now.choice }, await answer(), name),
    logs,
    calls,
    now,
    cgroups,
    updates: () => calls.filter(([what]) => what === "update"),
    /** A choice saved, through its look. */
    async save(choice: MemoryChoice | null) {
      now.choice = choice;
      limits.changed();
      await limits.settled();
    },
    /** The box `name` is started again, and nobody looked meanwhile. */
    restart: (name: string) => putCgroup(cgroups, containerName(name), null),
    /** `ms` pass, and what then began is through. */
    async pass(ms: number) {
      time.advance(ms);
      await limits.settled();
    },
  };
}

const all = (memory: BoxMemory, ownMemory: Record<string, BoxMemory> = {}): MemoryChoice => ({ memory, ownMemory });

test("B246: a limit is one of the fixed ones, for all boxes or for one; a document from before it reads as 6 GB for all", () => {
  assert.deepEqual(boxSettingsSchema.parse({ previews: 2 }), {
    previews: 2,
    updates: "off",
    snapshots: "off",
    snapshotGb: 2,
    memory: DEFAULT_BOX_MEMORY,
    ownMemory: {},
    idleHours: 24,
    keepRunning: {},
    fileLimitMb: 100,
    languages: [],
    gitName: "",
    gitEmail: "",
  });
  for (const memory of [0, 1, 3, 128, "6", 6.5, null, "6g", -1])
    assert.equal(boxSettingsSchema.safeParse({ memory }).success, false, JSON.stringify(memory));
  for (const ownMemory of [{ web: 5 }, { "-x": 4 }, { "a b": 4 }, { Web: 4 }, { "": 4 }, [4]])
    assert.equal(boxSettingsSchema.safeParse({ ownMemory }).success, false, JSON.stringify(ownMemory));
  const saved = boxSettingsSchema.parse({ memory: 8, ownMemory: { web: 2, constructor: 4 } });
  assert.deepEqual(
    ["web", "shop", "constructor", "to-string"].map((name) => memoryOf(saved, name)),
    [2, 8, 4, 8],
  );
  // A box named as something every object has is no box with a limit of its own.
  assert.equal(memoryOf(all(8), "constructor"), 8);
  const many = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`box-${i}`, 4]));
  assert.equal(boxSettingsSchema.safeParse({ ownMemory: many }).success, false);
});

test("B246: Podman's update names the memory, the swap with it, the processes' limit as at the box's start, and the box; no other number gets through", () => {
  assert.deepEqual(podmanMemoryArgv("web", 4), [
    "update",
    "--memory",
    "4g",
    "--memory-swap",
    "8g",
    "--pids-limit",
    "4096",
    "paseo-agentbox-web",
  ]);
  for (const memory of [5, 0, Number.NaN, "4", undefined])
    assert.throws(() => podmanMemoryArgv("web", memory as BoxMemory), /not a memory limit/);
});

test("B246: Podman is asked where the running boxes' control groups stand, and only the group it made for a box counts", () => {
  assert.deepEqual(podmanCgroupsArgv(["web", "shop"]), [
    "container",
    "inspect",
    "--format={{.Name}} {{.State.CgroupPath}}",
    "paseo-agentbox-web",
    "paseo-agentbox-shop",
  ]);
  const id = "ab".repeat(32);
  const group = `/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-${id}.scope`;
  const lines = [
    `paseo-agentbox-web ${group}`,
    `paseo-agentbox-shop /libpod_parent/libpod-${id}`,
    `paseo-agentbox-notes /machine.slice/libpod-payload-${id}`,
    // One that does not run has none; where Podman can make none, the path is of the group Podman runs in.
    "paseo-agentbox-docs ",
    "paseo-agentbox-blog /user.slice/user-1000.slice/session-3.scope",
    `paseo-agentbox-up /../../libpod-${id}.scope`,
    `paseo-agentbox-more ${group} x`,
    `paseo-agentbox-web.old ${group}`,
    `someone-else ${group}`,
    "",
  ];
  assert.deepEqual(
    [...boxCgroupsFromPodman(lines.join("\n"))],
    [
      ["web", group],
      ["shop", `/libpod_parent/libpod-${id}`],
      ["notes", `/machine.slice/libpod-payload-${id}`],
    ],
  );
  fc.assert(
    fc.property(fc.string(), (text) => void boxCgroupsFromPodman(text)),
    params,
  );
});

test("B246: what a box uses is its programs' own memory and what they share, never the files the kernel can drop; one that can't be read has no numbers", async () => {
  const root = tempDir("av-cgroups-");
  const read = async () => {
    const { group, ...numbers } = (await readBoxUse(cgroupOf("web"), root))!;
    return { group, numbers };
  };
  putCgroup(root, "web", { own: 1000, shared: 500, limit: 4 * GB });
  const { group, numbers } = await read();
  assert.deepEqual(numbers, { uses: 1500, swapped: 0, limit: 4 * GB, ran: 0, ended: 0 });
  putCgroup(root, "web", { own: 1000, limit: "max" });
  assert.deepEqual(await read(), { group, numbers: { uses: 1000, swapped: 0, limit: null, ran: 0, ended: 0 } });
  // What is swapped out is told apart from what is in memory, and nothing where the kernel does not count it.
  for (const [swapped, told] of [
    [700, 700],
    [null, 0],
  ] as const) {
    putCgroup(root, "web", { own: 1000, swapped, limit: "max" });
    assert.deepEqual((await read()).numbers, { uses: 1000, swapped: told, limit: null, ran: 0, ended: 0 });
  }
  // Started again, it has another group in the same place.
  putCgroup(root, "web", null);
  putCgroup(root, "web", { own: 1000, limit: "max" });
  assert.notEqual((await read()).group, group);
  putCgroup(root, "web", { own: -1, limit: 4 * GB });
  assert.equal(await readBoxUse(cgroupOf("web"), root), null);
  assert.equal(await readBoxUse(cgroupOf("gone"), root), null);
});

test("B44: programs the kernel ended in a box as memory ran out are counted since its start, and news for a day; where the kernel does not say, neither does the answer", async () => {
  const web: Running = { uses: GB, limit: 6 * GB };
  const w = looks({ web, shop: { uses: GB, limit: 6 * GB, ended: null } }, all(6));
  await w.save(all(6));
  const says = async (name: string) => {
    const answer = boxMemoryViewSchema.parse(await w.answer());
    return [ranOutLine(answer, name)?.match(/ended (.+) as/)?.[1] ?? null, ranOutLately(answer, name)];
  };
  assert.deepEqual(await says("web"), [null, false]);
  web.ended = 1;
  assert.deepEqual(await says("web"), ["1 program", true]);
  await w.pass(RAN_OUT_NEWS_MS - 1);
  assert.deepEqual(await says("web"), ["1 program", true]);
  await w.pass(1);
  assert.deepEqual(await says("web"), ["1 program", false]);
  // For a moment the kernel does not say: that is no "0", after which the one of before would be news again.
  web.ended = null;
  assert.deepEqual(await says("web"), [null, false]);
  web.ended = 1;
  assert.deepEqual(await says("web"), ["1 program", false]);
  // Once more: news again.
  web.ended = 3;
  assert.deepEqual(await says("web"), ["3 programs", true]);
  // A higher limit is what helps, so it is said no more until it happens again.
  await w.save(all(8));
  assert.deepEqual(await says("web"), ["3 programs", false]);
  await w.save(all(6));
  assert.deepEqual(await says("web"), ["3 programs", false]);
  web.ended = 4;
  assert.deepEqual(await says("web"), ["4 programs", true]);
  assert.deepEqual(await says("shop"), [null, false]);
});

test("B44: a box started again counts from nothing, also when as many programs were ended in it since", async () => {
  const web: Running = { uses: GB, limit: 6 * GB, ended: 2 };
  const w = looks({ web }, all(6));
  const lately = async () => ranOutLately(await w.answer(), "web");
  assert.equal(await lately(), true);
  await w.pass(RAN_OUT_NEWS_MS);
  assert.equal(await lately(), false);
  // Nobody looked before the two of now.
  w.restart("web");
  assert.equal(await lately(), true);
  w.restart("web");
  web.ended = 0;
  assert.equal(ranOutLine(await w.answer(), "web"), null);
});

test("B44: of two windows' answers the one read first and done last changes nothing", async () => {
  const time = manualClock();
  const boxes = new RanOutBoxes({ clock: time.clock });
  const of = (use: Partial<BoxUse>) => boxes.of("web", { ...ONE_ENDED, ...use });
  const [first, second] = [0, RAN_OUT_NEWS_MS].map((ms) => new Date(time.clock.wall().getTime() + ms).toISOString());
  assert.deepEqual(await of({}), { programs: 1, lately: true, at: first });
  time.advance(RAN_OUT_NEWS_MS);
  assert.deepEqual(await of({ ran: 4_999 }), { programs: 1, lately: false, at: first });
  // Between the two readings a program was ended, and the box got another limit.
  assert.deepEqual(await of({ ended: 2, limit: 8 * GB }), { programs: 2, lately: true, at: second });
  assert.deepEqual(await of({}), { programs: 2, lately: true, at: second });
});

const ONE_ENDED: BoxUse = { group: "7", uses: GB, swapped: 0, limit: 6 * GB, ran: 5_000, ended: 1 };

/** The daemon's notes in one data folder, over the starts of the plugin (`start`) and of the host (`boot`). */
function notes() {
  const time = manualClock();
  const dir = tempDir("av-ran-out-");
  const file = join(dir, RAN_OUT_FILE);
  const logs: string[] = [];
  const host = { boot: "boot-1" as string | null, refused: false };
  const data = new DataFolder(dir, {
    land: (write) => (host.refused ? Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" })) : write()),
  });
  return {
    file,
    logs,
    host,
    pass: time.advance,
    now: () => time.clock.wall().toISOString(),
    /** The plugin's next start: what it says of the box `web`. */
    start() {
      const boxes = new RanOutBoxes({
        clock: time.clock,
        kept: { data, boot: async () => host.boot, log: (line) => logs.push(line) },
      });
      return async (use: Partial<BoxUse> = {}, name = "web") => {
        const said = await boxes.of(name, { ...ONE_ENDED, ...use });
        await boxes.settled();
        return said;
      };
    },
  };
}

test("B316 B44: when memory ran out in a box outlives a restart of the plugin, so its day doesn't begin anew; a box started again counts from nothing", async () => {
  const w = notes();
  const before = w.start();
  assert.equal(await before({ ended: 0 }), null);
  w.pass(UNKNOWN_FOR_MS);
  const at = w.now();
  assert.deepEqual(await before(), { programs: 1, lately: true, at });
  assert.equal(statSync(w.file).mode & 0o777, 0o600);
  w.pass(RAN_OUT_NEWS_MS - 1);
  assert.deepEqual(await w.start()(), { programs: 1, lately: true, at });
  w.pass(1);
  const next = w.start();
  assert.deepEqual(await next(), { programs: 1, lately: false, at });
  // One more is news from now on; so are as many as before in a box started again, and in another box.
  const again = w.now();
  assert.deepEqual(await next({ ended: 2 }), { programs: 2, lately: true, at: again });
  w.pass(1_000);
  assert.deepEqual(await w.start()({ ended: 2 }), { programs: 2, lately: true, at: again });
  assert.deepEqual(await w.start()({ group: "8", ended: 2 }), { programs: 2, lately: true, at: w.now() });
  assert.deepEqual(await w.start()({}, "shop"), { programs: 1, lately: true, at: w.now() });
  // Another limit ends the news, also after a restart and with the old limit back.
  assert.equal((await w.start()({ group: "8", ended: 2, limit: 8 * GB }))?.lately, false);
  assert.equal((await w.start()({ group: "8", ended: 2 }))?.lately, false);
  // Started again, and nothing ended since.
  assert.equal(await w.start()({ group: "9", ended: 0 }), null);
  assert.deepEqual(w.logs, []);
});

test("B316 B44: without the note of before, or with one that can't be used, what is found first claims no time and is no news; what comes after it is", async () => {
  const saved = (box: object, boot = "boot-1") => JSON.stringify({ boot, boxes: [box] });
  const box = { name: "web", group: "7", programs: 1, limit: 6 * GB, at: "2026-01-02T00:00:00.000Z", over: false };
  for (const [text, logged] of [
    [null, 0],
    ["{", 1],
    ["[]", 1],
    [saved({ ...box, programs: -1 }), 1],
    [saved({ ...box, name: "../up" }), 1],
    [saved({ ...box, at: "yesterday" }), 1],
    // Its time is still to come: the host's clock was set back.
    [saved(box), 0],
  ] as const) {
    const w = notes();
    if (text !== null) writeFileSync(w.file, text);
    const of = w.start();
    assert.deepEqual(await of(), { programs: 1, lately: false, at: null }, text ?? "none");
    assert.equal(w.logs.length, logged, w.logs.join("\n"));
    assert.ok(!w.logs.join().includes("yesterday"));
    // Not known stays not known, also after a restart.
    w.pass(UNKNOWN_FOR_MS);
    assert.deepEqual(await of(), { programs: 1, lately: false, at: null });
    assert.deepEqual(await w.start()(), { programs: 1, lately: false, at: null });
    assert.deepEqual(await w.start()({ ended: 2 }), { programs: 2, lately: true, at: w.now() });
  }
  // The kernel's numbers of the groups begin anew with the host, so nothing of before counts.
  const w = notes();
  const first = w.start();
  await first({ ended: 0 });
  await first();
  w.host.boot = "boot-2";
  w.pass(1_000);
  assert.deepEqual(await w.start()(), { programs: 1, lately: true, at: w.now() });
  // Not known which start of the host the note is of.
  w.host.boot = null;
  assert.deepEqual(await w.start()(), { programs: 1, lately: false, at: null });
  assert.deepEqual(await w.start()(), { programs: 1, lately: false, at: null });
});

test("B316 B44: a note that can't be written is one log line, and the plugin goes on with what it knows", async () => {
  const w = notes();
  w.host.refused = true;
  const of = w.start();
  await of({ ended: 0 });
  assert.deepEqual(await of(), { programs: 1, lately: true, at: w.now() });
  assert.deepEqual(await of({ ended: 2 }), { programs: 2, lately: true, at: w.now() });
  assert.equal(w.logs.length, 1);
  assert.match(w.logs[0]!, /ran out.*ENOSPC/);
  w.host.refused = false;
  await of({ ended: 3 });
  assert.equal((await w.start()({ ended: 3 }))?.lately, true);
});

test("B246: a limit saved reaches each running box that has another, at once and without a restart; a stopped one gets it in the look after its start", async () => {
  const boxes: Record<string, Running> = {
    web: { uses: GB, limit: 6 * GB },
    shop: { uses: GB, limit: 6 * GB },
    notes: { uses: 0, limit: 6 * GB, state: "exited" },
  };
  const w = looks(boxes, all(6));
  await w.save(all(6));
  assert.deepEqual(w.updates(), []);
  await w.save(all(12, { shop: 4 }));
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 12)], [...podmanMemoryArgv("shop", 4)]]);
  assert.deepEqual(await w.answer(), {
    host: HOST,
    running: [
      { name: "web", now: { has: 12 * GB, uses: GB }, refused: null, ranOut: null },
      { name: "shop", now: { has: 4 * GB, uses: GB }, refused: null, ranOut: null },
    ],
    moving: false,
  });
  // Once more, there is nothing left to change.
  await w.save(all(12, { shop: 4 }));
  assert.equal(w.updates().length, 2);

  // Podman before 5.1 starts a box with its limit of before.
  boxes.notes = { uses: 0, limit: 6 * GB };
  w.limits.soon();
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual(w.updates().slice(2), [[...podmanMemoryArgv("notes", 12)]]);
  // Nothing is left to do: no look comes by itself any more.
  await w.pass(MEMORY_LOOK_MS);
  assert.equal((await w.answer()).moving, false);
  const before = w.calls.length;
  await w.pass(100 * MEMORY_LOOK_MS);
  assert.equal(w.calls.length, before);
});

test("B246: a start asked for while a look is planned gets one of its own after it", async () => {
  const boxes: Record<string, Running> = { web: { uses: 0, limit: 6 * GB, state: "exited" } };
  const w = looks(boxes, all(8));
  await w.pass(MEMORY_LOOK_MS - 1);
  w.limits.soon();
  await w.pass(1);
  assert.deepEqual(w.updates(), []);
  boxes.web!.state = "running";
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 8)]]);
});

test("B246: a box that uses too much for a lower limit keeps the one it has, the answer says so, and it gets the new one once it uses less", async () => {
  const web: Running = { uses: 2 * GB, shared: 3 * GB, limit: 6 * GB };
  const w = looks({ web }, all(6));
  await w.save(all(4));
  assert.deepEqual(w.updates(), []);
  const answer = await w.answer();
  // What its programs share counts: the kernel can't take that back either.
  assert.deepEqual(answer.running, [{ name: "web", now: { has: 6 * GB, uses: 5 * GB }, refused: null, ranOut: null }]);
  assert.ok(boxMemoryViewSchema.safeParse(answer).success);
  // It waits for the box, not for a look, so the app need not ask again soon.
  assert.equal(answer.moving, false);
  assert.match(await w.line("web"), /^Up to 6 GB for now: with 5 GB in use, .* once it uses less than 3\.2 GB/);
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual(w.updates(), []);
  web.shared = 0;
  web.uses = Math.floor(4 * GB * MEMORY_FITS);
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 4)]]);
  assert.equal(await w.line("web"), "Up to 4 GB");
  // A higher limit is given to a full box too.
  web.uses = 4 * GB;
  await w.save(all(6));
  assert.equal(web.limit, 6 * GB);
});

test("B44: what Linux swapped out of a box counts for whether a lower limit fits, as its programs hold it still", async () => {
  const web: Running = { uses: GB, swapped: 4 * GB, limit: 6 * GB };
  const w = looks({ web }, all(6));
  await w.save(all(2));
  assert.deepEqual(w.updates(), []);
  assert.match(
    await w.line("web"),
    /^Up to 6 GB for now: with 5 GB in use, 4 GB of it swapped out, .* once it uses less than 1\.6 GB/,
  );
  // It can't be read: the box keeps its limit, as when any other number is missing.
  web.swapped = "unread";
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual(w.updates(), []);
  // A kernel that does not count it, as without swap: only what is in memory is known.
  web.swapped = null;
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 2)]]);
});

test("B44: asked for one box alone, its numbers are those the looks go by, the swapped memory with them, and nothing is changed or planned", async () => {
  const boxes = {
    web: { uses: GB, shared: GB, swapped: GB, limit: 4 * GB },
    paused: { uses: GB, limit: 4 * GB, state: "paused" },
  };
  const { limits, updates, logs, pass } = looks(boxes, all(6));
  assert.deepEqual(await limits.now("web"), { is: "running", has: 4 * GB, uses: 3 * GB });
  assert.equal((await limits.now("paused")).is, "unknown", "it holds memory, and Podman does not say where it stands");
  assert.deepEqual([updates(), logs], [[], []], "the limit chosen since is left to the next look");
  await pass(MEMORY_LOOK_MS);
  assert.equal(updates().length, 1);
});

test("B44: a box asked for alone is at rest only by a list read whole that says so; what can't be read is unknown", async () => {
  const boxes = {
    shop: { uses: GB, limit: 4 * GB, unread: true },
    ...Object.fromEntries(
      ["created", "configured", "initialized", "exited", "stopped"].map((state) => [
        state,
        { uses: 0, limit: GB, state },
      ]),
    ),
  };
  const { limits, now } = looks(boxes, all(6));
  for (const name of [...Object.keys(boxes).slice(1), "none"])
    assert.deepEqual(await limits.now(name), { is: "atRest" }, name);
  assert.equal((await limits.now("shop")).is, "unknown", "it runs, without numbers");
  now.skipped = 1;
  assert.equal((await limits.now("none")).is, "unknown", "it may be the one the list left out");
  assert.equal((await limits.now("exited")).is, "atRest");
  now.listed = false;
  assert.equal((await limits.now("exited")).is, "unknown", "no list");
});

test("B44: what Linux swapped out of a box and read back since counts once, though the kernel counts it in memory and in the swap", async () => {
  const web: Running = { uses: 2 * GB, swapped: 1.5 * GB, readBack: 1.5 * GB, limit: 6 * GB };
  const w = looks({ web }, all(6));
  await w.save(all(4));
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 4)]]);
});

test("B246: whatever is chosen and used, no box gets a limit it does not fit in, and after a look the answer says of each running box whether it has its limit, and why not", async () => {
  const memoryArb = fc.constantFrom(...BOX_MEMORY);
  await fc.assert(
    fc.asyncProperty(
      fc.dictionary(
        fc.constantFrom("web", "shop", "notes", "docs", "none"),
        fc.record({
          uses: fc.nat({ max: 32 * GB }),
          shared: fc.nat({ max: 32 * GB }),
          swapped: fc.nat({ max: 32 * GB }),
          limit: fc.oneof(
            memoryArb.map((gb) => gb * GB),
            fc.constant(HOST),
          ),
          state: fc.constantFrom("running", "running", "exited", "paused"),
        }),
      ),
      memoryArb,
      fc.dictionary(fc.constantFrom("web", "shop", "notes"), memoryArb),
      async (boxes, memory, ownMemory) => {
        const before = structuredClone(boxes);
        const w = looks(boxes, null);
        await w.save(all(memory, ownMemory));
        const { running } = await w.answer();
        assert.equal(running.length, Object.values(boxes).filter(({ state }) => state === "running").length);
        for (const [name, { uses, shared, swapped, limit, state }] of Object.entries(boxes)) {
          const was = before[name]!;
          const wanted = memoryOf(all(memory, ownMemory), name);
          if (state !== "running") {
            assert.equal(limit, was.limit);
            continue;
          }
          const holds = uses + shared + swapped;
          if (limit < was.limit) assert.ok(holds <= limit * MEMORY_FITS, `${name} holds ${holds} of ${limit}`);
          const has = Math.min(limit, HOST) === Math.min(wanted * GB, HOST);
          const box = running.find((at) => at.name === name)!;
          assert.equal(memoryState(box, wanted, HOST), has ? "set" : "inUse");
        }
      },
    ),
    params,
  );
});

test("B246: a row never says that a running box has a limit it was not seen with", async () => {
  // Before the first look after the plugin's start.
  const web: Running = { uses: 5 * GB, limit: 6 * GB };
  let answers: RunResult | null = null;
  let of = "";
  const w = looks({ web }, all(8), (argv) => (argv[0] === of ? answers : null));
  assert.equal(await w.line("web"), "Up to 6 GB for now. The running box gets 8 GB within a minute.");
  assert.equal((await w.answer()).moving, true);
  // Podman gives no answer to the change, over and over.
  answers = { ok: false, kind: "timeout", reason: logLine`timed out` };
  of = "update";
  for (let i = 0; i < 3; i++) await w.pass(MEMORY_LOOK_MS);
  assert.equal(await w.line("web"), "Up to 6 GB for now. The running box gets 8 GB within a minute.");
  assert.equal(w.logs.length, 1, w.logs.join("\n"));
  // What the box has can't be read.
  of = "container";
  assert.equal(await w.line("web"), "Up to 8 GB is chosen. What the running box has can't be read right now.");
  assert.equal((await w.answer()).moving, false);
  of = "";
  await w.pass(MEMORY_LOOK_MS);
  assert.equal(await w.line("web"), "Up to 8 GB");
  // Changed outside the plugin: the answer sees it and a look comes, though nothing was saved or started.
  await w.pass(MEMORY_LOOK_MS);
  web.limit = 2 * GB;
  assert.equal(await w.line("web"), "Up to 2 GB for now. The running box gets 8 GB within a minute.");
  await w.pass(MEMORY_LOOK_MS);
  assert.equal(await w.line("web"), "Up to 8 GB");
});

test("B246: a limit above the host's memory is as good as the host's, and is not set over and over", async () => {
  const w = looks({ web: { uses: GB, limit: 48 * GB } }, all(48));
  await w.save(all(48));
  await w.save(all(64));
  assert.deepEqual(w.updates(), []);
  await w.save(all(32));
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 32)]]);
});

test("B246: a box Podman does not change is named as refused, with one log line, and is tried again at the next look only; an action at it ends that", async () => {
  const refused: RunResult = { ok: true, code: 125, stdout: "", stderr: "Error: unknown flag: --pids-limit\n" };
  let refuses = true;
  const web: Running = { uses: GB, limit: 6 * GB };
  const w = looks({ web }, all(6), (argv) => (refuses && argv[0] === "update" ? refused : null));
  await w.save(all(8));
  await w.save(all(8));
  assert.deepEqual(await w.answer(), {
    host: HOST,
    running: [{ name: "web", now: { has: 6 * GB, uses: GB }, refused: 8, ranOut: null }],
    moving: false,
  });
  assert.match(await w.line("web"), /^Up to 6 GB for now: Podman couldn't change the running box\./);
  assert.equal(w.logs.length, 1, w.logs.join("\n"));
  assert.match(w.logs[0]!, /^box web: its memory limit stays, Podman did not change it to 8 GB: /);
  await w.pass(MEMORY_LOOK_MS);
  const tried = w.updates().length;
  await w.pass(10 * MEMORY_LOOK_MS);
  assert.equal(w.updates().length, tried);
  // Set Up Again made a new container with the new limit: at once nothing of the old one is said.
  web.limit = 8 * GB;
  w.limits.ended("web");
  assert.equal(await w.line("web"), "Up to 8 GB");
  refuses = false;
  await w.save(all(12));
  assert.equal(await w.line("web"), "Up to 12 GB");
});

test("B246: what could not be read or done for a moment is done at a later look; without Podman none comes", async () => {
  const timedOut: RunResult = { ok: false, kind: "timeout", reason: logLine`timed out` };
  const failed: RunResult = { ok: true, code: 125, stdout: "", stderr: "Error: unable to load cgroup\n" };
  let answers: RunResult | null = timedOut;
  let breaks = "";
  const web: Running = { uses: GB, limit: 6 * GB };
  const w = looks({ web }, null, (argv) => (argv[0] === breaks ? answers : null));
  const fails = async (what: string) => {
    await w.pass(MEMORY_LOOK_MS);
    assert.equal(web.limit, 6 * GB, what);
  };
  await w.save(null);
  await fails("the settings can't be read");
  w.now.choice = all(8);
  w.now.listed = false;
  await fails("no list");
  w.now.listed = true;
  breaks = "container";
  await fails("no answer about the control groups");
  answers = failed;
  await fails("an error about the control groups");
  await fails("the same again");
  assert.equal(w.logs.length, 2, w.logs.join("\n"));
  breaks = "update";
  answers = timedOut;
  await fails("no answer to the update");
  breaks = "";
  await w.pass(MEMORY_LOOK_MS);
  assert.equal(web.limit, 8 * GB);

  const none = looks({ web }, all(2));
  none.now.podman = false;
  await none.save(all(2));
  await none.pass(10 * MEMORY_LOOK_MS);
  assert.deepEqual(none.calls, []);
});

test("B246: a box that can't be read is asked about again a few times and holds up no other; then one log line says its limit stays", async () => {
  const web: Running = { uses: GB, limit: 6 * GB };
  const shop: Running = { uses: GB, limit: 6 * GB, unread: true };
  const w = looks({ web, shop }, all(8));
  await w.save(all(8));
  assert.deepEqual([web.limit, shop.limit], [8 * GB, 6 * GB], "the other one has it at once");
  shop.unread = false;
  await w.pass(MEMORY_LOOK_MS);
  assert.equal(shop.limit, 8 * GB, "and this one at the next look");
  assert.equal(w.logs.length, 2, w.logs.join("\n"));

  // Podman that can tell of no box where it stands, as without control groups of its own.
  shop.unread = true;
  await w.save(all(12));
  const looked = () => w.calls.filter(([what]) => what === "container").length;
  await w.pass(10 * MEMORY_LOOK_MS);
  const before = looked();
  for (let i = 0; i < 10; i++) await w.pass(MEMORY_LOOK_MS);
  const after = looked();
  assert.ok(after - before < UNREAD_LOOKS, `${after - before} more looks`);
  await w.pass(10 * MEMORY_LOOK_MS);
  assert.equal(looked(), after, "the looks end");
  assert.deepEqual(w.logs.slice(3), ["box shop: its memory can't be read, so its limit stays as it is"]);
  // Something new, such as a start in it, asks again.
  shop.unread = false;
  w.limits.ended("shop");
  await w.pass(MEMORY_LOOK_MS);
  assert.equal(shop.limit, 12 * GB);
});

test("B246: a box that is gone when Podman is asked where the boxes stand keeps none of the others from their limit", async () => {
  const web: Running = { uses: GB, limit: 6 * GB };
  const boxes: Record<string, Running> = { web, gone: { uses: GB, limit: 6 * GB } };
  const w = looks(boxes, all(8), (argv) =>
    argv[0] === "container" && argv.includes(containerName("gone"))
      ? {
          ok: true,
          code: 125,
          stdout: `${containerName("web")} ${cgroupOf(containerName("web"))}\n`,
          stderr: `Error: no such container ${containerName("gone")}\n`,
        }
      : null,
  );
  putCgroup(w.cgroups, containerName("web"), { own: GB, limit: 6 * GB });
  await w.save(all(8));
  assert.equal(web.limit, 8 * GB);
});

test("B246: a box at which Podman ends without a word about any keeps none of the others from their limit, and the looks for it end", async () => {
  const boxes = Object.fromEntries(
    Array.from({ length: 40 }, (_, i): [string, Running] => [`b${i}`, { uses: GB, limit: 6 * GB }]),
  );
  const fails: RunResult = { ok: true, code: 125, stdout: "", stderr: "Error: getting graph driver info\n" };
  const broken = "b17";
  let failing = (argv: PodmanArgv) => argv.includes(containerName(broken));
  const w = looks(boxes, all(8), (argv) => (argv[0] === "container" && failing(argv) ? fails : null));
  const asked = () => w.calls.filter(([what]) => what === "container").length;
  await w.save(all(8));
  assert.deepEqual(
    Object.keys(boxes).filter((name) => boxes[name]!.limit !== 8 * GB),
    [broken],
  );
  assert.ok(asked() <= CGROUP_CALLS, `${asked()} calls`);
  for (let i = 0; i < 10; i++) await w.pass(MEMORY_LOOK_MS);
  const looked = asked();
  await w.pass(10 * MEMORY_LOOK_MS);
  assert.equal(asked(), looked, "the looks end");
  assert.deepEqual(
    w.logs.filter((line) => !line.includes("from now on")),
    [
      "the boxes' memory could not be read: exit 125: getting graph driver info",
      `box ${broken}: its memory can't be read, so its limit stays as it is`,
    ],
  );

  // One that fails at every box is not asked about each of them.
  failing = () => true;
  await w.answer();
  assert.equal(asked() - looked, CGROUP_CALLS);
});

test("B246: looks never overlap, and one asked for meanwhile sees what was saved since", async () => {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let under = 0;
  let most = 0;
  const w = looks({ web: { uses: GB, limit: 6 * GB } }, all(8));
  const source = (w.limits as unknown as { options: { source: Pick<BoxSource, "read"> } }).options.source;
  const read = source.read;
  source.read = async () => {
    most = Math.max(most, ++under);
    await gate;
    under--;
    return read();
  };
  w.limits.changed();
  await until(() => under === 1, "the first look reads");
  w.now.choice = all(16);
  w.limits.changed();
  w.limits.changed();
  open();
  await w.limits.settled();
  assert.equal(most, 1);
  assert.deepEqual(w.updates().at(-1), [...podmanMemoryArgv("web", 16)]);
  assert.equal(w.calls.filter(([what]) => what === "container").length, 2);
});
