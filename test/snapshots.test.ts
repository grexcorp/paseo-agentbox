// The server's part of a box's snapshots (B46, server/snapshots.ts): what is asked for, one job of a box at a time, and
// the ones taken by themselves, against a Podman the test holds. The program in the container: test/box-snapshots.test.ts;
// through the plugin with Podman's stand-in: test/boxes-interface.test.ts; with a real Podman: test/box-mode/snapshots-of-a-box.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoxCommand, RunLimits, RunResult } from "../server/box-command";
import type { SnapshotBounds, SnapshotRequest } from "../server/box-snapshots.mjs";
import { Lifetime } from "../server/lifetime";
import { logLine, outside, type LogText } from "../server/log-text";
import {
  containerName,
  NO_SUCH_VOLUME,
  podmanDropSnapshotsArgv,
  podmanRmSnapshotsArgv,
  podmanSnapshotsArgv,
  snapshotsName,
  SNAPSHOTS_PROGRAM,
  type PodmanArgv,
  type SnapshotFolders,
} from "../server/podman-boxes";
import {
  BoxSnapshots,
  SNAPSHOTS_AGAIN_MS,
  SNAPSHOTS_LIST_AGAIN_MS,
  SNAPSHOTS_LOOK_MS,
  SNAPSHOTS_READ_AGAIN_MS,
  type SnapshotSettings,
} from "../server/snapshots";
import { SNAPSHOT_YOUNG_MS, type Snapshot, snapshotsRpc } from "../shared/box-snapshots";
import { manualClock } from "./manual-clock";

const GB = 1024 ** 3;
const IMAGE = "ab".repeat(32);
const FOLDERS: SnapshotFolders = { project: "/projects/web", worktrees: "/trees/web", home: "/data/boxes/web/home" };
const bounds: SnapshotBounds = {
  limitMs: 1,
  entriesMax: 1,
  fileMax: 1,
  limit: 1,
  freeMin: 1,
  youngMs: 1,
  offsetMs: 0,
  ownMax: 1,
  latest: 1,
  days: 1,
  floor: 1,
};

const shot = (at: number, why: Snapshot["why"] = "auto", id = "00000001"): Snapshot => ({
  id: `${new Date(at).toISOString().replaceAll(/[-:]|\..*/g, "")}-${id}`,
  at,
  why,
  files: 12,
  bytes: 4_000_000,
  added: 1_500_000,
  big: 0,
  unread: 0,
});
const done = (stdout = ""): RunResult => ({ ok: true, code: 0, stdout, stderr: "" });
const says = (answer: object): RunResult => done(JSON.stringify(answer));

/** The snapshots of the boxes `web` and `shop`, whose container answers as `container` says; it is asked `asks`. */
function snapshots() {
  const time = manualClock();
  const logs: string[] = [];
  const calls: string[][] = [];
  const asks: SnapshotRequest[] = [];
  const now = {
    settings: { on: true, gb: 2 } as SnapshotSettings | null,
    folders: { web: FOLDERS, shop: { ...FOLDERS, project: "/projects/shop", worktrees: null } } as Record<
      string,
      SnapshotFolders | LogText
    >,
    /** The boxes at work, null while their list can't be read, and how often that was asked. */
    inUse: [] as string[] | null,
    asked: 0,
    /** The boxes with a container. */
    made: ["web", "shop"],
    list: null as RunResult | null,
    remove: done(),
    held: null as Promise<void> | null,
    /** How many containers of the snapshots there are, and were at most at one time. */
    at: 0,
    most: 0,
  };
  let container = (_ask: SnapshotRequest): RunResult => says({ ok: true, shots: [], used: 0 });
  const command = {
    podman: async (argv: PodmanArgv, limits: RunLimits): Promise<RunResult> => {
      calls.push([...argv]);
      assert.equal(limits.whenOver, "fail");
      if (argv[0] === "ps") {
        const name = now.made.find((box) => argv.some((arg) => arg.endsWith(`=${box}`)));
        const listed = name === undefined ? [] : [{ Names: [containerName(name)], ImageID: IMAGE }];
        return now.list ?? done(JSON.stringify(listed));
      }
      if (argv[0] === "rm") return now.remove;
      const ask = JSON.parse(argv.at(-1)!) as SnapshotRequest;
      asks.push(ask);
      now.most = Math.max(now.most, (now.at += 1));
      await now.held;
      now.at -= 1;
      return container(ask);
    },
  } as unknown as BoxCommand;
  const lifetime = new Lifetime({ clock: time.clock });
  const wall = () => time.clock.wall().getTime();
  const all = new BoxSnapshots({
    command,
    folders: async (box) => now.folders[box] ?? null,
    inUse: async () => {
      now.asked += 1;
      return now.inUse;
    },
    settings: async () => now.settings,
    lifetime,
    log: (line) => logs.push(line),
    now: wall,
  });
  return {
    all,
    now,
    logs,
    calls,
    asks,
    wall,
    lifetime,
    did: () => asks.map(({ does }) => does),
    /** What the container answers from now on. */
    container: (says: typeof container) => void (container = says),
    /** `ms` pass, and what then began is through. */
    async pass(ms: number) {
      time.advance(ms);
      await all.settled();
    },
    /** The answer the app gets, checked as an app checks it, with nothing under way. */
    async answer(box = "web") {
      await all.settled();
      const answer = snapshotsRpc.output.parse(JSON.parse(JSON.stringify(await all.answer({ box }))));
      await all.settled();
      return answer;
    },
  };
}

