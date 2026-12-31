// Whether the Claude account a chat would get as it opens now has room for it (`roomForStart` in
// server/claude-accounts.ts): judged is the account an open gives, by the same functions, and asking changes nothing.
// Invariant C17. What an open gives, and what counts as room, is tested in test/claude.plugin.test.ts and
// test/claude.model.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { createClaudeAccounts, OPEN_ACCOUNT_MS } from "../server/claude-accounts";
import { DataFolder } from "../server/data-dir";
import { Lifetime } from "../server/lifetime";
import type { PaseoCalls } from "../server/stop";
import { HOUR, MINUTE, PROBE_MODEL, type CheckAnswer } from "../shared/claude-model";
import type { ClaudeSettings } from "../shared/claude-settings";
import { createHarness, until } from "./harness";
import { manualClock } from "./manual-clock";
import { propertyOptions } from "./property";

const MODEL = "claude-opus-5";
/** What the gateway says of an account, or of an account with a model (`a claude-opus-5`). */
type Says =
  { used: number; week?: number; resets?: number; without?: "5h" | "7d" } | "refuses" | "fails" | "page" | "never";

/** The accounts part alone on the fake host: accounts a, b and c, a in use, none checked by itself. */
function stage(
  settings: Partial<ClaudeSettings> = {},
  saysNow: Record<string, Says> = {},
  before: (h: ReturnType<typeof createHarness>) => void = () => undefined,
) {
  const h = createHarness(
    {},
    {
      gatewayUrl: "https://gateway.example.com/{account}",
      probe: false,
      accounts: ["a", "b", "c"].map((name) => ({ name, label: "", tokenCreated: "", autoSelect: true })),
      activeAccount: "a",
      ...settings,
    },
  );
  before(h);
  const time = manualClock();
  const logs: string[] = [];
  const says: Record<string, Says> = { a: { used: 0.2 }, b: { used: 0.2 }, c: { used: 0.2 }, ...saysNow };
  const asked: string[] = [];
  /** Ends each check that never answers, as the plugin's own check does by its time limit. */
  const timesOut: (() => void)[] = [];
  const lifetime = new Lifetime({ clock: time.clock });
  const probe = async (url: string, _signal?: AbortSignal, model = PROBE_MODEL): Promise<CheckAnswer> => {
    const account = /^https:\/\/gateway\.example\.com\/([a-z]+)\//.exec(url)![1]!;
    asked.push(model === PROBE_MODEL ? account : `${account} ${model}`);
    const say = says[`${account} ${model}`] ?? says[account]!;
    if (say === "never") return new Promise((_, reject) => timesOut.push(() => reject(new Error("no answer"))));
    if (say === "fails") return { status: 529, headers: { "request-id": "req_1" } };
    // Something on the way answers with a page of its own.
    if (say === "page") return { status: 200, headers: {} };
    const at = time.clock.wall().getTime();
    const { used, week = 0.1, resets = 2 * HOUR, without } = say === "refuses" ? { used: 1 } : say;
    const headers = Object.entries({
      "anthropic-ratelimit-unified-status": say === "refuses" ? "rejected" : "allowed",
      "anthropic-ratelimit-unified-5h-utilization": String(used),
      "anthropic-ratelimit-unified-5h-reset": String(Math.round((at + resets) / 1000)),
      "anthropic-ratelimit-unified-7d-utilization": String(week),
      "anthropic-ratelimit-unified-7d-reset": String(Math.round((at + 72 * HOUR) / 1000)),
    }).filter(([name]) => without === undefined || !name.includes(`-${without}-`));
    return { status: say === "refuses" ? 429 : 200, headers: Object.fromEntries(headers) };
  };
  const accounts = createClaudeAccounts(lifetime.host(h.server), {
    lifetime,
    log: (line) => logs.push(line),
    data: new DataFolder(join(h.dir, "data"), lifetime),
    workspace: async () => ({ projectId: "prj_1", projectName: "Alpha", untrusted: false }),
    probe,
    changeAccount: () => assert.fail("not reached"),
    agentOf: () => null,
  });
  /** The chats Paseo has: it registers a new one only after its first open. */
  const chats = new Set<string>();
  const agent = (id: string) => ({
    refresh: async () =>
      chats.has(id) ? { agent: { id, model: MODEL, archivedAt: null, lastUserMessageAt: null } } : null,
  });
  const paseo = { agents: { ref: agent } } as unknown as PaseoCalls;
  /** The chat opens; a new one is created, by who names its model first as the queue does. */
  const open = async (agentId: string) => {
    if (!chats.has(agentId)) accounts.chatToCome(agentId, MODEL);
    const opened = await accounts.accountForOpen(
      paseo,
      { agentId, workspaceId: "ws-a", provider: "claude", purpose: "interactive" },
      lifetime.deadline(OPEN_ACCOUNT_MS),
    );
    chats.add(agentId);
    return opened;
  };
  const room = (model = MODEL, agentId: string | null = null) => accounts.roomForStart("prj_1", model, agentId);
  /** All that a move, a wait or a word to the owner would show in. */
  const traces = () => {
    const { switches, waiting, agents } = accounts.status();
    return structuredClone({ switches, waiting, agents, told: h.notifications, logs });
  };
  return { h, time, logs, says, asked, timesOut, accounts, open, room, traces };
}

