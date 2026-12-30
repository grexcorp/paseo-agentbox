import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  boxesForProjects,
  boxNameOf,
  boxSchemaFor,
  MAX_BOXES,
  BOX_NAME_PATTERN,
  PREVIEW_PORTS,
  previewAddress,
  previewsOf,
  previewsSafe,
  safePreview,
  type Box,
} from "../shared/boxes";
import {
  isPreviewPort,
  MORE_PREVIEW_PORTS,
  OLDER_PREVIEW_PORTS,
  previewPorts,
  previewSlot,
  PREVIEWS_MAX,
} from "../shared/box-record";
import { DEFAULT_PREVIEW_BASE, previewBase } from "../shared/preview-base";
import {
  BOX_LABEL,
  asideName,
  boxListFromPodman,
  containerName,
  MORE_PREVIEW_PORTS_LABEL,
  PREVIEW_PORT_LABEL,
} from "../server/podman-boxes";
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
    fc.integer({ min: OLDER_PREVIEW_PORTS.first - 2, max: OLDER_PREVIEW_PORTS.last + 2 }),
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
      assert.ok(isPreviewPort(kept), out);
      assert.equal(out, `http://127.0.0.1:${kept}/`);
      assert.equal(safePreview(out, DEFAULT_PREVIEW_BASE), out);
    }),
    params,
  );
  // Every preview port's address is kept as it is, and is the one previewAddress gives; no other port has one.
  for (let p = 27_000; p <= 48_000; p++) {
    const address = isPreviewPort(p) ? `http://127.0.0.1:${p}/` : null;
    assert.equal(safePreview(`http://127.0.0.1:${p}/`, DEFAULT_PREVIEW_BASE), address, String(p));
    assert.equal(previewAddress(DEFAULT_PREVIEW_BASE, p), address, String(p));
  }
  for (const bad of [NaN, 47100.5, -47100, Infinity])
    assert.equal(previewAddress(DEFAULT_PREVIEW_BASE, bad), null, String(bad));
  for (const range of [PREVIEW_PORTS, OLDER_PREVIEW_PORTS, MORE_PREVIEW_PORTS]) assert.ok(Object.isFrozen(range));
});

test("B197 B2: every box's preview ports are its first and the four that follow from it, no two boxes share one, also one of the older range beside a new one, and each has an address", () => {
  const owner = new Map<number, number>();
  for (const { first: from, last } of [PREVIEW_PORTS, OLDER_PREVIEW_PORTS])
    for (let first = from; first <= last; first++) {
      // Two boxes never have one slot (`BuiltInBoxes.port`), so ports of one slot are no two boxes'.
      const slot = previewSlot(first);
      const all = previewPorts(first, PREVIEWS_MAX);
      assert.equal(all[0], first);
      for (let count = 1; count <= PREVIEWS_MAX; count++)
        assert.deepEqual(previewPorts(first, count), all.slice(0, count), "fewer are the same ones");
      for (const port of all) {
        assert.equal(owner.get(port) ?? slot, slot, `${port} is of slot ${owner.get(port)} and of ${first}'s`);
        owner.set(port, slot);
        const address = `http://127.0.0.1:${port}/`;
        assert.deepEqual(
          [previewAddress(DEFAULT_PREVIEW_BASE, port), safePreview(address, DEFAULT_PREVIEW_BASE)],
          [address, address],
        );
      }
    }
  // The three ranges hold these ports and no others.
  assert.deepEqual([owner.size, new Set(owner.values()).size], [600, 100]);
  for (let port = 0; port <= 65535; port++) assert.equal(isPreviewPort(port), owner.has(port), String(port));
  for (const count of [0, 6, 1.5, NaN, -1]) assert.throws(() => previewPorts(47100, count), String(count));
  for (const port of [27100, 27499, 27600, 47099, 47200, 47100.5])
    assert.throws(() => previewPorts(port, 1), String(port));
});

test("B231: a new box's preview ports lie below those Linux hands out by itself", () => {
  // The default of net.ipv4.ip_local_port_range begins there.
  for (const { last } of [PREVIEW_PORTS, MORE_PREVIEW_PORTS]) assert.ok(last < 32768, String(last));
  // The starter's sentence names the two as one range (server/own-starter.ts).
  assert.equal(MORE_PREVIEW_PORTS.last + 1, PREVIEW_PORTS.first);
});

test("B197 B27: a box's further previews come from its label only as the plugin writes it, else the box has its first one alone", () => {
  const read = (label: unknown, port = "47101") => {
    const box = container("web", { label: port });
    const labels = { ...box.Labels, [MORE_PREVIEW_PORTS_LABEL]: label };
    const list = boxListFromPodman(JSON.stringify([{ ...box, Labels: labels }]), DEFAULT_PREVIEW_BASE, IMAGE);
    assert.ok(list.ok && list.boxes.length === 1, String(label));
    return previewsOf(list.boxes[0]!).map((address) => Number(new URL(address).port));
  };
  assert.deepEqual(read("27104"), [47101, 27104]);
  assert.deepEqual(read("27104,27105,27106,27107"), [47101, 27104, 27105, 27106, 27107]);
  // Another box's, one past the most, out of order, not as written, none.
  for (const label of ["27100", "27104,27105,27106,27107,27108", "27105", "27105,27104", " 27104", "027104", "", 27104])
    assert.deepEqual(read(label), [47101], String(label));
  assert.deepEqual(read("27104", "80"), [], "none without a first");
});

