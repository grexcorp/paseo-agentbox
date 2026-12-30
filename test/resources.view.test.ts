import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import type { TabProject } from "../client/boxes-view";
import { curves, type End, type Place } from "../client/connections-place";
import { RESOURCES_TEXTS } from "../client/resources-texts";
import {
  ALL_HOSTS,
  BAR_MS,
  BARS,
  type Bar,
  boxTitles,
  firstRead,
  hostLine,
  type HostRead,
  hostsView,
  inSides,
  resourcesGlance,
  resourcesPace,
  resourcesPlace,
  resourcesView,
  SIDES,
  streamOf,
  withAnswer,
} from "../client/resources-view";
import type { ResourceBox, Resources } from "../shared/resources";
import { linearOnLongList } from "./linear-cost";
import { propertyOptions } from "./property";

/*
 * What the *Resources* screen shows (invariant B45), worked out from the answers alone (`client/resources-view.ts`). What the
 * daemon measures: test/resources.test.ts. The frame that draws the lines: test/connections-page.test.ts.
 */

const T = RESOURCES_TEXTS;
const GB = 1024 ** 3;
const params = propertyOptions({ seed: 20261227, numRuns: 200 });

type Use = Partial<NonNullable<ResourceBox["use"]>> | null;

/** The boxes' part of a bar that has two. */
const boxesPart = (bar: NonNullable<Bar>): number => ("whole" in bar ? NaN : bar.boxes);
/** An answer at `at` ms: a host of 64 GB and 16 cores, and the boxes given, each of 6 GB unless it says so. */
const answer = (
  at: number,
  host: { uses?: number; ran?: number },
  boxes: Record<string, Use> | null,
  start = 1,
): Resources => ({
  start,
  at,
  host: { memory: { uses: host.uses ?? 20 * GB, all: 64 * GB }, cores: 16, ran: host.ran ?? 0 },
  boxes:
    boxes === null
      ? null
      : Object.entries(boxes).map(([name, use]) => ({
          name,
          use: use === null ? null : { uses: GB, limit: 6 * GB, ran: 0, ranOut: false, ...use },
        })),
});
const projects = (titles: Record<string, string>): TabProject[] =>
  Object.entries(titles).map(([folder, title]) => ({ id: `prj-${folder}`, rootPath: `/projects/${folder}`, title }));
const view = (answers: readonly Resources[], titles: Record<string, string> = {}) =>
  resourcesView(answers, boxTitles(projects(titles)))!;
const boxOf = (shown: ReturnType<typeof view>, name: string) => shown.boxes!.find((box) => box.name === name)!;
const now = (figures: readonly { now: string }[] | null) => figures?.map((figure) => figure.now);
const parts = (shown: ReturnType<typeof view>) =>
  shown.host.figures.map((figure) => figure.parts.map((part) => [part.word, part.now]));

test("B45: the figures are the last answer's memory and the cores busy between the last two; until a second answer the processor is being measured", () => {
  assert.equal(resourcesView([], new Map()), null);
  const first = answer(10_000, { ran: 100_000 }, { a: { uses: 2.1 * GB, ran: 5_000 } });
  const one = view([first]);
  assert.deepEqual(now(one.host.figures), ["20.0 of 64 GB", T.measuring]);
  assert.deepEqual(now(boxOf(one, "a").figures), ["2.1 of 6 GB", T.measuring]);
  // 2 s later the host worked 6.4 s and the box 1 s.
  const two = view([first, answer(12_000, { ran: 106_400, uses: 21.44 * GB }, { a: { uses: 2.2 * GB, ran: 6_000 } })]);
  assert.deepEqual(now(two.host.figures), ["21.4 of 64 GB", "3.2 of 16 cores"]);
  assert.deepEqual(now(boxOf(two, "a").figures), ["2.2 of 6 GB", "0.5 cores"]);
  const memory = (boxes: string, rest: string) => [
    [T.boxes, boxes],
    [T.rest, rest],
  ];
  assert.deepEqual(parts(two), [memory("2.2 GB", "19.2 GB"), memory("0.5 cores", "2.7 cores")]);
  // Two answers are needed for the parts too; their lines stand from the first on, so nothing jumps.
  assert.deepEqual(parts(one), [memory("2.1 GB", "17.9 GB"), memory(T.measuring, T.measuring)]);
});

