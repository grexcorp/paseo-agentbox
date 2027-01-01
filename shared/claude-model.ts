import type { AccountOrder, ClaudeAccount } from "./claude-settings";

/**
 * What the plugin knows about Claude accounts, from the answers of its usage checks: shares of
 * the two limits, their resets, and why a check failed. Pure functions, used by the server and
 * the settings page alike. Times are milliseconds since the epoch.
 */

/**
 * One limit window as an answer reported it: the share used (1 = all), when it starts anew, and
 * whether it refused that request (only set when it did).
 */
export interface WindowReading {
  used: number;
  resetsAt: number;
  rejected?: true;
}

/**
 * A window besides the 5-hour and the weekly one, such as one model's own weekly window (`7d_oi`):
 * its key as the headers name it. Which models it counts for, the answer does not say; only a
 * refusal tells that it counts for the model of that request.
 */
export interface OtherWindow extends WindowReading {
  key: string;
}

/** The model of the general check: the smallest, answering with one token. */
export const PROBE_MODEL = "claude-haiku-5-5";

/** Why a usage check gave no numbers. */
export const CHECK_ERRORS = [
  "unreachable",
  "timeout",
  "unknown-account",
  "route-broken",
  "session-invalid",
  "service-missing",
  "token-rejected",
  "limited",
  "anthropic",
  "gateway",
] as const;
export type CheckError = (typeof CHECK_ERRORS)[number];

/**
 * The errors by which the gateway or Claude refuses an account until someone repairs it: no later check finds it working
 * by itself. Not those that may pass (no answer, a broken way, an error of the service), which tell nothing of it.
 */
const REFUSALS: ReadonlySet<CheckError> = new Set([
  "token-rejected",
  "session-invalid",
  "service-missing",
  "unknown-account",
]);

/** One usage check: numbers, or why there are none. Never a text of the answer. */
export type Reading =
  | {
      at: number;
      kind: "ok";
      fiveHour: WindowReading | null;
      week: WindowReading | null;
      rejected: boolean;
      /** Any further windows the answer named; left out when there were none. */
      others?: OtherWindow[];
    }
  | { at: number; kind: "error"; error: CheckError; status: number | null; retryAt: number | null };

/** An answer as the check saw it: the status and the headers, names in lower case; or no answer. */
export type CheckAnswer =
  { status: number; headers: Readonly<Record<string, string>> } | { failure: "unreachable" | "timeout" };

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** How often each account is checked, and how long a check counts as fresh. */
export const CHECK_EVERY_MS = 10 * MINUTE;
/** A check older than this says nothing about the account any more. */
export const STALE_MS = 30 * MINUTE;
/** An agent moved off an account at its limit is not moved back to it for this long. */
export const SWITCH_COOLDOWN_MS = 30 * MINUTE;
/** A token closer than this to its end is not chosen for new agents. */
export const TOKEN_MARGIN_DAYS = 7;
/** A token this close to its end gets a warning. */
export const TOKEN_WARNING_DAYS = 30;
/** Readings kept per account. */
export const HISTORY_LENGTH = 48;

const FIVE_HOUR_MS = 5 * HOUR;
const WEEK_MS = 7 * DAY;
const UNIFIED = "anthropic-ratelimit-unified-";

/** A window's key in the headers: a length in hours or days, and what it counts for, such as `7d_oi`. */
export const WINDOW_KEY = /^[0-9]{1,3}[hd](?:_[a-z0-9]{1,16})?$/;
/** At most this many further windows are kept of one answer. */
const OTHER_WINDOWS = 8;

function windowFrom(headers: Readonly<Record<string, string>>, key: string): WindowReading | null {
  const used = Number(headers[`${UNIFIED}${key}-utilization`]);
  const reset = Number(headers[`${UNIFIED}${key}-reset`]);
  if (!headers[`${UNIFIED}${key}-utilization`] || !Number.isFinite(used) || used < 0) return null;
  if (!headers[`${UNIFIED}${key}-reset`] || !Number.isFinite(reset) || reset <= 0) return null;
  return {
    used,
    resetsAt: reset * 1000,
    ...(headers[`${UNIFIED}${key}-status`] === "rejected" ? { rejected: true } : {}),
  };
}

/** The windows of an answer besides the 5-hour and the weekly one, by key. */
function otherWindows(headers: Readonly<Record<string, string>>): OtherWindow[] {
  const keys = Object.keys(headers)
    .map((name) =>
      name.startsWith(UNIFIED) && name.endsWith("-utilization")
        ? name.slice(UNIFIED.length, -"-utilization".length)
        : "",
    )
    .filter((key) => WINDOW_KEY.test(key) && key !== "5h" && key !== "7d")
    .sort()
    .slice(0, OTHER_WINDOWS);
  return keys.flatMap((key) => {
    const window = windowFrom(headers, key);
    return window ? [{ key, ...window }] : [];
  });
}

/**
 * Who answered: Claude's API (its `request-id` and `anthropic-*` headers), the Agent Vault proxy
 * (its `x-agent-vault-*` headers, on every answer it gives or passes on), or else the gateway.
 */
