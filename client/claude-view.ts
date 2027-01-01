import { entryLabel, NOT_GRANTED } from "../shared/assignment";
import { getsAnother, tokenExpiry, usedTone, type AccountState, type WindowReading } from "../shared/claude-model";
import type { ClaudeStatus, SwitchEvent } from "../shared/claude-rpc";
import {
  ACCOUNT_ENV,
  accountLabel,
  accountOrder,
  claudeAccountSchema,
  gatewayUrlProblem,
  removeAccount,
  type ClaudeAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import {
  CHECK_EVERY,
  checkErrorShort,
  FOR_AN_AGENT,
  GOES_ON_BY_ITSELF,
  NOT_MOVED_BACK,
  tokenText,
  windowLabel,
} from "../shared/claude-texts";
import type { ProjectStatus } from "../shared/rpc";
import { assignedServices, type Settings } from "../shared/settings";
import { accountJudge, gatewaySet, recommendation, type Standing } from "./claude-account";
import { clock, utcDay, yearClock } from "./clock";
import type { Tone } from "./colors";
import { count, listOf } from "./count";
import type { Known } from "./known";
import type { RowLine } from "./list";
import { type HomeRow, movedRow, orderLine, projectHomes, projectsOn } from "./order-view";
import { READING_PART, unreadSettings, type OverviewPart } from "./overview-view";
import type { RemoveDialog } from "./remove-row";
import { asSentence, quoted, SUMMARY_TEXTS, type PillWord } from "./ui-texts";

/**
 * What the Claude accounts tab and the overview show, worked out from the settings and the
 * server's status without React, so the tests read it as the owner does. Texts come from
 * shared/claude-texts.ts where the usage cards and notifications say the same. At the end, what a
 * workspace's panel and badge say.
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
  pill: { tone: Tone; word: PillWord } | null;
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

/** How a surface words a limit: its name, and the line that says when it resets and whether it runs out before. */
interface MeterWords {
  name(long: string): string;
  line(resets: string, runsOut: string | null): string;
}

/** In a project's opened row in Boxes, where the limit has to say what it is. */
const LONG: MeterWords = {
  name: (long) => long,
  line: (resets, runsOut) => `Resets at ${resets}${runsOut === null ? "" : `. At this pace it runs out at ${runsOut}`}`,
};

/** In an account's row on its own tab, which is about limits already: "5 hours", "Week", "Week (oi)". */
const SHORT: MeterWords = {
  name: (long) =>
    long
      .replace(/^Weekly limit/, "Week")
      .replace(/^(\d+)-(hour|day) limit/, (_, size: string, unit: string) => count(Number(size), unit)),
  // Short enough for one line beside the other limit, also where Paseo's details stand beside the tab.
  line: (resets, runsOut) => (runsOut === null ? `Resets ${resets}` : `Runs out ${runsOut}, resets ${resets}`),
};

function meter(
  words: MeterWords,
  long: string,
  reading: WindowReading | null,
  runsOut: number | null,
  now: number,
): MeterView | null {
  if (!reading) return null;
  const percent = Math.round(reading.used * 100);
  const line = words.line(clock(reading.resetsAt, now), runsOut === null ? null : clock(runsOut, now));
  return { label: words.name(long), percent, line, tone: usedTone(percent) };
}

function lineOf(state: AccountState, now: number, checkedAt: number | null): string {
  const checked = checkedAt !== null ? `Checked at ${clock(checkedAt, now)}` : "Not checked yet";
  if (state.kind !== "ok") return checked;
  if (state.lastsUntil === null) return `${checked}. Lasts until its limits reset.`;
  return `${checked}. At this pace it lasts until ${clock(state.lastsUntil, now)}.`;
}

/** Each listed account as Boxes draws it, in the list's order. */
export function accountViews(settings: ClaudeSettings, status: ClaudeStatus | null, now: number): AccountView[] {
  return viewsIn(LONG, settings, status, now);
}

function viewsIn(words: MeterWords, settings: ClaudeSettings, status: ClaudeStatus | null, now: number): AccountView[] {
  const judge = accountJudge(settings, status, now);
  const projects = projectsOn(settings, status);
  return settings.accounts.map((account, slot) => {
    const { state, standing, pill, reason: notice, checkedAt, numbers, limitedModels } = judge(account.name);
    const ok = state.kind === "ok" ? state : null;
    const meters = [
      meter(words, "5-hour limit", numbers?.fiveHour ?? null, ok?.fiveHourRunsOut ?? null, now),
      meter(words, "Weekly limit", numbers?.week ?? null, ok?.weekRunsOut ?? null, now),
      ...(numbers?.others ?? []).map((w) => meter(words, windowLabel(w.key).label, w, null, now)),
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
      behind: (status?.agents ?? []).filter((a) => a.account === account.name && getsAnother(a)).length,
      projects: projects.get(account.name) ?? 0,
    };
  });
}

/** An account's row on the Claude accounts tab: its view in the row's words, and what the row adds to it. */
export interface AccountRow extends AccountView {
  /** In the warning colour, before `uses`: a token about to end or ended; null while its end is far or not known. */
  look: string | null;
  /** Who gets it; null while nobody does. */
  uses: string | null;
  /**
   * What asks for a look, else that it is the active one, also where it is not checked; null on another account that has
   * room or of which nothing is read yet.
   */
  shown: { tone: Tone; word: PillWord } | null;
  /** What stands under its limits: each model at a limit of its own, then why there are no numbers. */
  notes: { text: string; tone: "warning" | "danger" }[];
  /** The agents that keep it although they would get another account now; null while there is none. */
  kept: string | null;
}

/** Each listed account as its row on the Claude accounts tab, in the list's order. */
export function accountRows(settings: ClaudeSettings, status: ClaudeStatus | null, now: number): AccountRow[] {
  // Without a gateway nothing is checked, which its section, first on the tab then, says once for all of them.
  const told = status !== null && gatewaySet(settings);
  return viewsIn(SHORT, settings, status, now).map((view, slot) => ({
    ...view,
    look: tokenLook(settings.accounts[slot]!.tokenCreated, now),
    uses: usesLine(view.active, view.projects),
    shown: shownOf(view, status !== null),
    notes: [
      ...view.models.map((text) => ({ text, tone: "warning" as const })),
      ...(view.notice !== null && told ? [view.notice] : []),
    ],
    kept:
      view.behind === 0
        ? null
        : `${count(view.behind, "agent")} still ${view.behind === 1 ? "uses" : "use"} ${view.title}`,
  }));
}

function shownOf({ active, standing, pill }: AccountView, answered: boolean): AccountRow["shown"] {
  if (active && (standing === "room" || standing === "unchecked")) return { tone: "success", word: "Active" };
  return standing === "room" || !answered ? null : pill;
}

/** What a token's end asks for in its account's line: only from the day the shared model warns (`tokenExpiry`). */
function tokenLook(tokenCreated: string, now: number): string | null {
  const expiry = tokenExpiry(tokenCreated, now);
  if (expiry === null || expiry.tone === "ok") return null;
  if (expiry.tone === "danger") return "Token ended: run claude setup-token";
  return `Token ends in ${expiry.daysLeft === 0 ? "less than a day" : count(expiry.daysLeft, "day")}`;
}

/** Who gets an account: new agents where it is the active one, and the projects that have it as their own. */
function usesLine(active: boolean, projects: number): string | null {
  const own = count(projects, "project");
  if (active) return projects === 0 ? "New agents use it" : `New agents and ${own} use it`;
  return projects === 0 ? null : `${own} ${projects === 1 ? "uses" : "use"} it`;
}

/** What stands under an account's row once Use made it the active one. */
export function usedNote(title: string): string {
  return `New agents use ${title}. Running ones keep theirs.`;
}

/**
 * How old what the rows show is: the oldest of the accounts' latest checks; null while the first answer is awaited, and
 * where that failed (`failed`) that there is none. Why it failed is a row of its own under the head (`usageProblem`).
 */
export function checkedLine(
  settings: ClaudeSettings,
  status: ClaudeStatus | null,
  failed: boolean,
  now: number,
): string | null {
  if (status === null) return failed ? "Not read yet" : null;
  const judge = accountJudge(settings, status, now);
  const checks = settings.accounts.flatMap((a) => judge(a.name).checkedAt ?? []);
  return checks.length === 0 ? "Not checked yet" : `Checked ${clock(Math.min(...checks), now)}`;
}

/**
 * Why the usage shown may be old; null while there is nothing to say. What a press on Check Again got for an answer
 * (`pressed`) holds until the usage was read after it, by itself every minute too; else why the last read failed.
 */
export function usageProblem(
  pressed: { text: string; at: number } | null,
  read: { answeredAt: number; error: string | null },
): string | null {
  return pressed !== null && read.answeredAt <= pressed.at ? pressed.text : read.error;
}

/**
 * What the accounts are, which one an agent gets and how the usage is checked, behind the section's info sign;
 * `timed`: whether the timed checks are on.
 */
export const accountsInfo = (timed: boolean): readonly string[] => [
  "Each account is a Claude subscription your gateway knows by name. The gateway holds its login; the plugin holds no token.",
  "An agent that opens gets its project's own account, else the active one. A running agent keeps its account until it starts again.",
  `The plugin hands the account's name to the agent's start as ${ACCOUNT_ENV} and sets the account's way through the gateway in its box.`,
  `${timed ? `Every ${CHECK_EVERY} the plugin sends each account` : `When you ask for a check, and ${FOR_AN_AGENT}, the plugin sends an account`} the smallest possible question and reads only the limits from the answer: the share used and when it resets. It keeps these numbers, never a question or an answer.`,
];

/** The last row of the accounts' list, which opens the field for a new account's name. */
export const ADD_ROW = "Add Account";

/** What the row says while the list is empty; then nothing stands above it that would say it. */
export const FIRST_ACCOUNT = "The first one becomes the active one";

/** What the tab's typed fields are called: beside the field, and in the save line while it is changed. */
export const FIELDS = {
  label: "Display name",
  tokenCreated: "Token made on",
  gatewayUrl: "Gateway address",
  providers: "Agent providers",
} as const;

/** What was typed, by field; a field nobody typed in is left out and shows what is saved. */
export type Typed<Field extends keyof typeof FIELDS> = { readonly [Name in Field]?: string };

/** What the typed texts change: only the values that differ, as they are saved, so no other value is written back. */
export interface Edit<Values> {
  change: Partial<Values>;
  /** The changed fields by name, for the save line; null while nothing is changed. */
  unsaved: string | null;
  /** Why a typed text can't be saved, by its field. */
  problems: { readonly [Name in keyof Values]?: string | null };
}

function editOf<Values extends object>(change: Partial<Values>, problems: Edit<Values>["problems"]): Edit<Values> {
  const names = (Object.keys(change) as (keyof typeof FIELDS)[]).map((name) => FIELDS[name]);
  return { change, unsaved: names.length === 0 ? null : names.join(", "), problems };
}

/** Whether the date `day` (YYYY-MM-DD) is in the calendar: a Date takes February 31 as March 3. */
const isDay = (day: string) => new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);

