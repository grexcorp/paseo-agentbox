// The pages that name tests quote them exactly (docs/invariants.md, its intro line), so a renamed test leaves no
// stale name behind. A quoted test name is every double-quoted text in the last column of a table of
// docs/invariants.md ("Test") or of CONTRIBUTING.md's "Known classes" ("Covered by"), and every one in the prose of
// docs/invariants.md but a section's name (a heading of that page, or a quote right after a link). Each must be the
// name of a test in test/: the first argument of a call to `test`, `it` or `describe` (also `t.test`) whose last
// argument is a function, read as the compiler parses the code; a name a template literal builds counts when the
// template can produce it and the template's own text holds at least 20 letters, so a template mostly of
// placeholders fits no name. An ellipsis (… or ...) in a quote stands for any text, so the quote names every test it
// fits, and needs 20 letters of its own the same way. Where a table cell names a file right after a quote (`"…" (\`test/f.test.ts\`)` or
// `"…" in \`test/f.test.ts\``), that quote's test is in that file; where it names one before a colon
// (`in \`test/f.test.ts\`: "…"`), also before its first quote, the tests of the quotes after it up to the next
// file named are.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { nodesIn, parseSource } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

/** A test's name as its file gives it: exact, or the parts of a template literal around its placeholders. */
type Named = { file: string; exact: string } | { file: string; parts: string[]; fits: RegExp };

const TEST_CALLS = new Set(["test", "it", "describe"]);
const TEMPLATE_LETTERS = 20;
const ELLIPSIS = /…|\.\.\./;
const letters = (text: string) => text.replace(/[^A-Za-z]/g, "").length;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The names that `parts` with any text between them make. */
const pattern = (parts: string[]) => new RegExp(`^${parts.map(escaped).join("[\\s\\S]+?")}$`);
const shortened = new Map<string, RegExp>();

/** The names `source` (the file `file`) gives its tests. */
export function testNames(file: string, source: string): Named[] {
  const out: Named[] = [];
  for (const node of nodesIn(parseSource(file, source))) {
    if (!ts.isCallExpression(node) || node.arguments.length < 2) continue;
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    const last = node.arguments[node.arguments.length - 1]!;
    if (name === null || !TEST_CALLS.has(name) || !(ts.isArrowFunction(last) || ts.isFunctionExpression(last))) continue;
    const first = node.arguments[0]!;
    if (ts.isStringLiteralLike(first)) out.push({ file, exact: first.text });
    else if (ts.isTemplateExpression(first)) {
      const parts = [first.head.text, ...first.templateSpans.map((s) => s.literal.text)];
      if (letters(parts.join("")) >= TEMPLATE_LETTERS) out.push({ file, parts, fits: pattern(parts) });
    }
  }
  return out;
}

/**
 * Whether `named` is the name `name`, or one of the names `name` stands for when its ellipses (… or ...) stand for
 * any text; a name with ellipses whose own text holds fewer than 20 letters stands for none.
 */
export function names(named: Named, name: string): boolean {
  if ("exact" in named ? named.exact === name : named.fits.test(name)) return true;
  const gaps = name.split(ELLIPSIS);
  if (gaps.length < 2 || letters(gaps.join("")) < TEMPLATE_LETTERS) return false;
  let fits = shortened.get(name);
  if (fits === undefined) shortened.set(name, (fits = pattern(gaps)));
  return fits.test("exact" in named ? named.exact : named.parts.join("…"));
}

/** A quoted name in a page, with where it stands and the test files the page names for it. */
type Quote = { where: string; name: string; files: string[] };

