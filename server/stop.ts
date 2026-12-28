import type {
  PluginHookContext,
  PluginHookPayload,
  PluginHookResult,
  PluginHooks,
  PluginNotificationSendInput,
  PluginNotificationSendResult,
  PluginServerContext,
  UsageSourceRegistration,
} from "@getpaseo/plugin/server";
import type { PluginRpcContract, PluginSubscriptionContract } from "@getpaseo/plugin";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import { callerOf, type Caller } from "./caller";
import type { Landing } from "./data-dir";
import { Deadline, DeadlineError, timeRanOut } from "./deadline";
import { InfisicalError } from "./infisical";
import { failure, infisicalFailure, logLine, outside, type LogText } from "./log-text";
import { afterTurn, REAL_CLOCK, type Clock } from "./time";

/**
 * How long the plugin takes at most to answer one request of Paseo: an RPC, a usage read, or one hook
 * with all of the plugin's handlers of it, which Paseo calls one after another in one request. Paseo
 * gives up on a request after 30 s (`REQUEST_TIMEOUT_MS` in `packages/server/src/server/plugins/runtime.ts`
 * as of 0.21.6; the upstream watch follows it) and then calls no handler of that hook it has not called
 * yet; the 5 s left are for Paseo's own way there and back.
 */
export const PASEO_REQUEST_BUDGET_MS = 25_000;

/**
 * How long after the start the plugin's own client (`ownClient`) waits for a first call of Paseo's before it counts
 * without one. Paseo gives it before it knows the plugin's hooks: it takes them in only once every plugin listed before
 * this one has started or failed, and tells the plugin nothing (`publishPlugin` in `plugins/runtime.ts`). An agent the
 * plugin created or opened until then would start without its session and its box. A call of Paseo's shows that it
 * knows them. Without one there is only the time: Paseo gives each plugin 30 s to start.
 */
export const OWN_CLIENT_AFTER_MS = 60_000;

/** A value as it crosses the wire; the SDK's `PluginWireInput`, which its root does not export. */
type Wire<Value> = Value extends Uint8Array ? Uint8Array : Value;

/**
 * An error whose text the client may get: its message is its `text`, a `LogText` made by the builders of
 * server/log-text.ts, so no request, answer or secret reaches it unless a builder put it there. The error an RPC fails
 * with on purpose, and the base of the plugin's own errors whose text an answer shows (`errorText`). An RPC handler
 * that throws anything else answers as `PluginHost.handle` says. It keeps the name `Error`, as the plain errors it
 * replaced had; a subclass with a name of its own sets it.
 */
export class RpcError extends Error {
  constructor(readonly text: LogText) {
    super(text);
  }
}

/**
 * The text of an error the client may get: an `RpcError` by its text, a `DeadlineError` by its fixed text (it cannot
 * be an `RpcError`: this module imports server/deadline.ts), an error from Infisical as `infisicalFailure` gives it
 * (the text `toError` left, without the secrets of its request); `undefined` for anything else. The one place that
 * decides it, for `errorText` and for what an RPC, a hook handler and a usage read give Paseo (`PluginStop.answered`).
 */
const shownText = (error: unknown): LogText | undefined => {
  if (error instanceof RpcError) return error.text;
  if (error instanceof DeadlineError) return timeRanOut();
  if (error instanceof InfisicalError) return infisicalFailure(error);
  return undefined;
};

/**
 * An error as an answer to the client shows it: as `shownText` gives it, anything else by its code or class name
 * (`failure`), never its message.
 */
export const errorText = (error: unknown): LogText => shownText(error) ?? failure(error);

/**
 * What an RPC, a usage read or a hook other than a launch hook gives Paseo when its handler throws an error `shownText`
 * gives no text of; the log line says what failed.
 */
export const RPC_FAILED = logLine`The plugin could not answer; see the plugin log`;

/**
 * What a launch hook (`LaunchHook`) refuses the start with when its handler throws an error `shownText` gives no text
 * of: Paseo shows the user "Plugin agentbox <hook> failed: " and this text, so it is one plain sentence on the start.
 */
