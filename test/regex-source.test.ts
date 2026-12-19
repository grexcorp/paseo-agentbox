// No regex shape that backtracks on long text (docs/classes/more-than-linear-work.md).
// Over every file the plugin ships and its scripts, the check reads each regex literal and each pattern
// given to `RegExp` as a string or template (with its flags), and fails on two shapes that try every start position
// or every split of a run of characters, so that text of n characters costs about n * n steps, and on a pattern whose
// run of text costs more than linear time when it runs:
//
// - an alternative (of the whole pattern) that ends at `$`, does not start at `^` and has a quantifier without an
//   upper bound (`*`, `+`, `{n,}`), such as `/\/+$/` or the second half of `/^\s+|\s+$/`: from each start in a run
//   of what the quantifier takes, it reads to the run's end before it fails. A bounded quantifier (`?`, `{n,m}`)
//   reads a constant number of characters from each start, so it is not counted.
// - a `.` directly before whitespace, each with a quantifier without an upper bound, such as `(.+?)\s*$`, inside a
//   group too: the two share every run of spaces and try each split of it.
// - more than linear time on a run (`costProblems`), such as `/ +y/` or `/(\d+)([smhd])/g`, which try each start in
//   the run and read to its end: the check runs the pattern on texts grown to 20,000 characters within a budget a
//   quadratic one takes many times over. Each text is a run of one piece after a sample of what comes before it in
//   its alternative, and then nothing, a NUL or a line break: for each atom with a quantifier without an upper bound
//   (in a group too), the piece is its sample (the first of `SAMPLE_CHARS` it takes, a group's first alternative
//   built of these) and each character another atom's sample is that it takes too. It finds no slow text of another
//   kind: a run of pieces mixed, a character no atom's sample is, a prefix other than the samples, or an end other
//   than the three; the two shapes above find the commonest of these without running.
//
// Text is trimmed and bounded through `shared/outside-text.ts` instead. What the check reads: patterns written as a
// literal, a string, a template or `String.raw`, or held in a name declared once in the file as a `const` of these;
// each substitution is read as its value, which must be such a constant, a number, or `+` and `-` of them. A `RegExp`
// built from anything else, a substitution or its flags too, fails it, as a pattern it cannot read. What it does not read: a string
// handed to `match`, `matchAll` or `search`, which JavaScript turns into a regex (`split` and `replace` take a string
// as plain text); whitespace written as a code (`\x20`) or a negated class.
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { nodesIn, parseSource } from "./source-code";
import { overBudget } from "./linear-cost";
import { shippedSources, sourcesIn } from "./sources";

/** One piece of a pattern: an assertion, `.`, something that takes whitespace, a group, or anything else. */
interface Atom {
  kind: "start" | "end" | "any" | "space" | "group" | "other";
  /** A group's alternatives. */
  alternatives: Atom[][];
  /** Whether a quantifier without an upper bound follows (`*`, `+`, `{n,}`). */
  unbounded: boolean;
  /** The least count its quantifier takes: 1 without one. */
  min: number;
  /** Its text in the pattern, without its quantifier. */
  source: string;
  /** Whether it is a lookahead or lookbehind group, which takes no characters. */
  look: boolean;
}

const SPACE_ESCAPES = new Set(["s", "t", "n", "r", "v", "f"]);
const SPACE_CHARS = new Set([" ", "\t", "\n", "\r", "\v", "\f"]);