function answeredBy(headers: Readonly<Record<string, string>>): "anthropic" | "proxy" | "gateway" {
  const names = Object.keys(headers);
  if (names.some((name) => name === "request-id" || name.startsWith("anthropic-"))) return "anthropic";
  if (names.some((name) => name.startsWith("x-agent-vault-"))) return "proxy";
  return "gateway";
}

/**
 * What one usage check found. Only the status and headers count; the text of the answer is
 * never read. An error the proxy names (`x-agent-vault-error`) wins; an answer with neither
 * Anthropic's nor the proxy's headers comes from the gateway: 404 means it does not know the
 * account, 502 that the way behind it is broken (no session, or the proxy is gone).
 */
export function classify(answer: CheckAnswer, at: number): Reading {
  const error = (e: CheckError, status: number | null = null, retryAt: number | null = null): Reading => ({
    at,
    kind: "error",
    error: e,
    status,
    retryAt,
  });
  if ("failure" in answer) return error(answer.failure);
  const { status, headers } = answer;
  const vaultError = headers["x-agent-vault-error"];
  if (vaultError === "session_invalid") return error("session-invalid", status);
  if (vaultError === "host_not_allowed") return error("service-missing", status);
  if (vaultError) return error("gateway", status);
  const fiveHour = windowFrom(headers, "5h");
  const week = windowFrom(headers, "7d");
  const others = otherWindows(headers);
  const rejected = status === 429 || headers[`${UNIFIED}status`] === "rejected";
  if ((status >= 200 && status < 300) || (status === 429 && (fiveHour || week || others.length > 0))) {
    return { at, kind: "ok", fiveHour, week, rejected, ...(others.length > 0 ? { others } : {}) };
  }
  if (status === 429) {
    const after = Number(headers["retry-after"]);
    return error("limited", status, Number.isFinite(after) && after > 0 ? at + after * 1000 : null);
  }
  const by = answeredBy(headers);
  if (by === "proxy") return error("gateway", status);
  if (by === "gateway") {
    // The gateway's own answers: only these two are known; anything else is not guessed at.
    if (status === 404) return error("unknown-account", status);
    if (status === 502) return error("route-broken", status);
    return error("gateway", status);
  }
  if (status === 401) return error("token-rejected", status);
  return error("anthropic", status);
}

function windowsOf(reading: Reading & { kind: "ok" }): WindowReading[] {
  return [reading.fiveHour, reading.week].filter((w): w is WindowReading => w !== null);
}

/**
 * When the limit a check found ends, judged at the time of the check; null when it found none. A
 * full 5-hour or weekly window ends at its reset (the latest, if both are full). A refusal ends
 * with the windows that refused (any window, such as a model's own), or ten minutes after the check
 * when their reset was past by then: this host's clock is ahead, and the refusal still stands. Without
 * such a window it ends at the earliest reset, or ten minutes after the check when that was past by
 * then too or the answer named none. A further window that is full without refusing counts for other models: it limits
 * nothing here.
 */
function limitEnd(reading: Reading): number | null {
  if (reading.kind === "error")
    return reading.error === "limited" ? (reading.retryAt ?? reading.at + CHECK_EVERY_MS) : null;
  const windows = windowsOf(reading);
  const full = windows.filter((w) => w.used >= 1).map((w) => w.resetsAt);
  const refused = reading.rejected
    ? [...windows, ...(reading.others ?? [])].filter((w) => w.rejected).map((w) => w.resetsAt)
    : [];
  if (full.length + refused.length > 0) {
    const last = Math.max(...full, ...refused);
    return reading.rejected && last <= reading.at ? reading.at + CHECK_EVERY_MS : last;
  }
  if (!reading.rejected) return null;
  const first = Math.min(...windows.map((w) => w.resetsAt));
  return first > reading.at && first < Infinity ? first : reading.at + CHECK_EVERY_MS;
}

/** Until when an account is at its limit, by its newest check, or null when it is not. */
export function limitedUntil(latest: Reading | undefined, now: number): number | null {
  const until = latest ? limitEnd(latest) : null;
  return until !== null && until > now ? until : null;
}

/**
 * Whether the newest check found a limit that has ended since. Its numbers are from before the
 * reset, so they tell nothing now: the account counts as unchecked until it is checked again. A
 * check made after the reset it names is no such check: checking again would only repeat it.
 */
export function limitEnded(history: readonly Reading[], now: number): boolean {
  const latest = history.at(-1);
  const until = latest ? limitEnd(latest) : null;
  return until !== null && latest!.at < until && until <= now;
}

/**
 * When the window runs out at the pace of the recent checks, if that is before its reset: the
 * rise of its share between the first and the last check in the same window over the last hour
 * (five hours) or six hours (week), at least ten minutes apart. Null when it lasts until the reset,
 * or the checks say nothing about the pace.
 */
