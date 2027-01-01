// What the Boxes tab shows and sends (client/boxes-view.ts, client/box-groups-dialogs.ts): invariants B9,
// B10, B17-B19, B24, B25, B48, G5-G7 and examples.
import { clock, dayClock, yearClock } from "../client/clock";
import { LIST_TEXTS, titleCase } from "../client/ui-texts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import {
  ALL_BOXES,
  boxesView,
  weeklyHint,
  dialogShown,
  claudeProjectView,
  createDialog,
  deleteDialog,
  forceDialog,
  forceUpdateDialog,
  giveDialog,
  duringImageWork,
  NO_GROUPS_STATE,
  NO_TAB_STATE,
  openPreview,
  pollMs,
  refusalOf,
  sentNow,
  RUN_SHOWN_MS,
  setUpDialog,
  takeBackDialog,
  unreadSettingsHint,
  updateDialog,
  vaultView,
  type BoxRow,
  type BoxesView,
  type GroupsState,
  type RowButton,
  type TabState,
  withoutTaken,
  type Sent,
} from "../client/boxes-view";
import {
  clearGroupsDialog,
  draftsOver,
  editGroupsDialog,
  groupDrafts,
  moveCheck,
  moveDialog,
  saveCheck,
  writeGroups,
} from "../client/box-groups-dialogs";
import { asksPorts, otherDevicesDialog, withServers } from "../client/box-ports-view";
import { asksHolds, withHolds } from "../client/box-programs-view";
import { boxCounts } from "../client/box-state";
import { afterLoads, languageLoads, languagesHint } from "../client/box-languages-view";
import { SNAPSHOTS_TEXTS } from "../client/snapshots-view";
import { readAgainHead, readAgainView } from "../client/read-again";
import {
  boxGroupsSchema,
  EMPTY_GROUPS,
  MAX_GROUPS,
  MAX_MEMBERSHIPS,
  type BoxGroups,
  type GroupsChange,
} from "../shared/box-groups";
import { resetOffered, updateDocument, type ResetOffer, type Updatable } from "../client/settings-update";
import { BOX_TEXTS } from "../client/boxes-texts";
import type { Known } from "../client/known";
import { HOUR, MINUTE, type Reading } from "../shared/claude-model";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { claudeSettingsSchema, MAX_ACCOUNTS } from "../shared/claude-settings";
import { MAX_PROJECTS } from "../shared/settings";
import { notChecked } from "../shared/claude-texts";
import {
  BOX_ACTIONS,
  BOX_JOB_FAILURES,
  BOX_JOB_STATES,
  boxActionPlan,
  HOME_CHOICES,
  NO_BOX,
  BOX_NAME_TAKEN,
  KEPT_WITHOUT_RECORD,
  BOX_STILL_THERE,
  FILES_IN_CHANGE,
  FILES_OF_OTHERS,
  LINKED_FILES,
  OTHER_PROJECTS_DATA,
  PREVIEW_PORT_TAKEN,
  PODMAN_STEP_REFUSED,
  SHARED_HISTORY_NAME,
  WORKTREES_IN_PROJECT,
  type BoxAction,
  type BoxJob,
} from "../shared/box-actions";
import { PROJECT_OWNERS, type ProjectOwner } from "../shared/project-owner";
import {
  BOX_NOT_UPDATABLE,
  BOX_UPDATE_REFUSALS,
  boxUpdateInputSchema,
  UPDATE_RUN_PHASES,
  type BoxUpdatesView,
  WEEKLY_AFTER_START_MS,
  WEEKLY_HOUR,
  weeklyLastSchema,
  type WeeklyLast,
} from "../shared/box-updates";
import { boxNameOf, BOX_NAME_PATTERN, MAX_BOXES, type Box } from "../shared/boxes";
import { IMAGE_BUILD_TIMEOUT_MS, IMAGE_JOB_FAILURES } from "../shared/box-image";
import type { BoxPort } from "../shared/box-ports";
import type { BoxHolds } from "../shared/box-programs";
import { BOX_MEMORY, GB, type BoxMemory, type RunningMemory } from "../shared/box-memory";
import { IDLE_HOURS, type IdleHours } from "../shared/box-idle";
import { IDLE_OPTIONS, idleHoursIn, withKeepRunning } from "../client/box-idle-view";
import { memoryChoices, memoryDialog, withOwnMemory } from "../client/box-memory-view";
import { boxSettingsSchema, DEFAULT_BOX_SETTINGS, type BoxSettings } from "../shared/box-settings";
import type { BoxesResult, ProjectStatus, SetupResult } from "../shared/rpc";
import { linearOnLongList, underOnLongList } from "./linear-cost";
import { drawnIn, mounted, type Drawn } from "./source-code";
import { propertyOptions } from "./property";
import { boxNote, boxSays, boxShares, moreSays, noticesOf } from "../client/project-sheet-view";
import {
  agentToolsDialog,
  NOTHING_SENT,
  imageBuildDialog,
  openDocs,
  SETUP_GUIDE_URL,
  setupLeads,
  setupView,
} from "../client/setup-view";
import { boxModeDialog } from "../client/box-mode-view";
import { gitEntry, gitHint } from "../client/git-identity-view";
import type { RowLine } from "../client/list";
import { buttonRoom } from "../client/list-room";
import { tabTitle } from "../client/nav";
import { boxesPart } from "../client/overview-view";
import {
  HARDENING_NEXT_URL,
  HARDENING_PAGE_URL,
  PROGRAM_CHECK_ANCHOR,
  SETUP_ANCHORS,
  SETUP_CHECKS,
  SETUP_SENTENCES,
  SETUP_TITLES,
  setupReport,
  setupStep,
  SETUP_CLOSES_WORD,
  type SetupCheck,
  type SetupLine,
  type SetupReason,
} from "../shared/setup-checklist";
import { PLUGIN_VERSION, REPO_URL } from "../shared/plugin-version";
import { BUILD_NOT_ALLOWED, LANGUAGES_UNREAD } from "../shared/box-actions";
import { DEFAULT_PREVIEW_BASE, previewBase } from "../shared/preview-base";

const NOW = Date.UTC(2026, 11, 12, 12, 0);
const CHECKED = NOW - 60_000;
const iso = (at: number) => new Date(at).toISOString();

const box = (name: string, patch: Partial<Box> = {}): Box => ({
  name,
  state: "running",
  imageCurrent: true,
  preview: null,
  ...patch,
});

/** A box list as read: the answer of the boxes call. */
const answer = (boxes: Box[], patch: Partial<BoxesResult> = {}): Known<BoxesResult> => ({
  state: "read",
  value: {
    available: true,
    boxes,
    skipped: 0,
    checkedAt: iso(CHECKED),
    jobs: [],
    starter: false,
    image: null,
    attachmentsOld: [],
    caMissing: [],
    homesWithoutRecord: [],
    updates: { run: null, waiting: [], cannot: [], failures: [] },
    weekly: null,
    memory: { host: 64 * GB, running: [], moving: false },
    idleStopped: [],
    projectOwners: null,
    previewBase: DEFAULT_PREVIEW_BASE,
    ...patch,
  },
});
const READING: Known<BoxesResult> = { state: "reading" };
const FAILED: Known<BoxesResult> = { state: "failed" };

/** A job that ended before the list was read, unless patched. */
const job = (name: string, patch: Partial<BoxJob> = {}): BoxJob => ({
  action: "stop",
  name,
  data: false,
  state: "done",
  reason: null,
  startedAt: iso(CHECKED - 30_000),
  endedAt: iso(CHECKED - 10_000),
  ...patch,
});

const PROJECTS = [
  { id: "p-shop", rootPath: "/home/user/projects/web-shop", title: "Web shop" },
  { id: "p-notes", rootPath: "/home/user/projects/research-notes", title: "Research notes" },
];

const time = (at: number) => clock(at, at);
const row = (view: BoxesView, title: string): BoxRow => {
  const found = [...view.projects, ...view.others].find((r) => r.title === title);
  assert.ok(found, `no row ${title}`);
  return found;
};
const tab = (patch: Partial<TabState>): TabState => ({ ...NO_TAB_STATE, ...patch });

/** What a press on a row's button sends; null for one that sends nothing or can't be pressed. */
const sent = (button: RowButton | null) => (button?.act?.kind === "send" ? button.act.request : null);
/** The preview a row's button opens; null for none. */
const previewLink = (r: BoxRow) => (r.button?.act?.kind === "preview" ? r.button.act.link : null);
/** The opened row's buttons: each word, and whether it can be pressed. */
const offers = (r: BoxRow) => r.buttons.map((b) => [b.label, b.act !== null]);
/** What the opened row says under a label. */
const fact = (r: BoxRow, label: string) => r.facts.filter((f) => f.label === label).map((f) => f.value);

test("B10: without a box overview on the host: every project says that its box's state is not known, no box data at any project", () => {
  for (const result of [answer([box("web-shop")], { available: false }), FAILED]) {
    const view = boxesView(PROJECTS, result);
    assert.deepEqual(
      view.projects.map((r) => [r.key, r.title, r.name, r.line, r.button, r.notices]),
      [
        ["p-shop", "Web shop", null, { text: "Box state unknown" }, null, []],
        ["p-notes", "Research notes", null, { text: "Box state unknown" }, null, []],
      ],
    );
    // The opened row keeps the project's own facts; nothing about a box, and nothing to do to one.
    assert.deepEqual(view.projects[0]!.facts, [{ label: "Project folder", value: "/home/user/projects/web-shop" }]);
    assert.deepEqual(view.projects[0]!.buttons, []);
    assert.deepEqual(view.others, []);
  }
  // While the list is read, each project has its row and the row says so, without a spinner: the section's head has one.
  const checking = { text: "Checking…" };
  assert.deepEqual(
    boxesView(PROJECTS, READING).projects.map((r) => [r.title, r.line, r.button]),
    [
      ["Web shop", checking, null],
      ["Research notes", checking, null],
    ],
  );
});

test("the Overview's counts: running and stopped boxes, those not working only when there are any; without a box, that there is none", () => {
  const counts = (...states: string[]) => boxCounts(states.map((state, i) => box(`box-${i}`, { state })));
  assert.equal(counts("running", "exited", "running", "created", "paused", "running"), "3 running · 3 stopped");
  assert.equal(counts("dead", "running"), "1 running · 0 stopped · 1 not working");
  assert.equal(counts(), "No boxes yet");
});

test("entries of the list left out have a row of their own after the projects, with how many they are; none, no row", () => {
  const apart = (skipped: number) =>
    boxesView(PROJECTS, answer([], { skipped }))
      .sections.slice(1)
      .map((s) => [s.title, s.said.map((r) => [r.tone, r.title, r.button]), s.rows]);
  assert.deepEqual(apart(0), []);
  assert.deepEqual(apart(1), [["Other boxes", [["warning", "1 box couldn't be read", null]], []]]);
  assert.deepEqual(apart(3), [["Other boxes", [["warning", "3 boxes couldn't be read", null]], []]]);
});

test("B154: a box without a network has a row notice that says to restart it, and Restart as its button", () => {
  const row = (noNetwork: boolean, patch: Partial<BoxesResult> = {}) =>
    boxesView(PROJECTS, answer([box("worker", noNetwork ? { noNetwork: true } : {})], patch)).others[0]!;
  assert.deepEqual(row(true).line.state, { word: "No network", dot: "bad" });
  assert.deepEqual(
    row(true).notices.map(({ tone, text }) => [tone, text]),
    [["danger", BOX_TEXTS.noNetworkNotice("worker")]],
  );
  assert.equal(row(true).button?.label, BOX_TEXTS.restart);
  assert.deepEqual(sent(row(true).button), { action: "restart", name: "worker" });
  // Restart stands once: in the row, so not in the opened row too.
  assert.deepEqual(
    row(true).buttons.map((b) => b.label),
    ["Files", "Snapshots", "Stop", "Update…", "Set Up Again…", "Delete Box…"],
  );
  const restarting = row(true, { jobs: [job("worker", { action: "restart", state: "running", endedAt: null })] });
  assert.deepEqual([restarting.line.state?.word, restarting.button], ["Restarting…", { label: "Restart", act: null }]);
  assert.deepEqual(row(false).line.state, { word: "Running", dot: "on" });
  assert.deepEqual(row(false).notices, []);
});

test("a row's state in plain words with a dot: Running, Stopped for every state but running and dead, Not working", () => {
  const state = (s: string) => boxesView(PROJECTS, answer([box("worker", { state: s })])).others[0]!.line.state;
  assert.deepEqual(state("running"), { word: "Running", dot: "on" });
  assert.deepEqual(state("dead"), { word: "Not working", dot: "bad" });
  for (const s of ["exited", "stopped", "created", "paused", "starting", "unknown", "constructor"]) {
    assert.deepEqual(state(s), { word: "Stopped", dot: "off" }, s);
  }
});

test("a row has at most one button, for what comes next: Create Box where the box is missing, Start when stopped, its preview while it runs", () => {
  const view = boxesView(
    [
      ...PROJECTS,
      { id: "p-docs", rootPath: "/home/user/projects/docs-site", title: "Docs site" },
      { id: "p-blog", rootPath: "/home/user/projects/blog", title: "Blog" },
    ],
    answer([
      box("web-shop", { preview: "http://127.0.0.1:47100/" }),
      box("research-notes", { state: "exited" }),
      box("blog"),
      box("old-prototype", { state: "dead" }),
    ]),
  );
  const button = (title: string) => {
    const { button: b } = row(view, title);
    return b && [b.label, sent(b)];
  };
  assert.deepEqual(button("Web shop"), ["Preview", null]);
  assert.deepEqual(button("Research notes"), ["Start", { action: "start", name: "research-notes" }]);
  // The project by its id: the built-in way makes the box for exactly this project's folder (B29).
  assert.deepEqual(button("Docs site"), ["Create Box", { action: "new", name: "docs-site", project: "p-docs" }]);
  assert.deepEqual(button("old-prototype"), ["Start", { action: "start", name: "old-prototype" }]);
  // A running box without a preview has nothing that comes next; Files and Stop are in the opened row of every running box.
  assert.equal(button("Blog"), null);
  for (const title of ["Web shop", "Blog"]) {
    const [files, , stop] = row(view, title).buttons;
    const { name } = row(view, title);
    assert.deepEqual([files!.label, files!.act], ["Files", { kind: "files", name }]);
    assert.deepEqual([stop!.label, sent(stop!)], ["Stop", { action: "stop", name }]);
  }
  assert.ok(!row(view, "Research notes").buttons.some((b) => b.label === "Stop" || b.label === "Files"));
  const docs = row(view, "Docs site");
  assert.deepEqual(
    [docs.name, docs.line, docs.buttons],
    ["docs-site", { state: null, look: null, text: "No box yet" }, []],
  );
});

test("B10: a project whose folder name is no box name, or is shared by two projects: no button, a plain hint", () => {
  const projects = [
    { id: "p-one", rootPath: "/srv/a/web-shop", title: "Shop A" },
    { id: "p-two", rootPath: "/srv/b/web-shop/", title: "Shop B" },
    { id: "p-odd", rootPath: "/srv/projects/My_Project", title: "Odd" },
  ];
  const view = boxesView(projects, answer([box("web-shop")]));
  assert.deepEqual(
    view.projects.map((r) => [r.title, r.name, r.line, r.button]),
    [
      ["Shop A", null, { text: "Two projects have this folder name, so no box is shown" }, null],
      ["Shop B", null, { text: "Two projects have this folder name, so no box is shown" }, null],
      ["Odd", null, { text: "Its folder name can't be a box name" }, null],
    ],
  );
  // Their opened row still has the project's facts; the shared name's box is listed apart.
  assert.deepEqual(view.projects[2]!.facts, [{ label: "Project folder", value: "/srv/projects/My_Project" }]);
  assert.deepEqual(
    view.others.map((r) => r.name),
    ["web-shop"],
  );
});

test("B10: boxes no project maps to are listed apart, in the list's order, each once; none is the shared box", () => {
  const view = boxesView(
    PROJECTS,
    answer([
      box("worker", { state: "paused" }),
      box("web-shop"),
      box(NO_BOX),
      box("docs", { preview: "https://docs.example.com/" }),
    ]),
  );
  assert.deepEqual(
    view.others.map((r) => [r.key, r.title, r.line.text, r.line.state?.word, previewLink(r)]),
    [
      ["box:worker", "worker", "Not used by a project", "Stopped", null],
      ["box:none", "Shared box", "Used by starts without a project", "Running", null],
      [
        "box:docs",
        "docs",
        "Not used by a project",
        "Running",
        { address: "https://docs.example.com/", base: DEFAULT_PREVIEW_BASE },
      ],
    ],
  );
  assert.equal(row(view, "Web shop").line.text, null);
});

test("B9: a preview shows only as an address safePreview keeps, also when the answer bypassed the schema", () => {
  const unsafe = [
    "http://shop.example.com/",
    "http://127.0.0.1:47200/",
    "http://localhost:47100/",
    "http://127.0.0.1:47100/x",
    "javascript:alert(1)",
    "https://user:pw@example.com/",
    "data:text/html,x",
    "shop.example.com",
  ];
  const shop = (preview: string) => boxesView(PROJECTS, answer([box("web-shop", { preview })])).projects[0]!;
  for (const preview of unsafe) {
    assert.equal(shop(preview).button, null, preview);
    assert.deepEqual(fact(shop(preview), "Preview address"), [], preview);
  }
  assert.equal(previewLink(shop("HTTPS://Shop.Example.com/a"))?.address, "https://shop.example.com/a");
  // A built-in box's preview: http on 127.0.0.1 at a preview port, shown and offered like any other.
  const local = shop("http://127.0.0.1:47100");
  assert.deepEqual(previewLink(local), { address: "http://127.0.0.1:47100/", base: DEFAULT_PREVIEW_BASE });
  assert.deepEqual(fact(local, "Preview address"), ["http://127.0.0.1:47100/"]);
});

test("B197 B9: every preview of a running box shows as a line of the opened row; the row's button opens the first, one of the opened row's each further one", () => {
  const at = (port: number) => `http://127.0.0.1:${port}/`;
  const shop = (patch: Partial<Box>, set: number | null = null, list: Partial<BoxesResult> = {}) =>
    boxesView(
      PROJECTS,
      answer([box("web-shop", { preview: at(47100), morePreviews: [at(27100), at(27101)], ...patch })], list),
      undefined,
      undefined,
      set === null ? null : { ...DEFAULT_BOX_SETTINGS, previews: set },
    ).projects[0]!;
  const lines = (r: BoxRow) =>
    r.facts.filter((f) => f.label.startsWith("Preview address")).map((f) => [f.label, f.value]);
  const opens = (r: BoxRow) =>
    r.buttons.flatMap(({ label, act }) => (act?.kind === "preview" ? [[label, act.name, act.link.address]] : []));
  const row = shop({}, 3);
  assert.equal(previewLink(row)?.address, at(47100));
  const named = [
    ["Preview address", at(47100)],
    ["Preview address 2", at(27100)],
    ["Preview address 3", at(27101)],
  ];
  assert.deepEqual(lines(row), named);
  assert.deepEqual(opens(row), [
    ["Preview 2", "web-shop", at(27100)],
    ["Preview 3", "web-shop", at(27101)],
  ]);
  // Nothing opens in a box that is stopped, busy or without a network; its addresses stay named.
  const busy = { jobs: [job("web-shop", { state: "running", endedAt: null })] };
  for (const [what, quiet] of [
    ["stopped", shop({ state: "exited" })],
    ["busy", shop({}, null, busy)],
    ["no network", shop({ noNetwork: true })],
  ] as const)
    assert.deepEqual([previewLink(quiet), opens(quiet), lines(quiet)], [null, [], named], what);
  // An unsafe one, in an answer that bypassed the schema, is neither shown nor opened.
  const unsafe = shop({ morePreviews: ["javascript:alert(1)"] });
  assert.deepEqual([lines(unsafe), opens(unsafe)], [named.slice(0, 1), []]);
});

test("B49: under each preview address of a running box stands what listens at its port, and where nothing does at the first, on which ports something does", () => {
  const at = (port: number) => `http://127.0.0.1:${port}/`;
  const shop = (patch: Partial<Box> = {}) =>
    boxesView(PROJECTS, answer([box("web-shop", { preview: at(27500), morePreviews: [at(27100)], ...patch })]))
      .projects[0]!;
  const facts = shop().facts;
  const lines = (known: Known<BoxPort[] | null>, of = facts) =>
    withServers(of, known).flatMap(({ label, value }) =>
      /^(Server|Preview address)/.test(label) ? [[label, value]] : [],
    );
  const servers = (...ports: Array<[port: number, inside?: boolean]>) =>
    lines({ state: "read", value: ports.map(([port, inside = false]) => ({ port, inside })) }).flatMap(
      ([label, value]) => (label!.startsWith("Server") ? [value] : []),
    );
  assert.equal(asksPorts(facts), true);
  assert.deepEqual(lines({ state: "read", value: [{ port: 27500, inside: false }] }), [
    ["Preview address", at(27500)],
    ["Server", "Listens on port 27500"],
    ["Preview address 2", at(27100)],
    ["Server 2", "None on port 27100 yet"],
  ]);
  const localhost = "Listens on localhost only, where the preview may not reach it. Have it listen on 0.0.0.0.";
  assert.deepEqual(servers([27500, true], [27100]), [localhost, "Listens on port 27100"]);
  assert.deepEqual(servers(), ["None on port 27500 yet", "None on port 27100 yet"]);
  // Another port is named only at the first address, one reached from outside before those of the box alone.
  const start = "Start yours on port 27500, listening on 0.0.0.0.";
  const second = "None on port 27100 yet";
  assert.deepEqual(servers([5173]), [`None on port 27500, but on 5173. ${start}`, second]);
  assert.deepEqual(servers([3000, true], [5173]), [`None on port 27500, but on 5173 and 3000. ${start}`, second]);
  assert.deepEqual(servers([1, true], [2, true], [3, true], [4], [5, true]), [
    `None on port 27500, but on 4, 1, 2 and 2 more. ${start}`,
    second,
  ]);
  assert.deepEqual(servers([27100]), ["None on port 27500 yet", "Listens on port 27100"], "a preview is no other port");
  assert.deepEqual(servers([27500], [5173]), ["Listens on port 27500", second]);
  for (const [known, said] of [
    [{ state: "reading" }, "Checking…"],
    [{ state: "failed" }, "Couldn't be checked"],
    [{ state: "read", value: null }, "Couldn't be checked"],
  ] as const)
    assert.deepEqual(lines(known)[1], ["Server", said]);
  // The other lines of the row stay as they are, in their order.
  assert.deepEqual(
    withServers(facts, { state: "reading" }).filter(({ label }) => !label.startsWith("Server")),
    facts,
  );

  // Nothing is asked of a box that stands still, has no preview, or whose address is none the plugin gave it.
  for (const patch of [
    { state: "exited" },
    { preview: null, morePreviews: undefined },
    { preview: "https://shop.example.com:27500/", morePreviews: undefined },
    { preview: "https://shop.example.com/", morePreviews: undefined },
  ]) {
    const quiet = shop(patch).facts;
    assert.equal(asksPorts(quiet), false, JSON.stringify(patch));
    assert.deepEqual(withServers(quiet, { state: "reading" }), quiet);
  }
});

test("B49: only where the preview base is a name in a tailnet does an opened row have a button for the box's other devices, which opens the dialog for the box's ports", () => {
  const shop = (host: string, patch: Partial<Box> = {}) => {
    const base = previewBase(host);
    assert.ok(base);
    const preview = `${host}:27500/`;
    return boxesView(PROJECTS, answer([box("web-shop", { preview, ...patch })], { previewBase: base })).projects[0]!;
  };
  const tailnet = "https://server-a.example.ts.net";
  const opens = (r: BoxRow) =>
    r.buttons.filter(({ label }) => label === "Preview on Other Devices…").map(({ act }) => act);
  assert.deepEqual(opens(shop(tailnet)), [{ kind: "otherDevices", title: "Web shop", ports: [27500] }]);
  assert.deepEqual(
    opens(shop(tailnet, { state: "exited", morePreviews: [`${tailnet}:27100/`, `${tailnet}:27101/`] })),
    [{ kind: "otherDevices", title: "Web shop", ports: [27500, 27100, 27101] }],
  );
  assert.ok(asksPorts(shop(tailnet).facts), "what listens is asked there too");
  // Any other base has its own way to the port; http in a tailnet is not Tailscale's proxy.
  for (const host of [
    "http://127.0.0.1",
    "http://server-a.example.ts.net",
    "https://example.com",
    "https://ts.net.example.com",
  ])
    assert.deepEqual(opens(shop(host)), [], host);
  assert.deepEqual(opens(shop(tailnet, { preview: null })), []);
  assert.deepEqual(opens(shop(tailnet, { preview: "https://shop.example.com/" })), []);
});

