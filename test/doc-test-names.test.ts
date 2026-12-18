// The pages that name tests quote them exactly (docs/invariants.md, its intro), so a renamed test leaves no stale name
// behind. A quoted test name is every double-quoted text in an invariant's test list ("**Test:**" or "**Tests:**") of
// docs/invariants/ or in the "Covered by" list of a known class's file in docs/classes/, and every one in the prose of
// docs/invariants.md and docs/invariants/ but a section's name (a heading of those pages, or a quote right after a
// link) and an invariant's own text. Each must be the name of a test in test/: the first argument of a call to `test`, `it` or `describe` (also
// `t.test`) whose last argument is a function, read as the compiler parses the code; a name a template literal builds
// counts when the template can produce it and the template's own text holds at least 20 letters, so a template mostly
// of placeholders fits no name. An ellipsis (… or ...) in a quote stands for any text, so the quote names every test
// it fits, and needs 20 letters of its own the same way. Where a list item names a file right after a quote (`"…"
// (\`test/f.test.ts\`)` or `"…" in \`test/f.test.ts\``), that quote's test is in that file; where it names one before
// a colon (`in \`test/f.test.ts\`: "…"`), also before its first quote, the tests of the quotes after it up to the next
// file named are.
// A reference to an invariant names its ID alone, never an area's file of docs/invariants/ (but the index's list of
// areas), so it cannot point at the wrong file; every ID written after the word "invariant" or "invariants" is a `###`
// heading there.
// A known class has its file in docs/classes/, which the list of known classes in CONTRIBUTING.md links; a reference to
// a class names that file (`docs/classes/<name>.md`, or a relative link to it), which must exist, and never a quote
// next to CONTRIBUTING.md (the list's heading, Known classes, or a class's heading), so the old form cannot come back.
// CHANGELOG.md is history and is not read for class references.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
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
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : null;
    const last = node.arguments[node.arguments.length - 1]!;
    if (name === null || !TEST_CALLS.has(name) || !(ts.isArrowFunction(last) || ts.isFunctionExpression(last)))
      continue;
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
    const after = /^ (?:\(((?:`test\/[^`\s]+\.test\.ts`(?:, | and )?)+)\)|in (`test\/[^`\s]+\.test\.ts`)(?!:))/.exec(
      between,
    );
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
function quotedNames(
  lines: string[],
  page: string,
  isName: (name: string) => boolean,
  headings = headingsOf(lines),
): Quote[] {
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

/** The label line of an invariant's test list in docs/invariants/, and of a known class's in its file in docs/classes/. */
const TESTS = /^\*\*Tests?:\*\*$/;
const COVERED_BY = /^\*\*Covered by:\*\*$/;

/**
 * The sections of `lines` (a page called `page`) from index `from` up to `to` whose heading starts with `mark` (`### `
 * unless given), each with its heading, the items of the list under the line `label` matches (an item's continued,
 * indented lines joined to it), and the indices it spans from its heading up to the end of that list (`first`, `end`;
 * without a list, the heading alone).
 */
function headedLists(
  lines: string[],
  page: string,
  label: RegExp,
  from = 0,
  to = lines.length,
  mark = "### ",
): Listed[] {
  const out: Listed[] = [];
  let current: Listed | undefined;
  let list: "none" | "before" | "in" | "done" = "none";
  for (let i = from; i < to; i++) {
    const line = lines[i]!;
    const where = `${page}:${i + 1}`;
    if (line.startsWith(mark)) {
      out.push((current = { where, heading: line.slice(mark.length), items: [], first: i, end: i + 1 }));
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

/**
 * A known class's file of docs/classes/ in `lines` (a page called `page`): its `#` heading, the first line, and its
 * "**Covered by:**" list.
 */
export function knownClass(lines: string[], page: string): { where: string; heading: string; items: Item[] } {
  assert.match(lines[0] ?? "", /^# \S/, `${page}:1: a class's file starts with its name as a # heading`);
  const [own, ...more] = headedLists(lines, page, COVERED_BY, 0, lines.length, "# ");
  assert.deepEqual(
    more.map((m) => m.where),
    [],
    `${page}: one # heading`,
  );
  return { where: own!.where, heading: own!.heading, items: own!.items };
}

/**
 * The invariants of an area's file of docs/invariants/ in `lines` (a page called `page`): each `###` section, its ID the heading's
 * first word, with its test list.
 */
export function invariants(lines: string[], page: string): Array<{ where: string; id: string; items: Item[] }> {
  return headedLists(lines, page, TESTS).map(({ where, heading, items }) => ({
    where,
    id: heading.split(" ")[0]!,
    items,
  }));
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

/** A path or link to an area's file: `invariants/` and a name ending in `.md`. */
const AREA_FILE = /(?<![\w-])(?:docs\/)?invariants\/[^\s)\]`'"]*\.md/g;
/** A line of the index's list of areas, the one place outside docs/invariants/ that links an area's file. */
const AREA_ITEM = /^- \[[^\]]+\]\(invariants\/[a-z0-9-]+\.md\)$/;
/** An invariant's ID: capitals and a number, then letters (A5b) or a dash and a word (A4-stale), if any. */
const ID = String.raw`[A-Z]{1,3}\d+(?:-[a-z]+|[a-z]+)?(?![A-Za-z0-9_])`;
/** Space within a reference, also across a comment's line break (`//`, `*` or `#` starting the next line). */
const GAP = String.raw`(?:\s+(?:(?:\/\/+|\*|#+)(?=\s))?)+`;
/** The IDs after the word "invariant" or "invariants", joined by `,`, `and`, `or`, `to` or a dash. */
const NAMED_IDS = new RegExp(
  String.raw`(?<![\w-])[Ii]nvariants?${GAP}(${ID}(?:(?:,${GAP}and${GAP}|,${GAP}|${GAP}(?:and|or|to)${GAP}|-)${ID})*)`,
  "g",
);

/** The text of `page` a reference is checked in: all of it, but CHANGELOG.md's past releases, as written then. */
function current(text: string, page: string): string {
  if (page !== "CHANGELOG.md") return text;
  const past = /^## (?!Unreleased$)/m.exec(text);
  return past === null ? text : text.slice(0, past.index);
}

/** The line of `text` at `index`, as `page:line`. */
const lineOf = (text: string, index: number, page: string) => `${page}:${text.slice(0, index).split("\n").length}`;

/**
 * What is wrong in `text` (a page called `page`): each path or link to an area's file outside docs/invariants/ but the
 * index's list of areas, so a reference names an invariant by its ID and cannot point at the wrong file.
 */
export function areaPathProblems(text: string, page: string): string[] {
  if (page.startsWith(`${AREAS}/`)) return [];
  const read = current(text, page);
  const lines = read.split("\n");
  return [...read.matchAll(AREA_FILE)].flatMap((m) => {
    const where = lineOf(read, m.index, page);
    const line = lines[Number(where.slice(page.length + 1)) - 1]!;
    if (page === INDEX && AREA_ITEM.test(line)) return [];
    return [`${where}: names ${m[0]}; name the invariant's ID instead`];
  });
}

/**
 * What is wrong in `text` (a page called `page`): each ID written after the word "invariant" or "invariants" (each of
 * a list, both ends of a range) that is no `###` heading of docs/invariants/ (`held`). It reads the plain form this
 * repository writes its references in: `invariant <ID>`, `invariants <ID>, <ID> and <ID>`, `invariants <ID> to <ID>`.
 * Other shapes (an ID in backticks or brackets, or after a colon) are not read.
 */
export function invariantIdProblems(text: string, page: string, held: Set<string>): string[] {
  const read = current(text, page);
  return [...read.matchAll(NAMED_IDS)].flatMap((m) => {
    const start = m.index + m[0].length - m[1]!.length;
    return [...m[1]!.matchAll(new RegExp(ID, "g"))]
      .filter((id) => !held.has(id[0]))
      .map((id) => `${lineOf(read, start + id.index, page)}: invariant ${id[0]} is no ### heading in ${AREAS}/`);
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
  assert.deepEqual(
    all.filter((s) => s.items.length === 0).map((s) => s.where),
    [],
    "every invariant names its tests",
  );
  const ids = all.map((s) => s.id);
  assert.deepEqual(
    ids.filter((id, i) => ids.indexOf(id) !== i),
    [],
    "each ID heads one invariant",
  );
  const headings = PAGES.flatMap(([, lines]) => headingsOf(lines));
  const quotes = PAGES.flatMap(([page, lines]) => quotedNames(lines, page, isTestName, headings));
  assert.ok(quotes.length > 1000, `reads the quoted names (${quotes.length})`);
  assert.deepEqual(problems(quotes), []);
});

test("docs/invariants.md and docs/invariants/ stand in lines of at most 400 characters, so two changes to one invariant merge line by line", () => {
  const long = PAGES.flatMap(([page, lines]) =>
    lines.flatMap((l, i) => (l.length > 400 ? [`${page}:${i + 1}: ${l.length}`] : [])),
  );
  assert.deepEqual(long, []);
});

test("no page outside docs/invariants/ names an area's file, so a reference names an invariant by its ID alone", () => {
  assert.deepEqual(
    referringFiles().flatMap(([file, text]) => areaPathProblems(text, file)),
    [],
  );
});

test("every ID a page writes after the word invariant or invariants is a ### heading in docs/invariants/", () => {
  const held = new Set(PAGES.slice(1).flatMap(([page, lines]) => invariants(lines, page).map((s) => s.id)));
  const files = referringFiles();
  const named = files.flatMap(([file, text]) => invariantIdProblems(text, file, new Set())).length;
  assert.ok(named > 50, `reads the IDs written after the word (${named})`);
  assert.deepEqual(
    files.flatMap(([file, text]) => invariantIdProblems(text, file, held)),
    [],
  );
});

test("the reader of test lists refuses a second list in one section and an item after the list ended", () => {
  const head = ["### X1", "", "**Test:**", "", '- "a"', "", 'Prose "wrong".', ""];
  assert.throws(() => invariants([...head, "**Tests:**", "", '- "b"'], "P"), /P:9: a second list in one section/);
  assert.throws(
    () => invariants([...head, '- "c" (`test/wrong.test.ts`)'], "P"),
    /P:9: a list item after the section's list ended/,
  );
  assert.deepEqual(
    invariants([...head, "### X2", "", "**Test:**", "", '- "d"'], "P").map((s) => s.items.length),
    [1, 1],
  );
});

test("the check of docs/invariants/ reads each invariant's test list and the prose, not an invariant's own text", () => {
  const own =
    "the check of quoted test names reads test calls, templates, quotes within names and the file a list item names";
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
    '- in `test/sources.test.ts`: "the check',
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

/** The folder of the known classes' files, one per class, and the page whose "Known classes" lists them. */
const CLASSES = "docs/classes";
const CLASS_LIST = "CONTRIBUTING.md";
/** The known classes' files, each with its lines. */
const CLASS_PAGES: Array<[string, string[]]> = readdirSync(join(ROOT, CLASSES))
  .filter((name) => name.endsWith(".md"))
  .sort()
  .map((name) => `${CLASSES}/${name}`)
  .map((page) => [page, readFileSync(join(ROOT, page), "utf8").split("\n")]);

/** A path to a class's file as code and prose write it, from the repo's root. */
const CLASS_PATH = /(?<![\w./-])docs\/classes\/[\w.-]*\.md/g;
/** A markdown link's target, without its anchor. */
const LINK_TARGET = /\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g;
/** A quote right after CONTRIBUTING.md (its link, `'s`, a comma, a parenthesis or `its` between). */
const QUOTE_AFTER = /CONTRIBUTING\.md(?:\]\([^)\n]*\))?(?:'s)?[\s,(/*#]*(?:its\s+)?(?:Known classes,\s*)?"([^"]+)"/g;
/** A quote right before `in CONTRIBUTING.md` or `of CONTRIBUTING.md`. */
const QUOTE_BEFORE = /"([^"]+)"[\s/*#]+(?:in|of)[\s/*#]+(?:the[\s/*#]+)?\[?CONTRIBUTING\.md/g;
/** A quote's text as a reader takes it: one space for a line break with the comment marks after it, no italics. */
const asRead = (quote: string) =>
  quote
    .replace(/\s*\n\s*(?:\/\/+|\*|#+)?\s*/g, " ")
    .replaceAll("*", "")
    .trim()
    .toLowerCase();

/**
 * The classes' files `text` (a page called `page`) names, each with where: a path from the root (`docs/classes/…md`)
 * anywhere, and in a markdown page a link whose target, taken from the page's folder, is in docs/classes/.
 */
export function classFilesNamed(text: string, page: string): Array<{ where: string; file: string }> {
  const named = [...text.matchAll(CLASS_PATH)].map((m) => ({ where: lineOf(text, m.index, page), file: m[0] }));
  const linked = page.endsWith(".md")
    ? [...text.matchAll(LINK_TARGET)].flatMap((m) => {
        const file = posix.normalize(posix.join(posix.dirname(page), m[1]!));
        return file.startsWith(`${CLASSES}/`) && file.endsWith(".md")
          ? [{ where: lineOf(text, m.index, page), file }]
          : [];
      })
    : [];
  // A link that spells the path from the root (as CONTRIBUTING.md's do) is read by both: once is enough.
  const pathsAt = new Set(named.map((n) => `${n.where} ${n.file}`));
  return [...named, ...linked.filter((n) => !pathsAt.has(`${n.where} ${n.file}`))];
}

/**
 * What is wrong in `text` (a page called `page`): each class referred to in CONTRIBUTING.md, a quote after it (or
 * before `in CONTRIBUTING.md`) that is the heading "Known classes" or one of `classes` (a class's heading, also the
 * part before its first parenthesis, without italics), so a reference names the class's file instead.
 */
export function oldClassReferences(text: string, page: string, classes: readonly string[]): string[] {
  const names = new Set(["known classes", ...classes.flatMap((c) => [asRead(c), asRead(c.split(" (")[0]!)])]);
  return [...text.matchAll(QUOTE_AFTER), ...text.matchAll(QUOTE_BEFORE)]
    .filter((m) => names.has(asRead(m[1]!)))
    .sort((a, b) => a.index - b.index)
    .map(
      (m) =>
        `${lineOf(text, m.index, page)}: refers to "${asRead(m[1]!)}" in CONTRIBUTING.md; name its file in ${CLASSES}/`,
    );
}

/** The files the "Known classes" of the page `text` links, from the root. */
function classesListed(text: string): string[] {
  const lines = text.split("\n");
  const { first, last } = section(lines, "Known classes");
  return classFilesNamed(lines.slice(first, last).join("\n"), CLASS_LIST).map((n) => n.file);
}

/** The pages a class reference is checked in: every file `referringFiles` reads but CHANGELOG.md, history. */
const classReferringFiles = () => referringFiles().filter(([file]) => file !== "CHANGELOG.md");

test("every test name the Covered by list of a class's file in docs/classes/ quotes is a test's name in test/", () => {
  const classes = CLASS_PAGES.map(([page, lines]) => knownClass(lines, page));
  assert.ok(classes.length > 30, `reads the classes (${classes.length})`);
  assert.deepEqual(
    classes.filter((c) => c.items.length === 0).map((c) => c.where),
    [],
    "every class names what covers it",
  );
  const quotes = classes.flatMap((c) => c.items).flatMap((i) => quotesIn(i.text, i.where, isTestName, true));
  assert.ok(quotes.length > 170, `reads the quoted names (${quotes.length})`);
  assert.deepEqual(problems(quotes), []);
});

test("the classes' files in docs/classes/ stand in lines of at most 400 characters, so two changes to one class merge line by line", () => {
  const long = CLASS_PAGES.flatMap(([page, lines]) =>
    lines.flatMap((l, i) => (l.length > 400 ? [`${page}:${i + 1}: ${l.length}`] : [])),
  );
  assert.deepEqual(long, []);
});

test("the check of a class's file reads its Covered by list, an item's continued lines too, and nothing past it", () => {
  const own =
    "the check of quoted test names reads test calls, templates, quotes within names and the file a list item names";
  const page = [
    "# A class",
    "",
    "How it is handled.",
    "",
    "**Covered by:**",
    "",
    `- "${own}" (\`test/doc-test-names.test.ts\`)`,
    '- in `test/sources.test.ts`: "the check',
    '  of nothing"',
    "",
    "## Next",
    "",
    "**Covered by:**",
    "",
    "- not read",
  ];
  const found = knownClass(page, "P");
  assert.deepEqual(
    [found.where, found.heading, found.items.map((i) => [i.where, i.text])],
    [
      "P:1",
      "A class",
      [
        ["P:7", `"${own}" (\`test/doc-test-names.test.ts\`)`],
        ["P:8", 'in `test/sources.test.ts`: "the check of nothing"'],
      ],
    ],
  );
  const quotes = found.items.flatMap((i) => quotesIn(i.text, i.where, isTestName, true));
  assert.deepEqual(
    problems(quotes),
    ['P:8: no test is named "the check of nothing"'],
    "a name no test has, in a list item",
  );
  assert.deepEqual(knownClass(["# A class without a list", "", "Text."], "P").items, []);
  assert.throws(() => knownClass(["Text first.", "# A class"], "P"), /a class's file starts with its name/);
  assert.throws(() => knownClass(["# A class", "# Another"], "P"), /one # heading/);
});

test("every docs/classes/ file a page names exists, and the Known classes of CONTRIBUTING.md link every one", () => {
  const files = new Set(CLASS_PAGES.map(([page]) => page));
  const named = classReferringFiles().flatMap(([file, text]) => classFilesNamed(text, file));
  assert.ok(named.length > 60, `reads the names of classes' files (${named.length})`);
  assert.deepEqual(
    named.filter((n) => !files.has(n.file)).map((n) => `${n.where}: names ${n.file}, which is no file`),
    [],
  );
  const listed = new Set(classesListed(readFileSync(join(ROOT, CLASS_LIST), "utf8")));
  assert.deepEqual(
    [...files].filter((f) => !listed.has(f)),
    [],
    `every file of ${CLASSES}/ is linked from ${CLASS_LIST}'s Known classes`,
  );
});

test("no page refers to a class in CONTRIBUTING.md, by Known classes or by a class's heading", () => {
  const classes = CLASS_PAGES.map(([page, lines]) => knownClass(lines, page).heading);
  assert.deepEqual(
    classReferringFiles().flatMap(([file, text]) => oldClassReferences(text, file, classes)),
    [],
  );
});

test("the class references' check finds paths, relative links and the old form, also across a comment's line break", () => {
  // Written with stand-ins and filled in here, so the checks of the real pages do not read these cases.
  const filled = (text: string) =>
    text.replaceAll("CLS/", "docs/classes/").replaceAll("CONTRIB", "CONTRIBUTING.md").replaceAll("KC", "Known classes");
  const named = (text: string, page: string) =>
    classFilesNamed(filled(text), filled(page)).map((n) => filled(`${n.where} ${n.file}`));
  const filledAll = (lines: string[]) => lines.map(filled);
  assert.deepEqual(named("// see CLS/a-class.md and `CLS/*.md`.", "F.ts"), filledAll(["F.ts:1 CLS/a-class.md"]));
  assert.deepEqual(
    named("[a](../classes/a.md) and [b](b.md#x)\nCLS/c.md\n[c](CLS/c.md)", "CLS/x.md"),
    filledAll([
      "CLS/x.md:2 CLS/c.md",
      "CLS/x.md:3 CLS/c.md",
      "CLS/x.md:1 CLS/a.md",
      "CLS/x.md:1 CLS/b.md",
      "CLS/x.md:3 CLS/CLS/c.md",
    ]),
    "a link is taken from the page's folder",
  );
  assert.deepEqual(named("[a](../classes/a.md)", "F.ts"), [], "a link is read only in markdown");
  const old = (text: string) =>
    oldClassReferences(filled(text), "F", ["A class (with more)", "*Old name* (Switchboard's)"]);
  const says = (line: number, name: string) =>
    filled(`F:${line}: refers to "${name}" in CONTRIB; name its file in CLS/`);
  assert.deepEqual(old('// (CONTRIB, "KC", the section on a class)'), [says(1, "known classes")]);
  assert.deepEqual(old('// see CONTRIB, "A class\n// (with more)"; and (CONTRIB, KC, "Old name").'), [
    says(1, "a class (with more)"),
    says(2, "old name"),
  ]);
  assert.deepEqual(old('"KC" in [CONTRIB](../CONTRIB) and CONTRIB\'s "KC"').length, 2);
  assert.deepEqual(old('CONTRIB, "UI texts"; "Releasing" in CONTRIB; CLS/a.md'), [], "other sections stay");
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
  assert.ok(
    is("plain name") &&
      is("a subtest") &&
      is("P1: a hook under way when the stop begins does nothing (agent.open.before)"),
  );
  assert.ok(
    !is("not a test") && !is("not a test either") && !is("P1: a hook under way when the stop begins does nothing"),
  );
  assert.ok(!is("x: y (z)"), "a template mostly of placeholders fits no name");
  assert.ok(
    is("P1: a hook under way when the stop begins … (…)") &&
      is("P1: a hook under way when the stop begins does nothing (...)"),
    "an ellipsis stands for any text",
  );
  assert.ok(
    !is("plain …") && !is("P1: a hook under way when the stop begins … (x) more"),
    "a name with an ellipsis has text of its own and fits a test",
  );
  const item =
    '"plain name", "the Switchboard part says "mark, framing", not "marker"" (`test/x.test.ts`), "a subtest" in `test/y.test.ts`; in `test/z.test.ts`: "gone"';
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
  const own =
    "the check of quoted test names reads test calls, templates, quotes within names and the file a list item names";
  assert.deepEqual(problems([{ where: "here", name: own, files: ["test/doc-test-names.test.ts"] }]), []);
  assert.equal(
    problems([{ where: "here", name: own, files: ["test/sources.test.ts"] }]).length,
    1,
    "a test in another file than the one named",
  );
  assert.equal(problems([{ where: "here", name: `${own}.`, files: [] }]).length, 1, "a name no test has");
});

test("no page outside docs/invariants/ names an area's file: not the index's intro, not CHANGELOG's Unreleased section", () => {
  // Written with stand-ins and filled in here, so the checks of the real pages do not read these cases.
  const filled = (text: string) => text.replaceAll("AREA/", "docs/invariants/").replaceAll("LINK/", "invariants/");
  const cases: Array<[string, string, string[]]> = [
    ["F.ts", "const a = 1; // see AREA/stop.md P1", ["F.ts:1: names AREA/stop.md; name the invariant's ID instead"]],
    [
      "F.md",
      "The rule\n([invariants](LINK/look.md#l9)) says so.",
      ["F.md:2: names LINK/look.md; name the invariant's ID instead"],
    ],
    [
      "docs/invariants.md",
      "- [Stop](LINK/stop.md)\nSee (`AREA/stop.md`).",
      ["docs/invariants.md:2: names AREA/stop.md; name the invariant's ID instead"],
    ],
    ["AREA/look.md", "As AREA/stop.md says.", []],
    ["F.md", "See the index, docs/invariants.md, and AREA/.", []],
    [
      "CHANGELOG.md",
      "## Unreleased\n\n- A, AREA/stop.md.\n\n## 1.0.0\n\n- B, AREA/stop.md.",
      ["CHANGELOG.md:3: names AREA/stop.md; name the invariant's ID instead"],
    ],
  ];
  const wrong = cases.flatMap(([page, text, expected]) => {
    const found = areaPathProblems(filled(text), filled(page));
    return JSON.stringify(found) === JSON.stringify(expected.map(filled))
      ? []
      : [`${text} -> ${JSON.stringify(found)}`];
  });
  assert.deepEqual(wrong, []);
});

test("every ID after the word invariant or invariants is an invariant's heading, each of a list or a range", () => {
  // Written with stand-ins and filled in here, so the checks of the real pages do not read these cases.
  const filled = (text: string) => text.replaceAll("XNV", "Invariant").replaceAll("INV", "invariant");
  const held = new Set(["P1", "P2", "A4-stale", "C1"]);
  const cases: Array<[string, string, string[]]> = [
    ["F.ts", "// INV P1 and INV A4-stale; the INV's text, S3 and ZZ8.", []],
    ["F.ts", "// INV ZZ9.", ["F.ts:1: INV ZZ9 is no ### heading in docs/invariants/"]],
    ["F.ts", "const a = 1; // INVs P1, P2 and ZZ9", ["F.ts:1: INV ZZ9 is no ### heading in docs/invariants/"]],
    [
      "F.md",
      "The INVs P1, P2, and ZZ7 to ZZ9 hold.",
      [
        "F.md:1: INV ZZ7 is no ### heading in docs/invariants/",
        "F.md:1: INV ZZ9 is no ### heading in docs/invariants/",
      ],
    ],
    ["F.ts", "/*\n * The INVs P1,\n * ZZ9 or C1.\n */", ["F.ts:3: INV ZZ9 is no ### heading in docs/invariants/"]],
    ["F.ts", "// XNVs C1-ZZ6.", ["F.ts:1: INV ZZ6 is no ### heading in docs/invariants/"]],
  ];
  const wrong = cases.flatMap(([page, text, expected]) => {
    const found = invariantIdProblems(filled(text), page, held);
    return JSON.stringify(found) === JSON.stringify(expected.map(filled))
      ? []
      : [`${text} -> ${JSON.stringify(found)}`];
  });
  assert.deepEqual(wrong, []);
});
