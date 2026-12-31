// Gives agents another session by itself whose own ended, was replaced or lacks services added since (S11). A process keeps the variables it was
// started with, so it has to end: at rest, as all that runs in it ends too. Claude's process is ended alone, as Paseo
// starts the next with the chat's next message and that one asks for its session (server/agent-starts.ts). Paseo's
// reload, which reads the whole conversation anew and so keeps a long chat closed for a minute or more, is left to the
// other providers, whose process Paseo does not start again. It also finds the chats that go on with a process from before
// the plugin was loaded, which no other part of the plugin knows of (`watch`).

import type { AgentStarts } from "./agent-starts";
import type { Registration } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import type { AgentToReopen } from "./sessions";
import { messageOf } from "../shared/one-line";
import type { PaseoCalls } from "./stop";

/** How long one read of an agent or its workspace may take. */
const LOOK_MS = 5_000;
/** The same for an agent that is told to go on right after, whose reload has to fit in the time of that too. */
const BEHIND_MS = 2_000;
/** How long Paseo has to see that an agent's process ended: it took 2 ms at rest, more on a busy computer. */
const SEEN_MS = 1_000;

/** How long one end of a process, or one reload, may take before the next agent's turn comes. */
const CHANGE_MS = 60_000;
/** After what failed (no session to be had, a reload), it is not tried again for this long. */
export const REOPEN_AGAIN_MS = 5 * 60_000;
/** From a session's end, or a turn's, to the look at its agents: Paseo settles the turn, and changes come together. */
export const REOPEN_SOON_MS = 1_000;
/** From Paseo's question for a chat it has open to the look whether its process stayed, and then between two looks. */
export const OLDER_LOOK_MS = 20_000;

type AgentSnapshot = NonNullable<Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["refresh"]>>>["agent"];

/**
 * Whether anything of the agent itself runs, waits for an answer or comes next, as Paseo's snapshot of it says. Its
 * heartbeats belong to Paseo's daemon and outlive a reload. One that is closed has no process, so nothing of it runs. What
 * the snapshot does not name are subagents that run on after the chat's turn (`rests`).
 */
export function works(agent: AgentSnapshot): boolean {
  const work = agent.backgroundWork;
  return (
    (agent.status !== "idle" && agent.status !== "error" && agent.status !== "closed") ||
    Boolean(agent.activeTurn) ||
    agent.nextTurnPending === true ||
    agent.pendingPermissions.length > 0 ||
    (work !== undefined && work.count > (work.heartbeatCount ?? 0))
  );
}

/**
 * Whether the agent must be left alone: it works (`works`), or has no process to end. A background agent always counts as
 * working: Paseo leaves it out of its workspace's state, so nothing would tell of its subagents. Paseo's own look after
 * idle agents, which knows them, ends its process after an hour.
 */
export function busy(agent: AgentSnapshot): boolean {
  return agent.background === true || agent.status === "closed" || works(agent);
}

/**
 * Whether an item of an agent's background work is Paseo's daemon's (a heartbeat, a watch on a pull request), not the
 * process's: as `isDaemonBackgroundWorkItem` of Paseo 0.23.0 tells them. These outlive the process, and don't keep Paseo
 * from opening the chat anew.
 */
export const isDaemons = ({ id }: { id: string }): boolean => id.startsWith("heartbeat:") || id.startsWith("daemon:");

/**
 * The states of a workspace in which something may run in it that no agent's snapshot names: a chat's subagent makes it
 * `running`, which the two others can hide.
 */
const MAY_RUN = new Set(["running", "needs_input", "failed"]);

/** Whether nothing runs in `workspace` that no agent's snapshot names; one Paseo doesn't know may hold anything. */
export const workspaceRests = (workspace: { status: string } | null): boolean =>
  workspace !== null && !MAY_RUN.has(workspace.status);

/** What a change of an agent's Claude account goes by (`AgentReopener.changeAccount`). */
export interface AccountChange {
  /** Whether it is still to be made: looked at right before the agent's process is ended or its chat reloaded. */
  holds: () => boolean;
  /** Told right before the process is ended, or when there is none: the agent has no process with its last account. */
  ends: () => void;
}