export const HOOK_LAUNCH_FAILED = logLine`Agentbox could not get this start ready and held it back; start it again, and if this happens again, see the plugin log.`;

/**
 * The line logged when the handler of an RPC, a hook or a usage read throws an error `shownText` gives no text of: its
 * name, and the error's code or class name, never its message.
 */
export const rpcFailedText = (name: string, error: unknown): LogText =>
  logLine`${outside(name)} failed: ${failure(error)}`;

/**
 * What the plugin answers once its stop has begun, and what a refused call throws: a Paseo change or a
 * notification once the stop has begun, a write once it is over.
 */
export class PluginStoppedError extends RpcError {
  constructor() {
    super(logLine`The plugin stopped`);
    this.name = "PluginStoppedError";
  }
}

/** What an RPC or a usage read answers once its budget (`PASEO_REQUEST_BUDGET_MS`) has run out. */
export class PluginLateError extends RpcError {
  constructor() {
    super(logLine`The plugin did not answer in time`);
    this.name = "PluginLateError";
  }
}

/** What a launch hook answers once the stop has begun, when its share says such a start is refused. */
export class PluginStoppingLaunchError extends RpcError {
  constructor() {
    super(logLine`Agentbox: the plugin is stopping, so this start is held back; start it again.`);
    this.name = "PluginStoppingLaunchError";
  }
}

/**
 * What a launch hook (`LaunchHook`) throws once its share has run out: Paseo then fails the launch and shows
 * the user "Plugin agentbox <hook> failed: " and this message, so it says in one plain sentence what
 * happened and what to do. Its one home.
 */
export class PluginLateLaunchError extends RpcError {
  constructor() {
    super(
      logLine`Agentbox took too long to get this start ready and held it back so it never runs without its secrets; start it again, and if this happens again, check Status in the Agent Vault settings.`,
    );
    this.name = "PluginLateLaunchError";
  }
}

type PaseoApi = PluginHookContext["paseo"];

/**
 * The calls of Paseo's API the plugin makes, each named a read (changes nothing, never refused) or a
 * change (refused once the stop has begun), by the handle they are made on: `agents`, `workspaces`, `projects`,
 * `providers` and `config` of the API, `agent` and `workspace` of `ref(id)`, `agentTimeline` and `agentBackgroundWork`
 * of an agent's `timeline` and `backgroundWork`. A call not listed here cannot be made from plugin code.
 */
export const PASEO_CALLS = {
  agents: { list: "read", create: "change" },
  agent: { refresh: "read", reload: "change", send: "change", setMetadata: "change", archive: "change" },
  agentTimeline: { refetch: "read" },
  agentBackgroundWork: { list: "read" },
  workspace: { refresh: "read", setMetadata: "change", archive: "change" },
  workspaces: { list: "read" },
  projects: { list: "read" },
  providers: { snapshot: "read" },
  config: { get: "read" },
} as const;

type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
type WorkspaceCalls = Pick<ReturnType<PaseoApi["workspaces"]["ref"]>, keyof typeof PASEO_CALLS.workspace>;
type AgentTimelineCalls = Pick<AgentHandle["timeline"], keyof typeof PASEO_CALLS.agentTimeline>;
type AgentBackgroundWorkCalls = Pick<AgentHandle["backgroundWork"], keyof typeof PASEO_CALLS.agentBackgroundWork>;
type AgentCalls = Pick<AgentHandle, keyof typeof PASEO_CALLS.agent> & {
  readonly timeline: AgentTimelineCalls;
  readonly backgroundWork: AgentBackgroundWorkCalls;
};
type WorkspaceListOptions = Omit<NonNullable<Parameters<PaseoApi["workspaces"]["list"]>[0]>, "subscribe">;
type AgentListOptions = Omit<NonNullable<Parameters<PaseoApi["agents"]["list"]>[0]>, "subscribe">;