test("B49: the dialog for the box's other devices says what its command is for, where it is run, who can open the preview then, how long that lasts and what ends it, for each address, and never that it is set up or not", () => {
  const one = otherDevicesDialog("Web shop", [27500]);
  assert.deepEqual([one.title, one.confirm], ["Preview “Web shop” on Other Devices", "Copy Command"]);
  assert.equal(one.command, "tailscale serve --bg --https=27500 http://127.0.0.1:27500");
  assert.match(one.text, /your phone and your other computers/);
  assert.match(one.text, /The plugin never runs it and can't tell whether it was run\.$/);
  assert.deepEqual(
    one.facts.map(({ label }) => label),
    ["Command", "Where to run it", "Who can open it", "Stays on", "To end it"],
  );
  const value = (d: typeof one, of: string) => d.facts.find(({ label }) => label === of)?.value;
  assert.equal(value(one, "Command"), one.command, "what is copied is what is shown");
  assert.match(value(one, "Where to run it")!, /terminal on the computer Paseo runs on/);
  assert.match(value(one, "Who can open it")!, /tailnet/);
  assert.match(value(one, "Stays on")!, /computer restarts or the box is deleted/);
  assert.equal(value(one, "To end it"), "tailscale serve --https=27500 off");

  const three = otherDevicesDialog("Web shop", [27500, 27100, 27101]);
  const serve = (port: number) => `tailscale serve --bg --https=${port} http://127.0.0.1:${port}`;
  assert.equal(three.command, `${serve(27500)} && ${serve(27100)} && ${serve(27101)}`);
  // One that was never served is an error to Tailscale, which must not leave those after it reachable.
  assert.equal(
    value(three, "To end it"),
    "tailscale serve --https=27500 off; tailscale serve --https=27100 off; tailscale serve --https=27101 off",
  );
  // The screen draws these two in the code font.
  for (const dialog of [one, three])
    assert.deepEqual(
      dialog.facts.filter(({ command }) => command).map(({ label }) => label),
      ["Command", "To end it"],
    );
});

test("where the command for the box's other devices could not be copied, the message names the button that opens its dialog again, as it is written there", () => {
  const { open, notCopied } = BOX_TEXTS.servers.otherDevices;
  assert.ok(notCopied.includes(` ${open} `), notCopied);
});

test("L24: the dialog for the box's other devices draws its two commands at the code size, to select, word for word as they are run and copied, each under its label once they cover several addresses", () => {
  const copied: string[] = [];
  const draw = mounted<[object], Drawn>("client/box-work.tsx", "OtherDevicesModal", {
    ...{ BOX_TEXTS, otherDevicesDialog, useCopy: () => (text: string) => copied.push(text) },
    // As `mounted` has it, with the text an element holds, which it leaves out.
    element: (tag: string, props: object | null, ...held: unknown[]) => ({
      tag,
      props: { ...props, text: held.filter((child) => typeof child === "string").join("") },
      children: held.flat(Infinity).filter((child) => typeof child === "object" && child !== null),
    }),
  });
  for (const ports of [[27500], [27500, 27100]]) {
    const drawn = draw({ title: "Web shop", ports, theme: { colors: {} }, close: () => undefined });
    const [lines] = drawnIn(drawn, "DialogFacts");
    const commands = (lines!.props.facts as Array<{ label: string; value: string | Drawn }>).flatMap(
      ({ label, value }) => (typeof value === "string" ? [] : [{ label, tag: value.tag, ...value.props }]),
    );
    const dialog = otherDevicesDialog("Web shop", ports);
    const end = dialog.facts.at(-1)!.value;
    assert.deepEqual(
      commands.map(({ label, tag, size, line, selectable, text }: Record<string, unknown>) => [
        ...[label, tag, size, line, selectable, text],
      ]),
      [
        ["Command", "Words", "code", "code", true, dialog.command],
        ["To end it", "Words", "code", "code", true, end],
      ],
    );
    assert.equal(lines!.props.stacked, ports.length > 1);
    (drawnIn(drawn, "DialogButtons")[0]!.props.onConfirm as () => void)();
    assert.equal(copied.pop(), dialog.command);
  }
});

test("B197: a box with another number of previews than set says so in its opened row; one without a preview, or while the setting is not read, says nothing", () => {
  const says = (patch: Partial<Box>, set: number | null) =>
    fact(
      boxesView(
        PROJECTS,
        answer([box("web-shop", patch)]),
        undefined,
        undefined,
        set === null ? null : { ...DEFAULT_BOX_SETTINGS, previews: set },
      ).projects[0]!,
      "Preview addresses",
    );
  const preview = "http://127.0.0.1:47100/";
  assert.deepEqual(says({ preview }, 3), ["Has 1, the setting says 3. Choose Set Up Again… to change it."]);
  assert.deepEqual(says({ preview, morePreviews: ["http://127.0.0.1:27100/"] }, 1), [
    "Has 2, the setting says 1. Choose Set Up Again… to change it.",
  ]);
  for (const [patch, set] of [
    [{ preview }, 1],
    [{ preview }, null],
    [{}, 5],
  ] as const)
    assert.deepEqual(says(patch, set), []);
});

test("B246: an opened row says how much memory its box may use, and of a running box that does not have it what it has and what comes next; nothing while the settings are not read", () => {
  const says = (
    settings: BoxSettings | null,
    running: RunningMemory[] = [],
    boxes = [box("web-shop"), box("research")],
  ) => {
    const list = answer(boxes, { memory: { host: 32 * GB, running, moving: false } });
    const view = boxesView(PROJECTS, list, undefined, undefined, settings);
    const row = view.projects[0]!;
    return { line: fact(row, "Memory"), acts: row.buttons.flatMap(({ act }) => (act?.kind === "memory" ? [act] : [])) };
  };
  const set = (memory: BoxMemory, ownMemory: Record<string, BoxMemory> = {}): BoxSettings =>
    boxSettingsSchema.parse({ memory, ownMemory });
  const web = (has: number, uses: number, refused: BoxMemory | null = null, swapped?: number): RunningMemory[] => [
    { name: "research", now: { has: 2 * GB, uses: GB }, refused: 4, ranOut: null },
    {
      name: "web-shop",
      now: { has: has * GB, uses: uses * GB, ...(swapped === undefined ? {} : { swapped: swapped * GB }) },
      refused,
      ranOut: null,
    },
  ];
  const acts = [{ kind: "memory", name: "web-shop", title: "Web shop" }];
  assert.deepEqual(says(set(6), web(6, 1)), { line: ["Up to 6 GB"], acts });
  assert.deepEqual(says(set(6, { "web-shop": 12, research: 2 }), web(12, 1)), {
    line: ["Up to 12 GB, set for this box"],
    acts,
  });
  // A limit above the host's memory is as good as the host's.
  assert.deepEqual(says(set(48), web(32, 30)).line, ["Up to 48 GB"]);
  // A box that does not run.
  assert.deepEqual(says(set(6)).line, ["Up to 6 GB"]);
  assert.deepEqual(says(set(4), web(6, 5.23, 4)).line, [
    "Up to 6 GB for now: with 5.2 GB in use, the box is too full for 4 GB. It gets 4 GB by itself once it uses less than 3.2 GB, such as after a restart.",
  ]);
  // The Resources screen shows only what is in memory, so the line names the rest; none for what rounds to 0 GB.
  assert.deepEqual(says(set(2), web(4, 7, null, 3.5)).line, [
    "Up to 4 GB for now: with 7 GB in use, 3.5 GB of it swapped out, the box is too full for 2 GB. It gets 2 GB by itself once it uses less than 1.6 GB, such as after a restart.",
  ]);
  assert.deepEqual(says(set(2), web(4, 7, null, 0.04)).line, [
    "Up to 4 GB for now: with 7 GB in use, the box is too full for 2 GB. It gets 2 GB by itself once it uses less than 1.6 GB, such as after a restart.",
  ]);
  assert.deepEqual(says(set(4), web(6, 1, 4)).line, [
    "Up to 6 GB for now: Podman couldn't change the running box. Choose Set Up Again… to get 4 GB.",
  ]);
  // Chosen since that answer: neither what was refused before nor a full box says anything of the new number.
  for (const uses of [1, 5.23])
    assert.deepEqual(says(set(8), web(6, uses, 4)).line, [
      "Up to 6 GB for now. The running box gets 8 GB within a minute.",
    ]);
  assert.deepEqual(says(set(8), [{ name: "web-shop", now: null, refused: null, ranOut: null }]).line, [
    "Up to 8 GB is chosen. What the running box has can't be read right now.",
  ]);
  assert.deepEqual(says(null), { line: [], acts: [] });
  // A project without a box has none to say it of.
  assert.deepEqual(says(set(6), [], []), { line: [], acts: [] });
});

test("B44: a box in which programs were ended as memory ran out says so in its row while it is news, before an update it waits for; opened it says how many and the way out", () => {
  const says = (
    programs: number | null,
    lately = false,
    patch: Partial<Box> = {},
    settings: BoxSettings | null = DEFAULT_BOX_SETTINGS,
    at: string | null = null,
  ) => {
    const ranOut = programs === null ? null : { programs, lately, at };
    const running: RunningMemory[] = [{ name: "web-shop", now: { has: 6 * GB, uses: GB }, refused: null, ranOut }];
    const list = answer([box("web-shop", patch)], { memory: { host: 32 * GB, running, moving: false } });
    const row = boxesView(PROJECTS, list, undefined, undefined, settings).projects[0]!;
    return { look: row.line?.look ?? null, line: fact(row, "Ran out of memory") };
  };
  const line = (ended: string) => [
    `Since the box started, Linux ended ${ended} as memory ran out. If the box was at its limit, Memory… gives it a higher one; else run less at once.`,
  ];
  assert.deepEqual(says(null), { look: null, line: [] });
  assert.deepEqual(says(1, true), { look: "Ran out of memory", line: line("1 program") });
  assert.deepEqual(says(12), { look: null, line: line("12 programs") });
  assert.deepEqual(says(2, true, { imageCurrent: false }).look, "Ran out of memory · Update available");
  // The settings can't be read: it is said all the same, but the row has no Memory… to name.
  assert.deepEqual(says(1, true, {}, null), {
    look: "Ran out of memory",
    line: ["Since the box started, Linux ended 1 program as memory ran out."],
  });
  // Since when the plugin knows it, never a time it doesn't know (B316): the kernel names none.
  const at = iso(CHECKED - 60_000);
  assert.deepEqual(says(1, true, {}, null, at).line, [
    `Since the box started, Linux ended 1 program as memory ran out, first seen ${dayClock(Date.parse(at))}.`,
  ]);
  assert.deepEqual(says(3, true, {}, null, at).line, [
    `Since the box started, Linux ended 3 programs as memory ran out, the last one first seen ${dayClock(Date.parse(at))}.`,
  ]);
});

test("B48: a box stopped as nothing ran in it says so while it stands still; an opened row says what is chosen for it, and its button changes that for this box alone", () => {
  const at = iso(CHECKED - 60_000);
  const says = (settings: BoxSettings | null, state: string, patch: Partial<BoxesResult> = {}) => {
    const list = answer([box("web-shop", { state }), box("research")], {
      idleStopped: [{ name: "web-shop", at, hours: 2 }],
      ...patch,
    });
    const row = boxesView(PROJECTS, list, undefined, undefined, settings).projects[0]!;
    const buttons = row.buttons.flatMap(({ label, act }) => (act?.kind === "keepRunning" ? [{ label, act }] : []));
    return { text: row.line.text ?? null, line: fact(row, "When idle"), buttons };
  };
  const set = (idleHours: IdleHours, keepRunning: Record<string, true> = {}): BoxSettings =>
    boxSettingsSchema.parse({ idleHours, keepRunning });
  const button = (label: string, keep: boolean) => [{ label, act: { kind: "keepRunning", name: "web-shop", keep } }];
  const when = `When idle, ${dayClock(Date.parse(at))}`;
  const stopped = [
    `Stopped ${dayClock(Date.parse(at))} after 2 hours without an agent, a terminal or a service. The next one starts it again.`,
  ];
  assert.deepEqual(says(set(2), "running"), {
    text: null,
    line: ["Stops after 2 hours"],
    buttons: button("Keep Running", true),
  });
  assert.deepEqual(says(set(1, { "web-shop": true }), "running"), {
    text: null,
    line: ["Keeps running, set for this box"],
    buttons: button("Stop When Idle", false),
  });
  assert.deepEqual(says(set(2), "exited"), {
    text: when,
    line: stopped,
    buttons: button("Keep Running", true),
  });
  // Turned off since: when it was stopped stays true.
  assert.deepEqual(says(set(0), "exited"), { text: when, line: stopped, buttons: [] });
  assert.deepEqual(says(set(0), "running"), { text: null, line: [], buttons: [] });
  assert.deepEqual(says(null, "exited"), { text: when, line: [], buttons: [] });
  // Something is done with it: the line says that alone.
  const starting = { jobs: [job("web-shop", { action: "start", state: "running", endedAt: null })] };
  assert.equal(says(set(2), "exited", starting).text, null);
  // The change, over the settings as saved by then.
  const saved = set(4, { research: true });
  assert.deepEqual(withKeepRunning("web-shop", true)(saved), set(4, { research: true, "web-shop": true }));
  assert.deepEqual(withKeepRunning("research", false)(saved), set(4));
});

test("B48: the setting offers the hours the daemon takes, and says what an idle box is", () => {
  assert.deepEqual(
    IDLE_OPTIONS.map(({ label }) => label),
    ["Off", "After 1 hour", "After 2 hours", "After 4 hours", "After 8 hours", "After 24 hours"],
  );
  assert.deepEqual(
    IDLE_OPTIONS.map(({ value }) => idleHoursIn(value)),
    [...IDLE_HOURS],
  );
  assert.equal(idleHoursIn("3"), undefined);
  for (const text of [...IDLE_HOURS.map(BOX_TEXTS.settings.idleHint), BOX_TEXTS.settings.unreadHint.invalid])
    assert.ok(text.length <= 80 && !text.endsWith("."), text);
});

test("B246: the limits to choose from end at the host's memory, but the one chosen stays; the dialog starts at the box's own choice and saves only that box's", () => {
  assert.deepEqual(memoryChoices(null, null), [...BOX_MEMORY]);
  assert.deepEqual(memoryChoices(15.5 * GB, 6), [2, 4, 6, 8, 12]);
  assert.deepEqual(memoryChoices(16 * GB, 48), [2, 4, 6, 8, 12, 16, 48]);
  assert.deepEqual(memoryChoices(GB, 6), [6]);
  const saved: BoxSettings = { ...DEFAULT_BOX_SETTINGS, previews: 3, memory: 8, ownMemory: { shop: 2 } };
  const web = memoryDialog(saved, 8 * GB, "web", "Web");
  assert.equal(web.title, "Change Memory of “Web”");
  assert.deepEqual(
    web.choices.map(({ memory, label }) => [memory, label]),
    [
      [null, "Same as all boxes (8 GB)"],
      [2, "2 GB"],
      [4, "4 GB"],
      [6, "6 GB"],
      [8, "8 GB"],
    ],
  );
  assert.equal(web.current, null);
  assert.equal(memoryDialog(saved, 8 * GB, "shop", "Shop").current, 2);
  assert.deepEqual(withOwnMemory("web", 4)(saved), { ...saved, ownMemory: { shop: 2, web: 4 } });
  assert.deepEqual(withOwnMemory("shop", null)(saved), { ...saved, ownMemory: {} });
  assert.deepEqual(withOwnMemory("web", null)(saved), saved);
});

test("B197: a further preview port that is taken names the other way out, a lower number; the first one does not", () => {
  const says = (port: number) =>
    boxesView(
      PROJECTS,
      answer([box("web-shop")], {
        jobs: [job("web-shop", { action: "renew", state: "failed", reason: PREVIEW_PORT_TAKEN, port })],
      }),
    ).projects[0]!.notices.map((n) => n.text);
  const start = "Couldn't set up “web-shop”: another program or box uses its preview port";
  assert.deepEqual(says(27101), [
    `${start} 27101. Stop that one or set fewer preview addresses in the Boxes tab, then try again.`,
  ]);
  assert.deepEqual(says(47100), [`${start} 47100. Stop that one, then try again.`]);
});

test("B314: a start and an update that find the preview port taken name it and point to Set Up Again, and Create Box to another press", () => {
  const says = (action: BoxAction, of = "web-shop", port = 27501) =>
    boxesView(
      PROJECTS,
      answer([box("web-shop"), box("no-project")], {
        jobs: [job(of, { action, state: "failed", reason: PREVIEW_PORT_TAKEN, port })],
      }),
    );
  const text = (view: BoxesView) => [...view.projects, ...view.others].flatMap((r) => r.notices.map((n) => n.text));
  const why = (verb: string, name = "web-shop") =>
    `Couldn't ${verb} “${name}”: another program or box uses its preview port 27501.`;
  const again =
    "Stop that one, then try again, or choose Set Up Again… under the project's More to give the box another port.";
  assert.deepEqual(text(says("start")), [`${why("start")} ${again}`]);
  assert.deepEqual(text(says("restart")), [`${why("restart")} ${again}`]);
  assert.deepEqual(text(says("start", "no-project")), [
    `${why("start", "no-project")} Stop that one, then try again, or open its row and choose Set Up Again… to give the box another port.`,
  ]);
  assert.deepEqual(text(says("new")), [
    `${why("create")} Stop that one, then try again, or choose Create Box to give the box another port.`,
  ]);
});

test("B314: a box that got another preview port says its new address and the old port until closed, also when a later step failed", () => {
  const base = previewBase("http://server-a.example.com")!;
  const moved = { from: 27500, to: 27502 };
  const at = (more: Partial<BoxJob>, state = NO_TAB_STATE) =>
    boxesView(
      PROJECTS,
      answer([box("web-shop")], { previewBase: base, jobs: [job("web-shop", { moved, ...more })] }),
      state,
    ).projects[0]!.notices;
  const says =
    "“web-shop” has a new preview address: http://server-a.example.com:27502/. Another program or box uses its old port 27500, so change bookmarks and forwards that name it.";
  for (const action of ["new", "renew"] as const) {
    const done = at({ action, state: "done" });
    assert.deepEqual(
      done.map((n) => [n.tone, n.text]),
      [["warning", says]],
    );
    assert.deepEqual(at({ action, state: "done" }, tab({ dismissed: new Set([done[0]!.key]) })), []);
  }
  const failed = at({ action: "renew", state: "failed", reason: "build failed" });
  assert.deepEqual([failed.length, failed.at(-1)!.text], [2, says]);
  assert.deepEqual(at({ action: "renew", state: "running" }), []);
});

test("B314: the notice of a new address blames only the port that was taken, a further one by its number, and none where nobody knows it any more", () => {
  const says = (taken: number | null) =>
    boxesView(
      PROJECTS,
      answer([box("web-shop")], {
        jobs: [job("web-shop", { action: "renew", state: "done", moved: { from: 27500, to: 27501 }, taken })],
      }),
    ).projects[0]!.notices.map((n) => n.text);
  const moved = "“web-shop” has a new preview address: http://127.0.0.1:27501/.";
  assert.deepEqual(says(27100), [
    `${moved} Another program or box uses its preview port 27100, and all its ports change together. Change bookmarks and forwards that name 27500 or another old port.`,
  ]);
  assert.deepEqual(says(null), [`${moved} Change bookmarks and forwards that name its old port 27500.`]);
});

test("B314 B197: a Start or Restart that finds a further preview port taken does not advise fewer preview addresses, as the box starts with the ports it was made with", () => {
  const says = (action: BoxAction) =>
    boxesView(
      PROJECTS,
      answer([box("web-shop")], {
        jobs: [job("web-shop", { action, state: "failed", reason: PREVIEW_PORT_TAKEN, port: 27101 })],
      }),
    ).projects[0]!.notices.map((n) => n.text);
  for (const action of ["start", "restart"] as const)
    assert.deepEqual(says(action), [
      `Couldn't ${action} “web-shop”: another program or box uses its preview port 27101. Stop that one, then try again, or choose Set Up Again… under the project's More to give the box another port.`,
    ]);
  assert.match(says("new")[0]!, /Stop that one or set fewer preview addresses in the Boxes tab, then try again, or/);
});

test("B9 B91: with a preview base the answer names, a built-in box's preview shows and opens only at that base", () => {
  const base = previewBase("http://server-a.example.com");
  assert.ok(base);
  const at = (preview: string) =>
    boxesView(PROJECTS, answer([box("web-shop", { preview })], { previewBase: base })).projects[0]!;
  const row = at("http://server-a.example.com:47100");
  assert.deepEqual(previewLink(row), { address: "http://server-a.example.com:47100/", base });
  assert.deepEqual(fact(row, "Preview address"), ["http://server-a.example.com:47100/"]);
  const opened: string[] = [];
  assert.equal(
    openPreview(previewLink(row), (url) => opened.push(url)),
    1,
  );
  assert.deepEqual(opened, ["http://server-a.example.com:47100/"]);
  // The loopback preview is no preview at another base, and another host none either.
  for (const other of ["http://127.0.0.1:47100/", "http://server-b.example.com:47100/"]) {
    assert.equal(at(other).button, null, other);
    assert.equal(
      openPreview({ address: other, base }, (url) => opened.push(url)),
      null,
      other,
    );
  }
  assert.equal(opened.length, 1);
});

test("Preview only while the box reads as running", () => {
  const preview = "https://web-shop.example.com/";
  const stopped = boxesView(PROJECTS, answer([box("web-shop", { state: "exited", preview })])).projects[0]!;
  assert.deepEqual([stopped.button?.label, previewLink(stopped)], ["Start", null]);
  const stopping = boxesView(
    PROJECTS,
    answer([box("web-shop", { preview })], { jobs: [job("web-shop", { state: "running", endedAt: null })] }),
  );
  assert.equal(stopping.projects[0]!.button, null);
});

test("an opened row says only what its row does not, then what else can be done: Stop, Restart, Update, Set Up Again, Delete Box", () => {
  const view = boxesView(
    [...PROJECTS, { id: "p-blog", rootPath: "/srv/blog", title: "blog" }],
    answer([
      box("web-shop", { preview: "https://web-shop.example.com/" }),
      box("research-notes", { state: "paused", imageCurrent: false }),
      box("blog", { state: "exited" }),
    ]),
  );
  assert.deepEqual(row(view, "Web shop").facts, [
    { label: "Project folder", value: "/home/user/projects/web-shop" },
    { label: "Box name", value: "web-shop" },
    { label: "Preview address", value: "https://web-shop.example.com/" },
  ]);
  assert.deepEqual(offers(row(view, "Web shop")), [
    ["Files", true],
    ["Snapshots", true],
    ["Stop", true],
    ["Restart", true],
    ["Update…", true],
    ["Set Up Again…", true],
    ["Delete Box…", true],
  ]);
  // Paused is a state the row's word, Stopped, does not say.
  assert.deepEqual(row(view, "Research notes").facts, [
    { label: "Project folder", value: "/home/user/projects/research-notes" },
    { label: "Box name", value: "research-notes" },
    { label: "Update", value: "Choose Update… to get it" },
    { label: "Reported state", value: "paused" },
  ]);
  // A project named as its box, stopped: its folder is all there is to add.
  assert.deepEqual(row(view, "blog").facts, [{ label: "Project folder", value: "/srv/blog" }]);
  assert.deepEqual(offers(row(view, "blog")), [
    ["Snapshots", true],
    ["Update…", true],
    ["Set Up Again…", true],
    ["Delete Box…", true],
  ]);
});

test("B17: the shared box's row never offers Delete", () => {
  const shared = row(boxesView(PROJECTS, answer([box(NO_BOX)])), "Shared box");
  assert.deepEqual(offers(shared), [
    ["Files", true],
    ["Stop", true],
    ["Restart", true],
    ["Update…", true],
    ["Set Up Again…", true],
  ]);
  assert.equal(deleteDialog(NO_BOX, false, ""), null);
  assert.equal(deleteDialog(NO_BOX, true, NO_BOX), null);
});

test("B19: while a job runs its row's line says so with a spinner, its button keeps its word, and nothing can be started there", () => {
  const words: Array<[BoxJob["action"], string, string | null]> = [
    ["start", "Starting…", "Start"],
    ["stop", "Stopping…", null],
    ["restart", "Restarting…", "Restart"],
    ["renew", "Setting up…", null],
    ["rm", "Deleting…", null],
    ["new", "Creating…", "Create Box"],
  ];
  for (const [action, word, button] of words) {
    const list = answer([box("web-shop", { preview: "https://web-shop.example.com/" })], {
      jobs: [job("web-shop", { action, state: "running", endedAt: null })],
    });
    const shop = row(boxesView(PROJECTS, list), "Web shop");
    assert.deepEqual(shop.line.state, { word, dot: "busy" }, action);
    assert.deepEqual(shop.button, button === null ? null : { label: button, act: null }, action);
    // A button stands once: Restart in the row while it runs, so not in the opened row too.
    const below = ["Files", "Snapshots", "Stop", "Restart", "Update…", "Set Up Again…", "Delete Box…"].filter(
      (label) => label !== button,
    );
    assert.deepEqual(
      offers(shop),
      below.map((label) => [label, false]),
      action,
    );
    assert.deepEqual(shop.notices, [], action);
  }
  // Between the stop and the start of a restart the box does not run: its button stays all the same.
  const between = answer([box("web-shop", { state: "exited" })], {
    jobs: [job("web-shop", { action: "restart", state: "running", endedAt: null })],
  });
  const halfway = row(boxesView(PROJECTS, between), "Web shop");
  assert.deepEqual([halfway.line.state?.word, halfway.button], ["Restarting…", { label: "Restart", act: null }]);
  // So does Stop, in the opened row, while a forced one still looks whether the box stays stopped.
  const ending = answer([box("web-shop", { state: "exited" })], {
    jobs: [job("web-shop", { action: "stop", state: "running", endedAt: null })],
  });
  assert.deepEqual(offers(row(boxesView(PROJECTS, ending), "Web shop"))[1], ["Stop", false]);
  // Creating a project's missing box.
  const creating = row(
    boxesView(PROJECTS, answer([], { jobs: [job("web-shop", { action: "new", state: "running", endedAt: null })] })),
    "Web shop",
  );
  assert.deepEqual(
    [creating.line, creating.button],
    [
      { state: { word: "Creating…", dot: "busy" }, look: null, text: null },
      { label: "Create Box", act: null },
    ],
  );
});

test("B19: a job reads as under way while its list says so; then its outcome shows, also by a host's clock set back meanwhile", () => {
  const under = answer([box("web-shop")], { jobs: [job("web-shop", { state: "running", endedAt: null })] });
  const stopping = row(boxesView(PROJECTS, under), "Web shop");
  assert.deepEqual([stopping.line.state, stopping.notices], [{ word: "Stopping…", dot: "busy" }, []]);
  for (const ended of [CHECKED - 1, CHECKED, CHECKED + 3_600_000]) {
    const over = (patch: Partial<BoxJob>) =>
      row(
        boxesView(
          PROJECTS,
          answer([box("web-shop", { state: "exited" })], {
            jobs: [job("web-shop", { ...patch, endedAt: iso(ended) })],
          }),
        ),
        "Web shop",
      );
    const shop = over({ state: "done" });
    assert.deepEqual(
      [shop.line.state, shop.button?.label, shop.notices],
      [{ word: "Stopped", dot: "off" }, "Start", []],
    );
    assert.equal(over({ state: "failed", reason: "timed out" }).notices.length, 1);
  }
});

test("B19: the list is read every 2 seconds while a job is under way or was sent; else every minute", () => {
  assert.equal(pollMs(READING, NO_TAB_STATE), 60_000);
  assert.equal(pollMs(FAILED, NO_TAB_STATE), 60_000);
  assert.equal(pollMs(answer([], { jobs: [job("web-shop")] }), NO_TAB_STATE), 60_000);
  assert.equal(
    pollMs(answer([], { jobs: [job("web-shop", { state: "running", endedAt: null })] }), NO_TAB_STATE),
    2_000,
  );
  assert.equal(pollMs(answer([], { jobs: [job("web-shop", { endedAt: iso(CHECKED + 1) })] }), NO_TAB_STATE), 60_000);
  assert.equal(pollMs(answer([]), tab({ pending: new Map([["web-shop", "stop"]]) })), 2_000);
  // A running box gets its new memory limit soon (B44).
  assert.equal(pollMs(answer([], { memory: { host: GB, running: [], moving: true } }), NO_TAB_STATE), 2_000);
  assert.equal(
    boxesView(PROJECTS, answer([], { jobs: [job("web-shop", { state: "running", endedAt: null })] })).pollMs,
    2_000,
  );
});

test("an action sent but not in the answer yet reads as under way at once", () => {
  const stopped = answer([box("research-notes", { state: "exited" })]);
  const notes = row(
    boxesView(PROJECTS, stopped, tab({ pending: new Map([["research-notes", "start"]]) })),
    "Research notes",
  );
  assert.deepEqual(
    [notes.line.state, notes.button],
    [
      { word: "Starting…", dot: "busy" },
      { label: "Start", act: null },
    ],
  );
});

test("B19: a finished job's outcome as one sentence under its row; the fixed reason of a failure stands in the opened row", () => {
  /** The notices under the row, then the reason in the opened row. */
  const outcome = (patch: Partial<BoxJob>) => {
    const notes = row(
      boxesView(PROJECTS, answer([box("web-shop"), box("research-notes")], { jobs: [job("research-notes", patch)] })),
      "Research notes",
    );
    return [...notes.notices.map((n) => [n.tone, n.text]), ...fact(notes, "Last error")];
  };
  // With a reason the notice says where it stands: the opened row's last error.
  const failed = (verb: string) => `Couldn't ${verb} “research-notes”. Try again, or open its row to see why.`;
  for (const action of ["renew", "rm"] as const)
    assert.deepEqual(outcome({ action, state: "inUse" }), [
      [
        "warning",
        "“research-notes” is still in use: a chat, a terminal or another program runs in it. Close it, then try again.",
      ],
    ]);
  assert.deepEqual(outcome({ action: "renew", state: "refused" }), [
    ["danger", "Couldn't set up “research-notes”. Try again."],
  ]);
  // B150: a refused job names the step of Podman, as a failed one names its reason.
  assert.deepEqual(outcome({ action: "new", state: "refused", reason: PODMAN_STEP_REFUSED.run }), [
    ["danger", failed("create")],
    PODMAN_STEP_REFUSED.run,
  ]);
  assert.deepEqual(outcome({ action: "rm", data: true, state: "failed", reason: "timed out" }), [
    ["danger", failed("delete")],
    "timed out",
  ]);
  // A kept home of another project's box: the sentence says why and what to do, so there is no reason apart.
  assert.deepEqual(outcome({ action: "new", state: "failed", reason: OTHER_PROJECTS_DATA }), [
    [
      "danger",
      "Couldn't create “research-notes”: files and chats of an earlier box of this name are still kept, and they are not this project's, or that can't be told. They stay where they are. Rename this project's folder, or ask whoever set up this computer to remove that box's files and chats.",
    ],
  ]);
  // A project folder Claude names as another box's: the same.
  assert.deepEqual(outcome({ action: "new", state: "failed", reason: SHARED_HISTORY_NAME }), [
    [
      "danger",
      "Couldn't create “research-notes”: Claude would keep this project's chats under the same name as those of another box's project folder, so each would see the other's. Rename this project's folder.",
    ],
  ]);
  // B188: a hard link that could not be replaced: why, and where the file is named.
  assert.deepEqual(outcome({ action: "new", state: "failed", reason: LINKED_FILES }), [
    [
      "danger",
      "Couldn't create “research-notes”: a file in this project may be shared with another folder through a hard link, and it couldn't be checked or replaced with a copy. The daemon log names it and says why, for example no disk space. Fix that, then try again.",
    ],
  ]);
  assert.match(outcome({ action: "renew", state: "failed", reason: LINKED_FILES })[0]![1]!, /^Couldn't set up “/);
  // B29: a mount of an earlier version that is not safe to start again: only Set Up Again helps.
  assert.deepEqual(outcome({ action: "start", state: "failed", reason: WORKTREES_IN_PROJECT }), [
    [
      "danger",
      "Couldn't start “research-notes”: its worktrees folder lies inside the project folder and is still mounted on its own, which is not safe. Choose Set Up Again… under the project's More to fix this.",
    ],
  ]);
  // B168: a home no record gives to a project, a container of the name there, the preview port in use: each says what
  // to do, so there is no reason apart either.
  assert.deepEqual(outcome({ action: "new", state: "failed", reason: KEPT_WITHOUT_RECORD }), [
    [
      "danger",
      "Couldn't create “research-notes”: files and chats of an earlier box of this name are still there. Choose Create Box… in its row to say whether they are this project's.",
    ],
  ]);
  assert.deepEqual(outcome({ action: "new", state: "failed", reason: BOX_NAME_TAKEN }), [
    [
      "danger",
      "Couldn't create “research-notes”: a box of this name is there already. If no chat starts in it, choose Delete Box… under the project's More and keep its chats, then choose Create Box.",
    ],
  ]);
  assert.deepEqual(outcome({ action: "renew", state: "failed", reason: PREVIEW_PORT_TAKEN, port: 47102 }), [
    [
      "danger",
      "Couldn't set up “research-notes”: another program or box uses its preview port 47102. Stop that one, then try again.",
    ],
  ]);
  for (const action of BOX_ACTIONS) assert.deepEqual(outcome({ action, state: "done" }), [], action);
});

/** A box home no record gives to a project, as the boxes answer lists it. */
const keptHome = (name: string, changedAt: string | null = iso(CHECKED)) => ({
  name,
  folder: `/srv/box-homes/${name}`,
  changedAt,
});

test("B169: where a home without a record is there, Create Box asks whose it is and sends nothing before a choice; other rows create at once", () => {
  const list = answer([box("web-tools")], { homesWithoutRecord: [keptHome("web-shop"), keptHome("web-tools")] });
  const view = boxesView(PROJECTS, list);
  const home = keptHome("web-shop");
  assert.deepEqual(row(view, "Web shop").button, {
    label: "Create Box…",
    act: { kind: "create", project: "p-shop", home },
  });
  const plain = row(view, "Research notes").button;
  assert.deepEqual([plain?.label, plain?.act?.kind], ["Create Box", "send"]);
  // A box of the name is there: its row has nothing to create, and no row is made for a home alone.
  assert.ok(!offers(row(view, "web-tools")).some(([label]) => String(label).startsWith("Create")));
  assert.deepEqual(boxesView([], answer([], { homesWithoutRecord: [home] })).others, []);
  // While it is made, the button keeps its word.
  const making = answer([], {
    homesWithoutRecord: [home],
    jobs: [job("web-shop", { action: "new", state: "running", endedAt: null })],
  });
  assert.deepEqual(row(boxesView(PROJECTS, making), "Web shop").button, { label: "Create Box…", act: null });
  // Also once the home is the project's, or put aside, so no longer listed.
  const running = job("web-shop", { action: "new", state: "running", endedAt: null, asked: true });
  const later = boxesView(PROJECTS, answer([], { jobs: [running] }));
  assert.deepEqual(row(later, "Web shop").button, { label: "Create Box…", act: null });

  const asked = createDialog("p-shop", home, null);
  assert.deepEqual([asked.title, asked.confirm, asked.request], ["Create “web-shop”", "Create Box", null]);
  assert.deepEqual(asked.facts, [
    { label: "Folder", value: "/srv/box-homes/web-shop" },
    { label: "Last changed", value: yearClock(CHECKED) },
    { label: "Yes", value: "Every agent of this project can then read the login and the chats in it" },
    { label: "No", value: "The old folder gets another name and stays; nothing is deleted" },
  ]);
  assert.deepEqual(
    asked.choices.map(({ id }) => createDialog("p-shop", home, id).request),
    [
      { action: "new", name: "web-shop", project: "p-shop", home: "takeOver" },
      { action: "new", name: "web-shop", project: "p-shop", home: "setAside" },
    ],
  );
  assert.equal(createDialog("p-shop", keptHome("web-shop", null), null).facts[1]?.value, "Not known");
});

test("a box the answer names as mounting old attachment folders says on its row to set it up again; none while a job runs", () => {
  const view = boxesView(PROJECTS, answer([box("web-shop"), box("web-tools")], { attachmentsOld: ["web-shop"] }));
  assert.deepEqual(
    row(view, "Web shop").notices.map((n) => [n.tone, n.text]),
    [
      [
        "warning",
        "Files attached in the app don't reach “web-shop”. Choose Set Up Again… under the project's More to fix this.",
      ],
    ],
  );
  // The button the notice names is there.
  assert.ok(offers(row(view, "Web shop")).some(([label, can]) => label === "Set Up Again…" && can));
  assert.deepEqual(row(view, "web-tools").notices, []);
  const busy = boxesView(
    PROJECTS,
    answer([box("web-shop")], {
      attachmentsOld: ["web-shop"],
      jobs: [job("web-shop", { state: "running", endedAt: null })],
    }),
  );
  assert.deepEqual(row(busy, "Web shop").notices, []);
});

test("B29: a box without the proxy's certificate says on its row that it reaches no service, and to set it up again", () => {
  const view = boxesView(PROJECTS, answer([box("web-shop"), box("web-tools")], { caMissing: ["web-shop"] }));
  assert.deepEqual(
    row(view, "Web shop").notices.map((n) => [n.tone, n.text]),
    [
      [
        "danger",
        "“web-shop” reaches no service of Agent Vault, as the proxy's certificate isn't in it. Choose Set Up Again… under the project's More to fix this.",
      ],
    ],
  );
  assert.ok(offers(row(view, "Web shop")).some(([label, can]) => label === "Set Up Again…" && can));
  assert.deepEqual(row(view, "web-tools").notices, []);
});

test("a notice names where its button stands: for a project's box the row More of its sheet, for a box without a project its own row in the list", () => {
  const worktrees = (name: string) => job(name, { action: "start", state: "failed", reason: WORKTREES_IN_PROJECT });
  const failed = (name: string, reason: BoxJob["reason"]) => job(name, { action: "new", state: "failed", reason });
  const said = (jobs: BoxJob[], boxes = jobs.map(({ name }) => box(name)), attachmentsOld: string[] = []) => {
    const view = boxesView(PROJECTS, answer(boxes, { jobs, attachmentsOld }));
    return [...view.projects, ...view.others].flatMap((r) =>
      r.notices.map(({ text }) => [r.projectId === null, text] as const),
    );
  };
  const inSheet = /under the project's More/;
  const inList = /[Oo]pen its row/;
  const all = [
    ...said([worktrees("web-shop"), worktrees("elsewhere")]),
    ...said([], [box("web-shop"), box("elsewhere")], ["web-shop", "elsewhere"]),
    ...said([failed("web-shop", BOX_NAME_TAKEN), failed("elsewhere", BOX_NAME_TAKEN), failed(NO_BOX, BOX_NAME_TAKEN)]),
  ];
  assert.equal(all.length, 7);
  for (const [inPlace, text] of all) {
    assert.match(text, inPlace ? inList : inSheet);
    assert.doesNotMatch(text, inPlace ? inSheet : inList);
  }
  // It shows in every tab the sheet opens from, so it names the tab the setup is in.
  const image = said([job("web-shop", { action: "renew", state: "failed", reason: BUILD_NOT_ALLOWED })])[0]![1];
  assert.match(image, /Press Build Image… in the setup of the Boxes tab/);
});

test("a notice closed with ✕ stays closed, its reason still in the opened row; the box's next job brings its own", () => {
  const first = job("web-shop", { state: "failed", reason: "timed out" });
  const shop = (latest: BoxJob, state = NO_TAB_STATE) =>
    row(boxesView(PROJECTS, answer([box("web-shop")], { jobs: [latest] }), state), "Web shop");
  const [notice] = shop(first).notices;
  assert.ok(notice);
  const closed = tab({ dismissed: new Set([notice.key]) });
  assert.deepEqual([shop(first, closed).notices, fact(shop(first, closed), "Last error")], [[], ["timed out"]]);
  const next = job("web-shop", { state: "inUse", startedAt: iso(CHECKED - 5_000), endedAt: iso(CHECKED - 2_000) });
  assert.equal(shop(next, closed).notices.length, 1);
});

test("a refused call says in one sentence why, on its row, until closed; its error stands in the opened row", () => {
  const again = "That didn't work. Try again.";
  // Only an error comes with a reason, and only then the notice says where it stands.
  const orLook = "That didn't work. Try again, or open its row to see why.";
  const cases: Array<[Parameters<typeof refusalOf>[0], string, string[]]> = [
    [{ ok: false, reason: "busy" }, "“web-shop” is busy with something else. Wait a moment, then try again.", []],
    [{ ok: false, reason: "full" }, "Too many boxes are changing right now. Wait a moment, then try again.", []],
    // Not seen through the call: once the stop has begun the call is rejected before the handler runs.
    [{ ok: false, reason: "stopping" }, again, []],
    [new Error("The plugin stopped"), orLook, ["The plugin stopped"]],
    [{ ok: false, reason: "invalid" }, again, []],
    // Only for a request without its project, which this tab never makes.
    [{ ok: false, reason: "noProject" }, again, []],
    [new Error("socket closed"), orLook, ["socket closed"]],
  ];
  for (const [result, text, error] of cases) {
    const refusal = refusalOf(result, 7);
    assert.ok(refusal);
    const refusals = new Map([["web-shop", refusal]]);
    const shop = row(boxesView(PROJECTS, answer([box("web-shop")]), tab({ refusals })), "Web shop");
    assert.deepEqual(
      [shop.notices.map((n) => [n.tone, n.text]), fact(shop, "Last error")],
      [[["danger", text]], error],
    );
    const closed = tab({ refusals, dismissed: new Set([shop.notices[0]!.key]) });
    assert.deepEqual(row(boxesView(PROJECTS, answer([box("web-shop")]), closed), "Web shop").notices, []);
  }
  assert.equal(refusalOf({ ok: true }, 8), null);
});

test("a preview that did not open says so under its box's row, until closed; the press knows its box", () => {
  const boxes = answer([box("web-shop", { preview: "http://127.0.0.1:47100/" }), box("worker")]);
  const shop = (patch: Partial<TabState>) => row(boxesView(PROJECTS, boxes, tab(patch)), "Web shop");
  const act = shop({}).button?.act;
  assert.deepEqual([act?.kind, act?.kind === "preview" && act.name], ["preview", "web-shop"]);
  const failed = shop({ unopened: new Map([["web-shop", 3]]) });
  const key = "preview:web-shop:3";
  assert.deepEqual(failed.notices, [{ key, tone: "danger", text: "The preview didn't open. Try again." }]);
  // Closed, it stays closed; the next one that does not open says so again.
  const dismissed = new Set([key]);
  assert.deepEqual(shop({ unopened: new Map([["web-shop", 3]]), dismissed }).notices, []);
  assert.equal(shop({ unopened: new Map([["web-shop", 4]]), dismissed }).notices.length, 1);
  assert.deepEqual(shop({ unopened: new Map([["worker", 5]]) }).notices, []);
});

test("a job or a refusal for a name no row shows gets a row of its own among the other boxes, until its notice is closed", () => {
  const creating = boxesView(
    PROJECTS,
    answer([], { jobs: [job("web-tools", { action: "new", state: "running", endedAt: null })] }),
  );
  const line = { state: { word: "Creating…", dot: "busy" }, look: null, text: null };
  assert.deepEqual(
    creating.others.map((r) => [r.key, r.title, r.line, r.button, r.buttons]),
    [["box:web-tools", "web-tools", line, null, []]],
  );
  const failedJob = answer([], { jobs: [job("web-tools", { action: "new", state: "failed", reason: "timed out" })] });
  const [only] = boxesView(PROJECTS, failedJob).others;
  assert.ok(only);
  assert.deepEqual(
    [only.title, only.line.state, only.button, only.notices.length, fact(only, "Last error")],
    ["web-tools", null, null, 1, ["timed out"]],
  );
  const closed = tab({ dismissed: new Set(only.notices.map((n) => n.key)) });
  assert.deepEqual(boxesView(PROJECTS, failedJob, closed).others, []);
  const refused = boxesView(
    PROJECTS,
    answer([]),
    tab({ refusals: new Map([["web-tools", refusalOf({ ok: false, reason: "busy" }, 1)!]]) }),
  );
  assert.deepEqual(
    refused.others.map((r) => [r.title, r.notices.length]),
    [["web-tools", 1]],
  );
  // A deleted box whose job is done leaves no row behind.
  assert.deepEqual(boxesView(PROJECTS, answer([], { jobs: [job("old-prototype", { action: "rm" })] })).others, []);
});

test("the dialogs: Set Up Again and Delete, with the option as the only way to data; what goes is said for the option as it is", () => {
  assert.deepEqual(setUpDialog("web-shop"), {
    title: "Set Up “web-shop” Again",
    text: BOX_TEXTS.setUpWhat,
    facts: BOX_TEXTS.setUpFacts,
    confirm: "Set Up Again",
    request: { action: "renew", name: "web-shop" },
  });
  assert.equal(setUpDialog(NO_BOX)?.title, "Set Up “Shared box” Again");
  assert.deepEqual(deleteDialog("web-shop", false, ""), {
    title: "Delete “web-shop”?",
    text: "The box is removed. Your files and chats stay.",
    back: null,
    option: "Also delete the box's chats and settings",
    optionHint: "This can't be undone",
    typeName: null,
    confirm: "Delete Box",
    request: { action: "rm", name: "web-shop" },
  });
  const all = deleteDialog("web-shop", true, "web-shop");
  assert.deepEqual(
    [all?.text, all?.confirm, all?.request],
    [
      "The box, its chats, its settings and its snapshots are deleted. Your project folder stays.",
      "Delete Box and Chats",
      { action: "rm", name: "web-shop", data: true },
    ],
  );
});

test("B25: with its option on, Delete asks for the box name and sends only for the exact name; without it, nothing to type", () => {
  const asked = deleteDialog("web-shop", true, "");
  assert.deepEqual(
    [asked?.typeName, asked?.confirm, asked?.request],
    [
      { hint: "Type “web-shop” to delete its chats and settings.", label: "Box name to confirm" },
      "Delete Box and Chats",
      null,
    ],
  );
  for (const typed of [
    "",
    "web",
    "web-sho",
    "Web-shop",
    "WEB-SHOP",
    " web-shop",
    "web-shop ",
    "web-shop\n",
    "web-shops",
  ]) {
    assert.equal(deleteDialog("web-shop", true, typed)?.request, null, JSON.stringify(typed));
  }
  assert.deepEqual(deleteDialog("web-shop", true, "web-shop")?.request, { action: "rm", name: "web-shop", data: true });
  // Without data nothing is asked and the request stands with nothing typed; what was typed does not matter.
  for (const typed of ["", "web-shop", "other"]) {
    const plain = deleteDialog("web-shop", false, typed);
    assert.deepEqual([plain?.typeName, plain?.request], [null, { action: "rm", name: "web-shop" }]);
  }
});

test("B25: for any typed text, Delete gives a request with data exactly when the text is the box name", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("web-shop", "research-notes", "a-b-1", "x"),
      fc.oneof(fc.string({ maxLength: 12 }), fc.constantFrom("web-shop", "Web-shop", " web-shop", "a-b-1 ", "X")),
      (name, typed) => {
        const request = deleteDialog(name, true, typed)?.request ?? null;
        assert.equal(request !== null, typed === name);
        if (request !== null) assert.deepEqual(request, { action: "rm", name, data: true });
      },
    ),
    propertyOptions({ seed: 20261219, numRuns: 500 }),
  );
});

