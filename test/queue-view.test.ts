// What the Queue tab says (client/queue-view.ts): each state, cause and reason the daemon's status can have, each press
// and each answer to it, beside the words of the design (`design/README.md` of the agent queue, written here by hand, so
// a changed word is seen). That the daemon finds these states out: test/queue-status.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import {
  addStep,
  closedViews,
  dialogSaid,
  editStep,
  entrySaid,
  entryView,
  firstSteps,
  locked,
  moveView,
  nextOf,
  queuePart,
  reasonText,
  removeFacts,
  saidHolds,
  setsUp,
  settingSaid,
  skipText,
  startOf,
  startOptions,
  statusSaid,
  statusView,
  turnOnView,
  unreadIn,
  whole,
  withoutChat,
  type EntryPress,
  type Names,
  type StatusPress,
  type Typed,
} from "../client/queue-view";
import { clock } from "../client/clock";
import { sendDialogWrite } from "../client/dialog-write";
import { QUEUE_TEXTS } from "../client/queue-texts";
import { EMPTY, type Queue } from "../server/queue/format";
import { REST_MS } from "../server/queue/planner";
import { applyStart, applyStep, nextUp, type Step } from "../server/queue/rules";
import { START_LIMITS } from "../server/queue/start";
import { queueStatus, type Facts } from "../server/queue/status";
import { GB } from "../shared/box-memory";
import {
  queueAnswerSchema,
  queueRefusalSchema,
  queueTextRpc,
  type QueueAnswer,
  type QueueRefusal,
  type QueueStep,
} from "../shared/queue-rpc";
import { queueSettingsSchema } from "../shared/queue-settings";
import {
  entryStatusSchema,
  QUEUE_LIMITS,
  queueStatusSchema,
  standstillSchema,
  UNKNOWN_ACCOUNT,
  waitReasonSchema,
  type Cause,
  type EntryStatus,
  type QueueStatus,
  type WaitReason,
} from "../shared/queue-status";
import { sameData } from "../shared/same-data";
import { next, ORDER, ROOM } from "./queue-fixtures";
import { drawnIn, mounted, type Drawn } from "./source-code";

const NOW = new Date(2026, 0, 14, 15, 12).getTime();
const at = (hour: number, minute: number) => new Date(2026, 0, 14, hour, minute).getTime();
const said = (hour: number, minute: number) => clock(at(hour, minute), NOW);
const NAMES: Names = { models: new Map([["m", "Opus"]]), modes: new Map([["acceptEdits", "Accept File Edits"]]) };

const base = (number: number, title: string) => ({
  number,
  title,
  text: `Do ${title}.`,
  since: at(14, 48),
  waitedForBy: [],
});
const started = {
  agentId: "chat",
  chat: "open" as const,
  asOf: null,
  startedWith: { projectId: "p", model: "m", mode: "acceptEdits" },
};
const waiting = (reason: WaitReason, number = 8): EntryStatus => ({
  ...base(number, "Newsletter form"),
  state: "waiting",
  waits: { on: "none" },
  reason,
});
const ROWS: EntryStatus[] = [
  { ...base(3, "Cart totals"), ...started, state: "yourTurn", why: "rests", waitedForBy: [7] },
  { ...base(6, "Invoice mail"), ...started, state: "working", doing: "turn" },
  { ...waiting({ why: "after", number: 3 }, 7), title: "Checkout texts" },
];

const status = (over: Partial<QueueStatus> = {}): QueueStatus => ({
  state: "running",
  cause: null,
  first: [],
  missing: [],
  settings: {
    is: "read",
    revision: "1",
    values: queueSettingsSchema.parse({ on: true, projectId: "p", model: "m", mode: "acceptEdits" }),
  },
  project: { id: "p", name: "web-shop" },
  revision: 1,
  places: { most: 3, own: 2, others: 0, taken: 2 },
  setup: "room",
  hostMemory: { is: "known", free: 9.44 * GB, needs: 3 * GB, enough: true },
  boxMemory: { is: "known", free: 3.8 * GB, needs: 3 * GB, enough: true },
  account: { is: "room", account: "a", label: "Studio" },
  measuredAt: NOW,
  allKnown: true,
  entries: ROWS,
  closed: [],
  now: NOW,
  ...over,
});
const stopped = (cause: Cause) => status({ state: "stopped", cause });
/** A line as a reader sees it: the state, what asks for a look, then what else there is. */
const shown = ({ state, look, text }: ReturnType<typeof statusView>["line"]) =>
  [state?.word, look, text].filter((part) => part !== undefined && part !== null && part !== "").join(" · ");

const wordsOf = (schema: z.ZodType): unknown[] => {
  const { def } = schema._zod as { def: { entries?: Record<string, unknown>; values?: unknown[] } };
  return def.entries ? Object.values(def.entries) : (def.values ?? []);
};

test("QT1: every cause that stops the queue has the design's sentence in the status row, and says there what to do", () => {
  const causes: Record<Cause["why"], [string, string, StatusPress | null, boolean]> = {
    notStarted: ["web-shop", "Stopped · #3 Cart totals didn't start", null, false],
    startUnclear: ["web-shop", "Stopped · It's not clear whether #3 started", null, false],
    unclear: ["web-shop", "Stopped · It's not clear whether #3 finished", null, false],
    settingsUnread: ["web-shop", "Stopped · The settings can't be read", null, true],
    settingsInvalid: ["web-shop", "Stopped · The settings can't be read", null, true],
    choices: ["web-shop", "Stopped · Its project, model or mode isn't chosen", null, true],
    unreadable: ["web-shop", "Stopped · The queue can't be read", "readAgain", true],
    elsewhere: ["web-shop", "Stopped · The plugin is still being loaded again", null, true],
    unsaved: ["web-shop", "Stopped · The queue can't be saved", "saveAgain", true],
    setup: ["web-shop", "Stopped · Setup keeps chats from starting", null, false],
    gateway: ["web-shop", "Stopped · The Claude gateway has no valid address", null, false],
    project: ["web-shop", "Stopped · Paseo no longer has its project", null, false],
  };
  assert.deepEqual(
    Object.keys(causes).sort(),
    [...standstillSchema.options, "notStarted", "startUnclear", "unclear"].sort(),
  );
  for (const [why, [title, line, press, opens]] of Object.entries(causes)) {
    const view = statusView(
      stopped({ why, ...(why in { notStarted: 1, startUnclear: 1, unclear: 1 } && { number: 3 }) } as Cause),
    );
    assert.deepEqual([view.title, shown(view.line), view.press, view.opens], [title, line, press, opens], why);
    assert.equal(view.line.state?.dot, "bad", why);
    // What the row leaves unsaid stands where it opens by itself.
    if (opens) assert.ok(view.notes.length > 0 && view.facts.length === 0, why);
  }
  const unread = statusView(
    status({ state: "stopped", cause: { why: "settingsUnread" }, settings: { is: "unread" }, project: null }),
  );
  assert.deepEqual([unread.title, unread.project], ["Queue", null]);
  assert.deepEqual(unread.notes, [
    "Nothing starts until they can be read. Chats at work go on, and the entries stay.",
    "Reload stands under Settings, at the end of this tab.",
  ]);
});

