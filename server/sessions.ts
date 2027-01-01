import { createHash } from "node:crypto";
import type { Registration } from "./lifetime";
import { infisicalFailure, logLine, outside, type LogText } from "./log-text";
import { describeConflict, findConflicts, hostKeys } from "../shared/hosts";
import { LOG_LINE_MAX } from "../shared/one-line";
import type { ProjectStatus, ProjectStatusAnswer } from "../shared/rpc";
import {
  describeLeftOut,
  entryLabel,
  expandEntries,
  isBundleEntry,
  MAX_SESSION_SERVICES,
  stillAssigned,
} from "../shared/assignment";
import { assignedServices } from "../shared/settings";
import type { AgentProcess } from "./agent-starts";
import { OpenTerminals, type TerminalList } from "./open-terminals";
import type { Connection, Vault } from "./connection";
import { SerialQueue, type Lease } from "./host-lock";
import type { SessionAnswer } from "./proxy-session";
import { errorText, RpcError } from "./stop";
import {
  CONNECTION_REPLACED,
  InfisicalError,
  LIST_LIMIT,
  type CreatedSession,
  type InfisicalClient,
} from "./infisical";

export type VaultApi = Pick<InfisicalClient, "createSession" | "revokeSession" | "listOwnActiveSessions"> & {
  /** Called when the connection is replaced: the client then no longer logs in again. */
  retire?(): void;
};

/** A session for a launch, with the connection whose settings the launch uses along with it. */
export interface Granted {
  session: LiveSession;
  connection: Connection;
}

/**
 * A session this plugin holds. The token lives only here, in memory. It records what was fetched,
 * not the assignment it was fetched for: whether a session still fits is decided from the
 * project's assignment and the catalog as they are when the decision is made.
 */
export interface LiveSession {
  id: string;
  token: string;
  projectId: string;
  /** The services asked for (what the assignment reached when it was fetched), sorted. */
  minted: string[];
  /** What the session carries, sorted; Infisical may have given fewer than `minted`. */
  services: string[];
  /** `host:port` keys the session's services cover, sorted. */
  hostKeys: string[];
  /** Those of `services` that are SSH servers, sorted. */
  ssh: string[];
  createdAt: number;
  /** When the plugin stops using it: Infisical's expiry or the lifetime from the request, the earlier. */
  expiresAt: number | null;
  /** Until when Infisical may accept it: its own expiry, which can be later. Revoking needs a call until then. */
  activeUntil: number | null;
  revoked: boolean;
  /** When the proxy was last asked about it (`confirm`), at first its creation: a new session needs no question. */
  askedAt: number;
  /** A start got it already, for the log line of the next. */
  used: boolean;
  /** Another was fetched in its place on request (`replace`): its agents change over, though it is still valid. */
  replaced: boolean;
  /**
   * Fetched while the proxy refused the project's last one (`ProjectState.refused`), and not accepted yet: refused too,
   * it tells that all are.
   */
  afterRefusal: boolean;
  /** The log said that it expired. */
  saidExpired: boolean;
  /** The connection that created the session; only it can revoke the session. */
  api: VaultApi;
}

/** Asks the proxy of `connection` whether it accepts `session` (server/proxy-session.ts). */
export type AskProxy = (session: LiveSession, connection: Connection, signal: AbortSignal) => Promise<SessionAnswer>;

/** Why a session ended early, and whether its agents stay without one until someone reopens them. */
interface Ended {
  reason: string;
  /** Someone took the access away in the panel (*Revoke*): nothing gives it back by itself. */
  byHand: boolean;
}

/** An agent to open again by itself (`SessionManager.agentsToReopen`). */
export interface AgentToReopen {
  projectId: string;
  agentId: string;
  /** Why its session no longer serves it. */
  why: string;
  /** Its session still works and lacks services added since: it changes over only to one that has them. */
  added: boolean;
}

interface ProjectState {
  current: LiveSession | null;
  sessions: Map<string, LiveSession>;
  /**
   * Decisions and fetches of this project, one at a time: a launch that needs a session, a
   * renewal, a panel revoke, and the revocations after an assignment or catalog change. Each reads
   * the connection when its turn comes, so a change queues behind everything decided with what it
   * replaces.
   */
  queue: SerialQueue;
  /** A renewal is queued or running. */
  renewing: boolean;
  /**
   * Assignment changes of this project whose turn has not come yet. Until it comes, a launch does
   * not take a session that lacks exactly what the assignment now reaches, as the change may
   * revoke it; it waits for its turn instead.
   */
  changes: number;
  /**
   * What the assignment reached at its last change, until a session is fetched after it, which has all of it: a launch
   * waits for that session while the current one lacks some of these; it is not revoked for it. What Infisical grants
   * only later, as to a whole bundle, is not waited for.
   */
  due: readonly string[];
  /**
   * The proxy refused a session of the project and accepted none since. When it refuses one fetched after that
   * (`LiveSession.afterRefusal`), that one is kept for `REFUSED_AGAIN_MS`: a new one would be refused too (the proxy
   * belongs to another Agent Vault project), and each fetch would reopen the agents again.
   */
  refused: boolean;
  /** The project's name at its last launch, for the session agents are reopened with (`agentsBehind`). */
  projectName: string | null;
  lastError: { message: LogText; at: number } | null;
  /**
   * What the last fetch found dropped and in conflict, for the panel while the catalog of the
   * connection in use is not known; only for the connection it was found with.
   */
  found: { api: VaultApi; dropped: string[]; conflicts: string[] } | null;
  /**
   * The sessions each agent runs with: that of each of its processes, and under null that of its open, until a process
   * asked for its own (server/agent-starts.ts). One that asks for nothing runs with that of the open. Null for a start
   * that got none, as the project had no services then or none could be fetched.
   */
  agents: Map<string, Map<AgentProcess | null, string | null>>;
  /**
   * The agents that go on with a process from before the plugin was loaded (server/agent-reopen.ts), whose session ended
   * with its stop. Paseo opens each anew by itself once nothing holds it back, so nothing here does.
   */
  older: Set<string>;
  /**
   * Why each session that ended early ended, for "restart needed", kept while agents or terminals
   * still refer to it. A session that is not here ended by expiring.
   */
  ended: Map<string, Ended>;
}

export const SESSION_LABEL_MAX = 128;
const METADATA_VALUE_MAX = 1020;
const CATALOG_MAX_AGE_MS = 60_000;
const MINT_TIMEOUT_MS = 15_000;
/** How long a start waits for the proxy's word on its session; without one it goes on with the session. */
const ASK_MS = 2_000;
/**
 * A start asks the proxy about a session unless it was asked, or the session made, this short a time ago. Longer than
 * the 5 seconds the proxy remembers a refusal, which can also meet a session made a moment ago.
 */