/** The pattern `source` as alternatives of atoms. Throws on a pattern it cannot read, such as an unclosed group. */
export function parsePattern(source: string): Atom[][] {
  let at = 0;
  const atom = (kind: Atom["kind"], alternatives: Atom[][] = []): Atom => ({
    kind,
    alternatives,
    unbounded: false,
    min: 1,
    source: "",
    look: false,
  });

  /** An escape after the backslash at `at - 1`: its length taken, whether it takes whitespace. */
  const escape = (): boolean => {
    const c = source[at++];
    if (c === undefined) throw new Error("a pattern ends in a backslash");
    if ((c === "p" || c === "P" || c === "u") && source[at] === "{") at = source.indexOf("}", at) + 1 || source.length;
    else if (c === "k" && source[at] === "<") at = source.indexOf(">", at) + 1 || source.length;
    else if (c === "x") at += 2;
    else if (c === "u") at += 4;
    else if (c === "c") at += 1;
    return SPACE_ESCAPES.has(c);
  };

  /** A class after its `[`: whether it takes whitespace (a negated one is not read). */
  const characterClass = (): boolean => {
    const negated = source[at] === "^";
    if (negated) at++;
    let space = false;
    /** The last member written as a plain character, the low end of a range after it. */
    let previous: number | null = null;
    while (source[at] !== "]") {
      const c = source[at++];
      if (c === undefined) throw new Error("an unclosed class");
      if (c === "\\") {
        space = escape() || space;
        previous = null;
      } else if (c === "-" && previous !== null && source[at] !== "]" && source[at] !== "\\") {
        // A range of plain characters takes the space when it spans it, such as `[\t-~]` or `[!- ]`.
        const high = source.charCodeAt(at++);
        if (previous <= 0x20 && high >= 0x20) space = true;
        previous = null;
      } else {
        if (SPACE_CHARS.has(c)) space = true;
        previous = c.charCodeAt(0);
      }
    }
    at++;
    return space && !negated;
  };

  const quantifier = (target: Atom): void => {
    const c = source[at];
    if (c === "*" || c === "+") {
      at++;
      target.unbounded = true;
      target.min = c === "*" ? 0 : 1;
    } else if (c === "?") {
      at++;
      target.min = 0;
    } else if (c === "{") {
      const braces = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
      if (braces === null) return;
      at += braces[0].length;
      target.unbounded = braces[2] !== undefined && braces[3] === "";
      target.min = Number(braces[1]);
    } else return;
    if (source[at] === "?") at++;
  };

  const alternatives = (inGroup: boolean): Atom[][] => {
    const all: Atom[][] = [[]];
    while (at < source.length) {
      const begin = at;
      const c = source[at++]!;
      const current = all.at(-1)!;
      if (c === "|") {
        all.push([]);
        continue;
      }
      if (c === ")") {
        if (!inGroup) throw new Error("a group closed that was not opened");
        return all;
      }
      let next: Atom;
      if (c === "^") next = atom("start");
      else if (c === "$") next = atom("end");
      else if (c === ".") next = atom("any");
      else if (c === "\\") next = atom(escape() ? "space" : "other");
      else if (c === "[") next = atom(characterClass() ? "space" : "other");
      else if (c === "(") {
        let look = false;
        if (source[at] === "?") {
          at++;
          look =
            source[at] === "=" ||
            source[at] === "!" ||
            (source[at] === "<" && (source[at + 1] === "=" || source[at + 1] === "!"));
          if (source[at] === "<" && source[at + 1] !== "=" && source[at + 1] !== "!") at = source.indexOf(">", at) + 1;
          else at += source[at] === "<" ? 2 : 1;
        }
        next = atom("group", alternatives(true));
        next.look = look;
      } else next = atom(SPACE_CHARS.has(c) ? "space" : "other");
      next.source = source.slice(begin, at);
      quantifier(next);
      current.push(next);
    }
    if (inGroup) throw new Error("an unclosed group");
    return all;
  };
  return alternatives(false);
}

/** Whether `atoms` hold a quantifier without an upper bound, in a group too. */
const unbounded = (atoms: readonly Atom[]): boolean => atoms.some((a) => a.unbounded || a.alternatives.some(unbounded));

/** Whether an alternative starts at `^`: its first atom is one, or a group each of whose alternatives starts so. */
function startsAtStart(alt: readonly Atom[]): boolean {
  const first = alt[0];
  return (
    first !== undefined &&
    (first.kind === "start" || (first.kind === "group" && first.alternatives.every(startsAtStart)))
  );
}