/** A held answer of the container; `go` lets it come. */
function gate() {
  let go = () => undefined as void;
  const held = new Promise<void>((resolve) => (go = resolve));
  return { held, go };
}

test("B46: the container has the box's image, user and folders and its snapshots, no network, rights or writable file system, and may write into the folders only to bring one back", () => {
  const argv = podmanSnapshotsArgv("web", IMAGE, FOLDERS, { does: "take", why: "own" }, bounds);
  const program = argv.indexOf(SNAPSHOTS_PROGRAM);
  assert.deepEqual(argv.slice(0, program), [
    "run",
    "--rm",
    "--name=paseo-agentbox-web.snapshots",
    "--label=paseo-agentbox.helper",
    "--pull=never",
    "--network=none",
    "--http-proxy=false",
    "--userns=nomap",
    "--user=1000:1000",
    "--cap-drop=all",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--log-driver=none",
    "--memory=1g",
    "--pids-limit=64",
    "--env=NODE_OPTIONS=",
    "--volume=paseo-agentbox-web.snapshots:/snapshots",
    "--volume=/projects/web:/box/project:ro",
    "--volume=/trees/web:/box/worktrees:ro",
    "--volume=/data/boxes/web/home:/box/home:ro",
    "--workdir=/",
    "--entrypoint=node",
    IMAGE,
    "--max-old-space-size=768",
    "--input-type=module",
    "-e",
  ]);
  const request = JSON.parse(argv.at(-1)!) as SnapshotRequest;
  assert.match(request.of, /^[0-9a-f]{64}$/, "not the folder's path, which the box need not know");
  assert.deepEqual(request.places, [
    { place: "project", at: "/box/project" },
    { place: "worktrees", at: "/box/worktrees" },
    { place: "chats", at: "/box/home", only: [".claude/projects", ".codex/sessions"] },
  ]);
  const volumes = (ask: Parameters<typeof podmanSnapshotsArgv>[3], folders = FOLDERS) =>
    podmanSnapshotsArgv("web", IMAGE, folders, ask, bounds).filter((arg) => arg.startsWith("--volume=/"));
  const id = shot(0).id;
  assert.deepEqual(volumes({ does: "restore", id, groups: ["project"] }), [
    "--volume=/projects/web:/box/project",
    "--volume=/trees/web:/box/worktrees",
    "--volume=/data/boxes/web/home:/box/home",
  ]);
  for (const ask of [{ does: "read" }, { does: "remove", ids: [id] }] as const) assert.deepEqual(volumes(ask), []);
  assert.equal(volumes({ does: "compare", id }, { ...FOLDERS, worktrees: null }).length, 2);
  assert.deepEqual([...podmanDropSnapshotsArgv("web")], ["volume", "rm", "paseo-agentbox-web.snapshots"]);
  assert.deepEqual([...podmanRmSnapshotsArgv("web")], ["rm", "paseo-agentbox-web.snapshots"]);
  assert.equal(NO_SUCH_VOLUME, 1);
  for (const [box, image, folders] of [
    ["../web", IMAGE, FOLDERS],
    ["web", "latest", FOLDERS],
    ["web", IMAGE, { ...FOLDERS, project: "/projects/web:/etc" }],
    ["web", IMAGE, { ...FOLDERS, home: "home" }],
  ] as const)
    assert.throws(() => podmanSnapshotsArgv(box, image, folders, { does: "read" }, bounds), /^Error: not a/);
});

