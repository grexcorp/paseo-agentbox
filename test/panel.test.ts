// What the workspace panel and the badge on a workspace's row say (their views in client/claude-view.ts; client/panel.tsx
// and client/badge.tsx themselves cannot run in Node, so what they draw is read from their code).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { badgeView, panelRows, sessionView, type PanelRow } from "../client/claude-view";
import { yearClock } from "../client/clock";
import type { ProjectStatus } from "../shared/rpc";
import { DEFAULT_SETTINGS, UNTRUSTED_KEY, type Settings } from "../shared/settings";
import { functionIn, holderOf, jsxIn, nodesIn, parseSource, printed, returnedJsx } from "./source-code";
import { ROOT } from "./sources";

const UNTIL = "2026-12-24T14:05:00.000Z";
const FAILED = { message: "Infisical answers 403", at: "2026-12-23T09:00:00.000Z" };

const status = (patch: Partial<ProjectStatus> = {}): ProjectStatus => ({
  projectId: "p-shop",
  assigned: ["github"],
  usable: ["github"],
  dropped: [],
  conflicts: [],
  session: { expiresAt: UNTIL, createdAt: "2026-12-23T14:05:00.000Z", services: ["github"] },
  liveSessions: 1,
  lastError: null,
  restartNeeded: null,
  untrusted: false,
  ...patch,
});

/** A row as it is read: its title, its line, and its pill and its button where it has them. */
const read = ({ title, line, pill, button }: PanelRow) =>
  [title, [line.look, line.text].filter(Boolean).join(" · "), pill?.word, button?.label].filter(Boolean).join(" | ");

const code = (file: string) => parseSource(file, readFileSync(join(ROOT, file), "utf8"));

test("the panel of a blocked workspace says it gets no session, never until when one is valid", () => {
  for (const [what, answer] of [
    ["the project has a session", status()],
    ["the project has older ones too", status({ liveSessions: 3 })],
    ["the project has none", status({ session: null, liveSessions: 0 })],
    ["the project has no services", status({ assigned: [], session: null })],
    ["the status is not read yet", undefined],
  ] as const) {
    const { line, pill } = sessionView(answer, true);
    assert.equal(line, "No session: you haven't allowed this workspace", what);
    assert.deepEqual(pill, { tone: "warning", word: "Blocked" }, what);
    // Nor does another row speak of a session that is not this workspace's.
    const rows = panelRows(answer, true, []);
    assert.deepEqual(
      rows.map(read),
      [
        "Untrusted workspace | From a fork's change request. Allow it only after you checked the code. | Allow Sessions",
        "Session | No session: you haven't allowed this workspace | Blocked",
      ],
      what,
    );
    assert.ok(!rows.some((row) => row.opens !== undefined), what);
  }
  assert.match(sessionView(status(), false).line, /^Valid until /);
});

test("the panel's session in one line, with a pill only where it asks for a look", () => {
  const until = yearClock(Date.parse(UNTIL));
  const cases: [ProjectStatus | undefined, string][] = [
    [undefined, "Session | Checking… | Checking"],
    [status(), `Session | Valid until ${until} for 1 service`],
    [status({ session: { ...status().session!, expiresAt: null } }), "Session | Valid without an end for 1 service"],
    [status({ lastError: FAILED }), `Session | Valid until ${until} for 1 service | Needs a look`],
    [status({ session: null }), "Session | The next agent or terminal start fetches one"],
    [
      status({ session: null, lastError: FAILED }),
      "Session | The next agent or terminal start fetches one | Not working",
    ],
    [status({ assigned: [], session: null }), "Session | No services assigned, so launches get no session"],
  ];
  assert.deepEqual(
    cases.map(([answer]) => read(panelRows(answer, false, []).find((row) => row.key === "session")!)),
    cases.map(([, said]) => said),
  );
  // Which services it is for stands in the opened row.
  const session = { ...status().session!, services: ["github", "gitea"] };
  assert.deepEqual(panelRows(status({ session }), false, [])[0]!.opens, ["It gives access to github and gitea."]);
});

