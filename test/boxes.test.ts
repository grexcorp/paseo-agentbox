import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { MAX_PROFILES, parseProfiles, type BoxProfile } from "../shared/box-profiles";
import {
  BOX_MEMORIES,
  boxesForProjects,
  boxNameOf,
  boxSchemaFor,
  MAX_BOXES,
  MEMORY_SIZES,
  parseBoxList,
  PREVIEW_PORTS,
  previewAddress,
  PROFILE_NAME_PATTERN,
  safePreview,
  STANDARD_MEMORY,
  type Box,
} from "../shared/boxes";
import { DEFAULT_PREVIEW_BASE, previewBase } from "../shared/preview-base";
import { linearOnLongText } from "./linear-cost";
import { propertyOptions } from "./property";

/*
 * Invariants B1, B2, B6 and B21 of the box overview: the box list and the profile list the box
 * command prints, and how projects find their box. The seed is fixed so a run is reproducible; set FC_SEED and FC_RUNS to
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
  const entry = (preview: string) => ({ name: "web", state: "running", imageCurrent: true, preview, role: null });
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
/** Profile values that read as Standard: not of the profile name pattern, or not a string. */
const BAD_PROFILE = fc.constantFrom<unknown>(
  "",
  "-",
  "--json",
  "Lean",
  "-lean",
  "../x",
  "a b",
  "a".repeat(33),
  "lean\n",
  "le\u200ban",
  "\u202elean",
  5,
  true,
  ["lean"],
  { name: "lean" },
);
/** Memory values that read as Standard: Standard itself, unknown sizes, or not a string. */
const BAD_MEMORY = fc.constantFrom<unknown>("6g", "6G", "4G", "2g", "12g", "4", "4gb", " 4g", "", 4, 8, true, ["8g"]);
const profileOf = (value: unknown): string | null =>
  typeof value === "string" && PROFILE_NAME_PATTERN.test(value) ? value : null;
const memoryOf = (value: unknown): string | null =>
  (BOX_MEMORIES as readonly unknown[]).includes(value) ? (value as string) : null;
const nameArb = fc.stringMatching(NAME);
const validEntryArb = fc.record(
  {
    name: nameArb,
    state: fc.stringMatching(/^[a-z]{1,16}$/),
    imageCurrent: fc.boolean(),
    preview: fc.oneof(fc.constant(null), fc.constantFrom("https://example.com/", "https://box.example.com:8443/a?b=c")),
    role: fc.oneof(
      fc.constant(null),
      fc.constantFrom(
        "",
        "web",
        "db",
        "Primary database",
        "\u00e9t\u00e9",
        "x".repeat(64),
        "\u65e5\u672c",
        "web \u2192 db",
      ),
    ),
    // Older box commands print neither field; any value is taken, a bad one reads as Standard (null).
    profile: fc.oneof(fc.constant(null), fc.stringMatching(PROFILE_NAME_PATTERN), BAD_PROFILE),
    memory: fc.oneof(fc.constant(null), fc.constantFrom(...MEMORY_SIZES), BAD_MEMORY),
  },
  { requiredKeys: ["name", "state", "imageCurrent", "preview", "role"] },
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
      // Half of a surrogate pair alone: not text.
      "a\ud800b",
      "web\udfff",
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

const KEYS = ["imageCurrent", "memory", "name", "preview", "profile", "role", "state"];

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
        // An empty role is kept as no role.
        expected.map((e) => ({
          name: e.name,
          state: e.state,
          imageCurrent: e.imageCurrent,
          preview: e.preview,
          role: e.role || null,
          profile: profileOf(e.profile),
          memory: memoryOf(e.memory),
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
    role: null,
    profile: null,
    memory: null,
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
    role: null,
    profile: "lean",
    memory: "8g",
  });
  const result = parseBoxList(
    JSON.stringify([box("a", "running"), { ...box("b", "exited"), extra: 1 }, box("a", "exited")]),
    DEFAULT_PREVIEW_BASE,
  );
  assert.deepEqual(result, { ok: true, boxes: [box("b", "exited")], skipped: 2 });
});

test("B1: an empty role means no role; the entry is kept", () => {
  const entry = { name: "web", state: "running", imageCurrent: true, preview: null, role: "" };
  assert.deepEqual(parseBoxList(JSON.stringify([entry]), DEFAULT_PREVIEW_BASE), {
    ok: true,
    boxes: [{ ...entry, role: null, profile: null, memory: null }],
    skipped: 0,
  });
});