test("B46: the first look reads the snapshots; the app hears at once that they are being read, and then what there is, what they take and what they may take", async () => {
  const w = snapshots();
  const shots = [shot(w.wall() - 60_000), shot(w.wall() - 120_000, "own")];
  const { held, go } = gate();
  w.now.held = held;
  w.container(() => says({ ok: true, shots, used: 5_000_000 }));
  const before = { ok: true, limit: 2 * GB, hourly: true, missed: null, compared: null } as const;
  assert.deepEqual(await w.all.answer({ box: "web" }), {
    ...before,
    shots: null,
    used: null,
    doing: "read",
    last: null,
  });
  assert.deepEqual(await w.all.answer({ box: "web" }), {
    ...before,
    shots: null,
    used: null,
    doing: "read",
    last: null,
  });
  go();
  const last = { does: "read" as const, at: w.wall(), outcome: { ok: true as const } };
  assert.deepEqual(await w.answer(), { ...before, shots, used: 5_000_000, doing: null, last });
  assert.deepEqual(w.did(), ["read"], "once");
  w.now.settings = null;
  assert.deepEqual(await w.answer(), {
    ...before,
    limit: null,
    hourly: null,
    shots,
    used: 5_000_000,
    doing: null,
    last,
  });
});

test("B46: snapshots that couldn't be read are read again when the app asks a little later, and what else failed stays said", async () => {
  const w = snapshots();
  w.now.made = [];
  const read = async () => {
    const answer = await w.answer();
    assert.ok(answer.ok);
    return [answer.shots?.length ?? null, answer.last?.does, answer.last?.outcome.ok];
  };
  await w.answer();
  assert.deepEqual(await read(), [null, "read", false]);
  const calls = w.calls.length;
  assert.deepEqual([await read(), w.calls.length], [[null, "read", false], calls], "its answer first");
  w.now.made = ["web"];
  await w.pass(SNAPSHOTS_READ_AGAIN_MS + 1);
  await w.answer();
  assert.deepEqual(await read(), [0, "read", true]);
});

test("B46: how a job the user asked for failed stays said when the snapshots are then read anew", async () => {
  const w = snapshots();
  const id = shot(w.wall() - 60_000).id;
  w.container(() => ({ ok: false, kind: "timeout", reason: logLine`timed out` }));
  await w.all.ask({ does: "restore", box: "web", id, groups: ["project"] });
  const said = async () => {
    const answer = await w.answer();
    assert.ok(answer.ok);
    return [answer.shots?.length ?? null, answer.last?.does, answer.last?.outcome];
  };
  const failed = ["restore", { ok: false, why: "late" }];
  assert.deepEqual(await said(), [null, ...failed]);
  w.container(() => says({ ok: true, shots: [], used: 0 }));
  await w.pass(SNAPSHOTS_READ_AGAIN_MS + 1);
  await said();
  assert.deepEqual(await said(), [0, ...failed]);
  assert.deepEqual(w.did(), ["restore", "read"]);
});

