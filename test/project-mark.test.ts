// A project's mark before its name (invariant L9): Paseo's project icon, drawn by one component
// (`ProjectMark` in client/visuals.tsx) in the lists that name a project, hidden from screen readers, keeping its slot
// without a reference; the references kept by `useTabProjects`; and that no name is cut beside the mark.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { ProjectRef } from "@getpaseo/plugin/client";
import { PROJECT_MARK } from "../client/shapes";
import { tabProjectsOf } from "../client/tab-projects";
import {
  functionIn,
  initializers,
  jsx,
  jsxIn,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  returnedJsx,
} from "./source-code";
import { ROOT, sourcesIn } from "./sources";

const UI = "@getpaseo/plugin/client/ui";
const VISUALS = "client/visuals.tsx";
/** The list at the left of the Connections page. */
const PICKS = "client/connections-picks.tsx";

/**
 * Where Paseo's `ProjectIcon` is reached outside `ProjectMark`, read as the compiler parses each client file: the
 * name however it is imported, re-exported or renamed (a specifier names it, also as `ProjectIcon as Other`), a
 * namespace import, a run-time `import()` or `require()` or an `export *` of Paseo's UI module (which would reach it by
 * another name), and the name used in `client/visuals.tsx` anywhere but in its import and inside `ProjectMark`. Empty
 * when only `ProjectMark` draws it.
 */
function iconOutsideMark(files: ReadonlyArray<readonly [string, string]>): string[] {
  const found: string[] = [];
  for (const [file, code] of files) {
    const source = parseSource(file, code);
    const mark = source.statements.find(
      (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "ProjectMark",
    );
    const inside = (n: ts.Node) => file === VISUALS && mark !== undefined && n.pos >= mark.pos && n.end <= mark.end;
    for (const n of nodesIn(source)) {
      if (
        ts.isImportDeclaration(n) &&
        ts.isStringLiteral(n.moduleSpecifier) &&
        n.moduleSpecifier.text === UI &&
        n.importClause?.namedBindings !== undefined &&
        ts.isNamespaceImport(n.importClause.namedBindings)
      ) {
        found.push(`${file}: ${printed(n)}`);
      }
      const runTime = (call: ts.CallExpression) =>
        call.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(call.expression) && call.expression.text === "require");
      if (ts.isCallExpression(n) && runTime(n) && n.arguments.some((a) => ts.isStringLiteralLike(a) && a.text === UI)) {
        found.push(`${file}: ${printed(n)}`);
      }
      // `export * from` and `export * as ui from` hand the whole module on; a named re-export names ProjectIcon below.
      if (
        ts.isExportDeclaration(n) &&
        n.moduleSpecifier !== undefined &&
        ts.isStringLiteral(n.moduleSpecifier) &&
        n.moduleSpecifier.text === UI &&
        (n.exportClause === undefined || ts.isNamespaceExport(n.exportClause))
      ) {
        found.push(`${file}: ${printed(n)}`);
      }
      if (!ts.isIdentifier(n) || n.text !== "ProjectIcon") continue;
      const imported = ts.isImportSpecifier(n.parent) && ts.isNamedImports(n.parent.parent);
      const fromUi =
        imported &&
        ts.isStringLiteral(n.parent.parent.parent.parent.moduleSpecifier) &&
        n.parent.parent.parent.parent.moduleSpecifier.text === UI;
      const plainImport = fromUi && ts.isImportSpecifier(n.parent) && n.parent.propertyName === undefined;
      if (file === VISUALS && (inside(n) || plainImport)) continue;
      found.push(`${file}: ${printed(n.parent)}`);
    }
  }
  return found;
}

test("L9: Paseo's ProjectIcon is drawn only inside ProjectMark", () => {
  assert.deepEqual(iconOutsideMark(sourcesIn(["client"])), []);
});