export function runsOutAt(history: readonly Reading[], which: "fiveHour" | "week"): number | null {
  const ok = history.filter((r): r is Reading & { kind: "ok" } => r.kind === "ok" && r[which] !== null);
  const last = ok.at(-1);
  if (!last) return null;
  const lastWindow = last[which]!;
  const lookback = which === "fiveHour" ? HOUR : 6 * HOUR;
  const same = ok.filter(
    (r) => r.at >= last.at - lookback && Math.abs(r[which]!.resetsAt - lastWindow.resetsAt) <= 5 * MINUTE,
  );
  const first = same[0]!;
  if (last.at - first.at < CHECK_EVERY_MS || lastWindow.used >= 1) return null;
  const slope = (lastWindow.used - first[which]!.used) / (last.at - first.at);
  if (!(slope > 0)) return null;
  const at = last.at + (1 - lastWindow.used) / slope;
  return at < lastWindow.resetsAt ? Math.round(at) : null;
}

/** A check that failed: why, with the status of the answer when there was one. */
export interface FailedCheck {
  error: CheckError;
  status: number | null;
  at: number;
}

/** An account as the checks show it now. */
export type AccountState =
  | { kind: "unknown" }
  | ({ kind: "error" } & FailedCheck)
  | {
      kind: "limited";
      until: number;
      /** The check that found the limit. */
      reading: Reading;
      /** The newest check, when it failed after the one that found the limit and is not stale: the limit still holds, and the failure is told beside it. */
      failed?: FailedCheck;
    }
  | {
      kind: "ok";
      reading: Reading & { kind: "ok" };
      fiveHourRunsOut: number | null;
      weekRunsOut: number | null;
      /** The earliest time a window runs out before its reset; null: it lasts until the resets. */
      lastsUntil: number | null;
    };

/**
 * An account as its checks show it now. A limit found by the newest check that told the limit
 * (`limitChecks`) holds until its end, also while that check is stale and while checks that failed
 * otherwise came after it; the newest of those is kept beside it (`failed`) while it is not stale,
 * as a failed check without a limit. Without such a limit,
 * the newest check decides: stale, or a limit that has ended since, says nothing; a failed one is an
 * error.
 */
export function accountState(history: readonly Reading[], now: number): AccountState {
  const latest = history.at(-1);
  const told = limitChecks(history).at(-1);
  const until = limitedUntil(told, now);
  if (until !== null && told) {
    // A failed check is told only while it is recent, as without the limit: a stale one says nothing.
    const current = latest && latest !== told && latest.kind === "error" && now - latest.at <= STALE_MS;
    const failed = current ? { error: latest.error, status: latest.status, at: latest.at } : null;
    return { kind: "limited", until, reading: told, ...(failed ? { failed } : {}) };
  }
  if (!latest || now - latest.at > STALE_MS || limitEnded(history, now)) return { kind: "unknown" };
  if (latest.kind === "error") return { kind: "error", error: latest.error, status: latest.status, at: latest.at };
  const fiveHourRunsOut = runsOutAt(history, "fiveHour");
  const weekRunsOut = runsOutAt(history, "week");
  const ends = [fiveHourRunsOut, weekRunsOut].filter((t): t is number => t !== null);
  return {
    kind: "ok",
    reading: latest,
    fiveHourRunsOut,
    weekRunsOut,
    lastsUntil: ends.length ? Math.min(...ends) : null,
  };
}

/** The newest check, when it failed: what an account in error, or at a limit found before the failure, has to tell. */
export function failedCheck(state: AccountState): FailedCheck | null {
  if (state.kind === "error") return { error: state.error, status: state.status, at: state.at };
  return state.kind === "limited" ? (state.failed ?? null) : null;
}

/**
 * The tone of a share of a limit, in percent: Paseo's scale (`toneFromUsedPct` in
 * `@getpaseo/plugin/server/usage`), so the page's meters and Paseo's usage cards agree.
 */
export function usedTone(usedPct: number): "ok" | "warning" | "danger" {
  if (usedPct > 90) return "danger";
  if (usedPct >= 70) return "warning";
  return "ok";
}

/**
 * Whether an account has room, the one rule for the pill "Has room" and for the recommendation: fresh numbers with
 * both shares below Paseo's warning (`usedTone`), and no window running out before its reset.
 */
export function hasRoom(state: AccountState): boolean {
  if (state.kind !== "ok") return false;
  const used = Math.max(state.reading.fiveHour?.used ?? 0, state.reading.week?.used ?? 0);
  return usedTone(used * 100) === "ok" && state.lastsUntil === null;
}

/**
 * Whether an agent would get another account if it opened now: those an account's row counts are those *Reopen Now* opens
 * again. One that would get none keeps its account.
 */
export function getsAnother({ account, expected }: { account: string; expected: string | null }): boolean {
  return expected !== null && expected !== account;
}

