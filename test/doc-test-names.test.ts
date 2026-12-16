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
// A sentence that names an area's file (`docs/invariants/<area>.md`) has every invariant ID it holds as a `###`
// heading of a file it names, and one that names the index (docs/invariants.md) holds none, so a reference cannot go
// stale when an invariant moves.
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
const ID = /(?<![A-Za-z0-9_])[A-Z]{1,3}\d+(?:-[a-z]+|[a-z]+)?(?![A-Za-z0-9_])/g;
/** An area's file, as a page outside docs/ names it or as one in docs/ links it. */
const AREA_FILE = /(?<![\w-])invariants\/([a-z0-9-]+)\.md/g;
/** The index, docs/invariants.md, named or linked. */
const INDEX_FILE = /(?<![\w-])invariants\.md/g;

/** A paragraph of a page, its lines joined by spaces, with where in its text each line begins. */
type Paragraph = { text: string; lines: Array<{ at: number; line: number }> };

/**
 * The paragraphs of `text` (a page called `page`): in code, each run of comment lines without their markers (`//`,
 * `/*`, `*`, `#` in scripts and CI files) and each other line alone; in markdown, each run of lines up to a blank
 * line, a heading, a list item or a table row. A past release's section of CHANGELOG.md is left out, as written then.
 */
