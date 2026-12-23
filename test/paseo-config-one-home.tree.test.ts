// B108: Paseo's config.json has one reader, shared/paseo-config.mjs (docs/classes/starter-copy-of-plugin-logic.md). No
// other file of the plugin (server/, shared/, client/) or of box mode (box-mode/, its scripts and shell files too) reads
// a field of Paseo's config itself, and only the named users import the reader, so no second copy of how Paseo reads
// its providers, their command, their agent tools or the worktrees folder can drift from it again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { nodesIn, parseSource, propertyName } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

const HOME = "shared/paseo-config.mjs";
/** The files that may import Paseo's config reader: its users, each without a rule of its own beside it. */
const USERS = [
  "box-mode/paseo-tools.mjs",
  "box-mode/providers.mjs",
  "box-mode/setup-config.mjs",
  "server/paseo-providers.ts",
  "server/paseo-worktrees.ts",
  "server/setup-checklist.ts",
  "server/setup-facts.ts",
];
const DIRS = ["server", "shared", "client", "box-mode"];

/** Fields of Paseo's config no file but the reader names, wherever they hang. */
const FIELDS = new Set(["paseoTools", "injectIntoAgents", "extends"]);
/** Fields read only under their parent: `agents.providers`, `worktrees.root`, `command.argv`. */
const UNDER: Readonly<Record<string, string>> = { providers: "agents", root: "worktrees", argv: "command" };
/** Text no shell file of box mode uses outside its comments and the sentences it refuses with. */
const SHELL = /agents\.providers|paseoTools|worktrees\.root|\bextends\b|command\.argv|--wrap|injectIntoAgents/;

/** The name an access or a key reaches: `a.b`, `a["b"]`, `{ b: 1 }`, `{ b } = a`; null for anything else. */
function nameOf(node: ts.Node): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node))
    return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) return propertyName(node.name);
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent))
    return node.propertyName !== undefined
      ? propertyName(node.propertyName)
      : ts.isIdentifier(node.name)
        ? node.name.text
        : null;
  return null;
}

/** The name the accessed object of `a.b` or `a["b"]` ends in (`a`, `x.a`, `x["a"]`), or null. */
function parentName(node: ts.Node): string | null {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
  const object = node.expression;
  if (ts.isIdentifier(object)) return object.text;
  return nameOf(object);
}

/** Each place in a script file that reads or writes a field of Paseo's config, or names the old `--wrap`. */
export function configReadsIn(file: string, source: string): string[] {
  const sourceFile = parseSource(file, source);
  const found: string[] = [];
  for (const node of nodesIn(sourceFile)) {
    const at = () => `${file}:${sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    if (ts.isStringLiteralLike(node) && node.text === "--wrap") found.push(`${at()} --wrap`);
    const name = nameOf(node);
    if (name === null) continue;
    if (FIELDS.has(name)) found.push(`${at()} ${name}`);
    else if (Object.hasOwn(UNDER, name) && parentName(node) === UNDER[name])
      found.push(`${at()} ${UNDER[name]}.${name}`);
  }
  return found;
}

/** Each line of a shell file that names a field of Paseo's config, outside comments and refusal sentences. */
export function shellReadsIn(file: string, source: string): string[] {
  return source.split("\n").flatMap((line, i) => {
    const code = line
      .replace(/^\s*#.*$/, "")
      .replace(/\s#.*$/, "")
      // A sentence the script refuses with names the field to set: text for the reader, not a read.
      .replace(/\b(refuse|no) "(?:[^"\\]|\\.)*"/g, "");
    return SHELL.test(code) ? [`${file}:${i + 1}`] : [];
  });
}

/** Box mode's shell files: each `.sh`, and each other file of it that starts with `#!` and is no script file. */
function shellFiles(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (!/\.[cm]?[jt]sx?$/.test(entry.name)) {
        const text = readFileSync(path, "utf8");
        if (entry.name.endsWith(".sh") || text.startsWith("#!")) out.push([relative(ROOT, path), text]);
      }
    }
  };
  walk(join(ROOT, "box-mode"));
  return out;
}

/** The repo files a script file imports Paseo's config reader in. */
function importsHome(file: string, source: string): boolean {
  return nodesIn(parseSource(file, source)).some((node) => {
    const specifier =
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined;
    return (
      specifier !== undefined && ts.isStringLiteralLike(specifier) && /(^|\/)paseo-config\.mjs$/.test(specifier.text)
    );
  });
}

const sources = () => sourcesIn(DIRS).filter(([file]) => file !== HOME && file !== "shared/paseo-config.d.mts");

test("B108: no file of the plugin or of box mode reads a field of Paseo's config but its one reader", () => {
  assert.deepEqual(
    sources().flatMap(([file, source]) => configReadsIn(file, source)),
    [],
  );
  assert.deepEqual(
    shellFiles().flatMap(([file, source]) => shellReadsIn(file, source)),
    [],
  );
});

test("B108: only the named users import Paseo's config reader", () => {
  const importers = sources()
    .filter(([file, source]) => importsHome(file, source))
    .map(([file]) => file)
    .sort();
  assert.deepEqual(importers, USERS);
});

test("B108: the check finds a copy of Paseo's config reading in each form, and lets look-alikes pass", () => {
  for (const code of [
    "const p = config.agents.providers;",
    'const p = config["agents"]["providers"];',
    "if (entry.paseoTools?.enabled === false) {}",
    "const { paseoTools } = entry;",
    "const { paseoTools: t } = entry;",
    "const base = entry.extends;",
    'const base = entry["extends"];',
    "const r = config.worktrees.root;",
    "const a = entry.command.argv;",
    'const wrapped = argv[1] === "--wrap";',
    "const off = { paseoTools: { enabled: false } };",
    "const off = mcp.injectIntoAgents;",
  ])
    assert.notDeepEqual(configReadsIn("planted.mjs", code), [], code);
  for (const code of [
    "class A extends B {}",
    "interface I extends J {}",
    "const p = paseo.providers.snapshot();",
    "const r = path.root;",
    "const a = run.argv;",
    "// config.agents.providers.claude.paseoTools",
    'const sentence = "set agents.providers.claude.paseoTools.enabled to false";',
  ])
    assert.deepEqual(configReadsIn("look-alike.ts", code), [], code);
  for (const line of [
    `node -e 'JSON.parse(t).agents.providers'`,
    `jq '.agents.providers.claude.paseoTools' "$home/config.json"`,
    `case "$1" in --wrap) ;; esac`,
  ])
    assert.notDeepEqual(shellReadsIn("planted.sh", line), [], line);
  for (const line of [
    "# reads agents.providers in paseo-tools.mjs",
    `  1) refuse "set agents.providers.$id.paseoTools.enabled to false" ;;`,
    `    no "set worktrees.root to a folder outside it"`,
  ])
    assert.deepEqual(shellReadsIn("look-alike.sh", line), [], line);
});