test("QT1: running, paused and off say what the design says, and what isn't known is said, never as full or free", () => {
  const places = { most: 3, own: 1, others: null, taken: null };
  const cases: [Partial<QueueStatus>, string, StatusPress, boolean][] = [
    [{}, "Running · 2 of 3 places taken", "pause", false],
    [{ places }, "Running · It's not known how many places are taken", "pause", false],
    [{ setup: "unknown" }, "Running · It's not known whether setup lets chats start", "pause", false],
    [{ measuredAt: null, places }, "Running", "pause", false],
    [{ state: "paused" }, "Paused · Chats at work go on", "resume", true],
    // Paused wins over what stops it too.
    [{ state: "paused", cause: { why: "notStarted", number: 3 } }, "Paused · Chats at work go on", "resume", true],
    [{ state: "off" }, "Off · The entries stay", "turnOn", true],
  ];
  for (const [over, line, press, main] of cases) {
    const view = statusView(status(over));
    assert.deepEqual([shown(view.line), view.press, view.main], [line, press, main]);
  }
  const facts = (over: Partial<QueueStatus>) =>
    Object.fromEntries(statusView(status(over)).facts.map(({ label, value }) => [label, value]));
  assert.deepEqual(facts({}), {
    "Taken by": "2 entries, no other chats",
    "Free memory": "9.4 GB, a start needs 3 GB",
    "Free in the box": "3.8 GB, a start needs 3 GB",
  });
  assert.equal(facts({ places: { most: 3, own: 2, others: 1, taken: 3 } })["Taken by"], "2 entries, 1 other chat");
  assert.equal("Taken by" in facts({ places: { most: 3, own: 0, others: 0, taken: 0 } }), false);
  const unknown = { hostMemory: { is: "unknown" }, boxMemory: { is: "unknown" }, allKnown: false } as const;
  assert.deepEqual(facts({ ...unknown, places }), {
    "Taken by": "1 entry; other chats not known",
    "Free memory": "Not known, a start needs 3 GB",
    "Free in the box": "Not known, a start needs 3 GB",
  });
  assert.deepEqual(
    facts({
      state: "paused",
      places: { ...places, own: 1, others: 0, taken: 1 },
      boxMemory: { is: "atRest", needs: 3 * GB },
    }),
    {
      Places: "1 of 3 taken",
      "Free memory": "9.4 GB, a start needs 3 GB",
      "Free in the box": "Not asked, as the box isn't running",
    },
  );
  assert.equal(facts({ state: "paused", places })["Places"], "Not known");
  // What is free is never rounded up to what is needed.
  const tight = { is: "known", free: 2.99 * GB, needs: 3 * GB, enough: false } as const;
  assert.equal(facts({ hostMemory: tight })["Free memory"], "2.9 GB, a start needs 3 GB");
  assert.deepEqual(statusView(status(unknown)).notes, [
    "Nothing starts while one of these is not known. The queue looks again every minute.",
  ]);
});

test("QT1: a queue that can't be saved names the button its row has, also while it is paused or off", () => {
  const cause: Cause = { why: "unsaved" };
  const stays = "Chats at work go on and every entry stays, but nothing starts.";
  const check = "Check that the disk has free space and that Paseo can write to the plugin's data folder";
  for (const [state, press, does] of [
    ["stopped", "saveAgain", `${check}. Then press Try Again: once the queue is saved, it goes on.`],
    ["paused", "resume", `${check} before you press Resume.`],
    ["off", "turnOn", `${check} before you press Turn On.`],
  ] as const) {
    const view = statusView(status({ state, cause }));
    assert.deepEqual([view.press, view.notes], [press, [stays, does]], state);
  }
});

test("QT1: the Claude account's room is told, also why it won't be known by waiting", () => {
  const how = (account: QueueStatus["account"]) => {
    const view = statusView(status({ account, allKnown: account.is !== "unknown" }));
    return [view.account?.title, view.account?.how, view.notes.at(-1) ?? null];
  };
  const later = "Nothing starts while one of these is not known. The queue looks again every minute.";
  const named = { account: "a", label: "Studio" };
  assert.deepEqual(how({ is: "room", ...named }), ["Studio", "Has room", null]);
  assert.deepEqual(how({ is: "none", ...named, until: at(16, 20) }), ["Studio", `No room until ${said(16, 20)}`, null]);
  assert.deepEqual(how({ is: "none", ...named, until: null }), ["Studio", "No room", null]);
  assert.deepEqual(how({ is: "notAsked" }), ["Not known", null, null]);
  const lasting: Partial<Record<(typeof UNKNOWN_ACCOUNT)[number], string>> = {
    noAccount: "The project has no Claude account, so nothing starts. Set one in the Claude accounts tab.",
    noGateway: "Its account has no gateway address to ask, so nothing starts. Set it in the Claude accounts tab.",
    noNumbers:
      "The gateway's answers don't say how much of the account is used, so nothing starts, however long you wait.",
    modelNotChecked:
      "Whether an account has room can't be checked with this model, so nothing starts. Choose another one under Settings.",
  };
  for (const why of UNKNOWN_ACCOUNT) {
    const [, told, note] = how({ is: "unknown", ...named, why, lasting: why in lasting });
    assert.equal(note, lasting[why] ?? later, why);
    assert.equal(told, why === "noAccount" ? null : "Not known whether it has room", why);
  }
});

