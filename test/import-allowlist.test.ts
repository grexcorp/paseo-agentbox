// The import allowlist (invariant L12): every client file belongs to one group (`GROUPS`), and each group may use only
// the modules and names listed for it (`ALLOWED`), also from `react-native` and Paseo's UI module. It reads the client
// as one program with the type checker (`clientProgram`) and follows each name to where it comes from: a renamed or
// default import, a namespace and its members (`ns.X`, `ns["X"]`), `export { X } from` and `export *`, a name a
// client file imports and exports again, the module of `require()` and `import()`, and a name taken from what they
// return: a member (`require("m").X`, `(await import("m")).X`) or destructured (`const { X } = require("m")`, the
// same from `await import("m")`, `import("m").then(({ X }) => ...)`), in place, through a variable set from one of
// them or through the `then` callback's parameter. It does not follow a value handed on under a name of its own
// (`const P = Path`, counted at the file that imports it) or a module handed on in other ways (in an object, from a
// function, a promise of `import()` kept before its `then`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { CLIENT, clientProgram } from "./client-program";
import { holderOf, loadsAtRunTime, nodesIn } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

type Group = "blocks" | "state" | "screens";

/** A module (a repo file by its path, a package by its specifier) and a name of it (`*` for the module as a whole). */
interface Use {
  module: string;
  name: string;
}

/** Intrinsic JSX elements (`<svg>`, `<div>`): a module of their own, each tag a name of it. */
const INTRINSIC = "intrinsic JSX";

/**
 * The specifier that names a module in `node` (an import, a re-export, `import x = require()`, `require()`,
 * `import()`, `import("m")` as a type), or null.
 */
function moduleNamed(node: ts.Node): ts.Expression | null {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined)
    return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
    return node.moduleReference.expression;
  // A call with no argument names no module by a literal: its callee stands for it, so it counts as computed.
  if (ts.isCallExpression(node) && loadsAtRunTime(node)) return node.arguments[0] ?? node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  return null;
}

const specifiersByProgram = new WeakMap<ts.Program, Map<string, string>>();

/** Each package file a repo file of `program` names by a specifier (`@getpaseo/plugin/client/ui`), to that specifier. */
function packageSpecifiers(program: ts.Program): Map<string, string> {
  const known = specifiersByProgram.get(program);
  if (known !== undefined) return known;
  const specifiers = new Map<string, string>();
  for (const file of program.getSourceFiles().filter((f) => !f.fileName.includes("/node_modules/")))
    for (const node of nodesIn(file)) {
      const named = moduleNamed(node);
      if (named === null || !ts.isStringLiteralLike(named) || named.text.startsWith(".")) continue;
      const resolved = ts.resolveModuleName(named.text, file.fileName, program.getCompilerOptions(), ts.sys)
        .resolvedModule?.resolvedFileName;
      if (resolved !== undefined && !specifiers.has(resolved)) specifiers.set(resolved, named.text);
    }
  specifiersByProgram.set(program, specifiers);
  return specifiers;
}

/**
 * A file's key: a repo file by its path from the repo's root; a package's file by the specifier a repo file names it
 * by (a subpath too, as an import does), else by the package's name.
 */
function fileKey(program: ts.Program, fileName: string): string {
  const named = packageSpecifiers(program).get(fileName);
  if (named !== undefined) return named;
  const packages = [...fileName.matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/g)];
  if (packages.length > 0) return packages[packages.length - 1]![1]!.replace(/^@types\//, "");
  return relative(ROOT, fileName);
}

/** The module `specifier` names in `from`: a relative one by the program's file it reaches, a package by its name. */
function specifierKey(program: ts.Program, from: ts.SourceFile, specifier: string): string {
  if (!specifier.startsWith(".")) return specifier;
  const path = join(dirname(from.fileName), specifier).replace(/\.[cm]?js$/, "");
  const found = [path, `${path}.ts`, `${path}.tsx`, join(path, "index.ts"), join(path, "index.tsx")].find(
    (candidate) => program.getSourceFile(candidate) !== undefined,
  );
  return relative(ROOT, found ?? path);
}

/** One step of an import or re-export: the module it names and the name it takes there; null for a local export. */
function hopOf(declaration: ts.Declaration): { specifier: ts.Expression; name: string } | null {
  if (ts.isImportSpecifier(declaration))
    return {
      specifier: declaration.parent.parent.parent.moduleSpecifier,
      name: (declaration.propertyName ?? declaration.name).text,
    };
  if (ts.isImportClause(declaration)) return { specifier: declaration.parent.moduleSpecifier, name: "default" };
  if (ts.isNamespaceImport(declaration)) return { specifier: declaration.parent.parent.moduleSpecifier, name: "*" };
  if (ts.isExportSpecifier(declaration) && declaration.parent.parent.moduleSpecifier !== undefined)
    return {
      specifier: declaration.parent.parent.moduleSpecifier,
      name: (declaration.propertyName ?? declaration.name).text,
    };
  if (ts.isNamespaceExport(declaration) && declaration.parent.moduleSpecifier !== undefined)
    return { specifier: declaration.parent.moduleSpecifier, name: "*" };
  if (ts.isImportEqualsDeclaration(declaration) && ts.isExternalModuleReference(declaration.moduleReference))
    return { specifier: declaration.moduleReference.expression, name: "*" };
  return null;
}

/**
 * Where the name `symbol` stands for comes from: followed through every import and re-export in the repo (renamed,
 * default, namespace, `export { X } from`, an import a file exports again, `export *`) to the package it is taken from
 * (by the specifier that crosses into it) or to the repo file that declares it.
 */
function originOf(program: ts.Program, checker: ts.TypeChecker, symbol: ts.Symbol): Use {
  let current = symbol;
  while (current.flags & ts.SymbolFlags.Alias) {
    const declaration = current.declarations?.[0];
    const hop = declaration === undefined ? null : hopOf(declaration);
    const specifier = hop !== null && ts.isStringLiteralLike(hop.specifier) ? hop.specifier.text : null;
    if (hop !== null && specifier !== null && !specifier.startsWith(".")) return { module: specifier, name: hop.name };
    const next = checker.getImmediateAliasedSymbol(current);
    if (next === undefined || next === current || next.declarations === undefined)
      return hop !== null && specifier !== null
        ? { module: specifierKey(program, declaration!.getSourceFile(), specifier), name: hop.name }
        : { module: "(unknown)", name: current.name };
    current = next;
  }
  const declaration = current.declarations?.[0];
  if (declaration === undefined) return { module: "(unknown)", name: current.name };
  if (ts.isSourceFile(declaration)) return { module: fileKey(program, declaration.fileName), name: "*" };
  return { module: fileKey(program, declaration.getSourceFile().fileName), name: current.name };
}

/** The member `name` of the module `module` (a key), followed to where it comes from as `originOf` does. */
function memberOf(program: ts.Program, checker: ts.TypeChecker, module: string, name: string): Use {
  const file = program.getSourceFile(join(ROOT, module));
  const moduleSymbol = file === undefined ? undefined : checker.getSymbolAtLocation(file);
  const member = moduleSymbol === undefined ? undefined : checker.tryGetMemberInModuleExports(name, moduleSymbol);
  return member === undefined ? { module, name } : originOf(program, checker, member);
}

/** The module the promise `expression` loads: `import("m")` in place, by its key; or null. */
function moduleLoaded(program: ts.Program, expression: ts.Expression): string | null {
  let loaded = expression;
  while (ts.isParenthesizedExpression(loaded)) loaded = loaded.expression;
  return ts.isCallExpression(loaded) &&
    loaded.expression.kind === ts.SyntaxKind.ImportKeyword &&
    loaded.arguments[0] !== undefined &&
    ts.isStringLiteralLike(loaded.arguments[0])
    ? specifierKey(program, expression.getSourceFile(), loaded.arguments[0].text)
    : null;
}

/** The module `parameter` is handed as the first parameter of `import("m").then(...)`'s callback; or null. */
function moduleThen(program: ts.Program, parameter: ts.ParameterDeclaration): string | null {
  const callback = parameter.parent;
  const call = callback.parent;
  return (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
    callback.parameters[0] === parameter &&
    ts.isCallExpression(call) &&
    call.arguments[0] === callback &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "then"
    ? moduleLoaded(program, call.expression.expression)
    : null;
}

/**
 * The module `expression` holds as a whole, by its key; or null: a namespace import, `require("m")`, `await
 * import("m")`, a variable set from one of these (followed to it by syntax, as what `require()` returns is untyped and
 * an `export =` module's type names no module), the parameter of `import("m").then(...)`, a value typed as a module.
 */
function moduleHeld(
  program: ts.Program,
  checker: ts.TypeChecker,
  expression: ts.Expression,
  seen: Set<ts.Node> = new Set(),
): string | null {
  const symbol = checker.getSymbolAtLocation(expression);
  if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) {
    const origin = originOf(program, checker, symbol);
    return origin.name === "*" ? origin.module : null;
  }
  let loaded: ts.Expression = expression;
  let awaited = false;
  while (ts.isParenthesizedExpression(loaded) || ts.isAwaitExpression(loaded)) {
    awaited ||= ts.isAwaitExpression(loaded);
    loaded = loaded.expression;
  }
  const imported = awaited ? moduleLoaded(program, loaded) : null;
  if (imported !== null) return imported;
  if (
    ts.isCallExpression(loaded) &&
    ts.isIdentifier(loaded.expression) &&
    loaded.expression.text === "require" &&
    loaded.arguments[0] !== undefined &&
    ts.isStringLiteralLike(loaded.arguments[0])
  )
    return specifierKey(program, expression.getSourceFile(), loaded.arguments[0].text);
  const declaration = ts.isIdentifier(loaded) ? checker.getSymbolAtLocation(loaded)?.valueDeclaration : undefined;
  if (declaration !== undefined && !seen.has(declaration)) {
    seen.add(declaration);
    const bound =
      ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer
        ? moduleHeld(program, checker, declaration.initializer, seen)
        : ts.isParameter(declaration) && ts.isIdentifier(declaration.name)
          ? moduleThen(program, declaration)
          : null;
    if (bound !== null) return bound;
  }
  const typeSymbol = checker.getTypeAtLocation(expression).getSymbol();
  const typeDeclaration = typeSymbol?.declarations?.[0];
  return typeSymbol !== undefined &&
    typeSymbol.flags & ts.SymbolFlags.ValueModule &&
    typeDeclaration !== undefined &&
    ts.isSourceFile(typeDeclaration)
    ? fileKey(program, typeDeclaration.fileName)
    : null;
}

/** The module an object binding pattern takes its names from: one `moduleHeld` holds, or a `then` parameter's. */
function moduleDestructured(
  program: ts.Program,
  checker: ts.TypeChecker,
  pattern: ts.ObjectBindingPattern,
): string | null {
  const bound = pattern.parent;
  if (ts.isVariableDeclaration(bound) && bound.initializer !== undefined)
    return moduleHeld(program, checker, bound.initializer);
  return ts.isParameter(bound) ? moduleThen(program, bound) : null;
}

/** The name a binding element takes from what it destructures; `*` for a rest element or a key that is no literal. */
function boundName(element: ts.BindingElement): string {
  if (element.dotDotDotToken !== undefined) return "*";
  const key = element.propertyName ?? element.name;
  if (ts.isIdentifier(key) || ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text;
  return ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression) ? key.expression.text : "*";
}

/**
 * What `file` uses of other modules, each with the node it stands at: every module it names (an import, a re-export,
 * `import x = require()`, `require()`, `import()`, `import("m")` as a type; one named at run time by no literal is
 * `(computed)`), and every name it takes, followed by `originOf`: an imported or re-exported name, `*` for `export *`,
 * a member of a module held whole (`moduleHeld`: `ns.X`, `ns["X"]`, `require("m").X`; `*` for a key that is no
 * literal), each name destructured from one (`*` for a rest element), `*` for a namespace used whole otherwise, and
 * each intrinsic JSX element.
 */
function usesIn(
  program: ts.Program,
  file: ts.SourceFile,
): Array<{ node: ts.Node; module: string; name: string | null }> {
  const checker = program.getTypeChecker();
  const uses: Array<{ node: ts.Node; module: string; name: string | null }> = [];
  const moduleAt = (node: ts.Node, specifier: ts.Expression) =>
    uses.push({
      node,
      module: ts.isStringLiteralLike(specifier) ? specifierKey(program, file, specifier.text) : "(computed)",
      name: null,
    });
  const nameAt = (node: ts.Node, use: Use) => uses.push({ node, ...use });
  for (const node of nodesIn(file)) {
    const named = moduleNamed(node);
    if (named !== null) moduleAt(node, named);
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    )
      nameAt(node, { module: specifierKey(program, file, node.moduleSpecifier.text), name: "*" });
    const declared =
      ts.isImportSpecifier(node) ||
      ts.isImportClause(node) ||
      (ts.isExportSpecifier(node) && node.parent.parent.moduleSpecifier !== undefined);
    if (declared && node.name !== undefined) {
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol !== undefined) nameAt(node, originOf(program, checker, symbol));
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const module = moduleHeld(program, checker, node.expression);
      if (module !== null) {
        const key = ts.isPropertyAccessExpression(node)
          ? node.name.text
          : ts.isStringLiteralLike(node.argumentExpression)
            ? node.argumentExpression.text
            : "*";
        nameAt(node, key === "*" ? { module, name: "*" } : memberOf(program, checker, module, key));
      }
    }
    if (ts.isObjectBindingPattern(node)) {
      const module = moduleDestructured(program, checker, node);
      if (module !== null)
        for (const element of node.elements) {
          const name = boundName(element);
          nameAt(element, name === "*" ? { module, name } : memberOf(program, checker, module, name));
        }
    }
    if (
      ts.isIdentifier(node) &&
      !ts.isImportSpecifier(node.parent) &&
      !ts.isImportClause(node.parent) &&
      !ts.isNamespaceImport(node.parent) &&
      !ts.isExportSpecifier(node.parent) &&
      !ts.isNamespaceExport(node.parent) &&
      !ts.isImportEqualsDeclaration(node.parent)
    ) {
      const inAccess =
        (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) &&
        node.parent.expression === node;
      const asName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
      const symbol = inAccess || asName ? undefined : checker.getSymbolAtLocation(node);
      if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) {
        const origin = originOf(program, checker, symbol);
        if (origin.name === "*") nameAt(node, origin);
      }
    }
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      // As the compiler tells an intrinsic element: a lowercase first letter or a dash.
      /^[a-z]|-/.test(node.tagName.text)
    )
      nameAt(node, { module: INTRINSIC, name: node.tagName.text });
  }
  return uses;
}

