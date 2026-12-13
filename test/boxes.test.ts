import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { boxesForProjects, boxSchema, MAX_BOXES, parseBoxList, safePreview, type Box } from "../shared/boxes";

/*
 * Invariants B1, B2 and B6 of the box overview: the box list the box command prints, and how
 * projects find their box. The seed is fixed so a run is reproducible; set FC_SEED and FC_RUNS to
 * explore further.
 */

const params = {
  seed: Number(process.env.FC_SEED ?? 20261212),
  numRuns: Number(process.env.FC_RUNS ?? 400),
};

test("B2: only https previews without credentials survive", () => {
  const kept: Array<[string, string]> = [
    ["https://example.com/box-a", "https://example.com/box-a"],
    ["https://box-a.example.com:8443/path?q=1#top", "https://box-a.example.com:8443/path?q=1#top"],
    // URL parsing lower-cases the scheme and the host; the normalized address is what is kept.
    ["HTTPS://Example.COM", "https://example.com/"],
    [" https://example.com/x ", "https://example.com/x"],
  ];
  for (const [input, expected] of kept) assert.equal(safePreview(input), expected, input);

  const refused: unknown[] = [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "http://example.com/",
    "data:text/html,<b>x</b>",
    "file:///etc/passwd",
    "wss://example.com/",
    "https://user:pw@example.com/",
    "https://user@example.com/",
    "https://:pw@example.com/",
    "https://exa mple.com/",
    "//example.com/",
    "example.com",
    "garbage",
    "",
    `https://example.com/${"a".repeat(2048)}`,
    42,
    null,
    undefined,
    {},
    ["https://example.com/"],
  ];
  for (const input of refused) assert.equal(safePreview(input), null, JSON.stringify(input));
});

test("B2: a kept preview is an https address without credentials, and checking it again keeps it", () => {
  const candidate = fc.oneof(
    fc.string(),
    fc.webUrl({ validSchemes: ["https", "http", "javascript", "data", "HTTPS"], withQueryParameters: true, withFragments: true }),
    fc
      .tuple(fc.constantFrom("https://", "HTTPS://", "https:", " https://"), fc.string(), fc.constantFrom("", "@example.com", ".example.com"))
      .map(([a, b, c]) => a + b + c),
  );
  fc.assert(
    fc.property(candidate, (input) => {
      const out = safePreview(input);
      if (out === null) return;
      const url = new URL(out);
      assert.equal(url.protocol, "https:");
      assert.equal(url.username, "");
      assert.equal(url.password, "");
      assert.ok(out.length <= 2048);
      assert.equal(safePreview(out), out);
    }),
    params,
  );
  fc.assert(
    fc.property(fc.webUrl({ validSchemes: ["https"], withQueryParameters: true, withFragments: true }), (input) => {
      fc.pre(input.length <= 2048);
      assert.notEqual(safePreview(input), null, input);
    }),
    params,
  );
});

// Entries labelled by construction: valid ones follow the contract, each invalid one breaks it in one
// known way. The label, not the parser, says what must be kept.
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const nameArb = fc.stringMatching(NAME);
const validEntryArb = fc.record({
  name: nameArb,
  state: fc.stringMatching(/^[a-z]{1,16}$/),
  imageCurrent: fc.boolean(),
  preview: fc.oneof(fc.constant(null), fc.constantFrom("https://example.com/", "https://box.example.com:8443/a?b=c")),
  role: fc.oneof(fc.constant(null), fc.constantFrom("", "web", "db", "Primary database", "\u00e9t\u00e9", "x".repeat(64), "\u65e5\u672c", "web \u2192 db")),
});
type Entry = Record<string, unknown>;
const breakers: Array<fc.Arbitrary<(e: Entry) => unknown>> = [
  fc.constantFrom("", "Upper", "-lead", "a_b", "a.b", "a".repeat(64), "a b").map((name) => (e: Entry) => ({ ...e, name })),
  fc.constantFrom(1, null, true).map((name) => (e: Entry) => ({ ...e, name })),
  fc.constantFrom("", "Running", "run-ning", "a".repeat(17), "r1").map((state) => (e: Entry) => ({ ...e, state })),
  fc.constantFrom("true", 1, null, 0).map((imageCurrent) => (e: Entry) => ({ ...e, imageCurrent })),
  fc
    .constantFrom("http://example.com/", "javascript:alert(1)", "https://u:p@example.com/", "garbage", "", 5, false)
    .map((preview) => (e: Entry) => ({ ...e, preview })),
  fc
    .constantFrom(
      "x".repeat(65),
      "a\u0000b",
      "line\nbreak",
      "tab\there",
      "a\u007fb",
      "a\u0085b",
      "a\u009fb",
      // Format characters and the line and paragraph separators: invisible, or turning the text around.
      "a\u2028b",
      "a\u2029b",
      "\u202eevil",
      "a\u2066b\u2069",
      "a\u200bb",
      "a\u00adb",
      "\ufeffweb",
      3,
      false,
    )
    .map((role) => (e: Entry) => ({ ...e, role })),
  fc.constantFrom("name", "state", "imageCurrent", "preview", "role").map((key) => (e: Entry) => {
    const { [key]: _gone, ...rest } = e;
    return rest;
  }),
  fc.constantFrom(null, "box", 7, [] as unknown[]).map((v) => () => v),
];
const labelledArb = fc.oneof(
  validEntryArb.map((e) => ({ value: e as unknown, valid: true })),
  // Extra keys are not a reason to skip an entry.
  fc.tuple(validEntryArb, fc.dictionary(fc.constantFrom("extra", "ports", "id"), fc.jsonValue())).map(([e, extra]) => ({
    value: { ...extra, ...e } as unknown,
    valid: true,
  })),
  fc.tuple(validEntryArb, fc.oneof(...breakers)).map(([e, breaker]) => ({ value: breaker(e), valid: false })),
);

