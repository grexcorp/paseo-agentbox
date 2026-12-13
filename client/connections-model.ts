import { entryLabel } from "../shared/assignment";
import { accountLabel, chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import { assignedServices, type Settings } from "../shared/settings";
import { boxesView, claudeProjectView, NO_TAB_STATE, type BoxesAnswer, type Dot, type TabProject } from "./boxes-view";
import { CONNECTION_TEXTS } from "./connections-texts";

/*
 * What the Connections tab knows about the host, before any list or map is made of it: each
 * project with its box, its Claude account and its Agent Vault entries, the accounts and the
 * entries in use. Worked out without React, from what the client already has: Paseo's project
 * list, the box list the Boxes tab reads and the two settings documents of this plugin. Names only
 * (project titles, box state words, account display names, service and bundle names), never an
 * address, a token, a path or a credential. A project's box is worded by the Boxes tab's own view
 * model (`boxesView`), and how it gets its account by `claudeProjectView`, so the tabs never word
 * one fact differently.
 */

export interface Inputs {
  projects: readonly TabProject[];
  boxes: BoxesAnswer;
  /** The Agent Vault settings; null while they cannot be read. */
  vault: Settings | null;
  /** The Claude account settings; null reads as no account listed. */
  claude: ClaudeSettings | null;
  now: number;
}

/** A box's state word with its dot; no dot for a project without a box, or while the list loads. */
export interface BoxPart {
  word: string;
  dot: Dot | null;
}

/** A Claude account of the settings: its name, its display name, and its mark (initial, and colour by `slot`). */
export interface ModelAccount {
  name: string;
  /** The display name: the label, else the name. */
  label: string;
  initial: string;
  /** The account's position in the settings, which picks its mark's colour. */
  slot: number;
  active: boolean;
}

/** An Agent Vault entry: a service name or `bundle:NAME`, with its label as the picker words it. */
export interface ModelEntry {
  entry: string;
  label: string;
}

export interface ModelProject {
  id: string;
  title: string;
  /** Null without a box overview on the host. */
  box: BoxPart | null;
  /** The account its new agents get; null when that is none of the list (or none is listed). */
  account: ModelAccount | null;
  /** How it gets its account (its own, or the active one), or why it gets none. */
  how: string;
  /** Its entries, sorted by label; null while the Agent Vault settings cannot be read. */
  entries: ModelEntry[] | null;
}

export interface ConnectionsModel {
  /** Every project of the host once, sorted by title. */
  projects: ModelProject[];
  /** Whether the host has a box overview (or it is still being read): else no project has a box part. */
  boxes: boolean;
  /** The listed accounts, in the settings' order; empty when none is listed. */
  accounts: ModelAccount[];
  /** The entries any project uses, each once, sorted by label; null while the Agent Vault settings cannot be read. */
  entries: ModelEntry[] | null;
  counts: { projects: number; accounts: number; services: number | null };
}

/** Each project's box as the Boxes tab words it: "Checking…" while it loads, null without a box overview. */
function boxParts(projects: readonly TabProject[], answer: BoxesAnswer, now: number): Map<string, BoxPart> {
  if (answer === "loading") return new Map(projects.map((p) => [p.id, { word: CONNECTION_TEXTS.checking, dot: null }]));
  if (answer === "failed" || !answer.available) return new Map();
  const rows = boxesView(projects, answer, now, NO_TAB_STATE).projects;
  return new Map(
    rows.map((r) => [r.projectId ?? r.key, r.state !== null ? { word: r.state.word, dot: r.state.dot } : { word: r.hint ?? CONNECTION_TEXTS.noBox, dot: null }]),
  );
}

const byLabel = (a: ModelEntry, b: ModelEntry) => a.label.localeCompare(b.label);

export function connectionsModel({ projects, boxes, vault, claude: given, now }: Inputs): ConnectionsModel {
  const claude = given !== null && given.accounts.length > 0 ? given : null;
  const accounts: ModelAccount[] = (claude?.accounts ?? []).map((a, slot) => {
    const label = accountLabel(claude!, a.name);
    return { name: a.name, label, initial: [...label][0]!.toUpperCase(), slot, active: claude!.activeAccount === a.name };
  });
  const parts = boxParts(projects, boxes, now);
  const entry = (e: string): ModelEntry => ({ entry: e, label: entryLabel(e) });
  const list: ModelProject[] = projects
    .map((p) => {
      const name = claude === null ? null : chosenAccount(claude, p.id);
      // The Boxes tab's words for how the project gets its account, or that it gets none.
      const how = claudeProjectView(claude, null, p.id, now);
      return {
        id: p.id,
        title: p.title,
        box: parts.get(p.id) ?? null,
        account: accounts.find((a) => a.name === name) ?? null,
        how: how === null ? CONNECTION_TEXTS.noAccounts : how.kind === "none" ? how.text : how.how,
        entries: vault === null ? null : assignedServices(vault, p.id).map(entry).sort(byLabel),
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const entries = vault === null ? null : [...new Set(list.flatMap((p) => p.entries!.map((e) => e.entry)))].map(entry).sort(byLabel);
  return {
    projects: list,
    boxes: boxes === "loading" || (boxes !== "failed" && boxes.available),
    accounts,
    entries,
    counts: { projects: list.length, accounts: accounts.length, services: entries?.length ?? null },
  };
}