test("B1: a missing, bad or unknown profile or memory reads as Standard (null) and never skips the entry", () => {
  const entry = { name: "web", state: "running", imageCurrent: true, preview: null, role: null };
  const read = (fields: object) => {
    const result = parseBoxList(JSON.stringify([{ ...entry, ...fields }]), DEFAULT_PREVIEW_BASE);
    assert.ok(result.ok && result.skipped === 0 && result.boxes.length === 1, JSON.stringify(fields));
    const [box] = result.boxes;
    return [box!.profile, box!.memory];
  };
  assert.deepEqual(read({}), [null, null]);
  assert.deepEqual(read({ profile: "lean", memory: "4g" }), ["lean", "4g"]);
  assert.deepEqual(read({ profile: "web-2", memory: "8g" }), ["web-2", "8g"]);
  assert.deepEqual(read({ profile: "0", memory: "10g" }), ["0", "10g"]);
  assert.deepEqual(read({ profile: "a".repeat(32) }), ["a".repeat(32), null]);
  assert.deepEqual(read({ profile: null, memory: null }), [null, null]);
  // Standard memory is null, not "6g": a box command that prints it reads as Standard.
  assert.deepEqual(read({ memory: STANDARD_MEMORY }), [null, null]);
  for (const profile of [
    "",
    "-",
    "--json",
    "Lean",
    "../x",
    "a".repeat(33),
    "lean\u202e",
    "le\u200ban",
    "le an",
    "lean\n",
    7,
    false,
    {},
    ["lean"],
  ]) {
    assert.deepEqual(read({ profile }), [null, null], JSON.stringify(profile));
  }
  for (const memory of ["6g", "4G", "4", "2g", "16g", "8g ", 8, true, {}, ["8g"]]) {
    assert.deepEqual(read({ memory }), [null, null], JSON.stringify(memory));
  }
});