const KEYS = ["imageCurrent", "name", "preview", "role", "state"];

function assertKeptAreBoxes(boxes: readonly Box[]) {
  for (const box of boxes) {
    assert.deepEqual(Object.keys(box).sort(), KEYS);
    assert.deepEqual(boxSchema.parse(box), box);
  }
}

test("B1: parsing never throws, keeps exactly the valid entries and counts the rest as skipped", () => {
  fc.assert(
    fc.property(fc.array(labelledArb, { maxLength: 30 }), (entries) => {
      const result = parseBoxList(JSON.stringify(entries.map((e) => e.value)));
      assert.ok(result.ok);
      const valid = entries.filter((e) => e.valid).map((e) => e.value as Box);
      // A name more than one valid entry claims is not guessed at: all of them are skipped.
      const claims = new Map<string, number>();
      for (const e of valid) claims.set(e.name, (claims.get(e.name) ?? 0) + 1);
      const expected = valid.filter((e) => claims.get(e.name) === 1);
      assert.deepEqual(
        result.boxes,
        // An empty role is kept as no role.
        expected.map((e) => ({ name: e.name, state: e.state, imageCurrent: e.imageCurrent, preview: e.preview, role: e.role || null })),
      );
      assert.equal(result.boxes.length + result.skipped, entries.length);
      assertKeptAreBoxes(result.boxes);
    }),
    params,
  );
});

test("B1: arbitrary output never throws; a list keeps only boxes and accounts for every entry", () => {
  const output = fc.oneof(
    fc.string(),
    fc.jsonValue().map((v) => JSON.stringify(v)),
    fc.array(fc.oneof(fc.jsonValue(), labelledArb.map((e) => e.value)), { maxLength: 20 }).map((v) => JSON.stringify(v)),
    fc.array(labelledArb.map((e) => e.value), { maxLength: 20 }).map((v) => JSON.stringify(v).slice(0, -1)),
  );
  fc.assert(
    fc.property(output, (stdout) => {
      const result = parseBoxList(stdout);
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        assert.deepEqual(result, { ok: false, reason: "output is not valid JSON" });
        return;
      }
      if (!Array.isArray(parsed)) {
        assert.deepEqual(result, { ok: false, reason: "output is not a JSON array" });
        return;
      }
      assert.ok(result.ok);
      assert.equal(result.boxes.length + result.skipped, parsed.length);
      assertKeptAreBoxes(result.boxes);
      assert.equal(new Set(result.boxes.map((b) => b.name)).size, result.boxes.length);
    }),
    params,
  );
});

test("B1: at most 1000 boxes are kept, the first ones; the rest count as skipped", () => {
  const entry = (i: number) => ({ name: `box-${i}`, state: "running", imageCurrent: true, preview: null, role: null });
  const list = [{ name: "BAD" }, ...Array.from({ length: MAX_BOXES + 5 }, (_, i) => entry(i)), "junk"];
  const result = parseBoxList(JSON.stringify(list));
  assert.ok(result.ok);
  assert.equal(MAX_BOXES, 1000);
  assert.equal(result.boxes.length, 1000);
  assert.equal(result.skipped, 7);
  assert.equal(result.boxes[0]?.name, "box-0");
  assert.equal(result.boxes.at(-1)?.name, "box-999");
});

test("B1: a name two entries claim is not guessed at; extra keys are dropped", () => {
  const box = (name: string, state: string) => ({ name, state, imageCurrent: false, preview: null, role: null });
  const result = parseBoxList(JSON.stringify([box("a", "running"), { ...box("b", "exited"), extra: 1 }, box("a", "exited")]));
  assert.deepEqual(result, { ok: true, boxes: [box("b", "exited")], skipped: 2 });
});