/** Whether an alternative can end at `$`: its last atom is one, or a group one of whose alternatives ends so. */
function endsAtEnd(alt: readonly Atom[]): boolean {
  const last = alt.at(-1);
  return last !== undefined && (last.kind === "end" || (last.kind === "group" && last.alternatives.some(endsAtEnd)));
}

/** Whether `a` can end in a run of `.` without an upper bound: such a `.`, or a group whose alternative ends so. */
function endsInAnyRun(a: Atom): boolean {
  if (a.kind === "any") return a.unbounded;
  if (a.kind !== "group") return false;
  return a.alternatives.some((alt) => {
    const last = alt.at(-1);
    return last !== undefined && (endsInAnyRun(last) || (a.unbounded && last.kind === "any"));
  });
}

/** Whether `a` can start with a run of whitespace without an upper bound: such an atom, or a group starting so. */
function startsWithSpaceRun(a: Atom): boolean {
  if (a.kind === "space") return a.unbounded;
  if (a.kind !== "group") return false;
  return a.alternatives.some((alt) => {
    const first = alt[0];
    return first !== undefined && (startsWithSpaceRun(first) || (a.unbounded && first.kind === "space"));
  });
}

/** Whether a sequence, or one inside a group of it, has a run of `.` directly before a run of whitespace. */
function anyBeforeSpace(atoms: readonly Atom[]): boolean {
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i]!;
    if (i + 1 < atoms.length && endsInAnyRun(a) && startsWithSpaceRun(atoms[i + 1]!)) return true;
    if (a.alternatives.some(anyBeforeSpace)) return true;
  }
  return false;
}

/** What is wrong with the pattern `source`: the shapes above it has, or that it cannot be read; empty when none. */
export function patternProblems(source: string): string[] {
  let parsed: Atom[][];
  try {
    parsed = parsePattern(source);
  } catch (error) {
    return [`a pattern the check cannot read (${(error as Error).message})`];
  }
  const problems: string[] = [];
  if (parsed.some((alt) => endsAtEnd(alt) && !startsAtStart(alt) && unbounded(alt))) {
    problems.push("an alternative anchored only at $ with a quantifier without an upper bound");
  }
  if (parsed.some(anyBeforeSpace)) problems.push("a run of . directly before a run of whitespace");
  return problems;
}

/**
 * The text sizes the cost check runs a pattern at, each with its budget in milliseconds (`overBudget` in
 * `test/linear-cost.ts`): two small ones, where a pattern that is exponential in its run already takes far over its
 * budget rather than hours at the next, then one where a quadratic one takes hundreds of milliseconds (a run of 20,000
 * characters tried from every start position) and a linear one a fraction of one.
 *
 * A budget per size, not the growth of linear work (`overGrowth`) that the other cost tests are timed by: the check runs
 * each of some 400 texts, and timed by growth (lengths 16, 24 and 160 for an exponential or cubic pattern, 2,000 and
 * 20,000 for a quadratic one) each text takes about a dozen timings of at least 40 ms (`PRECISION_MS`). Measured on
 * 2026-12-19 the scan of the code then took 451 s instead of 1.4 s, the file 7.5 minutes instead of 15 s: half of the
 * 15 minutes CI's `test-costs` job has for its half of the suite, and more than its `stress` job has for three rounds of it.
 */
const RUN_SIZES: ReadonlyArray<[number, number]> = [
  [16, 5],
  [24, 5],
  [1_000, 5],
  [20_000, 20],
];

/** What follows a run in the cost check's text: nothing, or a character few patterns take after it. */
const RUN_ENDS = ["", "\u0000", "\n"];