/**
 * Names one file alone may use, inside what its group allows: the one home of a job. `Animated` moves a value, so only
 * `client/soft.tsx` (`SoftPart`, `useGlide`) takes it, with client/motion.ts's length and curve (L11).
 * The More line's measures are `client/visuals.tsx`'s, which draws every More line (`Facts`, `LearnMore`), so no other
 * building block sizes a view as one. Paseo's frame for a page of HTML draws the curves of the Connections page and
 * nothing else, so only `client/connections-frame.tsx` takes it (N12). Paseo's settings rows stand on the card's edge in
 * some of its places, so only `client/paseo-rows.tsx` takes them, which gives each the padding it lacks (L29). React hands
 * a failed drawing to a class alone, so `client/settings-tabs.tsx`, which keeps the bar of tabs through it, takes React's
 * `Component`, and no other piece is a class (L30).
 */
const ONE_HOME: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  react: { Component: "client/settings-tabs.tsx" },
  "react-native": { Animated: "client/soft.tsx" },
  "@getpaseo/plugin/client/ui": {
    HtmlFrame: "client/connections-frame.tsx",
    HtmlFrameHandle: "client/connections-frame.tsx",
    SettingsInput: "client/paseo-rows.tsx",
    SettingsRow: "client/paseo-rows.tsx",
    SettingsSelect: "client/paseo-rows.tsx",
    SettingsSwitch: "client/paseo-rows.tsx",
  },
  "client/shapes.ts": {
    MORE_BLEED: "client/visuals.tsx",
    MORE_CHEVRON: "client/visuals.tsx",
    MORE_GAP: "client/visuals.tsx",
    MORE_LABEL: "client/visuals.tsx",
    MORE_LINE: "client/visuals.tsx",
    moreLabel: "client/visuals.tsx",
  },
};

/** What `file` uses that `group` may not, as `file:line: module` or `file:line: module: name`. */
function usesOutside(program: ts.Program, file: ts.SourceFile, group: Group): string[] {
  const allowed = ALLOWED[group];
  const path = relative(ROOT, file.fileName);
  const elsewhere = (module: string, name: string) => {
    const home = ONE_HOME[module]?.[name];
    return home !== undefined && home !== path;
  };
  return usesIn(program, file)
    .filter(({ module, name }) =>
      name === null
        ? !Object.hasOwn(allowed, module)
        : !(allowed[module]?.includes(name) ?? false) || elsewhere(module, name),
    )
    .map(
      ({ node, module, name }) =>
        `${relative(ROOT, file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${module}${name === null ? "" : `: ${name}`}`,
    );
}

/**
 * Each client file's group, by its name in `client/`: one table, so a new file has none until it is put here.
 * - blocks: the display modules, the one way a value reaches the screen: the shared pieces (`visuals`, `soft`,
 *   the vault badge), the words made for display (`count`, `clock`, `ui-texts`) and the raw values only
 *   they should reach (`shapes`, `type-scale`, `colors`, `motion`).
 * - state: the modules that read or write the raw status and settings documents and hold what a tab keeps: the
 *   settings store and its writes, the `*-reads` hooks and their query keys, the box list and Paseo's projects, the
 *   app's word that it is connected, the phase of the job, a route's state and a Claude account's standing, and the
 *   device settings (`nav`, `collapsed`).
 * - screens: the screens and their view models, texts and layouts: the rest.
 */
const GROUPS: Readonly<Record<Group, readonly string[]>> = {
  blocks: [
    "badge.tsx",
    "clock.ts",
    "colors.ts",
    "count.ts",
    "edges.ts",
    "list-room.ts",
    "list.tsx",
    "motion.ts",
    "paseo-rows.tsx",
    "shapes.ts",
    "soft.tsx",
    "type-scale.ts",
    "ui-texts.ts",
    "use-figure.tsx",
    "visuals.tsx",
    "words.tsx",
  ],
  state: [
    "box-kept.ts",
    "box-list.ts",
    "box-ports-read.ts",
    "box-programs-read.ts",
    "box-settings-read.ts",
    "box-state.ts",
    "claude-account.ts",
    "claude-status.ts",
    "collapsed.ts",
    "connected.ts",
    "connection-state.ts",
    "connections-sheet-reads.ts",
    "dialog-write.ts",
    "host-projects.ts",
    "hosts.ts",
    "keys.ts",
    "known.ts",
    "nav.tsx",
    "read-again.ts",
    "resources-read.ts",
    "sb-job-reads.ts",
    "sb-messages-reads.ts",
    "sb-phase.ts",
    "sb-route-reads.ts",
    "sb-routes.ts",
    "queue-read.ts",
    "service-list.ts",
    "services.ts",
    "settings-store.ts",
    "sign-in-away.ts",
    "sign-in.ts",
    "settings-update.ts",
    "setup-read.ts",
    "tab-projects.ts",
  ],
  screens: [
    "assigned-services-view.ts",
    "assigned-services.tsx",
    "box-files-panel.tsx",
    "box-files-screen.tsx",
    "box-files-transfer.ts",
    "box-files-view.ts",
    "box-groups-dialogs.ts",
    "box-idle-view.ts",
    "box-languages-view.ts",
    "box-languages.tsx",
    "box-memory-view.ts",
    "box-memory.tsx",
    "box-mode-screen.tsx",
    "box-mode-texts.ts",
    "box-mode-view.ts",
    "git-identity-view.ts",
    "git-identity.tsx",
    "box-ports-view.ts",
    "box-programs-view.ts",
    "box-settings.tsx",
    "box-work.tsx",
    "boxes-screen.tsx",
    "boxes-texts.ts",
    "boxes-view.ts",
    "bundle-picker-view.ts",
    "claude-screen.tsx",
    "claude-view.ts",
    "connection-test.tsx",
    "connections-change.ts",
    "connections-changing.tsx",
    "connections-choice.ts",
    "connections-focus.ts",
    "connections-frame.tsx",
    "connections-list.ts",
    "connections-model.ts",
    "connections-page.tsx",
    "connections-picks.tsx",
    "connections-picture.tsx",
    "connections-place.ts",
    "connections-sheet-view.ts",
    "connections-spots.ts",
    "connections-texts.ts",
    "connections-undo.ts",
    "copy.ts",
    "credentials.tsx",
    "draft.ts",
    "infisical-address.ts",
    "order-dialog.tsx",
    "order-view.ts",
    "overview-view.ts",
    "overview.tsx",
    "panel.tsx",
    "project-account.tsx",
    "project-messages.tsx",
    "project-services.tsx",
    "project-sheet-view.ts",
    "project-sheet.tsx",
    "proxy-ca.tsx",
    "queue-about.tsx",
    "queue-dialogs.tsx",
    "queue-screen.tsx",
    "queue-settings.tsx",
    "queue-texts.ts",
    "queue-view.ts",
    "remove-row.tsx",
    "removed-projects.ts",
    "resources-picture.tsx",
    "resources-screen.tsx",
    "resources-texts.ts",
    "resources-view.ts",
    "sb-messages-edits.ts",
    "sb-messages-screen.tsx",
    "sb-messages-view.ts",
    "sb-runs-screen.tsx",
    "sb-runs-view.ts",
    "sb-secret.tsx",
    "sb-threads-place.ts",
    "sb-threads-screen.tsx",
    "sb-threads-view.ts",
    "session-in-use.ts",
    "search.ts",
    "settings-screen.tsx",
    "settings-tabs.tsx",
    "setup-section.tsx",
    "setup-view.ts",
    "sign-in-view.ts",
    "snapshots-screen.tsx",
    "snapshots-view.ts",
  ],
};

/**
 * What each group may use: per module (a repo file by its path, a package by its specifier) the names it may take
 * there, wherever it takes them from (a name a client file imports and exports again counts as its own module's). A
 * module listed may be imported or loaded; a name not listed is refused, and so is `*` (the module handed on whole:
 * `export *`, or held as a namespace and used other than by a member). Today's imports, so it starts green; the
 * tickets that narrow it take names out. Not listed for any group: `react-native-svg` and `intrinsic JSX` (`<svg>`,
 * `<path>`, any lowercase element): the client draws with plain views.
 */
