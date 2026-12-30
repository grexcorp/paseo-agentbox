// The threads screen's view model (client/sb-threads-view.ts), ported from Switchboard's test `thread-rows`: open
// threads first (those in error first, then newest first), finished ones (archived or done) apart; per thread the
// title, the two projects, a pill for the message agent's state, and a hint with the age, the replies left, done when
// the pill does not say it, and the origin agent unless it is open. And what the port adds: a list read only in part
// is never shown, the summary line, the screen's one sentence while this plugin does not do the job, the Messages tab's
// Threads card from the same view model, and the screen's registration.
import type { JobRead } from "../client/sb-job-reads";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { PHASE_TEXTS, phaseView } from "../client/sb-phase";
import type { Known } from "../client/known";
import { MAX_THREADS_HOSTS, threadsHostsWith } from "../client/nav";
import { messagesTile, type MessagesReads } from "../client/sb-messages-view";
import {
  threadGroups,
  threadLegend,
  threadLine,
  threadsCard,
  threadsRead,
  THREADS_TEXTS,
  threadsView,
  type ThreadsInput,
} from "../client/sb-threads-view";
import { ORIGIN_STATES, THREAD_STATES, threadsRpc, type JobStatus, type ThreadRow } from "../shared/switchboard/rpc";
import { settingsSchema as vaultSchema } from "../shared/settings";
import { settingsSchema, type PairRule, type Settings } from "../shared/switchboard/settings";
import {
  commentedOut,
  functionIn,
  initializers,
  jsxIn,
  mounted,
  nodesIn,
  objectOf,
  printed,
  type Drawn,
} from "./source-code";
import { linearOnLongList } from "./linear-cost";
import { ROOT } from "./sources";

const ROW: ThreadRow = {
  agentId: "created-1",
  title: "Alpha: Invoice check",
  fromProject: { id: "prj_aaaaaaaaaaaaaaaa", name: "Alpha" },
  toProject: { id: "prj_bbbbbbbbbbbbbbbb", name: "Beta" },
  fromAgent: "agent-1",
  created: "2026-12-05T10:00:00.000Z",
  repliesLeft: 4,
  done: false,
  state: "waiting",
  origin: "open",
};
const NOW = new Date("2026-12-05T13:30:00.000Z");

const read = <T>(value: T): Known<T> => ({ state: "read", value });
/** The messages document with the job here and messages on. */
const ON: Settings = { ...settingsSchema.parse({}), activeIn: "agentbox", stage2Enabled: true };
const DONE: JobRead = { state: "active" };
const listed = (rows: readonly ThreadRow[]): Known<readonly ThreadRow[]> => read(rows);
const input = (patch: Partial<ThreadsInput> = {}): ThreadsInput => ({
  document: read(ON),
  status: read(DONE),
  read: listed([ROW]),
  now: NOW,
  ...patch,
});

/** A route, and the Messages tab's reads with everything working, for the Overview's tile. */
const RULE: PairRule = {
  fromProject: "prj_web",
  toProject: "prj_docs",
  provider: "claude",
  model: "opus",
  mode: "plan",
  archiveWhenDone: false,
};
const SET_UP: Settings = {
  ...ON,
  listenAddress: "127.0.0.1",
  listenPort: 8787,
  pairs: [RULE],
  messagesService: "messages",
};
const TILE_READS: MessagesReads = {
  status: read(DONE),
  listener: read({ state: "listening" as const, address: "127.0.0.1", port: 8787, text: "Listening" }),
  token: read({ set: true, usable: true }),
  notes: read([{ rule: RULE, notes: [] }]),
  services: read(["messages"]),
  // Both projects of RULE have the messages service.
  vault: read(vaultSchema.parse({ defaultServices: ["messages"] })),
};

test("open threads first, those in error first and then newest first; archived or done and at rest are finished", () => {
  const rows = [
    { ...ROW, agentId: "old-waiting", created: "2026-12-04T10:00:00.000Z" },
    { ...ROW, agentId: "new-working", state: "working" as const, created: "2026-12-05T12:00:00.000Z" },
    { ...ROW, agentId: "old-error", state: "error" as const, created: "2026-12-03T10:00:00.000Z" },
    { ...ROW, agentId: "archived", state: "archived" as const },
    { ...ROW, agentId: "done", state: "done" as const, done: true },
    // Marked done, but its agent works again or failed since: still open.
    { ...ROW, agentId: "done-but-running", state: "working" as const, done: true, created: "2026-12-05T11:00:00.000Z" },
    { ...ROW, agentId: "done-but-error", state: "error" as const, done: true, created: "2026-12-05T11:30:00.000Z" },
  ];
  const groups = threadGroups(rows);
  assert.deepEqual(
    groups.open.map((r) => r.agentId),
    ["done-but-error", "old-error", "new-working", "done-but-running", "old-waiting"],
  );
  assert.deepEqual(
    groups.finished.map((r) => r.agentId),
    ["archived", "done"],
  );
});

