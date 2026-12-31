// What the workspace panel and the badge on a workspace's row say (their views in client/claude-view.ts; client/panel.tsx
// and client/badge.tsx themselves cannot run in Node, so what they draw is read from their code).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { badgeView, panelRows, sessionView, type PanelRow } from "../client/claude-view";
import { yearClock } from "../client/clock";
import { count } from "../client/count";
import { CATALOG_KEY, statusKey } from "../client/keys";
import type { Known } from "../client/known";
import type { ListRow } from "../client/list";
import type { RowPresses } from "../client/session-in-use";
import { describeConflict } from "../shared/hosts";
import { messageOf } from "../shared/one-line";
import type { ProjectStatus } from "../shared/rpc";
import { DEFAULT_SETTINGS, UNTRUSTED_KEY, type Settings } from "../shared/settings";
import { until } from "./harness";
import {
  functionIn,
  holderOf,
  initializers,
  jsxIn,
  mounted,
  nodesIn,
  objectOf,
  parseSource,
  printed,
  returnedJsx,
} from "./source-code";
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
  behind: null,
  untrusted: false,
  working: null,
  ...patch,
});

/** The status as the panel has it once the daemon answered. */
const answered = (patch: Partial<ProjectStatus> = {}): Known<ProjectStatus> => ({
  state: "read",
  value: status(patch),
});
const READING: Known<ProjectStatus> = { state: "reading" };

/** A row's quiet line as it is read. */
const lineOf = ({ look, text }: PanelRow["line"]) => [look, text].filter(Boolean).join(" · ");

/** A row as it is read: its title, its line, and its pill and its button where it has them. */
const read = ({ title, line, pill, button }: PanelRow) =>
  [title, lineOf(line), pill?.word, button?.label].filter(Boolean).join(" | ");

const code = (file: string) => parseSource(file, readFileSync(join(ROOT, file), "utf8"));