/** Paseo as the plugin's hooks and RPCs get it: only the calls in `PASEO_CALLS`. */
export interface PaseoCalls {
  workspaces: {
    ref(id: string): WorkspaceCalls;
    /** One page of the workspace list, read once: no subscription. */
    list(options?: WorkspaceListOptions): ReturnType<PaseoApi["workspaces"]["list"]>;
  };
  agents: {
    ref(id: string): AgentCalls;
    /** One page of the agent list, read once: no subscription. */
    list(options?: AgentListOptions): ReturnType<PaseoApi["agents"]["list"]>;
    /** Creates an agent; answers its ID only, never Paseo's handle of it. */
    create(options: Parameters<PaseoApi["agents"]["create"]>[0]): Promise<{ readonly id: string }>;
  };
  projects: Pick<PaseoApi["projects"], keyof typeof PASEO_CALLS.projects>;
  providers: Pick<PaseoApi["providers"], keyof typeof PASEO_CALLS.providers>;
  config: Pick<PaseoApi["config"], keyof typeof PASEO_CALLS.config>;
}

/** What an RPC handler gets beside its input: Paseo's calls, and who made the call. */
export interface RpcContext extends Caller {
  paseo: PaseoCalls;
}

/** What a hook handler gets beside its payload: Paseo's calls, and who caused the hook. */
export interface HookContext extends Caller {
  paseo: PaseoCalls;
  signal: AbortSignal;
  /** The handler's own bound (`HookShare.boundMs`), a deadline started when it was called; the stop measures it. */
  deadline: Deadline;
}

/**
 * Registers an RPC handler, as `PluginServerContext.handle` does for RPCs. The client gets an error's text only from
 * an error `shownText` gives a text of (an `RpcError`, a `DeadlineError`, an error of Infisical); anything else the
 * handler throws answers `RPC_FAILED`, with a log line (`rpcFailedText`).
 */
export type RpcHandle = <I extends ZodType, O extends ZodType>(
  contract: PluginRpcContract<I, O>,
  handler: (input: ZodOutput<I>, context: RpcContext) => Wire<ZodInput<O>> | Promise<Wire<ZodInput<O>>>,
) => void;

/**
 * The hooks whose answer can carry a session: Paseo's SDK lets them answer a request with `env`, the variables
 * a launch gets. Once its share has run out, such a hook refuses the launch rather than leave its request as it
 * is, which would let the launch go on without its session: as before the budget, when Paseo's own time for the
 * request ran out and it failed the launch.
 */
export type LaunchHook = {
  [Name in keyof PluginHooks]: PluginHooks[Name] extends { result: infer Result }
    ? "env" extends keyof Result
      ? Name
      : never
    : never;
}[keyof PluginHooks];

/**
 * The launch hooks by name, for the registration to look up: the type takes exactly the names of `LaunchHook`,
 * so a hook Paseo adds whose answer has `env` fails the typecheck until it is named here.
 */
const LAUNCH_HOOKS: Readonly<Record<LaunchHook, true>> = {
  "agent.create.before": true,
  "agent.open.before": true,
  "terminal.create.before": true,
  "command.run.before": true,
};

/**
 * How far a hook handler's own bound (`HookShare.boundMs`) stays below its share at least: room for a timer that
 * fires late on a busy daemon, and for what runs after the bound (an open's variables, handed back; a log line).
 */
export const HOOK_MARGIN_MS = 2_000;

/**
 * How long past its own bound a hook handler may still run before the stop logs it (`boundPassedText`): room for the
 * timer of a call that ends right at the bound. Far below `HOOK_MARGIN_MS`.
 */
export const BOUND_SLACK_MS = 100;

/** The words of the line the stop logs for a hook handler still running past its own bound; the test harnesses look for them. */
export const BOUND_PASSED = "still runs past its own bound";

/** The one line the stop logs when a handler of `hook` still runs `BOUND_SLACK_MS` after its own bound of `boundMs`. */
export const boundPassedText = (hook: string, boundMs: number): LogText =>
  logLine`a handler of ${outside(hook)} ${outside(BOUND_PASSED)} of ${outside(boundMs)} ms`;

/**
 * A hook handler's share of the request budget, with the handler's own bound within it. Every registration names
 * both: a share left to be what the handlers before it left fell below the handler's own time limit once another
 * handler of the hook came first, and a share named with no bound beside it let a handler's own time limits pass
 * it unnoticed. The Switchboard part takes both from its limits in one place (`hookShares` in
 * `server/switchboard/limits.ts`); the vault's and the Claude accounts' handlers name them with the constants they
 * follow.
 */
