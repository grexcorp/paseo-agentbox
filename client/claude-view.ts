import { tokenExpiry, usedTone, type AccountState, type WindowReading } from "../shared/claude-model";
import type { ClaudeStatus, SwitchEvent } from "../shared/claude-rpc";
import {
  accountLabel,
  chosenAccount,
  removeAccount,
  type ClaudeAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import { checkErrorShort, GOES_ON_BY_ITSELF, tokenText, windowLabel } from "../shared/claude-texts";
import { accountJudge, recommendation, type Standing } from "./claude-account";
import { clock, utcDay } from "./clock";
import type { Tone } from "./colors";
import { count } from "./count";
import type { RemoveDialog } from "./remove-row";
import { quoted, type PillWord } from "./ui-texts";
import type { OverviewPart } from "./overview-view";

/**
 * What the Claude accounts tab and the overview show, worked out from the settings and the
 * server's status without React, so the tests read it as the owner does. Texts come from
 * shared/claude-texts.ts where the usage cards and notifications say the same.
 */

export interface MeterView {
  label: string;
  percent: number;
  line: string;
  tone: "ok" | "warning" | "danger" | "default";
}

/** An account's mark: its title's initial on a colour picked by its position in the settings (`slot`), the same in every tab. */
export interface Mark {
  initial: string;
  slot: number;
}

/** The mark of the account titled `title` at `slot` in the settings' list: the one place a mark is made. */
export function accountMark(title: string, slot: number): Mark {
  return { initial: ([...title][0] ?? "?").toUpperCase(), slot };
}

export interface AccountView {
  name: string;
  /** The display name, or the name when there is none. */
  title: string;
  /** The name under the display name; null when the title is the name. */
  sub: string | null;
  mark: Mark;
  active: boolean;
  standing: Standing;
  pill: { tone: Tone; word: PillWord };
  meters: MeterView[];
  /** A line for each model at a limit of its own on this account, while the account is not at a limit for every model. */
  models: string[];
  /** What went wrong and what to do, or why there are no numbers. */
  notice: { text: string; tone: "warning" | "danger" } | null;
  token: { text: string; tone: "ok" | "warning" | "danger" };
  /** When it was last checked, and how long it lasts at the recent pace. */
  line: string;
  /** Agents that still run with this account although they would get another one now. */
  behind: number;
  /** Projects that use this account instead of the active one. */
  projects: number;
}

function meter(label: string, reading: WindowReading | null, runsOut: number | null, now: number): MeterView | null {
  if (!reading) return null;
  const percent = Math.round(reading.used * 100);
  const reset = `Resets at ${clock(reading.resetsAt, now)}`;
  const pace = runsOut === null ? "" : `. At this pace it runs out at ${clock(runsOut, now)}`;
  return { label, percent, line: `${reset}${pace}`, tone: usedTone(percent) };
}

function lineOf(state: AccountState, now: number, checkedAt: number | null): string {
  const checked = checkedAt !== null ? `Checked at ${clock(checkedAt, now)}` : "Not checked yet";
  if (state.kind !== "ok") return checked;
  if (state.lastsUntil === null) return `${checked}. Lasts until its limits reset.`;
  return `${checked}. At this pace it lasts until ${clock(state.lastsUntil, now)}.`;
}

/** One card per listed account, in the list's order. */
export function accountViews(settings: ClaudeSettings, status: ClaudeStatus | null, now: number): AccountView[] {
  const judge = accountJudge(settings, status, now);
  return settings.accounts.map((account, slot) => {
    const { state, standing, pill, reason: notice, checkedAt, numbers, limitedModels } = judge(account.name);
    const ok = state.kind === "ok" ? state : null;
    const meters = [
      meter("5-hour limit", numbers?.fiveHour ?? null, ok?.fiveHourRunsOut ?? null, now),
      meter("Weekly limit", numbers?.week ?? null, ok?.weekRunsOut ?? null, now),
      ...(numbers?.others ?? []).map((w) => meter(windowLabel(w.key).label, w, null, now)),
    ].filter((m): m is MeterView => m !== null);
    // Only a general check with room says other models have room.
    const others = state.kind === "ok" ? " Agents with other models still have room." : "";
    const models = limitedModels.map(
      ({ model, until }) => `${model}: at its limit here, free again at ${clock(until, now)}.${others}`,
    );
    if (state.kind === "limited") for (const m of meters) if (m.percent >= 100) m.tone = "danger";
    const expiry = tokenExpiry(account.tokenCreated, now);
    const label = account.label.trim();
    return {
      name: account.name,
      title: label || account.name,
      sub: label ? account.name : null,
      mark: accountMark(label || account.name, slot),
      active: settings.activeAccount === account.name,
      standing,
      pill,
      meters,
      models,
      notice,
      token: expiry
        ? { text: `Token ${tokenText(expiry.expiresAt, expiry.daysLeft, now, utcDay)}`, tone: expiry.tone }
        : { text: "Token date not set: add it to see when the token ends", tone: "ok" },
      line: lineOf(state, now, checkedAt),
      behind: (status?.agents ?? []).filter(
        (a) => a.account === account.name && a.expected !== null && a.expected !== a.account,
      ).length,
      projects: Object.values(settings.projectAccounts).filter((name) => name === account.name).length,
    };
  });
}

/**
 * What Remove asks for the account `name`: who loses it and what they get then, as the settings give it once it is gone
 * (`removeAccount`, `chosenAccount`): its projects the active account, or none while none is active. Projects with
 * another account of their own keep it, also when the active one goes.
 */
export function removeAccountDialog(settings: ClaudeSettings, name: string): RemoveDialog {
  const projects = Object.values(settings.projectAccounts).filter((own) => own === name).length;
  const which = count(projects, "project");
  const after = removeAccount(settings, name);
  const next = chosenAccount(after, null);
  const keep = Object.keys(after.projectAccounts).filter((id) => chosenAccount(after, id) !== null).length;
  const kept =
    keep === 0
      ? ""
      : keep === 1
        ? " The project with another account of its own keeps that one."
        : ` The ${count(keep, "project")} with another account of their own keep that one.`;
  const theirs = projects === 1 ? "the project that uses" : `the ${which} that use`;
  const then =
    settings.activeAccount === name
      ? `New agents get no account from the plugin until you choose another one${projects > 0 ? `, also in ${theirs} this one` : ""}.${kept}`
      : projects === 0
        ? null
        : next === null
          ? `${which} then ${projects === 1 ? "gets" : "get"} no account from the plugin, as none is active.`
          : `${which} ${projects === 1 ? "goes" : "go"} back to the active account, ${accountLabel(settings, next)}.`;
  return {
    open: "Remove…",
    title: `Remove ${quoted(accountLabel(settings, name))}?`,
    text: [...(then === null ? [] : [then]), "Running agents keep it until they are opened again."],
    confirm: "Remove Account",
    working: "Removing…",
  };
}

/** What Reset asks, offered while the saved list of accounts cannot be read. */
export const RESET_ACCOUNTS: RemoveDialog = {
  open: "Reset…",
  title: "Restore the Default Settings?",
  text: [
    "The list of Claude accounts, the active one and each project's own are cleared on this host. The Agent Vault settings stay.",
    "Running agents keep their account until they are opened again.",
  ],
  confirm: "Restore Defaults",
  working: "Restoring…",
};

export type RecommendationView =
  | { kind: "none" }
  | { kind: "use"; name: string; title: string; text: string }
  | { kind: "fine"; text: string }
  | { kind: "full"; text: string };

/**
 * The account new agents had best get now (the one that lasts longest), with one click to choose
 * it, but only while the active account has no room (running low, at its limit or failing);
 * nothing while fewer than two accounts can be chosen or nothing is checked yet.
 */
export function recommendationView(
  settings: ClaudeSettings,
  status: ClaudeStatus | null,
  now: number,
): RecommendationView {
  if (!status || settings.accounts.filter((a) => a.autoSelect).length < 2) return { kind: "none" };
  const pick = recommendation(settings.accounts, status, now);
  if (pick.kind === "none") {
    if (!pick.firstFree) return { kind: "none" };
    return {
      kind: "full",
      text: `Every account that can be chosen is at its limit. ${accountLabel(settings, pick.firstFree.name)} is free first, at ${clock(pick.firstFree.at, now)}.`,
    };
  }
  const active = settings.accounts.find((a) => a.name === settings.activeAccount);
  if (active && active.name !== pick.name) {
    // While the active account has room, a switch gains nothing now.
    if (accountJudge(settings, status, now)(active.name).room) {
      return {
        kind: "fine",
        text: `The active account ${accountLabel(settings, active.name)} lasts until its limits reset.`,
      };
    }
  }
  const lasts =
    pick.lastsUntil === null
      ? "lasts until its limits reset"
      : `lasts until ${clock(pick.lastsUntil, now)} at this pace`;
  const title = accountLabel(settings, pick.name);
  if (pick.name === settings.activeAccount)
    return { kind: "fine", text: `The active account ${title} has the most room: it ${lasts}.` };
  return { kind: "use", name: pick.name, title, text: `${title} has the most room now: it ${lasts}.` };
}

/** A line of the switch log: when, which agent, from and to. No text of the agent. */
export function switchLine(settings: ClaudeSettings, event: SwitchEvent, now: number): string {
  const agent = event.projectName ? `An agent in ${event.projectName}` : `Agent ${event.agentId.slice(0, 8)}`;
  const from = accountLabel(settings, event.from);
  const to = accountLabel(settings, event.to);
  if (event.reason === "open")
    return `${clock(event.at, now)}: ${agent} opened with ${to}, as ${from} was at its limit.`;
  const went =
    event.continued === false ? " It could not be told to go on: open it and send a message." : " It went on.";
  return `${clock(event.at, now)}: ${agent} moved from ${from} to ${to} at the limit.${went}`;
}

export type WaitingAgent = ClaudeStatus["waiting"][number];

/** A line about an agent that waits for an account with room. No text of the agent. */
export function waitingLine(settings: ClaudeSettings, waiting: WaitingAgent, now: number): string {
  const agent = waiting.projectName ? `An agent in ${waiting.projectName}` : `Agent ${waiting.agentId.slice(0, 8)}`;
  return `${agent} has waited since ${clock(waiting.since, now)}, when ${accountLabel(settings, waiting.from)} was at its limit and every other account too. It ${GOES_ON_BY_ITSELF}`;
}

/**
 * The overview's row for the Claude accounts: their state; agents that wait for an account with room come first unless
 * an account has a problem (F23: one row per tab, so automatic switching speaks in this row).
 */
export function claudeTile(settings: ClaudeSettings, status: ClaudeStatus | null, now: number): OverviewPart {
  const views = accountViews(settings, status, now);
  if (views.length === 0)
    return {
      line: "Add the accounts your gateway knows, then choose one for new agents.",
      tone: "muted",
      pill: "Not set up",
    };
  const active = views.find((v) => v.active);
  const problems = views.filter((v) => v.standing === "problem");
  const room = views.filter((v) => v.standing === "room" || v.standing === "low").length;
  const head = active ? `New agents get ${active.title}` : "New agents get no account from the plugin";
  const line = `${head}. ${room} of ${views.length} ${views.length === 1 ? "account has" : "accounts have"} room.`;
  if (problems.length > 0) {
    const error = accountJudge(settings, status, now)(problems[0]!.name).checkError;
    const what = error !== null ? `: ${checkErrorShort(error)}` : "";
    return { line: `${problems[0]!.title}${what}. ${line}`, tone: "danger", pill: "Problem" };
  }
  const waiting = status?.waiting.length ?? 0;
  if (waiting > 0)
    return {
      line:
        waiting === 1
          ? `1 agent waits for an account with room. It ${GOES_ON_BY_ITSELF}`
          : `${waiting} agents wait for an account with room. Each ${GOES_ON_BY_ITSELF}`,
      tone: "pending",
      pill: "Waiting",
    };
  if (active && active.standing === "limited") return { line, tone: "warning", pill: "At limit" };
  if (views.every((v) => v.standing === "unchecked")) return { line, tone: "muted", pill: "Not checked" };
  return { line, tone: "success", pill: "Working" };
}

/** Account names for a list to choose from: the display name with the name after it. */
export function accountOptions(accounts: readonly ClaudeAccount[]): { label: string; value: string }[] {
  return accounts.map((a) => ({ label: a.label.trim() ? `${a.label.trim()} (${a.name})` : a.name, value: a.name }));
}

/**
 * The switch "Check the usage every …" (F25): without an account there is nothing to check, so it is locked and shows
 * off, whatever is stored; the stored value comes back with the first account.
 */
export function usageSwitch(settings: ClaudeSettings): { on: boolean; locked: boolean } {
  const locked = settings.accounts.length === 0;
  return { on: !locked && settings.probe, locked };
}