test("L9: the icon check finds ProjectIcon however it is reached: another file, a renamed import, the UI module as a namespace, at run time or re-exported, a use outside ProjectMark", () => {
  const visuals = readFileSync(join(ROOT, VISUALS), "utf8");
  const shapes: Array<[string, string]> = [
    ["client/boxes-screen.tsx", `import { ProjectIcon } from "${UI}";\n`],
    ["client/boxes-screen.tsx", `import { ProjectIcon as Face } from "${UI}";\n`],
    ["client/boxes-screen.tsx", `import * as ui from "${UI}";\nconst Face = ui["ProjectIcon"];\n`],
    ["client/boxes-screen.tsx", `const ui = import("${UI}");\n`],
    ["client/boxes-screen.tsx", `const ui = require("${UI}");\n`],
    ["client/boxes-screen.tsx", `export * from "${UI}";\n`],
    ["client/boxes-screen.tsx", `export { ProjectIcon } from "${UI}";\n`],
    [
      VISUALS,
      `${visuals}\nexport function Other({ project }: { project: ProjectRef }) { return <ProjectIcon project={project} />; }\n`,
    ],
    [
      VISUALS,
      `${visuals.replace(/(import \{[^}]*\bProjectIcon)(\b[^}]*\} from "@getpaseo\/plugin\/client\/ui";)/, "$1 as Face$2")}\n`,
    ],
  ];
  assert.notEqual(shapes.at(-1)![1], `${visuals}\n`, "the renamed import was planted");
  for (const [file, code] of shapes) assert.notDeepEqual(iconOutsideMark([[file, code]]), [], code.slice(-160));
});

test("L9: ProjectMark is the project icon at its size, hidden from screen readers, in a slot of the same size with or without a reference", () => {
  assert.deepEqual(PROJECT_MARK, { size: 16, head: 28, gap: 8 });
  const mark = functionIn(VISUALS, "ProjectMark");
  // Its size: PROJECT_MARK.size at the type scale of Paseo's Interface size, so it grows with the name beside it.
  assert.deepEqual(initializers(mark, "size").map(printed), [
    "typeScale(theme.fontSize).px(head ? PROJECT_MARK.head : PROJECT_MARK.size)",
  ]);
  // One element whatever it is given: no early return, so the slot is always there.
  const returned = returnedJsx(mark);
  assert.equal(returned.length, 1);
  const slot = returned[0]!;
  assert.equal(slot.tag, "View");
  // Hidden on the web (aria-hidden), on iOS (accessibilityElementsHidden) and on Android (no-hide-descendants): the
  // name stands beside it, and the icon's fallback initial is a Text a reader would read.
  assert.deepEqual(
    ["accessibilityElementsHidden", "importantForAccessibility", "aria-hidden"].map((name) =>
      slot.attributes.get(name),
    ),
    ["true", '"no-hide-descendants"', "true"],
  );
  const style = objectOf(slot.values.get("style"));
  assert.deepEqual([style.get("width"), style.get("height"), style.get("flexShrink")], ["size", "size", "0"]);
  // The slot's size does not depend on the reference: it holds only the icon, drawn when a reference is known.
  assert.equal(slot.children.length, 1);
  const icons = jsxIn(mark, "ProjectIcon");
  assert.equal(icons.length, 1);
  assert.equal(icons[0]!.attributes.get("size"), "size");
  const shown = icons[0]!.node.parent;
  assert.ok(ts.isConditionalExpression(shown), printed(shown));
  assert.equal(printed(shown.whenFalse), "null");
  assert.equal(enclosing(shown), slot.node);
});

/** The JSX element `node` stands in, however deep in its expressions. */
function enclosing(node: ts.Node): ts.Node {
  let at = node.parent;
  while (!ts.isJsxElement(at) && !ts.isJsxSelfClosingElement(at)) at = at.parent;
  return at;
}