test("QT2: every reason an entry waits for has the design's sentence", () => {
  const reasons: [WaitReason, string][] = [
    [{ why: "after", number: 3 }, "After #3 Cart totals"],
    [{ why: "notFirst", number: 7 }, "#7 Checkout texts starts first"],
    [{ why: "skipped", number: 2 }, "The entry before it was skipped"],
    [{ why: "off" }, "The queue is off"],
    [{ why: "paused" }, "The queue is paused"],
    [{ why: "stopped", cause: { why: "notStarted", number: 3 } }, "The queue has stopped"],
    [{ why: "stopped", cause: { why: "startUnclear", number: 3 } }, "The queue has stopped"],
    [{ why: "stopped", cause: { why: "unclear", number: 3 } }, "The queue has stopped"],
    [{ why: "stopped", cause: { why: "unsaved" } }, "The queue has stopped"],
    [{ why: "stopped", cause: { why: "unreadable" } }, "The queue has stopped"],
    [{ why: "stopped", cause: { why: "elsewhere" } }, "The queue has stopped"],
    [{ why: "stopped", cause: { why: "settingsUnread" } }, "The settings can't be read"],
    [{ why: "stopped", cause: { why: "settingsInvalid" } }, "The settings can't be read"],
    [{ why: "stopped", cause: { why: "gateway" } }, "The Claude gateway has no valid address"],
    [{ why: "stopped", cause: { why: "setup" } }, "Setup keeps chats from starting"],
    [{ why: "stopped", cause: { why: "choices" } }, "Its project, model or mode isn't chosen"],
    [{ why: "stopped", cause: { why: "project" } }, "Paseo no longer has its project"],
    [{ why: "boxMode" }, "Box mode is off"],
    [{ why: "starting", number: 7 }, "#7 Checkout texts starts first"],
    [{ why: "chatUnknown", number: 6 }, "It's not known how the chat of #6 Invoice mail is"],
    [{ why: "projectUnknown" }, "It's not known whether Paseo has the project"],
    [{ why: "setupUnknown" }, "It's not known whether setup lets chats start"],
    [{ why: "chatsUnknown" }, "It's not known how many places are taken"],
    [{ why: "hostMemoryUnknown" }, "Free memory unknown"],
    [{ why: "boxMemoryUnknown" }, "The box's free memory is unknown"],
    [{ why: "chats", most: 3 }, "All 3 places are taken"],
    [{ why: "chats", most: 1 }, "The one place is taken"],
    [{ why: "hostMemory", free: 2.1 * GB, needs: 3 * GB }, "2.1 GB free, needs 3 GB"],
    [{ why: "boxMemory", free: 1.2 * GB, needs: 3 * GB }, "The box has 1.2 GB free, needs 3 GB"],
    [{ why: "account", until: at(16, 20) }, `No room in the Claude account until ${said(16, 20)}`],
    [{ why: "account", until: null }, "No room in the Claude account"],
    [{ why: "accountUnknown", lasting: false }, "It's not known whether the Claude account has room"],
    [{ why: "accountUnknown", lasting: true }, "The Claude account's room can't be checked"],
    [{ why: "rests", until: NOW }, "The last start was less than 2 minutes ago"],
    [{ why: "next" }, "It starts next"],
  ];
  const all = waitReasonSchema.options.flatMap((option) => wordsOf(option.shape.why));
  assert.deepEqual([...new Set(reasons.map(([{ why }]) => why))].sort(), [...all].sort());
  const causes = reasons.flatMap(([reason]) => (reason.why === "stopped" ? [reason.cause.why] : []));
  assert.deepEqual(causes.sort(), [...standstillSchema.options, "notStarted", "startUnclear", "unclear"].sort());
  for (const [reason, text] of reasons) {
    assert.equal(reasonText(reason, status()), text);
    const row = entryView(waiting(reason), status(), NAMES);
    assert.equal(shown(row.line), `Waiting · ${text}`);
    assert.equal(row.press, reason.why === "skipped" ? "edit" : null);
  }
});

test("QT2: every state of an entry has the design's words, button and sign", () => {
  type Row = [EntryStatus, string, EntryPress | null, unknown];
  const of = (more: object, number = 3): EntryStatus =>
    ({ ...base(number, "Cart totals"), ...started, detail: null, ...more }) as unknown as EntryStatus;
  const [chat, danger, warning] = [{ icon: "MessageSquare" }, { tone: "danger" }, { tone: "warning" }];
  const rows: Row[] = [
    [waiting({ why: "next" }), "Waiting · It starts next", null, { icon: "Clock" }],
    [of({ state: "starting", chat: "unknown" }), "Starting… · Takes up to 2 minutes", null, chat],
    [of({ state: "working", doing: "turn" }), `Working · Since ${said(14, 48)}`, "openChat", chat],
    [of({ state: "working", doing: "background" }), "Working · Something runs in the background", "openChat", chat],
    [of({ state: "working", doing: "account" }), "Waits for a Claude account", "openChat", chat],
    [of({ state: "needsYou", why: "question" }), "Needs you · It asks a question", "openChat", chat],
    [of({ state: "needsYou", why: "failed" }), "Needs you · Its last turn failed", "openChat", chat],
    [of({ state: "needsYou", why: "interrupted" }), "Needs you · Interrupted by a restart", "goOn", chat],
    [of({ state: "needsYou", why: "unclear" }), "Needs you · It's not clear whether it finished", "openChat", chat],
    [of({ state: "yourTurn", why: "rests" }), "Your turn · It's done or asking", "openChat", chat],
    [of({ state: "yourTurn", why: "archived", chat: "archived" }), "Your turn · The chat was archived", null, chat],
    [of({ state: "yourTurn", why: "gone", chat: "gone" }), "Your turn · The chat was deleted", null, chat],
    [of({ state: "notStarted", why: "failed", chat: "unknown" }), "Not started · It failed", "tryAgain", danger],
    [
      of({ state: "notStarted", why: "elsewhere" }),
      "Not started · Its chat came up in another project",
      "tryAgain",
      danger,
    ],
    [
      of({ state: "startUnclear", why: "noChat", chat: "unknown" }),
      "Start unclear · There may be no chat",
      "tryAgain",
      warning,
    ],
    [
      of({ state: "startUnclear", why: "noTask" }),
      "Start unclear · The chat may not have its task",
      "openChat",
      warning,
    ],
  ];
  // Each state with each of its reasons, as the schema names them, so none is left out here.
  const kinds = entryStatusSchema.options.flatMap((option) => {
    const [state] = wordsOf(option.shape.state);
    const more = "why" in option.shape ? option.shape.why : "doing" in option.shape ? option.shape.doing : null;
    return more === null ? [String(state)] : wordsOf(more).map((why) => `${String(state)} ${String(why)}`);
  });
  const kindOf = (entry: EntryStatus) =>
    ["why" in entry ? entry.why : "doing" in entry ? entry.doing : null].map((why) =>
      why === null ? entry.state : `${entry.state} ${why}`,
    )[0]!;
  assert.deepEqual(rows.map(([entry]) => kindOf(entry)).sort(), kinds.sort());
  for (const [entry, line, press, lead] of rows) {
    const view = entryView(entry, status(), NAMES);
    assert.deepEqual([shown(view.line), view.press, view.lead], [line, press, lead], kindOf(entry));
    if (
      !("asOf" in entry) ||
      entry.state === "starting" ||
      entry.state === "notStarted" ||
      entry.state === "startUnclear"
    )
      continue;
    const silent = entryView({ ...entry, asOf: at(14, 48) }, status(), NAMES);
    assert.equal(shown(silent.line), `${view.word} as of ${said(14, 48)} · Paseo doesn't answer`, kindOf(entry));
    assert.equal(silent.line.state?.dot, "off", "nothing green, as nobody knows whether it still runs");
  }
});