/** The characters a sample of an atom is chosen from, in this order: printable ASCII, whitespace and two beyond ASCII. */
const SAMPLE_CHARS = [
  "a",
  "1",
  " ",
  ...Array.from({ length: 0x7f - 0x21 }, (_, i) => String.fromCharCode(0x21 + i)),
  "\t",
  "\n",
  "\r",
  "\u00e9",
  "\u4e00",
];

/**
 * Each text the cost check runs `source` on, as what comes before the run, the piece the run repeats, and what ends it:
 * for each atom with a quantifier without an upper bound (in a group too), a run of its sample and of each character
 * the pattern's other atoms take that it takes too, after a sample of the atoms before it in its alternative.
 */
function runsOf(source: string, flags: string): Array<{ before: string; piece: string }> {
  const parsed = parsePattern(source);
  const whole = flags.replace(/[gyd]/g, "");
  const takes = (a: Atom, text: string): boolean => {
    try {
      return new RegExp(`^(?:${a.source})$`, whole).test(text);
    } catch {
      return false;
    }
  };
  const sample = (a: Atom): string | null => {
    if (a.kind === "start" || a.kind === "end" || a.look) return "";
    if (a.kind === "group") {
      for (const alt of a.alternatives) {
        const parts = alt.map((b) => (b.min === 0 ? "" : sample(b)?.repeat(b.min)));
        if (parts.every((part) => part !== undefined && part !== null)) return parts.join("");
      }
      return null;
    }
    return SAMPLE_CHARS.find((c) => takes(a, c)) ?? null;
  };
  const leaves = (alts: readonly Atom[][]): Atom[] =>
    alts.flatMap((alt) => alt.flatMap((a) => (a.kind === "group" ? leaves(a.alternatives) : [a])));
  const chars = [
    ...new Set(
      leaves(parsed)
        .map(sample)
        .filter((c): c is string => c !== null && c !== ""),
    ),
  ];
  const runs: Array<{ before: string; piece: string }> = [];
  const walk = (alts: readonly Atom[][], prefix: string) => {
    for (const alt of alts) {
      let before = prefix;
      for (const a of alt) {
        const own = sample(a);
        if (a.unbounded) {
          const pieces = new Set(
            [own, ...chars.filter((c) => takes(a, c))].filter((p): p is string => p !== null && p !== ""),
          );
          for (const piece of pieces) runs.push({ before, piece });
        }
        if (a.kind === "group" && !a.look) walk(a.alternatives, before);
        before += (own ?? "").repeat(a.min);
      }
    }
  };
  walk(parsed, "");
  return runs;
}

/**
 * Whether the regex `source` with `flags` costs more than linear time on a run it repeats: each text of `runsOf`,
 * with each end of `RUN_ENDS`, grown through `RUN_SIZES`, must stay under each size's budget. Empty when it does.
 */
export function costProblems(source: string, flags = ""): string[] {
  let runs: Array<{ before: string; piece: string }>;
  try {
    new RegExp(source, flags);
    runs = runsOf(source, flags);
  } catch (error) {
    return [`a pattern the check cannot read (${(error as Error).message})`];
  }
  for (const { before, piece } of runs) {
    for (const end of RUN_ENDS) {
      const text = (n: number) => before + piece.repeat(Math.ceil(n / piece.length)) + end;
      const over = overBudget(RUN_SIZES, text, (t) => new RegExp(source, flags).test(t));
      if (over !== null) {
        const where = `a run of ${JSON.stringify(piece)} after ${JSON.stringify(before)} ending in ${JSON.stringify(end)}`;
        return [
          `more than linear time on a run it repeats (${where}, ${over.n} characters, ${over.best.toFixed(0)} ms, budget ${over.budget} ms)`,
        ];
      }
    }
  }
  return [];
}