test("a row: the title, both projects by name or ID, and the pill per state", () => {
  const line = threadLine(ROW, NOW);
  assert.equal(line.title, "Alpha: Invoice check");
  assert.deepEqual(
    [line.from, line.to],
    [ROW.fromProject, ROW.toProject].map((p) => ({ id: p.id, name: p.name })),
  );
  assert.equal(threadLine({ ...ROW, title: null }, NOW).title, "(no title)");
  assert.deepEqual(threadLine({ ...ROW, toProject: { id: "prj_bbbbbbbbbbbbbbbb", name: null } }, NOW).to, {
    id: "prj_bbbbbbbbbbbbbbbb",
    name: "prj_bbbbbbbbbbbbbbbb",
  });
  // The words of the chosen look; the tone repeats them.
  const pills = {
    working: { tone: "active", word: "Busy" },
    waiting: { tone: "warning", word: "Needs a look" },
    // Done is as it should be: no pill.
    done: null,
    error: { tone: "danger", word: "Not working" },
    archived: { tone: "muted", word: "Archived" },
  } as const;
  for (const [state, pill] of Object.entries(pills)) {
    assert.deepEqual(threadLine({ ...ROW, state: state as keyof typeof pills }, NOW).pill, pill, state);
  }
});

test("the hint: both projects, age, replies left, done, and the origin agent unless it is open", () => {
  const hint = (over: Partial<ThreadRow>) => threadLine({ ...ROW, ...over }, NOW).hint;
  assert.equal(hint({}), "Alpha to Beta · 3 h ago · 4 replies left");
  assert.equal(
    hint({ created: "2026-12-05T13:29:00.000Z", repliesLeft: 1 }),
    "Alpha to Beta · 1 min ago · 1 reply left",
  );
  assert.equal(
    hint({ created: "2026-12-04T13:00:00.000Z", repliesLeft: 0 }),
    "Alpha to Beta · 1 day ago · takes no more replies",
  );
  assert.equal(hint({ created: "2026-12-03T10:00:00.000Z" }), "Alpha to Beta · 2 days ago · 4 replies left");
  assert.equal(
    hint({ state: "archived", done: true, origin: "archived" }),
    "Alpha to Beta · 3 h ago · 4 replies left · marked done · sender archived",
  );
  assert.equal(
    hint({ state: "done", done: true, origin: "gone" }),
    "Alpha to Beta · 3 h ago · 4 replies left · marked done · sender gone",
  );
  assert.equal(hint({ origin: "unknown" }), "Alpha to Beta · 3 h ago · 4 replies left · sender unknown");
});

test("the legend: each state's word and what it means, in the order of a thread's life", () => {
  assert.deepEqual(threadLegend(), [
    { word: "Busy", meaning: "The agent is working on the message or a reply." },
    {
      word: "Needs a look",
      meaning: "The agent stopped and hasn't marked the thread done. Open it to see where it stands.",
    },
    { word: "Done", meaning: "The agent marked its last reply as done." },
    { word: "Not working", meaning: "The agent's last turn failed. Open it to see why." },
    { word: "Archived", meaning: "The agent is archived; it can still be opened." },
  ]);
});

test("TH1: a thread list read only in part shows the error, never a part of the list: a failed read wins over the list read before it", () => {
  const before = { threads: [ROW, { ...ROW, agentId: "t2", state: "archived" as const }] };
  // The part refuses a list it could not read whole; a read again that failed keeps no list read before it.
  const failed = threadsRead({
    data: before,
    isError: true,
    error: new Error("The agents could not be listed"),
  });
  assert.deepEqual(failed, { state: "failed", error: "The agents could not be listed" });
  assert.deepEqual(threadsRead({ data: undefined, isError: true, error: "not an error" }), {
    state: "failed",
    error: THREADS_TEXTS.unread,
  });
  assert.deepEqual(threadsRead({ data: undefined, isError: false, error: null }), {
    state: "reading",
  });
  assert.deepEqual(threadsRead({ data: before, isError: false, error: null }), {
    state: "read",
    value: before.threads,
  });
  const view = threadsView(input({ read: failed }));
  assert.deepEqual([view.open, view.finished, view.noneOpen, view.empty], [[], [], null, null]);
  assert.equal(view.notice, "The agents could not be listed");
  assert.equal(view.title, "Last 7 days");
  // The Messages tab's card and the Overview's tile claim no count either.
  assert.equal(threadsCard(failed), "The threads can't be read right now.");
  assert.equal(messagesTile(SET_UP, { ...TILE_READS, threads: failed }).line, "1 route works");
});