function paragraphs(text: string, page: string): Paragraph[] {
  const code = /\.[cm]?[jt]sx?$/.test(page);
  const hashed = /\.(?:sh|ya?ml)$/.test(page);
  const markdown = page.endsWith(".md");
  const out: Paragraph[] = [];
  let current: Paragraph | undefined;
  const end = () => {
    if (current !== undefined) out.push(current);
    current = undefined;
  };
  const lines = text.split("\n");
  const past = page === "CHANGELOG.md" ? lines.findIndex((l) => /^## /.test(l) && l !== "## Unreleased") : -1;
  (past < 0 ? lines : lines.slice(0, past)).forEach((raw, i) => {
    let line = raw.trim();
    let joins = markdown;
    if (code || hashed) {
      const marker = (code ? /^(?:\/\/+|\/\*+|\*\/|\*(?!\/))/ : /^#+/).exec(line);
      joins = marker !== null;
      if (marker) line = line.slice(marker[0].length).replace(/\*\/$/, "").trim();
    }
    if (line === "") return end();
    if (!joins || (markdown && /^(?:#|[-*+] |\d+\. |\|)/.test(line))) end();
    current ??= { text: "", lines: [] };
    if (current.text !== "") current.text += " ";
    current.lines.push({ at: current.text.length, line: i + 1 });
    current.text += line;
    if (!joins) end();
  });
  end();
  return out;
}

/**
 * What is wrong with the references to an invariant in `text` (a page called `page`; `held`: each area file's IDs).
 * A sentence that names an area's file has each invariant ID it holds (both ends of a range, each item of a list) as a
 * `###` heading in one of the area files it names; a sentence that names one and holds no ID, the ones of the
 * sentence before it (`(C4, C5). See <file>.`). A sentence that names the index with an ID is wrong: an ID's home is
 * its area's file.
 */
export function referenceProblems(text: string, page: string, held: Map<string, Set<string>>): string[] {
  const out: string[] = [];
  for (const { text: paragraph, lines } of paragraphs(text, page)) {
    const lineAt = (at: number) => lines.findLast((l) => l.at <= at)!.line;
    let previous: string[] = [];
    let at = 0;
    for (const sentence of paragraph.split(/(?<=[.!?])\s+(?=[A-Z[(`"*_])/)) {
      const start = paragraph.indexOf(sentence, at);
      at = start + sentence.length;
      const ids = [...new Set([...sentence.matchAll(ID)].map((m) => m[0]))];
      const areas = [...sentence.matchAll(AREA_FILE)];
      const index = INDEX_FILE.exec(sentence);
      INDEX_FILE.lastIndex = 0;
      if (index !== null && ids.length > 0) {
        out.push(`${page}:${lineAt(start + index.index)}: names docs/invariants.md with ${ids.join(", ")}, not the area's file`);
      }
      if (areas.length > 0) {
        const where = `${page}:${lineAt(start + areas[0]!.index)}`;
        const files = [...new Set(areas.map((m) => `${AREAS}/${m[1]}.md`))];
        const unknown = files.filter((f) => !held.has(f));
        out.push(...unknown.map((f) => `${where}: ${f} is no file in ${AREAS}/`));
        const named = files.filter((f) => held.has(f));
        if (unknown.length === 0) {
          for (const id of ids.length > 0 ? ids : previous) {
            if (!named.some((f) => held.get(f)!.has(id))) out.push(`${where}: ${id} is in none of ${named.join(", ")}`);
          }
        }
      }
      previous = ids;
    }
  }
  return out;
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
  const files = referringFiles();
  const referring = files.filter(([, text]) => AREA_FILE.test(text));
  AREA_FILE.lastIndex = 0;
  assert.ok(referring.length > 30, `reads the files that name an area's file (${referring.length})`);
  assert.deepEqual(files.flatMap(([file, text]) => referenceProblems(text, file, held)), []);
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

test("the check of invariant references takes every ID in the sentence that names an area's file, and refuses one beside the index", () => {
  // Written with stand-ins and filled in here, so the check of the real references does not read these cases.
  const filled = (text: string) =>
    text.replaceAll("AREA/", "docs/invariants/").replaceAll("LINK/", "invariants/").replaceAll("INDEX", "docs/invariants.md");
  const held = new Map([
    ["docs/invariants/stop.md", new Set(["P1", "P2", "P3"])],
    ["docs/invariants/look.md", new Set(["L9"])],
    ["docs/invariants/claude-accounts.md", new Set(["C1", "C4"])],
  ]);
  const cases: Array<[string, string, string[]]> = [
    ["F.ts", "// P9 and P1 in AREA/stop.md.", ["F.ts:1: P9 is in none of AREA/stop.md"]],
    ["F.ts", "// AREA/stop.md P1, P8.", ["F.ts:1: P8 is in none of AREA/stop.md"]],
    ["F.ts", "// P1 to P7 in AREA/stop.md.", ["F.ts:1: P7 is in none of AREA/stop.md"]],
    ["F.ts", "// P1 to P6 of the stop (AREA/stop.md).", ["F.ts:1: P6 is in none of AREA/stop.md"]],
    ["F.ts", "// P1 in INDEX.", ["F.ts:1: names INDEX with P1, not the area's file"]],
    ["F.ts", "// INDEX P2.", ["F.ts:1: names INDEX with P2, not the area's file"]],
    ["F.md", "- [Stop](LINK/stop.md): P1 to P5", ["F.md:1: P5 is in none of AREA/stop.md"]],
    ["F.ts", "const a = 1;\n// The rule, see AREA/stop.md\n// and P4.\nconst b = 2;", ["F.ts:2: P4 is in none of AREA/stop.md"]],
    ["F.ts", "// AREA/stop.md, invariant ZZ9.", ["F.ts:1: ZZ9 is in none of AREA/stop.md"]],
    ["F.ts", "// ZZ9 of AREA/stop.md.", ["F.ts:1: ZZ9 is in none of AREA/stop.md"]],
    ["F.md", "The rule [ZZ9](LINK/stop.md#zz9) says so.", ["F.md:1: ZZ9 is in none of AREA/stop.md"]],
    ["F.ts", "/*\n * The choice of an account (C4, C5). See AREA/claude-accounts.md.\n */", ["F.ts:2: C5 is in none of AREA/claude-accounts.md"]],
    ["F.ts", "// P1 in AREA/stop.md and L9 in AREA/look.md; C1 (AREA/look.md).", ["F.ts:1: C1 is in none of AREA/stop.md, AREA/look.md"]],
    ["F.ts", "// P1 in AREA/gone.md.", ["F.ts:1: AREA/gone.md is no file in AREA/"]],
    ["F.ts", "// P1, P2 and P3 in AREA/stop.md; the area alone: AREA/look.md.", []],
    ["F.md", '(AREA/stop.md, "Stop", P3) and [AREA/stop.md](AREA/stop.md), P2, and P1 in [invariants](LINK/stop.md).', []],
    ["F.md", "The stop (SR1 in\nAREA/stop.md).", ["F.md:2: SR1 is in none of AREA/stop.md"]],
    ["CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n- P1 in INDEX.\n\n## 1.0.0\n\n- P2 in INDEX.", ["CHANGELOG.md:5: names INDEX with P1, not the area's file"]],
  ];
  const wrong = cases.flatMap(([page, text, expected]) => {
    const found = referenceProblems(filled(text), page, held);
    return JSON.stringify(found) === JSON.stringify(expected.map(filled)) ? [] : [`${text} -> ${JSON.stringify(found)}`];
  });
  assert.deepEqual(wrong, []);
});