const ALLOWED: Readonly<Record<Group, Readonly<Record<string, readonly string[]>>>> = {
  blocks: {
    "@getpaseo/plugin": ["PluginFontSizes", "PluginTheme"],
    "@getpaseo/plugin/client": ["PluginWorkspaceRowBadgeItemProps", "ProjectRef", "useWorkspace"],
    "@getpaseo/plugin/client/ui": [
      "ExternalLink",
      "Icon",
      "Modal",
      "ProjectIcon",
      "SettingsInput",
      "SettingsInputProps",
      "SettingsRow",
      "SettingsRowProps",
      "SettingsSelect",
      "SettingsSelectProps",
      "SettingsSwitch",
      "SettingsSwitchProps",
      "TextInput",
      "WorkspaceRowBadge",
    ],
    react: [
      "Children",
      "ReactNode",
      "Ref",
      "createContext",
      "isValidElement",
      "useContext",
      "useEffect",
      "useLayoutEffect",
      "useRef",
      "useState",
      "useSyncExternalStore",
    ],
    "react-native": [
      "AccessibilityInfo",
      "ActivityIndicator",
      "Animated",
      "Platform",
      "Pressable",
      "Text",
      "TextInputProps",
      "TextProps",
      "TextStyle",
      "View",
      "ViewStyle",
      "useWindowDimensions",
    ],
    "client/box-state.ts": ["BoxSign"],
    "client/claude-view.ts": ["Mark", "badgeView"],
    "client/colors.ts": [
      "ButtonKind",
      "CardLines",
      "Tone",
      "buttonColors",
      "cardLineColor",
      "dotColor",
      "faintLineColor",
      "markColors",
      "meterColor",
      "mutedTextColor",
      "openCardEdge",
      "pillColors",
      "quietTextColor",
      "rowLineColor",
      "segmentTrack",
      "selectionColors",
      "stateWordColor",
      "strongerColors",
      "switchColors",
      "themeLineColor",
    ],
    "client/edges.ts": ["CORNERS", "cardDivider", "cardEdge"],
    "client/list-room.ts": ["ButtonWords", "buttonRoom"],
    "client/list.tsx": ["RowAction"],
    "client/motion.ts": ["glideFrom", "motionEasing", "partLook"],
    "client/paseo-rows.tsx": ["SettingsRow"],
    "client/resources-view.ts": ["Bar", "Figure"],
    "client/settings-store.ts": ["useVaultSettings"],
    "client/shapes.ts": [
      "ACCOUNT_MARK",
      "BARS",
      "BUTTON",
      "BUTTON_HEIGHT",
      "ButtonSize",
      "CARD_RADIUS",
      "ControlSizing",
      "MORE_BLEED",
      "MORE_CHEVRON",
      "MORE_GAP",
      "MORE_LINE",
      "PHONE_MAX",
      "PILL_TRACK",
      "PROJECT_MARK",
      "Placed",
      "ROW",
      "ROW_PADDING",
      "SMALL_RADIUS",
      "SPACE",
      "SWITCH",
      "TARGET",
      "controlSizing",
      "missingPadding",
      "moreLabel",
    ],
    "client/soft.tsx": ["SoftPart"],
    "client/type-scale.ts": [
      "TextLine",
      "TextSize",
      "TypeScale",
      "WEIGHTS",
      "Weight",
      "fieldOf",
      "fieldStyleOf",
      "textOf",
      "typeScale",
    ],
    "client/ui-texts.ts": [
      "DIALOG_TEXTS",
      "DISCLOSURE_TEXTS",
      "LIST_TEXTS",
      "PillWord",
      "SAVE_TEXTS",
      "SUMMARY_TEXTS",
      "spokenLine",
      "titleCase",
    ],
    "client/visuals.tsx": [
      "AccountMark",
      "AttentionCard",
      "BoxDot",
      "Button",
      "Fact",
      "IconButton",
      "LearnMore",
      "ProjectMark",
      "Prose",
      "StateDot",
      "StatusPill",
      "TickBox",
      "Toggle",
      "ToneIcon",
      "WordSlot",
      "useCardLines",
      "useControlSizing",
    ],
    "client/words.tsx": ["Grow", "Words", "grow"],
    "shared/first-by.ts": ["firstBy"],
    "shared/settings.ts": ["Settings", "UNTRUSTED_KEY"],
  },
  state: {
    "shared/queue-rpc.ts": [
      "QUEUE_PUSH_KIND",
      "QueueAnswer",
      "QueueRead",
      "QueueSetting",
      "QueueStep",
      "queueChangeRpc",
      "queueRpc",
      "queueSettingsRpc",
    ],
    "shared/box-settings.ts": ["BoxSettings", "DEFAULT_BOX_SETTINGS", "boxSettingsDefinition"],
    "@getpaseo/plugin": ["defineSettings"],
    "@getpaseo/plugin/client": [
      "PluginClientContext",
      "ProjectRef",
      "SettingsState",
      "getPaseoClient",
      "useProjects",
      "useRpc",
      "useSettings",
    ],
    "@getpaseo/plugin/client/ui": ["useToast"],
    "@tanstack/react-query": [
      "QueryClient",
      "QueryKey",
      "UseQueryResult",
      "notifyManager",
      "QueryObserverResult",
      "useQueries",
      "useQuery",
      "useQueryClient",
    ],
    react: ["createContext", "useCallback", "useContext", "useEffect", "useRef", "useState", "useSyncExternalStore"],
    "shared/box-updates.ts": ["BoxNotUpdatable", "BoxUpdateFailure", "BoxUpdateInput", "BoxUpdatesView"],
    zod: ["z"],
    "client/box-state.ts": ["Pending", "boxListRead"],
    "client/boxes-texts.ts": ["BOX_TEXTS"],
    "client/box-ports-view.ts": ["asksPorts", "withServers"],
    "client/box-programs-view.ts": ["asksHolds", "withHolds"],
    "client/box-ports-read.ts": ["useServers"],
    "shared/box-programs.ts": ["BoxHolds"],
    "client/boxes-view.ts": [
      "BoxRow",
      "NO_TAB_STATE",
      "POLL_FAST_MS",
      "POLL_MS",
      "ProjectPart",
      "TabProject",
      "TabState",
      "pollMs",
    ],
    "client/clock.ts": ["clock", "date"],
    "client/collapsed.ts": ["collapsedSchema"],
    "client/count.ts": ["count", "listOf"],
    "client/list.tsx": ["HeadAction", "RowLine"],
    "client/setup-view.ts": ["NOTHING_SENT", "SetupSent"],
    "client/sign-in-away.ts": ["isPutAway", "signInPutAwaySchema", "withPutAway"],
    "client/sign-in-view.ts": ["SignInStep", "signInStep"],
    "client/ui-texts.ts": ["PillWord", "SUMMARY_TEXTS"],
    "client/colors.ts": ["Tone"],
    "client/connection-state.ts": ["listFor", "listedServices"],
    "client/connections-texts.ts": ["CONNECTION_TEXTS"],
    "client/draft.ts": ["applyDraft", "toDraft"],
    "client/keys.ts": [
      "BOXES_KEY",
      "CATALOG_KEY",
      "CLAUDE_STATUS_KEY",
      "CONNECTION_TEST_KEY",
      "QUEUE_KEY",
      "RESOURCES_KEY",
      "SB_AGENT_SCHEDULES_KEY",
      "SB_JOB_KEY",
      "SB_LISTENER_KEY",
      "SB_LISTS_KEY",
      "SB_PAIR_NOTES_KEY",
      "SB_THREADS_KEY",
      "SB_TOKEN_KEY",
      "SETUP_KEY",
      "boxPortsKey",
      "boxProgramsKey",
      "hostProjectsKey",
      "resourcesKey",
      "sbInstructionsKey",
      "signInKey",
    ],
    "client/nav.tsx": [
      "DEVICE_TEXTS",
      "DeviceDocument",
      "DeviceKey",
      "DeviceValue",
      "deviceSettings",
      "deviceValue",
      "deviceWriteStep",
      "heldChange",
      "withDeviceValue",
    ],
    "client/read-again.ts": ["STAYS_UNREAD"],
    "client/resources-view.ts": ["AppHost", "HostRead", "ShownHost", "resourcesPace", "withAnswer"],
    "client/sb-job-reads.ts": ["JobRead", "useJobStatus"],
    "client/sb-messages-view.ts": ["MessagesReads", "listenerPollMs", "serviceNames"],
    "client/known.ts": ["Known", "KnownState", "loaded"],
    "client/sb-phase.ts": ["PHASE_TEXTS", "PhaseRoute", "phaseView", "statusPollMs"],
    "client/sb-route-reads.ts": ["known", "latest", "notesRead", "settled", "useListenerStatus", "usePairNotes"],
    "client/sb-routes.ts": ["ListenerStatus"],
    "client/sb-threads-view.ts": ["threadsRead"],
    "client/service-list.ts": ["listNow", "useCatalog"],
    "client/services.ts": ["useServices"],
    "client/settings-store.ts": ["useDeviceSetting", "useSettingsUpdater", "useVaultSettings"],
    "client/settings-update.ts": ["Updatable", "logFailure", "resetOffered", "updateDocument"],
    "shared/assignment.ts": ["bundleGroups", "isBundleEntry"],
    "shared/box-actions.ts": ["BoxAction", "BoxJob", "BoxJobAction", "Forceable"],
    "shared/box-groups.ts": ["GROUP_ID_PATTERN", "OTHER_SECTION"],
    "shared/boxes.ts": ["Box", "boxNameOf", "boxesForProjects"],
    "shared/capped.ts": ["cappedArray", "cappedRecord"],
    "shared/claude-model.ts": [
      "AccountState",
      "CheckError",
      "Reading",
      "Recommendation",
      "failedCheck",
      "hasRoom",
      "historyOf",
      "modelState",
      "recommend",
      "stateFor",
    ],
    "shared/claude-rpc.ts": ["ClaudeStatus", "claudeStatusRpc"],
    "shared/claude-settings.ts": ["AccountOrder", "ClaudeAccount", "ClaudeSettings", "gatewayUrlProblem"],
    "shared/claude-texts.ts": ["NO_GATEWAY", "checkErrorText", "limitNotice", "notChecked"],
    "shared/one-line.ts": ["messageOf"],
    "shared/resources.ts": ["Resources"],
    "shared/rpc.ts": [
      "BoxesResult",
      "CONNECT_FIELDS",
      "CatalogFailure",
      "CatalogResult",
      "CatalogService",
      "ConnectField",
      "ConnectionTestResult",
      "CredentialsStatus",
      "EnteredConnection",
      "MAX_CATALOG",
      "ProxyCaStatus",
      "TestCause",
      "boxPortsRpc",
      "boxProgramsRpc",
      "boxesRpc",
      "catalogRpc",
      "connectedSubscription",
      "resourcesRpc",
      "setupRpc",
    ],
    "shared/settings.ts": [
      "Changed",
      "DEFAULT_SETTINGS",
      "Settings",
      "assignedServices",
      "connectAddress",
      "connectionProblems",
      "infisicalUrlProblem",
      "isPlainHttp",
      "proxyUrlProblem",
      "settingsDefinition",
      "testProblems",
      "vaultUse",
    ],
    "shared/sign-in.ts": ["signInRpc"],
    "shared/switchboard/rpc.ts": [
      "JobState",
      "JobStatus",
      "Lists",
      "PORT_RETRY_MS",
      "PairNotes",
      "SCHEDULE_PUSH_KIND",
      "ThreadRow",
      "agentSchedulesRpc",
      "bindRetried",
      "deleteAgentScheduleRpc",
      "instructionsRpc",
      "jobStatusRpc",
      "listenerStatusRpc",
      "listsRpc",
      "pairNotesRpc",
      "threadsRpc",
      "tokenStatusRpc",
    ],
    "shared/switchboard/settings.ts": [
      "MessagesChange",
      "NOT_HERE",
      "NotHere",
      "PairIndex",
      "PairRule",
      "Refusal",
      "Settings",
      "sameProjectAllowed",
    ],
    "client/hosts.ts": ["ANSWER_MS", "inTime", "resourcesOf"],
  },
  screens: {
    "shared/queue-status.ts": ["Cause", "EntryStatus", "QUEUE_LIMITS", "QueueStatus", "Standstill", "WaitReason"],
    "shared/queue-settings.ts": ["QUEUE_CHATS", "QUEUE_MEMORY_GB"],
    "shared/queue-rpc.ts": ["QueueAnswer", "QueueRead", "QueueRefusal", "QueueSetting", "QueueStep", "queueTextRpc"],
    "shared/queue-order.ts": ["LineWaits", "behind", "movedTo", "takenOut"],
    "@getpaseo/plugin": ["PluginTheme"],
    "@getpaseo/plugin/client": [
      "PluginClientContext",
      "PluginScreenProps",
      "PluginSidebarItemProps",
      "PluginSurfaceProps",
      "PluginWorkspacePanelProps",
      "ProjectRef",
      "openExternalUrl",
      "useHosts",
      "useProject",
      "useProjects",
      "useRpc",
      "useSettings",
      "useWorkspace",
    ],
    "@getpaseo/plugin/client/ui": [
      "ExternalLink",
      "HtmlFrame",
      "HtmlFrameHandle",
      "Icon",
      "ScrollView",
      "SidebarRow",
      "copyText",
      "useToast",
    ],
    "@tanstack/react-query": ["useQuery", "useQueryClient"],
    react: [
      "Children",
      "Component",
      "Fragment",
      "ReactElement",
      "ReactNode",
      "Ref",
      "RefObject",
      "isValidElement",
      "useCallback",
      "useEffect",
      "useMemo",
      "useRef",
      "useState",
    ],
    "react-native": ["Pressable", "ScrollView", "View", "ViewStyle"],
    "shared/box-updates.ts": [
      "BoxNotUpdatable",
      "BoxUpdateAnswer",
      "BoxUpdateFailure",
      "BoxUpdateInput",
      "BoxUpdatesView",
      "WEEKLY_AFTER_START_MS",
      "WEEKLY_HOUR",
      "WeeklyLast",
    ],
    zod: ["z"],
    "client/assigned-services-view.ts": [
      "AssignedView",
      "ServiceChange",
      "USE_INSTEAD",
      "assignedView",
      "changeDefaultServices",
      "changeProjectServices",
      "changeServices",
      "chosenLine",
    ],
    "client/assigned-services.tsx": ["Framed", "serviceRows", "useAssigned"],
    "client/box-files-transfer.ts": [
      "DOWNLOADS_MAX",
      "DroppedEntry",
      "EachEnded",
      "Going",
      "Marked",
      "PickedFile",
      "Reading",
      "TransferCalls",
      "Tree",
      "alreadyThere",
      "doEach",
      "downloadEach",
      "dropZone",
      "joined",
      "keyOf",
      "leavesOf",
      "pickFiles",
      "pickFolder",
      "readDropped",
      "saveFile",
      "uploadEach",
      "uploadTree",
    ],
    "client/box-files-screen.tsx": ["BoxFiles", "FilesPage"],
    "client/box-files-view.ts": [
      "At",
      "Carried",
      "EntryRow",
      "FILES_TEXTS",
      "FILE_LIMIT_OPTIONS",
      "NameTexts",
      "OutcomeOf",
      "REFUSAL_TEXTS",
      "SaidRow",
      "Target",
      "above",
      "archiveName",
      "beginAt",
      "boxAgainMs",
      "boxToShow",
      "carriedRenamed",
      "carriedTo",
      "doingText",
      "downloadName",
      "eachText",
      "fileLimitIn",
      "folderName",
      "folderView",
      "into",
      "isSame",
      "isWithin",
      "markedAt",
      "markedDownload",
      "missedText",
      "nameRefusal",
      "namesText",
      "outcomeKey",
      "packText",
      "pathText",
      "placesView",
      "removeText",
      "renamedIn",
      "replaced",
      "shown",
      "sizeText",
      "topsOf",
      "treeText",
    ],
    "client/box-groups-dialogs.ts": [
      "MoveChoice",
      "clearGroupsDialog",
      "draftsOver",
      "editGroupsDialog",
      "groupDrafts",
      "moveCheck",
      "moveDialog",
      "saveCheck",
      "writeGroups",
    ],
    "client/box-idle-view.ts": ["IDLE_OPTIONS", "idleHoursIn", "idleLine", "idleStoppedText", "withKeepRunning"],
    "client/git-identity-view.ts": ["GIT_KEYS", "chosenGit", "gitEntry", "gitHint"],
    "client/git-identity.tsx": ["GitIdentityModal"],
    "shared/git-identity.ts": ["ChosenGit", "GitKey", "GitProblem", "gitProblem"],
    "client/box-kept.ts": ["ProjectPart", "keep", "nextId", "projectWrite", "useBoxKept", "useProjectWriting"],
    "client/box-languages-view.ts": [
      "MissingLanguages",
      "afterLoads",
      "asksLanguages",
      "lackedOf",
      "languageFacts",
      "languageLoads",
      "languagesHint",
      "missingLanguages",
      "missingText",
      "rowsOfLanguages",
      "withLanguages",
      "withPicked",
    ],
    "client/box-languages.tsx": ["LanguageOffer", "LanguagesModal", "useBuildLanguages"],
    "client/box-memory-view.ts": [
      "memoryChoices",
      "memoryDialog",
      "memoryLine",
      "ranOutLately",
      "ranOutLine",
      "withOwnMemory",
    ],
    "client/box-memory.tsx": ["MemoryModal"],
    "client/box-programs-read.ts": ["useHolds", "useOpenedRow"],
    "client/box-programs-view.ts": ["programsLine"],
    "client/box-ports-view.ts": ["RowFact", "otherDevicesDialog", "previewFacts", "tailnetPorts"],
    "client/box-settings-read.ts": ["useBoxSettings"],
    "client/box-settings.tsx": ["BoxSettingsSection"],
    "client/box-list.ts": ["boxSent", "useBoxList"],
    "client/box-state.ts": [
      "BoxSign",
      "BoxUpdate",
      "BoxesRead",
      "Dot",
      "Pending",
      "boxCounts",
      "boxLine",
      "boxListRead",
      "boxListState",
      "boxNoNetwork",
      "boxRuns",
      "boxStateFact",
      "boxStates",
      "imageWorkSince",
      "jobEnded",
      "runHoldsUp",
      "runMoves",
      "runUnderWay",
      "signsOf",
      "underWayNames",
      "updatesMove",
      "updatesOnHold",
      "updatesRead",
    ],
    "client/box-mode-texts.ts": ["BOX_MODE_TEXTS"],
    "client/box-mode-view.ts": [
      "CommandDialog",
      "GuideButton",
      "GuideRow",
      "boxModeDialog",
      "boxModeGuide",
      "boxModeRow",
      "chooseView",
      "foldersDialog",
      "foldersFilled",
      "settingUpNow",
      "turnOffDialog",
      "unitOf",
    ],
    "shared/box-mode-commands.ts": [
      "BoxModeFolders",
      "BoxModePlace",
      "FolderProblem",
      "GUARD_OFF_COMMAND",
      "GUARD_ON_COMMAND",
      "OwnFolders",
      "TypedFolders",
      "folderProblem",
      "foldersCommand",
      "forgetFoldersCommand",
      "handOverCommand",
      "readFolders",
      "takeBackCommand",
      "within",
    ],
    "client/box-work.tsx": ["BoxWork", "useBoxWork"],
    "client/boxes-texts.ts": ["BOX_TEXTS", "BUILD_TAKES", "CallRefusalReason", "IMAGE_UNSURE", "UpdateRefusalReason"],
    "client/boxes-view.ts": [
      "ALL_BOXES",
      "BoxRow",
      "BoxSection",
      "CallRefusal",
      "ClaudeProjectView",
      "ConfirmDialog",
      "FilesAfter",
      "GroupsState",
      "NextImage",
      "NO_TAB_STATE",
      "PreviewLink",
      "RowAct",
      "RowButton",
      "RowNotice",
      "RunRow",
      "SaidRow",
      "TabProject",
      "TabRequest",
      "TabState",
      "boxesView",
      "called",
      "claudeProjectView",
      "claudeProjectViews",
      "createDialog",
      "deleteDialog",
      "dialogShown",
      "duringImageWork",
      "forceDialog",
      "forceUpdateDialog",
      "giveDialog",
      "nextImage",
      "openPreview",
      "refusalOf",
      "sentNow",
      "setUpDialog",
      "takeBackDialog",
      "unreadSettingsHint",
      "updateDialog",
      "vaultView",
      "weeklyHint",
      "withoutTaken",
    ],
    "client/bundle-picker-view.ts": [
      "MAX_PREFER_ROWS",
      "OwnListLoss",
      "PickerCard",
      "followDefaults",
      "names",
      "ownListLoss",
      "pickerView",
      "serviceLines",
    ],
    "client/claude-account.ts": ["Standing", "accountJudge", "gatewaySet", "recommendation"],
    "client/claude-status.ts": ["useClaudeStatus"],
    "client/claude-view.ts": [
      "ADD_ROW",
      "AT_THE_LIMIT_INFO",
      "AccountRow",
      "AccountView",
      "FIELDS",
      "FIRST_ACCOUNT",
      "GATEWAY_INFO",
      "Mark",
      "MeterView",
      "PROJECTS_INFO",
      "PanelRow",
      "RESET_ACCOUNTS",
      "Typed",
      "accountEdit",
      "accountMark",
      "accountOptions",
      "accountRows",
      "accountViews",
      "accountsInfo",
      "checkedLine",
      "claudeTile",
      "gatewayEdit",
      "gatewayView",
      "lastSwitches",
      "panelRows",
      "projectRows",
      "recommendationView",
      "removeAccountDialog",
      "switchLine",
      "typedDone",
      "usageProblem",
      "usageSwitch",
      "usedNote",
      "waitingLine",
    ],
    "client/clock.ts": ["clock", "date", "dayClock", "deviceZone", "sameMinute", "timeOfDay", "utcDay", "yearClock"],
    "client/collapsed.ts": ["collapsedIn", "setCollapsed"],
    "client/colors.ts": [
      "ButtonKind",
      "CardLines",
      "Tone",
      "accountLineColor",
      "mapLineColors",
      "meterColor",
      "mutedTextColor",
      "quietTextColor",
      "routeLineColor",
    ],
    "client/connection-state.ts": [
      "Addresses",
      "CONNECT_ROWS",
      "ConnectRow",
      "ConnectRowView",
      "ConnectSteps",
      "ConnectTrouble",
      "ConnectionState",
      "CredentialFiles",
      "NOT_READ",
      "PairFilled",
      "PairSource",
      "StatusDoes",
      "StatusRowView",
      "TypedPair",
      "asksToConnect",
      "awayText",
      "behaviorLine",
      "connect",
      "connectLacks",
      "connectRow",
      "connectionState",
      "dayOf",
      "forgetTest",
      "hostOf",
      "listFor",
      "listedServices",
      "pairSource",
      "savedProblem",
      "proxyCaLine",
      "statusRow",
      "testBegins",
      "testFailed",
      "testPassed",
      "unanswered",
      "withFiles",
    ],
    "client/connection-test.tsx": ["useConnectionTest", "useEnteredTest"],
    "client/connections-change.ts": [
      "At",
      "ChangeInputs",
      "Connection",
      "Deciding",
      "Making",
      "Write",
      "connectionKey",
      "deciding",
      "partOf",
    ],
    "client/connections-changing.tsx": ["Changing", "useChanging"],
    "client/connections-choice.ts": ["choiceView"],
    "client/connections-focus.ts": [
      "FocusState",
      "FocusView",
      "Group",
      "KINDS",
      "Left",
      "Link",
      "Middle",
      "Pick",
      "PickSection",
      "Thing",
      "asLeft",
      "chose",
      "failing",
      "focusView",
      "leave",
      "reasonOf",
    ],
    "client/connections-frame.tsx": ["CurvesFrame"],
    "client/connections-list.ts": ["RoutePill", "noticesOf"],
    "client/connections-model.ts": [
      "ConnectionsModel",
      "ModelAccount",
      "ModelEntry",
      "ModelProject",
      "ModelRoute",
      "ProjectsKey",
      "ProjectsOf",
      "connectionsModel",
      "modelRoutes",
      "projectIndex",
    ],
    "client/connections-picks.tsx": ["BackLine", "Picks"],
    "client/connections-picture.tsx": ["Change", "Picture"],
    "client/connections-place.ts": ["Curve", "Division", "End", "Place", "Stream", "curves", "division", "kept", "up"],
    "client/connections-sheet-reads.ts": ["useSbLists", "useSheetReads"],
    "client/connections-sheet-view.ts": [
      "Lost",
      "RouteDetail",
      "ScheduleLine",
      "SheetView",
      "Tick",
      "addServiceWorded",
      "agentOptions",
      "approvedSays",
      "askedAbout",
      "currentSays",
      "defaultAgent",
      "idLabel",
      "limitValue",
      "limitsSay",
      "messagesSays",
      "removeWaits",
      "removedLines",
      "routeTerms",
      "schedulesSays",
      "sheetView",
      "tickPress",
      "toldSays",
    ],
    "client/connections-spots.ts": ["Mark", "useFromTop", "useKeptInSight", "useSpots"],
    "client/connections-texts.ts": ["CONNECTION_TEXTS", "leading", "sentence", "thought"],
    "client/connections-undo.ts": ["tracked"],
    "client/copy.ts": ["useCopy"],
    "client/count.ts": ["count", "listOf"],
    "client/credentials.tsx": [
      "CREDENTIALS_KEY",
      "ConnectForm",
      "CredentialsPart",
      "Opened",
      "Pair",
      "SETTING_TEXTS",
      "SettingRow",
      "storedAtText",
      "useCredentialStatus",
      "usePair",
    ],
    "client/dialog-write.ts": ["useDialogWrite"],
    "client/edges.ts": ["CORNERS", "cardEdge", "openEdge"],
    "client/draft.ts": [
      "Draft",
      "DraftState",
      "Field",
      "KeptDraft",
      "afterDiscard",
      "afterSave",
      "applyDraft",
      "changedFields",
      "keptOf",
      "moreIsWrong",
      "parseGitUrls",
      "restoreDraft",
      "toDraft",
      "withEdit",
    ],
    "client/host-projects.ts": ["useProjectsOf"],
    "client/hosts.ts": ["inTime", "openBoxesOf"],
    "client/keys.ts": [
      "BOXES_KEY",
      "BOX_FILES_KEY",
      "BOX_MODE_PLACE_KEY",
      "BOX_SNAPSHOTS_KEY",
      "CATALOG_KEY",
      "CLAUDE_STATUS_KEY",
      "CONNECTION_TEST_KEY",
      "QUEUE_KEY",
      "RESOURCES_KEY",
      "SB_JOB_KEY",
      "SB_LISTENER_KEY",
      "SB_PAIR_NOTES_KEY",
      "SB_SCHEDULES_KEY",
      "SB_THREADS_KEY",
      "SB_THREADS_THERE_KEY",
      "SETUP_KEY",
      "STATUS_KEY",
      "boxFolderKey",
      "boxPlacesKey",
      "boxSnapshotsKey",
      "queueTextKey",
      "statusKey",
    ],
    "client/known.ts": ["Known", "KnownState", "loaded"],
    "client/list.tsx": [
      "HeadAction",
      "HeadInfo",
      "InfoSection",
      "LeadTone",
      "List",
      "ListRow",
      "MoreRows",
      "OVER_ROW",
      "PlaceButton",
      "PlaceList",
      "ReadingSection",
      "RowAction",
      "RowCross",
      "RowLead",
      "RowLine",
      "RowMore",
      "RowNote",
      "RowOpened",
      "Section",
      "underText",
    ],
    "client/nav.tsx": [
      "BOX_MODE_ICON",
      "BOX_MODE_SCREEN",
      "CONNECTIONS_ICON",
      "CONNECTIONS_SCREEN",
      "ChosenTab",
      "DRAWN_ANEW_MS",
      "Nav",
      "NavProvider",
      "RESOURCES_ICON",
      "RESOURCES_SCREEN",
      "SETTINGS_TABS",
      "SettingsTab",
      "TabId",
      "isPage",
      "navOf",
      "settingsTabs",
      "tabTitle",
      "threadsHostsWith",
      "useChosenTab",
      "useHostOpen",
      "useNav",
    ],
    "client/infisical-address.ts": ["ProjectAddress", "infisicalPage", "openInfisical", "projectAddress"],
    "client/order-dialog.tsx": ["OrderDialog"],
    "client/order-view.ts": [
      "CHANGE_ORDER",
      "HomeRow",
      "ORDER_FULL",
      "ORDER_LEFT_OUT",
      "ORDER_TEXT",
      "OrderItem",
      "SET_OWN_ORDER",
      "USE_ORDER_FOR_ALL",
      "movedBy",
      "movedRow",
      "orderDialog",
      "orderItems",
      "orderLine",
      "orderOffered",
      "orderPress",
      "orderRow",
      "projectHomes",
      "projectsOn",
    ],
    "client/overview-view.ts": [
      "HOST_CHECKING",
      "HOST_UNCHECKED",
      "HostVerdict",
      "OVERVIEW_TEXTS",
      "OverviewPart",
      "OverviewRow",
      "READING_PART",
      "boxesPart",
      "hostVerdict",
      "overviewRows",
      "unreadSettings",
      "vaultPart",
    ],
    "client/overview.tsx": ["useOverview"],
    "client/paseo-rows.tsx": ["SettingsInput", "SettingsRow", "SettingsSelect", "SettingsSwitch"],
    "client/project-account.tsx": ["ProjectAccount", "ProjectOrder", "useWayBack"],
    "client/project-messages.tsx": ["MessagesDocuments", "ProjectLeft", "useProjectMessages"],
    "client/project-services.tsx": ["ProjectServicesEditor", "ProjectsSection"],
    "client/project-sheet-view.ts": [
      "BoxShare",
      "SheetPart",
      "accountSays",
      "boxNote",
      "boxSays",
      "boxShares",
      "moreSays",
      "noticesOf",
      "servicesSay",
    ],
    "client/project-sheet.tsx": ["ProjectSheet", "ProjectSheetHere", "useProjectSheet"],
    "client/proxy-ca.tsx": ["PROXY_CA_KEY", "useProxyCaRows"],
    "client/queue-about.tsx": ["useAbout"],
    "client/queue-dialogs.tsx": ["Asking", "QueueDialog"],
    "client/queue-read.ts": ["useQueue", "useQueueAsItIs"],
    "client/queue-settings.tsx": ["Choices", "QueueSettingsSection", "SetUpSection", "claudeLists"],
    "client/queue-texts.ts": ["QUEUE_TEXTS", "numberSign"],
    "client/queue-view.ts": [
      "EntryPress",
      "EntryView",
      "Names",
      "Said",
      "StatusPress",
      "Typed",
      "addStep",
      "closedViews",
      "dialogSaid",
      "editStep",
      "entrySaid",
      "entryView",
      "firstSteps",
      "locked",
      "moveView",
      "nameOf",
      "nextOf",
      "queuePart",
      "removeFacts",
      "saidHolds",
      "setsUp",
      "settingSaid",
      "skipText",
      "startOf",
      "startOptions",
      "statusSaid",
      "statusView",
      "tooLong",
      "turnOnView",
      "unreadIn",
      "whole",
      "withoutChat",
    ],
    "client/read-again.ts": [
      "ReadAgainView",
      "readAgain",
      "readAgainHead",
      "readCatalogAnew",
      "showAnew",
      "useReadAgain",
    ],
    "client/remove-row.tsx": ["RemoveDialog", "RemoveRow"],
    "client/removed-projects.ts": ["goneProjects", "removedProjectsView"],
    "client/resources-picture.tsx": ["ResourcesPicture"],
    "client/resources-read.ts": ["useHostsTried", "useResources"],
    "client/resources-texts.ts": ["RESOURCES_TEXTS"],
    "client/resources-view.ts": [
      "ALL_HOSTS",
      "BARS",
      "BAR_MS",
      "BoxView",
      "Figure",
      "ResourcesPlace",
      "ResourcesView",
      "boxTitles",
      "firstRead",
      "hostLine",
      "hostsView",
      "inSides",
      "resourcesGlance",
      "resourcesPlace",
      "resourcesView",
    ],
    "client/sb-job-reads.ts": ["JobRead", "useJobStatus"],
    "client/sb-messages-edits.ts": [
      "Draft",
      "LISTENER_FIELDS",
      "ListenerField",
      "SET_FIELDS",
      "TurnOnField",
      "TurnOnForm",
      "TurnOnRefusal",
      "afterDiscard",
      "changedFields",
      "keepTyped",
      "needsTurnOnForm",
      "newSecret",
      "offeredPort",
      "problemOf",
      "saveDraft",
      "saveTyped",
      "secretStored",
      "setProblems",
      "shownText",
      "switchJob",
      "switchMessages",
      "turnOnMessages",
      "turnOnProblems",
      "typedOn",
      "whyNotStored",
      "withEdit",
      "withOffer",
    ],
    "client/sb-messages-reads.ts": ["MESSAGES_KEYS", "useMessagesReads"],
    "client/sb-messages-view.ts": [
      "JobAction",
      "MESSAGES_TEXTS",
      "MessagesReads",
      "NeedDoes",
      "NeedRow",
      "SbTile",
      "TokenStatus",
      "besideForm",
      "messagesSwitchView",
      "messagesTile",
      "needRows",
      "nextNeed",
      "noServices",
      "runsTile",
      "settingsLine",
      "tokenView",
      "turnOnLine",
      "unreadTiles",
      "wholeJobView",
    ],
    "client/sb-phase.ts": [
      "PHASE_TEXTS",
      "PhaseKey",
      "PhaseView",
      "lockedText",
      "notHereRefusal",
      "phaseView",
      "phaseWorded",
      "wordedRefusal",
    ],
    "client/sb-route-reads.ts": ["known", "latest", "notesRead", "useListenerStatus", "usePairNotes"],
    "client/sb-routes.ts": [
      "ListenerStatus",
      "ROUTE_LOOKS",
      "ROUTE_TEXTS",
      "RouteState",
      "lacksService",
      "listenerFit",
      "listenerLine",
      "listenerTrouble",
      "routeRules",
      "routes",
      "uncheckedBy",
    ],
    "client/sb-runs-view.ts": [
      "LookRow",
      "RUNS_TEXTS",
      "RunRow",
      "ScheduleList",
      "agoText",
      "dotsHeld",
      "doubtsFirst",
      "runsDoc",
      "runsView",
      "scheduleDoubt",
      "scheduleEnabled",
      "scheduleWaiting",
      "unlistedIds",
    ],
    "client/sb-threads-place.ts": ["THREADS_ICON", "THREADS_SCREEN"],
    "client/sb-threads-view.ts": [
      "THREADS_TEXTS",
      "ThreadLine",
      "openThread",
      "threadLegend",
      "threadsCard",
      "threadsRead",
      "threadsView",
    ],
    "client/sb-secret.tsx": ["SecretMaker"],
    "client/service-list.ts": ["askAgainMs", "useCatalog"],
    "client/services.ts": ["useServices"],
    "client/session-in-use.ts": ["Said", "useRowPresses", "useSessionInUse"],
    "client/settings-store.ts": ["useDeviceSetting", "useSettingsUpdater", "useVaultSettings"],
    "client/settings-update.ts": [
      "ResetOffer",
      "SETTINGS_TEXTS",
      "Updatable",
      "resetAndSay",
      "resetDocument",
      "resetOffered",
      "updateChanged",
    ],
    "client/setup-read.ts": ["useSetup"],
    "client/setup-section.tsx": ["SetupSection"],
    "client/setup-view.ts": [
      "PutAway",
      "SETUP_GUIDE_URL",
      "SetupButton",
      "SetupDoes",
      "SetupRequest",
      "SetupSent",
      "SetupView",
      "agentToolsDialog",
      "boxModeLine",
      "imageBuildDialog",
      "openDocs",
      "setupLeads",
      "setupView",
    ],
    "client/sign-in-view.ts": ["SignInCommand", "SignInStep"],
    "client/sign-in.ts": ["useSignIn"],
    "client/shapes.ts": ["DIALOG_NAMES", "ROW_PADDING", "SPACE"],
    "client/snapshots-view.ts": [
      "SNAPSHOTS_TEXTS",
      "SNAPSHOT_REFUSAL_TEXTS",
      "SNAPSHOT_SPACES",
      "SnapshotRow",
      "SnapshotsShown",
      "endedText",
      "missedText",
      "nothingText",
      "restoreGroups",
      "snapshotsPace",
      "snapshotsView",
    ],
    "client/soft.tsx": ["SoftPart", "useReduceMotion"],
    "client/tab-projects.ts": ["ProjectRefs", "useTabProjects"],
    "client/ui-texts.ts": [
      "DIALOG_TEXTS",
      "DISCLOSURE_TEXTS",
      "LIST_TEXTS",
      "PillWord",
      "RAN_OUT",
      "SAVE_TEXTS",
      "SUMMARY_TEXTS",
      "TAB_FAILED_TEXTS",
      "asSentence",
      "asWritten",
      "headCount",
      "quoted",
      "sentences",
      "titleCase",
    ],
    "client/use-figure.tsx": ["Figures"],
    "client/visuals.tsx": [
      "AccountMark",
      "AccountPiece",
      "AttentionCard",
      "BoxDot",
      "Button",
      "Choice",
      "Dialog",
      "DialogButtons",
      "DialogDone",
      "DialogPage",
      "DialogFacts",
      "DialogText",
      "Fact",
      "Facts",
      "Labelled",
      "LearnMore",
      "Meter",
      "Notice",
      "Page",
      "ProjectMark",
      "ProjectName",
      "Prose",
      "SaveLine",
      "Segment",
      "Segments",
      "StateDot",
      "StatusPill",
      "TickBox",
      "Toggle",
      "ToneIcon",
      "usePhone",
      "usePressHeight",
    ],
    "client/words.tsx": ["Field", "SearchField", "Words", "grow"],
    "shared/assignment.ts": [
      "AddServiceProblem",
      "BundleGroup",
      "Catalog",
      "CatalogIndex",
      "Expansion",
      "LeftOut",
      "NOT_GRANTED",
      "SwitchOnClash",
      "addSingleService",
      "bundleEntry",
      "bundleGroups",
      "bundleOf",
      "bundleState",
      "catalogIndex",
      "changeProjectList",
      "describeAssignment",
      "describeLeftOut",
      "describeSwitchOnClash",
      "entryLabel",
      "expandEntries",
      "isBundleEntry",
      "preferService",
      "setSingleService",
      "setWholeBundle",
      "stillAssigned",
      "switchServiceOn",
    ],
    "shared/box-actions.ts": [
      "BOX_NAME_TAKEN",
      "BOX_STILL_THERE",
      "BUILD_FAILED",
      "BUILD_NOT_ALLOWED",
      "BoxAction",
      "BoxActionAnswer",
      "BoxActionInput",
      "BoxJob",
      "BoxJobAction",
      "FILES_IN_CHANGE",
      "FILES_OF_OTHERS",
      "FORCEABLE",
      "Forceable",
      "HOME_CHOICES",
      "HomeChoice",
      "KEPT_WITHOUT_RECORD",
      "LANGUAGES_BUILD_FAILED",
      "LANGUAGES_UNREAD",
      "LINKED_FILES",
      "OTHER_PROJECTS_DATA",
      "OWN_BUILD_FAILED",
      "OWN_CONTAINERFILE_INVALID",
      "OWN_RULES_INVALID",
      "PODMAN_STEP_REFUSED",
      "PREVIEW_PORT_TAKEN",
      "SHARED_HISTORY_NAME",
      "STANDARD_ARG",
      "STOPPED_WITH_PLUGIN",
      "WORKTREES_IN_PROJECT",
      "boxActionPlan",
    ],
    "shared/box-files.ts": [
      "FILES_LISTED_MAX",
      "FILE_LIMITS_MB",
      "FILE_MAX_BYTES",
      "FILE_PART_BYTES",
      "FileEntry",
      "FileKind",
      "FileLimitMb",
      "FilePlace",
      "FileRefusal",
      "NotWhole",
      "TREE_MAX",
      "canBeBelow",
      "fileChangeRpc",
      "fileEntriesRpc",
      "fileListRpc",
      "filePlacesRpc",
      "filePutRpc",
      "fileReadRpc",
      "fileThereRpc",
      "fileWriteRpc",
      "isNewName",
      "mbBytes",
    ],
    "shared/box-image.ts": ["BoxImageLine", "IMAGE_BUILD_TIMEOUT_MS", "IMAGE_BUILD_USUALLY", "ImageJobFailure"],
    "shared/box-idle.ts": ["DEFAULT_IDLE_HOURS", "IDLE_HOURS", "IdleHours", "IdleStopped", "idleHoursOf"],
    "shared/box-languages.ts": ["BOX_LANGUAGES", "BoxLanguage", "KIT_HOST", "LANGUAGES", "inOrder"],
    "shared/box-memory.ts": [
      "BOX_MEMORY",
      "BoxMemory",
      "BoxMemoryView",
      "DEFAULT_BOX_MEMORY",
      "GB",
      "MEMORY_FITS",
      "memoryOf",
      "memoryState",
      "ownMemoryOf",
    ],
    "shared/box-ports.ts": ["BoxPort"],
    "shared/box-programs.ts": ["BoxHolds"],
    "shared/box-record.ts": ["BOX_NAME_PATTERN", "MORE_PREVIEW_PORTS", "NO_BOX", "PREVIEWS_MAX", "isPreviewPort"],
    "shared/box-settings.ts": ["BoxSettings", "DEFAULT_BOX_SETTINGS", "boxSettingsDefinition"],
    "shared/box-snapshots.ts": [
      "SNAPSHOTS_DAYS",
      "SNAPSHOTS_LATEST",
      "SNAPSHOTS_OWN_MAX",
      "SNAPSHOT_ENTRIES_MAX",
      "SNAPSHOT_FILE_MAX",
      "SNAPSHOT_FREE_MIN",
      "SNAPSHOT_LIMITS_GB",
      "Snapshot",
      "SnapshotChanges",
      "SnapshotJob",
      "SnapshotRefusal",
      "SnapshotsAnswer",
      "SnapshotsDo",
      "snapshotsDoRpc",
      "snapshotsRpc",
    ],
    "shared/box-groups.ts": [
      "BoxGroup",
      "BoxGroups",
      "EMPTY_GROUPS",
      "GROUP_NAME_FIELD_MAX",
      "GROUP_NAME_MAX",
      "GroupNameProblem",
      "GroupsChange",
      "MAX_GROUPS",
      "MAX_MEMBERSHIPS",
      "OTHER_SECTION",
      "addGroup",
      "allOrNone",
      "boxGroupsDefinition",
      "boxKey",
      "canAddGroup",
      "canMoveKey",
      "deleteGroup",
      "groupNameProblem",
      "groupNamed",
      "groupOf",
      "groupsOf",
      "moveKey",
      "newGroupId",
      "projectKey",
      "renameGroups",
    ],
    "shared/boxes.ts": [
      "BOX_NAME_PATTERN",
      "Box",
      "MEMORY_SIZES",
      "MemorySize",
      "PROFILE_NAME_PATTERN",
      "STANDARD_MEMORY",
      "boxNameOf",
      "boxesForProjects",
      "previewAddress",
      "previewsOf",
      "safePreview",
    ],
    "shared/claude-model.ts": [
      "AccountState",
      "Place",
      "WindowReading",
      "getsAnother",
      "homeAccount",
      "tokenExpiry",
      "usedTone",
    ],
    "shared/claude-rpc.ts": ["ClaudeStatus", "SwitchEvent", "claudeBackRpc", "claudeCheckRpc", "claudeReopenRpc"],
    "shared/claude-settings.ts": [
      "ACCOUNT_ENV",
      "ACCOUNT_PLACEHOLDER",
      "AccountOrder",
      "ClaudeAccount",
      "ClaudeSettings",
      "DEFAULT_CLAUDE_SETTINGS",
      "MAX_ORDER",
      "accountLabel",
      "accountOrder",
      "addAccount",
      "addAccountProblem",
      "canAddAccount",
      "claudeAccountSchema",
      "claudeSettingsDefinition",
      "gatewayUrlProblem",
      "removeAccount",
      "setAccountOrder",
      "setProjectAccount",
      "useAccount",
    ],
    "shared/claude-texts.ts": [
      "ADD_ACCOUNT",
      "CHECK_EVERY",
      "FOR_AN_AGENT",
      "GOES_ON_BY_ITSELF",
      "NOT_MOVED_BACK",
      "checkErrorShort",
      "tokenText",
      "windowLabel",
    ],
    "shared/first-by.ts": ["firstBy"],
    "shared/hosts.ts": ["HostIndex"],
    "shared/one-line.ts": ["messageOf", "oneLine"],
    "shared/outside-text.ts": ["withoutTrailing"],
    "shared/paseo-values.ts": ["modelRef", "paseoTime", "splitModelRef"],
    "shared/project-owner.ts": ["ProjectOwner"],
    "shared/preview-base.ts": ["PreviewBase"],
    "shared/resources.ts": ["ResourceBox", "Resources"],
    "shared/rpc.ts": [
      "BoxesResult",
      "CONNECT_FIELDS",
      "CatalogResult",
      "CatalogService",
      "ConnectField",
      "ConnectionTestResult",
      "CredentialsStatus",
      "EnteredConnection",
      "HomeWithoutRecord",
      "ProjectStatus",
      "ProxyCaStatus",
      "SetupResult",
      "agentToolsOffRpc",
      "boxActionRpc",
      "boxImageBuildRpc",
      "boxModePlaceRpc",
      "boxModeSetupRpc",
      "boxUpdateRpc",
      "catalogRpc",
      "credentialsRpc",
      "deleteCredentialsRpc",
      "deleteUnusedCredentialsRpc",
      "proxyCaRpc",
      "renewRpc",
      "restartRpc",
      "revokeRpc",
      "saveCredentialsRpc",
      "statusRpc",
      "testConnectionRpc",
      "trustRpc",
    ],
    "shared/plugin-version.ts": ["DOCS_URL", "PLUGIN_VERSION"],
    "shared/same-data.ts": ["sameData"],
    "shared/settings.ts": [
      "Changed",
      "MAX_ENTRIES",
      "MAX_PROJECTS",
      "Settings",
      "UNTRUSTED_KEY",
      "assignedServices",
      "assignmentEntrySchema",
      "canAddProject",
      "connectionProblems",
      "gitUrlProblem",
      "infisicalUrlProblem",
      "isPlainHttp",
      "onlyHere",
      "ownListWorded",
      "proxyUrlProblem",
      "sessionTtlProblem",
      "setAssignment",
      "setDefaultServices",
      "sshProxyProblem",
      "testedSettings",
      "withoutAssignments",
    ],
    "shared/setup-checklist.ts": [
      "BOX_MODE_OFFERED",
      "BOX_MODE_OFF_COMMAND",
      "BOX_MODE_RUNS",
      "BOX_MODE_UPDATE_COMMAND",
      "HARDENING_NEXT_URL",
      "HARDENING_PAGE_URL",
      "PODMAN_FROM",
      "SETUP_CLOSED",
      "SETUP_SENTENCES",
      "SETUP_TITLES",
      "SetupLight",
      "SetupLine",
      "SetupReason",
      "SetupStep",
      "SetupStepAct",
      "VAULT_OPTIONAL",
      "cliPathCommand",
      "linesThatAsk",
      "setupCloses",
      "setupLineWord",
      "setupLink",
      "setupReport",
      "setupStep",
    ],
    "shared/sign-in.ts": ["Login", "SIGN_IN_COMMANDS", "SignIn"],
    "shared/switchboard/rpc.ts": [
      "Instructions",
      "InstructionsNone",
      "JobStatus",
      "Lists",
      "PORT_RETRY_MS",
      "PairNotes",
      "RECENT_RUNS",
      "REPLY_LIMIT",
      "RUNS_BACK_DAYS",
      "RUNS_BACK_MS",
      "ScheduleAgent",
      "ScheduleListRow",
      "THREAD_DAYS",
      "THREAD_STATES",
      "ThreadRow",
      "agentSchedulesRpc",
      "schedulesRpc",
      "setTokenRpc",
      "threadsRpc",
      "threadsThereRpc",
      "tokenStatusRpc",
    ],
    "shared/switchboard/settings.ts": [
      "AGENT_SCHEDULE_BOUNDS",
      "AGENT_SCHEDULE_DEFAULTS",
      "AgentScheduleRules",
      "ApprovedProviderMode",
      "LISTEN_PORT_MAX",
      "MAX_APPROVED",
      "MAX_LIST",
      "MessagesChange",
      "NOT_HERE",
      "PairIndex",
      "PairRule",
      "PushLanguage",
      "RATE_LIMIT_DEFAULT",
      "RATE_LIMIT_MAX",
      "ROUTE_WRITE_TEXTS",
      "Refusal",
      "RouteAgent",
      "ScheduleEntry",
      "Settings",
      "agentOrigin",
      "agentScheduleRules",
      "agentUrl",
      "approvalKey",
      "approvedComplete",
      "approving",
      "canAddRoute",
      "confirmSilent",
      "enabledEntry",
      "projectsWithSettings",
      "removeRoute",
      "removeSchedule",
      "sameProjectAllowed",
      "scheduleEntries",
      "setAgentScheduleRules",
      "setMessagesOn",
      "setMessagesService",
      "setPush",
      "setPushLanguage",
      "setRoute",
      "setRouteDetails",
      "setSameProject",
      "setSchedule",
      "settingsDefinition",
      "switchTo",
      "turnOff",
      "unapproving",
      "withoutProject",
    ],
  },
};