test("QT3: an opened entry says what the design says, and has its buttons in the design's order", () => {
  const view = (entry: EntryStatus, over: Partial<QueueStatus> = {}) => entryView(entry, status(over), NAMES);
  const opened = (entry: EntryStatus) => {
    const { facts, notes, presses, opens } = view(entry);
    return [facts.map(({ label, value }) => `${label}: ${value}`), notes, presses, opens];
  };
  const startedWith = "Started with: Opus, Accept File Edits";
  const closes = (then = "") =>
    `Press Merged after you have merged its pull request, or Done where there is none. That closes the entry${then}.`;
  assert.deepEqual(opened(ROWS[0]!), [
    [`Resting since: ${said(14, 48)}`, "Waits for it: #7 Checkout texts", startedWith, "Task: Do Cart totals."],
    [closes(", and #7 Checkout texts may start")],
    ["merged", "done", "skip"],
    false,
  ]);
  assert.deepEqual(view({ ...ROWS[0]!, waitedForBy: [6, 7] }).notes, [closes(", and 2 entries may start")]);
  assert.deepEqual(opened(ROWS[1]!), [[startedWith, "Task: Do Invoice mail."], [], [], false]);
  assert.deepEqual(opened(waiting({ why: "next" })), [
    [`Added: ${said(14, 48)}`, "Task: Do Newsletter form."],
    [],
    ["edit", "move", "remove"],
    false,
  ]);
  const of = (more: object): EntryStatus =>
    ({ ...base(6, "Invoice mail"), ...started, detail: null, ...more }) as unknown as EntryStatus;
  assert.deepEqual(opened(of({ state: "needsYou", why: "interrupted" })), [
    [`Interrupted: ${said(14, 48)}`, startedWith],
    ["Continue sends the chat “Continue.” What it ran in the background is gone.", closes()],
    ["openChat", "merged", "done", "skip"],
    false,
  ]);
  assert.deepEqual(opened(of({ state: "needsYou", why: "failed", detail: "No such model" })), [
    ["Reason: No such model", startedWith],
    [closes()],
    ["merged", "done", "skip"],
    false,
  ]);
  assert.deepEqual(opened(of({ state: "needsYou", why: "unclear" })), [
    [`Not clear since: ${said(14, 48)}`, startedWith],
    [
      "Nothing else starts until you close this entry or its chat works again. Open Chat shows how far it got.",
      closes(),
    ],
    ["merged", "done", "skip"],
    true,
  ]);
  const until = "Nothing else starts until this entry has started or is skipped.";
  assert.deepEqual(opened(of({ state: "notStarted", why: "failed", detail: "The image is missing" })), [
    ["Reason: The image is missing", startedWith, "Task: Do Invoice mail."],
    [until],
    ["skip"],
    true,
  ]);
  assert.deepEqual(opened(of({ state: "startUnclear", why: "noTask" })), [
    [startedWith, "Task: Do Invoice mail."],
    ["Open Chat shows whether the task is there. Try Again looks first and sends it only if it's missing.", until],
    ["tryAgain", "skip"],
    true,
  ]);
  assert.deepEqual(opened(of({ state: "startUnclear", why: "noChat", chat: "unknown" })), [
    [startedWith, "Task: Do Invoice mail."],
    ["Try Again looks for the chat first and makes no second one.", until],
    ["skip"],
    true,
  ]);
  // A mode Paseo doesn't name any more is said by its ID.
  assert.match(
    entryView(ROWS[1]!, status(), { models: new Map(), modes: new Map() }).facts[0]!.value,
    /^m, acceptEdits$/,
  );
});

test("QT3: the main button is that of the entry in the way, else of the first that waits for the owner, never beside another one", () => {
  const next = (over: Partial<QueueStatus> = {}) => {
    const now = status(over);
    return nextOf(
      now,
      (now.entries ?? []).map((entry) => entryView(entry, now, NAMES)),
    );
  };
  assert.equal(next(), 3);
  const failed = { ...ROWS[1]!, state: "notStarted", why: "failed", detail: null } as EntryStatus;
  const entries = [ROWS[0]!, failed];
  assert.equal(next({ entries, state: "stopped", cause: { why: "notStarted", number: 6 } }), 6);
  assert.equal(next({ state: "paused" }), null, "Resume is the main one");
  assert.equal(next({ first: ["setup"], state: "stopped", cause: { why: "setup" } }), null, "a step stands above");
  assert.equal(next({ entries: ROWS.slice(1) }), null);
  assert.equal(next({ entries: [waiting({ why: "skipped", number: 2 })] }), 8);
});

test("QT4: what is to be done first is told in its order, and locks what the daemon refuses", () => {
  const steps = (first: QueueStatus["first"]) => {
    const { steps, title, doFirst } = firstSteps({ first });
    return [title, steps.map((step) => `${step.title}: ${step.line} (${step.tab})`), doFirst, locked({ first })];
  };
  const box = "Set up box mode: The queue works only with it; the Boxes tab leads through it (boxes)";
  const gateway =
    "Set the Claude gateway: It tells whether an account has room; it's set in the Claude accounts tab (claude)";
  assert.deepEqual(steps(["boxMode", "gateway"]), [
    "To do first · 2 steps left",
    [box, gateway],
    "Do the steps above first",
    true,
  ]);
  assert.deepEqual(steps(["setup"]), [
    "To do first · 1 step left",
    ["Finish the setup: A step there keeps chats from starting; the Boxes tab shows it (boxes)"],
    "Do the step above first",
    true,
  ]);
  assert.deepEqual(steps(["gateway"]), ["To do first · 1 step left", [gateway], "Do the step above first", false]);
  const off = { state: "off", entries: [], closed: [] } as const;
  assert.equal(setsUp(status({ ...off, entries: [], closed: [] })), true, "off, with nothing in it so far");
  assert.equal(setsUp(status({ state: "off", missing: ["mode"] })), true);
  assert.equal(setsUp(status({ state: "off" })), false, "turned off again");
  assert.equal(setsUp(status({ entries: [], closed: [] })), false);
  const { choose } = QUEUE_TEXTS.setUp;
  assert.deepEqual(
    [choose(["mode"]), choose(["project", "mode"]), choose(["project", "model", "mode"])],
    ["Choose a mode first", "Choose a project and a mode first", "Choose a project, a model and a mode first"],
  );
});

