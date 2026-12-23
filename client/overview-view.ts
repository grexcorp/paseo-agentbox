import type { BoxesResult } from "../shared/rpc";
import { boxCounts, boxLine, boxListState } from "./box-state";
import { BOX_TEXTS } from "./boxes-texts";
import type { Tone } from "./colors";
import type { ConnectionState } from "./connection-state";
import { count } from "./count";
import { SETTINGS_TABS, type TabId } from "./nav";
import type { Known, KnownState } from "./known";
import type { SetupView } from "./setup-view";
import { sentences, type PillWord } from "./ui-texts";

/** The tabs the overview has a row for: every tab but its own. */
export type OverviewTab = Exclude<TabId, "settings">;

/** What a tab would say first: one short line and, where the tab has a state, its pill. */
export interface OverviewPart {
  line: string;
  tone: Tone;
  /** Null for a tab that shows how things are wired, not a state (Connections). */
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
  vault: ConnectionState;
  setup: SetupView;
}

export const OVERVIEW_TEXTS = {
  welcome: "Welcome",
  welcomeLines: [
    "This plugin gives your agents what they need to work without seeing any secret: sessions for the services of Agent Vault, and the Claude account each agent uses.",
    "The rows below show how each part is doing. Press one to open its tab.",
  ],
  shownOnce: "Shown once on this device",
  gotIt: "Got It",
  section: "Status",
  checking: "Checking…",
  /** The one line above the rows, from what to do as a step's title says it; a name it begins with stays as it is. */
  next: (step: string) =>
    `Next: ${/^(?:Infisical|Paseo|Podman)\b/.test(step) ? step : step.charAt(0).toLowerCase() + step.slice(1)}`,
  connectVault: "Connect Agent Vault",
  vaultWhy: "Agents get no services until then",
  vaultNotSetUp: "Not set up yet. The Agent Vault tab goes through it step by step.",
  vaultWrong: (state: string) => `${state}. The Agent Vault tab says why and what to do.`,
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
    if (tab.id === "settings") return [];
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

/**
 * What has to be done next, and in which tab: Agent Vault connected first, then the step of the setup that keeps agents
 * from starting (`setupView` puts it first). What is only worth doing or turned off is none, nor what is under way; and
 * while nothing says that something is missing, there is none.
 */
function nextStep({ vault, setup }: NextFrom): { tab: OverviewTab; step: NextStep } | null {
  const { next, connectVault, vaultWhy } = OVERVIEW_TEXTS;
  if (!vault.complete) return { tab: "vault", step: { title: next(connectVault), why: vaultWhy } };
  const [step] = setup.steps;
  if (setup.pill?.label !== "Not ready" || step === undefined || step.line.state?.dot === "busy") return null;
  return { tab: "boxes", step: { title: next(step.title), why: step.line.text ?? null } };
}

/**
 * The Agent Vault row, from the connection's one state: its own words while it works. What is missing or wrong is put
 * right on that tab, by controls this row does not show, so then it says the state and leads there (L25).
 */
export function vaultPart({ steps, tone, label, hint, pill }: ConnectionState): OverviewPart {
  const line = steps
    ? OVERVIEW_TEXTS.vaultNotSetUp
    : tone === "danger"
      ? OVERVIEW_TEXTS.vaultWrong(label)
      : tone === "success"
        ? `${label}. ${hint}`
        : `${label}…`;
  return { line, tone, pill };
}

/** The Connections row: how many projects it wires up, without a state of its own. */
export function connectionsPart(projects: number): OverviewPart {
  return { line: OVERVIEW_TEXTS.connections(projects), tone: "muted", pill: null };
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
  if (setupState === "failed") return { line: setup.summary, tone: "danger", pill: "Problem" };
  if (setup.pill?.label === "Not ready") return { line: setup.summary, tone: setup.pill.tone, pill: setup.pill.label };
  if (answer.state !== "read" || list !== "read")
    return { line: BOX_TEXTS.noOverview, tone: "danger", pill: "Problem" };
  const line = sentences([boxCounts(answer.value.boxes), setup.summary]);
  // A box that is not working outweighs a step that is only worth doing: never Ready or Check beside it.
  if (setup.pill?.tone !== "danger" && answer.value.boxes.some((b) => boxLine(b, null)?.dot === "bad"))
    return { line, tone: "danger", pill: BOX_TEXTS.broken };
  return setup.pill !== null
    ? { line, tone: setup.pill.tone, pill: setup.pill.label }
    : { line, tone: "success", pill: "Ready" };
}