test("B47: a Stop or Restart that found the box in use offers to force it, as the row's button and in the notice, until the notice is closed", () => {
  const preview = "http://127.0.0.1:47100/";
  const of = (action: BoxJob["action"], patch: Partial<Box> = {}, dismissed = new Set<string>()) => {
    const at = job("web-shop", { action, state: "inUse" });
    const list = answer([box("web-shop", { preview, ...patch })], { jobs: [at] });
    return row(boxesView(PROJECTS, list, tab({ dismissed })), "Web shop");
  };
  for (const [action, label] of [
    ["stop", "Force Stop…"],
    ["restart", "Force Restart…"],
  ] as const) {
    const asked = of(action);
    assert.deepEqual(asked.button, { label, act: { kind: "force", action, name: "web-shop" } });
    assert.deepEqual(
      asked.notices.map((n) => [n.tone, n.text]),
      [
        [
          "warning",
          `“web-shop” is still in use: a chat, a terminal or another program runs in it. Close it and try again, or choose ${label} to end it.`,
        ],
      ],
    );
    // What stood there before is in the opened row, first.
    assert.deepEqual(asked.buttons.map((b) => b.label).slice(0, 5), [
      "Preview",
      "Files",
      "Snapshots",
      "Stop",
      "Restart",
    ]);
    assert.equal(of(action, { imageCurrent: false }).button?.label, label);
    assert.deepEqual(
      of(action, { imageCurrent: false }).buttons.map((b) => b.label),
      ["Preview", "Files", "Snapshots", "Stop", "Restart", "Update…", "Set Up Again…", "Delete Box…"],
    );
    // A closed notice takes the offer with it, and a box that stopped meanwhile has nothing left to force.
    const closed = of(action, {}, new Set([asked.notices[0]!.key]));
    assert.deepEqual([closed.button?.label, closed.notices], ["Preview", []]);
    const stopped = of(action, { state: "exited" });
    assert.equal(stopped.button?.label, "Start");
    assert.equal(stopped.notices[0]!.text, BOX_TEXTS.inUse("web-shop"));
  }
  // Nothing else is forced: setting up again and deleting take a box only when nothing runs in it.
  for (const action of ["renew", "rm", "start", "new"] as const) {
    const other = of(action);
    assert.ok(![other.button, ...other.buttons].some((b) => b?.act?.kind === "force"), action);
  }
});

test("B47: the dialogs of Force Stop and Force Restart say what ends and what stays, and send that one box's forced step", () => {
  for (const [action, title, confirm, after] of [
    ["stop", "Force Stop “web-shop”", "Force Stop", /Then the box stops\.$/],
    ["restart", "Force Restart “web-shop”", "Force Restart", /Then the box starts again\.$/],
  ] as const) {
    const d = forceDialog(action, "web-shop")!;
    assert.deepEqual([d.title, d.confirm, d.request], [title, confirm, { action, name: "web-shop", force: true }]);
    assert.match(d.text, /^Everything that runs in the box ends/);
    assert.match(d.text, after);
    assert.deepEqual(
      d.facts.map((f) => f.label),
      ["Ends", "Stays"],
    );
  }
  assert.equal(forceDialog("stop", NO_BOX)?.title, "Force Stop “Shared box”");
  assert.equal(forceDialog("stop", "Not A Box"), null);
});

test("the delete dialog is drawn anew for each box, so its option never carries over to another box", () => {
  const screen = readFileSync(join(import.meta.dirname, "..", "client", "box-work.tsx"), "utf8");
  const uses = screen.match(/<DeleteModal\b[^]*?\/>/g) ?? [];
  assert.equal(uses.length, 1);
  assert.match(uses[0]!, /\bkey=\{dialog\.name\}/);
  assert.match(uses[0]!, /\bname=\{dialog\.name\}/);
});

/** Everything the tab can send from a view: what each button of each row sends, or the dialog it opens. */
function requestsOf(view: BoxesView) {
  const out: Array<{ request: object; from: string }> = [];
  for (const r of [...view.projects, ...view.others]) {
    for (const button of [r.button, ...r.buttons]) {
      const act = button?.act;
      if (act?.kind === "send") out.push({ request: act.request, from: act.request.action });
      if (act?.kind === "create") {
        assert.equal(createDialog(act.project, act.home, null).request, null);
        for (const choice of HOME_CHOICES) {
          const d = createDialog(act.project, act.home, choice);
          assert.ok(d.request, `Create Box asks for ${act.home.name} without a request`);
          out.push({ request: d.request, from: "create asked" });
        }
      }
      if (act?.kind === "setUp") {
        const d = setUpDialog(act.name);
        assert.ok(d, `Set Up Again offered for ${act.name} without a dialog`);
        out.push({ request: d.request, from: "setUp" });
      }
      if (act?.kind === "force") {
        const d = forceDialog(act.action, act.name);
        assert.ok(d, `${button!.label} offered for ${act.name} without a dialog`);
        out.push({ request: d.request, from: "force" });
      }
      if (act?.kind === "delete") {
        for (const data of [false, true]) {
          const d = deleteDialog(act.name, data, data ? act.name : "");
          assert.ok(d?.request, `Delete offered for ${act.name} without a dialog or its request`);
          out.push({ request: d.request, from: data ? "delete with data" : "delete" });
          // Without a project to give back the dialog only says whose the files are: no other request.
          if (act.back === null || act.back.project === null) continue;
          const back = deleteDialog(act.name, data, data ? act.name : "", { ...act.back, takes: true });
          assert.ok(back?.request && back.back !== null, act.name);
          out.push({ request: back.request, from: data ? "delete with both" : "delete with files" });
        }
      }
      if (act?.kind === "give" || act?.kind === "takeBack") {
        const d = (act.kind === "give" ? giveDialog : takeBackDialog)(act.name, act.project);
        assert.ok(d, `${button!.label} offered for ${act.name} without a dialog`);
        out.push({ request: d.request, from: act.kind });
      }
    }
  }
  return out;
}

const NAMES = ["web-shop", "research-notes", "billing-api", NO_BOX, "docs", "a-b-1"];
const anyName = fc.oneof(fc.constantFrom(...NAMES), fc.string({ maxLength: 8 }));
const anyBox = fc.record(
  {
    name: anyName,
    state: fc.constantFrom("running", "exited", "dead", "created", "paused"),
    imageCurrent: fc.boolean(),
    preview: fc.constantFrom(null, "https://x.example.com/", "javascript:alert(1)"),
    noNetwork: fc.constant(true),
  },
  { requiredKeys: ["name", "state", "imageCurrent", "preview"] },
);

/** Whose the files of the first projects are, in their order; null in box mode, "unread" while nobody can tell. */
const anyOwners = fc.oneof(
  fc.constantFrom(null, "unread" as const),
  fc.array(fc.constantFrom(...PROJECT_OWNERS), { maxLength: 6 }),
);
const ownersOf = (
  projects: readonly { rootPath: string }[],
  owners: null | "unread" | readonly ProjectOwner[],
): BoxesResult["projectOwners"] =>
  owners === null
    ? null
    : owners === "unread"
      ? { read: false, projects: [] }
      : {
          read: true,
          projects: projects.flatMap(({ rootPath: project }, i) => {
            const files = owners[i] ?? "yours";
            return files === "yours" ? [] : [{ project, files }];
          }),
        };

const anyJob = fc.record({
  action: fc.constantFrom(...BOX_ACTIONS),
  name: fc.constantFrom(...NAMES),
  data: fc.boolean(),
  state: fc.constantFrom(...BOX_JOB_STATES),
  reason: fc.constantFrom(null, ...BOX_JOB_FAILURES),
  startedAt: fc.constant(iso(CHECKED - 30_000)),
  endedAt: fc.constantFrom(null, iso(CHECKED - 10_000), iso(CHECKED + 10_000)),
});
const anyProjects = fc.array(
  fc.record({
    id: fc.uuid(),
    rootPath: fc.oneof(fc.constantFrom(...NAMES.map((n) => `/srv/${n}`)), fc.string({ maxLength: 12 })),
    title: fc.string({ maxLength: 6 }),
  }),
  { maxLength: 6 },
);
const anyTab = fc.record({
  pending: fc
    .array(fc.tuple(fc.constantFrom(...NAMES), fc.constantFrom(...BOX_ACTIONS)), { maxLength: 3 })
    .map((e) => new Map(e)),
  refusals: fc
    .array(
      fc.tuple(
        fc.constantFrom(...NAMES),
        fc.constantFrom("busy", "full", "stopping", "invalid") as fc.Arbitrary<"busy">,
      ),
      { maxLength: 3 },
    )
    .map((e) => new Map(e.map(([n, reason], i) => [n, refusalOf({ ok: false, reason }, i)!]))),
  unopened: fc.array(fc.tuple(fc.constantFrom(...NAMES), fc.nat(9)), { maxLength: 2 }).map((e) => new Map(e)),
  unsaved: fc.constant(new Map()),
  dismissed: fc.constant(new Set<string>()),
  asked: fc
    .array(
      fc.oneof(
        fc.tuple(
          fc.constantFrom(...NAMES),
          fc.constantFrom("update" as const, "force" as const, "stopWaiting" as const),
        ),
        fc.tuple(fc.constant(ALL_BOXES), fc.constantFrom("updateAll" as const, "stopWaitingAll" as const)),
      ),
      { maxLength: 2 },
    )
    .map((e) => new Map(e)),
});
const anyCount = fc.nat(9);
const at = fc.constantFrom(iso(CHECKED - 60_000), iso(CHECKED - 3 * RUN_SHOWN_MS));
/** Any updates of the boxes answer, null (unknown) among them. */
const anyUpdates: fc.Arbitrary<BoxUpdatesView | null> = fc.option(
  fc.record({
    run: fc.option(
      fc.record({
        phase: fc.constantFrom(...UPDATE_RUN_PHASES),
        reason: fc.constantFrom(null, ...BOX_JOB_FAILURES),
        startedAt: at,
        endedAt: fc.option(at),
        total: anyCount,
        updated: anyCount,
        failed: anyCount,
        left: anyCount,
        waiting: anyCount,
        updating: anyCount,
        inUse: fc.uniqueArray(fc.constantFrom(...NAMES), { maxLength: 3 }),
        skipped: fc.array(fc.record({ name: fc.constantFrom(...NAMES), why: fc.constantFrom(...BOX_NOT_UPDATABLE) }), {
          maxLength: 2,
        }),
      }),
    ),
    waiting: fc.uniqueArray(
      fc.record({ name: fc.constantFrom(...NAMES), for: fc.constantFrom("build", "use", "turn", "ca", "settings") }),
      { maxLength: 4, selector: (w) => w.name },
    ),
    cannot: fc.uniqueArray(fc.record({ name: fc.constantFrom(...NAMES), why: fc.constantFrom(...BOX_NOT_UPDATABLE) }), {
      maxLength: 2,
      selector: (c) => c.name,
    }),
    failures: fc.uniqueArray(
      fc.record({ name: fc.constantFrom(...NAMES), reason: fc.constantFrom(...BOX_JOB_FAILURES), at }),
      { maxLength: 4, selector: (f) => f.name },
    ),
  }),
);
const params = propertyOptions({ seed: 20261213, numRuns: 300 });

test("a box on an old image says Update available in its row's line, and its opened row how to get it; a box up to date says neither", () => {
  const says = (r: BoxRow) => [r.line.look, fact(r, BOX_TEXTS.facts.update)];
  const old = [BOX_TEXTS.updateAvailable, [BOX_TEXTS.updateHow]];
  const view = boxesView(
    PROJECTS,
    answer([box("web-shop"), box("research-notes", { state: "exited", imageCurrent: false })]),
  );
  assert.deepEqual(says(row(view, "Research notes")), old);
  // The button the opened row names is the row's own.
  assert.equal(row(view, "Research notes").button?.label, BOX_TEXTS.update);
  assert.deepEqual(says(row(view, "Web shop")), [null, []]);
  assert.deepEqual(says(boxesView([], answer([box("spare", { imageCurrent: false })])).others[0]!), old);
  for (const unread of [READING, FAILED])
    for (const r of boxesView(PROJECTS, unread).projects) assert.deepEqual(says(r), [undefined, []]);
});

test("one state of a box's updates: its row's line, its buttons and its opened row say the same, for every box, job, answer and call sent", () => {
  const agrees = (
    projects: Parameters<typeof boxesView>[0],
    boxes: readonly Partial<Box>[],
    jobs: readonly Partial<BoxJob>[],
    state: TabState,
    updates: BoxUpdatesView | null,
  ) => {
    const view = boxesView(projects, answer(boxes as Box[], { jobs: jobs as BoxJob[], updates }), state);
    for (const r of [...view.projects, ...view.others]) {
      const ending = r.line.state?.word === BOX_TEXTS.endingWait;
      // Forced just now (B316): the line says Updating… as for an update under way, but the opened row still what it waits for.
      const forcing =
        r.line.state?.word === BOX_TEXTS.underWay.update &&
        Object.values(BOX_TEXTS.updateWaitsFor).some((what) => fact(r, BOX_TEXTS.facts.update).includes(what));
      assert.ok(!forcing || (r.name !== null && state.asked.get(r.name) === "force"), r.key);
      const waits = ending || forcing || (r.line.text ?? "").startsWith(BOX_TEXTS.updateWaits);
      const cannot = BOX_NOT_UPDATABLE.some((why) =>
        [true, false].some((shared) => fact(r, BOX_TEXTS.facts.update).includes(BOX_TEXTS.updateCannot(why, shared))),
      );
      const said = [r.line.look === BOX_TEXTS.updateAvailable, r.line.look === BOX_TEXTS.updateFailed, waits];
      assert.ok(said.filter(Boolean).length <= 1, r.key);
      assert.equal(said.some(Boolean) || cannot, fact(r, BOX_TEXTS.facts.update).length === 1, r.key);
      const words = [...(r.button === null ? [] : [r.button]), ...r.buttons].map((b) => b.label);
      // A box that waits can only stop waiting, no other can; nothing is offered while it isn't known what waits.
      assert.equal(words.includes(BOX_TEXTS.stopWaiting), waits, r.key);
      assert.ok(!(waits && words.includes(BOX_TEXTS.update)), r.key);
      // What was asked just now can't be asked again, nor taken back before it is known to be taken.
      if (ending || forcing)
        for (const { label, act } of r.buttons)
          if (label === BOX_TEXTS.stopWaiting || label === BOX_TEXTS.forceUpdate) assert.equal(act, null, r.key);
      if (updates === null) assert.ok(!words.includes(BOX_TEXTS.update), r.key);
      // One that can't be updated offers none; the row's button may still say that one is under way.
      if (cannot) assert.ok([r.button, ...r.buttons].every((b) => b?.label !== BOX_TEXTS.update || b.act === null));
    }
  };
  // A box forced just now, which the seed of a pull request's run doesn't draw.
  const waiting = [{ name: "web-shop", for: "use" as const }];
  const forced = tab({ asked: new Map([["web-shop", "force" as const]]) });
  agrees([], [box("web-shop", { imageCurrent: false })], [], forced, { run: null, waiting, cannot: [], failures: [] });
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyUpdates,
      agrees,
    ),
    params,
  );
});

test("no row offers the same twice: the word of its button is not in the opened row too, for every box, job and action sent", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyUpdates,
      (projects, boxes, jobs, state, updates) => {
        const view = boxesView(projects, answer(boxes as Box[], { jobs: jobs as BoxJob[], updates }), state);
        for (const r of [...view.projects, ...view.others]) {
          const words = [...(r.button === null ? [] : [r.button]), ...r.buttons].map((b) => b.label);
          assert.equal(new Set(words).size, words.length, `${r.key}: ${words.join(", ")}`);
        }
      },
    ),
    params,
  );
});

/** The groups and the boxes' settings as they can stand while a sheet is open. */
const anySheet = fc.record({
  groupsRead: fc.boolean(),
  settings: fc.constantFrom(null, DEFAULT_BOX_SETTINGS, { ...DEFAULT_BOX_SETTINGS, idleHours: 0 as const }),
});
const groupsRead: GroupsState = { ...NO_GROUPS_STATE, saved: { state: "read", value: EMPTY_GROUPS } };

test("B51: every fact and every action a project's opened row had in a state stands in its sheet in the same state, once, in the row Box or the row More", () => {
  const kinds = new Set<string>();
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyUpdates,
      anySheet,
      anyOwners,
      (projects, boxes, jobs, state, updates, { groupsRead: read, settings }, owners) => {
        const view = boxesView(
          projects,
          answer(boxes as Box[], { jobs: jobs as BoxJob[], updates, projectOwners: ownersOf(projects, owners) }),
          state,
          read ? groupsRead : NO_GROUPS_STATE,
          settings as BoxSettings | null,
        );
        for (const r of view.projects) {
          const { box: inBox, more } = boxShares(r);
          for (const part of ["facts", "buttons"] as const) {
            const shared: readonly object[] = [...inBox[part], ...more[part]];
            const had: readonly object[] = r[part];
            assert.equal(shared.length, had.length, r.key);
            for (const one of had) assert.ok(shared.includes(one), JSON.stringify(one));
          }
          // The same object, so the same press on the same box, and one that can't be pressed stays so.
          for (const { act } of [...inBox.buttons, ...more.buttons]) if (act !== null) kinds.add(act.kind);
          assert.equal(more.facts[0]?.label, BOX_TEXTS.facts.folder, "More always opens on something");
          assert.match(moreSays(more), /^Folder/);
          assert.deepEqual(noticesOf(r.notices, "box"), r.notices);
        }
      },
    ),
    params,
  );
  // The states drawn reach every action, or this says nothing of it.
  for (const kind of [
    "send",
    "files",
    "snapshots",
    "setUp",
    "update",
    "ask",
    "memory",
    "keepRunning",
    "move",
    "delete",
    "takeBack",
  ])
    assert.ok(kinds.has(kind), kind);
});

test("B51: what is needed day by day stands in the row Box, what is set up once in the row More", () => {
  const base = "https://server-a.example.ts.net";
  const list = answer([box("web-shop", { preview: `${base}:47101/`, morePreviews: [`${base}:47102/`] })], {
    previewBase: previewBase(base)!,
    updates: { run: null, waiting: [], cannot: [], failures: [] },
  });
  const view = boxesView(PROJECTS, list, NO_TAB_STATE, groupsRead, { ...DEFAULT_BOX_SETTINGS, idleHours: 4 });
  const { box: inBox, more } = boxShares(row(view, "Web shop"));
  assert.deepEqual(
    [inBox, more].map(({ buttons }) => buttons.map((b) => b.label)),
    [
      ["Preview 2", "Preview on Other Devices…", "Files", "Snapshots", "Stop", "Restart", "Update…"],
      ["Set Up Again…", "Memory…", "Keep Running", "Move to Group…", "Delete Box…"],
    ],
  );
  assert.equal(moreSays(more), "Folder, group, memory, set up again, delete");
  // Without a box there is only the folder, and its group.
  const none = boxShares(row(boxesView(PROJECTS, answer([]), NO_TAB_STATE, groupsRead), "Web shop"));
  assert.deepEqual(none.box, { facts: [], buttons: [] });
  assert.equal(moreSays(none.more), "Folder, group");
});

test("the sheet's row Box says how many of the project's agents run, and what Stop does to them, only where the number is known and there are any", () => {
  const line: RowLine = { state: { word: "Running", dot: "on" }, look: null, text: null };
  assert.deepEqual(boxSays(line, 2), { ...line, text: "2 agents running" });
  assert.deepEqual(boxSays({ ...line, text: "Waiting to update" }, 1).text, "1 agent running · Waiting to update");
  for (const unknown of [null, 0]) assert.equal(boxSays(line, unknown), line);
  // A number read before the box stopped is over; one without a network still runs.
  for (const state of [{ word: "Stopped", dot: "off" }, { word: "Stopping…", dot: "busy" }, undefined] as const) {
    const still: RowLine = { state, look: null, text: null };
    assert.equal(boxSays(still, 2), still);
  }
  assert.equal(boxSays({ state: { word: BOX_TEXTS.noNetwork, dot: "bad" } }, 2).text, "2 agents running");
  const stop: RowButton = { label: BOX_TEXTS.stop, act: null };
  assert.match(boxNote([stop], 1) ?? "", /^Stop and Restart ask again before they end the agents at work$/);
  assert.deepEqual([boxNote([stop], 0), boxNote([stop], null), boxNote([], 2)], [null, null, null]);
});

test("a change of a project that was not saved says so at its row in Boxes, whatever is known of its box, until closed or saved", () => {
  const [shop] = PROJECTS;
  const unsaved = new Map([
    [`services:${shop!.id}`, { id: 4, said: "Could not save the assignment" }],
    [`account:${shop!.id}`, { id: 5, said: "The account is gone." }],
    [`messages:${shop!.id}`, { id: 7, said: "This route isn't set any more" }],
    [`schedules:${shop!.id}`, { id: 8, said: "The schedule couldn't be deleted." }],
  ]);
  const texts = [
    "Its services weren't changed. Could not save the assignment.",
    "Its Claude account wasn't changed. The account is gone.",
    "Its messages weren't changed. This route isn't set any more.",
    "Its schedules set by agents weren't changed. The schedule couldn't be deleted.",
  ];
  const parts = ["services", "account", "messages", "schedules"] as const;
  for (const known of [answer([box("web-shop")]), answer([]), READING, FAILED]) {
    const view = boxesView(PROJECTS, known, tab({ unsaved }));
    const { notices } = row(view, shop!.title);
    assert.deepEqual(notices.map((n) => n.text).slice(0, parts.length), texts);
    // In the sheet each stands at the row it is about.
    assert.deepEqual(
      parts.map((part) => noticesOf(notices, part)[0]?.text),
      texts,
    );
    for (const other of view.projects.slice(1)) assert.deepEqual(other.notices, []);
    const closed = boxesView(PROJECTS, known, tab({ unsaved, dismissed: new Set([notices[0]!.key]) }));
    assert.deepEqual(row(closed, shop!.title).notices[0]!.text, texts[1]);
  }
  // Another write that failed is another notice, so closing the one before hides nothing.
  const next = new Map([[`services:${shop!.id}`, { id: 6, said: "Again" }]]);
  const before = `unsaved:services:${shop!.id}:4`;
  const again = boxesView(PROJECTS, READING, tab({ unsaved: next, dismissed: new Set([before]) }));
  assert.equal(row(again, shop!.title).notices.length, 1);
});

test("B40: every call of the updates the tab can send is one the daemon takes, for one box or all; Update, Force Update and Update All ask first", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyUpdates,
      (projects, boxes, jobs, state, updates) => {
        const view = boxesView(projects, answer(boxes as Box[], { jobs: jobs as BoxJob[], updates }), state);
        const rows = [...view.projects, ...view.others];
        const buttons = [view.updateAll, view.run?.button ?? null, ...rows.flatMap((r) => [r.button, ...r.buttons])];
        for (const act of buttons.map((b) => b?.act)) {
          if (act?.kind === "ask") {
            assert.ok(boxUpdateInputSchema.safeParse(act.input).success, JSON.stringify(act.input));
            assert.ok(["stopWaiting", "stopWaitingAll"].includes(act.input.ask), act.input.ask);
          }
          if (act?.kind === "forceUpdate") {
            const { input } = forceUpdateDialog(act.name, { state: "reading" }, CHECKED);
            assert.ok(boxUpdateInputSchema.safeParse(input).success, JSON.stringify(input));
            assert.ok(
              updates?.waiting.some((w) => w.name === act.name && w.for === "use"),
              "only of a box in use",
            );
          }
          if (act?.kind === "update" || act?.kind === "updateAll") {
            const { input } = updateDialog(act.kind === "update" ? act.name : null);
            assert.ok(boxUpdateInputSchema.safeParse(input).success, JSON.stringify(input));
          }
        }
      },
    ),
    params,
  );
});

const NO_RUN: BoxUpdatesView = { run: null, waiting: [], cannot: [], failures: [] };
const updatesOf = (patch: Partial<BoxUpdatesView>) => ({ updates: { ...NO_RUN, ...patch } });
const runOf = (patch: Partial<NonNullable<BoxUpdatesView["run"]>>): NonNullable<BoxUpdatesView["run"]> => ({
  phase: "swap",
  reason: null,
  startedAt: iso(CHECKED - 120_000),
  endedAt: null,
  total: 41,
  updated: 12,
  failed: 0,
  left: 0,
  waiting: 3,
  updating: 2,
  inUse: [],
  skipped: [],
  ...patch,
});
const ENDED = iso(CHECKED - 60_000);

test("B40: a box with an update has Update as its row's one button and what it had before in the opened row; without one Update stands there", () => {
  const preview = "http://127.0.0.1:47100/";
  const of = (patch: Partial<Box>, more: Partial<BoxesResult> = {}) => {
    const r = row(boxesView(PROJECTS, answer([box("web-shop", { preview, ...patch })], more)), "Web shop");
    return [r.button?.label ?? null, ...r.buttons.map((b) => b.label).slice(0, 6)];
  };
  assert.deepEqual(of({ imageCurrent: false }), [
    "Update…",
    "Preview",
    "Files",
    "Snapshots",
    "Stop",
    "Restart",
    "Set Up Again…",
  ]);
  assert.deepEqual(of({ imageCurrent: false, state: "exited" }).slice(0, 2), ["Update…", "Start"]);
  assert.deepEqual(of({}), ["Preview", "Files", "Snapshots", "Stop", "Restart", "Update…", "Set Up Again…"]);
  // A box without a network is restarted first.
  assert.deepEqual(of({ imageCurrent: false, noNetwork: true }).slice(0, 4), ["Restart", "Files", "Snapshots", "Stop"]);
  // While it isn't known what waits, an update could only fail: none is offered, and the opened row says so.
  assert.deepEqual(of({ imageCurrent: false }, { updates: null }), [
    "Preview",
    "Files",
    "Snapshots",
    "Stop",
    "Restart",
    "Set Up Again…",
    "Delete Box…",
  ]);
  // Before the first agreed build the build dialog comes first (B38).
  const image = { present: false, own: false, askFirst: true, job: null };
  const first = boxesView(PROJECTS, answer([box("web-shop", { imageCurrent: false })], { image }));
  assert.deepEqual([row(first, "Web shop").button?.act, first.updateAll?.act], [{ kind: "image" }, { kind: "image" }]);
});

