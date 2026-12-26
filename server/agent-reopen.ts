// Opens agents again by itself whose session ended or was replaced (S11). Paseo starts the process of an open chat
// again with the variables the chat was opened with, without asking the plugin: only a reload gives it another session.
// A reload ends the chat's process and all that runs in it, so it waits until the chat rests.

import type { Registration } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import type { AgentToReopen } from "./sessions";
import { messageOf } from "../shared/one-line";
import type { PaseoCalls } from "./stop";

/** How long one read of an agent or its workspace may take. */
const LOOK_MS = 5_000;
/** How long one reload may take before the next agent's turn comes. */
const RELOAD_MS = 60_000;
/** After what failed (no session to be had, a reload), it is not tried again for this long. */
export const REOPEN_AGAIN_MS = 5 * 60_000;
/** From a session's end, or a turn's, to the look at its agents: Paseo settles the turn, and changes come together. */
export const REOPEN_SOON_MS = 1_000;

type AgentSnapshot = NonNullable<Awaited<ReturnType<ReturnType<PaseoCalls["agents"]["ref"]>["refresh"]>>>["agent"];

/**
 * Whether anything of the agent itself runs, waits for an answer or comes next, as Paseo's snapshot of it says. Its
 * heartbeats belong to Paseo's daemon and outlive a reload. What it does not name are subagents that run on after the
 * chat's turn (`rests`).
 */
export function busy(agent: AgentSnapshot): boolean {
  const { backgroundWork: work } = agent;
  return (
    (agent.status !== "idle" && agent.status !== "error") ||
    Boolean(agent.activeTurn) ||
    agent.nextTurnPending === true ||
    agent.pendingPermissions.length > 0 ||
    (work !== undefined && work.count > (work.heartbeatCount ?? 0))
  );
}

/**
 * The states of a workspace in which something may run in it that no agent's snapshot names: a chat's subagent makes it
 * `running`, which the two others can hide.
 */
const MAY_RUN = new Set(["running", "needs_input", "failed"]);

export interface AgentReopenerOptions {
  lifetime: Registration;
  /** Paseo as the last call brought it; null until the first one after a start. */
  paseo: () => PaseoCalls | null;
  /** The agents to open again, as of now (`SessionManager.agentsToReopen`). */
  waiting: () => AgentToReopen[];
  /** Forgets an agent Paseo no longer has open. */
  forget: (agentId: string) => void;
  /** Makes sure the project has a session to give its agents, or none assigned any more. */
  ready: (projectId: string) => Promise<void>;
  now: () => number;
  log: (line: LogText) => void;
}

export class AgentReopener {
  private running = false;
  /** Asked for while a round ran: another follows it. */
  private again = false;
  private planned = false;
  /** Until when a project or an agent is left alone after a failure. */
  private readonly notBefore = new Map<string, number>();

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

  /** A round now, in the background: every waiting agent that rests is opened again, one after another. */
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
    for (const { projectId, agentId, why } of waiting()) {
      if (lifetime.begun) return;
      if (this.notBefore.has(projectId) || this.notBefore.has(agentId)) continue;
      if (!(await this.rests(paseo, agentId)) || !(await this.hasSession(projectId))) continue;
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
      const workspace = await lifetime.within(LOOK_MS, paseo.workspaces.ref(workspaceId).refresh(), late);
      return workspace !== null && !MAY_RUN.has(workspace.status);
    } catch {
      return false;
    }
  }

  private async hasSession(projectId: string): Promise<boolean> {
    const { log, now, ready } = this.options;
    try {
      await ready(projectId);
      return true;
    } catch (error) {
      this.notBefore.set(projectId, now() + REOPEN_AGAIN_MS);
      log(logLine`agents of project ${outside(projectId)} stay without access: no session for them: ${failure(error)}`);
      return false;
    }
  }

  private async reopen(paseo: PaseoCalls, agentId: string, why: string): Promise<void> {
    const { forget, lifetime, log, now, waiting } = this.options;
    try {
      await lifetime.within(RELOAD_MS, paseo.agents.ref(agentId).reload(), {
        reject: () => new Error("not answered in time"),
      });
      log(logLine`agent ${outside(agentId)} opened again by itself: ${outside(why)}`);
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

/** Whether a reload failed because Paseo no longer has the agent. */
export const goneFromPaseo = (error: unknown): boolean => /not found|unknown agent|archived/i.test(messageOf(error));