test("TH1: why the threads can't be read is never folded away: the section that says it folds only while it says none", () => {
  const screen = functionIn("client/sb-threads-screen.tsx", "Threads");
  const says = jsxIn(screen, "Section").filter((section) =>
    jsxIn(section.node, "Notice").some((notice) => notice.attributes.get("text") === "view.notice"),
  );
  assert.deepEqual(
    says.map((section) => section.attributes.get("fold")),
    ['view.notice === null ? foldOf("open") : null'],
  );
  // And nothing folds round it: the notice stands in that section alone.
  assert.equal(jsxIn(screen, "Notice").length, 1);
});

test("the heads: the open and the finished threads, each with its count, none for zero; while read, that it is read", () => {
  const rows = [
    ROW,
    { ...ROW, agentId: "t2", state: "error" as const },
    { ...ROW, agentId: "t3", state: "archived" as const },
  ];
  const view = threadsView(input({ read: listed(rows) }));
  assert.deepEqual([view.title, view.finishedTitle], ["Open\u00a0·\u00a02", "Finished\u00a0·\u00a01"]);
  assert.deepEqual(
    view.open.map((l) => l.agentId),
    ["t2", "created-1"],
  );
  assert.deepEqual(
    view.finished.map((l) => l.agentId),
    ["t3"],
  );
  assert.deepEqual([view.notice, view.empty, view.noneOpen], [null, null, null]);
  const reading = threadsView(input({ read: { state: "reading" } }));
  assert.deepEqual(
    [reading.title, reading.open, reading.finished, reading.reading, reading.empty],
    ["Last 7 days", [], [], true, null],
  );
  assert.equal(view.reading, false);
  // None in the last 7 days: one sentence; only finished ones: the open section says there are none open.
  const none = threadsView(input({ read: listed([]) }));
  assert.deepEqual(
    [none.title, none.empty, none.noneOpen],
    ["Last 7 days", "No threads in the last 7 days. One appears when an agent messages another project.", null],
  );
  const finishedOnly = threadsView(input({ read: listed([{ ...ROW, state: "done", done: true }]) }));
  assert.deepEqual(
    [finishedOnly.title, finishedOnly.empty, finishedOnly.noneOpen, finishedOnly.open.length],
    ["Open", null, "No open threads in the last 7 days.", 0],
  );
});

test("the screen's one sentence: the job phase's while this plugin does not do the job, messages off once it does, none while on", () => {
  const statuses: Known<JobRead>[] = [
    { state: "reading" },
    { state: "failed" },
    read({ ...DONE, state: "starting" }),
    read({ ...DONE, state: "keys-refused" }),
    read({ ...DONE, state: "inactive" }),
  ];
  for (const values of [ON, { ...ON, activeIn: "not-here" as const }, { ...ON, stage2Enabled: false }]) {
    for (const status of statuses) {
      const note = threadsView(input({ document: read(values), status })).note;
      // While it is read the page shows grey rows, and no sentence that would go away again.
      const said = phaseView(values, status).note ?? (values.stage2Enabled ? null : PHASE_TEXTS.messagesOff);
      assert.deepEqual(note, status.state === "reading" ? null : said);
    }
  }
  assert.equal(threadsView(input()).note, null);
  assert.deepEqual(
    threadsView(input({ document: read({ ...ON, stage2Enabled: false }) })).note,
    "Messages are off. Turn them on in the Messages tab.",
  );
  // Turned off, the phase's sentence, as in every tab; the list still shows what was read.
  const turnedOff = threadsView(
    input({ document: read({ ...ON, activeIn: "not-here" }), status: read({ ...DONE, state: "inactive" }) }),
  );
  assert.deepEqual(turnedOff.note, PHASE_TEXTS.fresh);
  assert.equal(turnedOff.open.length, 1);
  // The document or the job's status not read (yet): no claim where the job is, and nothing that would go away again.
  assert.equal(threadsView(input({ document: { state: "reading" } })).note, null);
  assert.equal(threadsView(input({ status: { state: "reading" } })).note, null);
  assert.deepEqual(threadsView(input({ document: { state: "failed" } })).note, PHASE_TEXTS.unread);
});

