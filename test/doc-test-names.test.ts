// The pages that name tests quote them exactly (docs/invariants.md, its intro), so a renamed test leaves no stale name
// behind. A quoted test name is every double-quoted text in an invariant's test list ("**Test:**" or "**Tests:**") of
// docs/invariants/ or in a "Covered by" list of CONTRIBUTING.md's "Known classes", and every one in the prose of
// docs/invariants.md and docs/invariants/ but a section's name (a heading of those pages, or a quote right after a
// link) and an invariant's own text. Each must be the name of a test in test/: the first argument of a call to `test`, `it` or `describe` (also
// `t.test`) whose last argument is a function, read as the compiler parses the code; a name a template literal builds
// counts when the template can produce it and the template's own text holds at least 20 letters, so a template mostly
// of placeholders fits no name. An ellipsis (… or ...) in a quote stands for any text, so the quote names every test
// it fits, and needs 20 letters of its own the same way. Where a list item names a file right after a quote (`"…"
// (\`test/f.test.ts\`)` or `"…" in \`test/f.test.ts\``), that quote's test is in that file; where it names one before
// a colon (`in \`test/f.test.ts\`: "…"`), also before its first quote, the tests of the quotes after it up to the next
// file named are.
// A reference to an invariant that names its area's file (`docs/invariants/<area>.md`) and its ID, before or after
// the file, names a file there that holds that ID as a `###` heading, so a reference cannot go stale when an
// invariant moves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
 * name, or else at the first one. `fileChecks` reads the file a list item names for its quotes.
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