test("B197 B2: one unsafe further preview skips the box's entry, and the boxes answer refuses it", () => {
  const entry = { name: "web", state: "running", imageCurrent: true, preview: "http://127.0.0.1:47100/" };
  const good = { ...entry, morePreviews: ["http://127.0.0.1:27100/"] };
  assert.deepEqual(boxSchemaFor(DEFAULT_PREVIEW_BASE).parse(good), good);
  assert.ok(previewsSafe([good], DEFAULT_PREVIEW_BASE));
  for (const bad of ["http://127.0.0.1:80/", "http://192.0.2.1:27100/", "javascript:alert(1)"]) {
    const box = { ...entry, morePreviews: ["http://127.0.0.1:27100/", bad] };
    assert.equal(boxSchemaFor(DEFAULT_PREVIEW_BASE).safeParse(box).success, false, bad);
    assert.equal(previewsSafe([box], DEFAULT_PREVIEW_BASE), false, bad);
  }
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
        assert.equal(out, previewAddress(DEFAULT_PREVIEW_BASE, Number(url.port)));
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
    const inRange = isPreviewPort(p);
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

test("B1 B91: the box list writes a built-in box's preview at the base it is read with, never at another", () => {
  const base = previewBase("http://192.0.2.10");
  assert.ok(base);
  const list = boxListFromPodman(JSON.stringify([container("web", { 47100: true })]), base, IMAGE);
  assert.deepEqual(list, {
    ok: true,
    boxes: [{ name: "web", state: "running", imageCurrent: true, preview: "http://192.0.2.10:47100/" }],
    skipped: 0,
    caMissing: [],
  });
  const loopback = boxListFromPodman(JSON.stringify([container("web", { 47100: true })]), DEFAULT_PREVIEW_BASE, IMAGE);
  assert.ok(loopback.ok);
  assert.equal(loopback.boxes[0]?.preview, "http://127.0.0.1:47100/");
});

// Containers labelled by construction, as `podman ps --format json` prints them: valid ones are built-in boxes, each
// invalid one breaks that in one known way. The label, not the reader, says what must be kept.
const IMAGE = "localhost/paseo-agentbox-box:now";
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const nameArb = fc.stringMatching(NAME);

/** A container of box `name`; `port` is its preview port label: `{ [port]: true }` a port as the plugin writes it. */
function container(name: unknown, port: Record<number, true> | { label: unknown } | null = null, state = "running") {
  const portLabel = port === null ? {} : { [PREVIEW_PORT_LABEL]: "label" in port ? port.label : Object.keys(port)[0] };
  return {
    Names: [containerName(String(name))],
    Labels: { [BOX_LABEL]: name, other: "x", ...portLabel },
    State: state,
    ImageID: IMAGE,
  };
}

const validContainerArb = fc
  .record({
    name: nameArb,
    state: fc.stringMatching(/^[a-z]{1,16}$/),
    current: fc.boolean(),
    // A preview port label outside PREVIEW_PORTS or not written in plain decimal gives no preview; the box stays.
    port: fc.oneof(
      fc.constant(null),
      fc.integer({ min: PREVIEW_PORTS.first, max: PREVIEW_PORTS.last }),
      fc.integer({ min: OLDER_PREVIEW_PORTS.first, max: OLDER_PREVIEW_PORTS.last }),
      fc.constantFrom("27499", "27600", "47099", "47200", "047100", " 47100", 47100, "4710a", ""),
    ),
    extra: fc.dictionary(fc.constantFrom("Id", "Ports", "Mounts", "Command"), fc.jsonValue()),
  })
  .map(({ name, state, current, port, extra }) => {
    const box = container(
      name,
      port === null ? null : typeof port === "number" ? { [port]: true } : { label: port },
      state,
    );
    return {
      value: { ...extra, ...box, ImageID: current ? IMAGE : "another image" } as Entry,
      box: {
        name,
        state,
        imageCurrent: current,
        preview: typeof port === "number" ? previewAddress(DEFAULT_PREVIEW_BASE, port) : null,
      } satisfies Box,
    };
  });
type Entry = Record<string, unknown>;
const relabel = (e: Entry, labels: Entry) => ({ ...e, Labels: { ...(e.Labels as Entry), ...labels } });
const breakers: Array<fc.Arbitrary<(e: Entry) => unknown>> = [
  // A name the box list does not take, also when the container is named after it.
  fc
    .constantFrom("", "Upper", "-lead", "a_b", "a.b", "a".repeat(64), "a b")
    .map((name) => (e: Entry) => ({ ...relabel(e, { [BOX_LABEL]: name }), Names: [containerName(name)] })),
  fc.constantFrom(1, null, true).map((name) => (e: Entry) => relabel(e, { [BOX_LABEL]: name })),
  fc
    .constantFrom("", "Running", "run-ning", "a".repeat(17), "r1", 1, null)
    .map((State) => (e: Entry) => ({ ...e, State })),
  // Not the label's container: another name, a second name, no list of names.
  fc
    .constantFrom<unknown>(["other"], ["paseo-agentbox-zz-other"], "paseo-agentbox-x", [], null)
    .map((Names) => (e: Entry) => ({ ...e, Names })),
  fc.constant((e: Entry) => ({ ...e, Names: [...(e.Names as string[]), "alias"] })),
  fc.constantFrom<unknown>({}, null, "x", []).map((Labels) => (e: Entry) => ({ ...e, Labels })),
  fc.constantFrom("Names", "Labels", "State").map((key) => (e: Entry) => {
    const { [key]: _gone, ...rest } = e;
    return rest;
  }),
  fc.constantFrom(null, "box", 7, [] as unknown[]).map((v) => () => v),
];
const labelledArb = fc.oneof(
  validContainerArb.map((c) => ({ value: c.value as unknown, box: c.box as Box | null })),
  fc
    .tuple(validContainerArb, fc.oneof(...breakers))
    .map(([c, breaker]) => ({ value: breaker(c.value), box: null as Box | null })),
);

const KEYS = ["imageCurrent", "name", "preview", "state"];

function assertKeptAreBoxes(boxes: readonly Box[]) {
  for (const box of boxes) {
    assert.deepEqual(Object.keys(box).sort(), KEYS);
    assert.deepEqual(boxSchemaFor(DEFAULT_PREVIEW_BASE).parse(box), box);
  }
}

test("B1: reading never throws, keeps exactly the built-in boxes and counts the rest as skipped", () => {
  fc.assert(
    fc.property(fc.array(labelledArb, { maxLength: 30 }), (entries) => {
      const result = boxListFromPodman(JSON.stringify(entries.map((e) => e.value)), DEFAULT_PREVIEW_BASE, IMAGE);
      assert.ok(result.ok);
      const valid = entries.flatMap((e) => (e.box === null ? [] : [e.box]));
      // A name more than one valid container claims is not guessed at: all of them are skipped.
      const claims = new Map<string, number>();
      for (const box of valid) claims.set(box.name, (claims.get(box.name) ?? 0) + 1);
      assert.deepEqual(
        result.boxes,
        valid.filter((box) => claims.get(box.name) === 1),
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
    fc.property(output, fc.constantFrom<string | null>(IMAGE, null), (stdout, image) => {
      const result = boxListFromPodman(stdout, DEFAULT_PREVIEW_BASE, image);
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
      // When the image boxes start from cannot be told, no box is up to date.
      if (image === null) assert.ok(result.boxes.every((b) => !b.imageCurrent));
    }),
    params,
  );
});

test("B1: at most 1000 boxes are kept, the first ones; the rest count as skipped", () => {
  const list = [container("BAD"), ...Array.from({ length: MAX_BOXES + 5 }, (_, i) => container(`box-${i}`)), "junk"];
  const result = boxListFromPodman(JSON.stringify(list), DEFAULT_PREVIEW_BASE, IMAGE);
  assert.ok(result.ok);
  assert.equal(MAX_BOXES, 1000);
  assert.equal(result.boxes.length, 1000);
  assert.equal(result.skipped, 7);
  assert.equal(result.boxes[0]?.name, "box-0");
  assert.equal(result.boxes.at(-1)?.name, "box-999");
});

test("B1 B30: the container Set Up Again put aside is neither a box nor counted as skipped, whatever box it is of", () => {
  const aside = (name: string) => ({ ...container(name, null, "exited"), Names: [asideName(name)] });
  const listed = [container("a"), aside("a"), aside("b"), { ...aside("c"), Labels: { [BOX_LABEL]: "a" } }];
  const result = boxListFromPodman(JSON.stringify(listed), DEFAULT_PREVIEW_BASE, IMAGE);
  assert.ok(result.ok);
  assert.deepEqual([result.boxes.map((box) => box.name), result.skipped], [["a"], 1]);
  assert.ok(!BOX_NAME_PATTERN.test(asideName("a").slice(containerName("").length)), "no box can have its name");
});

test("B1: a name two containers claim is not guessed at; extra keys are dropped", () => {
  const box = (name: string, state: string) => ({ name, state, imageCurrent: true, preview: null });
  const result = boxListFromPodman(
    JSON.stringify([
      container("a"),
      { ...container("b", null, "exited"), Id: "0123abc", extra: 1 },
      container("a", null, "exited"),
    ]),
    DEFAULT_PREVIEW_BASE,
    IMAGE,
  );
  assert.deepEqual(result, { ok: true, boxes: [box("b", "exited")], skipped: 2, caMissing: [] });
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
  // A list with a name twice (not from boxListFromPodman, which skips such names) is not guessed at either.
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