/** Each name `source` declares (a variable, parameter, function, class, enum or import), with its declarations. */
function declarations(source: ts.SourceFile): Map<string, ts.Node[]> {
  const byName = new Map<string, ts.Node[]>();
  for (const node of nodesIn(source)) {
    const named =
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isImportClause(node) ||
      ts.isImportSpecifier(node) ||
      ts.isNamespaceImport(node) ||
      ts.isImportEqualsDeclaration(node);
    if (!named || node.name === undefined || !ts.isIdentifier(node.name)) continue;
    byName.set(node.name.text, [...(byName.get(node.name.text) ?? []), node]);
  }
  return byName;
}

/**
 * The value of `node` when the check can read it from the file alone, else null: a string, a template or
 * `String.raw` (each substitution read as its value), a number, `+` and `-` of such values, or a name declared once
 * in the file, as a `const` whose value is one of these.
 */
function constantValue(
  node: ts.Expression,
  declared: Map<string, ts.Node[]>,
  seen: ReadonlySet<string> = new Set(),
): string | number | null {
  const value = (n: ts.Expression) => constantValue(n, declared, seen);
  /** A template's text, raw for `String.raw`, with each substitution's value; null when one has none. */
  const template = (t: ts.TemplateLiteral, raw: boolean): string | null => {
    const text = (part: ts.TemplateLiteralLikeNode) => (raw ? (part.rawText ?? part.text) : part.text);
    if (ts.isNoSubstitutionTemplateLiteral(t)) return text(t);
    let out = text(t.head);
    for (const span of t.templateSpans) {
      const part = value(span.expression);
      if (part === null) return null;
      out += String(part) + text(span.literal);
    }
    return out;
  };
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
    return value(node.expression);
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return template(node, false);
  if (ts.isTaggedTemplateExpression(node))
    return node.tag.getText() === "String.raw" ? template(node.template, true) : null;
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator !== ts.SyntaxKind.PlusToken && operator !== ts.SyntaxKind.MinusToken) return null;
    const left = value(node.left);
    const right = value(node.right);
    if (left === null || right === null) return null;
    if (operator === ts.SyntaxKind.MinusToken)
      return typeof left === "number" && typeof right === "number" ? left - right : null;
    return typeof left === "number" && typeof right === "number" ? left + right : String(left) + String(right);
  }
  if (ts.isIdentifier(node)) {
    const found = declared.get(node.text) ?? [];
    const only = found[0];
    if (found.length !== 1 || seen.has(node.text) || only === undefined || !ts.isVariableDeclaration(only)) return null;
    const list = only.parent;
    if (
      !ts.isVariableDeclarationList(list) ||
      (list.flags & ts.NodeFlags.Const) === 0 ||
      only.initializer === undefined
    )
      return null;
    return constantValue(only.initializer, declared, new Set([...seen, node.text]));
  }
  return null;
}

/** Both checks of a pattern: the two shapes (`patternProblems`) and its cost on a run (`costProblems`). */
const allProblems = (pattern: string, flags: string): string[] => [
  ...patternProblems(pattern),
  ...costProblems(pattern, flags),
];

/**
 * Every problem `problems` finds in each regex in `code` (by default both checks), each with the file, its line and
 * the pattern.
 */
export function regexFindings(
  file: string,
  code: string,
  problems: (pattern: string, flags: string) => string[] = allProblems,
): string[] {
  const source = parseSource(file, code);
  const declared = declarations(source);
  const findings: string[] = [];
  const report = (node: ts.Node, pattern: string, problems: string[]) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    for (const problem of problems) findings.push(`${file}:${line} ${pattern}: ${problem}`);
  };
  for (const node of nodesIn(source)) {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const text = node.getText(source);
      const pattern = text.slice(1, text.lastIndexOf("/"));
      report(node, text, problems(pattern, text.slice(text.lastIndexOf("/") + 1)));
    } else if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "RegExp"
    ) {
      const argument = node.arguments?.[0];
      const value = argument === undefined ? null : constantValue(argument, declared);
      const flagsArgument = node.arguments?.[1];
      const flags = flagsArgument === undefined ? "" : constantValue(flagsArgument, declared);
      const pattern = value === null ? null : String(value);
      if (pattern === null || flags === null)
        report(node, node.getText(source), ["a RegExp built from a pattern the check cannot read"]);
      else report(node, pattern, problems(pattern, String(flags)));
    }
  }
  return findings;
}