/** The headings of `lines`, without their `#` marks. */
const headingsOf = (lines: string[]) => lines.filter((l) => l.startsWith("#")).map((l) => l.replace(/^#+ /, ""));

/**
 * The quoted test names of an invariants' page (`lines`, a page called `page`): those of each invariant's test list,
 * and those of its prose, every line but a heading, an invariant's text and its list. A quote that starts a heading
 * of `headings` (the page's own, or those of all the invariants' pages) is a section's name.
 */
function quotedNames(lines: string[], page: string, isName: (name: string) => boolean, headings = headingsOf(lines)): Quote[] {
  const listed = headedLists(lines, page, TESTS);
  const out = listed.flatMap((s) => s.items).flatMap((i) => quotesIn(i.text, i.where, isName, true));
  const inSection = (i: number) => listed.some((s) => i >= s.first && i < s.end);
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
    if (fenced || line.startsWith("```") || line.startsWith("#") || line.trim() === "" || inSection(i)) flush();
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

/** Where the section `heading` (a `##` heading) of `lines` begins and ends: its heading's index and the next `#` or `##` heading's. */
function section(lines: string[], heading: string): { first: number; last: number } {
  const first = lines.indexOf(`## ${heading}`);
  assert.ok(first >= 0, `a section "${heading}"`);
  const next = lines.findIndex((l, i) => i > first && /^##? /.test(l));
  return { first, last: next < 0 ? lines.length : next };
}

/** A list item's text: its first line after the dash and its continued lines, joined with a space, and where it begins. */
type Item = { where: string; text: string };

/** The label line of an invariant's test list in docs/invariants/, and of a known class's in CONTRIBUTING.md. */
const TESTS = /^\*\*Tests?:\*\*$/;
const COVERED_BY = /^\*\*Covered by:\*\*$/;

/**
 * The `###` sections of `lines` (a page called `page`) from index `from` up to `to`, each with its heading, the items of
 * the list under the line `label` matches (an item's continued, indented lines joined to it), and the indices it spans
 * from its heading up to the end of that list (`first`, `end`; without a list, the heading alone).
 */
function headedLists(lines: string[], page: string, label: RegExp, from = 0, to = lines.length): Listed[] {
  const out: Listed[] = [];
  let current: Listed | undefined;
  let list: "none" | "before" | "in" | "done" = "none";
  for (let i = from; i < to; i++) {
    const line = lines[i]!;
    const where = `${page}:${i + 1}`;
    if (line.startsWith("### ")) {
      out.push((current = { where, heading: line.slice(4), items: [], first: i, end: i + 1 }));
      list = "none";
    } else if (/^##? /.test(line)) current = undefined;
    else if (current === undefined || line.trim() === "") continue;
    else if (label.test(line)) {
      // A second list, or an item after the list ended, would be read as prose, its file unchecked.
      assert.equal(list, "none", `${where}: a second list in one section`);
      list = "before";
    } else if (line.startsWith("- ") && list !== "none") {
      assert.notEqual(list, "done", `${where}: a list item after the section's list ended`);
      current.items.push({ where, text: line.slice(2).trim() });
      current.end = i + 1;
      list = "in";
    } else if (list === "in" && /^\s+\S/.test(line)) {
      current.items.at(-1)!.text += ` ${line.trim()}`;
      current.end = i + 1;
    } else if (list === "in") list = "done";
  }
  return out;
}

type Listed = { where: string; heading: string; items: Item[]; first: number; end: number };

/** The classes of the "Known classes" section in `lines` (a page called `page`), each with its "**Covered by:**" list. */
export function knownClasses(lines: string[], page: string): Array<{ where: string; items: Item[] }> {
  const { first, last } = section(lines, "Known classes");
  return headedLists(lines, page, COVERED_BY, first + 1, last).map(({ where, items }) => ({ where, items }));
}

/**
 * The invariants of an area's file of docs/invariants/ in `lines` (a page called `page`): each `###` section, its ID the heading's
 * first word, with its test list.
 */
export function invariants(lines: string[], page: string): Array<{ where: string; id: string; items: Item[] }> {
  return headedLists(lines, page, TESTS).map(({ where, heading, items }) => ({ where, id: heading.split(" ")[0]!, items }));
}

/** The invariants' index, and the folder of their areas' files. */
const INDEX = "docs/invariants.md";
const AREAS = "docs/invariants";
/** The invariants' pages, each with its lines: the index, then each area's file. */
const PAGES: Array<[string, string[]]> = [
  INDEX,
  ...readdirSync(join(ROOT, AREAS))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => `${AREAS}/${name}`),
].map((page) => [page, readFileSync(join(ROOT, page), "utf8").split("\n")]);

/** An invariant's ID: capitals and a number, then letters (A5b) or a dash and a word (A4-stale), if any. */
const ID = "[A-Z]{1,3}\\d+(?:-[a-z]+|[a-z]+)?(?![A-Za-z0-9])";
/** An area's file, as a page outside docs/ names it or as one in docs/ links it. */
const AREA_FILE = /(?:docs\/)?invariants\/([a-z0-9-]+)\.md/g;
/** The ID right before an area's file: `ID in <file>`, `ID in [text](<file>`, `ID (<file>`. */
const ID_BEFORE = new RegExp(`(${ID})\\s+(?:in\\s+\\[?|in\\s+\\[[^\\]]*\\]\\(|\\()$`);
/** The ID right after an area's file: `<file> ID`, `<file>, ID`, `[text](<file>), ID`, `<file>, "Area", ID`. */
const ID_AFTER = new RegExp(`^\`?\\)?(?:,?\\s+"[^"]*",)?,?\\s+(${ID})`);

/** A reference to an area's file in a text: where it stands, the file, and the ID next to it, if any. */
type Reference = { where: string; file: string; id: string | null };

/** The references to an area's file in `text` (a page called `page`), each with the ID right before or after it. */
export function invariantReferences(text: string, page: string): Reference[] {
  return [...text.matchAll(AREA_FILE)].map((m) => {
    const where = `${page}:${text.slice(0, m.index).split("\n").length}`;
    const before = ID_BEFORE.exec(text.slice(Math.max(0, m.index - 80), m.index).replace(/(?:docs\/)?$/, ""));
    const after = ID_AFTER.exec(text.slice(m.index + m[0].length, m.index + m[0].length + 80));
    return { where, file: `${AREAS}/${m[1]}.md`, id: (before ?? after)?.[1] ?? null };
  });
}

/** What is wrong with each reference: its file is no area's (`held`: each area file's IDs), or does not hold its ID. */
export function staleReferences(references: Reference[], held: Map<string, Set<string>>): string[] {
  return references.flatMap(({ where, file, id }) => {
    const ids = held.get(file);
    if (ids === undefined) return [`${where}: ${file} is no file in ${AREAS}/`];
    return id === null || ids.has(id) ? [] : [`${where}: ${file} holds no invariant ${id}`];
  });
}

/** The folders a walk for references leaves out: other checkouts, dependencies, scratch files. */
const NOT_READ = new Set(["node_modules", ".git", "tmp", ".scratch", "worktrees"]);
/** The files a reference to an invariant may stand in: docs, code, scripts, CI. */
const READ = /\.(?:md|[cm]?[jt]sx?|sh|ya?ml|json)$/;

/** Every file under the repo's root a reference may stand in (`READ`), but in the folders `NOT_READ` names, with its text. */
function referringFiles(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory() && !NOT_READ.has(entry.name)) walk(path);
      else if (entry.isFile() && READ.test(entry.name)) out.push([path, readFileSync(join(ROOT, path), "utf8")]);
    }
  };
  walk("");
  return out;
}

test("every test name docs/invariants.md and docs/invariants/ quote is a test's name in test/, in the file its test list names for it", () => {
  assert.ok(PAGES.length > 20, `reads the areas' files (${PAGES.length - 1})`);
  const all = PAGES.flatMap(([page, lines]) => invariants(lines, page));
  assert.ok(all.length > 200, `reads the invariants (${all.length})`);
  assert.deepEqual(all.filter((s) => s.items.length === 0).map((s) => s.where), [], "every invariant names its tests");
  const ids = all.map((s) => s.id);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], "each ID heads one invariant");
  const headings = PAGES.flatMap(([, lines]) => headingsOf(lines));
  const quotes = PAGES.flatMap(([page, lines]) => quotedNames(lines, page, isTestName, headings));
  assert.ok(quotes.length > 1000, `reads the quoted names (${quotes.length})`);
  assert.deepEqual(problems(quotes), []);
});

