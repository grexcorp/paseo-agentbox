import { randomUUID } from "node:crypto";
import type { PluginHookPayload, PluginHookResult, PluginLaunchWrap } from "@getpaseo/plugin/server";
import { connectAddress, proxyUrlProblem, type Settings } from "../shared/settings";
import { AGENT_INSTRUCTIONS, servicesValue } from "./agent-instructions";
import type { AgentProcess, AgentStarts } from "./agent-starts";
import { APP_GIT, type Boxes, type ProjectFolder } from "./boxes";
import { ACCOUNT_ENV, type ClaudeAccounts, type OpenAccount } from "./claude-accounts";
import type { Connection } from "./connection";
import type { DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import { buildEnv, SERVICES_ENV, withoutConnect, withoutSession } from "./env";
import type { HostLock } from "./host-lock";
import type { HostProfile } from "./host-profile";
import type { Lifetime } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import { listTerminals } from "./open-terminals";
import {
  BUILT_IN_REFUSED,
  OwnStarter,
  TICKET_ENV,
  withClaudeRoute,
  type BuiltInStart,
  type FinishWrap,
} from "./own-starter";
import { runsClaude } from "./paseo-providers";
import type { Granted as VaultGranted, SessionManager, LiveSession, Without } from "./sessions";
import { VaultUnavailableError } from "./sessions";
import type { SetupChecklist } from "./setup-checklist";
import { errorText, RpcError, type PaseoCalls } from "./stop";
import type { NetGuardPaths } from "./net-guard-reader.mjs";
import { isServiceStart, type StartKind } from "./start-env.mjs";

/*
 * The start of an agent, a terminal or a command (S5, "Launch wrap"): the one module that prepares each start of the
 * three launch hooks, in one order. First the setup checklist's gate (`SetupChecklist.gate`); then the own starter's
 * wrap in the box of the start's project (`server/own-starter.ts`), refused when another plugin set a wrap (noted under
 * the project) or Podman is gone since the gate's read (B239): no start goes on without a wrap; then the session
 * (`grant`), and for an agent its Claude account beside it and the instructions for its box; last the wrap of the
 * final variables. The gate and the session count toward one start budget; the wrap and the session end by the hook's
 * own bound. No other server module uses these building blocks (lint rule `invariant/launch-steps`,
 * invariant LW6), so a second start sequence cannot be written beside this one.
 */

/**
 * Why a start that came with another plugin's wrap starts nothing (S5, "Wrap conflict"): shown under the project's row
 * as its last problem. Paseo lets the first plugin that sets a wrap own it, so the vault cannot put its own in front.
 */
export const WRAP_CONFLICT_REASON: LogText = logLine`another plugin starts agents in its own wrapper, so the box can't be used. Turn that plugin off or ask whoever set up this computer.`;

/** What Paseo hears for such a start. */
export const WRAP_CONFLICT: LogText = logLine`Agentbox: ${WRAP_CONFLICT_REASON}`;

/**
 * The purposes of `command.run.before` the plugin knows: a `paseo.json` worktree setup or teardown command, and the port
 * script of `worktree.servicePorts` (Paseo runs it as `[...wrap, command, ...args]`, without a shell). Each gets the
 * same box and session. Paseo may add purposes; in box mode a command with one not listed here starts nothing
 * (`UNKNOWN_PURPOSE`), outside box mode it is started as every command is.
 */
const COMMAND_PURPOSES: ReadonlySet<string> = new Set(["setup", "teardown", "port"]);

/** What Paseo hears for a command whose purpose the plugin does not know. */
export const UNKNOWN_PURPOSE: LogText = logLine`Agentbox: this kind of command is not known to the plugin, so it does not start. Update the plugin.`;

/** The three launch hooks, each a kind of start. */
export type LaunchHook = "agent.open.before" | "terminal.create.before" | "command.run.before";

/** The request of a start of `K`, as Paseo hands it to the hook. */
type LaunchRequest<K extends LaunchHook> = Extract<PluginHookPayload<K>, { request: unknown }>["request"];

/** A workspace as a start needs it: its project (null for a workspace without one) and whether it gets no session. */
export interface LaunchWorkspace {
  projectId: string | null;
  projectName: string | null;
  untrusted: boolean;
}

export interface LaunchesOptions {
  data: DataFolder;
  daemonEnv: NodeJS.ProcessEnv;
  profile: HostProfile;
  boxes: Boxes;
  log: (line: LogText) => void;
  /** Where the neutral start file's starter reads box mode's network guard (`OwnStarterOptions.netGuardPaths`). */
  netGuardPaths?: NetGuardPaths;
  /** The plugin's lifetime: every wait of a start is one of its deadlines. */
  lifetime: Pick<Lifetime, "time" | "wait" | "within">;
  /** Hands on work no start waits for (`Registration.background`). */
  background: (work: () => Promise<void>) => void;
  /** The setup checklist, whose gate each start passes first. */
  checklist: Pick<SetupChecklist, "gate">;
  /** A start's budget (`hookBudgetMs`), ending sooner with `sooner`; the caller releases it. */
  startLimit: (sooner: Deadline) => Deadline;
  hookBudgetMs: number;
  /** The vault's side of a session: the first settings load, the connection launches decide with, and its state. */
  vault: {
    loaded: () => Promise<unknown>;
    current: () => Connection | null;
    lock: HostLock;
    manager: SessionManager;
    caFileFor: (settings: Settings) => Promise<string>;
  };
  /** The workspace's project, as the plugin resolves it (throws `VaultUnavailableError` for one Paseo does not know). */
  workspace: (paseo: PaseoCalls, workspaceId: string) => Promise<LaunchWorkspace>;
  /** Paseo's projects with their folders. */
  projects: (paseo: PaseoCalls) => Promise<ProjectFolder[]>;
  claude: Pick<ClaudeAccounts, "accountForOpen" | "seen">;
  /** The later starts of an open agent's process, which Paseo makes without a hook. */
  agentStarts: Pick<AgentStarts, "serve" | "hold" | "way">;
}

interface Granted {
  env: Record<string, string>;
  session: LiveSession;
}

/** How long after an open its account still is that of the process Paseo starts with it: a box may be made or started first. */
const WITH_OPEN_MS = 60_000;

/** Which load of the plugin answered a chat's open (`Launches.loadedFor`). */
const LOADED_ENV = "AGENTBOX_LOADED";

/** What every start of an agent's process shares (`Launches.openAgent`). */
interface AgentBase {
  wrap: FinishWrap;
  /** The variables a session's are added to. */
  given: Record<string, string>;
  /** The Claude account it was given last, or null for none; never rejects. */
  account: Promise<OpenAccount | null>;
}

/** A git command of the app in its project's box (`Launches.appGit`). */
export interface AppGitStart {
  project: ProjectFolder;
  /** The folder in the box. */
  cwd: string;
  /** The workspace the folder belongs to, or null when it cannot be told: then without a session. */
  workspace: LaunchWorkspace | null;
}

/** Such a command, ready to run: its wrap, its variables and the session it alone has. */
export interface AppGitReady {
  wrap: PluginLaunchWrap;
  env: Record<string, string>;
  /** Null without a session: `workspace` is untrusted or not told, or the project has no services. */
  session: LiveSession | null;
  /** Whether that is because the connection to Infisical is not set up. */
  notSetUp?: true;
  /** Ends the session; every caller calls it, however the command ended. */
  end: () => Promise<void>;
}

/** Prepares every start of the three launch hooks, and the app's git commands. */
export class Launches {
  private readonly starter: OwnStarter;
  /** Another one at each load of the plugin (`loadedFor`). */
  private readonly loaded: string = randomUUID();

  constructor(private readonly options: LaunchesOptions) {
    const { data, daemonEnv, profile, boxes, log, netGuardPaths } = options;
    this.starter = new OwnStarter({
      data,
      daemonEnv,
      profile,
      boxes,
      log,
      ...(netGuardPaths ? { netGuardPaths } : {}),
    });
  }

  /** The starter an earlier version left, made today's (`OwnStarter.renewStarter`). */
  renewStarter(): Promise<void> {
    return this.starter.renewStarter();
  }

  /** Box mode's neutral start file and box (`OwnStarter.keepNeutral`). */
  keepNeutral(): Promise<void> {
    return this.starter.keepNeutral();
  }

  /**
   * The variables a start builds on: never an earlier session's (invariant S12), and in a built-in box without a way to
   * Claude the request brought (invariant OS8).
   */
  private startEnv(given: Record<string, string>, wrap: FinishWrap): Record<string, string> {
    // A command in a built-in box does not inherit the daemon's variables.
    const env = withoutSession(given, wrap.inBox ? {} : this.options.daemonEnv);
    return wrap.inBox ? withClaudeRoute(withoutConnect(env), null) : env;
  }

  /** One line per start: who starts, and with which session, fetched for it or one others have already. */
  private logStart(who: LogText, session: LiveSession | null): void {
    const { log, vault } = this.options;
    if (session) {
      log(
        logLine`${who} starts with session ${outside(session.id)} of project ${outside(session.projectId)} (${session.used ? logLine`reused` : logLine`new`})`,
      );
      session.used = true;
    } else if (vault.current()?.vault) log(logLine`${who} starts without a session`);
  }

  /** One start of `hook` with its request, within the hook's own bound `deadline`: the request Paseo goes on with. */
  prepare<K extends LaunchHook>(
    hook: K,
    request: LaunchRequest<K>,
    paseo: PaseoCalls,
    deadline: Deadline,
  ): Promise<PluginHookResult<K>> {
    const limit = this.options.startLimit(deadline);
    const work =
      hook === "agent.open.before"
        ? this.openAgent(request as LaunchRequest<"agent.open.before">, paseo, deadline, limit)
        : this.startShell(
            hook,
            request as LaunchRequest<"terminal.create.before" | "command.run.before">,
            paseo,
            deadline,
            limit,
          );
    return (work as Promise<PluginHookResult<K>>).finally(() => limit.release());
  }

  /**
   * A git command of the app (server/app-git.ts): the gate and the own starter's wrap as for a worktree command, and a
   * session of its own. Without Infisical it never goes on, whatever `onFailure` says; past `limit` it throws, and a
   * session that still comes is ended here. Throws an `RpcError` with the sentence for the app.
   */
  async appGit(start: AppGitStart, paseo: PaseoCalls, limit: Deadline): Promise<AppGitReady> {
    const { checklist, lifetime, vault } = this.options;
    const late = { reject: () => new VaultUnavailableError(logLine`the command was not ready to start in time`) };
    await checklist.gate(APP_GIT, limit, paseo);
    const wrap = await lifetime.wait(
      this.starter.prepare(APP_GIT, {
        cwd: start.cwd,
        startOf: () => Promise.resolve({ kind: "command", workspace: false }),
        project: () => Promise.resolve(start.project),
        projects: () => this.options.projects(paseo),
      }),
      limit,
      late,
    );
    const { workspace } = start;
    if (workspace === null || workspace.untrusted)
      return { wrap: wrap({}), env: {}, session: null, end: () => Promise.resolve() };
    const granting = (async (): Promise<AppGitReady> => {
      await vault.loaded().catch(() => undefined);
      const lease = await vault.lock.shared(limit.signal(Infinity));
      let session: LiveSession | null = null;
      const end = async () => {
        if (session) await vault.manager.endOnce(session);
      };
      try {
        const current = vault.current();
        if (!current) throw new VaultUnavailableError(logLine`Agent Vault's settings are not loaded`);
        if (!current.vault) return { wrap: wrap({}), env: {}, session: null, notSetUp: true, end };
        const granted = await vault.manager.once(start.project.id, workspace.projectName, lease);
        if (!granted) return { wrap: wrap({}), env: {}, session: null, end };
        session = granted.session;
        const { env } = await this.sessionEnv(granted, {}, true);
        return { wrap: wrap(env), env, session, end };
      } catch (error) {
        await end();
        throw error instanceof RpcError ? error : new VaultUnavailableError(errorText(error));
      } finally {
        lease.release();
      }
    })();
    let over = false;
    granting.then(
      (ready) => (over ? ready.end() : undefined),
      () => undefined,
    );
    try {
      return await lifetime.wait(granting, limit, late);
    } catch (error) {
      over = true;
      throw error;
    }
  }

  /** Throws what a start with a session would, without a proxy to send it to: an agent then gains nothing by another. */
  async proxyReady(): Promise<void> {
    const connection = this.options.vault.current();
    if (connection) await this.proxyCa(connection.settings);
  }

  /** The file of the proxy's CA; throws without a proxy, or the CA it is known to have. */
  private proxyCa(settings: Connection["settings"]): Promise<string> {
    const wrong = settings.proxyUrl ? proxyUrlProblem(settings.proxyUrl) : "";
    if (wrong !== null) {
      throw new VaultUnavailableError(
        wrong === ""
          ? logLine`Set a valid proxy URL in the Agent Vault settings`
          : logLine`Set a valid proxy URL in the Agent Vault settings (${outside(wrong)})`,
      );
    }
    return this.options.vault.caFileFor(settings);
  }

  /** The variables of a start with the session `granted`, on `incoming`; throws without a proxy to send it to. */
  private async sessionEnv(
    { session, connection: { settings } }: VaultGranted,
    incoming: Record<string, string>,
    inBox: boolean,
  ): Promise<ReturnType<typeof buildEnv>> {
    const caFile = await this.proxyCa(settings);
    const address = session.ssh.length > 0 ? connectAddress(settings) : null;
    const built = buildEnv(
      {
        proxyUrl: settings.proxyUrl,
        token: session.token,
        caFile,
        gitUrls: settings.gitUrls,
        generalProxy: settings.generalProxy,
        hostKeys: session.hostKeys,
        connect: address === null ? null : { address, infisicalUrl: settings.infisicalUrl },
      },
      incoming,
      // In a built-in box the command does not inherit the daemon's variables: nothing to build on.
      inBox ? {} : this.options.daemonEnv,
      inBox,
    );
    return { ...built, env: { ...built.env, [SERVICES_ENV]: servicesValue(session.services, session.ssh) } };
  }

  private async openAgent(
    request: LaunchRequest<"agent.open.before">,
    paseo: PaseoCalls,
    deadline: Deadline,
    limit: Deadline,
  ): Promise<PluginHookResult<"agent.open.before">> {
    const { agentStarts, claude, lifetime, log, vault } = this.options;
    const kind = this.agentKind(request.provider);
    /** Every open is wrapped, whatever its reason or purpose; a refused starter throws here, so nothing opens. */
    const wrapped = async (by: Deadline, within: Deadline) => {
      // A new chat has no transcript yet; of each other Paseo reads it once this hook has answered.
      const chat = request.reason === "create" ? undefined : request.purpose === "history" ? "read" : "goesOn";
      const wrap = await this.wrapOf("agent.open.before", by, within, paseo, request, () => kind, chat);
      return { wrap, given: this.startEnv(request.env, wrap) };
    };
    if (request.purpose === "history") {
      const { wrap, given } = await wrapped(deadline, limit);
      if (wrap.chat) await lifetime.wait(wrap.chat.opened, limit, { resolve: false });
      return { ...request, env: given, wrap: wrap(given) };
    }
    const served = agentStarts.serve();
    /** What every start of the agent's process shares, from the first that is not refused: the open, or a later one. */
    let base: AgentBase | null = null;
    const accountNow = (by: Deadline, last: OpenAccount | null = null): Promise<OpenAccount | null> =>
      claude.accountForOpen(paseo, request, by, last).catch((error: unknown) => {
        log(logLine`no Claude account for agent ${outside(request.agentId)}: ${failure(error)}`);
        return last;
      });
    const baseOf = async (by: Deadline, within: Deadline): Promise<AgentBase> =>
      (base ??= { ...(await wrapped(by, within)), account: accountNow(by) });
    /** Until when a start of the process goes with the account of the open: only the one Paseo makes with it. */
    let withOpens = Infinity;
    /** The project's session for a start of the agent's process: now at its open (`what`), or later for `by`. */
    const session = async (
      { given, wrap }: AgentBase,
      what: string,
      within: Deadline,
      by: AgentProcess | null,
    ): Promise<Granted | null> => {
      let without: Without | null = null;
      let over = false;
      const since = vault.manager.revokes;
      const none = (projectId: string) => {
        const of: Without = { id: null, projectId, since };
        if (over) vault.manager.noteWithout(request.agentId, by, of);
        else without = of;
      };
      const granted = await this.grant(paseo, request.workspaceId, given, within, wrap.inBox, by?.gone, none);
      if (by?.gone.aborted) throw new Error("its process is gone");
      this.logStart(logLine`agent ${outside(request.agentId)} (${outside(what)})`, granted?.session ?? null);
      vault.manager.trackAgent(request.agentId, by, granted?.session ?? without);
      over = true;
      return granted;
    };
    // The account's way through the gateway, beside its name.
    const variables = async (
      { account, given, wrap }: AgentBase,
      of: Granted | null,
    ): Promise<Record<string, string>> => {
      const env = of?.env ?? given;
      const opened = await account;
      if (!opened) return env;
      const named = { ...env, [ACCOUNT_ENV]: opened.account };
      return wrap.inBox ? withClaudeRoute(named, opened.route) : named;
    };
    const [opening] = await Promise.allSettled([
      baseOf(deadline, limit).then(async (start) => {
        // The Claude account and the session are decided side by side; neither waits for the other.
        const granted = await session(start, request.reason, limit, null);
        return { start, granted, env: await variables(start, granted) };
      }),
    ]);
    // Paseo starts the process again without this hook: its starter then asks for the variables of that moment. Also
    // after a refused open: once the plugin was loaded again Paseo runs this hook a single time, and a chat whose process
    // has ended it never reloads, so each of its starts would be refused from then on.
    await lifetime.wait(served, deadline, { resolve: undefined });
    const ask = agentStarts.hold({
      agentId: request.agentId,
      startsAgain: (await kind) === "claude",
      variables: async (within, by) => {
        const decided = base !== null;
        const start = await baseOf(within, within);
        // What runs beside the agent's process, or is a program of an agent whose process never starts again, goes with it.
        const main = (await kind) === "claude" && agentStarts.way(request.agentId) === "asks";
        if (decided && main && lifetime.time.now() > withOpens) start.account = accountNow(within, await start.account);
        withOpens = -Infinity;
        return variables(start, await session(start, "its process", within, by));
      },
    });
    withOpens = lifetime.time.now() + WITH_OPEN_MS;
    if (opening.status === "rejected") throw opening.reason;
    const { start, granted, env } = opening.value;
    // The last step before Paseo reads the transcript: another chat's start may have closed the folder since the opening
    // that ran beside the session and the account. Past the budget the chat opens as it is.
    const { chat } = start.wrap;
    if (chat && (await lifetime.wait(chat.opened, limit, { resolve: false })))
      await lifetime.wait(chat.again, limit, { resolve: false });
    // The agent gets the instructions, the same at every open, when its provider applies appended texts.
    const instructions =
      request.capabilities?.appendSystemPrompt === true
        ? {
            appendSystemPrompt: [...(request.appendSystemPrompt ?? []), AGENT_INSTRUCTIONS],
          }
        : {};
    try {
      return {
        ...request,
        env: ask ? { ...env, [TICKET_ENV]: ask.ticket, ...(await this.loadedFor(env, kind)) } : env,
        wrap: start.wrap(env, ask?.socket),
        ...instructions,
      };
    } catch (error) {
      // Nothing opens: this open holds no session.
      vault.manager.untrackAgent(request.agentId, null);
      throw error;
    }
  }

  /**
   * What makes Paseo open a chat with a Claude account anew once the plugin was loaded again: its process may have
   * another account than its open got, which this load can't know. For Paseo alone, no box gets it.
   */
  private async loadedFor(env: Record<string, string>, kind: Promise<StartKind>): Promise<Record<string, string>> {
    return ACCOUNT_ENV in env && (await kind) === "claude" ? { [LOADED_ENV]: this.loaded } : {};
  }

  /**
   * A terminal (also one without a command: the daemon's shell), a worktree's setup or teardown command, or a service's
   * port script.
   */
  private async startShell(
    hook: "terminal.create.before" | "command.run.before",
    request: LaunchRequest<"terminal.create.before" | "command.run.before">,
    paseo: PaseoCalls,
    deadline: Deadline,
    limit: Deadline,
  ): Promise<PluginHookResult<"terminal.create.before" | "command.run.before">> {
    // Every hook hands Paseo's handle to the accounts, so agents that wait across a restart can go on.
    this.options.claude.seen(paseo);
    if (hook === "command.run.before" && this.options.profile.kind !== "host") {
      // A string: the plugin's Paseo types may not list every purpose Paseo sends.
      const purpose: string = (request as LaunchRequest<"command.run.before">).purpose;
      if (!COMMAND_PURPOSES.has(purpose)) {
        this.options.log(
          logLine`${outside(hook)}: purpose ${outside(JSON.stringify(purpose))} is not known, nothing starts`,
        );
        throw new RpcError(UNKNOWN_PURPOSE);
      }
    }
    const kind =
      hook === "command.run.before"
        ? "command"
        : "source" in request && isServiceStart(request.source, request.env)
          ? "service"
          : "terminal";
    const wrap = await this.wrapOf(hook, deadline, limit, paseo, request, () => Promise.resolve(kind));
    const given = this.startEnv(request.env, wrap);
    const { lifetime, vault } = this.options;
    const { terminals } = vault.manager;
    // Asked for before the terminal starts, beside the rest: what it lacks and a later one has is what started since.
    const before =
      hook === "terminal.create.before" && request.workspaceId !== null
        ? listTerminals(paseo, request.workspaceId, terminals, lifetime)
        : null;
    const granted = await this.grant(paseo, request.workspaceId, given, limit, wrap.inBox);
    this.logStart(
      logLine`${"purpose" in request ? logLine`command (${outside(request.purpose)})` : logLine`terminal (${outside(request.source)})`} in workspace ${outside(request.workspaceId ?? "none")}`,
      granted?.session ?? null,
    );
    const env = granted?.env ?? given;
    const wrapped = wrap(env);
    if (before && request.workspaceId !== null) {
      const list = await lifetime.wait(before, limit, { resolve: null });
      vault.manager.trackTerminal(request.workspaceId, granted?.session ?? null, list);
    }
    return { ...request, env, wrap: wrapped };
  }

  /** The kind of an agent's start: Claude Code's own variables go to no other provider. */
  private async agentKind(provider: string): Promise<StartKind> {
    try {
      return (await runsClaude(this.options.daemonEnv, provider)) ? "claude" : "agent";
    } catch (error) {
      this.options.log(logLine`Paseo's config could not be read for ${outside(provider)}: ${failure(error)}`);
      return "agent";
    }
  }

  /**
   * The gate of the setup checklist within the start's budget (`limit`), then the wrap of the start, as a function of
   * the start's final variables: there is always one, or the start is refused, also when Podman went from the PATH since
   * the read the gate kept (`HOST_FACTS_MS`, B239), which the own starter's preparation sees itself. That
   * preparation is held to the hook's own bound (`deadline`); the session then ends by the same bound, so
   * the wrap and the session together stay within it. A preparation that does not end within the bound refuses the start
   * with the bound's sentence (`the check did not end in time`); one that fails otherwise with the own starter's
   * sentences (`BUILT_IN_REFUSED`). `request.wrap` is the wrap an earlier plugin set: such a start is
   * refused (`WRAP_CONFLICT`), noted under the project.
   */
  private async wrapOf(
    hook: LaunchHook,
    deadline: Deadline,
    limit: Deadline,
    paseo: PaseoCalls,
    request: { workspaceId: string | null; cwd: string; wrap?: PluginLaunchWrap | undefined },
    kind: () => Promise<StartKind>,
    chat?: BuiltInStart["chat"],
  ): Promise<FinishWrap> {
    const { checklist, lifetime, log } = this.options;
    await checklist.gate(hook, limit, paseo);
    const bound = <T>(work: Promise<T>) =>
      lifetime.wait(work, deadline, {
        reject: () => new VaultUnavailableError(logLine`the check did not end in time`),
      });
    if (request.wrap !== undefined) {
      log(logLine`${outside(hook)}: another plugin set a wrap, nothing starts`);
      if (request.workspaceId) await this.recordConflict(paseo, request.workspaceId, deadline);
      throw new RpcError(WRAP_CONFLICT);
    }
    const prepared = this.starter.prepare(hook, {
      cwd: request.cwd,
      startOf: async () => ({ kind: await kind(), workspace: Boolean(request.workspaceId) }),
      project: () => this.projectOf(hook, paseo, request.workspaceId),
      projects: () => this.options.projects(paseo),
      chat,
    });
    // Past the bound the start is refused; what the preparation ends with then is no one's to hear.
    prepared.catch(() => undefined);
    try {
      return await bound(prepared);
    } catch (error) {
      // The own starter's sentences, and the bound's own (`the check did not end in time`), go to Paseo as they are.
      if (error instanceof RpcError) throw error;
      log(logLine`${outside(hook)}: nothing starts in a built-in box: ${failure(error)}`);
      throw new RpcError(BUILT_IN_REFUSED.failed);
    }
  }

  /**
   * The workspace's Paseo project with its folder, for a start in a built-in box: null without a workspace, for one
   * Paseo does not know, and for a project Paseo does not list. A workspace without a project (Paseo 0.22) is null
   * outside box mode too; in box mode its start is refused (`BUILT_IN_REFUSED.noProject`), never put in the neutral box.
   */
  private async projectOf(
    hook: LaunchHook,
    paseo: PaseoCalls,
    workspaceId: string | null,
  ): Promise<ProjectFolder | null> {
    if (!workspaceId) return null;
    let projectId: string | null;
    try {
      projectId = (await this.options.workspace(paseo, workspaceId)).projectId;
    } catch (error) {
      if (error instanceof VaultUnavailableError) return null;
      throw error;
    }
    if (projectId === null) {
      if (this.options.profile.kind === "host") return null;
      this.options.log(
        logLine`${outside(hook)}: nothing starts in a built-in box: workspace ${outside(workspaceId)} belongs to no project`,
      );
      throw new RpcError(BUILT_IN_REFUSED.noProject);
    }
    return (await this.options.projects(paseo)).find((p) => p.id === projectId) ?? null;
  }

  /**
   * Notes another plugin's wrap as the last problem of the workspace's project, so the tab shows it under the
   * project's row; within the hook's bound, and without a project known in time nothing is noted.
   */
  private async recordConflict(paseo: PaseoCalls, workspaceId: string, deadline: Deadline): Promise<void> {
    const { lifetime, log, vault } = this.options;
    const ws = await lifetime
      .wait(this.options.workspace(paseo, workspaceId), deadline, { resolve: null })
      .catch((error: unknown) => {
        log(logLine`could not note the wrap conflict for workspace ${outside(workspaceId)}: ${failure(error)}`);
        return null;
      });
    if (ws?.projectId) vault.manager.recordError(ws.projectId, WRAP_CONFLICT_REASON);
  }

  /**
   * The variables a start in `workspaceId` gets, or null to leave it unchanged. Throws only when the host is set to
   * refuse starts without a session. Everything counts toward one start budget, within `sooner`: waiting for the first
   * settings load and for the host lock included.
   */
  private async grant(
    paseo: PaseoCalls,
    workspaceId: string | null,
    incoming: Record<string, string>,
    sooner: Deadline,
    inBox: boolean,
    /** Aborts once the process that asks is gone: then this throws, and says nothing under the project. */
    gone?: AbortSignal,
    /**
     * Told the project when the start goes on without a session it could have had with other services or another answer:
     * once the start went on, where its time was up before the project was known.
     */
    none?: (projectId: string) => void,
  ): Promise<Granted | null> {
    if (!workspaceId) return null;
    const { background, hookBudgetMs, lifetime, log, vault } = this.options;
    const limit = this.options.startLimit(sooner);
    let projectId: string | null = null;
    // Undefined until its workspace is read; null for a start that can never have a session.
    let couldHave: string | null | undefined;
    const without = () => {
      if (couldHave) none?.(couldHave);
      else if (couldHave === undefined && none)
        background(async () => {
          const ws = await this.options.workspace(paseo, workspaceId).catch(() => null);
          if (ws && !ws.untrusted && ws.projectId !== null) none(ws.projectId);
        });
      return null;
    };
    // Set once the settings are loaded; decides what a failure does.
    let entry: Connection | null = null;
    try {
      await lifetime.wait(vault.loaded(), limit, { resolve: undefined }).catch(() => undefined);
      entry = vault.current();
      if (!entry) return without();
      const work = (async () => {
        // Past the budget the start gives up and its lease ends with the limit, so from then on it changes no session
        // state (see `SessionManager.acquire`); a fetch it started keeps a lease of its own.
        const lease = await vault.lock.shared(limit.signal(Infinity));
        try {
          const ws = await this.options.workspace(paseo, workspaceId);
          projectId = ws.projectId;
          // Without a project there is no session to give: the start goes on without one.
          couldHave = ws.untrusted ? null : ws.projectId;
          if (couldHave === null) return null;
          // Not configured: the plugin stays out of the way. The vault cannot change while the lease is held.
          if (!vault.current()?.vault) return null;
          const granted = await vault.manager.acquire(couldHave, ws.projectName, lease);
          if (!granted) return null;
          // From here on, one connection: the one the session goes with.
          const built = await this.sessionEnv(granted, incoming, inBox);
          return { session: granted.session, projectId: couldHave, built };
        } finally {
          lease.release();
        }
      })();
      const result = await lifetime.wait(work, limit, {
        reject: () =>
          new VaultUnavailableError(
            logLine`Agent Vault did not answer within ${outside(Math.round(hookBudgetMs / 1000))} s`,
          ),
      });
      if (!result) return without();
      const { built } = result;
      if (built.warning) vault.manager.recordError(result.projectId, built.warning);
      return { env: built.env, session: result.session };
    } catch (error) {
      if (gone?.aborted) throw error;
      if (projectId) vault.manager.recordError(projectId, errorText(error));
      log(logLine`no session for workspace ${outside(workspaceId)}: ${failure(error)}`);
      if (entry?.settings.onFailure === "block") throw new RpcError(logLine`Agentbox: ${errorText(error)}`);
      return without();
    } finally {
      limit.release();
    }
  }
}