test("the Messages tab's Threads card counts as the screen does, from the same view model, and the Overview's tile counts the same open threads", () => {
  const rows = [
    ROW,
    { ...ROW, agentId: "t2", state: "done" as const, done: true },
    { ...ROW, agentId: "t3", state: "archived" as const },
  ];
  assert.equal(threadsCard(listed(rows)), "1 open · 2 finished in the last 7 days");
  assert.equal(threadsCard(listed([])), "No threads in the last 7 days");
  assert.equal(threadsCard({ state: "reading" }), "Reading the threads…");
  const tile = messagesTile(SET_UP, { ...TILE_READS, threads: read(rows) });
  assert.equal(tile.line, `1 route works · ${threadGroups(rows).open.length} open thread`);
});

test("TH2: the screen never holds a message or reply text: a thread row carries none, only a title, project names and states", () => {
  const fields = Object.keys(threadsRpc.output.shape.threads.element.shape).sort();
  assert.deepEqual(fields, [
    "agentId",
    "created",
    "done",
    "fromAgent",
    "fromProject",
    "origin",
    "repliesLeft",
    "state",
    "title",
    "toProject",
  ]);
  assert.deepEqual(Object.keys(threadsRpc.output.shape.threads.element.shape.fromProject.shape).sort(), ["id", "name"]);
});

const ENTRY = "index.client.tsx";

/**
 * TH3's registration as the compiler parses index.client.tsx: in `contribute`, one `client.addScreen` and one
 * `client.addSidebarFooterItem` with the threads screen's ID and the search's entry (`threadsInSearch`), each read as an
 * object (a key by its name, a value as printed, so key order, spacing and comments do not count), and the navigation's
 * `openThreads`.
 */
function registrationCheck(entry: string): void {
  const contribute = functionIn(ENTRY, "contribute", entry);
  const calls = (method: string) =>
    nodesIn(contribute)
      .filter(
        (n): n is ts.CallExpression =>
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          printed(n.expression.expression) === "client" &&
          n.expression.name.text === method,
      )
      .filter((call) => call.arguments.length === 1 && objectOf(call.arguments[0]).get("id") === "THREADS_SCREEN");
  const [screen, ...moreScreens] = calls("addScreen");
  assert.ok(screen !== undefined && moreScreens.length === 0, "one addScreen of THREADS_SCREEN");
  assert.equal(objectOf(screen.arguments[0]).get("title"), "THREADS_TEXTS.title");
  // Its component draws the threads screen.
  assert.equal(jsxIn(screen, "SbThreadsScreen").length, 1);
  const footer = calls("addSidebarFooterItem").map((call) => Object.fromEntries(objectOf(call.arguments[0])));
  assert.deepEqual(footer, [
    {
      id: "THREADS_SCREEN",
      title: "THREADS_TEXTS.entry",
      Component: "(props: PluginSidebarItemProps) => <ThreadsSidebarRow {...props} onThere={threads.set}/>",
    },
  ]);
  // The search's entry comes and goes with what the row was answered (B304), and ends with the plugin.
  assert.deepEqual(initializers(contribute, "threads").map(printed), ["threadsInSearch(client)"]);
  assert.ok(
    nodesIn(contribute).some((n) => ts.isCallExpression(n) && n.arguments.some((a) => printed(a) === "threads.stop")),
  );
  // The tabs' navigation (the Messages tab's card) opens the same screen.
  assert.deepEqual(
    initializers(contribute, "nav").map((o) => objectOf(o).get("openThreads")),
    ["() => client.openScreen({ screenId: THREADS_SCREEN })"],
  );
}