/** A token's end: one year after `claude setup-token` made it. Null when the date is not known. */
export function tokenExpiry(
  tokenCreated: string,
  now: number,
): { expiresAt: number; daysLeft: number; tone: "ok" | "warning" | "danger" } | null {
  if (!tokenCreated) return null;
  const created = new Date(`${tokenCreated}T00:00:00Z`);
  if (Number.isNaN(created.getTime())) return null;
  const expires = new Date(created);
  expires.setUTCFullYear(created.getUTCFullYear() + 1);
  const expiresAt = expires.getTime();
  const daysLeft = Math.floor((expiresAt - now) / DAY);
  const tone = expiresAt <= now ? "danger" : daysLeft < TOKEN_WARNING_DAYS ? "warning" : "ok";
  return { expiresAt, daysLeft, tone };
}

/** Whether an account's token lets it be chosen for new agents: not ended, and not about to. */
function tokenFit(account: ClaudeAccount, now: number): boolean {
  const expiry = tokenExpiry(account.tokenCreated, now);
  return !expiry || (expiry.expiresAt > now && expiry.daysLeft >= TOKEN_MARGIN_DAYS);
}

export type Histories = Readonly<Record<string, readonly Reading[]>>;

/** The checks of the account `name`, none when it has none: "constructor" is a valid name, and every object inherits it. */
export function historyOf(histories: Histories, name: string): readonly Reading[] {
  return Object.hasOwn(histories, name) ? (histories[name] ?? []) : [];
}

/** The checks made with the model of an agent, per account and model. */
export type ModelChecks = Readonly<Record<string, Readonly<Record<string, readonly Reading[]>>>>;

/** A model to judge accounts for, with the checks made with it. */
export interface ModelView {
  model: string;
  checks: ModelChecks;
}

/** A Claude model id an account can be checked with; `[1m]` and the like after it are dropped. */
export const MODEL_ID = /^claude-[a-z0-9-]{1,64}$/;

/** The longest model name from Paseo that is read: a model id and a suffix such as `[1m]` are far shorter. */
const MODEL_TEXT_MAX = 128;

/**
 * `name` without a suffix in brackets at its end (`[1m]`): from the first `[` after the last `]` before the end.
 * Linear in `name`, unlike a regex anchored only at the end, which tries every `[`
 * (docs/classes/more-than-linear-work.md).
 */
function withoutBracketSuffix(name: string): string {
  if (!name.endsWith("]")) return name;
  const open = name.indexOf("[", name.lastIndexOf("]", name.length - 2) + 1);
  return open === -1 ? name : name.slice(0, open);
}

/** The Claude model id in a model name of Paseo, or null: an alias such as `opus`, another provider's, one too long. */
export function modelIdOf(name: string): string | null {
  if (name.length > MODEL_TEXT_MAX) return null;
  const model = withoutBracketSuffix(name);
  return MODEL_ID.test(model) ? model : null;
}

/**
 * The model to check an agent's account with, from Paseo's snapshot of the agent: the model it
 * runs with, else the one it was set to. Null when that is no model id (an alias such as `opus`,
 * a name longer than `MODEL_TEXT_MAX`, or none), or the general check's own model, which the
 * general check covers.
 */
export function modelOfAgent(agent: {
  model?: string | null;
  runtimeInfo?: { model?: string | null } | null;
}): string | null {
  for (const raw of [agent.runtimeInfo?.model, agent.model]) {
    const model = modelIdOf(raw ?? "");
    if (model !== null) return model === PROBE_MODEL ? null : model;
  }
  return null;
}

/**
 * The checks that tell a limit: those that answered with numbers or a refusal. A check that failed
 * otherwise (no answer, an overloaded or broken service, a token refused) tells nothing of the
 * limit, so a limit found before it still stands until its end. One rule for the general checks
 * and those with a model; for a model, the general check says whether the account answers at all.
 */
export function limitChecks(history: readonly Reading[]): readonly Reading[] {
  return history.filter((r) => r.kind === "ok" || r.error === "limited");
}

/**
 * At most `length` (two or more) checks, general or with a model: the newest ones, and the newest
 * one that told the limit (`limitChecks`) in place of the oldest when only failed checks came after
 * it. So a run of failed checks, however long, never drops a limit found before it, and what the
 * checks tell stays as it was.
 */
export function keepLimitChecks(history: readonly Reading[], length: number): Reading[] {
  const newest = history.slice(-length);
  const told = limitChecks(history).at(-1);
  return !told || newest.includes(told) ? newest : [told, ...newest.slice(1)];
}

/**
 * An account as the checks show it for an agent's model: the general check, unless the newest
 * check made with that model that told its limit (`limitChecks`) finds the account at its
 * limit, or found a limit that has ended since (then it counts as unchecked for that model until
 * checked with it again, see `limitEnded`). A limit found with the model outlasts the check that
 * found it, as a general one does: it holds while the general check is stale or failed. At both a
 * general limit and the model's own, the one that ends later counts. Without a model, the general
 * check alone.
 */
export function stateFor(histories: Histories, name: string, now: number, view?: ModelView | null): AccountState {
  const general = accountState(historyOf(histories, name), now);
  return view ? modelState(general, view.checks[name]?.[view.model] ?? [], now) : general;
}

