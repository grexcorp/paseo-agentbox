import { BOX_TEXTS } from "./boxes-texts";
import { ROUTE_WRITE_TEXTS } from "../shared/switchboard/settings";
import type { InstructionsNone } from "../shared/switchboard/rpc";
import type { AddServiceProblem } from "../shared/assignment";
import { MAX_ENTRIES, MAX_PROJECTS } from "../shared/settings";

import { count } from "./count";
import { headCount, quoted, titleCase } from "./ui-texts";
import { tabTitle, type TabId } from "./nav";

/** A write's refusal (a toast's words, without a full stop) as a sentence beside its control: with its full stop. */
export const sentence = (text: string) => `${text}.`;

/** A sentence as the quiet line of a row says it (L27): without its full stop, but for more than one of them. */
export const thought = (text: string) => (/[.!?]\s/.test(text) ? text : text.replace(/\.$/, ""));

/** The quiet line of a row that leads to a tab, which it names: in its own words, or after them (L25). */
export const leading = (text: string | null, tab: TabId): string => {
  const open = CONNECTION_TEXTS.openIn(tab);
  if (text === null) return open;
  return text.includes(tabTitle(tab)) ? thought(text) : `${thought(text)} · ${open}`;
};

const SERVICES = "Services";
const NEEDS_LOOK = "Needs a look";
const WITHIN = "Within this project";

/*
 * Every text of the Connections page, in one place: the model (`client/connections-model.ts`), what the page says of it
 * (`client/connections-focus.ts`, `client/connections-list.ts`), its parts that draw and what a project's sheet shows of
 * its messages (`client/project-messages.tsx`) take their words from here. Where the Boxes tab already says the same thing, the
 * words come from `BOX_TEXTS`, so the two never word one fact differently. Titles come from `SETTINGS_TABS`
 * (`client/nav.tsx`).
 */