export interface HookShare {
  /** How long the handler may take, in ms. */
  budgetMs: number;
  /**
   * The longest the handler awaits before it answers, in ms, by its own time limits (0 when it awaits
   * nothing): named with the constants it follows, so a raised one is checked here. Registering throws
   * unless it and `HOOK_MARGIN_MS` stay within the share, so the handler's own way out (its failure
   * path, a decision with what is known, work handed on) decides before the share runs out.
   */
  boundMs: number;
  /**
   * For a launch hook: whether a start that comes once the stop has begun is refused (`PluginStoppingLaunchError`)
   * rather than let through unchanged; asked at that start. The plugin sets it for every launch hook, so no start runs
   * outside its wrap while the plugin stops.
   */
  closedWhenStopped?: () => boolean;
}

/**
 * Registers a hook handler, as `PluginServerContext.addHook` does, with its share of the request
 * budget: once the share has run out, a launch hook (`LaunchHook`) throws `PluginLateLaunchError`, so Paseo
 * fails the launch, and any other hook gives Paseo `undefined` (the request left as it is); either way
 * the handler runs on as work the stop counts. What the handler throws reaches Paseo as an RPC's error does
 * (`RpcHandle`), with `HOOK_LAUNCH_FAILED` in place of `RPC_FAILED` for a launch hook. Which a hook does follows from its name alone: no
 * registration chooses it. Throws without a share of more than 0 ms, when the shares of one hook's
 * handlers would together pass `PASEO_REQUEST_BUDGET_MS`, and unless the handler's own bound and
 * `HOOK_MARGIN_MS` stay within its share.
 */
export type AddHook = <Name extends keyof PluginHooks>(
  name: Name,
  handler: (payload: PluginHookPayload<Name>, context: HookContext) => Promise<PluginHookResult<Name>>,
  share: HookShare,
) => () => void;

/** The plugin's way to Paseo: what its parts register and call, all of it behind the stop. */
export interface PluginHost {
  handle: RpcHandle;
  /**
   * Serves `contract`, which every connected app holds open: it keeps Paseo's calls as the app brings them, or, where
   * the plugin has its own client, lets that one count (`PluginStop.lastPaseo`). It sends no event.
   */
  seeApps(contract: PluginSubscriptionContract): void;
  /**
   * Calls `told` once, as soon as the plugin's own client counts (`PluginStop.lastPaseo`): what a part needs to go on
   * after a start with no app connected. Never on a Paseo that gives the plugin no client: there a part gets Paseo's
   * calls from its hooks and RPCs alone.
   */
  whenOwnPaseo(told: (paseo: PaseoCalls) => void): void;
  /** Whether the plugin has such a client on this Paseo, counting already or not: known from the start on. */
  readonly ownPaseoComes: boolean;
  addHook: AddHook;
  registerSettings: PluginServerContext["registerSettings"];
  /** Registers a usage source; what its `discover` or `fetch` throws reaches Paseo as an RPC's error does (`RpcHandle`). */
  registerUsageSource(source: UsageSourceRegistration): void;
  notify(input: PluginNotificationSendInput): Promise<PluginNotificationSendResult | undefined>;
}

/** Runs `fire` once `ms` have passed; answers what cancels it. */
export type Timer = (ms: number, fire: () => void) => () => void;

/**
 * Runs `work` as background work, handed on through `handOn` (`Registration.background`), and resolves once it has
 * ended or `boundMs` have passed (timed by `timer`), whichever comes first: how a hook handler whose work may take
 * longer than its share answers within its own bound (`HookShare.boundMs`), the work running on after the answer,
 * counted by the stop. `work` catches its own errors.
 */
export function answerWithin(
  handOn: (work: () => Promise<void>) => void,
  timer: Timer,
  boundMs: number,
  work: () => Promise<void>,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const cancel = timer(boundMs, resolve);
    handOn(async () => {
      try {
        await work();
      } finally {
        cancel();
        resolve();
      }
    });
  });
}

