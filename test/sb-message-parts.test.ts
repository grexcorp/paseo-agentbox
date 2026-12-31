// The parts of stage 2 that decide without I/O of their own (Switchboard's `server/body.ts`, `rate.ts`,
// `done-decision.ts` and `instructions.ts`, moved into `server/switchboard/`): the body caps and the body's
// fields, the rate window, the agent instructions and the decision of archive when done. No listener runs
// here; tasks 08a and 08b wire these parts to it and to the hooks.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import fc from "fast-check";
import { BODY_CAP, TEXT_CAP, bodyFields, parseObject, readBody } from "../server/switchboard/body";
import { decideDone, type DoneDecision, type DoneDecisionDeps } from "../server/switchboard/done-decision";
import { instructionsFor, readInstructions } from "../server/switchboard/instructions";
import { listValue } from "../server/switchboard/texts";
import { RATE_WINDOW_MS, createRateWindow } from "../server/switchboard/rate";
import type { PaseoProject } from "../server/switchboard/reads";
import type { TurnAfter } from "../server/switchboard/run-decision";
import type { ThreadFields } from "../server/switchboard/thread-state";
import { doneText } from "../server/switchboard/texts";
import { RATE_LIMIT_MAX, settingsSchema, type Settings } from "../shared/switchboard/settings";
import { until } from "./harness";
import type { Host } from "./fake-host";
import { hostReads, type HostReads } from "./switchboard/host-reads";
import { addAgent } from "./switchboard/stage2";
import { propertyOptions } from "./property";
import { emptyThreadState, sealedRecord, withRecord } from "./switchboard/thread-record";

// ---------------------------------------------------------------------------------------------
// Body: the 16 KB cap on the body, the 4096-byte cap on the text, and the `400` cases.

/** A request the test feeds by hand: its headers and the bytes written into it. */
class FakeRequest extends PassThrough {
  constructor(readonly headers: Record<string, string> = {}) {
    super();
  }
}

const asRequest = (req: FakeRequest) => req as unknown as IncomingMessage;
/**
 * How many bytes the request has handed to its `data` listeners. Added after the reader's own listener,
 * it runs after it, so once it counts a chunk the reader has handled that chunk too.
 */
function delivered(req: FakeRequest): () => number {
  let bytes = 0;
  req.on("data", (chunk: Buffer) => (bytes += chunk.length));
  return () => bytes;
}

test("a body up to the 16 KB cap is read whole, with or without a declared length", async () => {
  assert.equal(BODY_CAP, 16 * 1024);
  const bytes = Buffer.alloc(BODY_CAP, 0x61);
  for (const headers of [{}, { "content-length": String(BODY_CAP) }] as Record<string, string>[]) {
    const req = new FakeRequest(headers);
    const read = readBody(asRequest(req));
    req.end(bytes);
    const body = await read;
    assert.equal(body.kind, "read");
    assert.ok(body.kind === "read" && body.bytes.equals(bytes));
  }
});

test("a declared length over the cap, or one that is not a number, is refused before a byte is read", async () => {
  for (const declared of [String(BODY_CAP + 1), "1e9", "abc", "-"]) {
    const req = new FakeRequest({ "content-length": declared });
    const body = await readBody(asRequest(req));
    assert.deepEqual(body, { kind: "too-large" }, declared);
    assert.equal(req.listenerCount("data"), 0, "nothing listens for the body");
    assert.equal(req.readableFlowing, null, "the body was never read");
  }
});

test("an undeclared or understated body stops being read once it passes the cap", async () => {
  for (const headers of [{}, { "content-length": "10" }] as Record<string, string>[]) {
    const req = new FakeRequest(headers);
    const read = readBody(asRequest(req));
    req.write(Buffer.alloc(BODY_CAP, 0x61));
    req.write(Buffer.alloc(1, 0x61));
    assert.deepEqual(await read, { kind: "too-large" });
    assert.equal(req.listenerCount("data"), 0, "no longer read");
    assert.equal(req.isPaused(), true);
  }
});