export const CONNECTION_TEXTS = {
  checking: BOX_TEXTS.checking,
  /** Where a document that cannot be read leaves a value unknown. */
  cantRead: "Can't be read right now",

  noAccount: "No account",
  noAccounts: "No Claude accounts are listed yet.",
  noServices: BOX_TEXTS.noServices,
  noProjects: BOX_TEXTS.noProjects,
  noProjectsHint: BOX_TEXTS.noProjectsHint,
  /** A settings document that cannot be read: what is wrong, and where to look. */
  claudeUnreadable: "Claude accounts can't be read",
  vaultUnreadable: "Agent Vault settings can't be read",
  saysWhy: (id: TabId) => `The ${tabTitle(id)} tab says what is wrong`,

  /** A route lets the agents of one project message those of another, or those of its own project each other. */
  within: WITHIN,
  /** A route by its projects: "web-shop to research-notes", "web-shop within this project". */
  routeName: (from: string, to: string | null) =>
    to === null ? `${from} ${WITHIN.toLowerCase()}` : `${from} to ${to}`,
  messagesUnreadable: "Messages settings can't be read",
  /** Said once above the picture while no message gets through, whatever a project may message. */
  messagesOff: "Messages between projects are off",
  turnOn: "Turn them on in the Messages tab",
  unchecked: "Messages can't be checked right now",
  /** While the part applies a change of the Messages settings, so no route can be said to work yet. */
  applying: "The Messages settings are being applied",
  applyingHint: "This takes a few seconds",

  /** Projects Paseo no longer lists that still have settings for messages here. */
  removedTitle: "Removed projects",

  /** The Connections page (client/connections-page.tsx). */
  page: {
    kinds: { project: BOX_TEXTS.projects, service: SERVICES, account: "Accounts" },
    kindsLabel: "What the list shows",
    search: "Find a project or service",
    noMatch: "Nothing matches",
    /** The page's head: how many things need a look, which opens them; without any, how many projects there are. */
    needLook: (n: number) => `${n} ${n === 1 ? "needs" : "need"} a look`,
    projectCount: (n: number) => count(n, "project"),
    /** The state of a project's box read aloud, where only its dot is seen. */
    boxSaid: (word: string) => `box ${word.toLowerCase()}`,
    /** A line of the list read aloud: its name, then the state of its box and its signs. */
    said: (title: string, box: string | null, linked: boolean, needsLook: boolean) =>
      [
        title,
        ...(box === null ? [] : [box]),
        ...(linked ? ["connected"] : []),
        ...(needsLook ? [NEEDS_LOOK.toLowerCase()] : []),
      ].join(", "),
    /** What stands in the middle, over its card. */
    middle: { project: "Project", service: "Service", account: BOX_TEXTS.facts.claude },
    /** What stands beside the middle. */
    from: "Can be messaged by",
    uses: "Can use",
    to: "Can message",
    users: "Used by",
    noProject: "No project yet",
    groupTitle: headCount,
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
    accountActive: "The active account",
  },

  /**
   * A change of one connection on the page (`client/connections-change.ts`): what it does, what it did, why it can't be
   * made, and the question before it. `p` is the project whose settings change.
   */
  change: {
    /** Before it is made, or while it is. */
    does: {
      use: (p: string, service: string, on: boolean) => (on ? `Let ${p} use ${service}` : `Take ${service} from ${p}`),
      account: (p: string, account: string, on: boolean) =>
        on ? `Run ${p} with ${account}` : `Let ${p} follow the active account`,
      message: (p: string, to: string, on: boolean) =>
        on ? `Let ${p} message ${to}` : `Stop ${p} from messaging ${to}`,
      within: (p: string, on: boolean) => (on ? `Allow messages within ${p}` : `Stop messages within ${p}`),
    },
    /** Once it is saved. */
    says: {
      use: (p: string, service: string, on: boolean) =>
        on ? `${p} can use ${service}` : `${p} can't use ${service} any more`,
      account: (p: string, account: string, on: boolean) =>
        on ? `${p} runs with ${account}` : `${p} follows the active account`,
      message: (p: string, to: string, on: boolean) =>
        on ? `${p} may message ${to}` : `${p} can't message ${to} any more`,
      within: (p: string, on: boolean) =>
        on ? `Agents of ${p} may message each other` : `Agents of ${p} can't message each other`,
    },
    /** Nothing to do: it is so. */
    already: (says: string) => `${says} already`,
    not: {
      use: (p: string, service: string) => `${p} doesn't use ${service}`,
      account: (p: string, account: string) => `${p} isn't set to run with ${account}`,
      follows: (account: string) => `Follows the active account, ${account}`,
      sameActive: (account: string) => `${account} is the active account too, so nothing would change`,
      message: (p: string, to: string) => `${p} may not message ${to}`,
    },
    clash: (p: string, service: string, others: string) => `${service} shares a host with ${others}, which ${p} uses`,
    projectGone: "Paseo no longer lists this project",
    accountGone: "This account isn't in the list any more",
    servicesUnread: "Agent Vault's services can't be read right now",
    /** What more a change did. */
    split: (bundles: string) => `The rest of ${bundles} is picked one by one now`,
    ownList: "It has a list of its own now, not the defaults",
    orderGone: "Its own order at a limit is gone",
    /** Another window saved first, and more would go with it now than was said or asked. */
    elsewhere: "Nothing taken away: it was changed elsewhere just now",
    /** Undo, where something changed what the change had left. */
    since: "Nothing undone: it was changed again since",
    undo: titleCase("Undo"),
    undoes: (p: string) => `Undo the change of ${p}`,
    undone: (p: string) => `Undone: ${p} is as it was`,
    saving: "Saving…",
    counting: "Checking whether agents are at work there…",
    /** The question before running agents lose a service. */
    ask: (p: string) => `Take Services From ${quoted(p)}?`,
    confirm: titleCase("Take Away"),
    working: (n: number | null) =>
      n === null
        ? "Whether agents are at work there can't be read. Any that are lose access to all their services within about a minute, until their turn ends."
        : `${count(n, "agent")} ${n === 1 ? "is" : "are"} at work there. ${n === 1 ? "It loses" : "They lose"} access to all ${n === 1 ? "its" : "their"} services within about a minute, until ${n === 1 ? "its" : "their"} turn ends.`,
    goes: "Taken away",
    taking: titleCase("Taking Away…"),
    /** The question before a route goes with settings of its own. */
    askRoute: titleCase("Remove This Route?"),
    askRouteText: (says: string) => `${says}. Set again later, the route starts the usual agent.`,
    back: "To go back",
    backBy: "Undo brings the route back as it is now",
    /** The projects a service or an account may be given to, or that may message a project. */
    chooseUse: (service: string) => `Choose Who Uses ${quoted(service)}`,
    chooseAccount: (account: string) => `Choose Who Runs With ${quoted(account)}`,
    chooseFrom: (p: string) => `Choose Who May Message ${quoted(p)}`,
    saves: "Changes save right away",
    /** At a project whose settings name it although it gives nothing. */
    remove: "Remove",
    runsWith: (account: string) => `Runs with ${account}`,
    fromBundle: (bundles: string) => `From ${bundles}; off picks the rest of it one by one`,
  },

  /** A project's messages and schedules in its sheet, and in the dialog of one removed (client/project-messages.tsx). */
  sheet: {
    /** The titles of the two rows. */
    routes: "May message",
    agentSchedules: "Schedules set by agents",
    /** The switch of a project its agents may message, read aloud. */
    mayMessage: (title: string) => `Agents here may message ${title}`,
    routesHint: "On, agents here can send messages to that project and start an agent there.",
    noTargets: "No other project has a root path, so no route can be set.",
    notListed: "No longer listed by Paseo",
    noRootPath: "No root path: no agent can be started there",
    /** The same of the sheet's own project, whose schedules start their agents in it. */
    noRootPathHere: "This project has no root path, so its agents can't set up schedules.",
    full: sentence(ROUTE_WRITE_TEXTS.full),
    listsReading: "Reading Paseo's providers…",
    listsUnread: "Paseo's providers can't be read right now, so no route can be added.",
    noProvider: "Paseo offers no provider, so no route can be added.",
    agentSchedulesSwitch: "Agents may set up schedules here",
    agentSchedulesOn: (cap: number, minutes: number, days: number) =>
      `At most ${cap} at a time, runs at least ${minutes} minutes apart, ending within ${days} days. Each new one sends you a push.`,
    agentSchedulesOff: "Off: agents here can't set up schedules.",
    /** What the closed rows of the project's sheet say. */
    noneSet: "No other project",
    schedulesSay: {
      off: "Off",
      held: "Off while messages between projects are off",
      on: (cap: number) => `On, at most ${cap} at a time`,
      noRootPath: "No root path: none can be set up",
      nothingApproved: "Nothing approved yet",
      limits: (cap: number, minutes: number, days: number) =>
        `At most ${cap}, ${count(minutes, "minute")} apart, ending within ${count(days, "day")}`,
      current: (n: number) => count(n, "schedule"),
    },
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
    askText: "Agents here can't message it any more. Switching it on again doesn't bring these settings back.",
    /** The same once nothing goes with the route any more, while the question stands. */
    askTextAlone: "Agents here can't message it any more.",
    /** The same for the route within the project, which a switch removes. */
    askWithin: titleCase("Remove the Route Within This Project?"),
    askWithinText:
      "Agents here can't message each other any more. Switching it on again doesn't bring these settings back.",
    askWithinTextAlone: "Agents here can't message each other any more.",
    askRemove: titleCase("Remove Route"),
    removing: "Removing…",
    twoRules: sentence(ROUTE_WRITE_TEXTS.twoRules),
    withinSwitch: "Agents here may message each other",
    withinHint: "For agents of one project that run in separate containers.",
    limits: "Limits",
    cap: "Schedules at a time",
    interval: "Least time between runs",
    expiry: "Must end within",
    minutes: "minutes",
    days: "days",
    bounds: (min: number, max: number) => `From ${min} to ${max}.`,
    approved: "Approved models and modes",
    noneApprovedHint: "Agents can't set up schedules here until you approve a provider, model and mode.",
    approve: titleCase("Approve"),
    approvedAlready: "This provider, model and mode are approved.",
    remove: titleCase("Remove"),
    /** Where it asks first, as settings go with it. */
    removeAsks: titleCase("Remove…"),
    current: "Current schedules",
    noSchedules: "No schedule set up by agents.",
    schedulesReading: "Reading Paseo's schedules…",
    schedulesUnread: "Paseo's schedules can't be read right now.",
    schedulesUnusable:
      "The plugin's private folder can't be used, so the agent schedules can't be shown; the plugin log says why.",
    deleteHint: "Delete removes the schedule from Paseo. Turning the switch off stops new ones, not these.",
    deleteAsks: titleCase("Delete…"),
    deleteTitle: (name: string) => `Delete the Schedule ${quoted(name)}?`,
    deleteText: "It is removed from Paseo and doesn't run again.",
    deleteWhen: "Planned",
    deleteConfirm: titleCase("Delete Schedule"),
    deletingNow: "Deleting…",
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
      "no-address": "Nothing: there is no address agents can send to; see Settings in the Messages tab.",
      "no-target": "Nothing: none of these routes leads to a project a message can reach by a name agents can use.",
      nothing: "Nothing: no route starts or ends here and agent schedules are off.",
    } satisfies Record<InstructionsNone, string>,
    /** What the closed row says of it. */
    toldSay: { text: "Added to the instructions of every agent here", none: "Nothing now" },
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
        `agents' schedules ${on ? "on" : "off"} (${recorded === null ? `at most ${cap}` : `${recorded} of ${cap}`})`,
    },
    addService: titleCase("Add the Service"),
    removedText: "Paseo no longer lists this project. Its settings for messages are still here.",
    removeTitle: (title: string) => `Remove the Settings of ${quoted(title)}?`,
    removeSettings: titleCase("Remove Its Settings"),
    removeWaitsRows: "Remove waits until the project's agent schedules, listed below, are deleted.",
    removeWaitsUnread: "Remove waits until Paseo's schedule list can be read.",
    removeWaitsProjects: "Remove waits until Paseo's project list can be read.",
    removeWaitsListed: "Paseo lists this project again, so its settings stay.",
  },

  /** A jump to the tab where something is changed or explained: it always names the tab. */
  openIn: (id: TabId) => titleCase(`Open in ${tabTitle(id)}`),
} as const;