test("L9: ProjectMark stands before a project's name in every list: Connections' list, a row of the one list, Boxes' rows, the Claude accounts tab's projects, Agent Vault's projects and ProjectName", () => {
  // `ProjectName`, which the places of NAMED below draw: the mark, then the name, in one row.
  const named = functionIn(VISUALS, "ProjectName");
  const [mark, ...rest] = jsxIn(named, "ProjectMark");
  assert.deepEqual(rest, []);
  assert.deepEqual(
    [...mark!.attributes],
    [
      ["id", "project.id"],
      ["refs", "refs"],
      ["theme", "theme"],
    ],
  );
  const [name, ...more] = jsxIn(named, "Text").filter((t) => t.children.includes("{project.name}"));
  assert.deepEqual(more, []);
  assert.ok(mark!.node.getStart() < name!.node.getStart());
  const row = jsx(enclosing(mark!.node));
  assert.equal(enclosing(name!.node), row.node);
  assert.equal(objectOf(row.values.get("style")).get("flexDirection"), '"row"');
  // Connections' list hands it to its line, which draws what it is handed before the name, in one row.
  assert.deepEqual(
    jsxIn(functionIn(PICKS, "PickLine"), "ProjectMark").map((m) => [...m.attributes]),
    [
      [
        ["id", "pick.thing.key"],
        ["refs", "refs"],
        ["theme", "theme"],
      ],
    ],
  );
  const [pick] = jsxIn(functionIn(PICKS, "PickLine"), "Line");
  assert.equal(pick!.attributes.get("title"), "pick.title");
  assert.match(pick!.attributes.get("lead")!, /<ProjectMark id=\{pick\.thing\.key\}/);
  const [press] = returnedJsx(functionIn(PICKS, "Line"));
  assert.deepEqual(
    press!.elements.slice(0, 2).map((e) => [e.tag, e.children]),
    [
      ["View", ["{lead}"]],
      ["Words", ["{title}"]],
    ],
  );
  assert.equal(objectOf(style(press!)).get("flexDirection"), '"row"');
  // A row of the one list (L26) draws it in its slot, which stands before the name, beside its texts in one row; Boxes
  // and Agent Vault hand each project's row the project.
  assert.deepEqual(
    jsxIn(functionIn("client/list.tsx", "LeadSlot"), "ProjectMark").map((m) => [...m.attributes]),
    [
      [
        ["id", "lead.project"],
        ["refs", "lead.refs"],
        ["theme", "theme"],
      ],
    ],
  );
  const listRow = functionIn("client/list.tsx", "Row");
  const slots = jsxIn(listRow, "LeadSlot");
  const titles = jsxIn(listRow, "Text").filter((t) => t.children.includes("{row.title}"));
  assert.deepEqual([slots.length, titles.length], [1, 1]);
  assert.equal(slots[0]!.attributes.get("lead"), "row.lead");
  assert.ok(slots[0]!.node.getStart() < titles[0]!.node.getStart());
  const beside = jsx(enclosing(slots[0]!.node));
  assert.equal(enclosing(enclosing(titles[0]!.node)), beside.node);
  assert.equal(objectOf(beside.values.get("style")).get("flexDirection"), '"row"');
  const given = (file: string, fn: string, name: string) =>
    nodesIn(functionIn(file, fn))
      .filter((n) => ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n))
      .filter((p) => printed(p.name) === name)
      .map((p) => printed(ts.isPropertyAssignment(p) ? p.initializer : p.name));
  const leadsOf = (file: string, fn: string) => given(file, fn, "lead");
  const leads = leadsOf("client/boxes-screen.tsx", "Boxes");
  assert.ok(
    leads.includes('row.projectId === null ? { icon: "Box" } : { project: row.projectId, refs }'),
    leads.join(),
  );
  // Agent Vault's rows: the defaults', which is no project, and one per project, with its mark and its name.
  assert.deepEqual(leadsOf("client/project-services.tsx", "ProjectsSection"), [
    '{ icon: "KeyRound" }',
    "{ project: id, refs }",
  ]);
  assert.deepEqual(given("client/project-services.tsx", "ProjectsSection", "title"), ["DEFAULTS", "title"]);
  // So does the Claude accounts tab with each project, those with an account of their own and the others in what their
  // one row opens, by one maker of rows: its mark, its name, and the sheet with the choice of its account.
  const tab = functionIn("client/claude-screen.tsx", "Projects");
  assert.deepEqual(leadsOf("client/claude-screen.tsx", "Projects"), [
    "{ project: id, refs }",
    // The agents without a project, moved to another account at a limit.
    '{ icon: "Folder" }',
    '{ icon: "Folders" }',
  ]);
  assert.deepEqual(given("client/claude-screen.tsx", "Projects", "title")[0], "title");
  assert.ok(printed(initializers(tab, "rows")[0]!).includes("...rowOf(project)"));
  assert.deepEqual(
    jsxIn(tab, "MoreRows").map((rows) => rows.attributes.get("rows")),
    ["rest.projects.map(rowOf)"],
  );
  // The sheet stands under the project's name with its mark, larger, and the choice of the account is labelled.
  const heads = jsxIn(functionIn("client/project-sheet.tsx", "Sheet"), "Dialog");
  assert.deepEqual(
    heads.map((d) => [d.attributes.get("title"), d.attributes.get("icon")]),
    [["asWritten(title)", "<ProjectMark id={id} refs={work.refs} head theme={theme}/>"]],
  );
  const choices = jsxIn(functionIn("client/project-sheet.tsx", "Sheet"), "ProjectAccount");
  assert.deepEqual(
    choices.map((c) => [c.attributes.get("id"), c.attributes.get("label")]),
    [["id", '"Account"']],
  );
  assert.equal(
    printed(
      jsxIn(functionIn("client/project-account.tsx", "ProjectAccount"), "SettingsSelect")[0]!.values.get("label")!,
    ),
    "label",
  );
  // And nowhere else: these lists are every use.
  const uses = sourcesIn(["client"]).flatMap(([file, code]) =>
    jsxIn(parseSource(file, code), "ProjectMark").map(() => file),
  );
  assert.deepEqual(uses.sort(), [PICKS, "client/list.tsx", "client/project-sheet.tsx", VISUALS]);
});