test("B46: one job of a box at a time, for each its own words at the end; a box that is none and what no app would ask get nothing", async () => {
  const w = snapshots();
  const old = shot(w.wall() - 7_200_000, "own", "0000000a");
  const taken = shot(w.wall(), "own", "0000000b");
  const { held, go } = gate();
  w.now.held = held;
  const id = old.id;
  w.container((ask) => {
    const kept = { ok: true, shots: ask.does === "take" ? [taken, old] : [old], used: 9 };
    if (ask.does === "take") return says({ ...kept, taken: taken.id });
    if (ask.does === "compare")
      return says({ ...kept, groups: [{ name: "project", back: 3, gone: 1, again: 0, folders: 1, stays: 2 }] });
    if (ask.does === "restore")
      return says({ ...kept, saved: taken.id, done: { back: 3, gone: 1, again: 0, folders: 1, stays: 2 } });
    return says(kept);
  });
  assert.deepEqual(await w.all.ask({ does: "take", box: "web" }), { ok: true });
  for (const does of ["take", "read"])
    assert.deepEqual(await w.all.ask({ does, box: "web" }), { ok: false, why: "busy" });
  // Another box's goes on beside it.
  assert.deepEqual(await w.all.ask({ does: "read", box: "shop" }), { ok: true });
  go();
  const last = async () => {
    const answer = await w.answer();
    return answer.ok ? [answer.last?.does, answer.last?.outcome, answer.compared] : answer;
  };
  assert.deepEqual(await last(), ["take", { ok: true, taken: taken.id }, null]);
  assert.deepEqual(w.asks[0], { ...w.asks[0], does: "take", why: "own", limit: 2 * GB });
  const groups = [{ name: "project", back: 3, gone: 1, again: 0, folders: 1, stays: 2 }];
  await w.all.ask({ does: "compare", box: "web", id });
  assert.deepEqual(await last(), ["compare", { ok: true }, { id, groups }]);
  await w.all.ask({ does: "restore", box: "web", id, groups: ["project"] });
  const { name: _, ...counts } = groups[0]!;
  assert.deepEqual(await last(), ["restore", { ok: true, done: counts }, null], "what was compared no longer holds");
  await w.all.ask({ does: "remove", box: "web", ids: [id] });
  assert.deepEqual(await last(), ["remove", { ok: true }, null]);
  // Numbers only, never a name of the box's files.
  assert.deepEqual(w.logs, [
    "snapshots: web: taken, 12 files, 2 MB more",
    "snapshots: web: brought back: 3 files, 0 made again, 1 removed, 2 left as they are",
    "snapshots: web: 1 removed",
  ]);
  const asked = w.asks.length;
  assert.deepEqual(await w.all.ask({ does: "take", box: "gone" }), { ok: false, why: "noBox" });
  assert.deepEqual(await w.all.answer({ box: "gone" }), { ok: false, why: "noBox" });
  assert.deepEqual(await w.all.answer({ box: "../web" }), { ok: false, why: "noBox" });
  for (const input of [
    { does: "take", box: "web", why: "auto" },
    { does: "restore", box: "web", id: "../../etc", groups: ["project"] },
    { does: "restore", box: "web", id, groups: ["worktree/../../x"] },
    { does: "restore", box: "web", id, groups: [] },
    { does: "remove", box: "web", ids: [] },
    { does: "wipe", box: "web" },
    null,
  ])
    assert.deepEqual(await w.all.ask(input), { ok: false, why: "failed" }, JSON.stringify(input));
  await w.all.settled();
  assert.equal(w.asks.length, asked);
});

test("B46: what kept a job from being done is said as what it is, and the snapshots known stay; the log has Podman's own words, never the program's", async () => {
  const w = snapshots();
  const shots = [shot(w.wall())];
  w.container(() => says({ ok: true, shots, used: 7 }));
  await w.answer();
  const why = async (prepare: () => void) => {
    prepare();
    w.logs.length = 0;
    assert.deepEqual(await w.all.ask({ does: "take", box: "web" }), { ok: true });
    const answer = await w.answer();
    assert.ok(answer.ok && answer.last !== null && !answer.last.outcome.ok);
    return [answer.last.outcome.why, answer.shots === null ? null : answer.shots.length, ...w.logs];
  };
  const program = (answer: object) => () => w.container(() => says({ shots, used: 7, ...answer }));
  assert.deepEqual(await why(program({ ok: false, why: "disk" })), ["disk", 1]);
  assert.deepEqual(await why(program({ ok: false, why: "failed", code: "EIO" })), [
    "failed",
    1,
    "snapshots: web: take failed (EIO)",
  ]);
  const ends = (ended: RunResult) => () => w.container(() => ended);
  assert.deepEqual(await why(ends(done("not json"))), ["failed", 1, "snapshots: web: take failed (no answer)"]);
  const [, , said] = await why(ends({ ok: true, code: 1, stdout: "", stderr: "Error: /box/project/customers.txt\n" }));
  assert.ok(typeof said === "string" && !said.includes("customers"), String(said));
  assert.match(
    String((await why(ends({ ok: true, code: 125, stdout: "", stderr: "Error: no space left on device\n" })))[2]),
    /exit 125: no space left on device/,
  );
  // One that was still at work when the plugin stopped waiting: what there is now is not known.
  assert.deepEqual(await why(ends({ ok: false, kind: "timeout", reason: logLine`timed out` })), ["late", null]);
  w.container(() => says({ ok: true, shots, used: 7 }));
  assert.deepEqual(await why(() => (w.now.folders.web = logLine`the project folder is ${outside("a link")}`)), [
    "noFolder",
    null,
    "snapshots: web: the project folder is a link",
  ]);
  assert.deepEqual(
    await why(() => {
      w.now.folders.web = FOLDERS;
      w.now.made = [];
    }),
    ["noBox", null],
  );
  // Older ones would go to keep to another limit than the one chosen.
  const asked = w.asks.length;
  assert.deepEqual(
    await why(() => {
      w.now.made = ["web"];
      w.now.settings = null;
    }),
    ["failed", null, "snapshots: web: take failed (the settings could not be read)"],
  );
  assert.equal(w.asks.length, asked);
});

