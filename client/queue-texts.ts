import { QUEUE_LIMITS } from "../shared/queue-status";
import type { QueueRefusal } from "../shared/queue-rpc";
import { count, listOf } from "./count";
import { quoted } from "./ui-texts";

/*
 * Every word of the Queue tab. An entry is named by its number and title as its row shows it (`#3 Cart totals`); what a
 * sentence says of the daemon's answer is chosen in client/queue-view.ts.
 */

/** Where the plugin's data folder has the queue, as docs/reference.md names it. */
const FILE = "queue/queue.json";
/** An entry's number as every place writes it. */
export const numberSign = (number: number) => "#n".replace("n", String(number));

export const QUEUE_TEXTS = {
  status: "Status",
  entries: "Entries",
  closed: "Closed",
  settings: "Settings",
  /** The status row's title while the project isn't known. */
  queue: "Queue",
  info: [
    "The queue starts one chat after another in its project, as soon as this computer and the Claude account have room.",
    "A new entry waits for the one above it until you press Merged or Done there. A finished chat alone starts nothing.",
    "A chat takes a place while it works or waits for an answer, yours too. An entry keeps its place until you close it, also while its chat rests.",
    "The queue adds one sentence to each task: the chat asks questions only with the question tool.",
  ],
  unread: "The queue's state can't be read",
  unreadHint: "Nothing is known of it here until the plugin answers",
  reload: "Reload",

  first: {
    title: (steps: number) => `To do first · ${count(steps, "step")} left`,
    boxMode: { title: "Set up box mode", line: "The queue works only with it; the Boxes tab leads through it" },
    setup: { title: "Finish the setup", line: "A step there keeps chats from starting; the Boxes tab shows it" },
    gateway: {
      title: "Set the Claude gateway",
      line: "It tells whether an account has room; it's set in the Claude accounts tab",
    },
    doFirst: (steps: number) => (steps === 1 ? "Do the step above first" : "Do the steps above first"),
  },

  setUp: {
    title: "Set up the queue",
    turnOn: "Turn on the queue",
    ready: "Nothing starts until you add an entry",
    /** A queue that is off doesn't say whether it is paused too, and turned on it stays so. */
    starts: (entry: string) => `${entry} starts as soon as there is room, unless the queue is paused`,
    goesOn: "The queue goes on with its open entries, unless it is paused",
    waitsForYou: "The open entries wait for you, so nothing starts yet",
    stopped: (cause: string) => `${cause}, so nothing starts yet`,
    unread: "It's not known yet which entries are open",
    choose: (what: readonly string[]) => `Choose ${listOf(what.map((one) => `a ${one}`))} first`,
  },

  state: { running: "Running", paused: "Paused", off: "Off", stopped: "Stopped" },
  places: (taken: number, most: number) => `${taken} of ${most} places taken`,
  placesUnknown: "It's not known how many places are taken",
  setupUnknown: "It's not known whether setup lets chats start",
  pausedLine: "Chats at work go on",
  offLine: "The entries stay",

  /** What stops the queue, or keeps an entry waiting, the same words in both places. */
  causes: {
    notStarted: (entry: string) => `${entry} didn't start`,
    startUnclear: (number: number) => `It's not clear whether ${numberSign(number)} started`,
    unclear: (number: number) => `It's not clear whether ${numberSign(number)} finished`,
    settingsUnread: "The settings can't be read",
    settingsInvalid: "The settings can't be read",
    choices: "Its project, model or mode isn't chosen",
    unreadable: "The queue can't be read",
    elsewhere: "The plugin is still being loaded again",
    unsaved: "The queue can't be saved",
    setup: "Setup keeps chats from starting",
    gateway: "The Claude gateway has no valid address",
    project: "Paseo no longer has its project",
  },
  causeNotes: {
    settingsUnread: [
      "Nothing starts until they can be read. Chats at work go on, and the entries stay.",
      "Reload stands under Settings, at the end of this tab.",
    ],
    settingsInvalid: [
      "Nothing starts until they are valid. Chats at work go on, and the entries stay.",
      "Reload and Reset… stand under Settings, at the end of this tab.",
    ],
    choices: ["Nothing starts until all three are chosen under Settings, at the end of this tab."],
    unreadable: [
      `Nothing starts, and nothing is written over the file: ${FILE} in the plugin's data folder.`,
      "Chats at work go on. Once the file can be read again, the queue goes on with it.",
    ],
    elsewhere: [
      "The plugin's process from before still has the queue. Once that has ended, the queue goes on by itself.",
    ],
    unsaved: [
      "Chats at work go on and every entry stays, but nothing starts.",
      "Check that the disk has free space and that Paseo can write to the plugin's data folder. Then press Try Again: once the queue is saved, it goes on.",
    ],
    project: ["Nothing starts until another project is chosen under Settings, at the end of this tab."],
  },
  /** The last of `causeNotes.unsaved` while the queue is paused or off, with the button its row has then. */
  unsavedAtRest: (label: string) =>
    `Check that the disk has free space and that Paseo can write to the plugin's data folder before you press ${label}.`,
  someUnknown: "Nothing starts while one of these is not known. The queue looks again every minute.",
  /** Why the room of the Claude account won't be known by waiting. */
  lasting: {
    noAccount: "The project has no Claude account, so nothing starts. Set one in the Claude accounts tab.",
    noGateway: "Its account has no gateway address to ask, so nothing starts. Set it in the Claude accounts tab.",
    noNumbers:
      "The gateway's answers don't say how much of the account is used, so nothing starts, however long you wait.",
    modelNotChecked:
      "Whether an account has room can't be checked with this model, so nothing starts. Choose another one under Settings.",
  },

  facts: {
    takenBy: "Taken by",
    places: "Places",
    memory: "Free memory",
    box: "Free in the box",
    account: "Claude account",
    holders: (own: number, others: number | null) => {
      const mine = own === 0 ? "No entries" : count(own, "entry", "entries");
      if (others === null) return `${mine}; other chats not known`;
      return `${mine}, ${others === 0 ? "no other chats" : `${count(others, "other chat")}`}`;
    },
    taken: (taken: number, most: number) => `${taken} of ${most} taken`,
    unknown: "Not known",
    free: (free: string, needs: string) => `${free}, a start needs ${needs}`,
    freeUnknown: (needs: string) => `Not known, a start needs ${needs}`,
    atRest: "Not asked, as the box isn't running",
    room: "Has room",
    noRoom: (until: string | null) => (until === null ? "No room" : `No room until ${until}`),
    roomUnknown: "Not known whether it has room",
    noAccount: "No account",
    openIn: "claude",
  },

  waiting: "Waiting",
  reasons: {
    after: (entry: string) => `After ${entry}`,
    notFirst: (entry: string) => `${entry} starts first`,
    skipped: "The entry before it was skipped",
    off: "The queue is off",
    paused: "The queue is paused",
    stopped: "The queue has stopped",
    boxMode: "Box mode is off",
    chatUnknown: (entry: string) => `It's not known how the chat of ${entry} is`,
    projectUnknown: "It's not known whether Paseo has the project",
    chats: (most: number) => (most === 1 ? "The one place is taken" : `All ${most} places are taken`),
    hostMemory: (free: string, needs: string) => `${free} free, needs ${needs}`,
    hostMemoryUnknown: "Free memory unknown",
    boxMemory: (free: string, needs: string) => `The box has ${free} free, needs ${needs}`,
    boxMemoryUnknown: "The box's free memory is unknown",
    account: (until: string | null) =>
      until === null ? "No room in the Claude account" : `No room in the Claude account until ${until}`,
    accountUnknown: "It's not known whether the Claude account has room",
    accountLasting: "The Claude account's room can't be checked",
    rests: "The last start was less than 2 minutes ago",
    next: "It starts next",
  },
  starting: ["Starting…", `Takes up to ${count(QUEUE_LIMITS.startMs / 60_000, "minute")}`],
  working: {
    word: "Working",
    since: (time: string) => `Since ${time}`,
    background: "Something runs in the background",
  },
  forAccount: "Waits for a Claude account",
  asOf: (word: string, time: string) => `${word} as of ${time}`,
  silent: "Paseo doesn't answer",
  needsYou: {
    word: "Needs you",
    question: "It asks a question",
    failed: "Its last turn failed",
    interrupted: "Interrupted by a restart",
    unclear: "It's not clear whether it finished",
  },
  yourTurn: {
    word: "Your turn",
    rests: "It's done or asking",
    archived: "The chat was archived",
    gone: "The chat was deleted",
  },
  notStarted: { word: "Not started", failed: "It failed", elsewhere: "Its chat came up in another project" },
  startUnclear: { word: "Start unclear", noChat: "There may be no chat", noTask: "The chat may not have its task" },

  /** What an opened entry says of itself. */
  opened: {
    added: "Added",
    task: "Task",
    startedWith: "Started with",
    interrupted: "Interrupted",
    unclearSince: "Not clear since",
    reason: "Reason",
    resting: "Resting since",
    waitsForIt: "Waits for it",
    continues: "Continue sends the chat “Continue.” What it ran in the background is gone.",
    holds: "Nothing else starts until you close this entry or its chat works again. Open Chat shows how far it got.",
    until: "Nothing else starts until this entry has started or is skipped.",
    looksForTask: "Open Chat shows whether the task is there. Try Again looks first and sends it only if it's missing.",
    looksForChat: "Try Again looks for the chat first and makes no second one.",
    closes: (then: readonly string[]) => {
      const starts =
        then.length === 0
          ? ""
          : `, and ${then.length === 1 ? then[0]! : count(then.length, "entry", "entries")} may start`;
      return `Press Merged after you have merged its pull request, or Done where there is none. That closes the entry${starts}.`;
    },
  },

  presses: {
    pause: { label: "Pause", busy: "Pausing…" },
    resume: { label: "Resume", busy: "Resuming…" },
    turnOn: { label: "Turn On", busy: "Turning on…" },
    turnOff: { label: "Turn Off", busy: "Turning off…" },
    saveAgain: { label: "Try Again", busy: "Saving…" },
    readAgain: { label: "Read Again", busy: "Reading…" },
    openChat: { label: "Open Chat", busy: "" },
    goOn: { label: "Continue", busy: "Sending Continue…" },
    tryAgain: { label: "Try Again", busy: "Trying again…" },
    merged: { label: "Merged", busy: "Closing…" },
    done: { label: "Done", busy: "Closing…" },
    edit: { label: "Edit…", busy: "" },
    move: { label: "Move…", busy: "" },
    skip: { label: "Skip…", busy: "" },
    remove: { label: "Delete…", busy: "" },
    add: { label: "Add Entry…", busy: "" },
  },

  empty: { title: "No open entries", line: "Each entry is a task that gets a chat of its own" },
  full: `${QUEUE_LIMITS.entries} entries are open, the most there can be`,

  closedAs: {
    merged: (time: string) => `Merged at ${time}`,
    done: (time: string) => `Done at ${time}`,
    skipped: (time: string) => `Skipped at ${time}`,
    kept: (time: string) => `Skipped at ${time}. No chat is known to have its task.`,
    reading: "Reading…",
    taskUnread: "It can't be read right now. Close this row and open it again.",
  },

  /** What became of a press, under its row or the status. */
  after: {
    unsaved: (label: string) => `${label} couldn't be saved, so nothing starts. Press ${label} again below.`,
    unsavedHere: (label: string) => `${label} couldn't be saved. Press ${label} again.`,
    stillUnsaved: "The queue still can't be saved. Check the disk and the folder, then press Try Again.",
    stillUnread: "The queue still can't be read. Look at the file, then press Read Again.",
    stale: (label: string) => `The queue had changed, so ${label} did nothing. Look at it, then press ${label} again`,
    unknown: (label: string, state: string) =>
      `It's not known whether ${label} was saved. If the entry still says ${state}, press ${label} again`,
    unknownHere: (label: string) => `It's not known whether ${label} was saved. Look at it, then press ${label} again.`,
    continueUnknown: "It's not known whether Continue was sent. Open Chat shows it.",
    held: (reason: string) => `Not tried again: ${reason}. Press Try Again once there is room.`,
    heldElse: (reason: string) => `Not tried again: ${reason}.`,
    heldPaused: "Not tried again: the queue is paused. Press Resume above first.",
    stopped: "The plugin has stopped, so nothing was changed.",
    elsewhere: "The plugin is still being loaded again, so nothing was changed. Try it again in a moment.",
    unreadable: "It can't be read right now, so nothing was changed.",
  },

  /** Why the daemon changed nothing, each a sentence of its own. */
  refused: {
    boxMode: "Box mode is off, so nothing was changed.",
    setup: "Setup keeps chats from starting, so nothing was changed. The Boxes tab shows what to do.",
    setupUnknown: "It's not known whether setup lets chats start, so nothing was changed. Try it again in a moment.",
    caller: "Paseo doesn't show that this came from its app, so nothing was changed.",
    right: "Your account may not manage this host, so nothing was changed.",
    stale:
      "It had changed in another window and was read again, so nothing was changed. Look at it, then try it again.",
    badTitle: `A title has 1 to ${QUEUE_LIMITS.title} characters.`,
    badText: `A task has 1 to ${QUEUE_LIMITS.text.toLocaleString("en-US")} characters.`,
    badOrder: "The chat can't be started with what is chosen under Settings.",
    full: `${QUEUE_LIMITS.entries} entries are open, the most there can be.`,
    unknownEntry: "The entry is no longer there, so nothing was changed.",
    wrongState: "The entry has another state by now, so nothing was changed.",
    notNext: "Another entry starts first, so nothing was changed.",
    changed: "The queue was being changed at the same moment. Try it again.",
    choices: "Choose a project, a model and a mode first.",
    gateway: "Set the Claude gateway in the Claude accounts tab first.",
    project: "Paseo no longer has this project. Choose another one.",
    projectUnknown: "Paseo didn't say which projects it has, so nothing was changed. Try it again in a moment.",
    settingsInvalid: "What is saved isn't valid, so only Reset… changes it.",
  } satisfies Record<QueueRefusal, string>,

  dialog: {
    add: { title: "Add Entry", confirm: "Add Entry", busy: "Adding…" },
    edit: { title: "Edit Entry", confirm: "Save", busy: "Saving…" },
    move: { confirm: "Move", busy: "Moving…" },
    skip: { confirm: "Skip", busy: "Skipping…" },
    remove: { confirm: "Delete Entry", busy: "Deleting…" },
    moveTitle: (name: string) => `Move ${quoted(name)}`,
    skipTitle: (name: string) => `Skip ${quoted(name)}`,
    removeTitle: (name: string) => `Delete ${quoted(name)}?`,
    name: "Title",
    nameExample: "e.g. Cart totals",
    task: "Task",
    taskExample: "e.g. Show the total under the cart, with tests",
    taskHint: "Write the whole task here. Agents can still change a file it points to.",
    taskReading: "The task is being read…",
    taskUnread: "The task can't be read right now. Close this and open it again.",
    start: "Start",
    beside: "Doesn't wait, runs beside the others",
    skippedBefore: "The entry before it was skipped. Choose when this one may start.",
    longTitle: `A title has at most ${QUEUE_LIMITS.title} characters.`,
    longTask: `A task has at most ${QUEUE_LIMITS.text.toLocaleString("en-US")} characters.`,
    unsavedText: "It couldn't be saved. Your text is still here, so try again.",
    unknownAdd: "It's not known whether it was saved. Look at the list before you add it again.",
    unknown: "It's not known whether it was saved. Look at the list before you try again.",
    staleText: "The queue changed in another window and was read again. Your text is still here.",
    stale: "The queue changed in another window and was read again. Look at it, then try again.",
    unsaved: "It couldn't be saved, and nothing was changed. Try again.",
    moveText: "Move it up or down. What waits for what follows from its new place.",
    thenWaitsFor: "Then waits for",
    waitsForIt: "Waits for it",
    nothing: "Nothing",
    asChosen: "Nothing, as you chose",
    yourWord: "Your word, as the entry before it was skipped",
    none: "No entry",
    up: (entry: string) => `Move ${entry} up`,
    down: (entry: string) => `Move ${entry} down`,
    skipChat:
      "The entry is closed and no longer holds a place. Its chat stays as it is and counts while it works or waits for an answer.",
    skipFailed: "The entry is closed and no longer holds a place. Its task stays under Closed.",
    skipUnclear:
      "The entry is closed and no longer holds a place. A chat may still have its task, or get it after a restart of Paseo.",
    unclearFacts: [
      { label: "Such a chat", value: "Counts while it works or waits for an answer" },
      { label: "The task", value: "Stays under Closed" },
    ],
    waitFor: (entries: string, many: boolean) => `${entries} ${many ? "wait" : "waits"} for it`,
    stay: (many: boolean) => (many ? "They stay until you change them" : "It stays until you change it"),
    mayStart: (many: boolean) => (many ? "They may start" : "It may start"),
    removeText: "Its task goes with it. No chat has it yet.",
    thenFor: (entry: string, then: string) => `${entry}; then it waits for ${then}`,
    thenForWord: (entry: string) => `${entry}; then it waits for your word`,
    thenForNothing: (entry: string) => `${entry}; then it waits for nothing`,
  },

  setting: {
    choose: "Choose…",
    project: { label: "Project", hint: "Every chat starts in its box" },
    model: { label: "Model", hint: "For chats that start from now on" },
    mode: { label: "Mode", hint: "Says what a chat may do without asking you" },
    listUnread: "Paseo's models and modes can't be read right now",
    /** What a mode lets a chat do, by Paseo's ID of it; one not known here has the hint of the row. */
    modes: {
      default: "It asks before it uses a tool for the first time",
      acceptEdits: "It changes files without asking, and asks for the rest",
      auto: "A model decides what it asks you",
      plan: "It only plans and changes nothing",
      bypassPermissions: "It asks for nothing; only its box limits it",
    } as Readonly<Record<string, string>>,
    chats: { label: "Chats at once", hint: "Chats at work on this computer count, yours too" },
    memory: {
      label: "Free memory before a start",
      hint: "On this computer and in the box; a small box needs half of its limit",
    },
    off: { label: "Turn off the queue", hint: "Nothing starts then; chats go on and the entries stay" },
    unread: "The settings can't be read",
    unreadHint: "What is saved stays as it is; nothing starts until it can be read",
    invalidHint: "What is saved isn't valid, so nothing starts",
    restore: "Restore the default settings",
    restoreHint: "The queue is off then, and you choose project and mode again; the entries stay",
    restoreDialog: {
      open: "Reset…",
      title: "Restore the Default Settings?",
      text: [
        "The queue is turned off, and its project, model, mode and limits go back to the defaults. The entries stay, and chats at work go on.",
      ],
      confirm: "Restore Defaults",
      working: "Restoring…",
    },
    saving: "Saving…",
    unsaved: "It couldn't be saved, so what was set before still holds. Try again.",
    unknown: "It's not known whether it was saved. Look at it before you try again.",
  },

  /** The Overview's row, whose last sentences send the reader to the tab. */
  overview: {
    running: (places: string) => `Running. ${places}.`,
    runningOnly: "Running",
    waits: (entries: number) =>
      `Running. ${count(entries, "entry", "entries")} ${entries === 1 ? "waits" : "wait"} for you.`,
    paused: "Paused. Chats at work go on.",
    stopped: "Stopped. The Queue tab says why.",
    notSetUp: "Not set up yet. The Queue tab asks for all it needs.",
    checking: "Checking…",
    unread: "Its state can't be read; the Queue tab says more",
  },
} as const;
