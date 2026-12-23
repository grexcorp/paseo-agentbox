import {
  BUILD_FAILED,
  NO_BOX,
  OWN_BUILD_FAILED,
  OWN_CONTAINERFILE_INVALID,
  STOPPED_WITH_PLUGIN,
  type BoxAction,
  type BoxActionAnswer,
} from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS, type ImageJobFailure } from "../shared/box-image";
import { GROUP_NAME_MAX, MAX_GROUPS, MAX_MEMBERSHIPS, type GroupNameProblem } from "../shared/box-groups";
import { BOX_NAME_MAX } from "../shared/boxes";
import { SETUP_SENTENCES } from "../shared/setup-checklist";
import { asWritten, DISCLOSURE_TEXTS } from "./ui-texts";

/*
 * Every text of the Boxes tab, in one place: the view model (`client/boxes-view.ts`) and the screen
 * (`client/boxes-screen.tsx`) take their words from here. Plain English and short words on the
 * first level; a technical reason only behind "Details". A name is set in curly quotes.
 */

/** A name someone gave, in quotes, kept as written (L6 reads it as one word). */
const quoted = (name: string) => `“${asWritten(name)}”`;

/** The longest an image build may take, in minutes, from its constant. */
const BUILD_MINUTES = IMAGE_BUILD_TIMEOUT_MS / 60_000;
/** How long an image build usually takes, in the build dialog and the built-in Set Up Again dialog. */
const BUILD_USUALLY = "about 10 to 20 minutes";

/** What setting a box up again keeps and what it takes away. */
const KEEPS = "Your files and chats stay. Programs you installed yourself inside the box are removed.";

/** A call that did not work, for a reason the reader can do nothing about but try again. */
const TRY_AGAIN = "That didn't work. Refresh and try again.";

/** A refused action call, by the daemon's reason, or `error` when the call itself failed. */
export type CallRefusalReason = Extract<BoxActionAnswer, { ok: false }>["reason"] | "error";

/**
 * The general note on a plugin with a wrapper of its own (S5, "Wrap conflict"): one Paseo runs after Agentbox fails
 * every open, and Agentbox never learns of it, so the tab says it whenever agents start in boxes.
 */
const OTHER_WRAPPER =
  "If another plugin starts agents in its own wrapper, agents and terminals can't open here: turn that plugin off.";