test("B45: what a box used that can't be read, or was not there before, is never counted as nothing or as everything else's", () => {
  const read = { a: { uses: GB, ran: 0 } };
  const unread = view([answer(0, {}, { ...read, b: null }), answer(2_000, { ran: 8_000 }, { ...read, b: null })]);
  assert.deepEqual(parts(unread), [[], []]);
  assert.deepEqual(now(unread.host.figures), ["20.0 of 64 GB", "4.0 of 16 cores"], "the whole is known");
  assert.deepEqual(parts(view([answer(0, {}, { b: null })])), [[], []], "the only box");
  // A box that came: how long it runs already is not known, so neither is its part of the time before.
  const came = view([
    answer(0, { ran: 0 }, read),
    answer(2_000, { ran: 8_000 }, { ...read, c: { uses: GB, ran: 9_000 } }),
  ]);
  assert.deepEqual(parts(came)[1], [
    [T.boxes, T.measuring],
    [T.rest, T.measuring],
  ]);
  // A box that stopped: what it worked since the answer it was in last is not known.
  const stopped = view([
    answer(BAR_MS, { ran: 0 }, { a: { ran: 0 }, b: { ran: 0 } }),
    answer(BAR_MS + 2_000, { ran: 15_000 }, { a: { ran: 0 } }),
  ]);
  assert.deepEqual(parts(stopped)[1], [
    [T.boxes, T.measuring],
    [T.rest, T.measuring],
  ]);
  assert.deepEqual(stopped.host.figures[1]!.bars.at(-1), { whole: 7.5 / 16 });
});

test("B45: a bar of the host has its two parts only where both are known over all of its time; else it stands in one", () => {
  const last = (steps: readonly Resources[], figure: number) => view(steps).host.figures[figure]!.bars.at(-1);
  // The box `a` works for the first 2 s and everything else for the next 2 s, while `b` comes: whose work the second half
  // was is not known, so the bar must not give all of it to the boxes, nor to everything else.
  const a = { a: { uses: GB, ran: 0 } };
  const worked = { a: { uses: GB, ran: 16_000 } };
  const steps = [
    answer(BAR_MS, { ran: 0 }, a),
    answer(BAR_MS + 2_000, { ran: 16_000 }, worked),
    answer(BAR_MS + 4_000, { ran: 32_000 }, { ...worked, b: { uses: GB, ran: 0 } }),
  ];
  assert.deepEqual(last(steps, 1), { whole: 0.5 });
  assert.deepEqual(last(steps.slice(0, 2), 1), { boxes: 0.5, rest: 0 });
  // A box that can't be read in the bar's last answer: its memory is somewhere in the whole.
  const unread = [answer(BAR_MS, { uses: 32 * GB }, { a: null }), answer(2 * BAR_MS, { uses: 32 * GB }, a)];
  const [before, now] = view(unread).host.figures[0]!.bars.slice(-2);
  assert.deepEqual([before, now], [{ whole: 0.5 }, { boxes: 1 / 64, rest: 31 / 64 }]);
});

test("B45: beside the figure stands, for a screen reader, what the highest bar is", () => {
  const steps = [
    answer(0, { ran: 0, uses: 30 * GB }, { a: { ran: 0, uses: 3 * GB } }),
    answer(BAR_MS - 1, { ran: 8 * (BAR_MS - 1), uses: 30 * GB }, { a: { ran: 2 * (BAR_MS - 1), uses: 3 * GB } }),
    answer(2 * BAR_MS - 1, { ran: 9 * BAR_MS, uses: 20 * GB }, { a: { ran: 2 * BAR_MS, uses: GB } }),
  ];
  const shown = view(steps);
  const most = (figures: readonly { most: string | null }[] | null) => figures?.map((figure) => figure.most);
  assert.deepEqual(most(shown.host.figures), ["Highest bar: 30.0 GB", "Highest bar: 8.0 cores"]);
  assert.deepEqual(most(boxOf(shown, "a").figures), ["Highest bar: 3.0 GB", "Highest bar: 2.0 cores"]);
  assert.deepEqual(most(view(steps.slice(0, 1)).host.figures), ["Highest bar: 30.0 GB", null]);
  // The bars of a box's memory are shares of its limit then: the highest is not the one of the most memory.
  const raised = [
    answer(0, {}, { a: { uses: 3.6 * GB, limit: 4 * GB } }),
    answer(BAR_MS, {}, { a: { uses: 4 * GB, limit: 16 * GB } }),
  ];
  assert.equal(most(boxOf(view(raised), "a").figures)![0], "Highest bar: 3.6 GB");
});

