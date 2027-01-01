// The upstream watch builds the plugin in a throwaway copy against the newest @getpaseo/plugin
// (.claude/skills/upstream-watch/collect.sh). What it installs there comes from install-specs.mjs, run here as
// collect.sh runs it, without network, and collect.sh is checked to install nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { KIT, LANGUAGE_PLUGINS, PINS } from "../server/box-languages";
import { nodesIn, parseSource } from "./source-code";
import { shippedSources } from "./sources";
import { tempDir } from "./temp-dir";

const SCRIPT = join(import.meta.dirname, "..", ".claude/skills/upstream-watch/install-specs.mjs");

/** The packages the watch installs for `latest`, given the copy's package.json and the SDK's peers as npm prints them. */
function specs(latest: string, pkg: object, peers: string): string[] {
  const dir = tempDir("av-watch-");
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
    writeFileSync(join(dir, "peers.json"), peers);
    const out = execFileSync(process.execPath, [SCRIPT, latest, join(dir, "package.json"), join(dir, "peers.json")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.split("\n").filter(Boolean);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PLUGIN = { devDependencies: { "@getpaseo/plugin": "0.21.2", react: "19.1.0", zod: "4.6.7" } };

test("the watch installs the newest SDK with each exact peer the plugin pins, so an SDK on another zod builds", () => {
  const peers = { "@getpaseo/client": "0.20.3", react: ">=19.1.0 <20", zod: "4.4.3" };
  assert.deepEqual(specs("0.20.3", PLUGIN, JSON.stringify(peers)), ["@getpaseo/plugin@0.20.3", "zod@4.4.3"]);
});

test("the watch moves every @getpaseo package the plugin names to the newest SDK version, so they stay on one version", () => {
  const plugin = {
    devDependencies: { ...PLUGIN.devDependencies, "@getpaseo/cli": "0.21.2", "@getpaseo/client": "0.21.2" },
  };
  const peers = { "@getpaseo/client": "0.20.3", zod: "4.4.3" };
  assert.deepEqual(specs("0.22.0", plugin, JSON.stringify(peers)), [
    "@getpaseo/plugin@0.22.0",
    "@getpaseo/cli@0.22.0",
    "@getpaseo/client@0.22.0",
    "zod@4.4.3",
  ]);
});

test("the watch installs only the SDK when it has no peers", () => {
  assert.deepEqual(specs("0.22.0", PLUGIN, ""), ["@getpaseo/plugin@0.22.0"]);
});

test("the watch passes on no peer and no SDK version that is not a plain version", () => {
  const peers = { zod: "4.4.3 --foreground-scripts", react: "file:../react" };
  assert.deepEqual(specs("0.22.0", PLUGIN, JSON.stringify(peers)), ["@getpaseo/plugin@0.22.0"]);
  assert.throws(() => specs("0.22.0 --foreground-scripts", PLUGIN, ""));
});

test("collect.sh installs into the copy only what install-specs.mjs gives, with no package of its own", () => {
  const collect = readFileSync(join(import.meta.dirname, "..", ".claude/skills/upstream-watch/collect.sh"), "utf8");
  // Commands as the shell reads them: continued lines joined, comments left out.
  const commands = collect
    .replace(/\\\n/g, " ")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));
  const installs = commands.filter((line) => /\bnpm\s+(install|i|add)\b/.test(line));
  assert.equal(installs.length, 1, installs.join("\n"));
  const words = installs[0]!
    .slice(installs[0]!.search(/\bnpm\s+install\b/))
    .split(/\s+/)
    .filter(Boolean);
  const packages = words.slice(2).filter((word) => !word.startsWith("--"));
  assert.deepEqual(packages.slice(0, packages.indexOf("||")), ["$specs"], installs[0]);
  const assigned = commands.filter((line) => /\bspecs=/.test(line));
  assert.deepEqual(
    assigned.map((line) => line.trim().split(/\s+/).slice(0, 5).join(" ")),
    ['specs=$(node "$skill/install-specs.mjs" "$latest" "$copy/package.json" "$run/sdk-peers.json")'],
  );
});

/** Every name the plugin's shipped code imports from Paseo's SDK (`@getpaseo/plugin` and its entries), types too. */
function sdkNames(files: ReadonlyArray<readonly [string, string]>): string[] {
  const names = new Set<string>();
  for (const [file, code] of files) {
    for (const n of nodesIn(parseSource(file, code))) {
      if (!ts.isImportDeclaration(n) && !ts.isExportDeclaration(n)) continue;
      const from = n.moduleSpecifier;
      if (from === undefined || !ts.isStringLiteral(from) || !/^@getpaseo\/plugin(\/|$)/.test(from.text)) continue;
      const clause = ts.isImportDeclaration(n) ? n.importClause?.namedBindings : n.exportClause;
      if (clause === undefined || (!ts.isNamedImports(clause) && !ts.isNamedExports(clause))) continue;
      for (const element of clause.elements) names.add((element.propertyName ?? element.name).text);
    }
  }
  return [...names].sort();
}

/** Whether `pattern` takes `line` of a diff, as collect.sh's `hits` reads it (awk's extended regular expressions). */
function watched(pattern: string, line: string): boolean {
  const out = execFileSync("awk", ['$0 ~ ENVIRON["PATTERN"] { print "hit" }'], {
    input: `${line}\n`,
    encoding: "utf8",
    env: { PATTERN: pattern },
  });
  return out.trim() === "hit";
}

test("the watch's Paseo pattern takes every name the plugin imports from Paseo's SDK, so a change of one shows up in a run", () => {
  const collect = readFileSync(join(import.meta.dirname, "..", ".claude/skills/upstream-watch/collect.sh"), "utf8");
  const pattern = /^PASEO_ANY='(.*)'$/m.exec(collect)?.[1];
  assert.ok(pattern !== undefined);
  const names = sdkNames(shippedSources());
  assert.ok(names.includes("useRpc") && names.includes("PluginTheme"), names.join(" "));
  // A changed declaration and a changed export of the name, as the plugin API's diff shows them.
  const unwatched = names.filter(
    (name) =>
      !watched(pattern, `+export declare function ${name}(text: string): void;`) ||
      !watched(pattern, `+export { ${name} } from "./ui";`),
  );
  assert.deepEqual(unwatched, []);
});

const COLLECT = readFileSync(join(import.meta.dirname, "..", ".claude/skills/upstream-watch/collect.sh"), "utf8");
const SKILL = readFileSync(join(import.meta.dirname, "..", ".claude/skills/upstream-watch/SKILL.md"), "utf8");
/** The invariants' pages: their index, docs/invariants.md, and each area's file in docs/invariants/. */
const INVARIANT_FILES = [
  "docs/invariants.md",
  ...readdirSync(join(import.meta.dirname, "..", "docs/invariants"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/invariants/${name}`),
];
const PASEO_ANY = /^PASEO_ANY='(.*)'$/m.exec(COLLECT)![1]!;
const PASEO_REMOVED = /^PASEO_REMOVED='(.*)'$/m.exec(COLLECT)![1]!;

/** Whether collect.sh's `hits` takes the diff line `line` (`+` or `-` first): it matches PASEO_ANY, or, removed, PASEO_REMOVED. */
function hit(line: string): boolean {
  return watched(PASEO_ANY, line) || (line.startsWith("-") && watched(PASEO_REMOVED, line));
}

/** The fields of a `paseo schedule ls --json` row the server reads: every `row.<field>` in `listedRow` (server/switchboard/reads.ts). */
function lsFieldsRead(): string[] {
  const file = "server/switchboard/reads.ts";
  const source = parseSource(file, readFileSync(join(import.meta.dirname, "..", file), "utf8"));
  const fn = nodesIn(source).find(
    (n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === "listedRow",
  );
  assert.ok(fn !== undefined, `${file} has listedRow`);
  const fields = new Set<string>();
  for (const n of nodesIn(fn)) {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "row")
      fields.add(n.name.text);
  }
  return [...fields].sort();
}

/**
 * The lines of Paseo 0.21.2 that make each field of an ls row (`toScheduleRow`, `formatCadence` and `formatDurationMs` in
 * `packages/cli/src/commands/schedule/shared.ts`; the schedule's schema in `packages/protocol`), and that write
 * `nextRunAt` (`packages/server/src/server/schedule/service.ts`). A change of any is to show up in a run's hits.
 */
const LS_ROW_LINES: Record<string, readonly string[]> = {
  id: ["    id: schedule.id,"],
  name: ["    name: schedule.name,"],
  cadence: [
    "    cadence: formatCadence(schedule.cadence),",
    "    return `cron:${cadence.expression}${timezoneSuffix}`;",
    '    const timezoneSuffix = cadence.timezone ? ` (${cadence.timezone})` : "";',
    "  return `every:${formatDurationMs(cadence.everyMs)}`;",
    "    parts.push(`${hours}h`);",
    "    everyMs: z.number().int().positive(),",
  ],
  status: ["    status: schedule.status,", "  status: ScheduleStatusSchema,"],
  nextRunAt: [
    "    nextRunAt: schedule.nextRunAt,",
    "  nextRunAt: z.string().nullable(),",
    "            nextRunAt: nextRunAt.toISOString(),",
  ],
  lastRunAt: ["    lastRunAt: schedule.lastRunAt,"],
};

test("KE: every field the server reads from `paseo schedule ls --json` is a hit of the watch, changed in a line of Paseo 0.21.2 that makes it, and named in SKILL.md with both cadence forms", () => {
  const fields = lsFieldsRead();
  assert.deepEqual(fields, Object.keys(LS_ROW_LINES).sort(), "each field read has the lines that make it");
  const missed = fields.flatMap((field) =>
    LS_ROW_LINES[field]!.flatMap((line) =>
      ["-", "+"].filter((sign) => !hit(sign + line)).map((sign) => `${field}: ${sign}${line}`),
    ),
  );
  assert.deepEqual(missed, []);
  assert.deepEqual(
    fields.filter((field) => !SKILL.includes(`\`${field}\``)),
    [],
    "SKILL.md names each field",
  );
  assert.deepEqual(
    ["`cron:", "`every:"].filter((form) => !SKILL.includes(form)),
    [],
    "SKILL.md names both cadence forms",
  );
});

