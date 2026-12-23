// What the Boxes tab shows and sends (client/boxes-view.ts, client/box-groups-dialogs.ts): invariants B9,
// B10, B17-B19, B24, B25, G5-G7 and examples.
import { clock } from "../client/clock";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import {
  boxesView,
  dialogShown,
  claudeProjectView,
  deleteDialog,
  imageBuildDialog,
  imageLine,
  newBoxCheck,
  NO_GROUPS_STATE,
  NO_TAB_STATE,
  openPreview,
  pollMs,
  refusalOf,
  setUpDialog,
  vaultView,
  type BoxRow,
  type BoxesView,
  type GroupsState,
  type TabState,
} from "../client/boxes-view";
import {
  addCheck,
  clearGroupsDialog,
  doneCheck,
  editGroupsDialog,
  moveCheck,
  moveDialog,
  writeGroups,
} from "../client/box-groups-dialogs";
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
import { NOT_CHECKED } from "../shared/claude-texts";
import {
  BOX_ACTIONS,
  BOX_JOB_FAILURES,
  BOX_JOB_STATES,
  boxActionPlan,
  NO_BOX,
  BOX_NAME_TAKEN,
  KEPT_WITHOUT_RECORD,
  OTHER_PROJECTS_DATA,
  PREVIEW_PORT_TAKEN,
  PODMAN_STEP_REFUSED,
  SHARED_HISTORY_NAME,
  type BoxJob,
} from "../shared/box-actions";
import { boxNameOf, BOX_NAME_MAX, BOX_NAME_PATTERN, MAX_BOXES, type Box } from "../shared/boxes";
import { IMAGE_BUILD_TIMEOUT_MS, IMAGE_JOB_FAILURES } from "../shared/box-image";
import type { BoxesResult, ProjectStatus, SetupResult } from "../shared/rpc";
import { linearOnLongList, underOnLongList } from "./linear-cost";
import { propertyOptions } from "./property";
import { BOX_MODE_BACK_URL, boxModeDialog, SETUP_GUIDE_URL, setupView } from "../client/setup-view";
import { boxesPart } from "../client/overview-view";
import {
  BOX_MODE_OFFERED,
  HARDENING_PAGE_URL,
  SETUP_ANCHORS,
  SETUP_LIGHT_WORDS,
  SETUP_SENTENCES,
  SETUP_TITLES,
  setupReport,
  SETUP_CLOSES_WORD,
  type SetupCheck,
  type SetupLine,
  type SetupReason,
} from "../shared/setup-checklist";
import { PLUGIN_VERSION, REPO_URL } from "../shared/plugin-version";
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

test("LW4: the tab's starter line: the Stage 1 boundary calm while agents start in boxes, none without a starter", () => {
  for (const available of [true, false]) {
    const line = (starter: BoxesResult["starter"]) =>
      boxesView(PROJECTS, answer([box("web-shop")], { available, starter }), NOW).starter;
    assert.deepEqual(line(true), BOX_TEXTS.starter);
    assert.equal(line(false), null);
  }
  assert.equal(boxesView(PROJECTS, READING, NOW).starter, null);
  assert.equal(boxesView(PROJECTS, FAILED, NOW).starter, null);
});

test("LW5: while agents start through the box starter, the tab's line says that a plugin with its own wrapper stops every open", () => {
  const line = boxesView(PROJECTS, answer([box("web-shop")], { starter: true }), NOW).starter;
  assert.ok(line?.hint.endsWith(BOX_TEXTS.otherWrapper));
  assert.match(BOX_TEXTS.otherWrapper, /another plugin .* its own wrapper/);
});

test("B10: without a box overview on the host: one calm note, no box data at any project", () => {
  for (const result of [answer([box("web-shop")], { available: false }), FAILED]) {
    const view = boxesView(PROJECTS, result, NOW);
    assert.equal(view.note, BOX_TEXTS.noOverview);
    assert.deepEqual(
      view.projects.map((r) => [r.key, r.title, r.name, r.state, r.hint, r.preview, r.main, r.notices]),
      [
        ["p-shop", "Web shop", null, null, null, null, null, []],
        ["p-notes", "Research notes", null, null, null, null, null, []],
      ],
    );
    // More keeps the project's own facts; nothing about a box, and nothing to do to one.
    assert.deepEqual(view.projects[0]!.more, {
      facts: [{ label: "Project folder", value: "/home/user/projects/web-shop" }],
      setUp: null,
      remove: null,
      sharedNote: null,
      setUpLine: null,
    });
    assert.deepEqual(view.others, []);
    assert.deepEqual([view.counts, view.updated, view.skipped, view.canCreate], [null, null, null, false]);
  }
  const loading = boxesView(PROJECTS, READING, NOW);
  assert.equal(loading.note, null);
  assert.equal(loading.canCreate, false);
});

test("the top line counts running and stopped boxes and says when the list was read, in the reader's clock", () => {
  const view = boxesView(
    PROJECTS,
    answer([
      box("a"),
      box("b", { state: "exited" }),
      box("c"),
      box("d", { state: "created" }),
      box("e", { state: "paused" }),
      box("f"),
    ]),
    NOW,
  );
  assert.equal(view.counts, "3 running · 3 stopped");
  assert.equal(view.updated, `Updated ${time(CHECKED)}`);
  assert.equal(
    boxesView(PROJECTS, answer([box("a", { state: "dead" }), box("b")]), NOW).counts,
    "1 running · 0 stopped · 1 not working",
  );
  assert.equal(boxesView(PROJECTS, answer([]), NOW).counts, "No boxes yet");
  assert.equal(boxesView(PROJECTS, answer([], { checkedAt: "not a time" }), NOW).updated, null);
  assert.equal(boxesView(PROJECTS, answer([]), NOW).canCreate, true);
});

test("entries of the list left out are counted in a quiet note; none, no note", () => {
  const note = (skipped: number) => boxesView(PROJECTS, answer([], { skipped }), NOW).skipped;
  assert.equal(note(0), null);
  assert.equal(note(1), "1 entry of the box list was not readable");
  assert.equal(note(3), "3 entries of the box list were not readable");
});

test("B154: a box without a network has a row notice that says to stop and start it, and Stop as its button", () => {
  const row = (noNetwork: boolean) =>
    boxesView(PROJECTS, answer([box("worker", noNetwork ? { noNetwork: true } : {})]), NOW).others[0]!;
  assert.deepEqual(row(true).state, { word: "No network", dot: "bad" });
  assert.deepEqual(
    row(true).notices.map(({ tone, text }) => [tone, text]),
    [["danger", BOX_TEXTS.noNetworkNotice("worker")]],
  );
  assert.equal(row(true).main?.label, BOX_TEXTS.stop);
  assert.deepEqual(row(false).state, { word: "Running", dot: "on" });
  assert.deepEqual(row(false).notices, []);
});

test("a row's state in plain words with a dot: Running, Stopped for every state but running and dead, Not working", () => {
  const state = (s: string) => boxesView(PROJECTS, answer([box("worker", { state: s })]), NOW).others[0]!.state;
  assert.deepEqual(state("running"), { word: "Running", dot: "on" });
  assert.deepEqual(state("dead"), { word: "Not working", dot: "bad" });
  for (const s of ["exited", "stopped", "created", "paused", "starting", "unknown", "constructor"]) {
    assert.deepEqual(state(s), { word: "Stopped", dot: "off" }, s);
  }
});

test("one main button: Start when stopped, Stop when running, Create Box for a project whose box is missing", () => {
  const view = boxesView(
    [...PROJECTS, { id: "p-docs", rootPath: "/home/user/projects/docs-site", title: "Docs site" }],
    answer([box("web-shop"), box("research-notes", { state: "exited" }), box("old-prototype", { state: "dead" })]),
    NOW,
  );
  const main = (title: string) => {
    const m = row(view, title).main;
    return m && [m.label, m.request];
  };
  assert.deepEqual(main("Web shop"), ["Stop", { action: "stop", name: "web-shop" }]);
  assert.deepEqual(main("Research notes"), ["Start", { action: "start", name: "research-notes" }]);
  // The project by its id: the built-in way makes the box for exactly this project's folder (B29).
  assert.deepEqual(main("Docs site"), ["Create Box", { action: "new", name: "docs-site", project: "p-docs" }]);
  assert.deepEqual(main("old-prototype"), ["Start", { action: "start", name: "old-prototype" }]);
  const docs = row(view, "Docs site");
  assert.deepEqual([docs.name, docs.state, docs.hint], ["docs-site", null, "No box yet"]);
});

test("B10: a project whose folder name is no box name, or is shared by two projects: no button, a plain hint", () => {
  const projects = [
    { id: "p-one", rootPath: "/srv/a/web-shop", title: "Shop A" },
    { id: "p-two", rootPath: "/srv/b/web-shop/", title: "Shop B" },
    { id: "p-odd", rootPath: "/srv/projects/My_Project", title: "Odd" },
  ];
  const view = boxesView(projects, answer([box("web-shop")]), NOW);
  assert.deepEqual(
    view.projects.map((r) => [r.title, r.name, r.state, r.hint, r.main]),
    [
      ["Shop A", null, null, "Two projects have this folder name, so no box is shown", null],
      ["Shop B", null, null, "Two projects have this folder name, so no box is shown", null],
      ["Odd", null, null, "Its folder name can't be a box name", null],
    ],
  );
  // Their More still has the project's facts; the shared name's box is listed apart.
  assert.deepEqual(view.projects[2]!.more.facts, [{ label: "Project folder", value: "/srv/projects/My_Project" }]);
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
    NOW,
  );
  assert.deepEqual(
    view.others.map((r) => [r.key, r.title, r.hint, r.state?.word, r.preview]),
    [
      ["box:worker", "worker", "Not used by a project", "Stopped", null],
      ["box:none", "Shared box", "Used by projects that have no box of their own", "Running", null],
      [
        "box:docs",
        "docs",
        "Not used by a project",
        "Running",
        { address: "https://docs.example.com/", base: DEFAULT_PREVIEW_BASE },
      ],
    ],
  );
  assert.deepEqual(row(view, "Web shop").hint, null);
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
  for (const preview of unsafe) {
    const view = boxesView(PROJECTS, answer([box("web-shop", { preview })]), NOW);
    assert.equal(view.projects[0]!.preview, null, preview);
    assert.deepEqual(
      view.projects[0]!.more.facts.filter((f) => f.label === "Preview address"),
      [],
      preview,
    );
  }
  const view = boxesView(PROJECTS, answer([box("web-shop", { preview: "HTTPS://Shop.Example.com/a" })]), NOW);
  assert.equal(view.projects[0]!.preview?.address, "https://shop.example.com/a");
  // A built-in box's preview: http on 127.0.0.1 at a preview port, shown and offered like any other.
  const local = boxesView(PROJECTS, answer([box("web-shop", { preview: "http://127.0.0.1:47100" })]), NOW);
  assert.deepEqual(local.projects[0]!.preview, { address: "http://127.0.0.1:47100/", base: DEFAULT_PREVIEW_BASE });
  assert.deepEqual(
    local.projects[0]!.more.facts.filter((f) => f.label === "Preview address").map((f) => f.value),
    ["http://127.0.0.1:47100/"],
  );
});

