// Paseo's value forms in one place (shared/paseo-values.ts): a model reference split at its first slash, as Paseo
// splits it, and a point in time read as an instant and shown through the client's clock. With the source check that
// no other file splits or joins a model reference by itself (docs/classes/assumed-paseo-format.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { dayClock } from "../client/clock";
import { fitsAsProvider, modelRef, paseoTime, splitModelRef, writtenModelRef } from "../shared/paseo-values";
import { nodesIn, parseSource } from "./source-code";
import { sourcesIn } from "./sources";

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

/** The module that holds Paseo's value forms; the only file the source check lets split or join a model reference. */
const MODULE = "shared/paseo-values.ts";
/** Where model references are handled: the app, the code both share and the Switchboard part's server. */
const CHECKED = ["client", "shared", "server/switchboard"];
/** The methods that split, search or cut a text at a character, or join a list's items with one. */
const AT_A_CHARACTER = new Set([
  "split",
  "indexOf",
  "lastIndexOf",
  "includes",
  "startsWith",
  "endsWith",
  "search",
  "match",
  "replace",
  "replaceAll",
  "join",
]);

/**
 * The slashes in other files that are no model reference, each with the text of its code and why. Kept short: a new
 * one is a question for review, not a way around the check.
 */
const NOT_A_MODEL_REF: ReadonlyArray<{ file: string; code: string; why: string }> = [
  {
    file: "shared/boxes.ts",
    code: `withoutTrailing(rootPath, "/").split("/")`,
    why: "a project's root path, cut to its last folder",
  },
  { file: "server/switchboard/cron.ts", code: `part.split("/")`, why: "a cron field's step (`*/5`)" },
  {
    file: "server/switchboard/request-decision.ts",
    code: `root.startsWith("/")`,
    why: "whether a project's root path is absolute",
  },
  {
    file: "client/boxes-view.ts",
    code: "`${boxKey(name)!}/${nth}`",
    why: "the key of a box name's second and later rows",
  },
  { file: "shared/box-files.ts", code: `name.includes("/")`, why: "whether a file's name would be a path" },
  {
    file: "client/box-files-transfer.ts",
    code: `(file.webkitRelativePath || file.name).split("/")`,
    why: "a picked folder's file, by the names of its path",
  },
  { file: "client/box-files-transfer.ts", code: `path.join("/")`, why: "one text for a file's path" },
  { file: "client/box-files-view.ts", code: `path.split("/")`, why: "the names of a folder's path" },
  { file: "shared/box-mode-commands.ts", code: `path.split("/")`, why: "the names of a folder's path" },
  { file: "shared/box-mode-commands.ts", code: "`${dropIns(unit)}/${BOX_MODE_DROP_IN}`", why: "a file's path" },
  { file: "client/box-mode-view.ts", code: `path.lastIndexOf("/")`, why: "the folder that holds a project" },
];

/**
 * Whether `node` is a slash alone: a string or a template without substitutions that is just "/", or a regular
 * expression that matches just one (`/\//`), maybe with a group after it that captures the rest (`/\/(.*)/s`). A
 * longer text with a slash (`"http://"`, `"~/"`) cuts at no slash.
 */
function isSlash(node: ts.Node): boolean {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text === "/";
  if (ts.isRegularExpressionLiteral(node)) return /^\/(\\\/|\[\/\])(\(.*\))?\/[a-z]*$/.test(node.text);
  return false;
}

/** Whether `node` is the `a + "/"` of an `a + "/" + b`: a slash added between two values. */
function joinsWithPlus(node: ts.Node): boolean {
  const plus = (n: ts.Node): n is ts.BinaryExpression =>
    ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
  return plus(node) && isSlash(node.right) && plus(node.parent) && node.parent.left === node;
}

/**
 * Every place in `files` (path to code) outside `MODULE` that splits, searches or cuts a text at a slash (a method of
 * `AT_A_CHARACTER` given a slash) or joins two values with one (`${a}/${b}`, `a + "/" + b`), as `file: code`.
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
      const joined =
        ts.isTemplateExpression(n) && n.templateSpans.slice(0, -1).some((span) => span.literal.text === "/");
      if (atSlash || joined) found.push(`${file}: ${n.getText()}`);
      else if (joinsWithPlus(n)) found.push(`${file}: ${n.parent.getText()}`);
    }
  }
  return found;
}

const allowed = (hit: string) => NOT_A_MODEL_REF.some((a) => hit === `${a.file}: ${a.code}`);

test("N16: no file but shared/paseo-values.ts splits or joins a model reference: no split, search or cut at a slash and no `${a}/${b}` in the app, the shared code and the Switchboard part, but the listed slashes that are no model reference", () => {
  const hits = slashHandling(sourcesIn(CHECKED));
  assert.deepEqual(
    hits.filter((hit) => !allowed(hit)),
    [],
  );
  // Each listed exception is still there, so the list says what the code does.
  assert.deepEqual(
    NOT_A_MODEL_REF.filter((a) => !hits.includes(`${a.file}: ${a.code}`)),
    [],
  );
});

test("N16: the model reference check finds a split, a search and a cut at a slash and a join, in every form, and none in the module", () => {
  const planted: Array<[string, string]> = [
    ["client/a.ts", `const [p, m] = ref.split("/", 2);`],
    ["client/b.ts", `const at = ref.indexOf("/");`],
    ["client/c.ts", "const p = ref.slice(0, ref.indexOf(`/`));"],
    ["client/d.ts", `const parts = ref.split(/\\//);`],
    ["client/e.ts", "const ref = `${rule.provider}/${rule.model}`;"],
    ["client/f.ts", `const bad = provider.includes("/");`],
    ["client/h.ts", `const parts = ref.split(/[/]/g);`],
    ["client/i.ts", `const ref = [rule.provider, rule.model].join("/");`],
    ["client/j.ts", `const ref = rule.provider + "/" + rule.model;`],
    ["client/k.ts", `const [p, m] = ref.split(/\\/(.*)/s);`],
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
    `client/i.ts: [rule.provider, rule.model].join("/")`,
    `client/j.ts: rule.provider + "/" + rule.model`,
    `client/k.ts: ref.split(/\\/(.*)/s)`,
  ]);
  // A URL's path, a text that only ends in a slash, or a longer text with a slash in it cuts or joins at no slash.
  assert.deepEqual(
    slashHandling([
      [
        "client/g.ts",
        'const u = `${base}/v1/messages`; const v = `${a}/`; url.startsWith("http://"); t.replace(/https?:\\/\\//, "");',
      ],
    ]),
    [],
  );
});

/**
 * The names under which a point in time Paseo gives reaches the plugin: a schedule's next and last run, an agent's
 * creation and archive, the newest silent run (an agent's creation) and the runs the owner confirmed as silent (a last
 * run's time, kept as Paseo wrote it).
 */
