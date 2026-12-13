// The Switchboard part, moved into this plugin: scheduled runs (stage 1), messages between projects
// (stage 2) and schedules set by agents (stage 3). `createPlugin` starts it once, after the vault's own
// hooks, and awaits its `close()` in the stop. It reaches Paseo only through the plugin's `PluginHost`
// (and the `PaseoCalls` its handlers get), files only through the plugin's `DataFolder` and Paseo's CLI
// only through the plugin's one `PaseoCli`. While the messages document's `activeIn` is not
// `agent-vault`, Switchboard still does the job: the part changes nothing in Paseo and its RPCs still
// answer reads (the schedule list runs the CLI's `schedule ls`); a start with no stored secret still
// writes the keys (docs/invariants.md, SC2).
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import { instructionsRpc, listenerStatusRpc, schedulesRpc, setTokenRpc, tokenStatusRpc } from "../../shared/switchboard/rpc";
import { settingsDefinition, type Settings } from "../../shared/switchboard/settings";
import type { DataFolder } from "../data-dir";
import type { PaseoCli } from "../paseo-cli";
import type { PaseoCalls, PluginHost, StopState } from "../stop";
import { instructionsFor } from "./instructions";
import { SwitchboardKeys, sha256 } from "./keys";
import { DEFAULT_LIMITS, type Limits } from "./limits";
import { createReads, type Reads, type ReadTime } from "./reads";
import { readScheduleList } from "./schedule-list";
import { createStage1 } from "./stage1";
import { createStage2 } from "./stage2";
import type { TurnAfter } from "./run-decision";
import {
  carriesScreenText,
  listenerStatusText,
  oneLine,
  partText,
  rpcError,
  rpcText,
  stage1Text,
  stage2Text,
  type ScreenText,
} from "./texts";

export interface SwitchboardDeps {
  /** The plugin's data folder; the part's keys are in its `switchboard/`. */
  data: DataFolder;
  /** The plugin's stop, for background work. */
  stop: StopState;
  /** The one runner of Paseo's CLI. */
  cli: PaseoCli;
  /** The clock. */
  now: () => Date;
  /** The plugin's log; the part's lines are built in `texts.ts` and handed on one line each. */
  log: (line: string) => void;
  /** The daemon's environment. */
  env: NodeJS.ProcessEnv;
  /** Any of the part's limits (`limits.ts`); replaceable for tests. */
  limits?: Partial<Limits>;
}

export interface Switchboard {
  /** Ends the part's work; the plugin's stop awaits it. Never rejects. */
  close(): Promise<void>;
}

/** An RPC's answer as `PluginHost.handle` takes it (the SDK's `PluginWireInput`, which its root does not export). */
type Wire<Value> = Value extends Uint8Array ? Uint8Array : Value;

/** What an RPC's handler gets of its one time limit: its reads, each with what is left of it. */
interface RpcTime {
  reads: Reads;
}

/**
 * Whether the part does the job under `settings`: only once the owner moved it here. Task 10's port lock
 * joins this check; every decision before a write asks it.
 */
const doesTheJob = (settings: Settings): boolean => settings.activeIn === "agent-vault";