test("B1: the profile pattern and the memory choices are the documented ones", () => {
  assert.equal(PROFILE_NAME_PATTERN.source, "^[a-z0-9][a-z0-9-]{0,31}$");
  assert.deepEqual(MEMORY_SIZES, ["4g", "6g", "8g", "10g"]);
  assert.equal(STANDARD_MEMORY, "6g");
  assert.deepEqual(BOX_MEMORIES, ["4g", "8g", "10g"]);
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
        profile: null,
        memory: null,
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
    role: null,
    profile: null,
    memory: null,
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

// ---- The profile list (`profiles --json`) ---------------------------------------------------------

const PROFILE_KEYS = ["about", "name", "title"];
const CONTROL_CHARS = [
  "\ud800",
  "\udfff",
  "\u0000",
  "\n",
  "\r",
  "\t",
  "\u007f",
  "\u0085",
  "​",
  "‎",
  "‮",
  "⁦",
  "⁩",
  "­",
  "﻿",
  " ",
  " ",
];
/** Characters as the profile list counts them: code points, so an emoji of one code point is one, not two code units. */
const chars = (text: string) => [...text].length;
/** Text without control or format characters or half a surrogate pair, of `min` to `max` characters. */
const textArb = (min: number, max: number) =>
  fc
    .oneof(fc.string({ minLength: min, maxLength: max }), fc.string({ unit: "binary", minLength: min, maxLength: max }))
    .filter((t) => chars(t) >= min && chars(t) <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(t));
const validProfileArb = fc.record({
  name: fc.oneof(
    fc.stringMatching(PROFILE_NAME_PATTERN),
    fc.constantFrom("lean", "web", "data-science", "0", "a".repeat(32)),
  ),
  title: fc.oneof(
    textArb(1, 40).filter((t) => t.trim() !== ""),
    fc.constantFrom("Lean", "Web", "T".repeat(40), "Été", "日本", "\u{1F600}".repeat(40)),
  ),
  about: fc.oneof(
    textArb(0, 200),
    fc.constantFrom("", "Fewer tools, faster start.", "a".repeat(200), "\u{1D49C}".repeat(200)),
  ),
});
type ProfileEntry = Record<string, unknown>;
const profileBreakers: Array<fc.Arbitrary<(e: ProfileEntry) => unknown>> = [
  fc
    .constantFrom<unknown>(
      "",
      "-",
      "--json",
      "-lean",
      "Lean",
      "LEAN",
      "../x",
      "a/b",
      "a b",
      "a_b",
      "a.b",
      "a".repeat(33),
      "le​an",
      "‮lean",
      "lean\n",
      1,
      null,
      true,
    )
    .map((name) => (e: ProfileEntry) => ({ ...e, name })),
  fc.tuple(fc.constantFrom(...CONTROL_CHARS), fc.nat(5)).map(([c, at]) => (e: ProfileEntry) => ({
    ...e,
    title: `${String(e.title).slice(0, at)}${c}${String(e.title).slice(at)}`.slice(0, 40),
  })),
  fc
    .constantFrom<unknown>("", " ", "\u00a0\u3000", "T".repeat(41), "\u{1F600}".repeat(41), 4, null, false, ["Lean"])
    .map((title) => (e: ProfileEntry) => ({ ...e, title })),
  fc.tuple(fc.constantFrom(...CONTROL_CHARS), fc.nat(5)).map(([c, at]) => (e: ProfileEntry) => ({
    ...e,
    about: `${String(e.about).slice(0, at)}${c}${String(e.about).slice(at)}`.slice(0, 200),
  })),
  fc
    .constantFrom<unknown>("a".repeat(201), "\u{1D49C}".repeat(201), 0, null, true, { text: "x" })
    .map((about) => (e: ProfileEntry) => ({ ...e, about })),
  fc.constantFrom("name", "title", "about").map((key) => (e: ProfileEntry) => {
    const { [key]: _gone, ...rest } = e;
    return rest;
  }),
  fc.constantFrom<unknown>(null, "lean", 7, [] as unknown[], ["lean", "Lean", ""]).map((v) => () => v),
];
const labelledProfileArb = fc.oneof(
  validProfileArb.map((e) => ({ value: e as unknown, valid: true })),
  // Extra keys are dropped, not a reason to skip the entry.
  fc
    .tuple(validProfileArb, fc.dictionary(fc.constantFrom("extra", "memory", "id", "default"), fc.jsonValue()))
    .map(([e, extra]) => ({
      value: { ...extra, ...e } as unknown,
      valid: true,
    })),
  fc.tuple(validProfileArb, fc.oneof(...profileBreakers)).map(([e, breaker]) => ({ value: breaker(e), valid: false })),
);

function assertKeptAreProfiles(profiles: readonly BoxProfile[]) {
  assert.ok(profiles.length <= MAX_PROFILES);
  assert.equal(new Set(profiles.map((p) => p.name)).size, profiles.length);
  for (const profile of profiles) {
    assert.deepEqual(Object.keys(profile).sort(), PROFILE_KEYS);
    assert.match(profile.name, PROFILE_NAME_PATTERN);
    assert.ok(profile.title.trim() !== "" && chars(profile.title) <= 40);
    assert.ok(chars(profile.about) <= 200);
    assert.doesNotMatch(profile.title + profile.about, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u);
  }
}

const OVER = { ok: false, reason: "output has more than 50 entries" };

test("B21: reading the profiles never throws, keeps exactly the valid entries of a name given once, and refuses more than 50 entries as a whole", () => {
  fc.assert(
    fc.property(fc.array(labelledProfileArb, { maxLength: 60 }), (entries) => {
      const result = parseProfiles(JSON.stringify(entries.map((e) => e.value)));
      if (entries.length > MAX_PROFILES) {
        assert.deepEqual(result, OVER);
        return;
      }
      assert.ok(result.ok);
      const valid = entries.filter((e) => e.valid).map((e) => e.value as BoxProfile);
      const claims = new Map<string, number>();
      for (const e of valid) claims.set(e.name, (claims.get(e.name) ?? 0) + 1);
      assert.deepEqual(
        result.profiles,
        valid.filter((e) => claims.get(e.name) === 1).map((e) => ({ name: e.name, title: e.title, about: e.about })),
      );
      assert.equal(result.profiles.length + result.skipped, entries.length);
      assertKeptAreProfiles(result.profiles);
    }),
    params,
  );
});

test("B21: arbitrary output never throws; a profile list holds only valid profiles, each name once, at most 50", () => {
  const output = fc.oneof(
    fc.string(),
    fc.jsonValue().map((v) => JSON.stringify(v)),
    fc
      .array(
        fc.oneof(
          fc.jsonValue(),
          labelledProfileArb.map((e) => e.value),
        ),
        { maxLength: 60 },
      )
      .map((v) => JSON.stringify(v)),
    fc
      .array(
        labelledProfileArb.map((e) => e.value),
        { maxLength: 20 },
      )
      .map((v) => JSON.stringify(v).slice(0, -1)),
  );
  fc.assert(
    fc.property(output, (stdout) => {
      const result = parseProfiles(stdout);
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        assert.deepEqual(result, { ok: false, reason: "output is not valid JSON" });
        return;
      }
      if (!Array.isArray(parsed)) assert.deepEqual(result, { ok: false, reason: "output is not a JSON array" });
      else if (parsed.length > MAX_PROFILES) assert.deepEqual(result, OVER);
      else {
        assert.ok(result.ok);
        assert.equal(result.profiles.length + result.skipped, parsed.length);
        assertKeptAreProfiles(result.profiles);
      }
    }),
    params,
  );
});

test("B21: examples: names, titles and texts that could mislead are skipped; extra keys dropped; a name given twice skipped", () => {
  const lean = { name: "lean", title: "Lean", about: "Fewer tools, faster start." };
  const read = (entries: unknown[]) => parseProfiles(JSON.stringify(entries));
  assert.equal(MAX_PROFILES, 50);
  assert.deepEqual(read([]), { ok: true, profiles: [], skipped: 0 });
  assert.deepEqual(read([lean, { ...lean, name: "web", title: "Web", about: "", default: true }]), {
    ok: true,
    profiles: [lean, { name: "web", title: "Web", about: "" }],
    skipped: 0,
  });
  const longest = { ...lean, title: "T".repeat(40), about: "a".repeat(200) };
  assert.deepEqual(read([longest]), { ok: true, profiles: [longest], skipped: 0 });
  // Characters are code points: 40 emoji make a title (80 code units), 200 astral letters an about.
  const astral = { ...lean, title: "\u{1F600}".repeat(40), about: "\u{1D49C}".repeat(200) };
  assert.deepEqual(read([astral]), { ok: true, profiles: [astral], skipped: 0 });
  assert.deepEqual(read([{ ...astral, title: "\u{1F600}".repeat(41) }]), { ok: true, profiles: [], skipped: 1 });
  assert.deepEqual(read([{ ...astral, about: "\u{1D49C}".repeat(201) }]), { ok: true, profiles: [], skipped: 1 });
  const skipped: unknown[] = [
    ...[
      "-",
      "--json",
      "-lean",
      "none ",
      "../x",
      "a/b",
      "Lean",
      "LEAN",
      "",
      "a".repeat(33),
      "le​an",
      "‮lean",
      "lean\n",
    ].map((name) => ({ ...lean, name })),
    ...[
      "",
      "T".repeat(41),
      "Le‮an",
      "Le⁦an⁩",
      "Le​an",
      "Lean\nRun this",
      "Lean ",
      "Lean\u0000",
      "­Lean",
      " ",
      "   ",
    ].map((title) => ({ ...lean, title })),
    ...["a".repeat(201), "line\nbreak", "tab\there", "‮evil", "a​b", "a\u0085b"].map((about) => ({ ...lean, about })),
    { name: "lean", title: "Lean" },
    { name: "lean", about: "" },
    { title: "Lean", about: "" },
    { ...lean, title: null },
    { ...lean, about: null },
    "lean",
    null,
    ["lean", "Lean", ""],
  ];
  for (const entry of skipped)
    assert.deepEqual(read([entry]), { ok: true, profiles: [], skipped: 1 }, JSON.stringify(entry));
  // A name given twice is not guessed at: every entry with it is skipped, also when one is invalid elsewhere.
  assert.deepEqual(read([lean, { name: "web", title: "Web", about: "" }, { ...lean, title: "Other" }]), {
    ok: true,
    profiles: [{ name: "web", title: "Web", about: "" }],
    skipped: 2,
  });
  assert.deepEqual(read([lean, { ...lean, title: "" }]), { ok: true, profiles: [lean], skipped: 1 });
  // 50 entries are read; 51 are refused as a whole, valid or not.
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `p${i}`, title: `P ${i}`, about: "" }));
  const fifty = read(many(50));
  assert.ok(fifty.ok && fifty.profiles.length === 50);
  assert.deepEqual(read(many(51)), OVER);
  assert.deepEqual(read([...many(50), "junk"]), OVER);
  for (const [stdout, reason] of [
    ["", "output is not valid JSON"],
    ["[", "output is not valid JSON"],
    ["BOX-OUTPUT-MARKER-5c1e", "output is not valid JSON"],
    ['{"name":"lean"}', "output is not a JSON array"],
    ["null", "output is not a JSON array"],
    ['"lean"', "output is not a JSON array"],
  ]) {
    assert.deepEqual(parseProfiles(stdout!), { ok: false, reason }, stdout);
  }
});

test("B21: a list of 1,000,000 entries is refused at about the cost of reading its JSON, before any entry is checked", () => {
  // Entries that are quick to read (2 MB of JSON) but not to refuse one by one: checking each costs
  // hundreds of times as much as reading them all.
  const stdout = JSON.stringify(new Array<number>(1_000_000).fill(0));
  assert.deepEqual(parseProfiles(stdout), OVER);
  const timed = (run: () => unknown) => {
    const started = performance.now();
    run();
    return performance.now() - started;
  };
  // Timed in turn and at their best of five, so a busy machine slows both alike.
  let [json, ms] = [Infinity, Infinity];
  for (let i = 0; i < 5; i++) {
    json = Math.min(
      json,
      timed(() => JSON.parse(stdout)),
    );
    ms = Math.min(
      ms,
      timed(() => parseProfiles(stdout)),
    );
    // Checked entry by entry for sure: no need to time it again.
    if (ms > 10 * json + 1000) break;
  }
  assert.ok(ms <= 2 * json + 20, `refused in ${ms.toFixed(0)} ms, reading the JSON took ${json.toFixed(0)} ms`);
});
