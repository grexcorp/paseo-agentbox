// The messages settings document (`shared/switchboard/settings.ts`): Switchboard's document with its
// defaults, its caps checked before any item is read, and its helpers that fail closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";
import { MAX_PROJECTS } from "../shared/settings";
import {
  agentOrigin,
  agentUrl,
  approvalKey,
  approvedSchema,
  MAX_APPROVED,
  MAX_LIST,
  pairRule,
  sameProjectAllowed,
  settingsDefinition,
  settingsSchema,
  type Settings,
} from "../shared/switchboard/settings";
import { refusedAtKeyCost, watched } from "./cap-cost";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261216, numRuns: 300 });

test("the messages document is a host document of its own", () => {
  assert.equal(settingsDefinition.id, "messages");
  assert.equal(settingsDefinition.scope, "host");
  assert.equal(settingsDefinition.version, 1);
});

test("an empty document gives the defaults, where the job is not set (MT6) and no messages service", () => {
  assert.deepEqual(settingsSchema.parse({}), {
    schedules: [],
    pushLanguage: "en",
    stage2Enabled: false,
    listenAddress: null,
    listenPort: null,
    agentAddress: null,
    allowSameProject: {},
    pairs: [],
    rateLimitPerHour: 6,
    agentSchedules: {},
    silentConfirmed: {},
    activeIn: null,
    messagesService: null,
  });
});

const ALPHA = "prj_aaaaaaaaaaaaaaaa";
const BETA = "prj_bbbbbbbbbbbbbbbb";
const GAMMA = "prj_cccccccccccccccc";
const GONE = "prj_gggggggggggggggg";

const rules = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  cap: 3,
  minIntervalMinutes: 30,
  maxExpiryDays: 30,
  allowed: [{ provider: "claude/opus", mode: "plan" }],
  ...over,
});
const pair = (fromProject: string, toProject: string) => ({
  fromProject,
  toProject,
  provider: "claude",
  model: "opus",
  mode: "plan",
  archiveWhenDone: false,
});

/** A document as Switchboard saves it (Switchboard's `test/projects.test.ts`, with a schedule run confirmed silent). */
const SWITCHBOARD_DOCUMENT = {
  schedules: [{ scheduleId: "sch_1", push: false }],
  pushLanguage: "de",
  stage2Enabled: true,
  listenAddress: "192.0.2.10",
  listenPort: 8787,
  agentAddress: null,
  allowSameProject: { [ALPHA]: true, [GONE]: true },
  pairs: [
    pair(ALPHA, BETA),
    pair(GONE, ALPHA),
    pair(BETA, GONE),
    pair(ALPHA, GAMMA),
    pair(ALPHA, ALPHA),
    pair(GAMMA, ALPHA),
  ],
  rateLimitPerHour: 12,
  agentSchedules: { [ALPHA]: rules(), [GONE]: rules({ enabled: false }) },
  silentConfirmed: { sch_1: "2026-12-04T08:00:00.000Z" },
};

test("a document with every setting parses unchanged, with where the job is not set (MT6)", () => {
  const parsed = settingsSchema.parse(SWITCHBOARD_DOCUMENT);
  assert.deepEqual(parsed, { ...SWITCHBOARD_DOCUMENT, activeIn: null, messagesService: null });
  // What the app saves again parses to the same document.
  assert.deepEqual(settingsSchema.parse(JSON.parse(JSON.stringify(parsed))), parsed);
});