/** What the texts typed into an opened account change in it. */
export function accountEdit(
  account: ClaudeAccount,
  typed: Typed<"label" | "tokenCreated">,
): Edit<Pick<ClaudeAccount, "label" | "tokenCreated">> {
  const label = (typed.label ?? account.label).trim().slice(0, 64).trim();
  const tokenCreated = (typed.tokenCreated ?? account.tokenCreated).trim();
  const changed = tokenCreated !== account.tokenCreated;
  const date = claudeAccountSchema.shape.tokenCreated.safeParse(tokenCreated);
  // Only here, not in the schema: a day like February 31 saved before would make all the settings invalid.
  const noDay = changed && date.success && tokenCreated !== "" && !isDay(tokenCreated);
  return editOf<Pick<ClaudeAccount, "label" | "tokenCreated">>(
    {
      ...(label === account.label ? {} : { label }),
      ...(changed ? { tokenCreated } : {}),
    },
    { tokenCreated: noDay ? "Not a date" : (date.error?.issues[0]?.message ?? null) },
  );
}

/**
 * An account whose typed texts are done with, so they go: they change nothing any more (saved, or typed back), or it is
 * off the list. Else one added under the same name would find them in its fields.
 */
export function typedDone(
  accounts: readonly ClaudeAccount[],
  typed: Readonly<Record<string, Typed<"label" | "tokenCreated">>>,
): string | undefined {
  return Object.keys(typed).find((name) => {
    const account = accounts.find((a) => a.name === name);
    return account === undefined || accountEdit(account, typed[name]!).unsaved === null;
  });
}