/**
 * An account for a model as `stateFor` judges it, from the account's general state (`accountState` of its general
 * checks) and the checks made with that model: so a view over many models works out the general state once.
 */
export function modelState(general: AccountState, modelChecks: readonly Reading[], now: number): AccountState {
  const checks = limitChecks(modelChecks);
  const own = accountState(checks, now);
  if (general.kind === "limited") return own.kind === "limited" && own.until > general.until ? own : general;
  if (own.kind === "limited") return own;
  if (general.kind !== "ok") return general;
  return limitEnded(checks, now) ? { kind: "unknown" } : general;
}

function viewOf(model: string | null | undefined, checks: ModelChecks | undefined): ModelView | null {
  return model && checks ? { model, checks } : null;
}

/**
 * The model to note on a move off `from`: the agent's, when `from` is at that model's own limit and
 * that limit ends last (the general check finds room, or its limit ends earlier), so the move ends
 * once a check with that model finds room.
 */
export function limitModel(
  histories: Histories,
  from: string,
  now: number,
  view: ModelView | null,
): { model?: string } {
  if (!view) return {};
  const general = accountState(historyOf(histories, from), now);
  if (general.kind !== "limited") return { model: view.model };
  const state = stateFor(histories, from, now, view);
  return state.kind === "limited" && state.until > general.until ? { model: view.model } : {};
}

export type Recommendation =
  | { kind: "pick"; name: string; lastsUntil: number | null }
  | { kind: "none"; firstFree: { name: string; at: number } | null };

/**
 * The account that lasts longest for new agents. Only accounts that may be chosen automatically,
 * whose newest check is fresh and found no error or limit, and whose token is not about to end.
 * An account with room (`hasRoom`, the pill's rule) comes before every other, so none with room is
 * passed over. Within each group, longest means: no window runs out before its reset, else the latest
 * time one runs out; ties go to the lower weekly share, then the lower five-hour share, then the
 * name. With none left: the account at its limit that is free first. With an `order` (`AccountOrder.names`) only its
 * accounts count, and the first of them that may be chosen now is picked, also one running low. `always` counts also
 * where it may not be chosen automatically.
 */
export function recommend(
  accounts: readonly ClaudeAccount[],
  histories: Histories,
  now: number,
  exclude: readonly string[] = [],
  view: ModelView | null = null,
  order: readonly string[] | null = null,
  always: string | null = null,
): Recommendation {
  const places = order === null ? null : new Map(order.map((name, place) => [name, place]));
  const candidates = accounts.filter(
    (a) =>
      (a.name === always || (a.autoSelect && tokenFit(a, now))) &&
      !exclude.includes(a.name) &&
      (places === null || places.has(a.name)),
  );
  const scored: { name: string; room: boolean; lastsUntil: number | null; week: number; fiveHour: number }[] = [];
  let firstFree: { name: string; at: number } | null = null;
  for (const account of candidates) {
    const state = stateFor(histories, account.name, now, view);
    if (state.kind === "limited" && (!firstFree || state.until < firstFree.at)) {
      firstFree = { name: account.name, at: state.until };
    }
    if (state.kind !== "ok") continue;
    scored.push({
      name: account.name,
      room: hasRoom(state),
      lastsUntil: state.lastsUntil,
      week: state.reading.week?.used ?? 0,
      fiveHour: state.reading.fiveHour?.used ?? 0,
    });
  }
  const rank = (t: number | null) => (t === null ? Number.POSITIVE_INFINITY : t);
  scored.sort((a, b) =>
    places !== null
      ? places.get(a.name)! - places.get(b.name)!
      : Number(b.room) - Number(a.room) ||
        rank(b.lastsUntil) - rank(a.lastsUntil) ||
        a.week - b.week ||
        a.fiveHour - b.fiveHour ||
        a.name.localeCompare(b.name),
  );
  const best = scored[0];
  return best ? { kind: "pick", name: best.name, lastsUntil: best.lastsUntil } : { kind: "none", firstFree };
}

/** What a move was made under, so a change of it in the settings ends the move (`stands`). */
export interface MadeUnder {
  /** The order then, its first account at the top; the first alone while the plugin chose. */
  order: readonly string[];
  /** Whether that was an order of the project's own. */
  own: boolean;
  /** Whether the project had an account of its own then, so going back to the account for all ends the move, also the same one. */
  fixed: boolean;
}

/** The account a project was moved to at a limit: its agents get it until that one is full too. */
export interface Place extends MadeUnder {
  account: string;
  /** The account it left. */
  from: string;
  at: number;
}

/**
 * The account one agent alone was moved to. One without `order` was made before there were orders: it holds until the
 * account it left is free again.
 */
export interface Override extends Partial<MadeUnder> {
  account: string;
  from: string;
  /** When `from` is free again. */
  until: number;
  /** When the switch was made. */
  at: number;
  /** The model whose limit `from` was at, when it was that model's own. */
  model?: string;
  /** The agent's project, null for none, so a change for the project ends it too; missing as `order` is. */
  projectId?: string | null;
}

