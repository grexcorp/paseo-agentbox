// B36: the built-in boxes have one interface (server/boxes.ts) and no second copy of their old text protocol. Read as
// the compiler parses each shipped file (docs/classes/pattern-source-checks.md), so a comment is no import and a name
// counts however it is imported; the struck words are read in the raw text, comments too.
import assert from "node:assert/strict";
import { posix } from "node:path";
import test from "node:test";
import ts from "typescript";
import { nodesIn, parseSource } from "./source-code";
import { shippedSources } from "./sources";

/** The interface: what every file outside the box module imports. */
const INTERFACE = "server/boxes.ts";

/** The box module's internal files: the Podman runner and translation, and the seams behind the interface. */
const INTERNAL: readonly string[] = [
  "server/box-command.ts",
  "server/podman-boxes.ts",
  "server/box-source.ts",
  "server/box-actions.ts",
  "server/box-files.ts",
  "server/built-in-boxes.ts",
  "server/box-lock.ts",
  "server/box-image.ts",
  "server/box-image-store.ts",
  "server/box-languages.ts",
  "server/box-work.ts",
  "server/box-updates.ts",
  "server/box-weekly.ts",
  "server/box-memory.ts",
  "server/box-ran-out.ts",
  "server/box-ports.ts",
  "server/box-programs.ts",
  "server/box-idle.ts",
  "server/box-cgroup.ts",
  "server/box-resources.ts",
  "server/build-consent.ts",
  "server/own-files.ts",
  "server/project-rules.ts",
  "server/project-owner.ts",
  "server/attachment-folders.ts",
  "server/box-seccomp.ts",
  "server/box-sign-in.ts",
  "server/snapshots.ts",
];

/** The one file that makes Podman's argvs and reads Podman's output. */
const TRANSLATION = "server/podman-boxes.ts";

/** The files outside the box module that keep an internal import, each with why. A new one needs a reason here. */
const EXCEPTIONS: readonly { file: string; target: string; why: string }[] = [
  {
    file: "server/setup-facts.ts",
    target: "server/box-command.ts",
    why: "the setup checklist runs the host's `podman info` through the runner, no box",
  },
  {
    file: "server/setup-facts.ts",
    target: "server/podman-boxes.ts",
    why: "the argv of `podman info` and the reader of its answer, next to the other Podman argvs",
  },
  {
    file: "server/git-identity.ts",
    target: "server/box-command.ts",
    why: "the boxes' Git identity is asked of the host's own Git through the runner, no box; the setup checklist asks the same",
  },
  {
    file: "server/box-mode-setup.ts",
    target: "server/box-command.ts",
    why: "box mode's setup runs host programs (the setup script) through the runner, no box",
  },
  {
    file: "server/login-path.ts",
    target: "server/box-command.ts",
    why: "box mode's setup reads the host user's login shell through the runner (`systemd-run`), no box",
  },
  {
    file: "server/host-profile.ts",
    target: "server/podman-boxes.ts",
    why: "the boxes read the host profile, so through the interface the two would import each other in a circle; it takes only the pure path check `mountable`",
  },
];

/** The files where the string "podman" is the setup checklist's line about Podman, not the program. */
const PODMAN_LINE: readonly string[] = [
  "shared/setup-checklist.ts",
  "server/setup-checklist.ts",
  "client/setup-view.ts",
];

/** Podman's subcommands for the boxes: an argv that begins with one is made only in `TRANSLATION`. */
const SUBCOMMANDS: readonly string[] = ["ps", "ls", "stop", "start", "rm", "build"];

/** The struck words of the old text protocol: no shipped file holds one, not even in a comment. */
const STRUCK: readonly RegExp[] = [
  /\bBoxCommandArgv\b/,
  /\bBOX_LIST_ARGV\b/,
  /\breadNamedList\b/,
  /\bNamedList\b/,
  /\bparseBoxList\b/,
  /\bIN_USE\b/,
  /is in use/,
  /\bStarterMode\b/,
  /\bSTARTER_LINES\b/,
  /\bstarterLine\b/,
  /\bnotOffered\b/,
];

/**
 * The repo path a relative module specifier of `file` names, as `.ts`; null for a package. A `.js` ending names the
 * `.ts` file, as TypeScript's module resolution takes it.
 */
function resolved(file: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const path = posix.normalize(posix.join(posix.dirname(file), specifier)).replace(/\.([cm]?)js(x?)$/, ".$1ts$2");
  return /\.[cm]?[jt]sx?$/.test(path) ? path : `${path}.ts`;
}