/** What the texts typed for the gateway change in the settings. */
export function gatewayEdit(
  settings: ClaudeSettings,
  typed: Typed<"gatewayUrl" | "providers">,
): Edit<Pick<ClaudeSettings, "gatewayUrl" | "providers">> {
  const gatewayUrl = (typed.gatewayUrl ?? settings.gatewayUrl).trim();
  const providers = (typed.providers ?? settings.providers.join(","))
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return editOf<Pick<ClaudeSettings, "gatewayUrl" | "providers">>(
    {
      ...(gatewayUrl === settings.gatewayUrl ? {} : { gatewayUrl }),
      ...(providers.join(",") === settings.providers.join(",") ? {} : { providers }),
    },
    { gatewayUrl: gatewayUrlProblem(gatewayUrl), providers: providers.length === 0 ? "At least one provider" : null },
  );
}

const MOVED_STAYS = "What was moved off it at a limit stays on the account it is on.";

/**
 * What Remove asks for the account `name`: who loses it and what they get then, as the settings give it once it is gone
 * (`removeAccount`, `accountOrder`): its projects the active account, or none while none is active. Projects with
 * another account of their own keep it, also when the active one goes, and so do those that were moved off this one at a
 * limit (`places` of the status, C11), which stands under the two sentences (L27).
 */
