// BM35: the host profile (server/host-profile.ts) is the one reader of box mode's variables and the boxes' settings in
// the daemon's environment. Read as the compiler parses each file of server/ (docs/classes/pattern-source-checks.md),
// so a comment is no code and a name counts however it is quoted or imported.
import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { BOX_MODE_BOX_HOMES_VAR, BOX_MODE_ROOTS_VAR } from "../shared/setup-checklist";
import {
  BOX_HOMES_VAR,
  DATA_ROOTS_VAR,
  FILES_VERSION_VAR,
  OWN_FILE_VARIABLES,
  PREVIEW_BASE_VAR,
  PROJECT_RULES_VARIABLE,
} from "../server/host-profile";
import { nodesIn, parseSource } from "./source-code";
import { sourcesIn } from "./sources";

/** The one file that reads them. */
const PROFILE = "server/host-profile.ts";

/** The daemon variables of box mode and the boxes' settings: no string of another file names one. */
const VARIABLES: readonly string[] = [
  BOX_HOMES_VAR,
  DATA_ROOTS_VAR,
  FILES_VERSION_VAR,
  PREVIEW_BASE_VAR,
  PROJECT_RULES_VARIABLE,
  ...Object.values(OWN_FILE_VARIABLES),
  BOX_MODE_ROOTS_VAR,
  BOX_MODE_BOX_HOMES_VAR,
  "CONTAINER_HOST",
];

/** The constants that hold their names: no other file names one. */
const CONSTANTS: readonly string[] = [
  "BOX_HOMES_VAR",
  "DATA_ROOTS_VAR",
  "FILES_VERSION_VAR",
  "PREVIEW_BASE_VAR",
  "PROJECT_RULES_VARIABLE",
  "OWN_FILE_VARIABLES",
  "BOX_MODE_ROOTS_VAR",
  "BOX_MODE_BOX_HOMES_VAR",
  "BOX_MODE_PODMAN_ENV",
];

/** The readers of the daemon's environment the profile replaced, and the profile's own: no other file calls one. */
const READERS: readonly string[] = [
  "boxHomesFolder",
  "dataRoots",
  "previewBaseIn",
  "caCopyFolder",
  "podmanOwnVariables",
  "hostProfile",
];

/** The exceptions, each a file and a name with why. */
const EXCEPTIONS: readonly { file: string; name: string; why: string }[] = [
  {
    file: "server/own-starter.ts",
    name: "BOX_MODE_PODMAN_ENV",
    why: "the own starter's program passes these variables on to Podman in box mode, when the profile says so",
  },
  { file: "server/plugin.ts", name: "hostProfile", why: "the plugin builds the profile once, at its start" },
];

/** Each place in `code` of `file` that names a variable, a constant or a reader, as `<file>:<line> <name>`. */
function secondReaders(file: string, code: string): string[] {
  const source = parseSource(file, code);
  const found: string[] = [];
  const at = (node: ts.Node, name: string) => {
    if (EXCEPTIONS.some((e) => e.file === file && e.name === name)) return;
    found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${name}`);
  };
  for (const node of nodesIn(source)) {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      for (const name of VARIABLES)
        if (new RegExp(`(^|[^A-Z0-9_])${name}($|[^A-Z0-9_])`).test(node.text)) at(node, name);
    } else if (ts.isIdentifier(node)) {
      if (CONSTANTS.includes(node.text) || VARIABLES.includes(node.text)) at(node, node.text);
      // A reader called, or imported under its own name or another.
      const parent = node.parent;
      const called =
        ts.isCallExpression(parent) && parent.expression === node
          ? true
          : ts.isPropertyAccessExpression(parent) &&
            parent.name === node &&
            ts.isCallExpression(parent.parent) &&
            parent.parent.expression === parent;
      const imported = ts.isImportSpecifier(parent) && (parent.propertyName ?? parent.name) === node;
      if ((called || imported) && READERS.includes(node.text)) at(node, node.text);
    }
  }
  return found;
}

test("BM35: no file of server/ but the host profile names a variable of box mode or of the boxes' settings, the constant of one, or calls a reader of them", () => {
  const files = sourcesIn(["server"]).filter(([file]) => file !== PROFILE);
  assert.ok(files.length > 50, "server/ was read");
  assert.deepEqual(
    files.flatMap(([file, code]) => secondReaders(file, code)),
    [],
  );
});

test("BM35: the check finds a second reader in each shape: a call, an import under another name, a string, a template, a property", () => {
  for (const [code, name] of [
    ['import { boxHomesFolder } from "./podman-boxes";\nconst on = boxHomesFolder(env) !== null;', "boxHomesFolder"],
    ['import { dataRoots as roots } from "./x";', "dataRoots"],
    ["const on = profiles.hostProfile(env).kind;", "hostProfile"],
    ['const homes = env["AGENTBOX_BOX_HOMES"];', BOX_HOMES_VAR],
    ["const homes = env[`AGENTBOX_BOX_HOMES`];", BOX_HOMES_VAR],
    ["const line = `${x} CONTAINER_HOST ${y}`;", "CONTAINER_HOST"],
    ["const socket = env.CONTAINER_HOST;", "CONTAINER_HOST"],
    ['import { BOX_HOMES_VAR } from "./host-profile";', "BOX_HOMES_VAR"],
    ["const preview = hp.PREVIEW_BASE_VAR;", "PREVIEW_BASE_VAR"],
    ["const own = process.env.AGENTBOX_BOX_CONTAINERFILE;", OWN_FILE_VARIABLES.containerfile],
  ] as const) {
    assert.deepEqual(
      [...new Set(secondReaders("server/planted.ts", code).map((line) => line.split(" ")[1]))],
      [name],
      code,
    );
  }
  // A comment, another name with one of them in it, and the profile's value are no second reader.
  assert.deepEqual(
    secondReaders(
      "server/planted.ts",
      '// boxHomesFolder(env) and AGENTBOX_BOX_HOMES\nconst a = "MY_CONTAINER_HOST_X";\nconst b = profile.dataRoots;',
    ),
    [],
  );
  for (const { file, name } of EXCEPTIONS) assert.deepEqual(secondReaders(file, `${name}(x);`), [], file);
});
