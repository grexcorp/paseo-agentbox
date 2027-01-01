// The Switchboard part, moved into this plugin: scheduled runs (stage 1), messages between projects
// (stage 2) and schedules set by agents (stage 3). `createPlugin` starts it once, after the vault's own
// hooks; the part registers its `close()` with the plugin's lifetime, whose stop runs it. It reaches Paseo only through the plugin's `PluginHost`
// (and the `PaseoCalls` its handlers get), files only through the plugin's `DataFolder` and Paseo's CLI
// only through the plugin's one `PaseoCli`. While the messages document turns the job off here (`activeIn`:
// `jobAssigned`, invariant MT6), the part changes nothing in Paseo and its RPCs still answer reads (the schedule list
// runs the CLI's `schedule ls`); a start with no stored secret still writes the keys (invariant SC2). Otherwise the
// listen port is the lock: while another program holds it, or keys this start refused keep the part from binding the
// listen target set, the part still does nothing (`doesTheJob`).
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import {
  agentSchedulesRpc,
  deleteAgentScheduleRpc,
  instructionsRpc,
  listenerStatusRpc,
  listsRpc,
  pairNotesRpc,
  schedulesRpc,
  setTokenRpc,
  jobStatusRpc,
  threadsRpc,
  threadsThereRpc,
  tokenStatusRpc,
  type JobStatus,
} from "../../shared/switchboard/rpc";
import { jobAssigned, settingsDefinition, stage3Rules, type Settings } from "../../shared/switchboard/settings";
import { CUT_OFF_AFTER_MS, type DataFolder } from "../data-dir";
import type { Deadline } from "../deadline";
import type { Registration, Registrar } from "../lifetime";
import type { LogText } from "../log-text";
import type { PaseoCli } from "../paseo-cli";
import type { PaseoCalls, PluginHost } from "../stop";
import { everyAgentSchedule, scheduleRow, type CliDeps } from "./agent-schedules";
import { instructionsAnswer, shownInstructions } from "./instructions";
import { KeyFolder } from "./key-folder";
import { SwitchboardKeys, sha256, type KeyCheck } from "./keys";
import { DEFAULT_LIMITS, hookShares, type Limits } from "./limits";
import { createReads, type Reads, type ReadTime } from "./reads";
import { pairNotes } from "./pair-notes";
import { readScheduleList } from "./schedule-list";
import { createStage1 } from "./stage1";
import { createStage2 } from "./stage2";
import { ThreadState } from "./thread-state";
import { readThreads } from "./threads";
import type { TurnAfter } from "./run-decision";
import { limitWithin } from "./within";
import { deleteOwnerSchedule } from "./writes";
import {
  carriesScreenText,
  listenerStatusText,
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
  /**
   * The plugin's lifetime, where the part registers to close in the stop's write phase; then its stop, for background
   * work, and its one clock, which every time of the part runs on (its deadlines, its dates and the next try of a taken
   * port or of settings that could not be read).
   */
  stop: Registrar;
  /** The one runner of Paseo's CLI. */
  cli: PaseoCli;
  /** The plugin's log; the part hands it only `LogText`, each line built in `texts.ts`. */
  log: (line: LogText) => void;
  /** Any of the part's limits (`limits.ts`); replaceable for tests. */
  limits?: Partial<Limits>;
  /**
   * For tests: gets the registration the part runs under (its `own` with the stop) and answers what sets the next try
   * of a failed bind (`later`), so a test tells those tries apart from any other timer; the registration's own `later`
   * by default.
   */
  portRetry?: (registration: Registration) => Pick<Registration, "later">;
}

export interface Switchboard {
  /** Ends the part's work; the plugin's stop runs it in its write phase (`SwitchboardDeps.stop`). Never rejects. */
  close(): Promise<void>;
}

/** An RPC's answer as `PluginHost.handle` takes it (the SDK's `PluginWireInput`, which its root does not export). */
type Wire<Value> = Value extends Uint8Array ? Uint8Array : Value;

