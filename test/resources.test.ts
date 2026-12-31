import { test } from "node:test";
import assert from "node:assert/strict";
import { boxUseOf } from "../server/box-cgroup";
import type { BoxCommand, RunResult } from "../server/box-command";
import { BoxResources, RESOURCES_BOXES_MS, RESOURCES_NAMED_MS, RESOURCES_FRESH_MS } from "../server/box-resources";
import { RanOutBoxes } from "../server/box-ran-out";
import type { BoxSource } from "../server/box-source";
import { logLine } from "../server/log-text";
import { boxCgroupsFromPodman, containerName, type PodmanArgv } from "../server/podman-boxes";
import { MAX_BOXES, type Box } from "../shared/boxes";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import { resourcesSchema, type Resources } from "../shared/resources";
import { cgroupOf, putCgroup, type GroupFixture } from "./box-cgroups";
import { manualClock } from "./manual-clock";
import { tempDir } from "./temp-dir";

/*
 * What the host and each running box use (invariant B45), measured when an app asks: `server/box-resources.ts` against a
 * Podman and a folder of control groups the test holds. Through the plugin with the stand-in for Podman:
 * test/boxes-interface.test.ts.
 */

const GB = 1024 ** 3;
const HOST: Resources["host"] = { memory: { uses: 20 * GB, all: 64 * GB }, cores: 16, ran: 5_000 };

/** The measurement over `boxes`, null for one that stopped; `calls` are what Podman was asked, `list` for its box list. */
function measuring(boxes: Record<string, GroupFixture | null>) {
  const time = manualClock({ now: 1_000 });
  const cgroups = tempDir("av-cgroups-");
  const calls: string[] = [];
  const logs: string[] = [];
  const now = {
    listed: true,
    answer: null as RunResult | null,
    held: null as Promise<void> | null,
    /** The box at which Podman ends with an error, without a word about any other. */
    broken: null as string | null,
  };
  /** Writes the kernel's files as `boxes` stands. */
  const put = () => {
    for (const [name, group] of Object.entries(boxes)) putCgroup(cgroups, containerName(name), group);
  };
  put();
  const running = () => Object.keys(boxes).filter((name) => boxes[name] !== null);
  const command = {
    podman: async (argv: PodmanArgv): Promise<RunResult> => {
      calls.push(argv.slice(3).join(" "));
      if (now.broken !== null && argv.includes(containerName(now.broken)))
        return { ok: true, code: 125, stdout: "", stderr: "Error: getting graph driver info\n" };
      const stdout = running()
        .filter((name) => argv.includes(containerName(name)))
        .map((name) => `${containerName(name)} ${cgroupOf(containerName(name))}\n`)
        .join("");
      return now.answer ?? { ok: true, code: 0, stdout, stderr: "" };
    },
  } as unknown as BoxCommand;
  const source: Pick<BoxSource, "read"> = {
    read: async () => {
      calls.push("list");
      await now.held;
      return {
        available: now.listed,
        boxes: Object.keys(boxes).map((name): Box => ({
          name,
          state: boxes[name] === null ? "stopped" : "running",
          imageCurrent: true,
          preview: null,
        })),
        caMissing: [],
        skipped: 0,
        checkedAt: "",
        previewBase: DEFAULT_PREVIEW_BASE,
      };
    },
  };
  let host = 0;
  const resources = new BoxResources({
    command,
    source,
    cgroups,
    log: (line) => logs.push(line),
    host: () => (host++, HOST),
    now: time.clock.now,
    ranOut: new RanOutBoxes({ clock: time.clock }),
  });
  return {
    resources,
    calls,
    logs,
    now,
    put,
    advance: time.advance,
    /** How often it measured. */
    measured: () => host,
    /** A fresh answer, checked as an app checks it. */
    async read() {
      time.advance(RESOURCES_FRESH_MS);
      return resourcesSchema.parse(await resources.answer());
    },
  };
}