export interface AgentReopenerOptions {
  lifetime: Registration;
  /** Paseo's calls, or null while there are none after a start (`Lifetime.paseoSeen`). */
  paseo: () => PaseoCalls | null;
  /** The agents to open again, as of now (`SessionManager.agentsToReopen`). */
  waiting: () => AgentToReopen[];
  /** Forgets the sessions of an agent that has no process, or that Paseo no longer has open. */
  forget: (agentId: string) => void;
  /** Forgets only the session of the agent's open. */
  forgetOpen: (agentId: string) => void;
  /** Notes that the agent, of the project, goes on with a process from before the plugin was loaded; null, that it doesn't. */
  noteOlder: (agentId: string, projectId: string | null) => void;
  /** The project whose sessions the agents of a workspace get; null when they get none. */
  projectOf: (paseo: PaseoCalls, workspaceId: string) => Promise<string | null>;
  starts: Pick<AgentStarts, "way" | "end" | "silent" | "startsAgain">;
  /** Makes sure the project has a session to give its agents (`added`: with every service added), or none assigned any more. */
  ready: (projectId: string, added: boolean) => Promise<void>;
  /** The session (its ID) that is there for that already, whoever had it fetched; null without one. */
  there: (projectId: string, added: boolean) => string | null;
  now: () => number;
  log: (line: LogText) => void;
}

export class AgentReopener {
  private running = false;
  /** Asked for while a round ran: another follows it. */
  private again = false;
  private planned = false;
  /** Until when an agent is left alone after a failure. */
  private readonly notBefore = new Map<string, number>();
  /**
   * The same for the agents of a project (`sessionKey`) after `ready` failed, unless another session is there since than
   * `had`, the one there was then: with that one they would fail again.
   */
  private readonly failed = new Map<string, { until: number; had: string | null }>();
  /** The agents with a look ahead whether their process stayed (`watch`), each with what cancels it. */
  private readonly watched = new Map<string, () => void>();
  /** The agents whose older process showed itself since Paseo's last question for them. */
  private readonly shown = new Set<string>();

  constructor(private readonly options: AgentReopenerOptions) {}

  /** A round a moment from now; more calls until then share it. */
  soon(): void {
    const { lifetime, waiting } = this.options;
    if (this.planned || lifetime.begun || waiting().length === 0) return;
    this.planned = true;
    lifetime.later(REOPEN_SOON_MS, () => {
      this.planned = false;
      this.run();
    });
  }

  /**
   * Paseo asked for the variables of a chat it has open. After the plugin was loaded again it does so before the chat's
   * next message, and starts another process with them, but not while something runs in the background: then the chat
   * goes on with its old one, whose session ended with the plugin's stop, and which the plugin knows nothing of
   * (`unknownWork`). It is looked at for as long as that one works. When it no longer does, Paseo opens the chat anew with
   * its next message.
   */
  watch(agentId: string, workspaceId: string): void {
    this.shown.delete(agentId);
    this.lookLater(agentId, workspaceId);
  }

  /**
   * A turn of the chat began. Paseo may have kept its process for what no look finds, such as a subagent, and asks no
   * second time: only in this turn does that process start something in the background.
   */
  turnBegan(agentId: string, workspaceId: string): void {
    if (this.options.starts.silent(agentId) && !this.watched.has(agentId)) this.lookLater(agentId, workspaceId);
  }

  private lookLater(agentId: string, workspaceId: string): void {
    const { lifetime } = this.options;
    this.watched.get(agentId)?.();
    const cancel = lifetime.later(OLDER_LOOK_MS, () => {
      this.watched.delete(agentId);
      lifetime.background(() => this.look(agentId, workspaceId));
    });
    this.watched.set(agentId, cancel);
  }

  private async look(agentId: string, workspaceId: string): Promise<void> {
    const { lifetime, noteOlder, projectOf } = this.options;
    const paseo = this.options.paseo();
    if (!paseo) return;
    const late = { reject: () => new Error("not answered in time") };
    let works = true;
    try {
      const found = await this.unknownWork(paseo, agentId);
      const projectId =
        found === "background" ? await lifetime.within(LOOK_MS, projectOf(paseo, workspaceId), late) : null;
      // Asked about again meanwhile, it has its next look, which tells.
      if (this.watched.has(agentId)) return;
      // It may have asked while its project was read.
      works = found !== "none" && this.options.starts.silent(agentId);
      if (!works) this.shown.delete(agentId);
      else if (found === "background") this.shown.add(agentId);
      // The turn of a process that showed itself may start something else, so what is noted stays. Any other may be the
      // turn of a new one, which asks yet.
      if (!works || found === "background" || !this.shown.has(agentId)) noteOlder(agentId, works ? projectId : null);
    } catch {
      // Not read: what is noted stays, and the next look tells.
    }
    if (works && !this.watched.has(agentId)) this.lookLater(agentId, workspaceId);
  }