test("B9 B91: with a preview base the answer names, a built-in box's preview shows and opens only at that base", () => {
  const base = previewBase("http://server-a.example.com");
  assert.ok(base);
  const at = (preview: string) =>
    boxesView(PROJECTS, answer([box("web-shop", { preview })], { previewBase: base }), NOW).projects[0]!;
  const row = at("http://server-a.example.com:47100");
  assert.deepEqual(row.preview, { address: "http://server-a.example.com:47100/", base });
  assert.deepEqual(
    row.more.facts.filter((f) => f.label === "Preview address").map((f) => f.value),
    ["http://server-a.example.com:47100/"],
  );
  const opened: string[] = [];
  assert.equal(
    openPreview(row.preview, (url) => opened.push(url)),
    1,
  );
  assert.deepEqual(opened, ["http://server-a.example.com:47100/"]);
  // The loopback preview is no preview at another base, and another host none either.
  for (const other of ["http://127.0.0.1:47100/", "http://server-b.example.com:47100/"]) {
    assert.equal(at(other).preview, null, other);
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
  const stopped = boxesView(PROJECTS, answer([box("web-shop", { state: "exited", preview })]), NOW);
  assert.equal(stopped.projects[0]!.preview, null);
  const stopping = boxesView(
    PROJECTS,
    answer([box("web-shop", { preview })], { jobs: [job("web-shop", { state: "running", endedAt: null })] }),
    NOW,
  );
  assert.equal(stopping.projects[0]!.preview, null);
});

test("More: the facts a pro may want, then Set Up Again and Delete Box with the line that explains Set Up Again", () => {
  const view = boxesView(
    PROJECTS,
    answer([
      box("web-shop", { preview: "https://web-shop.example.com/" }),
      box("research-notes", { state: "exited", imageCurrent: false }),
    ]),
    NOW,
  );
  assert.deepEqual(row(view, "Web shop").more, {
    facts: [
      { label: "Project folder", value: "/home/user/projects/web-shop" },
      { label: "Box name", value: "web-shop" },
      { label: "Version", value: "Up to date" },
      { label: "Preview address", value: "https://web-shop.example.com/" },
      { label: "Reported state", value: "running" },
    ],
    setUp: { label: "Set Up Again…", disabled: false },
    remove: { label: "Delete Box…", disabled: false },
    sharedNote: null,
    setUpLine: `Set Up Again: ${BOX_TEXTS.setUpWhat}`,
  });
  assert.deepEqual(
    row(view, "Research notes").more.facts.map((f) => f.value),
    [
      "/home/user/projects/research-notes",
      "research-notes",
      "Update available: set the box up again to get it",
      "exited",
    ],
  );
});

test("B17: the shared box's More never offers Delete, but says why", () => {
  const view = boxesView(PROJECTS, answer([box(NO_BOX)]), NOW);
  const shared = row(view, "Shared box");
  assert.equal(shared.more.remove, null);
  assert.equal(shared.more.sharedNote, "The shared box can't be deleted: other projects need it.");
  assert.deepEqual(shared.more.setUp, { label: "Set Up Again…", disabled: false });
  assert.equal(deleteDialog(NO_BOX, false, ""), null);
  assert.equal(deleteDialog(NO_BOX, true, NO_BOX), null);
});

test("B19: while a job runs its row shows the job's word with a spinner, and nothing else can be started there", () => {
  // The row's state word stays in sentence case (it is not a label); the disabled button says the same in Title Case.
  const words: Array<[BoxJob["action"], string, string]> = [
    ["start", "Starting…", "Starting…"],
    ["stop", "Stopping…", "Stopping…"],
    ["renew", "Setting up…", "Setting Up…"],
    ["rm", "Deleting…", "Deleting…"],
    ["new", "Creating…", "Creating…"],
  ];
  for (const [action, word, label] of words) {
    const list = answer([box("web-shop")], {
      jobs: [job("web-shop", { action, state: "running", endedAt: null })],
    });
    const shop = row(boxesView(PROJECTS, list, NOW), "Web shop");
    assert.deepEqual(shop.state, { word, dot: "busy" }, action);
    assert.deepEqual(shop.main, { label, request: null }, action);
    assert.deepEqual([shop.more.setUp?.disabled, shop.more.remove?.disabled], [true, true], action);
    assert.deepEqual(shop.notices, [], action);
  }
  // Creating a project's missing box.
  const creating = boxesView(
    PROJECTS,
    answer([], { jobs: [job("web-shop", { action: "new", state: "running", endedAt: null })] }),
    NOW,
  );
  assert.deepEqual(
    [row(creating, "Web shop").state, row(creating, "Web shop").hint],
    [{ word: "Creating…", dot: "busy" }, null],
  );
});

test("B19: a job still reads as under way until a list read that began after it ended; then its outcome shows", () => {
  const ended = NOW - 5_000;
  const stale = answer([box("web-shop")], {
    checkedAt: iso(ended - 1),
    jobs: [job("web-shop", { state: "done", endedAt: iso(ended) })],
  });
  assert.deepEqual(row(boxesView(PROJECTS, stale, NOW), "Web shop").state, { word: "Stopping…", dot: "busy" });
  const failedStale = answer([box("web-shop")], {
    checkedAt: iso(ended),
    jobs: [job("web-shop", { state: "failed", reason: "timed out", endedAt: iso(ended) })],
  });
  assert.deepEqual(row(boxesView(PROJECTS, failedStale, NOW), "Web shop").notices, []);
  const fresh = answer([box("web-shop", { state: "exited" })], {
    checkedAt: iso(ended + 1),
    jobs: [job("web-shop", { endedAt: iso(ended) })],
  });
  const shop = row(boxesView(PROJECTS, fresh, NOW), "Web shop");
  assert.deepEqual([shop.state, shop.main?.label, shop.notices], [{ word: "Stopped", dot: "off" }, "Start", []]);
});

test("B19: the list is read every 2 seconds while a job runs, has ended after the list was read, or was sent; else every minute", () => {
  assert.equal(pollMs(READING, NO_TAB_STATE), 60_000);
  assert.equal(pollMs(FAILED, NO_TAB_STATE), 60_000);
  assert.equal(pollMs(answer([], { jobs: [job("web-shop")] }), NO_TAB_STATE), 60_000);
  assert.equal(
    pollMs(answer([], { jobs: [job("web-shop", { state: "running", endedAt: null })] }), NO_TAB_STATE),
    2_000,
  );
  assert.equal(pollMs(answer([], { jobs: [job("web-shop", { endedAt: iso(CHECKED) })] }), NO_TAB_STATE), 2_000);
  assert.equal(pollMs(answer([]), tab({ pending: new Map([["web-shop", "stop"]]) })), 2_000);
  assert.equal(
    boxesView(PROJECTS, answer([], { jobs: [job("web-shop", { state: "running", endedAt: null })] }), NOW).pollMs,
    2_000,
  );
});

test("an action sent but not in the answer yet reads as under way at once", () => {
  const view = boxesView(PROJECTS, answer([box("web-shop")]), NOW, tab({ pending: new Map([["web-shop", "stop"]]) }));
  const shop = row(view, "Web shop");
  assert.deepEqual([shop.state, shop.main?.request], [{ word: "Stopping…", dot: "busy" }, null]);
});

test("B19: a finished job's outcome as one sentence under its row; Details only for a failure, with the fixed reason", () => {
  const outcome = (patch: Partial<BoxJob>) =>
    row(
      boxesView(
        PROJECTS,
        answer([box("web-shop"), box("research-notes")], { jobs: [job("research-notes", patch)] }),
        NOW,
      ),
      "Research notes",
    ).notices;
  assert.deepEqual(
    outcome({ action: "stop", state: "inUse" }).map((n) => [n.tone, n.text, n.details]),
    [
      [
        "warning",
        "“research-notes” is still in use: a chat or terminal is open in it. Close it, then try again.",
        null,
      ],
    ],
  );
  assert.deepEqual(
    outcome({ action: "renew", state: "refused" }).map((n) => [n.tone, n.text, n.details]),
    [
      [
        "danger",
        "Couldn't set up “research-notes”. Try again; if it keeps failing, ask whoever set up this computer.",
        null,
      ],
    ],
  );
  // B150: a refused job names the step of Podman, as a failed one names its reason.
  assert.deepEqual(
    outcome({ action: "new", state: "refused", reason: PODMAN_STEP_REFUSED.run }).map((n) => [
      n.tone,
      n.text,
      n.details,
    ]),
    [
      [
        "danger",
        "Couldn't create “research-notes”. Try again; if it keeps failing, ask whoever set up this computer.",
        PODMAN_STEP_REFUSED.run,
      ],
    ],
  );
  assert.deepEqual(
    outcome({ action: "rm", data: true, state: "failed", reason: "timed out" }).map((n) => [n.tone, n.text, n.details]),
    [
      [
        "danger",
        "Couldn't delete “research-notes”. Try again; if it keeps failing, ask whoever set up this computer.",
        "timed out",
      ],
    ],
  );
  // A kept home of another project's box: says why and what to do, no Details.
  assert.deepEqual(
    outcome({ action: "new", state: "failed", reason: OTHER_PROJECTS_DATA }).map((n) => [n.tone, n.text, n.details]),
    [
      [
        "danger",
        "Couldn't create “research-notes”: files and chats of an earlier box of this name are still kept, and they are not this project's, or that can't be told. They stay where they are. Rename this project's folder, or ask whoever set up this computer to remove that box's files and chats.",
        null,
      ],
    ],
  );
  // B168: a home no record gives to a project, a container of the name there, the preview port in use: each says what
  // to do, no Details.
  const said = (patch: Partial<BoxJob>) =>
    outcome({ state: "failed", ...patch }).map((n) => [n.tone, n.text, n.details]);
  assert.deepEqual(said({ action: "new", reason: KEPT_WITHOUT_RECORD }), [
    [
      "danger",
      "Couldn't create “research-notes”: files and chats of an earlier box of this name are still there, and nothing says which project they belong to. Ask whoever set up this computer to rename the folder “research-notes” among the box homes to “research-notes.old”, then choose Create Box. The old chats stay in the renamed folder.",
      null,
    ],
  ]);
  assert.deepEqual(said({ action: "new", reason: BOX_NAME_TAKEN }), [
    [
      "danger",
      "Couldn't create “research-notes”: a box of this name is there already. Delete it (under More) without its chats, then choose Create Box.",
      null,
    ],
  ]);
  assert.deepEqual(said({ action: "renew", reason: PREVIEW_PORT_TAKEN, port: 47102 }), [
    [
      "danger",
      "Couldn't set up “research-notes”: another program or box uses its preview port 47102. Stop that one, then try again.",
      null,
    ],
  ]);
  // A project folder Claude names as another box's: says why and what to do, no Details.
  assert.deepEqual(
    outcome({ action: "new", state: "failed", reason: SHARED_HISTORY_NAME }).map((n) => [n.tone, n.text, n.details]),
    [
      [
        "danger",
        "Couldn't create “research-notes”: Claude would keep this project's chats under the same name as those of another box's project folder, so each would see the other's. Rename this project's folder.",
        null,
      ],
    ],
  );
  for (const action of BOX_ACTIONS) assert.deepEqual(outcome({ action, state: "done" }), [], action);
});

test("after a new box is made: what to do next, only when no project uses it yet", () => {
  const made = (name: string) =>
    boxesView(PROJECTS, answer([box(name)], { jobs: [job(name, { action: "new" })] }), NOW);
  assert.deepEqual(
    row(made("web-tools"), "web-tools").notices.map((n) => [n.tone, n.text]),
    [
      [
        "success",
        "“web-tools” is ready. Next: add its folder as a project in Paseo, then choose its services in the Agent Vault tab.",
      ],
    ],
  );
  assert.deepEqual(row(made("web-shop"), "Web shop").notices, []);
});

test("a box the answer names as mounting old attachment folders says on its row to set it up again; none while a job runs", () => {
  const view = boxesView(PROJECTS, answer([box("web-shop"), box("web-tools")], { attachmentsOld: ["web-shop"] }), NOW);
  assert.deepEqual(
    row(view, "Web shop").notices.map((n) => [n.tone, n.text, n.details]),
    [["warning", "Files attached in the app don't reach “web-shop”. Set it up again (under More) to fix this.", null]],
  );
  assert.deepEqual(row(view, "web-tools").notices, []);
  const busy = boxesView(
    PROJECTS,
    answer([box("web-shop")], {
      attachmentsOld: ["web-shop"],
      jobs: [job("web-shop", { state: "running", endedAt: null })],
    }),
    NOW,
  );
  assert.deepEqual(row(busy, "Web shop").notices, []);
});

test("a notice closed with ✕ stays closed; the box's next job brings its own", () => {
  const first = job("web-shop", { state: "inUse" });
  const view = boxesView(PROJECTS, answer([box("web-shop")], { jobs: [first] }), NOW);
  const [notice] = row(view, "Web shop").notices;
  assert.ok(notice);
  const closed = tab({ dismissed: new Set([notice.key]) });
  assert.deepEqual(
    row(boxesView(PROJECTS, answer([box("web-shop")], { jobs: [first] }), NOW, closed), "Web shop").notices,
    [],
  );
  const next = job("web-shop", { state: "inUse", startedAt: iso(CHECKED - 5_000), endedAt: iso(CHECKED - 2_000) });
  assert.equal(
    row(boxesView(PROJECTS, answer([box("web-shop")], { jobs: [next] }), NOW, closed), "Web shop").notices.length,
    1,
  );
});

test("a refused call says in one sentence why, on its row, until closed", () => {
  const cases: Array<[Parameters<typeof refusalOf>[0], string, string | null]> = [
    [{ ok: false, reason: "busy" }, "“web-shop” is busy with something else. Wait a moment, then try again.", null],
    [{ ok: false, reason: "full" }, "Too many boxes are changing right now. Wait a moment, then try again.", null],
    // Not seen through the call: once the stop has begun the call is rejected before the handler runs.
    [{ ok: false, reason: "stopping" }, "That didn't work. Refresh and try again.", null],
    [new Error("The plugin stopped"), "That didn't work. Refresh and try again.", "The plugin stopped"],
    [{ ok: false, reason: "invalid" }, "That didn't work. Refresh and try again.", null],
    [
      { ok: false, reason: "noProject" },
      "Here a box is made only for a project: add its folder as a project in Paseo, then choose Create Box in the project's row.",
      null,
    ],
    [new Error("socket closed"), "That didn't work. Refresh and try again.", "socket closed"],
  ];
  for (const [result, text, details] of cases) {
    const refusal = refusalOf(result, 7);
    assert.ok(refusal);
    const view = boxesView(
      PROJECTS,
      answer([box("web-shop")]),
      NOW,
      tab({ refusals: new Map([["web-shop", refusal]]) }),
    );
    const notices = row(view, "Web shop").notices;
    assert.deepEqual(
      notices.map((n) => [n.tone, n.text, n.details]),
      [["danger", text, details]],
    );
    const closed = tab({ refusals: new Map([["web-shop", refusal]]), dismissed: new Set([notices[0]!.key]) });
    assert.deepEqual(row(boxesView(PROJECTS, answer([box("web-shop")]), NOW, closed), "Web shop").notices, []);
  }
  assert.equal(refusalOf({ ok: true }, 8), null);
});

test("a job or a refusal for a name no row shows gets a row of its own among the other boxes, until its notice is closed", () => {
  const creating = boxesView(
    PROJECTS,
    answer([], { jobs: [job("web-tools", { action: "new", state: "running", endedAt: null })] }),
    NOW,
  );
  assert.deepEqual(
    creating.others.map((r) => [r.key, r.title, r.state, r.main?.label, r.more.setUp, r.more.remove]),
    [["box:web-tools", "web-tools", { word: "Creating…", dot: "busy" }, "Creating…", null, null]],
  );
  const failedJob = answer([], { jobs: [job("web-tools", { action: "new", state: "failed", reason: "timed out" })] });
  const [only] = boxesView(PROJECTS, failedJob, NOW).others;
  assert.deepEqual(
    [only?.title, only?.state, only?.main, only?.notices.map((n) => n.details)],
    ["web-tools", null, null, ["timed out"]],
  );
  const closed = tab({ dismissed: new Set(only!.notices.map((n) => n.key)) });
  assert.deepEqual(boxesView(PROJECTS, failedJob, NOW, closed).others, []);
  const refused = boxesView(
    PROJECTS,
    answer([]),
    NOW,
    tab({ refusals: new Map([["web-tools", refusalOf({ ok: false, reason: "busy" }, 1)!]]) }),
  );
  assert.deepEqual(
    refused.others.map((r) => [r.title, r.notices.length]),
    [["web-tools", 1]],
  );
  // A deleted box whose job is done leaves no row behind.
  assert.deepEqual(boxesView(PROJECTS, answer([], { jobs: [job("old-prototype", { action: "rm" })] }), NOW).others, []);
});

test("the dialogs: Set Up Again and Delete, with the option as the only way to data", () => {
  assert.deepEqual(setUpDialog("web-shop"), {
    title: "Set Up “web-shop” Again?",
    text: BOX_TEXTS.setUpWhat,
    confirm: "Set Up Again",
    request: { action: "renew", name: "web-shop" },
  });
  assert.equal(setUpDialog(NO_BOX)?.title, "Set Up “Shared box” Again?");
  assert.deepEqual(deleteDialog("web-shop", false, ""), {
    title: "Delete “web-shop”?",
    text: "The box is removed. Your files and chats stay, and opening the project in Paseo sets the box up again.",
    option: "Also delete the box's chats and settings",
    optionHint: "This can't be undone. The project folder and its files stay as they are.",
    typeName: null,
    confirm: "Delete Box",
    request: { action: "rm", name: "web-shop" },
  });
  const all = deleteDialog("web-shop", true, "web-shop");
  assert.deepEqual(
    [all?.confirm, all?.request],
    ["Delete Box and Chats", { action: "rm", name: "web-shop", data: true }],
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

const MEMORY_OPTIONS = [
  { label: "4 GB", value: "4g" },
  { label: "6 GB (Standard)", value: "6g" },
  { label: "8 GB", value: "8g" },
  { label: "10 GB", value: "10g" },
];

test("New Box: the name is checked while typing with the daemon's rule; not none, not taken; says which project will use it", () => {
  const list = answer([box("web-shop"), box(NO_BOX)], {
    jobs: [job("web-tools", { action: "new", state: "running", endedAt: null })],
  });
  const projects = [
    ...PROJECTS,
    { id: "p-a", rootPath: "/srv/a/docs-site", title: "Docs A" },
    { id: "p-b", rootPath: "/srv/b/docs-site", title: "Docs B" },
  ];
  const check = (value: string) => {
    const c = newBoxCheck(value, projects, list, NO_TAB_STATE);
    return [c.message, c.error, c.request];
  };
  const rule = BOX_TEXTS.nameRule;
  assert.deepEqual(check(""), [rule, false, null]);
  for (const bad of ["Web-Shop", "-shop", "web shop", "web_shop", "a".repeat(64), "web-shop/x", " web-shop"]) {
    assert.deepEqual(check(bad), [rule, true, null], bad);
  }
  assert.deepEqual(check("none"), ["“none” is the name of the shared box. Choose another name.", true, null]);
  assert.deepEqual(check("web-shop"), ["There is already a box named “web-shop”.", true, null]);
  assert.deepEqual(check("web-tools"), ["There is already a box named “web-tools”.", true, null]);
  assert.deepEqual(check("research-notes"), [
    "“Research notes” will use this box.",
    false,
    { action: "new", name: "research-notes" },
  ]);
  assert.deepEqual(check("docs-site"), [
    "Two projects have this folder name, so neither will use this box.",
    false,
    { action: "new", name: "docs-site" },
  ]);
  assert.deepEqual(check("a".repeat(63)), [
    "No project uses this name yet.",
    false,
    { action: "new", name: "a".repeat(63) },
  ]);
  // The rule says the pattern's longest name, the one the daemon takes.
  assert.ok(rule.includes(`up to ${BOX_NAME_MAX} characters`), rule);
  assert.ok(BOX_NAME_PATTERN.test("a".repeat(BOX_NAME_MAX)) && !BOX_NAME_PATTERN.test("a".repeat(BOX_NAME_MAX + 1)));
  // A name sent a moment ago counts as taken too.
  assert.equal(newBoxCheck("blog", projects, list, tab({ pending: new Map([["blog", "new"]]) })).error, true);
});

test("the delete dialog is drawn anew for each box, so its option never carries over to another box", () => {
  const screen = readFileSync(join(import.meta.dirname, "..", "client", "boxes-screen.tsx"), "utf8");
  const uses = screen.match(/<DeleteModal\b[^]*?\/>/g) ?? [];
  assert.equal(uses.length, 1);
  assert.match(uses[0]!, /\bkey=\{dialog\.name\}/);
  assert.match(uses[0]!, /\bname=\{dialog\.name\}/);
});

/** Everything the tab can send from a view: main buttons, the dialogs behind More, New Box. */
function requestsOf(
  view: BoxesView,
  names: readonly string[],
  projects: typeof PROJECTS,
  result: Known<BoxesResult>,
  state: TabState,
) {
  const out: Array<{ request: object; from: string }> = [];
  for (const r of [...view.projects, ...view.others]) {
    if (r.main?.request) out.push({ request: r.main.request, from: "main" });
    if (r.more.setUp && r.name !== null) {
      const d = setUpDialog(r.name);
      assert.ok(d, `Set Up Again offered for ${r.name} without a dialog`);
      out.push({ request: d.request, from: "setUp" });
    }
    if (r.more.remove && r.name !== null) {
      for (const data of [false, true]) {
        const d = deleteDialog(r.name, data, data ? r.name : "");
        assert.ok(d?.request, `Delete offered for ${r.name} without a dialog or its request`);
        out.push({ request: d.request, from: data ? "delete with data" : "delete" });
      }
    }
  }
  for (const name of names) {
    const c = newBoxCheck(name, projects, result, state);
    if (c.request) out.push({ request: c.request, from: "new" });
  }
  return out;
}

const NAMES = ["web-shop", "research-notes", "billing-api", NO_BOX, "docs", "a-b-1"];
const anyName = fc.oneof(fc.constantFrom(...NAMES), fc.string({ maxLength: 8 }));
const anyBox = fc.record({
  name: anyName,
  state: fc.constantFrom("running", "exited", "dead", "created", "paused"),
  imageCurrent: fc.boolean(),
  preview: fc.constantFrom(null, "https://x.example.com/", "javascript:alert(1)"),
});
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
  dismissed: fc.constant(new Set<string>()),
});
const params = propertyOptions({ seed: 20261213, numRuns: 300 });

test("a box on an old image shows the Update pill in its row, not only under More, which offers Set Up Again; a box up to date shows none", () => {
  const view = boxesView(
    PROJECTS,
    answer([box("web-shop"), box("research-notes", { state: "exited", imageCurrent: false })]),
    NOW,
  );
  assert.equal(row(view, "Research notes").update, BOX_TEXTS.updatePill);
  assert.equal(row(view, "Research notes").more.setUp?.label, BOX_TEXTS.setUp);
  assert.equal(row(view, "Web shop").update, null);
  const other = boxesView([], answer([box("spare", { imageCurrent: false })]), NOW).others[0]!;
  assert.equal(other.update, BOX_TEXTS.updatePill);
  for (const unread of [READING, FAILED])
    assert.deepEqual(
      boxesView(PROJECTS, unread, NOW).projects.map((r) => r.update),
      [null, null],
    );
});

test("one image state per box: its row's Update pill and the Version fact under More say the same, for every box, job and action sent", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      (projects, boxes, jobs, state) => {
        const view = boxesView(projects, answer(boxes as Box[], { jobs: jobs as BoxJob[] }), NOW, state);
        for (const r of [...view.projects, ...view.others]) {
          const version = r.more.facts.find((f) => f.label === BOX_TEXTS.facts.version)?.value ?? null;
          if (version === null) assert.equal(r.update, null, r.key);
          else assert.equal(r.update !== null, version === BOX_TEXTS.updateAvailable, r.key);
        }
      },
    ),
    params,
  );
});