test("B45: a processor time that went back, as after a restart, and a time nobody looked at say nothing, never a wrong number", () => {
  const before = answer(10_000, { ran: 50_000 }, { a: { ran: 9_000 } });
  const restarted = view([before, answer(12_000, { ran: 52_000 }, { a: { ran: 10 } })]);
  assert.deepEqual(now(boxOf(restarted, "a").figures), ["1.0 of 6 GB", T.measuring]);
  assert.equal(restarted.host.figures[1]!.now, "1.0 of 16 cores");
  const away = view([before, answer(60_000, { ran: 900_000 }, { a: { ran: 900_000 } })]);
  assert.equal(away.host.figures[1]!.now, T.measuring);
  assert.deepEqual(
    boxOf(away, "a").figures![1]!.bars.filter((bar) => bar !== null),
    [],
  );
  // A box that was not there before, or whose numbers could not be read then.
  const came = view([answer(10_000, {}, { b: null }), answer(12_000, {}, { b: { ran: 5 }, c: { ran: 5 } })]);
  for (const name of ["b", "c"]) assert.equal(boxOf(came, name).figures![1]!.now, T.measuring);
});

test("B45: the answers held are those of the bars, each once; those of another start of the plugin begin them anew", () => {
  let held: readonly Resources[] = [];
  for (let at = 5_000; at < 600_000; at += 2_000) held = withAnswer(held, answer(at, {}, {}));
  assert.ok(held.length <= ((BARS + 1) * BAR_MS) / 2_000 + 1, `${held.length}`);
  assert.equal(withAnswer(held, held.at(-1)!), held, "windows that ask at once get the same answer");
  // The plugin began anew; its clock may stand anywhere, so its number says it.
  for (const at of [10, 600_500]) assert.deepEqual(withAnswer(held, answer(at, {}, {}, 2)), [answer(at, {}, {}, 2)]);
  const read = (answers: number, none: "missing" | "version" | null = null) => ({
    answers: Array.from({ length: answers }, () => answer(0, {}, {})),
    none,
  });
  assert.deepEqual([read(1), read(2), read(0, "version"), undefined].map(resourcesPace), [1_000, 2_000, 2_000, 2_000]);
});

test("B45: a bar stands for its time whatever comes after it: as time goes on the bars only move to the left", () => {
  const at = (i: number) =>
    answer(
      i * 2_000,
      { uses: ((i % 7) + 1) * GB, ran: i * i * 40 },
      { a: { uses: ((i % 5) + 1) * GB, ran: i * i * 9 } },
    );
  let held: readonly Resources[] = [];
  let last: { bar: number; bars: readonly unknown[][] } | null = null;
  for (let i = 1; i < 260; i++) {
    held = withAnswer(held, at(i));
    const shown = view(held);
    const bars = [...shown.host.figures, boxOf(shown, "a").figures![0]!].map((figure) => [...figure.bars]);
    for (const row of bars) assert.equal(row.length, BARS);
    const bar = Math.floor((i * 2_000) / BAR_MS);
    if (last !== null && bar === last.bar + 1)
      for (const [n, row] of bars.entries()) assert.deepEqual(row.slice(1, -1), last.bars[n]!.slice(2), `answer ${i}`);
    last = { bar, bars };
  }
  assert.ok(
    last!.bars.every((row) => row.every((bar) => bar !== null)),
    "after three minutes every bar is there",
  );
});