test("B46: a container of an earlier start of the daemon is removed when it does not run, and waited for when it does", async () => {
  const w = snapshots();
  const taken: RunResult = {
    ok: true,
    code: 125,
    stdout: "",
    stderr: `Error: creating container storage: the container name "paseo-agentbox-web.snapshots" is already in use by ${IMAGE}.\n`,
  };
  let there = true;
  w.container(() => (there ? taken : says({ ok: true, shots: [], used: 0 })));
  const outcome = async () => {
    await w.all.ask({ does: "take", box: "web" });
    const answer = await w.answer();
    return answer.ok ? answer.last?.outcome : answer;
  };
  w.now.remove = { ok: true, code: 2, stdout: "", stderr: "Error: cannot remove container as it is running\n" };
  assert.deepEqual(await outcome(), { ok: false, why: "busy" });
  assert.deepEqual(w.calls.at(-1), [...podmanRmSnapshotsArgv("web")]);
  w.now.remove = done();
  assert.deepEqual(await outcome(), { ok: false, why: "busy" }, "another one came");
  const podman = w.calls.length;
  w.container(() => {
    const first = there;
    there = false;
    return first ? taken : says({ ok: true, shots: [], used: 0 });
  });
  assert.deepEqual(await outcome(), { ok: true });
  assert.deepEqual(
    w.calls.slice(podman).map(([what]) => what),
    ["ps", "run", "rm", "run"],
  );
});

test("B46: by itself one is taken only while that is turned on, of boxes at work, an hour after the newest, and one box after another", async () => {
  const w = snapshots();
  let last: Snapshot[] = [];
  w.container((ask) => {
    assert.equal((ask as { why?: string }).why, "auto");
    last = [shot(w.wall())];
    return says({ ok: true, shots: last, used: 1, taken: last[0]!.id });
  });
  w.now.settings = { on: false, gb: 2 };
  w.now.inUse = ["web", "shop"];
  w.all.begun("web");
  await w.pass(3 * SNAPSHOTS_LOOK_MS);
  w.now.settings = null;
  w.all.begun("web");
  await w.pass(SNAPSHOTS_LOOK_MS);
  assert.deepEqual(w.calls, [], "off, or not to be read");

  w.now.settings = { on: true, gb: 5 };
  w.now.inUse = [];
  await w.pass(SNAPSHOTS_LOOK_MS);
  assert.deepEqual(w.did(), [], "nobody is at work");
  // An agent begins to work: at once; so does the next, for whom that one is new enough.
  w.all.begun("web");
  w.all.begun("shop");
  w.all.begun("web");
  await w.all.settled();
  assert.deepEqual([w.did(), w.now.most, w.asks[0]?.limit], [["take", "take"], 1, 5 * GB]);
  w.now.inUse = ["web"];
  await w.pass(SNAPSHOT_YOUNG_MS - SNAPSHOTS_LOOK_MS);
  assert.equal(w.asks.length, 2);
  await w.pass(SNAPSHOTS_LOOK_MS);
  assert.equal(w.asks.length, 3, "an hour after");
  // The app shows it, but it is no job the user asked for.
  const answer = await w.answer();
  assert.ok(answer.ok && answer.last === null && answer.shots?.[0]?.id === last[0]!.id);
});

test("B46 B319: a list of boxes that can't be read is not one without a box in use: a minute later it is asked for again, until it is there", async () => {
  const w = snapshots();
  w.container(() => says({ ok: true, shots: [], used: 0 }));
  w.now.inUse = null;
  await w.pass(SNAPSHOTS_LOOK_MS);
  await w.pass(SNAPSHOTS_LIST_AGAIN_MS);
  assert.deepEqual([w.did(), w.now.asked], [[], 2]);
  w.now.inUse = ["web"];
  await w.pass(SNAPSHOTS_LIST_AGAIN_MS);
  assert.deepEqual([w.did(), w.now.asked], [["take"], 3]);
  // Read again: from now on every ten minutes as before.
  await w.pass(SNAPSHOTS_LIST_AGAIN_MS);
  assert.equal(w.now.asked, 3);
});

