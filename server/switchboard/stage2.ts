// Stage 2, ported from Switchboard's `server/stage2.ts`: badges for agents, the listener, and archive when done on a
// message agent's turn end, switched by the messages document. The state kept is what the last applied settings say, the listener status they left, the Paseo API a hook
// or RPC of the part handed over (always the plugin's `PaseoCalls`), and the listener. While the part does not do the
// job (Switchboard still does it), stage 2 counts as off: no badge, no instructions, nothing listens. Once the plugin's
// stop has begun, the listener closes and nothing opens it again.
import type { PluginHookPayload, PluginHookResult, PluginSettings } from "@getpaseo/plugin/server";
import type { output as ZodOutput } from "zod";
import type { NotListeningReason, listenerStatusRpc } from "../../shared/switchboard/rpc";
import { agentScheduleRules, type Settings, type settingsDefinition } from "../../shared/switchboard/settings";
import type { PaseoCalls, PluginHost, StopState } from "../stop";
import type { CliRunner } from "./agent-schedules";
import { readInstructions } from "./instructions";
import { BADGE_VARIABLE, badgeFor, type SwitchboardKeys } from "./keys";
import type { Limits } from "./limits";
import { createListener, listenTarget, type ListenTarget, type ListenerLimits } from "./listener";
import type { Reads, ReadsModule } from "./reads";
import type { RequestLimits } from "./request-decision";
import { createRequestHandler } from "./requests";
import type { TurnAfter } from "./run-decision";
import { createSerialQueue } from "./serial";
import type { ThreadState } from "./thread-state";
import { doneText, listenerText, stage2Text } from "./texts";
import { archiveDone, type DoneResult } from "./writes";

type OpenRequest = PluginHookPayload<"agent.open.before">["request"];
type OpenResult = PluginHookResult<"agent.open.before">;

export type Stage2Limits = ListenerLimits & RequestLimits & Pick<Limits, "instructionsMs">;

/** Why the listener is not listening: the list in `shared/switchboard/rpc.ts`; a `TargetProblem` it lacks fails the typecheck. */
export type { NotListeningReason };

type WithoutText<T> = T extends unknown ? Omit<T, "text"> : never;

/**
 * The listener as the part last applied the settings: the messages screen's status without its line. A reason carries
 * at most an error code, never a message.
 */
export type ListenerStatus = WithoutText<ZodOutput<typeof listenerStatusRpc.output>>;

const notListening = (reason: NotListeningReason, code: string | null = null): ListenerStatus => ({ state: "not-listening", reason, code });

export interface Stage2Deps {
  /** The part's keys once opened, or null when they cannot be used (stage 2 then stays off). */
  keys: Promise<SwitchboardKeys | null>;
  /** The part's count of thread replies once opened, or null when it cannot be used (stage 2 then stays off). */
  threads: Promise<ThreadState | null>;
  /** The messages document, for its changes; it is read through `reads`. */
  document: PluginSettings<typeof settingsDefinition.schema>;
  reads: ReadsModule;
  /** The part's one runner of Paseo's CLI, for the schedules' creates and deletes. */
  cli: CliRunner;
  /** The plugin's way to Paseo, for the owner's push about a new agent schedule. */
  host: Pick<PluginHost, "notify">;
  /** Whether the part does the job under `settings`. */
  active(settings: Settings): boolean;
  /** The plugin's stop: once it has begun, the listener closes and no move opens it. */
  stop: StopState;
  now: () => Date;
  limits: Stage2Limits;
  /** The part's log; the lines are built in `texts.ts`. */
  log(line: string): void;
}

type Wanted = ({ enabled: boolean; target: ListenTarget } | { enabled: boolean; target: null; status: ListenerStatus }) & { anyInstructions: boolean };