/** What an RPC's handler gets of its one time limit: its reads and CLI calls, each with what is left of it. */
interface RpcTime {
  /** The RPC's one time limit, started when it begins. */
  deadline: Deadline;
  reads: Reads;
  cli: () => CliDeps;
  /**
   * Waits, with what is left of the limit, for the settings applies under way, so that a change RPC asks `doesTheJob`
   * once the bind they try is known: right after a start the port counts as `waiting` only until the first bind has
   * been tried, not because another program holds it. Never rejects; once the limit is used up it returns, and the
   * decision then fails closed.
   */
  applied: () => Promise<void>;
}

export function createSwitchboard(host: PluginHost, deps: SwitchboardDeps): Switchboard {
  const { log } = deps;
  const stop: Registration = deps.stop.own("write", () => close());
  /** The wall clock of the plugin's lifetime, for the part's dates. */
  const now = (): Date => stop.time.wall();
  const limits: Limits = { ...DEFAULT_LIMITS, ...deps.limits };
  // Paseo serves the document to the settings screens; the part only reads it and follows its changes.
  const document = host.registerSettings(settingsDefinition);
  const reads = createReads({ settings: document, cli: deps.cli, limits, time: stop });
  // The keys, or null when the private folder cannot be used: then messages and agent schedules stay off
  // as long as this start runs, as Switchboard's stages 2 and 3 did without their store (keys that do not
  // belong together stay refused at every start). Stage 1 runs without them, with no agent schedule.
  const keyFolder = KeyFolder.in(deps.data);
  let opened: SwitchboardKeys | null = null;
  const keys: Promise<SwitchboardKeys | null> = SwitchboardKeys.open(keyFolder).then(
    (value) => (opened = value),
    (error: unknown) => {
      log(partText.keysUnusable(error));
      return null;
    },
  );

  // What a write of the keys cut off by the end of the process left beside them goes at the start. One new enough to
  // be another process's write still under way goes in a second look, once it is old. What can't be deleted waits for the
  // next start.
  const removeCutOffKeys = (): Promise<number> =>
    keyFolder.removeCutOff(now().getTime() - CUT_OFF_AFTER_MS).catch(() => 0);
  void removeCutOffKeys().then((left) => {
    if (left > 0) stop.later(CUT_OFF_AFTER_MS, () => void removeCutOffKeys());
  });

  // The part's count of thread replies, opened in the same folder once the keys are: without it no reply could be
  // decided, so stage 2 stays off as without the keys (whose failure is logged once, above).
  const threadsOf = (keysOpened: Promise<SwitchboardKeys | null>): Promise<ThreadState | null> =>
    keysOpened.then((value) =>
      value === null
        ? null
        : ThreadState.open(deps.data, value).catch((error: unknown) => {
            log(partText.threadsUnusable(error));
            return null;
          }),
    );
  const threads = threadsOf(keys);

  /** Whether the job is this plugin's under `settings`; the part does it only once the port is its own too (`doesTheJob`). */
  const assigned = (settings: Settings): boolean => jobAssigned(settings.activeIn);

  /**
   * Whether the part does the job under `settings`: while it is not turned off, and while the listen port is its own
   * (`portFor`: no other program holds it, and no keys this start refused leave it unknown whether one does).
   * Every decision before a write asks it.
   */
  const doesTheJob = (settings: Settings): boolean => assigned(settings) && stage2.portFor(settings) === "ours";

  /** Where the job is under `settings`, for the Messages tab; the status says `unread` where they could not be read. */
  const statusOf = (settings: Settings): JobStatus => {
    if (!assigned(settings)) return { state: "inactive" };
    const port = stage2.portFor(settings);
    if (port === "ours") return { state: "active", ...(stage2.retrying() ? { retrying: true } : {}) };
    return { state: port === "refused" ? "keys-refused" : "starting" };
  };

  // Stage 1 reads Paseo's schedule list under the time limit for one Paseo call, as its other reads.
  const runTime: ReadTime = {
    deadline: stop.deadline(Infinity),
    paseoMs: limits.paseoCallMs,
    cliMs: limits.paseoCallMs,
  };
  const stage1 = createStage1({
    reads: (paseo) => reads.on(paseo, runTime),
    secret: () => opened?.secret ?? null,
    active: doesTheJob,
    host,
    now,
    time: stop,
    paseoCallMs: limits.paseoCallMs,
    stopped: () => stop.begun,
    looks: stop,
    log,
  });

  // Stage 2: the badge and the instructions at an agent's open, and the listener; off while the part does not do the job.
  const stage2 = createStage2({
    keys: () => keys,
    threads: () => threads,
    document,
    reads,
    cli: deps.cli,
    host,
    assigned,
    active: doesTheJob,
    stop,
    retry: deps.portRetry?.(stop) ?? stop,
    limits,
    log,
  });

  // So the listener decides after a restart without a hook or an app.
  host.whenOwnPaseo(stage2.keepPaseo);

  /**
   * The reads of one turn's end under the turn handler's one time limit, a deadline started when the handler begins
   * (a deadline of the plugin's lifetime, on its monotonic clock): each read gets what is left of it (no more than its
   * own limit), so the reads together never exceed it, and a read or write begun after it fails closed without a call.
   */
  const turnTime = (): ReadTime => ({
    deadline: stop.deadline(limits.turnAfterMs),
    paseoMs: limits.paseoCallMs,
    cliMs: limits.paseoCallMs,
  });

  /** Stage 1 for a scheduled run and archive when done for a message agent, once the part does the job; never rejects. */
  async function turnAfter(event: TurnAfter, paseo: PaseoCalls, time: ReadTime): Promise<void> {
    let over = () => {};
    try {
      over = stage1.ended(event);
      const settings = await reads.on(paseo, time).settings();
      if (settings.state === "unread") {
        log(stage1Text.settingsUnread(String(event?.agent?.id), settings.error));
        return;
      }
      // An invalid document is logged where stage 2 applies it.
      if (settings.state === "invalid" || !doesTheJob(settings.values)) return;
      // Within the turn's limit too: keys that take longer to open leave this turn's end alone.
      await time.deadline.run(Infinity, () => Promise.all([keys, threads]));
      const timed = (api: PaseoCalls) => reads.on(api, time);
      // Neither rejects.
      await Promise.all([stage1.turnAfter(event, paseo, timed, time.deadline), stage2.turnAfter(event, paseo, timed)]);
    } catch (error) {
      log(stage1Text.unexpected(String(event?.agent?.id), error));
    } finally {
      over();
    }
  }

  // Each of the part's hook handlers has its own bound and its share of the request budget, both from its limits
  // (`hookShares`).
  const shares = hookShares(limits);

  // The part's turn handler runs after the Claude accounts' one (registered before it in server/plugin.ts); its share
  // comes from `hookShares` (invariant RB2). It never throws, so Paseo goes on with the hook whatever the
  // part meets, and soon: its reads together take at most `turnAfterMs`, and a read started after that fails closed,
  // so the handler ends within that limit and the one write that may be under way then, below its share.
  host.addHook(
    "agent.turn.after",
    async (event, { paseo }) => {
      stage2.keepPaseo(paseo);
      const time = turnTime();
      try {
        await turnAfter(event, paseo, time);
      } finally {
        time.deadline.release();
      }
    },
    shares.turnAfter,
  );

  // An agent's start waits on the part only for the agent instructions, at most `instructionsMs`. The part's handler
  // runs after the vault's, so it gets the request the vault made (its session's variables) and only adds to it, but
  // for its own variables, which it replaces (SL1).
  host.addHook(
    "agent.open.before",
    async ({ request }, { paseo }) => {
      stage2.keepPaseo(paseo);
      if (request.purpose === "history") return undefined;
      return stage2.openBefore(request, paseo);
    },
    shares.openBefore,
  );

  /**
   * The one time limit of an RPC, started when the RPC begins: each call it makes gets what is left
   * of it (a Paseo call no more than its own limit), so the calls together never exceed it.
   */
  const rpcTime = (paseo: PaseoCalls): RpcTime => {
    const deadline = stop.deadline(limits.rpcMs);
    return {
      deadline,
      reads: reads.on(paseo, { deadline, paseoMs: limits.paseoCallMs, cliMs: limits.rpcMs }),
      cli: () => ({
        cli: deps.cli,
        limits: { cliMs: limitWithin(deadline, limits.rpcMs), cliMaxBufferBytes: limits.cliMaxBufferBytes },
      }),
      applied: () => deadline.run(Infinity, () => stage2.settled()).catch(() => undefined),
    };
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
      const time = rpcTime(paseo);
      try {
        return await handler(input, time);
      } catch (error) {
        if (carriesScreenText(error)) throw error;
        log(rpcText.failed(contract.name, error));
        throw rpcError[failure]();
      } finally {
        time.deadline.release();
      }
    });
  }

  // Reads only, so they answer also while the job is turned off.
  rpc(listsRpc, "listsUnread", async (_input, { reads }) => {
    const lists = await reads.lists();
    if (!lists.ok) throw lists.error;
    return lists.value;
  });

  rpc(pairNotesRpc, "rulesUnchecked", async (_input, { reads }) => {
    const [lists, settings] = await Promise.all([reads.lists(), reads.settings()]);
    if (!lists.ok) throw lists.error;
    if (settings.state === "unread") throw settings.error;
    // An invalid document has no rules the part can tell; the screen shows that the check failed.
    if (settings.state === "invalid") throw rpcError.rulesUnchecked();
    return { rules: pairNotes(settings.values.pairs, lists.value) };
  });

  rpc(threadsRpc, "agentsUnlisted", async (_input, { reads }) => {
    const [opened, counts] = await Promise.all([keys, threads]);
    if (opened === null || counts === null) throw rpcError.storeUnusable();
    return { threads: await readThreads(reads, counts, now()) };
  });

  rpc(threadsThereRpc, "agentsUnlisted", async (_input, { reads }) => {
    const settings = await reads.settings();
    if (settings.state === "unread") throw settings.error;
    // An invalid document turns nothing on; the threads left still count.
    if (settings.state === "ready" && assigned(settings.values) && settings.values.stage2Enabled)
      return { there: true };
    const [opened, counts] = await Promise.all([keys, threads]);
    if (opened === null || counts === null) throw rpcError.storeUnusable();
    return { there: (await readThreads(reads, counts, now())).length > 0 };
  });

  rpc(schedulesRpc, "notAnswered", async (_input, { reads }) => {
    const { lsFailed, runsError, ...answer } = await readScheduleList(reads, (await keys)?.secret ?? null, now());
    if (lsFailed !== null) log(rpcText.cliFailed(schedulesRpc.name, "ls", lsFailed));
    if (!answer.runsRead) log(rpcText.runsUnread(schedulesRpc.name, runsError));
    return answer;
  });

  /** The settings as saved, for the RPC `name`: one that cannot be read (logged under that name) or is invalid refuses. */
  async function savedFor(name: string, reads: Reads): Promise<Settings> {
    const settings = await reads.settings();
    if (settings.state === "unread") log(rpcText.failed(name, settings.error));
    if (settings.state !== "ready") throw rpcError.settingsUnread();
    return settings.values;
  }

  // A read: every agent schedule, whatever project its mark names; Paseo's project list is not read.
  rpc(agentSchedulesRpc, "notAnswered", async (_input, { reads }) => {
    const opened = await keys;
    if (opened === null) return { schedules: [], usable: false, listed: false };
    const values = await savedFor(agentSchedulesRpc.name, reads);
    const read = await reads.scheduleList();
    if (!read.ok) {
      log(rpcText.cliFailed(agentSchedulesRpc.name, "ls", read.why));
      return { schedules: [], usable: true, listed: false };
    }
    const schedules = everyAgentSchedule(opened.secret, read.rows).map((schedule) => ({
      ...scheduleRow(schedule),
      projectId: schedule.projectId,
      status: schedule.listed.status,
      stage3On: stage3Rules(values, schedule.projectId) !== null,
    }));
    return { schedules, usable: true, listed: true };
  });

  // A change, so only while the part does the job; only an agent schedule Paseo's list shows with a valid mark
  // reaches the CLI.
  rpc(deleteAgentScheduleRpc, "scheduleNotDeleted", async ({ id }, { reads, cli, applied }) => {
    await applied();
    const opened = await keys;
    if (opened === null) throw rpcError.storeUnusable();
    const outcome = await deleteOwnerSchedule(opened, reads, doesTheJob, cli, id);
    if (!outcome.ok) {
      switch (outcome.why) {
        case "unlisted":
          log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "ls", outcome.failure));
          throw rpcError.scheduleNotDeleted();
        case "settings-unread":
          log(rpcText.failed(deleteAgentScheduleRpc.name, outcome.error));
          throw rpcError.settingsUnread();
        case "settings-invalid":
          throw rpcError.settingsUnread();
        case "inactive":
          throw rpcError.deleteWithoutJob();
        case "unknown":
          throw rpcError.notAnAgentSchedule();
      }
    }
    if (!outcome.deleted.ok) {
      log(rpcText.cliFailed(deleteAgentScheduleRpc.name, "delete", outcome.deleted.why));
      throw rpcError.scheduleNotDeleted();
    }
    log(rpcText.scheduleDeleted(id));
    return { deleted: true as const };
  });

  rpc(instructionsRpc, "listsUnread", async ({ projectId }, { reads }) => {
    const [settings, projects] = await Promise.all([reads.settings(), reads.projects()]);
    if (settings.state === "unread") {
      log(rpcText.failed(instructionsRpc.name, settings.error));
      throw rpcError.settingsUnread();
    }
    if (settings.state === "invalid") throw rpcError.settingsUnread();
    if (!projects.ok) throw projects.error;
    return shownInstructions(instructionsAnswer(settings.values, projectId, projects.value));
  });

  rpc(tokenStatusRpc, "notAnswered", async () => {
    const opened = await keys;
    return { set: opened?.tokenHash() != null, usable: opened !== null };
  });

  // From memory only, once the applies under way have ended (within the time limit): no Paseo call, no CLI call.
  rpc(listenerStatusRpc, "notAnswered", async (_input, { applied }) => {
    await applied();
    const status = stage2.listenerStatus();
    return { ...status, text: listenerStatusText(status) };
  });

  // A change, so only while the part does the job.
  rpc(setTokenRpc, "tokenNotStored", async ({ token }, { reads, applied }) => {
    // Refuses unless the settings as saved now give the part the job (`job`). Asked first, once the applies under way
    // settled, with the listen port its own (`doesTheJob`); and again when the token's write has its turn in the keys'
    // queue, right before it, where only a switch counts (`assigned`), as a port saved meanwhile is still to be bound
    // by the part, not another program's: that last read decides (SL5).
    const ours =
      (job: (settings: Settings) => boolean): KeyCheck =>
      async () => {
        if (!job(await savedFor(setTokenRpc.name, reads))) throw rpcError.tokenWithoutJob();
      };
    await applied();
    await ours(doesTheJob)();
    const opened = await keys;
    if (opened === null) throw rpcError.storeUnusable();
    await opened.setTokenHash(sha256(token), ours(assigned));
    log(stage2Text.tokenSet);
    return { set: true as const };
  });

  // What the part could not read is said as such (`unread`), never as a value read: a document it cannot read says
  // nothing of where the job is, while the part may well be doing it (TK5).
  // What the status could not read, each logged once while it lasts: the client reads the status again every 2 s then,
  // and a line per read would fill the log.
  const statusUnread = new Set<"settings">();
  const unreadOnce = (what: "settings", unread: boolean, line: () => LogText): void => {
    if (!unread) statusUnread.delete(what);
    else if (!statusUnread.has(what)) {
      statusUnread.add(what);
      log(line());
    }
  };

  // Like a change RPC it first waits for the applies under way, so a port still to be bound is not answered as held by
  // another program.
  rpc(jobStatusRpc, "notAnswered", async (_input, { reads, applied }): Promise<JobStatus> => {
    await applied();
    const settings = await reads.settings();
    unreadOnce("settings", settings.state === "unread", () =>
      rpcText.failed(jobStatusRpc.name, settings.state === "unread" ? settings.error : null),
    );
    // An invalid document is the owner's to fix and is logged where stage 2 applies it; it gives the part no job.
    const values = settings.state === "ready" ? settings.values : null;
    if (settings.state === "unread") return { state: "unread" };
    return values === null ? { state: "inactive" } : statusOf(values);
  });

  async function close(): Promise<void> {
    // A first start writes the secret; it lands before the stop is over, or not at all. The listener closes when
    // the stop begins; this waits until it has.
    await Promise.all([keys, threads]);
    await stage2.close();
  }

  return { close };
}