test("QT4: the queue can be turned on once nothing is to be done first and all three are chosen, the model also as shown", () => {
  const off = status({ state: "off", entries: [] });
  assert.deepEqual(turnOnView(off, false), { hint: "Nothing starts until you add an entry", ready: true });
  assert.deepEqual(turnOnView({ ...off, missing: ["model"] }, false), { hint: "Choose a model first", ready: false });
  assert.equal(turnOnView({ ...off, missing: ["model"] }, true).ready, true, "Paseo's default stands there as chosen");
  assert.deepEqual(turnOnView({ ...off, missing: ["model", "mode"] }, true), {
    hint: "Choose a mode first",
    ready: false,
  });
  assert.deepEqual(turnOnView({ ...off, first: ["gateway"] }, true), { hint: "Do the step above first", ready: false });
});

/** The daemon doesn't say of a queue that is off whether it is paused too. */
const STARTS = (entry: string) => `${entry} starts as soon as there is room, unless the queue is paused`;

test("QT4: beside Turn On stands which entry starts then, and that nothing does only where none is open", () => {
  const hint = (over: Partial<QueueStatus>) => turnOnView(status({ state: "off", ...over }), true).hint;
  const nextUp = [ROWS[0]!, waiting({ why: "off" }), waiting({ why: "notFirst", number: 8 }, 9)];
  const goesOn = "The queue goes on with its open entries, unless it is paused";
  assert.equal(hint({ entries: [] }), "Nothing starts until you add an entry");
  // As after Reset…, which leaves the entries: the model stands there as Paseo's default.
  assert.equal(hint({ missing: ["model"], entries: nextUp }), STARTS("#8 Newsletter form"));
  const failed: Cause = { why: "notStarted", number: 3 };
  assert.equal(hint({ entries: nextUp, cause: failed }), "#3 Cart totals didn't start, so nothing starts yet");
  assert.equal(hint({ entries: ROWS }), goesOn, "the one that waits does so for another one");
  assert.equal(hint({ entries: null, cause: { why: "unreadable" } }), "The queue can't be read, so nothing starts yet");
  assert.equal(hint({ entries: null }), "It's not known yet which entries are open");
});

test("QT4: what stands beside Turn On holds after the press, also of a queue that is paused, stopped or waits for its owner", () => {
  const start = ["start", { do: "works", agentId: "chat" }] as const;
  const rests = [...start, { do: "yourTurn", agentId: "chat", why: "rests" }] as const;
  const failed = { do: "notStarted", agentId: "chat", outcome: "failed", detail: null } as const;
  const waits = "The open entries wait for you, so nothing starts yet";
  const cases: [string, Parameters<typeof told>, boolean, string, QueueStatus["state"], WaitReason["why"] | null][] = [
    ["next", [newEntry("a")], false, STARTS("#1 a"), "running", "next"],
    ["paused", [newEntry("a"), { do: "pause", paused: true }], false, STARTS("#1 a"), "paused", "paused"],
    [
      "not started",
      [newEntry("a"), newEntry("b", "none"), "start", failed],
      false,
      "#1 a didn't start, so nothing starts yet",
      "stopped",
      "stopped",
    ],
    ["unsaved", [newEntry("a")], true, "The queue can't be saved, so nothing starts yet", "stopped", "stopped"],
    ["skipped", [newEntry("a"), newEntry("b"), ...SKIPPED], false, waits, "running", "skipped"],
    ["rests", [newEntry("a"), newEntry("b"), ...rests], false, waits, "running", "after"],
    [
      "works, paused",
      [newEntry("a"), newEntry("b"), ...start, { do: "pause", paused: true }],
      false,
      "The queue goes on with its open entries, unless it is paused",
      "paused",
      "after",
    ],
  ];
  for (const [name, steps, unsaved, hint, state, why] of cases) {
    const { facts, queue } = told(...steps);
    const says = (on: boolean) => {
      const values = queueSettingsSchema.parse({ on, projectId: "p", model: on ? "m" : null, mode: "acceptEdits" });
      const now = {
        ...facts,
        settings: { is: "read", revision: "1", values } as const,
        held: { is: "read", queue, unsaved } as Facts["held"],
        projects: [{ id: "p", name: "web-shop", folder: "/srv/web-shop" }],
      };
      return queueStatus(now, (account) => account);
    };
    // As after Reset…: the model stands there as Paseo's default.
    assert.equal(setsUp(says(false)), true, name);
    assert.deepEqual(turnOnView(says(false), true), { hint, ready: true }, name);
    const after = says(true);
    const waiting = after.entries!.find((entry) => entry.state === "waiting");
    assert.deepEqual([after.state, waiting?.reason.why ?? null], [state, why], name);
  }
});

test("QT1: the head says that not everything could be read, of what the tab should show alone", () => {
  assert.equal(unreadIn(status()), false);
  assert.equal(unreadIn(status({ allKnown: false })), true);
  assert.equal(unreadIn(status({ allKnown: false, measuredAt: null })), false, "nothing was measured so far");
  for (const why of ["unreadable", "settingsUnread", "settingsInvalid"] as const)
    assert.equal(unreadIn(stopped({ why })), true, why);
  // The numbers are not shown beside this one, so nothing is missing.
  assert.equal(unreadIn({ ...stopped({ why: "elsewhere" }), allKnown: false }), false);
});

test("QT3: in an app that gives a tab no way to a chat no button leads to one, and every other one stays", () => {
  const now = status();
  for (const row of ROWS) {
    const view = entryView(row, now, NAMES);
    const bare = withoutChat(view);
    assert.ok(bare.press !== "openChat" && !bare.presses.includes("openChat"), row.title);
    assert.deepEqual({ ...bare, press: null, presses: [] }, { ...view, press: null, presses: [] });
    assert.deepEqual(
      bare.presses,
      view.presses.filter((press) => press !== "openChat"),
    );
  }
  assert.equal(entryView(ROWS[0]!, now, NAMES).press, "openChat");
});