test("TH3's check of the registration reads code, not text: a registration kept only in a comment and replaced fails it, and one written in another key order passes", () => {
  const entry = readFileSync(join(ROOT, ENTRY), "utf8");
  registrationCheck(entry);
  const gone: Array<[string, string]> = [
    ["Component: (props: PluginSidebarItemProps) => <ThreadsSidebarRow {...props} onThere={threads.set} />,", ""],
    ["threads.stop,", ""],
    ["const threads = threadsInSearch(client);", "const threads = { set: () => undefined, stop: () => undefined };"],
    ["openThreads: () => client.openScreen({ screenId: THREADS_SCREEN }),", "openThreads: () => undefined,"],
    ["title: THREADS_TEXTS.title,", "title: THREADS_TEXTS.entry,"],
  ];
  for (const [line, instead] of gone)
    assert.throws(() => registrationCheck(commentedOut(entry, line, instead)), assert.AssertionError, line);
  // The whole block in a block comment: nothing registered.
  const start = entry.indexOf("    client.addScreen({");
  const end = entry.indexOf("  );", start);
  assert.ok(start > 0 && end > start);
  assert.throws(
    () => registrationCheck(`${entry.slice(0, start)}/*${entry.slice(start, end)}*/${entry.slice(end)}`),
    assert.AssertionError,
  );
  // The order of the keys and their spacing do not count.
  const reordered = entry
    .replace(
      "id: THREADS_SCREEN,\n      title: THREADS_TEXTS.title,",
      "title: THREADS_TEXTS.title,\n      id: THREADS_SCREEN,",
    )
    .replace(
      "id: THREADS_SCREEN,\n      title: THREADS_TEXTS.entry,",
      "title: THREADS_TEXTS.entry,\n      id: THREADS_SCREEN,",
    );
  assert.notEqual(reordered, entry);
  assert.equal(reordered.split("title: THREADS_TEXTS.title,\n      id: THREADS_SCREEN,").length, 2);
  registrationCheck(reordered);
});

test("TH3: the screen is registered once: a sidebar footer row and an entry in the search named as its title open it, and a row opens its agent", () => {
  assert.equal(THREADS_TEXTS.entry, THREADS_TEXTS.title);
  registrationCheck(readFileSync(join(ROOT, ENTRY), "utf8"));
  // A row opens its agent through Paseo's navigation, and is no button where the app has none.
  const row = functionIn("client/sb-threads-screen.tsx", "threadRow");
  assert.ok(printed(row).includes("if (!navigation) return row"));
  assert.ok(printed(row).includes("go: () => navigation.openAgent({ agentId: line.agentId })"));
  // The Messages tab's row opens the screen.
  const messages = functionIn("client/sb-messages-screen.tsx", "Messages");
  assert.ok(printed(messages).includes("go: nav.openThreads"));
});

/** The sidebar's row run on one host: what it draws, what it tells the search, and what this device remembers. */
function sidebarRow(remembered: string[], ready = true) {
  const answer: { there: boolean | null } = { there: null };
  const told: boolean[] = [];
  let hosts = remembered;
  const draw = mounted<[object], Drawn | null>("client/sb-threads-screen.tsx", "ThreadsSidebarRow", {
    ...{ THREADS_ICON: "icon", THREADS_SCREEN: "threads", SidebarRow: "SidebarRow", threadsHostsWith },
    useThreadsThere: () => answer.there,
    useDeviceSetting: () => ({
      ...{ value: hosts, ready },
      change: (change: (hosts: string[]) => string[]) => void (hosts = change(hosts)),
    }),
  });
  return {
    ...{ answer, told },
    hosts: () => hosts,
    shown: () =>
      draw({
        currentScreen: null,
        openScreen: () => undefined,
        host: { id: "h" },
        onThere: (is: boolean) => told.push(is),
      }) !== null,
  };
}

test("B304: Threads stands in the sidebar only while there is something to show; until the host answers it stands as it stood last on this device", () => {
  const fresh = sidebarRow([]);
  assert.equal(fresh.shown(), false, "a new device shows nothing before the answer");
  assert.deepEqual([fresh.told, fresh.hosts()], [[], []]);
  fresh.answer.there = true;
  assert.equal(fresh.shown(), true);
  assert.deepEqual([fresh.told, fresh.hosts()], [[true], ["h"]]);
  const known = sidebarRow(["other", "h"]);
  assert.equal(known.shown(), true, "as it stood last");
  known.answer.there = false;
  assert.equal(known.shown(), false);
  assert.deepEqual([known.told, known.hosts()], [[false], ["other"]]);
  // While this device's settings are read the answer holds all the same, and nothing is written.
  const unread = sidebarRow([], false);
  unread.answer.there = true;
  assert.equal(unread.shown(), true);
  assert.deepEqual(unread.hosts(), []);
  // The list keeps the newest hosts, each once.
  const many = Array.from({ length: MAX_THREADS_HOSTS }, (_, i) => `h${i}`);
  assert.deepEqual(threadsHostsWith(many, "h", true).slice(-1), ["h"]);
  assert.equal(threadsHostsWith(many, "h", true).length, MAX_THREADS_HOSTS);
  assert.deepEqual(threadsHostsWith(["h", "a"], "h", true), ["a", "h"]);
});