test("B45: whatever is measured, a bar is never higher than its place, the boxes' part never more than the whole, and every text is a number", () => {
  const use = fc.record({
    uses: fc.integer({ min: 0, max: 80 * GB }),
    limit: fc.integer({ min: 0, max: 64 * GB }),
    ran: fc.integer({ min: 0, max: 1e7 }),
  });
  const one = fc.record({
    after: fc.integer({ min: 0, max: 20_000 }),
    host: fc.record({ uses: fc.integer({ min: 0, max: 64 * GB }), ran: fc.integer({ min: 0, max: 1e7 }) }),
    boxes: fc.option(fc.dictionary(fc.constantFrom("a", "b", "c"), fc.option(use))),
  });
  fc.assert(
    fc.property(fc.array(one, { minLength: 1, maxLength: 30 }), (steps) => {
      let at = 0;
      let held: readonly Resources[] = [];
      for (const step of steps) held = withAnswer(held, answer((at += step.after), step.host, step.boxes));
      const shown = view(held, { a: "A", b: "B" });
      const figures = [...shown.host.figures, ...(shown.boxes ?? []).flatMap((box) => box.figures ?? [])];
      for (const { now: said, bars, parts } of figures) {
        const amount = /^\d+\.\d( of \d+(\.\d)?)? (GB|cores)$/;
        assert.ok(said === T.measuring || amount.test(said), said);
        for (const part of parts)
          assert.ok(part.now === T.measuring || /^\d+\.\d (GB|cores)$/.test(part.now), part.now);
        for (const bar of bars)
          if (bar !== null) {
            const shares = "whole" in bar ? [bar.whole] : [bar.boxes, bar.rest];
            const all = shares.reduce((sum, share) => sum + share, 0);
            assert.ok(shares.every((share) => share >= 0) && all <= 1 + 1e-9, JSON.stringify(bar));
          }
      }
      for (const { stream } of shown.boxes ?? [])
        assert.ok(stream.width >= 2 && stream.width <= 14 && stream.speed >= 0 && stream.speed <= 160);
    }),
    params,
  );
});

test("B45: the processors of all boxes share one scale, so a higher bar is a busier box, also one of before once a busier one comes; an idle box looks idle", () => {
  const steady = [0, 1, 2].map((i) => answer(i * BAR_MS, {}, { a: { ran: i * BAR_MS }, b: { ran: 0 } }));
  const heights = (answers: readonly Resources[]) =>
    boxOf(view(answers), "a").figures![1]!.bars.map((bar) => bar && boxesPart(bar));
  assert.deepEqual(heights(steady).slice(-2), [1, 1]);
  const busier = answer(3 * BAR_MS, {}, { a: { ran: 3 * BAR_MS }, b: { ran: 4 * BAR_MS } });
  assert.deepEqual(heights([...steady, busier]).slice(-3), [1 / 4, 1 / 4, 1 / 4]);
  const last = view([
    answer(0, {}, { busy: { ran: 0 }, half: { ran: 0 }, idle: { ran: 0 } }),
    answer(2_000, { ran: 32_000 }, { busy: { ran: 8_000 }, half: { ran: 4_000 }, idle: { ran: 20 } }),
  ]);
  const high = (name: string) => boxesPart(boxOf(last, name).figures![1]!.bars.at(-1)!);
  assert.deepEqual([high("busy"), high("half"), high("idle")], [1, 0.5, 0.0025]);
  const idle = view([answer(0, {}, { idle: { ran: 0 } }), answer(2_000, {}, { idle: { ran: 20 } })]);
  assert.equal(boxesPart(boxOf(idle, "idle").figures![1]!.bars.at(-1)!), 0.01, "alone it is not drawn as busy");
});