test("B40: a box that waits says so quietly and, opened, for what; its waiting can be ended, and a press shows at once", () => {
  const list = (waits: "build" | "use" | "turn" | "ca" | "settings") =>
    answer(
      [box("web-shop", { imageCurrent: false }), box("spare")],
      updatesOf({ waiting: [{ name: "web-shop", for: waits }] }),
    );
  for (const waits of ["build", "use", "turn", "ca", "settings"] as const) {
    const r = row(boxesView(PROJECTS, list(waits)), "Web shop");
    assert.deepEqual(r.line, { state: { word: "Running", dot: "on" }, look: null, text: "Waiting to update" });
    assert.deepEqual(fact(r, "Update"), [BOX_TEXTS.updateWaitsFor[waits]]);
    assert.deepEqual(r.buttons.find((b) => b.label === "Stop Waiting")?.act, {
      kind: "ask",
      input: { ask: "stopWaiting", name: "web-shop" },
    });
  }
  // For the proxy's CA it may wait for good, so the text says where to look, also when an own CA file is what is missing.
  assert.match(BOX_TEXTS.updateWaitsFor.ca, /the proxy and its CA file in the Agent Vault tab/);
  const asked = (of: string, ask: "update" | "stopWaiting" | "stopWaitingAll") =>
    tab({ asked: new Map<string, typeof ask>([[of, ask]]) });
  // Asked just now, it waits; what it waits for comes with the next read, and so does the way to end it.
  const now = boxesView(PROJECTS, answer([box("spare")]), asked("spare", "update")).others[0]!;
  assert.equal(now.line.text, "Waiting to update · Not used by a project");
  assert.equal(now.buttons.find((b) => b.label === "Stop Waiting")?.act, null);
  // The end of its waiting asked for: the button can't be pressed again, and the row's line says so (L26).
  for (const state of [asked("web-shop", "stopWaiting"), asked(ALL_BOXES, "stopWaitingAll")]) {
    const r = row(boxesView(PROJECTS, list("use"), state), "Web shop");
    assert.equal(r.buttons.find((b) => b.label === "Stop Waiting")?.act, null);
    assert.deepEqual(r.line, { state: { word: "Ending the wait…", dot: "busy" }, look: null, text: null });
  }
});

test("B40: a box that can't be updated is offered no update and says why in its opened row; its failed update still shows", () => {
  for (const why of BOX_NOT_UPDATABLE) {
    const cannot = [{ name: "web-shop", why }];
    const of = (patch: Partial<BoxUpdatesView>, more: Partial<Box> = {}) =>
      row(
        boxesView(
          PROJECTS,
          answer([box("web-shop", { imageCurrent: false, ...more })], updatesOf({ cannot, ...patch })),
        ),
        "Web shop",
      );
    const said = BOX_TEXTS.updateCannot(why);
    const r = of({});
    // Its row's button is what comes next again, not one that could only fail.
    assert.deepEqual([r.line.look, r.button, of({}, { state: "exited" }).button?.label], [null, null, "Start"], why);
    assert.deepEqual(fact(r, "Update"), [said]);
    const failures = [{ name: "web-shop", reason: "no project folder" as const, at: ENDED }];
    const failed = of({ failures });
    assert.deepEqual([failed.line.look, failed.notices.length], ["Update failed", 1]);
    assert.deepEqual(fact(failed, "Update"), [said]);
    assert.deepEqual(fact(failed, "Last update"), [`Failed ${dayClock(Date.parse(ENDED))}: no project folder`]);
    for (const { buttons, button } of [r, failed])
      assert.ok(![button, ...buttons].some((b) => b?.label === "Update…"), why);
    // One that waits still says so, and its waiting can be ended.
    const waits = of({ waiting: [{ name: "web-shop", for: "use" }] });
    assert.deepEqual([waits.line.text, fact(waits, "Update")], ["Waiting to update", [BOX_TEXTS.updateWaitsFor.use]]);
    assert.ok(waits.buttons.some((b) => b.label === "Stop Waiting"));
  }
  const both = (...names: string[]) =>
    boxesView(
      PROJECTS,
      answer(
        [box("web-shop"), box("spare")],
        updatesOf({ cannot: names.map((name) => ({ name, why: "noRecord" as const })) }),
      ),
    ).updateAll;
  assert.equal(both("web-shop", "spare"), null);
  assert.equal(both("web-shop")?.label, "Update All…");
});

test("B40: while a box is updated its row's button is Update, which can't be pressed, and it stands there only once", () => {
  const jobs = [job("web-shop", { action: "update", state: "running", endedAt: null })];
  const list = answer([box("web-shop", { imageCurrent: false })], { jobs });
  const r = row(boxesView(PROJECTS, list), "Web shop");
  assert.deepEqual(
    [r.line.state, r.button],
    [
      { word: BOX_TEXTS.underWay.update, dot: "busy" },
      { label: "Update…", act: null },
    ],
  );
  assert.ok(!r.buttons.some((b) => b.label === "Update…"));
});

test("B40: a box's failed update stays in its row's line, says why under it until closed, and when and why in the opened row, also while it waits again", () => {
  const failure = { name: "web-shop", reason: PREVIEW_PORT_TAKEN, port: 8101, at: ENDED } as const;
  const list = answer([box("web-shop")], updatesOf({ failures: [failure] }));
  const r = row(boxesView(PROJECTS, list), "Web shop");
  assert.deepEqual([r.line.look, r.button?.label], ["Update failed", "Update…"]);
  assert.deepEqual(
    r.notices.map((n) => n.text),
    [BOX_TEXTS.portTaken("update", "web-shop", 8101, true, false)],
  );
  assert.deepEqual(fact(r, "Update"), [`Failed ${dayClock(Date.parse(ENDED))}: ${PREVIEW_PORT_TAKEN}`]);
  const closed = row(boxesView(PROJECTS, list, tab({ dismissed: new Set([r.notices[0]!.key]) })), "Web shop");
  assert.deepEqual(
    [closed.notices, closed.line.look, fact(closed, "Update")],
    [[], "Update failed", fact(r, "Update")],
  );
  const waiting = [{ name: "web-shop", for: "use" as const }];
  const again = row(
    boxesView(PROJECTS, answer([box("web-shop")], updatesOf({ waiting, failures: [failure] }))),
    "Web shop",
  );
  assert.deepEqual([again.line.look, again.line.text, again.notices], [null, "Waiting to update", []]);
  assert.deepEqual(fact(again, "Update"), [BOX_TEXTS.updateWaitsFor.use]);
  assert.deepEqual(fact(again, "Last update"), fact(r, "Update"));
});

test("B316 B40: the opened row of a box that waits until nothing runs in it names what still does, with since when, or says that only a session holds it; unread, its general sentence stands", () => {
  const now = Date.parse("2026-01-08T12:00:00.000Z");
  const [today, days, weeks] = [HOUR, 3 * 24 * HOUR, 20 * 24 * HOUR].map((ms) => now - ms) as [number, number, number];
  const waitsFor = (what: "use" | "turn" | "build" | "ca" | "settings") => {
    const waiting = [{ name: "web-shop", for: what }];
    return row(boxesView(PROJECTS, answer([box("web-shop")], updatesOf({ waiting }))), "Web shop").facts;
  };
  for (const what of ["turn", "build", "ca", "settings"] as const) assert.equal(asksHolds(waitsFor(what)), false, what);
  const facts = waitsFor("use");
  assert.ok(asksHolds(facts));
  const says = (known: Known<BoxHolds | null>) =>
    withHolds(facts, known, now).flatMap(({ label, value }) => (label === "Update" ? [value] : []));
  const holds = (programs: [string, number | null][], more = 0, session = false) =>
    says({
      state: "read",
      value: { programs: programs.map(([name, at]) => ({ name, since: at === null ? null : iso(at) })), more, session },
    });
  const still = "Waits until nothing runs in the box. Still running: ";
  assert.deepEqual(holds([["claude", today]], 0, true), [`${still}claude (since ${clock(today, now)})`]);
  assert.notEqual(clock(days, now), clock(days, days), "with its weekday");
  assert.deepEqual(
    holds(
      [
        ["bash", weeks],
        ["node", days],
        ["vim", null],
      ],
      2,
    ),
    [`${still}bash (since ${dayClock(weeks)}), node (since ${clock(days, now)}), vim and 2 more`],
  );
  // It ended before its name was read, or Podman didn't say it.
  assert.deepEqual(holds([], 1), [`${still}1 program`]);
  assert.deepEqual(holds([], 0, true), [
    "Waits until nothing runs in the box: a session of an agent or a terminal still holds it",
  ]);
  for (const known of [{ state: "reading" }, { state: "failed" }, { state: "read", value: null }] as const)
    assert.deepEqual(says(known), [BOX_TEXTS.updateWaitsFor.use], known.state);
});

test("B316 B40: a box that waits until nothing runs in it can be forced, and no other; the press shows at once and can't be made twice", () => {
  const of = (what: "use" | "turn" | "build" | "ca" | "settings", state = NO_TAB_STATE) => {
    const waiting = [{ name: "web-shop", for: what }];
    return row(boxesView(PROJECTS, answer([box("web-shop")], updatesOf({ waiting })), state), "Web shop");
  };
  const offer = (r: BoxRow) => r.buttons.find(({ label }) => label === "Force Update…");
  for (const what of ["turn", "build", "ca", "settings"] as const) assert.equal(offer(of(what)), undefined, what);
  const waits = of("use");
  assert.deepEqual(offer(waits)?.act, { kind: "forceUpdate", name: "web-shop" });
  assert.equal(waits.button?.label, undefined, "it is no button of the closed row");
  // Beside the other way out of the wait.
  const labels = waits.buttons.map(({ label }) => label);
  assert.equal(labels.indexOf("Force Update…"), labels.indexOf("Stop Waiting") + 1);
  const asked = (ask: "force" | "stopWaiting") =>
    of("use", tab({ asked: new Map<string, typeof ask>([["web-shop", ask]]) }));
  for (const ask of ["force", "stopWaiting"] as const)
    for (const label of ["Force Update…", "Stop Waiting"])
      assert.equal(asked(ask).buttons.find((b) => b.label === label)?.act, null, `${ask}: ${label}`);
  assert.deepEqual(asked("force").line, { state: { word: "Updating…", dot: "busy" }, look: null, text: null });
  // Nor does a box that isn't in the queue offer it.
  assert.equal(offer(row(boxesView(PROJECTS, answer([box("web-shop")], updatesOf({}))), "Web shop")), undefined);
});

test("B316 B40: the dialog of Force Update names what ends, that an agent is cut off, that the image comes first and what stays; a force is taken once the box moves", () => {
  const now = Date.parse("2026-01-08T12:00:00.000Z");
  const at = now - HOUR;
  const holds = (value: BoxHolds | null) => forceUpdateDialog("web-shop", { state: "read", value }, now);
  const programs = [{ name: "claude", since: iso(at) }];
  const d = holds({ programs, more: 2, session: true });
  assert.deepEqual(
    [d.title, d.confirm, d.input],
    ["Force Update “web-shop”", "Force Update", { ask: "force", name: "web-shop" }],
  );
  assert.match(d.text, /^Everything that runs in the box ends, also an agent in the middle of its work\. /);
  const value = (of: typeof d, label: string) => of.facts.find((f) => f.label === label)?.value;
  assert.deepEqual(
    d.facts.map((f) => f.label),
    ["Ends", "Takes", "Stays", "Goes"],
  );
  assert.equal(value(d, "Ends"), `claude (since ${clock(at, now)}) and 2 more`);
  assert.match(value(d, "Takes")!, /nothing ends before it's ready$/);
  assert.equal(value(d, "Stays"), "Your files, your chats and the preview address");
  // Not read, or held by a session alone: everything there may be.
  for (const other of [
    holds(null),
    holds({ programs: [], more: 0, session: true }),
    forceUpdateDialog("web-shop", { state: "reading" }, now),
    forceUpdateDialog("web-shop", { state: "failed" }, now),
  ])
    assert.equal(value(other, "Ends"), "Agents at work, terminals, services and every other program in the box");
  assert.equal(forceUpdateDialog(NO_BOX, { state: "failed" }, now).title, "Force Update “Shared box”");

  // Whether an unanswered call was taken after all: not by a box that waits as it did.
  const input = { ask: "force", name: "web-shop" } as const;
  const list = (patch: Partial<BoxUpdatesView>, more: Partial<BoxesResult> = {}) =>
    answer([box("web-shop")], { ...updatesOf(patch), ...more });
  const before = list({ waiting: [{ name: "web-shop", for: "use" }] });
  const refusal = refusalOf(new Error("cut"), 1, sentNow(input, before))!;
  const left = (last: Known<BoxesResult>) => withoutTaken(new Map([["web-shop", refusal]]), last).size;
  assert.equal(left(before), 1);
  assert.equal(left(list({ waiting: [{ name: "web-shop", for: "turn" }] })), 0);
  assert.equal(left(list({}, { jobs: [job("web-shop", { action: "update", state: "running", endedAt: null })] })), 0);
  assert.equal(left(list({ failures: [{ name: "web-shop", reason: "build failed", at: ENDED }] })), 0);
  const said = row(
    boxesView(
      PROJECTS,
      before,
      tab({ refusals: new Map([["web-shop", refusalOf({ ok: false, reason: "notInUse" }, 2)!]]) }),
    ),
    "Web shop",
  ).notices.map(({ text }) => text);
  assert.deepEqual(said, ["“web-shop” no longer waits for what runs in it, so nothing was ended."]);
});

test("B40: Update All stands at the list's head while it can start something: with a box it can update, what waits known and no run that moves", () => {
  const offered = (list: Known<BoxesResult>, state = NO_TAB_STATE) => boxesView(PROJECTS, list, state).updateAll;
  const waits = (what: "use" | "turn" | "ca" | "settings") => ({ name: "web-shop", for: what });
  assert.deepEqual(offered(answer([box("web-shop")])), { label: "Update All…", act: { kind: "updateAll" } });
  for (const phase of ["done", "failed"] as const)
    assert.ok(offered(answer([box("web-shop")], updatesOf({ run: runOf({ phase, endedAt: ENDED }) }))));
  for (const none of [
    READING,
    FAILED,
    answer([]),
    answer([box("web-shop")], { available: false }),
    answer([box("web-shop")], { updates: null }),
    answer([box("web-shop")], updatesOf({ run: runOf({ phase: "build" }) })),
    answer([box("web-shop")], updatesOf({ run: runOf({ updating: 1 }) })),
    answer([box("web-shop")], updatesOf({ run: runOf({ updating: 0, waiting: 1 }), waiting: [waits("turn")] })),
    answer([box("web-shop")], updatesOf({ run: runOf({ updating: 0, waiting: 1 }), waiting: [waits("settings")] })),
  ])
    assert.equal(offered(none), null);
  // One that only waits for boxes in use, or for the proxy's CA, gives way to a new one; once pressed, that one starts.
  for (const what of ["use", "ca"] as const) {
    const inUse = what === "use" ? ["web-shop"] : [];
    const run = runOf({ updating: 0, waiting: 1, inUse });
    const list = answer([box("web-shop")], updatesOf({ run, waiting: [waits(what)] }));
    assert.deepEqual(offered(list), { label: "Update All…", act: { kind: "updateAll" } });
    const asked = tab({ asked: new Map([[ALL_BOXES, "updateAll"]]) });
    assert.equal(offered(list, asked), null);
    assert.deepEqual(boxesView(PROJECTS, list, asked).run?.line, { state: { word: "Starting…", dot: "busy" } });
  }
  assert.equal(offered(answer([box("web-shop")]), tab({ asked: new Map([[ALL_BOXES, "updateAll"]]) })), null);
});

test("B40: Update All's row says how far it is in one sentence, spins only while something moves, and ends the waiting of all", () => {
  const says = (list: Partial<BoxUpdatesView>, state = NO_TAB_STATE) =>
    boxesView(PROJECTS, answer([box("web-shop")], updatesOf(list)), state).run;
  assert.equal(says({}), null);
  assert.deepEqual(says({}, tab({ asked: new Map([[ALL_BOXES, "updateAll"]]) }))?.line, {
    state: { word: "Starting…", dot: "busy" },
  });
  const stop = { label: "Stop Waiting", act: { kind: "ask", input: { ask: "stopWaitingAll" } } };
  const build = says({ run: runOf({ phase: "build", updated: 0, updating: 0, waiting: 41 }) });
  assert.deepEqual(build?.line, { state: { word: "Building the box image", dot: "busy" }, text: "41 boxes follow" });
  assert.deepEqual(build?.button, stop);
  assert.deepEqual(says({ run: runOf({}) })?.line, { state: { word: "12 of 41 updated, 3 waiting", dot: "busy" } });
  // Only boxes in use are left: nothing spins, the opened row names them, and the waiting can be ended.
  const waiting = [
    { name: "web-shop", for: "use" as const },
    { name: NO_BOX, for: "use" as const },
  ];
  const skipped = [{ name: "old", why: "noProjectFolder" as const }];
  const inUse = ["web-shop", NO_BOX];
  const left = says({ run: runOf({ updated: 38, updating: 0, failed: 1, waiting: 2, inUse, skipped }), waiting });
  assert.deepEqual(left?.line, { text: "38 of 41 updated, 2 waiting, 1 failed" });
  assert.deepEqual(left?.button, stop);
  assert.deepEqual(left?.facts, [
    { label: "In use", value: "web-shop and Shared box" },
    { label: "Can't be updated", value: "old (its project folder is gone)" },
  ]);
  // A box that waits by a click of its own is not the run's: the row neither names it nor spins for it.
  const one = runOf({ updated: 39, updating: 0, waiting: 1, left: 1, inUse: ["web-shop"] });
  for (const waits of ["use", "turn"] as const) {
    const r = says({ run: one, waiting: [{ name: "spare", for: waits }, waiting[0]!] });
    assert.deepEqual(r?.line, { text: "39 of 41 updated, 1 waiting, 1 left as it was" }, waits);
    assert.deepEqual(r?.facts, [{ label: "In use", value: "web-shop" }], waits);
  }
  // Nothing moves while the queue is on hold or the proxy's CA can't be had, and the list is not read fast for it.
  for (const waits of ["settings", "ca"] as const) {
    const still = { run: runOf({ updating: 0, waiting: 1 }), waiting: [{ name: "web-shop", for: waits }] };
    assert.deepEqual(says(still)?.line, { text: "12 of 41 updated, 1 waiting" }, waits);
    assert.equal(pollMs(answer([], updatesOf(still)), NO_TAB_STATE), 60_000, waits);
  }
  // Beside those, one of the run whose turn comes does move.
  const turn = [
    { name: "web-shop", for: "ca" as const },
    { name: "spare", for: "turn" as const },
  ];
  assert.equal(says({ run: runOf({ updating: 0, waiting: 2 }), waiting: turn })?.line.state?.dot, "busy");
  // An update under way can't be ended.
  assert.equal(says({ run: runOf({ waiting: 0 }) })?.button, null);
  // Its end asked for: the button can't be pressed again, and the line says so (L26).
  const ending = says({ run: runOf({}) }, tab({ asked: new Map([[ALL_BOXES, "stopWaitingAll"]]) }));
  assert.deepEqual([ending?.button?.act, ending?.line], [null, { state: { word: "Ending the wait…", dot: "busy" } }]);
});

test("B229 B40: while the plugin's settings can't be read Update All's row says that it waits for them and, opened, where to look; nothing spins", () => {
  const waiting = [{ name: "web-shop", for: "settings" as const }];
  const fact = { label: "On hold", value: BOX_TEXTS.updateWaitsFor.settings };
  assert.match(fact.value, /the Agent Vault tab/);
  for (const [phase, text] of [
    ["build", "Waits for the plugin's settings"],
    ["swap", "12 of 41 updated, 1 waiting"],
  ] as const) {
    const list = answer([box("web-shop")], updatesOf({ run: runOf({ phase, updating: 0, waiting: 1 }), waiting }));
    const view = boxesView(PROJECTS, list);
    assert.deepEqual([view.run?.line, view.run?.facts], [{ text }, [fact]], phase);
    assert.equal(view.run?.button?.label, "Stop Waiting");
    assert.equal(pollMs(list, NO_TAB_STATE), 60_000, phase);
  }
});

test("B41: under Update boxes automatically stand the last run, also one that failed, and the next, or what is missing", () => {
  const [last, next] = [Date.parse("2026-12-20T02:00:00Z"), Date.parse("2026-12-27T02:00:00Z")];
  const [ran, runs] = [dayClock(last), dayClock(next)];
  const weekly = (result: WeeklyLast["result"] | null) => ({
    weekly: { last: result === null ? null : { at: iso(last), result }, next: iso(next) },
  });
  const says = (result: WeeklyLast["result"] | null) => weeklyHint("weekly", answer([], weekly(result)));
  assert.equal(says(null), `Next run ${runs}`);
  assert.equal(says("started"), `Last run ${ran}. Next run ${runs}.`);
  assert.equal(says("buildFailed"), `Last run ${ran} failed. Next run ${runs}.`);
  assert.match(says("underWay"), /skipped, one was under way/);
  // Off, or without an answer, no time is claimed.
  assert.equal(weeklyHint("off", answer([], weekly("started"))), BOX_TEXTS.settings.weekly.off);
  assert.equal(weeklyHint("weekly", READING), BOX_TEXTS.checking);
  for (const list of [FAILED, answer([], { weekly: null })])
    assert.equal(weeklyHint("weekly", list), BOX_TEXTS.settings.weekly.unknown);
  // Before the user agreed to a build nothing runs, and the setting names the way there.
  const image = { present: false, own: false, askFirst: true, job: null };
  const asks = answer([], { image, ...weekly(null) });
  assert.match(weeklyHint("weekly", asks), /press Build Image… in the setup/);
  // One quiet line each (L27), with the longest times.
  for (const result of weeklyLastSchema.shape.result.options) {
    const longest = `${BOX_TEXTS.settings.weekly.last[result]("Dec 20, 10:00 PM")}. ${BOX_TEXTS.settings.weekly.next("Dec 27, 10:00 PM")}.`;
    assert.ok(longest.length <= 80, `${longest}: ${longest.length}`);
  }
  const { off, notAllowed, unknown } = BOX_TEXTS.settings.weekly;
  for (const hint of [off, notAllowed, unknown, BOX_TEXTS.settings.restoreHint])
    assert.ok(hint.length <= 80, `${hint}: ${hint.length}`);
});

test("B48: restoring the default settings says after how many hours idle boxes stop then, also those set to keep running", () => {
  const hours = `after ${DEFAULT_BOX_SETTINGS.idleHours} hours`;
  const { restoreHint, resetDialog } = BOX_TEXTS.settings;
  assert.ok(restoreHint.includes(`idle stop ${hours}`), restoreHint);
  assert.match(resetDialog.text.join(" "), new RegExp(`stopped ${hours}, also one set to keep running`));
});

test("B206: under settings that can't be read stands what the boxes get without them only while the values are invalid; after a failed read nobody knows it", () => {
  const hint = (status: string) => unreadSettingsHint(resetOffered({ status, reset: async () => true }));
  assert.match(hint("invalid"), new RegExp(`gets ${DEFAULT_BOX_SETTINGS.previews} preview address\\b`));
  // A failed read: the connection of this app (the daemon goes on with the saved values) or the daemon's file (it takes the
  // defaults). The app can't tell which, so neither what the boxes get nor whose fault it is may be claimed.
  assert.doesNotMatch(hint("error"), /\d|weekly|preview|this app|daemon/i);
  for (const said of [hint("invalid"), hint("error")]) assert.ok(said.length <= 80, `${said}: ${said.length}`);
});

test("B41: a dialog that turns on the weekly update or the snapshots is dropped once the settings can't be read any more, so it never reopens unasked", () => {
  const S = SNAPSHOTS_TEXTS.settings;
  for (const [label, value] of [
    [BOX_TEXTS.settings.updates, "weekly"],
    [S.label, "on"],
  ] as const)
    for (const state of ["failed", "reading"] as const) {
      const none = () => undefined;
      const section = mounted<[object], Drawn>("client/box-settings.tsx", "BoxSettingsSection", {
        ...{ BOX_TEXTS, SNAPSHOTS_TEXTS, LIST_TEXTS, afterLoads, languageLoads, languagesHint, unreadSettingsHint },
        ...{ idleHoursIn: none, fileLimitIn: none, memoryChoices: () => [], gitHint: none, chosenGit: none },
        ...{ UPDATES: [], SNAPSHOTS: [], COUNTS: [], IDLE_OPTIONS: [], FILE_LIMIT_OPTIONS: [], SNAPSHOT_SPACES: [] },
        useToast: none,
      });
      const at = (saved: Known<BoxSettings>) =>
        section({ saved, resetOffer: null, updatesHint: () => "", languagesMissing: [], theme: {} });
      const read: Known<BoxSettings> = { state: "read", value: DEFAULT_BOX_SETTINGS };
      const asks = (saved: Known<BoxSettings>) => drawnIn(at(saved), "TurnOn").length;
      const select = drawnIn(at(read), "SettingsSelect").find(({ props }) => props.label === label);
      (select!.props.onValueChange as (value: string) => void)(value);
      assert.equal(asks(read), 1, `${label}: its press asks`);
      assert.equal(asks({ state }), 0);
      assert.equal(asks(read), 0, `${label}: it does not come back unasked after ${state}`);
    }
});

test("B41: the dialog that turns the weekly update on says when it runs, and that it downloads and builds every week", () => {
  const { title, text, facts } = BOX_TEXTS.settings.weeklyDialog;
  assert.equal(title, titleCase(title));
  assert.match(text, new RegExp(`Every Sunday at ${WEEKLY_HOUR}:00 .* a new box image is built`));
  const loads = facts.find(({ label }) => label === "Downloads every week");
  assert.match(loads?.value ?? "", /Docker Hub.*Debian.*npm/);
  const off = facts.find(({ label }) => label === "If Paseo was off");
  assert.match(off?.value ?? "", new RegExp(` ${WEEKLY_AFTER_START_MS / 60_000} minutes after`));
});

test("B40: the waiting of several boxes ends at once also without a run, beside what became of the last one", () => {
  const clicks = (n: number) =>
    ["web-shop", "spare", "third"].slice(0, n).map((name) => ({ name, for: "use" as const }));
  const says = (list: Partial<BoxUpdatesView>) => boxesView(PROJECTS, answer([box("web-shop")], updatesOf(list))).run;
  // One box has the way to end its waiting in its own row.
  assert.equal(says({ waiting: clicks(1) }), null);
  const stop = { label: "Stop Waiting", act: { kind: "ask", input: { ask: "stopWaitingAll" } } };
  const several = says({ waiting: clicks(3) });
  assert.deepEqual([several?.line, several?.button], [{ text: "3 boxes wait to update" }, stop]);
  const failed = runOf({ phase: "failed", reason: "timed out", updated: 0, waiting: 0, updating: 0, endedAt: ENDED });
  const beside = says({ run: failed, waiting: clicks(2) });
  assert.equal(beside?.line.text, `Failed ${dayClock(Date.parse(ENDED))} · 2 waiting`);
  assert.deepEqual([beside?.button, beside?.notices.length], [stop, 1]);
});

test("B40: the row of Update All stays while the box list can't be read, as its answer still says how far it is", () => {
  const list = answer([], { available: false, ...updatesOf({ run: runOf({}) }) });
  const view = boxesView(PROJECTS, list);
  assert.deepEqual(view.run?.line, { state: { word: "12 of 41 updated, 3 waiting", dot: "busy" } });
  assert.equal(view.updateAll, null);
});

test("B40: what became of Update All stands for a day; a failed build says once why, until the next run; unknown updates say so", () => {
  const says = (list: Partial<BoxesResult>, state = NO_TAB_STATE) =>
    boxesView(PROJECTS, answer([box("web-shop")], list), state).run;
  const done = (endedAt: string) =>
    says(updatesOf({ run: runOf({ phase: "done", waiting: 0, updating: 0, updated: 40, left: 1, endedAt }) }));
  assert.deepEqual(done(ENDED)?.line, { text: `40 of 41 updated, 1 left as it was · ${dayClock(Date.parse(ENDED))}` });
  assert.equal(done(iso(CHECKED - RUN_SHOWN_MS)), null);
  const failed = (reason: BoxJob["reason"], updated = 0) =>
    says(
      updatesOf({
        run: runOf({
          phase: "failed",
          reason,
          updated,
          waiting: 0,
          updating: 0,
          endedAt: iso(CHECKED - 9 * RUN_SHOWN_MS),
        }),
      }),
    );
  for (const reason of BOX_JOB_FAILURES) {
    const r = failed(reason);
    assert.equal(r?.tone, "danger", reason);
    assert.equal(r.notices.length, 1, reason);
    assert.deepEqual(r.facts, [{ label: "Last error", value: reason }]);
  }
  assert.match(failed("timed out")!.notices[0]!.text, /longer than 30 minutes.* No box was changed\.$/);
  assert.match(failed("timed out", 3)!.notices[0]!.text, /The boxes left stay as they were\.$/);
  assert.match(failed(BUILD_NOT_ALLOWED)!.notices[0]!.text, /Press Build Image…/);
  assert.deepEqual(
    [says({ updates: null })?.title, says({ updates: null })?.tone],
    ["The updates can't be read", "warning"],
  );
});

test("B40: a refused update says why where it was asked for, until closed: at its box, or in a row of Update All's own", () => {
  const no = (of: string, result: Parameters<typeof refusalOf>[0]) =>
    tab({ refusals: new Map([[of, refusalOf(result, 1)!]]) });
  const list = answer([box("web-shop")]);
  for (const reason of BOX_UPDATE_REFUSALS) {
    const refusal = { id: 1, reason, details: null };
    const at = (of: string, dismissed = new Set<string>()) =>
      boxesView(PROJECTS, list, tab({ refusals: new Map([[of, refusal]]), dismissed }));
    const text = BOX_TEXTS.updateRefusals[reason]("web-shop");
    assert.deepEqual(
      row(at("web-shop"), "Web shop").notices.map((n) => n.text),
      [text],
    );
    assert.equal(at("web-shop").run, null);
    const all = at(ALL_BOXES);
    assert.equal(all.run?.notices.length, 1, reason);
    assert.deepEqual(all.run?.line, { text: "Nothing was started" }, reason);
    assert.ok([...all.projects, ...all.others].every((r) => r.notices.length === 0));
    assert.equal(at(ALL_BOXES, new Set([all.run!.notices[0]!.key])).run, null);
  }
  // A call that itself failed has its error in the opened row.
  // Whether it began is not known then, and no row says it didn't.
  const lost = no(ALL_BOXES, new Error("The plugin stopped"));
  assert.deepEqual(boxesView(PROJECTS, list, lost).run?.line, { text: "It isn't known whether it started" });
  assert.deepEqual(boxesView(PROJECTS, list, lost).run?.facts, [{ label: "Last error", value: "The plugin stopped" }]);
});

test("B40: a call without an answer is no refusal once the list shows that the daemon took it, and what stands there before speaks of what was asked", () => {
  const waiting = [
    { name: "web-shop", for: "use" as const },
    { name: "spare", for: "use" as const },
  ];
  const boxes = [box("web-shop"), box("spare")];
  const failure = { name: "web-shop", reason: "timed out" as const, at: ENDED };
  const running = job("web-shop", { action: "stop", state: "running", startedAt: iso(NOW), endedAt: null });
  const stop = boxesView(PROJECTS, answer(boxes)).projects.flatMap((r) =>
    r.buttons.flatMap((b) => (b.act?.kind === "send" && b.act.request.action === "stop" ? [b.act.request] : [])),
  )[0]!;
  const none = answer(boxes);
  const waits = answer(boxes, updatesOf({ waiting }));
  const cases: Array<[Sent["asked"], Known<BoxesResult>, Known<BoxesResult>, Known<BoxesResult>[]]> = [
    // What was asked for, the list then, the one that shows it was not taken, and those that show it was.
    [{ ask: "updateAll" }, none, none, [answer(boxes, updatesOf({ run: runOf({ phase: "build" }) }))]],
    // Another run than the last one, also when it ended at once.
    [
      { ask: "updateAll" },
      answer(boxes, updatesOf({ run: runOf({ phase: "done", startedAt: ENDED }) })),
      answer(boxes, updatesOf({ run: runOf({ phase: "done", startedAt: ENDED }) })),
      [answer(boxes, updatesOf({ run: runOf({ phase: "failed", startedAt: iso(NOW) }) }))],
    ],
    [{ ask: "stopWaitingAll" }, waits, waits, [none]],
    [{ ask: "stopWaiting", name: "spare" }, waits, waits, [answer(boxes, updatesOf({ waiting: waiting.slice(0, 1) }))]],
    [
      { ask: "update", name: "web-shop" },
      none,
      none,
      [
        waits,
        answer(boxes, { jobs: [{ ...running, action: "update" }] }),
        answer(boxes, updatesOf({ failures: [failure] })),
      ],
    ],
    [stop, answer(boxes, { jobs: [job("web-shop")] }), none, [answer(boxes, { jobs: [running] })]],
  ];
  for (const [asked, before, not, taken] of cases) {
    const what = JSON.stringify(asked);
    const refusal = refusalOf(new Error("Connection lost"), 1, sentNow(asked, before))!;
    const kept = new Map([["name" in asked ? asked.name : ALL_BOXES, refusal]]);
    const others: Known<BoxesResult>[] = [READING, FAILED, before, not];
    for (const list of others) assert.equal(withoutTaken(kept, list), kept, what);
    for (const list of taken) assert.equal(withoutTaken(kept, list).size, 0, what);
    // A refusal the daemon gave stays, whatever the list says.
    const given = new Map([[ALL_BOXES, refusalOf({ ok: false, reason: "stopping" }, 1, sentNow(asked, before))!]]);
    assert.equal(withoutTaken(given, taken[0]!), given, what);
  }
  assert.equal(sentNow({ ask: "updateAll" }, READING), undefined);
  const line = (asked: Sent["asked"]) => {
    const refusal = refusalOf(new Error("Connection lost"), 1, sentNow(asked, none))!;
    return boxesView(PROJECTS, none, tab({ refusals: new Map([[ALL_BOXES, refusal]]) })).run?.line;
  };
  assert.deepEqual(line({ ask: "updateAll" }), { text: "It isn't known whether it started" });
  assert.deepEqual(line({ ask: "stopWaitingAll" }), { text: "It isn't known whether the waiting ended" });
});

test("B40: the list is read fast while an update moves by itself, else at its usual pace, also while a box in use waits", () => {
  const pace = (list: Partial<BoxUpdatesView>) => pollMs(answer([], updatesOf(list)), NO_TAB_STATE);
  assert.equal(pace({ run: runOf({ phase: "build" }) }), 2_000);
  assert.equal(pace({ waiting: [{ name: "web-shop", for: "turn" }] }), 2_000);
  assert.equal(pace({ waiting: [{ name: "web-shop", for: "use" }] }), 60_000);
  assert.equal(pace({ run: runOf({ phase: "done" }) }), 60_000);
});

test("B40: the dialogs of Update and Update All say how long it takes, what stays and goes, and that work is never cut off; Update All's also what is downloaded and the disk space", () => {
  const one = updateDialog("web-shop");
  assert.deepEqual(
    [one.title, one.confirm, one.input],
    ["Update “web-shop”", "Update", { ask: "update", name: "web-shop" }],
  );
  assert.deepEqual(
    one.facts.map((f) => f.label),
    ["Takes", "Stays", "Goes"],
  );
  assert.match(one.text, /waits until it's free/);
  // The shared box can't be deleted in the tab, so no text says to.
  assert.match(BOX_TEXTS.updateRefusals.noRecord("web-shop"), /Delete it/);
  assert.match(BOX_TEXTS.updateCannot("noRecord"), /delete it/);
  assert.doesNotMatch(BOX_TEXTS.updateCannot("noRecord", true), /[Dd]elete/);
  assert.doesNotMatch(BOX_TEXTS.updateRefusals.noRecord(BOX_TEXTS.shared, true), /[Dd]elete/);
  const refusal = tab({ refusals: new Map([[NO_BOX, { id: 1, reason: "noRecord", details: null }]]) });
  assert.doesNotMatch(boxesView([], answer([box(NO_BOX)]), refusal).others[0]!.notices[0]!.text, /[Dd]elete/);
  assert.equal(updateDialog(NO_BOX).title, "Update “Shared box”");
  const all = updateDialog(null);
  assert.deepEqual([all.title, all.confirm, all.input], ["Update All Boxes", "Update All", { ask: "updateAll" }]);
  assert.deepEqual(
    all.facts.map((f) => f.label),
    ["Takes", "Downloads", "Disk space", "Stays", "Goes"],
  );
  assert.match(all.text, /no work is cut off/);
});

test("B17: every request the tab can send is one the daemon runs: {action, name}, rm with data only from the delete option, a force only from its dialog; never rm of none", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      fc.uniqueArray(fc.constantFrom(...NAMES), { maxLength: 4 }),
      anyOwners,
      (projects, boxes, jobs, state, kept, owners) => {
        const homesWithoutRecord = kept.map((name) => keptHome(name));
        const projectOwners = ownersOf(projects, owners);
        const list = answer(boxes as Box[], { jobs: jobs as BoxJob[], homesWithoutRecord, projectOwners });
        const view = boxesView(projects, list, state);
        for (const { request, from } of requestsOf(view)) {
          const plan = boxActionPlan(request);
          assert.ok(plan.ok, `${from}: ${JSON.stringify(request)}`);
          assert.ok(Object.isFrozen(request), from);
          const keys = Object.keys(request).sort().join(",");
          // Create Box also names the row's project, by its id (B29); a box is made for no other.
          const create = plan.action === "new";
          const expected = create
            ? from === "create asked"
              ? "action,home,name,project"
              : "action,name,project"
            : from === "delete with data"
              ? "action,data,name"
              : from === "delete with both"
                ? "action,data,name,project"
                : from === "takeBack" || from === "delete with files"
                  ? "action,name,project"
                  : from === "force"
                    ? "action,force,name"
                    : "action,name";
          assert.equal(keys, expected, `${from}: ${keys}`);
          if (plan.project !== null) {
            const project = projects.find((p) => p.id === plan.project);
            assert.ok(project && boxNameOf(project.rootPath) === plan.name, `${from} for ${plan.name}`);
          }
          assert.ok(!(plan.action === "rm" && plan.name === NO_BOX), from);
        }
        for (const r of [...view.projects, ...view.others]) {
          if (r.name === NO_BOX) assert.ok(!r.buttons.some((b) => b.label === BOX_TEXTS.remove));
        }
      },
    ),
    params,
  );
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
  behind: null,
  untrusted: false,
  working: null,
  ...patch,
});