test("docs/invariants.md and docs/invariants/ stand in lines of at most 400 characters, so two changes to one invariant merge line by line", () => {
  const long = PAGES.flatMap(([page, lines]) => lines.flatMap((l, i) => (l.length > 400 ? [`${page}:${i + 1}: ${l.length}`] : [])));
  assert.deepEqual(long, []);
});

test("every reference to an invariant names the file in docs/invariants/ that holds its ID", () => {
  const held = new Map(PAGES.slice(1).map(([page, lines]) => [page, new Set(invariants(lines, page).map((s) => s.id))]));
  const references = referringFiles().flatMap(([file, text]) => invariantReferences(text, file));
  assert.ok(references.filter((r) => r.id !== null).length > 50, `reads the references (${references.length})`);
  assert.deepEqual(staleReferences(references, held), []);
});

test("the reader of test lists refuses a second list in one section and an item after the list ended", () => {
  const head = ["### X1", "", "**Test:**", "", '- "a"', "", 'Prose "wrong".', ""];
  assert.throws(() => invariants([...head, "**Tests:**", "", '- "b"'], "P"), /P:9: a second list in one section/);
  assert.throws(() => invariants([...head, '- "c" (`test/wrong.test.ts`)'], "P"), /P:9: a list item after the section's list ended/);
  assert.deepEqual(invariants([...head, "### X2", "", "**Test:**", "", '- "d"'], "P").map((s) => s.items.length), [1, 1]);
});

test("the check of docs/invariants/ reads each invariant's test list and the prose, not an invariant's own text", () => {
  const own = "the check of quoted test names reads test calls, templates, quotes within names and the file a list item names";
  const page = [
    "## A part",
    "",
    'Prose before the invariants: "a quote in prose".',
    "",
    "### X1",
    "",
    'The invariant\'s text, with a quote that is no test: "never".',
    "",
    "**Test:**",
    "",
    "- model",
    `- "${own}" (\`test/doc-test-names.test.ts\`)`,
    "- in `test/sources.test.ts`: \"the check",
    '  of nothing"',
    "",
    "### X2",
    "",
    "**Tests:**",
    "",
    `- "${own}" in \`test/sources.test.ts\``,
    "",
    'Prose after a list: "another quote".',
  ];
  assert.deepEqual(
    invariants(page, "P").map((s) => [s.where, s.id, s.items.map((i) => i.where)]),
    [
      ["P:5", "X1", ["P:11", "P:12", "P:13"]],
      ["P:16", "X2", ["P:20"]],
    ],
  );
  const quotes = quotedNames(page, "P", isTestName);
  assert.deepEqual(
    quotes.map((q) => [q.where, q.name, q.files.join()]),
    [
      ["P:12", own, "test/doc-test-names.test.ts"],
      ["P:13", "the check of nothing", "test/sources.test.ts"],
      ["P:20", own, "test/sources.test.ts"],
      ["P:3", "a quote in prose", ""],
      ["P:22", "another quote", ""],
    ],
  );
  assert.deepEqual(problems(quotes), [
    'P:13: no test is named "the check of nothing"',
    `P:20: "${own}" is in test/doc-test-names.test.ts, not in test/sources.test.ts`,
    'P:3: no test is named "a quote in prose"',
    'P:22: no test is named "another quote"',
  ]);
});

test("every test name a Covered by list of CONTRIBUTING.md's Known classes quotes is a test's name in test/", () => {
  const classes = knownClasses(readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8").split("\n"), "CONTRIBUTING.md");
  assert.ok(classes.length > 30, `reads the classes (${classes.length})`);
  assert.deepEqual(classes.filter((c) => c.items.length === 0).map((c) => c.where), [], "every class names what covers it");
  const quotes = classes.flatMap((c) => c.items).flatMap((i) => quotesIn(i.text, i.where, isTestName, true));
  assert.ok(quotes.length > 170, `reads the quoted names (${quotes.length})`);
  assert.deepEqual(problems(quotes), []);
});

test("CONTRIBUTING.md's Known classes stand in lines of at most 400 characters, so two changes to one class merge line by line", () => {
  const lines = readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8").split("\n");
  const { first, last } = section(lines, "Known classes");
  const long = lines.slice(first, last).flatMap((l, i) => (l.length > 400 ? [`CONTRIBUTING.md:${first + i + 1}: ${l.length}`] : []));
  assert.deepEqual(long, []);
});

test("the check of Known classes reads each class's Covered by list, an item's continued lines too, and nothing past the section", () => {
  const own = "the check of quoted test names reads test calls, templates, quotes within names and the file a list item names";
  const page = [
    "## Known classes",
    "",
    "### A class",
    "",
    "How it is handled.",
    "",
    "**Covered by:**",
    "",
    `- "${own}" (\`test/doc-test-names.test.ts\`)`,
    '- in `test/sources.test.ts`: "the check',
    '  of nothing"',
    "",
    "### A class without a list",
    "",
    "### Another class",
    "",
    "**Covered by:**",
    "",
    "- B1",
    "",
    "## Next",
    "",
    "**Covered by:**",
    "",
    "- not read",
  ];
  const classes = knownClasses(page, "P");
  assert.deepEqual(
    classes.map((c) => [c.where, c.items.map((i) => [i.where, i.text])]),
    [
      ["P:3", [["P:9", `"${own}" (\`test/doc-test-names.test.ts\`)`], ["P:10", 'in `test/sources.test.ts`: "the check of nothing"']]],
      ["P:13", []],
      ["P:15", [["P:19", "B1"]]],
    ],
  );
  const quotes = classes.flatMap((c) => c.items).flatMap((i) => quotesIn(i.text, i.where, isTestName, true));
  assert.deepEqual(problems(quotes), ['P:10: no test is named "the check of nothing"'], "a name no test has, in a list item");
});

test("the check of quoted test names reads test calls, templates, quotes within names and the file a list item names", () => {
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
  const item = '"plain name", "the Switchboard part says "mark, framing", not "marker"" (`test/x.test.ts`), "a subtest" in `test/y.test.ts`; in `test/z.test.ts`: "gone"';
  assert.deepEqual(
    quotesIn(item, "item", is, true).map((q) => [q.name, q.files.join()]),
    [
      ["plain name", ""],
      ['the Switchboard part says "mark, framing", not "marker"', "test/x.test.ts"],
      ["a subtest", "test/y.test.ts"],
      ["gone", "test/z.test.ts"],
    ],
  );
  assert.deepEqual(
    quotesIn('N1 in `test/z.test.ts`: "plain name" and "a subtest"', "item", is, true).map((q) => q.files.join()),
    ["test/z.test.ts", "test/z.test.ts"],
    "a file named before the first quote",
  );
  const own = "the check of quoted test names reads test calls, templates, quotes within names and the file a list item names";
  assert.deepEqual(problems([{ where: "here", name: own, files: ["test/doc-test-names.test.ts"] }]), []);
  assert.equal(problems([{ where: "here", name: own, files: ["test/sources.test.ts"] }]).length, 1, "a test in another file than the one named");
  assert.equal(problems([{ where: "here", name: `${own}.`, files: [] }]).length, 1, "a name no test has");
});

test("the check of invariant references finds a file that is no area's and an ID its file does not hold, before or after the file", () => {
  const held = new Map([["docs/invariants/stop.md", new Set(["P1", "P2"])]]);
  // Built here, so the check of the real references does not find this file's stand-in for a file that is no area's.
  const gone = ["docs", "invariants", "gone.md"].join("/");
  const text = [
    "// See docs/invariants/stop.md P1, and P2 in docs/invariants/stop.md; the area alone: docs/invariants/stop.md.",
    "(docs/invariants/stop.md, \"Stop\", P3) and P4 in [invariants](invariants/stop.md), (SR1 in",
    `docs/invariants/stop.md) and ${gone}, and [docs/invariants/stop.md](docs/invariants/stop.md), P2`,
  ].join("\n");
  const references = invariantReferences(text, "F");
  assert.deepEqual(
    references.map((r) => [r.where, r.file, r.id]),
    [
      ["F:1", "docs/invariants/stop.md", "P1"],
      ["F:1", "docs/invariants/stop.md", "P2"],
      ["F:1", "docs/invariants/stop.md", null],
      ["F:2", "docs/invariants/stop.md", "P3"],
      ["F:2", "docs/invariants/stop.md", "P4"],
      ["F:3", "docs/invariants/stop.md", "SR1"],
      ["F:3", gone, null],
      ["F:3", "docs/invariants/stop.md", null],
      ["F:3", "docs/invariants/stop.md", "P2"],
    ],
  );
  assert.deepEqual(staleReferences(references, held), [
    "F:2: docs/invariants/stop.md holds no invariant P3",
    "F:2: docs/invariants/stop.md holds no invariant P4",
    "F:3: docs/invariants/stop.md holds no invariant SR1",
    `F:3: ${gone} is no file in docs/invariants/`,
  ]);
});