  /**
   * What an agent's process does that the plugin knows nothing of, as none has asked since the agent's last open: something
   * in its `background`, which a new one has only after it asked, or only its `turn`, which may also be that of a new one
   * whose box is still starting. Throws when it cannot be read.
   */
  private async unknownWork(paseo: PaseoCalls, agentId: string): Promise<"none" | "turn" | "background"> {
    const { lifetime, starts } = this.options;
    if (!starts.silent(agentId)) return "none";
    const late = { reject: () => new Error("not answered in time") };
    const ref = paseo.agents.ref(agentId);
    const agent = (await lifetime.within(LOOK_MS, ref.refresh(), late))?.agent;
    // Paseo has no list, and says so with an error, until the agent's process tells of its work for the first time.
    const items = agent?.backgroundWork?.count ? await lifetime.within(LOOK_MS, ref.backgroundWork.list(), late) : [];
    if (!starts.silent(agentId)) return "none";
    if (items.some((item) => !isDaemons(item))) return "background";
    return agent?.status === "running" ? "turn" : "none";
  }

  /**
   * Gives the agent another session now, whatever it does: a running step is interrupted. One without a process needs
   * nothing, as its next start asks.
   */
  async changeOver(paseo: PaseoCalls, agentId: string): Promise<void> {
    const { forget, noteOlder, starts } = this.options;
    const way = starts.way(agentId);
    const unknown = way === "asks" ? await this.unknownWork(paseo, agentId) : null;
    if (way === "end") await starts.end(agentId);
    else if (unknown === "none" || (unknown === "turn" && !this.shown.has(agentId))) forget(agentId);
    else {
      await paseo.agents.ref(agentId).reload();
      noteOlder(agentId, null);
    }
  }

  /**
   * As `changeOver`, for another Claude account, with which the agent is told to go on right after. Paseo reloads the
   * chat where the end of its process would be a failure in it, as something runs in its background, and where a process
   * may run that never asks (`silent`): it would go on with the account it has. `change` says until when the agent is to
   * change, and is told right before the plugin ends the process, or finds none.
   */
  async changeAccount(paseo: PaseoCalls, agentId: string, change: AccountChange): Promise<void> {
    const { lifetime, noteOlder, starts } = this.options;
    // Without a process nothing tells `way` of one that never starts again.
    if (!starts.startsAgain(agentId) || starts.silent(agentId) || (await this.worksBehind(paseo, agentId))) {
      if (!change.holds()) return;
      await paseo.agents.ref(agentId).reload();
      return noteOlder(agentId, null);
    }
    // Paseo refuses a reload once the stop has begun (P1); the end of a process nobody refuses.
    if (lifetime.begun || !change.holds()) return;
    change.ends();
    // Its next process asks by itself.
    if (starts.way(agentId) === "asks") return;
    await starts.end(agentId);
    // A message Paseo gets before it has seen the end goes to the process that is gone.
    await lifetime.within(SEEN_MS, new Promise<void>(() => undefined), { resolve: undefined });
  }

  /** Whether the agent's process has something in its background that Paseo names; also when Paseo cannot say it. */
  private async worksBehind(paseo: PaseoCalls, agentId: string): Promise<boolean> {
    const { lifetime, starts } = this.options;
    if (starts.way(agentId) === "asks") return false;
    const late = { reject: () => new Error("not answered in time") };
    const ref = paseo.agents.ref(agentId);
    try {
      const found = await lifetime.within(BEHIND_MS, ref.refresh(), late);
      if (!found) return true;
      if (!found.agent.backgroundWork?.count) return false;
      return (await lifetime.within(BEHIND_MS, ref.backgroundWork.list(), late)).some((item) => !isDaemons(item));
    } catch {
      return true;
    }
  }

  /** A round now, in the background: every waiting agent that rests gets another session, one after another. */
  run(): void {
    const { lifetime, waiting } = this.options;
    if (lifetime.begun || waiting().length === 0) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    lifetime.background(async () => {
      try {
        await this.round();
      } finally {
        this.running = false;
        if (this.again) {
          this.again = false;
          this.soon();
        }
      }
    });
  }

