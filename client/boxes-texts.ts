import {
  BUILD_FAILED,
  LANGUAGES_BUILD_FAILED,
  LANGUAGES_UNREAD,
  OWN_BUILD_FAILED,
  OWN_CONTAINERFILE_INVALID,
  OWN_RULES_INVALID,
  STOPPED_WITH_PLUGIN,
  type BoxJobAction,
  type BoxActionAnswer,
  type HomeChoice,
  type Forceable,
} from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS, IMAGE_BUILD_USUALLY, type ImageJobFailure } from "../shared/box-image";
import { DEFAULT_IDLE_HOURS, type IdleHours } from "../shared/box-idle";
import { DEFAULT_BOX_MEMORY } from "../shared/box-memory";
import type { ProjectOwner } from "../shared/project-owner";
import type { BoxSettings } from "../shared/box-settings";
import {
  WEEKLY_AFTER_START_MS,
  WEEKLY_HOUR,
  type BoxNotUpdatable,
  type BoxUpdateAnswer,
  type WeeklyLast,
} from "../shared/box-updates";
import type { GitKey, GitProblem } from "../shared/git-identity";
import { GROUP_NAME_MAX, MAX_GROUPS, MAX_MEMBERSHIPS, type GroupNameProblem } from "../shared/box-groups";
import { count, listOf } from "./count";
import { asSentence, headCount, quoted, RAN_OUT, SUMMARY_TEXTS, titleCase } from "./ui-texts";

/*
 * Every text of the Boxes tab, in one place: the view model (`client/boxes-view.ts`) and the screen
 * (`client/boxes-screen.tsx`) take their words from here; the steps of the setup are shared/setup-checklist.ts's. Plain
 * English and short words on the first level; a technical reason only in the opened row. A name is set in curly quotes.
 */

/** The longest an image build may take, in minutes, from its constant. */
const BUILD_MINUTES = IMAGE_BUILD_TIMEOUT_MS / 60_000;
/** How long an image build takes, in the build dialog and the Set Up Again dialog. */
export const BUILD_TAKES = `About ${IMAGE_BUILD_USUALLY}, at most ${BUILD_MINUTES}`;

/** While the boxes' settings are invalid, none is built: the dialogs of the updates and Set Up Again say it alike (B53). */
const NO_NEW_IMAGE = "The boxes' settings can't be read, so no new box image is built";
/** What helps then. */
const NEW_IMAGE_AGAIN = {
  label: "New image",
  value: "Once the settings can be read again: reload or reset them at the end of the Boxes tab",
};
/** After a failed read of the app, which doesn't tell whether the daemon can read them and builds (`NextImage`). */
const IMAGE_UNSURE = {
  label: "New image",
  value: "Only if Paseo can read the boxes' settings, which the app couldn't. Reload them at the end of the Boxes tab",
};
/** What a box is set up from then, in the sentence of each dialog. */
const NEW_OR_LAST = "from a new box image, or from the last one where none is built";

/** A call that did not work, for a reason the reader can do nothing about but try again. */
const TRY_AGAIN = "That didn't work. Try again.";
/** Where the opened row has the technical reason. */
const TRY_OR_LOOK = "Try again, or open its row to see why.";

/**
 * Where *Set Up Again…* stands: in the row a box without a project opens in the list (`inPlace`), and for a project's box
 * in the row More of the project's sheet, which the same notice stands in.
 */
const setUpAgainWhere = (inPlace: boolean) =>
  inPlace ? "open its row and choose Set Up Again…" : "choose Set Up Again… under the project's More";
const setUpToFix = (inPlace: boolean) => {
  const how = setUpAgainWhere(inPlace);
  return `${how.charAt(0).toUpperCase()}${how.slice(1)} to fix this.`;
};

/** What a job does, in a sentence that says it failed. */
const VERBS = {
  new: "create",
  renew: "set up",
  stop: "stop",
  start: "start",
  restart: "restart",
  rm: "delete",
  takeBack: "take back",
  update: "update",
} satisfies Record<BoxJobAction, string>;

/** What an image build downloads: the build dialog and Update All's say it alike. */
const LOADS = {
  label: "Downloads",
  value:
    "By Podman from the internet: a Node base system from Docker Hub, Git and small tools from Debian, Claude Code and Codex from npm",
};

/** What a force ends, where the programs themselves aren't known: the dialogs of Force Stop, Restart and Update say it alike. */
const ENDS = "Agents at work, terminals, services and every other program in the box";
/** What an update of one box, and a force, leave as it is. */
const STAYS = { label: "Stays", value: "Your files, your chats and the preview address" };

/** What *Set Up Again* leaves as it is. */
const SET_UP_STAYS = {
  label: "Stays",
  value: "Your files, your chats and the preview address, unless another program took its port",
};

/** The boxes of an *Update All*, by how far they are. */
type UpdateCount = "updated" | "total" | "waiting" | "failed" | "left";

/** The button that opens the dialog with the command for the box's other devices; a failed copy sends back to it. */
const OTHER_DEVICES = "Preview on Other Devices…";

/** What an update takes away: the dialogs of Set Up Again, Update and Update All say it alike. */
const GOES = { label: "Goes", value: "Programs you installed in the box" };

/** What stays and goes, of all boxes. */
const KEPT_AND_GONE = [
  { label: "Stays", value: "Your files, your chats and the preview addresses" },
  { label: "Goes", value: "Programs you installed in the boxes" },
];
/** The same with the disk space a new image takes: the dialogs of Update All and of the weekly update. */
const ALL_ANEW = [{ label: "Disk space", value: "A few GB more until every box is updated" }, ...KEPT_AND_GONE];

/** A refused update call, by the daemon's reason, or `error` when the call itself failed. */
export type UpdateRefusalReason = Extract<BoxUpdateAnswer, { ok: false }>["reason"] | "error";
/** A refused action call, by the daemon's reason, or `error` when the call itself failed. */
export type CallRefusalReason = Extract<BoxActionAnswer, { ok: false }>["reason"] | "error";

/** Why a box can't be updated, after what can't be done or after its name. */
const NOT_UPDATABLE: Record<BoxNotUpdatable, string> = {
  noRecord: "the plugin has no record of it",
  noProjectFolder: "its project folder is gone",
};