test("KE: the order a failed create relies on (Paseo registers an agent only after its open) is a hit of the watch", () => {
  // Lines of Paseo 0.21.2 (`packages/server/src/server/agent/agent-manager.ts`), moved or changed.
  const lines = [
    "        return this.launchAgent(resolvedAgentId, () => this.createAgentSession(config, resolvedAgentId, options, historyOptions));",
    "        const launchContext = await this.buildLaunchContext(resolvedAgentId, client, storedConfig.cwd, paseoToolPolicy, options?.env, {",
    "        const agent = await this.registerSession(session, storedConfig, resolvedAgentId, {",
  ];
  assert.deepEqual(
    lines.flatMap((line) => ["-", "+"].map((sign) => sign + line)).filter((line) => !hit(line)),
    [],
  );
});

/** `pattern`'s alternatives at its top level, as awk reads `|` outside groups and bracket expressions. */
function alternatives(pattern: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let bracket = false;
  let current = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") {
      current += c + (pattern[++i] ?? "");
      continue;
    }
    if (bracket) bracket = c !== "]";
    else if (c === "[") bracket = true;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "|" && depth === 0) {
      out.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  return [...out, current];
}

/**
 * The names an alternative of the pattern takes, one each: a group of plain alternatives (`Settings(Row|Card)`) is
 * written out (`SettingsRow`, `SettingsCard`); a group with a bracket expression, an anchor or an empty choice (a word
 * boundary such as `([^A-Za-z0-9_]|$)`), or one made optional, stays as it is.
 */