test("B1: an empty role means no role; the entry is kept", () => {
  const entry = { name: "web", state: "running", imageCurrent: true, preview: null, role: "" };
  assert.deepEqual(parseBoxList(JSON.stringify([entry])), { ok: true, boxes: [{ ...entry, role: null }], skipped: 0 });
});

const NAME_POOL = ["alpha", "beta", "gamma", "d-1", "0x", "e".repeat(63)];
// An empty last segment is not generated: "/srv/" + "" is the folder "srv". The examples cover "/" and "".
const BAD_SEGMENTS = ["Alpha", "a_b", "-x", "a.b", "e".repeat(64), "with space"];

test("B6: each project gets its box by folder name; shared names are ambiguous, never guessed", () => {
  const scenario = fc.record({
    boxNames: fc.uniqueArray(fc.constantFrom(...NAME_POOL), { maxLength: NAME_POOL.length }),
    projects: fc.array(
      fc.record({
        segment: fc.oneof(fc.constantFrom(...NAME_POOL), fc.constantFrom(...BAD_SEGMENTS)),
        parent: fc.constantFrom("", "/srv", "/srv/projects", "/work/code", "/Data/X_Y"),
        slashes: fc.constantFrom("", "/", "//"),
      }),
      { maxLength: 8 },
    ),
  });
  fc.assert(
    fc.property(scenario, ({ boxNames, projects }) => {
      const boxes: Box[] = boxNames.map((name, i) => ({
        name,
        state: i % 2 ? "running" : "exited",
        imageCurrent: i % 3 === 0,
        preview: null,
        role: null,
      }));
      const input = projects.map((p, i) => ({ id: `p${i}`, rootPath: `${p.parent}/${p.segment}${p.slashes}` }));
      const result = boxesForProjects(input, boxes);
      const named = projects.filter((p) => NAME_POOL.includes(p.segment));

      assert.deepEqual(
        result.projects.map((p) => p.id),
        input.map((p) => p.id),
      );
      for (const [i, p] of projects.entries()) {
        const match = result.projects[i]?.match;
        const box = boxes.find((b) => b.name === p.segment);
        if (!NAME_POOL.includes(p.segment)) assert.deepEqual(match, { kind: "noName" });
        else if (named.filter((q) => q.segment === p.segment).length > 1) assert.deepEqual(match, { kind: "ambiguous" });
        else if (box) assert.deepEqual(match, { kind: "box", box });
        else assert.deepEqual(match, { kind: "none" });
      }
      // Every box is shown once: at its one project, or among the unmatched.
      const shown = result.projects.flatMap((p) => (p.match.kind === "box" ? [p.match.box] : []));
      assert.deepEqual([...shown, ...result.unmatched].map((b) => b.name).sort(), boxNames.slice().sort());
      assert.deepEqual(
        result.unmatched,
        boxes.filter((b) => !shown.includes(b)),
      );
      // Trailing slashes do not matter.
      const trimmed = input.map((p) => ({ ...p, rootPath: p.rootPath.replace(/\/+$/, "") }));
      assert.deepEqual(boxesForProjects(trimmed, boxes), result);
    }),
    params,
  );
});

test("B6: examples of folder names", () => {
  const box: Box = { name: "web", state: "running", imageCurrent: true, preview: null, role: null };
  const result = boxesForProjects(
    [
      { id: "a", rootPath: "/srv/web/" },
      { id: "b", rootPath: "/" },
      { id: "c", rootPath: "" },
      { id: "d", rootPath: "/srv/Web" },
      { id: "e", rootPath: "/srv/api" },
    ],
    [box],
  );
  assert.deepEqual(result, {
    projects: [
      { id: "a", match: { kind: "box", box } },
      { id: "b", match: { kind: "noName" } },
      { id: "c", match: { kind: "noName" } },
      { id: "d", match: { kind: "noName" } },
      { id: "e", match: { kind: "none" } },
    ],
    unmatched: [],
  });
  const twice = boxesForProjects(
    [
      { id: "a", rootPath: "/srv/web" },
      { id: "b", rootPath: "/other/web/" },
    ],
    [box],
  );
  assert.deepEqual(twice, {
    projects: [
      { id: "a", match: { kind: "ambiguous" } },
      { id: "b", match: { kind: "ambiguous" } },
    ],
    unmatched: [box],
  });
  // A list with a name twice (not from parseBoxList, which skips such names) is not guessed at either.
  const other: Box = { ...box, state: "exited" };
  assert.deepEqual(boxesForProjects([{ id: "a", rootPath: "/srv/web" }], [box, other]), {
    projects: [{ id: "a", match: { kind: "ambiguous" } }],
    unmatched: [box, other],
  });
});
