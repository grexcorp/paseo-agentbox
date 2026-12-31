// Stage 2, ported from Switchboard's `server/stage2.ts`: badges for agents, the listener, and archive when done on a
// message agent's turn end, switched by the messages document. The state kept is what the last applied settings say, the listener status they left, the Paseo API a hook
// or RPC of the part handed over (always the plugin's `PaseoCalls`), and the listener. While the job is turned off here,
// stage 2 counts as off: no badge, no instructions, nothing listens. Otherwise the listen port is the lock against any
// other program: while another server holds it, the part tries again every
// `portRetryMs` and does nothing meanwhile (`portFor`); with keys this start refused it never binds a listen target
// set, so it does nothing then either. While the settings cannot be read, stage 2 is off and the part reads them again
// every `settingsRetryMs`. Once the plugin's stop has begun, the listener closes and
// nothing opens it again.
import type { PluginHookPayload, PluginHookResult, PluginSettings } from "@getpaseo/plugin/server";
import type { output as ZodOutput } from "zod";
import { bindRetried, type NotListeningReason, type listenerStatusRpc } from "../../shared/switchboard/rpc";
import { agentScheduleRules, type Settings, type settingsDefinition } from "../../shared/switchboard/settings";
import { ApplyRetries, type Apply } from "../apply-retries";
import type { LogText } from "../log-text";
import type { Registration } from "../lifetime";
import type { PaseoCalls, PluginHost } from "../stop";
import type { CliRunner } from "./agent-schedules";
import { readInstructions, type LastRead, type Told } from "./instructions";
import { BADGE_VARIABLE, badgeFor, type SwitchboardKeys } from "./keys";
import type { Limits } from "./limits";
import { createListener, listenTarget, sameTarget, type ListenTarget, type ListenerLimits } from "./listener";
import type { Reads, ReadsModule } from "./reads";
import { requestReads, type RequestLimits } from "./request-decision";
import { createRequestHandler } from "./requests";
import type { TurnAfter } from "./run-decision";
import { createSerialQueue } from "./serial";
import type { ThreadState } from "./thread-state";
import { doneText, listenerText, PROJECTS_VARIABLE, SCHEDULES_VARIABLE, stage2Text } from "./texts";
import { archiveDone, type DoneResult } from "./writes";

type OpenRequest = PluginHookPayload<"agent.open.before">["request"];
type OpenResult = PluginHookResult<"agent.open.before">;

export type Stage2Limits = ListenerLimits &
  RequestLimits &
  Pick<Limits, "instructionsMs" | "portRetryMs" | "settingsRetryMs">;

/** Why the listener is not listening: the list in `shared/switchboard/rpc.ts`; a `TargetProblem` it lacks fails the typecheck. */
export type { NotListeningReason };

type WithoutText<T> = T extends unknown ? Omit<T, "text"> : never;

/**
 * The listener as the part last applied the settings: the messages screen's status without its line. A reason carries
 * at most an error code, never a message.
 */
export type ListenerStatus = WithoutText<ZodOutput<typeof listenerStatusRpc.output>>;

const notListening = (reason: NotListeningReason, code: string | null = null): ListenerStatus => ({
  state: "not-listening",
  reason,
  code,
});

/**
 * Whether the listen port lets the part do the job: `ours` when it needs none or holds it, `waiting` while
 * another server may hold it, `refused` while keys this start refused keep the part from ever binding it.
 */
export type PortState = "ours" | "waiting" | "refused";

export interface Stage2Deps {
  /**
   * The part's keys once opened, or null when they cannot be used (stage 2 then stays off). Read at every apply.
   */
  keys(): Promise<SwitchboardKeys | null>;
  /** The part's count of thread replies once opened, or null when it cannot be used (stage 2 then stays off). */
  threads(): Promise<ThreadState | null>;
  /** The messages document, for its changes; it is read through `reads`. */
  document: PluginSettings<typeof settingsDefinition.schema>;
  reads: ReadsModule;
  /** The part's one runner of Paseo's CLI, for the schedules' creates and deletes. */
  cli: CliRunner;
  /** The plugin's way to Paseo, for the owner's push about a new agent schedule. */
  host: Pick<PluginHost, "notify">;
  /** Whether the job is this plugin's under `settings` (`jobAssigned`); the listener opens only then. */
  assigned(settings: Settings): boolean;
  /** Whether the part does the job under `settings`: not turned off, and the port is the part's (`portFor`). */
  active(settings: Settings): boolean;
  /**
   * The part's registration with the plugin's lifetime: its clock, the deadline of the agent instructions' reads, the
   * next read of settings that could not be read, and its stop: once that has begun, the listener closes and no move opens it.
   */
  stop: Pick<Registration, "begun" | "signal" | "time" | "deadline" | "later">;
  /** Sets the next try of a failed bind (`bindRetried`): the part's registration (`SwitchboardDeps.portRetry`). */
  retry: Pick<Registration, "later">;
  limits: Stage2Limits;
  /** The part's log; the lines are built in `texts.ts`. */
  log(line: LogText): void;
}