export const ASK_AT_START_MS = 10_000;
/** How often the proxy is asked about sessions in use while nothing starts. */
export const ASK_IN_USE_MS = 5 * 60_000;
/** How long the proxy may refuse a session fetched after a refusal before another is tried in its place. */
export const REFUSED_AGAIN_MS = 60 * 60_000;
const REFUSED_BY_PROXY = "the proxy refused the session";
const EXPIRED = "the session expired";
const STARTED_WITHOUT = "it started without access";
/** In place of the ID of a session, for a process that had none at *Revoke* in the panel. */
const NONE_AT_REVOKE = "none at revoke";
const STARTED_AGAIN = "the plugin was started again while something ran in the background";
const REFUSES_ALL = logLine`The proxy refuses this project's sessions, new ones too. Check in Infisical that the proxy belongs to the Agent Vault project set here`;
/** 4xx answers that say a gateway or server stopped waiting, not that Infisical refused. */
const GATEWAY_GAVE_UP = new Set([408, 499]);

/** Why a launch gets no session: a text of fixed words and values each made by a builder, shown in the app. */
export class VaultUnavailableError extends RpcError {
  constructor(text: LogText) {
    super(text);
    this.name = "VaultUnavailableError";
  }
}

/**
 * Makes text acceptable for an Infisical label or metadata value: no control, format, private-use
 * or line/paragraph separator characters, no lone surrogates, trimmed, cut at whole code points.
 */
export function cleanText(text: string, max: number): string {
  const cleaned = Array.from(text)
    .map((ch) => (/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u.test(ch) ? " " : ch))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(cleaned).slice(0, max).join("").trim();
}

type RevokeResult = { failed: false } | { failed: true; error: unknown };

/**
 * The name the proxy's log has for a session it refuses, whose ID it does not know (`sessionKey`): the start of the
 * SHA-256 of its token, which tells nothing about the token.
 */
export const proxyLogKey = (token: string): string => createHash("sha256").update(token).digest("hex").slice(0, 16);

export class SessionManager {
  private readonly projects = new Map<string, ProjectState>();
  /** The terminals that started with a session, as far as they may be open (S17). */
  readonly terminals: OpenTerminals;
  /**
   * Sessions taken out of use and not revoked yet; one whose revocation failed stays and is tried again by the regular
   * run (server/plugin.ts), when its project's sessions are revoked, at a connection or credential change and at stop.
   */
  private readonly revokeQueue = new Map<string, LiveSession>();
  /** The revocation under way per session ID; whoever wants the same session revoked waits for it (`revokeOnce`). */
  private readonly revoking = new Map<string, Promise<RevokeResult>>();
  /**
   * Called when a session request failed in a way that leaves open whether Infisical created the
   * session (no answer, a server error), so the plugin can look for it later in that vault.
   */
  onUncertainCreate: (vault: Vault) => void = () => {};
  /** Called when agents may have another session to change over to (`agentsToReopen`). */
  onToReopen: () => void = () => {};
  /** The question to the proxy under way per session ID; starts side by side share it. */
  private readonly asking = new Map<string, Promise<void>>();
  /**
   * Called when queued revocations were handed over: their client was replaced and can no longer
   * log in, so the check for leftovers of the connection in use has to find them.
   */
  onHandOver: (api: VaultApi) => void = () => {};

  constructor(
    readonly hostId: string,
    /** The connection in use now. */
    private readonly connection: () => Connection | null,
    /**
     * The sessions' registration with the plugin's lifetime (their stop steps, which the plugin registers): fetches and
     * revocations, also those that outlive the launch's lease, end on its clock.
     */
    private readonly lifetime: Registration,
    private readonly now: () => number,
    private readonly log: (text: LogText) => void = () => {},
    private readonly ask: AskProxy = () => Promise.resolve("unknown"),
  ) {
    this.terminals = new OpenTerminals(now);
  }

  /** IDs of every session this process created and has not finished revoking. */
  ownSessionIds(): Set<string> {
    const ids = new Set<string>(this.revokeQueue.keys());
    for (const state of this.projects.values()) for (const id of state.sessions.keys()) ids.add(id);
    return ids;
  }

  /**
   * The session a launch in `projectId` should get, with the connection it goes with. Null when
   * the project has no services. A valid session is returned at once; when it is past half its
   * lifetime or the catalog would now give it more, a replacement is fetched in the background
   * for later launches. Otherwise the launch waits for its project's turn and decides then.
   * Throws `VaultUnavailableError` when there is no valid session and none can be fetched.
   * A session from before is asked about at the proxy first; one it refuses is dropped, and the launch gets another.
   *
   * `lease` is the launch's shared hold on the host lock; it ends when the launch runs out of
   * time. The launch's work on project state runs only under `held(lease, …)`, so once the lease
   * has ended the launch decides and changes nothing (it gets `LeaseEndedError`). A fetch it
   * started holds a lease of its own and ends in its turn.
   */
  acquire(projectId: string, projectName: string | null, lease: Lease): Promise<Granted | null> {
    return this.confirmed(projectId, projectName, lease, false);
  }

  /** `sessionFor`, decided again after the proxy's word on a session from before, which may have taken it out of use. */
  private async confirmed(
    projectId: string,
    projectName: string | null,
    lease: Lease,
    upToDate: boolean,
    awaited?: () => boolean,
  ): Promise<Granted | null> {
    for (;;) {
      const granted = await this.sessionFor(projectId, projectName, lease, upToDate, awaited);
      if (!granted || this.now() - granted.session.askedAt < ASK_AT_START_MS) return granted;
      await this.confirm(granted.session, granted.connection);
    }
  }

  /**
   * Asks the proxy about a session and drops one it refuses, whoever ended it: its agents are opened again
   * (`agentsToReopen`), and the next launch fetches another. Without an answer the session stays.
   */
  private confirm(session: LiveSession, connection: Connection): Promise<void> {
    const running = this.asking.get(session.id);
    if (running) return running;
    const asked = this.ask(session, connection, this.lifetime.timeoutSignal(ASK_MS))
      .catch((): SessionAnswer => "unknown")
      .then((answer) => {
        this.asking.delete(session.id);
        session.askedAt = this.now();
        const state = this.projects.get(session.projectId);
        if (!state || session.revoked || answer === "unknown") return;
        if (answer === "accepted") {
          state.refused = false;
          // Refused later, it is one that ended, and says nothing about new ones.
          session.afterRefusal = false;
          if (state.lastError?.message === REFUSES_ALL) state.lastError = null;
        } else if (state.refused && session.afterRefusal && this.now() - session.createdAt < REFUSED_AGAIN_MS) {
          if (state.lastError?.message !== REFUSES_ALL)
            this.log(logLine`project ${outside(session.projectId)}: ${REFUSES_ALL}`);
          state.lastError = { message: REFUSES_ALL, at: this.now() };
        } else {
          state.refused = true;
          const ids = this.retire(state, { reason: REFUSED_BY_PROXY, byHand: false }, (s) => s === session);
          // Most likely it is revoked already, which Infisical answers alike.
          void this.flushRevokeQueue(ids).catch(() => undefined);
        }
      });
    this.asking.set(session.id, asked);
    return asked;
  }