export function removeAccountDialog(
  settings: ClaudeSettings,
  name: string,
  status: Pick<ClaudeStatus, "places"> | null = null,
): RemoveDialog {
  const after = removeAccount(settings, name);
  const [homeOf, homeAfter] = [projectHomes(settings, status), projectHomes(after, status)];
  /** Whether it starts with this account, was moved off it at a limit and stays where it is. */
  const stays = (id: string | null) => {
    const { moved, order } = homeOf(id);
    return moved !== null && order.first === name && homeAfter(id).account === moved.account;
  };
  const theirIds = Object.keys(settings.projectAccounts).filter(
    (id) => settings.projectAccounts[id] === name && !stays(id),
  );
  /** Those with an order of their own, which its next account then leads. */
  const led = theirIds.filter((id) => Object.hasOwn(after.projectAccounts, id)).length;
  const projects = theirIds.length - led;
  const which = count(projects, "project");
  const next = accountOrder(after, null).first;
  const keep = Object.entries(after.projectAccounts).filter(
    ([id, own]) => own === settings.projectAccounts[id] && accountOrder(after, id).first !== null,
  ).length;
  const kept =
    keep === 1
      ? "The project with another account of its own keeps that one."
      : `The ${count(keep, "project")} with another account of their own keep that one.`;
  const theirs = projects === 1 ? "the project that uses" : `the ${which} that use`;
  const also = projects > 0 ? `, also in ${theirs} this one` : "";
  const then =
    settings.activeAccount === name
      ? next === null
        ? `New agents get no account from the plugin until you choose another one${also}.`
        : `New agents then get ${accountLabel(settings, next)}, the next in the order${also}.`
      : projects === 0
        ? null
        : next === null
          ? `${which} then ${projects === 1 ? "gets" : "get"} no account from the plugin, as none is active.`
          : `${which} ${projects === 1 ? "goes" : "go"} back to the active account, ${accountLabel(settings, next)}.`;
  const ownNext =
    led === 0
      ? null
      : `${count(led, "project")} with this account first in ${led === 1 ? "its" : "their"} own order ${led === 1 ? "goes" : "go"} on with the next one there.`;
  return {
    open: "Remove Account…",
    title: `Remove ${quoted(accountLabel(settings, name))}?`,
    text: [...(then === null ? [] : [then]), "Running agents keep it until they start again."],
    items: [
      ...(ownNext === null ? [] : [ownNext]),
      ...(settings.activeAccount === name && keep > 0 ? [kept] : []),
      ...((status?.places ?? []).some(({ projectId }) => stays(projectId)) ? [MOVED_STAYS] : []),
    ],
    confirm: "Remove Account",
    working: "Removing…",
  };
}

/** What Reset asks, offered while the saved list of accounts cannot be read. */
export const RESET_ACCOUNTS: RemoveDialog = {
  open: "Reset…",
  title: "Restore the Default Settings?",
  text: [
    "The list of Claude accounts, the active one and each project's own are cleared on this host.",
    "Running agents keep their account until they start again.",
  ],
  items: ["The Agent Vault settings stay."],
  confirm: "Restore Defaults",
  working: "Restoring…",
};

export type RecommendationView =
  | { kind: "none" }
  | { kind: "use"; name: string; title: string; text: string }
  | { kind: "full" | "unset"; title: string; text: string };

/**
 * What stands above the accounts: the one new agents had best get now (by the order, else the one that lasts longest), with one click to
 * choose it, but only where it is better than the active one: while that has no room (running low, at its limit or
 * failing) and would not be the pick itself, nor as good as it. Else which account is free first while none can be
 * picked, or that none is active. Nothing while nothing is checked yet or no account but the active one can be chosen.
 */
