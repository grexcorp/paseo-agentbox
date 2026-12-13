import { BOX_TEXTS } from "./boxes-texts";
import { ADD_ACCOUNT } from "../shared/claude-texts";
import { count } from "./count";
import { titleCase } from "./ui-texts";
import { SETTINGS_TABS, type TabId } from "./nav";

const tabTitle = (id: TabId) => SETTINGS_TABS.find((tab) => tab.id === id)!.title;
const SERVICES = "Services";

/*
 * Every text of the Connections tab, in one place: the model (`client/connections-model.ts`), the
 * list (`client/connections-list.ts`) and the screen (`client/connections-screen.tsx`) take their
 * words from here. Where the Boxes tab already says the same thing, the words come from
 * `BOX_TEXTS`, so the two tabs never word one fact differently. Tab titles come from
 * `SETTINGS_TABS` (`client/nav.tsx`).
 */

export const CONNECTION_TEXTS = {
  intro: "What each project uses. Changes are made in the other tabs.",
  tiles: { projects: BOX_TEXTS.projects, accounts: tabTitle("claude"), services: SERVICES },
  /** A tile read aloud: the number before its label, a sentence (cannot be read) after it. */
  tileLabel: ({ value, label, state }: { value: string; label: string; state: string }) =>
    state === "unreadable" ? `${label}: ${value}` : `${value} ${label}`,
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
  /** A section's or a map card's count, and what follows it (that the account is the active one). */
  countLine: (count: string, extra: string | null) => (extra === null ? count : `${count} · ${extra}`),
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

  /** A jump to the tab where something is changed or explained: it always names the tab. */
  openIn: (id: TabId) => `Open in ${titleCase(tabTitle(id))}`,
  addAccount: titleCase(ADD_ACCOUNT),
} as const;