test("B46: one by itself that finds nothing changed waits for the next look; one refused is said once and tried an hour later", async () => {
  const w = snapshots();
  w.now.inUse = ["web"];
  const old = shot(w.wall() - 2 * SNAPSHOT_YOUNG_MS);
  w.container(() => says({ ok: true, shots: [old], used: 1, same: old.id }));
  w.all.begun("web");
  await w.all.settled();
  // Each program that starts in the box would ask again.
  w.all.begun("web");
  await w.all.settled();
  assert.equal(w.asks.length, 1);
  await w.pass(SNAPSHOTS_LOOK_MS);
  assert.equal(w.asks.length, 2);

  w.container(() => says({ ok: false, why: "disk", shots: [old], used: 1 }));
  await w.pass(SNAPSHOTS_LOOK_MS);
  assert.equal(w.asks.length, 3);
  await w.pass(SNAPSHOTS_AGAIN_MS - SNAPSHOTS_LOOK_MS);
  assert.equal(w.asks.length, 3);
  await w.pass(SNAPSHOTS_LOOK_MS);
  assert.equal(w.asks.length, 4);
  assert.deepEqual(w.logs, ["snapshots: web: none taken by itself (disk)"]);
  const missed = async () => {
    const answer = await w.answer();
    assert.ok(answer.ok);
    return answer.missed;
  };
  assert.deepEqual(await missed(), { why: "disk", at: w.wall() }, "the app hears it");
  // The user's own is tried at any time.
  assert.deepEqual(await w.all.ask({ does: "take", box: "web" }), { ok: true });
  await w.all.settled();
  assert.equal(w.asks.length, 5);
  assert.equal((await missed())?.why, "disk");
  w.container(() => says({ ok: true, shots: [old], used: 1, same: old.id }));
  await w.pass(SNAPSHOTS_AGAIN_MS);
  assert.equal(w.asks.length, 6);
  assert.equal(await missed(), null);
  // Bringing one back takes one of now first.
  w.container(() => says({ ok: false, why: "full", shots: [old], used: 1 }));
  await w.pass(SNAPSHOTS_AGAIN_MS);
  assert.equal((await missed())?.why, "full");
  const none = { back: 0, gone: 0, again: 0, folders: 0, stays: 0 };
  w.container(() => says({ ok: true, shots: [old], used: 1, saved: old.id, done: none }));
  assert.deepEqual(await w.all.ask({ does: "restore", box: "web", id: old.id, groups: ["project"] }), { ok: true });
  assert.equal(await missed(), null);
});

test("B46: a box deleted with its data loses its snapshots once nothing is at them: one being taken is ended, one being brought back goes through; and none comes back", async () => {
  const w = snapshots();
  const turns = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  for (const ask of [
    { does: "take", box: "web" },
    { does: "restore", box: "web", id: shot(w.wall()).id, groups: ["project"] },
  ]) {
    const { held, go } = gate();
    w.now.held = held;
    assert.deepEqual(await w.all.ask(ask), { ok: true });
    await turns();
    w.calls.length = 0;
    let dropped = false;
    const dropping = w.all.drop("web", async () => (dropped = true));
    await turns();
    const ended = ask.does === "take" ? [["rm", "--force", "--ignore", snapshotsName("web")]] : [];
    assert.deepEqual([dropped, w.calls], [false, ended], ask.does);
    go();
    assert.equal(await dropping, true);
  }
  let drops = 0;
  assert.equal(await w.all.drop("web", async () => (drops += 1)), 1, "nothing under way: at once");
  // What is asked for while they go gets none.
  const before = w.asks.length;
  await w.all.drop("web", async () => {
    assert.deepEqual(await w.all.ask({ does: "take", box: "web" }), { ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    return null;
  });
  await w.all.settled();
  assert.equal(w.asks.length, before);
});

test("B46: after the stop of the plugin nothing begins, neither asked for nor by itself", async () => {
  const w = snapshots();
  w.now.inUse = ["web"];
  w.lifetime.begin();
  w.all.begun("web");
  assert.deepEqual(await w.all.ask({ does: "take", box: "web" }), { ok: false, why: "busy" });
  await w.pass(3 * SNAPSHOTS_LOOK_MS);
  assert.deepEqual(w.calls, []);
});