test("B17: every request the tab can send is one the daemon runs: {action, name}, rm with data only from the delete option; never rm of none", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      fc.array(anyName, { maxLength: 4 }),
      (projects, boxes, jobs, state, typed) => {
        const result = answer(boxes as Box[], { jobs: jobs as BoxJob[] });
        const view = boxesView(projects, result, NOW, state);
        for (const { request, from } of requestsOf(view, [...NAMES, ...typed], projects, result, state)) {
          const plan = boxActionPlan(request);
          assert.ok(plan.ok, `${from}: ${JSON.stringify(request)}`);
          assert.ok(Object.isFrozen(request), from);
          const keys = Object.keys(request).sort().join(",");
          // Create Box in a project's row also names that project, by its id (B29); New Box names none.
          const create = from === "main" && plan.action === "new";
          const expected = create
            ? "action,name,project"
            : from === "delete with data"
              ? "action,data,name"
              : "action,name";
          assert.equal(keys, expected, `${from}: ${keys}`);
          if (create) {
            const project = projects.find((p) => p.id === (request as { project: string }).project);
            assert.ok(project && boxNameOf(project.rootPath) === plan.name, `Create Box for ${plan.name}`);
          }
          assert.ok(!(plan.action === "rm" && plan.name === NO_BOX), from);
        }
        for (const r of [...view.projects, ...view.others]) {
          if (r.name === NO_BOX) assert.equal(r.more.remove, null);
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
  untrusted: false,
  ...patch,
});

test("a project's Agent Vault services: what is assigned, how many a new session gets, what is no longer granted", () => {
  assert.deepEqual(vaultView(undefined, null), { line: "Checking…", dropped: null });
  assert.deepEqual(vaultView(undefined, "offline"), {
    line: "Cannot ask the plugin for the services: offline",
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
  assert.equal(
    own?.kind === "account" && [own.title, own.how, own.pill.word].join(" | "),
    "private | Chosen for this project | Running low",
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
  assert.equal(view?.kind === "account" && view.notice?.text, NOT_CHECKED);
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

// ---- Own groups --------------------------------------------------------------------------------

/** The groups as the tab has them: read, still being read, or not readable (invalid when `clear` is given). */
const groups = (
  saved: BoxGroups | "reading" | "failed",
  collapsed: string[] = [],
  clear: ResetOffer | null = null,
): GroupsState => ({
  saved: typeof saved === "string" ? { state: saved } : { state: "read", value: saved },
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
/** Each section: title, count, collapsed, row titles, and what it says when it has no rows. */
const sectionsOf = (view: BoxesView) =>
  view.sections.map((s) => [
    s.title,
    s.count,
    s.collapsed,
    s.rows.map((r) => r.title),
    s.rows.length === 0 ? (s.empty?.label ?? null) : null,
  ]);
const GROUPED_PROJECTS = [
  ...PROJECTS,
  { id: "p-one", rootPath: "/srv/a/billing", title: "Billing A" },
  { id: "p-two", rootPath: "/srv/b/billing", title: "Billing B" },
  { id: "p-odd", rootPath: "/srv/projects/My_Project", title: "Odd" },
];

test("without groups the tab has its two sections as before, and offers New Group and Move to Group", () => {
  const view = boxesView(PROJECTS, answer([box("web-shop"), box("worker")]), NOW, NO_TAB_STATE, groups(EMPTY_GROUPS));
  assert.deepEqual(sectionsOf(view), [
    ["Projects", null, false, ["Web shop", "Research notes"], null],
    ["Other boxes", null, false, ["worker"], null],
  ]);
  assert.deepEqual(
    view.sections.map((s) => s.id),
    [null, null],
  );
  assert.equal(view.groupsButton, "New Group…");
  assert.equal(view.groupsNotice, null);
  assert.deepEqual(sectionsOf(boxesView([], answer([]), NOW, NO_TAB_STATE, groups(EMPTY_GROUPS))), [
    ["Projects", null, false, [], "No projects on this host yet"],
  ]);
  assert.deepEqual(
    [...view.projects, ...view.others].map((r) => r.move),
    ["Move to Group…", "Move to Group…", "Move to Group…"],
  );
  // No other boxes: no section for them. While the groups load: no group button, no Move.
  const loading = boxesView(PROJECTS, answer([box("web-shop")]), NOW);
  assert.deepEqual(
    sectionsOf(loading).map((s) => s[0]),
    ["Projects"],
  );
  assert.equal(loading.groupsButton, null);
  assert.deepEqual(
    loading.projects.map((r) => r.move),
    [null, null],
  );
});

test("G5: a row's group key: box:NAME for a row with a box name, project:ID for a project without one", () => {
  const view = boxesView(
    GROUPED_PROJECTS,
    answer([box("web-shop"), box(NO_BOX), box("worker")], {
      jobs: [job("web-tools", { action: "new", state: "running", endedAt: null })],
    }),
    NOW,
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
  const off = boxesView(GROUPED_PROJECTS, FAILED, NOW, NO_TAB_STATE, groups(EMPTY_GROUPS));
  assert.deepEqual(
    off.projects.map((r) => r.group),
    ["box:web-shop", "box:research-notes", "project:p-one", "project:p-two", "project:p-odd"],
  );
  // A project ID a key cannot hold gives no key and no Move.
  const odd = boxesView(
    [{ id: "a b", rootPath: "/srv/My_Project", title: "Odd" }],
    answer([]),
    NOW,
    NO_TAB_STATE,
    groups(EMPTY_GROUPS),
  );
  assert.deepEqual([odd.projects[0]!.group, odd.projects[0]!.move], [null, null]);
});

test("with groups: a section per group in the order made, with its count, then Other; an empty group says how to fill it", () => {
  const saved = groupDoc(
    [
      ["g1", "Clients"],
      ["g2", "Personal"],
      ["g3", "Archive"],
    ],
    { "box:research-notes": "g1", "box:worker": "g1", "project:p-odd": "g2", "box:gone": "g2", "box:web-shop": "g9" },
  );
  const view = boxesView(
    GROUPED_PROJECTS,
    answer([box("web-shop"), box("worker")]),
    NOW,
    NO_TAB_STATE,
    groups(saved, ["g2"]),
  );
  assert.deepEqual(sectionsOf(view), [
    ["Clients", 2, false, ["Research notes", "worker"], null],
    // A membership whose row is gone is kept but not shown.
    ["Personal", 1, true, ["Odd"], null],
    ["Archive", 0, false, [], "Empty. Pick this group for a box to put it here."],
    // A membership to a group that is gone is ignored.
    ["Other", 3, false, ["Web shop", "Billing A", "Billing B"], null],
  ]);
  assert.deepEqual(
    view.sections.map((s) => s.id),
    ["g1", "g2", "g3", "other"],
  );
  assert.equal(view.groupsButton, "Edit Groups…");
  assert.deepEqual([row(view, "worker").move, row(view, "Web shop").move], ["Group: Clients…", "Move to Group…"]);
  // Nothing in no group: no Other.
  const all = groupDoc([["g1", "Clients"]], { "box:web-shop": "g1", "box:research-notes": "g1" });
  assert.deepEqual(
    sectionsOf(boxesView(PROJECTS, answer([]), NOW, NO_TAB_STATE, groups(all))).map((s) => s[0]),
    ["Clients"],
  );
});

test("G6: saved groups that cannot be read show as no groups with one plain notice; the one way out is to clear them", () => {
  // Invalid groups: the screen has no groups and an offer to clear them.
  const view = boxesView(PROJECTS, answer([box("worker")]), NOW, NO_TAB_STATE, groups("failed", ["g1"], CLEAR_OFFER));
  assert.deepEqual(
    sectionsOf(view).map((s) => s[0]),
    ["Projects", "Other boxes"],
  );
  assert.deepEqual(view.groupsNotice, {
    text: "The saved groups can't be read, so the list shows no groups.",
    clear: "Clear Groups…",
  });
  assert.equal(view.groupsButton, null);
  assert.deepEqual(
    [...view.projects, ...view.others].map((r) => r.move),
    [null, null, null],
  );
  // Also without a box overview.
  assert.deepEqual(
    boxesView(PROJECTS, FAILED, NOW, NO_TAB_STATE, groups("failed", [], CLEAR_OFFER)).groupsNotice,
    view.groupsNotice,
  );
  // Clearing asks first, in one sentence; the screen then resets the document, which reads as no groups.
  assert.deepEqual(clearGroupsDialog(), {
    title: "Clear Groups",
    text: "The saved groups can't be read. Start with no groups? The boxes themselves don't change.",
    confirm: "Clear Groups",
  });
  assert.deepEqual(boxGroupsSchema.parse({}), EMPTY_GROUPS);
  // Readable groups: no notice; groups that load: none either. Clear Groups comes from the offer alone.
  assert.equal(boxesView(PROJECTS, answer([]), NOW, NO_TAB_STATE, groups(EMPTY_GROUPS)).groupsNotice, null);
  assert.equal(boxesView(PROJECTS, answer([]), NOW, NO_TAB_STATE, groups("reading")).groupsNotice, null);
});

test("G6: the Clear Groups dialog is dropped once its offer is gone (cleared, read again or written by another app), so it never reopens unasked; other dialogs stay", () => {
  const clear = { kind: "clearGroups" } as const;
  const edit = { kind: "groups" } as const;
  assert.equal(dialogShown(clear, CLEAR_OFFER), clear);
  assert.equal(dialogShown(clear, null), null);
  assert.equal(dialogShown(edit, null), edit);
  assert.equal(dialogShown(edit, CLEAR_OFFER), edit);
  assert.equal(dialogShown(null, CLEAR_OFFER), null);
});

test("G6: saved groups whose read failed (not invalid) show as no groups with one notice that offers to read them again, never to clear them", () => {
  const view = boxesView(PROJECTS, answer([box("worker")]), NOW, NO_TAB_STATE, groups("failed", ["g1"]));
  assert.deepEqual(
    sectionsOf(view).map((s) => s[0]),
    ["Projects", "Other boxes"],
  );
  assert.deepEqual(view.groupsNotice, {
    text: "The saved groups couldn't be read just now, so the list shows no groups.",
    reload: "Reload",
  });
  assert.equal(view.groupsButton, null);
  assert.deepEqual(
    [...view.projects, ...view.others].map((r) => r.move),
    [null, null, null],
  );
  assert.deepEqual(boxesView(PROJECTS, FAILED, NOW, NO_TAB_STATE, groups("failed")).groupsNotice, view.groupsNotice);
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

test("G5: with or without groups, every row the tab has is shown in exactly one section", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyGroups,
      (projects, boxes, jobs, state, g) => {
        for (const result of [answer(boxes as Box[], { jobs: jobs as BoxJob[] }), FAILED]) {
          const view = boxesView(projects, result, NOW, state, g);
          const inSections = view.sections.flatMap((s) => s.rows);
          assert.deepEqual(new Set(inSections), new Set([...view.projects, ...view.others]));
          assert.equal(inSections.length, view.projects.length + view.others.length);
          const saved = g.saved.state === "read" ? g.saved.value : null;
          if (saved === null || saved.groups.length === 0) {
            assert.deepEqual(
              view.sections.map((s) => s.id),
              view.others.length > 0 ? [null, null] : [null],
            );
          } else {
            for (const s of view.sections) {
              for (const r of s.rows) {
                const member: string | undefined = r.group === null ? undefined : saved.memberOf[r.group];
                assert.equal(
                  s.id,
                  member !== undefined && saved.groups.some((x) => x.id === member) ? member : "other",
                );
              }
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
        const plain = requestsOf(boxesView(projects, result, NOW, state), NAMES, projects, result, state);
        const grouped = requestsOf(boxesView(projects, result, NOW, state, g), NAMES, projects, result, state);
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
  assert.equal(dialog.title, "Group of “Web shop”");
  assert.deepEqual(dialog.choices, [
    { id: "g1", label: "Clients" },
    { id: "g2", label: "Personal" },
    { id: null, label: "No group" },
  ]);
  assert.equal(dialog.current, "g2");
  assert.equal(dialog.newChoice, "New group:");
  assert.equal(dialog.hint, "Groups only sort this list. The box itself doesn't change.");
  assert.equal(dialog.confirm, "Move");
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

test("F24: no hint or intro of a groups dialog or the New Box dialog repeats its placeholder's example", () => {
  const saved = groupDoc([["g1", "Clients"]]);
  const example = (placeholder: string) => placeholder.replace(/^e\.g\. /, "");
  const move = moveDialog(saved, { title: "Web shop", group: "box:web-shop" });
  const dialogs: Array<[string, string[]]> = [
    [move.newPlaceholder, [move.hint, move.newChoice]],
    ...[EMPTY_GROUPS, saved].map((doc): [string, string[]] => {
      const edit = editGroupsDialog(doc);
      return [edit.addPlaceholder, [edit.intro, edit.deleteHint ?? ""]];
    }),
    [BOX_TEXTS.namePlaceholder, [BOX_TEXTS.newWhat, newBoxCheck("", PROJECTS, answer([]), NO_TAB_STATE).message]],
  ];
  for (const [placeholder, texts] of dialogs) {
    assert.match(placeholder, /^e\.g\. /);
    for (const text of texts) assert.ok(!text.includes(example(placeholder)), `${text} repeats ${placeholder}`);
  }
});

test("Edit Groups: names to change, Delete per group, a field to add one, Done checks every name", () => {
  const none = editGroupsDialog(EMPTY_GROUPS);
  assert.deepEqual(
    [none.title, none.groups, none.deleteHint, none.addPlaceholder],
    ["New Group", [], null, "e.g. Clients"],
  );
  // F24: New Group has one field and one main action, Add, beside Cancel; Edit Groups adds beside the field and has Done.
  assert.deepEqual([none.addBeside, none.cancel, none.confirm], [false, "Cancel", "Add"]);
  assert.deepEqual(
    [
      editGroupsDialog(groupDoc([["g1", "Clients"]])).addBeside,
      editGroupsDialog(groupDoc([["g1", "Clients"]])).confirm,
    ],
    [true, "Done"],
  );
  assert.equal(
    none.intro,
    "Groups sort this list, like folders. A box is in one group at most; the boxes themselves don't change.",
  );
  const saved = groupDoc([
    ["g1", "Clients"],
    ["g2", "Personal"],
  ]);
  const some = editGroupsDialog(saved);
  assert.deepEqual(
    [some.title, some.groups, some.deleteHint, some.addPlaceholder],
    [
      "Groups",
      [
        { id: "g1", name: "Clients" },
        { id: "g2", name: "Personal" },
      ],
      "Deleting a group moves its boxes to “Other”.",
      "e.g. Suppliers",
    ],
  );
  assert.equal(addCheck(saved, "").error, "Give the group a name.");
  assert.equal(addCheck(saved, "PERSONAL").error, "A group with this name already exists.");
  assert.deepEqual(
    addCheck(saved, " Lab ").change!(saved).groups.map((g) => g.name),
    ["Clients", "Personal", "Lab"],
  );
  // Done: renames, and what is typed in the add field, each checked first.
  const done = doneCheck(saved, new Map([["g1", "Customers"]]), "Lab");
  assert.equal(done.error, null);
  assert.deepEqual(
    done.change!(saved).groups.map((g) => g.name),
    ["Customers", "Personal", "Lab"],
  );
  assert.deepEqual(doneCheck(saved, new Map([["g1", ""]]), ""), {
    error: "Give the group a name.",
    field: "g1",
    change: null,
  });
  assert.deepEqual(doneCheck(saved, new Map([["g1", "personal"]]), "").field, "g1");
  // Two drafts with one name, and a draft against the add field.
  assert.equal(
    doneCheck(
      saved,
      new Map([
        ["g1", "Lab"],
        ["g2", "lab"],
      ]),
      "",
    ).field,
    "g2",
  );
  assert.equal(doneCheck(saved, new Map([["g1", "Lab"]]), "lab").field, "add");
  // Nothing changed: Done just closes.
  assert.equal(doneCheck(saved, new Map([["g1", "Clients"]]), " ").change!(saved), saved);
  // The renames are checked as a whole, against the names they end with: two groups can swap names.
  const swap = doneCheck(
    saved,
    new Map([
      ["g1", "Personal"],
      ["g2", "clients"],
    ]),
    "",
  );
  assert.equal(swap.error, null);
  assert.deepEqual(
    swap.change!(saved).groups.map((g) => g.name),
    ["Personal", "clients"],
  );
  assert.equal(doneCheck(saved, new Map([["g2", "Clients"]]), "").field, "g2", "a name another group keeps");
  assert.equal(
    doneCheck(saved, new Map([["g1", "Lab"]]), "clients").error,
    null,
    "a name a rename gives up can be added",
  );
  // Cancel closes and drops the names typed; Done saves them.
  assert.deepEqual([some.cancel, some.confirm], ["Cancel", "Done"]);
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
  assert.equal(await writeGroups(shown, addCheck(shown, "lab").change!, taken.update), meanwhile);
  assert.equal(
    await writeGroups(shown, doneCheck(shown, new Map([["g1", "LAB"]]), "").change!, taken.update),
    meanwhile,
  );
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
    await writeGroups(shown, addCheck(shown, "Lab").change!, store(shown, false).update),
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
  const add = addCheck(shown, "Lab").change!;
  const rejects = (change: GroupsChange) =>
    updateDocument(() => document(async () => Promise.reject(new Error("save failed"))), change);
  assert.equal(await writeGroups(shown, add, rejects), "The groups weren't saved. Try again.");
  const saves = (change: GroupsChange) => updateDocument(() => document(async () => true), change);
  const throwsOnSaved: GroupsChange = (groups) => {
    if (groups !== shown) throw new TypeError("change failed");
    return add(groups);
  };
  assert.equal(await writeGroups(shown, throwsOnSaved, saves), "The groups weren't saved. Try again.");
});

test("a group change of several steps is made all or none: a step the groups saved by then refuse leaves them as they are, and says so", async () => {
  const shown = groupDoc([["ga", "Alpha"]]);
  const meanwhile = "The groups changed meanwhile. Check and try again.";
  const write = async (change: GroupsChange, start: BoxGroups) => {
    let saved = start;
    const message = await writeGroups(shown, change, async (c) => ((saved = c(saved)), true));
    return { saved, message };
  };
  // Done with a rename and an add; another app made a group of the rename's name meanwhile: nothing is added.
  const taken = groupDoc([
    ["ga", "Alpha"],
    ["gb", "Work"],
  ]);
  const done = await write(doneCheck(shown, new Map([["ga", "Work"]]), "Home").change!, taken);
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
  // Done with renames; a renamed group was deleted meanwhile: no other rename and no add is made.
  const two = groupDoc([
    ["ga", "Alpha"],
    ["gb", "Beta"],
  ]);
  const gaGone = groupDoc([["gb", "Beta"]]);
  for (const [drafts, addText] of [
    [
      [
        ["ga", "Work"],
        ["gb", "Home"],
      ],
      "Lab",
    ],
    [
      [
        ["ga", "Work"],
        ["gb", "Home"],
      ],
      "",
    ],
    [[["ga", "Work"]], "Lab"],
  ] as const) {
    let saved = gaGone;
    const message = await writeGroups(
      two,
      doneCheck(two, new Map(drafts), addText).change!,
      async (c) => ((saved = c(saved)), true),
    );
    assert.equal(saved, gaGone, `the same object: ${JSON.stringify([drafts, addText])}`);
    assert.equal(message, meanwhile);
  }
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
          const view = boxesView(projects, result, NOW, state, g);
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
          const view = boxesView(projects, result, NOW, state, g);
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
    NOW,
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
    NOW,
    NO_TAB_STATE,
    groups(EMPTY_GROUPS),
  );
  assert.deepEqual(
    [...view.projects, ...view.others].map((r) => [r.title, r.group, r.move]),
    [
      ["Web shop", "project:p-shop", "Move to Group…"],
      ["Research notes", "box:research-notes", "Move to Group…"],
      ["web-shop", null, null],
      ["web-shop", null, null],
    ],
  );
});

test("without a box overview the groups button stays in the top line, as Move stays at the rows", () => {
  const view = boxesView(PROJECTS, FAILED, NOW, NO_TAB_STATE, groups(EMPTY_GROUPS));
  assert.notEqual(view.note, null);
  assert.equal(view.groupsButton, "New Group…");
  assert.deepEqual(
    view.projects.map((r) => r.move),
    ["Move to Group…", "Move to Group…"],
  );
  // The screen draws the top line in one piece: the note does not replace the buttons.
  const screen = readFileSync(join(import.meta.dirname, "..", "client", "boxes-screen.tsx"), "utf8");
  const topLine = screen.match(/function TopLine\([^]*?\n\}\n/)?.[0] ?? "";
  assert.ok(topLine.length > 0);
  assert.equal(topLine.match(/\breturn\b/g)?.length, 1, "one return in TopLine");
  assert.equal(topLine.match(/view\.groupsButton/g)?.length, 2, "the groups button drawn once");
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
  const others = boxesView(sample.projects, sample.full, NOW, NO_TAB_STATE, g).others;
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
      boxesView(l.projects, l.full, NOW, NO_TAB_STATE, g);
      boxesView(l.projects, READING, NOW, NO_TAB_STATE, g);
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

/** A project's Agent Vault lists, which no schema caps, far past the Agent Vault's own: under 1, 4 and 50 ms. */
const SERVICES_SIZES = [1000, 10_000, 100_000];

/**
 * Five New Box checks (one per keystroke): about 4 and 30 ms. Tenfold in one step: a walk per name over the names
 * taken was 1.7 times its bound at 3000 and is stopped at its deadline at 10000.
 *
 * Input shapes of the B24 test (docs/classes/more-than-linear-work.md). The Claude card: every list grows with `n`
 * (checks, models, the checks of one model, agents); the accounts and projects stand at their caps, which the
 * settings' schema holds; the hit at the end, the model with n checks finds its limit in its last; shared keys, each
 * account the account of many agents and projects; duplicates and chains do not apply (records hold a key once, no
 * entry refers to another). The services line: every list grows; it has no lookup, so the hit's place, shared keys,
 * duplicates and chains do not apply. The New Box check: every list grows (projects, boxes, jobs, names sent); the
 * names looked for are the last of their list, used by no list at all, or shared by two projects (half the projects
 * share one folder); duplicates and chains do not apply beyond that shared folder: no entry refers to another.
 */
const NEW_BOX_SIZES = [1000, 10_000];

test("B24: the Boxes tab's Claude card, services line and New Box check at the schema's limits are made in linear time: 100, 3000 and 10000 checks, models and agents with 20 accounts and 1000 projects with their own; 1000, 10000 and 100000 services; 1000 and 10000 projects, boxes, jobs and names sent", () => {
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

  // The client's schema caps neither the boxes nor the jobs (the server keeps the first 1000 boxes), nor the names sent.
  const lists = (n: number) => ({
    projects: range(n).map((i) => ({
      id: `p${i}`,
      rootPath: `/srv/projects/new-${pad(i % 2 === 0 ? i : 0)}`,
      title: `Project ${i}`,
    })),
    answer: answer(
      range(n).map((i) => box(`box-${pad(i)}`)),
      { jobs: range(n).map((i) => job(`job-${pad(i)}`, { state: "running", endedAt: null })) },
    ),
    tab: tab({ pending: new Map(range(n).map((i) => [`sent-${pad(i)}`, "new" as const])) }),
  });
  linearOnLongList(
    "newBoxCheck",
    "projects, boxes, jobs and names sent",
    { at: NEW_BOX_SIZES, ceilingMs: 300 },
    lists,
    (l) => {
      // Each keystroke checks anew: a free name, one used by two projects, a box's, a job's and a sent one.
      const last = pad(l.projects.length - 1);
      for (const value of ["new-000002", "new-000000", `box-${last}`, `job-${last}`, `sent-${last}`])
        newBoxCheck(value, l.projects, l.answer, l.tab);
    },
  );
});

test("G5: every section holds exactly the rows a walk over all rows finds for its group, in the tab's order, and a row's Move names its group", () => {
  fc.assert(
    fc.property(
      anyProjects,
      fc.array(anyBox, { maxLength: 8 }),
      fc.array(anyJob, { maxLength: 4 }),
      anyTab,
      anyGroups,
      (projects, boxes, jobs, state, g) => {
        if (g.saved.state !== "read" || g.saved.value.groups.length === 0) return;
        const saved = g.saved.value;
        for (const result of [answer(boxes as Box[], { jobs: jobs as BoxJob[] }), FAILED]) {
          const view = boxesView(projects, result, NOW, state, g);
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
          const rest = all.filter((r) => groupOfRow(r) === undefined);
          if (rest.length > 0) walked.push(["other", rest]);
          assert.deepEqual(
            view.sections.map((s) => [s.id, s.rows]),
            walked,
          );
          for (const r of all)
            assert.equal(r.move, r.group === null ? null : BOX_TEXTS.inGroupOr(groupOfRow(r)?.name ?? null));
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
          ...boxesView(projects, answer(boxes as Box[], { jobs: list }), NOW, state),
          pollMs: null,
        });
        assert.deepEqual(rows(jobs as BoxJob[]), rows(firsts));
      },
    ),
    params,
  );
});

test("B28, F13: the image line's part from the box list shows only in built-in mode with a list, and offers the build with one word, built or not", () => {
  const T = BOX_TEXTS.image;
  const withImage = (image: BoxesResult["image"], patch: Partial<BoxesResult> = {}) =>
    answer([box("web-shop")], { image, ...patch });
  // No image line (no Podman), no list, or still reading: no line.
  assert.equal(imageLine(withImage(null), false), null);
  assert.equal(imageLine(withImage({ present: true, own: false, job: null }, { available: false }), false), null);
  assert.equal(imageLine(READING, false), null);
  assert.equal(imageLine(FAILED, false), null);
  // Whether the image is built is the setup line's sentence; the button says the same word either way.
  for (const present of [true, false, null])
    assert.deepEqual(imageLine(withImage({ present, own: false, job: null }), false), {
      note: null,
      button: { label: T.build, disabled: false },
    });
});

test("B28: while a build runs or its call is under way the line says so and its button is disabled; the list is read fast meanwhile", () => {
  const T = BOX_TEXTS.image;
  const running = { state: "running" as const, reason: null, startedAt: iso(CHECKED), endedAt: null };
  const building = { note: T.building, button: { label: T.buildingButton, disabled: true } };
  assert.deepEqual(imageLine(answer([], { image: { present: false, own: false, job: running } }), false), building);
  assert.deepEqual(imageLine(answer([], { image: { present: true, own: false, job: null } }), true), building);
  assert.equal(pollMs(answer([], { image: { present: false, own: false, job: running } }), NO_TAB_STATE), 2_000);
  const done = { ...running, state: "done" as const, endedAt: iso(CHECKED) };
  assert.equal(pollMs(answer([], { image: { present: true, own: false, job: done } }), NO_TAB_STATE), 60_000);
});

test("B28: a failed build says why in plain words by its fixed reason and offers the build again", () => {
  const T = BOX_TEXTS.image;
  for (const reason of IMAGE_JOB_FAILURES) {
    const job = { state: "failed" as const, reason, startedAt: iso(CHECKED), endedAt: iso(CHECKED) };
    for (const present of [true, false, null]) {
      const line = imageLine(answer([], { image: { present, own: false, job } }), false);
      assert.equal(line?.note, T.failed[reason]);
      assert.deepEqual(line?.button, { label: T.build, disabled: false });
    }
  }
  assert.equal(new Set(Object.values(T.failed)).size >= 4, true);
});

test("B28: the image line with an own Containerfile adds that this computer's additions are in it, and the build dialog says so", () => {
  const T = BOX_TEXTS.image;
  for (const present of [true, false])
    assert.equal(imageLine(answer([], { image: { present, own: true, job: null } }), false)?.note, T.own);
  assert.equal(imageLine(answer([], { image: { present: true, own: false, job: null } }), false)?.note, null);
  // The details stand behind the build button's click: the dialog names the daemon's variable.
  assert.equal(imageBuildDialog(false).text, T.what);
  assert.equal(imageBuildDialog(true).text, `${T.what} ${T.ownWhat}`);
  assert.ok(T.ownWhat.includes("AGENTBOX_BOX_CONTAINERFILE"));
});

test("B28: the build dialog says what the build does and about how long it takes before anything starts", () => {
  const dialog = imageBuildDialog();
  assert.equal(dialog.title, "Build the Box Image?");
  assert.equal(dialog.confirm, "Build Image");
  const minutes = IMAGE_BUILD_TIMEOUT_MS / 60_000;
  for (const part of ["Podman", "Claude Code", "Codex", "internet", "10 to 20 minutes", `at most ${minutes},`]) {
    assert.ok(dialog.text.includes(part), part);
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
    ["Set Up “web-shop” Again?", "Set Up Again", { action: "renew", name: "web-shop" }],
  );
  for (const part of ["image", "10 to 20 minutes", `at most ${minutes}.`, "keeps running", "same preview address"]) {
    assert.ok(own?.text.includes(part), part);
  }
  assert.ok(
    own?.text.endsWith("Your files and chats stay. Programs you installed yourself inside the box are removed."),
  );

  const failed = row(
    boxesView(
      PROJECTS,
      answer([box("web-shop")], {
        image: { present: true, own: false, job: null },
        jobs: [job("web-shop", { action: "renew", state: "failed", reason: "build failed" })],
      }),
      NOW,
    ),
    "Web shop",
  ).notices;
  assert.deepEqual(
    failed.map((n) => [n.tone, n.text, n.details]),
    [
      [
        "danger",
        "Couldn't set up “web-shop”. Try again; if it keeps failing, ask whoever set up this computer.",
        "build failed",
      ],
    ],
  );
});

test("B29: in built-in mode, Delete's option names the box's chats and settings and says the project folder stays", () => {
  const plain = deleteDialog("web-shop", false, "");
  assert.deepEqual(
    [plain?.option, plain?.optionHint, plain?.confirm, plain?.request],
    [
      "Also delete the box's chats and settings",
      "This can't be undone. The project folder and its files stay as they are.",
      "Delete Box",
      { action: "rm", name: "web-shop" },
    ],
  );
  const asked = deleteDialog("web-shop", true, "");
  assert.deepEqual(
    [asked?.typeName?.hint, asked?.confirm, asked?.request],
    ["Type “web-shop” to delete its chats and settings.", "Delete Box and Chats", null],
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
const SETUP_REASONS_BOX_MODE = (Object.keys(SETUP_SENTENCES) as SetupReason[]).filter((r) => r.startsWith("boxMode"));

test("F23: the overview's Boxes row says Not ready while the setup does, else the boxes' counts with the setup's word, or Not working while a box is", () => {
  const ready = [setupLine("wrap", "green", "wrapReady"), setupLine("podman", "green", "podmanReady")];
  const notReady = [setupLine("wrap", "red", "wrapMissing", true), setupLine("podman", "green", "podmanReady")];
  const list = answer([box("web-shop")]);
  const part = (lines: SetupLine[], boxes = list) =>
    boxesPart(setupView(setupRead(lines), boxes, false), "read", boxes);
  assert.deepEqual(part(notReady), {
    line: BOX_TEXTS.setup.closed,
    tone: "danger",
    pill: "Not ready",
  });
  assert.deepEqual(part(ready), {
    line: `1 running · 0 stopped. ${BOX_TEXTS.setup.ready}`,
    tone: "success",
    pill: "Ready",
  });
  // A box that is not working: never a green Ready; the box's own word, as its line on the Boxes tab says it.
  const dead = answer([box("web-shop"), box("old-prototype", { state: "dead" })]);
  assert.deepEqual(part(ready, dead), {
    line: `1 running · 0 stopped · 1 not working. ${BOX_TEXTS.setup.ready}`,
    tone: "danger",
    pill: BOX_TEXTS.broken,
  });
  const look = [...ready, setupLine("adminGroup", "yellow", "adminGroupMember")];
  assert.deepEqual([part(look, dead).tone, part(look, dead).pill], ["danger", BOX_TEXTS.broken]);
  const unread = setupView({ state: "reading" }, list, false);
  assert.equal(boxesPart(unread, "reading", list).pill, "Checking");
  const failed = setupView({ state: "failed" }, list, false);
  assert.deepEqual(boxesPart(failed, "failed", list).pill, "Problem");
});

test("while the box list has no overview (Podman did not answer), the setup lines Podman and Box image turn red with the card's sentence, never OK beside No box overview", () => {
  const lines = [
    setupLine("wrap", "green", "wrapReady"),
    setupLine("podman", "green", "podmanReady"),
    setupLine("image", "green", "imageReady"),
  ];
  for (const list of [answer([], { available: false }), FAILED]) {
    const card = boxesView(PROJECTS, list, NOW);
    assert.equal(card.note, BOX_TEXTS.noOverview);
    const view = setupView(setupRead(lines), list, false);
    assert.deepEqual(
      view.rows.map((r) => [r.key, r.pill.label, r.sentence]),
      [
        ["wrap", "OK", SETUP_SENTENCES.wrapReady],
        ["podman", "Problem", BOX_TEXTS.noOverviewHint],
        ["image", "Problem", BOX_TEXTS.noOverviewHint],
      ],
    );
    // Two red Problem lines: open (F14, the owner's decision), the head's pill says Problem without a count (L17).
    assert.deepEqual([view.folded, view.pill], [false, { tone: "danger", label: "Problem" }]);
    assert.ok(view.report?.includes(BOX_TEXTS.noOverviewHint), view.report ?? "");
  }
  // Read with an overview, or still being read: the lines as the daemon judged them.
  for (const list of [LISTED, READING])
    assert.deepEqual(
      setupView(setupRead(lines), list, false).rows.map((r) => r.pill.label),
      ["OK", "OK", "OK"],
    );
});

test("B149: while the box list has no overview, a Podman or image line that says the program check refused Podman keeps that sentence, and the image line has no build button", () => {
  const lines = [setupLine("podman", "red", "programRefused", true), setupLine("image", "red", "programRefused", true)];
  for (const list of [answer([], { available: false }), FAILED, LISTED]) {
    const view = setupView(setupRead(lines), list, false);
    assert.deepEqual(
      view.rows.map((r) => [r.key, r.pill.label, r.sentence, r.build]),
      [
        ["podman", "Not ready", SETUP_SENTENCES.programRefused, null],
        ["image", "Not ready", SETUP_SENTENCES.programRefused, null],
      ],
    );
  }
  const built = answer([], { image: { present: false, own: false, job: null } });
  const row = setupView(setupRead(lines), built, false, false, imageLine(built, false)).rows[1];
  assert.deepEqual([row?.sentence, row?.build], [SETUP_SENTENCES.programRefused, null]);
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
  .map(([check, light, reason, closes]) => setupLine(check, light, reason, closes));
const anyBoxList = fc.oneof(
  fc.constant(READING),
  fc.constant(FAILED),
  fc.boolean().map((available) => answer([box("web-shop")], { available })),
);

test("one state of Podman and the box image on the Boxes tab: wherever the card says No box overview, neither setup line says OK, and each says the card's sentence; elsewhere each line is as the daemon judged it", () => {
  fc.assert(
    fc.property(fc.array(anySetupLine, { maxLength: 4 }), anyBoxList, fc.boolean(), (lines, list, building) => {
      const none = boxesView(PROJECTS, list, NOW).note !== null;
      const plain = setupView(setupRead(lines), LISTED, building).rows;
      setupView(setupRead(lines), list, building).rows.forEach((row, i) => {
        if (none && (row.key === "podman" || row.key === "image")) {
          assert.notEqual(row.pill.label, SETUP_LIGHT_WORDS.green);
          assert.equal(row.pill.tone, "danger");
          assert.equal(row.sentence, BOX_TEXTS.noOverviewHint);
        } else assert.deepEqual(row, plain[i]);
      });
    }),
    params,
  );
});

test("the setup checklist: still read or not readable says so with no lines and no report", () => {
  const T = BOX_TEXTS.setup;
  assert.deepEqual(setupView({ state: "reading" }, LISTED, false), {
    summary: T.reading,
    pill: null,
    folded: false,
    rows: [],
    report: null,
    boxModeUnit: null,
  });
  assert.equal(setupView({ state: "failed" }, LISTED, false).summary, T.failed);
  assert.equal(setupView({ state: "failed" }, LISTED, false).report, null);
});

test("the setup checklist: each line its title, sentence, light as a pill and one link to its anchor of the hardening page; the worst word as a pill in the head, folded while no line is red (F14)", () => {
  const T = BOX_TEXTS.setup;
  const green = [setupLine("wrap", "green", "wrapReady"), setupLine("infisical", "green", "infisicalReady")];
  const view = setupView(setupRead(green), LISTED, false);
  assert.equal(view.summary, T.ready);
  assert.equal(view.pill, null);
  assert.equal(view.folded, true);
  assert.deepEqual(view.rows[0], {
    key: "wrap",
    title: SETUP_TITLES.wrap,
    sentence: SETUP_SENTENCES.wrapReady,
    pill: { tone: "success", label: "OK" },
    link: `${HARDENING_PAGE_URL}#${SETUP_ANCHORS.wrap}`,
    build: null,
    setUpBoxMode: null,
  });
  assert.equal(view.report, setupReport(green, PLUGIN_VERSION));

  const yellow = setupView(setupRead([...green, setupLine("adminGroup", "yellow", "adminGroupMember")]), LISTED, false);
  assert.deepEqual([yellow.summary, yellow.pill, yellow.folded], [T.check, { tone: "warning", label: "Check" }, true]);
  const problem = setupView(
    setupRead([
      ...green,
      setupLine("adminGroup", "yellow", "adminGroupMember"),
      setupLine("proxy", "red", "proxyFailed"),
    ]),
    LISTED,
    false,
  );
  // A red Problem line keeps the card open (F14); only Not ready counts its lines, so no head says "2 Problem" (L17).
  assert.deepEqual([problem.pill, problem.folded], [{ tone: "danger", label: "Problem" }, false]);
  // B151: the summary names the word the red line carries.
  assert.match(problem.summary ?? "", /marked .*Problem/);
  assert.deepEqual(yellow.rows[2]?.pill, { tone: "warning", label: "Check" });

  const closed = setupView(
    setupRead([setupLine("wrap", "red", "wrapMissing", true), setupLine("proxy", "red", "proxyFailed")]),
    LISTED,
    false,
  );
  assert.deepEqual(
    [closed.summary, closed.pill, closed.folded],
    [T.closed, { tone: "danger", label: SETUP_CLOSES_WORD, count: 1 }, false],
  );
  assert.deepEqual(closed.rows[0]?.pill, { tone: "danger", label: SETUP_CLOSES_WORD });
  // A red line that does not close starts says another word, so "the lines marked Not ready" are only those that do.
  assert.deepEqual(closed.rows[1]?.pill, { tone: "danger", label: "Problem" }, "red without block on failure");
  assert.notEqual(closed.rows[1]?.pill.label, SETUP_CLOSES_WORD);
  // The copyable report says each line's pill word: Not ready where it closes starts, else Problem.
  const reported = closed.report?.split("\n").filter((l) => l.startsWith("- ")) ?? [];
  assert.deepEqual(
    reported.map((l, i) => l.startsWith(`- ${closed.rows[i]?.title}: ${closed.rows[i]?.pill.label}`)),
    [true, true],
    reported.join("\n"),
  );
});

test("the setup checklist: the image line has the build button while the image is missing or the box list has the image, disabled while it is built; no other line has one", () => {
  const I = BOX_TEXTS.image;
  const imageRow = (reason: SetupReason, light: SetupLine["light"], building = false) =>
    setupView(setupRead([setupLine("image", light, reason)]), LISTED, building).rows[0]?.build;
  assert.deepEqual(imageRow("imageMissing", "yellow"), { label: I.build, disabled: false });
  assert.deepEqual(imageRow("imageMissing", "yellow", true), { label: I.buildingButton, disabled: true });
  assert.deepEqual(imageRow("imageBuilding", "yellow"), { label: I.buildingButton, disabled: true });
  assert.equal(imageRow("imageReady", "green"), null);
  assert.equal(imageRow("imageNotBuildable", "red"), null);
  // With the box list's image line (F13) the line offers the build also once built, one word for both, and says the
  // list's part (a failed build's reason, a build under way, own additions) after its own sentence.
  const listed = (image: BoxesResult["image"]) => answer([], { image });
  const row = (reason: SetupReason, light: SetupLine["light"], list: Known<BoxesResult>, building = false) =>
    setupView(setupRead([setupLine("image", light, reason)]), list, building, false, imageLine(list, building)).rows[0];
  const built = listed({ present: true, own: false, job: null });
  assert.deepEqual(row("imageReady", "green", built)?.build, { label: I.build, disabled: false });
  assert.equal(row("imageReady", "green", built)?.sentence, SETUP_SENTENCES.imageReady);
  assert.deepEqual(row("imageReady", "green", built, true)?.build, { label: I.buildingButton, disabled: true });
  assert.equal(row("imageReady", "green", built, true)?.sentence, `${SETUP_SENTENCES.imageReady} ${I.building}`);
  // B150: whatever failed the build, the line says so with its reason and has the button that builds it.
  for (const reason of IMAGE_JOB_FAILURES) {
    const job = { state: "failed" as const, reason, startedAt: iso(CHECKED), endedAt: iso(CHECKED) };
    const failed = row("imageMissing", "yellow", listed({ present: false, own: false, job }));
    assert.equal(failed?.sentence, `${SETUP_SENTENCES.imageMissing} ${I.failed[reason]}`);
    assert.deepEqual(failed?.build, { label: I.build, disabled: false });
  }
  assert.equal(row("imageNotBuildable", "red", built)?.build, null);
  const others = setupView(setupRead([setupLine("podman", "red", "podmanMissing", true)]), LISTED, true);
  assert.equal(others.rows[0]?.build, null, "a build under way gives no other line a button");
});

test("the setup checklist: the box mode line has Set Up Box Mode while the daemon offers it, disabled while it is sent; no other line has it", () => {
  const B = BOX_TEXTS.setup.boxMode;
  const row = (reason: SetupReason, light: SetupLine["light"], settingUp = false) =>
    setupView(setupRead([setupLine("boxMode", light, reason)]), LISTED, false, settingUp).rows[0];
  assert.deepEqual(row("boxModeOff", "yellow")?.setUpBoxMode, { label: B.button, disabled: false });
  assert.deepEqual(row("boxModeFailed", "yellow")?.setUpBoxMode, { label: B.button, disabled: false });
  assert.deepEqual(row("boxModeOff", "yellow", true)?.setUpBoxMode, { label: B.busyButton, disabled: true });
  for (const reason of SETUP_REASONS_BOX_MODE.filter((r) => !BOX_MODE_OFFERED.includes(r)))
    assert.equal(row(reason, "yellow")?.setUpBoxMode, null, reason);
  // A kernel feature missing: red, the sentence says which, no button.
  const red = row("boxModeLandlock", "red");
  assert.deepEqual(
    [red?.pill, red?.sentence, red?.setUpBoxMode],
    [{ tone: "danger", label: "Problem" }, SETUP_SENTENCES.boxModeLandlock, null],
  );
  // In box mode: green, no button, the way back only as the line's link to the docs.
  const on = row("boxModeOn", "green");
  assert.deepEqual(
    [on?.pill, on?.setUpBoxMode, on?.link],
    [{ tone: "success", label: "OK" }, null, `${HARDENING_PAGE_URL}#${SETUP_ANCHORS.boxMode}`],
  );
  const others = setupView(setupRead([setupLine("image", "yellow", "imageMissing")]), LISTED, false, true);
  assert.equal(others.rows[0]?.setUpBoxMode, null, "a setup under way gives no other line its button");
  assert.equal(
    row("boxModeOn", "green", true)?.setUpBoxMode,
    null,
    "a setup under way adds no button to a line without one",
  );
});

test("B106: the setup checklist: the box mode line names the variable whose value box mode does not take, after its sentence", () => {
  const line: SetupLine = {
    ...setupLine("boxMode", "yellow", "boxModeOwnFileRefused"),
    variable: "AGENTBOX_BOX_CLAUDE_SETTINGS",
  };
  const row = setupView(setupRead([line]), LISTED, false).rows[0];
  assert.equal(
    row?.sentence,
    `${SETUP_SENTENCES.boxModeOwnFileRefused} ${BOX_TEXTS.setup.variable("AGENTBOX_BOX_CLAUDE_SETTINGS")}`,
  );
  assert.match(row?.sentence ?? "", /AGENTBOX_BOX_CLAUDE_SETTINGS/);
  assert.equal(row?.setUpBoxMode, null);
});

test("the box mode dialog says what box mode is, that it runs only Claude and Codex, that Paseo restarts, and links how to go back", () => {
  const B = BOX_TEXTS.setup.boxMode;
  const dialog = boxModeDialog("paseo.service");
  assert.equal(dialog.title, B.title);
  assert.deepEqual(dialog.paragraphs, [B.what, B.providers, B.restart, B.stops("paseo.service"), B.back]);
  assert.match(B.providers, /only Claude and Codex: the setup turns every other provider off/);
  assert.match(B.restart, /stops Paseo/);
  assert.match(B.restart, /starts Paseo again/);
  assert.match(B.restart, /puts everything back/);
  assert.deepEqual(dialog.back, { label: B.backLink, href: BOX_MODE_BACK_URL });
  assert.equal(BOX_MODE_BACK_URL, `${REPO_URL}/blob/main/docs/setup.md#box-mode-set-up-and-back`);
  assert.equal(dialog.confirm, B.confirm);
});

test("the settings' setup guide links to the Infisical steps in docs/setup.md, a heading that is there", () => {
  assert.equal(SETUP_GUIDE_URL, `${REPO_URL}/blob/main/docs/setup.md#in-infisical-and-paseo`);
  const setup = readFileSync(join(import.meta.dirname, "..", "docs", "setup.md"), "utf8");
  assert.match(setup, /^## In Infisical and Paseo$/m);
});

test("the box mode dialog names the systemd user service the setup stops and turns off, as the line names it", () => {
  const dialog = boxModeDialog("pm2-u.service");
  assert.ok(
    dialog.paragraphs.some((text) => /stops and turns off/.test(text) && text.includes("pm2-u.service")),
    dialog.paragraphs.join("\n"),
  );
  // Without a name on the line, no paragraph names a unit.
  const B = BOX_TEXTS.setup.boxMode;
  assert.deepEqual(boxModeDialog(null).paragraphs, [B.what, B.providers, B.restart, B.back]);
});

test("B115: with the setup not readable, the Box image line stays, judged from the box list as the daemon judges it: there OK, being built (also while the build call is under way) Check with its sentence, else Check with Build Image…", () => {
  const T = BOX_TEXTS.image;
  const running = { state: "running" as const, reason: null, startedAt: iso(CHECKED), endedAt: null };
  const rowOf = (image: BoxesResult["image"], building = false) => {
    const list = answer([], { image });
    return setupView({ state: "failed" }, list, building, false, imageLine(list, building)).rows.map((row) => [
      row.key,
      row.pill.label,
      row.sentence.split(" ").slice(0, 6).join(" "),
      row.build,
    ]);
  };
  const first = (reason: SetupReason) => SETUP_SENTENCES[reason].split(" ").slice(0, 6).join(" ");
  assert.deepEqual(rowOf({ present: true, own: false, job: null }), [
    ["image", "OK", first("imageReady"), { label: T.build, disabled: false }],
  ]);
  assert.deepEqual(rowOf({ present: false, own: false, job: running }), [
    ["image", "Check", first("imageBuilding"), { label: T.buildingButton, disabled: true }],
  ]);
  assert.deepEqual(rowOf({ present: false, own: false, job: null }, true), [
    ["image", "Check", first("imageBuilding"), { label: T.buildingButton, disabled: true }],
  ]);
  assert.deepEqual(rowOf({ present: false, own: false, job: null }), [
    ["image", "Check", first("imageMissing"), { label: T.build, disabled: false }],
  ]);
  assert.deepEqual(rowOf({ present: null, own: false, job: null }), [
    ["image", "Check", first("imageMissing"), { label: T.build, disabled: false }],
  ]);
  // Without an image line in the box list (or no box list) there is nothing to judge from.
  assert.deepEqual(rowOf(null), []);
  assert.deepEqual(setupView({ state: "failed" }, FAILED, false).rows, []);
  // While the setup is still being read, it shows no lines yet.
  assert.deepEqual(
    setupView({ state: "reading" }, answer([], { image: { present: true, own: false, job: null } }), false).rows,
    [],
  );
});