test("B45: the answer has the host's numbers and each running box's memory, limit and processor time; a limit above the host's memory is the host's", async () => {
  const { resources } = measuring({
    a: { own: 2 * GB, shared: GB, limit: 6 * GB, ran: 1_234, ended: 2 },
    b: { own: GB, limit: "max", ran: 7 },
    c: { own: GB, limit: 128 * GB, ended: null },
    d: null,
  });
  const read = resourcesSchema.parse(await resources.answer());
  assert.deepEqual(read, {
    start: read.start,
    at: 1_000,
    host: HOST,
    boxes: [
      { name: "a", use: { uses: 3 * GB, limit: 6 * GB, ran: 1_234, ranOut: true } },
      { name: "b", use: { uses: GB, limit: 64 * GB, ran: 7, ranOut: false } },
      { name: "c", use: { uses: GB, limit: 64 * GB, ran: 0, ranOut: false } },
    ],
  });
});

test("B45: all windows share one measurement, and Podman is asked at most once per span which boxes run", async () => {
  const m = measuring({ a: { own: GB, limit: 6 * GB } });
  await Promise.all([m.resources.answer(), m.resources.answer(), m.resources.answer()]);
  await m.resources.answer();
  assert.equal(m.measured(), 1);
  const asked = ["list", containerName("a")];
  assert.deepEqual(m.calls, asked);
  // As a screen that asks every two seconds, up to the end of the span.
  let spent = 0;
  for (; spent + 2_000 < RESOURCES_BOXES_MS; spent += 2_000) {
    m.advance(2_000);
    await m.resources.answer();
  }
  assert.deepEqual(m.calls, asked, "the numbers come from the kernel's files");
  assert.equal(m.measured(), 1 + spent / 2_000);
  m.advance(2_000);
  await m.resources.answer();
  assert.deepEqual(m.calls, [...asked, ...asked]);
});

test("B45: nothing is measured while nobody asks", async () => {
  const m = measuring({ a: { own: GB, limit: 6 * GB } });
  await m.resources.answer();
  m.advance(10 * RESOURCES_BOXES_MS);
  await m.resources.settled();
  assert.equal(m.measured(), 1);
  assert.equal(m.calls.length, 2);
});

test("B45: a box that stopped is gone from the next answer, and one that started comes right after an action, also when it ends while Podman answers", async () => {
  const boxes: Record<string, GroupFixture | null> = {
    a: { own: GB, limit: 6 * GB },
    b: { own: GB, limit: 6 * GB },
    c: null,
  };
  const m = measuring(boxes);
  const names = async () => (await m.read()).boxes?.map(({ name }) => name);
  assert.deepEqual(await names(), ["a", "b"]);
  boxes.b = null;
  m.put();
  assert.deepEqual(await names(), ["a"], "its group is gone");
  boxes.c = { own: GB, limit: 6 * GB };
  m.put();
  assert.deepEqual(await names(), ["a", "c"], "a box gone asks Podman anew");
  boxes.b = { own: GB, limit: 6 * GB };
  m.put();
  assert.deepEqual(await names(), ["a", "c"], "within the span");
  m.resources.changed();
  assert.deepEqual(await names(), ["a", "b", "c"], "after an action");
  // An action ends while Podman is still answering: that answer is from before it.
  m.resources.changed();
  let go!: () => void;
  m.now.held = new Promise((resolve) => (go = resolve));
  const under = m.read();
  await new Promise((resolve) => setImmediate(resolve));
  m.resources.changed();
  go();
  await under;
  m.now.held = null;
  const before = m.calls.length;
  await m.read();
  assert.equal(m.calls.length, before + 2);
});

test("B45: a running box whose numbers can't be read has none, and Podman is not asked at each answer for it", async () => {
  const boxes: Record<string, GroupFixture | null> = { a: { own: GB, limit: 6 * GB }, b: { own: GB, limit: 6 * GB } };
  const m = measuring(boxes);
  // Podman names a group for b that isn't there for the daemon.
  const { b } = boxes;
  boxes.b = null;
  m.put();
  boxes.b = b!;
  for (let i = 0; i < 3; i++) assert.deepEqual((await m.read()).boxes?.at(-1), { name: "b", use: null });
  assert.equal(m.calls.length, 2);
});