const at = (clock: ReturnType<typeof stage>["time"], ms: number) => clock.clock.wall().getTime() + ms;

test("C17: an account below 70 % of both limits has room, one above has none, and one at its limit says when it is free", async () => {
  const { room, says, time } = stage();
  assert.deepEqual(await room(), { answer: "room", account: "a" });
  time.advance(10 * MINUTE);
  says.a = { used: 0.2, week: 0.7 };
  assert.deepEqual(await room(), { answer: "none", account: "a", why: "runningLow" });
  time.advance(10 * MINUTE);
  says.a = "refuses";
  assert.deepEqual(await room(), { answer: "none", account: "a", why: "atLimit", until: at(time, 2 * HOUR) });
});

test("C17: an account whose window runs out before its reset has no room, though little of it is used", async () => {
  const { room, says, time } = stage();
  await room();
  time.advance(10 * MINUTE);
  says.a = { used: 0.5, resets: 110 * MINUTE };
  assert.deepEqual(await room(), { answer: "none", account: "a", why: "runningLow" });
});

test("C17: room on another account doesn't count before the chat's own is at its limit; then the one it would open with does", async () => {
  const { room, says, time } = stage({ autoSwitch: true }, { a: { used: 0.9 } });
  assert.deepEqual(await room(), { answer: "none", account: "a", why: "runningLow" });
  time.advance(10 * MINUTE);
  says.a = "refuses";
  assert.deepEqual(await room(), { answer: "room", account: "b" });
  time.advance(10 * MINUTE);
  Object.assign(says, { b: "refuses", c: "refuses", a: { used: 1, resets: 3 * HOUR } });
  assert.deepEqual(await room(), { answer: "none", account: "a", why: "atLimit", until: at(time, 2 * HOUR) });
  const off = stage({ autoSwitch: false }, { a: "refuses" });
  assert.equal((await off.room()).answer, "none", "without switching the others don't matter");
});

test("C17: a check that failed, never answers or is missing is unknown, never room, and never keeps the answer waiting", async () => {
  const failed = stage({}, { a: "fails" });
  assert.deepEqual(await failed.room(), { answer: "unknown", account: "a", why: "checkFailed", error: "anthropic" });
  const model = stage({}, { [`a ${MODEL}`]: "fails" });
  const answer = { answer: "unknown", account: "a", why: "checkFailed", error: "anthropic" };
  assert.deepEqual(await model.room(), answer, "the general check says nothing of the model's own limit");
  for (const which of ["a", `a ${MODEL}`]) {
    const on = stage();
    assert.equal((await on.room()).answer, "room");
    on.time.advance(10 * MINUTE);
    on.says[which] = "never";
    const before = on.asked.length;
    const asked = on.room();
    await until(() => on.asked.length === before + 2, "both checks are asked for");
    on.time.advance(OPEN_ACCOUNT_MS);
    assert.deepEqual(await asked, { answer: "unknown", account: "a", why: "notChecked" }, `${which}: ten minutes old`);
  }
});

test("C17: an answer without the numbers of both limits is unknown, never room", async () => {
  const answer = { answer: "unknown", account: "a", why: "noNumbers" };
  for (const which of ["a", `a ${MODEL}`])
    for (const say of ["page", { used: 0.2, without: "5h" }, { used: 0.2, without: "7d" }] as const)
      assert.deepEqual(await stage({}, { [which]: say }).room(), answer, `${which}: ${JSON.stringify(say)}`);
  const full = stage({}, { a: { used: 0.2, week: 1, without: "5h" } });
  assert.equal((await full.room()).answer, "none", "a limit it does name counts");
});

