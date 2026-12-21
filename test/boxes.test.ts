import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  boxesForProjects,
  boxNameOf,
  boxSchemaFor,
  MAX_BOXES,
  parseBoxList,
  PREVIEW_PORTS,
  previewAddress,
  safePreview,
  type Box,
} from "../shared/boxes";
import { DEFAULT_PREVIEW_BASE, previewBase } from "../shared/preview-base";
import { linearOnLongText } from "./linear-cost";
import { propertyOptions } from "./property";

/*
 * Invariants B1, B2 and B6 of the box overview: the box list read from Podman's containers, and how projects find
 * their box. The seed is fixed so a run is reproducible; set FC_SEED and FC_RUNS to
 * explore further.
 */

const params = propertyOptions({ seed: 20261212, numRuns: 400 });

test("B2: only https previews without credentials and a built-in box's loopback preview survive", () => {
  const kept: Array<[string, string]> = [
    ["https://example.com/box-a", "https://example.com/box-a"],
    ["https://box-a.example.com:8443/path?q=1#top", "https://box-a.example.com:8443/path?q=1#top"],
    // URL parsing lower-cases the scheme and the host; the normalized address is what is kept.
    ["HTTPS://Example.COM", "https://example.com/"],
    [" https://example.com/x ", "https://example.com/x"],
    // The one http exception: 127.0.0.1 on a port of PREVIEW_PORTS, at its root, written as URL parsing writes it.
    ["http://127.0.0.1:47100", "http://127.0.0.1:47100/"],
    ["http://127.0.0.1:47199/", "http://127.0.0.1:47199/"],
    ["HTTP://127.0.0.1:47150", "http://127.0.0.1:47150/"],
  ];
  for (const [input, expected] of kept) assert.equal(safePreview(input, DEFAULT_PREVIEW_BASE), expected, input);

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
    // http: anything but 127.0.0.1 on a preview port at its root.
    "http://127.0.0.1:47099/",
    "http://127.0.0.1:47200/",
    "http://127.0.0.1/",
    "http://127.0.0.1:80/",
    "http://127.0.0.2:47100/",
    "http://localhost:47100/",
    "http://LOCALHOST:47100/",
    "http://[::1]:47100/",
    "http://[::ffff:127.0.0.1]:47100/",
    "http://0.0.0.0:47100/",
    "http://example.com:47100/",
    "http://127.0.0.1.example.com:47100/",
    "http://127.0.0.1:47100/x",
    "http://127.0.0.1:47100/?",
    "http://127.0.0.1:47100/?q=1",
    "http://127.0.0.1:47100/#",
    "http://127.0.0.1:47100/#top",
    "http://u:p@127.0.0.1:47100/",
    "http://u@127.0.0.1:47100/",
    "http://:p@127.0.0.1:47100/",
    "ws://127.0.0.1:47100/",
  ];
  for (const input of refused) assert.equal(safePreview(input, DEFAULT_PREVIEW_BASE), null, JSON.stringify(input));
});

test("B2: an http preview survives only as 127.0.0.1 on a preview port at its root, whatever host, port, path or user it names", () => {
  const host = fc.oneof(
    fc.constantFrom(
      "127.0.0.1",
      "127.0.0.2",
      "127.1",
      "0x7f.0.0.1",
      "2130706433",
      "0.0.0.0",
      "localhost",
      "LocalHost",
      "[::1]",
      "[::ffff:127.0.0.1]",
      "[::]",
      "example.com",
      "127.0.0.1.example.com",
    ),
    fc.domain(),
    fc.ipV4(),
    fc.ipV6().map((ip) => `[${ip}]`),
  );
  const port = fc.oneof(
    fc.integer({ min: PREVIEW_PORTS.first - 2, max: PREVIEW_PORTS.last + 2 }),
    fc.integer({ min: 0, max: 65535 }),
  );
  const user = fc.constantFrom("", "u@", "u:p@", ":p@", "127.0.0.1@");
  const tail = fc.oneof(
    fc.constantFrom("", "/", "/x", "/?", "/?q=1", "/#", "/#top", "//", "/./", "/%2e/", "/a/../"),
    fc.webPath(),
    fc.string(),
  );
  const scheme = fc.constantFrom("http://", "HTTP://", "Http://");
  fc.assert(
    fc.property(scheme, user, host, port, tail, (s, u, h, p, t) => {
      const out = safePreview(`${s}${u}${h}:${p}${t}`, DEFAULT_PREVIEW_BASE);
      if (out === null || out.startsWith("https:")) return;
      const url = new URL(out);
      assert.equal(url.hostname, "127.0.0.1", out);
      const kept = Number(url.port);
      assert.ok(kept >= PREVIEW_PORTS.first && kept <= PREVIEW_PORTS.last, out);
      assert.equal(out, `http://127.0.0.1:${kept}/`);
      assert.equal(safePreview(out, DEFAULT_PREVIEW_BASE), out);
    }),
    params,
  );
  // Every preview port's address is kept as it is, and is the one previewAddress gives; no other port has one.
  for (let p = PREVIEW_PORTS.first - 1; p <= PREVIEW_PORTS.last + 1; p++) {
    const inRange = p >= PREVIEW_PORTS.first && p <= PREVIEW_PORTS.last;
    assert.equal(
      safePreview(`http://127.0.0.1:${p}/`, DEFAULT_PREVIEW_BASE),
      inRange ? `http://127.0.0.1:${p}/` : null,
      String(p),
    );
    assert.equal(previewAddress(DEFAULT_PREVIEW_BASE, p), inRange ? `http://127.0.0.1:${p}/` : null, String(p));
  }
  for (const bad of [NaN, 47100.5, -47100, Infinity])
    assert.equal(previewAddress(DEFAULT_PREVIEW_BASE, bad), null, String(bad));
  assert.deepEqual(PREVIEW_PORTS, { first: 47100, last: 47199 });
  assert.ok(Object.isFrozen(PREVIEW_PORTS));
});