test("a project's Agent Vault services: what is assigned, how many a new session gets, what is no longer granted", () => {
  assert.deepEqual(vaultView(undefined, null), { line: "Checking…", dropped: null });
  assert.deepEqual(vaultView(undefined, "offline"), {
    line: "Can't ask the plugin for the services: offline",
    dropped: null,
  });
  assert.deepEqual(vaultView(projectStatus(), null), { line: "No services", dropped: null });
  assert.deepEqual(
    vaultView(projectStatus({ assigned: ["bundle:web", "github"], usable: ["github", "npm", "vercel"] }), null),
    { line: "bundle web, github. A new session gets 3 services.", dropped: null },
  );
  assert.deepEqual(
    vaultView(projectStatus({ assigned: ["bundle:old", "github"], usable: ["github"], dropped: ["bundle:old"] }), null),
    { line: "bundle old, github. A new session gets 1 service.", dropped: "Not granted any more: bundle old" },
  );
  assert.deepEqual(vaultView(projectStatus({ assigned: ["bundle:old"], dropped: ["bundle:old"] }), null), {
    line: "bundle old. A new session gets no service.",
    dropped: "Not granted any more: bundle old",
  });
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
  places: [],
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
  // L4: the account piece's mark, as the Claude accounts tab and the Connections tab draw it.
  assert.deepEqual(active.mark, { initial: "W", slot: 0 });
  assert.equal(active.pill, null);
  assert.deepEqual(
    active.meters.map((m) => [m.label, m.percent, m.tone]),
    [
      ["5-hour limit", 42, "ok"],
      ["Weekly limit", 61, "ok"],
    ],
  );
  assert.equal(active.notice, null);

  const own = claudeProjectView(claude({ projectAccounts: { "p-shop": "private" } }), status, "p-shop", NOW);
  assert.equal(
    own?.kind === "account" && [own.title, own.how, own.pill?.word].join(" | "),
    "private | Chosen for this project | Needs a look",
  );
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
  assert.equal(view?.kind === "account" && view.notice?.text, notChecked(true));
});

test("B9: a preview opens only as the address safePreview gives, checked again right before opening", () => {
  const opened: string[] = [];
  const open = (url: string) => opened.push(url);
  for (const value of [
    "http://shop.example.com/",
    "http://127.0.0.1:47099/",
    "http://[::1]:47100/",
    "javascript:alert(1)",
    "https://u:p@example.com/",
    "",
    null,
  ]) {
    assert.equal(
      openPreview(value === null ? null : { address: value, base: DEFAULT_PREVIEW_BASE }, open),
      null,
      String(value),
    );
  }
  assert.deepEqual(opened, []);
  assert.equal(openPreview({ address: "HTTPS://Shop.Example.com/a", base: DEFAULT_PREVIEW_BASE }, open), 1);
  assert.deepEqual(opened, ["https://shop.example.com/a"]);
  assert.equal(openPreview({ address: "http://127.0.0.1:47199", base: DEFAULT_PREVIEW_BASE }, open), 2);
  assert.deepEqual(opened, ["https://shop.example.com/a", "http://127.0.0.1:47199/"]);
});

test("B9: a button of the setup opens only a page of the plugin's docs, whatever address it is given", () => {
  const opened: string[] = [];
  const open = (url: string) => opened.push(url);
  const docs = `${REPO_URL}/blob/main/docs/`;
  for (const link of [
    null,
    "",
    "javascript:alert(1)",
    "https://example.com/docs/setup.md",
    `https://example.com/?${SETUP_GUIDE_URL}`,
    REPO_URL,
    docs,
    `${docs}../../../../../other/repository/blob/main/docs/setup.md`,
    `${docs}%2e%2e/setup.md`,
    `${docs}setup.md?plain=1`,
    `${docs}setup.md\n`,
  ]) {
    assert.equal(openDocs(link, open), null, String(link));
  }
  assert.deepEqual(opened, []);
  // Every page the setup leads to opens as it is written.
  const topics = [...Object.values(SETUP_ANCHORS), PROGRAM_CHECK_ANCHOR].map((t) => `${HARDENING_PAGE_URL}#${t}`);
  const pages = [SETUP_GUIDE_URL, HARDENING_PAGE_URL, HARDENING_NEXT_URL, ...topics];
  for (const link of pages) assert.notEqual(openDocs(link, open), null, link);
  assert.deepEqual(opened, pages);
});

// ---- Own groups --------------------------------------------------------------------------------

/** The groups as the tab has them: read, still being read, or not readable (invalid when `clear` is given). */
const groups = (
  saved: BoxGroups | "reading" | "failed",
  collapsed: string[] = [],
  clear: ResetOffer | null = null,
): GroupsState => ({
  saved: typeof saved === "string" ? { state: saved } : { state: "read", value: saved },
  again: false,
  clear,
  collapsed: new Set(collapsed),
});
/** An offer to clear groups that are invalid, as the screen gets it from `resetOffered`; opaque to the view model. */
const CLEAR_OFFER: ResetOffer = (() => {
  const offer = resetOffered({ status: "invalid", reset: async () => true });
  assert.ok(offer !== null);
  return offer;
})();
const groupDoc = (list: Array<[string, string]>, memberOf: Record<string, string> = {}): BoxGroups =>
  boxGroupsSchema.parse({ groups: list.map(([id, name]) => ({ id, name })), memberOf });
/** Each section: title, whether it is folded away, row titles. */
const sectionsOf = (view: BoxesView) => view.sections.map((s) => [s.title, s.collapsed, s.rows.map((r) => r.title)]);
/** The word of the opened row's button that moves the row to a group; null for none. */
const moveOf = (r: BoxRow) => r.buttons.find((b) => b.act?.kind === "move")?.label ?? null;
const GROUPED_PROJECTS = [
  ...PROJECTS,
  { id: "p-one", rootPath: "/srv/a/billing", title: "Billing A" },
  { id: "p-two", rootPath: "/srv/b/billing", title: "Billing B" },
  { id: "p-odd", rootPath: "/srv/projects/My_Project", title: "Odd" },
];

test("without groups the tab has two sections, the projects and the other boxes, and every opened row offers Move to Group", () => {
  const view = boxesView(PROJECTS, answer([box("web-shop"), box("worker")]), NO_TAB_STATE, groups(EMPTY_GROUPS));
  assert.deepEqual(sectionsOf(view), [
    ["Projects", false, ["Web shop", "Research notes"]],
    ["Other boxes", false, ["worker"]],
  ]);
  assert.deepEqual(
    view.sections.map((s) => [s.id, s.said]),
    [
      [null, []],
      [null, []],
    ],
  );
  assert.deepEqual([...view.projects, ...view.others].map(moveOf), [
    "Move to Group…",
    "Move to Group…",
    "Move to Group…",
  ]);
  // Without a project the section is there all the same and says where projects come from.
  const none = boxesView([], answer([]), NO_TAB_STATE, groups(EMPTY_GROUPS));
  assert.deepEqual(sectionsOf(none), [["Projects", false, []]]);
  assert.deepEqual(
    none.sections[0]!.said.map((r) => [r.tone, r.title, r.line.text, r.button]),
    [[null, "No projects on this host yet", "Open a folder as a project in Paseo; it shows up here", null]],
  );
  // No other boxes: no section for them. While the groups load: no Move.
  const loading = boxesView(PROJECTS, answer([box("web-shop")]));
  assert.deepEqual(
    sectionsOf(loading).map((s) => s[0]),
    ["Projects"],
  );
  assert.deepEqual(loading.projects.map(moveOf), [null, null]);
});

test("G5: a row's group key: box:NAME for a row with a box name, project:ID for a project without one", () => {
  const view = boxesView(
    GROUPED_PROJECTS,
    answer([box("web-shop"), box(NO_BOX), box("worker")], {
      jobs: [job("web-tools", { action: "new", state: "running", endedAt: null })],
    }),
    NO_TAB_STATE,
    groups(EMPTY_GROUPS),
  );
  assert.deepEqual(
    [...view.projects, ...view.others].map((r) => [r.title, r.group]),
    [
      ["Web shop", "box:web-shop"],
      // A project whose box is still to come keeps its key once the box exists.
      ["Research notes", "box:research-notes"],
      ["Billing A", "project:p-one"],
      ["Billing B", "project:p-two"],
      ["Odd", "project:p-odd"],
      ["Shared box", "box:none"],
      ["worker", "box:worker"],
      ["web-tools", "box:web-tools"],
    ],
  );
  // Without a box overview, projects keep the same keys, so their groups stay.
  const off = boxesView(GROUPED_PROJECTS, FAILED, NO_TAB_STATE, groups(EMPTY_GROUPS));
  assert.deepEqual(
    off.projects.map((r) => r.group),
    ["box:web-shop", "box:research-notes", "project:p-one", "project:p-two", "project:p-odd"],
  );
  // A project ID a key cannot hold gives no key and no Move.
  const odd = boxesView(
    [{ id: "a b", rootPath: "/srv/My_Project", title: "Odd" }],
    answer([]),
    NO_TAB_STATE,
    groups(EMPTY_GROUPS),
  );
  assert.deepEqual([odd.projects[0]!.group, moveOf(odd.projects[0]!)], [null, null]);
});

test("with groups: a section per group that holds a row, in the order made, with how many it holds, then Other; a group without a row has none", () => {
  const saved = groupDoc(
    [
      ["g1", "Clients"],
      ["g2", "Personal"],
      ["g3", "Archive"],
    ],
    { "box:research-notes": "g1", "box:worker": "g1", "project:p-odd": "g2", "box:gone": "g3", "box:web-shop": "g9" },
  );
  const view = boxesView(
    GROUPED_PROJECTS,
    answer([box("web-shop"), box("worker")], { skipped: 1 }),
    NO_TAB_STATE,
    groups(saved, ["g2"]),
  );
  assert.deepEqual(sectionsOf(view), [
    ["Clients\u00a0·\u00a02", false, ["Research notes", "worker"]],
    ["Personal\u00a0·\u00a01", true, ["Odd"]],
    // Archive holds only a row that is gone: its membership is kept, but there is nothing to show.
    // A membership to a group that is gone is ignored.
    ["Other\u00a0·\u00a03", false, ["Web shop", "Billing A", "Billing B"]],
  ]);
  assert.deepEqual(
    view.sections.map((s) => [s.id, s.said.length]),
    [
      ["g1", 0],
      ["g2", 0],
      // What the box list left out is said where the boxes in no group are.
      ["other", 1],
    ],
  );
  assert.deepEqual([moveOf(row(view, "worker")), moveOf(row(view, "Web shop"))], ["Move to Group…", "Move to Group…"]);
  // Nothing in no group: no Other.
  const all = groupDoc([["g1", "Clients"]], { "box:web-shop": "g1", "box:research-notes": "g1" });
  assert.deepEqual(
    sectionsOf(boxesView(PROJECTS, answer([]), NO_TAB_STATE, groups(all))).map((s) => s[0]),
    ["Clients\u00a0·\u00a02"],
  );
  // No group holds a row: the two sections as without groups.
  const empty = groupDoc([["g3", "Archive"]], { "box:gone": "g3" });
  assert.deepEqual(
    sectionsOf(boxesView(PROJECTS, answer([box("worker")]), NO_TAB_STATE, groups(empty))).map((s) => s[0]),
    ["Projects", "Other boxes"],
  );
});

/** What the tab says above its rows about the groups: tone, title, line and button. */
const saidOf = (view: BoxesView) => view.sections[0]!.said.map((r) => [r.tone, r.title, r.line.text, r.button]);

test("G6: saved groups that cannot be read show as no groups with one plain row; the one way out is to clear them", () => {
  // Invalid groups: the screen has no groups and an offer to clear them.
  const view = boxesView(PROJECTS, answer([box("worker")]), NO_TAB_STATE, groups("failed", ["g1"], CLEAR_OFFER));
  assert.deepEqual(
    sectionsOf(view).map((s) => s[0]),
    ["Projects", "Other boxes"],
  );
  assert.deepEqual(saidOf(view), [
    [
      "warning",
      "The saved groups can't be read",
      "The list shows no groups",
      { label: "Clear Groups…", act: { kind: "clearGroups" } },
    ],
  ]);
  assert.deepEqual([...view.projects, ...view.others].map(moveOf), [null, null, null]);
  // Also without a box overview.
  assert.deepEqual(saidOf(boxesView(PROJECTS, FAILED, NO_TAB_STATE, groups("failed", [], CLEAR_OFFER))), saidOf(view));
  // Clearing asks first, in one sentence; the screen then resets the document, which reads as no groups.
  assert.deepEqual(clearGroupsDialog(), {
    title: "Clear Groups?",
    text: "The saved groups can't be read and are deleted; the list starts with none. The boxes themselves don't change.",
    confirm: "Clear Groups",
    working: "Clearing…",
  });
  assert.deepEqual(boxGroupsSchema.parse({}), EMPTY_GROUPS);
  // Readable groups: no such row; groups that load: none either. Clear Groups comes from the offer alone.
  assert.deepEqual(saidOf(boxesView(PROJECTS, answer([]), NO_TAB_STATE, groups(EMPTY_GROUPS))), []);
  assert.deepEqual(saidOf(boxesView(PROJECTS, answer([]), NO_TAB_STATE, groups("reading"))), []);
});

test("G6: the Clear Groups dialog is dropped once its offer is gone (cleared, read again or written by another app), so it never reopens unasked; other dialogs stay", () => {
  const clear = { kind: "clearGroups" } as const;
  const edit = { kind: "groups" } as const;
  const read = { groups: EMPTY_GROUPS, settings: DEFAULT_BOX_SETTINGS };
  assert.equal(dialogShown(clear, { ...read, clear: CLEAR_OFFER }), clear);
  assert.equal(dialogShown(clear, { ...read, clear: null }), null);
  assert.equal(dialogShown(edit, { ...read, clear: null }), edit);
  assert.equal(dialogShown(edit, { ...read, clear: CLEAR_OFFER }), edit);
  assert.equal(dialogShown(null, { ...read, clear: CLEAR_OFFER }), null);
  // One that changes a document goes with it, and only with its own.
  const gone = { clear: null, groups: null, settings: null };
  for (const [kind, needs] of [
    ["move", "groups"],
    ["groups", "groups"],
    ["memory", "settings"],
  ] as const) {
    assert.equal(dialogShown({ kind }, { ...gone, ...read, [needs]: null }), null, kind);
    assert.deepEqual(dialogShown({ kind }, { ...gone, [needs]: read[needs] }), { kind });
  }
  assert.deepEqual(dialogShown({ kind: "delete" }, gone), { kind: "delete" });
});

test("G6: saved groups whose read failed (not invalid) show as no groups with one row that offers to read them again, never to clear them", () => {
  const view = boxesView(PROJECTS, answer([box("worker")]), NO_TAB_STATE, groups("failed", ["g1"]));
  assert.deepEqual(
    sectionsOf(view).map((s) => s[0]),
    ["Projects", "Other boxes"],
  );
  assert.deepEqual(saidOf(view), [
    [
      "warning",
      "The groups couldn't be read just now",
      "The list shows no groups",
      { label: "Try Again", act: { kind: "readGroups" } },
    ],
  ]);
  assert.deepEqual([...view.projects, ...view.others].map(moveOf), [null, null, null]);
  assert.deepEqual(saidOf(boxesView(PROJECTS, FAILED, NO_TAB_STATE, groups("failed"))), saidOf(view));
  // While they are read again the row stays and says so, whatever Paseo's document says of itself meanwhile.
  for (const meanwhile of ["failed", "reading"] as const) {
    const again = { ...groups(meanwhile), again: true };
    const [row] = boxesView(PROJECTS, answer([]), NO_TAB_STATE, again).sections[0]!.said;
    assert.deepEqual(
      [row?.title, row?.line, row?.button],
      [
        "The groups couldn't be read just now",
        { state: { word: "Checking…", dot: "busy" } },
        { label: "Try Again", act: null },
      ],
    );
  }
  assert.deepEqual(saidOf(boxesView(PROJECTS, answer([]), NO_TAB_STATE, { ...groups(EMPTY_GROUPS), again: true })), []);
});

const anyGroups: fc.Arbitrary<GroupsState> = fc
  .record({
    groups: fc.uniqueArray(
      fc.record({ id: fc.constantFrom("g1", "g2", "g3"), name: fc.constantFrom("Clients", "Personal", "Lab") }),
      {
        maxLength: 3,
        selector: (g) => g.id,
      },
    ),
    memberOf: fc.dictionary(
      fc.constantFrom(...NAMES.map((n) => `box:${n}`), "project:p-shop", "box:gone"),
      fc.constantFrom("g1", "g2", "g3", "g9"),
      {
        maxKeys: 6,
      },
    ),
    collapsed: fc.uniqueArray(fc.constantFrom("g1", "g2", "g3", "other"), { maxLength: 4 }),
  })
  .chain(({ groups: list, memberOf, collapsed }) => {
    const parsed = boxGroupsSchema.safeParse({ groups: list, memberOf });
    return fc.constantFrom<GroupsState>(
      parsed.success ? groups(parsed.data, collapsed) : groups("failed", collapsed, CLEAR_OFFER),
      groups("failed", [], CLEAR_OFFER),
      groups("failed", collapsed),
      NO_GROUPS_STATE,
    );
  });

test("G5: with or without groups, every row the tab has is shown in exactly one section, and no group without a row has one", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyGroups,
      (projects, boxes, jobs, state, g) => {
        for (const result of [answer(boxes as Box[], { jobs: jobs as BoxJob[] }), FAILED]) {
          const view = boxesView(projects, result, state, g);
          const all = [...view.projects, ...view.others];
          const inSections = view.sections.flatMap((s) => s.rows);
          assert.deepEqual(new Set(inSections), new Set(all));
          assert.equal(inSections.length, all.length);
          const saved = g.saved.state === "read" ? g.saved.value : null;
          /** The saved group a row is in; null for none, or for one that is gone. */
          const groupIn = (r: BoxRow) => {
            const id = r.group === null ? undefined : saved?.memberOf[r.group];
            return id !== undefined && saved!.groups.some((x) => x.id === id) ? id : null;
          };
          if (all.every((r) => groupIn(r) === null)) {
            assert.deepEqual(
              view.sections.map((s) => s.id),
              view.others.length > 0 ? [null, null] : [null],
            );
          } else {
            for (const s of view.sections) {
              assert.ok(s.rows.length > 0, s.title);
              for (const r of s.rows) assert.equal(s.id, groupIn(r) ?? "other");
              assert.equal(s.collapsed, g.collapsed.has(s.id!));
            }
          }
        }
      },
    ),
    params,
  );
});

test("G7: groups are display only: every request the tab can send is the same with any groups, or none", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyGroups,
      (projects, boxes, jobs, state, g) => {
        const result = answer(boxes as Box[], { jobs: jobs as BoxJob[] });
        const plain = requestsOf(boxesView(projects, result, state));
        const grouped = requestsOf(boxesView(projects, result, state, g));
        const sorted = (list: typeof plain) => list.map((x) => JSON.stringify(x)).sort();
        assert.deepEqual(sorted(grouped), sorted(plain));
      },
    ),
    params,
  );
});

test("Move to Group: a choice per group, No group, or a new group by name; the box itself doesn't change", () => {
  const saved = groupDoc(
    [
      ["g1", "Clients"],
      ["g2", "Personal"],
    ],
    { "box:web-shop": "g2" },
  );
  const dialog = moveDialog(saved, { title: "Web shop", group: "box:web-shop" });
  assert.equal(dialog.title, "Move “Web shop”");
  assert.deepEqual(dialog.choices, [
    { id: "g1", label: "Clients" },
    { id: "g2", label: "Personal" },
    { id: null, label: "No group" },
  ]);
  assert.equal(dialog.current, "g2");
  assert.equal(dialog.newChoice, "New group:");
  assert.equal(dialog.hint, "Groups only sort this list. The box itself doesn't change.");
  assert.equal(dialog.confirm, "Move");
  // The groups themselves are edited from here, once there are any.
  assert.equal(dialog.edit, "Edit Groups…");
  assert.equal(moveDialog(EMPTY_GROUPS, { title: "Web shop", group: "box:web-shop" }).edit, null);
  // A group picked here and deleted in another app before Move is pressed: said, never closed as if moved.
  assert.deepEqual(moveCheck(saved, "box:web-shop", { kind: "group", id: "g9" }), {
    error: "The groups changed meanwhile. Check and try again.",
    change: null,
  });
  const moved = moveCheck(saved, "box:web-shop", { kind: "group", id: "g1" });
  assert.equal(moved.error, null);
  assert.deepEqual(moved.change!(saved).memberOf, { "box:web-shop": "g1" });
  assert.deepEqual(moveCheck(saved, "box:web-shop", { kind: "group", id: null }).change!(saved).memberOf, {});
  // A new group: its name is checked; the change makes it and moves the row there.
  assert.equal(moveCheck(saved, "box:web-shop", { kind: "new", name: " " }).error, "Give the group a name.");
  assert.equal(moveCheck(saved, "box:web-shop", { kind: "new", name: "x".repeat(41) }).error, "At most 40 characters.");
  assert.equal(
    moveCheck(saved, "box:web-shop", { kind: "new", name: "clients" }).error,
    "A group with this name already exists.",
  );
  assert.equal(
    moveCheck(saved, "box:web-shop", { kind: "new", name: "a\tb" }).error,
    "Leave out tabs, line breaks and invisible characters.",
  );
  assert.equal(
    moveCheck(saved, "box:web-shop", { kind: "new", name: "a\u200bb" }).error,
    "Leave out tabs, line breaks and invisible characters.",
  );
  const made = moveCheck(saved, "box:worker", { kind: "new", name: " Lab " }).change!(saved);
  const lab = made.groups.find((g) => g.name === "Lab");
  assert.ok(lab);
  assert.equal(made.memberOf["box:worker"], lab.id);
  // Applied to the document as saved by then: a group deleted meanwhile is not filled again.
  assert.deepEqual(moved.change!(groupDoc([["g2", "Personal"]], { "box:web-shop": "g2" })).memberOf, {
    "box:web-shop": "g2",
  });
  // The limits say so in one sentence.
  const full = groupDoc(
    Array.from({ length: MAX_GROUPS }, (_, i) => [`g${i}`, `Group ${i}`]),
    Object.fromEntries(Array.from({ length: MAX_MEMBERSHIPS }, (_, i) => [`box:b${i}`, "g0"])),
  );
  assert.equal(moveCheck(full, "box:b1", { kind: "new", name: "One more" }).error, "At most 50 groups.");
  assert.equal(
    moveCheck(full, "box:new-one", { kind: "group", id: "g1" }).error,
    "At most 1000 boxes can be in groups; take one out first.",
  );
  assert.equal(moveCheck(full, "box:b1", { kind: "group", id: "g1" }).error, null);
});

/** The drafts of the Edit Groups dialog once groups were renamed (by ID), deleted and added there. */
const drafted = (
  saved: BoxGroups,
  { names = {}, gone = [], add = [] }: { names?: Record<string, string>; gone?: string[]; add?: string[] },
) => [
  ...groupDrafts(saved)
    .filter((d) => !gone.includes(d.key))
    .map((d) => ({ ...d, name: names[d.key] ?? d.name })),
  ...add.map((name, i) => ({ key: `added-${i}`, id: null, name })),
];
/** What Save does with them. */
const saves = (saved: BoxGroups, edits: Parameters<typeof drafted>[1]) => saveCheck(saved, drafted(saved, edits));

test("F24: no hint or intro of a groups dialog repeats the example its name field shows", () => {
  const saved = groupDoc([["g1", "Clients"]]);
  const move = moveDialog(saved, { title: "Web shop", group: "box:web-shop" });
  const edit = editGroupsDialog(saved, groupDrafts(saved));
  assert.match(move.newPlaceholder, /^e\.g\. /);
  const example = move.newPlaceholder.replace(/^e\.g\. /, "");
  for (const text of [move.hint, move.newChoice, edit.intro])
    assert.ok(!text.includes(example), `${text} repeats ${move.newPlaceholder}`);
});

test("Edit Groups: groups to rename, delete and add, all of it only in the dialog until Save; what Save takes away is said by name before", () => {
  const saved = groupDoc(
    [
      ["g1", "Clients"],
      ["g2", "Personal"],
    ],
    { "box:worker": "g2" },
  );
  assert.deepEqual(editGroupsDialog(saved, groupDrafts(saved)), {
    title: "Edit Groups",
    intro: "Groups sort this list, like folders. The boxes themselves don't change.",
    add: "Add Group",
    canAdd: true,
    goes: null,
    confirm: "Save",
    working: "Saving…",
  });
  const goes = (...gone: string[]) => editGroupsDialog(saved, drafted(saved, { gone, add: ["Lab"] })).goes;
  assert.equal(goes(), null);
  assert.equal(goes("g1"), "Save deletes “Clients”. Its boxes stay.");
  assert.equal(goes("g1", "g2"), "Save deletes “Clients” and “Personal”. Their boxes stay.");
  const after = (edits: Parameters<typeof drafted>[1]) => {
    const { error, change } = saves(saved, edits);
    assert.equal(error, null);
    return change!(saved);
  };
  const names = (edits: Parameters<typeof drafted>[1]) => after(edits).groups.map((g) => g.name);
  assert.deepEqual(names({ names: { g1: " Customers " }, add: ["Lab"] }), ["Customers", "Personal", "Lab"]);
  // A deleted group takes its memberships along: its boxes are in no group.
  assert.deepEqual(after({ gone: ["g2"] }), groupDoc([["g1", "Clients"]]));
  // An added group without a name is left out.
  assert.deepEqual(names({ add: [" ", "Lab"] }), ["Clients", "Personal", "Lab"]);
  // Nothing changed: Save just closes.
  assert.equal(after({ names: { g1: "Clients " }, add: [""] }), saved);
});