/** Every place in `code` of `file` that breaks the interface, as `<file>:<line> <what>`. */
function breaches(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const found: string[] = [];
  const at = (node: ts.Node, what: string) =>
    found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} ${what}`);
  const inModule = file === INTERFACE || INTERNAL.includes(file);
  /** The files that run Podman: the module and its exceptions. */
  const runsPodman = inModule || EXCEPTIONS.some((e) => e.file === file);
  for (const node of nodesIn(source)) {
    // An import or re-export of an internal file, a dynamic import and `require` too.
    let specifier: ts.Node | undefined;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      specifier = node.moduleSpecifier;
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      specifier = node.arguments[0];
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      specifier = node.moduleReference.expression;
    }
    if (specifier !== undefined && ts.isStringLiteralLike(specifier) && !inModule) {
      const target = resolved(file, specifier.text);
      if (
        target !== null &&
        INTERNAL.includes(target) &&
        !EXCEPTIONS.some((e) => e.file === file && e.target === target)
      )
        at(node, `imports ${target}`);
    }
    if (file === TRANSLATION) continue;
    // The program's name (a type's "podman" is the runner's method or a setup line's key), and an argv that begins
    // with one of Podman's subcommands.
    if (
      ts.isStringLiteralLike(node) &&
      node.text === "podman" &&
      !ts.isLiteralTypeNode(node.parent) &&
      !PODMAN_LINE.includes(file)
    )
      at(node, `names the program "podman"`);
    if (ts.isArrayLiteralExpression(node)) {
      const first = node.elements[0];
      if (first !== undefined && ts.isStringLiteralLike(first) && SUBCOMMANDS.includes(first.text))
        at(node, `makes a Podman argv "${first.text}"`);
    }
    // Podman's output read as JSON, in a file that runs Podman.
    if (
      runsPodman &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.getText(source) === "JSON.parse" &&
      node.arguments.some((arg) => /\bstdout\b/.test(arg.getText(source)))
    )
      at(node, "parses a program's output as JSON");
  }
  const lines = code.split("\n");
  for (const [i, line] of lines.entries()) {
    for (const word of STRUCK) if (word.test(line)) found.push(`${file}:${i + 1} struck word ${word.source}`);
  }
  return found;
}

test("B36: only the box module imports its internal files; every other shipped file imports only server/boxes.ts", () => {
  const files = shippedSources();
  assert.ok(files.length > 100, "the shipped files were read");
  for (const file of [INTERFACE, ...INTERNAL, ...EXCEPTIONS.map((e) => e.file)])
    assert.ok(
      files.some(([f]) => f === file),
      `${file} is shipped`,
    );
  assert.deepEqual(
    files.flatMap(([file, code]) => breaches(file, code)),
    [],
  );
});

test("B36: the check finds each breach: an import of an internal file, the program's name, a Podman argv, Podman's output as JSON, a struck word", () => {
  for (const [file, code, what] of [
    ["server/planted.ts", 'import { BoxCommand } from "./box-command";', "imports server/box-command.ts"],
    ["server/planted.ts", 'import type { BoxRecord } from "./built-in-boxes";', "imports server/built-in-boxes.ts"],
    ["server/planted.ts", 'export { creationMark } from "./box-lock";', "imports server/box-lock.ts"],
    ["server/planted.ts", 'const m = await import("./podman-boxes");', "imports server/podman-boxes.ts"],
    ["client/planted.ts", 'import { BoxSource } from "../server/box-source";', "imports server/box-source.ts"],
    ["shared/planted.ts", 'import { OwnFiles } from "../server/own-files.ts";', "imports server/own-files.ts"],
    ["server/sub/planted.ts", 'import { BoxImage } from "../box-image";', "imports server/box-image.ts"],
    ["server/planted.ts", 'import { BoxCommand } from "./box-command.js";', "imports server/box-command.ts"],
    ["server/planted.ts", 'spawn("podman", args);', 'names the program "podman"'],
    ["server/box-actions.ts", 'run(["stop", name]);', 'makes a Podman argv "stop"'],
    ["server/plugin.ts", 'const argv = ["ls", "--json"];', 'makes a Podman argv "ls"'],
    ["server/box-source.ts", "const list = JSON.parse(run.stdout);", "parses a program's output as JSON"],
    ["server/setup-facts.ts", "const info = JSON.parse(result.stdout);", "parses a program's output as JSON"],
    ["server/plugin.ts", "const IN_USE = 3;", "struck word \\bIN_USE\\b"],
    ["client/planted.ts", '// the box "is in use"', "struck word is in use"],
    ["shared/planted.ts", "type BOX_LIST_ARGV = 1;", "struck word \\bBOX_LIST_ARGV\\b"],
    ["server/box-command.ts", 'type F = "notOffered";', "struck word \\bnotOffered\\b"],
  ] as const) {
    assert.deepEqual(
      breaches(file, code).map((line) => line.slice(line.indexOf(" ") + 1)),
      [what],
      `${file}: ${code}`,
    );
  }
  // The interface, a package, a comment, the exceptions, a type's "podman", the setup
  // line about Podman and another program's JSON outside the module are no breach.
  assert.deepEqual(breaches("server/plugin.ts", 'import { Boxes } from "./boxes";\nimport ts from "typescript";'), []);
  assert.deepEqual(breaches("server/plugin.ts", '// import { BoxCommand } from "./box-command";'), []);
  assert.deepEqual(breaches("shared/rpc.ts", 'const r = ["notOffered", "failed"];'), [
    "shared/rpc.ts:1 struck word \\bnotOffered\\b",
  ]);
  assert.deepEqual(breaches("server/planted.ts", 'type R = Pick<BoxCommand, "podman">;'), []);
  assert.deepEqual(breaches("server/setup-checklist.ts", 'const line = setupLine("podman", podman, true);'), []);
  assert.deepEqual(breaches("server/paseo-cli.ts", "const out = JSON.parse(end.stdout);"), []);
  for (const { file, target } of EXCEPTIONS)
    assert.deepEqual(breaches(file, `import { x } from "./${posix.basename(target, ".ts")}";`), [], file);
  // Inside the module the internal files import each other; only the translation names Podman and its argvs.
  assert.deepEqual(breaches("server/box-actions.ts", 'import { BoxCommand } from "./box-command";'), []);
  assert.deepEqual(breaches(TRANSLATION, 'const a = podman(["ps", "--all"]);\nJSON.parse(stdout);'), []);
});