/** Which model an agent is judged for, and the checks made with it; both optional. */
interface ForModel {
  model?: string | null;
  modelChecks?: ModelChecks;
}

/** What says which account an agent has now, beside the checks: the settings' order and the moves made. */
export interface Standing {
  order: AccountOrder;
  /** Where its project was moved to; null: nowhere. */
  place: Place | null;
  /** Where it alone was moved to. */
  override: Override | null;
  /** The accounts it was moved off, each with when. */
  left: Readonly<Record<string, number>>;
}

const madeUnder = ({ first, names, own, fixed }: AccountOrder): MadeUnder => ({
  own,
  fixed,
  order: names ?? (first === null ? [] : [first]),
});

/**
 * Whether a move of a project, or of one agent, still stands: its account is listed, in the order that holds now and
 * still one that may be chosen by itself or the order's first, and neither the first account nor the project's own order
 * was changed since. An account taken off the list is no change.
 */
export function stands(
  move: MadeUnder & { account: string },
  order: AccountOrder,
  accounts: readonly ClaudeAccount[],
): boolean {
  const listed = new Set(accounts.map((a) => a.name));
  const taken = accounts.some((a) => a.name === move.account && (a.autoSelect || a.name === order.first));
  if (!taken || move.own !== order.own) return false;
  if (order.names !== null && !order.names.includes(move.account)) return false;
  const then = move.order.filter((name) => listed.has(name));
  if (order.own) return then.length === order.names!.length && then.every((name, i) => name === order.names![i]);
  // A project's account goes with the account taken off the list; else the project went back to the one for all, or left it.
  if (move.fixed !== order.fixed && (move.order[0] === undefined || listed.has(move.order[0]))) return false;
  // Nothing but that account was known of the order then: the one for all that follows it now is no choice made since.
  if (move.fixed && !order.fixed && move.order.length === 1) return true;
  return (then[0] ?? null) === order.first;
}

/**
 * What a move that `stands` is kept as once the settings changed: made under the order that holds now, so the next change
 * is judged against this one. Null for one that ended.
 */
export function carriedOver(
  move: MadeUnder & { account: string },
  order: AccountOrder,
  accounts: readonly ClaudeAccount[],
): MadeUnder | null {
  return stands(move, order, accounts) ? madeUnder(order) : null;
}

/**
 * The account a project's agents get now: the one it was moved to while that stands, also while no account is active, else
 * its order's first.
 */
export function homeAccount(
  { order, place }: Pick<Standing, "order" | "place">,
  accounts: readonly ClaudeAccount[],
): string | null {
  return place !== null && stands(place, order, accounts) ? place.account : order.first;
}

/** A move off an account at its limit, or off one that is refused (`failed`). */
export interface Move {
  account: string;
  from: string;
  /** When `from` is free again; for one that is refused, which no time ends, when the move was made. */
  until: number;
  at: number;
  /** The account a waiting agent leaves, where that is not `from`: the one it stopped on; null: it goes on with that one. */
  leaves?: string | null;
  /** Why `from` is refused, where that and no limit is why an agent that waited goes on without it (`resumeAccount`). */
  failed?: CheckError;
  /**
   * What moves: the whole `project` (`place`), as its account is at its limit; the one `agent` (`override`), as only its
   * model is, or as the project is elsewhere already; or nothing but the agent back to its project's account (`home`).
   */
  goes: { with: "project"; place: Place } | { with: "agent"; override: Override } | { with: "home" };
}

export type SwitchDecision =
  | { kind: "off" }
  | { kind: "not-limited" }
  | { kind: "switch"; move: Move }
  | { kind: "all-full"; limitedUntil: number; firstFree: { name: string; at: number } | null };

/** Until when an agent moved off an account at `leftAt` is not moved back to it; a time ahead is from before the clock was set back. */
const awayUntil = (leftAt: number, now: number): number | null =>
  leftAt <= now && now - leftAt < SWITCH_COOLDOWN_MS ? leftAt + SWITCH_COOLDOWN_MS : null;

/** The accounts an agent was moved off in the last 30 minutes, each with when it may go back to it. */
const awayFrom = (left: Standing["left"], now: number): { name: string; at: number }[] =>
  Object.entries(left).flatMap(([name, leftAt]) => {
    const at = awayUntil(leftAt, now);
    return at === null ? [] : [{ name, at }];
  });

interface Judged extends ForModel {
  standing: Standing;
  autoSwitch: boolean;
  accounts: readonly ClaudeAccount[];
  histories: Histories;
  now: number;
}

/**
 * Where an agent on `from`, which is at its limit until `until`, goes on: with its project's account where that is
 * another one with room, so agents that stop together move the project once; else with the account `recommend` picks in
 * the project's order. Never with one it was moved off in the last 30 minutes, so it is on each account once in that
 * time. Else the account that can take it first.
 * A waiting agent is judged as one on the account its next open gives it; the one it stopped on (`stoppedOn`) counts beside
 * the others then, as its project's first also where it may not be chosen by itself.
 */