test("a body that arrives slowly is read whole once it ends, and refused at the chunk that passes the cap", async () => {
  const slow = new FakeRequest();
  const read = readBody(asRequest(slow));
  const slowRead = delivered(slow);
  let settled = false;
  void read.then(() => (settled = true));
  let sent = 0;
  for (const part of ['{"text": ', '"hello', ' there"}']) {
    slow.write(part);
    sent += Buffer.byteLength(part);
    await until(() => slowRead() === sent, "the part read");
    assert.equal(settled, false, "no answer before the body ends");
  }
  slow.end();
  const body = await read;
  assert.ok(body.kind === "read");
  assert.equal(body.bytes.toString("utf8"), '{"text": "hello there"}');

  const large = new FakeRequest();
  const refused = readBody(asRequest(large));
  const largeRead = delivered(large);
  let refusedEarly = false;
  void refused.then(() => (refusedEarly = true));
  for (let i = 1; i <= 4; i++) {
    large.write(Buffer.alloc(BODY_CAP / 4, 0x61));
    await until(() => largeRead() === (i * BODY_CAP) / 4, "the part read");
    assert.equal(refusedEarly, false, "up to the cap, the body is still read");
  }
  large.write(Buffer.alloc(1, 0x61));
  assert.deepEqual(await refused, { kind: "too-large" });
});