test("C17: a model no check can be made with is unknown, never room; the general check's own needs no second one", async () => {
  for (const model of ["opus", "gpt-5", `claude-${"x".repeat(200)}`]) {
    const { room } = stage();
    assert.deepEqual(await room(model), { answer: "unknown", account: "a", why: "modelNotChecked" }, model);
  }
  assert.equal(
    (await stage({}, { a: "refuses" }).room("opus")).answer,
    "none",
    "a limit of the account counts for all",
  );
  for (const model of [PROBE_MODEL, `${PROBE_MODEL}[1m]`]) {
    const { room, asked } = stage();
    assert.deepEqual(await room(model), { answer: "room", account: "a" }, model);
    assert.deepEqual(asked, ["a"]);
  }
});

test("C17: without the settings, an account or a gateway address it is unknown, and says which", async () => {
  assert.deepEqual(await stage({ gatewayUrl: "" }).room(), { answer: "unknown", why: "noGateway" });
  assert.deepEqual(await stage({ activeAccount: "" }).room(), { answer: "unknown", why: "noAccount" });
  assert.deepEqual(await stage({ providers: ["other"] }).room(), { answer: "unknown", why: "noAccount" });
  assert.deepEqual(await stage({ accounts: [], activeAccount: "" }).room(), { answer: "unknown", why: "noAccount" });
  const failed = stage({}, {}, (h) => void (h.fail["settings.read"] = true));
  assert.deepEqual(await failed.room(), { answer: "unknown", why: "settings" });
  const slow = stage({}, {}, (h) => void (h.hang["settings.read"] = true));
  const asked = slow.room();
  slow.time.advance(OPEN_ACCOUNT_MS);
  assert.deepEqual(await asked, { answer: "unknown", why: "settings" }, "not read in time");
});

test("C17: a check younger than a round's counts, so asking every minute asks the gateway only once in a round", async () => {
  const { room, asked, time } = stage();
  for (let minute = 0; minute < 9; minute++) {
    assert.equal((await room()).answer, "room");
    time.advance(MINUTE);
  }
  assert.deepEqual(asked.sort(), ["a", `a ${MODEL}`]);
  await room();
  assert.equal(asked.length, 4);
});

const says = fc.oneof(
  fc.record({ used: fc.constantFrom(0.1, 0.69, 0.7, 0.95), week: fc.constantFrom(0.1, 0.8) }),
  fc.constantFrom<Says>("refuses", "fails", "page"),
);
const names = ["a", "b", "c"] as const;

test("C17: asked is the account the open right after gets, and asking leaves nothing behind, over random settings, limits and moves", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        autoSwitch: fc.boolean(),
        activeAccount: fc.constantFrom(...names),
        projectAccounts: fc.oneof(fc.constant({}), fc.record({ prj_1: fc.constantFrom(...names) })),
        accountOrder: fc.oneof(fc.constant(undefined), fc.shuffledSubarray([...names])),
      }),
      fc.array(
        fc.record({
          says: fc.dictionary(fc.constantFrom(...names.flatMap((n) => [n, `${n} ${MODEL}`])), says),
          minutes: fc.constantFrom(0, 5, 31, 130),
          again: fc.boolean(),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      async ({ accountOrder, ...settings }, rounds) => {
        const on = stage({ ...settings, ...(accountOrder ? { accountOrder } : {}) });
        for (const [i, round] of rounds.entries()) {
          Object.assign(on.says, round.says);
          on.time.advance(round.minutes * MINUTE);
          const agentId = round.again ? "chat-0" : `chat-${i}`;
          const before = on.traces();
          const room = await on.room(MODEL, agentId);
          assert.deepEqual(on.traces(), before, "asking moved, noted or told something");
          assert.ok("account" in room, JSON.stringify(room));
          const opened = await on.open(agentId);
          assert.equal(room.account, opened?.account, `round ${i}`);
          // Room only on numbers of now: neither of its two checks says no, or nothing.
          if (room.answer === "room")
            for (const say of [on.says[room.account]!, on.says[`${room.account} ${MODEL}`]])
              assert.ok(say === undefined || round.minutes < 10 || typeof say !== "string", JSON.stringify(on.says));
        }
        await on.accounts.idle();
      },
    ),
    propertyOptions({ seed: 20261228, numRuns: 150 }),
  );
});

