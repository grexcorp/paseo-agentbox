// Paseo's value forms in one place (shared/paseo-values.ts): a model reference split at its first slash, as Paseo
// splits it, and a point in time read as an instant and shown through the client's clock. That no other file
// does it by itself: test/paseo-values.tree.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dayClock } from "../client/clock";
import { fitsAsProvider, modelRef, paseoTime, splitModelRef, writtenModelRef } from "../shared/paseo-values";

test("a model reference is split at its first slash: the provider, then the whole rest as the model ID, with one or two slashes in it", () => {
  assert.deepEqual(splitModelRef("claude/opus"), { provider: "claude", model: "opus" });
  assert.deepEqual(splitModelRef("opencode/anthropic/claude-sonnet-4-5"), {
    provider: "opencode",
    model: "anthropic/claude-sonnet-4-5",
  });
  assert.deepEqual(splitModelRef("opencode/openrouter/openai/gpt-5"), {
    provider: "opencode",
    model: "openrouter/openai/gpt-5",
  });
  assert.equal(splitModelRef("claude"), null);
  for (const [provider, model] of [
    ["claude", "opus"],
    ["opencode", "anthropic/claude-sonnet-4-5"],
    ["opencode", "openrouter/openai/gpt-5"],
  ] as const) {
    assert.equal(modelRef(provider, model), `${provider}/${model}`);
    assert.deepEqual(splitModelRef(modelRef(provider, model)), { provider, model }, "joined and split again, the same");
    assert.ok(writtenModelRef(modelRef(provider, model)), "a reference written in full");
  }
  assert.ok(!writtenModelRef("claude"), "no model");
  assert.ok(!writtenModelRef("claude/-x"), "a model that reads as an option");
  assert.ok(!writtenModelRef("claude//opus"), "an empty segment after the provider");
  assert.ok(fitsAsProvider("opencode") && !fitsAsProvider("open/code"), "a provider holds no slash");
});

test("a point in time Paseo gives is read as an instant, with Z or with an offset; one that cannot be read is null, never text", () => {
  assert.equal(paseoTime("2026-12-15T01:00:00.000Z"), Date.UTC(2026, 11, 15, 1, 0));
  assert.equal(paseoTime("2026-12-15T03:00:00+02:00"), Date.UTC(2026, 11, 15, 1, 0));
  assert.equal(paseoTime("tomorrow-ish"), null);
  assert.equal(paseoTime(""), null);
  assert.equal(paseoTime(null), null);
});

test("a date and clock time in the reader's zone: the same instant with Z or with an offset reads the same, at the local hour and day", () => {
  const z = paseoTime("2026-12-15T01:00:00.000Z")!;
  const offset = paseoTime("2026-12-15T03:00:00+02:00")!;
  assert.equal(dayClock(offset), dayClock(z));
  assert.equal(
    dayClock(z),
    new Date(z).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
  );
});