/** The client's script files (any `sourcesIn` reads, not only those of the program) in no group or in more than one. */
function ungrouped(files: readonly string[]): string[] {
  const all = Object.values(GROUPS).flat();
  return files.filter((file) => all.filter((f) => f === file).length !== 1);
}

/** Each source held as a file of its own beside the client's, in one program, and what `group` may not use in each. */
function refusedIn(bodies: ReadonlyArray<readonly [string, string]>, group: Group = "screens"): string[][] {
  const files = bodies.map(([name, code]) => [join(CLIENT, name), code] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path]) =>
    usesOutside(program, program.getSourceFile(path)!, group).map((f) => f.replace(/^[^:]*:\d+: /, "")),
  );
}

const UI = "@getpaseo/plugin/client/ui";

test("L12: every client file is in exactly one group of the import allowlist", () => {
  const files = sourcesIn(["client"]).map(([path]) => relative("client", path));
  assert.deepEqual(ungrouped(files), []);
  assert.deepEqual(
    Object.values(GROUPS)
      .flat()
      .filter((file) => !files.includes(file)),
    [],
  );
});

test("L12: the import allowlist refuses a client file in no group", () => {
  const files = sourcesIn(["client"]).map(([path]) => relative("client", path));
  assert.deepEqual(ungrouped([...files, "new-screen.tsx", "loader.mjs"]), ["new-screen.tsx", "loader.mjs"]);
});