test("the panel of a blocked workspace says it gets no session, never until when one is valid", () => {
  for (const [what, answer] of [
    ["the project has a session", answered()],
    ["the project has older ones too", answered({ liveSessions: 3 })],
    ["the project has none", answered({ session: null, liveSessions: 0 })],
    ["the project has no services", answered({ assigned: [], session: null })],
    ["the status is not read yet", READING],
    ["the status can't be read", { state: "failed", error: "The plugin did not answer" }],
  ] as const) {
    const { line, pill } = sessionView(answer, true);
    assert.equal(lineOf(line), "No session: you haven't allowed this workspace", what);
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
  assert.match(lineOf(sessionView(answered(), false).line), /^Valid until /);
});

test("the panel's session in one line, with a pill only where it asks for a look", () => {
  const until = yearClock(Date.parse(UNTIL));
  const cases: [Known<ProjectStatus>, string][] = [
    [READING, "Session | Checking… | Checking"],
    [{ state: "failed", error: "The plugin did not answer" }, "Session | Can't be read"],
    [answered(), `Session | Valid until ${until} for 1 service`],
    [answered({ session: { ...status().session!, expiresAt: null } }), "Session | Valid without an end for 1 service"],
    [answered({ lastError: FAILED }), `Session | Valid until ${until} for 1 service | Needs a look`],
    [answered({ session: null }), "Session | The next agent or terminal start fetches one"],
    [answered({ assigned: [], session: null }), "Session | No services assigned, so launches get no session"],
  ];
  const session = (answer: Known<ProjectStatus>) => panelRows(answer, false, []).find((row) => row.key === "session")!;
  assert.deepEqual(
    cases.map(([answer]) => read(session(answer))),
    cases.map(([, said]) => said),
  );
  // Which services it is for stands in the opened row.
  const both = { ...status().session!, services: ["github", "gitea"] };
  assert.deepEqual(session(answered({ session: both })).opens, ["It gives access to github and gitea."]);
});

test("the panel promises a session only where the next start can fetch one: not after a failed one, with services in conflict or none granted, nor while the connection isn't set up or Infisical doesn't answer", () => {
  const conflict = describeConflict({ a: "github", b: "gitea", keys: ["git.example.com:443"] });
  for (const [what, patch, pill] of [
    ["the last start got none", { lastError: FAILED }, "Not working"],
    ["two services can't be in one session", { conflicts: [conflict] }, undefined],
    ["none of its services is granted any more", { usable: [], dropped: ["github"] }, undefined],
  ] as const) {
    const said = sessionView(answered({ session: null, ...patch } as Partial<ProjectStatus>), false);
    assert.deepEqual([lineOf(said.line), said.pill?.word], ["No session yet", pill], what);
  }
  // Nor while the connection isn't set up, or Infisical didn't give the service list when it was last asked.
  const line = (problems: string[], listFails: boolean) =>
    lineOf(
      panelRows(answered({ session: null }), false, problems, listFails).find((row) => row.key === "session")!.line,
    );
  assert.equal(line([], false), "The next agent or terminal start fetches one");
  assert.equal(line(["Set the proxy URL"], false), "No session yet");
  assert.equal(line([], true), "No session yet");
});

test("what went wrong with the panel's session stands under its row in whole sentences: why it can't be read, the last error", () => {
  const notice = (answer: Known<ProjectStatus>, untrusted = false) => sessionView(answer, untrusted).notice;
  const last = `Last error, ${yearClock(Date.parse(FAILED.at))}: Infisical answers 403.`;
  assert.deepEqual(notice({ state: "failed", error: "The plugin did not answer" }), {
    text: "The plugin did not answer.",
    tone: "danger",
  });
  assert.equal(notice({ state: "failed" }), null);
  assert.deepEqual(notice(answered({ session: null, lastError: FAILED })), { text: last, tone: "danger" });
  assert.deepEqual(notice(answered({ lastError: FAILED })), { text: last, tone: "warning" }, "the session still runs");
  // It can say why the workspace counts as blocked, such as a list of untrusted ones that can't be read.
  assert.deepEqual(notice(answered({ session: null, lastError: FAILED }), true), { text: last, tone: "danger" });
  const whole = notice(answered({ lastError: { ...FAILED, message: "One session can't hold both." } }));
  assert.match(whole!.text, /both\.$/, "a sentence keeps its one full stop");
  assert.equal(notice(answered()), null);
  assert.equal(notice(READING), null);
});

test("the panel says first what has to be done, then the session, then what is wrong with it, one row each", () => {
  const conflict = describeConflict({ a: "github", b: "gitea", keys: ["git.example.com:443"] });
  const everything = answered({
    liveSessions: 3,
    lastError: FAILED,
    dropped: ["mail"],
    conflicts: [conflict],
    restartNeeded: { agents: 2, waiting: 0, terminals: 1, reason: "the session expired" },
  });
  const rows = panelRows(everything, false, ["Set the Infisical URL", "Set the proxy URL"]);
  assert.deepEqual(rows.map(read), [
    // The whole row leads to that tab of the settings, so it names it.
    "Not set up on this host | Set the Infisical URL, and 1 more · in the Agent Vault settings",
    `Session | Valid until ${yearClock(Date.parse(UNTIL))} for 1 service | Needs a look`,
    "2 older sessions | Stay valid until they expire, or you revoke all",
    "Not granted any more | mail · New sessions leave it out",
    "Conflict | Some services can't be in one session",
    "Restart needed | 2 agents have no access. Reopening interrupts a running step. | Reopen Agents",
  ]);
  const opens = (key: string) => rows.find((row) => row.key === key)!.opens;
  assert.equal(opens("setup"), "settings", "the whole row leads to the settings");
  assert.deepEqual(opens("conflict"), [conflict], "which ones, and why");
  assert.deepEqual(opens("restart"), [
    "Why: the session expired.",
    "Reopening also ends what runs in the background.",
    "1 terminal started with a session that has ended.",
    "Close the terminals that are still open and open them again.",
  ]);
  const two = panelRows(answered({ dropped: ["mail", "wiki"] }), false, []);
  assert.equal(read(two.at(-1)!), "Not granted any more | mail, wiki · New sessions leave them out");
  // Terminals alone can't be opened again from here, only forgotten.
  const terminals = panelRows(
    answered({ restartNeeded: { agents: 0, waiting: 0, terminals: 2, reason: "you revoked it" } }),
    false,
    [],
  );
  assert.equal(read(terminals.at(-1)!), "Restart needed | 2 terminals started with a session that has ended | Dismiss");
  assert.deepEqual(terminals.at(-1)!.opens, [
    "Why: you revoked it.",
    "Close the terminals that are still open and open them again.",
  ]);
  // Agents the plugin opens again by itself: the button is only for someone who won't wait.
  const waiting = (agents: number, waits: number) =>
    panelRows(
      answered({ restartNeeded: { agents, waiting: waits, terminals: 0, reason: "the proxy refused the session" } }),
      false,
      [],
    ).at(-1)!;
  assert.equal(read(waiting(2, 2)), "No access | 2 agents have none. They get it once idle. | Reopen Agents");
  assert.equal(read(waiting(1, 1)), "No access | 1 agent has none. It gets it once idle. | Reopen Agents");
  assert.deepEqual(waiting(1, 1).opens, [
    "Why: the proxy refused the session.",
    "Reopen Agents doesn't wait: it interrupts a running step and ends what runs in the background.",
  ]);
  assert.match(read(waiting(2, 1)), /^Restart needed /, "one of them only reopens by the button");
  // Services assigned since the agents started: they go on, and get them once they rest.
  const behind = (agents: number, terminals: number, services: string[]) =>
    panelRows(answered({ behind: { agents, terminals, services } }), false, []);
  const added = behind(2, 1, ["mail", "wiki"]).at(-1)!;
  assert.equal(read(added), "New services | 2 agents get them once idle | Reopen Agents");
  assert.deepEqual(added.opens, [
    "Assigned since they started: mail and wiki.",
    "Until then they keep the access they have.",
    "Reopen Agents doesn't wait: it interrupts a running step and ends what runs in the background.",
    "1 terminal started before too. Open a new one to use them.",
  ]);
  assert.equal(read(behind(1, 0, ["mail"]).at(-1)!), "New service | 1 agent gets it once idle | Reopen Agents");
  assert.deepEqual(
    behind(0, 2, ["mail"]).map((row) => row.key),
    ["session"],
    "terminals alone can't be reopened here",
  );
  const ended = panelRows(
    answered({
      restartNeeded: { agents: 1, waiting: 0, terminals: 0, reason: "you revoked it" },
      behind: { agents: 1, terminals: 0, services: ["mail"] },
    }),
    false,
    [],
  );
  assert.deepEqual(
    ended.flatMap((row) => row.button?.act ?? []),
    ["reopen", "update"],
    "each reopens its own agents",
  );
  // Each row's key stands once: what a press left to say is shown under the row of its key.
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
});

test("L25: the panel tells what the connection lacks from the saved settings, and that its status can't be read from the read itself", () => {
  const panel = functionIn("client/panel.tsx", "ProjectPanel");
  const calls = nodesIn(panel).flatMap((n) =>
    ts.isCallExpression(n) && printed(n.expression) === "panelRows" ? [n.arguments.map(printed)] : [],
  );
  assert.deepEqual(calls, [["read", "blocked", "values === null ? [] : connectionProblems(values)", "listFails"]]);
  assert.ok(!nodesIn(panel).some((n) => ts.isIdentifier(n) && n.text === "configProblems"));
  const [read] = nodesIn(panel).filter((n) => ts.isVariableDeclaration(n) && n.name.getText() === "read");
  assert.match(
    printed(read!),
    /status\.isError \? \{ state: "failed", error: messageOf\(status\.error\) \} : known\(status\)/,
  );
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

test("the switch of the sidebar's Show menu for the badge says what the badge marks: a workspace that is blocked", () => {
  const items = nodesIn(functionIn("index.client.tsx", "contribute")).flatMap((n) =>
    ts.isCallExpression(n) && /addWorkspaceRowBadgeItem$/.test(printed(n.expression)) ? [objectOf(n.arguments[0])] : [],
  );
  const { label } = badgeView({ ...DEFAULT_SETTINGS, defaultServices: ["github"] }, "p-shop", true)!;
  assert.deepEqual(
    items.map((item) => [item.get("Component"), item.get("title")]),
    [["VaultBadge", `"${label} from Agent Vault"`]],
  );
});

test("the panel of a workspace without a project says so and offers nothing: no services to assign, no session, nothing to revoke, and no key of an empty ID to write", () => {
  const file = "client/panel.tsx";
  const panel = functionIn(file, "VaultPanel");
  // The project's own panel is drawn only once there is a project's ID, which Paseo gives as null without one.
  assert.deepEqual(
    nodesIn(panel).flatMap((n) => (ts.isIfStatement(n) ? [printed(n)] : [])),
    [
      "if (!workspace) return <PanelReading compact={layout.compact} theme={theme}/>;",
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
  assert.equal(jsxIn(projectPanel, "ProjectServicesEditor")[0]!.attributes.get("hostId"), "hostId");
  assert.deepEqual(
    nodesIn(source).flatMap((n) => (ts.isStringLiteralLike(n) && n.text === "" ? [printed(n.parent)] : [])),
    [],
  );
});

const IN_USE = "client/session-in-use.ts";
const quietly = (row: ListRow) => [row.line?.look, row.line?.state?.word, row.line?.text].filter(Boolean).join(" · ");

/** The row *Session in use* as a screen draws it, with a plugin whose answer the test gives; `failed` as in `useRowPresses`. */
function sessionInUse(...failed: string[]) {
  const asked: object[] = [];
  const readAnew: unknown[] = [];
  const answers: Array<{ resolve(said: { agents: number }): void; reject(error: Error): void }> = [];
  const queryClient = { invalidateQueries: ({ queryKey }: { queryKey: unknown }) => void readAnew.push(queryKey) };
  const around = { useQueryClient: () => queryClient, statusKey, messageOf, CATALOG_KEY, count, renewRpc: {} };
  const presses = mounted<[string, ...string[]], RowPresses>(IN_USE, "useRowPresses", around);
  const rowOf = mounted<[object], ListRow>(IN_USE, "useSessionInUse", {
    ...around,
    useRpc: () => (given: object) => {
      asked.push(given);
      return new Promise((resolve, reject) => answers.push({ resolve, reject }));
    },
  });
  const props = { status: status() as ProjectStatus | undefined, disabled: false };
  return {
    asked,
    readAnew,
    answers,
    props,
    row: () => {
      const { busy, press, drawn } = presses("p-shop", ...failed);
      return drawn(rowOf({ projectId: "p-shop", ...props, disabled: props.disabled || busy, press }));
    },
  };
}

test("the row Session in use renews the project's session: its line says so meanwhile, and what became of it stands under it until dismissed", async () => {
  const one = sessionInUse();
  const { title, action } = one.row();
  assert.deepEqual([title, action!.label, action!.disabled], ["Session in use", "Renew Session", false]);
  const said = async (answer: () => void) => {
    one.row().action!.onPress();
    assert.deepEqual([quietly(one.row()), one.row().action!.disabled], ["Renewing…", true]);
    answer();
    await until(() => !one.row().action!.disabled, "the press has ended");
    assert.deepEqual([quietly(one.row()), one.row().action!.disabled], [quietly(sessionInUse().row()), false]);
    return one.row().notes!.map(({ tone, text }) => [tone, text]);
  };
  assert.deepEqual(await said(() => one.answers[0]!.resolve({ agents: 2 })), [
    ["success", "Fetched a new session. 2 agents change over once idle."],
  ]);
  // The plugin read the service list anew for it, and the status tells of the new session.
  assert.deepEqual(one.readAnew, [CATALOG_KEY, statusKey("p-shop")]);
  one.row().notes![0]!.onDismiss!();
  assert.deepEqual(one.row().notes, []);
  assert.deepEqual(await said(() => one.answers[1]!.resolve({ agents: 0 })), [["success", "Fetched a new session."]]);
  assert.deepEqual(await said(() => one.answers[2]!.reject(new Error("Infisical answers 403"))), [
    ["danger", "Infisical answers 403"],
  ]);
  assert.deepEqual(one.asked, Array(3).fill({ projectId: "p-shop" }));
});

test("N2: the project's sheet says that Renew Session failed in fixed words, never why: no address, port or text of a failed read", async () => {
  const sheet = functionIn("client/project-sheet.tsx", "Sheet");
  const calls = nodesIn(sheet).flatMap((n) =>
    ts.isCallExpression(n) && printed(n.expression) === "useRowPresses" ? [n.arguments.map(printed)] : [],
  );
  assert.deepEqual(calls, [["id", "RENEW_FAILED"]]);
  const [words] = initializers(code("client/project-sheet.tsx"), "RENEW_FAILED");
  assert.ok(words !== undefined && ts.isStringLiteral(words), "fixed words");
  for (const why of [
    "Cannot read the service catalog: Infisical is not reachable at http://192.0.2.10:8080 (UND_ERR_SOCKET)",
    "Agent Vault did not answer within 10 s",
    "This project has no services assigned",
  ]) {
    const one = sessionInUse(words.text);
    one.row().action!.onPress();
    one.answers[0]!.reject(new Error(why));
    await until(() => !one.row().action!.disabled, "the press has ended");
    assert.deepEqual(
      one.row().notes!.map(({ tone, text }) => [tone, text]),
      [["danger", words.text]],
    );
  }
});

test("L25: Renew Session can't be pressed where it could only fail: no services assigned, the status not read, or something else under way", () => {
  const one = sessionInUse();
  const off = (patch: Partial<typeof one.props>) => {
    Object.assign(one.props, { status: status(), disabled: false }, patch);
    return one.row().action!.disabled;
  };
  assert.deepEqual(
    [off({}), off({ status: status({ assigned: [] }) }), off({ status: undefined }), off({ disabled: true })],
    [false, true, true, true],
  );
});

test("the panel and the project's sheet draw the one row Session in use, the sheet in what its row Services opens", () => {
  for (const [file, name, projectId] of [
    ["client/panel.tsx", "ProjectPanel", "projectId"],
    ["client/project-sheet.tsx", "Sheet", "id"],
  ] as const) {
    const calls = nodesIn(functionIn(file, name)).filter(
      (n) => ts.isCallExpression(n) && printed(n.expression) === "useSessionInUse",
    ) as ts.CallExpression[];
    assert.equal(calls.length, 1, file);
    const given = objectOf(calls[0]!.arguments[0]);
    assert.deepEqual([given.get("projectId") ?? projectId, given.get("press")], [projectId, "presses.press"], file);
    assert.match(given.get("disabled") ?? "", /^off\b/, file);
  }
  // In the list of the services' editor, under its note, so a line stands between it and what surrounds it.
  const rows = jsxIn(functionIn("client/project-sheet.tsx", "Sheet"), "ProjectServicesEditor");
  assert.deepEqual(
    rows.map((e) => e.attributes.get("first")),
    ["[presses.drawn(session)]"],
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
    '[...rows, ...sessions].some(({ key }) => key === presses.saidAt) ? presses.saidAt : "session"',
  ]);
  // While it runs the row's line says so with a spinner, and no button of the panel can be pressed (L26).
  assert.match(
    printed(functionIn(IN_USE, "useRowPresses")),
    /line: work\?\.key === row\.key \? \{ state: \{ word: work\.word, dot: "busy" \} \} : row\.line/,
  );
  assert.deepEqual(named("drawn"), ["(row: ListRow): ListRow => presses.drawn(row, noteAt)"]);
  assert.deepEqual(named("off"), ["saving || presses.busy"]);
  const pressed = nodesIn(panel).flatMap((n) =>
    ts.isObjectLiteralExpression(n) && n.properties.some((p) => p.name?.getText() === "onPress")
      ? [printed(n).match(/disabled: (off)\b/)?.[1] ?? printed(n)]
      : [],
  );
  // The row *Session in use* is handed the same (its own test above).
  assert.deepEqual(pressed, ["off", "off", "off"]);
  // Every press goes through the one way that shows it: the row's key, what the row says meanwhile, and the run.
  assert.deepEqual(
    [panel, functionIn(IN_USE, "useSessionInUse")]
      .flatMap(nodesIn)
      .flatMap((n) =>
        ts.isCallExpression(n) && /^(presses\.)?press$/.test(printed(n.expression))
          ? [n.arguments.map(printed).join(", ")]
          : [],
      ),
    [
      '"untrusted", "Allowing…", allow',
      '"restart", "Reopening…", () => reopen("ended")',
      '"behind", "Reopening…", () => reopen("behind")',
      '"revoke", "Revoking…", revokeAll',
      '"services", "Reading…", refresh',
      '"renew", "Renewing…", newSession',
    ],
  );
  // Both cards of the panel are the list's, in Paseo's card line, under a section each.
  assert.deepEqual(
    returnedJsx(panel)
      .flatMap((page) => page.elements.map((e) => e.tag))
      .filter((tag) => tag !== "PanelReading"),
    ["Section", "Section"],
  );
});