/** Where a project is named through `ProjectName`, with the project each hands it: what a schedule's row opens in Scheduled runs. */
const NAMED = [{ file: "client/sb-runs-screen.tsx", fn: "RunFacts", projects: ["row.more.project"] }] as const;

/** The rows of a list whose quiet line names a project, each with the project whose mark it starts with (`RowLead`). */
const LED = [
  { file: "client/sb-runs-screen.tsx", fn: "runRow", lead: '{ project: run.project?.id ?? "", refs }' },
  { file: "client/sb-runs-screen.tsx", fn: "goneRow", lead: '{ project: "", refs }' },
  { file: "client/sb-threads-screen.tsx", fn: "threadRow", lead: "{ project: line.to.id, refs }" },
] as const;

/** That each place of NAMED names its projects through `ProjectName`, in `code` (path to code) where given, that these are every use, and that each row of LED starts with its project's mark. */
function namedCheck(code: ReadonlyMap<string, string> = new Map()): void {
  for (const row of LED)
    assert.deepEqual(
      nodesIn(functionIn(row.file, row.fn, code.get(row.file))).flatMap((n) =>
        ts.isPropertyAssignment(n) && printed(n.name) === "lead" ? [printed(n.initializer)] : [],
      ),
      [row.lead],
      row.fn,
    );
  for (const place of NAMED) {
    const fn = functionIn(place.file, place.fn, code.get(place.file));
    assert.deepEqual(
      jsxIn(fn, "ProjectName").map((n) => n.attributes.get("project")),
      [...place.projects],
      place.fn,
    );
  }
  const uses = sourcesIn(["client"]).flatMap(([file, text]) =>
    jsxIn(parseSource(file, code.get(file) ?? text), "ProjectName").map(() => file),
  );
  assert.equal(
    uses.length,
    NAMED.reduce((sum, place) => sum + place.projects.length, 0),
    uses.join(),
  );
}

