// The tree checks over the client's code, read file by file (`sourcesIn`, a listing of client/): the actions only as
// the view model's requests (B18), plain text and openPreview (B9), nothing of the groups on the action path (G7), one
// hook for the box list (N7), one home per text, changes of several steps through allOrNone, the one composition of
// a project's list (A8), no SVG. Each reads every file of a folder, so `npm run test:touched` runs this file beside
// every change (CONTRIBUTING.md, "Where tests live").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { nodesIn, parseSource, printed, propertyName } from "./source-code";
import { ROOT, sourcesIn } from "./sources";

test("B18: the screen sends an action only as a request the view model made, through one call", () => {
  const dir = join(import.meta.dirname, "..", "client");
  const files = readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")] as const);
  const where = (pattern: RegExp) =>
    files
      .filter(([, code]) => pattern.test(code))
      .map(([f]) => f)
      .sort();
  // Only the view model makes the request type.
  assert.deepEqual(where(/as (unknown as )?TabRequest\b/), ["boxes-view.ts"]);
  // The action call is made in one place, for the Boxes tab and a project's sheet, once, with a parameter of that type.
  assert.deepEqual(where(/\bboxActionRpc\b/), ["box-work.tsx"]);
  const screen = readFileSync(join(dir, "box-work.tsx"), "utf8");
  assert.equal(screen.match(/useRpc\(boxActionRpc\)/g)?.length, 1);
  assert.equal(screen.match(/\bact\(/g)?.length, 1);
  assert.match(screen, /\(request: TabRequest\)[^]*?\bact\(request\)/);
  // The view model makes requests in one function, which checks each with the daemon's builder.
  const view = readFileSync(join(dir, "boxes-view.ts"), "utf8");
  const maker = view.match(/\nfunction request\([^]*?\n\}/)?.[0] ?? "";
  assert.match(maker, /boxActionPlan\(/);
  assert.equal(view.match(/as (unknown as )?TabRequest\b/g)?.length, 1);
  assert.match(maker, /as (unknown as )?TabRequest\b/);
  // The screen hands on only a request a view-model object holds: that of what a row's button does, or a dialog's.
  const sent = [...screen.matchAll(/\bsend\(([^)]*)\)/g)].map((m) => m[1]).filter((arg) => !/: TabRequest$/.test(arg!));
  assert.deepEqual([...new Set(sent)].sort(), ["dialog.request", "does.request", "r"]);
  // A dialog gets the same one sender, for a request the view model made (`ModalProps`).
  assert.match(screen, /\n  send\(request: TabRequest\): void;\n/);
  const handed = [...screen.matchAll(/\bsend=\{(.*?)\}/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(handed)], ["(r) => void send(r)"]);
  // Neither there nor in the tab is a select: nothing chosen in a list can make a request.
  assert.doesNotMatch(screen, /<SettingsSelect\b/);
  assert.doesNotMatch(readFileSync(join(dir, "boxes-screen.tsx"), "utf8"), /<SettingsSelect\b/);
});

test("B9: box fields are shown as plain text only, and links open only through openPreview, openDocs and openInfisical", () => {
  const dir = join(import.meta.dirname, "..", "client");
  const files = [...readdirSync(dir).map((f) => join(dir, f)), join(import.meta.dirname, "..", "index.client.tsx")];
  for (const file of files) {
    const code = readFileSync(file, "utf8");
    assert.doesNotMatch(code, /dangerouslySetInnerHTML|WebView|innerHTML|Linking\.openURL|react-native-markdown/, file);
    // Paseo's opener is never called with an address, only handed to a function that checks the address.
    assert.doesNotMatch(code, /openExternalUrl\(/, file);
    const handed = code.replace(/^import [^;]+;$/gm, "").match(/\w+\([^()]*, openExternalUrl\)/g) ?? [];
    for (const call of handed) assert.match(call, /^(openPreview|openDocs|openInfisical)\(/, file);
  }
  assert.match(readFileSync(join(dir, "box-work.tsx"), "utf8"), /openPreview\([^,]+, openExternalUrl\)/);
  assert.match(readFileSync(join(dir, "credentials.tsx"), "utf8"), /openInfisical\([^,]+, openExternalUrl\)/);
  assert.match(readFileSync(join(dir, "setup-section.tsx"), "utf8"), /openDocs\([^,]+, openExternalUrl\)/);
});

/** Where client code reaches for the page or makes something it can show of bytes, as the compiler reads it. */
function pageUses(file: string, code: string): string[] {
  const anywhere = new Set(["Blob", "FileReader", "createObjectURL", "createElement", "srcdoc", "openURL"]);
  const roots = new Set(["globalThis", "Linking", "eval", "Function"]);
  const set = new Set(["href", "src", "download", "location", "type"]);
  const ofPage = new Set(["location", "open", "write", "writeln", "assign", "replace"]);
  const page = /(^|\b(page\(\)|document|globalThis|window|self|location|top|parent)\W*)$/;
  const isType = (node: ts.Node): boolean =>
    ts.isTypeNode(node) || ts.isTypeElement(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
  const uses: string[] = [];
  const visit = (node: ts.Node): void => {
    if (isType(node) || ts.isImportDeclaration(node)) return;
    // What is taken apart from the page, whole: a name taken more shows.
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer !== undefined)
      if (page.test(printed(node.initializer))) uses.push(printed(node));
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : null;
    if (member !== null) {
      const of = printed((node as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression);
      const isSet =
        ts.isBinaryExpression(node.parent) &&
        node.parent.left === node &&
        node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      if (anywhere.has(member) || (ofPage.has(member) && page.test(of)) || (isSet && set.has(member)))
        uses.push(printed(isSet || ts.isCallExpression(node.parent) ? node.parent : node));
    } else if (ts.isIdentifier(node) && (anywhere.has(node.text) || roots.has(node.text))) {
      const { parent } = node;
      if (!(ts.isPropertyAccessExpression(parent) && parent.name === node)) uses.push(printed(parent));
    }
    ts.forEachChild(node, visit);
  };
  visit(parseSource(file, code));
  return uses;
}

test("B43: a file reaches or leaves this device only through client/box-files-transfer.ts, as bytes of no kind", () => {
  const home = "client/box-files-transfer.ts";
  const files = [...sourcesIn(["client"]), ["index.client.tsx", readFileSync(join(ROOT, "index.client.tsx"), "utf8")]];
  const uses = files.flatMap(([file, code]) => pageUses(file!, code!).map((use) => `${file}: ${use}`));
  const transfer = (use: string) => use.startsWith(`${home}: `);
  // Elsewhere only the places where the plugin's runs for several hosts find each other and what they saw of a host the app
  // can't reach (B50), and the question whether the reader wants less movement.
  assert.deepEqual(
    uses.filter((use) => !transfer(use)),
    [
      "client/hosts.ts: globalThis as { [PLACE]?: Set<Voice>; }",
      "client/resources-read.ts: globalThis as { [PLACE]?: unknown; }",
      "client/visuals.tsx: globalThis as { matchMedia?: (query: string) => { matches: boolean; }; }",
    ],
  );
  // There: a file dialog, and a download of bytes the browser takes for nothing it could show.
  const known = [
    "globalThis as unknown",
    'page().document.createElement("input")',
    'input.type = "file"',
    "{ Blob, URL, document } = page()",
    "Blob",
    'URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }))',
    'new Blob(parts, { type: "application/octet-stream" })',
    'document.createElement("a")',
    "link.href = url",
    "link.download = name",
  ];
  assert.deepEqual(
    uses.filter(transfer),
    known.map((use) => `${home}: ${use}`),
  );
  // Any other way to show, open or run those bytes is seen, however it is written.
  const code = files.find(([file]) => file === home)![1]!;
  for (const more of [
    'const shown = new Blob(parts, { type: "text/html" });',
    "const { Blob: Bytes } = page();",
    "const { open } = page();",
    "location.replace(url);",
    "location.assign(url);",
    'page()["location"] = url;',
    "globalThis.open(url);",
    "frame.src = url;",
    'link["href"] = url;',
    "Linking.openURL(url);",
  ])
    assert.equal(pageUses(home, `${code}\n${more}`).length > known.length, true, more);
});

test("G7: nothing on the box action path reads the groups; the daemon only registers their document", () => {
  const root = join(import.meta.dirname, "..");
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  // The groups' modules make no request and know no action.
  for (const file of ["shared/box-groups.ts", "client/box-groups-dialogs.ts"]) {
    assert.doesNotMatch(read(file), /box-actions|TabRequest|boxActionPlan|boxActionRpc/, file);
  }
  // The action path imports nothing of the groups.
  for (const file of [
    "shared/box-actions.ts",
    "server/box-actions.ts",
    "server/box-command.ts",
    "server/box-source.ts",
    "shared/rpc.ts",
  ]) {
    assert.doesNotMatch(read(file), /box-groups|memberOf|groupOf/, file);
  }
  // On the daemon only the plugin's setup names the groups, to register their document.
  const server = sourcesIn(["server"])
    .filter(([, text]) => /box-groups/.test(text))
    .map(([file]) => file);
  assert.deepEqual(server, [join("server", "plugin.ts")]);
  const plugin = read("server/plugin.ts");
  assert.deepEqual(plugin.match(/\bboxGroups\w*/g), ["boxGroupsDefinition", "boxGroupsDefinition"]);
  assert.match(plugin, /registerSettings\(boxGroupsDefinition\)/);
  // The tab's one maker of requests and its one sender take nothing from the groups.
  const view = read("client/boxes-view.ts");
  const maker = view.match(/function request\([^]*?\n\}/)?.[0] ?? "";
  assert.ok(maker.length > 0);
  assert.doesNotMatch(maker, /group|saved|memberOf/i);
  const screen = read("client/box-work.tsx");
  const sender = screen.match(/async function send\([^]*?\n {2}\}/)?.[0] ?? "";
  assert.ok(sender.length > 0);
  assert.doesNotMatch(sender, /group|saved|memberOf/i);
});

test("the tabs and the overview read the box list through one hook: one query, one key, one pace, one answer", () => {
  // By the parser: the files that call `callee` with a first argument `first` passes.
  const calling = (callee: string, first: (arg: ts.Expression | undefined) => boolean = () => true) =>
    sourcesIn(["client"])
      .filter(([file, code]) =>
        nodesIn(parseSource(file, code)).some(
          (node) =>
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === callee &&
            first(node.arguments[0]),
        ),
      )
      .map(([file]) => file.slice("client/".length))
      .sort();
  const named = (name: string) => (arg: ts.Expression | undefined) =>
    arg !== undefined && ts.isIdentifier(arg) && arg.text === name;
  const keyed = (arg: ts.Expression | undefined) =>
    arg !== undefined &&
    ts.isObjectLiteralExpression(arg) &&
    arg.properties.some(
      (p) =>
        ts.isPropertyAssignment(p) && propertyName(p.name) === "queryKey" && printed(p.initializer) === "BOXES_KEY",
    );
  assert.deepEqual(calling("useRpc", named("boxesRpc")), ["box-list.ts"]);
  assert.deepEqual(calling("useQuery", keyed), ["box-list.ts"]);
  assert.deepEqual(calling("useBoxList"), [
    "box-mode-screen.tsx",
    "box-work.tsx",
    "connections-page.tsx",
    "overview.tsx",
  ]);
});

test("one home per text: Add an account, the Claude accounts title and Services are each written once", () => {
  const literals = (file: string) =>
    [...readFileSync(join(ROOT, file), "utf8").matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)].map((m) => m[0]);
  const files = sourcesIn(["client", "shared"]).map(([file]) => file);
  const writing = (pattern: RegExp) => files.filter((f) => literals(f).some((t) => pattern.test(t)));
  assert.deepEqual(writing(/^"Add an account"$/i), ["shared/claude-texts.ts"]);
  // The tile takes the tab's title from its one home, SETTINGS_TABS.
  assert.deepEqual(
    writing(/^"Claude accounts"$/).filter((f) => f.startsWith("client/connections-")),
    [],
  );
  assert.equal(literals("client/connections-texts.ts").filter((t) => t === '"Services"').length, 1);
  assert.match(readFileSync(join(ROOT, "client/claude-screen.tsx"), "utf8"), /[lL]abel=\{ADD_ACCOUNT\}/);
});

/**
 * The functions (and top levels) of a source that call more than one change of the groups, each as
 * "line: the changes it calls". A step passed to `allOrNone` is a function of its own; a local
 * function or arrow that calls a change counts as a change where it is called. Steps run another
 * way (functions of one change each, applied by `reduce`) are not found.
 */
function severalChanges(file: string, source: string, changes: readonly string[]): string[] {
  const code = parseSource(file, source);
  const scopes: ts.Node[] = [code];
  const helpers = new Map<string, ts.Node>();
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      scopes.push(node);
      if (ts.isFunctionDeclaration(node) && node.name !== undefined) helpers.set(node.name.text, node);
      if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name))
        helpers.set(node.parent.name.text, node);
    }
    ts.forEachChild(node, collect);
  };
  collect(code);
  const callsIn = (scope: ts.Node, names: ReadonlySet<string>): string[] => {
    const found: string[] = [];
    const walk = (node: ts.Node): void => {
      if (node !== scope && ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text))
        found.push(node.expression.text);
      ts.forEachChild(node, walk);
    };
    walk(scope);
    return found;
  };
  const names = new Set(changes);
  for (let grown = true; grown;) {
    grown = false;
    for (const [name, helper] of helpers) {
      if (names.has(name) || callsIn(helper, names).length === 0) continue;
      names.add(name);
      grown = true;
    }
  }
  return scopes.flatMap((scope) => {
    const calls = callsIn(scope, names);
    return calls.length < 2
      ? []
      : [`${code.getLineAndCharacterOfPosition(scope.getStart()).line + 1}: ${calls.join(", ")}`];
  });
}