test("B2: a kept preview is an https address without credentials or a loopback preview, and checking it again keeps it", () => {
  const candidate = fc.oneof(
    fc.string(),
    fc.webUrl({
      validSchemes: ["https", "http", "javascript", "data", "HTTPS"],
      withQueryParameters: true,
      withFragments: true,
    }),
    fc
      .tuple(
        fc.constantFrom("https://", "HTTPS://", "https:", " https://"),
        fc.string(),
        fc.constantFrom("", "@example.com", ".example.com"),
      )
      .map(([a, b, c]) => a + b + c),
  );
  fc.assert(
    fc.property(candidate, (input) => {
      const out = safePreview(input, DEFAULT_PREVIEW_BASE);
      if (out === null) return;
      const url = new URL(out);
      if (url.protocol === "http:") {
        assert.match(out, /^http:\/\/127\.0\.0\.1:471\d\d\/$/);
        assert.equal(safePreview(out, DEFAULT_PREVIEW_BASE), out);
        return;
      }
      assert.equal(url.protocol, "https:");
      assert.equal(url.username, "");
      assert.equal(url.password, "");
      assert.ok(out.length <= 2048);
      assert.equal(safePreview(out, DEFAULT_PREVIEW_BASE), out);
    }),
    params,
  );
  fc.assert(
    fc.property(fc.webUrl({ validSchemes: ["https"], withQueryParameters: true, withFragments: true }), (input) => {
      fc.pre(input.length <= 2048);
      assert.notEqual(safePreview(input, DEFAULT_PREVIEW_BASE), null, input);
    }),
    params,
  );
});

test("B2 B91: a preview base is http or https and a host of letters, digits, dots and hyphens, nothing more", () => {
  const kept = [
    "http://127.0.0.1",
    "http://192.0.2.10",
    "https://box.example.com",
    "http://server-a",
    "https://preview.server-a.example.com",
    "http://xn--bcher-kva.example",
    `http://${"a".repeat(63)}`,
  ];
  for (const value of kept) assert.equal(previewBase(value), value, value);
  const refused: unknown[] = [
    undefined,
    null,
    47100,
    "",
    "127.0.0.1",
    "box.example.com",
    "ftp://box.example.com",
    "HTTP://box.example.com",
    "http://Box.example.com",
    "http://box.example.com/",
    "http://box.example.com/preview",
    "http://box.example.com:8080",
    "http://user@box.example.com",
    "http://user:pw@box.example.com",
    "http://box.example.com?x",
    "http://box.example.com#x",
    "http://box.example.com.",
    "http://.example.com",
    "http://-box.example.com",
    "http://box-.example.com",
    "http://box..example.com",
    "http://box_a.example.com",
    "http://[::1]",
    "http://localhost ",
    " http://localhost",
    "http://localhost\n",
    `http://${"a".repeat(64)}`,
    `http://${Array.from({ length: 64 }, () => "abc").join(".")}`,
    // URL parsing writes these as another address than they spell: refused, so the base is what is checked.
    "http://0x7f.1",
    "http://127.1",
    "http://2130706433",
    "http://127.0.0.010",
    "http://256.0.0.1",
  ];
  for (const value of refused) assert.equal(previewBase(value), null, JSON.stringify(value));
  fc.assert(
    fc.property(
      fc.oneof(
        fc.string(),
        fc.webUrl(),
        fc.domain().map((d) => `http://${d}`),
      ),
      (value) => {
        const base = previewBase(value);
        if (base === null) return;
        const url = new URL(`${base}:${PREVIEW_PORTS.first}/`);
        assert.ok(url.protocol === "http:" || url.protocol === "https:", base);
        assert.equal(`${url.protocol}//${url.hostname}`, base);
        assert.equal(url.username + url.password + url.search + url.hash, "");
      },
    ),
    params,
  );
});

