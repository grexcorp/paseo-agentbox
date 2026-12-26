import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import type { BoxCommand, RunResult } from "../server/box-command";
import { BoxMemoryLimits, MEMORY_FITS, MEMORY_LOOK_MS } from "../server/box-memory";
import type { BoxSource } from "../server/box-source";
import { Lifetime } from "../server/lifetime";
import { logLine } from "../server/log-text";
import {
  boxStatsFromPodman,
  containerName,
  podmanMemoryArgv,
  PODMAN_STATS_ARGV,
  type PodmanArgv,
} from "../server/podman-boxes";
import {
  BOX_MEMORY,
  boxMemoryViewSchema,
  DEFAULT_BOX_MEMORY,
  GB,
  memoryOf,
  type BoxMemory,
  type MemoryChoice,
} from "../shared/box-memory";
import { boxSettingsSchema } from "../shared/box-settings";
import type { Box } from "../shared/boxes";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import { until } from "./harness";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";

/*
 * How much memory a box may use (invariant B44): the choice (`shared/box-memory.ts`), Podman's arguments and answer for it
 * (`server/podman-boxes.ts`), and the looks that bring it to the running boxes (`server/box-memory.ts`), against a Podman
 * the test holds. Through the plugin with the stand-in for Podman: test/boxes-interface.test.ts; with a real Podman:
 * test/box-mode/memory.test.ts.
 */

const params = propertyOptions({ seed: 20261226, numRuns: 300 });
const HOST = 40 * GB;

interface Running {
  uses: number;
  limit: number;
  state?: string;
}

/** The looks at `boxes`, which Podman's `update` changes; `calls` are its arguments, `podman` replaces an answer. */
function looks(
  boxes: Record<string, Running>,
  first: MemoryChoice | null,
  podman: (argv: PodmanArgv) => RunResult | null = () => null,
) {
  const time = manualClock();
  const logs: string[] = [];
  const calls: string[][] = [];
  const now = { choice: first, listed: true, podman: true };
  const done = (stdout = ""): RunResult => ({ ok: true, code: 0, stdout, stderr: "" });
  const command = {
    stopping: false,
    podman: async (argv: PodmanArgv) => {
      calls.push([...argv]);
      const other = podman(argv);
      if (other !== null) return other;
      const running = Object.entries(boxes).filter(([, { state = "running" }]) => state === "running");
      if (argv[0] === "stats")
        return done(
          running.map(([name, b]) => `${containerName(name)} ${b.uses} ${Math.min(b.limit, HOST)}\n`).join(""),
        );
      assert.equal(argv[0], "update");
      const box = running.find(([name]) => containerName(name) === argv.at(-1))![1];
      box.limit = parseInt(argv[argv.indexOf("--memory") + 1]!, 10) * GB;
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
      skipped: 0,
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
  });
  return {
    limits,
    logs,
    calls,
    now,
    updates: () => calls.filter(([what]) => what === "update"),
    /** A choice saved, through its look. */
    async save(choice: MemoryChoice | null) {
      now.choice = choice;
      limits.changed();
      await limits.settled();
    },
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
    memory: DEFAULT_BOX_MEMORY,
    ownMemory: {},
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

test("B246: of Podman's stats only whole lines of a box count", () => {
  const lines = [
    "paseo-agentbox-web 1024 2048",
    "paseo-agentbox-web.old 1 2",
    "someone-else 5 6",
    "paseo-agentbox-shop 7",
    "paseo-agentbox-notes 7 8 9",
    "paseo-agentbox-docs -1 8",
    "paseo-agentbox-blog 1e3 8",
    "paseo-agentbox-Big 1 2",
    " paseo-agentbox-none 0 68719476736 ",
    "",
  ];
  assert.deepEqual(
    [...boxStatsFromPodman(lines.join("\n"))],
    [
      ["web", { uses: 1024, limit: 2048 }],
      ["none", { uses: 0, limit: 64 * GB }],
    ],
  );
  fc.assert(
    fc.property(fc.string(), (text) => void boxStatsFromPodman(text)),
    params,
  );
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
  assert.deepEqual(await w.limits.answer(), { host: HOST, held: [] });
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
  const web: Running = { uses: 5 * GB, limit: 6 * GB };
  const w = looks({ web }, all(6));
  await w.save(all(4));
  assert.deepEqual(w.updates(), []);
  const held = [{ name: "web", has: 6 * GB, uses: 5 * GB, why: "inUse" as const }];
  assert.deepEqual(await w.limits.answer(), { host: HOST, held });
  assert.ok(boxMemoryViewSchema.safeParse(await w.limits.answer()).success);
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual((await w.limits.answer()).held, held);
  web.uses = Math.floor(4 * GB * MEMORY_FITS);
  await w.pass(MEMORY_LOOK_MS);
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 4)]]);
  assert.deepEqual((await w.limits.answer()).held, []);
  // A higher limit is given to a full box too.
  web.uses = 4 * GB;
  await w.save(all(6));
  assert.equal(web.limit, 6 * GB);
});