type Wanted = (
  { enabled: boolean; target: ListenTarget } | { enabled: boolean; target: null; status: ListenerStatus }
) & {
  anyInstructions: boolean;
  /** The settings applied; null when they could not be read or are invalid. */
  values: Settings | null;
};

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
  /** The listener as last applied; replaced on every apply, and `pending` until the first. */
  let status: ListenerStatus = { state: "pending" };
  /** The settings last applied, null before the first apply and while they cannot be read. */
  let applied: Settings | null = null;
  /**
   * While `applied` is null as a change can't be read: the settings last read before, or by an open since, where the part
   * did the job by them. Agents go on getting the text by them, never a badge (SM3). Else null.
   */
  let lastTold: Settings | null = null;
  /** What the opens' reads last found (`readInstructions`). */
  const lastRead: LastRead = { projects: null, projectOf: new Map() };
  /**
   * Whether the last apply found the keys or the count of thread replies unusable: then stage 2 never listens, and
   * with a listen target set the part does no job at all (`portFor`).
   */
  let storeRefused = false;
  /**
   * The listen target the last apply bound or tried, whether it found the port not the part's, and whether the part
   * tries it again (`bindRetried`).
   */
  let port: { target: ListenTarget; taken: boolean; again: boolean } | null = null;
  /** The next try, of a failed bind or of settings that could not be read. */
  const retries = new ApplyRetries((of) => void applySaved(of));

  const handle = createRequestHandler({
    keys: () => keys,
    threads: () => threads,
    limits: deps.limits,
    reads: requestReads(deps.reads),
    cli: deps.cli,
    host: deps.host,
    paseo: () => paseo,
    stopped,
    active: deps.active,
    now: () => deps.stop.time.wall(),
    time: deps.stop,
    log,
  });
  const listener = createListener({ limits: deps.limits, handler: handle, stopped, log });

  /** What the saved settings ask for: badges on or off, and where to listen; without a target, the status that says why. */
  async function wanted(): Promise<Wanted> {
    keys = await deps.keys();
    threads = await deps.threads();
    storeRefused = keys === null || threads === null;
    // A read that fails or runs over the limit counts as unread; a late result is ignored.
    const state = await deps.reads.settings();
    const firstUnread = retries.readEnded(state.state === "unread");
    if (state.state === "unread") {
      if (firstUnread) log(stage2Text.settingsUnread);
      return {
        enabled: false,
        target: null,
        status: notListening("settings-unread"),
        anyInstructions: false,
        values: null,
      };
    }
    if (state.state === "invalid") {
      log(stage2Text.settingsInvalid);
      return {
        enabled: false,
        target: null,
        status: notListening("settings-invalid"),
        anyInstructions: false,
        values: null,
      };
    }
    const { values } = state;
    if (!deps.assigned(values))
      return { enabled: false, target: null, status: { state: "not-here" }, anyInstructions: false, values };
    if (!values.stage2Enabled)
      return { enabled: false, target: null, status: { state: "off" }, anyInstructions: false, values };
    const target = listenTarget(values.listenAddress, values.listenPort);
    if (storeRefused) {
      // With a listen target the part does no job at all then (`portFor`); refused keys are named in the status as
      // such. A count of thread replies that cannot be read is named in the log.
      const reason = typeof target !== "string" && keys === null ? "keys-refused" : "store-refused";
      return { enabled: false, target: null, status: notListening(reason), anyInstructions: false, values };
    }
    const instructions =
      values.pairs.length > 0 ||
      Object.keys(values.agentSchedules).some((id) => agentScheduleRules(values, id) !== null);
    if (typeof target === "string") {
      log(listenerText.invalidTarget(target));
      return { enabled: true, target: null, status: notListening(target), anyInstructions: instructions, values };
    }
    return { enabled: true, target, anyInstructions: instructions, values };
  }

  /**
   * Whether the listen port lets the part do the job under `settings`: the port is the lock against any other program
   * that serves it, so the two never act at once. `ours` when the settings name no listen target (stage 2 off, or no valid
   * address and port), when the part listens on the one they name, or when its bind there failed for another reason
   * than the port being in use (no one listens there then). `waiting` while the bind on it is still to come, or found
   * the port in use (EADDRINUSE): another server still listens there. `refused` when they name one but the last apply
   * found the keys or the count of thread replies unusable: the part never binds then, so it cannot learn whether
   * another server holds the port, and does no job at all (fail closed; no probe bind, which could take the port from
   * that server for a moment). Decided on the settings the caller read, against what the last apply found, so a
   * change of target counts as waiting until the part has bound the new one.
   */
  function portFor(settings: Settings): PortState {
    if (!settings.stage2Enabled) return "ours";
    const target = listenTarget(settings.listenAddress, settings.listenPort);
    if (typeof target === "string") return "ours";
    if (storeRefused) return "refused";
    if (port === null || !sameTarget(port.target, target)) return "waiting";
    return port.taken ? "waiting" : "ours";
  }

  /**
   * Whether a bind's outcome leaves the port to someone else: anything but listening, except a failure with a known code
   * other than EADDRINUSE (no one can listen there then).
   */
  const leftTaken = (moved: ListenerStatus): boolean =>
    moved.state !== "listening" &&
    !(moved.state === "not-listening" && moved.code !== null && moved.code !== "EADDRINUSE");

  /**
   * Applies the settings as saved, one change after another, and replaces the status. Never rejects. A retry gives the
   * apply it is `of` (`ApplyRetries`): once a change was saved since, it applies nothing, so no retry opens what a change
   * saved meanwhile turned off.
   */
  function applySaved(of?: Apply): Promise<void> {
    chain = chain
      .then(async () => {
        if (stopped() || of?.superseded()) return;
        const apply = retries.begin();
        const next = await wanted();
        if (stopped() || of?.superseded()) return;
        const told = badgeKeys() !== null && anyInstructions ? applied : null;
        lastTold = retries.lastReadFailed ? (lastTold ?? told) : null;
        enabled = next.enabled;
        anyInstructions = next.anyInstructions;
        applied = next.values;
        const moved = await listener.moveTo(next.target);
        status = next.target === null ? next.status : moved;
        const taken = leftTaken(moved);
        // Tried again until the server that holds the port has stopped, or the host has the address.
        const again = taken || (moved.state === "not-listening" && bindRetried(moved.code));
        port = next.target === null ? null : { target: next.target, taken, again };
        if (stopped() || closing !== null) return;
        if (port?.again) retries.later(deps.retry, deps.limits.portRetryMs, apply);
        // The settings could not be read: again, until they can be; nothing listens meanwhile.
        else if (retries.lastReadFailed) retries.later(deps.stop, deps.limits.settingsRetryMs, apply);
      })
      .catch(async (error: unknown) => {
        enabled = false;
        applied = null;
        lastTold = null;
        port = null;
        status = notListening("apply-failed");
        log(stage2Text.applyFailed(error));
        await listener.moveTo(null);
      });
    return chain;
  }

  /** The keys while the settings last applied give agents a badge: stage 2 on and the part doing the job; else null. */
  const badgeKeys = (): SwitchboardKeys | null =>
    enabled && applied !== null && portFor(applied) === "ours" ? keys : null;

  /**
   * The `agent.open.before` handler for an interactive open: the badge from memory, and the agent instructions
   * (`instructions.ts`) for an open in a workspace while the settings last applied hold a pair rule or a project with
   * schedules set by agents on, unless the provider says it does not apply appended texts. Only those reads make an
   * agent's start wait, for at most `instructionsMs`; in place of one that fails or runs late stands what was last read
   * (SM3). The badge is decided again after them, on the settings applied by then: Turn Off (a document that no longer gives
   * the job here), or the stop, while they ran leaves the start as it is. While a change of the settings can't be read, the
   * agent gets the text by `lastTold` and no badge. It keeps everything the request holds, earlier handlers' variables and
   * texts too, and only adds, but for its own variables: one already there is replaced by the agent's own, or taken out (SL1).
   * Never rejects.
   */
  async function openBefore(request: OpenRequest, api: PaseoCalls): Promise<OpenResult> {
    const values = badgeKeys() === null ? lastTold : applied;
    if (values === null) return undefined;
    const { workspaceId } = request;
    // Paseo before 0.21 sends no capabilities: the text is added as there.
    const appends = request.capabilities?.appendSystemPrompt !== false;
    let told: Told | null = null;
    if ((anyInstructions || values === lastTold) && appends && workspaceId !== null && workspaceId !== "") {
      // The reads run at once, each under `instructionsMs`, and share it as one deadline, so together they take no longer.
      const time = {
        deadline: deps.stop.deadline(deps.limits.instructionsMs),
        paseoMs: deps.limits.instructionsMs,
        cliMs: deps.limits.instructionsMs,
      };
      try {
        const reads = deps.reads.on(api, time);
        const settings = reads.settings();
        const read = await readInstructions({ ...reads, settings: () => settings }, workspaceId, values, lastRead);
        told = read.told;
        const now = await settings;
        // What this open read counts for the next one too: a route it saw gone, or messages turned off.
        if (values === lastTold && now.state !== "unread")
          lastTold = now.state === "ready" && deps.assigned(now.values) ? now.values : null;
        if (read.failed !== null) log(stage2Text.instructionsUnread(request.agentId, read.failed.error));
      } catch (error) {
        log(stage2Text.instructionsUnread(request.agentId, error));
      } finally {
        time.deadline.release();
      }
    }
    // The last check before the start gets anything: the settings applied now, not those before the reads.
    const held = badgeKeys();
    if (held === null && (lastTold === null || told === null)) return undefined;
    const {
      [BADGE_VARIABLE]: _badge,
      [PROJECTS_VARIABLE]: _projects,
      [SCHEDULES_VARIABLE]: _schedules,
      ...env
    } = request.env;
    const badge: Record<string, string> = held === null ? {} : { [BADGE_VARIABLE]: badgeFor(held, request.agentId) };
    const badged = { ...request, env: { ...env, ...told?.variables, ...badge } };
    if (told === null) return badged;
    return { ...badged, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), told.text] };
  }

  /**
   * Keeps the Paseo API a hook or RPC of the part, or the plugin's own client, handed over. Every one is the plugin's
   * `PaseoCalls`, so the first stays.
   */
  function keepPaseo(api: PaseoCalls): void {
    paseo ??= api;
  }

  const doneQueue = createSerialQueue();

  /** The log line for archive when done, or null for an agent it does not concern. */
  function doneLine(agentId: string, result: DoneResult): LogText | null {
    if (result.kind === "archived") return doneText.archived(agentId);
    if (result.kind === "failed") return doneText.archiveFailed(agentId, result.error);
    const { decided } = result;
    if (decided.reason === "agent-unreadable") return doneText.agentUnread(agentId, decided.error);
    if (decided.reason === "settings-unreadable") return doneText.settingsUnread(agentId, decided.error);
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
          threads: () => threads,
          stopped,
          active: deps.active,
          time: deps.stop,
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
    lastTold = null;
    retries.cancel();
    Promise.resolve(unsubscribe()).catch((error: unknown) => log(stage2Text.unsubscribeFailed(error)));
    return (closing ??= listener.shutdown());
  };

  void applySaved();
  const unsubscribe = deps.document.subscribe(() => {
    retries.changed();
    return applySaved();
  });
  // The listener closes when the stop begins, not only when the part's close() is called.
  if (deps.stop.begun) void shutdown();
  else deps.stop.signal.addEventListener("abort", () => void shutdown(), { once: true });

  return {
    openBefore,
    keepPaseo,
    turnAfter,
    /** The listener status as last applied, from memory only. */
    listenerStatus: (): ListenerStatus => status,
    portFor,
    /** Whether the part tries the last failed bind again by itself, so that `portFor`'s answer may change. */
    retrying: (): boolean => port?.again === true,
    /**
     * Resolves once the settings applies begun by now have ended, the bind they try included; never rejects. Until
     * then `portFor` may answer `waiting` only because the bind has not come yet (the first one after a start).
     */
    settled: (): Promise<void> => chain,
    /**
     * Stops applying settings and closes the listener for good. Resolves once no listener is bound: it waits for a
     * listener move under way, not for a settings read under way.
     */
    close: shutdown,
  };
}
