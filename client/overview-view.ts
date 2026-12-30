import type { BoxesResult } from "../shared/rpc";
import { VAULT_OPTIONAL } from "../shared/setup-checklist";
import { boxCounts, boxLine, boxListState } from "./box-state";
import { BOX_TEXTS } from "./boxes-texts";
import type { Tone } from "./colors";
import type { ConnectionState } from "./connection-state";
import { count } from "./count";
import { isPage, SETTINGS_TABS, tabTitle, type SettingsTab, type TabId } from "./nav";
import type { Known, KnownState } from "./known";
import type { SetupView } from "./setup-view";
import { sentences, type PillWord } from "./ui-texts";

/** The tabs the overview has a row for: every tab but its own and Connections, a page that stands above the rows. */
export type OverviewTab = Exclude<SettingsTab, "settings">;

/** What a tab would say first: one short line and, where the tab has a state, its pill. */
export interface OverviewPart {
  line: string;
  tone: Tone;
  pill: PillWord | null;
}

/** What has to be done next, as the line above the rows says it. */
interface NextStep {
  title: string;
  why: string | null;
}

/** One row of the overview: a tab by its own title and icon, with what it would say first. */
export interface OverviewRow extends OverviewPart {
  tab: OverviewTab;
  title: string;
  icon: string;
  /** What has to be done next, where it is done in this tab; null on every other row. */
  next: NextStep | null;
}

/** What the next step is told from: the connection, and the setup by its last answers that could be read. */
interface NextFrom {
  /** By the saved settings; null while they can't be read: then nothing says that they lack something. */
  vault: ConnectionState | null;
  /** Whether the service list, by which the connection says that it works, was read after the setup. */
  vaultNewer: boolean;
  setup: SetupView;
  /** Whether the setup was read, or a read of it failed: before that nothing says that no other step comes first. */
  setupRead: boolean;
}

export const OVERVIEW_TEXTS = {
  welcome: "Welcome",
  welcomeLines: [
    "Agentbox runs each project's agents in a box: a container of its own, apart from your other projects and your files.",
    "Boxes are all you need. Everything else is optional: services without keys, Claude accounts, the queue, scheduled runs and messages.",
    "The rows below show how each part is doing. Press one to open it.",
  ],
  shownOnce: "Shown once on this device",
  gotIt: "Got It",
  section: "Status",
  /** The section over the rows: the two pages that show how things are wired and what they use. */
  glance: "At a glance",
  checking: "Checking…",
  /** The one line above the rows, from what to do as a step's title says it: every title begins with its verb. */
  next: (step: string) => `Next: ${step.charAt(0).toLowerCase()}${step.slice(1)}`,
  connectVault: "Connect Agent Vault",
  vaultWhy: VAULT_OPTIONAL,
  vaultNotSetUp: "Not set up yet. The Agent Vault tab asks for all it needs.",
  /** The user put it away for this computer. */
  vaultNotNeeded: "Not needed on this computer. The Agent Vault tab connects it any time.",
  /** Where the settings of `tab` can't be read: neither set up nor missing. */
  unreadSettings: (tab: "vault" | "claude") => `The settings can't be read; the ${tabTitle(tab)} tab says more`,
  vaultWrong: (state: string) => `${state}. The Agent Vault tab says why and what to do.`,
  /** The row of one of several hosts, which opens and folds its settings. */
  host: (label: string) => `Agentbox on ${label}`,
  hostFine: "Nothing needs a look",
  hostUnchecked: "Not everything is checked yet",
  /** The tabs whose rows need a look, the worst first. */
  lookAt: (worst: string, others: readonly string[]) =>
    others.length === 0
      ? `Look at ${worst}`
      : others.length === 1
        ? `Look at ${worst} and ${others[0]}`
        : `Look at ${worst} and ${others.length} more tabs`,
  connections: (projects: number) =>
    projects === 0
      ? "No projects yet. Their boxes, accounts, services and routes show here."
      : `${count(projects, "project")}, each with its box, Claude account, services and routes`,
} as const;

/**
 * The overview's rows: one per tab, in the tabs' order, each named and drawn as its tab (F23), without a pill where all
 * is fine (L17). With `from`, the row of the tab where the next step is done carries it.
 */
export function overviewRows(
  parts: Readonly<Record<OverviewTab, OverviewPart>>,
  from: NextFrom | null = null,
): OverviewRow[] {
  const next = from === null ? null : nextStep(from);
  return SETTINGS_TABS.flatMap((tab) => {
    if (tab.id === "settings" || isPage(tab.id)) return [];
    const { line, tone, pill } = parts[tab.id];
    return [
      {
        tab: tab.id,
        title: tab.title,
        icon: tab.icon,
        line,
        tone,
        pill: tone === "success" ? null : pill,
        next: next?.tab === tab.id ? next.step : null,
      },
    ];
  });
}

/** A step of the setup. */
type Step = SetupView["steps"][number];

/** The tab where a step is done: the one it leads to, else Boxes, which holds the setup. */
const tabOf = ({ opens }: Step): TabId => (opens !== null && "tab" in opens ? opens.tab : "boxes");

/**
 * What has to be done next, and in which tab: the first step of the setup that keeps agents from starting (`setupView`
 * puts those that close every start first), in the tab where it is done; then Agent Vault connected, which is optional
 * and no step once it is not needed on this computer. What is only worth doing or turned off is none, nor what passes
 * by itself; and while nothing says that something is missing, there is none.
 * That Agent Vault is not connected is told by the saved settings alone, never by the setup's step for it, whose answer
 * can be older; and that Infisical doesn't answer is told no more once a newer service list was read.
 */
