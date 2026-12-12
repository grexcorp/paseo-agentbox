import { entryLabel, NOT_GRANTED } from "../shared/assignment";
import { boxesForProjects, safePreview, type Box, type BoxMatch } from "../shared/boxes";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import type { BoxesResult, ProjectStatus } from "../shared/rpc";
import { accountViews, type AccountView, type MeterView } from "./claude-view";
import { clock } from "./clock";
import type { Tone } from "./colors";

/**
 * What the Boxes tab shows, worked out without React, so the tests read it as the owner does.
 * Everything from the box list is shown as plain text; a preview only as an address `safePreview`
 * keeps.
 */

/** The answer of the boxes call as the tab has it: still loading, failed, or the answer. */
export type BoxesAnswer = BoxesResult | "loading" | "failed";

export interface Pill {
  tone: Tone;
  word: string;
}

export interface BoxView {
  kind: "box";
  name: string;
  state: Pill;
  image: Pill;
  /** An https address to open, or null: then no link is shown. */
  preview: string | null;
  role: string | null;
}

/** Why a project shows no box, in words. */
export interface BoxNote {
  kind: "note";
  text: string;
}

const MATCH_NOTES: Record<Exclude<BoxMatch["kind"], "box">, string> = {
  none: "No box",
  ambiguous: "Box name not unique: two projects share this folder name",
  noName: "Folder name is not a valid box name",
};

export interface BoxesView {
  /** Instead of box data, when the host has no box overview. */
  note: string | null;
  /** One per project, in the order given; `box` is null without box data. */
  projects: Array<{ id: string; box: BoxView | BoxNote | null }>;
  /** Boxes no project maps to, in the order of the list. */
  unmatched: BoxView[];
  /** How many boxes there are, by state; null without box data. */
  summary: string | null;
  /** When the list was read, in the reader's time. */
  checked: string | null;
  /** Entries of the list left out, as a quiet note; null when none were. */
  skipped: string | null;
}

/**
 * Opens a box's preview with `open` (Paseo's `openExternalUrl`), only as the https address
 * `safePreview` gives right now, whatever was checked before. Gives what `open` gave, or null when
 * it opened nothing.
 */
export function openPreview<T>(value: string | null, open: (url: string) => T): T | null {
  const url = safePreview(value);
  return url === null ? null : open(url);
}

export const NO_BOX_OVERVIEW = "No box overview on this host";

/** A box state's pill color: at work, a change under way, broken; any other state is muted. */
const STATE_TONES: Record<string, Tone> = {
  running: "success",
  starting: "pending",
  stopping: "pending",
  restarting: "pending",
  removing: "pending",
  dead: "danger",
};

function stateOf(state: string): Pill {
  return { tone: Object.hasOwn(STATE_TONES, state) ? STATE_TONES[state]! : "muted", word: state.charAt(0).toUpperCase() + state.slice(1) };
}

function boxView(box: Box): BoxView {
  return {
    kind: "box",
    name: box.name,
    state: stateOf(box.state),
    image: box.imageCurrent ? { tone: "success", word: "Image current" } : { tone: "warning", word: "Image outdated" },
    preview: safePreview(box.preview),
    role: box.role,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 boxes: 2 running, 1 exited": running first, then the states in the order of the list. */
function summaryOf(boxes: readonly Box[]): string {
  if (boxes.length === 0) return "No boxes listed";
  const counts = new Map<string, number>([["running", 0]]);
  for (const b of boxes) counts.set(b.state, (counts.get(b.state) ?? 0) + 1);
  const parts = [...counts].filter(([, n]) => n > 0).map(([state, n]) => `${n} ${state}`);
  return `${plural(boxes.length, "box", "boxes")}: ${parts.join(", ")}`;
}

function checkedOf(checkedAt: string, now: number): string | null {
  const at = Date.parse(checkedAt);
  return Number.isNaN(at) ? null : `Checked at ${clock(at, now)}`;
}

export function boxesView(
  projects: ReadonlyArray<{ id: string; rootPath: string }>,
  answer: BoxesAnswer,
  now: number,
): BoxesView {
  if (answer === "loading" || answer === "failed" || !answer.available) {
    return {
      note: answer === "loading" ? null : NO_BOX_OVERVIEW,
      projects: projects.map(({ id }) => ({ id, box: null })),
      unmatched: [],
      summary: null,
      checked: null,
      skipped: null,
    };
  }
  const overview = boxesForProjects(projects, answer.boxes);
  return {
    note: null,
    projects: overview.projects.map(({ id, match }) => ({
      id,
      box: match.kind === "box" ? boxView(match.box) : { kind: "note", text: MATCH_NOTES[match.kind] },
    })),
    unmatched: overview.unmatched.map(boxView),
    summary: summaryOf(answer.boxes),
    checked: checkedOf(answer.checkedAt, now),
    skipped:
      answer.skipped === 0
        ? null
        : `${plural(answer.skipped, "entry", "entries")} of the box list ${answer.skipped === 1 ? "was" : "were"} not readable`,
  };
}

export interface VaultView {
  line: string;
  /** Assigned entries no longer granted to the plugin's identity, as a warning; null when none. */
  dropped: string | null;
}

/** A project's Agent Vault services, from the plugin's status of the project. */
export function vaultView(status: ProjectStatus | undefined, error: Error | null): VaultView {
  if (!status) return { line: error ? `Cannot ask the plugin for the services: ${error.message}` : "Checking...", dropped: null };
  if (status.assigned.length === 0) return { line: "No services", dropped: null };
  const n = status.usable.length;
  const gets = n === 0 ? "no service" : plural(n, "service", "services");
  return {
    line: `${status.assigned.map(entryLabel).join(", ")}. A new session gets ${gets}.`,
    dropped: status.dropped.length > 0 ? `${NOT_GRANTED}: ${status.dropped.map(entryLabel).join(", ")}` : null,
  };
}

export type ClaudeProjectView =
  | {
      kind: "account";
      title: string;
      /** Whether the project has an account of its own or follows the active one. */
      how: string;
      pill: AccountView["pill"];
      meters: MeterView[];
      notice: AccountView["notice"];
    }
  | { kind: "none"; text: string };

/**
 * The Claude account a project's new agents get, with its usage as the accounts tab shows it;
 * null when the plugin lists no Claude account at all.
 */
export function claudeProjectView(
  settings: ClaudeSettings | null,
  status: ClaudeStatus | null,
  projectId: string,
  now: number,
): ClaudeProjectView | null {
  if (!settings || settings.accounts.length === 0) return null;
  const name = chosenAccount(settings, projectId);
  const view = name === null ? undefined : accountViews(settings, status, now).find((v) => v.name === name);
  if (!view) return { kind: "none", text: "New agents of this project get no account from the plugin" };
  return {
    kind: "account",
    title: view.title,
    how: settings.projectAccounts[projectId] === name ? "Chosen for this project" : "The active account",
    pill: view.pill,
    meters: view.meters,
    notice: view.notice,
  };
}