/**
 * The client Paseo gives the plugin for as long as it runs, or null where it gives none (0.22.4, whose SDK types do not
 * have it). The one place that asks. Paseo closes it only at the plugin's stop, after which it calls no handler.
 */
function ownClient(server: PluginServerContext): PaseoApi | null {
  return (server as { paseo?: PaseoApi }).paseo ?? null;
}

/** Counts `promise` in `set` until it settles. */
function track(set: Set<Promise<unknown>>, promise: Promise<unknown>): void {
  const settled = promise.then(
    () => undefined,
    () => undefined,
  );
  set.add(settled);
  void settled.then(() => set.delete(settled));
}

/**
 * The plugin's stop, with its two moments. Once it has begun (`begin`), nothing new starts and
 * nothing changes in Paseo: every RPC and usage read answers `PluginStoppedError` before its handler
 * runs, every hook does nothing, the hooks are taken away, background work sees `begun`, and every
 * Paseo call of the kind "change" and every notification throws `PluginStoppedError` at the moment
 * it would be made, also from an RPC, a hook or background work already under way; reads are not
 * refused. Once it is over (`end`, when the plugin's stop function returns, also after it ran out of
 * time), nothing lands: every write to the data folder (`land`, see `DataFolder`) refuses with
 * `PluginStoppedError`; until then, work under way still writes. Neither relies on Paseo to stop
 * calling, and no caller needs a check of its own: a refused call throws, so its caller's own error
 * path runs.
 *
 * Every request of Paseo is answered within `PASEO_REQUEST_BUDGET_MS`: an RPC or a usage read answers
 * `PluginLateError` once it has run out, a hook handler once its share has (`HookShare`) throws
 * `PluginLateLaunchError` for a launch hook (`LaunchHook`) and answers `undefined` for any other; the work
 * goes on, counted as under way.
 */
export class PluginStop implements Landing {
  private moment: "running" | "begun" | "over" = "running";
  private readonly began = new AbortController();
  /** RPCs, hooks and usage reads under way, and the background work they handed on. */
  private readonly calls = new Set<Promise<unknown>>();
  /** Writes under way. */
  private readonly landings = new Set<Promise<unknown>>();
  private readonly removers: Array<() => void> = [];
  /**
   * Paseo's calls for work that no call of Paseo's brings (the app's git commands, server/app-git.ts): through the
   * plugin's own client once that counts (`ownCounts`), and where Paseo gives none, as the last hook, RPC or connected
   * app (`PluginHost.seeApps`) brought them. Null until then after a start.
   */
  protected lastPaseo: PaseoCalls | null = null;
  /** Paseo's calls through the plugin's own client (`ownClient`), or null where Paseo gives none. */
  private ownPaseo: PaseoCalls | null = null;
  /** Who hears that the own client counts (`PluginHost.whenOwnPaseo`), until it does. */
  private readonly toTell: Array<(paseo: PaseoCalls) => void> = [];
  /** The shares of the request budget given to each hook's handlers so far, together. */
  private readonly hookShares = new Map<string, number>();
  /** What ends the measuring of each hook handler under way (`measured`); the stop's end ends it for all. */
  private readonly measuring = new Set<() => void>();
  /** The clock the stop times on: each request's budget, each hook handler's deadline and its own bound. */
  protected readonly clock: Clock;
  private readonly log: (line: LogText) => void;

  /**
   * `options.clock` times each request's budget, each hook handler's deadline and its own bound, the real clock by
   * default. `options.log` gets the line of a handler still running past its
   * bound (`boundPassedText`); without one, nothing is logged. The plugin makes its stop as its `Lifetime`
   * (`server/lifetime.ts`), which hands in its clock and its log sink.
   */
  constructor(options: { clock?: Clock; log?: (line: LogText) => void } = {}) {
    this.clock = options.clock ?? REAL_CLOCK;
    this.log = options.log ?? (() => undefined);
  }

  get begun(): boolean {
    return this.moment !== "running";
  }

  /** A signal that aborts once the stop has begun; an owner reaches it through its `Registration` (`server/lifetime.ts`). */
  protected get stopSignal(): AbortSignal {
    return this.began.signal;
  }