function nextStep({ vault, vaultNewer, setup, setupRead }: NextFrom): { tab: TabId; step: NextStep } | null {
  const { next, connectVault, vaultWhy } = OVERVIEW_TEXTS;
  const answers = vaultNewer && vault?.tone === "success";
  const keeps = setup.steps.filter((s) => s.keeps);
  const connects = (s: Step) => s.button?.does.kind === "tab";
  const step = keeps.find((s) => !connects(s) && !(answers && tabOf(s) === "vault"));
  if (step !== undefined) return { tab: tabOf(step), step: { title: next(step.title), why: step.line.text ?? null } };
  if (!setupRead || vault === null || vault.complete || vault.notNeeded) return null;
  // In the setup's words where it has the step: begun already, or with starts refused without a session, it isn't optional.
  const why = setup.steps.find(connects)?.line.text ?? vaultWhy;
  return { tab: "vault", step: { title: next(connectVault), why } };
}

/**
 * The Agent Vault row, from the connection's one state: its own words while it works. What is missing or wrong is put
 * right on that tab, by controls this row does not show, so then it says the state and leads there (L25). `saved`: whether
 * the saved settings could be read. Where they can't, a plugin that started with them says that it lacks some, which is
 * not so; one that runs goes on with those it had, so what it says of the connection holds.
 */
export function vaultPart(
  { steps, tone, label, hint, pill, notNeeded }: ConnectionState,
  saved: Exclude<KnownState, "reading">,
): OverviewPart {
  if (steps && saved === "failed") return unreadSettings("vault");
  if (steps && notNeeded) return { line: OVERVIEW_TEXTS.vaultNotNeeded, tone: "muted", pill: "Off" };
  const line = steps
    ? OVERVIEW_TEXTS.vaultNotSetUp
    : tone === "danger"
      ? OVERVIEW_TEXTS.vaultWrong(label)
      : tone === "success"
        ? `${label}. ${hint}.`
        : `${label}…`;
  return { line, tone, pill };
}

/** What the row of a folded host says: how the host is, and a pill only where something needs a look. */
export interface HostVerdict {
  line: string;
  pill: { word: PillWord; tone: Tone } | null;
}
export const HOST_CHECKING: HostVerdict = { line: OVERVIEW_TEXTS.checking, pill: null };
/** Some answer is missing: never the same as a host where all is well. */
export const HOST_UNCHECKED: HostVerdict = {
  line: OVERVIEW_TEXTS.hostUnchecked,
  pill: { word: "Not checked", tone: "muted" },
};

/**
 * A folded host by the rows of its Overview (B307): the worst of them gives the pill, and the line names the tabs that
 * need a look. A row that can't say how it is counts as unknown, not as fine.
 */
export function hostVerdict(rows: readonly OverviewRow[], reading: boolean): HostVerdict {
  if (reading) return HOST_CHECKING;
  const loud = (["danger", "warning"] as const).flatMap((tone) => rows.filter((row) => row.tone === tone));
  const [worst, ...others] = loud;
  if (worst === undefined)
    return rows.some(({ pill }) => pill === "Not checked" || pill === "Checking")
      ? HOST_UNCHECKED
      : { line: OVERVIEW_TEXTS.hostFine, pill: null };
  return {
    line: OVERVIEW_TEXTS.lookAt(
      worst.title,
      others.map((row) => row.title),
    ),
    pill: worst.pill === null ? null : { word: worst.pill, tone: worst.tone },
  };
}

/** What the rows of Agent Vault and Claude accounts say until what they go by was read. */
export const READING_PART: OverviewPart = { line: OVERVIEW_TEXTS.checking, tone: "muted", pill: "Checking" };

/** The row of a tab whose settings can't be read. */
export function unreadSettings(tab: "vault" | "claude"): OverviewPart {
  return { line: OVERVIEW_TEXTS.unreadSettings(tab), tone: "danger", pill: "Not working" };
}

/**
 * The Boxes row: the setup while it is not ready or can't be read, else the boxes' counts, with Not working while a box
 * is (unless a step of the setup is red), else the word of the setup's worst step. The setup view is the Boxes tab's
 * (`setupView`, with the same box list), so both say one thing.
 */
export function boxesPart(setup: SetupView, setupState: KnownState, answer: Known<BoxesResult>): OverviewPart {
  const list = boxListState(answer);
  if (setupState === "reading" || list === "reading")
    return { line: BOX_TEXTS.setup.reading, tone: "muted", pill: "Checking" };
  if (setupState === "failed") return { line: setup.summary, tone: "danger", pill: "Not working" };
  if (setup.closes) return { line: setup.summary, tone: "danger", pill: "Not working" };
  if (answer.state !== "read" || list !== "read")
    return { line: BOX_TEXTS.noOverview, tone: "danger", pill: "Not working" };
  const { boxes, caMissing } = answer.value;
  // A box that is not working outweighs a step that is only worth doing: never Needs a look beside it.
  if (setup.pill?.tone !== "danger" && caMissing.length > 0) {
    const line = sentences([boxCounts(boxes), BOX_TEXTS.caMissingCount(caMissing.length)]);
    return { line, tone: "danger", pill: BOX_TEXTS.broken };
  }
  const line = sentences([boxCounts(boxes), setup.summary]);
  if (setup.pill?.tone !== "danger" && boxes.some((b) => boxLine(b, null)?.dot === "bad"))
    return { line, tone: "danger", pill: BOX_TEXTS.broken };
  return setup.pill !== null
    ? { line, tone: setup.pill.tone, pill: setup.pill.label }
    : { line, tone: "success", pill: null };
}