function moveOff(
  from: string,
  until: number,
  input: Judged,
  stoppedOn: string | null = null,
): { move: Move } | { move: null; firstFree: { name: string; at: number } | null } {
  const { standing, accounts, histories, now } = input;
  const { order } = standing;
  const view = viewOf(input.model, input.modelChecks);
  const away = awayFrom(standing.left, now).filter(({ name }) => name !== from);
  const isAway = new Set(away.map(({ name }) => name));
  const home = homeAccount(standing, accounts);
  const always = stoppedOn === order.first ? stoppedOn : null;
  const base = { from, until, at: now };
  const other = home !== null && home !== from ? { name: home, state: stateFor(histories, home, now, view) } : null;
  if (other?.state.kind === "ok" && !isAway.has(other.name))
    return { move: { ...base, account: other.name, goes: { with: "home" } } };
  const pick = recommend(accounts, histories, now, [from, ...isAway], view, order.names, always);
  if (pick.kind === "pick") {
    const { name: account } = pick;
    const under = madeUnder(order);
    if (home !== null && accountState(historyOf(histories, home), now).kind === "limited")
      return {
        move: { ...base, account, goes: { with: "project", place: { account, from: home, at: now, ...under } } },
      };
    // At no limit, `from` is refused or was left lately: no model is why.
    const model = until > now ? limitModel(histories, from, now, view) : {};
    const override = { from, until, at: now, account, ...model, ...under };
    return { move: { ...base, account, goes: { with: "agent", override } } };
  }
  // One it was moved off counts once it may go back there and the account has room, the later of the two.
  const soon = away.flatMap(({ name, at }) => {
    if (name === home) return [];
    const only = accounts.filter((a) => a.name === name);
    const alone = recommend(only, histories, now, [], view, order.names);
    if (alone.kind === "pick") return [{ name, at }];
    return alone.firstFree === null ? [] : [{ name, at: Math.max(at, alone.firstFree.at) }];
  });
  // Its project's account is taken once it is free also where it may not be chosen by itself.
  if (other?.state.kind === "limited" || other?.state.kind === "ok") {
    const back = away.find(({ name }) => name === other.name)?.at ?? now;
    soon.push({ name: other.name, at: other.state.kind === "ok" ? back : Math.max(back, other.state.until) });
  }
  const first = [...soon, ...(pick.firstFree ? [pick.firstFree] : [])].sort((a, b) => a.at - b.at)[0];
  return { move: null, firstFree: first ?? null };
}

/**
 * The account a waiting agent goes on with first, by the checks so far, as `resumeAccount` will decide it: its own, free
 * again at `until`, where that may take it back, or `other`, the first of the rest. None that is free only once the agent
 * waits for the account its next open gives it, of which no check tells when it has room.
 */
function firstToGoOn(
  input: Judged & { from: string },
  until: number,
  other: { name: string; at: number } | null,
): { name: string; at: number } | null {
  const { from, standing, accounts, histories, now } = input;
  const { order, left } = standing;
  const view = viewOf(input.model, input.modelChecks);
  const next = accountNow(input);
  if (next === null) return null;
  const given = from === next || from === homeAccount(standing, accounts);
  const only = accounts.filter(({ name }) => name === from);
  const own = recommend(only, histories, now, [], view, order.names, from === order.first ? from : null);
  const state = stateFor(histories, next, now, view);
  const unseen = state.kind === "unknown" || (state.kind === "error" && refusedFor(state) === null);
  const waitsFrom = unseen ? (awayUntil(left[next] ?? Number.NEGATIVE_INFINITY, now) ?? now) : Number.POSITIVE_INFINITY;
  const free = [
    ...(given || (own.kind === "none" && own.firstFree !== null) ? [{ name: from, at: until }] : []),
    ...(other === null ? [] : [other]),
  ];
  return free.filter(({ at }) => at < waitsFrom).sort((a, b) => a.at - b.at)[0] ?? null;
}

/** Why an account is refused until someone repairs it (`REFUSALS`); null for one that isn't. */
const refusedFor = (state: AccountState): CheckError | null =>
  state.kind === "error" && REFUSALS.has(state.error) ? state.error : null;

/**
 * Whether an agent on `from` that stopped is moved to another account: only with automatic
 * switching on, only when `from` is at its limit, and only as `moveOff` says. Otherwise it says why not, and when an
 * account is free again. With none to go on with it is `all-full`: the agent then waits, which moves nothing.
 */
export function decideSwitch(input: Judged & { from: string }): SwitchDecision {
  const { from, histories, now } = input;
  if (!input.autoSwitch) return { kind: "off" };
  const state = stateFor(histories, from, now, viewOf(input.model, input.modelChecks));
  if (state.kind !== "limited") return { kind: "not-limited" };
  const next = moveOff(from, state.until, input);
  if (next.move !== null) return { kind: "switch", move: next.move };
  return { kind: "all-full", limitedUntil: state.until, firstFree: firstToGoOn(input, state.until, next.firstFree) };
}