const PASEO_TIMES = new Set([
  "nextRunAt",
  "lastRunAt",
  "createdAt",
  "updatedAt",
  "archivedAt",
  "lastSilentAt",
  "silentConfirmed",
]);

/** `node` without the parentheses, `!` and `as` around it. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    ? bare(node.expression)
    : node;
}

/** Whether `node` names a point in time Paseo gives: one of `PASEO_TIMES`, an entry of one, or a last run's `at`. */
function isPaseoTime(node: ts.Expression): boolean {
  const n = bare(node);
  if (ts.isIdentifier(n)) return PASEO_TIMES.has(n.text);
  if (ts.isElementAccessExpression(n)) return isPaseoTime(n.expression);
  if (!ts.isPropertyAccessExpression(n)) return false;
  if (PASEO_TIMES.has(n.name.text)) return true;
  const holder = bare(n.expression);
  return (
    n.name.text === "at" &&
    (ts.isIdentifier(holder) ? holder.text : ts.isPropertyAccessExpression(holder) ? holder.name.text : "") ===
      "lastRun"
  );
}

/** The text a call `Date.parse(x)` or `new Date(x)` reads as a time, else undefined. */
function parsedText(node: ts.Node): ts.Expression | undefined {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.getText() === "Date.parse"
  )
    return node.arguments[0];
  if (ts.isNewExpression(node) && node.expression.getText() === "Date") return node.arguments?.[0];
  return undefined;
}

/**
 * Every place in `files` outside `MODULE` that reads a point in time Paseo gives by itself (`Date.parse` or
 * `new Date` of a name of `PASEO_TIMES`), as `file: code`. A function that parses a parameter counts too where a call
 * in its file hands it such a time (`agoText(lastRun.at, now)`).
 */
function paseoTimeParsing(files: ReadonlyArray<readonly [string, string]>): string[] {
  const found: string[] = [];
  for (const [file, code] of files) {
    if (file === MODULE) continue;
    const nodes = nodesIn(parseSource(file, code));
    for (const n of nodes) {
      const text = parsedText(n);
      if (text === undefined) continue;
      if (isPaseoTime(text)) {
        found.push(`${file}: ${n.getText()}`);
        continue;
      }
      const parsed = bare(text);
      const fn = ts.findAncestor(n, ts.isFunctionDeclaration);
      const at =
        fn && ts.isIdentifier(parsed)
          ? fn.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === parsed.text)
          : -1;
      if (fn?.name === undefined || at === -1) continue;
      for (const call of nodes) {
        const arg =
          ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === fn.name.text
            ? call.arguments[at]
            : undefined;
        if (arg !== undefined && isPaseoTime(arg)) found.push(`${file}: ${call.getText()}`);
      }
    }
  }
  return found;
}

test("N16: no file but shared/paseo-values.ts reads a point in time Paseo gives: no Date.parse or new Date of a schedule's or an agent's time in the app, the shared code and the Switchboard part", () => {
  assert.deepEqual(paseoTimeParsing(sourcesIn(CHECKED)), []);
});

test("N16: the time check finds a Paseo time read by Date.parse or new Date, directly or through a function's parameter, and leaves the plugin's own times and the module", () => {
  const planted: Array<[string, string]> = [
    ["client/a.ts", `const at = Date.parse(row.nextRunAt);`],
    ["client/b.ts", `const at = new Date(schedule.lastRunAt!);`],
    ["client/c.ts", `const after = (e) => Date.parse(e.agent.createdAt) >= since;`],
    ["client/d.ts", `const c = Date.parse(values.silentConfirmed[row.id]!);`],
    [
      "client/e.ts",
      `function ago(at: string) { return Date.parse(at); }\nconst a = ago(lastRun.at); const b = ago(row.lastRun.at); const c = ago(record.at);`,
    ],
    [
      "client/f.ts",
      `const a = Date.parse(record.at); const b = new Date(job.endedAt); const c = Date.parse(row.created); const d = new Date();`,
    ],
    [MODULE, `const at = Date.parse(text); const n = Date.parse(row.nextRunAt);`],
  ];
  assert.deepEqual(paseoTimeParsing(planted), [
    "client/a.ts: Date.parse(row.nextRunAt)",
    "client/b.ts: new Date(schedule.lastRunAt!)",
    "client/c.ts: Date.parse(e.agent.createdAt)",
    "client/d.ts: Date.parse(values.silentConfirmed[row.id]!)",
    "client/e.ts: ago(lastRun.at)",
    "client/e.ts: ago(row.lastRun.at)",
  ]);
});