  /** The one way the plugin registers with and calls Paseo; `server` itself is used nowhere else. */
  host(server: PluginServerContext): PluginHost {
    const stopped = () => Promise.reject(new PluginStoppedError());
    const late = () => Promise.reject(new PluginLateError());
    const lateLaunch = () => Promise.reject(new PluginLateLaunchError());
    const nothing = () => Promise.resolve(undefined);
    const own = ownClient(server);
    if (own !== null) {
      this.ownPaseo = this.paseoCalls(own);
      this.removers.push(this.clock.timer(OWN_CLIENT_AFTER_MS, () => this.ownCounts()));
    }
    return {
      handle: (contract, handler) =>
        server.handle(contract, (input, context) =>
          this.run(
            () =>
              this.answered(
                contract.name,
                () => handler(input, { paseo: this.paseo(context.paseo), ...callerOf(context) }),
                RPC_FAILED,
              ),
            stopped,
            PASEO_REQUEST_BUDGET_MS,
            late,
          ),
        ),
      // Answers nothing at once, which keeps the subscription open, so Paseo makes it anew after a reconnect.
      seeApps: (contract) =>
        server.handle(contract, (_input, context) => {
          this.paseo(context.paseo);
        }),
      whenOwnPaseo: (told) => {
        if (this.ownPaseo !== null && this.lastPaseo !== null) told(this.ownPaseo);
        else this.toTell.push(told);
      },
      ownPaseoComes: own !== null,
      addHook: (name, handler, share) => {
        const given = this.hookShares.get(name) ?? 0;
        // Checked here too: a caller the typecheck does not reach may leave it out.
        const budgetMs: unknown = share?.budgetMs;
        if (typeof budgetMs !== "number" || !(budgetMs > 0))
          throw new Error(`The handler of ${name} has no share of the request budget`);
        if (given + budgetMs > PASEO_REQUEST_BUDGET_MS) {
          throw new Error(
            `The handlers of ${name} would take ${given + budgetMs} ms together, beyond the ${PASEO_REQUEST_BUDGET_MS} ms of a request`,
          );
        }
        if (!(share.boundMs >= 0)) throw new Error(`The handler of ${name} names no bound of its own`);
        if (share.boundMs + HOOK_MARGIN_MS > budgetMs) {
          throw new Error(
            `The handler of ${name} awaits up to ${share.boundMs} ms, which with the margin of ${HOOK_MARGIN_MS} ms passes its share of ${budgetMs} ms`,
          );
        }
        this.hookShares.set(name, given + budgetMs);
        const launch = Object.hasOwn(LAUNCH_HOOKS, name);
        const ranOut = launch ? lateLaunch : nothing;
        const failed = launch ? HOOK_LAUNCH_FAILED : RPC_FAILED;
        const { boundMs } = share;
        const closed = launch ? share.closedWhenStopped : undefined;
        const whenStopped = () => (closed?.() ? Promise.reject(new PluginStoppingLaunchError()) : nothing());
        const remove = server.addHook(name, ((payload: PluginHookPayload<typeof name>, context: PluginHookContext) =>
          this.run(
            () => {
              const deadline = Deadline.start(boundMs, this.clock);
              return this.answered(
                name,
                () =>
                  this.measured(
                    name,
                    boundMs,
                    this.clock,
                    deadline,
                    handler(payload, {
                      paseo: this.paseo(context.paseo),
                      ...callerOf(context),
                      signal: context.signal,
                      deadline,
                    }),
                  ),
                failed,
              );
            },
            whenStopped,
            budgetMs,
            ranOut,
          )) as Parameters<typeof server.addHook<typeof name>>[1]);
        this.removers.push(remove);
        return remove;
      },
      // Paseo serves the settings documents itself; once the stop has begun, a write of one starts
      // no work of the plugin.
      registerSettings: (definition) => {
        const settings = server.registerSettings(definition);
        return {
          read: () => settings.read(),
          subscribe: (listener) => settings.subscribe((state) => (this.begun ? undefined : listener(state))),
        };
      },
      registerUsageSource: (source) =>
        server.registerUsageSource?.({
          ...source,
          discover: (scope) =>
            this.run(
              () => this.answered(`${source.id}.discover`, () => source.discover(scope), RPC_FAILED),
              stopped,
              PASEO_REQUEST_BUDGET_MS,
              late,
            ),
          fetch: (input) =>
            this.run(
              () => this.answered(`${source.id}.fetch`, () => source.fetch(input), RPC_FAILED),
              stopped,
              PASEO_REQUEST_BUDGET_MS,
              late,
            ),
        }),
      notify: async (input) => {
        this.refuseOnceBegun();
        return server.notifications?.send(input);
      },
    };
  }