test("B2 B91: with a base set, an http preview survives only as exactly <base>:<port>/, and the loopback preview no more", () => {
  const base = previewBase("http://server-a.example.com");
  assert.ok(base);
  for (let p = PREVIEW_PORTS.first - 1; p <= PREVIEW_PORTS.last + 1; p++) {
    const inRange = p >= PREVIEW_PORTS.first && p <= PREVIEW_PORTS.last;
    const address = `http://server-a.example.com:${p}/`;
    assert.equal(previewAddress(base, p), inRange ? address : null, String(p));
    assert.equal(safePreview(address, base), inRange ? address : null, String(p));
    assert.equal(safePreview(`http://127.0.0.1:${p}/`, base), null, String(p));
  }
  for (const other of [
    "http://SERVER-A.example.com:47100",
    "http://server-a.example.com:47100/x",
    "http://u@server-a.example.com:47100/",
    "http://server-a.example.com.:47100/",
    "http://server-b.example.com:47100/",
    "http://a.server-a.example.com:47100/",
  ]) {
    const out = safePreview(other, base);
    assert.ok(out === null || out === "http://server-a.example.com:47100/", other);
  }
  // An https base gives an https address, which every base keeps as an https preview.
  const tls = previewBase("https://box.example.com");
  assert.ok(tls);
  assert.equal(previewAddress(tls, 47100), "https://box.example.com:47100/");
  assert.equal(safePreview("https://box.example.com:47100/", tls), "https://box.example.com:47100/");
  assert.equal(safePreview("http://box.example.com:47100/", tls), null);
  assert.equal(safePreview("http://127.0.0.1:47100/", tls), null);
});

test("B1 B91: the box list keeps an http preview only at the base it is read with, and skips the entry otherwise", () => {
  const base = previewBase("http://192.0.2.10");
  assert.ok(base);
  const entry = (preview: string) => ({ name: "web", state: "running", imageCurrent: true, preview });
  const at = parseBoxList(JSON.stringify([entry("http://192.0.2.10:47100")]), base);
  assert.ok(at.ok);
  assert.equal(at.boxes[0]?.preview, "http://192.0.2.10:47100/");
  assert.deepEqual(parseBoxList(JSON.stringify([entry("http://127.0.0.1:47100/")]), base), {
    ok: true,
    boxes: [],
    skipped: 1,
  });
});