test("L9: Scheduled runs' More names its project through ProjectName, so with its mark; a row of Scheduled runs and of the threads screen starts with its project's", () => {
  namedCheck();
  // A line that writes a name by hand fails it, and so does a row without the mark.
  for (const [file, line, instead] of [
    [
      "client/sb-runs-screen.tsx",
      "<ProjectName project={row.more.project} refs={refs} theme={theme} value />",
      "<Text>{row.more.project.name}</Text>",
    ],
    ["client/sb-threads-screen.tsx", "lead: { project: line.to.id, refs },", 'lead: { icon: "Box" },'],
  ] as const) {
    const screen = readFileSync(join(ROOT, file), "utf8");
    assert.ok(screen.includes(line), line);
    assert.throws(() => namedCheck(new Map([[file, screen.replace(line, instead)]])), assert.AssertionError, line);
  }
});

/** The style a pressable returns from its style function (`({ pressed }) => ({ … })`). */
function style(element: ReturnType<typeof jsx>): ts.Expression | undefined {
  const value = element.values.get("style");
  return value !== undefined && ts.isArrowFunction(value) && !ts.isBlock(value.body) ? value.body : value;
}

const ref = (id: string): ProjectRef => ({ kind: "project", key: `host-1:${id}`, hostId: "host-1", id });
const group = (key: string, items: ProjectRef[]) => ({ key, title: null, color: null, items });

test("L9: useTabProjects keeps each project's reference by its ID, outside the plain projects the view models read", () => {
  const [a, b, c] = [ref("prj_a"), ref("prj_b"), ref("prj_c")];
  const { projects, refs } = tabProjectsOf(
    [b!, a!, c!],
    [group("/work/shop", [a!]), group("/work/blog", [b!])],
    [group("Shop", [a!]), group("Blog", [b!])],
  );
  // The projects as before: in the order given, folder and title from the groups, the ID where a title is missing.
  assert.deepEqual(projects, [
    { id: "prj_b", rootPath: "/work/blog", title: "Blog" },
    { id: "prj_a", rootPath: "/work/shop", title: "Shop" },
    { id: "prj_c", rootPath: "", title: "prj_c" },
  ]);
  // Each reference, the one Paseo gave, by its project's ID; plain data stays plain.
  assert.deepEqual([...refs.keys()], ["prj_b", "prj_a", "prj_c"]);
  for (const r of [a!, b!, c!]) assert.equal(refs.get(r.id), r);
  for (const p of projects) assert.deepEqual(Object.keys(p).sort(), ["id", "rootPath", "title"]);
  // The hook is that function over Paseo's three lists.
  const hook = functionIn("client/tab-projects.ts", "useTabProjects");
  const returns = nodesIn(hook).filter(ts.isReturnStatement);
  assert.deepEqual(
    returns.map((r) => printed(r.expression!)),
    ["tabProjectsOf(ordered, byFolder, byName)"],
  );
});

test("L9: the mark cuts no name: a row of the one list and a line of Connections' list break a long one into lines beside it", () => {
  for (const [file, fn, tag, name] of [
    ["client/list.tsx", "Row", "Text", "{row.title}"],
    [PICKS, "Line", "Words", "{title}"],
  ] as const) {
    const names = jsxIn(functionIn(file, fn), tag).filter((t) => t.children.includes(name));
    assert.deepEqual(
      names.map((t) => [t.children.join(), t.attributes.get("numberOfLines")]),
      [[name, undefined]],
      file,
    );
  }
});
