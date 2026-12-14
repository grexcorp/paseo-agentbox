// No regex shape that backtracks on long text (CONTRIBUTING.md, "Known classes": more than linear work on text from
// outside). Over every file the plugin ships and its scripts, the check reads each regex literal and each pattern
// given to `RegExp` as a string or template, and fails on two shapes that try every start position or every split of
// a run of characters, so that text of n characters costs about n * n steps:
//
// - an alternative (of the whole pattern) that ends at `$`, does not start at `^` and has a quantifier without an
//   upper bound (`*`, `+`, `{n,}`), such as `/\/+$/` or the second half of `/^\s+|\s+$/`: from each start in a run
//   of what the quantifier takes, it reads to the run's end before it fails. A bounded quantifier (`?`, `{n,m}`)
//   reads a constant number of characters from each start, so it is not counted.
// - a `.` directly before whitespace, each with a quantifier without an upper bound, such as `(.+?)\s*$`, inside a
//   group too: the two share every run of spaces and try each split of it.
//
// Text is trimmed and bounded through `shared/outside-text.ts` instead. What the check reads: patterns written as a
// literal, a string, a template (a substitution read as one plain character) or `String.raw`; a `RegExp` built from
// anything else fails it, as a pattern it cannot read. What it does not read: a string handed to `match`, `search`
// or `split`, which JavaScript also turns into a regex; whitespace written as a code (`\x20`) or a negated class.
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { nodesIn, parseSource } from "./source-code";
import { shippedSources, sourcesIn } from "./sources";

/** One piece of a pattern: an assertion, `.`, something that takes whitespace, a group, or anything else. */
interface Atom {
  kind: "start" | "end" | "any" | "space" | "group" | "other";
  /** A group's alternatives. */
  alternatives: Atom[][];
  /** Whether a quantifier without an upper bound follows (`*`, `+`, `{n,}`). */
  unbounded: boolean;
}

const SPACE_ESCAPES = new Set(["s", "t", "n", "r", "v", "f"]);
const SPACE_CHARS = new Set([" ", "\t", "\n", "\r", "\v", "\f"]);

/** The pattern `source` as alternatives of atoms. Throws on a pattern it cannot read, such as an unclosed group. */
export function parsePattern(source: string): Atom[][] {
  let at = 0;
  const atom = (kind: Atom["kind"], alternatives: Atom[][] = []): Atom => ({ kind, alternatives, unbounded: false });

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
    } else if (c === "?") {
      at++;
    } else if (c === "{") {
      const braces = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
      if (braces === null) return;
      at += braces[0].length;
      target.unbounded = braces[2] !== undefined && braces[3] === "";
    } else return;
    if (source[at] === "?") at++;
  };

  const alternatives = (inGroup: boolean): Atom[][] => {
    const all: Atom[][] = [[]];
    while (at < source.length) {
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
        if (source[at] === "?") {
          at++;
          if (source[at] === "<" && source[at + 1] !== "=" && source[at + 1] !== "!") at = source.indexOf(">", at) + 1;
          else at += source[at] === "<" ? 2 : 1;
        }
        next = atom("group", alternatives(true));
      } else next = atom(SPACE_CHARS.has(c) ? "space" : "other");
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
  return first !== undefined && (first.kind === "start" || (first.kind === "group" && first.alternatives.every(startsAtStart)));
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

/** A template's text: raw for `String.raw`, else as written; each substitution as one plain character. */
function templateText(template: ts.TemplateLiteral, raw: boolean): string {
  const text = (part: ts.TemplateLiteralLikeNode) => (raw ? (part.rawText ?? part.text) : part.text);
  if (ts.isNoSubstitutionTemplateLiteral(template)) return text(template);
  return text(template.head) + template.templateSpans.map((span) => "x" + text(span.literal)).join("");
}

/** The pattern `argument` gives `RegExp`, or null when it is no string, template or `String.raw` the check can read. */
function patternOf(argument: ts.Expression | undefined): string | null {
  if (argument === undefined) return null;
  if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument) || ts.isTemplateExpression(argument)) {
    return ts.isStringLiteral(argument) ? argument.text : templateText(argument, false);
  }
  if (ts.isTaggedTemplateExpression(argument) && argument.tag.getText() === "String.raw") return templateText(argument.template, true);
  return null;
}

/** Every problem of every regex in `code`, each with the file, its line and the pattern. */
export function regexFindings(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const findings: string[] = [];
  const report = (node: ts.Node, pattern: string, problems: string[]) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    for (const problem of problems) findings.push(`${file}:${line} ${pattern}: ${problem}`);
  };
  for (const node of nodesIn(source)) {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const text = node.getText(source);
      const pattern = text.slice(1, text.lastIndexOf("/"));
      report(node, text, patternProblems(pattern));
    } else if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === "RegExp") {
      const pattern = patternOf(node.arguments?.[0]);
      if (pattern === null) report(node, node.getText(source), ["a RegExp built from a pattern the check cannot read"]);
      else report(node, pattern, patternProblems(pattern));
    }
  }
  return findings;
}

test("no regex in the shipped code or the scripts tries every start position or every split of a run of characters", () => {
  const files = [...shippedSources(), ...sourcesIn(["scripts"])];
  assert.ok(files.some(([file]) => file === "server/switchboard/answer.ts"));
  assert.ok(files.some(([file]) => file === "scripts/smoke.ts"));
  assert.deepEqual(files.flatMap(([file, code]) => regexFindings(file, code)), []);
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
  for (const pattern of anchoredAtEnd) assert.deepEqual(patternProblems(pattern), ["an alternative anchored only at $ with a quantifier without an upper bound"], pattern);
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
  for (const pattern of anyBeforeWhitespace) assert.deepEqual(patternProblems(pattern), ["a run of . directly before a run of whitespace"], pattern);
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
  for (const pattern of ["(a", "a)", "[a", "a\\"]) assert.match(patternProblems(pattern)[0] ?? "", /cannot read/, pattern);

  const code = [
    "// const inComment = /\\/+$/;",
    'const inString = "/\\\\/+$/";',
    "const literal = /x\\s+$/g;",
    'const built = new RegExp("a+$");',
    "const called = RegExp(`^${name}:\\\\s*(.+?)\\\\s*$`, 'gim');",
    "const raw = new RegExp(String.raw`[ \\t]+$`);",
    "const fine = new RegExp(`^${name}$`);",
    "const unread = new RegExp(name);",
  ].join("\n");
  const found = regexFindings("x.ts", code);
  assert.deepEqual(
    found.map((f) => f.slice(0, f.indexOf(" "))),
    ["x.ts:3", "x.ts:4", "x.ts:5", "x.ts:6", "x.ts:8"],
    found.join("\n"),
  );
  assert.ok(found[2]!.endsWith("a run of . directly before a run of whitespace"), found[2]);
  assert.ok(found[4]!.endsWith("a RegExp built from a pattern the check cannot read"), found[4]);
});
