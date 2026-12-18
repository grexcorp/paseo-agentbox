// Ported from Switchboard's `test/settings.test.ts`, its stage 1 part: the settings document as the part
// registers it, through the part's start. The document is `messages` here (Switchboard's was `switchboard`);
// its stage 2 RPCs come with their stage.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Host } from "./switchboard/harness";
import { start as startRuns } from "./switchboard/runs";

const start = (t: TestContext): Promise<Host> => startRuns(t, {});

test("the part registers a host-scope settings document with the id messages", async (t) => {
  const host = await start(t);
  const definition = host.settingsDefinition();
  assert.equal(definition.id, "messages");
  assert.equal(definition.scope, "host");
});

test("settings: pushLanguage is en by default and can be de", async (t) => {
  const host = await start(t);
  const schema = host.settingsDefinition().schema;
  assert.equal(schema.parse({}).pushLanguage, "en");
  assert.equal(schema.parse({ pushLanguage: "de" }).pushLanguage, "de");
  assert.equal(schema.safeParse({ pushLanguage: "fr" }).success, false);
});

test("settings: schedules is empty by default; an entry is { scheduleId, push } with push on by default", async (t) => {
  const host = await start(t);
  const schema = host.settingsDefinition().schema;
  assert.deepEqual(schema.parse({}).schedules, []);
  assert.deepEqual(schema.parse({ schedules: [{ scheduleId: "sched-1" }] }).schedules, [
    { scheduleId: "sched-1", push: true },
  ]);
  assert.deepEqual(schema.parse({ schedules: [{ scheduleId: "sched-2", push: false }] }).schedules, [
    { scheduleId: "sched-2", push: false },
  ]);
});

// Switchboard's GLOSSARY "Waiting for a first run": when the owner switched a schedule on; a value that does not parse is dropped.
test("settings: a schedule keeps when it was switched on; a since that does not parse is left out and keeps the document valid", async (t) => {
  const host = await start(t);
  const schema = host.settingsDefinition().schema;
  const since = "2026-12-04T08:00:00.000Z";
  assert.deepEqual(schema.parse({ schedules: [{ scheduleId: "sched-1", since }] }).schedules, [
    { scheduleId: "sched-1", push: true, since },
  ]);
  for (const bad of [true, "x".repeat(65)]) {
    const parsed = schema.safeParse({ schedules: [{ scheduleId: "sched-1", since: bad }] });
    assert.equal(parsed.success, true);
    const [entry] = parsed.data!.schedules;
    assert.deepEqual([entry?.scheduleId, entry?.push, entry?.since], ["sched-1", true, undefined]);
    // Stored as JSON, the entry then has no `since` at all.
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.data!.schedules)), [{ scheduleId: "sched-1", push: true }]);
  }
});

// Switchboard's GLOSSARY "Silent confirmed": per schedule ID the start of its newest run when the owner answered "The prompt already has it".
// Without Switchboard's case of 501 entries, which is a cap here that refuses the whole document (SB2, `test/sb-settings.test.ts`).
test("settings: silentConfirmed is empty by default; a value that does not parse counts as nothing confirmed and keeps the document valid", async (t) => {
  const host = await start(t);
  const schema = host.settingsDefinition().schema;
  assert.deepEqual(schema.parse({}).silentConfirmed, {});
  const kept = { "sched-1": "2026-12-04T08:00:00.000Z" };
  assert.deepEqual(schema.parse({ silentConfirmed: kept }).silentConfirmed, kept);
  for (const bad of ["sched-1", { "sched-1": true }]) {
    const parsed = schema.safeParse({ schedules: [{ scheduleId: "sched-1" }], silentConfirmed: bad });
    assert.equal(parsed.success, true);
    assert.deepEqual(parsed.data!.silentConfirmed, {});
    assert.deepEqual(parsed.data!.schedules, [{ scheduleId: "sched-1", push: true }]);
  }
});
