// What the Boxes tab shows (client/boxes-view.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boxesView, claudeProjectView, openPreview, vaultView } from "../client/boxes-view";
import { HOUR, MINUTE, type Reading } from "../shared/claude-model";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { claudeSettingsSchema } from "../shared/claude-settings";
import { NOT_CHECKED } from "../shared/claude-texts";
import type { Box } from "../shared/boxes";
import type { BoxesResult, ProjectStatus } from "../shared/rpc";

const NOW = Date.UTC(2026, 11, 12, 12, 0);

const box = (name: string, patch: Partial<Box> = {}): Box => ({
  name,
  state: "running",
  imageCurrent: true,
  preview: null,
  role: null,
  ...patch,
});

const answer = (boxes: Box[], patch: Partial<BoxesResult> = {}): BoxesResult => ({
  available: true,
  boxes,
  skipped: 0,
  checkedAt: new Date(NOW - 60_000).toISOString(),
  jobs: [],
  ...patch,
});

const PROJECTS = [
  { id: "p-shop", rootPath: "/srv/projects/shop" },
  { id: "p-api", rootPath: "/srv/projects/api" },
];

test("B10: without a box overview on the host: one calm note, no box data at any project", () => {
  for (const result of [answer([], { available: false }), "failed" as const]) {
    const view = boxesView(PROJECTS, result, NOW);
    assert.equal(view.note, "No box overview on this host");
    assert.deepEqual(
      view.projects.map((p) => [p.id, p.box]),
      [
        ["p-shop", null],
        ["p-api", null],
      ],
    );
    assert.deepEqual(view.unmatched, []);
    assert.equal(view.skipped, null);
  }
});

test("a project with its box: the state as a pill, whether the image is current, the preview and the role", () => {
  const view = boxesView(
    PROJECTS,
    answer([
      box("shop", { preview: "https://shop.example.com/", role: "web" }),
      box("api", { state: "exited", imageCurrent: false }),
    ]),
    NOW,
  );
  assert.equal(view.note, null);
  const [shop, api] = view.projects.map((p) => p.box);
  assert.deepEqual(shop, {
    kind: "box",
    name: "shop",
    state: { tone: "success", word: "Running" },
    image: { tone: "success", word: "Image current" },
    preview: "https://shop.example.com/",
    role: "web",
  });
  assert.deepEqual(api, {
    kind: "box",
    name: "api",
    state: { tone: "muted", word: "Exited" },
    image: { tone: "warning", word: "Image outdated" },
    preview: null,
    role: null,
  });
});

test("B9: a preview shows only as an https address safePreview keeps, also when the answer bypassed the schema", () => {
  const unsafe = ["http://shop.example.com/", "javascript:alert(1)", "https://user:pw@example.com/", "data:text/html,x", "shop.example.com"];
  for (const preview of unsafe) {
    const view = boxesView(PROJECTS, answer([box("shop", { preview })]), NOW);
    const shop = view.projects[0]!.box;
    assert.equal(shop?.kind === "box" ? shop.preview : "no box", null, preview);
  }
  const view = boxesView(PROJECTS, answer([box("shop", { preview: "HTTPS://Shop.Example.com/a" })]), NOW);
  const shop = view.projects[0]!.box;
  assert.equal(shop?.kind === "box" ? shop.preview : null, "https://shop.example.com/a");
});

test("B10: no box, a folder name two projects share, a folder name that is no box name: each says so", () => {
  const projects = [
    { id: "p-none", rootPath: "/srv/projects/blog" },
    { id: "p-one", rootPath: "/srv/a/shop" },
    { id: "p-two", rootPath: "/srv/b/shop/" },
    { id: "p-odd", rootPath: "/srv/projects/My_Project" },
  ];
  const view = boxesView(projects, answer([box("shop")]), NOW);
  assert.deepEqual(
    view.projects.map((p) => [p.id, p.box]),
    [
      ["p-none", { kind: "note", text: "No box" }],
      ["p-one", { kind: "note", text: "Box name not unique: two projects share this folder name" }],
      ["p-two", { kind: "note", text: "Box name not unique: two projects share this folder name" }],
      ["p-odd", { kind: "note", text: "Folder name is not a valid box name" }],
    ],
  );
});