// Entries labelled by construction: valid ones follow the contract, each invalid one breaks it in one
// known way. The label, not the parser, says what must be kept.
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const nameArb = fc.stringMatching(NAME);
const validEntryArb = fc.record(
  {
    name: nameArb,
    state: fc.stringMatching(/^[a-z]{1,16}$/),
    imageCurrent: fc.boolean(),
    preview: fc.oneof(fc.constant(null), fc.constantFrom("https://example.com/", "https://box.example.com:8443/a?b=c")),
  },
  { requiredKeys: ["name", "state", "imageCurrent", "preview"] },
);
type Entry = Record<string, unknown>;
const breakers: Array<fc.Arbitrary<(e: Entry) => unknown>> = [
  fc
    .constantFrom("", "Upper", "-lead", "a_b", "a.b", "a".repeat(64), "a b")
    .map((name) => (e: Entry) => ({ ...e, name })),
  fc.constantFrom(1, null, true).map((name) => (e: Entry) => ({ ...e, name })),
  fc.constantFrom("", "Running", "run-ning", "a".repeat(17), "r1").map((state) => (e: Entry) => ({ ...e, state })),
  fc.constantFrom("true", 1, null, 0).map((imageCurrent) => (e: Entry) => ({ ...e, imageCurrent })),
  fc
    .constantFrom("http://example.com/", "javascript:alert(1)", "https://u:p@example.com/", "garbage", "", 5, false)
    .map((preview) => (e: Entry) => ({ ...e, preview })),
  fc.constantFrom("name", "state", "imageCurrent", "preview").map((key) => (e: Entry) => {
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

const KEYS = ["imageCurrent", "name", "preview", "state"];

function assertKeptAreBoxes(boxes: readonly Box[]) {
  for (const box of boxes) {
    assert.deepEqual(Object.keys(box).sort(), KEYS);
    assert.deepEqual(boxSchemaFor(DEFAULT_PREVIEW_BASE).parse(box), box);
  }
}

test("B1: parsing never throws, keeps exactly the valid entries and counts the rest as skipped", () => {
  fc.assert(
    fc.property(fc.array(labelledArb, { maxLength: 30 }), (entries) => {
      const result = parseBoxList(JSON.stringify(entries.map((e) => e.value)), DEFAULT_PREVIEW_BASE);
      assert.ok(result.ok);
      const valid = entries.filter((e) => e.valid).map((e) => e.value as Box & Entry);
      // A name more than one valid entry claims is not guessed at: all of them are skipped.
      const claims = new Map<string, number>();
      for (const e of valid) claims.set(e.name, (claims.get(e.name) ?? 0) + 1);
      const expected = valid.filter((e) => claims.get(e.name) === 1);
      assert.deepEqual(
        result.boxes,
        expected.map((e) => ({
          name: e.name,
          state: e.state,
          imageCurrent: e.imageCurrent,
          preview: e.preview,
        })),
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
    fc
      .array(
        fc.oneof(
          fc.jsonValue(),
          labelledArb.map((e) => e.value),
        ),
        { maxLength: 20 },
      )
      .map((v) => JSON.stringify(v)),
    fc
      .array(
        labelledArb.map((e) => e.value),
        { maxLength: 20 },
      )
      .map((v) => JSON.stringify(v).slice(0, -1)),
  );
  fc.assert(
    fc.property(output, (stdout) => {
      const result = parseBoxList(stdout, DEFAULT_PREVIEW_BASE);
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
  const entry = (i: number) => ({
    name: `box-${i}`,
    state: "running",
    imageCurrent: true,
    preview: null,
  });
  const list = [{ name: "BAD" }, ...Array.from({ length: MAX_BOXES + 5 }, (_, i) => entry(i)), "junk"];
  const result = parseBoxList(JSON.stringify(list), DEFAULT_PREVIEW_BASE);
  assert.ok(result.ok);
  assert.equal(MAX_BOXES, 1000);
  assert.equal(result.boxes.length, 1000);
  assert.equal(result.skipped, 7);
  assert.equal(result.boxes[0]?.name, "box-0");
  assert.equal(result.boxes.at(-1)?.name, "box-999");
});

test("B1: a name two entries claim is not guessed at; extra keys are dropped", () => {
  const box = (name: string, state: string) => ({
    name,
    state,
    imageCurrent: false,
    preview: null,
  });
  const result = parseBoxList(
    JSON.stringify([box("a", "running"), { ...box("b", "exited"), extra: 1 }, box("a", "exited")]),
    DEFAULT_PREVIEW_BASE,
  );
  assert.deepEqual(result, { ok: true, boxes: [box("b", "exited")], skipped: 2 });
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
        else if (named.filter((q) => q.segment === p.segment).length > 1)
          assert.deepEqual(match, { kind: "ambiguous" });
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
  const box: Box = {
    name: "web",
    state: "running",
    imageCurrent: true,
    preview: null,
  };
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

// docs/classes/more-than-linear-work.md: a project's folder comes from Paseo, so its trailing slashes are dropped at a
// cost linear in it.
// Input shapes of the B6 cost test (docs/classes/more-than-linear-work.md): a text, no list, so only its runs apply:
// a run of slashes before a last name, and one at the end with nothing after it, so the trailing run is found last.
// Shared keys, duplicates and chains do not apply: the folder is one text with no lookup.
test("B6: a folder from Paseo is read at a cost linear in it: up to 1e6 slashes", () => {
  linearOnLongText("boxNameOf", (n) => `/srv/web${"/".repeat(n)}x`, boxNameOf, 200);
  linearOnLongText("boxNameOf at the end", (n) => `/srv/web${"/".repeat(n)}`, boxNameOf, 50);
  assert.equal(boxNameOf(`/srv/web${"/".repeat(1_000)}`), "web");
});