test("B45: the boxes stand by title, each with its project's mark; a folder name of two projects is neither's, a box without a project keeps its own name, and the shared one is called as in the Boxes tab", () => {
  const titles = boxTitles([
    ...projects({ web: "Zebra", api: "Apple" }),
    { id: "one", rootPath: "/a/shop", title: "Shop" },
    { id: "two", rootPath: "/b/shop", title: "Shop" },
  ]);
  const shown = resourcesView([answer(0, {}, { web: {}, shop: {}, none: {}, api: null })], titles)!;
  assert.deepEqual(
    shown.boxes!.map(({ name, title, project, figures }) => [name, title, project, figures === null]),
    [
      ["api", "Apple", "prj-api", true],
      ["none", "Shared box", null, false],
      ["shop", "shop", null, false],
      ["web", "Zebra", "prj-web", false],
    ],
  );
  assert.equal(view([answer(0, {}, null)]).boxes, null);
  assert.deepEqual(
    view([answer(0, {}, null)]).host.figures[0]!.parts,
    [],
    "without the boxes nothing is said of their part",
  );
});

test("B45, L25: a box's quiet line says what asks for a look and names the tab a press opens", () => {
  const boxes = { a: {}, b: { uses: 5.9 * GB }, c: null, d: { ranOut: true }, e: { uses: 5.9 * GB, ranOut: true } };
  const shown = view([answer(0, {}, boxes)]);
  assert.deepEqual(
    ["a", "b", "c", "d", "e"].map((name) => boxOf(shown, name).line),
    [
      { look: null, text: "Open in Boxes" },
      { look: T.full, text: "Open in Boxes" },
      { look: null, text: `${T.unread} · Open in Boxes` },
      { look: "Ran out of memory", text: "Open in Boxes" },
      // What is about to happen again stands before what happened.
      { look: `${T.full} · Ran out of memory`, text: "Open in Boxes" },
    ],
  );
});

test("B45: from nine tenths of its memory on a box, and the host, is nearly full", () => {
  const shown = view([answer(0, { uses: 58 * GB }, { a: { uses: 5.4 * GB }, b: { uses: 5.3 * GB } })]);
  assert.deepEqual([shown.host.full, boxOf(shown, "a").full, boxOf(shown, "b").full], [true, true, false]);
  assert.equal(view([answer(0, { uses: 57 * GB }, {})]).host.full, false);
});

test("B45: more memory is a thicker line, more work faster dots, and those of an idle box stand", () => {
  const widths = [0, 1, 2, 4].map((uses) => streamOf(uses * GB, 4 * GB, 0).width);
  assert.deepEqual(widths, [2, 5, 8, 14]);
  assert.equal(streamOf(GB, GB, 0).width, 5, "alone a small box has no thick line");
  assert.equal(streamOf(10 * GB, 40 * GB, 0).width, 5, "beside a big one a box gets its share");
  const speeds = [0, 0.01, 0.1, 1, 2, 16].map((cores) => Math.round(streamOf(0, 0, cores).speed));
  assert.deepEqual(speeds, [0, 0, 22, 70, 99, 160]);
});

test("B45: beside the host stands a column of boxes from 640 px on, one at each side from 1040; one box stands at the right, and larger text needs more room", () => {
  const sides = (width: number, count: number, factor = 1) => resourcesPlace(width, factor, count).sides;
  assert.deepEqual([SIDES.one, SIDES.two], [640, 1040]);
  assert.deepEqual([sides(639, 5), sides(640, 5), sides(1039, 5), sides(1040, 5)], [0, 1, 1, 2]);
  assert.deepEqual([sides(1400, 0), sides(1400, 1), sides(1400, 2)], [0, 1, 2]);
  assert.deepEqual([sides(1040, 5, 1.5), sides(1560, 5, 1.5), sides(1040, 5, 0.8)], [1, 2, 2]);
  // Whatever the width, the columns fit the page.
  for (let width = 640; width < 2_000; width += 7)
    for (const factor of [0.8, 1, 1.3]) {
      const place = resourcesPlace(width, factor, 5);
      if (place.sides !== 0) assert.ok(place.host + place.sides * (place.gap + 200) <= width, `${width} ${factor}`);
    }
  assert.deepEqual(inSides(["a", "b", "c", "d", "e"], 2), { left: ["a", "b", "c"], right: ["d", "e"] });
  assert.deepEqual(inSides(["a", "b"], 1), { left: [], right: ["a", "b"] });
});