test("B10: boxes no project maps to are listed apart, in the list's order, each once", () => {
  const view = boxesView(
    PROJECTS,
    answer([box("worker", { state: "paused" }), box("shop"), box("docs", { preview: "https://docs.example.com/" })]),
    NOW,
  );
  assert.deepEqual(
    view.unmatched.map((b) => [b.name, b.state.word, b.preview]),
    [
      ["worker", "Paused", null],
      ["docs", "Running", "https://docs.example.com/"],
    ],
  );
});

test("entries of the list left out are counted in a quiet note; none, no note", () => {
  const note = (skipped: number) => boxesView(PROJECTS, answer([], { skipped }), NOW).skipped;
  assert.equal(note(0), null);
  assert.equal(note(1), "1 entry of the box list was not readable");
  assert.equal(note(3), "3 entries of the box list were not readable");
});

test("when the list was read, in the reader's clock time; nothing for an answer without a readable time", () => {
  const at = NOW - 5 * 60_000;
  const view = boxesView(PROJECTS, answer([], { checkedAt: new Date(at).toISOString() }), NOW);
  const time = new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  assert.equal(view.checked, `Checked at ${time}`);
  assert.equal(boxesView(PROJECTS, answer([], { checkedAt: "not a time" }), NOW).checked, null);
  assert.equal(boxesView(PROJECTS, answer([], { available: false }), NOW).checked, null);
});

test("the summary counts the boxes by state, running first", () => {
  const summary = (boxes: Box[]) => boxesView(PROJECTS, answer(boxes), NOW).summary;
  assert.equal(summary([]), "No boxes listed");
  assert.equal(summary([box("shop")]), "1 box: 1 running");
  assert.equal(
    summary([box("a", { state: "exited" }), box("b"), box("c", { state: "exited" }), box("d", { state: "created" })]),
    "4 boxes: 1 running, 2 exited, 1 created",
  );
  assert.equal(boxesView(PROJECTS, "failed", NOW).summary, null);
});

test("state pills: running in the success color, changes under way pending, dead in danger, every other state muted", () => {
  const tone = (state: string) => boxesView(PROJECTS, answer([box("worker", { state })]), NOW).unmatched[0]!.state;
  assert.deepEqual(tone("running"), { tone: "success", word: "Running" });
  for (const state of ["starting", "stopping", "restarting", "removing"]) assert.equal(tone(state).tone, "pending", state);
  assert.deepEqual(tone("dead"), { tone: "danger", word: "Dead" });
  for (const state of ["exited", "stopped", "created", "paused", "unknown", "whatever", "constructor"]) assert.equal(tone(state).tone, "muted", state);
});

const projectStatus = (patch: Partial<ProjectStatus> = {}): ProjectStatus => ({
  projectId: "p-shop",
  assigned: [],
  usable: [],
  dropped: [],
  conflicts: [],
  session: null,
  liveSessions: 0,
  lastError: null,
  restartNeeded: null,
  untrusted: false,
  ...patch,
});

test("a project's Agent Vault services: what is assigned, how many a new session gets, what is no longer granted", () => {
  assert.deepEqual(vaultView(undefined, null), { line: "Checking...", dropped: null });
  assert.deepEqual(vaultView(undefined, new Error("offline")), { line: "Cannot ask the plugin for the services: offline", dropped: null });
  assert.deepEqual(vaultView(projectStatus(), null), { line: "No services", dropped: null });
  assert.deepEqual(
    vaultView(projectStatus({ assigned: ["bundle:web", "github"], usable: ["github", "npm", "vercel"] }), null),
    { line: "bundle web, github. A new session gets 3 services.", dropped: null },
  );
  assert.deepEqual(
    vaultView(projectStatus({ assigned: ["bundle:old", "github"], usable: ["github"], dropped: ["bundle:old"] }), null),
    { line: "bundle old, github. A new session gets 1 service.", dropped: "Not granted any more: bundle old" },
  );
  assert.deepEqual(
    vaultView(projectStatus({ assigned: ["bundle:old"], dropped: ["bundle:old"] }), null),
    { line: "bundle old. A new session gets no service.", dropped: "Not granted any more: bundle old" },
  );
});

