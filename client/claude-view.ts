import { entryLabel, NOT_GRANTED } from "../shared/assignment";
import { tokenExpiry, usedTone, type AccountState, type WindowReading } from "../shared/claude-model";
import type { ClaudeStatus, SwitchEvent } from "../shared/claude-rpc";
import {
  ACCOUNT_ENV,
  accountLabel,
  chosenAccount,
  claudeAccountSchema,
  gatewayUrlProblem,
  removeAccount,
  type ClaudeAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import {
  CHECK_EVERY,
  checkErrorShort,
  GOES_ON_BY_ITSELF,
  MOVED_AT_MOST,
  tokenText,
  windowLabel,
} from "../shared/claude-texts";
import type { ProjectStatus } from "../shared/rpc";
import { assignedServices, type Settings } from "../shared/settings";
import { accountJudge, gatewaySet, recommendation, type Standing } from "./claude-account";
import { clock, utcDay, yearClock } from "./clock";
import type { Tone } from "./colors";
import { count, listOf } from "./count";
import type { RowLine } from "./list";
import type { OverviewPart } from "./overview-view";
import type { RemoveDialog } from "./remove-row";
import { quoted, SUMMARY_TEXTS, type PillWord } from "./ui-texts";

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
  line: (resets, runsOut) =>
    runsOut === null ? `Resets ${resets}` : `Runs out ${runsOut} at this pace, resets ${resets}`,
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
      behind: (status?.agents ?? []).filter(
        (a) => a.account === account.name && a.expected !== null && a.expected !== a.account,
      ).length,
      projects: Object.values(settings.projectAccounts).filter((name) => name === account.name).length,
    };
  });
}

/** An account's row on the Claude accounts tab: its view in the row's words, and what the row adds to it. */
export interface AccountRow extends AccountView {
  /** In the warning colour, before `uses`: a token about to end or ended; null while its end is far or not known. */
  look: string | null;
  /** Who gets it; null while nobody does. */
  uses: string | null;
  /** What asks for a look, else that it is the active one; null on another account with room. */
  shown: { tone: Tone; word: PillWord } | null;
  /** What stands under its limits: each model at a limit of its own, then why there are no numbers. */
  notes: { text: string; tone: "warning" | "danger" }[];
  /** The agents that keep it although they would get another account now; null while there is none. */
  kept: string | null;
}