  /** The stop has begun: nothing new starts. */
  begin(): void {
    if (this.begun) return;
    this.moment = "begun";
    this.began.abort();
    for (const remove of this.removers.splice(0)) remove();
  }

  /** Resolves once every RPC, hook and usage read under way has ended, with the background work they handed on. */
  async idle(): Promise<void> {
    // Work under way may hand on more while the stop waits.
    while (this.calls.size > 0) await Promise.all([...this.calls]);
  }

  /**
   * Runs `work`, which an RPC, a hook or a timer hands on so as to answer first, and counts it as under way (`idle`). An
   * owner hands work on through its `Registration` (`server/lifetime.ts`), never through the stop itself.
   */
  protected handOn(work: () => Promise<void>): void {
    let running: Promise<void>;
    try {
      running = work();
    } catch (error) {
      running = Promise.reject(error);
    }
    track(this.calls, running);
  }

  /**
   * The stop is over: nothing lands from now on. Resolves once the writes under way have ended,
   * so none lands after the stop returned; each is a few file operations.
   */
  async end(): Promise<void> {
    this.begin();
    this.moment = "over";
    // A handler still under way once the stop is over is measured no longer: nothing of it lands any more.
    for (const ended of [...this.measuring]) ended();
    await Promise.all([...this.landings]);
  }

  land<T>(write: () => Promise<T>): Promise<T> {
    if (this.moment === "over") return Promise.reject(new PluginStoppedError());
    const landing = write();
    track(this.landings, landing);
    return landing;
  }

  /**
   * Throws `PluginStoppedError` once the stop has begun: a Paseo change or a notification is refused
   * then, never left to do nothing, so a caller cannot take it for done (an agent reloaded, a run
   * archived) and `undefined` from `notify` keeps meaning only that Paseo has no notifications.
   */
  private refuseOnceBegun(): void {
    if (this.begun) throw new PluginStoppedError();
  }

  /**
   * `running`, a handler of `hook` with its own bound of `boundMs`, measured on `clock`: once it still runs `BOUND_SLACK_MS` after
   * its bound, the stop logs `boundPassedText` once, so a bound only stated, never kept, shows (the test harnesses fail a
   * test that logs it). The handler's `deadline` is let go once it has ended, or once the stop is over.
   */
  private measured<T>(
    hook: string,
    boundMs: number,
    clock: Clock,
    deadline: Deadline,
    running: Promise<T>,
  ): Promise<T> {
    // Looked at once what was due by then has run (`afterTurn`): a timer that ends the handler at its bound and the
    // measuring one may fire in one turn of the loop (a clock moved on by a test), and the handler then ends just after.
    const cancel = clock.timer(boundMs + BOUND_SLACK_MS, () =>
      afterTurn(() => {
        if (!this.measuring.delete(ended)) return;
        const line = boundPassedText(hook, boundMs);
        this.log(line);
      }),
    );
    const ended = () => {
      this.measuring.delete(ended);
      cancel();
      deadline.release();
    };
    this.measuring.add(ended);
    running.then(ended, ended);
    return running;
  }