test("a client that goes away before the end, or a request that fails, rejects the read", async () => {
  const closed = new FakeRequest();
  const read = readBody(asRequest(closed));
  closed.write("partial");
  closed.destroy();
  await assert.rejects(read, (error: unknown) => (error as { code?: unknown }).code === "CLIENT_CLOSED");

  const failed = new FakeRequest();
  const failing = readBody(asRequest(failed));
  failed.destroy(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
  await assert.rejects(failing, (error: unknown) => (error as { code?: unknown }).code === "ECONNRESET");
});

const json = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8");

test("parseObject takes only a JSON object", () => {
  assert.deepEqual(parseObject(json({ text: "hi" })), { text: "hi" });
  for (const raw of ["", "not json", "[]", "null", '"text"', "7", "true", '{"text": "hi"'] as const) {
    assert.equal(parseObject(json(raw)), null, raw);
  }
});

for (const [what, route, body, expected] of [
  ["not JSON", "message", "{", { ok: false, reason: "bad-body", textBytes: null }],
  ["a JSON array", "message", "[]", { ok: false, reason: "bad-body", textBytes: null }],
  ["JSON null", "reply", "null", { ok: false, reason: "bad-body", textBytes: null }],
  ["no text", "message", { to: "Beta" }, { ok: false, reason: "bad-body", textBytes: null }],
  ["a text that is not a string", "reply", { text: 7 }, { ok: false, reason: "bad-body", textBytes: null }],
  [
    "a message's subject that is not a string",
    "message",
    { to: "Beta", text: "hi", subject: 3 },
    { ok: false, reason: "bad-body", textBytes: null },
  ],
  [
    "a message's subject of null",
    "message",
    { to: "Beta", text: "hi", subject: null },
    { ok: false, reason: "bad-body", textBytes: null },
  ],
  [
    "a reply's done that is not true or false",
    "reply",
    { text: "hi", done: "yes" },
    { ok: false, reason: "bad-body", textBytes: null },
  ],
  ["a reply's done of null", "reply", { text: "hi", done: null }, { ok: false, reason: "bad-body", textBytes: null }],
  [
    "a message",
    "message",
    { to: "Beta", text: "hi", subject: "Status" },
    { ok: true, to: "Beta", text: "hi", textBytes: 2, subject: "Status", done: false },
  ],
  [
    "a message without a subject",
    "message",
    { to: "Beta", text: "" },
    { ok: true, to: "Beta", text: "", textBytes: 0, subject: null, done: false },
  ],
  [
    "a message's done, which counts for nothing",
    "message",
    { to: "Beta", text: "hi", done: "yes" },
    { ok: true, to: "Beta", text: "hi", textBytes: 2, subject: null, done: false },
  ],
  [
    "a message whose to is not a string, left to the route",
    "message",
    { to: 5, text: "hi" },
    { ok: true, to: 5, text: "hi", textBytes: 2, subject: null, done: false },
  ],
  [
    "a reply",
    "reply",
    { text: "hi" },
    { ok: true, to: undefined, text: "hi", textBytes: 2, subject: null, done: false },
  ],
  [
    "a reply that is done",
    "reply",
    { text: "hi", done: true },
    { ok: true, to: undefined, text: "hi", textBytes: 2, subject: null, done: true },
  ],
  [
    "a reply that is not done",
    "reply",
    { text: "hi", done: false },
    { ok: true, to: undefined, text: "hi", textBytes: 2, subject: null, done: false },
  ],
  [
    "a reply's subject, which counts for nothing",
    "reply",
    { text: "hi", subject: 3 },
    { ok: true, to: undefined, text: "hi", textBytes: 2, subject: null, done: false },
  ],
] as const) {
  test(`body fields: ${what}`, () => {
    assert.deepEqual(bodyFields(route, json(body)), expected);
  });
}

test("a text of up to 4096 UTF-8 bytes passes; one byte more is a 413 that names its size", () => {
  assert.equal(TEXT_CAP, 4096);
  for (const route of ["message", "reply"] as const) {
    const fits = "ä".repeat(TEXT_CAP / 2);
    const ok = bodyFields(route, json({ to: "Beta", text: fits }));
    assert.ok(ok.ok, route);
    assert.equal(ok.textBytes, TEXT_CAP);
    assert.deepEqual(bodyFields(route, json({ to: "Beta", text: `${fits}a` })), {
      ok: false,
      reason: "text-too-large",
      textBytes: TEXT_CAP + 1,
    });
    // Counted in bytes, not characters: 2049 two-byte characters are over the cap.
    assert.equal(bodyFields(route, json({ to: "Beta", text: "ä".repeat(TEXT_CAP / 2 + 1) })).ok, false);
  }
});

// ---------------------------------------------------------------------------------------------
// Rate window: a sliding hour per sending project, in memory only.

const HOUR = 60 * 60 * 1000;

test("the rate window is one hour", () => {
  assert.equal(RATE_WINDOW_MS, HOUR);
});

test("property: never more than the limit of a project's requests pass within any hour, whatever the limit when each came", () => {
  const request = fc.record({
    project: fc.constantFrom("prj-a", "prj-b", "prj-c"),
    /** Time since the previous request: often within the hour, sometimes exactly on its edge or past it. */
    gap: fc.oneof(fc.integer({ min: 0, max: 20 * 60 * 1000 }), fc.constantFrom(0, HOUR - 1, HOUR, HOUR + 1)),
    limit: fc.integer({ min: 1, max: 5 }),
  });
  fc.assert(
    fc.property(fc.array(request, { maxLength: 120 }), (requests) => {
      const rate = createRateWindow();
      const passed = new Map<string, number[]>();
      let now = 1_000_000;
      for (const { project, gap, limit } of requests) {
        now += gap;
        if (rate.count(project, now).over(limit)) continue;
        const times = passed.get(project) ?? [];
        times.push(now);
        passed.set(project, times);
        // Every request counts, so those that passed within the hour up to now are no more than this limit.
        const within = times.filter((time) => now - time < HOUR).length;
        assert.ok(within <= limit, `${within} requests of ${project} passed within an hour, limit ${limit}`);
      }
    }),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});

test("every request counts, refused ones too, until it leaves the hour", () => {
  const rate = createRateWindow();
  const start = 5_000_000;
  const results = [0, 1, 2, 3].map((i) => rate.count("prj-a", start + i).over(2));
  assert.deepEqual(results, [false, false, true, true]);
  // An hour after the first request it left the window; the three later ones still count.
  assert.equal(rate.count("prj-a", start + HOUR).over(3), true);
  // Once all have left, the project starts anew.
  assert.equal(rate.count("prj-a", start + 3 + 2 * HOUR).over(1), false);
});

test("projects are counted apart, and a restart starts the count anew", () => {
  const rate = createRateWindow();
  assert.equal(rate.count("prj-a", 0).over(1), false);
  assert.equal(rate.count("prj-a", 1).over(1), true);
  assert.equal(rate.count("prj-b", 2).over(1), false, "another project has its own count");
  const restarted = createRateWindow();
  assert.equal(restarted.count("prj-a", 3).over(1), false, "a new window knows nothing of the old one");
});

test("a time ahead of the clock (a clock set back) stays counted", () => {
  const rate = createRateWindow();
  assert.equal(rate.count("prj-a", 10 * HOUR).over(1), false);
  assert.equal(rate.count("prj-a", 9 * HOUR).over(1), true);
});

test("a project over the highest limit is still seen to be over it", () => {
  const rate = createRateWindow();
  let last = rate.count("prj-a", 0);
  for (let i = 1; i <= RATE_LIMIT_MAX + 5; i++) last = rate.count("prj-a", i);
  assert.equal(last.over(RATE_LIMIT_MAX), true);
});

// ---------------------------------------------------------------------------------------------
// Agent instructions.

// Each with a root path, as Paseo lists a project a message can reach (`messageTargets`).
const ALPHA = { projectId: "prj_aaaaaaaaaaaaaaaa", projectDisplayName: "Alpha", projectRootPath: "/projects/alpha" };
const BETA = { projectId: "prj_bbbbbbbbbbbbbbbb", projectDisplayName: "Beta", projectRootPath: "/projects/beta" };
const GAMMA = { projectId: "prj_cccccccccccccccc", projectDisplayName: "Gamma", projectRootPath: "/projects/gamma" };
const DELTA = { projectId: "prj_dddddddddddddddd", projectDisplayName: "Delta", projectRootPath: "/projects/delta" };
const PROJECTS = [ALPHA, BETA, GAMMA, DELTA] as unknown as PaseoProject[];

const rule = (from: { projectId: string }, to: { projectId: string }, over: Record<string, unknown> = {}) => ({
  fromProject: from.projectId,
  toProject: to.projectId,
  provider: "claude",
  model: "opus",
  ...over,
});

const settings = (over: Record<string, unknown> = {}): Settings =>
  settingsSchema.parse({
    stage2Enabled: true,
    listenAddress: "127.0.0.1",
    listenPort: 8787,
    pairs: [rule(ALPHA, BETA), rule(GAMMA, ALPHA)],
    ...over,
  });

test("a sending project's agent learns the projects of its allowed rules in name order, the address, the headers and the answers", () => {
  const told = instructionsFor(settings({ pairs: [rule(ALPHA, GAMMA), rule(ALPHA, BETA)] }), ALPHA.projectId, PROJECTS);
  assert.ok(told !== null);
  assert.deepEqual(told.variables, { SWITCHBOARD_PROJECTS: "Beta, Gamma" });
  const { text } = told;
  assert.ok(text.includes("POST http://127.0.0.1:8787/message"), text);
  assert.ok(text.includes("$SWITCHBOARD_PROJECTS"), text);
  assert.ok(
    text.includes("The answer comes as a message in this chat after your turn: never wait or ask for it."),
    text,
  );
  assert.ok(text.includes("X-Switchboard-Agent: $PASEO_AGENT_ID"), text);
  assert.ok(text.includes("X-Switchboard-Badge: $SWITCHBOARD_BADGE"), text);
  assert.ok(text.includes("$AGENT_VAULT_PROXY"), text);
  assert.match(text, /202.*400.*404.*413.*429.*503/s);
});

test("a target project's agent learns how to reply and to say done; a project of no rule gets no text", () => {
  const values = settings();
  const beta = instructionsFor(values, BETA.projectId, PROJECTS);
  assert.ok(beta !== null);
  assert.ok(beta.text.includes("POST http://127.0.0.1:8787/reply"), beta.text);
  assert.ok(beta.text.includes('"done": true'), beta.text);
  assert.deepEqual(beta.variables, {}, "it may message none");
  assert.equal(instructionsFor(values, DELTA.projectId, PROJECTS), null);
});

test("only allowed rules count: doubled, incomplete and own-project rules with the switch off name nothing", () => {
  const values = settings({
    pairs: [
      rule(ALPHA, BETA),
      rule(ALPHA, BETA, { model: "sonnet" }),
      rule(ALPHA, GAMMA, { model: "" }),
      rule(ALPHA, ALPHA),
    ],
  });
  assert.equal(instructionsFor(values, ALPHA.projectId, PROJECTS), null);
  const own = settings({ pairs: [rule(ALPHA, ALPHA)], allowSameProject: { [ALPHA.projectId]: true } });
  assert.deepEqual(instructionsFor(own, ALPHA.projectId, PROJECTS)?.variables, { SWITCHBOARD_PROJECTS: "Alpha" });
});

test("a name Paseo lists twice, a name not on one line, a blank one, one over 100 characters and an unlisted project are left out", () => {
  const twins = [
    { projectId: "prj_t1", projectDisplayName: "Twin", projectRootPath: "/projects/t1" },
    { projectId: "prj_t2", projectDisplayName: "Twin", projectRootPath: "/projects/t2" },
  ];
  const odd = [
    { projectId: "prj_line", projectDisplayName: "Two\nLines", projectRootPath: "/projects/line" },
    { projectId: "prj_bidi", projectDisplayName: "Evil‮eman", projectRootPath: "/projects/bidi" },
    { projectId: "prj_blank", projectDisplayName: "   ", projectRootPath: "/projects/blank" },
    { projectId: "prj_long", projectDisplayName: "L".repeat(101), projectRootPath: "/projects/long" },
    { projectId: "prj_edge", projectDisplayName: "E".repeat(100), projectRootPath: "/projects/edge" },
  ];
  const projects = [...PROJECTS, ...twins, ...odd] as unknown as PaseoProject[];
  const targets = [...twins, ...odd, { projectId: "prj_unlisted" }, BETA];
  const told = instructionsFor(settings({ pairs: targets.map((to) => rule(ALPHA, to)) }), ALPHA.projectId, projects);
  assert.deepEqual(told?.variables, { SWITCHBOARD_PROJECTS: `Beta, ${"E".repeat(100)}` });

  // When no target can be named, a sending project that is no target gets no text.
  const none = instructionsFor(
    settings({ pairs: [...twins, { projectId: "prj_unlisted" }].map((to) => rule(ALPHA, to)) }),
    ALPHA.projectId,
    projects,
  );
  assert.equal(none, null);
});

test("SM3: a list in a variable never grows past what a start can carry, and says how many more there are", () => {
  const names = Array.from({ length: 500 }, (_, i) => `${"\u{1f5c2}".repeat(30)}${i}`);
  const value = listValue(names);
  assert.ok(Buffer.byteLength(value) < 17 * 1024, String(Buffer.byteLength(value)));
  const shown = value.split(", ");
  assert.deepEqual(shown.slice(0, -1), names.slice(0, shown.length - 1));
  assert.equal(shown.at(-1), `and ${500 - (shown.length - 1)} more`);
  assert.equal(listValue(names.slice(0, 3)), names.slice(0, 3).join(", "));
});

test("no text while stage 2 is off or while the address does not count", () => {
  assert.equal(instructionsFor(settings({ stage2Enabled: false }), ALPHA.projectId, PROJECTS), null);
  for (const over of [
    { listenAddress: null },
    { listenPort: null },
    { listenAddress: "" },
    { agentAddress: "http://agent-vault.example.com/path" },
    { agentAddress: "ftp://agent-vault.example.com" },
    { agentAddress: "http://user@agent-vault.example.com" },
  ]) {
    assert.equal(instructionsFor(settings(over), ALPHA.projectId, PROJECTS), null, JSON.stringify(over));
  }
  const told = instructionsFor(
    settings({ agentAddress: "https://agent-vault.example.com:8443" }),
    ALPHA.projectId,
    PROJECTS,
  );
  assert.ok(told?.text.includes("POST https://agent-vault.example.com:8443/message"), String(told?.text));
});

test("a project that allows schedules set by agents learns how to set one up, within its limits, even without a rule", () => {
  const values = settings({
    pairs: [],
    agentSchedules: {
      [DELTA.projectId]: {
        enabled: true,
        cap: 2,
        minIntervalMinutes: 60,
        maxExpiryDays: 7,
        allowed: [
          { provider: "claude/opus", mode: "plan" },
          { provider: "bad", mode: "" },
        ],
      },
    },
  });
  const told = instructionsFor(values, DELTA.projectId, PROJECTS);
  assert.ok(told !== null);
  assert.ok(told.text.includes("POST http://127.0.0.1:8787/schedules"), told.text);
  assert.ok(told.text.includes("only if $SWITCHBOARD_SCHEDULES is set"), told.text);
  assert.deepEqual(told.variables, {
    SWITCHBOARD_SCHEDULES:
      "at most 2 at a time, runs at least 60 minutes apart, ending within 7 days, provider and mode one of: claude/opus plan",
  });
  const off = settings({ pairs: [], agentSchedules: { [DELTA.projectId]: { enabled: false } } });
  assert.equal(instructionsFor(off, DELTA.projectId, PROJECTS), null);
});

test("property: the text names the header variables, never a badge, the token or the secret", () => {
  const secretLike = /[0-9a-f]{32}/i;
  fc.assert(
    fc.property(
      fc.constantFrom(ALPHA, BETA, GAMMA, DELTA),
      fc.boolean(),
      fc.boolean(),
      (project, sending, schedules) => {
        const values = settings({
          pairs: sending ? [rule(ALPHA, BETA), rule(GAMMA, DELTA)] : [rule(BETA, ALPHA)],
          agentSchedules: schedules
            ? { [project.projectId]: { enabled: true, allowed: [{ provider: "claude/opus", mode: "plan" }] } }
            : {},
        });
        const told = instructionsFor(values, project.projectId, PROJECTS);
        if (told === null) return;
        const text = [told.text, ...Object.values(told.variables)].join("\n");
        assert.ok(text.includes("$SWITCHBOARD_BADGE") && text.includes("$PASEO_AGENT_ID"), text);
        assert.doesNotMatch(text, secretLike);
        assert.doesNotMatch(text, /Bearer|Authorization/i);
      },
    ),
    propertyOptions({ seed: 45, numRuns: 100 }),
  );
});

test("readInstructions reads the settings, the workspace's project and Paseo's projects: nothing for an invalid document or a workspace without a project, and a read that fails gives its error for the caller's log line beside the text", async (t) => {
  const values = settings();
  /** The reads on a host where ws-alpha is a workspace of Alpha and Paseo lists PROJECTS, changed by `over`. */
  const readsWith = async (over: (host: Host) => void | Promise<void>) => {
    const { host, reads } = await hostReads(t);
    for (const p of PROJECTS) {
      host.projects.set(p.projectId, {
        projectId: p.projectId,
        name: p.projectDisplayName,
        rootPath: p.projectRootPath,
      });
    }
    host.workspaces.set("ws-alpha", {
      id: "ws-alpha",
      projectId: ALPHA.projectId,
      projectName: ALPHA.projectDisplayName,
      cwd: ALPHA.projectRootPath,
      archivedAt: null,
    });
    await host.setSettings(values);
    await over(host);
    return reads;
  };
  const read = async (over: (host: Host) => void | Promise<void>) =>
    readInstructions(await readsWith(over), "ws-alpha", values, { projects: null, projectOf: new Map() });
  const told = instructionsFor(values, ALPHA.projectId, PROJECTS);
  assert.ok(told !== null);
  assert.deepEqual(await read(() => {}), { told, failed: null });
  const failing = new Error("canary");
  for (const over of [
    (host: Host) => host.setSettings({ stage2Enabled: "yes" }),
    (host: Host) => void host.workspaces.delete("ws-alpha"),
  ]) {
    assert.deepEqual(await read(over), { told: null, failed: null });
  }
  for (const call of ["settings.read", "workspace.refresh", "projects.list"] as const) {
    const { told: got, failed } = await read((host) => void (host.fail[call] = failing));
    assert.equal(got?.text, told.text, call);
    assert.equal(failed?.error, failing, call);
  }
});

// ---------------------------------------------------------------------------------------------
// Archive when done: `decideDone` on every combination of its inputs.

const SECRET = Buffer.alloc(32, 7);
const AGENT = "agent-msg-1";
const FROM = "prj-from";
const TO = "prj-to";

const fields = (done: boolean): ThreadFields => ({
  v: 1,
  fromAgent: "agent-origin",
  fromProject: FROM,
  toProject: TO,
  created: "2026-12-04T08:30:00.000Z",
  replies: 1,
  ...(done ? { done: true as const } : {}),
});

const RECORDS = {
  none: undefined,
  "other-holder": sealedRecord(SECRET, "agent-other", fields(true)),
  "not-done": sealedRecord(SECRET, AGENT, fields(false)),
  done: sealedRecord(SECRET, AGENT, fields(true)),
} as const;

const OUTCOMES = ["completed", "failed", "canceled"] as const;
const SECRETS = ["present", "none"] as const;
const SNAPSHOTS = ["none", "other-holder", "done"] as const;
const STOPPED = ["never", "from-start", "during-settings-read"] as const;
const AGENT_READS = ["unread", "unknown", "archived", "open"] as const;
const STATUSES = ["idle", "running"] as const;
const RECORDS_NOW = ["none", "other-holder", "not-done", "done"] as const;
const PLACES = ["target", "other", "none"] as const;
const SETTINGS_STATES = ["ready", "invalid", "unread"] as const;
const BOOLS = [true, false] as const;

interface DoneCase {
  outcome: (typeof OUTCOMES)[number];
  secret: (typeof SECRETS)[number];
  snapshot: (typeof SNAPSHOTS)[number];
  stopped: (typeof STOPPED)[number];
  agentRead: (typeof AGENT_READS)[number];
  status: (typeof STATUSES)[number];
  recordNow: (typeof RECORDS_NOW)[number];
  place: (typeof PLACES)[number];
  settingsState: (typeof SETTINGS_STATES)[number];
  active: boolean;
  stage2: boolean;
  rule: boolean;
  archiveWhenDone: boolean;
}

/** Every combination of the values in `dims`. */
function* product<T extends Record<string, readonly unknown[]>>(dims: T): Generator<{ [K in keyof T]: T[K][number] }> {
  const keys = Object.keys(dims);
  /** The index of each dimension's value, the last dimension counting fastest. */
  const at = keys.map(() => 0);
  for (;;) {
    const combination: Record<string, unknown> = {};
    keys.forEach((key, i) => (combination[key] = dims[key]![at[i]!]));
    yield combination as { [K in keyof T]: T[K][number] };
    let i = keys.length - 1;
    while (i >= 0 && ++at[i]! === dims[keys[i]!]!.length) at[i--] = 0;
    if (i < 0) return;
  }
}

const SETTINGS_VALUES = new Map<string, Settings>();
for (const { active, stage2, rule: hasRule, archiveWhenDone } of product({
  active: BOOLS,
  stage2: BOOLS,
  rule: BOOLS,
  archiveWhenDone: BOOLS,
})) {
  SETTINGS_VALUES.set(
    `${active}/${stage2}/${hasRule}/${archiveWhenDone}`,
    settingsSchema.parse({
      activeIn: active ? "agentbox" : "not-here",
      stage2Enabled: stage2,
      // Without the rule, only the pair the other way round is allowed.
      pairs: [
        hasRule
          ? rule({ projectId: FROM }, { projectId: TO }, { archiveWhenDone })
          : rule({ projectId: TO }, { projectId: FROM }, { archiveWhenDone }),
      ],
    }),
  );
}

/**
 * The decision as GLOSSARY "Archive when done" states it, in its order: the turn, the store, the snapshot,
 * the stop, the agent read again, its record and placement, then the settings, read last.
 */
function expectedDone(c: DoneCase): { reason: string; agentRead: boolean; settingsRead: boolean } {
  const before = (reason: string) => ({ reason, agentRead: false, settingsRead: false });
  const afterAgent = (reason: string) => ({ reason, agentRead: true, settingsRead: false });
  const afterSettings = (reason: string) => ({ reason, agentRead: true, settingsRead: true });
  if (c.outcome !== "completed") return before("outcome-not-completed");
  if (c.secret === "none") return before("no-store");
  if (c.snapshot !== "done") return before("no-thread");
  if (c.stopped === "from-start") return before("plugin-stopped");
  if (c.agentRead === "unread") return afterAgent("agent-unreadable");
  if (c.agentRead === "unknown") return afterAgent("agent-gone");
  if (c.agentRead === "archived") return afterAgent("archived");
  if (c.status !== "idle") return afterAgent("busy");
  if (c.recordNow === "none" || c.recordNow === "other-holder") return afterAgent("no-thread");
  if (c.recordNow === "not-done") return afterAgent("not-done");
  if (c.place !== "target") return afterAgent("thread-elsewhere");
  if (c.stopped === "during-settings-read") return afterSettings("plugin-stopped");
  if (c.settingsState === "unread") return afterSettings("settings-unreadable");
  if (c.settingsState === "invalid") return afterSettings("settings-unknown");
  if (!c.active) return afterSettings("inactive");
  if (!c.stage2) return afterSettings("stage2-off");
  if (!c.rule) return afterSettings("pair-not-allowed");
  if (!c.archiveWhenDone) return afterSettings("switch-off");
  return afterSettings("archive");
}

/** Every agent's normal case: no log line. */
const QUIET = new Set([
  "outcome-not-completed",
  "no-store",
  "agent-gone",
  "archived",
  "no-thread",
  "not-done",
  "switch-off",
  "inactive",
]);

/** The part's count of replies with nothing counted yet: every case's record counts as it stands. */
const NO_COUNTS = emptyThreadState(SECRET);

/**
 * `decideDone` on case `c`, with Paseo as the fake host has it: the message agent in a workspace of the case's place,
 * its record and status as the case says, and the settings stored or their read failing.
 */
async function runDone(
  c: DoneCase,
  { host, module, paseo }: HostReads,
): Promise<{ decision: DoneDecision; agentRead: boolean; settingsRead: boolean }> {
  let stopped = c.stopped === "from-start";
  let agentRead = false;
  let settingsRead = false;
  const unreadError = new Error("canary-unread");
  host.agents.clear();
  host.workspaces.clear();
  if (c.agentRead === "archived" || c.agentRead === "open") {
    const record = RECORDS[c.recordNow];
    addAgent(host, AGENT, c.place === "none" ? null : { id: c.place === "target" ? TO : FROM, name: "Web-shop" }, {
      // Paseo keeps metadata as JSON.
      metadata: record === undefined ? {} : withRecord(JSON.parse(JSON.stringify(record))),
      archivedAt: c.agentRead === "archived" ? "2026-12-04T09:00:00.000Z" : null,
      running: c.status === "running",
    });
  }
  if (c.settingsState === "invalid") await host.setSettings({ stage2Enabled: "yes" });
  else await host.setSettings(SETTINGS_VALUES.get(`${c.active}/${c.stage2}/${c.rule}/${c.archiveWhenDone}`)!);
  host.paced.by = async (call) => {
    if (call.op === "agent.refresh") {
      assert.equal(call.id, AGENT);
      agentRead = true;
      if (c.agentRead === "unread") throw unreadError;
    }
    if (call.op === "settings.read") {
      settingsRead = true;
      if (c.stopped === "during-settings-read") stopped = true;
      if (c.settingsState === "unread") throw unreadError;
    }
  };
  const counts = await NO_COUNTS;
  const deps: DoneDecisionDeps = {
    // Without the keys the part has no records either.
    threads: () => (c.secret === "present" ? counts : null),
    reads: (handed) => {
      assert.equal(handed, paseo, "the reads use the Paseo handle the hook gave");
      return module.on(handed);
    },
    stopped: () => stopped,
    active: (values) => values.activeIn === "agentbox",
  };
  const snapshot = c.snapshot === "none" ? undefined : RECORDS[c.snapshot];
  const event = {
    agent: { id: AGENT, metadata: snapshot === undefined ? {} : withRecord(snapshot) },
    turnId: "t1",
    outcome: { kind: c.outcome },
  } as unknown as TurnAfter;
  const decision = await decideDone(deps, event, paseo);
  return { decision, agentRead, settingsRead };
}

test("decideDone on every combination of its inputs: one reason each, the agent read only after the snapshot, the settings last", async (t) => {
  const onHost = await hostReads(t);
  let cases = 0;
  const reasons = new Set<string>();
  for (const c of product({
    outcome: OUTCOMES,
    secret: SECRETS,
    snapshot: SNAPSHOTS,
    stopped: STOPPED,
    agentRead: AGENT_READS,
    status: STATUSES,
    recordNow: RECORDS_NOW,
    place: PLACES,
    settingsState: SETTINGS_STATES,
    active: BOOLS,
    stage2: BOOLS,
    rule: BOOLS,
    archiveWhenDone: BOOLS,
  })) {
    cases++;
    const expected = expectedDone(c);
    const { decision, agentRead, settingsRead } = await runDone(c, onHost);
    const label = JSON.stringify(c);
    const got = decision.archive ? "archive" : decision.reason;
    if (got !== expected.reason) assert.fail(`${label}: ${got}, expected ${expected.reason}`);
    if (!decision.archive && decision.quiet !== QUIET.has(decision.reason))
      assert.fail(`${label}: quiet ${decision.quiet}`);
    if (agentRead !== expected.agentRead || settingsRead !== expected.settingsRead) {
      assert.fail(`${label}: agent read ${agentRead}, settings read ${settingsRead}`);
    }
    if (!decision.archive && (decision.reason === "agent-unreadable" || decision.reason === "settings-unreadable"))
      assert.equal((decision.error as Error).message, "canary-unread");
    reasons.add(got);
  }
  assert.equal(cases, 3 * 2 * 3 * 3 * 4 * 2 * 4 * 3 * 3 * 2 * 2 * 2 * 2);
  assert.equal(reasons.size, 17, [...reasons].join(", "));
});

test("archive when done's log lines carry the agent's ID and fixed words, nothing of an error's message", () => {
  const error = Object.assign(new Error("canary text of a message"), { code: "ECONNRESET" });
  const lines = [
    doneText.archived(AGENT),
    doneText.kept(AGENT, "pair-not-allowed"),
    doneText.agentUnread(AGENT, error),
    doneText.settingsUnread(AGENT, error),
    doneText.archiveFailed(AGENT, error),
    doneText.unexpected(AGENT, error),
  ];
  for (const line of lines) {
    assert.match(line, /^switchboard: /);
    assert.ok(line.includes(AGENT), line);
    assert.ok(!line.includes("canary"), line);
  }
  assert.equal(
    doneText.kept(AGENT, "pair-not-allowed"),
    `switchboard: message agent ${AGENT}: not archived when done (pair-not-allowed)`,
  );
});