const claude = (patch: object = {}) =>
  claudeSettingsSchema.parse({
    gatewayUrl: "http://gateway.example.com/account/{account}",
    accounts: [{ name: "work", label: "Work" }, { name: "private" }],
    activeAccount: "work",
    ...patch,
  });

const reading = (fiveHour: number, week: number): Reading => ({
  at: NOW - MINUTE,
  kind: "ok",
  fiveHour: { used: fiveHour, resetsAt: NOW + 2 * HOUR },
  week: { used: week, resetsAt: NOW + 3 * 24 * HOUR },
  rejected: false,
});

const usage = (histories: ClaudeStatus["histories"]): ClaudeStatus => ({
  histories,
  models: {},
  agents: [],
  switches: [],
  waiting: [],
  checking: false,
  now: NOW,
});

test("a project's Claude account: its own or the active one, with the latest 5-hour and weekly share as on the accounts tab", () => {
  const status = usage({ work: [reading(0.42, 0.61)], private: [reading(0.95, 0.2)] });
  const active = claudeProjectView(claude(), status, "p-shop", NOW);
  assert.equal(active?.kind, "account");
  if (active?.kind !== "account") return;
  assert.equal(active.title, "Work");
  assert.equal(active.how, "The active account");
  assert.deepEqual(active.pill, { tone: "success", word: "Has room" });
  assert.deepEqual(
    active.meters.map((m) => [m.label, m.percent, m.tone]),
    [
      ["5-hour limit", 42, "ok"],
      ["Weekly limit", 61, "ok"],
    ],
  );
  assert.equal(active.notice, null);

  const own = claudeProjectView(claude({ projectAccounts: { "p-shop": "private" } }), status, "p-shop", NOW);
  assert.equal(own?.kind === "account" && [own.title, own.how, own.pill.word].join(" | "), "private | Chosen for this project | Running low");
});

test("no Claude account for a project: said when accounts are listed; nothing when the plugin chooses none at all", () => {
  assert.deepEqual(claudeProjectView(claude({ activeAccount: "" }), null, "p-shop", NOW), {
    kind: "none",
    text: "New agents of this project get no account from the plugin",
  });
  assert.equal(claudeProjectView(claude({ accounts: [], activeAccount: "" }), null, "p-shop", NOW), null);
  assert.equal(claudeProjectView(null, null, "p-shop", NOW), null);
});

test("an account not checked yet says so instead of numbers", () => {
  const view = claudeProjectView(claude(), usage({}), "p-shop", NOW);
  assert.equal(view?.kind === "account" && view.meters.length, 0);
  assert.equal(view?.kind === "account" && view.notice?.text, NOT_CHECKED);
});

test("B9: a preview opens only as the https address safePreview gives, checked again right before opening", () => {
  const opened: string[] = [];
  const open = (url: string) => opened.push(url);
  for (const value of ["http://shop.example.com/", "javascript:alert(1)", "https://u:p@example.com/", "", null]) {
    assert.equal(openPreview(value, open), null, String(value));
  }
  assert.deepEqual(opened, []);
  assert.equal(openPreview("HTTPS://Shop.Example.com/a", open), 1);
  assert.deepEqual(opened, ["https://shop.example.com/a"]);
});

test("B9: box fields are shown as plain text only, and links open only through openPreview", () => {
  const dir = join(import.meta.dirname, "..", "client");
  const files = [...readdirSync(dir).map((f) => join(dir, f)), join(import.meta.dirname, "..", "index.client.tsx")];
  for (const file of files) {
    const code = readFileSync(file, "utf8");
    assert.doesNotMatch(code, /dangerouslySetInnerHTML|WebView|innerHTML|Linking\.openURL|react-native-markdown/, file);
    // The one way the plugin opens a link: handed to openPreview, never called with an address of its own.
    assert.doesNotMatch(code, /openExternalUrl\(/, file);
  }
  assert.match(readFileSync(join(dir, "boxes-screen.tsx"), "utf8"), /openPreview\([^,]+, openExternalUrl\)/);
});