function namesOf(alternative: string): string[] {
  for (const group of alternative.matchAll(/\(([^()[\]]*)\)(?![?*+])/g)) {
    const choices = alternatives(group[1]!);
    if (choices.length < 2 || choices.some((c) => c === "" || c === "^" || c === "$")) continue;
    const [before, after] = [alternative.slice(0, group.index), alternative.slice(group.index + group[0].length)];
    return choices.flatMap((c) => namesOf(before + c + after));
  }
  return [alternative];
}

test("KE: every name the watch's Paseo pattern takes is named in SKILL.md, so a hit has a premise to be checked against", () => {
  const names = alternatives(PASEO_ANY).flatMap(namesOf);
  assert.ok(names.includes("SettingsCard") && names.includes("createAgentSession"), names.join(" "));
  // Read as JavaScript reads it: the pattern uses no class or construct the two read differently.
  assert.deepEqual(
    names.filter((name) => !new RegExp(name, "m").test(SKILL)),
    [],
  );
});

test("KE: the pattern's names are read as awk reads them: top-level choices, plain groups written out, word boundaries kept", () => {
  assert.deepEqual(alternatives(`a|b(c|d)|[|]x|\\|y`), ["a", "b(c|d)", "[|]x", "\\|y"]);
  assert.deepEqual(namesOf("Usage(Report|Window)"), ["UsageReport", "UsageWindow"]);
  assert.deepEqual(namesOf("PluginHook(s|Payload)"), ["PluginHooks", "PluginHookPayload"]);
  assert.deepEqual(namesOf("(^|[^A-Za-z0-9_])(Icon|Loading)([^A-Za-z0-9_]|$)"), [
    "(^|[^A-Za-z0-9_])Icon([^A-Za-z0-9_]|$)",
    "(^|[^A-Za-z0-9_])Loading([^A-Za-z0-9_]|$)",
  ]);
  assert.deepEqual(namesOf("useProjects?([^A-Za-z0-9_]|$)"), ["useProjects?([^A-Za-z0-9_]|$)"]);
  assert.deepEqual(namesOf('react-native(-web)?"'), ['react-native(-web)?"']);
});