test("B45: without a box list, or when Podman does not say where the groups stand, the host's numbers still come; why the groups are missing the log says once", async () => {
  const m = measuring({ a: { own: GB, limit: 6 * GB } });
  m.now.listed = false;
  const none = await m.read();
  assert.deepEqual([none.host, none.boxes], [HOST, null]);
  assert.deepEqual(m.logs, [], "the box list says its reason itself");
  m.now.listed = true;
  m.now.answer = { ok: false, kind: "cannotStart", reason: logLine`it did not start` };
  for (let i = 0; i < 3; i++) {
    m.advance(RESOURCES_BOXES_MS);
    assert.deepEqual((await m.read()).boxes, [{ name: "a", use: null }], "it runs, as the list says");
  }
  assert.deepEqual(m.logs, ["what the boxes use could not be read: it did not start"]);
  m.now.answer = null;
  m.advance(RESOURCES_BOXES_MS);
  assert.equal((await m.read()).boxes?.[0]?.use?.uses, GB);
});

test("B45: a Podman that fails, or gives no list, is asked no more often than one that answers", async () => {
  for (const fails of ["list", "groups"] as const) {
    const m = measuring({ a: { own: GB, limit: 6 * GB } });
    if (fails === "list") m.now.listed = false;
    else m.now.answer = { ok: false, kind: "timeout", reason: logLine`timeout` };
    for (let spent = 0; spent < RESOURCES_BOXES_MS; spent += 2_000) {
      await m.resources.answer();
      m.advance(2_000);
    }
    assert.equal(m.calls.filter((call) => call === "list").length, 1, fails);
    m.resources.changed();
    await m.resources.answer();
    assert.equal(m.calls.filter((call) => call === "list").length, 2, "an action asks anew all the same");
  }
});

test("B45: what Podman said last stands while it fails, so no box goes from the screen that still runs; one that stopped meanwhile does", async () => {
  for (const fails of ["list", "groups"] as const) {
    const boxes: Record<string, GroupFixture | null> = {
      a: { own: GB, limit: 6 * GB },
      b: { own: GB, limit: 6 * GB },
    };
    const m = measuring(boxes);
    await m.read();
    if (fails === "list") m.now.listed = false;
    else m.now.answer = { ok: false, kind: "timeout", reason: logLine`timeout` };
    m.advance(RESOURCES_BOXES_MS);
    const used = async () => (await m.read()).boxes?.map(({ name, use }) => [name, use?.uses]);
    assert.deepEqual(
      await used(),
      [
        ["a", GB],
        ["b", GB],
      ],
      fails,
    );
    boxes.b = null;
    m.put();
    assert.deepEqual(await used(), [["a", GB]], fails);
    const asked = m.calls.length;
    await m.read();
    await m.read();
    assert.ok(m.calls.length <= asked + 2, "the box gone asks Podman once more, not at each answer");
  }
});

test("B45: what Podman said last stands no longer than RESOURCES_NAMED_MS: then which boxes run is not known", async () => {
  // Podman named `a`; then it fails, and meanwhile `a` stops, which nothing says of a box that can't be read, or `b` starts.
  const m = measuring({ a: { own: GB, limit: 6 * GB } });
  m.now.answer = { ok: false, kind: "timeout", reason: logLine`timeout` };
  assert.deepEqual((await m.read()).boxes, [{ name: "a", use: null }]);
  m.now.listed = false;
  m.advance(RESOURCES_NAMED_MS - 1_000);
  assert.equal((await m.read()).boxes?.length, 1);
  m.advance(RESOURCES_BOXES_MS);
  assert.equal((await m.read()).boxes, null);
  m.now.listed = true;
  m.advance(RESOURCES_BOXES_MS);
  assert.equal((await m.read()).boxes?.length, 1, "it answers again");
});

test("B45: each start of the plugin marks its answers, so an app can tell two apart whatever their clocks say", async () => {
  const [one, other] = [measuring({}), measuring({})];
  const first = await one.read();
  assert.equal((await one.read()).start, first.start);
  assert.notEqual((await other.read()).start, first.start);
});