test("a change of several steps is built with allOrNone: outside shared/box-groups.ts, no function in client/ or shared/ calls more than one change of the groups", () => {
  const root = join(import.meta.dirname, "..");
  const shared = readFileSync(join(root, "shared", "box-groups.ts"), "utf8");
  // Every change: an exported function from a document to a document.
  const changes = [...shared.matchAll(/export function (\w+)\(doc: BoxGroups\b[^)]*\): BoxGroups\b/g)].map(
    (m) => m[1]!,
  );
  assert.deepEqual([...changes].sort(), ["addGroup", "deleteGroup", "moveKey", "renameGroup", "renameGroups"]);
  const found = (body: string) =>
    severalChanges("shape.ts", `const change = (latest: BoxGroups) => {\n${body}\n};`, changes);
  // The check finds both changes made in part in client/box-groups-view.ts before allOrNone (main at 58812f3).
  const before = readFileSync(join(root, "test", "fixtures", "box-groups-view-58812f3.ts.txt"), "utf8");
  assert.deepEqual(severalChanges("client/box-groups-view.ts", before, changes), [
    "109: moveKey, moveKey, addGroup",
    "180: renameGroups, addGroup",
  ]);
  // It finds the usual shapes: nested, through a name (with a type, through a condition), through a local helper.
  assert.equal(found("return moveKey(addGroup(latest, name, id), key, id);").length, 1);
  assert.equal(found("const made = addGroup(latest, name, id);\nreturn moveKey(made, key, id);").length, 1);
  assert.equal(found("const made: BoxGroups = addGroup(latest, name, id);\nreturn moveKey(made, key, id);").length, 1);
  assert.equal(
    found(
      "const renamed = renames.size === 0 ? latest : renameGroups(latest, renames);\nreturn adding ? addGroup(renamed, text, newGroupId(renamed)) : renamed;",
    ).length,
    1,
  );
  assert.equal(
    found("const add = (d: BoxGroups) => addGroup(d, name, id);\nreturn moveKey(add(latest), key, id);").length,
    1,
  );
  assert.equal(
    found("function add(d: BoxGroups) { return addGroup(d, name, id); }\nreturn moveKey(add(latest), key, id);").length,
    1,
  );
  // A step of allOrNone made of two changes is found too; allOrNone's steps of one change each pass.
  assert.equal(found("return allOrNone((d) => moveKey(addGroup(d, name, id), key, id))(latest);").length, 1);
  assert.deepEqual(found("return allOrNone((d) => addGroup(d, name, id), (d) => moveKey(d, key, id))(latest);"), []);
  const files = sourcesIn(["client", "shared"]);
  assert.ok(
    files.some(([f]) => f === "client/box-groups-dialogs.ts") && files.some(([f]) => f === "client/box-work.tsx"),
  );
  for (const [file, source] of files.filter(([f]) => f !== "shared/box-groups.ts")) {
    assert.deepEqual(severalChanges(file, source, changes), [], file);
  }
});