test("Edit Groups: Save checks every name against those the groups end with, and marks the first it can't take", () => {
  const saved = groupDoc([
    ["g1", "Clients"],
    ["g2", "Personal"],
  ]);
  const wrong = (edits: Parameters<typeof drafted>[1]) => {
    const { error, field, change } = saves(saved, edits);
    assert.equal(change, null);
    return [field, error];
  };
  const taken = "A group with this name already exists.";
  assert.deepEqual(wrong({ names: { g1: "" } }), ["g1", "Give the group a name."]);
  assert.deepEqual(wrong({ names: { g1: "personal" } }), ["g1", taken]);
  assert.deepEqual(wrong({ names: { g2: "Clients" } }), ["g2", taken], "a name another group keeps");
  assert.deepEqual(wrong({ add: ["PERSONAL"] }), ["added-0", taken]);
  // Of two that clash, the later one is marked.
  assert.deepEqual(wrong({ names: { g1: "Lab", g2: "lab" } }), ["g2", taken]);
  assert.deepEqual(wrong({ names: { g1: "Lab" }, add: ["lab"] }), ["added-0", taken]);
  assert.deepEqual(wrong({ add: ["Lab", "lab"] }), ["added-1", taken]);
  // Two groups can swap names; a name a rename or a deletion gives up can be added.
  const names = (edits: Parameters<typeof drafted>[1]) => saves(saved, edits).change!(saved).groups.map((g) => g.name);
  assert.deepEqual(names({ names: { g1: "Personal", g2: "clients" } }), ["Personal", "clients"]);
  assert.deepEqual(names({ names: { g1: "Lab" }, add: ["clients"] }), ["Lab", "Personal", "clients"]);
  assert.deepEqual(names({ gone: ["g1"], add: ["clients"] }), ["Personal", "clients"]);
  // At the limit no other group fits, in the button and in Save; a deleted one makes room.
  const full = groupDoc(Array.from({ length: MAX_GROUPS }, (_, i) => [`g${i}`, `Group ${i}`]));
  const fits = (edits: Parameters<typeof drafted>[1]) => editGroupsDialog(full, drafted(full, edits)).canAdd;
  assert.deepEqual([fits({}), fits({ gone: ["g3"] }), fits({ gone: ["g3"], add: [""] })], [false, true, false]);
  assert.equal(saves(full, { add: ["One more"] }).error, "At most 50 groups.");
  assert.equal(saves(full, { gone: ["g3"], add: ["One more"] }).error, null);
});

test("Edit Groups: when another app changes the groups meanwhile, its list follows and keeps what was changed here, so Save writes exactly what is shown", () => {
  const before = groupDoc([
    ["g1", "Work"],
    ["g2", "Home"],
    ["g3", "Old"],
  ]);
  // Here: Work renamed, Old deleted, Lab added.
  const drafts = drafted(before, { names: { g1: "Office" }, gone: ["g3"], add: ["Lab"] });
  const over = (...groups: Array<[string, string]>) => draftsOver(groupDoc(groups), before, drafts);
  const names = (followed: ReturnType<typeof over>) => followed?.drafts.map((d) => [d.id, d.name]);
  assert.equal(draftsOver(structuredClone(before), before, drafts), null, "nothing changed");
  // There: Home renamed, Garden made. The name not changed here follows, the group made there comes in.
  const there = over(["g1", "Work"], ["g2", "House"], ["g3", "Old"], ["g4", "Garden"]);
  assert.deepEqual(names(there), [
    ["g1", "Office"],
    ["g2", "House"],
    ["g4", "Garden"],
    [null, "Lab"],
  ]);
  assert.equal(there?.said, "Another app changed the groups. Check the list, then save.");
  // Renamed there too: the name typed here stays. Deleted there: it goes, also when it was renamed here.
  assert.deepEqual(names(over(["g1", "Job"], ["g2", "Home"], ["g3", "Old"]))?.[0], ["g1", "Office"]);
  assert.deepEqual(names(over(["g2", "Home"], ["g3", "Old"])), [
    ["g2", "Home"],
    [null, "Lab"],
  ]);
  // A group both made is that one group, as in Move. A name a group was given here and another made there: Save names
  // the clash at the field that has it, and writes nothing.
  assert.deepEqual(names(over(["g1", "Work"], ["g2", "Home"], ["g7", "lab"])), [
    ["g1", "Office"],
    ["g2", "Home"],
    ["g7", "lab"],
  ]);
  const made = groupDoc([
    ["g1", "Work"],
    ["g7", "Lab"],
  ]);
  const clash = saveCheck(made, draftsOver(made, before, drafted(before, { names: { g1: "Lab" } }))!.drafts);
  assert.deepEqual([clash.error, clash.field, clash.change], ["A group with this name already exists.", "g1", null]);
  // For any change here and there: saved over the list that followed, the groups are those shown, and none made there
  // is deleted.
  const name = fc.constantFrom("Work", "Home", "Old", "Lab", "Garden");
  const edits = fc.record({
    names: fc.dictionary(fc.constantFrom("g1", "g2", "g3"), name, { maxKeys: 3 }),
    gone: fc.uniqueArray(fc.constantFrom("g1", "g2", "g3")),
    add: fc.uniqueArray(fc.constantFrom("Shop", "Attic", "Garden"), { maxLength: 2 }),
  });
  const changed = fc
    .uniqueArray(fc.tuple(fc.constantFrom("g1", "g2", "g3", "g4", "g5"), name), { selector: ([id]) => id })
    .filter((list) => new Set(list.map(([, n]) => n)).size === list.length);
  fc.assert(
    fc.property(edits, changed, (here, list) => {
      const now = groupDoc(list);
      const followed = draftsOver(now, before, drafted(before, here));
      if (followed === null) return;
      const { change } = saveCheck(now, followed.drafts);
      if (change === null) return;
      const after = change(now).groups;
      assert.deepEqual(after.map((g) => g.name).sort(), followed.drafts.map((d) => d.name).sort());
      assert.equal(followed.said === null, change(now) === now, "said only while something is left to save");
      for (const g of now.groups)
        if (g.id > "g3")
          assert.ok(
            after.some((a) => a.id === g.id),
            g.name,
          );
    }),
    params,
  );
});

test("Edit Groups: its own save that arrived although its answer was lost is not said to be another app's: the list shows it once, and nothing is left to save", () => {
  const before = groupDoc([
    ["g1", "Work"],
    ["g2", "Home"],
    ["g3", "Old"],
  ]);
  const edits: Parameters<typeof drafted>[1][] = [
    { add: ["Lab"] },
    { names: { g1: " Office " }, gone: ["g3"], add: ["Lab", ""] },
    // A deleted group made again: another group, without the boxes of the old one.
    { gone: ["g3"], add: ["old"] },
  ];
  for (const here of edits) {
    const drafts = drafted(before, here);
    const saved = saveCheck(before, drafts).change!(before);
    const followed = draftsOver(saved, before, drafts)!;
    const shown = followed.drafts.map((d) => d.name.trim()).filter((name) => name !== "");
    assert.deepEqual([shown, followed.said], [saved.groups.map((g) => g.name), null]);
    assert.equal(saveCheck(saved, followed.drafts).change!(saved), saved);
  }
});

test("a group change the groups saved by then make pointless says so in one sentence; one the shown groups make pointless writes nothing", async (t) => {
  const shown = groupDoc([["g1", "Clients"]]);
  /** The groups another app saved meanwhile, with what the screen writes applied to them. */
  const store = (saved: BoxGroups, ok = true) => {
    const state = { saved, writes: 0 };
    const update = async (change: GroupsChange) => {
      state.writes++;
      state.saved = change(state.saved);
      return ok;
    };
    return { state, update };
  };
  const meanwhile = "The groups changed meanwhile. Check and try again.";
  // The group was deleted meanwhile: the row is not moved, and the screen says why.
  const gone = store(EMPTY_GROUPS);
  assert.equal(
    await writeGroups(shown, moveCheck(shown, "box:web-shop", { kind: "group", id: "g1" }).change!, gone.update),
    meanwhile,
  );
  assert.deepEqual(gone.state.saved, EMPTY_GROUPS);
  // A name taken meanwhile: the group is not added, and the screen says why.
  const taken = store(
    groupDoc([
      ["g1", "Clients"],
      ["g2", "Lab"],
    ]),
  );
  assert.equal(await writeGroups(shown, saves(shown, { add: ["lab"] }).change!, taken.update), meanwhile);
  assert.equal(await writeGroups(shown, saves(shown, { names: { g1: "LAB" } }).change!, taken.update), meanwhile);
  // Moving to a new group whose name was made meanwhile moves the row into that group.
  const made = store(groupDoc([["g2", "Lab"]]));
  assert.equal(
    await writeGroups(shown, moveCheck(shown, "box:web-shop", { kind: "new", name: " lab " }).change!, made.update),
    null,
  );
  assert.deepEqual(made.state.saved, groupDoc([["g2", "Lab"]], { "box:web-shop": "g2" }));
  // Nothing to change on the groups shown: nothing is written, nothing said.
  const same = store(shown);
  assert.equal(
    await writeGroups(shown, moveCheck(shown, "box:web-shop", { kind: "group", id: null }).change!, same.update),
    null,
  );
  assert.equal(same.state.writes, 0);
  // A write that fails says so.
  assert.equal(
    await writeGroups(shown, saves(shown, { add: ["Lab"] }).change!, store(shown, false).update),
    "The groups weren't saved. Try again.",
  );
  // So does one whose save rejects or whose change throws: the updater answers false then (D4), never rejects.
  t.mock.method(console, "error", () => {});
  // The groups as saved: the same as shown, read anew.
  const document = (save: () => Promise<boolean>): Updatable<BoxGroups> => ({
    status: "ready",
    values: structuredClone(shown),
    revision: "r1",
    save,
    reload: async () => {},
  });
  const add = saves(shown, { add: ["Lab"] }).change!;
  const rejects = (change: GroupsChange) =>
    updateDocument(() => document(async () => Promise.reject(new Error("save failed"))), change);
  assert.equal(await writeGroups(shown, add, rejects), "The groups weren't saved. Try again.");
  const writes = (change: GroupsChange) => updateDocument(() => document(async () => true), change);
  const throwsOnSaved: GroupsChange = (groups) => {
    if (groups !== shown) throw new TypeError("change failed");
    return add(groups);
  };
  assert.equal(await writeGroups(shown, throwsOnSaved, writes), "The groups weren't saved. Try again.");
});

test("a group change of several steps is made all or none: a step the groups saved by then refuse leaves them as they are, and says so", async () => {
  const shown = groupDoc([["ga", "Alpha"]]);
  const meanwhile = "The groups changed meanwhile. Check and try again.";
  const write = async (change: GroupsChange, start: BoxGroups) => {
    let saved = start;
    const message = await writeGroups(shown, change, async (c) => ((saved = c(saved)), true));
    return { saved, message };
  };
  // Save with a rename and an added group; another app made a group of the rename's name meanwhile: nothing is added.
  const taken = groupDoc([
    ["ga", "Alpha"],
    ["gb", "Work"],
  ]);
  const done = await write(saves(shown, { names: { ga: "Work" }, add: ["Home"] }).change!, taken);
  assert.deepEqual(done, { saved: taken, message: meanwhile });
  assert.equal(done.saved, taken, "the same object");
  // Move into a new group; the memberships were filled to the cap meanwhile: no group is made.
  const full = groupDoc(
    [["ga", "Alpha"]],
    Object.fromEntries(Array.from({ length: MAX_MEMBERSHIPS }, (_, i) => [`box:b${i}`, "ga"])),
  );
  const moved = await write(moveCheck(shown, "box:web", { kind: "new", name: "Home" }).change!, full);
  assert.deepEqual(moved, { saved: full, message: meanwhile });
  assert.equal(moved.saved, full, "the same object");
  // A group of that name made meanwhile, at the cap: the one step, the move into it, is refused as a whole too.
  const fullWithHome = groupDoc(
    [
      ["ga", "Alpha"],
      ["gh", "Home"],
    ],
    full.memberOf,
  );
  const into = await write(moveCheck(shown, "box:web", { kind: "new", name: "home" }).change!, fullWithHome);
  assert.deepEqual(into, { saved: fullWithHome, message: meanwhile });
  // Save with renames; a renamed group was deleted meanwhile: nothing else of it is made.
  const two = groupDoc([
    ["ga", "Alpha"],
    ["gb", "Beta"],
  ]);
  const gaGone = groupDoc([["gb", "Beta"]]);
  const refused: Array<Parameters<typeof drafted>[1]> = [
    { names: { ga: "Work", gb: "Home" }, add: ["Lab"] },
    { names: { ga: "Work", gb: "Home" } },
    { names: { ga: "Work" }, add: ["Lab"] },
    { names: { ga: "Work" }, gone: ["gb"] },
  ];
  for (const edits of refused) {
    let saved = gaGone;
    const message = await writeGroups(two, saves(two, edits).change!, async (c) => ((saved = c(saved)), true));
    assert.equal(saved, gaGone, `the same object: ${JSON.stringify(edits)}`);
    assert.equal(message, meanwhile);
  }
  // A group deleted here that is gone meanwhile is as it should be: the rest is saved.
  let rest = groupDoc([["gb", "Beta"]]);
  const both = saves(two, { gone: ["ga"], names: { gb: "Home" } }).change!;
  assert.equal(await writeGroups(two, both, async (c) => ((rest = c(rest)), true)), null);
  assert.deepEqual(rest, groupDoc([["gb", "Home"]]));
});

test("G5: no two rows share a group key, for any box list, jobs, projects and groups", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyGroups,
      (projects, boxes, jobs, state, g) => {
        for (const result of [answer(boxes as Box[], { jobs: jobs as BoxJob[] }), FAILED]) {
          const view = boxesView(projects, result, state, g);
          const keys = [...view.projects, ...view.others].map((r) => r.group).filter((k) => k !== null);
          assert.equal(new Set(keys).size, keys.length, JSON.stringify(keys));
        }
      },
    ),
    params,
  );
});

test("no two rows share a row key, also when the box list names a box twice", () => {
  // Box lists with repeats: the answer's schema checks each name (the app parses the answer with it) but lets a
  // name through twice; only the daemon's own read of the list drops such names.
  const withRepeats = fc
    .tuple(
      fc.array(
        anyBox.filter((b) => BOX_NAME_PATTERN.test(b.name)),
        { maxLength: 8 },
      ),
      fc.array(fc.nat(), { maxLength: 4 }),
    )
    .map(([boxes, again]) =>
      boxes.length === 0 ? boxes : [...boxes, ...again.map((i) => ({ ...boxes[i % boxes.length]!, state: "exited" }))],
    );
  fc.assert(
    fc.property(
      anyProjects,
      withRepeats,
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyGroups,
      (projects, boxes, jobs, state, g) => {
        for (const result of [answer(boxes as Box[], { jobs: jobs as BoxJob[] }), FAILED, READING]) {
          const view = boxesView(projects, result, state, g);
          const keys = [...view.projects, ...view.others].map((r) => r.key);
          assert.ok(
            keys.every((k) => typeof k === "string"),
            JSON.stringify(keys),
          );
          assert.equal(new Set(keys).size, keys.length, JSON.stringify(keys));
          // Every row is still shown, once.
          assert.deepEqual(view.sections.flatMap((s) => s.rows.map((r) => r.key)).sort(), [...keys].sort());
        }
      },
    ),
    params,
  );
  // The example: two boxes named web-shop are two rows, each with its own key.
  const view = boxesView(
    PROJECTS,
    answer([box("web-shop"), box("web-shop", { state: "exited" })]),
    NO_TAB_STATE,
    groups(EMPTY_GROUPS),
  );
  const twice = view.others.filter((r) => r.name === "web-shop");
  assert.equal(twice.length, 2);
  assert.notEqual(twice[0]!.key, twice[1]!.key);
});

test("G5: a box name the list has twice: the project is ambiguous and keyed by its ID, the boxes get no key and no Move", () => {
  const view = boxesView(
    PROJECTS,
    answer([box("web-shop"), box("web-shop", { state: "exited" })]),
    NO_TAB_STATE,
    groups(EMPTY_GROUPS),
  );
  assert.deepEqual(
    [...view.projects, ...view.others].map((r) => [r.title, r.group, moveOf(r)]),
    [
      ["Web shop", "project:p-shop", "Move to Group…"],
      ["Research notes", "box:research-notes", "Move to Group…"],
      ["web-shop", null, null],
      ["web-shop", null, null],
    ],
  );
});

test("without a box overview the opened rows keep Move to Group, and a row's group its section: groups need no box", () => {
  const view = (saved: BoxGroups) => boxesView(PROJECTS, FAILED, NO_TAB_STATE, groups(saved));
  assert.deepEqual(view(EMPTY_GROUPS).projects.map(moveOf), ["Move to Group…", "Move to Group…"]);
  assert.deepEqual(sectionsOf(view(groupDoc([["g1", "Clients"]], { "box:web-shop": "g1" }))), [
    ["Clients\u00a0·\u00a01", false, ["Web shop"]],
    ["Other\u00a0·\u00a01", false, ["Research notes"]],
  ]);
});

// ---- Cost at the schema's limits ---------------------------------------------------------------

/**
 * The view of `n` projects, each in a folder `box-NNNNN`, beside a box list and a job list as long as the projects (the
 * client's schema caps neither; the server keeps the first `MAX_BOXES` boxes), and the
 * groups document at its caps: `MAX_GROUPS` groups and `MAX_MEMBERSHIPS` rows in them. Paseo's project list has no cap,
 * so the sizes go far past any real host. The budget is in milliseconds for the view made twice, from the box list and
 * while it loads. Measured on a quiet machine at the sizes: about 50, 80 and 300 ms, and 820 ms at 30,000; with a walk
 * per project over the boxes about 1200 ms at the last size, and with a walk per row over the jobs over the budget
 * from 3000 on.
 *
 * Input shapes (docs/classes/more-than-linear-work.md): every list grows with `n` (projects, boxes, jobs); the groups
 * stand at their caps, which the schema holds. The hit is at the end or missing: the boxes are named for every second
 * project, so half the projects find no box and the boxes past the projects are "Other boxes" rows no project maps to;
 * each job's name is a box's, the first of a name at the end of the list. Shared keys and duplicates: every tenth
 * project shares its folder with the one before (`folders`), every tenth box is listed twice (`namesTwice`, the rows
 * keyed by `boxRowKey`), and every job name comes twice (`boxStates` in `client/box-state.ts` keeps the first).
 * Chains do not apply: no entry refers to another.
 *
 * B10 keeps a budget in milliseconds rather than a bound on growth (`linearOnLongList`): a row is several microseconds
 * of work, a walk per row over the boxes, the jobs or the projects a cheap comparison per entry, so from 1000 to 10000
 * projects such a walk took 1.1 to 1.7 times the bound on growth, or stayed within it (1.3 times from 1000 to 30000):
 * too close to the bound to fail for sure. By estimate it would take about 100,000 projects.
 */
const VIEW_BUDGETS: ReadonlyArray<[number, number]> = [
  [1000, 120],
  [3000, 250],
  [10_000, 700],
];

test("B10: the view of the projects at the schema's limits is made within a budget per size: 1000, 3000 and 10000 projects with as many boxes and jobs, names and folders twice, and the groups at their caps", () => {
  const pad = (i: number) => String(i).padStart(5, "0");
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  const boxes = (n: number) => {
    const listed = range(n).map((i) => box(`box-${pad(2 * i)}`, { state: i % 3 === 0 ? "running" : "exited" }));
    return [...listed, ...listed.filter((_, i) => i % 10 === 0).map((b) => ({ ...b, state: "exited" }))];
  };
  const jobs = (n: number) => {
    const named = range(n).map((i) => job(`box-${pad(2 * i)}`, { action: "start" }));
    return [...named.reverse(), ...named.map((j) => ({ ...j, action: "stop" as const }))];
  };
  const saved = boxGroupsSchema.parse({
    groups: range(MAX_GROUPS).map((i) => ({ id: `g${i}`, name: `Group ${i}` })),
    memberOf: Object.fromEntries(range(MAX_MEMBERSHIPS).map((i) => [`box:box-${pad(i)}`, `g${i % MAX_GROUPS}`])),
  });
  const g = groups(saved);
  const lists = (n: number) => ({
    projects: range(n).map((i) => ({
      id: `p${i}`,
      rootPath: `/srv/projects/box-${pad(i % 10 === 1 ? i - 1 : i)}`,
      title: `Project ${pad(i)}`,
    })),
    full: answer(boxes(n), { jobs: jobs(n) }),
  });
  // The shapes are there: boxes no project maps to, one of them listed twice.
  const sample = lists(100);
  const others = boxesView(sample.projects, sample.full, NO_TAB_STATE, g).others;
  assert.ok(others.length >= 50, `${others.length} other boxes`);
  assert.ok(
    others.some((r) => r.key.endsWith("/2")),
    "a name twice",
  );
  underOnLongList(
    "boxesView",
    `projects, as many boxes and jobs, and the groups at their caps`,
    VIEW_BUDGETS,
    lists,
    (l) => {
      boxesView(l.projects, l.full, NO_TAB_STATE, g);
      boxesView(l.projects, READING, NO_TAB_STATE, g);
    },
  );
});

/**
 * The lists of the Claude status, which no schema caps: grown far past what the server keeps (48 checks per account, 12
 * per model, models agents used in the last week). The card is made from every account's, about 80 ms at 1000 and 800
 * ms at 10,000. They start at 100, where linear work takes a few milliseconds, and the next is thirty times that: a
 * walk of the general checks per model checked took 2.9 s at 1000 and only 1.6 times its bound at 3000 timed from
 * 1000; timed from 100 it is stopped at its deadline at 3000.
 */
const CLAUDE_SIZES = [100, 3000, 10_000];

/**
 * A project's Agent Vault lists, which no schema caps, far past the Agent Vault's own: under 1, 4 and 50 ms.
 *
 * Input shapes of the B24 test (docs/classes/more-than-linear-work.md). The Claude card: every list grows with `n`
 * (checks, models, the checks of one model, agents); the accounts and projects stand at their caps, which the
 * settings' schema holds; the hit at the end, the model with n checks finds its limit in its last; shared keys, each
 * account the account of many agents and projects; duplicates and chains do not apply (records hold a key once, no
 * entry refers to another). The services line: every list grows; it has no lookup, so the hit's place, shared keys,
 * duplicates and chains do not apply.
 */
const SERVICES_SIZES = [1000, 10_000, 100_000];

test("B24: the Boxes tab's Claude card and services line at the schema's limits are made in linear time: 100, 3000 and 10000 checks, models and agents with 20 accounts and 1000 projects with their own; 1000, 10000 and 100000 services", () => {
  const pad = (i: number) => String(i).padStart(6, "0");
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  // The accounts do not grow with the other lists: they stay at `MAX_ACCOUNTS`, the schema's bound for the class
  // (docs/classes/more-than-linear-work.md; growing them is B42, wontfix), which the card's walks over the accounts
  // rely on.
  const accounts = range(MAX_ACCOUNTS).map((i) => ({
    name: `acct${i}`,
    label: `Account ${i}`,
    tokenCreated: "2026-11-01",
  }));
  const settings = claude({
    accounts,
    activeAccount: "acct0",
    projectAccounts: Object.fromEntries(range(MAX_PROJECTS).map((i) => [`p${i}`, `acct${i % MAX_ACCOUNTS}`])),
  });
  const others = range(8).map((i) => ({ key: `${i + 1}d`, used: 0.3, resetsAt: NOW + HOUR }));
  // Checks a minute apart up to now, the newest with every further window; a limit with a model on one model in 100.
  const history = (n: number): Reading[] =>
    range(n).map((i) => ({
      ...reading(0.3 + (0.3 * i) / n, 0.5),
      at: NOW - (n - i) * MINUTE,
      ...(i === n - 1 ? { others } : {}),
    }));
  const limited: Reading = {
    at: NOW - MINUTE,
    kind: "ok",
    fiveHour: { used: 1, resetsAt: NOW + 2 * HOUR },
    week: { used: 0.5, resetsAt: NOW + 3 * 24 * HOUR },
    rejected: true,
  };
  const status = (n: number): ClaudeStatus => {
    const checks = history(n);
    const models = Object.fromEntries([
      ...range(n).map((i) => [`claude-model-${pad(i)}`, i % 100 === 0 ? [limited] : checks.slice(-1)]),
      // One model checked as often as the account, its limit found by the last check.
      ["claude-model-many-checks", [...checks, limited]],
    ]);
    return {
      ...usage(Object.fromEntries(accounts.map((a) => [a.name, checks]))),
      models: Object.fromEntries(accounts.map((a) => [a.name, models])),
      agents: range(n).map((i) => ({
        id: `agent-${i}`,
        account: `acct${i % MAX_ACCOUNTS}`,
        expected: "acct0",
        projectName: `Project ${i}`,
      })),
      // Lists the card does not read, as long, so a card that came to read them stays within the bound.
      switches: range(n).map((i) => ({
        at: NOW - i,
        agentId: `agent-${i}`,
        projectName: null,
        from: "acct1",
        to: "acct0",
        reason: "limit" as const,
        continued: true,
      })),
      waiting: range(n).map((i) => ({ agentId: `agent-${i}`, projectName: null, from: "acct1", since: NOW - i })),
    };
  };
  linearOnLongList(
    "claudeProjectView",
    "checks, models and agents",
    { at: CLAUDE_SIZES, ceilingMs: 5000 },
    status,
    (s) => {
      claudeProjectView(settings, s, "p1", NOW);
      claudeProjectView(settings, s, "p-without-own", NOW);
    },
  );

  const entries = (n: number) => range(n).map((i) => (i % 2 === 0 ? `bundle:group-${pad(i)}` : `service-${pad(i)}`));
  linearOnLongList(
    "vaultView",
    "services",
    { at: SERVICES_SIZES, ceilingMs: 400 },
    (n) => projectStatus({ assigned: entries(n), usable: entries(n), dropped: entries(n) }),
    (s) => vaultView(s, null),
  );
});

test("L26: buttons that are equally wide make room for each of their words once, one that opens outside Paseo apart from one that doesn't", () => {
  const words = [
    { label: "Start" },
    { label: "Preview", outside: true },
    { label: "Start", outside: false },
    { label: "Preview" },
    { label: "Preview", outside: true },
  ];
  assert.deepEqual(buttonRoom(words), [words[0], words[1], words[3]]);
  assert.deepEqual(buttonRoom([]), []);
});

/**
 * Input shapes (docs/classes/more-than-linear-work.md): a list has one button per row at most, and no cap, as Paseo's
 * projects have none. The hit is at the end: the second half of the rows says a word the first half does not (*Create
 * Box* behind *Start*), as a walk that stops at a word's first place walks the first half for each of them. Shared keys
 * and duplicates: a handful of words stand for all rows. Chains do not apply: no button refers to another.
 */
test("L26: the words a list's buttons make room for are found in linear time: 1000 and 30000 rows, half of them with a word that comes first in the middle", () => {
  linearOnLongList(
    "buttonRoom",
    "rows",
    { at: [1000, 30_000], ceilingMs: 60 },
    (n) => Array.from({ length: n }, (_, i) => ({ label: i < n / 2 ? "Start" : "Create Box" })),
    (buttons) => void buttonRoom(buttons),
  );
});

test("G5: every section holds exactly the rows a walk over all rows finds for its group, in the tab's order, and every row that can have a group can be moved", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyGroups,
      (projects, boxes, jobs, state, g) => {
        if (g.saved.state !== "read") return;
        const saved = g.saved.value;
        for (const result of [answer(boxes as Box[], { jobs: jobs as BoxJob[] }), FAILED]) {
          const view = boxesView(projects, result, state, g);
          const all = [...view.projects, ...view.others];
          const groupOfRow = (r: BoxRow): BoxGroups["groups"][number] | undefined => {
            const member =
              r.group === null || !Object.hasOwn(saved.memberOf, r.group) ? undefined : saved.memberOf[r.group];
            return saved.groups.find((x) => x.id === member);
          };
          const walked: Array<[string, BoxRow[]]> = saved.groups.map((x) => [
            x.id,
            all.filter((r) => groupOfRow(r)?.id === x.id),
          ]);
          const held = walked.filter(([, of]) => of.length > 0);
          const rest = all.filter((r) => groupOfRow(r) === undefined);
          // Without a row in any group: the projects and the other boxes, as without groups.
          if (held.length > 0)
            assert.deepEqual(
              view.sections.map((s) => [s.id, s.rows]),
              [...held, ...(rest.length > 0 ? [["other", rest]] : [])],
            );
          else assert.deepEqual(view.sections[0]!.rows, view.projects);
          for (const r of all) assert.equal(moveOf(r), r.group === null ? null : BOX_TEXTS.moveToGroup);
        }
      },
    ),
    params,
  );
});

test("B19: a name with several jobs shows the first one the answer lists at its row, as if it were the only job of that name", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 6 }),
      anyTab,
      (projects, boxes, jobs, state) => {
        const firsts = (jobs as BoxJob[]).filter((j, i, all) => all.findIndex((k) => k.name === j.name) === i);
        // The poll interval reads every job (any one under way polls fast), the rows only the first of a name.
        const rows = (list: BoxJob[]) => ({
          ...boxesView(projects, answer(boxes as Box[], { jobs: list }), state),
          pollMs: null,
        });
        assert.deepEqual(rows(jobs as BoxJob[]), rows(firsts));
      },
    ),
    params,
  );
});

/** An image in the box list's answer: there or not, with its latest build. */
const listed = (
  present: boolean | null,
  job: NonNullable<BoxesResult["image"]>["job"] = null,
  own = false,
  askFirst = false,
) => answer([], { image: { present, own, askFirst, job } });
const imageLine = (light: SetupLine["light"], reason: SetupReason) => setupRead([setupLine("image", light, reason)]);
const RUNNING = { state: "running" as const, reason: null, startedAt: iso(CHECKED), endedAt: null };
/** The one button that builds the image, wherever it stands. */
const BUILD = { label: "Build Image…", does: { kind: "build" }, disabled: false };
/** The button that reads the checks and the boxes again. */
const AGAIN = { label: "Try Again", does: { kind: "again" }, disabled: false };

test("B28, F13: the image is built from the tab while it is missing, as a step, and anew once it is there, in the opened last row; one word for both", () => {
  const missing = setupView(imageLine("yellow", "imageMissing"), listed(false));
  assert.deepEqual(
    missing.steps.map((s) => [s.tone, s.title, s.line, s.button]),
    [["warning", "Build the box image", { text: "Takes 1 to 20 minutes. Otherwise the first box builds it." }, BUILD]],
  );
  assert.deepEqual(missing.rest?.buttons, []);
  const built = setupView(imageLine("green", "imageReady"), listed(true));
  assert.deepEqual([built.steps, built.rest?.buttons], [[], [BUILD]]);
  assert.deepEqual(built.rest?.facts, [{ label: SETUP_TITLES.image, value: SETUP_SENTENCES.imageReady, pill: null }]);
  // It can't be built: only the docs are left to open.
  const stuck = setupView(imageLine("red", "imageNotBuildable"), listed(false));
  assert.deepEqual([stuck.steps.map((s) => s.button?.does.kind), stuck.rest?.buttons], [["docs"], []]);
  // No other line has the button, also while a build is under way.
  const other = setupView(setupRead([setupLine("podman", "red", "podmanMissing", true)]), LISTED, SENT.build);
  assert.deepEqual([other.steps.map((s) => s.button?.does.kind), other.rest?.buttons], [["docs"], []]);
});

test("B28: while a build runs or its call is under way the step says so with a spinner and its button keeps its word but can't be pressed; the list is read fast meanwhile", () => {
  const building = [
    {
      key: "image",
      tone: "warning",
      title: "Build the box image",
      line: { state: { word: "Building…", dot: "busy" }, text: "Boxes and agents keep running" },
      button: { ...BUILD, disabled: true },
      keeps: false,
      opens: null,
    },
  ];
  // The daemon's line says so, or the box list before it does, or only this tab knows of its call yet.
  const views = [
    setupView(imageLine("yellow", "imageBuilding"), LISTED),
    setupView(imageLine("yellow", "imageMissing"), listed(false, RUNNING)),
    setupView(imageLine("yellow", "imageMissing"), listed(false), SENT.build),
  ];
  for (const view of views) {
    assert.deepEqual(view.steps, building);
    // Nothing is left to do meanwhile.
    assert.deepEqual([view.title, view.next, view.summary], ["Setup", null, "Setup is under way"]);
  }
  // Built anew while the image is there: the opened last row says so.
  for (const anew of [
    setupView(imageLine("green", "imageReady"), listed(true, RUNNING)).rest,
    setupView(imageLine("green", "imageReady"), listed(true), SENT.build).rest,
  ]) {
    assert.equal(anew?.facts[0]?.value, `${SETUP_SENTENCES.imageReady} ${BOX_TEXTS.image.building}`);
    assert.deepEqual(anew?.buttons, [{ ...BUILD, disabled: true }]);
  }
  assert.equal(pollMs(listed(false, RUNNING), NO_TAB_STATE), 2_000);
  const done = { ...RUNNING, state: "done" as const, endedAt: iso(CHECKED) };
  assert.equal(pollMs(listed(true, done), NO_TAB_STATE), 60_000);
});