test("B246: whatever is chosen and used, no box gets a limit it does not fit in, and after a look each running box has its limit or is named with why", async () => {
  const memoryArb = fc.constantFrom(...BOX_MEMORY);
  await fc.assert(
    fc.asyncProperty(
      fc.dictionary(
        fc.constantFrom("web", "shop", "notes", "docs", "none"),
        fc.record({
          uses: fc.nat({ max: 64 * GB }),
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
        const { held } = await w.limits.answer();
        for (const [name, { uses, limit, state }] of Object.entries(boxes)) {
          const was = before[name]!;
          const wanted = memoryOf(all(memory, ownMemory), name) * GB;
          if (state !== "running") assert.equal(limit, was.limit);
          if (limit < was.limit) assert.ok(uses <= limit * MEMORY_FITS, `${name} uses ${uses} of ${limit}`);
          const has = Math.min(limit, HOST) === Math.min(wanted, HOST);
          assert.equal(
            state !== "running" || has,
            held.every((box) => box.name !== name),
          );
        }
      },
    ),
    params,
  );
});

test("B246: a limit above the host's memory, which Podman gives as the host's, is not set over and over", async () => {
  const w = looks({ web: { uses: GB, limit: 48 * GB } }, all(48));
  await w.save(all(48));
  await w.save(all(64));
  assert.deepEqual(w.updates(), []);
  await w.save(all(32));
  assert.deepEqual(w.updates(), [[...podmanMemoryArgv("web", 32)]]);
});

test("B246: a box Podman does not change is named as refused, with one log line, and is tried again at the next look only", async () => {
  const refused: RunResult = { ok: true, code: 125, stdout: "", stderr: "Error: unknown flag: --pids-limit\n" };
  let refuses = true;
  const w = looks({ web: { uses: GB, limit: 6 * GB } }, all(6), (argv) =>
    refuses && argv[0] === "update" ? refused : null,
  );
  await w.save(all(8));
  await w.save(all(8));
  assert.deepEqual((await w.limits.answer()).held, [{ name: "web", has: 6 * GB, uses: GB, why: "refused" }]);
  assert.equal(w.logs.length, 1, w.logs.join("\n"));
  assert.match(w.logs[0]!, /^box web: its memory limit stays, Podman did not change it to 8 GB: /);
  await w.pass(MEMORY_LOOK_MS);
  const tried = w.updates().length;
  await w.pass(10 * MEMORY_LOOK_MS);
  assert.equal(w.updates().length, tried);
  refuses = false;
  await w.save(all(8));
  assert.deepEqual((await w.limits.answer()).held, []);
});

test("B246: what could not be read or done for a moment is done at a later look; without Podman none comes", async () => {
  let broken: RunResult | null = { ok: false, kind: "timeout", reason: logLine`timed out` };
  let breaks = "";
  const web: Running = { uses: GB, limit: 6 * GB };
  const w = looks({ web }, null, (argv) => (argv[0] === breaks ? broken : null));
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
  breaks = "stats";
  await fails("no stats");
  breaks = "update";
  await fails("no answer to the update");
  broken = null;
  await w.pass(MEMORY_LOOK_MS);
  assert.equal(web.limit, 8 * GB);

  const none = looks({ web }, all(2));
  none.now.podman = false;
  await none.save(all(2));
  await none.pass(10 * MEMORY_LOOK_MS);
  assert.deepEqual(none.calls, []);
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
  assert.equal(w.calls.filter(([what]) => what === PODMAN_STATS_ARGV[0]).length, 2);
});