test("the panel says first what has to be done, then the session, then what is wrong with it, one row each", () => {
  const everything = status({
    liveSessions: 3,
    lastError: FAILED,
    dropped: ["mail"],
    conflicts: ["Both reach git.example."],
    restartNeeded: { agents: 2, terminals: 1, reason: "the session expired" },
  });
  const rows = panelRows(everything, false, ["Set the Infisical URL", "Set the proxy URL"]);
  assert.deepEqual(rows.map(read), [
    "Not set up on this host | Set the Infisical URL, and 1 more",
    `Session | Valid until ${yearClock(Date.parse(UNTIL))} for 1 service | Needs a look`,
    "2 older sessions | Stay valid until they expire, or you revoke all",
    `Last error | Infisical answers 403 · ${yearClock(Date.parse(FAILED.at))}`,
    "Not granted any more | mail · New sessions leave them out",
    "Conflict | Both reach git.example.",
    "Restart needed | 2 agents have no access. Reopening interrupts a running step. | Reopen Agents",
  ]);
  const opens = (key: string) => rows.find((row) => row.key === key)!.opens;
  assert.equal(opens("setup"), "settings", "the whole row leads to the settings");
  assert.deepEqual(opens("restart"), [
    "Why: the session expired.",
    "1 terminal started with a session that has ended.",
    "Close the terminals that are still open and open them again.",
  ]);
  // Terminals alone can't be opened again from here, only forgotten.
  const terminals = panelRows(
    status({ restartNeeded: { agents: 0, terminals: 2, reason: "you revoked it" } }),
    false,
    [],
  );
  assert.equal(read(terminals.at(-1)!), "Restart needed | 2 terminals started with a session that has ended | Dismiss");
  assert.deepEqual(terminals.at(-1)!.opens, [
    "Why: you revoked it.",
    "Close the terminals that are still open and open them again.",
  ]);
  // Each row's key stands once: what a press left to say is shown under the row of its key.
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
});

test("a workspace's row has a badge only where the workspace is blocked and its project has services it would get", () => {
  const settings = (patch: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...patch });
  const own = settings({ assignments: { "p-shop": ["github", "gitea"] } });
  const none = settings({ assignments: { "p-shop": [] }, defaultServices: ["github"] });
  const blocked = { label: "Blocked", spoken: "Agent Vault: No session: you haven't allowed this workspace" };
  assert.deepEqual(badgeView(own, "p-shop", true), blocked);
  assert.equal(badgeView(own, "p-shop", false), null, "allowed: its services are no news");
  assert.equal(badgeView(none, "p-shop", true), null, "blocked, but there is no service it would get");
  assert.equal(badgeView(none, "p-shop", false), null);
  // The services every project without a list of its own gets count as its project's, and a workspace without a project
  // has none.
  const defaults = settings({ defaultServices: ["github"] });
  assert.deepEqual(badgeView(defaults, "p-shop", true), blocked);
  assert.equal(badgeView(defaults, null, true), null);
});

test("the badge reads only the saved settings and the workspace's own metadata, since every row of the sidebar has one", () => {
  const badge = functionIn("client/badge.tsx", "VaultBadge");
  const calls = nodesIn(badge).flatMap((n) => (ts.isCallExpression(n) ? [printed(n.expression)] : []));
  assert.deepEqual(calls, ["useWorkspace", "useVaultSettings", "badgeView"]);
  // Of the workspace its project and the mark an untrusted one has, nothing else.
  const selected = nodesIn(badge).find((n) => ts.isArrowFunction(n))!;
  assert.equal(printed(selected), "(w) => ({ projectId: w.projectId, untrusted: w.metadata[UNTRUSTED_KEY] === true})");
  assert.equal(UNTRUSTED_KEY, "agentbox.untrusted");
  // What it draws is the view's alone, in the warning colour, and nothing where the view says nothing.
  assert.deepEqual(
    jsxIn(badge).map((e) => [e.tag, Object.fromEntries(e.attributes)]),
    [
      [
        "WorkspaceRowBadge",
        { icon: '"KeyRound"', label: "badge.label", tone: '"warning"', accessibilityLabel: "badge.spoken" },
      ],
    ],
  );
  const returns = nodesIn(badge).flatMap((n) =>
    ts.isReturnStatement(n) && ts.isIfStatement(n.parent)
      ? [`${printed(n.parent.expression)}: ${printed(n.expression!)}`]
      : [],
  );
  assert.deepEqual(returns, ['!workspace || settings.status !== "ready": null', "badge === null: null"]);
});

