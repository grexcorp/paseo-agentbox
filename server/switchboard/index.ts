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
import { schedulesRpc } from "../../shared/switchboard/rpc";
import { settingsDefinition, type Settings } from "../../shared/switchboard/settings";
import type { DataFolder } from "../data-dir";
import type { PaseoCli } from "../paseo-cli";
import type { PaseoCalls, PluginHost, StopState } from "../stop";
import { SwitchboardKeys } from "./keys";
import { DEFAULT_LIMITS, type Limits } from "./limits";
import { createReads, type Reads, type ReadTime } from "./reads";
import { readScheduleList } from "./schedule-list";
import { createStage1 } from "./stage1";
import { carriesScreenText, oneLine, partText, rpcError, rpcText, stage1Text, type ScreenText } from "./texts";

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
  // Paseo serves the document to the settings screens; the part only reads it.
  const reads = createReads({ settings: host.registerSettings(settingsDefinition), cli: deps.cli, limits });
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

  // Stage 1 handles scheduled runs once the part does the job. It never throws, so Paseo calls the Claude
  // accounts' handler of this hook whatever stage 1 meets, and the other way round.
  host.addHook("agent.turn.after", async (event, { paseo }) => {
    try {
      const settings = await reads.settings();
      if (settings.state !== "ready" || !doesTheJob(settings.values)) return;
      await keys;
      await stage1.turnAfter(event, paseo);
    } catch (error) {
      log(stage1Text.unexpected(String(event?.agent?.id), error));
    }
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
   * Registers an RPC. It gives `handler` the RPC's one time limit. An error the handler raises with
   * `rpcError` reaches the settings screen as it is; any other is logged in one line and becomes the RPC's
   * fixed screen text `failure`, so no error's own text reaches the screen.
   */
  function rpc<I extends ZodType, O extends ZodType>(
    contract: PluginRpcContract<I, O>,
    failure: ScreenText,
    handler: (input: ZodOutput<I>, time: RpcTime) => Wire<ZodInput<O>> | Promise<Wire<ZodInput<O>>>,
  ): void {
    host.handle(contract, async (input, { paseo }) => {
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

  return {
    async close() {
      // A first start writes the secret; it lands before the stop is over, or not at all.
      await keys;
    },
  };
}