test("QT4: the closed entries say how and when, the newest first, and which still hold their task", () => {
  const closed: QueueStatus["closed"] = [
    { number: 1, title: "Login page", text: null, how: "merged", at: at(10, 2) },
    { number: 2, title: "Product texts", text: null, how: "done", at: at(11, 45) },
    { number: 3, title: "Price filter", text: null, how: "skipped", at: at(12, 30) },
    { number: 4, title: "Address form", text: "Split it.", how: "skipped", at: at(13, 20) },
  ];
  assert.deepEqual(
    closedViews({ closed, now: NOW }).map(({ title, line, kept }) => [title, line, kept]),
    [
      ["#4 Address form", `Skipped at ${said(13, 20)}. No chat is known to have its task.`, true],
      ["#3 Price filter", `Skipped at ${said(12, 30)}`, false],
      ["#2 Product texts", `Done at ${said(11, 45)}`, false],
      ["#1 Login page", `Merged at ${said(10, 2)}`, false],
    ],
  );
});

/** Each answer there is, one of each refusal. */
const ANSWERS: QueueAnswer[] = [
  { is: "done" },
  { is: "held", reason: { why: "next" } },
  { is: "unsaved" },
  { is: "unknown" },
  { is: "unreadable" },
  { is: "elsewhere" },
  { is: "stopped" },
  ...queueRefusalSchema.options.map((why) => ({ is: "refused" as const, why })),
];

test("QT5: every answer to a press has a sentence of the design under its row, and only one that went through has none", () => {
  assert.deepEqual(
    [...new Set(ANSWERS.map(({ is }) => is))].sort(),
    queueAnswerSchema.options.flatMap((option) => wordsOf(option.shape.is)).sort(),
  );
  const row = entryView(ROWS[0]!, status(), NAMES);
  const say = (answer: QueueAnswer, press: EntryPress = "merged", at = row) =>
    entrySaid(answer, press, at, status())?.text ?? null;
  for (const answer of ANSWERS) {
    const texts = [
      say(answer),
      statusSaid(answer, "pause")?.text ?? null,
      settingSaid(answer)?.text ?? null,
      ...(["add", "edit", "other"] as const).map((dialog) => dialogSaid(answer, dialog)),
    ];
    for (const text of texts)
      if (answer.is === "done") assert.equal(text, null);
      else assert.match(text ?? "", /^[A-Z0-9].*\.$/, JSON.stringify(answer));
  }
  const refused = (why: QueueRefusal): QueueAnswer => ({ is: "refused", why });
  assert.equal(say({ is: "unsaved" }), "Merged couldn't be saved, so nothing starts. Press Merged again below.");
  assert.equal(
    say(refused("stale"), "done"),
    "The queue had changed, so Done did nothing. Look at it, then press Done again below.",
  );
  assert.equal(
    say({ is: "unknown" }),
    "It's not known whether Merged was saved. If the entry still says Your turn, press Merged again below.",
  );
  const inRow = { word: "Not started", press: "tryAgain" } as typeof row;
  assert.equal(
    say(refused("stale"), "tryAgain", inRow),
    "The queue had changed, so Try Again did nothing. Look at it, then press Try Again again.",
  );
  assert.equal(say({ is: "unknown" }, "goOn"), "It's not known whether Continue was sent. Open Chat shows it.");
  const held = (reason: WaitReason) => say({ is: "held", reason }, "tryAgain", inRow);
  assert.equal(
    held({ why: "hostMemory", free: 2.1 * GB, needs: 3 * GB }),
    "Not tried again: 2.1 GB free, needs 3 GB. Press Try Again once there is room.",
  );
  assert.equal(
    held({ why: "chats", most: 3 }),
    "Not tried again: all 3 places are taken. Press Try Again once there is room.",
  );
  assert.equal(held({ why: "paused" }), "Not tried again: the queue is paused. Press Resume above first.");
  assert.equal(
    held({ why: "stopped", cause: { why: "project" } }),
    "Not tried again: Paseo no longer has its project.",
  );
  assert.equal(held({ why: "setupUnknown" }), "Not tried again: it's not known whether setup lets chats start.");
  assert.equal(say({ is: "stopped" }), "The plugin has stopped, so nothing was changed.");
  const status_ = (answer: QueueAnswer, press: StatusPress | "turnOff") => statusSaid(answer, press)?.text;
  assert.equal(status_({ is: "unsaved" }, "pause"), "Pause couldn't be saved. Press Pause again.");
  assert.equal(
    status_({ is: "unsaved" }, "saveAgain"),
    "The queue still can't be saved. Check the disk and the folder, then press Try Again.",
  );
  assert.equal(
    status_({ is: "unreadable" }, "readAgain"),
    "The queue still can't be read. Look at the file, then press Read Again.",
  );
  assert.equal(dialogSaid({ is: "unsaved" }, "add"), "It couldn't be saved. Your text is still here, so try again.");
  assert.equal(
    dialogSaid({ is: "unknown" }, "add"),
    "It's not known whether it was saved. Look at the list before you add it again.",
  );
  assert.equal(
    dialogSaid(refused("stale"), "edit"),
    "The queue changed in another window and was read again. Your text is still here.",
  );
});

test("QT5: that the queue still can't be read or saved is said only as long as its row offers that press", () => {
  for (const [answer, press] of [
    [{ is: "unreadable" }, "readAgain"],
    [{ is: "unsaved" }, "saveAgain"],
  ] as const) {
    const said = statusSaid(answer, press)!;
    assert.equal(saidHolds(said, press), true, press);
    for (const now of ["pause", "resume", "turnOn", null] as const) assert.equal(saidHolds(said, now), false, press);
  }
  // What became of a change stays until it is read: the row offers another press by then.
  assert.equal(saidHolds(statusSaid({ is: "unsaved" }, "pause")!, "saveAgain"), true);
});

const line = (...of: [number, string, EntryStatus | null][]): EntryStatus[] =>
  of.map(([number, title, entry]) => ({ ...(entry ?? waiting({ why: "next" })), number, title }));
const after = (number: number): EntryStatus =>
  ({ ...waiting({ why: "after", number }), waits: { on: "entry", number } }) as EntryStatus;
/** The design's line: each after the one above it. */
const CHAIN = line(
  [3, "Cart totals", ROWS[0]!],
  [6, "Invoice mail", ROWS[1]!],
  [7, "Checkout texts", after(3)],
  [8, "Newsletter form", after(7)],
  [9, "Order history", after(8)],
);