  /**
   * Asks the proxy about every session a start would get or an agent runs with, so one that ended is noticed. More often
   * while it refused the project's last one, so what is fetched then counts as accepted soon, or the panel says why not.
   */
  async confirmUsed(): Promise<void> {
    const connection = this.connection();
    if (!connection?.vault) return;
    const { api } = connection.vault;
    const due: LiveSession[] = [];
    for (const state of this.projects.values()) {
      const used = usedByAgents(state);
      const every = state.refused ? ASK_AT_START_MS : ASK_IN_USE_MS;
      for (const s of state.sessions.values()) {
        if (s.api !== api || !this.isLive(s) || !(used.has(s.id) || s === state.current)) continue;
        if (this.now() - s.askedAt >= every) due.push(s);
      }
    }
    await Promise.all(due.map((s) => this.confirm(s, connection)));
  }

  /**
   * `acquire`; with `upToDate` it waits for a session with all the assignment reaches with the catalog as last read. One
   * no start asks for is fetched only while it is still `awaited` once its turn comes, such as not after *Revoke*; else null.
   */
  private async sessionFor(
    projectId: string,
    projectName: string | null,
    lease: Lease,
    upToDate: boolean,
    awaited: () => boolean = () => true,
  ): Promise<Granted | null> {
    const quick = held(lease, (own) => {
      const state = this.state(projectId);
      state.projectName = projectName;
      return this.decide(state, projectId, projectName, own, upToDate);
    });
    if (quick !== "wait") return quick;
    const state = this.state(projectId);
    return state.queue.run(() =>
      held(lease, async (own) => {
        const turn = this.decide(state, projectId, projectName, own, upToDate);
        if (turn !== "wait") return turn;
        if (!awaited()) return null;
        const connection = this.usable();
        const entries = assignedServices(connection.settings, projectId);
        return { session: await this.mint(connection, state, projectId, projectName, entries), connection };
      }),
    );
  }

  /**
   * A session for one command alone (a git command of the app, server/app-git.ts), beside the project's current one:
   * fetched in the project's turn like any other, never handed to another start, null when the project has no services.
   * Whoever asked ends it with `endOnce`; until then every revocation of the project's sessions reaches it too. A
   * failure is the caller's to say, not noted under the project. `lease` as for `acquire`.
   */
  once(projectId: string, projectName: string | null, lease: Lease): Promise<Granted | null> {
    const state = this.state(projectId);
    return state.queue.run(() =>
      held(lease, async () => {
        const connection = this.usable();
        const entries = assignedServices(connection.settings, projectId);
        if (entries.length === 0) return null;
        const session = await this.create(connection, state, projectId, projectName, entries, "for one Git command");
        return { session, connection };
      }),
    );
  }

  /** Revokes a session `once` gave, now; a revocation that fails stays queued as every other. */
  async endOnce(session: LiveSession): Promise<void> {
    const state = this.projects.get(session.projectId);
    if (state) this.retire(state, { reason: "its Git command ended", byHand: false }, (s) => s === session, false);
    await this.flushRevokeQueue([session.id]);
  }

  private usable(): Connection & { vault: Vault } {
    const connection = this.connection();
    if (!connection?.vault) throw new VaultUnavailableError(logLine`Agent Vault is not configured on this host`);
    return connection as Connection & { vault: Vault };
  }

  /**
   * What a launch gets with the connection as it is now: the current session if it fits, null
   * without services, or "wait" when a session must be fetched first. Synchronous, so the
   * connection, its catalog and the session they are checked against are read at one moment.
   */
  private decide(
    state: ProjectState,
    projectId: string,
    projectName: string | null,
    lease: Lease,
    upToDate: boolean,
  ): Granted | null | "wait" {
    const connection = this.usable();
    if (assignedServices(connection.settings, projectId).length === 0) {
      state.found = null;
      return null;
    }
    const current = state.current;
    const reach = this.reach(connection, projectId);
    if (!current || reach === null || !this.fits(current, connection, reach)) return "wait";
    // Exactly what the assignment reaches, however its entries are written.
    const exact = sameList(current.minted, reach);
    if ((upToDate && !exact) || this.startWaits(state, current, reach)) return "wait";
    // Otherwise only the catalog differs (a whole bundle gained a service): a fetch in the
    // background brings the rest for later launches.
    if (this.needsRenewal(current) || !exact) this.renew(state, projectId, projectName, lease);
    return { session: current, connection };
  }

  /**
   * Whether a start waits for another session than this one, asked for with other services than those of `reach`: an
   * assignment change still to come in the project's turn may revoke it, or it lacks a service of the last one
   * (`ProjectState.due`) that is still assigned.
   */
  private startWaits(state: ProjectState, session: LiveSession, reach: readonly string[]): boolean {
    if (sameList(session.minted, reach)) return false;
    const due = new Set(state.due);
    return state.changes > 0 || missing(session, reach).some((name) => due.has(name));
  }

  /**
   * What the project's assignment reaches with the connection's settings and its catalog as last
   * read, sorted. Null before the catalog was first read: no session of this connection exists then.
   */
  private reach(connection: Connection & { vault: Vault }, projectId: string): string[] | null {
    const snap = connection.vault.catalog.snapshot();
    if (snap.fetchedAt === null) return null;
    return expandEntries(assignedServices(connection.settings, projectId), snap.services).services;
  }

  /**
   * The session can serve a launch with this connection: made by its client, live, and holding
   * nothing the assignment no longer reaches.
   */
  private fits(session: LiveSession, connection: Connection & { vault: Vault }, reach: readonly string[]): boolean {
    return session.api === connection.vault.api && this.isLive(session) && !holdsMore(session, reach);
  }

  /** Fetches a replacement in the background, in the project's turn; the current one carries on. */
  private renew(state: ProjectState, projectId: string, projectName: string | null, lease: Lease): void {
    if (state.renewing) return;
    // The lease first: should it have ended, nothing is marked as under way.
    const own = lease.fork();
    state.renewing = true;
    state.queue
      .run(async () => {
        const connection = this.usable();
        const entries = assignedServices(connection.settings, projectId);
        if (entries.length === 0) return;
        const current = state.current;
        // It ended before this turn, such as by *Revoke*: the next start, or an agent that waits, fetches its own.
        if (!current) return;
        const reach = this.reach(connection, projectId);
        if (
          reach !== null &&
          this.fits(current, connection, reach) &&
          !this.needsRenewal(current) &&
          sameList(current.minted, reach)
        ) {
          return;
        }
        await this.mint(connection, state, projectId, projectName, entries);
      })
      .catch(() => undefined) // Recorded in lastError; the current session carries on.
      .finally(() => {
        state.renewing = false;
        own.release();
      });
  }