test("activeIn takes only not-here, agent-vault or null (not set); messagesService a service name or null", () => {
  assert.equal(settingsSchema.parse({ activeIn: "agent-vault" }).activeIn, "agent-vault");
  assert.equal(settingsSchema.parse({ activeIn: "not-here" }).activeIn, "not-here");
  assert.equal(settingsSchema.parse({ activeIn: null }).activeIn, null);
  assert.equal(settingsSchema.parse({ messagesService: "web-shop" }).messagesService, "web-shop");
  for (const bad of [
    { activeIn: "switchboard" },
    { activeIn: "both" },
    { activeIn: true },
    { messagesService: "Web Shop" },
    { messagesService: "" },
    { messagesService: 7 },
  ]) {
    assert.equal(settingsSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("single values stay lenient as in Switchboard: a value that does not parse counts as off or nothing", () => {
  const parsed = settingsSchema.parse({
    schedules: [{ scheduleId: "sched-1", since: true }],
    pairs: [{ ...pair(ALPHA, BETA), archiveWhenDone: "yes" }],
    allowSameProject: { [ALPHA]: "yes" },
    agentSchedules: { [ALPHA]: { enabled: true, cap: 21 } },
  });
  const [entry] = parsed.schedules;
  assert.deepEqual(
    [parsed.schedules.length, entry?.scheduleId, entry?.push, entry?.since],
    [1, "sched-1", true, undefined],
  );
  assert.equal(parsed.pairs[0]?.archiveWhenDone, false);
  assert.equal(parsed.allowSameProject[ALPHA], false);
  assert.equal(parsed.agentSchedules[ALPHA]?.enabled, false);
});

test("a project's approvals are read trimmed and once each: [A,A,B,B], and entries that differ only by whitespace, give one approval each, first given first", () => {
  const A = { provider: "claude/opus", mode: "plan" };
  const B = { provider: "codex/gpt", mode: "auto" };
  const read = (allowed: unknown[]) =>
    settingsSchema.parse({ agentSchedules: { [ALPHA]: rules({ allowed }) } }).agentSchedules[ALPHA]!.allowed;
  assert.deepEqual(read([A, A, B, B]), [A, B]);
  assert.deepEqual(read([A, B, A, B]), [A, B]);
  assert.deepEqual(read([B, { provider: " codex/gpt ", mode: "auto " }, A]), [B, A]);
  // The same model in another mode, or another model, is another approval; so is one whose line break sits elsewhere.
  assert.deepEqual(read([A, { provider: "claude/opus", mode: "auto" }, { provider: "claude/sonnet", mode: "plan" }]), [
    A,
    { provider: "claude/opus", mode: "auto" },
    { provider: "claude/sonnet", mode: "plan" },
  ]);
  assert.deepEqual(
    read([
      { provider: "a\nb", mode: "c" },
      { provider: "a", mode: "b\nc" },
    ]),
    [
      { provider: "a\nb", mode: "c" },
      { provider: "a", mode: "b\nc" },
    ],
  );
  // The cap counts the entries as written, before any is read (SB2): 50 copies of one approval are taken, 51 refused.
  assert.deepEqual(read(Array.from({ length: MAX_APPROVED }, () => A)), [A]);
  assert.equal(
    settingsSchema.safeParse({
      agentSchedules: { [ALPHA]: rules({ allowed: Array.from({ length: MAX_APPROVED + 1 }, () => A) }) },
    }).success,
    false,
  );
  // What the app saves again parses to the same document.
  const parsed = settingsSchema.parse({ agentSchedules: { [ALPHA]: rules({ allowed: [A, A, B] }) } });
  assert.deepEqual(settingsSchema.parse(JSON.parse(JSON.stringify(parsed))), parsed);
});

test("approvalKey reads an approval as the schema does: two entries are one approval exactly when the schema reads them the same", () => {
  // Whitespace around a value, also beyond ASCII (as zod trims it), and a line break inside one.
  const field = (...words: string[]) =>
    fc
      .tuple(
        fc.constantFrom("", " ", "\t", "\u00a0"),
        fc.constantFrom(...words),
        fc.constantFrom("", " ", "\n", "\u00a0"),
      )
      .map((parts) => parts.join(""));
  const entryArb = fc.record({
    provider: field("claude/opus", "Claude/opus", "a", "a\nb"),
    mode: field("plan", "Plan", "c", "b\nc"),
  });
  fc.assert(
    fc.property(entryArb, entryArb, (a, b) => {
      assert.equal(
        approvalKey(a) === approvalKey(b),
        isDeepStrictEqual(approvedSchema.parse(a), approvedSchema.parse(b)),
      );
    }),
    params,
  );
});

test("a silentConfirmed that is an array is read as empty, as Switchboard reads it, whatever its length and without reading an item", () => {
  for (const n of [MAX_LIST + 1, 200_000]) {
    const list = watched(n, () => "2026-12-04T08:00:00.000Z", "array");
    const doc = { silentConfirmed: list.value };
    const parsed = settingsSchema.safeParse(doc);
    assert.equal(parsed.success, true, `${n} items`);
    assert.deepEqual(parsed.data!.silentConfirmed, {});
    assert.equal(list.reads(), 0, `${n} items`);
  }
});

// Switchboard's test/settings.test.ts, without its case of 501 entries, which is a cap here (SB2).
test("silentConfirmed is empty by default; a value that does not parse counts as nothing confirmed and keeps the document valid", () => {
  assert.deepEqual(settingsSchema.parse({}).silentConfirmed, {});
  const kept = { "sched-1": "2026-12-04T08:00:00.000Z" };
  assert.deepEqual(settingsSchema.parse({ silentConfirmed: kept }).silentConfirmed, kept);
  const longKey = { ["s".repeat(201)]: "2026-12-04T08:00:00.000Z" };
  const oneBad = { "sched-1": true, "sched-2": "2026-12-04T08:00:00.000Z" };
  for (const bad of ["sched-1", { "sched-1": true }, null, 7, [], longKey, oneBad]) {
    const parsed = settingsSchema.safeParse({ schedules: [{ scheduleId: "sched-1" }], silentConfirmed: bad });
    assert.equal(parsed.success, true, JSON.stringify(bad).slice(0, 40));
    assert.deepEqual(parsed.data!.silentConfirmed, {});
    assert.deepEqual(parsed.data!.schedules, [{ scheduleId: "sched-1", push: true }]);
  }
});

test("records by project take Paseo project IDs of 1 to 128 characters; another key refuses the document", () => {
  for (const key of [ALPHA, "p", "p".repeat(128)]) {
    assert.equal(
      settingsSchema.safeParse({ allowSameProject: { [key]: true }, agentSchedules: { [key]: rules() } }).success,
      true,
      key,
    );
  }
  for (const key of ["", "p".repeat(129), "p".repeat(200)]) {
    assert.equal(settingsSchema.safeParse({ allowSameProject: { [key]: true } }).success, false, `${key.length}`);
    assert.equal(settingsSchema.safeParse({ agentSchedules: { [key]: rules() } }).success, false, `${key.length}`);
  }
});

// ---- Caps ------------------------------------------------------------------------------------------

const CAPPED: Array<{
  name: string;
  max: number;
  item: (i: number) => unknown;
  as: "array" | "record";
  doc: (value: unknown) => unknown;
}> = [
  {
    name: "schedules",
    max: MAX_LIST,
    item: (i) => ({ scheduleId: `sch_${i}` }),
    as: "array",
    doc: (schedules) => ({ schedules }),
  },
  { name: "pairs", max: MAX_LIST, item: (i) => pair(`p${i}`, BETA), as: "array", doc: (pairs) => ({ pairs }) },
  {
    name: "projects allowed within",
    max: MAX_PROJECTS,
    item: () => true,
    as: "record",
    doc: (allowSameProject) => ({ allowSameProject }),
  },
  {
    name: "projects with schedule rules",
    max: MAX_PROJECTS,
    item: () => rules(),
    as: "record",
    doc: (agentSchedules) => ({ agentSchedules }),
  },
  {
    name: "schedules confirmed silent",
    max: MAX_LIST,
    item: () => "2026-12-04T08:00:00.000Z",
    as: "record",
    doc: (silentConfirmed) => ({ silentConfirmed }),
  },
  {
    name: "approved providers",
    max: MAX_APPROVED,
    item: () => ({ provider: "claude/opus", mode: "plan" }),
    as: "array",
    doc: (allowed) => ({ agentSchedules: { [ALPHA]: rules({ allowed }) } }),
  },
];

test("the caps: 500 per list, 50 approved, 1000 projects", () => {
  assert.deepEqual([MAX_LIST, MAX_APPROVED, MAX_PROJECTS], [500, 50, 1000]);
});

test("a messages document past a cap is refused as a whole before any item of it is read", () => {
  for (const { name, max, item, as, doc } of CAPPED) {
    const within = watched(max, item, as);
    assert.ok(settingsSchema.safeParse(doc(within.value)).success, `${name}: ${max} are taken`);
    assert.ok(within.reads() >= max, name);
    const over = watched(max + 1, item, as);
    assert.equal(settingsSchema.safeParse(doc(over.value)).success, false, `${name}: ${max + 1} are refused`);
    assert.equal(over.reads(), 0, `${name}: items read past the cap`);
  }
});

test("a huge messages document is refused at the cost of listing its keys: 200k pairs, 200k projects, 200k confirmed", () => {
  const many = <T>(value: (i: number) => T) => Array.from({ length: 200_000 }, (_, i) => value(i));
  const pairs = many((i) => pair(`p${i}`, BETA));
  const projects = Object.fromEntries(many((i) => [`p${i}`, rules()]));
  const confirmed = Object.fromEntries(many((i) => [`s${i}`, "2026-12-04T08:00:00.000Z"]));
  refusedAtKeyCost("200k pairs", pairs, () => settingsSchema.safeParse({ pairs }).success);
  refusedAtKeyCost("200k projects", projects, () => settingsSchema.safeParse({ agentSchedules: projects }).success);
  refusedAtKeyCost("200k confirmed", confirmed, () => settingsSchema.safeParse({ silentConfirmed: confirmed }).success);
});

// ---- pairRule --------------------------------------------------------------------------------------

const PROJECTS = [ALPHA, BETA, ""];
const ruleArb = fc.record({
  fromProject: fc.constantFrom(...PROJECTS),
  toProject: fc.constantFrom(...PROJECTS),
  provider: fc.constantFrom("claude", "codex", "", " ", "claude/opus"),
  model: fc.constantFrom("opus", "", " "),
  mode: fc.option(fc.constantFrom("plan", "default", ""), { nil: undefined }),
});
const documentArb = fc.record({
  pairs: fc.array(ruleArb, { maxLength: 6 }),
  allowSameProject: fc.dictionary(fc.constantFrom(ALPHA, BETA), fc.constantFrom<unknown>(true, false, "true", 1)),
});

test("pairRule fails closed: two rules for one pair, an empty field, a provider with / or one's own project without its switch allow nothing", () => {
  fc.assert(
    fc.property(documentArb, fc.constantFrom(...PROJECTS), fc.constantFrom(...PROJECTS), (raw, from, to) => {
      const settings: Settings = settingsSchema.parse(raw);
      const rule = pairRule(settings, from, to);
      const matching = settings.pairs.filter((r) => r.fromProject === from && r.toProject === to);
      const incomplete = (r: Settings["pairs"][number]) =>
        r.provider === "" || r.provider.includes("/") || r.model === "" || r.mode === "";
      const closed =
        from === "" ||
        to === "" ||
        (from === to && raw.allowSameProject[from] !== true) ||
        matching.length !== 1 ||
        incomplete(matching[0]!);
      if (closed) return assert.equal(rule, null);
      assert.equal(rule, matching[0]);
      if (from === to) assert.equal(sameProjectAllowed(settings, from), true);
    }),
    params,
  );
});

test("pairRule: the one complete rule of a pair allows it; within one project only with the project's switch on", () => {
  const settings = settingsSchema.parse({ pairs: [pair(ALPHA, BETA), pair(ALPHA, ALPHA)] });
  assert.equal(pairRule(settings, ALPHA, BETA), settings.pairs[0]);
  assert.equal(pairRule(settings, BETA, ALPHA), null);
  assert.equal(pairRule(settings, ALPHA, ALPHA), null);
  const within = settingsSchema.parse({ ...settings, allowSameProject: { [ALPHA]: true } });
  assert.equal(pairRule(within, ALPHA, ALPHA), within.pairs[1]);
});

// ---- agentOrigin -----------------------------------------------------------------------------------

/** Hosts written in plain ASCII as the parser reads them; it gives their normal form (lower case, an IPv4 address dotted). */
const PLAIN_HOSTS = [
  "example.com",
  "192.0.2.10",
  "[2001:db8::1]",
  "web-shop.example.com",
  "Example.COM",
  "0xc0.0.2.10",
];

const urlArb = fc.record({
  scheme: fc.constantFrom("http", "https", "HTTPS", "ftp", "file", "ws", "javascript"),
  user: fc.constantFrom("", "user@", "user:pass@", ":pass@"),
  // A tab or line break inside, which the URL parser drops (a line break at the end is trimmed away when nothing
  // follows it); a control character, an invisible or fullwidth letter and a percent escape, which it drops, maps or
  // decodes; an IPv4 address in hex, which it writes in its dotted form.
  host: fc.constantFrom(
    ...PLAIN_HOSTS,
    "exa\tmple.com",
    "example.com\n",
    "example.com\u0001",
    "exa\u200bmple.com",
    "exa\u00admple.com",
    "\uff45xample.com",
    "%65xample.com",
  ),
  port: fc.constantFrom("", ":8787", ":80", ":443"),
  // Dot segments and a backslash, which the URL parser reads as the path "/".
  path: fc.constantFrom("", "/", "/message", "/a/b", "/.", "/..", "/%2e", "\\"),
  query: fc.constantFrom("", "?", "?a=1"),
  hash: fc.constantFrom("", "#", "#x"),
  space: fc.constantFrom("", " ", "\n"),
});

test("agentOrigin takes only a plain http or https origin as written: no user, path, query or fragment", () => {
  fc.assert(
    fc.property(urlArb, (u) => {
      const text = `${u.space}${u.scheme}://${u.user}${u.host}${u.port}${u.path}${u.query}${u.hash}${u.space}`;
      // A host is plain as written, or with a line break at its end when nothing follows but the space trimmed away.
      const tail = `${u.port}${u.path}${u.query}${u.hash}`;
      const host = tail === "" ? u.host.trimEnd() : u.host;
      const plain =
        /^https?$/i.test(u.scheme) &&
        u.user === "" &&
        PLAIN_HOSTS.includes(host) &&
        (u.path === "" || u.path === "/") &&
        u.query === "" &&
        u.hash === "";
      const origin = agentOrigin(text);
      if (!plain) return assert.equal(origin, null, text);
      assert.equal(origin, new URL(text.trim()).origin, text);
      assert.match(origin ?? "", /^https?:\/\/[^/@?#]+$/);
    }),
    params,
  );
});

test("agentOrigin refuses what is not an address", () => {
  fc.assert(
    fc.property(fc.string(), (text) => {
      const origin = agentOrigin(text);
      if (origin !== null) assert.match(origin, /^https?:\/\/[^/@?#\s]+$/, JSON.stringify(text));
    }),
    params,
  );
  for (const text of [
    "http://example.com\u0001",
    "http://exa\u200bmple.com",
    "http://exa\u00admple.com",
    "http://\uff45xample.com",
    "http://%65xample.com",
    "http://example.com:8787\u001f",
  ]) {
    assert.equal(agentOrigin(text), null, JSON.stringify(text));
  }
  for (const text of [
    "",
    "example.com",
    "example.com:8787",
    "//example.com",
    "http://",
    "mailto:web-shop@example.com",
    "http:example.com",
    "http:/example.com",
    "http:\\\\example.com",
    "\u0001http://example.com",
  ]) {
    assert.equal(agentOrigin(text), null, JSON.stringify(text));
  }
});

test("agentUrl: the address for agents when set, else the listen address and port; null when the one that applies is incomplete", () => {
  const values = (over: Partial<Settings>) =>
    settingsSchema.parse({ listenAddress: "192.0.2.10", listenPort: 8787, ...over });
  assert.equal(agentUrl(values({})), "http://192.0.2.10:8787");
  assert.equal(agentUrl(values({ listenAddress: "2001:db8::1" })), "http://[2001:db8::1]:8787");
  assert.equal(agentUrl(values({ agentAddress: "https://example.com:8443" })), "https://example.com:8443");
  assert.equal(agentUrl(values({ agentAddress: "https://example.com/path" })), null);
  assert.equal(agentUrl(values({ listenPort: null })), null);
  assert.equal(agentUrl(values({ listenAddress: "" })), null);
});

test("the messages document holds no secret: no token, no hash, no badge", () => {
  for (const key of Object.keys(settingsSchema.shape))
    assert.doesNotMatch(key, /token|secret|hash|badge|password/i, key);
});
