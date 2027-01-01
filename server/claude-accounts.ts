import { ApplyRetries, SETTINGS_RETRY_MS, type Apply } from "./apply-retries";
import type { UsageAccount, UsageScope } from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import {
  accountAtOpen,
  accountNow,
  accountState,
  carriedOver,
  CHECK_EVERY_MS,
  classify,
  decideSwitch,
  failedCheck,
  getsAnother,
  hasRoom,
  homeAccount,
  limitChecks,
  limitedUntil,
  limitEnded,
  MINUTE,
  modelIdOf,
  modelOfAgent,
  overrideHolds,
  recommend,
  resumeAccount,
  stands,
  stateFor,
  type CheckAnswer,
  type CheckError,
  type Move,
  type Override,
  type Reading,
  type Standing,
  type Waiting,
} from "../shared/claude-model";
import {
  claudeBackRpc,
  claudeCheckRpc,
  claudeReopenRpc,
  claudeStatusRpc,
  PROJECT_NAME_KEPT,
  type ClaudeStatus,
} from "../shared/claude-rpc";
import {
  ACCOUNT_ENV,
  ACCOUNT_NAME,
  accountLabel,
  accountOrder,
  claudeSettingsDefinition,
  DEFAULT_CLAUDE_SETTINGS,
  gatewayRoute,
  gatewayUrlProblem,
  probeUrl,
  type ClaudeSettings,
  type AccountOrder,
} from "../shared/claude-settings";
import { CONTINUE_PROMPT, type HintWay, NO_GATEWAY, notifications } from "../shared/claude-texts";
import { paseoTime } from "../shared/paseo-values";
import { probe as realProbe } from "./claude-probe";
import { ClaudeStore } from "./claude-store";
import { usageReport } from "./claude-usage";
import type { AccountChange } from "./agent-reopen";
import type { DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import type { Registration, Registrar } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import { RpcError, type PaseoCalls, type PluginHost } from "./stop";

/** What the plugin knows about the workspace an agent opens in. */
export interface WorkspaceFacts {
  /** Null for a workspace without a project: its agents get the default account. */
  projectId: string | null;
  projectName: string | null;
  untrusted: boolean;
}

export interface ClaudeDeps {
  /**
   * The plugin's lifetime, where the accounts register to wait for the work handed in, in the stop's write phase; then
   * its clock times every wait, check and bound here, its scheduled checks end with the stop, and once the stop has
   * begun no check, switch or resume starts.
   */
  lifetime: Registrar;
  log: (message: LogText) => void;
  data: DataFolder;
  /** The workspace's project and trust, or null when it cannot be told. */
  workspace: (paseo: PaseoCalls, workspaceId: string) => Promise<WorkspaceFacts | null>;
  /** Told of each turn that ended, before anything else: the plugin's one handler of that end has no time to spare (RB2). */
  turnEnded?: () => void;
  /** Has the agent's next process ask for its account, whatever it does now (`AgentReopener.changeAccount`). */
  changeAccount: (paseo: PaseoCalls, agentId: string, change: AccountChange) => Promise<void>;
  /** The agent a chat's variables are of, by the ticket in them; null for one whose starts cannot ask. */
  agentOf: (env: Readonly<Record<string, string>>) => string | null;
  /** Told of each turn that begins, for the same reason. */
  turnBegan?: (agent: { id: string; workspaceId: string | null }) => void;
  /** Replaces the usage check's request, for tests; `model` is the general check's when not given. */
  probe?: (url: string, signal?: AbortSignal, model?: string) => Promise<CheckAnswer>;
  /**
   * Called after each await of a decision about an agent (`step`), with the step's name: for tests, which
   * change there what the decision read. Nothing by default.
   */
  awaited?: (step: string) => void | Promise<void>;
}

/** The account an agent gets as it opens, and its gateway route by the same settings (null: no valid address). */
export interface OpenAccount {
  account: string;
  route: string | null;
}

/**
 * Whether the account a new chat would get as it opens now has room for it (`roomForStart`). Unknown is an answer of its
 * own, with why: never room, and never a full account.
 */
export type AccountRoom =
  | { answer: "room"; account: string }
  /** At its limit; `until`: when an account it may get is free first. */
  | { answer: "none"; account: string; why: "atLimit"; until: number }
  /** Not at its limit, but without room by the one rule for it (`hasRoom`); no check tells until when. */
  | { answer: "none"; account: string; why: "runningLow" }
  /** The settings were not read, or give the chat no account, or have no gateway address to check it at. */
  | { answer: "unknown"; why: "settings" | "noAccount" | "noGateway" }
  /** Its newest check, or the one with the chat's model, is missing, too old or had no answer in time. */
  | { answer: "unknown"; account: string; why: "notChecked" }
  /** One of the two was answered without the numbers of both limits, as by a page of something on the way. */
  | { answer: "unknown"; account: string; why: "noNumbers" }
  /** The chat's model is no Claude model id (an alias such as `opus`), so its own limit can't be checked. */
  | { answer: "unknown"; account: string; why: "modelNotChecked" }
  | { answer: "unknown"; account: string; why: "checkFailed"; error: CheckError };

/** The parts of an agent's open request this module reads. */
export interface OpenFacts {
  agentId: string;
  workspaceId: string | null;
  provider: string;
  purpose: string;
}

interface AgentRecord {
  /** The account its last start was given. */
  account: string;
  /** The plugin ended the process with that one: the next asks, and what failed as it ended is no failure of the agent. */
  ended?: boolean;
  projectId: string | null;
  projectName: string | null;
}

/**
 * What happened to an agent from outside while the plugin runs, each counted on: a message to it (a turn
 * Paseo starts that is not the plugin's own `Continue.`), a close and an archive. Nothing resets or
 * deletes a count, so a close or an archive followed by an opening and a new turn still shows as a
 * change. One record per agent changed since the start; replaced at each change, never changed.
 */
interface AgentChanges {
  readonly messages: number;
  readonly closes: number;
  readonly archives: number;
}

const NO_CHANGES: AgentChanges = Object.freeze({ messages: 0, closes: 0, archives: 0 });

/**
 * A decision about an agent (to move it, leave it waiting, open it again and tell it to go on), as
 * `decidedNow` made it: the settings it read, what had happened to the agent and its wait then. Only
 * `decidedNow` makes one: a class with a private field, so an object literal or a copy spread from an
 * older decision is no `Decided` to the typecheck, and a source check keeps `new Decided` and any
 * assertion to it out of other code; any other copy (`Object.assign`, `structuredClone`) types as one
 * but lacks the field, which `staleBecause` refuses at run time (`Decided.made`). What acts on a
 * decision (`move`, `wait`, `goOn`) takes one and does nothing once it no longer holds (`staleBecause`).
 */
class Decided {
  /** Only this class's constructor gives a value this field: what holds the rule above. */
  readonly #byDecidedNow = true;
  readonly agentId: string;
  /** The settings the decision read: the object `settings` held, which a change replaces, never changes. */
  readonly settings: ClaudeSettings;
  /** What had happened to the agent, the record itself: any message, close or archive since replaces it. */
  readonly changes: AgentChanges;
  /**
   * The agent's wait as the decision saw it, the record itself (undefined: it did not wait): the one
   * record `wait` and `leave` replace (`ClaudeStore.replaceWaiting`), so a wait written since stays.
   */
  readonly waiting: Waiting | undefined;

  constructor(agentId: string, settings: ClaudeSettings, changes: AgentChanges, waiting: Waiting | undefined) {
    this.agentId = agentId;
    this.settings = settings;
    this.changes = changes;
    this.waiting = waiting;
  }

  /** Whether `value` is one the constructor made, not a copy of one: only those have the private field. */
  static made(value: Decided): boolean {
    return #byDecidedNow in value;
  }
}

/** How long an agent's open waits at most for Paseo to say which model the agent uses. */
const MODEL_LOOKUP_MS = 2_000;

/** How long a warning or hint about one account and one state is not repeated. */
const NOTICE_QUIET_MS = 30 * MINUTE;

/** How long after a known reset a full account is checked again: the reset has surely happened by then. */
export const AFTER_RESET_MS = 30_000;

/** How long opening an agent again, and then telling it to go on, may each take before it counts as failed. */
export const GO_ON_CALL_MS = 10_000;

/**
 * How long a check from the page waits at most for the waiting agents its checks let go on, so its
 * answer shows them; the resumes go on after it. They run one after another, each with a check of its
 * account and with the agent's model, so all of them may take far longer than a request may.
 */
export const CHECK_WAITS_FOR_RESUMES_MS = 5_000;

/**
 * The Claude accounts' shares of the request budget (`HookShare`), and the bounds the handlers answer within
 * (`HookShare.boundMs`). A message's end of a wait waits for the store's first read of its files; the failed
 * turn's checks take up to `MODEL_LOOKUP_MS` and two checks (`PROBE_TIMEOUT_MS` each) before the decision, more only when
 * the gateway address changes meanwhile, and a
 * switch's reopening runs after that. Each handler answers within its bound and hands the rest on as work the
 * stop counts (`answerWithin`), so Paseo is held only for the bound: the share of `agent.turn.after` is kept small,
 * as it and the share of the Switchboard part's handler, registered after it, together fill that hook's request
 * budget, so raising it fails the part's registration at start; see invariant RB2.
 */
const TURN_BEFORE_SHARE_MS = 3_000;
const TURN_BEFORE_BOUND_MS = 1_000;
const TURN_AFTER_SHARE_MS = 5_000;
const TURN_AFTER_BOUND_MS = 3_000;

/**
 * How long an agent's open waits at most for the fresh checks before it, all of them together: of an account whose limit
 * ended, with its model, and of the others it may get once its own is at its limit.
 */
const OPEN_CHECK_WAIT_MS = 5_000;

/**
 * How long an agent's open waits at most for its account, from its start, the read of the settings
 * included; once it has passed, the account is decided with what is known by then, and what the
 * lookups and checks answer later changes nothing of the agent's record. The open hook's share
 * (`LAUNCH_SHARE_MS` in server/plugin.ts) leaves room beyond it.
 */
export const OPEN_ACCOUNT_MS = 12_000;

/** What a step of an open's account decision answers once its time has passed (`OPEN_ACCOUNT_MS`, `OPEN_CHECK_WAIT_MS`). */
const TIME_UP = Symbol("time up");

/** A step of an open's account decision, once its time has passed: `TIME_UP`. */
const OPEN_LATE = { resolve: TIME_UP } as const;

/** Opening an agent again, or telling it to go on, once `GO_ON_CALL_MS` has passed: a failure. */
const GO_ON_LATE = { reject: () => new Error(`Paseo did not answer within ${GO_ON_CALL_MS / 1000} s`) };

const usageInput = z.object({ account: z.string().regex(ACCOUNT_NAME) }).strict();

/**
 * Claude accounts: the account each agent gets (`ACCOUNT_ENV`), the usage checks of every account,
 * Paseo's usage cards, and moving agents off an account at its limit while automatic switching is
 * on. Registers its settings, the turn hook, the usage source and its RPCs; the plugin's open hook
 * asks `accountForOpen`.
 */
export function createClaudeAccounts(host: PluginHost, deps: ClaudeDeps) {
  const { log } = deps;
  const lifetime: Registration = deps.lifetime.own("write", () => stop());
  /** The wall clock's time in ms, on the lifetime's clock: readings, limits and notices are dated with it. */
  const now = (): number => lifetime.time.wall().getTime();
  const probe =
    deps.probe ?? ((url: string, signal?: AbortSignal, model?: string) => realProbe(url, signal, fetch, model));
  const store = new ClaudeStore(deps.data, log, (ms, task) => void lifetime.later(ms, task));
  const handle = host.registerSettings(claudeSettingsDefinition);
  let settings: ClaudeSettings = DEFAULT_CLAUDE_SETTINGS;
  /** Whether saved settings were applied, so `settings` are not the defaults. */
  let applied = false;
  /** Counts the changes of the gateway address, so one that is taken back counts too. */
  let addresses = 0;
  const inFlight = new Map<string, Promise<Reading | null>>();
  const agents = new Map<string, AgentRecord>();
  /**
   * The model each agent uses, as Paseo last said, for agents whose model has limits of its own to
   * check (`modelOfAgent`). Kept while the agent is closed, as it may wait for an account. Memory
   * only: judgments read an agent's model through `modelFor`.
   */
  const agentModels = new Map<string, string>();
  /** Notices sent, by key, with when; so one state of one account is told once in a while. */
  const told = new Map<string, number>();
  let round: Promise<void> | null = null;
  /** The check planned just after each full account's reset: when, and what cancels it. */
  const resetChecks = new Map<string, { at: number; cancel: () => void }>();
  /** Paseo's handle as the latest hook or call, or the plugin's own client, gave it (`seen`), for what a timer starts. */
  let paseoApi: PaseoCalls | null = null;
  let resuming: Promise<void> = Promise.resolve();
  /**
   * What happened to each agent from outside while the plugin runs (`AgentChanges`), so a message, a
   * close or an archive that comes while a decision about it is made is noticed. Never deleted: one
   * small record per agent changed since the start, and a record dropped and made again would look
   * like no change to a decision that saw none.
   */
  const changes = new Map<string, AgentChanges>();
  /** The agents `goOn` tells to go on right now: the turn its message starts is the agent's own, not someone writing. */
  const telling = new Set<string>();
  /** When the agent of a wait was last told to go on, by that wait: Paseo notes the time of a message it refused too. */
  const tried = new WeakMap<Waiting, number>();
  /** The waits of which the log says already that Paseo did not say how their agent is. */
  const saidUnread = new WeakSet<Waiting>();
  /**
   * The agents `goOn` opens again right now, each reopening with the closes Paseo sent meanwhile, held apart
   * until it ends (`reopen`).
   */
  const reopening = new Map<string, Set<{ closes: number }>>();

  const changesOf = (agentId: string): AgentChanges => changes.get(agentId) ?? NO_CHANGES;

  /** Counts one `kind` of change on for `agentId`. */
  function changed(agentId: string, kind: keyof AgentChanges): void {
    const was = changesOf(agentId);
    changes.set(agentId, { ...was, [kind]: was[kind] + 1 });
  }

  /**
   * Holds apart the closes Paseo sends for `agentId` while `goOn` opens it again, until `end`, which counts
   * them as a change unless Paseo refused the reopening: it closes the agent's session first and, when the
   * opening then fails, sends agent.close.after before its error, so that close is the reopening's own. A
   * reopening that succeeds sends none, so a close meanwhile is someone's; one that did not answer in time
   * holds nothing back after `end`.
   */
  function reopen(agentId: string): { end: (refused: boolean) => void; open: () => boolean } {
    const held = { closes: 0 };
    const under = reopening.get(agentId) ?? new Set<{ closes: number }>();
    under.add(held);
    reopening.set(agentId, under);
    return {
      open: () => under.has(held),
      end: (refused) => {
        under.delete(held);
        if (under.size === 0) reopening.delete(agentId);
        if (held.closes > 0 && !refused) changed(agentId, "closes");
      },
    };
  }

  /**
   * A decision about `agentId` from what holds now: its reads take the settings from it, in the same
   * run of code, with no await between.
   */
  function decidedNow(agentId: string): Decided {
    return new Decided(agentId, settings, changesOf(agentId), store.waitingOf(agentId));
  }

  /**
   * Why `decision` no longer holds, or null while it does: it is a copy, not one `decidedNow` made
   * (`Decided.made`), the settings changed since, the agent was
   * archived, closed or written to, or its wait is no longer `waiting` (by default the one the decision
   * saw); for a change to Paseo (`paseo`), also once the stop has begun.
   */
  function staleBecause(decision: Decided, paseo = false, waiting = decision.waiting): string | null {
    if (!Decided.made(decision)) return "the decision was not made by decidedNow";
    if (decision.settings !== settings) return "the Claude accounts settings changed";
    const now = changesOf(decision.agentId);
    if (now.archives !== decision.changes.archives) return "it was archived";
    if (now.closes !== decision.changes.closes) return "it was closed";
    if (now.messages !== decision.changes.messages) return "it got a message";
    if (store.waitingOf(decision.agentId) !== waiting)
      return waiting ? "it no longer waits as it did" : "it was left waiting meanwhile";
    if (paseo && lifetime.begun) return "the plugin is stopping";
    return null;
  }

  /**
   * Records the move of an agent of `projectId` to another account, its project's or its own, unless `decision` no longer
   * holds; whether it did.
   * Once the stop has begun the record still lands (P2): the agent opens on that account next time.
   */
  async function move(decision: Decided, projectId: string | null, made: Move): Promise<boolean> {
    if (staleBecause(decision)) return false;
    await store.addMove(decision.agentId, projectId, made);
    return true;
  }

  /**
   * Records that the agent waits for an account with room, in place of the wait `decision` saw, unless
   * the decision no longer holds; whether it did.
   */
  async function wait(decision: Decided, waiting: Waiting): Promise<boolean> {
    if (staleBecause(decision)) return false;
    return store.replaceWaiting(decision.agentId, decision.waiting, waiting);
  }

  /**
   * Takes the agent off the waiting list: only the wait `decision` saw, so a wait written since (its
   * own new turn stopped at a limit again) stays. Needs no decision that still holds otherwise: what
   * ends a wait here (told to go on, failed to, or ended while the plugin was off) holds whatever changed. Whether it
   * did.
   */
  function leave(decision: Decided): Promise<boolean> {
    return store.replaceWaiting(decision.agentId, decision.waiting, null);
  }

  /**
   * Ends whatever wait the agent has, whichever record it is: only for what ends any wait, a message
   * to the agent and its archive (the lint rule invariant/c12-waiting sees to it). Once the store has read
   * its files, so a message or an archive right after a start ends the wait the file holds. Whether it
   * waited.
   */
  async function endWait(agentId: string): Promise<boolean> {
    await ready;
    return store.replaceWaiting(agentId, store.waitingOf(agentId), null);
  }

  /** Keeps Paseo's handle for work that no hook starts, and goes on with agents that waited for it. */
  function seen(paseo: PaseoCalls): void {
    const first = paseoApi === null;
    paseoApi = paseo;
    if (first) resumeWaiting();
  }

  /** The next read of settings that could not be read. */
  const retries = new ApplyRetries((of) => void applyAndGoOn(of));

  /**
   * Applies the settings as saved. A read that fails leaves the settings applied last in place and sets the next one
   * (C16). A retry and a change give the apply they are `of`, and apply nothing once a change was saved since.
   * Whether it applied them.
   */
  async function applySaved(of?: Apply): Promise<boolean> {
    if (of?.superseded()) return false;
    const applying = retries.begin();
    let state: Awaited<ReturnType<typeof handle.read>>;
    try {
      state = await handle.read();
    } catch (error) {
      // The reads of two changes may overlap: only the last change's counts.
      if (!applying.superseded() && retries.readEnded(true))
        log(
          logLine`could not read the Claude accounts settings, trying again until they can be read: ${failure(error)}`,
        );
      retries.later(lifetime, SETTINGS_RETRY_MS, applying);
      return false;
    }
    if (!applying.superseded()) retries.readEnded(false);
    if (of?.superseded()) return false;
    if (state.status !== "ready") {
      log(logLine`the Claude accounts settings are invalid; fix them in the plugin settings`);
      return false;
    }
    const next = state.values as ClaudeSettings;
    if (next.gatewayUrl !== settings.gatewayUrl) addresses++;
    const before = applied ? settings : null;
    settings = next;
    applied = true;
    // Forgotten now, not only passed over, so a change taken back later does not bring a move back.
    const ended = { projects: new Set<string | null>(), agents: new Set<string>() };
    void store.keepMoves((projectId, move, agentId) => {
      const kept = carriedOver(move, accountOrder(settings, projectId), settings.accounts);
      if (kept === null && agentId === null) ended.projects.add(projectId);
      if (kept === null && agentId !== null) ended.agents.add(agentId);
      return kept;
    });
    // Another first account, or a change that ends a move, is the user's choice: an agent may go at once to the account
    // it gets by it, also where it was moved off it lately.
    const first = (s: ClaudeSettings, projectId: string | null) => accountOrder(s, projectId).first;
    const chosen = agentsOf(
      (projectId) =>
        ended.projects.has(projectId) || (before !== null && first(before, projectId) !== first(settings, projectId)),
    );
    void store.forgetLeft([...chosen, ...ended.agents]);
    // While no address is set, or none that can be asked, there are no other checks: those of the last one stay.
    const { gatewayUrl } = settings;
    const moved = gatewayUrl !== "" && gatewayUrlProblem(gatewayUrl) === null && store.keepGateway(gatewayUrl, now());
    if (moved) forgetResets();
    await store.keepAccounts(settings.accounts.map((a) => a.name));
    // Nothing is known of a new address's accounts, or of an account just listed: neither what to show nor where to move
    // an agent to. The checks at a start are `beginChecks`'s.
    const unasked =
      before === null
        ? []
        : settings.accounts.filter(({ name }) => probeUrl(gatewayUrl, name) && !store.history(name).length);
    if ((moved || unasked.length > 0) && (settings.probe || settings.autoSwitch))
      void (round ?? Promise.resolve()).then(() => {
        if (!lifetime.begun) void (moved ? runRound() : checkEach(unasked));
      });
    return true;
  }
  /** Whether the checks that follow the first settings applied were begun (`beginChecks`). */
  let checksBegun = false;
  const ready: Promise<void> = store
    .load()
    .then(async () => {
      if (await applySaved()) beginChecks();
    })
    .catch((error: unknown) => log(logLine`could not load the Claude accounts settings: ${failure(error)}`));
  /**
   * Applies the settings after a change, or as a retry, and only once they were applied goes on from them: switching on
   * again may let waiting agents go on with an account that has room already.
   */
  async function applyAndGoOn(of?: Apply): Promise<void> {
    await ready;
    if (!(await applySaved(of).catch(() => false))) return;
    beginChecks();
    resumeWaiting();
  }
  const unsubscribe = handle.subscribe(() => {
    retries.changed();
    void applyAndGoOn(retries.begin());
  });

  const known = (name: string) => settings.accounts.some((a) => a.name === name);
  const label = (name: string) => accountLabel(settings, name);

  /** The checks of `account`: the general ones, or those made with `model`. */
  function historyOf(account: string, model: string | null = null): readonly Reading[] {
    return model ? (store.modelChecks()[account]?.[model] ?? []) : store.history(account);
  }

  /** The checks of `account` that told its limit (`limitChecks`): general ones, or those with `model`. */
  function limitHistory(account: string, model: string | null = null): readonly Reading[] {
    return limitChecks(historyOf(account, model));
  }

  /**
   * Whether a fresh check of `account` with `model` that told its limit found room: a check of
   * another request, or one that failed, tells nothing of the model's limit.
   */
  function modelRoom(account: string, model: string): boolean {
    return accountState(limitHistory(account, model), now()).kind === "ok";
  }

  /**
   * What an agent of `projectId` has now, by the settings `s` and the moves made: every judgment of an agent's account
   * starts from it. A move made under an order is judged only with
   * the order of its project. `agentId` is null for a chat there is none of yet: it was moved nowhere.
   */
  function standingOf(s: ClaudeSettings, agentId: string | null, projectId: string | null): Standing {
    return {
      order: accountOrder(s, projectId),
      place: store.place(projectId),
      override: agentId === null ? null : store.override(agentId),
      left: agentId === null ? {} : store.left(agentId),
    };
  }

  /** The agents of the projects `of` names (null: without one): those opened since the start, and those the files name. */
  function agentsOf(of: (projectId: string | null) => boolean): string[] {
    const known: Iterable<[string, { projectId?: string | null }]>[] = [
      agents,
      Object.entries(store.overrides()),
      Object.entries(store.waiting()),
    ];
    const ids = known.flatMap((all) =>
      [...all].filter(([, { projectId }]) => projectId !== undefined && of(projectId)).map(([id]) => id),
    );
    return [...new Set(ids)];
  }

  /** The accounts an agent may be moved to by `order`: those that may be chosen by themselves, and its first. */
  const mayGet = ({ first, names }: AccountOrder): string[] =>
    settings.accounts
      .filter(({ name, autoSelect }) => name === first || (autoSelect && names?.includes(name) !== false))
      .map(({ name }) => name);

  /**
   * Whether the model of an agent's own move still says what the agent uses: for a move made under an order while there is
   * one, for one from before while it holds by the checks now (`overrideHolds`), judged for that model.
   */
  function moveHolds(override: Override): boolean {
    if (override.order !== undefined) return true;
    return overrideHolds(override, {
      order: accountOrder(settings, null),
      accounts: settings.accounts,
      histories: store.histories(),
      modelChecks: store.modelChecks(),
      now: now(),
    });
  }

  /**
   * The model an agent is judged for: the one Paseo last said (`learnModel`), else the one it
   * stopped with while it waits, else the model of its move while that holds. Every judgment of an
   * agent's account reads the model here, so a restart, which forgets what Paseo said, keeps it.
   */
  function modelFor(agentId: string): string | null {
    const known = agentModels.get(agentId) ?? store.waiting()[agentId]?.model;
    if (known) return known;
    const override = store.override(agentId);
    return override?.model && moveHolds(override) ? override.model : null;
  }

  /**
   * The models agents use now whose own limits are checked: open agents', waiting agents' and those
   * of moves that still hold.
   */
  function modelsInUse(): string[] {
    const ids = new Set([...agents.keys(), ...Object.keys(store.waiting())]);
    const moves = Object.values(store.overrides())
      .filter((o) => o.model && moveHolds(o))
      .map((o) => o.model);
    return [...new Set([...[...ids].map(modelFor), ...moves].filter((m): m is string => !!m))];
  }

  /**
   * The newest check of `account`, made now unless one is younger than `maxAgeMs`: the general
   * check, or one with `model` (an agent's, whose own limits only a request for it shows). Checks
   * of one address and model never run side by side. Null when the account or the gateway address
   * is not set. The answer of an address no longer set is dropped; the one set now is checked then, unless someone did
   * since this one began.
   */
  function check(account: string, maxAgeMs = CHECK_EVERY_MS, model: string | null = null): Promise<Reading | null> {
    const url = probeUrl(settings.gatewayUrl, account);
    if (!url || !known(account) || lifetime.begun) return Promise.resolve(null);
    const latest = historyOf(account, model).at(-1);
    // One dated after now is from before this host's clock was set back, and says nothing of its age.
    if (latest && latest.at <= now() && now() - latest.at < maxAgeMs) return Promise.resolve(latest);
    const key = model ? `${url} ${model}` : url;
    const began = now();
    // Every check there is by then was made at the address set now (`keepGateway`).
    const again = (reading: Reading | null) => reading ?? check(account, Math.max(maxAgeMs, now() - began + 1), model);
    const running = inFlight.get(key);
    if (running) return running.then(again);
    const work = (async () => {
      const answer = await probe(url, lifetime.signal, model ?? undefined);
      if (lifetime.begun || !known(account) || probeUrl(settings.gatewayUrl, account) !== url) return null;
      const reading = classify(answer, now());
      if (model) await store.addModelReading(account, model, reading);
      else await store.addReading(account, reading);
      planResetCheck(account, model);
      resumeWaiting();
      return reading;
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, work);
    return work.then(again);
  }

  /** How old a check may be before a round makes it again: not at all once the limit it found has ended. */
  const roundAge = (account: string, model: string | null, maxAgeMs: number) =>
    limitEnded(limitHistory(account, model), now()) ? 0 : maxAgeMs;

  /** Checks `accounts` one after another, each also with the models in use, unless its last check is recent. */
  async function checkEach(accounts: ClaudeSettings["accounts"], maxAgeMs = CHECK_EVERY_MS - MINUTE): Promise<void> {
    for (const account of accounts) {
      for (const model of [null, ...modelsInUse()]) {
        if (lifetime.begun) break;
        // A limit that ended since the last check: its numbers are from before the reset.
        await check(account.name, roundAge(account.name, model, maxAgeMs), model).catch((error: unknown) =>
          log(
            model
              ? logLine`could not check Claude account ${outside(account.name)} with ${outside(model)}: ${failure(error)}`
              : logLine`could not check Claude account ${outside(account.name)}: ${failure(error)}`,
          ),
        );
      }
    }
  }

  /** One round: every account (`checkEach`). */
  function runRound(maxAgeMs = CHECK_EVERY_MS - MINUTE): Promise<void> {
    if (!round) {
      round = (async () => {
        await ready;
        await store.pruneOverrides(now());
        // Every account, also one at its limit: it may have been reset early, and a refusal costs nothing.
        await checkEach(settings.accounts, maxAgeMs);
      })().finally(() => (round = null));
    }
    return round;
  }

  /**
   * Whether an agent waits, to go on by itself, for an account it may get of which the checks tell neither that it has room
   * for it nor until when it is at its limit, as when they failed since the gateway address changed: no check just after a
   * reset is planned then (`planResetCheck`).
   */
  const waitsUnseen = () =>
    settings.autoSwitch &&
    Object.entries(store.waiting()).some(([agentId, { projectId, from }]) => {
      const model = modelFor(agentId);
      const view = model ? { model, checks: store.modelChecks() } : null;
      const standing = standingOf(settings, agentId, projectId);
      const { first, names } = standing.order;
      const own = [homeAccount(standing, settings.accounts), standing.override?.account, from === first ? from : null];
      return settings.accounts.some(({ name, autoSelect }) => {
        if ((!autoSelect || names?.includes(name) === false) && !own.includes(name)) return false;
        const { kind } = stateFor(store.histories(), name, now(), view);
        return kind !== "limited" && (kind !== "ok" || (model !== null && !modelRoom(name, model)));
      });
    });

  lifetime.every(CHECK_EVERY_MS, () => {
    if ((settings.probe || waitsUnseen()) && settings.gatewayUrl) void runRound();
    // Also without a check: one waits out the 30 minutes since its move, or could not be looked at.
    if (Object.keys(store.waiting()).length > 0) resumeWaiting();
  });
  /** Once, after the first settings applied: plans the checks after a reset still to come, and checks every account. */
  function beginChecks(): void {
    if (checksBegun) return;
    checksBegun = true;
    for (const account of settings.accounts) {
      planResetCheck(account.name);
      for (const model of Object.keys(store.modelChecks()[account.name] ?? {})) planResetCheck(account.name, model);
    }
    if (settings.probe && settings.gatewayUrl) void runRound();
  }

  /**
   * Plans one check of `account` just after the reset that ends its limit, so it is known to have
   * room again then and not only at the next round. Checks run while the timed checks are on, or
   * while an agent waits for an account.
   */
  function planResetCheck(account: string, model: string | null = null): void {
    const until = limitedUntil(limitHistory(account, model).at(-1), now());
    const key = model ? `${account} ${model}` : account;
    const planned = resetChecks.get(key);
    if (planned && planned.at === until) return;
    planned?.cancel();
    resetChecks.delete(key);
    if (until === null || lifetime.begun) return;
    const cancel = lifetime.later(until - now() + AFTER_RESET_MS, () => {
      resetChecks.delete(key);
      if (!settings.probe && Object.keys(store.waiting()).length === 0) return;
      if (model && !modelsInUse().includes(model)) return;
      void check(account, 0, model).catch((error: unknown) =>
        log(logLine`could not check Claude account ${outside(account)} after its reset: ${failure(error)}`),
      );
    });
    resetChecks.set(key, { at: until, cancel });
  }

  /** Plans no check after a reset any more: the limits were another gateway's. */
  function forgetResets(): void {
    for (const { cancel } of resetChecks.values()) cancel();
    resetChecks.clear();
  }

  /**
   * The model to check an agent's account with, as Paseo's snapshot of the agent says (see
   * `modelOfAgent`); the one noted before when Paseo does not answer in time.
   */
  async function learnModel(paseo: PaseoCalls, agentId: string): Promise<string | null> {
    const snapshot = await lifetime.within(
      MODEL_LOOKUP_MS,
      // Started inside the promise, so a Paseo without `refresh` only leaves the model unknown.
      Promise.resolve()
        .then(() => paseo.agents.ref(agentId).refresh())
        .then((result) => result?.agent ?? null)
        .catch(() => null),
      { resolve: null },
    );
    if (!snapshot) return modelFor(agentId);
    const model = modelOfAgent(snapshot);
    if (model) agentModels.set(agentId, model);
    else agentModels.delete(agentId);
    return model;
  }

  /**
   * A chat is about to be created with `model` (as Paseo names it), or with null: nothing came of it. Paseo knows a new
   * chat only once its first open is through, so that open finds no model (`learnModel`) but this one.
   */
  function chatToCome(agentId: string, model: string | null): void {
    const checked = modelOfAgent({ model });
    if (checked) agentModels.set(agentId, checked);
    else agentModels.delete(agentId);
  }

  /**
   * What ended the wait `waiting` of an agent without a hook telling this plugin, as it was off then: Paseo's snapshot of
   * the agent says it was archived, or that someone wrote to it since; or Paseo has no such agent. Null when nothing did,
   * `unread` when Paseo does not say in time. A message of the plugin's own that Paseo refused (`tried`) is nobody's
   * writing, though Paseo notes its time too.
   */
  async function endedUnseen(paseo: PaseoCalls, agentId: string, waiting: Waiting): Promise<LogText | "unread" | null> {
    try {
      const late = { reject: () => new Error("not answered in time") };
      const read = await lifetime.within(MODEL_LOOKUP_MS, paseo.agents.ref(agentId).refresh(), late);
      if (!read) return logLine`Paseo no longer has it`;
      if (read.agent.archivedAt) return logLine`it was archived`;
      const written = paseoTime(read.agent.lastUserMessageAt);
      const since = Math.max(waiting.since, tried.get(waiting) ?? 0);
      return written !== null && written > since ? logLine`someone wrote to it` : null;
    } catch {
      return "unread";
    }
  }

  /**
   * `work`, awaited as one step of a decision about an agent: every await of `onTurnFailed`,
   * `resumeWaiting`, `accountForOpen` and `goOn` goes through here (the lint rule invariant/c12-decision
   * sees to it), so a test can change the settings, write to the agent or begin the stop after each
   * (`ClaudeDeps.awaited`).
   */
  async function step<T>(name: string, work: Promise<T>): Promise<T> {
    const result = await work;
    await deps.awaited?.(name);
    return result;
  }

  /**
   * Has the agent of `decision` start with its account now, in a new process, and tells it to go on,
   * checking right before each that the decision still holds, and before telling it also that the
   * stop has not begun. A waiting agent (`decision.waiting`) is taken off the list only once it was
   * told, and only the wait the decision saw (`leave`): a message that fails leaves it waiting here (its
   * caller ends that wait while the decision still holds), and a wait its new turn wrote meanwhile
   * stays. Once the stop is over that write is refused (P3), so the next start finds it waiting and
   * tells it once more. Each of the two calls gets `GO_ON_CALL_MS`, so
   * one Paseo does not answer holds up no resume after it. Answers what happened: done, failed with
   * its error, or nothing done from then on as the decision no longer held.
   */
  async function goOn(
    paseo: PaseoCalls,
    decision: Decided,
  ): Promise<{ kind: "done" } | { kind: "failed"; error: unknown } | { kind: "stale"; why: string }> {
    const agentId = decision.agentId;
    try {
      // Once the stop has begun, Paseo refuses the reload (P1), and the refusal is this call's error.
      let why = staleBecause(decision);
      if (why) return { kind: "stale", why };
      // A close Paseo sends meanwhile is held apart, and is a change unless Paseo refused it (`reopen`).
      const reopened = reopen(agentId);
      let refused = false;
      try {
        const change = deps.changeAccount(paseo, agentId, {
          // One that took too long is told as failed: the agent is left as it is then.
          holds: () => reopened.open() && staleBecause(decision) === null,
          ends: () => endsOn(agentId),
        });
        const watched = change.catch((error: unknown) => {
          refused = true;
          throw error;
        });
        await step("go on: open again", lifetime.within(GO_ON_CALL_MS, watched, GO_ON_LATE));
      } finally {
        reopened.end(refused);
      }
      // Here the stop is asked too, so a message it would refuse (P1) is not tried.
      why = staleBecause(decision, true);
      if (why) return { kind: "stale", why };
      // The turn the message starts is the agent's own, not someone writing to it (`telling`).
      telling.add(agentId);
      try {
        await step(
          "go on: tell",
          lifetime.within(GO_ON_CALL_MS, paseo.agents.ref(agentId).send(CONTINUE_PROMPT), GO_ON_LATE),
        );
      } finally {
        telling.delete(agentId);
        if (decision.waiting) tried.set(decision.waiting, now());
      }
      if (decision.waiting) await step("go on: off the waiting list", leave(decision));
      return { kind: "done" };
    } catch (error) {
      const why = staleBecause(decision);
      return why ? { kind: "stale", why } : { kind: "failed", error };
    }
  }

  /**
   * Goes on with the agents that stopped at a limit with no account free: each one whose account
   * at its next open has room by a check is opened again and told to go on. Runs one at a time,
   * while automatic switching is on; needs Paseo's calls, so it waits after a start until the
   * plugin's own client counts (`PluginHost.whenOwnPaseo`).
   */
  function resumeWaiting(): void {
    resuming = resuming
      .then(async () => {
        await step("resume: settings", ready);
        if (!paseoApi || lifetime.begun) return;
        const paseo = paseoApi;
        for (const agentId of Object.keys(store.waiting())) {
          // Read again for each one: opening an earlier one takes a while, and this one may have
          // been written to or archived meanwhile.
          if (!store.waitingOf(agentId) || lifetime.begun) continue;
          const model = modelFor(agentId);
          // The account it goes on with, by the settings and the wait of one decision; none with switching off.
          const judge = () => {
            const decision = decidedNow(agentId);
            const waiting = decision.waiting;
            if (!waiting) return null;
            const pick = resumeAccount({
              from: waiting.from,
              standing: standingOf(decision.settings, agentId, waiting.projectId),
              autoSwitch: decision.settings.autoSwitch,
              accounts: decision.settings.accounts,
              histories: store.histories(),
              model,
              modelChecks: store.modelChecks(),
              now: now(),
            });
            return pick && { ...pick, decision, waiting };
          };
          let pick = judge();
          if (!pick) continue;
          // Only a recent check shows that the account has room still, and only one with its model that it has room for it,
          // as at an open.
          const name = pick.account;
          await step(
            "resume: check the account",
            Promise.all(
              (model ? [null, model] : [null]).map((of) =>
                check(name, CHECK_EVERY_MS - MINUTE, of).catch((error: unknown) =>
                  log(
                    of
                      ? logLine`could not check Claude account ${outside(name)} with ${outside(of)} before agent ${outside(agentId)} goes on: ${failure(error)}`
                      : logLine`could not check Claude account ${outside(name)} before agent ${outside(agentId)} goes on: ${failure(error)}`,
                  ),
                ),
              ),
            ),
          );
          if (lifetime.begun) continue;
          pick = judge();
          // Another account now: the check that found this one full has the agents that wait looked at once more.
          if (!pick || pick.account !== name || (model && !modelRoom(name, model))) continue;
          const before = pick;
          const ended = await step("resume: look at the agent", endedUnseen(paseo, agentId, before.waiting));
          if (lifetime.begun) continue;
          if (ended === "unread") {
            if (!saidUnread.has(before.waiting))
              log(logLine`agent ${outside(agentId)} keeps waiting for a Claude account: Paseo did not say how it is`);
            saidUnread.add(before.waiting);
            continue;
          }
          if (ended !== null) {
            if (await step("resume: no longer waiting", leave(before.decision)))
              log(logLine`agent ${outside(agentId)} no longer waits for a Claude account: ${ended}`);
            continue;
          }
          // Decided again on what holds after the look.
          pick = judge();
          if (!pick || pick.account !== name || (model && !modelRoom(name, model))) continue;
          const { account, move: made, decision, waiting } = pick;
          // Its move is kept, with its model, so its open after the reload gets the account named here.
          if (made && !(await step("resume: move", move(decision, waiting.projectId, made)))) continue;
          const at = made?.at ?? now();
          const outcome = await step("resume: go on", goOn(paseo, decision));
          // Named with why it doesn't go on there: the account at its limit, or refused. Else it was only left lately.
          const without = made && (made.failed || made.until > made.at) ? made : null;
          // The move holds whatever came of it, so it is in the switch log, with whether the agent was told. Where the
          // account it doesn't go on with was only left lately, or nothing had to be moved, as its project is on this one
          // already, the agent leaves the one it stopped on, or none. With nothing moved, a try after which it waits on
          // has no line, as the one that ends the wait writes it; and none is needed where the agent's last line since it
          // waits names this account: an open made that switch, or the move of an earlier try to go on.
          const left = without?.from ?? waiting.from;
          // A failure ends the wait, and is told, only while the decision holds; otherwise the agent,
          // not told, keeps the wait it has, for the next resume or the next start: the log says which.
          const stale =
            outcome.kind === "stale" ? outcome.why : outcome.kind === "failed" ? staleBecause(decision, true) : null;
          const waitsOn = stale !== null && store.waitingOf(agentId) === waiting;
          const last = store.switches().findLast((event) => event.agentId === agentId && event.at >= waiting.since);
          // The line and the end of the wait in one run of code, so nothing that comes while they are written makes an
          // ended wait go on after all.
          const writes: Promise<unknown>[] = [];
          if (left !== account && (made || (!waitsOn && last?.to !== account)))
            writes.push(
              store.addSwitch({
                at,
                agentId,
                projectName: waiting.projectName,
                from: left,
                to: account,
                reason: "limit",
                ...(made?.failed ? { failed: made.failed } : {}),
                continued: outcome.kind === "done",
              }),
            );
          if (outcome.kind === "failed" && !stale) writes.push(leave(decision));
          await step("resume: record the outcome", Promise.all(writes));
          if (stale) {
            // Asked again: a message or an archive may have ended the wait while the line was written.
            log(
              store.waitingOf(agentId) === waiting
                ? logLine`agent ${outside(agentId)} keeps waiting for a Claude account: ${outside(stale)}`
                : logLine`agent ${outside(agentId)} is not told to go on: ${outside(stale)}`,
            );
            continue;
          }
          if (outcome.kind === "failed") {
            log(
              logLine`agent ${outside(agentId)} could go on with Claude account ${outside(account)} but could not be opened again and told to: ${failure(outcome.error)}`,
            );
            notify(
              `resume:${agentId}:${waiting.since}`,
              without
                ? notifications.moveFailed(label(without.from), label(account), without.failed)
                : notifications.resumeFailed(label(account)),
              agentId,
            );
            continue;
          }
          log(logLine`agent ${outside(agentId)} goes on with Claude account ${outside(account)}`);
          if (without?.failed) {
            notify(
              `resume:${agentId}:${waiting.since}`,
              notifications.resumedElsewhere(label(without.from), label(account), without.failed),
              agentId,
            );
            continue;
          }
          if (without)
            notify(
              `switch:${agentId}:${without.until}`,
              notifications.switched(
                label(without.from),
                label(account),
                without.until,
                without.at,
                staysThere(without),
              ),
              agentId,
            );
          notify(`resume:${agentId}:${waiting.since}`, notifications.resumed(label(account)), agentId);
        }
      })
      .catch((error: unknown) => log(logLine`could not go on with waiting agents: ${failure(error)}`));
  }

  function notify(key: string, text: { title: string; body: string }, agentId?: string): void {
    // Keys name agents and limit times, so the map would only grow: drop what is quiet no more.
    for (const [old, at] of told) if (now() - at >= NOTICE_QUIET_MS) told.delete(old);
    const at = told.get(key);
    if (at !== undefined) return;
    told.set(key, now());
    void host
      .notify({ ...text, key, ...(agentId ? { open: { type: "agent" as const, agentId } } : {}) })
      .catch((error: unknown) => log(logLine`could not send a notification: ${failure(error)}`));
  }

  /** Whether the agent's whole project is on the account of its move, so the notice says that it stays there. */
  const staysThere = (made: Move) => made.goes.with !== "agent";

  /** Notes that no process of the agent runs with its account any more (`AgentRecord.ended`). */
  function endsOn(agentId: string): void {
    const record = agents.get(agentId);
    if (record) agents.set(agentId, { ...record, ended: true });
  }

  /** The account of the agent's process, or the one its next gets once the plugin ended it. */
  const accountOf = (agentId: string, record: AgentRecord): string =>
    (record.ended ? expectedFor(agentId, record) : null) ?? record.account;

  /** The account an agent would get if it opened now, without any switch: for "reopen to change", and for one that waits. */
  function expectedFor(agentId: string, { projectId }: Pick<AgentRecord, "projectId">): string | null {
    return accountNow({
      standing: standingOf(settings, agentId, projectId),
      accounts: settings.accounts,
      histories: store.histories(),
      model: modelFor(agentId),
      modelChecks: store.modelChecks(),
      now: now(),
    });
  }

  /**
   * The account an agent of `projectId` gets as it opens: what is checked before that is decided, and what it is by the
   * checks there are then. The one way to it, for an open and for the question whether a chat has room (`roomForStart`),
   * so the two can't differ. Changes nothing but the checks it makes; `goingTo` ends the log line of one that broke.
   * With `anew` the accounts the agent may open with are checked again as in a round, not only after a limit that ended.
   */
  function openingOf(
    agentId: string | null,
    projectId: string | null,
    model: string | null,
    goingTo: LogText,
    anew = false,
  ) {
    // Checked first, side by side and not for long: an account whose limit ended since its last
    // check, so a start right after the reset gets it rather than another account or a full one;
    // and, for an agent whose model has limits of its own, the accounts it may get, with that model.
    const { override, ...standing } = standingOf(settings, agentId, projectId);
    const near = [...new Set([homeAccount(standing, settings.accounts), override?.account, override?.from])].filter(
      (n): n is string => !!n,
    );
    const maxAge = CHECK_EVERY_MS - MINUTE;
    const asked: Array<[string, number, string | null]> = near
      .filter((name) => anew || limitEnded(store.history(name), now()))
      .map((name) => [name, roundAge(name, null, maxAge), null]);
    const far = settings.autoSwitch ? mayGet(standing.order) : [];
    for (const m of new Set([model, override?.model].filter((x): x is string => !!x))) {
      for (const name of new Set([...near, ...far])) asked.push([name, roundAge(name, m, maxAge), m]);
    }
    /** What the decision goes by at `at`, with the settings `s`. */
    const judged = (s: ClaudeSettings, at: number) => ({
      standing: standingOf(s, agentId, projectId),
      autoSwitch: s.autoSwitch,
      accounts: s.accounts,
      histories: store.histories(),
      model,
      modelChecks: store.modelChecks(),
      now: at,
    });
    const view = () => (model ? { model, checks: store.modelChecks() } : null);
    // At its account's limit it may get each of the others: one whose last check is old, as with the timed checks off,
    // counts as not checked and would be passed over, or be taken though it is full by now.
    const others = (): typeof asked => {
      const { account: own, move } = accountAtOpen(judged(settings, now()));
      const full = move?.from ?? own;
      if (full === null || stateFor(store.histories(), full, now(), view()).kind !== "limited") return [];
      return far
        .filter((name) => name !== full && !asked.some(([before, , m]) => before === name && m === null))
        .map((name) => [name, roundAge(name, null, maxAge), null]);
    };
    const make = (which: typeof asked) =>
      Promise.all(
        which.map(([name, age, m]) =>
          check(name, age, m).catch((error: unknown) =>
            log(
              m
                ? logLine`could not check Claude account ${outside(name)} with ${outside(m)} before ${goingTo}: ${failure(error)}`
                : logLine`could not check Claude account ${outside(name)} before ${goingTo}: ${failure(error)}`,
            ),
          ),
        ),
      );
    /** Makes the checks, all of them together for `OPEN_CHECK_WAIT_MS` at most. */
    async function checks(bound: Deadline): Promise<void> {
      // A limit known by now has them asked side by side with the rest, so none waits for a slow one.
      asked.push(...others());
      const by = lifetime.deadline(Math.min(OPEN_CHECK_WAIT_MS, bound.left()));
      try {
        if (asked.length > 0)
          await step(
            "open: checks",
            lifetime.wait(() => make(asked), by, OPEN_LATE),
          );
        // A limit just found.
        const more = others();
        if (more.length > 0)
          await step(
            "open: check the others",
            lifetime.wait(() => make(more), by, OPEN_LATE),
          );
      } finally {
        by.release();
      }
    }
    return { checks, judged, view, opensWith: (s: ClaudeSettings, at: number) => accountAtOpen(judged(s, at)) };
  }

  /**
   * Whether a chat of `projectId` with `model` (as Paseo names it) has room if it starts now: judged is the account its open
   * would give it, as the open does (`openingOf`). Room on another account doesn't count while that one is not at its limit,
   * as nothing is switched before. `agentId` names the chat where it may be there already, as at a second try: it alone
   * may have been moved.
   *
   * Only asks: moves and notes nothing, logs no switch and tells nobody. Its checks are kept as every check is, and do what
   * one does: an agent that waited for the account goes on. Room needs a fresh answer to the general check and, for a
   * model with limits of its own, to the one with it, both with the numbers of both limits: a check that failed, is late
   * or names no numbers is unknown, and so is a model no check can be made with. An open takes less, as it has to give an
   * account in any case. Answers within `OPEN_ACCOUNT_MS`.
   */
  async function roomForStart(projectId: string, model: string, agentId: string | null = null): Promise<AccountRoom> {
    const bound = lifetime.deadline(OPEN_ACCOUNT_MS);
    try {
      const read = await lifetime.wait(() => ready, bound, OPEN_LATE);
      if (read === TIME_UP || !applied || lifetime.begun) return { answer: "unknown", why: "settings" };
      const checked = modelOfAgent({ model });
      const opening = openingOf(agentId, projectId, checked, logLine`a start is decided`, true);
      await opening.checks(bound);
      // Decided from here on without an await, on one read of the settings, as at an open.
      const [s, at] = [settings, now()];
      const { account } = opening.opensWith(s, at);
      if (!s.providers.includes("claude") || !account) return { answer: "unknown", why: "noAccount" };
      if (!probeUrl(s.gatewayUrl, account)) return { answer: "unknown", why: "noGateway" };
      const state = stateFor(store.histories(), account, at, opening.view());
      if (state.kind === "limited") {
        const decision = decideSwitch({ ...opening.judged(s, at), from: account });
        const first = decision.kind === "all-full" ? decision.firstFree : null;
        return { answer: "none", account, why: "atLimit", until: first?.at ?? state.until };
      }
      if (modelIdOf(model) === null) return { answer: "unknown", account, why: "modelNotChecked" };
      for (const m of new Set([null, checked])) {
        const latest = historyOf(account, m).at(-1);
        const fresh = latest !== undefined && latest.at <= at && at - latest.at < CHECK_EVERY_MS;
        if (!fresh) return { answer: "unknown", account, why: "notChecked" };
        if (latest.kind === "error") return { answer: "unknown", account, why: "checkFailed", error: latest.error };
        // `hasRoom` takes a limit without a number as not used.
        if (!latest.fiveHour || !latest.week) return { answer: "unknown", account, why: "noNumbers" };
      }
      if (state.kind !== "ok") return { answer: "unknown", account, why: "notChecked" };
      return hasRoom(state) ? { answer: "room", account } : { answer: "none", account, why: "runningLow" };
    } finally {
      bound.release();
    }
  }

  /**
   * The account an agent gets as it opens, or null to leave its variables as they are (no
   * account set, another provider, a history view, an untrusted workspace, or a workspace that
   * cannot be told, or settings not read, within `OPEN_ACCOUNT_MS`). Opening while the chosen
   * account is at its limit, with automatic switching on, gives it the account that lasts longest
   * instead. `by` is the open's own bound, which began with it: what the open did before it asked here counts too.
   * Asked again as Paseo starts the agent's process anew, which it does without an open: `last` is what the agent had
   * until then, and stays while the settings cannot be read; while the workspace can't be told, the noted project decides.
   */
  async function accountForOpen(
    paseo: PaseoCalls,
    request: OpenFacts,
    by: Deadline,
    last: OpenAccount | null = null,
  ): Promise<OpenAccount | null> {
    if (request.purpose === "history") return null;
    seen(paseo);
    // Each wait ends once the open's own time is up (`OPEN_ACCOUNT_MS`, a deadline on the lifetime's clock), and the
    // account is decided with what is known then; a lookup or a check not begun by then is not begun at all, so
    // nothing of this open is left to run later.
    const bound = lifetime.deadline(Math.min(OPEN_ACCOUNT_MS, by.left()));
    try {
      const read = await step(
        "open: settings",
        lifetime.wait(() => ready, bound, OPEN_LATE),
      );
      // Not read in time: no account is known but the one it had.
      if (last && (read === TIME_UP || lifetime.begun)) return last;
      if (
        read === TIME_UP ||
        lifetime.begun ||
        !settings.providers.includes(request.provider) ||
        settings.accounts.length === 0
      ) {
        agents.delete(request.agentId);
        return null;
      }
      let facts: WorkspaceFacts | null = null;
      if (request.workspaceId) {
        const { workspaceId } = request;
        const found = await step(
          "open: workspace",
          lifetime.wait(() => deps.workspace(paseo, workspaceId), bound, OPEN_LATE),
        );
        // Not told in time, as when it cannot be told: a later start goes by what its open was told, never by the account
        // alone, as the agent may just have been moved off it.
        const told = found === TIME_UP ? null : found;
        const noted = last === null ? undefined : agents.get(request.agentId);
        if (told?.untrusted || (!told && !noted)) {
          agents.delete(request.agentId);
          return null;
        }
        facts = told
          ? { ...told, projectName: told.projectName?.slice(0, PROJECT_NAME_KEPT) ?? null }
          : { projectId: noted?.projectId ?? null, projectName: noted?.projectName ?? null, untrusted: false };
      }
      const learned = await step(
        "open: model",
        lifetime.wait(() => learnModel(paseo, request.agentId), bound, OPEN_LATE),
      );
      // Not said in time: the one noted before, as when Paseo does not answer.
      const model = learned === TIME_UP ? modelFor(request.agentId) : learned;
      const projectId = facts?.projectId ?? null;
      const opening = openingOf(request.agentId, projectId, model, logLine`agent ${outside(request.agentId)} opens`);
      await step("open: checked", opening.checks(bound));
      // Decided from here on, without an await, on one read of the settings: they may have changed
      // during the lookups and checks.
      const decision = decidedNow(request.agentId);
      const decidedOn = decision.settings;
      if (!decidedOn.providers.includes(request.provider) || decidedOn.accounts.length === 0) {
        agents.delete(request.agentId);
        return null;
      }
      const at = now();
      const { account, move: made, endOverride } = opening.opensWith(decidedOn, at);
      if (endOverride && !made) {
        const ended = store.override(request.agentId);
        void store.setOverride(request.agentId, null);
        // One made under an order ends with a change of the settings, which needs no word.
        if (ended?.order === undefined && ended !== null && ended.until > at)
          log(
            logLine`agent ${outside(request.agentId)} is back on its usual Claude account: the one it was moved off has room again`,
          );
      }
      if (!account) {
        agents.delete(request.agentId);
        return null;
      }
      agents.set(request.agentId, {
        account,
        projectId: facts?.projectId ?? null,
        projectName: facts?.projectName ?? null,
      });
      if (made) {
        const { from } = made;
        void move(decision, projectId, made);
        void store.addSwitch({
          at,
          agentId: request.agentId,
          projectName: facts?.projectName ?? null,
          from,
          to: account,
          reason: "open",
          continued: null,
        });
        log(
          logLine`agent ${outside(request.agentId)} opens with Claude account ${outside(account)}: ${outside(from)} is at its limit`,
        );
        notify(
          `open:${request.agentId}:${made.until}`,
          notifications.switched(label(from), label(account), made.until, at, staysThere(made)),
          request.agentId,
        );
      }
      // Also at a limit found before the failed check: a recent failure is told as without the limit.
      const failed = failedCheck(accountState(store.history(account), at));
      if (failed) {
        notify(
          `warn:${account}:${failed.error}`,
          notifications.openWarning(label(account), failed.error),
          request.agentId,
        );
      }
      return { account, route: gatewayRoute(decidedOn.gatewayUrl, account) };
    } finally {
      bound.release();
    }
  }

  /** The agents whose failed turn is being looked into or gone on from, by how many such works are under way. */
  const deciding = new Map<string, number>();
  async function whileDeciding(agentId: string, work: () => Promise<void>): Promise<void> {
    deciding.set(agentId, (deciding.get(agentId) ?? 0) + 1);
    try {
      await work();
    } finally {
      const left = deciding.get(agentId)! - 1;
      if (left > 0) deciding.set(agentId, left);
      else deciding.delete(agentId);
    }
  }

  /** Whether an address of the gateway is set that accounts can be checked at; null while the settings were not read. */
  const gatewaySet = (): boolean | null =>
    applied ? settings.gatewayUrl !== "" && gatewayUrlProblem(settings.gatewayUrl) === null : null;

  /**
   * Whether this part sees to an agent whose turn failed, so that it is not left to its user yet: it `waits` for an
   * account with room, or this part `decides` whether it goes on, or has it go on right now. Null for any other agent, and
   * for one that waits while nothing would have it go on: automatic switching is off (`resumeAccount`), no account can be
   * checked for room (`gatewaySet`), or there is none it would get (`expectedFor`). While the settings were not read, none
   * of that is known, and it waits.
   */
  const seesTo = (agentId: string): "waits" | "decides" | null => {
    const waiting = store.waitingOf(agentId);
    const goesOn = (by: Waiting) => settings.autoSwitch && gatewaySet() === true && expectedFor(agentId, by) !== null;
    if (waiting && (!applied || goesOn(waiting))) return "waits";
    return deciding.has(agentId) ? "decides" : null;
  };

  /**
   * After a turn that failed: checks the agent's account now. At its limit, with automatic
   * switching on, the agent gets the next account (`decideSwitch`), is opened again with it and told to go on. With none to
   * go on with it waits for one with room.
   * Otherwise a notification says when an account is free. Reads nothing of the turn but whether
   * it failed. The accounts it may move to are checked first, unless their last check is recent, and
   * for an agent whose model has limits of its own also with that model, as at an open: Paseo may name
   * the model only now. A switch's
   * reopening, and what is recorded and told of it, runs as background work the stop counts, so the
   * hook answers once the move is decided.
   */
  async function onTurnFailed(agentId: string, background: boolean, paseo: PaseoCalls): Promise<void> {
    const record = agents.get(agentId);
    if (!record || record.ended || background || lifetime.begun) return;
    const from = record.account;
    const before = changesOf(agentId);
    const model = await step("turn: model", learnModel(paseo, agentId));
    const began = now();
    let judged: number | null = null;
    while (judged !== addresses && !lifetime.begun) {
      // Once more after a change of the address, also one that was taken back, as the checks from before it are gone then
      // (`keepGateway`): each is made at the one set now, unless it was meanwhile.
      const age = judged === null ? 0 : now() - began + 1;
      judged = addresses;
      // A check of its own after the failure, and one with its model, whose own limit the general
      // check does not show; agents that stop at once share them.
      await step("turn: check", Promise.all([check(from, age), model ? check(from, age, model) : null]));
      const view = model ? { model, checks: store.modelChecks() } : null;
      if (!settings.autoSwitch || stateFor(store.histories(), from, now(), view).kind !== "limited") continue;
      // Only a recent check shows whether another account has room, which one may lack after a change of the address or
      // with the timed checks off, and only one with its model whether it has room for it.
      const others = mayGet(accountOrder(settings, record.projectId))
        .filter((name) => name !== from)
        .flatMap((name) => (model ? [null, model] : [null]).map((of) => ({ name, of })));
      await step(
        "turn: check the others",
        Promise.all(
          others.map(({ name, of }) =>
            check(name, roundAge(name, of, CHECK_EVERY_MS - MINUTE), of).catch((error: unknown) =>
              log(
                of
                  ? logLine`could not check Claude account ${outside(name)} with ${outside(of)} after agent ${outside(agentId)} stopped: ${failure(error)}`
                  : logLine`could not check Claude account ${outside(name)} after agent ${outside(agentId)} stopped: ${failure(error)}`,
              ),
            ),
          ),
        ),
      );
    }
    // Decided from here on on one read of the settings. Someone wrote to it, closed or archived it
    // meanwhile: the agent is left alone.
    const decided = decidedNow(agentId);
    if (decided.changes !== before) return;
    const decidedOn = decided.settings;
    const at = now();
    const standing = standingOf(decidedOn, agentId, record.projectId);
    const { override } = standing;
    const forModel = { model, modelChecks: store.modelChecks() };
    const decision = decideSwitch({
      from,
      standing,
      autoSwitch: decidedOn.autoSwitch,
      accounts: decidedOn.accounts,
      histories: store.histories(),
      now: at,
      ...forModel,
    });
    switch (decision.kind) {
      case "not-limited":
        return;
      case "off": {
        const view = model ? { model, checks: forModel.modelChecks } : null;
        const state = stateFor(store.histories(), from, at, view);
        if (state.kind !== "limited") return;
        const { accounts } = decidedOn;
        const { order } = standing;
        const project = homeAccount(standing, accounts);
        const alone =
          override?.account === from &&
          accountNow({ ...forModel, standing, accounts, histories: store.histories(), now: at }) === from;
        // Its next open gives it its project's account, where that is another one: named first, when it has room.
        const reopen =
          project !== null && project !== from && stateFor(store.histories(), project, at, view).kind === "ok";
        const pick = reopen ? null : recommend(accounts, store.histories(), at, [from], view, order.names);
        const other = reopen ? project : pick?.kind === "pick" ? pick.name : null;
        // The first account is chosen already: a project moved off it is put back.
        const back = other !== null && other === order.first && project !== order.first;
        const way: HintWay = reopen
          ? "reopen"
          : back
            ? "back"
            : alone && override.order === undefined
              ? "choose and reopen"
              : "choose";
        // One for all agents on the account with the same model, which decides what other account has room, but one of its
        // own for an agent moved alone, and for a project moved or with an order of its own: they have another way on.
        const whose = alone
          ? `agent:${agentId}`
          : order.own || reopen || project !== order.first
            ? `project:${record.projectId ?? ""}`
            : from;
        notify(
          `hint:${whose}:${model ?? ""}:${state.until}`,
          notifications.hint(label(from), state.until, other === null ? null : { name: label(other), way }, at),
          agentId,
        );
        return;
      }
      case "all-full": {
        const waiting = {
          projectId: record.projectId,
          projectName: record.projectName,
          from,
          since: at,
          ...(model ? { model } : {}),
        };
        if (!(await step("turn: wait", wait(decided, waiting)))) return;
        // Told only while what it says still holds: the agent waits, on the settings it was left waiting by.
        if (staleBecause(decided, false, waiting)) return;
        notify(
          `full:${agentId}:${decision.limitedUntil}`,
          notifications.allFull(
            label(from),
            decision.firstFree && { name: label(decision.firstFree.name), at: decision.firstFree.at },
            at,
          ),
          agentId,
        );
        return;
      }
      case "switch": {
        const { account: to, until } = decision.move;
        if (!(await step("turn: move", move(decided, record.projectId, decision.move)))) return;
        const goesOn = async () => {
          const outcome = await step("turn: go on", goOn(paseo, decided));
          if (outcome.kind === "failed") {
            log(
              logLine`agent ${outside(agentId)} moved to Claude account ${outside(to)} but could not be opened again and told to go on: ${failure(outcome.error)}`,
            );
          }
          if (outcome.kind === "stale") {
            log(
              logLine`agent ${outside(agentId)} moved to Claude account ${outside(to)}; not opened again and told to go on, as ${outside(outcome.why)}`,
            );
          }
          const continued = outcome.kind === "done";
          try {
            await step(
              "turn: record the switch",
              store.addSwitch({
                at,
                agentId,
                projectName: record.projectName,
                from,
                to,
                reason: "limit",
                continued,
              }),
            );
          } catch (error) {
            log(logLine`could not handle the failed turn of agent ${outside(agentId)}: ${failure(error)}`);
            return;
          }
          log(logLine`agent ${outside(agentId)} moved from Claude account ${outside(from)} to ${outside(to)}`);
          // Not when it was not told for the decision no longer held.
          if (outcome.kind === "stale") return;
          notify(
            `switch:${agentId}:${until}`,
            continued
              ? notifications.switched(label(from), label(to), until, at, staysThere(decision.move))
              : notifications.moveFailed(label(from), label(to)),
            agentId,
          );
        };
        lifetime.background(() => whileDeciding(agentId, goesOn));
        return;
      }
    }
  }

  /**
   * Drops an agent that closed: its account and its move. The move is taken off once the store has read
   * its files, so a close right after a start takes off the move the file holds.
   */
  function drop(agentId: string): void {
    agents.delete(agentId);
    void ready.then(() => store.setOverride(agentId, null));
  }

  /** An agent closed: counted as a change, or held apart while it is opened again (`reopen`). */
  function untrack(agentId: string): void {
    const under = reopening.get(agentId);
    if (under) for (const held of under) held.closes += 1;
    else changed(agentId, "closes");
    drop(agentId);
  }

  /** An agent archived: it no longer waits either. */
  function forget(agentId: string): void {
    changed(agentId, "archives");
    drop(agentId);
    agentModels.delete(agentId);
    void endWait(agentId);
  }

  function status(): ClaudeStatus {
    const names = settings.accounts.map((a) => a.name);
    const histories = Object.fromEntries(names.map((n) => [n, [...store.history(n)]]));
    const models = Object.fromEntries(
      names.map((n) => [
        n,
        Object.fromEntries(Object.entries(store.modelChecks()[n] ?? {}).map(([m, list]) => [m, [...list]])),
      ]),
    );
    return {
      histories,
      models,
      agents: [...agents].map(([id, r]) => ({
        id,
        account: accountOf(id, r),
        expected: expectedFor(id, r),
        projectName: r.projectName,
      })),
      switches: [...store.switches()].reverse().slice(0, 20),
      waiting: Object.entries(store.waiting()).map(([agentId, w]) => ({
        agentId,
        projectName: w.projectName,
        from: w.from,
        since: w.since,
      })),
      places: store
        .places()
        .filter(({ projectId, place }) => stands(place, accountOrder(settings, projectId), settings.accounts))
        .map(({ projectId, place }) => ({ projectId, ...place, order: [...place.order] })),
      checking: round !== null || inFlight.size > 0,
      now: now(),
    };
  }

  // So waiting agents go on after a restart without a hook or an app.
  host.whenOwnPaseo(seen);

  // Someone wrote to a waiting agent (or another plugin did, or `goOn` told it to go on): it is no longer left to wait.
  host.addHook(
    "agent.turn.before",
    async ({ agent }, { paseo }) => {
      seen(paseo);
      deps.turnBegan?.(agent);
      const own = telling.has(agent.id);
      if (!own) changed(agent.id, "messages");
      await lifetime.answerWithin(TURN_BEFORE_BOUND_MS, async () => {
        if (!(await endWait(agent.id)) || own) return;
        log(logLine`agent ${outside(agent.id)} got a message; it no longer waits for a Claude account`);
      });
    },
    { budgetMs: TURN_BEFORE_SHARE_MS, boundMs: TURN_BEFORE_BOUND_MS },
  );

  host.addHook(
    "agent.turn.after",
    async ({ agent, outcome }, { paseo }) => {
      seen(paseo);
      deps.turnEnded?.();
      if (outcome.kind !== "failed") return;
      await lifetime.answerWithin(TURN_AFTER_BOUND_MS, () =>
        whileDeciding(agent.id, () => onTurnFailed(agent.id, agent.background, paseo)).catch((error: unknown) =>
          log(logLine`could not handle the failed turn of agent ${outside(agent.id)}: ${failure(error)}`),
        ),
      );
    },
    { budgetMs: TURN_AFTER_SHARE_MS, boundMs: TURN_AFTER_BOUND_MS },
  );

  host.handle(claudeStatusRpc, async (_input, { paseo }) => {
    seen(paseo);
    await ready;
    return status();
  });

  host.handle(claudeCheckRpc, async ({ account }, { paseo }) => {
    seen(paseo);
    await ready;
    const names = account ? [account] : settings.accounts.map((a) => a.name);
    const models = [null, ...modelsInUse()];
    await Promise.all(names.flatMap((name) => models.map((model) => check(name, 0, model))));
    await lifetime.within(CHECK_WAITS_FOR_RESUMES_MS, resuming, { resolve: undefined });
    return status();
  });

  host.handle(claudeReopenRpc, async ({ account }, { paseo }) => {
    seen(paseo);
    await ready;
    const ids = [...agents]
      .filter(([id, r]) => getsAnother({ account: accountOf(id, r), expected: expectedFor(id, r) }))
      .filter(([, r]) => !account || r.account === account)
      .map(([id]) => id);
    let failed = 0;
    await Promise.all(
      ids.map(async (id) => {
        try {
          await deps.changeAccount(paseo, id, { holds: () => true, ends: () => endsOn(id) });
        } catch {
          failed++;
        }
      }),
    );
    return { reopened: ids.length - failed, failed };
  });

  host.handle(claudeBackRpc, async ({ projectId }, { paseo }) => {
    seen(paseo);
    await ready;
    // Its agents may be on accounts of their own, and may get the first one again at once.
    const ids = agentsOf((id) => id === projectId);
    await Promise.all([
      store.keepMoves((id, move) => (id === projectId ? null : move)),
      store.forgetLeft(ids),
      ...ids.map((id) => store.setOverride(id, null)),
    ]);
    // One that waits may have an account with room now.
    resumeWaiting();
    return status();
  });

  host.registerUsageSource({
    id: "claude-accounts",
    label: "Claude account",
    providers: ["claude"],
    input: usageInput,
    cacheTtlMs: CHECK_EVERY_MS,
    async discover(scope: UsageScope): Promise<UsageAccount[]> {
      await ready;
      const entry = (name: string): UsageAccount => ({
        key: `claude-account-${name}`,
        label: label(name),
        input: { account: name },
      });
      if (scope.kind === "global") return settings.accounts.map((a) => entry(a.name));
      // The chat's variables are those of its open, and its process may have another account since.
      const agentId = deps.agentOf(scope.env);
      const record = agentId === null ? undefined : agents.get(agentId);
      const name = agentId === null ? scope.env[ACCOUNT_ENV] : record && accountOf(agentId, record);
      if (!settings.providers.includes(scope.provider) || !name || !known(name)) return [];
      return [entry(name)];
    },
    async fetch(input: unknown) {
      await ready;
      const { account } = usageInput.parse(input);
      const entry = settings.accounts.find((a) => a.name === account);
      if (!entry) throw new RpcError(logLine`Claude account ${outside(account)} is no longer listed`);
      if (!probeUrl(settings.gatewayUrl, account)) return { status: "error" as const, error: NO_GATEWAY };
      await check(account);
      return usageReport(
        entry,
        { active: settings.activeAccount === account, timed: settings.probe },
        store.history(account),
        now(),
        store.modelChecks(),
      );
    },
  });

  /**
   * The accounts' step in the stop's write phase (registered with `ClaudeDeps.lifetime`): waits for the work handed in;
   * the plugin's stop has begun by then, which has ended the timed checks and those planned after a reset
   * (`Registration.every`, `Registration.later`).
   */
  async function stop(): Promise<void> {
    Promise.resolve(unsubscribe()).catch((error: unknown) =>
      log(logLine`could not end the Claude accounts settings subscription: ${failure(error)}`),
    );
    await resuming;
    await store.idle();
  }

  return {
    accountForOpen,
    roomForStart,
    chatToCome,
    seesTo,
    gatewaySet,
    label,
    seen,
    untrack,
    forget,
    idle: () => store.idle(),
    runRound,
    status,
  };
}

export type ClaudeAccounts = ReturnType<typeof createClaudeAccounts>;
export { ACCOUNT_ENV };