test("B53: a build that ended as the boxes' settings couldn't be read is told as past, so it holds also once they are read again", () => {
  const ended = { ...RUNNING, state: "failed", reason: LANGUAGES_UNREAD, endedAt: iso(CHECKED) } as const;
  const said = setupView(imageLine("green", "imageReady"), listed(true, ended)).rest?.facts[0]?.value;
  assert.equal(
    said,
    `${SETUP_SENTENCES.imageReady} The last build couldn't read the boxes' settings and built nothing. Try again.`,
  );
});

/** The boxes answer while the plugin's work on its image holds Podman: the last list, or none yet. */
const DURING_WORK = {
  kept: (patch: Partial<BoxesResult> = {}) => answer([box("web-shop")], { imageWork: true, ...patch }),
  none: (patch: Partial<BoxesResult> = {}) => answer([], { available: false, imageWork: true, ...patch }),
};

test("B319: while the box image is worked on the tab shows the last boxes and says so where it says how old they are; the list is read fast until that is over, also once the build is done", () => {
  const { kept, none } = DURING_WORK;
  const built = { present: null, own: false, askFirst: false, job: { ...RUNNING, state: "done" as const } };
  assert.equal(pollMs(kept({ image: built }), NO_TAB_STATE), 2_000);
  assert.equal(pollMs(none({ image: built }), NO_TAB_STATE), 2_000);
  const shop = row(boxesView(PROJECTS, kept()), "Web shop");
  assert.deepEqual(shop, row(boxesView(PROJECTS, answer([box("web-shop")])), "Web shop"));

  const again = { ...readAgainView(false, NOW, false, NOW), press: () => undefined };
  const said = (list: Known<BoxesResult>) => readAgainHead(duringImageWork(again, list, NOW)).said;
  assert.equal(said(kept()), `Updated ${time(CHECKED)}. Working on the box image.`);
  assert.equal(said(none()), "Working on the box image");
  for (const list of [answer([]), READING, FAILED]) assert.equal(duringImageWork(again, list, NOW), again);
});

test("B319: while the box image is worked on the head still says that something shown could not be read, or is still being read, and the time of the oldest answer shown", () => {
  const { kept, none } = DURING_WORK;
  const head = (list: Known<BoxesResult>, at: number | null, failed: boolean) => {
    const again = { ...readAgainView(false, at, failed, NOW), press: () => undefined };
    const { said, busy } = readAgainHead(duringImageWork(again, list, NOW));
    return [said, busy];
  };
  const unread = "Not everything could be read. Working on the box image.";
  assert.deepEqual(head(kept(), NOW, true), [`Updated ${time(CHECKED)}. ${unread}`, false]);
  // Another answer is older than the list, or was never read at all.
  const older = CHECKED - 60 * 60_000;
  assert.deepEqual(head(kept(), older, true), [`Updated ${time(older)}. ${unread}`, false]);
  assert.deepEqual(head(kept(), null, true), [unread, false]);
  assert.deepEqual(head(none(), NOW, true), [unread, false]);
  for (const list of [kept(), none()]) assert.deepEqual(head(list, null, false), ["Checking…", true]);
});

test("B319: while the box image is worked on and no list was read before, the boxes are being read: no row says that there is none or that it can't be known, and no step says that Podman or the image is wrong", () => {
  const none = DURING_WORK.none({ image: { present: null, own: false, askFirst: false, job: null } });
  assert.deepEqual(
    boxesView(PROJECTS, none).projects.map((r) => [r.line, r.button]),
    [
      [{ text: "Checking…" }, null],
      [{ text: "Checking…" }, null],
    ],
  );
  for (const list of [none, DURING_WORK.kept(none.state === "read" ? { image: none.value.image } : {})]) {
    const view = setupView(setupRead(ALL_GREEN), list);
    assert.deepEqual([view.steps, view.rest?.title], [[], "Everything is set up"]);
    assert.equal(setupLeads(setupRead(ALL_GREEN), list), false);
    // Whether the image is there is not known then: with the checks not readable nothing says that it is missing.
    assert.deepEqual(
      setupView({ state: "failed" }, list).steps.map((s) => s.key),
      ["failed"],
    );
  }
  assert.deepEqual(boxesPart(setupView(setupRead(ALL_GREEN), none), "read", none), {
    line: BOX_TEXTS.setup.reading,
    tone: "muted",
    pill: "Checking",
  });
});

test("B28 B150: a failed build says why in plain words by its fixed reason and offers the build again", () => {
  const T = BOX_TEXTS.image;
  for (const reason of IMAGE_JOB_FAILURES) {
    const job = { state: "failed" as const, reason, startedAt: iso(CHECKED), endedAt: iso(CHECKED) };
    for (const present of [false, null]) {
      const [step] = setupView(imageLine("yellow", "imageMissing"), listed(present, job)).steps;
      assert.deepEqual([step?.line.text, step?.button], [T.failed[reason], BUILD]);
    }
    // The image is there and only the build anew failed: the opened last row says so.
    const { rest } = setupView(imageLine("green", "imageReady"), listed(true, job));
    assert.equal(rest?.facts[0]?.value, `${SETUP_SENTENCES.imageReady} ${T.failed[reason]}`);
    assert.deepEqual(rest?.buttons, [BUILD]);
  }
  assert.equal(new Set(Object.values(T.failed)).size >= 4, true);
});