  /** Fetches a session with `connection`; runs in the project's turn. */
  private async mint(
    connection: Connection & { vault: Vault },
    state: ProjectState,
    projectId: string,
    projectName: string | null,
    entries: string[],
  ): Promise<LiveSession> {
    try {
      const session = await this.create(connection, state, projectId, projectName, entries, "for its starts");
      state.current = session;
      state.due = [];
      const left = session.minted.filter((name) => !session.services.includes(name));
      state.lastError = null;
      if (left.length > 0) {
        // Every name it left out, so the list is held only by the line's own cap; the project goes first in the log
        // line, so that cap never cuts it off.
        const message = logLine`Infisical left services out of the session: ${outside(left.join(", "), LOG_LINE_MAX)}`;
        state.lastError = { message, at: this.now() };
        this.log(logLine`project ${outside(projectId)}: ${message}`);
      }
      return session;
    } catch (error) {
      state.lastError = { message: errorText(error), at: this.now() };
      throw error;
    }
  }

  /** Asks Infisical for a session and keeps it among the project's; whether it becomes the current one is the caller's. */
  private async create(
    connection: Connection & { vault: Vault },
    state: ProjectState,
    projectId: string,
    projectName: string | null,
    entries: string[],
    /** What the session is for, for the log. */
    purpose: "for its starts" | "for one Git command",
  ): Promise<LiveSession> {
    const { api, catalog: source } = connection.vault;
    let catalog;
    try {
      catalog = await source.get(CATALOG_MAX_AGE_MS);
    } catch (error) {
      throw new VaultUnavailableError(logLine`Cannot read the service catalog: ${errorText(error)}`);
    }
    const byName = new Map(catalog.map((s) => [s.name, s]));
    const expanded = expandEntries(entries, catalog);
    const chosen = expanded.services;
    const dropped = expanded.dropped;
    // Only services chosen one by one can still clash; bundle members that would are left out.
    const conflicts = findConflicts(chosen.map((name) => byName.get(name)!));
    state.found = {
      api,
      dropped,
      conflicts: [...conflicts.map(describeConflict), ...expanded.leftOut.map(describeLeftOut)],
    };
    if (conflicts.length > 0) {
      throw new VaultUnavailableError(
        logLine`Conflicting services: ${outside(conflicts.map(describeConflict).join(" "), LOG_LINE_MAX)}`,
      );
    }
    if (chosen.length > MAX_SESSION_SERVICES) {
      throw new VaultUnavailableError(
        logLine`The assignment reaches ${outside(chosen.length)} services; a session holds at most ${outside(MAX_SESSION_SERVICES)}`,
      );
    }
    if (chosen.length === 0) {
      throw new VaultUnavailableError(
        logLine`None of the assigned services is granted any more: ${outside(dropped.map(entryLabel).join(", "), LOG_LINE_MAX)}`,
      );
    }
    const settings = connection.settings;
    const name = settings.includeProjectName && projectName ? cleanText(projectName, METADATA_VALUE_MAX) : "";
    const metadata: Record<string, string> = {
      app: "paseo",
      "paseo-host": this.hostId,
      "paseo-project": projectId,
    };
    if (name) metadata["paseo-project-name"] = name;
    const label = cleanText(`paseo ${name || projectId}`, SESSION_LABEL_MAX);
    const started = this.now();
    const refusedBefore = state.refused;
    let created: CreatedSession;
    try {
      created = await api.createSession(
        { services: chosen, ttl: `${settings.sessionTtlHours}h`, label, metadata },
        this.lifetime.timeoutSignal(MINT_TIMEOUT_MS),
      );
    } catch (error) {
      // Infisical refused the request (4xx): no session exists. Otherwise one may, also after a
      // timeout a gateway answers itself (408, 499): the request may have gone through.
      const status = error instanceof InfisicalError ? error.status : null;
      const refused =
        (status !== null && status >= 400 && status < 500 && !GATEWAY_GAVE_UP.has(status)) ||
        // Not asked at all: the client was set aside.
        (error instanceof InfisicalError && error.code === CONNECTION_REPLACED);
      if (!refused) this.onUncertainCreate(connection.vault);
      throw new VaultUnavailableError(errorText(error));
    }
    const ttlMs = settings.sessionTtlHours * 3_600_000;
    const serverExpiry = created.expiresAt ? Date.parse(created.expiresAt) : NaN;
    const services = [...created.services].sort();
    const session: LiveSession = {
      id: created.id,
      token: created.token,
      projectId,
      minted: [...chosen].sort(),
      services,
      hostKeys: [...new Set(services.flatMap((n) => hostKeys(byName.get(n)?.hostPattern)))].sort(),
      ssh: services.filter((n) => byName.get(n)?.type === "ssh"),
      createdAt: started,
      expiresAt: Number.isFinite(serverExpiry) ? Math.min(serverExpiry, started + ttlMs) : started + ttlMs,
      activeUntil: Number.isFinite(serverExpiry) ? Math.max(serverExpiry, started + ttlMs) : started + ttlMs,
      revoked: false,
      askedAt: this.now(),
      used: false,
      replaced: false,
      afterRefusal: refusedBefore,
      saidExpired: false,
      api,
    };
    // Kept as it is: revocations and assignment or catalog changes that came meanwhile queue
    // behind this turn and take it out of use if it no longer fits.
    state.sessions.set(session.id, session);
    this.log(
      logLine`fetched session ${outside(session.id)} of project ${outside(projectId)} ${outside(purpose)} (${outside(session.services.length)} services; sessionKey ${outside(proxyLogKey(session.token))} in the proxy's log)`,
    );
    return session;
  }

  isLive(session: LiveSession): boolean {
    return !session.revoked && (session.expiresAt === null || session.expiresAt > this.now());
  }

  private needsRenewal(session: LiveSession): boolean {
    if (session.expiresAt === null) return false;
    const lifetime = session.expiresAt - session.createdAt;
    return session.expiresAt - this.now() < lifetime / 2;
  }

  /**
   * Records what the agent's process `by` runs with, or its open (null, `ProjectState.agents`): the session `of`, with
   * null as its ID for a start of the project that got none; nothing where a start can never have one. Once a process
   * asked for its own, that of the open is used no more.
   */
  trackAgent(
    agentId: string,
    by: AgentProcess | null,
    of: { projectId: string; sessionId: string | null } | null,
  ): void {
    this.untrackAgent(agentId, by);
    if (by) {
      this.untrackAgent(agentId, null);
      this.noteOlder(agentId, null);
    }
    if (!of) return;
    const { agents } = this.state(of.projectId);
    const sessions = agents.get(agentId) ?? new Map<AgentProcess | null, string | null>();
    agents.set(agentId, sessions.set(by, of.sessionId));
  }

  /**
   * As `trackAgent` for a start that got no session, once its project is known only later: nothing where that process is
   * gone, or where a start after that open is recorded.
   */
  noteWithout(agentId: string, by: AgentProcess | null, projectId: string): void {
    if (by ? by.gone.aborted : [...this.projects.values()].some(({ agents }) => agents.has(agentId))) return;
    this.trackAgent(agentId, by, { projectId, sessionId: null });
  }