test("B45: a box that went away while Podman was asked, which ends with an error then, takes the others' numbers from nobody", async () => {
  const m = measuring({ a: { own: GB, limit: 6 * GB }, b: { own: GB, limit: 6 * GB } });
  const stdout = `${containerName("b")} ${cgroupOf(containerName("b"))}\n`;
  m.now.answer = { ok: true, code: 125, stdout, stderr: "Error: no such container\n" };
  assert.deepEqual(
    (await m.read()).boxes?.map(({ name, use }) => [name, use !== null]),
    [
      ["a", false],
      ["b", true],
    ],
  );
  assert.deepEqual(m.logs, []);
});

test("B45: a box at which Podman ends without a word about any takes the others' numbers from nobody", async () => {
  const m = measuring(Object.fromEntries(["a", "b", "c", "d", "e"].map((name) => [name, { own: GB, limit: 6 * GB }])));
  m.now.broken = "d";
  const read = async () => (await m.read()).boxes?.map(({ name, use }) => [name, use !== null]);
  const expected = ["a", "b", "c", "d", "e"].map((name) => [name, name !== "d"]);
  assert.deepEqual(await read(), expected);
  m.advance(RESOURCES_BOXES_MS);
  assert.deepEqual(await read(), expected);
  assert.deepEqual(m.logs, ["what the boxes use could not be read: exit 125: getting graph driver info"]);
});

test("B45: more running boxes than the answer holds are cut, so it still reads", async () => {
  const boxes = Object.fromEntries(
    Array.from({ length: MAX_BOXES + 2 }, (_, i) => [`b${i}`, { own: 1, limit: GB } as GroupFixture]),
  );
  assert.equal((await measuring(boxes).read()).boxes?.length, MAX_BOXES);
});

test("B45: a processor time of the kernel is read in whole ms, and a file without its number gives nothing", () => {
  const stat = "anon 10\nshmem 5\n";
  assert.deepEqual(
    boxUseOf([stat, "max\n", "usage_usec 1999\nuser_usec 1\n", "oom_kill 3\noom_group_kill 4\n", "9\n"]),
    {
      uses: 15,
      swapped: 9,
      limit: null,
      ran: 1,
      ended: 3,
    },
  );
  for (const cpu of ["", "user_usec 5\n", "usage_usec -1\n", "usage_usec 1e3\n", "usage_usec 99999999999999999\n"])
    assert.equal(boxUseOf([stat, "max\n", cpu, "", "0\n"]), null, cpu);
  assert.equal(boxUseOf(["anon 10\n", "max\n", "usage_usec 1\n", "", "0\n"]), null);
  // Everything there but the count of ended programs, which may be missing; a swap that is no number is not.
  assert.notEqual(boxUseOf([stat, "max\n", "usage_usec 1\n", "", "0\n"]), null);
  assert.equal(boxUseOf([stat, "max\n", "usage_usec 1\n", "", ""]), null);
});

test("B45: only a path of a container's own control group counts", () => {
  const id = "a".repeat(64);
  const line = (path: string) => boxCgroupsFromPodman(`${containerName("a")} ${path}\n`).get("a");
  for (const path of [
    `/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-${id}.scope`,
    `/machine.slice/libpod-${id}.scope`,
    `/libpod_parent/libpod-${id}`,
    `/user.slice/libpod-payload-${id}`,
  ])
    assert.equal(line(path), path);
  for (const path of [
    "",
    "/",
    "/user.slice",
    `/../../etc/libpod-${id}.scope`,
    `/a/../libpod-${id}.scope`,
    `libpod-${id}.scope`,
    `/a//libpod-${id}.scope`,
    `/a/libpod-${id}.scope/..`,
    `/a/libpod-${id}.scope x`,
  ])
    assert.equal(line(path), undefined, path);
  assert.equal(boxCgroupsFromPodman(`other /machine.slice/libpod-${id}.scope\n`).size, 0);
});