test("B191: while the user was not asked yet, the setup's step is the build, and Create Box opens the build dialog, which says what is downloaded from where and that later builds run by themselves; box mode's dialog says it too", () => {
  const asks = listed(false, null, false, true);
  const closed = setupRead([{ ...setupLine("image", "red", "imageNotAllowed"), closes: true }]);
  const said = setupView(closed, asks).steps[0]?.line.text ?? "";
  assert.match(said, /downloads software.*Agents can't start until then/);
  // A build that failed says why, also when the agreement could not be noted (a full disk).
  const broken = {
    state: "failed" as const,
    reason: "could not start" as const,
    startedAt: iso(CHECKED),
    endedAt: iso(CHECKED),
  };
  const { text } = setupView(closed, listed(false, broken, false, true)).steps[0]?.line ?? {};
  assert.ok(text?.includes(BOX_TEXTS.image.failed["could not start"]), String(text));
  const step = setupView(imageLine("red", "imageNotAllowed"), asks);
  assert.deepEqual([step.steps[0]?.title, step.steps[0]?.button], ["Build the box image", BUILD]);
  // While the checks can't be shown, the box list alone tells the same; a build under way is told as such.
  assert.equal(
    setupView(imageLine("red", "imageNotAllowed"), listed(false, RUNNING)).steps[0]?.line.state?.dot,
    "busy",
  );

  const view = boxesView(
    PROJECTS,
    answer([], {
      image: { present: false, own: false, askFirst: true, job: null },
      homesWithoutRecord: [keptHome("web-shop")],
    }),
  );
  for (const project of ["Web shop", "Research notes"])
    assert.deepEqual(row(view, project).button, { label: "Create Box…", act: { kind: "image" } });
  assert.equal(row(boxesView(PROJECTS, listed(false)), "Research notes").button?.act?.kind, "send");

  for (const said of [saidBy(imageBuildDialog()), saidBy(boxModeDialog(null))]) {
    for (const part of ["Docker Hub", "Debian", "Claude Code and Codex from npm", "by itself whenever it's missing"])
      assert.ok(said.includes(part), `${part}: ${said}`);
  }
  const failed = job("web-shop", { action: "new", state: "failed", reason: BUILD_NOT_ALLOWED });
  const [notice] = row(boxesView(PROJECTS, answer([], { jobs: [failed] })), "Web shop").notices;
  assert.match(notice?.text ?? "", /Press Build Image…/);
});

test("B240: while an image is there but the user was not asked yet, what builds one opens the build dialog first; a new box is made from it at once", () => {
  const image = { present: true, own: false, askFirst: true, job: null };
  const list = answer([box("web-shop")], { image, weekly: { last: null, next: iso(CHECKED) } });
  const view = boxesView(PROJECTS, list);
  const shop = row(view, "Web shop");
  for (const label of ["Update…", "Set Up Again…"])
    assert.deepEqual(shop.buttons.find((button) => button.label === label)?.act, { kind: "image" }, label);
  assert.deepEqual(view.updateAll?.act, { kind: "image" });
  assert.equal(row(view, "Research notes").button?.act?.kind, "send");
  assert.equal(weeklyHint("weekly", list), BOX_TEXTS.settings.weekly.notAllowed);
});

/** All a dialog says: its sentences, then its facts. */
const saidBy = (dialog: { text: string; facts: ReadonlyArray<{ label: string; value: string }> }) =>
  [dialog.text, ...dialog.facts.map((fact) => `${fact.label}: ${fact.value}`)].join(" ");

test("B28: with an own Containerfile the image's line says that this computer's additions are in it, and the build dialog that it builds them", () => {
  const T = BOX_TEXTS.image;
  const value = (own: boolean) =>
    setupView(imageLine("green", "imageReady"), listed(true, null, own)).rest?.facts[0]?.value;
  assert.equal(value(true), `${SETUP_SENTENCES.imageReady} ${T.own}`);
  assert.equal(value(false), SETUP_SENTENCES.imageReady);
  // The details stand behind the build button's click: the dialog names the daemon's variable.
  assert.match(saidBy(imageBuildDialog(true)), /This computer's own additions on top \(AGENTBOX_BOX_CONTAINERFILE\)/);
  assert.doesNotMatch(saidBy(imageBuildDialog(false)), /additions/);
});

test("B28: the build dialog says what the build does and about how long it takes before anything starts", () => {
  const dialog = imageBuildDialog();
  assert.equal(dialog.title, "Build the Box Image");
  assert.equal(dialog.confirm, "Build Image");
  const minutes = IMAGE_BUILD_TIMEOUT_MS / 60_000;
  for (const part of ["Podman", "Claude Code", "Codex", "internet", "1 to 20 minutes", `at most ${minutes},`]) {
    assert.ok(saidBy(dialog).includes(part), part);
  }
  // The limit the tab names is the build's own, from its constant.
  assert.ok(BOX_TEXTS.image.building.includes(`up to ${minutes} minutes`));
  assert.ok(BOX_TEXTS.image.failed["timed out"].includes(`longer than ${minutes} minutes`));
});

test("B30: in built-in mode, the Set Up Again dialog says the image is built anew first and about how long that takes; a failed build is told by its fixed reason", () => {
  const minutes = IMAGE_BUILD_TIMEOUT_MS / 60_000;
  const own = setUpDialog("web-shop");
  assert.deepEqual(
    [own?.title, own?.confirm, own?.request],
    ["Set Up “web-shop” Again", "Set Up Again", { action: "renew", name: "web-shop" }],
  );
  for (const part of ["The box image is built anew first", "1 to 20 minutes", `at most ${minutes}`, "keeps running"]) {
    assert.ok(saidBy(own!).includes(part), part);
  }
  assert.deepEqual(own?.facts.slice(1), [
    { label: "Stays", value: "Your files, your chats and the preview address, unless another program took its port" },
    { label: "Goes", value: "Programs you installed in the box" },
  ]);

  const failed = row(
    boxesView(
      PROJECTS,
      answer([box("web-shop")], {
        image: { present: true, own: false, askFirst: false, job: null },
        jobs: [job("web-shop", { action: "renew", state: "failed", reason: "build failed" })],
      }),
    ),
    "Web shop",
  );
  assert.deepEqual(
    [failed.notices.map((n) => [n.tone, n.text]), fact(failed, "Last error")],
    [[["danger", "Couldn't set up “web-shop”. Try again, or open its row to see why."]], ["build failed"]],
  );
});

test("B29: in built-in mode, Delete's option names the box's chats and settings, and with it on the dialog says the project folder stays", () => {
  const plain = deleteDialog("web-shop", false, "");
  assert.deepEqual(
    [plain?.text, plain?.option, plain?.optionHint, plain?.confirm, plain?.request],
    [
      "The box is removed. Your files and chats stay.",
      "Also delete the box's chats and settings",
      "This can't be undone",
      "Delete Box",
      { action: "rm", name: "web-shop" },
    ],
  );
  const asked = deleteDialog("web-shop", true, "");
  assert.deepEqual(
    [asked?.text, asked?.typeName?.hint, asked?.confirm, asked?.request],
    [
      "The box, its chats, its settings and its snapshots are deleted. Your project folder stays.",
      "Type “web-shop” to delete its chats and settings.",
      "Delete Box and Chats",
      null,
    ],
  );
  assert.deepEqual(deleteDialog("web-shop", true, "web-shop")?.request, {
    action: "rm",
    name: "web-shop",
    data: true,
  });
});

const setupLine = (check: SetupCheck, light: SetupLine["light"], reason: SetupReason, closes = false): SetupLine => ({
  check,
  light,
  reason,
  closes,
});
const setupRead = (lines: SetupLine[]): Known<SetupResult> => ({ state: "read", value: { lines } });
/** A box list as read: Podman answered, so the setup lines show as the daemon judged them. */
const LISTED = answer([]);
/** What this tab sent whose job no answer shows yet. */
const SENT = { build: { ...NOTHING_SENT, build: true } };
const SETUP_REASONS_BOX_MODE = (Object.keys(SETUP_SENTENCES) as SetupReason[]).filter((r) => r.startsWith("boxMode"));

test("F23: the overview's Boxes row says Not working while the setup does, else the boxes' counts with the setup's word, or Not working while a box is", () => {
  const ready = [setupLine("wrap", "green", "wrapReady"), setupLine("podman", "green", "podmanReady")];
  const notReady = [setupLine("wrap", "red", "wrapMissing", true), setupLine("podman", "green", "podmanReady")];
  const list = answer([box("web-shop")]);
  const part = (lines: SetupLine[], boxes = list) => boxesPart(setupView(setupRead(lines), boxes), "read", boxes);
  assert.deepEqual(part(notReady), {
    line: "1 setup step left, agents can't start yet",
    tone: "danger",
    pill: "Not working",
  });
  assert.deepEqual(part(ready), {
    line: "1 running · 0 stopped. Everything is set up.",
    tone: "success",
    pill: null,
  });
  // A box that is not working: never a green Ready; the box's own word, as its line on the Boxes tab says it.
  const dead = answer([box("web-shop"), box("old-prototype", { state: "dead" })]);
  assert.deepEqual(part(ready, dead), {
    line: "1 running · 0 stopped · 1 not working. Everything is set up.",
    tone: "danger",
    pill: BOX_TEXTS.broken,
  });
  // It outweighs a step that is only worth doing.
  const look = [...ready, setupLine("gitIdentity", "yellow", "gitIdentityMissing")];
  assert.deepEqual([part(look).tone, part(look).pill], ["warning", "Needs a look"]);
  assert.deepEqual([part(look, dead).tone, part(look, dead).pill], ["danger", BOX_TEXTS.broken]);
  // What only hardens this computer further asks for nothing, here as on the Boxes tab, and neither says it is done.
  const admin = [...ready, setupLine("adminGroup", "yellow", "adminGroupMember")];
  assert.deepEqual(part(admin), { ...part(ready), line: "1 running · 0 stopped. Everything needed is set up." });
  const unread = setupView({ state: "reading" }, list);
  assert.equal(boxesPart(unread, "reading", list).pill, "Checking");
  const failed = setupView({ state: "failed" }, list);
  assert.deepEqual(boxesPart(failed, "failed", list).pill, "Not working");
});

test("LW4: the setup's last row says the Stage 1 boundary while agents start in boxes, also in box mode, and opened what it means; no word of it without the starter or a box list", () => {
  const { stage } = BOX_TEXTS;
  const rest = (list: Known<BoxesResult>, boxMode = setupLine("boxMode", "yellow", "boxModeOff")) =>
    setupView(setupRead([setupLine("wrap", "green", "wrapReady"), boxMode]), list).rest;
  const starts = answer([box("web-shop")], { starter: true });
  assert.deepEqual(
    [rest(starts)?.title, rest(starts)?.stage, rest(starts)?.means, rest(starts)?.link],
    ["Everything needed is set up", stage.plain, [stage.means, stage.otherWrapper], HARDENING_NEXT_URL],
  );
  assert.equal(rest(starts, setupLine("boxMode", "green", "boxModeOn"))?.stage, stage.boxMode);
  for (const text of [stage.plain, stage.boxMode]) assert.match(text, /^Stage 1\b/);
  const without = [answer([box("web-shop")]), answer([], { starter: true, available: false }), READING, FAILED];
  for (const list of without) assert.deepEqual([rest(list)?.stage, rest(list)?.means], [null, []]);
});

test("LW5: while agents start through the box starter, the opened last row says that a plugin with its own wrapper stops every open", () => {
  const lines = setupRead([setupLine("wrap", "green", "wrapReady")]);
  const means = setupView(lines, answer([box("web-shop")], { starter: true })).rest?.means ?? [];
  assert.ok(means.includes(BOX_TEXTS.stage.otherWrapper));
  assert.match(BOX_TEXTS.stage.otherWrapper, /another plugin .* its own wrapper/);
});

/** Podman did not answer the box list; else, `FAILED`, the app could not read the list at all. */
const NO_PODMAN = answer([], { available: false });
const ALL_GREEN = [
  setupLine("wrap", "green", "wrapReady"),
  setupLine("podman", "green", "podmanReady"),
  setupLine("image", "green", "imageReady"),
];

test("while the box list has no overview (Podman did not answer), Podman and the box image are one red step above the projects, and neither counts as fine", () => {
  assert.deepEqual(
    boxesView(PROJECTS, NO_PODMAN).projects.map((r) => r.line),
    [{ text: BOX_TEXTS.unread }, { text: BOX_TEXTS.unread }],
  );
  const view = setupView(setupRead(ALL_GREEN), NO_PODMAN);
  assert.deepEqual(
    view.steps.map((s) => [s.tone, s.title, s.line.text, s.button]),
    [["danger", "Check Podman", "It doesn't answer, the daemon log says why", AGAIN]],
  );
  // What can be behind it, one press away, with the docs on Podman.
  assert.deepEqual(view.steps[0]?.opens, {
    more: SETUP_SENTENCES.noBoxOverview,
    link: `${HARDENING_PAGE_URL}#${SETUP_ANCHORS.podman}`,
  });
  assert.deepEqual(
    [view.title, setupLeads(setupRead(ALL_GREEN), NO_PODMAN), view.next, view.pill],
    ["Setup · 1 step left", true, "podman", { tone: "danger", label: "Not working" }],
  );
  assert.deepEqual(
    [view.rest?.title, view.rest?.facts.map((f) => f.label), view.rest?.buttons],
    ["Everything else is set up", [SETUP_TITLES.wrap], []],
  );
  // The report says it of both checks, with why.
  for (const check of ["podman", "image"] as const)
    assert.ok(
      view.report?.includes(`- ${SETUP_TITLES[check]}: Problem. ${SETUP_SENTENCES.noBoxOverview}`),
      view.report!,
    );
  // Read with an overview, or still being read: as the daemon judged them.
  for (const list of [LISTED, READING]) {
    const fine = setupView(setupRead(ALL_GREEN), list);
    assert.deepEqual([fine.steps, fine.rest?.title], [[], "Everything is set up"]);
    assert.equal(setupLeads(setupRead(ALL_GREEN), list), false);
  }
});

test("a box list the app itself could not read is a red step of its own with Try Again: Podman is not blamed, and what the daemon judged stays", () => {
  assert.deepEqual(
    boxesView(PROJECTS, FAILED).projects.map((r) => r.line),
    [{ text: BOX_TEXTS.unread }, { text: BOX_TEXTS.unread }],
  );
  const view = setupView(setupRead(ALL_GREEN), FAILED);
  assert.deepEqual(
    view.steps.map((s) => [s.tone, s.title, s.line, s.button]),
    [["danger", "Read the boxes again", { text: "They couldn't be read" }, AGAIN]],
  );
  assert.deepEqual(
    [view.title, view.next, view.summary, view.pill],
    ["Setup · 1 step left", "boxes", "1 setup step left", { tone: "danger", label: "Not working" }],
  );
  // The checks are the daemon's, here and in the report.
  assert.deepEqual(
    [view.rest?.title, view.rest?.facts.map((f) => f.label)],
    ["Everything else is set up", [SETUP_TITLES.wrap, SETUP_TITLES.podman, SETUP_TITLES.image]],
  );
  assert.equal(view.report, setupReport(ALL_GREEN, PLUGIN_VERSION));
  // After what closes every start, before what does not work or is only worth doing.
  const more = [
    setupLine("proxy", "red", "proxyNotSetUp"),
    setupLine("gitIdentity", "yellow", "gitIdentityMissing"),
    setupLine("agentTools", "red", "agentToolsOn", true),
  ];
  assert.deepEqual(
    setupView(setupRead(more), FAILED).steps.map((s) => s.key),
    ["agentTools", "boxes", "proxy", "gitIdentity"],
  );
});

test("while the box list has no overview, what the daemon itself found wrong with Podman stays the one step: Install Podman on a host without it, never that it doesn't answer", () => {
  const found: [SetupReason, string][] = [
    ["podmanMissing", "Install Podman"],
    ["podmanNotRootless", "Run Podman without root"],
    ["podmanOld", "Update Podman"],
  ];
  for (const [reason, title] of found)
    for (const image of [
      setupLine("image", "red", "imageNotBuildable", true),
      setupLine("image", "yellow", "imageMissing"),
      setupLine("image", "green", "imageReady"),
    ]) {
      const view = setupView(setupRead([setupLine("podman", "red", reason, true), image]), NO_PODMAN);
      assert.deepEqual(
        view.steps.map((s) => [s.tone, s.title, s.button?.does.kind]),
        [["danger", title, "docs"]],
        `${reason}, ${image.reason}`,
      );
      assert.deepEqual([view.title, view.rest?.facts], ["Setup · 1 step left", []]);
      assert.ok(view.report?.includes(SETUP_SENTENCES[reason]), view.report!);
    }
});

test("B149: a Podman or image line that says the program check refused Podman keeps that reason while the box list has no overview: one step, its docs at the program check, no build", () => {
  const lines = [setupLine("podman", "red", "programRefused", true), setupLine("image", "red", "programRefused", true)];
  for (const list of [NO_PODMAN, FAILED, LISTED, listed(false)]) {
    const view = setupView(setupRead(lines), list);
    assert.deepEqual(
      view.steps.filter((s) => s.key !== "boxes").map((s) => [s.title, s.line.text, s.button]),
      [
        [
          "Make a program safe to start",
          "One isn't, the daemon log says which and why. Agents can't start until then.",
          {
            label: "Show How",
            does: { kind: "docs", link: `${HARDENING_PAGE_URL}#${PROGRAM_CHECK_ANCHOR}` },
            disabled: false,
          },
        ],
      ],
    );
    assert.deepEqual(view.rest?.buttons, []);
    assert.equal(view.report?.split(`: Not ready (closes starts). ${SETUP_SENTENCES.programRefused}`).length, 3);
  }
});

test("B238: beside a Podman that is late the tab says that starts are closed and hides no other reason", () => {
  const podman = setupLine("podman", "red", "podmanLate", true);
  const both = setupView(setupRead([podman, setupLine("image", "red", "podmanLate", true)]), LISTED);
  assert.deepEqual(
    both.steps.filter((s) => s.key !== "boxes").map((s) => [s.tone, s.title, s.line.text, s.button?.does.kind]),
    [
      [
        "danger",
        "Try Podman again in a minute",
        "It is slow to answer, the computer may be busy. Agents can't start until then.",
        "again",
      ],
    ],
  );
  assert.equal(both.closes, true);
  const broken = setupView(setupRead([podman, setupLine("image", "red", "imageNotBuildable", true)]), LISTED);
  assert.deepEqual(
    broken.steps.filter((s) => s.key !== "boxes").map((s) => s.title),
    ["Try Podman again in a minute", "Fix the box image's build"],
  );
});

const anySetupLine = fc
  .tuple(
    fc.constantFrom<SetupCheck>("wrap", "podman", "image", "infisical"),
    fc.constantFrom<SetupLine["light"]>("green", "yellow", "red"),
    fc.constantFrom<SetupReason>(
      "wrapReady",
      "podmanReady",
      "podmanMissing",
      "imageReady",
      "imageMissing",
      "imageBuilding",
    ),
    fc.boolean(),
  )
  // As the daemon sends them: only a red line closes starts.
  .map(([check, light, reason, closes]) => setupLine(check, light, reason, closes && light === "red"));
const anyBoxList = fc.oneof(
  fc.constant(READING),
  fc.constant(FAILED),
  fc.boolean().map((available) => answer([box("web-shop")], { available })),
);

test("one state of the boxes on the Boxes tab: wherever a project's row says that its box's state is not known, a red step says why, and neither Podman nor the image counts as fine when Podman did not answer; elsewhere the setup is as the daemon judged it", () => {
  fc.assert(
    fc.property(fc.array(anySetupLine, { maxLength: 4 }), anyBoxList, fc.boolean(), (lines, list, build) => {
      const unknown = boxesView(PROJECTS, list).projects.every((r) => r.line.text === BOX_TEXTS.unread);
      const sent = { ...NOTHING_SENT, build };
      const view = setupView(setupRead(lines), list, sent);
      const both = lines.filter((line) => line.check === "podman" || line.check === "image");
      const judged = setupView(setupRead(lines), LISTED, sent);
      const says = (titles: string[], shown: ReturnType<typeof setupView>) =>
        assert.ok(shown.steps.some((s) => s.tone === "danger" && titles.includes(s.title)));
      if (!unknown) return assert.deepEqual(view, judged);
      // Also while the checks are still read, or can't be.
      const own = ["Read the boxes again"];
      if (list.state === "failed") {
        says(own, view);
        says(own, setupView({ state: "reading" }, list, sent));
        return assert.deepEqual(view.rest?.facts, judged.rest?.facts);
      }
      const podman = ["Check Podman", "Install Podman"];
      for (const unread of ["reading", "failed"] as const) says(podman, setupView({ state: unread }, list, sent));
      if (both.length === 0) return assert.deepEqual(view, judged);
      const fine = view.rest!.facts.map((f) => f.label);
      for (const line of both) assert.ok(!fine.includes(SETUP_TITLES[line.check]), SETUP_TITLES[line.check]);
      says(podman, view);
    }),
    params,
  );
});

test("the setup while its checks are read: one row that says so, as a project's row does; not readable: one red row with Try Again; no report in either", () => {
  const T = BOX_TEXTS.setup;
  const unread = { title: "Setup", rest: null, report: null, notes: [], closes: false };
  const reading = boxesView(PROJECTS, READING).projects[0]!.line;
  assert.deepEqual(reading, { text: "Checking…" });
  assert.deepEqual(setupView({ state: "reading" }, LISTED), {
    ...unread,
    steps: [
      { key: "reading", tone: null, title: "Setup checks", line: reading, button: null, keeps: false, opens: null },
    ],
    next: null,
    summary: T.reading,
    pill: null,
  });
  // Its text starts where that of the row it most often becomes does: "Everything is set up" has no mark. Beside a step
  // the box list knows already it has one, as that step does.
  assert.equal(setupView(setupRead(ALL_GREEN), LISTED).rest?.done, true);
  assert.deepEqual(
    setupView({ state: "reading" }, NO_PODMAN).steps.map(({ key, tone }) => [key, tone]),
    [
      ["podman", "danger"],
      ["reading", "muted"],
    ],
  );
  const failed = {
    key: "failed",
    tone: "danger",
    title: "Check the setup again",
    line: { text: "It couldn't be checked" },
    button: AGAIN,
    keeps: false,
    opens: null,
  };
  assert.deepEqual(setupView({ state: "failed" }, LISTED), {
    ...unread,
    steps: [failed],
    next: "failed",
    summary: T.failed,
    pill: { tone: "danger", label: "Not working" },
  });
  // Neither could be read: one row says both, with one button.
  assert.deepEqual(setupView({ state: "failed" }, FAILED).steps, [
    { ...failed, line: { text: "It couldn't be checked, nor could the boxes be read" } },
  ]);
});

test("the setup stays where the last answers that could be read put it, before any below the projects: a read that fails moves nothing, also while it is made again", () => {
  const good = setupRead(ALL_GREEN);
  const red = setupRead([...ALL_GREEN, setupLine("proxy", "red", "proxyNotSetUp")]);
  const none = { state: "reading" } as const;
  const failed = { state: "failed" } as const;
  assert.deepEqual([setupLeads(good, LISTED), setupLeads(red, LISTED)], [false, true]);
  assert.deepEqual(
    [setupLeads(none, READING), setupLeads(none, LISTED), setupLeads(good, READING)],
    [false, false, false],
  );
  assert.deepEqual([setupLeads(good, NO_PODMAN), setupLeads(failed, NO_PODMAN)], [true, true]);
  // Read for the first time and failed, then read again, which drops the failure: one place for both.
  for (const never of [none, failed])
    assert.deepEqual(
      [setupLeads(never, LISTED), setupLeads(good, never), setupLeads(never, never), setupLeads(red, never)],
      [false, false, false, true],
      never.state,
    );
  // The screen asks it of the last readable answers, never of the latest read, which a failed poll takes away.
  const screen = readFileSync(join(import.meta.dirname, "..", "client", "boxes-screen.tsx"), "utf8");
  assert.match(screen, /setupLeads\(checks\.last, last\)/);
  for (const hook of ["setup-read.ts", "box-list.ts"])
    assert.match(readFileSync(join(import.meta.dirname, "..", "client", hook), "utf8"), /last: known\(query\)/, hook);
});

test("the setup says what is left to do, a row per step: first what keeps agents from starting, then what does not work, then what is worth doing; the rest is one row", () => {
  const lines = [
    setupLine("wrap", "green", "wrapReady"),
    setupLine("podman", "green", "podmanReady"),
    setupLine("image", "yellow", "imageMissing"),
    setupLine("infisical", "red", "infisicalNotSetUp"),
    setupLine("proxy", "red", "proxyNotSetUp"),
    setupLine("agentTools", "red", "agentToolsOn", true),
    setupLine("adminGroup", "yellow", "adminGroupMember"),
    setupLine("gitIdentity", "yellow", "gitIdentityMissing"),
    setupLine("boxMode", "yellow", "boxModeOff"),
  ];
  const view = setupView(setupRead(lines), LISTED);
  assert.deepEqual(
    view.steps.map((s) => [s.tone, s.title, s.line.text, s.button?.label]),
    [
      [
        "danger",
        "Turn off Paseo's agent tools",
        "They let agents reach other projects. Agents can't start until then.",
        "Turn Off…",
      ],
      // Infisical and the proxy ask for the same: one step.
      ["danger", "Connect Agent Vault", "Agents get no services yet", "Connect…"],
      ["warning", "Build the box image", "Takes 1 to 20 minutes. Otherwise the first box builds it.", "Build Image…"],
      ["warning", "Set a Git name and e-mail", "Commits in boxes have no author yet", "Enter Name…"],
    ],
  );
  // The first step is the one to do next.
  assert.deepEqual([view.title, view.next], ["Setup · 4 steps left", "agentTools"]);
  assert.deepEqual(
    [view.summary, view.pill],
    ["4 setup steps left, agents can't start yet", { tone: "danger", label: "Not working" }],
  );
  // What is fine, and what only hardens this computer further, asks for nothing: opened, each with its sentence, and
  // what is not fine with the word it has in the report.
  assert.deepEqual([view.rest?.done, view.rest?.title], [false, "Everything else needed is set up"]);
  const check = { tone: "warning", label: "Needs a look" };
  assert.deepEqual(view.rest?.facts, [
    { label: SETUP_TITLES.wrap, value: SETUP_SENTENCES.wrapReady, pill: null },
    { label: SETUP_TITLES.podman, value: SETUP_SENTENCES.podmanReady, pill: null },
    { label: SETUP_TITLES.adminGroup, value: SETUP_SENTENCES.adminGroupMember, pill: check },
    { label: SETUP_TITLES.boxMode, value: SETUP_SENTENCES.boxModeOff, pill: check },
  ]);
  // The report has every line, whether it asks for something or not.
  assert.equal(view.report, setupReport(lines, PLUGIN_VERSION));
  // Show How opens the docs at the step's topic.
  const wrap = setupView(setupRead([setupLine("wrap", "red", "wrapMissing", true)]), LISTED).steps[0]?.button;
  assert.deepEqual(wrap, {
    label: "Show How",
    does: { kind: "docs", link: `${HARDENING_PAGE_URL}#${SETUP_ANCHORS.wrap}` },
    disabled: false,
  });
});

test("B298: the Git step opens its dialog and says what boxes that are there need; a missing Podman copies the distribution's command, else shows how", () => {
  const stepOf = (line: SetupLine) => setupView(setupRead([line]), LISTED).steps[0];
  const git = stepOf(setupLine("gitIdentity", "yellow", "gitIdentityMissing"));
  assert.deepEqual(git?.button, { label: "Enter Name…", does: { kind: "gitIdentity" }, disabled: false });
  assert.ok(git.opens && "more" in git.opens && git.opens.more.includes("Set Up Again"));
  const podman = setupLine("podman", "red", "podmanMissing", true);
  assert.equal(stepOf(podman)?.button?.label, "Show How");
  assert.deepEqual(stepOf({ ...podman, podmanFrom: "fedora" })?.button, {
    label: "Copy Command",
    does: { kind: "copy", text: "sudo dnf install podman passt" },
    disabled: false,
  });
});

test("B298: the Git dialog saves what is typed without the blanks around it, names what is wrong at its field, and takes both empty only to go back to the computer's own", () => {
  const none = { name: "", email: "" };
  const ada = { name: "Ada Example", email: "ada@example.com" };
  assert.deepEqual(gitEntry({ name: "  Ada Example ", email: "ada@example.com " }, false), { keep: ada });
  const missing = { name: "Enter a name", email: "Enter an e-mail address" };
  assert.deepEqual(gitEntry(none, false), { wrong: missing });
  assert.deepEqual(gitEntry(none, true), { keep: none });
  // Git keeps none of these characters around a name and refuses each commit with nothing else in it.
  assert.deepEqual(gitEntry({ ...ada, name: " .,<> " }, true), { wrong: { name: "Enter a name", email: null } });
  for (const email of ["", "ada", "ada@", "a b@example.com", "<ada@example.com>"])
    assert.deepEqual(gitEntry({ ...ada, email }, true), { wrong: { name: null, email: "Enter an e-mail address" } });
  const long = gitEntry({ name: "a".repeat(257), email: ada.email }, false);
  assert.deepEqual(long, { wrong: { name: "At most 256 characters", email: null } });
  // The settings take what the form saves, and nothing it refuses.
  const takes = (gitName: string, gitEmail: string) => boxSettingsSchema.safeParse({ gitName, gitEmail }).success;
  assert.ok(takes("", "") && takes(ada.name, ada.email));
  for (const name of [" ", "...", " Ada", "Ada\nx = y"]) assert.ok(!takes(name, ada.email), JSON.stringify(name));
  assert.ok(!takes(ada.name, "ada"));
  assert.deepEqual(
    [gitHint(none), gitHint(ada)],
    ["This computer's own, where it has them", "Ada Example, ada@example.com"],
  );
});

test("B297: the step of Paseo's agent tools asks before it turns them off, names every group of tools that goes, says under its row what came of it, and keeps the way to the docs", () => {
  const on = (sent = NOTHING_SENT, reason: SetupReason = "agentToolsOn") =>
    setupView(setupRead([setupLine("agentTools", "red", reason, true)]), LISTED, sent);
  const link = `${HARDENING_PAGE_URL}#${SETUP_ANCHORS.agentTools}`;
  const [step] = on().steps;
  assert.deepEqual(step?.button, { label: "Turn Off…", does: { kind: "agentTools" }, disabled: false });
  assert.ok(step.opens && "more" in step.opens && step.opens.link === link);
  const dialog = agentToolsDialog();
  assert.equal(dialog.confirm, "Turn Off");
  assert.match(dialog.text, /every agent on this host/);
  const goes = dialog.facts.find(({ label }) => label === "What goes")?.value ?? "";
  for (const part of ["other agents", "schedules", "change requests", "browser"]) assert.ok(goes.includes(part), part);
  // Under way the row says so and its button waits.
  const [busy] = on({ ...NOTHING_SENT, agentTools: true }).steps;
  assert.deepEqual([busy?.line.state?.word, busy?.button?.disabled], ["Turning off…", true]);
  // Each end that isn't "off" stands under the row until dismissed, and goes with the step.
  const refused = { ...NOTHING_SENT, refused: { agentTools: "Paseo refused." } };
  assert.deepEqual(on(refused).notes, [{ of: "agentTools", at: "agentTools", text: "Paseo refused." }]);
  const off = setupView(setupRead([setupLine("agentTools", "green", "agentToolsOff")]), LISTED, refused);
  assert.deepEqual(off.notes, []);
  // In box mode it would not open the starts: no button that says so.
  assert.deepEqual(on(NOTHING_SENT, "agentToolsOnInBoxMode").steps[0]?.button?.does, { kind: "docs", link });
});

test("the setup leads to the Agent Vault tab where Agent Vault is connected: Connect… opens it, and a connection that does not answer is a row that leads there as a whole; one not answered yet is read again", () => {
  assert.equal(tabTitle("vault"), "Agent Vault");
  const step = (check: SetupCheck, light: SetupLine["light"], reason: SetupReason) =>
    setupView(setupRead([setupLine(check, light, reason)]), LISTED);
  for (const view of [step("infisical", "red", "infisicalNotSetUp"), step("proxy", "red", "proxyNotSetUp")]) {
    const connect = { label: "Connect…", does: { kind: "tab", tab: "vault" }, disabled: false };
    assert.deepEqual(
      view.steps.map((s) => [s.title, s.button, s.opens]),
      [["Connect Agent Vault", connect, null]],
    );
  }
  for (const view of [step("infisical", "red", "infisicalFailed"), step("proxy", "red", "proxyFailed")]) {
    const [row] = view.steps;
    assert.deepEqual([row?.button, row?.opens], [null, { tab: "vault" }]);
    assert.ok(
      row?.line.text?.startsWith(`It doesn't answer, the ${tabTitle("vault")} tab says why.`),
      row?.line.text ?? "",
    );
    // It still is something left to do, only without a button of its own.
    assert.deepEqual([view.title, view.next], ["Setup · 1 step left", null]);
  }
  for (const view of [step("infisical", "yellow", "infisicalUnchecked"), step("proxy", "yellow", "proxyUnchecked")])
    assert.deepEqual([view.steps[0]?.button, view.steps[0]?.opens], [AGAIN, null]);
});

test("B293: without Agent Vault the setup has one yellow step that says it is optional, opened with the button to put it away, and the Boxes row is not Not working; put away it is no step", () => {
  const line = (reason: SetupReason, light: SetupLine["light"]) => [
    ...ALL_GREEN,
    setupLine("infisical", light, reason),
    setupLine("proxy", light, reason),
  ];
  const view = setupView(setupRead(line("vaultUnset", "yellow")), LISTED);
  const [step] = view.steps;
  assert.equal(view.steps.length, 1);
  assert.deepEqual(
    [step?.tone, step?.title, step?.line.text, step?.button?.label, step?.keeps],
    ["warning", "Connect Agent Vault", "Optional: agents get no services until then", "Connect…", false],
  );
  const opens = step?.opens;
  assert.ok(opens && "more" in opens);
  assert.deepEqual(opens.buttons, [{ label: "Not Needed", does: { kind: "notNeeded" }, disabled: false }]);
  assert.deepEqual([view.pill?.label, view.next], ["Needs a look", null]);
  // Pressed, the row says so at once and the button can't be pressed again; a save that failed is said under the row.
  const pressed = (away: "saving" | "failed") =>
    setupView(setupRead(line("vaultUnset", "yellow")), LISTED, { ...NOTHING_SENT, away });
  const [saving] = pressed("saving").steps;
  assert.deepEqual(saving?.line.state, { word: "Saving…", dot: "busy" });
  assert.ok(saving.opens && "more" in saving.opens);
  assert.equal(saving.opens.buttons?.[0]?.disabled, true);
  assert.deepEqual(pressed("saving").notes, []);
  const { steps: failed, notes } = pressed("failed");
  assert.equal(failed[0]?.line.state, undefined);
  assert.deepEqual(notes, [{ of: "notNeeded", at: failed[0]?.key, text: "That couldn't be saved. Try again." }]);
  const away = setupView(setupRead(line("vaultNotNeeded", "green")), LISTED);
  assert.deepEqual([away.steps, away.rest?.done, away.pill], [[], true, null]);
  // Begun but not set up is no matter of taste: it stays wrong, without the button.
  const begun = setupView(setupRead([setupLine("proxy", "red", "proxyNotSetUp")]), LISTED).steps[0];
  assert.deepEqual([begun?.tone, begun?.opens], ["danger", null]);
});

test("why the build did not start stands under its row until it is dismissed: at its step, else at the last row, which has the same button, else at the first step", () => {
  const refused = { build: "The image is already being built." };
  const at = (lines: SetupLine[] | null) =>
    setupView(lines === null ? { state: "failed" } : setupRead(lines), LISTED, {
      ...NOTHING_SENT,
      refused,
    }).notes.map((n) => [n.of, n.at, n.text]);
  const said = (at: string) => [["build", at, refused.build]];
  const image = setupLine("image", "yellow", "imageMissing");
  assert.deepEqual(at([image, setupLine("boxMode", "yellow", "boxModeFailed")]), said("image"));
  assert.deepEqual(at(ALL_GREEN), said("rest"));
  assert.deepEqual(at(null), said("failed"));
  assert.deepEqual(setupView(setupRead([image]), LISTED, SENT.build).notes, []);
});

test("the setup stands above the projects only while something does not work, and only then has a main button; done, it is one row without a mark of its own", () => {
  const green = [setupLine("wrap", "green", "wrapReady"), setupLine("infisical", "green", "infisicalReady")];
  const view = (...more: SetupLine[]) => setupView(setupRead([...green, ...more]), LISTED);
  const said = (...more: SetupLine[]) => {
    const v = view(...more);
    return [v.title, setupLeads(setupRead([...green, ...more]), LISTED), v.next, v.summary, v.pill];
  };
  assert.deepEqual(said(), ["Setup", false, null, "Everything is set up", null]);
  assert.deepEqual([view().steps, view().rest?.done, view().rest?.title], [[], true, "Everything is set up"]);
  const git = setupLine("gitIdentity", "yellow", "gitIdentityMissing");
  const check = { tone: "warning", label: "Needs a look" };
  assert.deepEqual(said(git), ["Setup · 1 step left", false, null, "1 setup step left", check]);
  // Red is one word, closing a start or not; the report tells them apart.
  const proxy = setupLine("proxy", "red", "proxyNotSetUp");
  const wrong = { tone: "danger", label: "Not working" };
  assert.deepEqual(said(proxy, git), ["Setup · 2 steps left", true, "proxy", "2 setup steps left", wrong]);
  const { report } = view(proxy, git);
  assert.ok(report?.includes(`- ${SETUP_TITLES.proxy}: Problem.`), report!);
  const closed = view(setupLine("wrap", "red", "wrapMissing", true));
  assert.deepEqual([closed.pill, closed.closes, view(proxy).closes], [wrong, true, false]);
  assert.ok(closed.report?.includes(`- ${SETUP_TITLES.wrap}: ${SETUP_CLOSES_WORD}`), closed.report!);
});

test("BM44: a step of box mode's setup in the Boxes tab leads to its guide as a whole row, with no button and nothing the setup said; one that can't be set up here asks for nothing", () => {
  const line = (reason: SetupReason, more: Partial<SetupLine> = {}) => ({
    ...setupLine("boxMode", "yellow", reason),
    ...more,
  });
  const said = "Box mode setup: a sentence with /home/user/secret in it; nothing was changed.";
  const guided = SETUP_REASONS_BOX_MODE.filter((reason) => setupStep({ check: "boxMode", reason })?.act === "guide");
  assert.deepEqual(guided, [
    "boxModeNoNetGuard",
    "boxModeNetGuardUnknown",
    "boxModeSettingUp",
    "boxModeFailed",
    "boxModeSetupRefused",
    "boxModeSetupPutBack",
    "boxModeSetupStuck",
    "boxModeSetUpAlready",
    "boxModeNoCliPath",
    "boxModeNoCliPathUnit",
  ]);
  for (const reason of guided) {
    const view = setupView(setupRead([line(reason, { said, profile: ".profile" })]), LISTED);
    assert.deepEqual(
      view.steps.map((step) => [step.button, step.opens]),
      [[null, { guide: true }]],
      reason,
    );
    assert.equal(view.title, "Setup · 1 step left", reason);
    assert.ok(!JSON.stringify(view).includes("secret"), reason);
    assert.ok(view.report?.includes(SETUP_SENTENCES[reason]), reason);
  }
  // A kernel feature missing keeps only box mode away: no step, its sentence in the opened last row, no button.
  const kernel = setupView(setupRead([setupLine("boxMode", "red", "boxModeLandlock")]), LISTED);
  const problem = { tone: "danger", label: "Not working" };
  assert.deepEqual(
    [kernel.steps, kernel.pill, kernel.rest?.facts, kernel.rest?.buttons],
    [[], null, [{ label: SETUP_TITLES.boxMode, value: SETUP_SENTENCES.boxModeLandlock, pill: problem }], []],
  );
  assert.equal(SETUP_SENTENCES.boxModeOn, "Paseo runs in box mode.");
  assert.deepEqual(setupView(setupRead([line("boxModeOff")]), LISTED).rest?.buttons, []);
});

test("B171: box mode with host files older than the plugin asks for the update command to copy, and still counts as box mode", () => {
  const view = setupView(setupRead([setupLine("boxMode", "yellow", "boxModeHostFilesOld")]), LISTED);
  const [step] = view.steps;
  assert.equal(view.steps.length, 1);
  assert.deepEqual(
    [step?.tone, step?.button],
    [
      "warning",
      {
        label: "Copy Command",
        does: { kind: "copy", text: "~/.local/lib/paseo-box/box-mode/setup.sh update" },
        disabled: false,
      },
    ],
  );
  const on = setupView(setupRead([setupLine("boxMode", "green", "boxModeOn")]), LISTED).rest;
  assert.deepEqual([view.rest?.stage, view.rest?.buttons], [on?.stage, on?.buttons]);
});

test("B106: the setup: the box mode line names the variable whose value box mode does not take, after its sentence", () => {
  const line: SetupLine = {
    ...setupLine("boxMode", "yellow", "boxModeOwnFileRefused"),
    variable: "AGENTBOX_BOX_CLAUDE_SETTINGS",
  };
  const { rest } = setupView(setupRead([line]), LISTED);
  const value = `${SETUP_SENTENCES.boxModeOwnFileRefused} ${BOX_TEXTS.setup.variable("AGENTBOX_BOX_CLAUDE_SETTINGS")}`;
  assert.deepEqual(
    rest?.facts.map((f) => [f.label, f.value]),
    [[SETUP_TITLES.boxMode, value]],
  );
  assert.match(value, /AGENTBOX_BOX_CLAUDE_SETTINGS/);
  assert.deepEqual(rest?.buttons, []);
});

test("the settings' setup guide links to the Infisical steps in docs/setup.md, a heading that is there", () => {
  assert.equal(SETUP_GUIDE_URL, `${REPO_URL}/blob/main/docs/setup.md#in-infisical-and-paseo`);
  const setup = readFileSync(join(import.meta.dirname, "..", "docs", "setup.md"), "utf8");
  assert.match(setup, /^## In Infisical and Paseo$/m);
});

/** What a row says in its quiet line, as it is drawn: its state, what asks for a look and the rest. */
const drawn = ({ state, look, text }: RowLine) => [state?.word, look, text].filter((part) => part).join(" · ");

/** The verbs a step's title begins with: what to do, never what was found. */
const VERBS =
  /^(Build|Change|Check|Connect|Fix|Get|Install|Make|Name|Read|Run|Set|Start|Try|Turn|Undo|Update|Wait)( |$)/;

test("a step of the setup says what to do, not what was checked: its title begins with a verb, and its quiet line never says only where to read why or what else would do", () => {
  const views = [
    ...SETUP_CHECKS.flatMap((check) =>
      (Object.keys(SETUP_SENTENCES) as SetupReason[]).flatMap((reason) =>
        [false, true].map((closes) => setupView(setupRead([setupLine(check, "red", reason, closes)]), LISTED)),
      ),
    ),
    // The steps the app makes itself: where its own call for the checks, for the box list or for both failed.
    ...[LISTED, NO_PODMAN, FAILED].flatMap((list) =>
      (["reading", "failed"] as const).map((state) => setupView({ state }, list)),
    ),
    setupView(setupRead(ALL_GREEN), FAILED),
  ];
  // While the checks are read a row says so, which is no step.
  const steps = views.flatMap((view) => view.steps).filter((step) => step.key !== "reading");
  for (const key of [...SETUP_CHECKS, "failed", "boxes"])
    assert.ok(
      steps.some((step) => step.key === key),
      key,
    );
  for (const { title, line } of steps) {
    assert.match(title, VERBS);
    assert.match(line.text ?? "", /^(?!The .* says |Or )./, title);
  }
});

test("the step for box mode's older files names all that off and on lose: Paseo's list of chats, the projects and the settings", () => {
  const [step] = setupView(setupRead([setupLine("boxMode", "yellow", "boxModeHostFilesOld")]), LISTED).steps;
  const { more } = step!.opens as { more: string };
  assert.match(more, /which starts box mode's list of chats, projects and settings anew\.$/);
});

test("L27: a row of the Boxes tab is short: a title of its own has at most 40 characters, the quiet line at most 80; one sentence stands without its full stop, two each with it", () => {
  const said: Array<{ title: string | null; line: RowLine }> = [];
  const reasons = Object.keys(SETUP_SENTENCES) as SetupReason[];
  const setups = [
    ...reasons.flatMap((reason) =>
      // A step under way closes nothing.
      (setupStep({ check: "wrap", reason })?.busy === undefined ? [false, true] : [false]).map((closes) =>
        setupView(setupRead([setupLine("wrap", "red", reason, closes)]), FAILED),
      ),
    ),
    ...IMAGE_JOB_FAILURES.map((reason) =>
      setupView(imageLine("yellow", "imageMissing"), listed(false, { ...RUNNING, state: "failed", reason })),
    ),
    ...(["reading", "failed"] as const).map((state) => setupView({ state }, FAILED)),
    ...[false, true].map((on) =>
      setupView(
        setupRead([setupLine("boxMode", on ? "green" : "yellow", on ? "boxModeOn" : "boxModeOff")]),
        answer([], { starter: true }),
      ),
    ),
  ];
  for (const { steps, rest } of setups)
    said.push(...steps, ...(rest === null ? [] : [{ title: rest.title, line: { text: rest.stage } }]));
  // What the list says of itself, and its rows in every state, in and out of a project, with everything there is to say.
  const states = ["running", "exited", "dead", "paused"].flatMap((state) =>
    [{}, { noNetwork: true } as const].flatMap((network) =>
      [NO_BOX, "old-prototype", "web-shop"].map((name) => box(name, { state, ...network, imageCurrent: false })),
    ),
  );
  const views = [
    ...[groups("failed"), { ...groups("failed"), again: true }, groups("failed", [], CLEAR_OFFER)].map((g) =>
      boxesView([], answer([], { skipped: 1 }), NO_TAB_STATE, g),
    ),
    ...states.map((b) => boxesView(PROJECTS, answer([b], { skipped: 1000 }))),
    ...states.map((b) => {
      const idleStopped = [{ name: b.name, at: ENDED, hours: 24 as const }];
      const waiting = [{ name: b.name, for: "use" as const }];
      return boxesView(PROJECTS, answer([b], { ...updatesOf({ waiting }), idleStopped }));
    }),
    ...states.flatMap((b) => {
      const running: RunningMemory[] = [
        { name: b.name, now: null, refused: null, ranOut: { programs: 1, lately: true, at: null } },
      ];
      const memory = { host: 32 * GB, running, moving: false };
      return [{}, updatesOf({ waiting: [{ name: b.name, for: "use" }] })].map((updates) =>
        boxesView(PROJECTS, answer([b], { ...updates, memory })),
      );
    }),
    ...BOX_ACTIONS.map((action) =>
      boxesView(PROJECTS, answer([box("web-shop"), box(NO_BOX)]), {
        ...NO_TAB_STATE,
        pending: new Map([
          ["web-shop", action],
          [NO_BOX, action],
        ]),
      }),
    ),
    ...[READING, FAILED].map((list) => boxesView(PROJECTS, list)),
    ...(["box", "partly", "other"] as const).map((files) =>
      boxesView(PROJECTS, answer([], { projectOwners: ownersOf(PROJECTS, [files]) })),
    ),
    ...(["use", "build", "turn"] as const).map((waits) =>
      boxesView(PROJECTS, answer([box(NO_BOX)], updatesOf({ waiting: [{ name: NO_BOX, for: waits }] }))),
    ),
    boxesView(
      [
        { id: "a", rootPath: "/a/x", title: "A" },
        { id: "b", rootPath: "/b/x", title: "B" },
        { id: "c", rootPath: "/a b", title: "C" },
      ],
      answer([]),
    ),
  ];
  for (const view of views)
    for (const { said: own, rows } of view.sections)
      said.push(...own, ...rows.map((r) => ({ title: null, line: r.line })));
  const most = { total: MAX_BOXES, updated: MAX_BOXES, failed: MAX_BOXES, left: MAX_BOXES };
  const runs = UPDATE_RUN_PHASES.flatMap((phase) => [
    { ...updatesOf({ run: runOf({ ...most, phase, updating: 1, waiting: 0, endedAt: ENDED }) }) },
    { ...updatesOf({ run: runOf({ ...most, phase, updating: 0, waiting: 0, endedAt: ENDED }) }) },
  ]);
  for (const list of [...runs, { updates: null }]) said.push(boxesView([], answer([], list)).run!);
  assert.ok(said.length > 150, String(said.length));
  for (const { title, line } of said) {
    assert.ok((title ?? "").length <= 40, `${title}: ${title?.length}`);
    assert.ok(drawn(line).length <= 80, `${drawn(line)}: ${drawn(line).length}`);
    if (line.text) assert.equal(/\.$/.test(line.text), /[.!?] /.test(line.text), line.text);
  }
});

test("L27: a dialog of the Boxes tab says what happens in at most two sentences, and its title asks only before something is deleted", () => {
  const saved = groupDoc([["g1", "Clients"]]);
  const move = moveDialog(saved, { title: "Web shop", group: "box:web-shop" });
  const edit = editGroupsDialog(saved, drafted(saved, { gone: ["g1"] }));
  const asks = [clearGroupsDialog(), deleteDialog("web-shop", false, "")!, deleteDialog("web-shop", true, "")!];
  const tells = [
    setUpDialog("web-shop")!,
    setUpDialog("web-shop", "last")!,
    setUpDialog("web-shop", "unsure")!,
    updateDialog("web-shop", "unsure"),
    forceUpdateDialog("web-shop", { state: "failed" }, CHECKED, "unsure"),
    updateDialog(null, "unsure"),
    updateDialog("web-shop"),
    updateDialog("web-shop", "last"),
    forceUpdateDialog("web-shop", { state: "failed" }, CHECKED),
    forceUpdateDialog("web-shop", { state: "failed" }, CHECKED, "last"),
    updateDialog(null),
    updateDialog(null, "last"),
    BOX_TEXTS.settings.weeklyDialog,
    { title: BOX_TEXTS.languages.title, text: BOX_TEXTS.languages.what },
    createDialog("p-shop", keptHome("web-shop"), null),
    imageBuildDialog(false),
    imageBuildDialog(true),
    boxModeDialog("paseo.service"),
    forceDialog("stop", "web-shop")!,
    forceDialog("restart", "web-shop")!,
    giveDialog("web-shop", "p-shop")!,
    takeBackDialog("web-shop", "p-shop")!,
    otherDevicesDialog("Web shop", [27500]),
    { title: move.title, text: move.hint },
    { title: edit.title, text: edit.intro },
    { title: edit.title, text: edit.goes! },
    ...[memoryDialog(DEFAULT_BOX_SETTINGS, null, "web-shop", "Web shop")].map(({ title, text }) => ({ title, text })),
  ];
  for (const { title, text } of [...asks, ...tells]) {
    const count = text.match(/[.!?](?=\s|$)/g)?.length ?? 0;
    assert.ok(count >= 1 && count <= 2, `${count}: ${text}`);
    assert.equal(
      title.endsWith("?"),
      asks.some((d) => d.title === title),
      title,
    );
  }
});

test("B115: with the setup not readable, the image can still be built while it is missing: its step stays, judged from the box list as the daemon judges it", () => {
  const steps = (list: Known<BoxesResult>, sent = false) =>
    setupView({ state: "failed" }, list, sent ? SENT.build : undefined).steps.slice(1);
  const words = (list: Known<BoxesResult>, sent = false) =>
    steps(list, sent).map((s) => [s.title, s.line.state?.word ?? null, s.button?.does.kind, s.button?.disabled]);
  const missing = [["Build the box image", null, "build", false]];
  const building = [["Build the box image", "Building…", "build", true]];
  assert.deepEqual(words(listed(false)), missing);
  assert.deepEqual(words(listed(null)), missing);
  assert.deepEqual(words(listed(false, RUNNING)), building);
  assert.deepEqual(words(listed(false), true), building);
  // As the daemon's own line would show it.
  assert.deepEqual(steps(listed(false)), setupView(imageLine("yellow", "imageMissing"), listed(false)).steps);
  // There, or without a word on the image in the box list (or no box list), nothing is left to say of it.
  for (const list of [listed(true), LISTED, FAILED, READING]) assert.deepEqual(steps(list), []);
});

test("B52: outside box mode Create Box says first that the project's files go to the box, unless they are the box's or another user's; its button keeps its word while the box is made", () => {
  const shop = (projectOwners: BoxesResult["projectOwners"], patch: Partial<BoxesResult> = {}) =>
    row(boxesView(PROJECTS, answer([], { projectOwners, ...patch })), "Web shop");
  const give = { kind: "give", name: "web-shop", project: "p-shop" };
  const asks = { label: "Create Box…", act: give };
  assert.deepEqual(shop(ownersOf(PROJECTS, [])).button, asks);
  assert.deepEqual(shop(ownersOf(PROJECTS, ["partly"])).button, asks);
  // Not known is not said to be done: it asks all the same.
  assert.deepEqual(shop(ownersOf(PROJECTS, "unread")).button, asks);
  for (const projectOwners of [null, ownersOf(PROJECTS, ["box"]), ownersOf(PROJECTS, ["other"])]) {
    const { button } = shop(projectOwners);
    assert.deepEqual([button?.label, button?.act?.kind], ["Create Box", "send"], JSON.stringify(projectOwners));
  }
  const running = { action: "new", state: "running", endedAt: null } as const;
  const asked = job("web-shop", { ...running, asked: true });
  for (const [owners, made] of [
    ["yours", job("web-shop", running)],
    ["partly", asked],
    ["box", asked],
  ] as const) {
    const made1 = shop(ownersOf(PROJECTS, [owners]), { jobs: [made] });
    assert.deepEqual(made1.button, { label: "Create Box…", act: null }, owners);
    assert.equal(made1.line.text, null, `${owners}: nothing of the files while they change hands`);
  }
  assert.deepEqual(giveDialog("web-shop", "p-shop")?.request, { action: "new", name: "web-shop", project: "p-shop" });
});

test("B52: a project without a box whose files are not the user's says whose they are and offers Take Project Back; with its box the sheet says it, and Delete Box can take them back", () => {
  const says = { box: BOX_TEXTS.filesLine.box, partly: BOX_TEXTS.filesLine.partly, other: BOX_TEXTS.filesLine.other };
  for (const files of ["box", "partly", "other"] as const) {
    const none = row(boxesView(PROJECTS, answer([], { projectOwners: ownersOf(PROJECTS, [files]) })), "Web shop");
    assert.equal(none.line.text, says[files]);
    assert.deepEqual(
      boxShares(none).box.buttons,
      [{ label: "Take Project Back…", act: { kind: "takeBack", name: "web-shop", project: "p-shop" } }],
      files,
    );
  }
  const there = (projectOwners: BoxesResult["projectOwners"]) =>
    row(boxesView(PROJECTS, answer([box("web-shop")], { projectOwners })), "Web shop");
  const remove = (r: BoxRow) => r.buttons.find(({ label }) => label === "Delete Box…")?.act;
  const own = there(ownersOf(PROJECTS, ["box"]));
  assert.deepEqual(fact(own, "Project's files"), ["Belong to the box; you read only what everyone may read"]);
  assert.ok(!offers(own).some(([label]) => label === "Take Project Back…"), "its box goes first");
  assert.deepEqual(remove(own), { kind: "delete", name: "web-shop", back: { project: "p-shop" } });
  // In box mode, and where it is not known, the row says nothing of them; where it is not known, Delete Box does.
  for (const projectOwners of [null, ownersOf(PROJECTS, "unread")]) {
    assert.deepEqual(fact(there(projectOwners), "Project's files"), []);
    const back = projectOwners === null ? null : { project: null };
    assert.deepEqual(remove(there(projectOwners)), { kind: "delete", name: "web-shop", back });
    const none = row(boxesView(PROJECTS, answer([], { projectOwners })), "Web shop");
    assert.deepEqual([none.line.text, offers(none)], ["No box yet", []]);
  }
  assert.deepEqual(remove(there(ownersOf(PROJECTS, ["partly"]))), {
    kind: "delete",
    name: "web-shop",
    back: { project: "p-shop" },
  });
  // A box whose project Paseo doesn't list says it as well, outside box mode; the neutral box has no project.
  for (const [name, projectOwners, back] of [
    ["gone", ownersOf(PROJECTS, ["yours"]), { project: null }],
    ["gone", null, null],
  ] as const) {
    const view = boxesView(PROJECTS, answer([box(name)], { projectOwners }));
    assert.deepEqual(remove(row(view, name)), { kind: "delete", name, back }, name);
  }
  const maybe = deleteDialog("gone", false, "", { project: null, takes: true });
  assert.deepEqual(maybe?.back, { facts: [BOX_TEXTS.removeFilesMaybe], option: null });
  assert.deepEqual(maybe?.request, { action: "rm", name: "gone" });
  const plain = deleteDialog("web-shop", true, "web-shop", { project: "p-shop", takes: false });
  assert.deepEqual(plain?.back?.facts, [BOX_TEXTS.removeFiles]);
  assert.deepEqual(plain?.request, { action: "rm", name: "web-shop", data: true });
  const taken = deleteDialog("web-shop", false, "", { project: "p-shop", takes: true });
  assert.deepEqual(taken?.back?.facts, []);
  assert.deepEqual(taken?.request, { action: "rm", name: "web-shop", project: "p-shop" });
});

test("B52: what became of a take back is said with the way on: midway, after the box is gone, and where nothing changed", () => {
  const said = (patch: Partial<BoxJob>) =>
    row(
      boxesView(
        PROJECTS,
        answer([], { projectOwners: ownersOf(PROJECTS, ["partly"]), jobs: [job("web-shop", patch)] }),
      ),
      "Web shop",
    ).notices.map(({ tone, text }) => [tone, text]);
  const goOn = "Open its row and choose Take Project Back… to go on.";
  const midway = [
    [
      "danger",
      `Couldn't finish taking “web-shop” back: some of the project's files may still belong to the box. ${goOn}`,
    ],
  ];
  const refused = { state: "refused", reason: PODMAN_STEP_REFUSED.takeBack } as const;
  assert.deepEqual(said({ action: "takeBack", ...refused }), midway);
  assert.deepEqual(said({ action: "takeBack", state: "failed", reason: "timed out" }), midway);
  assert.deepEqual(said({ action: "rm", ...refused, back: "files" }), [
    ["danger", `“web-shop” is deleted, but some of the project's files may still belong to the box. ${goOn}`],
  ]);
  assert.match(said({ action: "rm", state: "refused", reason: PODMAN_STEP_REFUSED.rm, back: "box" })[0]![1]!, /delete/);
  for (const [reason, words] of [
    [BOX_STILL_THERE, /a box still has its files. Delete that box first/],
    [FILES_IN_CHANGE, /something still changes/],
    [FILES_OF_OTHERS, /another user of the computer.*Nothing was changed/],
  ] as const)
    assert.match(said({ action: "takeBack", state: "failed", reason })[0]![1]!, words);
});