test("no regex in the shipped code or the scripts has either backtracking shape or costs more than linear time on a run of a piece it repeats", () => {
  const files = [...shippedSources(), ...sourcesIn(["scripts"])];
  assert.ok(files.some(([file]) => file === "server/switchboard/answer.ts"));
  assert.ok(files.some(([file]) => file === "scripts/smoke.ts"));
  assert.deepEqual(
    files.flatMap(([file, code]) => regexFindings(file, code)),
    [],
  );
});

test("the regex check finds each shape, inside a group, a string or a template too, and passes the linear ones", () => {
  const anchoredAtEnd = [
    String.raw`^[ \t\r\v\f]+|[ \t\r\v\f]+$`,
    String.raw`\/+$`,
    String.raw`\[[^\]]*\]$`,
    String.raw`(?:a|b+)$`,
    String.raw`x{2,}$`,
    String.raw`\?.*$`,
    String.raw`\/sessions\/[^/]+\/revoke$`,
    String.raw`a(?:b(c)*)$`,
    String.raw`(?:\s+$)`,
    String.raw`(?:^a|b)c+$`,
  ];
  for (const pattern of anchoredAtEnd)
    assert.deepEqual(
      patternProblems(pattern),
      ["an alternative anchored only at $ with a quantifier without an upper bound"],
      pattern,
    );
  const anyBeforeWhitespace = [
    String.raw`^x:\s*(.+?)\s*$`,
    String.raw`^.*\s+x`,
    String.raw`^a(?:.+)[ \t]*`,
    String.raw`^(.)+ +`,
    String.raw`^(?:y|.*)(\s+)`,
    "^.+ *",
    String.raw`^(?:(.*)[\t-\r]+)`,
    // A range spanning the space, between two plain characters that are none.
    "^.*[\u001f-!]+",
  ];
  for (const pattern of anyBeforeWhitespace)
    assert.deepEqual(patternProblems(pattern), ["a run of . directly before a run of whitespace"], pattern);
  const linear = [
    String.raw`^[1-9][0-9]?$`,
    String.raw`\.$`,
    String.raw`^\[|\]$`,
    String.raw` #([0-9a-z_]{1,64})\.([0-9a-f]{16})\.([1-9][0-9]{0,15})\.([0-9a-f]{16})$`,
    String.raw`^cron:(.+?)(?: \(([^()]+)\))?$`,
    String.raw`\s+`,
    String.raw`^.+x\s+`,
    String.raw`^\.+\s+`,
    String.raw`^[.]+\s+`,
    String.raw`^.\s+`,
    String.raw`[\p{Cc}\p{Zl}]+`,
    String.raw`^(?<name>a+)$`,
    String.raw`a{2,5}$`,
    String.raw`(?:^a|^b)c+$`,
    String.raw`^.+\s?`,
    String.raw`^.?\s+`,
    String.raw`^.*[\x21-\x7e]+`,
    String.raw`^.*[^ ]+`,
  ];
  for (const pattern of linear) assert.deepEqual(patternProblems(pattern), [], pattern);
  for (const pattern of ["(a", "a)", "[a", "a\\"])
    assert.match(patternProblems(pattern)[0] ?? "", /cannot read/, pattern);

  const code = [
    'const name = "a";',
    "const TAIL = String.raw`\\s+$`;",
    "const MAX = 63;",
    "// const inComment = /\\/+$/;",
    'const inString = "/\\\\/+$/";',
    "const literal = /x\\s+$/g;",
    'const built = new RegExp("a+$");',
    "const called = RegExp(`^${name}:\\\\s*(.+?)\\\\s*$`, 'gim');",
    "const raw = new RegExp(String.raw`[ \\t]+$`);",
    "const fine = new RegExp(`^${name}$`);",
    "const unread = new RegExp(input);",
    // A pattern in a constant of the file, in a substitution or as the argument itself, is read as its value.
    "const hidden = new RegExp(`${TAIL}`);",
    "const direct = new RegExp(TAIL);",
    "const counted = new RegExp(`^a{0,${MAX - 1}}$`);",
    // A substitution the check cannot resolve to one constant of the file is a pattern it cannot read.
    "const unreadPart = new RegExp(`^${input}$`);",
    'let loose = "a"; const fromLet = new RegExp(`^${loose}$`);',
    'const LEAD = "^"; const shadowed = (LEAD: string) => new RegExp(`${LEAD}a`);',
  ].join("\n");
  // This reads the code with the shape check alone; the cost check's reading of the flags is in the test below.
  const found = regexFindings("x.ts", code, (pattern) => patternProblems(pattern));
  const anchored = "an alternative anchored only at $ with a quantifier without an upper bound";
  const unreadable = "a RegExp built from a pattern the check cannot read";
  assert.deepEqual(
    found.map((f) => `${f.slice(0, f.indexOf(" "))} ${f.slice(f.lastIndexOf(": ") + 2)}`),
    [
      `x.ts:6 ${anchored}`,
      `x.ts:7 ${anchored}`,
      "x.ts:8 a run of . directly before a run of whitespace",
      `x.ts:9 ${anchored}`,
      `x.ts:11 ${unreadable}`,
      `x.ts:12 ${anchored}`,
      `x.ts:13 ${anchored}`,
      `x.ts:15 ${unreadable}`,
      `x.ts:16 ${unreadable}`,
      `x.ts:17 ${unreadable}`,
    ],
    found.join("\n"),
  );
});