  /** Records that the agent's process `by`, or its open (null), is gone; without `by`, that all of the agent is. */
  untrackAgent(agentId: string, by?: AgentProcess | null): void {
    for (const { agents } of this.projects.values()) {
      const sessions = agents.get(agentId);
      if (by !== undefined) sessions?.delete(by);
      if (by === undefined || sessions?.size === 0) agents.delete(agentId);
    }
    if (by === undefined) this.noteOlder(agentId, null);
  }

  /** Records that the agent, of the project, goes on with a process from before the plugin was loaded; null, that it doesn't. */
  noteOlder(agentId: string, projectId: string | null): void {
    for (const { older } of this.projects.values()) older.delete(agentId);
    if (projectId !== null) this.state(projectId).older.add(agentId);
  }

  /**
   * Records that a terminal of the workspace is about to start with the session, or without one (null). `before`: the
   * workspace's terminals as listed before that, null when they could not be.
   */
  trackTerminal(workspaceId: string, session: LiveSession | null, before: TerminalList | null): void {
    const of = session && { projectId: session.projectId, sessionId: session.id };
    this.terminals.starts(workspaceId, of, before);
  }

  /**
   * Revokes a project's sessions in the project's turn, so a session being fetched for it now is
   * revoked too; other projects are not held up. Running launches with them lose access within
   * about a minute. Sessions of the project already queued are revoked with them, but not counted.
   */
  async revokeProject(projectId: string): Promise<{ revoked: number; failed: number }> {
    const state = this.projects.get(projectId);
    // No record: nothing was ever fetched for the project, nor is being fetched.
    if (!state) return { revoked: 0, failed: 0 };
    const byHand = { reason: "revoked from the panel", byHand: true };
    const ids = await state.queue.run(() => {
      // Also agents whose session ended before stay without one: they were about to get another.
      for (const id of usedByAgents(state))
        if (this.isDead(state, id))
          state.ended.set(id, { reason: state.ended.get(id)?.reason ?? EXPIRED, byHand: true });
      // And each process that has none: from here on it counts as one whose session was revoked.
      for (const sessions of state.agents.values())
        for (const [by, id] of sessions) if (id === null) sessions.set(by, NONE_AT_REVOKE);
      if (usedByAgents(state).has(NONE_AT_REVOKE))
        state.ended.set(NONE_AT_REVOKE, { reason: STARTED_WITHOUT, byHand: true });
      return this.retire(state, byHand, () => true);
    });
    return this.flushRevokeQueue(ids, { projectId });
  }

  /**
   * Fetches a new session for the project though the one in use still seems valid, with the services read anew first, so
   * it has what a whole bundle just gained. Those before it are not revoked: running agents keep them until they change
   * over (`agentsToReopen`), terminals until they expire. Answers how many agents there are to change over. Throws, and
   * changes nothing, when the services can't be read or no session can be fetched. `lease` as for `acquire`.
   */
  replace(projectId: string, lease: Lease): Promise<number> {
    const state = this.state(projectId);
    return state.queue.run(async () => {
      await held(lease, async () => {
        try {
          await this.usable().vault.catalog.refresh();
        } catch (error) {
          if (error instanceof VaultUnavailableError) throw error;
          throw new VaultUnavailableError(logLine`Cannot read the service catalog: ${errorText(error)}`);
        }
      });
      return held(lease, async () => {
        const connection = this.usable();
        const entries = assignedServices(connection.settings, projectId);
        if (entries.length === 0) throw new VaultUnavailableError(logLine`This project has no services assigned`);
        const session = await this.mint(connection, state, projectId, state.projectName, entries);
        // Asked for by someone who may have put right why the proxy refused the last ones.
        state.refused = false;
        for (const s of state.sessions.values()) if (s !== session) s.replaced = true;
        this.onToReopen();
        return this.toReopen(projectId, state).length;
      });
    });
  }

  /**
   * After an assignment change: revokes, in each project's turn, the sessions that hold a service taken
   * out of the assignment as it is when that turn comes (a later change may have put it back). One
   * that only lacks services stays, so running agents keep their access: Infisical cannot add a service to a
   * session, and their variables hold its token. In projects the change `touched`, the next launch gets a session
   * with what the assignment then reaches (`ProjectState.due`).
   */
  async revokeChanged(
    reason: string,
    touched: (projectId: string) => boolean,
  ): Promise<Array<{ projectId: string; revoked: number }>> {
    const marked = new Set<string>();
    for (const [projectId, state] of this.projects) {
      if (!touched(projectId)) continue;
      state.changes++;
      marked.add(projectId);
    }
    return this.inEachTurn(reason, (projectId, state) => {
      if (marked.has(projectId)) {
        state.changes--;
        const connection = this.connection();
        // Without a list of services there is no session of this connection, so every launch fetches one.
        if (connection?.vault) state.due = this.reach(connection as Connection & { vault: Vault }, projectId) ?? [];
      }
      return this.misfits(projectId);
    });
  }

  /**
   * After a catalog read of `vault`: revokes, in each project's turn, the sessions of `vault` that
   * hold a service taken out of the assignment with the catalog as last read, such as one
   * taken out of a whole bundle.
   */
  revokeWider(vault: Vault): Promise<Array<{ projectId: string; revoked: number }>> {
    return this.inEachTurn("a service was taken out of the assignment", (projectId) => {
      const misfit = this.misfits(projectId);
      return (s) => s.api === vault.api && misfit(s);
    });
  }

  /**
   * Which sessions of the project hold a service that was taken away (`stillAssigned`), decided from the connection,
   * its catalog and the project's assignment as they are now; every live session of the project is checked, the
   * current one and older ones agents still use. Sessions of another connection are left to the connection change.
   */
  private misfits(projectId: string): (s: LiveSession) => boolean {
    const connection = this.connection();
    // Stopping: the stop revokes everything.
    if (!connection?.vault) return () => false;
    const { api, catalog } = connection.vault;
    const snap = catalog.snapshot();
    if (snap.fetchedAt === null) return () => false;
    const entries = assignedServices(connection.settings, projectId);
    const assigned = stillAssigned(entries, expandEntries(entries, snap.services));
    return (s) => s.api === api && s.services.some((name) => !assigned.has(name));
  }

  /**
   * Takes sessions out of use in each project's turn, then revokes them outside it. `select` is
   * called when the turn comes, so it reads the state of then. What the change added counts from then on for the agents
   * whose session lacks it.
   */
  private async inEachTurn(
    reason: string,
    select: (projectId: string, state: ProjectState) => (s: LiveSession) => boolean,
  ): Promise<Array<{ projectId: string; revoked: number }>> {
    const work = [...this.projects].map(async ([projectId, state]) => {
      const ids = await state.queue.run(() => this.retire(state, { reason, byHand: false }, select(projectId, state)));
      if (this.toReopen(projectId, state).length > 0) this.onToReopen();
      if (ids.length === 0) return null;
      const r = await this.flushRevokeQueue(ids);
      return { projectId, revoked: r.revoked };
    });
    return (await Promise.all(work)).filter((r): r is { projectId: string; revoked: number } => r !== null);
  }