export function recommendationView(
  settings: ClaudeSettings,
  status: ClaudeStatus | null,
  now: number,
): RecommendationView {
  const active = settings.accounts.find((a) => a.name === settings.activeAccount);
  const nothing: RecommendationView =
    active !== undefined || settings.accounts.length === 0
      ? { kind: "none" }
      : { kind: "unset", title: "No account is active", text: "New agents get none until you press Use on one" };
  const another = settings.accounts.length > 1 && settings.accounts.some((a) => a !== active && a.autoSelect);
  if (!status || !gatewaySet(settings) || !another) return nothing;
  const judge = accountJudge(settings, status, now);
  if (active !== undefined && ["room", "unchecked"].includes(judge(active.name).standing)) return nothing;
  // The active one is weighed too where it is never chosen automatically or its token ends soon: nothing worse than it
  // is called better.
  const weighed = settings.accounts.map((a) => (a === active ? { ...a, autoSelect: true, tokenCreated: "" } : a));
  const pick = recommendation(weighed, accountOrder(settings, null).names, status, now);
  if (pick.kind === "none") {
    if (!pick.firstFree) return nothing;
    const every = settings.accounts.every((a) => judge(a.name).state.kind === "limited");
    return {
      kind: "full",
      title: every ? "Every account is at its limit" : "No account can be recommended now",
      text: `${accountLabel(settings, pick.firstFree.name)} is free first, at ${clock(pick.firstFree.at, now)}`,
    };
  }
  // Its own numbers, or the same ones: then only the name put the other account first.
  if (active !== undefined && weight(judge(active.name).state) === weight(judge(pick.name).state)) return nothing;
  const title = accountLabel(settings, pick.name);
  if (active === undefined)
    return {
      kind: "use",
      name: pick.name,
      title: `${title} has the most room`,
      text: "No account is active, so new agents get none",
    };
  return {
    kind: "use",
    name: pick.name,
    title: `${title} has more room`,
    text:
      pick.lastsUntil === null
        ? "It lasts until its limits reset"
        : `It lasts until ${clock(pick.lastsUntil, now)} at this pace`,
  };
}

/** What the recommendation goes by before an account's name (`recommend` in shared/claude-model.ts); null without numbers. */
function weight(state: AccountState): string | null {
  if (state.kind !== "ok") return null;
  return [state.lastsUntil, state.reading.week?.used ?? 0, state.reading.fiveHour?.used ?? 0].join();
}

/** How many moves the tab lists. */
const MOVES_SHOWN = 5;

/** What the plugin does when an account is at its limit, behind the section's info sign. */
export const AT_THE_LIMIT_INFO: readonly string[] = [
  "When an agent stops because its account is at the limit, the plugin moves it to the next account, opens it again and tells it to go on. The conversation stays; the first answer after the move takes a little longer.",
  "The next account is the first one with room in the order you set, and without an order the one that lasts longest. The agent's whole project moves with it and stays there, also once the old account has room again. Where only one model is at its limit, just the agent moves.",
  `${NOT_MOVED_BACK} When every account is at its limit, nothing moves, and a notice says when the first one is free. The agent waits and goes on by itself once an account has room; writing to it or archiving it ends the wait.`,
  `Accounts with Can be chosen automatically off are never chosen. The last ${MOVES_SHOWN} moves are listed here. Each is also sent as a notification, unless meanwhile you changed a setting, wrote to the agent or closed it, or the plugin stopped.`,
];

/** The switches the tab lists, the last ones, newest first as the daemon answers them. */
export function lastSwitches(status: ClaudeStatus | null): readonly SwitchEvent[] {
  return (status?.switches ?? []).slice(0, MOVES_SHOWN);
}

/** A line of the switch log: when, which agent, from and to. No text of the agent. */
export function switchLine(settings: ClaudeSettings, event: SwitchEvent, now: number): string {
  const agent = event.projectName ? `An agent in ${event.projectName}` : `Agent ${event.agentId.slice(0, 8)}`;
  const from = accountLabel(settings, event.from);
  const to = accountLabel(settings, event.to);
  if (event.reason === "open")
    return `${clock(event.at, now)}: ${agent} opened with ${to}, as ${from} was at its limit.`;
  const went =
    event.continued === false ? " It couldn't be told to go on: open it and send a message." : " It went on.";
  const why = event.failed ? `, as the check of ${from} failed (${checkErrorShort(event.failed)})` : " at the limit";
  return `${clock(event.at, now)}: ${agent} moved from ${from} to ${to}${why}.${went}`;
}

export type WaitingAgent = ClaudeStatus["waiting"][number];

/** When an agent left waiting goes on, as the daemon decides it (`seesTo` in server/claude-accounts.ts). */
function goesOn(settings: ClaudeSettings): string {
  if (!gatewaySet(settings))
    return `goes on once a valid gateway address is set${settings.autoSwitch ? "" : " and automatic switching is on again"}.`;
  if (!settings.autoSwitch) return "goes on once automatic switching is on again.";
  return accountOrder(settings, null).first === null
    ? "goes on by itself once it has an account with room."
    : GOES_ON_BY_ITSELF;
}

/** A line about an agent that waits for an account with room. No text of the agent. */
export function waitingLine(settings: ClaudeSettings, waiting: WaitingAgent, now: number): string {
  const agent = waiting.projectName ? `An agent in ${waiting.projectName}` : `Agent ${waiting.agentId.slice(0, 8)}`;
  return `${agent} has waited since ${clock(waiting.since, now)}, when ${accountLabel(settings, waiting.from)} was at its limit and every other account too. It ${goesOn(settings)}`;
}