test("B45: every line runs from the host's card to its box, and its dots away from the host at either side", () => {
  const card: Place = { x: 400, y: 100, width: 300, height: 320 };
  const end = (side: End["side"], y: number): End => ({
    side,
    at: { x: side === "left" ? 0 : 800, y, width: 300, height: 140 },
    color: "#0a0",
    arrow: false,
    stream: { width: 9, speed: 40 },
  });
  const drawn = curves(card, [end("left", 0), end("left", 150), end("right", 0), end("right", 150), end("right", 300)]);
  assert.deepEqual(
    drawn.map(({ line, stream, dot, arrow }) => [line[0], line.at(-2), stream, dot, arrow]),
    [
      [300, 400, [9, -40], null, null],
      [300, 400, [9, -40], null, null],
      [700, 800, [9, 40], null, null],
      [700, 800, [9, 40], null, null],
      [700, 800, [9, 40], null, null],
    ],
  );
  // At the card they stand apart by more than the thickest is wide.
  const ports = drawn.slice(2).map(({ line }) => line[1]!);
  assert.ok(ports[1]! - ports[0]! > 14 && ports[2]! - ports[1]! > 14, ports.join());
});

test("B45: the view is worked out in time that grows as the running boxes do: 100 and 1000 of them, in answers of three minutes", () => {
  const many = (count: number) => {
    const names = Array.from({ length: count }, (_, n) => `b${n}`);
    return Array.from({ length: (BARS * BAR_MS) / 2_000 }, (_, i) =>
      answer(i * 2_000, {}, Object.fromEntries(names.map((name, n) => [name, { ran: i * n }]))),
    );
  };
  linearOnLongList("the view of the running boxes", "boxes", { at: [100, 1_000], ceilingMs: 700 }, many, (answers) =>
    resourcesView(answers, new Map()),
  );
});

test("B50: with one host in the app there is nothing to choose; with more all are shown, this one first, then the connected ones, each by name", () => {
  const own = { id: "srv-1", label: "server-a" };
  const known = [
    { serverId: "srv-4", label: "laptop", status: "offline" },
    { serverId: "srv-3", label: "server-c", status: "online" },
    { serverId: "srv-1", label: "server-a", status: "connecting" },
    { serverId: "srv-2", label: "server-b", status: "online" },
    { serverId: "srv-5", label: "desktop", status: "connecting" },
  ] as const;
  for (const [alone, link] of [
    [[], "on"],
    [[known[2]], "coming"],
    [[{ ...known[2], status: "offline" }], "off"],
  ] as const) {
    const one = hostsView(alone, own, ALL_HOSTS);
    assert.deepEqual(one.options, []);
    assert.deepEqual(one.shown, [{ id: "srv-1", title: "server-a", own: true, link }]);
  }
  const all = hostsView(known, own, ALL_HOSTS);
  assert.deepEqual(
    all.shown.map(({ id, link }) => [id, link]),
    [
      // This one too says how the app is connected with it.
      ["srv-1", "coming"],
      ["srv-2", "on"],
      ["srv-3", "on"],
      ["srv-5", "coming"],
      ["srv-4", "off"],
    ],
  );
  assert.deepEqual(
    all.options.map(({ title }) => title),
    ["All hosts", "server-a", "server-b", "server-c", "desktop", "laptop"],
  );
  const one = hostsView(known, own, "srv-3");
  assert.deepEqual([one.chosen, one.shown.map(({ id }) => id), one.options], ["srv-3", ["srv-3"], all.options]);
  // One that was taken out of the app is no choice any more.
  const gone = hostsView(known.slice(2), own, "srv-3");
  assert.deepEqual([gone.chosen, gone.shown.length], [ALL_HOSTS, 3]);
});