test("L12: every client file uses only the modules and names its group's allowlist names, and none draws with SVG", () => {
  const program = clientProgram();
  const found = (Object.entries(GROUPS) as Array<[Group, readonly string[]]>).flatMap(([group, files]) =>
    files.map((file) => usesOutside(program, program.getSourceFile(join(CLIENT, file))!, group)),
  );
  assert.deepEqual(found.flat(), []);
});

test("L12: the import allowlist finds a name or module a screen may not use, however it is reached: renamed, by a namespace or its member, re-exported, through another client file, by require or import()", () => {
  const cases: Array<[string, string, string]> = [
    ["renamed.tsx", `import { ProjectIcon as Face } from "${UI}";\nexport const a = Face;\n`, `${UI}: ProjectIcon`],
    ["member.tsx", `import * as ui from "${UI}";\nexport const a = ui.ProjectIcon;\n`, `${UI}: ProjectIcon`],
    ["element.tsx", `import * as ui from "${UI}";\nexport const a = ui["ProjectIcon"];\n`, `${UI}: ProjectIcon`],
    [
      "computed.tsx",
      `import * as ui from "${UI}";\nconst key = "ProjectIcon";\nexport const a = ui[key];\n`,
      `${UI}: *`,
    ],
    ["whole.tsx", `import * as ui from "${UI}";\nexport const a = ui;\n`, `${UI}: *`],
    ["export-named.tsx", `export { MORE_LINE as Line } from "./shapes";\n`, "client/shapes.ts: MORE_LINE"],
    ["export-all.tsx", `export * from "./shapes";\n`, "client/shapes.ts: *"],
    ["export-as.tsx", `export * as shapes from "./shapes";\n`, "client/shapes.ts: *"],
    ["require.tsx", `export const motion = require("./motion");\n`, "client/motion.ts"],
    ["import.tsx", `export const motion = import("./motion");\n`, "client/motion.ts"],
    [
      "import-member.tsx",
      `export const a = async () => (await import("react-native")).AccessibilityInfo;\n`,
      "react-native: AccessibilityInfo",
    ],
    // A name taken from what `require()` or `import()` returns: in place, through a const, destructured, in `then`.
    ["require-member.tsx", `export const a = require("./shapes").MORE_LINE;\n`, "client/shapes.ts: MORE_LINE"],
    [
      "require-const.tsx",
      `const shapes = require("./shapes");\nexport const a = shapes["MORE_LINE"];\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    [
      "require-destructured.tsx",
      `const { MORE_LINE: Line } = require("./shapes");\nexport const a = Line;\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    ["require-ui.tsx", `export const a = require("${UI}").ProjectIcon;\n`, `${UI}: ProjectIcon`],
    [
      "import-destructured.tsx",
      `export const a = async () => {\n  const { MORE_LINE } = await import("./shapes");\n  return MORE_LINE;\n};\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    [
      "import-then.tsx",
      `export const a = import("./shapes").then(({ MORE_LINE }) => MORE_LINE);\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    [
      "import-const.tsx",
      `export const a = async () => {\n  const r = await import("react");\n  return r.useInsertionEffect;\n};\n`,
      "react: useInsertionEffect",
    ],
    ["loaded-by-name.tsx", `const name = "./motion";\nexport const motion = import(name);\n`, "(computed)"],
    // Through another client file: a re-export, and an import the file exports again under its own name.
    ["chain-a.tsx", `export { ProjectIcon as Face } from "${UI}";\n`, `${UI}: ProjectIcon`],
    ["chain-b.tsx", `import { Face } from "./chain-a";\nexport const a = Face;\n`, `${UI}: ProjectIcon`],
    [
      "chain-c.tsx",
      `import { MORE_LINE } from "./shapes";\nexport { MORE_LINE as Line };\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    ["chain-d.tsx", `import { Line } from "./chain-c";\nexport const a = Line;\n`, "client/shapes.ts: MORE_LINE"],
    [
      "chain-e.tsx",
      `import { MORE_LINE } from "./export-all";\nexport const a = MORE_LINE;\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    ["chain-f.tsx", `import * as ui from "./chain-a";\nexport const a = ui.Face;\n`, `${UI}: ProjectIcon`],
  ];
  // What a screen may use passes, however it is written.
  assert.deepEqual(
    refusedIn([
      [
        "allowed.tsx",
        `import { View as Box } from "react-native";\nimport * as ui from "${UI}";\nexport const a = [Box, ui.Icon, ui["SidebarRow"]];\n`,
      ],
      [
        "allowed-loaded.tsx",
        `export const a = async () => {\n  const ui = await import("${UI}");\n  return ui.Icon;\n};\n` +
          `export const b = (ui: typeof import("${UI}")) => ui.Icon;\n` +
          `export const c = import("${UI}").then((ui) => ui.Icon);\n` +
          `export const d = import("${UI}").then(({ Icon }) => Icon);\n` +
          `export const e = require("${UI}").Icon;\n`,
      ],
    ]),
    [[], []],
  );
  const found = refusedIn(cases.map(([name, code]) => [name, code]));
  assert.deepEqual(
    cases.flatMap(([name, , refused], i) => (found[i]!.includes(refused) ? [] : [`${name}: ${found[i]!.join(", ")}`])),
    [],
  );
});

test("L12: the import allowlist refuses SVG in every form: react-native-svg imported (for an element too), renamed, required or loaded, an intrinsic svg element", () => {
  const cases: Array<[string, string, string]> = [
    ["svg-default.tsx", `import Svg from "react-native-svg";\nexport const a = Svg;\n`, "react-native-svg"],
    [
      "svg-renamed.tsx",
      `import { Path as P } from "react-native-svg";\nexport const a = P;\n`,
      "react-native-svg: Path",
    ],
    ["svg-require.tsx", `export const svg = require("react-native-svg");\n`, "react-native-svg"],
    ["svg-import.tsx", `export const svg = import("react-native-svg");\n`, "react-native-svg"],
    // An Svg element is refused by the import that names it, not at the element.
    [
      "svg-element-import.tsx",
      `import Svg from "react-native-svg";\nexport const A = () => <Svg />;\n`,
      "react-native-svg: default",
    ],
    ["svg-intrinsic.tsx", `export const A = () => <svg><path d="M0 0" /></svg>;\n`, "intrinsic JSX: svg"],
    ["svg-path.tsx", `export const A = () => <path d="M0 0" />;\n`, "intrinsic JSX: path"],
  ];
  const found = refusedIn(cases.map(([name, code]) => [name, code]));
  assert.deepEqual(
    cases.flatMap(([name, , refused], i) => (found[i]!.includes(refused) ? [] : [`${name}: ${found[i]!.join(", ")}`])),
    [],
  );
  for (const group of Object.keys(ALLOWED) as Group[])
    assert.ok(!Object.hasOwn(ALLOWED[group], "react-native-svg") && !Object.hasOwn(ALLOWED[group], INTRINSIC), group);
});

test("L12: the import allowlist keeps Animated to client/soft.tsx, the one home that moves a value (L11): every form of a move or of Easing is refused in a screen and in another building block", () => {
  const moves = ["timing", "spring", "decay", "parallel", "sequence", "stagger", "loop", "delay"];
  const cases: Array<[string, string, string]> = [
    // The forms of the old L11 move check: an Animated move started, React Native's Easing named.
    ...moves.map((move): [string, string, string] => [
      `move-${move}.tsx`,
      `import { Animated } from "react-native";\nexport const a = Animated.${move};\n`,
      "react-native: Animated",
    ]),
    [
      "easing.tsx",
      `import { Easing } from "react-native";\nexport const a = Easing.out(Easing.cubic);\n`,
      "react-native: Easing",
    ],
    // Beyond what the old check read: renamed, by a namespace's member, required.
    [
      "renamed.tsx",
      `import { Animated as A } from "react-native";\nexport const a = A.timing;\n`,
      "react-native: Animated",
    ],
    [
      "member.tsx",
      `import * as rn from "react-native";\nexport const a = rn["Animated"].spring;\n`,
      "react-native: Animated",
    ],
    ["required.tsx", `export const a = require("react-native").Animated.decay;\n`, "react-native: Animated"],
  ];
  for (const group of ["screens", "blocks"] as const) {
    const found = refusedIn(
      cases.map(([name, code]) => [name, code]),
      group,
    );
    assert.deepEqual(
      cases.flatMap(([name, , refused], i) =>
        found[i]!.includes(refused) ? [] : [`${group} ${name}: ${found[i]!.join(", ")}`],
      ),
      [],
    );
  }
});

test("L12: a screen reaches no radius and no card line: the raw radii and the line colours are refused in every form, the edges block passes", () => {
  const cases: Array<[string, string, string]> = [
    [
      "card-radius.tsx",
      `import { CARD_RADIUS } from "./shapes";\nexport const a = CARD_RADIUS;\n`,
      "client/shapes.ts: CARD_RADIUS",
    ],
    [
      "small-radius.tsx",
      `import { SMALL_RADIUS as R } from "./shapes";\nexport const a = R.chip;\n`,
      "client/shapes.ts: SMALL_RADIUS",
    ],
    [
      "card-radius-namespace.tsx",
      `import * as shapes from "./shapes";\nexport const a = shapes["CARD_RADIUS"];\n`,
      "client/shapes.ts: CARD_RADIUS",
    ],
    ["required-radius.tsx", `export const a = require("./shapes").SMALL_RADIUS;\n`, "client/shapes.ts: SMALL_RADIUS"],
    [
      "card-line.tsx",
      `import { cardLineColor as edge } from "./colors";\nexport const a = edge;\n`,
      "client/colors.ts: cardLineColor",
    ],
    [
      "open-edge.tsx",
      `export const a = import("./colors").then(({ openCardEdge }) => openCardEdge);\n`,
      "client/colors.ts: openCardEdge",
    ],
    [
      "theme-line.tsx",
      `import { themeLineColor } from "./colors";\nexport const a = themeLineColor;\n`,
      "client/colors.ts: themeLineColor",
    ],
    [
      "stronger.tsx",
      `export const a = async () => (await import("./colors")).strongerColors;\n`,
      "client/colors.ts: strongerColors",
    ],
    ["edge-again.tsx", `export { CARD_RADIUS as R } from "./shapes";\n`, "client/shapes.ts: CARD_RADIUS"],
    // The line between two rows: rows are the list block's (L26).
    [
      "row-line.tsx",
      `import { cardDivider } from "./edges";\nexport const a = cardDivider;\n`,
      "client/edges.ts: cardDivider",
    ],
  ];
  assert.deepEqual(
    refusedIn([
      [
        "edges-allowed.tsx",
        `import { CORNERS, cardEdge, openEdge } from "./edges";\nimport { quietTextColor } from "./colors";\n` +
          `export const a = [CORNERS.chip, cardEdge, openEdge, quietTextColor];\n`,
      ],
    ]),
    [[]],
  );
  const found = refusedIn(cases.map(([name, code]) => [name, code]));
  assert.deepEqual(
    cases.flatMap(([name, , refused], i) => (found[i]!.includes(refused) ? [] : [`${name}: ${found[i]!.join(", ")}`])),
    [],
  );
});

/**
 * How a screen file is refused, each source a file of its own beside the client's in one program: `allowlist` when it
 * uses what screens may not, `type` when the type checker reports an error on the form's own code (`at`, a piece of
 * the source; without it the source's last statement, where the form reaches its sink), else `none`. An error anywhere
 * else in the file is no refusal of the form: it is returned as `elsewhere` with its line, so the case fails.
 */
function refusalsOf(forms: ReadonlyArray<{ body: string; at?: string }>): string[] {
  const head =
    'import { View } from "react-native";\nimport type { PluginTheme } from "@getpaseo/plugin";\nimport { Field, SearchField, Words, grow } from "./words";\ndeclare const theme: PluginTheme;\ndeclare const odd: boolean;\n';
  const files = forms.map(({ body }, i) => [join(CLIENT, `l10-screen-${i}.tsx`), head + body] as const);
  const program = clientProgram(new Map(files));
  return files.map(([path, code], i) => {
    const file = program.getSourceFile(path)!;
    if (usesOutside(program, file, "screens").length > 0) return "allowlist";
    const at = forms[i]!.at;
    const last = file.statements[file.statements.length - 1]!;
    const [from, to] =
      at === undefined
        ? [last.getStart(), last.end]
        : [code.indexOf(at, head.length), code.indexOf(at, head.length) + at.length];
    assert.ok(from >= head.length, `${at ?? ""} in ${forms[i]!.body}`);
    const errors = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
    const elsewhere = errors.filter((e) => e.start === undefined || e.start < from || e.start >= to);
    if (elsewhere.length > 0)
      return `elsewhere: ${elsewhere
        .map(
          (e) =>
            `${file.getLineAndCharacterOfPosition(e.start ?? 0).line + 1}: ${ts.flattenDiagnosticMessageText(e.messageText, " ")}`,
        )
        .join("; ")}`;
    return errors.length > 0 ? "type" : "none";
  });
}

test("L10: in a screen, the allowlist or the type checker refuses each form of the L10 checks' self-tests but a field held by a view or a Pressable of a fixed height; a field's size or height set to undefined is let through", () => {
  const words = (style: string) => `<Words theme={theme} size="small" style={${style}}>x</Words>`;
  const field = (style: string) => `<Field theme={theme} error={false} style={${style}} />`;
  const cases: Array<[string | { body: string; at?: string }, "allowlist" | "type" | "none"]> = [
    // What a screen may write: a text and a field of the blocks, a size by its name; a comment or a string is no code.
    [
      {
        body: `export const a = <View>${words('{ color: "red" }').replace('size="small"', 'size="small" line="small"')}${field("{ flex: 1, width: 80 }")}<SearchField theme={theme} width={grow(theme).px(200)} /></View>;\n// fontSize: 12\nexport const b = "fontSize: 12";`,
      },
      "none",
    ],
    // Text and text field of their own, also an animated text (Animated is soft.tsx's alone, L12), and the type scale
    // itself, also through a removed size of visuals.tsx.
    ['import { Text } from "react-native";\nexport const a = <Text style={{ fontSize: 12 }}>x</Text>;', "allowlist"],
    [
      'import { Animated } from "react-native";\nexport const a = <Animated.Text style={{ fontSize: 12 }}>x</Animated.Text>;',
      "allowlist",
    ],
    [
      'import { TextInput } from "@getpaseo/plugin/client/ui";\nexport const a = <View style={{ height: 34 }}><TextInput style={{ fontSize: 12 }} /></View>;',
      "allowlist",
    ],
    [
      `import { typeScale } from "./type-scale";\nconst scale = typeScale(undefined);\nexport const a = ${words("{ fontSize: scale.small + 1, lineHeight: scale.px(19) + 1 }")};`,
      "allowlist",
    ],
    [`import { SMALL as S } from "./visuals";\nexport const a = ${words("{ fontSize: S }")};`, "allowlist"],
    // A size or line in the text block's style, however written, also through the sizes that grow (`grow`).
    [`export const a = ${words("{ fontSize: 12 }")};`, "type"],
    [`export const a = ${words('{ "lineHeight": 18, ["fontSize"]: 12 }')};`, "type"],
    [
      `const scale = grow(theme);\nexport const a = ${words("{ fontSize: scale.small + 1, lineHeight: scale.px(19) + 1 }")};`,
      "type",
    ],
    [`const scale = grow(theme);\nexport const a = ${words("{ fontSize: odd ? scale.small : 12 }")};`, "type"],
    [`export const a = ${words('odd ? { color: "red" } : { fontSize: 12 }')};`, "type"],
    [`const s = { color: "red", fontSize: 12 };\nexport const a = ${words("s")};`, "type"],
    [`const fontSize = 13;\nexport const a = ${words("{ fontSize }")};`, "type"],
    [`const big = 28;\nexport const a = ${words("{ fontSize: big }")};`, "type"],
    [`export const a = ${words("{ ...{ lineHeight: 18 } }")};`, "type"],
    [`const scale = grow(theme);\nexport const a = ${words("{ fontSize: scale.px(10 + 1) }")};`, "type"],
    [`const fake = { px: (n: number) => n };\nexport const a = ${words("{ fontSize: fake.px(12) }")};`, "type"],
    [`declare function px(n: number): number;\nexport const a = ${words("{ fontSize: px(12) }")};`, "type"],
    [`declare const BASE: number;\nexport const a = ${words("{ fontSize: BASE }")};`, "type"],
    [`export const a = ${words("{ fontSize: grow(theme).px(10), lineHeight: grow(theme).px(16) }")};`, "type"],
    ["export const a = <Words theme={theme} size={12}>x</Words>;", "type"],
    // A size as an attribute of an allowed component, or of a screen's own that hands it to a block.
    ['export const a = <Words theme={theme} size="small" fontSize={12}>x</Words>;', "type"],
    ["export const a = <View fontSize={12} />;", "type"],
    [
      {
        body: `function Label(props: { fontSize: number }) {\n  return ${words("{ fontSize: props.fontSize }")};\n}\nexport const a = <Label fontSize={12} />;`,
        at: "style={{ fontSize: props.fontSize }}",
      },
      "type",
    ],
    // A height or a text size in the field block's style, however written, also through the sizes that grow.
    [`export const a = ${field("{ height: 34 }")};`, "type"],
    [`export const a = ${field('{ "minHeight": 36 }')};`, "type"],
    [`export const a = ${field("{ maxHeight: 36 }")};`, "type"],
    [
      `function style() {\n  return { height: 36, flex: 1 };\n}\nexport const a = ${field("{ ...style(), flex: 1 }")};`,
      "type",
    ],
    [`const H = 36;\nconst style = { height: H };\nexport const a = ${field("style")};`, "type"],
    [`export const a = ${field("odd ? { height: grow(theme).px(36) } : { height: 36 + 0 }")};`, "type"],
    [
      `const H = 36;\nexport const a = ${field("{ height: grow(theme).px(H), minHeight: grow(theme).px(H + 2) }")};`,
      "type",
    ],
    [`const fake = { px: (n: number) => n };\nexport const a = ${field("{ height: fake.px(36) }")};`, "type"],
    [`export const a = ${field("{ fontSize: 12 }")};`, "type"],
    // Let through, but no size: the field's own text size and height stand over its caller's style (fieldStyleOf).
    [`export const a = ${field("{ height: undefined, fontSize: undefined, maxHeight: undefined }")};`, "none"],
    // Not refused, so the L10 checks stay: a field held by a view of a fixed height, or by a Pressable whose style, a
    // function of the press state, sets a fixed height.
    [
      `import { Pressable } from "react-native";\nexport const a = <Pressable style={({ pressed }: { pressed: boolean }) => ({ height: pressed ? 34 : 35 })}>${field("{ flex: 1 }")}</Pressable>;`,
      "none",
    ],
    [
      `export const a = <View><View style={{ height: 34 }}><Field theme={theme} error={false} /></View><View style={{ minHeight: 30 }}><SearchField theme={theme} width="100%" /></View><View style={{ maxHeight: 34 }}><Field theme={theme} error={false} /></View></View>;`,
      "none",
    ],
  ];
  assert.deepEqual(
    refusalsOf(cases.map(([form]) => (typeof form === "string" ? { body: form } : form))),
    cases.map(([, refused]) => refused),
  );
});

/**
 * The measures of the More line, the pills and the account mark: only the building blocks of `client/visuals.tsx` and
 * its friends reach them, so a screen draws a More line, a pill or an account's mark only as `Facts`, `StatusPill`,
 * `ToneIcon`, `AccountMark` or `AccountPiece`.
 */
const BLOCKS_ONLY: Readonly<Record<string, readonly string[]>> = {
  "client/shapes.ts": [
    "ACCOUNT_MARK",
    "MORE_BLEED",
    "MORE_CHEVRON",
    "MORE_GAP",
    "MORE_LABEL",
    "MORE_LINE",
    "moreLabel",
  ],
  "client/colors.ts": ["markColors", "pillColors"],
};

test("L12: the import allowlist keeps the More line's, the pills' and the account mark's measures to the building blocks, in every form a view sized as a More line took", () => {
  const cases: Array<[string, string, string]> = [
    // The forms of the old More size check: a view sized by MORE_LINE, MORE_LABEL or moreLabel, however named.
    [
      "more-line.tsx",
      `import { MORE_LINE } from "./shapes";\nexport const a = { minHeight: MORE_LINE };\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    [
      "more-label-renamed.tsx",
      `import { MORE_LABEL as w } from "./shapes";\nexport const a = { width: w };\n`,
      "client/shapes.ts: MORE_LABEL",
    ],
    [
      "more-label-member.tsx",
      `import * as shapes from "./shapes";\nexport const a = { width: shapes.MORE_LABEL - 4 };\n`,
      "client/shapes.ts: MORE_LABEL",
    ],
    [
      "more-line-const.tsx",
      `import { MORE_LINE } from "./shapes";\nconst tall = MORE_LINE;\nconst minHeight = tall;\nexport const a = { minHeight };\n`,
      "client/shapes.ts: MORE_LINE",
    ],
    [
      "more-label-call.tsx",
      `import { moreLabel as w } from "./shapes";\nexport const a = (scale: never) => ({ width: w(scale) });\n`,
      "client/shapes.ts: moreLabel",
    ],
    [
      "more-label-member-call.tsx",
      `import * as shapes from "./shapes";\nexport const a = (scale: never) => ({ width: shapes.moreLabel(scale) });\n`,
      "client/shapes.ts: moreLabel",
    ],
    [
      "more-gap.tsx",
      `import { MORE_GAP } from "./shapes";\nexport const a = { width: MORE_GAP };\n`,
      "client/shapes.ts: MORE_GAP",
    ],
    // A pill or an account's mark drawn by hand: its colours and its size.
    [
      "pill-colors.tsx",
      `import { pillColors } from "./colors";\nexport const a = (c: never) => pillColors("warning", c).fill;\n`,
      "client/colors.ts: pillColors",
    ],
    [
      "mark-colors.tsx",
      `import * as colors from "./colors";\nexport const a = (c: never) => colors["markColors"](0, c).fill;\n`,
      "client/colors.ts: markColors",
    ],
    [
      "account-mark.tsx",
      `const { ACCOUNT_MARK: m } = require("./shapes");\nexport const a = { width: m.size };\n`,
      "client/shapes.ts: ACCOUNT_MARK",
    ],
  ];
  const found = refusedIn(cases.map(([name, code]) => [name, code]));
  assert.deepEqual(
    cases.flatMap(([name, , refused], i) => (found[i]!.includes(refused) ? [] : [`${name}: ${found[i]!.join(", ")}`])),
    [],
  );
  for (const group of ["state", "screens"] as const)
    for (const [module, names] of Object.entries(BLOCKS_ONLY))
      assert.deepEqual(
        names.filter((name) => ALLOWED[group][module]?.includes(name) ?? false),
        [],
        `${group}: ${module}`,
      );
});

/**
 * The colours of a button, a choice and a pill (L13, L14, F7) and the measures of a list's row (L26): only the building
 * blocks reach them, so a screen draws a button only as `Button`, a choice only as `Segments`, a pill only as
 * `StatusPill`, a row only as one of a `List`.
 */
const DRAWN_BY_BLOCKS: Readonly<Record<string, readonly string[]>> = {
  "client/colors.ts": [
    "buttonColors",
    "faintLineColor",
    "pillColors",
    "segmentTrack",
    "selectionColors",
    "switchColors",
  ],
  "client/edges.ts": ["cardDivider"],
  "client/shapes.ts": ["BUTTON", "BUTTON_HEIGHT", "ROW", "SWITCH", "TARGET", "controlSizing"],
};

test("L12: the import allowlist keeps a button's, a choice's and a pill's colours, a button's height and a row's measures to the building blocks, and react-native's Switch to no group, in every form", () => {
  const cases: Array<[string, string, string]> = [
    [
      "button-colors.tsx",
      `import { buttonColors } from "./colors";\nexport const a = (c: never) => buttonColors("main", c).fill;\n`,
      "client/colors.ts: buttonColors",
    ],
    [
      "selection-renamed.tsx",
      `import { selectionColors as pick } from "./colors";\nexport const a = (c: never) => pick(true, c).fill;\n`,
      "client/colors.ts: selectionColors",
    ],
    [
      "segment-member.tsx",
      `import * as colors from "./colors";\nexport const a = (c: never) => colors["segmentTrack"](c);\n`,
      "client/colors.ts: segmentTrack",
    ],
    [
      "pill-required.tsx",
      `const { pillColors: p } = require("./colors");\nexport const a = (c: never) => p("muted", c).fill;\n`,
      "client/colors.ts: pillColors",
    ],
    [
      "button-height-loaded.tsx",
      `export const a = async () => (await import("./shapes")).BUTTON_HEIGHT.touch;\n`,
      "client/shapes.ts: BUTTON_HEIGHT",
    ],
    [
      "row-measures.tsx",
      `import { ROW } from "./shapes";\nexport const a = { minHeight: ROW.minHeight.touch };\n`,
      "client/shapes.ts: ROW",
    ],
    [
      "row-target.tsx",
      `import * as shapes from "./shapes";\nexport const a = shapes["TARGET"];\n`,
      "client/shapes.ts: TARGET",
    ],
    ["switch.tsx", `import { Switch } from "react-native";\nexport const a = Switch;\n`, "react-native: Switch"],
    [
      "switch-renamed.tsx",
      `import { Switch as Toggle } from "react-native";\nexport const a = Toggle;\n`,
      "react-native: Switch",
    ],
    ["switch-member.tsx", `import * as RN from "react-native";\nexport const a = RN.Switch;\n`, "react-native: Switch"],
    [
      "switch-required.tsx",
      `const { Switch } = require("react-native");\nexport const a = Switch;\n`,
      "react-native: Switch",
    ],
  ];
  for (const group of ["blocks", "state", "screens"] as const) {
    // The blocks may take the colours and the height; no group may take the Switch.
    const asked = cases.filter(([name]) => group !== "blocks" || name.startsWith("switch"));
    const found = refusedIn(
      asked.map(([name, code]) => [name, code]),
      group,
    );
    assert.deepEqual(
      asked.flatMap(([name, , refused], i) =>
        found[i]!.includes(refused) ? [] : [`${group} ${name}: ${found[i]!.join(", ")}`],
      ),
      [],
    );
    assert.equal(ALLOWED[group]["react-native"]?.includes("Switch") ?? false, false, group);
  }
  for (const group of ["state", "screens"] as const)
    for (const [module, names] of Object.entries(DRAWN_BY_BLOCKS))
      assert.deepEqual(
        names.filter((name) => ALLOWED[group][module]?.includes(name) ?? false),
        [],
        `${group}: ${module}`,
      );
});

test("L12: the import allowlist gives the More line's measures to client/visuals.tsx alone: another building block that sizes a view as a More line is refused, however it takes the name", () => {
  const cases: Array<[string, string]> = [
    ["MORE_LINE", `import { MORE_LINE } from "./shapes";\nexport const a = { minHeight: MORE_LINE };\n`],
    ["MORE_LABEL", `import * as shapes from "./shapes";\nexport const a = { width: shapes["MORE_LABEL"] };\n`],
    ["moreLabel", `const { moreLabel: w } = require("./shapes");\nexport const a = { width: w(1) };\n`],
    ["MORE_GAP", `export const a = import("./shapes").then(({ MORE_GAP }) => ({ width: MORE_GAP }));\n`],
  ];
  const path = join(CLIENT, "use-figure.tsx");
  for (const [name, code] of cases) {
    const program = clientProgram(new Map([[path, code]]));
    const found = usesOutside(program, program.getSourceFile(path)!, "blocks").map((f) =>
      f.replace(/^[^:]*:\d+: /, ""),
    );
    assert.ok(found.includes(`client/shapes.ts: ${name}`), `${name}: ${found.join(", ")}`);
  }
});

test("L29: the import allowlist gives Paseo's settings rows to client/paseo-rows.tsx alone, and its cards and sections to no file: a screen or another building block that takes one is refused, in every form", () => {
  const names = ["Action", "Card", "Input", "Row", "Section", "Select", "Switch"].map((name) => `Settings${name}`);
  const cases = names.flatMap((name) =>
    [
      `import { ${name} as Line } from "${UI}";\nexport const a = Line;\n`,
      `import * as ui from "${UI}";\nexport const a = ui.${name};\n`,
      `export const a = require("${UI}")["${name}"];\n`,
      `export { ${name} } from "${UI}";\n`,
    ].map((code, form) => ({ name, file: `${name}-${form}.tsx`, code })),
  );
  for (const group of ["screens", "blocks"] as const) {
    const found = refusedIn(
      cases.map(({ file, code }) => [file, code]),
      group,
    );
    assert.deepEqual(
      cases.flatMap(({ name, file }, i) => (found[i]!.includes(`${UI}: ${name}`) ? [] : [`${group}: ${file}`])),
      [],
    );
  }
});

// ---- raw status only in its state module ------------------------------------------------------------------------------

/**
 * The raw status of a route, a Claude account, a box, the connection test, the setup lines and the Messages switch: the
 * fields of the RPC answers and settings documents a state module turns into the thing's state, each by the shared file
 * and the top-level value its schema stands in, with its homes, the client files (or one function of one,
 * `file:function`) that may read them: the thing's state modules. Every other client file takes the state from them, so
 * no surface decides from the raw status on its own. A field not listed (a box's name, the profiles, the switches and
 * waiting agents of the Claude status) is data a surface shows, not a state it could decide differently.
 * - route: where the job is (the job status's `state`, read where the part's answer becomes a `Known`, and the
 *   document's `activeIn`, both decided by client/sb-phase.ts, MT1, and the status as read, `JobRead`), the listener's answer and the notes on the rules
 *   (client/sb-routes.ts, read by client/sb-route-reads.ts).
 * - box: whether the list could be read, the jobs and when it was read, a box's state and a job's (client/box-state.ts,
 *   with the box list's store client/box-list.ts).
 * - account: the checks of each account and of each model, and whether a check found numbers and why not
 *   (client/claude-account.ts).
 * - a box's image: whether it is current (client/box-state.ts, `BoxUpdate`), B4.
 * - the Messages switch: the document's `stage2Enabled` (client/sb-phase.ts, `messagesOn`), B3.
 * - the Agent Vault connection: the last connection test and its steps (client/connection-state.ts), B2.
 * - the setup lines, Podman and the image among them (client/setup-view.ts, which turns them red while the box
 *   list has no overview, as the box card does; client/setup-read.ts for the poll's pace), B1.
 */
const RAW_FIELDS: ReadonlyArray<{ file: string; holder: string; fields: readonly string[]; homes: readonly string[] }> =
  [
    {
      file: "shared/switchboard/rpc.ts",
      holder: "jobStatusRpc",
      fields: ["state"],
      homes: ["client/sb-job-reads.ts:jobKnown", "client/sb-phase.ts"],
    },
    // The job's status as read, never `unread` (`jobKnown`): decided by the phase table alone.
    {
      file: "client/sb-job-reads.ts",
      holder: "JobRead",
      fields: ["state"],
      homes: ["client/sb-job-reads.ts", "client/sb-phase.ts"],
    },
    {
      file: "shared/switchboard/settings.ts",
      holder: "settingsSchema",
      fields: ["activeIn"],
      homes: ["client/sb-phase.ts"],
    },
    // The switch Messages between projects: the phase's `messagesOn` (B3), which every other module takes.
    {
      file: "shared/switchboard/settings.ts",
      holder: "settingsSchema",
      fields: ["stage2Enabled"],
      homes: ["client/sb-phase.ts"],
    },
    {
      file: "shared/switchboard/rpc.ts",
      holder: "listenerStatusRpc",
      fields: ["state", "address", "port", "reason", "code", "text"],
      homes: ["client/sb-routes.ts", "client/sb-route-reads.ts", "client/sb-phase.ts"],
    },
    {
      file: "shared/switchboard/rpc.ts",
      holder: "pairNotesRpc",
      fields: ["rules", "rule", "notes"],
      homes: ["client/sb-routes.ts", "client/sb-route-reads.ts"],
    },
    {
      file: "shared/rpc.ts",
      holder: "boxesRpc",
      fields: ["available", "imageWork", "jobs", "checkedAt"],
      homes: ["client/box-state.ts", "client/box-list.ts"],
    },
    {
      file: "shared/boxes.ts",
      holder: "boxSchema",
      fields: ["state", "noNetwork"],
      homes: ["client/box-state.ts", "client/box-list.ts"],
    },
    // The setup lines, the Podman and image lines among them: shown through `setupView`, which turns them red
    // while the box list has no overview, as the box card does (B1); the poll's pace reads them too.
    {
      file: "shared/rpc.ts",
      holder: "setupRpc",
      fields: ["lines"],
      homes: ["client/setup-view.ts", "client/setup-read.ts"],
    },
    // Whether a box runs an older image: the row's Update pill and More's Version fact (B4).
    {
      file: "shared/boxes.ts",
      holder: "boxSchema",
      fields: ["imageCurrent"],
      homes: ["client/box-state.ts"],
    },
    {
      file: "shared/box-actions.ts",
      holder: "boxJobSchema",
      fields: ["state", "endedAt"],
      homes: ["client/box-state.ts", "client/box-list.ts"],
    },
    // The last connection test (`testConnectionRpc`'s answer) and its steps: the Agent Vault page's status pill and the
    // test's rows (B2).
    {
      file: "shared/rpc.ts",
      holder: "connectionTestResultSchema",
      fields: ["ok", "steps", "ranAt"],
      homes: ["client/connection-state.ts"],
    },
    {
      file: "shared/rpc.ts",
      holder: "testStepSchema",
      fields: ["status", "detail"],
      homes: ["client/connection-state.ts"],
    },
    {
      file: "shared/claude-rpc.ts",
      holder: "claudeStatusSchema",
      fields: ["histories", "models"],
      homes: ["client/claude-account.ts"],
    },
    // A check, as the status holds it and as the shared model takes it: whether it found numbers, and why not.
    {
      file: "shared/claude-rpc.ts",
      holder: "readingSchema",
      fields: ["kind", "error"],
      homes: ["client/claude-account.ts"],
    },
    {
      file: "shared/claude-model.ts",
      holder: "Reading",
      fields: ["kind", "error"],
      homes: ["client/claude-account.ts"],
    },
  ];

/** The raw field `declaration` is, with its homes and as `file:holder.field`; or null. */
function rawFieldOf(declaration: ts.Declaration): { homes: readonly string[]; field: string } | null {
  if (
    !(ts.isPropertyAssignment(declaration) || ts.isPropertySignature(declaration)) ||
    !ts.isIdentifier(declaration.name)
  )
    return null;
  const file = relative(ROOT, declaration.getSourceFile().fileName);
  let holder: string | null = null;
  for (let at: ts.Node | undefined = declaration; at !== undefined; at = at.parent)
    if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) && ts.isSourceFile(at.parent.parent.parent))
      holder = at.name.text;
    else if ((ts.isInterfaceDeclaration(at) || ts.isTypeAliasDeclaration(at)) && ts.isSourceFile(at.parent))
      holder = at.name.text;
  const name = declaration.name.text;
  const entry = RAW_FIELDS.find((e) => e.file === file && e.holder === holder && e.fields.includes(name));
  return entry === undefined ? null : { homes: entry.homes, field: `${file}:${holder}.${name}` };
}

/**
 * Every read in `file` of a raw field outside its homes, followed by the field's symbol, under any name: a member
 * (`s.f`, `s?.f`, `s["f"]`), a destructured name (`{ f } = s`, `{ f: g } = s`, in a parameter too), and `holder.*` for a
 * key that is no literal (`s[k]`) or a rest element (`{ ...rest } = s`) on a value that holds raw fields. As
 * `file:line: file:holder.field`.
 */
function rawReadsOutside(program: ts.Program, file: ts.SourceFile): string[] {
  const checker = program.getTypeChecker();
  const path = relative(ROOT, file.fileName);
  const found: string[] = [];
  for (const node of nodesIn(file)) {
    const here = [path, `${path}:${holderOf(node)}`];
    const outside = (symbol: ts.Symbol | undefined) =>
      (symbol?.declarations ?? [])
        .map(rawFieldOf)
        .find((f) => f !== null && !f.homes.some((home) => here.includes(home))) ?? null;
    const anyOf = (type: ts.Type) => {
      const raw = checker
        .getNonNullableType(type)
        .getProperties()
        .map(outside)
        .find((f) => f !== null);
      return raw === undefined || raw === null ? null : raw.field.replace(/\.[^.]*$/, ".*");
    };
    let read: string | null = null;
    if (ts.isPropertyAccessExpression(node)) read = outside(checker.getSymbolAtLocation(node.name))?.field ?? null;
    else if (ts.isElementAccessExpression(node))
      read =
        ts.isStringLiteralLike(node.argumentExpression) || ts.isNumericLiteral(node.argumentExpression)
          ? (outside(checker.getSymbolAtLocation(node.argumentExpression))?.field ?? null)
          : anyOf(checker.getTypeAtLocation(node.expression));
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const type = checker.getTypeAtLocation(node.parent);
      const key = node.propertyName ?? node.name;
      if (node.dotDotDotToken !== undefined) read = anyOf(type);
      else if (ts.isIdentifier(key) || ts.isStringLiteralLike(key))
        read = outside(checker.getNonNullableType(type).getProperty(key.text))?.field ?? null;
      else read = anyOf(type);
    }
    if (read !== null) found.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${read}`);
  }
  return found;
}

test("L12: the raw status of a route, a Claude account, a box and its image, the Agent Vault connection's last test, the setup lines and the Messages switch is read only in the thing's state module", () => {
  const program = clientProgram();
  const files = program.getSourceFiles().filter((f) => f.fileName.startsWith(CLIENT + "/"));
  assert.ok(files.length > 20, String(files.length));
  assert.deepEqual(
    files.flatMap((file) => rawReadsOutside(program, file)),
    [],
  );
});

test("L12: a client file that reads the raw status of a route, a Claude account, a box, the connection test, the setup lines or the Messages switch outside the thing's state module is refused, however the field is read; other fields and look-alikes pass", () => {
  const head =
    'import type { z } from "zod";\n' +
    'import type { JobStatus, PairNotes, listenerStatusRpc } from "../shared/switchboard/rpc";\n' +
    'import type { Settings } from "../shared/switchboard/settings";\n' +
    'import type { BoxesResult } from "../shared/rpc";\n' +
    'import type { Box } from "../shared/boxes";\n' +
    'import type { BoxJob } from "../shared/box-actions";\n' +
    'import type { ClaudeStatus } from "../shared/claude-rpc";\n' +
    'import type { ConnectionTestResult, SetupResult } from "../shared/rpc";\n' +
    'import type { Known } from "./known";\n' +
    'import type { JobRead } from "./sb-job-reads";\n' +
    'import type { Reading } from "../shared/claude-model";\n' +
    "type Listener = z.output<typeof listenerStatusRpc.output>;\n";
  const job = "shared/switchboard/rpc.ts:jobStatusRpc.state";
  const listener = "shared/switchboard/rpc.ts:listenerStatusRpc";
  const cases: Array<[string, string[]]> = [
    // Where the job is: each form of the MT1 check's self-tests.
    ['declare const s: JobStatus;\nexport const t = s.state === "active" ? "a" : "b";', [job]],
    ["declare const s: JobStatus | undefined;\nexport const t = s?.state;", [job]],
    ["declare const s: JobStatus;\nexport const { state: found } = s;", [job]],
    ['declare const s: JobStatus;\nexport const t = s["state"];', [job]],
    ['declare const k: Known<JobStatus>;\nexport const t = k.state === "read" ? k.value.state : null;', [job]],
    [
      'declare const v: Settings;\nexport const t = v.activeIn === "agentbox";',
      ["shared/switchboard/settings.ts:settingsSchema.activeIn"],
    ],
    [
      'export const t = ({ activeIn }: Settings) => activeIn === "agentbox";',
      ["shared/switchboard/settings.ts:settingsSchema.activeIn"],
    ],
    [
      'declare const v: Settings;\nexport const t = v.stage2Enabled ? "Working" : "Off";',
      ["shared/switchboard/settings.ts:settingsSchema.stage2Enabled"],
    ],
    [
      'declare const k: Known<JobRead>;\nexport const t = k.state === "read" && k.value.state === "active";',
      ["client/sb-job-reads.ts:JobRead.state"],
    ],
    // The listener's answer and the notes on the rules.
    ["declare const l: Listener;\nexport const t = [l.state, l.text];", [`${listener}.state`, `${listener}.text`]],
    [
      'declare const l: Listener;\nexport const t = l.state === "not-listening" ? l.reason : null;',
      [`${listener}.state`, `${listener}.reason`],
    ],
    ["declare const n: PairNotes;\nexport const t = n[0]?.notes;", ["shared/switchboard/rpc.ts:pairNotesRpc.notes"]],
    // A box's state and the list's.
    [
      "declare const r: BoxesResult;\nexport const t = [r.available, r.jobs, r.checkedAt];",
      ["shared/rpc.ts:boxesRpc.available", "shared/rpc.ts:boxesRpc.jobs", "shared/rpc.ts:boxesRpc.checkedAt"],
    ],
    ['declare const b: Box;\nexport const t = b.state === "running";', ["shared/boxes.ts:boxSchema.state"]],
    ["export const t = ({ imageCurrent }: Box) => !imageCurrent;", ["shared/boxes.ts:boxSchema.imageCurrent"]],
    [
      "export const t = ({ endedAt, state: s }: BoxJob) => [endedAt, s];",
      ["shared/box-actions.ts:boxJobSchema.endedAt", "shared/box-actions.ts:boxJobSchema.state"],
    ],
    [
      "declare const r: BoxesResult;\ndeclare const k: keyof BoxesResult;\nexport const t = r[k];",
      ["shared/rpc.ts:boxesRpc.*"],
    ],
    ["declare const r: BoxesResult;\nexport const { boxes, ...rest } = r;", ["shared/rpc.ts:boxesRpc.*"]],
    // The setup lines.
    [
      'declare const r: SetupResult;\nexport const t = r.lines.find((l) => l.check === "podman");',
      ["shared/rpc.ts:setupRpc.lines"],
    ],
    // The last connection test and its steps.
    [
      'declare const r: ConnectionTestResult;\nexport const t = r.ok ? "Ready" : r.steps[0]?.status;',
      [
        "shared/rpc.ts:connectionTestResultSchema.ok",
        "shared/rpc.ts:testStepSchema.status",
        "shared/rpc.ts:connectionTestResultSchema.steps",
      ],
    ],
    // An account's checks.
    [
      'declare const c: ClaudeStatus;\nexport const t = [c.histories, c["models"]];',
      ["shared/claude-rpc.ts:claudeStatusSchema.histories", "shared/claude-rpc.ts:claudeStatusSchema.models"],
    ],
    [
      'export const t = (r: Reading) => r.kind === "error" && r.error;',
      ["shared/claude-model.ts:Reading.kind", "shared/claude-model.ts:Reading.error"],
    ],
    [
      "declare const c: ClaudeStatus;\nexport const t = c.histories;\nexport const u = (r: (typeof t)[string][number]) => r.kind;",
      ["shared/claude-rpc.ts:claudeStatusSchema.histories", "shared/claude-rpc.ts:readingSchema.kind"],
    ],
    // Look-alikes and fields that are no state: another object's fields of the same names, a read's own state, a
    // box's name, the list's boxes and profiles, the Claude status's switches.
    ['const x = { state: "a", activeIn: "x", jobs: [] };\nexport const t = [x.state, x.activeIn, x.jobs];', []],
    ["declare const k: Known<JobStatus>;\nexport const t = k.state;", []],
    ["declare const b: Box;\ndeclare const r: BoxesResult;\nexport const t = [b.name, r.boxes, r.profiles];", []],
    ["declare const c: ClaudeStatus;\nexport const t = [c.switches, c.waiting.length];", []],
  ];
  const files = cases.map(([body], i) => [join(CLIENT, `raw-case-${i}.ts`), head + body] as const);
  const program = clientProgram(new Map(files));
  const found = files.map(([path]) =>
    rawReadsOutside(program, program.getSourceFile(path)!).map((f) => f.replace(/^[^:]*:\d+: /, "")),
  );
  assert.deepEqual(
    found,
    cases.map(([, refused]) => refused),
  );
});

test("L12: a home of a raw field that is one function lets that function read it and refuses every other in its file", () => {
  const path = join(CLIENT, "sb-job-reads.ts");
  const code =
    readFileSync(path, "utf8") +
    '\nimport type { JobStatus as Planted } from "../shared/switchboard/rpc";\nexport const planted = (s: Planted) => s.state;\n';
  const program = clientProgram(new Map([[path, code]]));
  assert.deepEqual(
    rawReadsOutside(program, program.getSourceFile(path)!).map((f) => f.replace(/^[^:]*:\d+: /, "")),
    ["shared/switchboard/rpc.ts:jobStatusRpc.state"],
  );
});