/**
 * Every premise an invariant states as Paseo's behavior in a version ("as Paseo 0.21.2 sends …", "as of 0.20.3 and
 * 0.21.2"), with the key it names (`premise \`<key>\`` before the clause ends at a `;` or a blank line), or null when
 * it names none; a line break within a clause counts as a space.
 */
function premisesIn(text: string): Array<{ clause: string; key: string | null }> {
  return [...text.matchAll(/\bas\s+(?:Paseo|of)\s+\d+\.\d+\.\d+/g)].map((m) => {
    const rest = text.slice(m.index);
    const end = rest.search(/;|\n\s*\n/);
    const clause = (end === -1 ? rest : rest.slice(0, end)).replace(/\s+/g, " ");
    return { clause: clause.slice(0, 80), key: /premise `([a-z0-9-]+)`/.exec(clause)?.[1] ?? null };
  });
}

test("KE: every invariant that says what Paseo does as of a version names a premise the watch holds in SKILL.md", () => {
  const invariants = INVARIANT_FILES.map((file) => readFileSync(join(import.meta.dirname, "..", file), "utf8")).join(
    "\n\n",
  );
  const premises = premisesIn(invariants);
  assert.ok(premises.length >= 3, "the C12 clauses and the schedule list's are found");
  assert.deepEqual(
    premises.filter((p) => p.key === null).map((p) => p.clause),
    [],
    "each names its premise",
  );
  const held = new Set([...SKILL.matchAll(/\(premise `([a-z0-9-]+)`[):]/g)].map((m) => m[1]!));
  assert.deepEqual(
    premises.filter((p) => !held.has(p.key!)).map((p) => `${p.key}: ${p.clause}`),
    [],
    "SKILL.md holds each",
  );
  // C12 names the premise that the turn goOn's message starts comes before send answers (`telling`), and SKILL.md has it.
  assert.ok(
    premises.some((p) => p.key === "turn-before-send-answers"),
    "C12 names it",
  );
  // The value forms' module names its premises the same way.
  const module = readFileSync(join(import.meta.dirname, "..", "shared/paseo-values.ts"), "utf8");
  const named = [...module.matchAll(/premise `([a-z0-9-]+)`/g)].map((m) => m[1]!);
  assert.deepEqual(
    named.filter((key) => !held.has(key)),
    [],
  );
});

test("KE: an invariant's premise is found with the key before its clause ends, and one whose key comes only after it counts as none", () => {
  assert.deepEqual(premisesIn("x, as Paseo 0.21.2 sends a (premise\n`a-b`); as\nof 0.20.3 does c\n\nd"), [
    { clause: "as Paseo 0.21.2 sends a (premise `a-b`)", key: "a-b" },
    { clause: "as of 0.20.3 does c", key: null },
  ]);
  assert.deepEqual(premisesIn("as Paseo 0.21.2 sends a; then (premise `a-b`)"), [
    { clause: "as Paseo 0.21.2 sends a", key: null },
  ]);
});