export function createSwitchboard(host: PluginHost, deps: SwitchboardDeps): Switchboard {
  const { now } = deps;
  // Every line the part logs, whatever its modules put into it (an ID from the messages document or from
  // Paseo), stays on one line: no value can start a line of its own.
  const log = (line: string): void => deps.log(oneLine(line));
  const limits: Limits = { ...DEFAULT_LIMITS, ...deps.limits };
  // Paseo serves the document to the settings screens; the part only reads it and follows its changes.
  const document = host.registerSettings(settingsDefinition);
  const reads = createReads({ settings: document, cli: deps.cli, limits });
  // The keys, or null when the private folder cannot be used: then messages and agent schedules stay off
  // as long as this start runs, as Switchboard's stages 2 and 3 did without their store (keys that do not
  // belong together stay refused at every start, until they are stored again). Stage 1 runs without them,
  // with no agent schedule.
  let opened: SwitchboardKeys | null = null;
  const keys: Promise<SwitchboardKeys | null> = SwitchboardKeys.open(deps.data).then(
    (value) => (opened = value),
    (error: unknown) => {
      log(partText.keysUnusable(error));
      return null;
    },
  );

  // Stage 1 reads Paseo's schedule list under the time limit for one Paseo call, as its other reads.
  const runTime: ReadTime = { paseoMs: () => limits.paseoCallMs, cliMs: () => limits.paseoCallMs };
  const stage1 = createStage1({
    reads: (paseo) => reads.on(paseo, runTime),
    secret: () => opened?.secret ?? null,
    active: doesTheJob,
    host,
    now,
    paseoCallMs: limits.paseoCallMs,
    log,
  });

  // Stage 2: the badge and the instructions at an agent's open, and the listener; off while the part does not do the job.
  const stage2 = createStage2({ keys, document, reads, active: doesTheJob, stop: deps.stop, now, limits, log });

  /**
   * The reads of one turn's end under the turn handler's one time limit, started when the handler begins: each read
   * gets what is left of it (no more than its own limit), so the reads together never exceed it.
   */
  const turnTime = (): ReadTime => {
    const end = Date.now() + limits.turnAfterMs;
    // At least 1 ms: a CLI time limit of 0 would mean none.
    const left = () => Math.max(1, Math.min(limits.paseoCallMs, end - Date.now()));
    return { paseoMs: left, cliMs: left };
  };

  /** Stage 1 for a scheduled run, once the part does the job; never rejects. */
  async function turnAfter(event: TurnAfter, paseo: PaseoCalls, time: ReadTime): Promise<void> {
    try {
      const settings = await reads.on(paseo, time).settings();
      if (settings.state !== "ready" || !doesTheJob(settings.values)) return;
      await keys;
      await stage1.turnAfter(event, paseo, (api) => reads.on(api, time));
    } catch (error) {
      log(stage1Text.unexpected(String(event?.agent?.id), error));
    }
  }

  // The part's turn handler never throws, so Paseo calls the Claude accounts' handler of this hook whatever the part
  // meets, and soon: its reads together take at most `turnAfterMs`, and a read started after that fails closed, so
  // the handler ends within that limit and the one write that may be under way then.
  host.addHook("agent.turn.after", async (event, { paseo }) => {
    stage2.keepPaseo(paseo);
    await turnAfter(event, paseo, turnTime());
  });

  // An agent's start waits on the part only for the agent instructions, at most `instructionsMs`. The part's handler
  // runs after the vault's, so it gets the request the vault made (its session's variables) and only adds to it.
  host.addHook("agent.open.before", async ({ request }, { paseo }) => {
    stage2.keepPaseo(paseo);
    if (request.purpose === "history") return undefined;
    return stage2.openBefore(request, paseo);
  });

  /**
   * The one time limit of an RPC, started when the RPC begins: each call it makes gets what is left
   * of it (a Paseo call no more than its own limit), so the calls together never exceed it.
   */
  const rpcTime = (paseo: PaseoCalls): RpcTime => {
    const end = Date.now() + limits.rpcMs;
    // At least 1 ms: a CLI time limit of 0 would mean none.
    const left = () => Math.max(1, end - Date.now());
    return { reads: reads.on(paseo, { paseoMs: () => Math.min(limits.paseoCallMs, left()), cliMs: left }) };
  };

  /**
   * Registers an RPC. It keeps the Paseo API for the listener and gives `handler` the RPC's one time limit. An error the handler raises with
   * `rpcError` reaches the settings screen as it is; any other is logged in one line and becomes the RPC's
   * fixed screen text `failure`, so no error's own text reaches the screen.
   */
  function rpc<I extends ZodType, O extends ZodType>(
    contract: PluginRpcContract<I, O>,
    failure: ScreenText,
    handler: (input: ZodOutput<I>, time: RpcTime) => Wire<ZodInput<O>> | Promise<Wire<ZodInput<O>>>,
  ): void {
    host.handle(contract, async (input, { paseo }) => {
      stage2.keepPaseo(paseo);
      try {
        return await handler(input, rpcTime(paseo));
      } catch (error) {
        if (carriesScreenText(error)) throw error;
        log(rpcText.failed(contract.name, error));
        throw rpcError[failure]();
      }
    });
  }

  // A read only, so it answers also while Switchboard does the job.
  rpc(schedulesRpc, "notAnswered", async (_input, { reads }) => {
    const { lsFailed, runsError, ...answer } = await readScheduleList(reads, (await keys)?.secret ?? null, now());
    if (lsFailed !== null) log(rpcText.cliFailed(schedulesRpc.name, "ls", lsFailed));
    if (!answer.runsRead) log(rpcText.runsUnread(schedulesRpc.name, runsError));
    return answer;
  });

  rpc(instructionsRpc, "listsUnread", async ({ projectId }, { reads }) => {
    const [settings, projects] = await Promise.all([reads.settings(), reads.projects()]);
    if (settings.state === "unread") throw settings.error;
    if (settings.state === "invalid") throw rpcError.settingsUnread();
    if (!projects.ok) throw projects.error;
    return { text: instructionsFor(settings.values, projectId, projects.value) };
  });

  rpc(tokenStatusRpc, "notAnswered", async () => {
    const opened = await keys;
    return { set: opened?.tokenHash() != null, usable: opened !== null };
  });

  // From memory only: no Paseo call, no CLI call.
  rpc(listenerStatusRpc, "notAnswered", () => {
    const status = stage2.listenerStatus();
    return { ...status, text: listenerStatusText(status) };
  });

  // A change, so only while the part does the job: before that, Switchboard's token counts (task 10 takes it over).
  rpc(setTokenRpc, "tokenNotStored", async ({ token }, { reads }) => {
    const settings = await reads.settings();
    if (settings.state === "unread") log(rpcText.failed(setTokenRpc.name, settings.error));
    if (settings.state !== "ready") throw rpcError.settingsUnread();
    if (!doesTheJob(settings.values)) throw rpcError.tokenSetBySwitchboard();
    const opened = await keys;
    if (opened === null) throw rpcError.storeUnusable();
    await opened.setTokenHash(sha256(token));
    log(stage2Text.tokenSet);
    return { set: true as const };
  });

  return {
    async close() {
      // A first start writes the secret; it lands before the stop is over, or not at all. The listener closes when
      // the stop begins; this waits until it has.
      await keys;
      await stage2.close();
    },
  };
}