const FILE = /`(test\/[^`\s]+\.test\.ts)`/g;

/**
 * The quoted names in `text`. A quote opens after a start, space or bracket and closes before an end, space or
 * punctuation; a name may hold quotes itself, so a quote closes at the first closing quote that makes it a test's
 * name, or else at the first one. `fileChecks` reads the file a cell names for its quotes.
 */
export function quotesIn(text: string, where: string, isName: (name: string) => boolean, fileChecks: boolean): Quote[] {
  const out: Array<Quote & { open: number; end: number }> = [];
  let at = 0;
  for (;;) {
    const open = text.slice(at).search(/(?<=^|[\s([{,;:])"/);
    if (open < 0) break;
    const start = at + open + 1;
    const closes = [...text.slice(start).matchAll(/(?<=\S)"(?=$|[\s)\]},;:.!?"])/g)].map((m) => start + m.index);
    if (closes.length === 0) {
      out.push({ where, name: text.slice(start), files: [], open: start - 1, end: text.length });
      break;
    }
    const close = closes.find((c) => isName(text.slice(start, c))) ?? closes[0]!;
    out.push({ where, name: text.slice(start, close), files: [], open: start - 1, end: close + 1 });
    at = close + 1;
  }
  if (!fileChecks) return out;
  // A file named right after a quote holds that quote's test; one before a colon, those of the quotes after it.
  const before = (between: string) => [...between.matchAll(/\bin `(test\/[^`\s]+\.test\.ts)`:/g)].at(-1)?.[1];
  const lead = before(text.slice(0, out[0]?.open ?? 0));
  let ahead: string[] = lead === undefined ? [] : [lead];
  out.forEach((quote, i) => {
    quote.files = ahead;
    const between = text.slice(quote.end, out[i + 1]?.open ?? text.length);
    const after = /^ (?:\(((?:`test\/[^`\s]+\.test\.ts`(?:, | and )?)+)\)|in (`test\/[^`\s]+\.test\.ts`)(?!:))/.exec(between);
    if (after) {
      quote.files = [...(after[1] ?? after[2]!).matchAll(FILE)].map((m) => m[1]!);
    }
    const named = before(between);
    if (named !== undefined) ahead = [named];
    else if (after || between.includes("`test/")) ahead = [];
  });
  return out;
}

/** The rows of the tables in `page`'s lines, as cells, each with its line number; the header first. */
function tables(lines: string[]): Array<Array<{ line: number; cells: string[] }>> {
  const out: Array<Array<{ line: number; cells: string[] }>> = [];
  let table: Array<{ line: number; cells: string[] }> | null = null;
  lines.forEach((line, i) => {
    if (!line.startsWith("|")) {
      table = null;
      return;
    }
    if (/^\|[-| :]+\|$/.test(line)) return;
    if (table === null) out.push((table = []));
    table.push({ line: i + 1, cells: line.replace(/^\| ?/, "").replace(/ ?\|$/, "").split(" | ") });
  });
  return out;
}

/** The quoted test names in the last column of `page`'s tables (from `firstLine` on), and in its prose if asked. */
function quotedNames(page: string, isName: (name: string) => boolean, { prose = false, firstLine = 1, lastLine = Infinity } = {}): Quote[] {
  const lines = readFileSync(join(ROOT, page), "utf8").split("\n");
  const out: Quote[] = [];
  for (const [header, ...rows] of tables(lines)) {
    if (header!.line < firstLine || header!.line > lastLine) continue;
    assert.match(header!.cells.at(-1)!, /^(Tests?|Covered by)$/, `${page}:${header!.line}: a table whose last column names no tests`);
    for (const row of rows) {
      assert.equal(row.cells.length, header!.cells.length, `${page}:${row.line}: a row with another number of cells than its header`);
      out.push(...quotesIn(row.cells.at(-1)!, `${page}:${row.line}`, isName, true));
    }
  }
  if (!prose) return out;
  const headings = lines.filter((l) => l.startsWith("#")).map((l) => l.replace(/^#+ /, ""));
  let fenced = false;
  let paragraph: Array<{ line: number; text: string }> = [];
  const flush = () => {
    const text = paragraph.map((p) => p.text).join(" ");
    for (const quote of quotesIn(text, `${page}:${paragraph[0]?.line}`, isName, false)) {
      const before = text.slice(0, text.indexOf(`"${quote.name}"`));
      if (/\]\([^)]*\),? $/.test(before) || headings.some((h) => h.startsWith(quote.name))) continue;
      out.push(quote);
    }
    paragraph = [];
  };
  lines.forEach((line, i) => {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced || line.startsWith("```") || line.startsWith("|") || line.startsWith("#") || line.trim() === "") flush();
    else paragraph.push({ line: i + 1, text: line });
  });
  flush();
  return out;
}

const NAMED = sourcesIn(["test"])
  .filter(([file]) => /\.tsx?$/.test(file))
  .flatMap(([file, source]) => testNames(file, source));
const isTestName = (name: string) => NAMED.some((n) => names(n, name));