export const BOX_TEXTS = {
  tab: "Boxes",
  loading: "Reading the box list",
  noOverview: "No box overview on this host",
  /** The card's sentence, which the setup lines Podman and Box image say too while there is no overview. */
  noOverviewHint: SETUP_SENTENCES.noBoxOverview,
  /**
   * The line about the box starter (the plugin's own), shown when `BoxesResult.starter` is true: what the boxes protect on this
   * computer in plain words first, the reason behind it as the hint.
   */
  starter: {
    text: "Stage 1: agents start in boxes, but this computer is not hardened",
    hint: `The box starter, this plugin and Paseo belong to the same user, so a program running as that user could change them. Keys stay in the Agent Vault proxy either way. ${OTHER_WRAPPER}`,
  },
  otherWrapper: OTHER_WRAPPER,
  /** What the setup list's image line adds from the box list (`BoxesResult.image`), and its build dialog. */
  image: {
    building: `Building. This can take up to ${BUILD_MINUTES} minutes; boxes and agents keep running meanwhile.`,
    /** Why the last build failed, in plain words, by its fixed reason. */
    failed: {
      [BUILD_FAILED]:
        "The last build didn't work. Check the internet connection and the free disk space, then try again.",
      "timed out": `The last build took longer than ${BUILD_MINUTES} minutes and was stopped. Try again.`,
      "ended by a signal": "The last build was stopped before it finished. Try again.",
      [STOPPED_WITH_PLUGIN]: "The last build was stopped before it finished. Try again.",
      "could not start": "The last build couldn't start. The daemon log says why.",
      [OWN_CONTAINERFILE_INVALID]:
        "This computer's own Containerfile can't be used, so nothing of it was built. The daemon log says why.",
      [OWN_BUILD_FAILED]:
        "The box image was built, but this computer's own additions failed. The daemon log says which step to fix.",
    } satisfies Record<ImageJobFailure, string>,
    /** Said after the line's hint when this computer adds its own Containerfile to the image. */
    own: "With this computer's own additions.",
    /** Added to the build dialog then, behind its click. */
    ownWhat:
      "Then it builds this computer's own additions on top, from the Containerfile its daemon names (AGENTBOX_BOX_CONTAINERFILE). Boxes start from that image.",
    build: "Build Image…",
    buildingButton: "Building…",
    title: "Build the Box Image?",
    what:
      "Podman builds the image boxes start from, on this computer: it downloads a Node base system, Git, Claude Code and Codex from the internet and puts them together. " +
      `This takes ${BUILD_USUALLY}, at most ${BUILD_MINUTES}, and a few GB of disk space. Boxes and agents keep running meanwhile.`,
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
  skipped: (n: number) =>
    n === 1 ? "1 entry of the box list was not readable" : `${n} entries of the box list were not readable`,
  newBox: "New Box…",

  projects: "Projects",
  others: "Other boxes",
  noProjects: "No projects on this host yet",
  noProjectsHint: "Open a folder as a project in Paseo; it shows up here.",

  running: "Running",
  stopped: "Stopped",
  broken: "Not working",
  noNetwork: "No network",
  noBox: "No box yet",
  noName: "Its folder name can't be a box name",
  ambiguous: "Two projects have this folder name, so no box is shown",
  shared: "Shared box",
  sharedHint: "Used by projects that have no box of their own",
  noProject: "Not used by a project",
  /**
   * The word a row shows while a job of this action is under way: a state word in sentence case, also in the
   * Connections tab's box column. The row's disabled button says it as a label, through `titleCase`.
   */
  underWay: {
    new: "Creating…",
    renew: "Setting up…",
    stop: "Stopping…",
    start: "Starting…",
    rm: "Deleting…",
  } satisfies Record<BoxAction, string>,
  /** The verb of an action in "Couldn't VERB". */
  verbs: {
    new: "create",
    renew: "set up",
    stop: "stop",
    start: "start",
    rm: "delete",
  } satisfies Record<BoxAction, string>,

  start: "Start",
  stop: "Stop",
  create: "Create Box",
  preview: "Preview",
  previewLabel: (name: string) => `Open the preview of ${quoted(name)}`,
  previewFailed: "The preview didn't open. Try again.",
  more: "More",
  /** The disclosure toggle while it is open. */
  less: "Less",
  moreLabel: (title: string) => `More about ${title}`,

  facts: {
    folder: "Project folder",
    name: "Box name",
    version: "Version",
    preview: "Preview address",
    state: "Reported state",
    services: "Agent Vault services",
    claude: "Claude account",
  },
  upToDate: "Up to date",
  updateAvailable: "Update available: set the box up again to get it",
  /** The small pill in a box's row while it runs an older image; More says what to do. */
  updatePill: "Update",
  setUp: "Set Up Again…",
  remove: "Delete Box…",
  sharedNoDelete: "The shared box can't be deleted: other projects need it.",
  /** Set Up Again builds the box image anew first. */
  setUpWhat:
    `First builds the box image anew, with current tools: ${BUILD_USUALLY}, at most ${BUILD_MINUTES}. The box keeps running meanwhile. ` +
    `Then sets the box up fresh from it, with the same preview address. ${KEEPS}`,
  setUpLine: (what: string) => `Set Up Again: ${what}`,

  /** A refused action call, one sentence. */
  refusals: {
    busy: (name: string) => `${quoted(name)} is busy with something else. Wait a moment, then try again.`,
    full: () => "Too many boxes are changing right now. Wait a moment, then try again.",
    // Not seen through the call: once the plugin's stop has begun, its wrapper rejects the call
    // ("The plugin stopped") before the handler runs, which the tab shows as `error`.
    stopping: () => TRY_AGAIN,
    invalid: () => TRY_AGAIN,
    noProject: () =>
      "Here a box is made only for a project: add its folder as a project in Paseo, then choose Create Box in the project's row.",
    error: () => TRY_AGAIN,
  } satisfies Record<CallRefusalReason, (name: string) => string>,
  inUse: (name: string) =>
    `${quoted(name)} is still in use: a chat or terminal is open in it. Close it, then try again.`,
  couldNot: (verb: string, name: string) =>
    `Couldn't ${verb} ${quoted(name)}. Try again; if it keeps failing, ask whoever set up this computer.`,
  /** *Create Box* found files a deleted box of this name kept, not known as this project's (B29): nothing is handed over. */
  otherProjectsData: (name: string) =>
    `Couldn't create ${quoted(name)}: files and chats of an earlier box of this name are still kept, and they are not this project's, or that can't be told. They stay where they are. Rename this project's folder, or ask whoever set up this computer to remove that box's files and chats.`,
  /** In box mode, *Create Box* found files of a box of this name that no record gives to a project (B29). */
  keptWithoutRecord: (name: string) =>
    `Couldn't create ${quoted(name)}: files and chats of an earlier box of this name are still there, and nothing says which project they belong to. Ask whoever set up this computer to rename the folder ${quoted(name)} among the box homes to ${quoted(`${name}.old`)}, then choose Create Box. The old chats stay in the renamed folder.`,
  /** Podman has a container of the box's name already; the shared box can't be deleted, but set up again. */
  boxThere: (name: string, shared: boolean) =>
    shared
      ? `Couldn't create ${quoted(name)}: it is there already from before. Set it up again (under More).`
      : `Couldn't create ${quoted(name)}: a box of this name is there already. Delete it (under More) without its chats, then choose Create Box.`,
  /** The box's preview port is taken on the host. */
  portTaken: (verb: string, name: string, port: number | null) =>
    `Couldn't ${verb} ${quoted(name)}: another program or box uses its preview port${port === null ? "" : ` ${port}`}. Stop that one, then try again.`,
  /** *Create Box* for a project folder Claude names as another box's (B29): the two would share one chat history. */
  sharedHistoryName: (name: string) =>
    `Couldn't create ${quoted(name)}: Claude would keep this project's chats under the same name as those of another box's project folder, so each would see the other's. Rename this project's folder.`,
  ready: (name: string) =>
    `${quoted(name)} is ready. Next: add its folder as a project in Paseo, then choose its services in the Agent Vault tab.`,
  /** A running box the last start found without a network (B154). */
  noNetworkNotice: (name: string) =>
    `${quoted(name)} has no network, so no new chat starts in it. Stop it and start it again.`,
  /** In box mode, a box that mounts Paseo's attachment folders as they no longer are. */
  attachmentsOld: (name: string) =>
    `Files attached in the app don't reach ${quoted(name)}. Set it up again (under More) to fix this.`,
  details: DISCLOSURE_TEXTS.details,
  dismiss: "Dismiss",

  cancel: "Cancel",
  setUpTitle: (name: string) => `Set Up ${quoted(name)} Again?`,
  setUpConfirm: "Set Up Again",
  removeTitle: (name: string) => `Delete ${quoted(name)}?`,
  removeWhat: "The box is removed. Your files and chats stay, and opening the project in Paseo sets the box up again.",
  /** The project folder always stays: the option deletes the box's chats and settings. */
  removeData: "Also delete the box's chats and settings",
  removeDataHint: "This can't be undone. The project folder and its files stay as they are.",
  removeTypeName: (name: string) => `Type ${quoted(name)} to delete its chats and settings.`,
  removeTypeNameLabel: "Box name to confirm",
  removeConfirm: "Delete Box",
  removeAllConfirm: "Delete Box and Chats",

  newTitle: "New Box",
  newWhat: "A box is a separate space where agents work on one project. A project uses the box named like its folder.",
  nameLabel: "Name",
  namePlaceholder: "e.g. web-shop",
  nameRule: `Small letters, digits and dashes, starting with a letter or digit, up to ${BOX_NAME_MAX} characters.`,
  nameShared: `${quoted(NO_BOX)} is the name of the shared box. Choose another name.`,
  nameTaken: (name: string) => `There is already a box named ${quoted(name)}.`,
  nameUsedBy: (title: string) => `${quoted(title)} will use this box.`,
  nameUsedByTwo: "Two projects have this folder name, so neither will use this box.",
  nameUnused: "No project uses this name yet.",

  checking: "Checking…",
  noServices: "No services",
  servicesFailed: (message: string) => `Cannot ask the plugin for the services: ${message}`,
  services: (assigned: string, gets: string) => `${assigned}. A new session gets ${gets}.`,
  noService: "no service",
  noAccount: "New agents of this project get no account from the plugin",
  ownAccount: "Chosen for this project",
  activeAccount: "The active account",

  /** Own groups: they only sort this list. */
  newGroup: "New Group…",
  editGroups: "Edit Groups…",
  other: "Other",
  groupEmpty: "Empty. Pick this group for a box to put it here.",
  groupsUnreadable: "The saved groups can't be read, so the list shows no groups.",
  clearGroups: "Clear Groups…",
  groupsUnread: "The saved groups couldn't be read just now, so the list shows no groups.",
  readGroupsAgain: "Reload",
  clearGroupsTitle: "Clear Groups",
  clearGroupsWhat: "The saved groups can't be read. Start with no groups? The boxes themselves don't change.",
  clearGroupsConfirm: "Clear Groups",
  groupsNotSaved: "The groups weren't saved. Try again.",
  groupsChangedMeanwhile: "The groups changed meanwhile. Check and try again.",
  showGroup: (name: string, count: number) => `${name}, ${count}`,
  /** More's button: where the row is, or "Move to Group…" when it is in none. */
  inGroupOr: (name: string | null) => (name === null ? "Move to Group…" : `Group: ${asWritten(name)}…`),
  moveTitle: (title: string) => `Group of ${quoted(title)}`,
  noGroup: "No group",
  newGroupChoice: "New group:",
  newGroupName: "e.g. Clients",
  moveHint: "Groups only sort this list. The box itself doesn't change.",
  move: "Move",
  groupsTitle: "Groups",
  firstGroupTitle: "New Group",
  groupsWhat: "Groups sort this list, like folders. A box is in one group at most; the boxes themselves don't change.",
  groupsDeleteHint: `Deleting a group moves its boxes to ${quoted("Other")}.`,
  groupName: "Group name",
  deleteGroup: "Delete",
  deleteGroupLabel: (name: string) => `Delete the group ${quoted(name)}`,
  addGroup: "Add",
  firstGroupPlaceholder: "e.g. Clients",
  addGroupPlaceholder: "e.g. Suppliers",
  done: "Done",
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
    reading: "Checking the setup",
    failed: "The setup couldn't be checked. Refresh to try again.",
    ready: "Everything is set up.",
    check: "Worth a look: the lines marked Check or Problem.",
    closed: "Agents and terminals can't start until the lines marked Not ready are fixed.",
    copyReport: "Copy Report",
    copied: "Report copied. It holds no keys, paths or host names.",
    notCopied: "The report couldn't be copied.",
    /** After the box mode line's sentence: the daemon variable whose value box mode does not take. */
    variable: (name: string) => `Variable: ${name}.`,
    /** The box mode line's button and the dialog it opens before the setup starts. */
    boxMode: {
      button: "Set Up Box Mode…",
      busyButton: "Setting Up…",
      title: "Set Up Box Mode",
      what: "Box mode runs Paseo as the boxes' user, so Paseo reads and saves box files safely and runs nothing a box wrote.",
      providers:
        "Box mode runs only Claude and Codex: the setup turns every other provider off in Paseo's config, so Paseo starts none of them.",
      restart:
        "The setup checks this computer first and changes nothing if a check fails. Then it stops Paseo, hands Paseo's folder to the boxes' user and starts Paseo again in box mode. Agents and terminals that run now end, and the app connects again after about a minute. If a step fails, the setup puts everything back and Paseo runs as before.",
      /** The daemon's systemd user service the setup stops, as the box mode line names it. */
      stops: (unit: string) =>
        `The setup stops and turns off ${unit}, the systemd user service that runs Paseo now, with everything that runs in it. Box mode runs Paseo in a service of its own.`,
      back: "To go back later, run the setup's off step on this computer. It brings Paseo back as it was before.",
      backLink: "How to go back",
      confirm: "Set Up Box Mode",
      /** Why the request did not start the setup, by its fixed reason. */
      refusals: {
        unavailable: "Box mode can't be set up right now. Refresh the setup checklist to see why.",
        failed: "The setup couldn't start. The daemon log says why.",
        error: TRY_AGAIN,
      },
    },
  },
} as const;