  private async round(): Promise<void> {
    const { lifetime, now, waiting } = this.options;
    const paseo = this.options.paseo();
    if (!paseo) return;
    for (const [key, until] of this.notBefore) if (until <= now()) this.notBefore.delete(key);
    for (const { projectId, agentId, why, added } of waiting()) {
      if (lifetime.begun) return;
      if (this.options.starts.way(agentId) === "asks") {
        // Its next process asks. Whether it has one that never will is for `look`.
        this.options.forgetOpen(agentId);
        continue;
      }
      if (this.notBefore.has(agentId) || this.pauses(projectId, added)) continue;
      if (!(await this.rests(paseo, agentId)) || !(await this.hasSession(projectId, added))) continue;
      // Fetching a session takes a while: it may work again, or have been opened by someone else meanwhile.
      if (!(await this.rests(paseo, agentId)) || !waiting().some((a) => a.agentId === agentId)) continue;
      await this.reopen(paseo, agentId, why);
    }
  }

  /** Whether the agent and all it started rest. One that cannot be read counts as working. */
  private async rests(paseo: PaseoCalls, agentId: string): Promise<boolean> {
    const { lifetime, forget } = this.options;
    const late = { reject: () => new Error("not answered in time") };
    try {
      const read = await lifetime.within(LOOK_MS, paseo.agents.ref(agentId).refresh(), late);
      if (!read || read.agent.archivedAt || read.agent.status === "closed") {
        // Without a process, it asks for its variables anew when it opens.
        forget(agentId);
        return false;
      }
      if (busy(read.agent)) return false;
      const { workspaceId } = read.agent;
      if (!workspaceId) return true;
      return workspaceRests(await lifetime.within(LOOK_MS, paseo.workspaces.ref(workspaceId).refresh(), late));
    } catch {
      return false;
    }
  }

  /** Whether the project's agents are left alone after a failure to get them a session (`failed`). */
  private pauses(projectId: string, added: boolean): boolean {
    const { now, there } = this.options;
    const failed = this.failed.get(sessionKey(projectId, added));
    if (failed === undefined || failed.until <= now()) return false;
    const session = there(projectId, added);
    return session === null || session === failed.had;
  }

  private async hasSession(projectId: string, added: boolean): Promise<boolean> {
    const { log, now, ready, there } = this.options;
    try {
      await ready(projectId, added);
      return true;
    } catch (error) {
      this.failed.set(sessionKey(projectId, added), { until: now() + REOPEN_AGAIN_MS, had: there(projectId, added) });
      log(
        added
          ? logLine`agents of project ${outside(projectId)} keep the session they have: no session for them with the services added since: ${failure(error)}`
          : logLine`agents of project ${outside(projectId)} stay without access: no session for them: ${failure(error)}`,
      );
      return false;
    }
  }

  private async reopen(paseo: PaseoCalls, agentId: string, why: string): Promise<void> {
    const { forget, lifetime, log, now, starts, waiting } = this.options;
    const ends = starts.way(agentId) === "end";
    try {
      await lifetime.within(CHANGE_MS, this.changeOver(paseo, agentId), {
        reject: () => new Error("not answered in time"),
      });
      log(
        ends
          ? logLine`process of agent ${outside(agentId)} ended at rest, its next one gets another session: ${outside(why)}`
          : logLine`agent ${outside(agentId)} opened again by itself: ${outside(why)}`,
      );
      // Its open gave it another session, or none; should it still count, a reload each round would be no help.
      if (waiting().some((a) => a.agentId === agentId)) this.notBefore.set(agentId, now() + REOPEN_AGAIN_MS);
    } catch (error) {
      if (goneFromPaseo(error)) forget(agentId);
      else {
        this.notBefore.set(agentId, now() + REOPEN_AGAIN_MS);
        log(logLine`agent ${outside(agentId)} could not be opened again: ${failure(error)}`);
      }
    }
  }
}

/** A project's key in `failed`: no session with what was added keeps no agent without access from getting one. */
const sessionKey = (projectId: string, added: boolean): string => (added ? `${projectId} added` : projectId);

/** Whether a reload failed because Paseo no longer has the agent. */
export const goneFromPaseo = (error: unknown): boolean => /not found|unknown agent|archived/i.test(messageOf(error));
