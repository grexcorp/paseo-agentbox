import { BOX_TEXTS } from "./boxes-texts";
import { ADD_ACCOUNT } from "../shared/claude-texts";
import { ROUTE_WRITE_TEXTS } from "../shared/switchboard/settings";
import type { InstructionsNone } from "../shared/switchboard/rpc";
import type { AddServiceProblem } from "../shared/assignment";
import { MAX_ENTRIES, MAX_PROJECTS } from "../shared/settings";

import { count } from "./count";
import { DISCLOSURE_TEXTS, quoted, titleCase } from "./ui-texts";
import { tabTitle, type TabId } from "./nav";

/** A write's refusal (a toast's words, without a full stop) as a sentence beside its control: with its full stop. */
export const sentence = (text: string) => `${text}.`;

/** A sentence as the quiet line of a row says it (L27): without its full stop, but for more than one of them. */
export const thought = (text: string) => (/[.!?]\s/.test(text) ? text : text.replace(/\.$/, ""));

const SERVICES = "Services";
const ROUTES = "Routes";
const NEEDS_LOOK = "Needs a look";
const WITHIN = "Within this project";

/*
 * Every text of the Connections tab, in one place: the model (`client/connections-model.ts`), the
 * list (`client/connections-list.ts`) and the screen (`client/connections-screen.tsx`) take their
 * words from here. Where the Boxes tab already says the same thing, the words come from
 * `BOX_TEXTS`, so the two tabs never word one fact differently. Tab titles come from
 * `SETTINGS_TABS` (`client/nav.tsx`).
 */

