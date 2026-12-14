import { BOX_TEXTS } from "./boxes-texts";
import { ADD_ACCOUNT } from "../shared/claude-texts";
import { count } from "./count";
import { titleCase } from "./ui-texts";
import { SETTINGS_TABS, type TabId } from "./nav";

const tabTitle = (id: TabId) => SETTINGS_TABS.find((tab) => tab.id === id)!.title;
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
  intro: "What each project uses. Changes are made in the other tabs.",
  tiles: { projects: BOX_TEXTS.projects, accounts: tabTitle("claude"), services: SERVICES, routes: ROUTES },
  /** A tile read aloud: the number before its label, a sentence (cannot be read) after it, and that one needs a look. */
  tileLabel: ({ value, label, state, attention }: { value: string; label: string; state: string; attention: boolean }) =>
    `${state === "unreadable" ? `${label}: ${value}` : `${value} ${label}`}${attention ? `, ${NEEDS_LOOK.toLowerCase()}` : ""}`,
  /** A tile's number while it is not known yet. */
  unknown: "…",
  /** In place of a tile's number when its settings cannot be read. */
  tileCantRead: "Can't be read",
  search: "Find a project",

  projects: BOX_TEXTS.projects,
  more: BOX_TEXTS.more,
  less: BOX_TEXTS.less,
  moreLabel: BOX_TEXTS.moreLabel,
  box: "Box",
  claude: BOX_TEXTS.facts.claude,
  services: SERVICES,
  serviceCount: (n: number) => (n === 0 ? BOX_TEXTS.noServices : count(n, "service")),
  projectCount: (n: number) => count(n, "project"),
  none: "None",
  checking: BOX_TEXTS.checking,
  /** In a row or under More, where a document that cannot be read leaves a value unknown. */
  cantRead: "Can't be read right now",
  noBox: BOX_TEXTS.noBox,

  noAccount: "No account",
  noAccounts: "No Claude accounts are listed yet.",
  accountUnused: "No project uses this account.",
  noServices: BOX_TEXTS.noServices,
  noProjects: BOX_TEXTS.noProjects,
  noProjectsHint: BOX_TEXTS.noProjectsHint,
  noMatch: "No project matches.",
  /** A settings document that cannot be read: what is wrong, and where to look. */
  claudeUnreadable: "The Claude account settings can't be read.",
  vaultUnreadable: "The Agent Vault settings can't be read.",
  saysWhy: (id: TabId) => `The ${tabTitle(id)} tab says what is wrong.`,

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
  routeName: (from: string, to: string | null) => (to === null ? `${from} ${WITHIN.toLowerCase()}` : `${from} to ${to}`),
  /** What a route allows, where it works or waits. */
  routeAllows: (from: string, to: string | null) => (to === null ? `Agents in ${from} may message each other.` : `Agents in ${from} may message ${to}.`),
  /** A project's route within it, read aloud on the map: "within this project: Working". */
  withinState: (word: string) => `${WITHIN.toLowerCase()}: ${word}`,
  noRoutes: "No project may message another yet.",
  noRouteMatch: "No route matches.",
  /** A mark beside what does not work, read aloud. */
  needsLook: NEEDS_LOOK,
  messagesUnreadable: "The messages settings can't be read.",
  /** Said once above the routes while they all wait for one thing. */
  messagesOff: "Messages between projects are off.",
  turnOn: "Turn them on in the Messages tab.",
  takeOver: "Take over in the Messages tab.",
  unchecked: "The routes can't be checked right now.",
  /** The map's legend for the routes. */
  route: "Route",
  notWorking: "Not working",

  /** A jump to the tab where something is changed or explained: it always names the tab. */
  openIn: (id: TabId) => titleCase(`Open in ${tabTitle(id)}`),
  addAccount: titleCase(ADD_ACCOUNT),
} as const;