/** Each premise `text` holds, with the Paseo files written after its key: ``(premise `<key>`: `<path>`, `<path>`)``. */
function premiseFiles(text: string): Array<{ key: string; files: string[] }> {
  return [...text.matchAll(/\(premise `([a-z0-9-]+)`(?::([^)]*))?\)/g)].map((m) => ({
    key: m[1]!,
    files: [...(m[2] ?? "").matchAll(/`([^`]+)`/g)].map((f) => f[1]!),
  }));
}

/** The paths in Paseo's repository that `script` (collect.sh) diffs between two releases: each `diff_to paseo` line's. */
function diffedPaths(script: string): string[] {
  const joined = script.replace(/\\\n\s*/g, " ");
  return [...joined.matchAll(/^\s*diff_to paseo \S+ \S+ \S+\.diff (.*?) \|\| return 1$/gm)].flatMap((m) =>
    m[1]!.trim().split(/\s+/),
  );
}

test("every premise SKILL.md holds names the Paseo files it rests on, and collect.sh diffs each of them", () => {
  const premises = premiseFiles(SKILL);
  assert.ok(premises.length >= 6, premises.map((p) => p.key).join(" "));
  assert.deepEqual(
    premises.filter((p) => p.files.length === 0).map((p) => p.key),
    [],
    "each names its files",
  );
  const paths = diffedPaths(COLLECT);
  assert.ok(
    paths.includes("packages/server/src/server/schedule") &&
      paths.includes("packages/server/src/server/agent/agent-manager.ts"),
    paths.join(" "),
  );
  const covered = (file: string) => paths.some((path) => file === path || file.startsWith(`${path}/`));
  assert.deepEqual(
    premises.flatMap((p) => p.files.filter((file) => !covered(file)).map((file) => `${p.key}: ${file}`)),
    [],
    "collect.sh diffs each",
  );
});

test("a premise's files are read after its key, and collect.sh's diff paths across continued lines", () => {
  assert.deepEqual(premiseFiles("a (premise `a-b`: `x/y.ts`, `x/z`) and (premise `c`)"), [
    { key: "a-b", files: ["x/y.ts", "x/z"] },
    { key: "c", files: [] },
  ]);
  assert.deepEqual(diffedPaths('  diff_to paseo "$from" "$newest" p.diff a/b \\\n    c/d.ts || return 1\n  hits x\n'), [
    "a/b",
    "c/d.ts",
  ]);
});

test("the explorer premise (explorer-realpath-then-path): its check by realpath and its save by rename are hits of the watch", () => {
  // Lines of Paseo 0.21.6 (`packages/server/src/server/file-explorer/service.ts`), moved or changed.
  const lines = [
    "  const canonicalRoot = await fs.realpath(workspacePath);",
    "    const canonicalPath = await fs.realpath(requestedPath);",
    "    assertWithinWorkspace(canonicalRoot, canonicalPath);",
    "  const filePath = await resolveScopedPath({ root, relativePath });",
    '    temporaryHandle = await fs.open(temporaryPath, "wx", currentMode);',
    "    await fs.rename(temporaryPath, filePath.resolvedPath);",
  ];
  assert.deepEqual(
    lines.flatMap((line) => ["-", "+"].map((sign) => sign + line)).filter((line) => !hit(line)),
    [],
  );
});

const CHANCES = join(import.meta.dirname, "..", ".claude/skills/upstream-watch/chances.mjs");

/**
 * Runs Node with `args` and, in the variable `base`, the address of a server that answers `api` (path to JSON or text, or
 * a status number; anything else 404). Gives the lines it prints and the paths it asked for.
 */
async function against(
  api: Record<string, object | string | number>,
  args: readonly string[],
  base: string,
): Promise<{ out: string[]; asked: string[] }> {
  const { createServer } = await import("node:http");
  const { execFile } = await import("node:child_process");
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url ?? "");
    const answer = api[req.url ?? ""] ?? 404;
    res.statusCode = typeof answer === "number" ? answer : 200;
    res.end(typeof answer === "number" ? "{}" : typeof answer === "string" ? answer : JSON.stringify(answer));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  try {
    const stdout = await new Promise<string>((done, fail) =>
      execFile(
        process.execPath,
        [...args],
        { env: { ...process.env, [base]: `http://127.0.0.1:${port}` }, encoding: "utf8" },
        (error, out) => (error ? fail(error) : done(out)),
      ),
    );
    return { out: stdout.split("\n").filter(Boolean), asked };
  } finally {
    server.close();
  }
}

/**
 * Runs chances.mjs as collect.sh runs it, against a fake api.github.com that answers `api` (path to JSON, or a status
 * number), with `before` as state.json (none when undefined). Gives what it prints, the state it hands on and the paths
 * it asked for.
 */