test("QT6: the dialogs say who waits for whom after the press, as the daemon does it", () => {
  const words = new Map([[7, "Waiting"]]);
  const here = moveView(CHAIN, 9, undefined, words)!;
  assert.deepEqual([here.before, here.moved, here.down], [null, false, null]);
  const up = moveView(CHAIN, 9, here.up!.before, words)!;
  assert.deepEqual(
    up.rows.map(({ title, line, moves }) => [title, line, moves]),
    [
      ["#3 Cart totals", "", false],
      ["#6 Invoice mail", "", false],
      ["#7 Checkout texts", "Waiting", false],
      ["#9 Order history", "", true],
      ["#8 Newsletter form", "", false],
    ],
  );
  assert.deepEqual([up.before, up.moved], [8, true]);
  assert.deepEqual(up.facts, [
    { label: "Then waits for", value: "#7 Checkout texts" },
    { label: "Waits for it", value: "#8 Newsletter form" },
  ]);
  assert.equal(moveView(CHAIN, 9, up.down!.before, words)!.moved, false, "down again it stands where it was");
  // What it was put above has gone meanwhile.
  assert.equal(moveView(CHAIN, 9, 99, words)!.moved, false);
  assert.equal(moveView(CHAIN, 3, null, words), null, "one with a chat doesn't move");
  const beside = CHAIN.map((e) => (e.number === 9 ? ({ ...e, waits: { on: "none" } } as EntryStatus) : e));
  assert.equal(moveView(beside, 9, 8, words)!.facts[0]!.value, "Nothing, as you chose");
  assert.deepEqual(removeFacts(CHAIN, 8), [
    { label: "Waits for it", value: "#9 Order history; then it waits for #7 Checkout texts" },
  ]);
  assert.deepEqual(removeFacts(CHAIN, 9), []);
  assert.match(skipText(ROWS[0]!).text, /Its chat stays as it is and counts/);
  assert.match(
    skipText({ ...ROWS[0]!, state: "notStarted", why: "failed", detail: null } as EntryStatus).text,
    /Its task stays under Closed\.$/,
  );
  assert.equal(
    skipText({ ...ROWS[0]!, state: "startUnclear", why: "noTask", detail: null } as EntryStatus).facts.length,
    2,
  );
});

/** The entries as the daemon tells them of the queue `steps` made; `start` reserves the start of the next one. */
function told(...steps: (Step | "start")[]): { queue: Queue; facts: Facts; entries: EntryStatus[] } {
  const ids = { agentId: "chat", key: "key" };
  const queue = steps.reduce<Queue>((before, step) => {
    const made =
      step === "start"
        ? applyStart(before, false, ROOM, { ...next(nextUp(before)!.number), order: ORDER }, ids, NOW)
        : applyStep(before, step, NOW);
    assert.ok(made.ok, JSON.stringify(step));
    return made.queue;
  }, EMPTY);
  const facts: Facts = {
    here: "here",
    settings: status().settings,
    held: { is: "read", queue, unsaved: false } as Facts["held"],
    projects: null,
    projectsBefore: null,
    gateway: true,
    chats: new Map(),
    measured: null,
    setup: null,
    restsUntil: null,
    now: NOW,
  };
  return { queue, facts, entries: queueStatus(facts, (account) => account).entries! };
}
const newEntry = (title: string, waits: "above" | "none" = "above") =>
  ({ do: "add", title, text: `Do ${title}.`, waits }) as const;
/** #1 rests and was skipped, and what waited for it stays: with nothing above it, or with an entry that runs beside. */
const SKIPPED = [
  "start",
  { do: "works", agentId: "chat" },
  { do: "yourTurn", agentId: "chat", why: "rests" },
  { do: "skip", number: 1, others: "stay" },
] as const;

/** What the Edit dialog of `number` offers, the one chosen marked, and what the queue makes of each once it is saved. */
function editing({ queue, entries }: ReturnType<typeof told>, number: number): string[] {
  const entry = entries.find((e) => e.number === number)!;
  const was = { title: entry.title, text: entry.text, start: startOf(entries, number) };
  const options = startOptions(entries, number);
  return options.map(({ is, label }) => {
    const typed: Typed = { ...was, start: is };
    assert.ok(whole(typed, options), label);
    const step = editStep(number, typed, was);
    const sign = was.start === is ? "[x]" : "[ ]";
    if (step === null) return `${sign} ${label}: as it is`;
    const made = applyStep(queue, step as Step, NOW);
    assert.ok(made.ok);
    const saved = made.queue.entries.find((e) => e.number === number);
    assert.ok(saved?.state === "waiting");
    const { waits } = saved;
    return `${sign} ${label}: ${"number" in waits ? `${waits.on} ${waits.number}` : waits.on}`;
  });
}

test("QT6: Edit offers when an entry starts, and names as chosen what it waits for now, also where another entry stands between", () => {
  assert.deepEqual(editing(told(newEntry("a"), newEntry("b")), 2), [
    "[x] After #1 a: as it is",
    "[ ] Doesn't wait, runs beside the others: none",
  ]);
  // One that doesn't wait stands between the two.
  const apart = told(newEntry("a"), newEntry("b"), newEntry("c", "none"), { do: "move", number: 3, before: 2 });
  assert.deepEqual(editing(apart, 2), [
    "[x] After #1 a: as it is",
    "[ ] After #3 c: entry 3",
    "[ ] Doesn't wait, runs beside the others: none",
  ]);
  assert.deepEqual(editing(apart, 3), [
    "[ ] After #1 a: entry 1",
    "[x] Doesn't wait, runs beside the others: as it is",
  ]);
  assert.deepEqual(editing(told(newEntry("a")), 1), [], "the first of the line waits for nothing already");
  // A new entry.
  assert.deepEqual(startOptions(apart.entries, null), [
    { is: "above", label: "After #2 b" },
    { is: "none", label: "Doesn't wait, runs beside the others" },
  ]);
  assert.deepEqual([startOf([], null), startOptions([], null)], ["above", []]);
});

test("QT6: an entry whose one before was skipped can be told to start, also as the first of the list, and nothing is chosen for it", () => {
  const first = told(newEntry("a"), newEntry("b"), ...SKIPPED);
  assert.deepEqual(editing(first, 2), ["[ ] It may start: settled"]);
  const second = told(
    newEntry("a"),
    newEntry("b"),
    newEntry("c", "none"),
    { do: "move", number: 3, before: 2 },
    ...SKIPPED,
  );
  assert.deepEqual(editing(second, 2), ["[ ] After #3 c: entry 3", "[ ] Doesn't wait, runs beside the others: none"]);
  const typed: Typed = { title: "b", text: "Do b.", start: startOf(first.entries, 2) };
  assert.equal(whole(typed, startOptions(first.entries, 2)), false, "nothing is chosen for the owner");
});