export function createStage2(deps: Stage2Deps) {
  const { log } = deps;
  const stopped = () => deps.stop.begun;
  /** Stage 2 as last applied; off until the settings were read, and off for an invalid document. */
  let enabled = false;
  /**
   * Whether the settings last applied hold any pair rule or a project with schedules set by agents on; without either,
   * no agent gets instructions.
   */
  let anyInstructions = false;
  /** The keys once opened; null before and when they cannot be used. */
  let keys: SwitchboardKeys | null = null;
  /** The count of thread replies once opened; null before and when it cannot be used. */
  let threads: ThreadState | null = null;
  let paseo: PaseoCalls | null = null;
  let chain: Promise<void> = Promise.resolve();
  /** The listener as last applied; replaced on every apply. */
  let status: ListenerStatus = { state: "off" };

  const handle = createRequestHandler({
    keys: () => keys,
    threads: () => threads,
    limits: deps.limits,
    reads: deps.reads,
    cli: deps.cli,
    host: deps.host,
    paseo: () => paseo,
    stopped,
    active: deps.active,
    now: deps.now,
    log,
  });
  const listener = createListener({ limits: deps.limits, handler: handle, stopped, log });

  /** What the saved settings ask for: badges on or off, and where to listen; without a target, the status that says why. */
  async function wanted(): Promise<Wanted> {
    keys = await deps.keys;
    threads = await deps.threads;
    // A read that fails or runs over the limit counts as unread; a late result is ignored.
    const state = await deps.reads.settings();
    if (state.state === "unread") {
      log(stage2Text.settingsUnread);
      return { enabled: false, target: null, status: notListening("settings-unread"), anyInstructions: false };
    }
    if (state.state === "invalid") {
      log(stage2Text.settingsInvalid);
      return { enabled: false, target: null, status: notListening("settings-invalid"), anyInstructions: false };
    }
    const { values } = state;
    if (!deps.active(values) || !values.stage2Enabled) return { enabled: false, target: null, status: { state: "off" }, anyInstructions: false };
    if (keys === null || threads === null) return { enabled: false, target: null, status: notListening("store-refused"), anyInstructions: false };
    const instructions = values.pairs.length > 0 || Object.keys(values.agentSchedules).some((id) => agentScheduleRules(values, id) !== null);
    const target = listenTarget(values.listenAddress, values.listenPort);
    if (typeof target === "string") {
      log(listenerText.invalidTarget(target));
      return { enabled: true, target: null, status: notListening(target), anyInstructions: instructions };
    }
    return { enabled: true, target, anyInstructions: instructions };
  }

  /** Applies the settings as saved, one change after another, and replaces the status. Never rejects. */
  function applySaved(): Promise<void> {
    chain = chain
      .then(async () => {
        if (stopped()) return;
        const next = await wanted();
        if (stopped()) return;
        enabled = next.enabled;
        anyInstructions = next.anyInstructions;
        const moved = await listener.moveTo(next.target);
        status = next.target === null ? next.status : moved;
      })
      .catch(async (error: unknown) => {
        enabled = false;
        status = notListening("apply-failed");
        log(stage2Text.applyFailed(error));
        await listener.moveTo(null);
      });
    return chain;
  }

  /**
   * The `agent.open.before` handler for an interactive open: the badge from memory, and the agent instructions
   * (`instructions.ts`) for an open in a workspace while the settings last applied hold a pair rule or a project with
   * schedules set by agents on, unless the provider says it does not apply appended texts. Only those reads make an
   * agent's start wait, for at most `instructionsMs`; a read that fails or runs late only leaves the text out. It keeps
   * everything the request holds, earlier handlers' variables and texts too, and only adds. Never rejects.
   */
  async function openBefore(request: OpenRequest, api: PaseoCalls): Promise<OpenResult> {
    if (!enabled || keys === null) return undefined;
    const badged = { ...request, env: { ...request.env, [BADGE_VARIABLE]: badgeFor(keys, request.agentId) } };
    const { workspaceId } = request;
    // Paseo before 0.21 sends no capabilities: the text is added as there.
    const appends = request.capabilities?.appendSystemPrompt !== false;
    if (!anyInstructions || !appends || workspaceId === null || workspaceId === "") return badged;
    let text: string | null;
    try {
      const time = { paseoMs: () => deps.limits.instructionsMs, cliMs: () => deps.limits.instructionsMs };
      // The reads run at once, each under `instructionsMs`, so together they take no longer.
      text = await readInstructions(deps.reads.on(api, time), workspaceId);
    } catch (error) {
      log(stage2Text.instructionsUnread(request.agentId, error));
      text = null;
    }
    return text === null ? badged : { ...badged, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), text] };
  }

  /** Keeps the Paseo API a hook or RPC of the part handed over. Every one is the plugin's `PaseoCalls`, so the first stays. */
  function keepPaseo(api: PaseoCalls): void {
    paseo ??= api;
  }

  const doneQueue = createSerialQueue();

  /** The log line for archive when done, or null for an agent it does not concern. */
  function doneLine(agentId: string, result: DoneResult): string | null {
    if (result.kind === "archived") return doneText.archived(agentId);
    if (result.kind === "failed") return doneText.archiveFailed(agentId, result.error);
    const { decided } = result;
    if (decided.reason === "agent-unreadable") return doneText.agentUnread(agentId, decided.error);
    return decided.quiet ? null : doneText.kept(agentId, decided.reason);
  }

  /**
   * The `agent.turn.after` handler of archive when done, with `reads` under the turn handler's one time limit. It
   * never throws; one turn end of an agent is handled at a time.
   */
  function turnAfter(event: TurnAfter, api: PaseoCalls, reads: (paseo: PaseoCalls) => Reads): Promise<void> {
    const agentId = event.agent.id;
    return doneQueue.run(agentId, async () => {
      try {
        const done = {
          reads,
          secret: () => keys?.secret ?? null,
          threads: () => threads,
          stopped,
          active: deps.active,
          paseoCallMs: deps.limits.paseoCallMs,
        };
        const line = doneLine(agentId, await archiveDone(done, event, api));
        if (line !== null) log(line);
      } catch (error) {
        log(doneText.unexpected(agentId, error));
      }
    });
  }

  /** The listener closed for good; started once, when the stop begins or the part closes. */
  let closing: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    enabled = false;
    unsubscribe();
    return (closing ??= listener.shutdown());
  };

  void applySaved();
  const unsubscribe = deps.document.subscribe(() => applySaved());
  // The listener closes when the stop begins, not only when the part's close() is called.
  if (deps.stop.begun) void shutdown();
  else deps.stop.signal.addEventListener("abort", () => void shutdown(), { once: true });

  return {
    openBefore,
    keepPaseo,
    turnAfter,
    /** The listener status as last applied, from memory only. */
    listenerStatus: (): ListenerStatus => status,
    /**
     * Stops applying settings and closes the listener for good. Resolves once no listener is bound: it waits for a
     * listener move under way, not for a settings read under way.
     */
    close: shutdown,
  };
}