/**
 * The overview's row for the Claude accounts, in the words of their own tab: an account with a problem first, then that
 * none is active, as nothing works by itself then, then agents that wait for an account with room (F23: one row per
 * tab, so automatic switching speaks in this row), then how the active one stands. Settings that can't be read are never
 * told as having none.
 */
export function claudeTile(saved: Known<ClaudeSettings>, status: ClaudeStatus | null, now: number): OverviewPart {
  if (saved.state === "reading") return READING_PART;
  if (saved.state === "failed") return unreadSettings("claude");
  const settings = saved.value;
  const views = accountViews(settings, status, now);
  if (views.length === 0)
    return {
      line: "Add the accounts your gateway knows, then choose one for new agents",
      tone: "muted",
      pill: "Not set up",
    };
  const active = views.find((v) => v.active);
  const low = active?.standing === "low" ? ", which is running low" : "";
  const head = active ? `New agents get ${active.title}${low}` : "New agents get no account from the plugin";
  const problem = views.find((v) => v.standing === "problem");
  if (problem !== undefined) {
    const error = accountJudge(settings, status, now)(problem.name).checkError;
    const what = error !== null ? `: ${checkErrorShort(error)}` : "";
    return { line: `${problem.title}${what}. ${head}.`, tone: "danger", pill: "Not working" };
  }
  const unchecked = views.every((v) => v.standing === "unchecked");
  const room = views.filter((v) => v.standing === "room" || v.standing === "low").length;
  const line = unchecked
    ? `${head}. No account is checked.`
    : `${head}. ${room} of ${views.length} ${views.length === 1 ? "account has" : "accounts have"} room.`;
  if (!active) return { line, tone: "warning", pill: "Needs a look" };
  const waiting = status?.waiting.length ?? 0;
  if (waiting > 0)
    return {
      line: `${waiting === 1 ? "1 agent waits. It" : `${waiting} agents wait. Each`} ${goesOn(settings)}`,
      tone: "warning",
      // It waits because of a limit; while switching is off or no address is set it waits for someone to change that.
      pill: settings.autoSwitch && gatewaySet(settings) ? "At limit" : "Needs a look",
    };
  if ((active.standing === "limited" || active.standing === "low") && active.pill !== null)
    return { line, tone: active.pill.tone, pill: active.pill.word };
  if (unchecked) return { line, tone: "muted", pill: "Not checked" };
  return { line, tone: "success", pill: null };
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

/**
 * The gateway in one line; `first`: its address still has to be set, so it stands before everything else, and `notice`
 * says what that means for the accounts there are.
 */
export function gatewayView(settings: ClaudeSettings): {
  first: boolean;
  title: string;
  line: string;
  notice: string | null;
} {
  const first = !gatewaySet(settings);
  return {
    first,
    title: settings.gatewayUrl,
    notice: first && settings.accounts.length > 0 ? "No account is checked without a valid address." : null,
    line:
      settings.accounts.length === 0
        ? "Nothing to check before you add an account"
        : settings.probe
          ? `Usage is checked every ${CHECK_EVERY}`
          : `Usage is checked when you ask for it, and ${FOR_AN_AGENT}`,
  };
}

/** What the gateway is for, behind the section's info sign. */
export const GATEWAY_INFO: readonly string[] = [
  "The plugin checks the usage only through this address, with each account's name in its place.",
  "Agents of the providers listed get an account; every other agent starts without one.",
];

/** Why a project can have an account of its own, behind the section's info sign. */
export const PROJECTS_INFO: readonly string[] = [
  "A project can keep an account of its own, such as a work account for work projects. The others follow the active account.",
  "A project moved to another account at a limit stays on it until that one is full too, or until you send it back.",
];

/** A project on the tab. */
export interface ProjectRow<Project> extends HomeRow {
  project: Project;
}

/** The projects of the tab: a row for each that has not simply the active account, and one for all the others together. */
export interface ProjectRows<Project> {
  own: ProjectRow<Project>[];
  /** The agents without a project, while they were moved. */
  none: HomeRow | null;
  rest: { title: string; line: string; projects: Project[] } | null;
}

export function projectRows<Project extends { id: string }>(
  settings: ClaudeSettings,
  status: ClaudeStatus | null,
  projects: readonly Project[],
  now: number,
): ProjectRows<Project> {
  const homeOf = projectHomes(settings, status);
  const own: ProjectRow<Project>[] = [];
  const others: Project[] = [];
  for (const project of projects) {
    const name = settings.projectAccounts[project.id];
    const home = homeOf(project.id);
    if (home.moved !== null) {
      own.push({ project, ...movedRow(settings, { ...home, moved: home.moved }, now) });
    } else if (name === undefined) others.push(project);
    // As its box says it: an account taken off the list meanwhile is given to nobody.
    else if (home.account === null)
      own.push({ project, line: { look: "Its account isn't in the list, so new agents get none" }, back: null });
    else {
      const text = home.order.own ? orderLine(settings, home.order.names!) : `Always ${accountLabel(settings, name)}`;
      own.push({ project, line: { text }, back: null });
    }
  }
  const none = homeOf(null);
  return {
    own,
    none: none.moved === null ? null : movedRow(settings, { ...none, moved: none.moved }, now),
    rest:
      others.length === 0
        ? null
        : {
            title: own.length === 0 ? count(others.length, "project") : count(others.length, "other project"),
            line: `${others.length === 1 ? "Follows" : "Follow"} the active account`,
            projects: others,
          },
  };
}

/*
 * What a workspace's panel (client/panel.tsx) and the badge on its row (client/badge.tsx) say. Those two need
 * react-native, which no test can load, so their words are worked out here.
 */

/** What a blocked workspace gets, whatever session its project has: the panel's line, and what the badge is read as. */
const NO_SESSION = "No session: you haven't allowed this workspace";

/** A project's last error, as it stands under its session. */
function lastErrorNotice({ lastError, session, assigned }: ProjectStatus): PanelRow["notice"] {
  if (lastError === null) return null;
  return {
    text: asSentence(`Last error, ${yearClock(Date.parse(lastError.at))}: ${lastError.message}`),
    // A failed renewal leaves the current session running, and without services there is none to miss.
    tone: session === null && assigned.length > 0 ? "danger" : "warning",
  };
}

/**
 * The session of a workspace's project in one line, with a word where it asks for a look, and under it (`notice`) what
 * went wrong, which has no room in a line. `untrusted`: the workspace came from a fork's change request and nobody
 * allowed it yet, so it gets none. `reachable`: the connection is set up and gave the service list when last asked.
 */
export function sessionView(
  status: Known<ProjectStatus>,
  untrusted: boolean,
  reachable = true,
): { line: RowLine; pill: { tone: Tone; word: PillWord } | null; notice: PanelRow["notice"] } {
  const notice = status.state === "read" ? lastErrorNotice(status.value) : null;
  if (untrusted) return { line: { text: NO_SESSION }, pill: { tone: "warning", word: "Blocked" }, notice };
  if (status.state === "reading")
    return { line: { text: SUMMARY_TEXTS.checking }, pill: { tone: "muted", word: "Checking" }, notice };
  if (status.state === "failed") {
    const why = status.error === undefined ? null : ({ text: asSentence(status.error), tone: "danger" } as const);
    return { line: { look: "Can't be read" }, pill: null, notice: why };
  }
  const { assigned, usable, conflicts, session, lastError } = status.value;
  if (assigned.length === 0)
    return { line: { text: "No services assigned, so launches get no session" }, pill: null, notice };
  if (session === null) {
    // A start is refused while services chosen one by one can't be together, or none is granted any more.
    const next = reachable && lastError === null && conflicts.length === 0 && usable.length > 0;
    return {
      line: { text: next ? "The next agent or terminal start fetches one" : "No session yet" },
      pill: lastError === null ? null : { tone: "danger", word: "Not working" },
      notice,
    };
  }
  const { expiresAt, services } = session;
  const until = expiresAt === null ? "without an end" : `until ${yearClock(Date.parse(expiresAt))}`;
  return {
    line: { text: `Valid ${until} for ${count(services.length, "service")}` },
    pill: lastError === null ? null : { tone: "warning", word: "Needs a look" },
    notice,
  };
}

/** A row of the panel's first card, as data: what its button does (`act`) and where it leads the panel knows. */
export interface PanelRow {
  key: string;
  title: string;
  line: RowLine;
  pill?: { tone: Tone; word: PillWord } | null;
  button?: { label: string; act: "trust" | "reopen" | "update" };
  /** What went wrong, in sentences that always stand under the row. */
  notice?: { text: string; tone: "warning" | "danger" } | null;
  /** What it opens: what else there is to say, one sentence each, or the plugin's settings. */
  opens?: readonly string[] | "settings";
}

/** How *Reopen Agents* differs from the change that comes by itself. */
const WITHOUT_WAITING =
  "Reopen Agents doesn't wait: it interrupts a running step and ends what runs in the background.";

/**
 * What there is to say about a workspace's project: what has to be done first, then its session, then what is wrong.
 * `problems`: what the connection still lacks (`connectionProblems`); `listFails`: the service list could not be read
 * when it was last asked for. Of the sessions a blocked workspace's project
 * has it says nothing: they are not this workspace's.
 */
export function panelRows(
  status: Known<ProjectStatus>,
  untrusted: boolean,
  problems: readonly string[],
  listFails = false,
): PanelRow[] {
  const rows: PanelRow[] = [];
  if (problems.length > 0)
    rows.push({
      key: "setup",
      title: "Not set up on this host",
      line: {
        look: `${problems[0]}${problems.length === 1 ? "" : `, and ${problems.length - 1} more`}`,
        text: "in the Agent Vault settings",
      },
      opens: "settings",
    });
  if (untrusted)
    rows.push({
      key: "untrusted",
      title: "Untrusted workspace",
      line: { text: "From a fork's change request. Allow it only after you checked the code." },
      button: { label: "Allow Sessions", act: "trust" },
    });
  const read = status.state === "read" ? status.value : null;
  const services = untrusted ? [] : (read?.session?.services ?? []);
  rows.push({
    key: "session",
    title: "Session",
    ...sessionView(status, untrusted, problems.length === 0 && !listFails),
    ...(services.length === 0 ? {} : { opens: [`It gives access to ${listOf(services)}.`] }),
  });
  if (read === null) return rows;
  const older = untrusted ? 0 : read.liveSessions - 1;
  if (older > 0)
    rows.push({
      key: "older",
      title: count(older, "older session"),
      line: {
        text: `${older === 1 ? "Stays valid until it expires" : "Stay valid until they expire"}, or you revoke all`,
      },
    });
  if (read.dropped.length > 0)
    rows.push({
      key: "dropped",
      title: NOT_GRANTED,
      line: {
        look: read.dropped.map(entryLabel).join(", "),
        text: `New sessions leave ${read.dropped.length === 1 ? "it" : "them"} out`,
      },
    });
  if (read.conflicts.length > 0)
    rows.push({
      key: "conflict",
      title: "Conflict",
      line: { look: "Some services can't be in one session" },
      opens: read.conflicts,
    });
  if (read.restartNeeded) {
    const { agents, waiting, terminals, reason } = read.restartNeeded;
    const ended = `${count(terminals, "terminal")} started with a session that has ended`;
    // After *Revoke* the agents stay without access until someone reopens them, and so do chats with an older process.
    const byThemselves = agents > 0 && waiting === agents;
    const without = `${count(agents, "agent")} ${agents === 1 ? "has" : "have"} no access.`;
    rows.push({
      key: "restart",
      title: byThemselves ? "No access" : "Restart needed",
      line: {
        text:
          agents === 0
            ? ended
            : byThemselves
              ? `${count(agents, "agent")} ${agents === 1 ? "has none. It gets" : "have none. They get"} it once idle.`
              : `${without} Reopening interrupts a running step.`,
      },
      button: { label: agents > 0 ? "Reopen Agents" : "Dismiss", act: "reopen" },
      opens: [
        `Why: ${reason}.`,
        ...(byThemselves ? [WITHOUT_WAITING] : agents > 0 ? ["Reopening also ends what runs in the background."] : []),
        ...(agents > 0 && terminals > 0 ? [`${ended}.`] : []),
        ...(terminals > 0 ? ["Close the terminals that are still open and open them again."] : []),
      ],
    });
  }
  // Terminals alone get no row: nothing here can reopen them, and they keep the access they have.
  if (read.behind && read.behind.agents > 0) {
    const { agents, terminals, services } = read.behind;
    const one = services.length === 1;
    rows.push({
      key: "behind",
      title: one ? "New service" : "New services",
      line: {
        text: `${count(agents, "agent")} ${agents === 1 ? "gets" : "get"} ${one ? "it" : "them"} once idle`,
      },
      button: { label: "Reopen Agents", act: "update" },
      opens: [
        `Assigned since they started: ${listOf(services)}.`,
        "Until then they keep the access they have.",
        WITHOUT_WAITING,
        ...(terminals > 0
          ? [`${count(terminals, "terminal")} started before too. Open a new one to use ${one ? "it" : "them"}.`]
          : []),
      ],
    });
  }
  return rows;
}

/**
 * The badge on a workspace's row: only where the workspace is blocked and its project has services it would get, so a
 * badge always asks for a look. By the saved settings and the workspace's own metadata alone.
 */
export function badgeView(
  settings: Settings,
  projectId: string | null,
  untrusted: boolean,
): { label: PillWord; spoken: string } | null {
  if (!untrusted || projectId === null || assignedServices(settings, projectId).length === 0) return null;
  return { label: "Blocked", spoken: `Agent Vault: ${NO_SESSION}` };
}