test("QT6: what a dialog takes as typed the daemon takes too, and only what was changed is sent", () => {
  const text = "Do it.";
  for (const title of ["x".repeat(QUEUE_LIMITS.title), `${"x".repeat(QUEUE_LIMITS.title - 1)}  `, "  a "]) {
    const typed: Typed = { title, text, start: "above" };
    assert.ok(whole(typed, []));
    assert.ok(applyStep(EMPTY, addStep(typed) as Step, NOW).ok, `${title.length} characters`);
  }
  assert.equal(whole({ title: "x".repeat(QUEUE_LIMITS.title + 1), text, start: "above" }, []), false);
  const was = { title: "a", text, start: "now" } as const;
  assert.equal(editStep(1, { ...was, title: "a " }, was), null);
  assert.deepEqual(editStep(1, { ...was, title: " b" }, was), { do: "edit", number: 1, title: "b" });
  assert.deepEqual(editStep(1, { ...was, start: "none" }, was), { do: "edit", number: 1, waits: "none" });
});

test("QT6: Save in Edit Entry says of an entry deleted elsewhere that it is gone, and that it can't be read only where that is so", async () => {
  const { queue, entries } = told(newEntry("a"), newEntry("b"));
  const opened = entries[1]!;
  const removed = applyStep(queue, { do: "remove", number: 2 }, NOW);
  assert.ok(removed.ok);
  const settled = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  /** The dialog of #2, open and changed, on a daemon whose queue is `now` (null: it can't be read). */
  const dialog = async () => {
    const daemon = { now: queue as Queue | null, answers: true, asked: 0 };
    const useStep = mounted("client/queue-dialogs.tsx", "useStep", {
      dialogSaid,
      useDialogWrite: (close: () => void) => ({
        busy: false,
        send: (write: () => Promise<boolean>) =>
          void sendDialogWrite({ busy: false, mounted: true }, () => undefined, close, write),
      }),
    });
    const draw = mounted<[object], Drawn>("client/queue-dialogs.tsx", "EditDialog", {
      ...{ D: QUEUE_TEXTS.dialog, T: QUEUE_TEXTS, queueTextRpc, sameData, startOf, startOptions, editStep, whole },
      inTime: (ask: () => Promise<unknown>) => ask(),
      useStep,
      // As `QueueCalls.text`: null also where the queue can't be read.
      useRpc: () => async (asked: { number: number }) => {
        if (!daemon.answers) throw new Error("no answer");
        return { text: daemon.now?.entries.find((e) => e.number === asked.number)?.text ?? null };
      },
    });
    const change = async (_revision: number, step: QueueStep): Promise<QueueAnswer> => {
      daemon.asked++;
      if (daemon.now === null) return { is: "unreadable" };
      const made = applyStep(daemon.now, step as Step, NOW);
      return made.ok ? { is: "done" } : { is: "refused", why: made.refusal.why as QueueRefusal };
    };
    const shown = () =>
      draw({ read: status({ entries }), opened, entry: opened, close: () => undefined, change, gone: () => undefined });
    shown();
    await settled();
    const fields = drawnIn(shown(), "EntryFields")[0]!.props as { typed: Typed; onChange(typed: Typed): void };
    fields.onChange({ ...fields.typed, title: "b, better" });
    const save = async () => {
      (drawnIn(shown(), "DialogButtons")[0]!.props.onConfirm as () => void)();
      await settled();
      return drawnIn(shown(), "Said").at(-1)!.props.text;
    };
    return { daemon, save };
  };
  const unread = "It can't be read right now, so nothing was changed.";
  const one = await dialog();
  one.daemon.now = removed.queue;
  for (const press of ["first", "second"])
    assert.equal(await one.save(), "The entry is no longer there, so nothing was changed.", press);
  one.daemon.now = null;
  assert.equal(await one.save(), unread, "the queue can't be read");
  const { asked } = one.daemon;
  one.daemon.answers = false;
  assert.equal(await one.save(), unread, "no answer");
  assert.equal(one.daemon.asked, asked, "and nothing was sent");
});

test("QT6: Delete says that what waited for an entry waits for the owner's word then, where that one did", () => {
  const { queue, entries } = told(newEntry("a"), newEntry("b"), ...SKIPPED, newEntry("c"));
  const made = applyStep(queue, { do: "remove", number: 2 }, NOW);
  const left = made.ok ? made.queue.entries[0] : undefined;
  assert.deepEqual(left?.state === "waiting" && left.waits, { on: "skipped", number: 1 });
  assert.deepEqual(removeFacts(entries, 2), [{ label: "Waits for it", value: "#3 c; then it waits for your word" }]);
});

test("QT2: how long a start may take, and how long the queue rests after one, is said as it is set", () => {
  const starting = entryView({ ...ROWS[1]!, state: "starting" } as EntryStatus, status(), NAMES);
  assert.equal(starting.line.text, `Takes up to ${START_LIMITS.startMs / 60_000} minutes`);
  const rests = reasonText({ why: "rests", until: NOW }, status());
  assert.equal(rests, `The last start was less than ${REST_MS / 60_000} minutes ago`);
});

test("QT7: the Overview's row says of the queue what its tab says", () => {
  const part = (over: Partial<QueueStatus>) => {
    const { line, pill } = queuePart({ state: "read", value: { ...status(over), looking: false } });
    return [line, pill];
  };
  const quiet = [ROWS[1]!];
  assert.deepEqual(part({ entries: quiet }), ["Running. 2 of 3 places taken.", null]);
  assert.deepEqual(part({}), ["Running. 1 entry waits for you.", "Needs a look"]);
  assert.deepEqual(part({ entries: [ROWS[0]!, { ...ROWS[0]!, number: 9 }] }), [
    "Running. 2 entries wait for you.",
    "Needs a look",
  ]);
  assert.deepEqual(part({ state: "paused" }), ["Paused. Chats at work go on.", null]);
  assert.deepEqual(part({ state: "stopped", cause: { why: "unsaved" } }), [
    "Stopped. The Queue tab says why.",
    "Not working",
  ]);
  assert.deepEqual(part({ state: "off" }), ["Off", "Off"]);
  assert.deepEqual(part({ state: "off", missing: ["mode"] }), [
    "Not set up yet. The Queue tab asks for all it needs.",
    "Not set up",
  ]);
  assert.deepEqual(part({ state: "notHere", first: ["boxMode"], settings: { is: "unread" } }), [
    "Not set up yet. The Queue tab asks for all it needs.",
    "Not set up",
  ]);
  // The status of these tests is one the daemon can send.
  assert.ok(queueStatusSchema.safeParse(status()).success);
});
