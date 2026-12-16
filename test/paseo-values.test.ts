// Paseo's value forms in one place (shared/paseo-values.ts): a model reference split at its first slash, as Paseo
// splits it, and a point in time read as an instant and shown through the client's clock. With the source check that
// no other file splits or joins a model reference by itself (CONTRIBUTING.md, "Known classes", "A value format
// assumed from Paseo").
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { dayClock } from "../client/clock";
import { fitsAsProvider, modelRef, paseoTime, splitModelRef, writtenModelRef } from "../shared/paseo-values";
import { nodesIn, parseSource } from "./source-code";
import { sourcesIn } from "./sources";

test("a model reference is split at its first slash: the provider, then the whole rest as the model ID, with one or two slashes in it", () => {
  assert.deepEqual(splitModelRef("claude/opus"), { provider: "claude", model: "opus" });
  assert.deepEqual(splitModelRef("opencode/anthropic/claude-sonnet-4-5"), { provider: "opencode", model: "anthropic/claude-sonnet-4-5" });
  assert.deepEqual(splitModelRef("opencode/openrouter/openai/gpt-5"), { provider: "opencode", model: "openrouter/openai/gpt-5" });
  assert.equal(splitModelRef("claude"), null);
  for (const [provider, model] of [["claude", "opus"], ["opencode", "anthropic/claude-sonnet-4-5"], ["opencode", "openrouter/openai/gpt-5"]] as const) {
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
  const local = new Date(z);
  const time = `${String(local.getHours()).padStart(2, "0")}:${String(local.getMinutes()).padStart(2, "0")}`;
  assert.match(dayClock(z), new RegExp(`^${local.getDate()} \\S+ ${time}$`));
});

/** The module that holds Paseo's value forms; the only file the source check lets split or join a model reference. */
const MODULE = "shared/paseo-values.ts";
/** Where model references are handled: the app, the code both share and the Switchboard part's server. */
const CHECKED = ["client", "shared", "server/switchboard"];
/** The string methods that split, search or cut a text at a character. */
const AT_A_CHARACTER = new Set(["split", "indexOf", "lastIndexOf", "includes", "startsWith", "endsWith", "search", "match", "replace", "replaceAll"]);

/**
 * The slashes in other files that are no model reference, each with the text of its code and why. Kept short: a new
 * one is a question for review, not a way around the check.
 */
const NOT_A_MODEL_REF: ReadonlyArray<{ file: string; code: string; why: string }> = [
  { file: "shared/boxes.ts", code: `withoutTrailing(rootPath, "/").split("/")`, why: "a project's root path, cut to its last folder" },
  { file: "server/switchboard/cron.ts", code: `part.split("/")`, why: "a cron field's step (`*/5`)" },
  { file: "server/switchboard/request-decision.ts", code: `root.startsWith("/")`, why: "whether a project's root path is absolute" },
  { file: "client/boxes-view.ts", code: "`${boxKey(name)!}/${nth}`", why: "the key of a box name's second and later rows" },
  { file: "client/bundle-picker.tsx", code: "`${key}/${service.name}`", why: "a React key of a bundle's service" },
];

/**
 * Whether `node` is a slash alone: a string or a template without substitutions that is just "/", or a regular
 * expression that matches just one (`/\//`). A longer text with a slash (`"http://"`, `"~/"`) cuts at no slash.
 */
function isSlash(node: ts.Node): boolean {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text === "/";
  if (ts.isRegularExpressionLiteral(node)) return /^\/(\\\/|\[\/\])\/[a-z]*$/.test(node.text);
  return false;
}

/**
 * Every place in `files` (path to code) outside `MODULE` that splits, searches or cuts a text at a slash (a method of
 * `AT_A_CHARACTER` given a slash) or joins two values with one (`${a}/${b}`), as `file: code`.
 */
function slashHandling(files: ReadonlyArray<readonly [string, string]>): string[] {
  const found: string[] = [];
  for (const [file, code] of files) {
    if (file === MODULE) continue;
    for (const n of nodesIn(parseSource(file, code))) {
      const atSlash =
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        AT_A_CHARACTER.has(n.expression.name.text) &&
        n.arguments[0] !== undefined &&
        isSlash(n.arguments[0]);
      const joined = ts.isTemplateExpression(n) && n.templateSpans.slice(0, -1).some((span) => span.literal.text === "/");
      if (atSlash || joined) found.push(`${file}: ${n.getText()}`);
    }
  }
  return found;
}

const allowed = (hit: string) => NOT_A_MODEL_REF.some((a) => hit === `${a.file}: ${a.code}`);

test("KE: no file but shared/paseo-values.ts splits or joins a model reference: no split, search or cut at a slash and no `${a}/${b}` in the app, the shared code and the Switchboard part, but the listed slashes that are no model reference", () => {
  const hits = slashHandling(sourcesIn(CHECKED));
  assert.deepEqual(hits.filter((hit) => !allowed(hit)), []);
  // Each listed exception is still there, so the list says what the code does.
  assert.deepEqual(NOT_A_MODEL_REF.filter((a) => !hits.includes(`${a.file}: ${a.code}`)), []);
});

test("KE: the model reference check finds a split, a search and a cut at a slash and a join, in every form, and none in the module", () => {
  const planted: Array<[string, string]> = [
    ["client/a.ts", `const [p, m] = ref.split("/", 2);`],
    ["client/b.ts", `const at = ref.indexOf("/");`],
    ["client/c.ts", "const p = ref.slice(0, ref.indexOf(`/`));"],
    ["client/d.ts", `const parts = ref.split(/\\//);`],
    ["client/e.ts", "const ref = `${rule.provider}/${rule.model}`;"],
    ["client/f.ts", `const bad = provider.includes("/");`],
    ["client/h.ts", `const parts = ref.split(/[/]/g);`],
    [MODULE, `const at = ref.indexOf("/"); const r = \`\${p}/\${m}\`;`],
  ];
  assert.deepEqual(slashHandling(planted), [
    `client/a.ts: ref.split("/", 2)`,
    `client/b.ts: ref.indexOf("/")`,
    "client/c.ts: ref.indexOf(`/`)",
    `client/d.ts: ref.split(/\\//)`,
    "client/e.ts: `${rule.provider}/${rule.model}`",
    `client/f.ts: provider.includes("/")`,
    `client/h.ts: ref.split(/[/]/g)`,
  ]);
  // A URL's path, a text that only ends in a slash, or a longer text with a slash in it cuts or joins at no slash.
  assert.deepEqual(slashHandling([["client/g.ts", "const u = `${base}/v1/messages`; const v = `${a}/`; url.startsWith(\"http://\"); t.replace(/https?:\\/\\//, \"\");"]]), []);
});