/** What is wrong with each quote: no test has its name, or none in the file the page names. */
function problems(quotes: Quote[]): string[] {
  return quotes.flatMap((q) => {
    const tests = NAMED.filter((n) => names(n, q.name));
    if (tests.length === 0) return [`${q.where}: no test is named "${q.name}"`];
    if (q.files.length > 0 && !tests.some((t) => q.files.includes(t.file))) {
      return [`${q.where}: "${q.name}" is in ${tests.map((t) => t.file).join(", ")}, not in ${q.files.join(", ")}`];
    }
    return [];
  });
}

/** The lines of CONTRIBUTING.md's "Known classes" section. */
function knownClasses(): { firstLine: number; lastLine: number } {
  const lines = readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8").split("\n");
  const first = lines.indexOf("## Known classes");
  assert.ok(first >= 0, 'CONTRIBUTING.md has a section "Known classes"');
  const next = lines.findIndex((l, i) => i > first && /^##? /.test(l));
  return { firstLine: first + 1, lastLine: next < 0 ? lines.length : next };
}

test("every test name docs/invariants.md quotes is a test's name in test/, in the file a table cell names for it", () => {
  const quotes = quotedNames("docs/invariants.md", isTestName, { prose: true });
  assert.ok(quotes.length > 500, `reads the quoted names (${quotes.length})`);
  assert.deepEqual(problems(quotes), []);
});

test("every test name the Covered by column of CONTRIBUTING.md's Known classes quotes is a test's name in test/", () => {
  const quotes = quotedNames("CONTRIBUTING.md", isTestName, knownClasses());
  assert.ok(quotes.length > 0, "reads the quoted names");
  assert.deepEqual(problems(quotes), []);
});

test("the check of quoted test names reads test calls, templates, quotes within names and the file a cell names", () => {
  const source = [
    'test("plain name", () => {});',
    "test(`P1: a hook under way when the stop begins does nothing (${hook})`, async () => {});",
    "test(`${a}: ${b} (${c})`, () => {});",
    'await t.test("a subtest", async () => {});',
    'assert.ok(/x/.test("not a test"));',
    'const label = "not a test either";',
    'test(`the Switchboard part says "${say}", not "${avoid}"`, () => {});',
  ].join("\n");
  const found = testNames("test/x.test.ts", source);
  const is = (name: string) => found.some((n) => names(n, name));
  assert.ok(is("plain name") && is("a subtest") && is("P1: a hook under way when the stop begins does nothing (agent.open.before)"));
  assert.ok(!is("not a test") && !is("not a test either") && !is("P1: a hook under way when the stop begins does nothing"));
  assert.ok(!is("x: y (z)"), "a template mostly of placeholders fits no name");
  assert.ok(is("P1: a hook under way when the stop begins … (…)") && is("P1: a hook under way when the stop begins does nothing (...)"), "an ellipsis stands for any text");
  assert.ok(!is("plain …") && !is("P1: a hook under way when the stop begins … (x) more"), "a name with an ellipsis has text of its own and fits a test");
  const cell = '"plain name", "the Switchboard part says "mark, framing", not "marker"" (`test/x.test.ts`), "a subtest" in `test/y.test.ts`; in `test/z.test.ts`: "gone"';
  assert.deepEqual(
    quotesIn(cell, "cell", is, true).map((q) => [q.name, q.files.join()]),
    [
      ["plain name", ""],
      ['the Switchboard part says "mark, framing", not "marker"', "test/x.test.ts"],
      ["a subtest", "test/y.test.ts"],
      ["gone", "test/z.test.ts"],
    ],
  );
  assert.deepEqual(
    quotesIn('N1 in `test/z.test.ts`: "plain name" and "a subtest"', "cell", is, true).map((q) => q.files.join()),
    ["test/z.test.ts", "test/z.test.ts"],
    "a file named before the first quote",
  );
  const own = "the check of quoted test names reads test calls, templates, quotes within names and the file a cell names";
  assert.deepEqual(problems([{ where: "here", name: own, files: ["test/doc-test-names.test.ts"] }]), []);
  assert.equal(problems([{ where: "here", name: own, files: ["test/sources.test.ts"] }]).length, 1, "a test in another file than the one named");
  assert.equal(problems([{ where: "here", name: `${own}.`, files: [] }]).length, 1, "a name no test has");
});
