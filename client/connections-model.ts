import { entryLabel } from "../shared/assignment";
import { accountLabel, chosenAccount, type ClaudeSettings } from "../shared/claude-settings";
import { assignedServices, type Settings } from "../shared/settings";
import { boxesView, claudeProjectView, NO_TAB_STATE, type BoxesAnswer, type Dot, type TabProject } from "./boxes-view";
import { accountMark } from "./claude-view";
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

/** A settings document as the screen has it: its values, still loading, or not readable (an error, or values that do not match). */
export type Loaded<T> = T | "loading" | "unreadable";

/** How far a document is known: an unknown one never reads as empty. */
export type Known = "ready" | "loading" | "unreadable";

export interface Inputs {
  projects: readonly TabProject[];
  boxes: BoxesAnswer;
  vault: Loaded<Settings>;
  claude: Loaded<ClaudeSettings>;
  now: number;
}

/** A document's state as the screen has it from Paseo's `useSettings`. */
export function loaded<T>(settings: { status: string; values?: T }): Loaded<T> {
  if (settings.status === "loading") return "loading";
  return settings.status === "ready" && settings.values ? settings.values : "unreadable";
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
  /** The account its new agents get; null when that is none of the list, none is listed, or the settings are not known. */
  account: ModelAccount | null;
  /** How it gets its account (its own, or the active one), why it gets none, or that it is not known. */
  how: string;
  /** Its entries, sorted by label; null while the Agent Vault settings are not known. */
  entries: ModelEntry[] | null;
}

export interface ConnectionsModel {
  /** Every project of the host once, sorted by title. */
  projects: ModelProject[];
  /**
   * The box list: `ready`, `loading`, `none` (the host has no box overview) or `failed` (it could not be
   * read). Only while it is ready or loading do projects have a box part.
   */
  boxes: "ready" | "loading" | "none" | "failed";
  claude: Known;
  vault: Known;
  /** The listed accounts, in the settings' order; empty when none is listed or the settings are not known. */
  accounts: ModelAccount[];
  /** The entries any project uses, each once, sorted by label; null while the Agent Vault settings are not known. */
  entries: ModelEntry[] | null;
  /** Null while not known. */
  counts: { projects: number; accounts: number | null; services: number | null };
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

const known = (value: unknown): Known => (value === "loading" ? "loading" : value === "unreadable" ? "unreadable" : "ready");

export function connectionsModel(inputs: Inputs): ConnectionsModel {
  const { projects, boxes, now } = inputs;
  const vault = typeof inputs.vault === "string" ? null : inputs.vault;
  const given = typeof inputs.claude === "string" ? null : inputs.claude;
  const claudeKnown = known(inputs.claude);
  const claude = given !== null && given.accounts.length > 0 ? given : null;
  const accounts: ModelAccount[] = (claude?.accounts ?? []).map((a, slot) => {
    const label = accountLabel(claude!, a.name);
    return { name: a.name, label, initial: accountMark(label, slot).initial, slot, active: claude!.activeAccount === a.name };
  });
  const parts = boxParts(projects, boxes, now);
  const entry = (e: string): ModelEntry => ({ entry: e, label: entryLabel(e) });
  /** How a project gets its account, in the Boxes tab's words, or that it is not known. */
  const howOf = (id: string): string => {
    if (claudeKnown === "loading") return CONNECTION_TEXTS.checking;
    if (claudeKnown === "unreadable") return CONNECTION_TEXTS.cantRead;
    const how = claudeProjectView(claude, null, id, now);
    return how === null ? CONNECTION_TEXTS.noAccounts : how.kind === "none" ? how.text : how.how;
  };
  const list: ModelProject[] = projects
    .map((p) => {
      const name = claude === null ? null : chosenAccount(claude, p.id);
      return {
        id: p.id,
        title: p.title,
        box: parts.get(p.id) ?? null,
        account: accounts.find((a) => a.name === name) ?? null,
        how: howOf(p.id),
        entries: vault === null ? null : assignedServices(vault, p.id).map(entry).sort(byLabel),
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const entries = vault === null ? null : [...new Set(list.flatMap((p) => p.entries!.map((e) => e.entry)))].map(entry).sort(byLabel);
  return {
    projects: list,
    boxes: boxes === "loading" || boxes === "failed" ? boxes : boxes.available ? "ready" : "none",
    claude: claudeKnown,
    vault: known(inputs.vault),
    accounts,
    entries,
    counts: { projects: list.length, accounts: claudeKnown === "ready" ? accounts.length : null, services: entries?.length ?? null },
  };
}