test("C17: an agent whose turn failed is seen to while its account is checked and while it waits for one, and no longer once it is left alone", async () => {
  const { h, time, says, timesOut, accounts, open } = stage({ autoSwitch: true }, { b: "refuses", c: "refuses" });
  const failed = { outcome: { kind: "failed" }, agent: { id: "agent-1", provider: "claude", background: false } };
  const ends = () => h.runHook("agent.turn.after", failed);
  await until(() => accounts.gatewaySet() === true, "the settings are read");
  await open("agent-1");
  assert.equal(accounts.seesTo("agent-1"), null);
  time.advance(10 * MINUTE);
  says.a = "never";
  void ends();
  await until(() => accounts.seesTo("agent-1") === "decides", "its account is checked");
  await until(() => {
    for (const end of timesOut.splice(0)) end();
    return accounts.seesTo("agent-1") === null;
  }, "no answer: it is left alone");

  time.advance(10 * MINUTE);
  says.a = "refuses";
  void ends();
  await until(() => accounts.seesTo("agent-1") === "waits", "every account is at its limit");
  // With automatic switching off nothing has it go on, whatever room there is later.
  h.setClaudeSettings({ autoSwitch: false });
  await until(() => accounts.seesTo("agent-1") === null, "switched off");
  h.setClaudeSettings({ autoSwitch: true });
  await until(() => accounts.seesTo("agent-1") === "waits", "switched on again");
  accounts.forget("agent-1");
  await until(() => accounts.seesTo("agent-1") === null, "archived");
});

test("C17: an agent that waits is seen to no longer once the gateway's address or every account it could get is gone, and again once they are back", async () => {
  const { h, accounts, open } = stage({ autoSwitch: true }, { a: "refuses", b: "refuses", c: "refuses" });
  await until(() => accounts.gatewaySet() === true, "the settings are read");
  await open("agent-1");
  void h.runHook("agent.turn.after", {
    outcome: { kind: "failed" },
    agent: { id: "agent-1", provider: "claude", background: false },
  });
  await until(() => accounts.seesTo("agent-1") === "waits", "every account is at its limit");
  const before = h.claudeSettings();
  const gone: [string, Partial<ClaudeSettings>][] = [
    ["no address", { gatewayUrl: "" }],
    ["an address no box reaches", { gatewayUrl: "http://localhost:8080/{account}" }],
    ["no account on the list", { accounts: [], activeAccount: "" }],
    ["no account for its project", { activeAccount: "" }],
  ];
  for (const [what, change] of gone) {
    h.setClaudeSettings(change);
    await until(() => accounts.seesTo("agent-1") === null, `${what}: nothing has it go on`);
    h.setClaudeSettings(before);
    await until(() => accounts.seesTo("agent-1") === "waits", `${what}: it goes on by itself again`);
  }
  // Where another account is left it may get that one.
  h.setClaudeSettings({ accounts: before.accounts.filter(({ name }) => name !== "a"), activeAccount: "b" });
  await until(() => accounts.status().waiting.length === 1 && accounts.label("a") === "a", "a is off the list");
  assert.equal(accounts.seesTo("agent-1"), "waits");
});

test("C17: while the settings were not read an agent that waited before the start is seen to, whatever is set", async () => {
  const waited = { projectId: "prj_1", projectName: "Alpha", from: "a", since: 1 };
  const { h, logs, accounts } = stage({ autoSwitch: true, gatewayUrl: "" }, {}, (host) => {
    mkdirSync(join(host.dir, "data"), { recursive: true });
    writeFileSync(join(host.dir, "data", "claude-waiting.json"), JSON.stringify({ "agent-1": waited }));
    host.fail["settings.read"] = true;
  });
  await until(() => logs.some((line) => line.includes("trying again")), "the settings can't be read");
  assert.equal(accounts.gatewaySet(), null);
  assert.equal(accounts.seesTo("agent-1"), "waits");
  h.fail["settings.read"] = false;
  h.setClaudeSettings({ gatewayUrl: "" });
  await until(() => accounts.seesTo("agent-1") === null, "the settings say there is no gateway");
});

test("C17: whether a gateway is set is not known before the settings were read, and no address is none", async () => {
  const { accounts } = stage({ gatewayUrl: "" });
  assert.equal(accounts.gatewaySet(), null);
  await until(() => accounts.gatewaySet() === false, "the settings say none");
});