  /**
   * What `work`, the RPC, hook handler or usage read `name`, answers, or the `RpcError` it fails with; another error
   * `shownText` gives a text of becomes an `RpcError` of that text, and anything else it throws, also before it
   * returns, is logged (`rpcFailedText`) and becomes an `RpcError` of `failed`, so Paseo gets no text a builder of
   * server/log-text.ts did not make.
   */
  private async answered<T>(name: string, work: () => T | Promise<T>, failed: LogText): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof RpcError) throw error;
      const text = shownText(error);
      if (text !== undefined) throw new RpcError(text);
      this.log(rpcFailedText(name, error));
      throw new RpcError(failed);
    }
  }

  /**
   * Runs `work` unless the stop has begun (then `stopped`), and counts it as under way until it
   * settles; answers what it answers, or `late` once `budgetMs` have passed.
   */
  private run<T>(
    work: () => T | Promise<T>,
    stopped: () => Promise<T>,
    budgetMs: number,
    late: () => Promise<T>,
  ): Promise<T> {
    if (this.begun) return stopped();
    let result: Promise<T>;
    try {
      result = Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error);
    }
    track(this.calls, result);
    let cancel = () => {};
    const ranOut = new Promise<T>((resolve, reject) => {
      cancel = this.clock.timer(budgetMs, () => void late().then(resolve, reject));
    });
    return Promise.race([result, ranOut]).finally(() => cancel());
  }

  /**
   * The one place that decides which of Paseo's clients counts, for a handler Paseo calls with `api` and for the work
   * after it: the plugin's own where Paseo gives one, and only otherwise `api`. A Paseo that gives one closes the `api`
   * of an app's call as the call ends, while the plugin's work may go on. So an app's call acts with the plugin's
   * rights, as with every `api` of 0.22.4, not with the app's: Paseo asks for `daemon.manage` before it calls an RPC.
   */
  private paseo(api: PaseoApi): PaseoCalls {
    if (this.ownPaseo === null) return (this.lastPaseo = this.paseoCalls(api));
    this.ownCounts();
    return this.ownPaseo;
  }

  /** From now on the own client counts, as Paseo knows the plugin's hooks (`OWN_CLIENT_AFTER_MS`); not once stopping. */
  private ownCounts(): void {
    if (this.ownPaseo === null || this.lastPaseo !== null || this.begun) return;
    this.lastPaseo = this.ownPaseo;
    for (const told of this.toTell.splice(0)) told(this.ownPaseo);
  }

  /**
   * `api` with only the calls in `PASEO_CALLS`; each call named a change there refuses once the stop
   * has begun, so a change added to `PASEO_CALLS` is refused without a change here.
   */
  private paseoCalls(api: PaseoApi): PaseoCalls {
    const wrap = (handle: object, calls: Record<string, "read" | "change">) =>
      Object.fromEntries(
        Object.entries(calls).map(([name, kind]) => [
          name,
          async (...args: unknown[]) => {
            if (kind === "change") this.refuseOnceBegun();
            return (handle as Record<string, (...a: unknown[]) => unknown>)[name]!(...args);
          },
        ]),
      );
    const agents = wrap(api.agents, PASEO_CALLS.agents) as Pick<PaseoApi["agents"], "list" | "create">;
    const workspaces = wrap(api.workspaces, PASEO_CALLS.workspaces) as Pick<PaseoApi["workspaces"], "list">;
    return {
      workspaces: {
        ref: (id) => wrap(api.workspaces.ref(id), PASEO_CALLS.workspace) as unknown as WorkspaceCalls,
        list: (options) => workspaces.list(options),
      },
      agents: {
        ref: (id) => {
          const handle = api.agents.ref(id);
          return {
            ...(wrap(handle, PASEO_CALLS.agent) as unknown as Pick<AgentHandle, keyof typeof PASEO_CALLS.agent>),
            timeline: wrap(handle.timeline, PASEO_CALLS.agentTimeline) as unknown as AgentTimelineCalls,
            backgroundWork: wrap(
              handle.backgroundWork,
              PASEO_CALLS.agentBackgroundWork,
            ) as unknown as AgentBackgroundWorkCalls,
          };
        },
        list: (options) => agents.list(options),
        // Paseo answers with its handle of the agent, which reaches every call; only the ID is passed on.
        create: async (options) => ({ id: (await agents.create(options)).id }),
      },
      projects: wrap(api.projects, PASEO_CALLS.projects) as unknown as PaseoCalls["projects"],
      providers: wrap(api.providers, PASEO_CALLS.providers) as unknown as PaseoCalls["providers"],
      config: wrap(api.config, PASEO_CALLS.config) as unknown as PaseoCalls["config"],
    };
  }
}