  /**
   * Revokes every session, each with a request of its own within `signal` (`revokeOnce`): this is
   * the last good chance before its client is replaced or the plugin ends.
   */
  async revokeAll(
    reason: string,
    signal: AbortSignal = this.lifetime.timeoutSignal(MINT_TIMEOUT_MS),
  ): Promise<{ revoked: number; failed: number }> {
    for (const state of this.projects.values()) this.retire(state, { reason, byHand: false }, () => true);
    return this.flushRevokeQueue(undefined, { signal });
  }

  /**
   * Takes the selected live sessions out of use and queues them for revocation, with a log line each. `tell`: also to
   * `onToReopen`, as agents may run with them.
   */
  private retire(state: ProjectState, ended: Ended, which: (s: LiveSession) => boolean, tell = true): string[] {
    const ids: string[] = [];
    for (const s of [...state.sessions.values()]) {
      if (s.revoked || !which(s)) continue;
      s.revoked = true;
      state.sessions.delete(s.id);
      this.revokeQueue.set(s.id, s);
      ids.push(s.id);
      this.sayEnded(s, ended.reason);
    }
    if (state.current && !state.sessions.has(state.current.id)) state.current = null;
    for (const id of ids) state.ended.set(id, ended);
    if (tell && ids.length > 0) this.onToReopen();
    return ids;
  }

  private sayEnded({ id, projectId, saidExpired }: LiveSession, reason: string): void {
    if (saidExpired) return;
    this.log(logLine`session ${outside(id)} of project ${outside(projectId)} ended: ${outside(reason)}`);
  }

  /**
   * Revokes the queued sessions with the given IDs (all queued ones when `ids` is omitted) in
   * parallel, each through the connection that created it, and counts them. With `projectId`, also
   * that project's other queued sessions, which are not counted. With a `signal`, each gets a
   * request of its own that ends with it (`revokeOnce`).
   */
  async flushRevokeQueue(
    ids?: string[],
    { signal, projectId }: { signal?: AbortSignal; projectId?: string } = {},
  ): Promise<{ revoked: number; failed: number }> {
    const given = ids && new Set(ids);
    const queued = [...this.revokeQueue.values()].filter((s) => !given || given.has(s.id) || s.projectId === projectId);
    const results = await Promise.all(
      queued.map(async (session) => {
        const { result, joined } = this.revokeOnce(session, signal);
        return { session, joined, result: await result };
      }),
    );
    const counted = given ?? new Set(queued.map((s) => s.id));
    let revoked = 0;
    let failed = 0;
    const handedOver = new Set<VaultApi>();
    for (const { session, joined, result } of results) {
      if (counted.has(session.id)) {
        if (result.failed) failed++;
        else revoked++;
      }
      // Whoever started the request says what became of it.
      if (!result.failed || joined) continue;
      const { error } = result;
      if (error instanceof InfisicalError && error.code === CONNECTION_REPLACED) {
        // Its client was replaced and cannot log in again: trying again would fail until the
        // session expires. It leaves the queue, so the check for leftovers of the connection in
        // use, which lists this host's sessions, no longer counts it as known and revokes it.
        this.revokeQueue.delete(session.id);
        handedOver.add(session.api);
        this.log(
          logLine`could not revoke a session of a replaced Infisical connection: its client can no longer log in. The check for leftovers of the connection in use revokes it if that connection uses the same Infisical, project and identity; otherwise it may stay active until it expires`,
        );
      } else {
        this.log(logLine`could not revoke a session: ${infisicalFailure(error)}`);
      }
    }
    for (const api of handedOver) this.onHandOver(api);
    // Sessions already revoked by an earlier flush count as revoked.
    for (const id of counted) if (!queued.some((s) => s.id === id)) revoked++;
    return { revoked, failed };
  }

  /**
   * The revocation of a queued session: the one under way, if any (`joined`), else a new request.
   * With a `signal` always a new request: a caller with a time limit of its own (`revokeAll`)
   * must not depend on an earlier request that hangs. A revoked session leaves
   * the queue at once, before the others of its flush are done. An expired one needs no request.
   */
  private revokeOnce(session: LiveSession, signal?: AbortSignal): { result: Promise<RevokeResult>; joined: boolean } {
    const { id, api, activeUntil } = session;
    const running = this.revoking.get(id);
    if (running && !signal) return { result: running, joined: true };
    const request = async (): Promise<RevokeResult> => {
      try {
        if (activeUntil === null || activeUntil > this.now()) {
          await api.revokeSession(id, signal ?? this.lifetime.timeoutSignal(MINT_TIMEOUT_MS));
        }
        this.revokeQueue.delete(id);
        return { failed: false };
      } catch (error) {
        return { failed: true, error };
      }
    };
    const result = request().finally(() => {
      // A later request with a signal may have taken its place.
      if (this.revoking.get(id) === result) this.revoking.delete(id);
    });
    this.revoking.set(id, result);
    return { result, joined: false };
  }

  /**
   * Revokes active sessions an earlier run of this host left behind (daemon killed, crash).
   * Sessions this process created, including ones fetched while the list was read, are kept.
   */
  async revokeLeftovers(api: VaultApi, signal?: AbortSignal): Promise<{ revoked: number; failed: number }> {
    const found = await api.listOwnActiveSessions({ app: "paseo", "paseo-host": this.hostId }, signal);
    // Fetches under way when the list was read end in their project's turn.
    await Promise.all([...this.projects.values()].map((s) => s.queue.idle()));
    const own = this.ownSessionIds();
    const stale = found.filter((s) => !own.has(s.id));
    const results = await Promise.allSettled(
      stale.map(async ({ id, metadata }) => {
        await api.revokeSession(id, signal);
        const projectId = metadata["paseo-project"] ?? "unknown";
        this.log(logLine`session ${outside(id)} of project ${outside(projectId)} ended: left over from an earlier run`);
      }),
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) this.log(logLine`could not revoke ${outside(failed)} leftover session(s)`);
    // The list stops at its limit; more may be left, so the check counts as not done.
    const more = found.length >= LIST_LIMIT ? 1 : 0;
    return { revoked: stale.length - failed, failed: failed + more };
  }