/** A refused update call, one sentence; `shared`: of the shared box, which can't be deleted in the tab. */
const UPDATE_REFUSALS: Record<UpdateRefusalReason, (name: string, shared?: boolean) => string> = {
  noRecord: (name, shared = false) =>
    `${quoted(name)} can't be updated: ${NOT_UPDATABLE.noRecord}.${shared ? "" : " Delete it and create it anew."}`,
  noProjectFolder: (name) => `${quoted(name)} can't be updated: ${NOT_UPDATABLE.noProjectFolder}.`,
  noList: () => "The boxes couldn't be read, so none was updated. Try again.",
  noBoxes: () =>
    "None of the boxes can be updated: their project folders are gone, or the plugin has no record of them.",
  underWay: () => "Boxes are being updated already, so nothing new was started. Try again once they're done.",
  notSaved: () => "The update couldn't be saved, so nothing changed. Check the disk space, then try again.",
  stopping: () => TRY_AGAIN,
  notInUse: (name) => `${quoted(name)} no longer waits for what runs in it, so nothing was ended.`,
  // As with an action: the opened row has the reason.
  error: () => `That didn't work. ${TRY_OR_LOOK}`,
};

export const BOX_TEXTS = {
  noOverview: "No box overview on this host",
  /**
   * What the boxes protect on this computer (`BoxesResult.starter`, LW4): short in the last row of the setup, off box
   * mode and in it, and what that means in the opened row, with the note on a plugin that has a wrapper of its own
   * (S5, "Wrap conflict"): one Paseo runs after Agentbox fails every open, and Agentbox never learns of it.
   */
  stage: {
    plain: "Stage 1: this computer isn't hardened",
    boxMode: "Stage 1, in box mode",
    means:
      "Agents start in boxes. A program that runs as Paseo's own user could still change the box starter; keys stay in the Agent Vault proxy either way.",
    otherWrapper: "No agent or terminal opens while another plugin starts them in its own wrapper: turn that one off.",
    about: "Recommended hardening",
  },
  /** What the setup's image step says by the box list (`BoxesResult.image`), and its build dialog. */
  image: {
    building: `Building. This can take up to ${BUILD_MINUTES} minutes; boxes and agents keep running meanwhile.`,
    /** Why the last build failed, in plain words, by its fixed reason. */
    failed: {
      [BUILD_FAILED]: "The last build failed. Check the internet connection and the disk space.",
      "timed out": `The last build took longer than ${BUILD_MINUTES} minutes and was stopped. Try again.`,
      "ended by a signal": "The last build was stopped before it finished. Try again.",
      [STOPPED_WITH_PLUGIN]: "The last build was stopped before it finished. Try again.",
      "could not start": "The last build couldn't start. The daemon log says why.",
      [OWN_CONTAINERFILE_INVALID]: "This computer's own Containerfile can't be used. The daemon log says why.",
      [OWN_BUILD_FAILED]: "This computer's own additions couldn't be built. The daemon log says why.",
      [LANGUAGES_BUILD_FAILED]: "The last build failed at the languages. The daemon log says why.",
      [OWN_RULES_INVALID]: "This computer's rules for Claude can't be used. The daemon log says why.",
      // As the others: it stays once the settings are read again.
      [LANGUAGES_UNREAD]: "The last build couldn't read the boxes' settings and built nothing. Try again.",
    } satisfies Record<ImageJobFailure, string>,
    /** Said after the line's hint when this computer adds its own Containerfile to the image. */
    own: "With this computer's own additions.",
    build: "Build Image…",
    title: "Build the Box Image",
    what: "The image boxes start from is built on this computer. Boxes and agents keep running meanwhile.",
    /** What else it means, one line each under `what`. */
    takes: { label: "Takes", value: `${BUILD_TAKES}, and a few GB of disk space` },
    loads: LOADS,
    /** What agreeing once means for the builds after it (invariant B38). */
    later: {
      label: "From then on",
      value: "The plugin builds the image by itself whenever it's missing, also a new version's after an update",
    },
    /** Only with an own Containerfile, by the daemon's variable that names it. */
    adds: { label: "Adds", value: "This computer's own additions on top (AGENTBOX_BOX_CONTAINERFILE)" },
    confirm: "Build Image",
    /** A refused build call, one sentence. */
    refusals: {
      busy: "The image is already being built.",
      full: TRY_AGAIN,
      stopping: TRY_AGAIN,
      invalid: TRY_AGAIN,
      // Only a new box is refused so; a build never is.
      noProject: TRY_AGAIN,
      error: TRY_AGAIN,
    } satisfies Record<CallRefusalReason, string>,
  },
  noBoxes: "No boxes yet",
  counts: (running: number, stopped: number, broken: number) =>
    [`${running} running`, `${stopped} stopped`, ...(broken > 0 ? [`${broken} not working`] : [])].join(" · "),
  skipped: (n: number) => `${count(n, "box", "boxes")} couldn't be read`,

  projects: "Projects",
  others: "Other boxes",
  noProjects: "No projects on this host yet",
  noProjectsHint: "Open a folder as a project in Paseo; it shows up here",
  /** A project's line while the box list can't be read; the setup says why. */
  unread: "Box state unknown",

  running: "Running",
  stopped: "Stopped",
  broken: "Not working",
  noNetwork: "No network",
  noBox: "No box yet",
  noName: "Its folder name can't be a box name",
  ambiguous: "Two projects have this folder name, so no box is shown",
  shared: "Shared box",
  sharedHint: "Used by starts without a project",
  noProject: "Not used by a project",
  /**
   * The word a row's line shows while a job of this action is under way, also in the Connections tab's box column; the
   * row's button keeps its own word meanwhile and can't be pressed.
   */
  underWay: {
    new: "Creating…",
    renew: "Setting up…",
    stop: "Stopping…",
    start: "Starting…",
    restart: "Restarting…",
    rm: "Deleting…",
    takeBack: "Taking back…",
    update: "Updating…",
  } satisfies Record<BoxJobAction, string>,
  /** The verb of an action in "Couldn't VERB". */
  verbs: VERBS,

  start: "Start",
  stop: "Stop",
  restart: "Restart",
  /** Stop or restart a box all the same, after the plain one found it in use (B47): each opens its dialog. */
  force: { stop: "Force Stop…", restart: "Force Restart…" } satisfies Record<Forceable, string>,
  create: "Create Box",
  preview: "Preview",
  /** Opens the screen of the box's files (client/box-files-screen.tsx), whose title begins with it. */
  files: "Files",
  previewFailed: "The preview didn't open. Try again.",
  /** An opened row's line for the box's preview `nth`, the first one's without a number. */
  previewLine: (nth: number) => (nth === 1 ? "Preview address" : `Preview address ${nth}`),
  /** The step of a project's sheet while an agent of its box has no login (B294). */
  signIn: {
    title: "Sign in",
    claude: "Claude Code",
    codex: "Codex",
    missing: (names: readonly string[]) =>
      `${names.join(" and ")} ${names.length === 1 ? "has" : "have"} no login in this box yet`,
    unknown: (names: readonly string[]) =>
      `It isn't known whether ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} signed in`,
    where: "Open a terminal in this project, which runs in its box, and sign in once. The login stays in the box.",
    /** Between a command and what is typed once it runs. */
    then: "then type",
    copyClaude: "Copy Claude Command",
    copyCodex: "Copy Codex Command",
    copied: "Command copied. Run it in a terminal of this project.",
    notCopied: "The command couldn't be copied. Select it in the row instead.",
    putAway: "Got It",
  },
  /** Under each preview address of a running box: what listens at its port there (B49). */
  servers: {
    line: (nth: number) => (nth === 1 ? "Server" : `Server ${nth}`),
    listens: (port: number) => `Listens on port ${port}`,
    /** It listens on the box's own `127.0.0.1` alone. */
    inside: "Listens on localhost only, where the preview may not reach it. Have it listen on 0.0.0.0.",
    nothing: (port: number) => `None on port ${port} yet`,
    elsewhere: (port: number, others: string) =>
      `None on port ${port}, but on ${others}. Start yours on port ${port}, listening on 0.0.0.0.`,
    reading: "Checking…",
    unread: "Couldn't be checked",
    /** On a host whose preview base is its name in a tailnet: the dialog with what makes the addresses answer there. */
    otherDevices: {
      open: OTHER_DEVICES,
      title: (title: string) => `Preview ${quoted(title)} on Other Devices`,
      what: "This command lets your phone and your other computers open the box's preview over Tailscale. The plugin never runs it and can't tell whether it was run.",
      command: "Command",
      serve: (port: number) => `tailscale serve --bg --https=${port} http://127.0.0.1:${port}`,
      facts: [
        { label: "Where to run it", value: "In a terminal on the computer Paseo runs on" },
        { label: "Who can open it", value: "Everyone who can reach that computer in your tailnet" },
        { label: "Stays on", value: "Also after that computer restarts or the box is deleted" },
      ],
      end: "To end it",
      off: (port: number) => `tailscale serve --https=${port} off`,
      confirm: "Copy Command",
      copied: "Command copied. Run it in a terminal on the computer Paseo runs on.",
      notCopied: `The command couldn't be copied. Press ${OTHER_DEVICES} again and select it there.`,
    },
  },
  /** The opened row's button for the box's preview `nth`, from the second on. */
  previewNth: (nth: number) => titleCase(`Preview ${nth}`),
  /** The box was made with another number of previews than set now. */
  previewsDiffer: (has: number, set: number) =>
    `Has ${has}, the setting says ${set}. Choose Set Up Again… to change it.`,
  settings: {
    title: "Settings",
    previews: "Preview addresses per box",
    previewsHint: "For new boxes, and for others after Set Up Again…",
    memory: "Memory per box",
    memoryHint: "For running boxes too; a box with a limit of its own keeps it",
    notSaved: "The setting wasn't saved. Try again.",
    idle: "Stop idle boxes",
    /** Under that setting (B48). */
    idleHint: (hours: IdleHours) =>
      hours === 0
        ? "Boxes run on until you stop them"
        : "Once no agent, terminal or service is in them; the next one starts them again",
    fileLimit: "Largest file in Files",
    fileLimitHint: "Up and down; a download takes as much memory in your browser",
    updates: "Update boxes automatically",
    updatesOptions: { off: "Off", weekly: "Weekly" } satisfies Record<BoxSettings["updates"], string>,
    /** Under that setting (B41). */
    weekly: {
      off: "Boxes are updated only when you choose Update… or Update All…",
      notAllowed: "Waits for your OK: press Build Image… in the setup of this tab",
      unknown: "When it ran last and runs next isn't known right now",
      next: (time: string) => `Next run ${time}`,
      last: {
        started: (time) => `Last run ${time}`,
        buildFailed: (time) => `Last run ${time} failed`,
        underWay: (time) => `Last run ${time} skipped, one was under way`,
        noList: (time) => `Last run ${time} failed, no box list`,
        noBoxes: (time) => `Last run ${time} found no box to update`,
        notAllowed: (time) => `Last run ${time} skipped without your OK`,
      } satisfies Record<WeeklyLast["result"], (time: string) => string>,
    },
    /** Turning it on asks first, as it downloads and builds every week from then on. */
    weeklyDialog: {
      title: "Update Boxes Every Week",
      text: `Every Sunday at ${WEEKLY_HOUR}:00 in this computer's time zone, a new box image is built and each box is set up fresh from it. A box in use waits until it's free, so no work is cut off.`,
      facts: [
        { label: "Takes", value: `${BUILD_TAKES}; then seconds for each box` },
        { ...LOADS, label: "Downloads every week" },
        ...ALL_ANEW,
        {
          label: "If Paseo was off",
          value: `One run follows, ${WEEKLY_AFTER_START_MS / 60_000} minutes after its next start at the earliest`,
        },
      ],
      confirm: "Update Weekly",
      working: "Saving…",
    },
    unread: "The settings can't be read",
    /** By why they can't be read (`unreadSettingsHint`): of invalid values the daemon takes none, but the defaults. */
    unreadHint: {
      invalid: `No image build, idle stop or snapshots; a new box gets 1 preview address, ${DEFAULT_BOX_MEMORY} GB`,
      error: "What is saved stays as it is; what the boxes get isn't known right now",
    },
    reload: "Reload",
    restore: "Restore the default settings",
    restoreHint: `Back to 1 preview address, ${DEFAULT_BOX_MEMORY} GB a box, idle stop after ${DEFAULT_IDLE_HOURS} hours, the rest off`,
    resetDialog: {
      open: "Reset…",
      title: "Restore the Default Settings?",
      text: [
        `The number of preview addresses goes back to 1, the weekly update and the hourly snapshots are off, no language is chosen, a box nothing runs in is stopped after ${DEFAULT_IDLE_HOURS} hours, also one set to keep running, new boxes get this computer's own Git name, and each box may use ${DEFAULT_BOX_MEMORY} GB of memory, also one with a limit of its own. Your boxes keep their addresses until they are set up again, and their snapshots.`,
      ],
      confirm: "Restore Defaults",
      working: "Restoring…",
    },
  },

  /** The Git name and e-mail of commits in the boxes, chosen here (B298): the setup's step, the settings' row, the dialog. */
  git: {
    enter: "Enter Name…",
    row: "Git name and e-mail",
    change: "Change…",
    own: "This computer's own, where it has them",
    title: "Set a Git Name and E-Mail",
    text: "Commits in new boxes carry them. They are kept in Agentbox's settings, not in this computer's Git.",
    /** Only where some are chosen. */
    clear: "Empty both to go back to this computer's own.",
    fields: {
      name: { label: "Name", example: "e.g. Ada Example" },
      email: { label: "E-mail", example: "e.g. ada@example.com" },
    },
    facts: [
      { label: "Boxes there now", value: "Get them with Set Up Again" },
      { label: "Commits in Paseo", value: "Use this computer's own Git name" },
    ],
    problems: {
      name: { missing: "Enter a name", long: "At most 256 characters" },
      email: { missing: "Enter an e-mail address", long: "At most 256 characters" },
    } satisfies Record<GitKey, Record<GitProblem, string>>,
    confirm: "Save",
    working: "Saving…",
  },

  /** The languages the boxes get (B53), chosen in the settings and where the box image is built first. */
  languages: {
    row: "Languages",
    change: "Change…",
    none: "None",
    lacks: (names: string) => `Not in the box image: ${names}`,
    notRead: "Box image not read",
    checking: "Checking the box image…",
    title: "Choose Languages",
    what: "Boxes get the tools and the language server of each language you tick. Claude then looks code up through the server instead of only searching the text.",
    /** Under a language: what it needs, about twice what it adds to the image. */
    takes: (size: string) => `About ${size} of disk space`,
    /** Of what is saved, by the finished image. */
    missing: (names: string) =>
      `Not in the box image: ${names}. The last stage of this computer's own Containerfile isn't built on BOX_IMAGE.`,
    facts: [
      { label: "Boxes there now", value: "Get the change with Update…" },
      { label: "Codex", value: "Gets the tools, not the language servers" },
    ],
    /** Once something is ticked. */
    disk: (size: string) => ({ label: "More disk space", value: `About ${size}, once for all boxes` }),
    loads: (hosts: string) => ({
      label: "More downloads",
      value: `With every new image, by Podman from ${hosts}`,
    }),
    /** While the settings, and with them the chosen languages, aren't read. */
    loadsUnread: {
      label: "More downloads",
      value: "Not known: the boxes' settings aren't read, and with them which languages are chosen",
    },
    memory: {
      label: "More memory",
      value: "Each chat runs language servers of its own; in a large project one can take 2 GB of the box's memory",
    },
    /** Above the picker where the box image is built first. */
    offer: {
      what: "Languages for your boxes, if you like",
      later: "You can change this later in the settings of the Boxes tab.",
    },
    /** In the picker's place while the boxes' settings can't be read. */
    unread: "The boxes' settings can't be read, so this can't start. The end of the Boxes tab says what helps.",
    confirm: "Save",
    working: "Saving…",
  },

  /** How much memory a box may use (B44). */
  memory: {
    open: "Memory…",
    size: (gb: number) => `${gb} GB`,
    upTo: (gb: number) => `Up to ${gb} GB`,
    ownUpTo: (gb: number) => `Up to ${gb} GB, set for this box`,
    /** The running box uses too much for its new limit, a lower one, which it gets below `fits`; `swapped` out of `uses`, or null. */
    inUse: (has: string, gb: number, uses: string, swapped: string | null, fits: string) =>
      `Up to ${has} for now: with ${uses} in use${swapped === null ? "" : `, ${swapped} of it swapped out`}, the box is too full for ${gb} GB. It gets ${gb} GB by itself once it uses less than ${fits}, such as after a restart.`,
    /** Podman did not change the running box. */
    refused: (has: string, gb: number) =>
      `Up to ${has} for now: Podman couldn't change the running box. Choose Set Up Again… to get ${gb} GB.`,
    /** The daemon's next look at the running boxes changes it. */
    soon: (has: string, gb: number) => `Up to ${has} for now. The running box gets ${gb} GB within a minute.`,
    unknown: (gb: number) => `Up to ${gb} GB is chosen. What the running box has can't be read right now.`,
    /** Linux ended programs in the box, whose own memory ran out or the host's; `time`: when the plugin first saw the last one. */
    ended: (programs: number, time: string | null, offered: boolean) =>
      `Since the box started, Linux ended ${count(programs, "program")} as memory ran out${time === null ? "" : `, ${programs === 1 ? "" : "the last one "}first seen ${time}`}.${offered ? " If the box was at its limit, Memory… gives it a higher one; else run less at once." : ""}`,
    dialogTitle: (title: string) => `Change Memory of ${quoted(title)}`,
    what: "The most memory everything in this box may use together; nothing is reserved. At its limit the box gets slow, and then Linux ends a program in it.",
    asAll: (gb: number) => `Same as all boxes (${gb} GB)`,
    goes: [
      { label: "A running box", value: "Gets it within seconds; with Podman before 4.4 only with Set Up Again…" },
      { label: "A full box", value: "Keeps its old limit until it uses less than four fifths of the new one" },
    ],
  },

  /** Boxes the daemon stops as nothing runs in them (B48). */
  idle: {
    option: (hours: IdleHours) => (hours === 0 ? "Off" : `After ${count(hours, "hour", "hours")}`),
    /** In a stopped box's line, after "Stopped". */
    stopped: (time: string) => `When idle, ${time}`,
    /** In the opened row. */
    stoppedAt: (time: string, hours: IdleHours) =>
      `Stopped ${time} after ${count(hours, "hour", "hours")} without an agent, a terminal or a service. The next one starts it again.`,
    stops: (hours: IdleHours) => `Stops after ${count(hours, "hour", "hours")}`,
    keeps: "Keeps running, set for this box",
    keep: "Keep Running",
    stop: "Stop When Idle",
  },

  facts: {
    folder: "Project folder",
    /** Whose the project's files are outside box mode (B52). */
    files: "Project's files",
    name: "Box name",
    update: "Update",
    /** Its last update, which failed, where `update` says something else. */
    updateLast: "Last update",
    previews: "Preview addresses",
    memory: "Memory",
    ranOut: RAN_OUT,
    idle: "When idle",
    state: "Reported state",
    error: "Last error",
    services: "Agent Vault services",
    claude: "Claude account",
  },
  /** In a box's line while it runs an older image or npm has newer tools (B42); the opened row says what to do. */
  updateAvailable: "Update available",
  updateHow: "Choose Update… to get it",
  /** In a box's line after an update that failed, until one succeeds; the opened row says when and why. */
  updateFailed: "Update failed",
  updateFailedAt: (time: string, reason: string) => `Failed ${time}: ${reason}`,
  /** In a box's line while it waits for its update, and in the opened row what it waits for. */
  updateWaits: "Waiting to update",
  updateWaitsFor: {
    build: "Waits until the new box image is built",
    use: "Waits until nothing runs in the box: an agent, a terminal or a service still does",
    turn: "Waits for its turn",
    ca: "Waits for the proxy's CA, so the box doesn't lose it: check the proxy and its CA file in the Agent Vault tab",
    settings: "Waits until the plugin's settings can be read: if it goes on waiting, check them in the Agent Vault tab",
  },
  /** What an opened row says of `updateWaitsFor.use` once that is read (B316): what runs in the box, or what else holds it. */
  holds: {
    programs: (programs: string) => `Waits until nothing runs in the box. Still running: ${programs}`,
    program: (name: string, time: string | null) => (time === null ? name : `${name} (since ${time})`),
    /** No program runs, but a session is still written down. */
    session: "Waits until nothing runs in the box: a session of an agent or a terminal still holds it",
  },
  /** In a box's line, and in that of Update All, once the end of the waiting was asked for. */
  endingWait: "Ending the wait…",
  /** While the plugin can't read which boxes wait. */
  updateUnknown: "Can't be done now: which boxes wait can't be read",
  /** The box can't be updated as it is now; `shared`: the shared box, which can't be deleted in the tab. */
  updateCannot: (why: BoxNotUpdatable, shared = false) =>
    `Can't be done: ${NOT_UPDATABLE[why]}${why === "noRecord" && !shared ? ", so delete it and create it anew" : ""}`,
  update: "Update…",
  stopWaiting: "Stop Waiting",
  updateTitle: (name: string) => `Update ${quoted(name)}`,
  updateWhat:
    "The box is set up fresh from a box image with current tools. If something runs in it, the update waits until it's free.",
  updateFacts: [
    { label: "Takes", value: `Seconds, or ${IMAGE_BUILD_USUALLY} where a new image is built first` },
    STAYS,
    GOES,
  ],
  updateNoImage: {
    what: `${NO_NEW_IMAGE}: the box is set up fresh from the last one. If something runs in it, the update waits until it's free.`,
    facts: [{ label: "Takes", value: "Seconds" }, NEW_IMAGE_AGAIN, STAYS, GOES],
  },
  updateUnsure: {
    what: `The box is set up fresh, ${NEW_OR_LAST}. If something runs in it, the update waits until it's free.`,
    facts: [
      { label: "Takes", value: `Seconds, or ${IMAGE_BUILD_USUALLY} where a new image is built first` },
      IMAGE_UNSURE,
      STAYS,
      GOES,
    ],
  },
  updateConfirm: "Update",
  /** An update that ends what it would else wait for (B316); its dialog names the programs where they are known. */
  forceUpdate: "Force Update…",
  forceUpdateTitle: (name: string) => `Force Update ${quoted(name)}`,
  forceUpdateWhat:
    "Everything that runs in the box ends, also an agent in the middle of its work. Then the box is set up fresh from a box image with current tools.",
  forceUpdateFacts: (programs: string | null) => [
    { label: "Ends", value: programs ?? ENDS },
    {
      label: "Takes",
      value: `Seconds, or ${IMAGE_BUILD_USUALLY} where a new image is built first; nothing ends before it's ready`,
    },
    STAYS,
    GOES,
  ],
  forceUpdateNoImage: {
    what: `Everything that runs in the box ends, also an agent in the middle of its work. ${NO_NEW_IMAGE}: the box is then set up fresh from the last one.`,
    facts: (programs: string | null) => [
      { label: "Ends", value: programs ?? ENDS },
      { label: "Takes", value: "Seconds" },
      NEW_IMAGE_AGAIN,
      STAYS,
      GOES,
    ],
  },
  forceUpdateUnsure: {
    what: `Everything that runs in the box ends, also an agent in the middle of its work. Then the box is set up fresh, ${NEW_OR_LAST}.`,
    facts: (programs: string | null) => [
      { label: "Ends", value: programs ?? ENDS },
      {
        label: "Takes",
        value: `Seconds, or ${IMAGE_BUILD_USUALLY} where a new image is built first; nothing ends before it's ready`,
      },
      IMAGE_UNSURE,
      STAYS,
      GOES,
    ],
  },
  forceUpdateConfirm: "Force Update",
  /** *Update All*: its dialog, and its row while it is under way and after it (B40). */
  updateAll: {
    section: "Updates",
    /** The title of its row, under `section`. */
    title: "All boxes",
    open: "Update All…",
    dialog: "Update All Boxes",
    what: "One new box image is built with current tools, then each box is set up fresh from it. A box in use waits until it's free, so no work is cut off.",
    facts: [{ label: "Takes", value: `${BUILD_TAKES}; then seconds for each box` }, LOADS, ...ALL_ANEW],
    noImage: {
      what: `${NO_NEW_IMAGE}: each box is set up fresh from the last one. A box in use waits until it's free, so no work is cut off.`,
      facts: [{ label: "Takes", value: "Seconds for each box" }, NEW_IMAGE_AGAIN, ...KEPT_AND_GONE],
    },
    unsure: {
      what: `Each box is set up fresh, ${NEW_OR_LAST}. A box in use waits until it's free, so no work is cut off.`,
      facts: [
        { label: "Takes", value: `Seconds for each box, after ${IMAGE_BUILD_USUALLY} where a new image is built` },
        IMAGE_UNSURE,
        LOADS,
        ...ALL_ANEW,
      ],
    },
    confirm: "Update All",
    starting: "Starting…",
    building: "Building the box image",
    /** While the queue is on hold: nothing is built before the plugin's settings were read. */
    held: "Waits for the plugin's settings",
    onHold: "On hold",
    follow: (n: number) => `${count(n, "box", "boxes")} ${n === 1 ? "follows" : "follow"}`,
    /** How far it is, in one sentence. */
    progress: ({ updated, total, waiting, failed, left }: Record<UpdateCount, number>) =>
      [
        `${updated} of ${total} updated`,
        ...(waiting > 0 ? [`${waiting} waiting`] : []),
        ...(failed > 0 ? [`${failed} failed`] : []),
        ...(left > 0 ? [`${left} left as ${left === 1 ? "it was" : "they were"}`] : []),
      ].join(", "),
    ended: (progress: string, time: string) => `${progress} · ${time}`,
    buildFailed: (time: string) => `Failed ${time}`,
    /** After why the build failed. */
    untouched: (some: boolean) => (some ? "The boxes left stay as they were." : "No box was changed."),
    /** Why the build failed, where the image's own texts (`image.failed`) have no word for it. */
    failed: "The box image couldn't be built. The daemon log says why.",
    notAllowed:
      "Building the box image needs your OK first. Press Build Image… in the setup of this tab, then try again.",
    inUse: "In use",
    skipped: "Can't be updated",
    skippedFor: NOT_UPDATABLE,
    unread: "The updates can't be read",
    unreadHint: "Which boxes wait to update isn't known right now",
    refused: "Nothing was started",
    /** The call itself failed, so what it did isn't known; the second, of the one that ends the waiting of all. */
    lost: "It isn't known whether it started",
    lostStop: "It isn't known whether the waiting ended",
    /** Boxes that wait by a click of their own, without an Update All under way. */
    waits: (n: number) => `${n} boxes wait to update`,
    /** The same, after what became of the last Update All. */
    waitsToo: (n: number) => `${n} waiting`,
  },
  updateRefusals: UPDATE_REFUSALS,
  setUp: "Set Up Again…",
  remove: "Delete Box…",
  /** Set Up Again builds the box image anew first. */
  setUpWhat:
    "The box image is built anew first, with current tools. The box keeps running meanwhile and is then set up fresh.",
  /** What else it means, one line each under `setUpWhat`. */
  setUpFacts: [{ label: "Takes", value: BUILD_TAKES }, SET_UP_STAYS, GOES],
  setUpNoImage: {
    what: `${NO_NEW_IMAGE}. The box is set up fresh from the last one.`,
    facts: [{ label: "Takes", value: "Seconds" }, NEW_IMAGE_AGAIN, SET_UP_STAYS, GOES],
  },
  setUpUnsure: {
    what: `The box is set up fresh, ${NEW_OR_LAST}. It keeps running while one is built.`,
    facts: [
      { label: "Takes", value: `Seconds, or ${IMAGE_BUILD_USUALLY} where a new image is built first` },
      IMAGE_UNSURE,
      SET_UP_STAYS,
      GOES,
    ],
  },

  /** A refused action call, one sentence. */
  refusals: {
    busy: (name: string) => `${quoted(name)} is busy with something else. Wait a moment, then try again.`,
    full: () => "Too many boxes are changing right now. Wait a moment, then try again.",
    // Not seen through the call: once the plugin's stop has begun, its wrapper rejects the call
    // ("The plugin stopped") before the handler runs, which the tab shows as `error`.
    stopping: () => TRY_AGAIN,
    invalid: () => TRY_AGAIN,
    // The row's request names its project, so a project is missing only for a request this tab does not make.
    noProject: () => TRY_AGAIN,
    // The only one that comes with a reason (`CallRefusal.details`).
    error: () => `That didn't work. ${TRY_OR_LOOK}`,
  } satisfies Record<CallRefusalReason, (name: string) => string>,
  inUse: (name: string) =>
    `${quoted(name)} is still in use: a chat, a terminal or another program runs in it. Close it, then try again.`,
  /** The same where what runs in it can be ended with it; `force` is the label of the button that asks. */
  inUseForce: (name: string, force: string) =>
    `${quoted(name)} is still in use: a chat, a terminal or another program runs in it. Close it and try again, or choose ${force} to end it.`,
  /** `why`: the opened row has the reason, as its last error. */
  couldNot: (verb: string, name: string, why: boolean) =>
    `Couldn't ${verb} ${quoted(name)}. ${why ? TRY_OR_LOOK : "Try again."}`,
  /** *Create Box* found files a deleted box of this name kept, not known as this project's (B29): nothing is handed over. */
  otherProjectsData: (name: string) =>
    `Couldn't create ${quoted(name)}: files and chats of an earlier box of this name are still kept, and they are not this project's, or that can't be told. They stay where they are. Rename this project's folder, or ask whoever set up this computer to remove that box's files and chats.`,
  /** In box mode, *Create Box* found files of a box of this name that no record gives to a project (B29), before the tab knew. */
  keptWithoutRecord: (name: string) =>
    `Couldn't create ${quoted(name)}: files and chats of an earlier box of this name are still there. Choose Create Box… in its row to say whether they are this project's.`,
  /** Podman has a container of the box's name already; the shared box can't be deleted, but set up again. */
  boxThere: (name: string, shared: boolean, inPlace: boolean) =>
    shared
      ? `Couldn't create ${quoted(name)}: it is there already from before. ${setUpToFix(inPlace)}`
      : `Couldn't create ${quoted(name)}: a box of this name is there already. If no chat starts in it, ${inPlace ? "open its row, choose Delete Box…" : "choose Delete Box… under the project's More"} and keep its chats, then choose Create Box.`,
  /**
   * A preview port of the box is taken on the host; `further`: one it has only with more than one preview address. Only
   * Create Box and Set Up Again give it another one, and where they failed they found none (B314). A Start or Restart keeps
   * the ports the box was made with, so a lower number changes nothing for it.
   */
  portTaken: (action: BoxJobAction, name: string, port: number | null, further: boolean, inPlace: boolean) => {
    const why = `Couldn't ${VERBS[action]} ${quoted(name)}: another program or box uses its preview port${port === null ? "" : ` ${port}`}.`;
    const made = action !== "start" && action !== "restart";
    const stop = `Stop that one${further && made ? " or set fewer preview addresses in the Boxes tab" : ""}, then try again`;
    if (action === "renew") return `${why} ${stop}.`;
    return `${why} ${stop}, or ${action === "new" ? "choose Create Box" : setUpAgainWhere(inPlace)} to give the box another port.`;
  },
  /**
   * *Create Box* or *Set Up Again* gave the box another preview port than `from` (B314), as that was taken, or `taken`, a
   * further one of the box's; null where nobody knows any more which.
   */
  portMoved: (name: string, address: string, from: number, taken: number | null = from) => {
    const has = `${quoted(name)} has a new preview address: ${address}.`;
    if (taken === null) return `${has} Change bookmarks and forwards that name its old port ${from}.`;
    if (taken !== from)
      return `${has} Another program or box uses its preview port ${taken}, and all its ports change together. Change bookmarks and forwards that name ${from} or another old port.`;
    return `${has} Another program or box uses its old port ${from}, so change bookmarks and forwards that name it.`;
  },
  /** *Create Box* for a project folder Claude names as another box's (B29): the two would share one chat history. */
  sharedHistoryName: (name: string) =>
    `Couldn't create ${quoted(name)}: Claude would keep this project's chats under the same name as those of another box's project folder, so each would see the other's. Rename this project's folder.`,
  /** *Create Box*, or *Set Up Again* in box mode, could not replace a hard link with a copy (B188): the log names the file. */
  linkedFiles: (verb: string, name: string) =>
    `Couldn't ${verb} ${quoted(name)}: a file in this project may be shared with another folder through a hard link, and it couldn't be checked or replaced with a copy. The daemon log names it and says why, for example no disk space. Fix that, then try again.`,
  /** A box an earlier version made with a mount that is not safe to start again (B29). */
  worktreesInProject: (verb: string, name: string, inPlace: boolean) =>
    `Couldn't ${verb} ${quoted(name)}: its worktrees folder lies inside the project folder and is still mounted on its own, which is not safe. ${setUpToFix(inPlace)}`,
  /** A box needs the image, and the user has not agreed to its build (B38); the tab's own button asks first. */
  buildNotAllowed: (verb: string, name: string) =>
    `Couldn't ${verb} ${quoted(name)}: building the box image needs your OK first. Press Build Image… in the setup of the Boxes tab, then try again.`,
  /** A running box the last start found without a network (B154). */
  noNetworkNotice: (name: string) =>
    `${quoted(name)} has no network, so no new chat starts in it. Restart it to fix this.`,
  /** In box mode, a box that mounts Paseo's attachment folders as they no longer are. */
  attachmentsOld: (name: string, inPlace: boolean) =>
    `Files attached in the app don't reach ${quoted(name)}. ${setUpToFix(inPlace)}`,
  /** A box without the proxy's certificate, such as one made before Agent Vault was connected. */
  caMissing: (name: string, inPlace: boolean) =>
    `${quoted(name)} reaches no service of Agent Vault, as the proxy's certificate isn't in it. ${setUpToFix(inPlace)}`,
  /** The same in the Overview's row, for `n` boxes. */
  caMissingCount: (n: number) => `${count(n, "box reaches", "boxes reach")} no service`,

  /** *Create Box* where a home of this name is there that no record gives to a project (B29): asked first, nothing chosen. */
  createAsk: "Create Box…",
  createTitle: (name: string) => `Create ${quoted(name)}`,
  createWhat:
    "An earlier box of this name left its files here, with its login and chats. Do they belong to this project?",
  createFolder: "Folder",
  createChanged: "Last changed",
  createChangedUnknown: "Not known",
  createChoices: {
    takeOver: "Yes, use them in the new box",
    setAside: "No, start with an empty box",
  } satisfies Record<HomeChoice, string>,
  /** What each choice means, a line each. */
  createFacts: [
    { label: "Yes", value: "Every agent of this project can then read the login and the chats in it" },
    { label: "No", value: "The old folder gets another name and stays; nothing is deleted" },
  ],

  forceTitle: (action: Forceable, name: string) =>
    action === "stop" ? `Force Stop ${quoted(name)}` : `Force Restart ${quoted(name)}`,
  forceWhat: {
    stop: "Everything that runs in the box ends, also in the middle of its work. Then the box stops.",
    restart: "Everything that runs in the box ends, also in the middle of its work. Then the box starts again.",
  } satisfies Record<Forceable, string>,
  /** What else it means, one line each under `forceWhat`. */
  forceFacts: [{ label: "Ends", value: ENDS }, STAYS],
  forceConfirm: { stop: "Force Stop", restart: "Force Restart" } satisfies Record<Forceable, string>,

  setUpTitle: (name: string) => `Set Up ${quoted(name)} Again`,
  setUpConfirm: "Set Up Again",
  removeTitle: (name: string) => `Delete ${quoted(name)}?`,
  /** *Create Box* outside box mode, while the project's files are not the box's yet (B52). */
  giveWhat: "The project's files are given to the box's user. You no longer write them yourself.",
  giveFacts: [
    { label: "You can read", value: "Only what everyone may read; an .env only its owner may read is closed to you" },
    { label: "Still open to you", value: "Every file, under Files while the box runs" },
    { label: "Way back", value: "Delete the box and take the project back" },
  ],

  takeBack: "Take Project Back…",
  takeBackTitle: (name: string) => `Take Back ${quoted(name)}`,
  takeBackWhat:
    "The project's files become yours again. The next agent or terminal you start here makes a box and gives it the files again.",
  takeBackFacts: [
    { label: "Stays", value: "What agents changed, also Git hooks and settings: check them before you use Git there" },
    { label: "Takes", value: "Up to a few minutes with very many files" },
    { label: "If it stops midway", value: "Choose it again to finish" },
  ],
  takeBackConfirm: "Take Project Back",
  /** Whose the files are, in the row without a box and in the opened one (B52); `box` with a box says what that means. */
  filesLine: {
    box: "No box, but the files still belong to one",
    partly: "Some of the files may still belong to a box",
    other: "The files belong to another user",
  } satisfies Record<Exclude<ProjectOwner, "yours">, string>,
  filesOfBox: "Belong to the box; you read only what everyone may read",
  /** Why the files are not back: a box that has them, something that still changes them, or no box's at all (B52). */
  boxStillThere: (name: string) =>
    `Couldn't take ${quoted(name)} back: a box still has its files. Delete that box first. If its row shows none, choose Create Box, then Delete Box….`,
  filesInChange: (verb: string, name: string) =>
    `Couldn't ${verb} ${quoted(name)}: something still changes the owner or the content of its files. Wait a few minutes, then try again.`,
  filesOfOthers: (name: string) =>
    `Couldn't take ${quoted(name)} back: its files belong to another user of the computer, not to a box. Nothing was changed.`,
  /** It stopped midway; `deleted`: after *Delete Box* with the project, whose box is gone. */
  notAllBack: (name: string, deleted: boolean) =>
    `${deleted ? `${quoted(name)} is deleted, but` : `Couldn't finish taking ${quoted(name)} back:`} some of the project's files may still belong to the box. Open its row and choose Take Project Back… to go on.`,

  /** What goes, with the option off and on (BX5): the project folder always stays, the option takes the box's chats and settings. */
  removeWhat: "The box is removed. Your files and chats stay.",
  removeAllWhat: "The box, its chats, its settings and its snapshots are deleted. Your project folder stays.",
  removeData: "Also delete the box's chats and settings",
  removeDataHint: "This can't be undone",
  /** Outside box mode, where the project's files are the box's (B52). */
  removeFiles: { label: "Project's files", value: "Still belong to the box's user until you take them back" },
  /** The same where it is not known whose they are, or whose project Paseo doesn't list: the box can't give them back. */
  removeFilesMaybe: { label: "Project's files", value: "May still belong to the box's user afterwards" },
  removeBack: "Also take the project back",
  removeBackHint: "Its files are yours again once the box is deleted",
  removeTypeName: (name: string) => `Type ${quoted(name)} to delete its chats and settings.`,
  removeTypeNameLabel: "Box name to confirm",
  removeConfirm: "Delete Box",
  removeAllConfirm: "Delete Box and Chats",

  checking: SUMMARY_TEXTS.checking,
  /** At the list's head, after when it was read: why it can't be read anew just now (B319). */
  imageWork: "Working on the box image",
  /** A change made in a project's sheet that was not saved; `said` is why. */
  unsaved: {
    services: (said: string) => `Its services weren't changed. ${asSentence(said)}`,
    account: (said: string) => `Its Claude account wasn't changed. ${asSentence(said)}`,
    messages: (said: string) => `Its messages weren't changed. ${asSentence(said)}`,
    schedules: (said: string) => `Its schedules set by agents weren't changed. ${asSentence(said)}`,
  },
  noServices: "No services",
  servicesFailed: (message: string) => `Can't ask the plugin for the services: ${message}`,
  services: (assigned: string, gets: string) => `${assigned}. A new session gets ${gets}.`,
  noService: "no service",
  noAccount: "New agents of this project get no account from the plugin",
  ownAccount: "Chosen for this project",
  activeAccount: "The active account",
  movedAccount: "Moved to it at a limit",

  /** Own groups: they only sort this list. */
  other: "Other",
  /** A section's head: the group's name and how many rows it holds. */
  groupHead: headCount,
  groupsUnreadable: "The saved groups can't be read",
  groupsUnread: "The groups couldn't be read just now",
  groupsMissing: "The list shows no groups",
  clearGroups: "Clear Groups…",
  readGroupsAgain: "Try Again",
  clearGroupsTitle: "Clear Groups?",
  clearGroupsWhat:
    "The saved groups can't be read and are deleted; the list starts with none. The boxes themselves don't change.",
  clearGroupsConfirm: "Clear Groups",
  clearingGroups: "Clearing…",
  groupsNotSaved: "The groups weren't saved. Try again.",
  groupsChangedMeanwhile: "The groups changed meanwhile. Check and try again.",
  /** In Edit Groups, once its list followed a change another app saved. */
  groupsChangedElsewhere: "Another app changed the groups. Check the list, then save.",
  /** The opened row's button, also in a group: the head above the row says which. */
  moveToGroup: "Move to Group…",
  moveTitle: (title: string) => `Move ${quoted(title)}`,
  noGroup: "No group",
  newGroupChoice: "New group:",
  newGroupName: "e.g. Clients",
  moveHint: "Groups only sort this list. The box itself doesn't change.",
  move: "Move",
  moving: "Moving…",
  editGroups: "Edit Groups…",
  groupsTitle: "Edit Groups",
  groupsWhat: "Groups sort this list, like folders. The boxes themselves don't change.",
  groupName: "Group name",
  deleteGroup: "Delete",
  deleteGroupLabel: (name: string) => `Delete the group ${quoted(name)}`,
  addGroup: "Add Group",
  /** What Save takes away: the groups deleted in the dialog, by name; where their boxes then stand depends on the rest. */
  groupsGo: (names: readonly string[]) =>
    `Save deletes ${listOf(names.map(quoted))}. ${names.length === 1 ? "Its" : "Their"} boxes stay.`,
  /** Why a group name is not taken, one sentence. */
  groupNameProblems: {
    empty: "Give the group a name.",
    long: `At most ${GROUP_NAME_MAX} characters.`,
    control: "Leave out tabs, line breaks and invisible characters.",
    taken: "A group with this name already exists.",
  } satisfies Record<GroupNameProblem, string>,
  groupsFull: `At most ${MAX_GROUPS} groups.`,
  membershipsFull: `At most ${MAX_MEMBERSHIPS} boxes can be in groups; take one out first.`,
  /** The setup checklist (S5, "Setup checklist"); each line's title and sentence are shared/setup-checklist.ts's. */
  setup: {
    title: "Setup",
    /** The section's head while something is left to do. */
    stepsLeft: (n: number) => `Setup · ${count(n, "step")} left`,
    checks: "Setup checks",
    /** The Overview's sentence while the checks are read. */
    reading: "Checking the setup",
    /** The Overview's sentence while the checks can't be read. */
    failed: "The setup couldn't be checked",
    /** The step while the app itself could not read the checks; `both` where it could not read the box list either. */
    checkAgain: {
      title: "Check the setup again",
      why: "It couldn't be checked",
      both: "It couldn't be checked, nor could the boxes be read",
    },
    /** The step while the app itself could not read the box list alone. */
    readBoxes: { title: "Read the boxes again", why: "They couldn't be read" },
    /**
     * The last row: every check with nothing to do, opened its sentences; with steps left (`left`) it is the rest.
     * Where not each of them is fine (`fine`), what is not only hardens this computer further: what is needed is set up.
     */
    rest: (left: boolean, fine: boolean) => `Everything${left ? " else" : ""}${fine ? "" : " needed"} is set up`,
    /** The Overview's sentence while steps are left, or all of them are under way. */
    left: (n: number, closed: boolean) => `${count(n, "setup step")} left${closed ? ", agents can't start yet" : ""}`,
    underWay: "Setup is under way",
    /** The one button of a step, by what it does (`SetupStepAct`); the build's and box mode's open their dialogs. */
    show: "Show How",
    connect: "Connect…",
    /** Puts away a step nothing needs, for this computer. */
    notNeeded: "Not Needed",
    puttingAway: "Saving…",
    notPutAway: "That couldn't be saved. Try again.",
    again: "Try Again",
    /** Copies a command to run on this computer. */
    copy: "Copy Command",
    commandCopied: "Command copied. Run it in a terminal on this computer.",
    commandNotCopied: "The command couldn't be copied.",
    copyReport: "Copy Report",
    copied: "Report copied. It holds no keys, paths or host names.",
    notCopied: "The report couldn't be copied.",
    pageFailed: "The page didn't open. Try again.",
    /** After the box mode line's sentence: the daemon variable whose value box mode does not take. */
    variable: (name: string) => `Variable: ${name}.`,
    /** The button that turns off Paseo's agent tools, the dialog it opens first, and why they may still be on. */
    agentTools: {
      button: "Turn Off…",
      title: "Turn Off Paseo's Agent Tools",
      what: "Paseo's tools use one token for all agents and know no boundary between projects. This turns them off for every agent on this host.",
      goes: {
        label: "What goes",
        value: "Paseo's own tools for agents: other agents, schedules, change requests, the browser",
      },
      stays: { label: "What stays", value: "Messages between projects and scheduled runs, where you allow them" },
      back: {
        label: "Way back",
        value: "Enable tools in Paseo's settings for this host; no agent starts while they are on",
      },
      confirm: "Turn Off",
      busy: "Turning off…",
      refusals: {
        unavailable: "That isn't possible in box mode. The setup shows how.",
        refused: "Paseo refused. Turn off Enable tools in Paseo's settings for this host.",
        unanswered: "Paseo didn't answer. The setup shows whether they are off.",
        error: TRY_AGAIN,
      },
    },
  },
} as const;