test("B50: a host without a picture says why: not connected, no plugin that can be asked, another version, or numbers that can't be read", () => {
  const host = { id: "srv-2", title: "server-b", own: false, link: "on" } as const;
  const read = (now: Partial<HostRead>): HostRead => ({ answers: [], none: null, failed: false, ...now });
  const measured = [answer(10_000, {}, {})];
  for (const [link, now, line, first] of [
    ["on", {}, { text: "Measuring…" }, true],
    ["on", { answers: measured }, null, false],
    // What was measured before stays, as when this host does not answer once.
    ["on", { answers: measured, failed: true }, null, false],
    ["on", { failed: true }, { look: "Can't be read right now; this page goes on asking" }, false],
    [
      "on",
      { none: "missing" },
      { text: "Agentbox may be missing there, off, older or not allowed in this app" },
      false,
    ],
    ["on", { none: "version" }, { look: "Another version of Agentbox runs there; update the older one" }, false],
    // Numbers of before are none of now once the host is gone.
    ["off", { answers: measured }, { state: { word: "Not connected", dot: "off" } }, false],
    ["coming", { answers: measured }, { state: { word: "Connecting…", dot: "busy" } }, false],
  ] as const) {
    assert.deepEqual(hostLine({ ...host, link }, read(now)), line, JSON.stringify([link, now]));
    assert.equal(firstRead({ ...host, link }, read(now)), first, JSON.stringify([link, now]));
  }
});

test("B45: the explanation's numbers are those of the bars, and it promises no log line that may not be there", () => {
  assert.equal(
    T.about.time(BAR_MS, BARS),
    "Each bar is 6 seconds, all of them the last 3 minutes. Nothing is measured while this page and the Overview are closed.",
  );
  // Without Podman on the PATH the log says nothing on purpose; the Boxes tab does.
  assert.doesNotMatch(JSON.stringify([T.noList, T.failed]), /\blog\b/);
  assert.match(T.noList.why, /\bBoxes tab\b/);
});

test("L27: what the Resources screen says in a row is short: a title of at most 40 characters, a quiet line of at most 80 without a full stop", () => {
  for (const title of [T.title, T.noBoxes, T.noList.title, T.hosts.all]) assert.ok(title.length <= 40, title);
  const { off, coming, missing, version } = T.hosts;
  for (const line of [T.row, T.full, T.unread, T.noList.why, T.failed, off, coming, missing, version]) {
    assert.ok(line.length <= 80, line);
    assert.doesNotMatch(line, /\.$/);
  }
});

test("B308: at a glance the host says its memory, its processor and how many boxes run, with as many figures and bars before the first answer and after a failed one", () => {
  const read = (answers: Resources[], failed = false): HostRead => ({ answers, none: null, failed });
  const glance = (of: HostRead, link: "on" | "coming" | "off" = "on") => {
    const { line, figures } = resourcesGlance({ id: "a", title: "server-a", own: true, link }, of);
    // The same height whatever is known: as many figures and bars, and a line that fits a phone's width in one.
    assert.ok(`${line.look ?? ""}${line.state?.word ?? ""}${line.text ?? ""}`.length <= 40);
    assert.deepEqual(
      figures.map(({ label, bars, parts }) => [label, bars.length, parts.length]),
      [
        [T.memory, BARS, 0],
        [T.processor, BARS, 0],
      ],
    );
    return [line.look ?? null, line.text ?? null, ...figures.map(({ now }) => now)];
  };
  assert.deepEqual(glance(read([])), [null, T.measuring, T.measuring, T.measuring]);
  assert.deepEqual(glance(read([], true)), [T.unread, null, T.unknown, T.unknown]);
  // A host the app has no connection with is not being measured.
  for (const link of ["coming", "off"] as const)
    assert.deepEqual(glance(read([]), link), [null, null, T.unknown, T.unknown]);
  const one = answer(1_000, {}, { a: {}, b: {} });
  assert.deepEqual(glance(read([one])), [null, "2 boxes running", "20.0 of 64 GB", T.measuring]);
  const two = [one, answer(2_000, { ran: 2_000 }, { a: {} })];
  assert.deepEqual(glance(read(two)), [null, "1 box running", "20.0 of 64 GB", "2.0 of 16 cores"]);
  // A read that fails later leaves the figures and says that they are not of now.
  assert.deepEqual(glance(read(two, true)), [T.unread, null, "20.0 of 64 GB", "2.0 of 16 cores"]);
  assert.deepEqual(glance(read([answer(1_000, { uses: 60 * GB }, {})])).slice(0, 2), [T.full, T.noBoxes]);
  assert.equal(glance(read([answer(1_000, {}, null)]))[1], T.noList.title);
});