test("the cost check finds a regex that costs more than linear time on a run it repeats, anchored at $ or not, before or after another atom, and passes the linear ones", () => {
  const slow: ReadonlyArray<[string, string]> = [
    [" +y", ""],
    [String.raw`(\d+)([smhd])`, "g"],
    [String.raw`\s+$`, ""],
    [String.raw`\[[^\]]*\]$`, ""],
    [String.raw`^x:\s*(.+?)\s*$`, "i"],
    [String.raw`(?:ab)+c`, ""],
    // Exponential in its run: found at a small size, without running for hours.
    [String.raw`^(a+)+b`, ""],
  ];
  for (const [pattern, flags] of slow)
    assert.match(costProblems(pattern, flags).join("\n"), /^more than linear time on a run it repeats/, pattern);
  const linear: ReadonlyArray<[string, string]> = [
    [String.raw`(\d{1,7})([smhd])`, "g"],
    [" +y", "y"],
    [String.raw`^ +y`, ""],
    [String.raw`\s+`, "g"],
    [String.raw`x\s+$`, ""],
    [String.raw`^HTTP\/[\d.]+ (\d{3})`, "gm"],
    [String.raw`[\p{Cc}\p{Zl}]+`, "u"],
    [String.raw`^(?<name>a+)$`, ""],
    [String.raw`a(?=b+)`, ""],
  ];
  for (const [pattern, flags] of linear) assert.deepEqual(costProblems(pattern, flags), [], pattern);
  assert.match(costProblems("(a", "")[0] ?? "", /cannot read/);

  const code = [
    "const literal = / +y/;",
    "const sticky = / +y/y;",
    'const built = new RegExp(" +y");',
    'const builtSticky = new RegExp(" +y", "y");',
    'const unread = new RegExp("a", flags);',
  ].join("\n");
  const found = regexFindings("x.ts", code, (pattern, flags) => costProblems(pattern, flags));
  assert.deepEqual(
    found.map((f) => f.slice(0, f.indexOf(" "))),
    ["x.ts:1", "x.ts:3", "x.ts:5"],
    found.join("\n"),
  );
});