test("A8: one composition: a client file switches a service on only through switchServiceOn (the picker) or addSingleService, calls setSingleService only to switch one off, and setAssignment only to drop a project's own list (null); a list made from the one a project has goes through changeProjectList", () => {
  const calls = (name: string) =>
    sourcesIn(["client"]).flatMap(([file, code]) =>
      nodesIn(parseSource(file, code))
        .filter(
          (n): n is ts.CallExpression =>
            ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name,
        )
        .map((call): [string, string[]] => [file, call.arguments.map(printed)]),
    );
  assert.deepEqual(
    calls("setSingleService").map(([file, args]) => [file, args[2]]),
    [["client/assigned-services-view.ts", "false"]],
  );
  assert.deepEqual(
    calls("switchServiceOn").map(([file]) => file),
    ["client/assigned-services-view.ts"],
  );
  // The sheet's write, and its preview, which tries the write on the document as read.
  assert.deepEqual(
    new Set(calls("addSingleService").map(([file]) => file)),
    new Set(["client/project-messages.tsx", "client/connections-sheet-view.ts"]),
  );
  assert.deepEqual(new Set(calls("setAssignment").map(([, args]) => args[2])), new Set(["null"]));
  assert.ok(calls("changeProjectList").some(([file]) => file === "client/project-services.tsx"));
});

test("SVG stands in one file of the client, the page of the frame behind the Connections page's cards: no other names it, by text, so a comment fails too", () => {
  const dir = join(ROOT, "client");
  const naming = readdirSync(dir).filter((file) =>
    /react-native-svg|<svg|<Svg/i.test(readFileSync(join(dir, file), "utf8")),
  );
  assert.deepEqual(naming, ["connections-frame.tsx"]);
});

test("the answer of a press takes the place of a tab's read in one place only, which looks whether another read began meanwhile", () => {
  const places = sourcesIn(["client"]).flatMap(([file, code]) => (code.includes("setQueryData(") ? [file] : []));
  // The other two set what no query of theirs reads by itself.
  assert.deepEqual(places.sort(), ["client/connection-state.ts", "client/overview.tsx", "client/read-again.ts"]);
});