export const CONNECTION_TEXTS = {
  tiles: { projects: BOX_TEXTS.projects, accounts: tabTitle("claude"), services: SERVICES, routes: ROUTES },
  /** A tile read aloud: the number before its label, a sentence (cannot be read) after it, and that one needs a look. */
  tileLabel: ({
    value,
    label,
    state,
    attention,
  }: {
    value: string;
    label: string;
    state: string;
    attention: boolean;
  }) =>
    `${state === "failed" ? `${label}: ${value}` : `${value} ${label}`}${attention ? `, ${NEEDS_LOOK.toLowerCase()}` : ""}`,
  /** A tile's number while it is not known yet. */
  unknown: "…",
  /** In place of a tile's number when its settings cannot be read. */
  tileCantRead: "Can't be read",
  search: "Find a project",

  projects: BOX_TEXTS.projects,
  more: "More",
  /** The disclosure toggle while it is open. */
  less: DISCLOSURE_TEXTS.less,
  moreLabel: (title: string) => `More about ${title}`,
  box: "Box",
  claude: BOX_TEXTS.facts.claude,
  services: SERVICES,
  serviceCount: (n: number) => (n === 0 ? BOX_TEXTS.noServices : count(n, "service")),
  projectCount: (n: number) => count(n, "project"),
  /**
   * A cell of a row, or a value under More, that has nothing to show; it is read as what it means ("No services").
   * Paseo's own sign for a value of none (its Settings rows: `formatVersionWithPrefix` in the app's
   * `desktop/updates/desktop-updates.ts`, the daemon's PID in `desktop-updates-section.tsx`).
   */
  blank: "\u2014",
  /** A section's heading as it is read out, which also folds it: its title and its count. */
  sectionLabel: (title: string, count: string, extra: string | null) =>
    `${title}, ${count}${extra === null ? "" : `, ${extra.toLowerCase()}`}`,
  /** A routes cell read with its mark: the count, then that one of them needs a look. */
  routesSaid: (word: string, attention: boolean) => (attention ? `${word}, ${NEEDS_LOOK.toLowerCase()}` : word),
  checking: BOX_TEXTS.checking,
  /** In a row or under More, where a document that cannot be read leaves a value unknown. */
  cantRead: "Can't be read right now",

  noAccount: "No account",
  noAccounts: "No Claude accounts are listed yet.",
  accountUnused: "No project uses this account.",
  noServices: BOX_TEXTS.noServices,
  noProjects: BOX_TEXTS.noProjects,
  noProjectsHint: BOX_TEXTS.noProjectsHint,
  noMatch: "No project matches.",
  /** A settings document that cannot be read: what is wrong, and where to look. */
  claudeUnreadable: "Claude accounts can't be read",
  vaultUnreadable: "Agent Vault settings can't be read",
  saysWhy: (id: TabId) => `The ${tabTitle(id)} tab says what is wrong`,

  /** The switch at the right of the title line, wide screens only. */
  views: { list: "List", map: "Map" },
  /** Instead of a map that does not fit the tab. */
  tooMany: "Too many to draw here; this is the list.",
  /** The map: its legend, what to do, and how to see everything again. */
  boxRunning: "Box running",
  uses: "Uses",
  pick: "Pick anything to see what belongs to it.",
  showAll: "Show All",
  /** A node of the map read aloud: what it is (an account or a service; a project is said by its title), its name, then what it relates to. */
  nodeLabel: (kind: string | null, name: string, parts: readonly string[]) => {
    const said = kind === null ? name : `${kind} ${name}`;
    return parts.length === 0 ? said : `${said}: ${parts.join(", ")}`;
  },
  service: "Service",

  /**
   * Routes: a route lets the agents of one project message those of another. The word stands on the tile, the column,
   * the section, the More lines and the legend.
   */
  routes: ROUTES,
  routeCount: (n: number) => (n === 0 ? "No routes" : count(n, "route")),
  routesTo: "Routes to",
  routesFrom: "Routes from",
  /** In More, where a direction has no route. */
  noRoute: "No project",
  within: WITHIN,
  /** A route within a project, where a line names the other project. */
  ownAgents: "Between its own agents",
  /** A route read aloud and in a row: "web-shop to research-notes", "web-shop within this project". */
  routeName: (from: string, to: string | null) =>
    to === null ? `${from} ${WITHIN.toLowerCase()}` : `${from} to ${to}`,
  /** What a route allows, where it works or waits. */
  routeAllows: (from: string, to: string | null) =>
    to === null ? `Agents in ${from} may message each other.` : `Agents in ${from} may message ${to}.`,
  /** A project's route within it, read aloud on the map: "within this project: Working". */
  withinState: (word: string) => `${WITHIN.toLowerCase()}: ${word}`,
  noRoutes: "No project may message another yet.",
  noRouteMatch: "No route matches.",
  /** A mark beside what does not work, read aloud. */
  needsLook: NEEDS_LOOK,
  messagesUnreadable: "Messages settings can't be read",
  /** Said once above the picture while no message gets through, whatever a project may message. */
  messagesOff: "Messages between projects are off",
  turnOn: "Turn them on in the Messages tab",
  unchecked: "Messages can't be checked right now",
  /** The map's legend for the routes. */
  route: "Route",
  routeWaits: "Route, off or not checked",
  notWorking: "Not working",

  /** Opens a project's sheet in place (no chevron: it does not leave the tab), below its More panel and on a route's row. */
  change: titleCase("Change…"),
  changeLabel: (title: string) => `Change ${title}…`,
  /** Projects Paseo no longer lists that still have settings for messages here. */
  removedTitle: "Removed projects",
  removedHint: "Paseo no longer lists these projects. Their settings for messages are still here.",

  /** The Connections page (client/connections-page.tsx). */
  page: {
    title: tabTitle("connections"),
    kinds: { project: BOX_TEXTS.projects, service: SERVICES, account: "Accounts" },
    kindsLabel: "What the list shows",
    search: "Find a project or service",
    noMatch: "Nothing matches",
    /** The page's head: how many things need a look, which opens them; without any, how many projects there are. */
    needLook: (n: number) => `${n} ${n === 1 ? "needs" : "need"} a look`,
    projectCount: (n: number) => count(n, "project"),
    /** A line of the list read aloud: its name, then its signs. */
    said: (title: string, linked: boolean, needsLook: boolean) =>
      [title, ...(linked ? ["connected"] : []), ...(needsLook ? [NEEDS_LOOK.toLowerCase()] : [])].join(", "),
    /** What stands in the middle, over its card. */
    middle: { project: "Project", service: "Service", account: BOX_TEXTS.facts.claude },
    /** What stands beside the middle. */
    from: "Can be messaged by",
    uses: "Can use",
    to: "Can message",
    users: "Used by",
    noProject: "No project yet",
    groupTitle: (title: string, n: number) => (n === 0 ? title : `${title} · ${n}`),
    showMore: (n: number) => `Show ${n} more`,
    boxFails: "Its box doesn't work",
    gone: "Not in Agent Vault any more",
    goneFrom: (service: string) => `${service} isn't in Agent Vault any more`,
    /** Why messages don't get through where a project has no messages service; without its name where the row has it. */
    lacks: (project: string | null, service: string) => `${project ?? "It"} doesn't have the ${service} service`,
    /** The two lines of a project's card. */
    box: "Box",
    noBox: BOX_TEXTS.noOverview,
    service: "Agent Vault service",
    bundle: "Agent Vault bundle",
    change: titleCase("Change…"),
    /** What *Change…* changes, read aloud: a page has more than one. */
    changeSaid: (what: string, title: string) => `Change ${quoted(what)} of ${quoted(title)}`,
    /** The way back to the list where one thing has the page to itself (a phone). */
    back: "All connections",
    servicesTitle: (title: string) => `Change Services of ${quoted(title)}`,
    accountTitle: (title: string) => `Choose an Account for ${quoted(title)}`,
    accountActive: "The active account",
    accountHint: "Running agents keep their account until they are opened again.",
    accountsUnread: "The Claude accounts can't be read right now, so none can be chosen.",
    choose: titleCase("Choose"),
    choosing: "Saving…",
    notRead: "The services can't be read right now, so they can't be changed.",
  },

  /** The sheet "Change" of a project (client/connections-sheet.tsx). */
  sheet: {
    sub: "Messages and schedules set by agents",
    routes: ROUTES,
    routesHint: "A route lets agents here send messages to that project.",
    noTargets: "No other project has a root path, so no route can be set.",
    notListed: "No longer listed by Paseo",
    noRootPath: "No root path: no agent can be started there",
    full: sentence(ROUTE_WRITE_TEXTS.full),
    listsReading: "Reading Paseo's providers…",
    listsUnread: "Paseo's providers can't be read right now, so no route can be added.",
    noProvider: "Paseo offers no provider, so no route can be added.",
    agentSchedules: "Schedules set by agents",
    agentSchedulesSwitch: "Agents may set up schedules here",
    agentSchedulesOn: (cap: number, minutes: number, days: number) =>
      `At most ${cap} at a time, runs at least ${minutes} minutes apart, ending within ${days} days. Each new one sends you a push.`,
    agentSchedulesOff: "Off: agents here can't set up schedules.",
    details: DISCLOSURE_TEXTS.details,
    routeTo: (title: string) => `Route to ${title}`,
    agent: "Agent started there",
    agentHint: "Provider, model, and what it may do on its own.",
    provider: "Provider",
    model: "Model",
    mode: "Mode",
    archive: "Archive when done",
    archiveHint: "Archives the started agent once it marks its answer done.",
    archiveOn: "On",
    askTitle: (title: string) => `Remove the Route to ${quoted(title)}?`,
    askText: "Agents here can't message it any more. Ticking it again does not bring these settings back.",
    askRemove: titleCase("Remove Route"),
    removing: "Removing…",
    twoRules: sentence(ROUTE_WRITE_TEXTS.twoRules),
    within: WITHIN,
    withinSwitch: "Agents here may message each other",
    withinHint: "For agents of one project that run in separate containers.",
    limits: "Limits for schedules set by agents",
    cap: "Schedules at a time",
    interval: "Least time between runs",
    expiry: "Must end within",
    minutes: "minutes",
    days: "days",
    bounds: (min: number, max: number) => `From ${min} to ${max}.`,
    approved: "Approved for schedules set by agents",
    noneApproved: "None approved yet",
    noneApprovedHint: "Agents can't set up schedules here until you approve a provider, model and mode.",
    approve: titleCase("Approve"),
    remove: titleCase("Remove"),
    current: "Current schedules set by agents",
    noSchedules: "No schedule set up by agents.",
    schedulesReading: "Reading Paseo's schedules…",
    schedulesUnread: "Paseo's schedules can't be read right now.",
    schedulesUnusable:
      "The plugin's private folder can't be used, so the agent schedules can't be shown; the plugin log says why.",
    deleteHint: "Delete removes the schedule from Paseo. Turning the switch off stops new ones, not these.",
    delete: titleCase("Delete"),
    notDeleted: "The schedule couldn't be deleted.",
    /** `when` is a time in the reader's zone (`dayClock`). */
    nextRun: (when: string) => `Next run ${when}`,
    paused: "Paused",
    ends: (when: string) => `Ends ${when}`,
    told: "What agents here are told",
    toldHint:
      "Added to the instructions of every agent here. It names the variables that hold the secrets, never their values.",
    /** Why agents here are told nothing, by the server's reason. */
    toldNone: {
      "messages-off": "Nothing: messages between projects are off.",
      "no-address": "Nothing: there is no address agents can send to; see Advanced in the Messages tab.",
      "no-target": "Nothing: none of these routes leads to a project a message can reach by a name agents can use.",
      nothing: "Nothing: no route starts or ends here and agent schedules are off.",
    } satisfies Record<InstructionsNone, string>,
    toldReading: "Reading the instructions…",
    toldUnread: "The instructions can't be read right now.",
    lacking: (project: string, service: string) =>
      `${project} doesn't have the ${service} service, so its agents can't send or answer messages.`,
    catalogReading: "Reading Agent Vault's catalog…",
    catalogUnread: "Agent Vault's catalog can't be read right now, so the service can't be added.",
    /**
     * Why Add the Service's write refuses, before it is pressed and in its toast: by the sheet's own controls, so a way
     * on that needs another control names the tab that has it; a clash names the services, never their host.
     */
    addRefused: (problem: AddServiceProblem): string => {
      const { service } = problem;
      const elsewhere = `Change its services in the ${tabTitle("vault")} tab.`;
      switch (problem.kind) {
        case "not-in-catalog":
          return `${service} isn't in Agent Vault's catalog, so it can't be added.`;
        case "clash":
          return `${service} shares a host with ${problem.with.join(", ")}, which this project uses, so it can't be added here. ${elsewhere}`;
        case "too-many-entries":
          return `This project has ${MAX_ENTRIES} services and bundles, the most a project can have, so ${service} can't be added here. ${elsewhere}`;
        case "own-lists-full":
          return `Adding ${service} would give this project its own list, and ${MAX_PROJECTS} projects have one already, the most there can be. Switch another project back to the defaults in the ${tabTitle("vault")} tab first.`;
      }
    },
    agentAddress: "<address for agents>",
    emptyId: "(empty project ID)",
    left: {
      none: "no project",
      to: (names: string) => `May message ${names}`,
      from: (names: string) => `receives from ${names}`,
      within: (on: boolean) => `within the project ${on ? "on" : "off"}`,
      schedules: (on: boolean, recorded: number | null, cap: number) =>
        `schedules set by agents ${on ? "on" : "off"}, ${recorded === null ? `at most ${cap}` : `${recorded} of at most ${cap}`}`,
    },
    addService: titleCase("Add the Service"),
    removedText: "Paseo no longer lists this project. Its settings for messages are still here.",
    removeSettings: titleCase("Remove Its Settings"),
    removeWaitsRows: "Remove waits until the project's agent schedules, listed below, are deleted.",
    removeWaitsUnread: "Remove waits until Paseo's schedule list can be read.",
    removeWaitsProjects: "Remove waits until Paseo's project list can be read.",
    removeWaitsListed: "Paseo lists this project again, so its settings stay.",
    saving: "Saving…",
    saved: "Changes save right away.",
    done: titleCase("Done"),
  },

  /** A jump to the tab where something is changed or explained: it always names the tab. */
  openIn: (id: TabId) => titleCase(`Open in ${tabTitle(id)}`),
  addAccount: titleCase(ADD_ACCOUNT),
} as const;