  status(projectId: string, connection: Connection | null): Omit<ProjectStatusAnswer, "untrusted" | "working"> {
    const state = this.projects.get(projectId);
    const assigned = connection ? assignedServices(connection.settings, projectId) : [];
    const catalog = connection?.vault?.catalog.snapshot();
    const known = catalog && catalog.fetchedAt !== null;
    const expanded = known ? expandEntries(assigned, catalog.services) : null;
    // Found with another connection, it says nothing about this one.
    const found = state?.found && state.found.api === connection?.vault?.api ? state.found : null;
    const dropped = expanded ? expanded.dropped : (found?.dropped ?? []);
    const usable = expanded ? expanded.services : assigned.filter((n) => !isBundleEntry(n) && !dropped.includes(n));
    const byName = new Map((catalog?.services ?? []).map((s) => [s.name, s]));
    const conflicts = expanded
      ? [
          ...findConflicts(usable.map((n) => byName.get(n)!).filter(Boolean)).map(describeConflict),
          ...expanded.leftOut.map(describeLeftOut),
        ]
      : (found?.conflicts ?? []);
    const current = state?.current && this.isLive(state.current) ? state.current : null;
    const live = state ? [...state.sessions.values()].filter((s) => this.isLive(s)) : [];
    return {
      projectId,
      assigned,
      usable,
      dropped,
      conflicts,
      session: current
        ? {
            createdAt: new Date(current.createdAt).toISOString(),
            expiresAt: current.expiresAt === null ? null : new Date(current.expiresAt).toISOString(),
            services: current.services,
          }
        : null,
      liveSessions: live.length,
      lastError: state?.lastError
        ? { message: state.lastError.message, at: new Date(state.lastError.at).toISOString() }
        : null,
      restartNeeded: state ? this.restartNeeded(projectId, state) : null,
      behind:
        state && connection?.vault && expanded ? this.behind(projectId, state, connection.vault.api, usable) : null,
    };
  }

  private isDead(state: ProjectState, sessionId: string): boolean {
    const s = state.sessions.get(sessionId);
    return !s || !this.isLive(s);
  }

  /** The agents of a project that go on with an older process and would get a session with another. */
  private withOlder(projectId: string, { older }: ProjectState): string[] {
    const settings = this.connection()?.settings;
    return settings && assignedServices(settings, projectId).length > 0 ? [...older] : [];
  }

  private restartNeeded(projectId: string, state: ProjectState): ProjectStatus["restartNeeded"] {
    const agents = this.staleAgents(projectId).length;
    const terminals = this.terminals.count(projectId, (id) => this.isDead(state, id));
    if (agents === 0 && terminals === 0) return null;
    // Each from the sessions they use, so an older session's end never explains a newer one's.
    const reasons = new Set<string>();
    for (const sessionId of [...usedByAgents(state), ...this.terminals.sessions(projectId)]) {
      if (this.isDead(state, sessionId)) reasons.add(state.ended.get(sessionId)?.reason ?? EXPIRED);
    }
    if (this.withOlder(projectId, state).length > 0) reasons.add(STARTED_AGAIN);
    if (this.withoutSession(projectId, state).length > 0) reasons.add(STARTED_WITHOUT);
    const waiting = this.toReopen(projectId, state).filter(({ dead }) => dead).length;
    return { agents, waiting, terminals, reason: [...reasons].join(" and ") };
  }

  /**
   * The agents whose session is valid but was asked for before some of `reach` was assigned, and those services: they
   * get them with another session; with the terminals that lack one of the same services. Null without such an agent.
   */
  private behind(
    projectId: string,
    state: ProjectState,
    api: VaultApi,
    reach: readonly string[],
  ): ProjectStatus["behind"] {
    const lacks = (id: string | null) => this.lacks(id === null ? undefined : state.sessions.get(id), api, reach);
    const agents = this.withNewer(state, (id) => lacks(id).length > 0);
    if (agents.length === 0) return null;
    const added = new Set(agents.flatMap((agentId) => [...state.agents.get(agentId)!.values()].flatMap(lacks)));
    const terminals = this.terminals.count(projectId, (id) => lacks(id).some((name) => added.has(name)));
    return { agents: agents.length, terminals, services: [...added].sort() };
  }

  /** What `reach` has and a live session of `api` was not asked for. */
  private lacks(session: LiveSession | undefined, api: VaultApi, reach: readonly string[]): string[] {
    return session && session.api === api && this.isLive(session) ? missing(session, reach) : [];
  }

  /**
   * The agents of a project that go on with a session from before services were added (`behind`), to be reopened now. A
   * session with those services is fetched first, also where a bundle gained them in Infisical: when none can be, this
   * throws, and the agents go on with the one they have. So it does for a service assigned while that session was
   * fetched: a reopened agent would wait for one with it too, and have no access when there is none. `lease` as for
   * `acquire`; it ends this also while the assignment goes on changing.
   */
  async agentsBehind(projectId: string, lease: Lease): Promise<string[]> {
    const state = this.projects.get(projectId);
    if (!state) return [];
    const awaited = () => this.agentsLacking(projectId, state).length > 0;
    for (;;) {
      // Asked anew each time: the service may have been taken back meanwhile.
      if (!awaited()) return [];
      const granted = await this.confirmed(projectId, state.projectName, lease, true, awaited);
      const now = this.reachNow(projectId);
      if (!granted || !now || sameList(granted.session.minted, now.reach)) return this.agentsLacking(projectId, state);
    }
  }

  /** The agents whose session is valid but lacks a service assigned since, as of now. */
  private agentsLacking(projectId: string, state: ProjectState): string[] {
    const now = this.reachNow(projectId);
    if (now === null) return [];
    return this.withNewer(state, (id) => this.lacks(state.sessions.get(id), now.api, now.reach).length > 0);
  }

  /** What the assignment reaches with the connection there is now (`reach`); null without one, or before its catalog is read. */
  private reachNow(projectId: string): { api: VaultApi; reach: string[] } | null {
    const connection = this.connection();
    if (!connection?.vault) return null;
    const reach = this.reach(connection as Connection & { vault: Vault }, projectId);
    return reach && { api: connection.vault.api, reach };
  }

  /** The agents of a project of which a process runs with a session (its ID) that `which` picks. */
  private agentsWith(state: ProjectState, which: (sessionId: string) => boolean): string[] {
    return [...state.agents]
      .filter(([, sessions]) => [...sessions.values()].some((id) => id !== null && which(id)))
      .map(([agentId]) => agentId);
  }

  /**
   * The agents of a project of which a process runs without a session, though its services would give it one now. Before
   * the catalog is read, what is assigned counts: `ready` tells whether there is one.
   */
  private withoutSession(projectId: string, state: ProjectState): string[] {
    const connection = this.connection();
    if (!connection?.vault) return [];
    const services = this.reachNow(projectId)?.reach ?? assignedServices(connection.settings, projectId);
    if (services.length === 0 || services.length > MAX_SESSION_SERVICES) return [];
    // Services that clash fit into no session, which the panel says by itself.
    const chosen = new Set(services);
    if (findConflicts(connection.vault.catalog.snapshot().services.filter(({ name }) => chosen.has(name))).length > 0)
      return [];
    return [...state.agents]
      .filter(([agentId, sessions]) => !state.older.has(agentId) && [...sessions.values()].includes(null))
      .map(([agentId]) => agentId);
  }

  /** As `agentsWith`, but those that go on with an older process: that one does not have the session of the agent's open. */
  private withNewer(state: ProjectState, which: (sessionId: string) => boolean): string[] {
    return this.agentsWith(state, which).filter((agentId) => !state.older.has(agentId));
  }