test("B304: the sidebar's row asks the host also while the messages settings can't be read, as threads may be left; only while they load it waits", () => {
  const asks = (status: string) => {
    let enabled: boolean | undefined;
    const there = mounted<[], boolean | null>("client/sb-threads-screen.tsx", "useThreadsThere", {
      ...{ settingsDefinition: {}, threadsThereRpc: {}, SB_THREADS_THERE_KEY: ["there"], THERE_MS: 1 },
      useSettings: () => ({ status, revision: "1" }),
      useRpc: () => () => Promise.resolve({ there: true }),
      useQuery: (query: { enabled: boolean }) => ({ data: (enabled = query.enabled) ? { there: true } : undefined }),
    })();
    assert.equal(there, enabled === true ? true : null);
    return enabled;
  };
  assert.deepEqual(["loading", "ready", "invalid", "error"].map(asks), [false, true, true, true]);
});

/**
 * The screen and the Messages tab's card on `n` threads Paseo lists (its list has no cap, so the sizes go far past any
 * real host), in every state, created in no order, with as many of the document's schedules and routes, grown past
 * their cap (`MAX_LIST`): the views read the document as given, so a walk over one list per entry of another grows
 * with the square of `n`.
 */
const THREADS_SIZES = [1_000, 10_000];

/*
 * Input shapes of the TH4 cost test (docs/classes/more-than-linear-work.md). Every list grows: the threads, and the
 * document's schedules and routes with them, which the screen's note reads (`phaseView`). The threads come in no order
 * and in every state, so the sort and the split by state have work to do. The hit at the end or missing, shared keys and
 * duplicates do not apply: the views look up no entry by a key, they sort the threads and split them by state. Chains
 * do not apply: no thread refers to another.
 */
test("TH4: the screen and the Messages tab's card are made in linear time: 1000 and 10000 threads Paseo lists, in every state and no order, with as many of the document's schedules and routes grown past their cap", () => {
  const valuesOf = (n: number): Settings => ({
    ...ON,
    schedules: Array.from({ length: n }, (_, i) => ({ scheduleId: `own-${i}`, push: i % 2 === 0 })),
    pairs: Array.from({ length: n }, (_, i) => ({
      ...RULE,
      fromProject: `prj_from_${i}`,
      toProject: `prj_to_${i}`,
    })),
  });
  const start = Date.parse(ROW.created);
  const rows = (n: number): { values: Settings; list: ThreadRow[] } => ({
    values: valuesOf(n),
    list: Array.from({ length: n }, (_, i) => ({
      ...ROW,
      agentId: `agent-${i}`,
      title: i % 7 === 0 ? null : `Thread ${i}`,
      // Spread over the 7 days in no order, so the sort has work to do.
      created: new Date(start - ((i * 7919) % n) * 60_000).toISOString(),
      state: THREAD_STATES[i % THREAD_STATES.length]!,
      done: i % 3 === 0,
      origin: ORIGIN_STATES[i % ORIGIN_STATES.length]!,
      repliesLeft: i % 5,
    })),
  });
  linearOnLongList(
    "threadsView and threadsCard",
    "threads, schedules and routes",
    { at: THREADS_SIZES, ceilingMs: 2000 },
    rows,
    ({ values, list }) => {
      threadsView(input({ document: read(values), read: listed(list) }));
      threadsCard(read(list));
    },
  );
});

test("the page never says Threads again: Paseo writes the screen's title over it, and no head or title of the page is that word", () => {
  const screen = readFileSync(join(ROOT, "client/sb-threads-screen.tsx"), "utf8");
  assert.doesNotMatch(screen, /ScreenTitle|THREADS_TEXTS\.(?:title|entry)/);
  for (const list of [[], [ROW], [ROW, { ...ROW, agentId: "t2", state: "archived" as const }]]) {
    const view = threadsView(input({ read: listed(list) }));
    assert.ok(![view.title, view.finishedTitle].some((title) => /^threads/i.test(title)));
  }
});