test("the panel of a workspace without a project says so and offers nothing: no services to assign, no session, nothing to revoke, and no key of an empty ID to write", () => {
  const file = "client/panel.tsx";
  const panel = functionIn(file, "VaultPanel");
  // The project's own panel is drawn only once there is a project's ID, which Paseo gives as null without one.
  assert.deepEqual(
    nodesIn(panel).flatMap((n) => (ts.isIfStatement(n) ? [printed(n)] : [])),
    [
      "if (!workspace) return <Loading />;",
      "if (workspace.projectId === null) return <NoProject compact={layout.compact} theme={theme}/>;",
    ],
  );
  const [own] = jsxIn(panel, "ProjectPanel");
  assert.equal(own!.attributes.get("projectId"), "workspace.projectId");
  // A component of its own per project, so nothing of one is left when the workspace moves to another.
  assert.equal(own!.attributes.get("key"), "workspace.projectId");
  // What it says is one row whose sentence always stands there; nothing in it can be pressed or asks the daemon.
  const without = functionIn(file, "NoProject");
  assert.deepEqual(
    jsxIn(without).map((e) => e.tag),
    ["PanelPage", "Section", "List", "Words"],
  );
  assert.deepEqual(
    nodesIn(without).filter((n) => ts.isCallExpression(n) && printed(n.expression) !== "quietTextColor"),
    [],
  );
  assert.deepEqual(
    jsxIn(without, "Words").map((e) => e.children.join(" ").replace(/\s+/g, " ")),
    ["This workspace belongs to no project, so its starts get no session. In box mode they don't start."],
  );
  const [row] = nodesIn(without).filter(ts.isObjectLiteralExpression);
  assert.ok(
    row !== undefined && /^\{ key: "project", title: "No project", below: \(/.test(printed(row)),
    printed(row!),
  );
  // Everything about a project stands in the project's panel: what assigns services, the daemon's calls and the settings.
  const source = code(file);
  const inside = (names: readonly string[]) =>
    nodesIn(source).flatMap((n) => {
      const name = ts.isCallExpression(n)
        ? printed(n.expression)
        : ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)
          ? printed(n.tagName)
          : "";
      return names.includes(name) ? [`${name} in ${holderOf(n)}`] : [];
    });
  assert.deepEqual(
    new Set(inside(["ProjectServicesEditor", "useRpc", "useQuery", "useSettingsUpdater"])),
    new Set([
      "useSettingsUpdater in ProjectPanel",
      "useRpc in ProjectPanel",
      "useQuery in ProjectPanel",
      "ProjectServicesEditor in ProjectPanel",
    ]),
  );
  // Its ID is a string by its type and is handed on as it came: no empty one is put in the place of a missing one.
  const projectPanel = functionIn(file, "ProjectPanel");
  assert.match(printed(projectPanel.parameters[0]!.type!), /\bprojectId: string;/);
  assert.equal(jsxIn(projectPanel, "ProjectServicesEditor")[0]!.attributes.get("projectId"), "projectId");
  assert.deepEqual(
    nodesIn(source).filter((n) => ts.isStringLiteralLike(n) && n.text === ""),
    [],
  );
});

test("a press in the panel says what became of it under the row it was made in, or under the session's once that row is gone, and nothing says it in a toast", () => {
  const source = code("client/panel.tsx");
  assert.ok(!nodesIn(source).some((n) => ts.isIdentifier(n) && n.text === "useToast"));
  const panel = functionIn("client/panel.tsx", "ProjectPanel");
  const named = (name: string) =>
    nodesIn(panel).flatMap((n) =>
      ts.isVariableDeclaration(n) && n.name.getText() === name && n.initializer !== undefined
        ? [printed(n.initializer)]
        : [],
    );
  assert.deepEqual(named("noteAt"), [
    '[...rows, ...sessions].some(({ key }) => key === said?.key) ? said?.key : "session"',
  ]);
  // While it runs the row's line says so with a spinner, and no button of the panel can be pressed (L26).
  assert.match(
    named("drawn")[0]!,
    /line: work\?\.key === row\.key \? \{ state: \{ word: work\.word, dot: "busy" \} \} : row\.line/,
  );
  assert.deepEqual(named("off"), ["saving || work !== null"]);
  const pressed = nodesIn(panel).flatMap((n) =>
    ts.isObjectLiteralExpression(n) && n.properties.some((p) => p.name?.getText() === "onPress")
      ? [printed(n).match(/disabled: (off)\b/)?.[1] ?? printed(n)]
      : [],
  );
  assert.deepEqual(pressed, ["off", "off", "off"]);
  // Every press goes through the one way that shows it: the row's key, what the row says meanwhile, and the run.
  assert.deepEqual(
    nodesIn(panel).flatMap((n) =>
      ts.isCallExpression(n) && printed(n.expression) === "press" ? [n.arguments.map(printed).join(", ")] : [],
    ),
    [
      '"untrusted", "Allowing…", allow',
      '"restart", "Reopening…", reopen',
      '"revoke", "Revoking…", revokeAll',
      '"services", "Reading…", refresh',
    ],
  );
  // Both cards of the panel are the list's, in Paseo's card line, under a section each.
  assert.deepEqual(
    returnedJsx(panel)
      .flatMap((page) => page.elements.map((e) => e.tag))
      .filter((tag) => tag !== "Loading"),
    ["Section", "Section"],
  );
});