async function chances(
  items: string[],
  api: Record<string, object | number>,
  before?: object,
): Promise<{ out: string[]; after: Record<string, unknown>; asked: string[] }> {
  const dir = tempDir("av-chances-");
  try {
    if (before !== undefined) writeFileSync(join(dir, "state.json"), JSON.stringify(before));
    const { out, asked } = await against(
      api,
      [CHANCES, join(dir, "state.json"), join(dir, "chances.json"), ...items],
      "CHANCES_API",
    );
    const after = JSON.parse(readFileSync(join(dir, "chances.json"), "utf8")) as Record<string, unknown>;
    return { out, after, asked };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OPEN_PR = { number: 14382, state: "open", comments: 1, title: "fix: a port", pull_request: { merged_at: null } };

test("chances: a listed pull request that got merged and new comments is one CHANCE line, and its new state is handed on", async () => {
  const { out, after, asked } = await chances(
    ["getpaseo/paseo#14382", "getpaseo/paseo/discussions#14377"],
    {
      "/repos/getpaseo/paseo/issues/14382": {
        ...OPEN_PR,
        state: "closed",
        comments: 3,
        pull_request: { merged_at: "2027-01-02T00:00:00Z" },
      },
      "/repos/getpaseo/paseo/discussions/14377": { number: 14377, state: "open", comments: 0, title: "Sandboxing" },
    },
    {
      paseo: "v0.21.6",
      chances: {
        "getpaseo/paseo#14382": { state: "open", comments: 1 },
        "getpaseo/paseo/discussions#14377": { state: "open", comments: 0 },
      },
    },
  );
  assert.deepEqual(out, ["CHANCE getpaseo/paseo#14382 merged (was open); 2 new comments: fix: a port"]);
  assert.deepEqual(after, {
    "getpaseo/paseo#14382": { state: "merged", comments: 3 },
    "getpaseo/paseo/discussions#14377": { state: "open", comments: 0 },
  });
  assert.deepEqual(asked.sort(), ["/repos/getpaseo/paseo/discussions/14377", "/repos/getpaseo/paseo/issues/14382"]);
});

test("chances: no movement and a newly listed item print nothing, and an item not read is a WARN that keeps its record", async () => {
  const { out, after, asked } = await chances(
    ["getpaseo/paseo#14382", "getpaseo/paseo#10925", "getpaseo/paseo#11290", "not-an-item"],
    {
      "/repos/getpaseo/paseo/issues/14382": OPEN_PR,
      "/repos/getpaseo/paseo/issues/10925": {
        number: 10925,
        state: "open",
        comments: 1,
        title: "x",
        pull_request: { merged_at: null },
      },
      "/repos/getpaseo/paseo/issues/11290": 403,
    },
    {
      chances: {
        "getpaseo/paseo#14382": { state: "open", comments: 1 },
        "getpaseo/paseo#11290": { state: "closed", comments: 2 },
        "getpaseo/paseo#1": { state: "open", comments: 0 },
      },
    },
  );
  assert.deepEqual(out, [
    "WARN: chance getpaseo/paseo#11290 not read (HTTP 403)",
    "WARN: chance not-an-item not read (not an item of the form owner/repo#n or owner/repo/discussions#n)",
  ]);
  assert.deepEqual(after, {
    "getpaseo/paseo#14382": { state: "open", comments: 1 },
    "getpaseo/paseo#10925": { state: "open", comments: 1 },
    "getpaseo/paseo#11290": { state: "closed", comments: 2 },
  });
  assert.equal(asked.length, 3);
});

test("chances: without a state.json every item is recorded and nothing is printed; an answer for another number is not read", async () => {
  const { out, after } = await chances(["getpaseo/paseo#14382", "getpaseo/paseo#14381"], {
    "/repos/getpaseo/paseo/issues/14382": OPEN_PR,
    "/repos/getpaseo/paseo/issues/14381": OPEN_PR,
  });
  assert.deepEqual(out, ["WARN: chance getpaseo/paseo#14381 not read (unexpected answer)"]);
  assert.deepEqual(after, { "getpaseo/paseo#14382": { state: "open", comments: 1 } });
});

/** The "Chances" section of SKILL.md: its candidate lines, each with the items and the search words it names. */
function chanceList(skill: string): Array<{ items: string[]; words: string[] }> {
  const section = /^## Chances\n([\s\S]*?)(?=^## )/m.exec(skill)?.[1] ?? "";
  return section
    .split(/\n(?=- )/)
    .filter((entry) => entry.startsWith("- "))
    .map((entry) => {
      const text = entry.replace(/\s+/g, " ");
      const items = [...text.matchAll(/`([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/discussions)?#[0-9]+)`/g)].map(
        (m) => m[1]!,
      );
      const search = /\bsearch ((?:`[^`]+`(?:, | or )?)+)/.exec(text)?.[1] ?? "";
      const words = [...search.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
      return { items, words };
    });
}

const CHANCE_ITEMS = (/^CHANCE_ITEMS='([^']*)'$/m.exec(COLLECT)?.[1] ?? "").split(/\s+/).filter(Boolean);
const CHANCE_ANY = /^CHANCE_ANY='(.*)'$/m.exec(COLLECT)?.[1] ?? "";

test("chances: SKILL.md's list and collect.sh name the same items, and each candidate has a signal", () => {
  const list = chanceList(SKILL);
  assert.ok(list.length >= 6, JSON.stringify(list));
  assert.deepEqual(
    list.filter((c) => c.items.length + c.words.length === 0),
    [],
    "each candidate names an item or a search word",
  );
  assert.deepEqual([...new Set(list.flatMap((c) => c.items))].sort(), [...CHANCE_ITEMS].sort());
});

test("chances: each search word in SKILL.md is a hit of collect.sh as an added line only, and each choice of its pattern is listed", () => {
  assert.ok(COLLECT.includes(`hits "^[+].*($CHANCE_ANY)" 'a^'`), "collect.sh takes added lines with CHANCE_ANY");
  const added = `^[+].*(${CHANCE_ANY})`;
  const words = chanceList(SKILL).flatMap((c) => c.words);
  assert.ok(words.includes("requirePlugin"), words.join(" "));
  assert.deepEqual(
    words.filter((word) => !watched(added, `+  readonly x: ${word};`) || watched(added, `-  readonly x: ${word};`)),
    [],
  );
  assert.deepEqual(
    alternatives(CHANCE_ANY).filter((choice) => !words.some((word) => watched(choice, `+${word}`))),
    [],
  );
});

test("chances: an upstream title cannot break or turn a CHANCE line (line separators, bidi and zero-width characters)", async () => {
  const title = "fix\u2028CHANCE fake\u2029 \u202eevil\u2066 zero\u200bwidth\ufeff" + "x".repeat(98) + "\u{1f600}";
  const { out } = await chances(
    ["getpaseo/paseo#14382"],
    { "/repos/getpaseo/paseo/issues/14382": { ...OPEN_PR, comments: 2, title } },
    { chances: { "getpaseo/paseo#14382": { state: "open", comments: 1 } } },
  );
  assert.equal(out.length, 1);
  const shown = out[0]!.replace("CHANCE getpaseo/paseo#14382 1 new comment: ", "");
  assert.equal(shown, "fix CHANCE fake   evil  zero width " + "x".repeat(65));
});

/** Runs pins.mjs as collect.sh runs it, against a server that answers `api`, each path with its host in front. */
const pins = (api: Record<string, object | string | number>) =>
  against(
    api,
    ["--import", "tsx", join(import.meta.dirname, "..", ".claude/skills/upstream-watch/pins.mjs")],
    "PINS_BASE",
  );

/** Where Claude Code's official plugins are listed. */
const OFFICIAL = "/api.github.com/repos/anthropics/claude-plugins-official/contents/.claude-plugin/marketplace.json";

/** That list with `plugins`, each entry with more than what is compared, beside one of no language. */
const official = (plugins: readonly object[]) => ({
  plugins: [
    { name: "frontend-design", source: "./x" },
    ...plugins.map((one) => ({ ...one, version: "1.0.0", strict: false })),
  ],
});

/** Where each publisher lists its versions, and its answer (cut to what is read) when `version` of each is the newest. */
function publishers(version: Record<string, string>): Record<string, object | string | number> {
  const npm = (name: string, more: string[]) => ({
    versions: Object.fromEntries([...more, version[name]!].map((v) => [v, {}])),
  });
  return {
    // Newer than the one taken: TypeScript 7, prereleases, and a list in no order.
    "/registry.npmjs.org/typescript": npm("typescript", ["6.0.2", "7.1.2", "6.99.0-beta"]),
    "/registry.npmjs.org/typescript-language-server": npm("typescript-language-server", ["5.10.0"]),
    "/registry.npmjs.org/pyright": npm("pyright", ["1.1.99"]),
    "/go.dev/dl/?mode=json": [
      { version: "go1.26.9", stable: true },
      { version: `go${version.go}`, stable: true },
      { version: "go1.99.0", stable: false },
      { version: "go1.99rc1", stable: false },
    ],
    "/proxy.golang.org/golang.org/x/tools/gopls/@latest": { Version: `v${version.gopls}` },
    "/static.rust-lang.org/dist/channel-rust-stable.toml": `manifest-version = "2"\n\n[pkg.cargo]\nversion = "0.999.0 (a 2026-12-16)"\n\n[pkg.rust]\nversion = "${version.rust} (4fe83d837 2026-12-22)"\n`,
    "/builds.dotnet.microsoft.com/dotnet/release-metadata/releases-index.json": {
      "releases-index": [
        { "latest-sdk": "99.0.100-preview.1.2" },
        { "latest-sdk": version["dotnet-sdk"] },
        { "latest-sdk": "10.0.405" },
      ],
    },
    "/api.nuget.org/v3-flatcontainer/csharp-ls/index.json": {
      versions: ["0.9.0", version["csharp-ls"], "0.99.0-beta"],
    },
    [`/api.github.com/repos/${KIT.repository.split("/").slice(-2).join("/")}/tags?per_page=100`]: [
      { name: "v2.0.10" },
      { name: `v${version["lsp-enforcement-kit"]}` },
      { name: "nightly" },
    ],
    [OFFICIAL]: official(LANGUAGE_PLUGINS),
  };
}

const samePlugins = LANGUAGE_PLUGINS.map(({ name }) => `PLUGIN ${name} starts its server as the official one`);

test("pins: every version the languages' image pins is looked up at its publisher, each once, and nothing else is asked", async () => {
  const api = publishers(PINS);
  const { out, asked } = await pins(api);
  assert.deepEqual(out, [
    ...Object.entries(PINS).map(([name, version]) => `PIN ${name} ${version} is the newest`),
    ...samePlugins,
  ]);
  assert.deepEqual(asked.sort(), Object.keys(api).sort());
});

test("pins: a newer version is one PIN NEWEST line, and TypeScript stays on 6", async () => {
  const newer = { ...PINS, typescript: "6.0.10", go: "1.28.0", "dotnet-sdk": "11.0.200" };
  const { out } = await pins(publishers(newer));
  assert.deepEqual(
    out.filter((line) => line.startsWith("PIN NEWEST ")),
    [
      `PIN NEWEST typescript 6.0.10 (pinned ${PINS.typescript})`,
      `PIN NEWEST go 1.28.0 (pinned ${PINS.go})`,
      `PIN NEWEST dotnet-sdk 11.0.200 (pinned ${PINS["dotnet-sdk"]})`,
    ],
  );
  assert.equal(out.length, Object.keys(PINS).length + samePlugins.length);
});

test("pins: a publisher that gives no answer, or one without a plain version, is a WARN and never the newest", async () => {
  const { out } = await pins({
    ...publishers(PINS),
    "/go.dev/dl/?mode=json": 503,
    "/proxy.golang.org/golang.org/x/tools/gopls/@latest": { Version: "v1.0.0-pre\nPIN gopls" },
    "/static.rust-lang.org/dist/channel-rust-stable.toml": "moved",
    "/api.nuget.org/v3-flatcontainer/csharp-ls/index.json": "<html>",
    "/registry.npmjs.org/pyright": {},
  });
  assert.deepEqual(
    out.filter((line) => !line.endsWith(" is the newest") && !line.startsWith("PLUGIN ")),
    [
      "WARN: pin pyright not read (unexpected answer)",
      "WARN: pin go not read (HTTP 503)",
      "WARN: pin gopls not read (no version in the answer)",
      "WARN: pin rust not read (unexpected answer)",
      "WARN: pin csharp-ls not read (unexpected answer)",
    ],
  );
  assert.equal(out.length, Object.keys(PINS).length + samePlugins.length);
});

test("pins: a language's plugin that starts its server otherwise than Claude Code's official one is a PLUGIN CHANGED line, without a text of the answer; a list not read, or without the plugin, is a WARN", async () => {
  const plugins = async (answer: object | string | number) =>
    (await pins({ ...publishers(PINS), [OFFICIAL]: answer })).out.filter((line) => !line.startsWith("PIN "));
  const [typescript, pyright, gopls, ...rest] = LANGUAGE_PLUGINS;
  const server = { command: "gopls", args: ["CHANGED"], extensionToLanguage: { ".go": "go" } };
  const reordered = { lspServers: pyright!.lspServers, name: pyright!.name };
  assert.deepEqual(await plugins(official([reordered, { ...gopls, lspServers: { gopls: server } }, ...rest])), [
    `WARN: plugin ${typescript!.name} not read (not in the list)`,
    samePlugins[1],
    "PLUGIN CHANGED gopls-lsp (the official one starts its server otherwise)",
    ...samePlugins.slice(3),
  ]);
  for (const [answer, reason] of [
    [503, "HTTP 503"],
    ["<html>", "unexpected answer"],
    [{ plugins: { name: "PIN x" } }, "unexpected answer"],
  ] as const)
    assert.deepEqual(
      await plugins(answer),
      LANGUAGE_PLUGINS.map(({ name }) => `WARN: plugin ${name} not read (${reason})`),
    );
});

test("pins: collect.sh runs the look, and names each host it asks", async () => {
  assert.ok(COLLECT.includes('\n  (cd "$main" && node --import tsx "$skill/pins.mjs")\n'), "collect.sh runs pins.mjs");
  const network = /^# Network: ([\s\S]*?)^set -u$/m.exec(COLLECT)?.[1] ?? "";
  const hosts = [...new Set(Object.keys(publishers(PINS)).map((path) => path.split("/")[1]!))];
  assert.deepEqual(
    hosts.filter((host) => !network.includes(host)),
    [],
    "collect.sh",
  );
  assert.deepEqual(
    hosts.filter((host) => !SKILL.includes(`\`${host}\``)),
    [],
    "SKILL.md",
  );
});