/** Each listed account as its row on the Claude accounts tab, in the list's order. */
export function accountRows(settings: ClaudeSettings, status: ClaudeStatus | null, now: number): AccountRow[] {
  // Without a gateway nothing is checked, which its section, first on the tab then, says once for all of them.
  const gateway = gatewaySet(settings);
  return viewsIn(SHORT, settings, status, now).map((view, slot) => ({
    ...view,
    look: tokenLook(settings.accounts[slot]!.tokenCreated, now),
    uses: usesLine(view.active, view.projects),
    shown: view.standing !== "room" ? view.pill : view.active ? { tone: "success", word: "Active" } : null,
    notes: [
      ...view.models.map((text) => ({ text, tone: "warning" as const })),
      ...(view.notice !== null && gateway ? [view.notice] : []),
    ],
    kept:
      view.behind === 0
        ? null
        : `${count(view.behind, "agent")} still ${view.behind === 1 ? "uses" : "use"} ${view.title}`,
  }));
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
 * How old what the rows show is: the oldest of the accounts' latest checks, and whether the last answer or check failed;
 * null while there is no answer yet.
 */
export function checkedLine(
  settings: ClaudeSettings,
  status: ClaudeStatus | null,
  failed: boolean,
  now: number,
): string | null {
  const said: string[] = failed ? [SUMMARY_TEXTS.notAllRead] : [];
  if (status !== null) {
    const judge = accountJudge(settings, status, now);
    const checks = settings.accounts.flatMap((a) => judge(a.name).checkedAt ?? []);
    said.unshift(checks.length === 0 ? "Not checked yet" : `Checked ${clock(Math.min(...checks), now)}`);
  }
  return said.length === 0 ? null : said.join(". ");
}

/** What the accounts are, which one an agent gets and how the usage is checked, behind the section's info sign. */
export const ACCOUNTS_INFO: readonly string[] = [
  "Each account is a Claude subscription your gateway knows by name. The gateway holds its login; the plugin holds no token.",
  "An agent that opens gets its project's own account, else the active one. A running agent keeps its account until it is opened again.",
  `The plugin hands the account's name to the agent's start as ${ACCOUNT_ENV}; your launcher maps it to the account's way through the gateway. The plugin's own boxes need no launcher.`,
  `Every ${CHECK_EVERY} the plugin sends each account the smallest possible question and reads only the limits from the answer: the share used and when it resets. It keeps these numbers, never a question or an answer.`,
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

/** What the texts typed into an opened account change in it. */
export function accountEdit(
  account: ClaudeAccount,
  typed: Typed<"label" | "tokenCreated">,
): Edit<Pick<ClaudeAccount, "label" | "tokenCreated">> {
  const label = (typed.label ?? account.label).trim().slice(0, 64);
  const tokenCreated = (typed.tokenCreated ?? account.tokenCreated).trim();
  const date = claudeAccountSchema.shape.tokenCreated.safeParse(tokenCreated);
  return editOf<Pick<ClaudeAccount, "label" | "tokenCreated">>(
    {
      ...(label === account.label ? {} : { label }),
      ...(tokenCreated === account.tokenCreated ? {} : { tokenCreated }),
    },
    { tokenCreated: date.error?.issues[0]?.message ?? null },
  );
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
    open: "Remove Account…",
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
  | { kind: "full" | "unset"; title: string; text: string };

/**
 * What stands above the accounts: the one new agents had best get now (the one that lasts longest), with one click to
 * choose it, but only where it is better than the active one: while that has no room (running low, at its limit or
 * failing) and would not be the pick itself. Else which account is free first while none can be picked, or that none is
 * active. Nothing while nothing is checked yet or no account but the active one can be chosen.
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
  const pick = recommendation(weighed, status, now);
  if (pick.kind === "none") {
    if (!pick.firstFree) return nothing;
    const every = settings.accounts.every((a) => judge(a.name).state.kind === "limited");
    return {
      kind: "full",
      title: every ? "Every account is at its limit" : "No account can be recommended now",
      text: `${accountLabel(settings, pick.firstFree.name)} is free first, at ${clock(pick.firstFree.at, now)}`,
    };
  }
  if (pick.name === active?.name) return nothing;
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

/** What the plugin does when an account is at its limit, behind the section's info sign. */
export const AT_THE_LIMIT_INFO: readonly string[] = [
  "When an agent stops because its account is at the limit, the plugin moves it to the account that lasts longest, opens it again and tells it to go on. The conversation stays; the first answer after the move takes a little longer.",
  "An agent that opens while its account is at the limit gets the account that lasts longest instead.",
  `${MOVED_AT_MOST} When every account is at its limit, nothing moves, and a notice says when the first one is free. The agent waits and goes on by itself once an account has room; writing to it or archiving it ends the wait.`,
  "Accounts with Can be chosen automatically off are never chosen. Every move is listed here and sent as a notification.",
];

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
 * an account has a problem (F23: one row per tab, so automatic switching speaks in this row). With none active nothing
 * works by itself: new agents get no account.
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
    return { line: `${problems[0]!.title}${what}. ${line}`, tone: "danger", pill: "Not working" };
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
  if (!active) return { line, tone: "warning", pill: "Needs a look" };
  if (active.standing === "limited") return { line, tone: "warning", pill: "At limit" };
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

/** The gateway in one line; `first`: its address still has to be set, so it stands before everything else. */
export function gatewayView(settings: ClaudeSettings): { first: boolean; title: string; line: string } {
  return {
    first: !gatewaySet(settings),
    title: settings.gatewayUrl,
    line:
      settings.accounts.length === 0
        ? "Nothing to check before you add an account"
        : settings.probe
          ? `Usage is checked every ${CHECK_EVERY}`
          : "Usage is checked only when you ask for it",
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
];

/** The projects of the tab: a row for each with an account of its own, and one for all the others together. */
export interface ProjectRows<Project> {
  own: { project: Project; line: string }[];
  rest: { title: string; line: string; projects: Project[] } | null;
}

export function projectRows<Project extends { id: string }>(
  settings: ClaudeSettings,
  projects: readonly Project[],
): ProjectRows<Project> {
  const own = projects.flatMap((project) => {
    const name = settings.projectAccounts[project.id];
    return name === undefined ? [] : [{ project, line: `Always ${accountLabel(settings, name)}` }];
  });
  const others = projects.filter(({ id }) => settings.projectAccounts[id] === undefined);
  if (others.length === 0) return { own, rest: null };
  return {
    own,
    rest: {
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

/**
 * The session of a workspace's project in one line, with a word where it asks for a look. `untrusted`: the workspace
 * came from a fork's change request and nobody allowed it yet, so it gets none.
 */
export function sessionView(
  status: ProjectStatus | undefined,
  untrusted: boolean,
): { line: string; pill: { tone: Tone; word: PillWord } | null } {
  if (untrusted) return { line: NO_SESSION, pill: { tone: "warning", word: "Blocked" } };
  if (!status) return { line: SUMMARY_TEXTS.checking, pill: { tone: "muted", word: "Checking" } };
  if (status.assigned.length === 0) return { line: "No services assigned, so launches get no session", pill: null };
  if (status.session === null)
    return {
      line: "The next agent or terminal start fetches one",
      pill: status.lastError ? { tone: "danger", word: "Not working" } : null,
    };
  const { expiresAt, services } = status.session;
  const until = expiresAt === null ? "without an end" : `until ${yearClock(Date.parse(expiresAt))}`;
  return {
    line: `Valid ${until} for ${count(services.length, "service")}`,
    // A failed renewal leaves the current session running; that is a warning, not a failure.
    pill: status.lastError ? { tone: "warning", word: "Needs a look" } : null,
  };
}

/** A row of the panel's first card, as data: what its button does (`act`) and where it leads the panel knows. */
export interface PanelRow {
  key: string;
  title: string;
  line: RowLine;
  pill?: { tone: Tone; word: PillWord } | null;
  button?: { label: string; act: "trust" | "reopen" };
  /** What it opens: what else there is to say, one sentence each, or the plugin's settings. */
  opens?: readonly string[] | "settings";
}

/**
 * What there is to say about a workspace's project: what has to be done first, then its session, then what is wrong.
 * `problems`: what the connection still lacks (`connectionProblems`). Of the sessions a blocked workspace's project
 * has it says nothing: they are not this workspace's.
 */
export function panelRows(
  status: ProjectStatus | undefined,
  untrusted: boolean,
  problems: readonly string[],
): PanelRow[] {
  const { line, pill } = sessionView(status, untrusted);
  const rows: PanelRow[] = [];
  if (problems.length > 0)
    rows.push({
      key: "setup",
      title: "Not set up on this host",
      line: { look: `${problems[0]}${problems.length === 1 ? "" : `, and ${problems.length - 1} more`}` },
      opens: "settings",
    });
  if (untrusted)
    rows.push({
      key: "untrusted",
      title: "Untrusted workspace",
      line: { text: "From a fork's change request. Allow it only after you checked the code." },
      button: { label: "Allow Sessions", act: "trust" },
    });
  const services = untrusted ? [] : (status?.session?.services ?? []);
  rows.push({
    key: "session",
    title: "Session",
    line: { text: line },
    pill,
    ...(services.length === 0 ? {} : { opens: [`It gives access to ${listOf(services)}.`] }),
  });
  if (!status) return rows;
  const older = untrusted ? 0 : status.liveSessions - 1;
  if (older > 0)
    rows.push({
      key: "older",
      title: count(older, "older session"),
      line: {
        text: `${older === 1 ? "Stays valid until it expires" : "Stay valid until they expire"}, or you revoke all`,
      },
    });
  if (status.lastError)
    rows.push({
      key: "error",
      title: "Last error",
      line: { look: status.lastError.message, text: yearClock(Date.parse(status.lastError.at)) },
    });
  if (status.dropped.length > 0)
    rows.push({
      key: "dropped",
      title: NOT_GRANTED,
      line: { look: status.dropped.map(entryLabel).join(", "), text: "New sessions leave them out" },
    });
  if (status.conflicts.length > 0)
    rows.push({ key: "conflict", title: "Conflict", line: { look: status.conflicts.join(" ") } });
  if (status.restartNeeded) {
    const { agents, terminals, reason } = status.restartNeeded;
    const ended = `${count(terminals, "terminal")} started with a session that has ended`;
    rows.push({
      key: "restart",
      title: "Restart needed",
      line: {
        text:
          agents > 0
            ? `${count(agents, "agent")} ${agents === 1 ? "has" : "have"} no access. Reopening interrupts a running step.`
            : ended,
      },
      button: { label: agents > 0 ? "Reopen Agents" : "Dismiss", act: "reopen" },
      opens: [
        `Why: ${reason}.`,
        ...(agents > 0 && terminals > 0 ? [`${ended}.`] : []),
        ...(terminals > 0 ? ["Close the terminals that are still open and open them again."] : []),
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