/**
 * Whether an agent still keeps the account it alone was moved to. A move made under an order: while that stands
 * (`stands`), as a project's does. One from before there were orders: until the reset it named, while the account it was
 * moved to is listed, and while the account it left is not found with room by a check (for the model of the move, when
 * that was the limit, else for the agent's).
 */
export function overrideHolds(
  override: Override,
  input: ForModel & {
    order: AccountOrder;
    accounts: readonly ClaudeAccount[];
    histories: Histories;
    now: number;
  },
): boolean {
  const { accounts, histories, now } = input;
  if (override.order !== undefined)
    return stands(
      {
        account: override.account,
        order: override.order,
        own: override.own === true,
        fixed: override.fixed === true,
      },
      input.order,
      accounts,
    );
  if (override.until <= now || !accounts.some((a) => a.name === override.account)) return false;
  const view = viewOf(override.model ?? input.model, input.modelChecks);
  return stateFor(histories, override.from, now, view).kind !== "ok";
}

/** The account an agent would get if it opened now, without any move: the one it alone was moved to, else its project's. */
export function accountNow(input: Omit<Judged, "autoSwitch">): string | null {
  const { standing, accounts } = input;
  const { override, order } = standing;
  return override !== null && overrideHolds(override, { ...input, order })
    ? override.account
    : homeAccount(standing, accounts);
}

/**
 * The account an agent gets when it opens (`accountNow`); `endOverride` when a move of its own holds no more. With
 * automatic switching on and that account at its limit for the agent's model, the account it goes on with
 * instead (`moveOff`), with the move that makes it so.
 */
export function accountAtOpen(input: Judged): { account: string | null; move: Move | null; endOverride?: true } {
  const { override, order } = input.standing;
  const ended =
    override !== null && !overrideHolds(override, { ...input, order }) ? { endOverride: true as const } : {};
  const current = accountNow(input);
  if (!current || !input.autoSwitch) return { account: current, move: null, ...ended };
  const state = stateFor(input.histories, current, input.now, viewOf(input.model, input.modelChecks));
  if (state.kind !== "limited") return { account: current, move: null, ...ended };
  const { move } = moveOff(current, state.until, input);
  return move === null ? { account: current, move, ...ended } : { account: move.account, move, ...ended };
}

/** An agent that stopped at its account's limit with no other account free, waiting to go on. */
export interface Waiting {
  projectId: string | null;
  projectName: string | null;
  /** The account it stopped on. */
  from: string;
  since: number;
  /** The agent's model as it stopped, when it has limits of its own to check (`modelOfAgent`). */
  model?: string;
}

/**
 * The account a waiting agent goes on with now, with the move that gives it that account (kept, so
 * the open after it gets it), or null while it has to wait: only with automatic switching
 * on, the account it would get as it opens, once that one has room by a check made after the limit
 * (not merely by a reset that passed). `from` is the account it stopped on.
 * While that account is at its limit or refused (`REFUSALS`), which no time ends, one is chosen for it as for an agent of
 * its project that stops now (`moveOff`): the same order, the same 30 minutes, and its project goes along only where the
 * project's account is at its limit. Where it is one the agent was moved off in the last 30 minutes, as another agent moved
 * the project back there, it goes on with the next one that has room, else it waits until those are over. The account it
 * stopped on is none it was moved off: it was opened there again since.
 */
export function resumeAccount(input: Judged & { from: string }): { account: string; move: Move | null } | null {
  if (!input.autoSwitch) return null;
  const { from, histories, now } = input;
  const left = Object.fromEntries(Object.entries(input.standing.left).filter(([name]) => name !== from));
  const judged = { ...input, standing: { ...input.standing, left } };
  const current = accountNow(judged);
  if (current === null) return null;
  const view = viewOf(input.model, input.modelChecks);
  const state = stateFor(histories, current, now, view);
  const failed = refusedFor(state);
  const away = awayFrom(left, now).some(({ name }) => name === current);
  if (state.kind === "ok" && !away) return { account: current, move: null };
  if (state.kind !== "limited" && failed === null && !away) return null;
  const own = stateFor(histories, from, now, view);
  // One it can't go to yet, though not full or refused: it leaves the account it stopped on, unless that has room again.
  const { move } =
    state.kind === "limited" || failed !== null || own.kind === "ok"
      ? moveOff(current, state.kind === "limited" ? state.until : now, judged, from)
      : moveOff(from, own.kind === "limited" ? own.until : now, judged);
  if (move === null) return null;
  const { account } = move;
  const leaves = account === from ? null : from;
  const more = { ...(leaves === move.from ? {} : { leaves }), ...(failed === null ? {} : { failed }) };
  return { account, move: { ...move, ...more } };
}

/** The window lengths, for Paseo's usage cards. */
export const WINDOW_SECONDS = { fiveHour: FIVE_HOUR_MS / 1000, week: WEEK_MS / 1000 } as const;