  /**
   * The agents to open again by itself, once they rest (server/agent-reopen.ts): their session ended, but not by
   * *Revoke* in the panel, another took its place (`replace`), services were added since (`agentsLacking`), or they
   * started without one and could have one now. Paseo starts the process of an open chat again with the variables it was
   * opened with, so without this it would go on with the session it has, or none (S11).
   */
  agentsToReopen(): AgentToReopen[] {
    return [...this.projects].flatMap(([projectId, state]) =>
      this.toReopen(projectId, state).map(({ agentId, why, added }) => ({ projectId, agentId, why, added })),
    );
  }

  private toReopen(
    projectId: string,
    state: ProjectState,
  ): Array<Omit<AgentToReopen, "projectId"> & { dead: boolean }> {
    const found: Array<Omit<AgentToReopen, "projectId"> & { dead: boolean }> = [];
    if (state.agents.size === 0) return found;
    const without = new Set(this.withoutSession(projectId, state));
    const lacking = new Set(this.agentsLacking(projectId, state));
    for (const [agentId, sessions] of state.agents) {
      const ids = [...sessions.values()].filter((id) => id !== null);
      const dead = ids.find((id) => this.isDead(state, id) && !state.ended.get(id)?.byHand);
      if (dead !== undefined)
        found.push({ agentId, why: state.ended.get(dead)?.reason ?? EXPIRED, added: false, dead: true });
      else if (ids.some((id) => !this.isDead(state, id) && state.sessions.get(id)?.replaced))
        found.push({ agentId, why: "a new session took its place", added: lacking.has(agentId), dead: false });
      else if (without.has(agentId)) found.push({ agentId, why: STARTED_WITHOUT, added: false, dead: true });
      // One of its processes lost its access by *Revoke*: nothing gives that back by itself.
      else if (lacking.has(agentId) && !ids.some((id) => state.ended.get(id)?.byHand))
        found.push({ agentId, why: "services were added", added: true, dead: false });
    }
    return found;
  }

  /**
   * Makes sure the project has a session to reopen its agents with: fetched now when none is there, nothing when the
   * project has no services any more. As in `agentsBehind`, what was assigned or taken away meanwhile counts, as far as a
   * start would fetch another session for it. With `added` the session also has every service added since. None is fetched
   * once no agent waits for one any more (`toReopen`). Whether there is one. Throws as `acquire` does, whose `lease` it takes.
   */
  async ready(projectId: string, added: boolean, lease: Lease): Promise<boolean> {
    if (added) await this.agentsBehind(projectId, lease);
    for (;;) {
      const state = this.projects.get(projectId);
      const awaited = () => state !== undefined && this.toReopen(projectId, state).length > 0;
      const granted = await this.confirmed(projectId, state?.projectName ?? null, lease, false, awaited);
      const now = this.reachNow(projectId);
      if (!state || !granted || !now) return !!granted;
      if (!holdsMore(granted.session, now.reach) && !this.startWaits(state, granted.session, now.reach)) return true;
    }
  }

  /** The session (its ID) with which `ready` has nothing to fetch, or null. */
  readyWith(projectId: string, added: boolean): string | null {
    const state = this.projects.get(projectId);
    const connection = this.connection();
    if (!state?.current || !connection?.vault) return null;
    const { current } = state;
    const usable = connection as Connection & { vault: Vault };
    const reach = this.reach(usable, projectId);
    if (reach === null || !this.fits(current, usable, reach)) return null;
    const enough = added ? sameList(current.minted, reach) : !this.startWaits(state, current, reach);
    return enough ? current.id : null;
  }

  /** Agents of a project that run with a revoked or expired session, one from before the plugin was loaded, or none. */
  staleAgents(projectId: string): string[] {
    const state = this.projects.get(projectId);
    if (!state) return [];
    const dead = this.agentsWith(state, (id) => this.isDead(state, id));
    return [...new Set([...dead, ...this.withOlder(projectId, state), ...this.withoutSession(projectId, state)])];
  }

  /** Forgets terminals started with ended sessions; the user reopens them. */
  clearStaleTerminals(projectId: string): void {
    const state = this.projects.get(projectId);
    if (state) this.terminals.forget(projectId, (id) => this.isDead(state, id));
  }

  /**
   * Drops expired sessions from memory once Infisical no longer accepts them either, so they need
   * no call any more.
   */
  prune(): void {
    for (const [projectId, state] of this.projects) {
      const used = new Set([...usedByAgents(state), ...this.terminals.sessions(projectId)]);
      for (const id of state.ended.keys()) if (!used.has(id)) state.ended.delete(id);
      if (state.current && !this.isLive(state.current)) state.current = null;
      for (const [id, s] of state.sessions) {
        if (s.revoked || s.expiresAt === null || s.expiresAt > this.now()) continue;
        this.sayEnded(s, EXPIRED);
        s.saidExpired = true;
        // Keep the record while agents or terminals refer to it, for "restart needed", and while
        // Infisical may still accept it, so a revocation still reaches it.
        if (!used.has(id) && s.activeUntil !== null && s.activeUntil <= this.now()) state.sessions.delete(id);
      }
    }
  }

  recordError(projectId: string, message: LogText): void {
    this.state(projectId).lastError = { message, at: this.now() };
  }

  private state(projectId: string): ProjectState {
    let state = this.projects.get(projectId);
    if (!state) {
      state = {
        current: null,
        sessions: new Map(),
        queue: new SerialQueue(),
        renewing: false,
        changes: 0,
        due: [],
        refused: false,
        projectName: null,
        lastError: null,
        found: null,
        agents: new Map(),
        older: new Set(),
        ended: new Map(),
      };
      this.projects.set(projectId, state);
    }
    return state;
  }
}

/**
 * Runs `work` with a lease of its own forked from `lease`, released once `work` is done. Throws
 * `LeaseEndedError` before `work` starts when `lease` has ended: the one point where the work of a
 * launch that ran out of time stops, before it decides or changes anything.
 */
function held<T>(lease: Lease, work: (own: Lease) => T): T {
  const own = lease.fork();
  let result: T;
  try {
    result = work(own);
  } catch (error) {
    own.release();
    throw error;
  }
  if (result instanceof Promise) return result.finally(() => own.release()) as T;
  own.release();
  return result;
}

/** The session holds a service outside `reach`. */
function holdsMore(session: LiveSession, reach: readonly string[]): boolean {
  return session.services.some((name) => !reach.includes(name));
}

/** What `reach` has and the session was not asked for. */
function missing(session: LiveSession, reach: readonly string[]): string[] {
  const minted = new Set(session.minted);
  return reach.filter((name) => !minted.has(name));
}

/** The sessions the processes of a project's agents run with. */
function usedByAgents(state: ProjectState): Set<string> {
  return new Set([...state.agents.values()].flatMap((sessions) => [...sessions.values()].filter((id) => id !== null)));
}

export function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}
