// The Switchboard part, moved into this plugin: scheduled runs (stage 1), messages between projects
// (stage 2) and schedules set by agents (stage 3). `createPlugin` starts it once, after the vault's own
// hooks, and awaits its `close()` in the stop. It reaches Paseo only through the plugin's `PluginHost`
// (and the `PaseoCalls` its handlers get), files only through the plugin's `DataFolder` and Paseo's CLI
// only through the plugin's one `PaseoCli`. While the messages document does not give the job to this plugin
// (`activeIn`, and where it is not set whether Switchboard is on the host: `jobAssigned`, MT6), it is not here: the part changes nothing in Paseo and its RPCs still
// answer reads (the schedule list runs the CLI's `schedule ls`); a start with no stored secret still
// writes the keys, and the takeover may take Switchboard's over (docs/invariants.md, SC2). Once it is
// here, the listen port is the lock: while another server (Switchboard) holds it, or keys this
// start refused keep the part from binding the listen target set, the part still does nothing
// (`doesTheJob`, task 10).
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
  takeoverImportRpc,
  takeoverStatusRpc,
  threadsRpc,
  tokenStatusRpc,
  type TakeoverState,
} from "../../shared/switchboard/rpc";
import { jobAssigned, settingsDefinition, stage3Rules, type Settings } from "../../shared/switchboard/settings";
import type { DataFolder } from "../data-dir";
import { Deadline } from "../deadline";
import type { PaseoCli } from "../paseo-cli";
import type { PaseoCalls, PluginHost, StopState } from "../stop";
import { everyAgentSchedule, scheduleRow, type CliDeps } from "./agent-schedules";
import { instructionsAnswer } from "./instructions";
import { KeyFolder } from "./key-folder";
import { SwitchboardKeys, sha256, type KeyCheck } from "./keys";
import { DEFAULT_LIMITS, hookShares, type Limits } from "./limits";
import { createReads, type Reads, type ReadTime } from "./reads";
import { pairNotes } from "./pair-notes";
import { readScheduleList } from "./schedule-list";
import { createSerialQueue } from "./serial";
import { createStage1 } from "./stage1";
import { createStage2 } from "./stage2";
import { changesSince, countsOf, readRecord, readSwitchboard, recordOf, switchboardFound, writeRecord } from "./takeover";
import { ThreadState } from "./thread-state";
import { readThreads } from "./threads";
import type { TurnAfter } from "./run-decision";
import { limitWithin } from "./within";
import { deleteOwnerSchedule } from "./writes";
import {
  carriesScreenText,
  listenerStatusText,
  oneLine,
  partText,
  rpcError,
  rpcText,
  stage1Text,
  stage2Text,
  takeoverRefusalError,
  takeoverText,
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
  /** Runs `run` once after `ms` and returns what cancels it (the next try of a taken port); a timer unless replaced for tests. */
  later?: (ms: number, run: () => void) => () => void;
}

export interface Switchboard {
  /** Ends the part's work; the plugin's stop awaits it. Never rejects. */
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
   * been tried, not because Switchboard holds it. Never rejects; once the limit is used up it returns, and the
   * decision then fails closed.
   */
  applied: () => Promise<void>;
}

/** A timer that does not keep the process alive. */
function timer(ms: number, run: () => void): () => void {
  const handle = setTimeout(run, ms);
  handle.unref();
  return () => clearTimeout(handle);
}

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
  // belong together stay refused at every start, until they are stored again: the takeover stores
  // Switchboard's, and replaces these then). Stage 1 runs without them, with no agent schedule.
  const keyFolder = KeyFolder.in(deps.data);
  let opened: SwitchboardKeys | null = null;
  let keys: Promise<SwitchboardKeys | null> = SwitchboardKeys.open(keyFolder).then(
    (value) => (opened = value),
    (error: unknown) => {
      log(partText.keysUnusable(error));
      return null;
    },
  );

  // The part's count of thread replies, opened in the same folder once the keys are: without it no reply could be
  // decided, so stage 2 stays off as without the keys (whose failure is logged once, above).
  const threadsOf = (keysOpened: Promise<SwitchboardKeys | null>): Promise<ThreadState | null> =>
    keysOpened.then((value) =>
      value === null
        ? null
        : ThreadState.open(deps.data).catch((error: unknown) => {
            log(partText.threadsUnusable(error));
            return null;
          }),
    );
  let threads = threadsOf(keys);

  // Whether Switchboard is on this host (its settings file or private folder), as this start found it: where the
  // messages document does not set where the job is, it decides (`jobAssigned`, MT6), the same for the whole start.
  // Until it is known the job counts as Switchboard's, so nothing acts on a guess; the settings are applied after it.
  let switchboardOnHost = true;
  const hostKnown: Promise<void> = switchboardFound(deps.env, (error) => log(partText.hostUnread(error))).then(
    (found) => {
      // A path that can't be looked at counts as found: fail closed (MT6).
      switchboardOnHost = found !== "no";
    },
    (error: unknown) => log(partText.hostUnread(error)),
  );

  /** Whether the job is this plugin's under `settings`; the part does it only once the port is its own too (`doesTheJob`). */
  const assigned = (settings: Settings): boolean => jobAssigned(settings.activeIn, switchboardOnHost);

  /**
   * Whether the part does the job under `settings`: once the owner moved it here, and while the listen port is its own
   * (`portFor`: Switchboard holds it no longer, and no keys this start refused leave it unknown whether it does).
   * Every decision before a write asks it.
   */
  const doesTheJob = (settings: Settings): boolean => assigned(settings) && stage2.portFor(settings) === "ours";

  /** Where the job is under `settings`, for the takeover's screen; the status says `unread` where they could not be read. */
  const stateOf = (settings: Settings): Exclude<TakeoverState, "unread"> => {
    if (!assigned(settings)) return "inactive";
    const port = stage2.portFor(settings);
    return port === "ours" ? "active" : port === "refused" ? "keys-refused" : "waiting-for-switchboard";
  };

  // Stage 1 reads Paseo's schedule list under the time limit for one Paseo call, as its other reads.
  const runTime: ReadTime = { deadline: Deadline.none(), paseoMs: limits.paseoCallMs, cliMs: limits.paseoCallMs };
  const stage1 = createStage1({
    reads: (paseo) => reads.on(paseo, runTime),
    secret: () => opened?.secret ?? null,
    active: doesTheJob,
    host,
    now,
    paseoCallMs: limits.paseoCallMs,
    stopped: () => deps.stop.begun,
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
    ready: hostKnown,
    active: doesTheJob,
    later: deps.later ?? timer,
    stop: deps.stop,
    now,
    limits,
    log,
  });

  /**
   * The reads of one turn's end under the turn handler's one time limit, a deadline started when the handler begins
   * (`server/deadline.ts`, on the monotonic clock): each read gets what is left of it (no more than its own limit), so
   * the reads together never exceed it, and a read or write begun after it fails closed without a call.
   */
  const turnTime = (): ReadTime => ({ deadline: Deadline.start(limits.turnAfterMs), paseoMs: limits.paseoCallMs, cliMs: limits.paseoCallMs });

  /** Stage 1 for a scheduled run and archive when done for a message agent, once the part does the job; never rejects. */
  async function turnAfter(event: TurnAfter, paseo: PaseoCalls, time: ReadTime): Promise<void> {
    try {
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
      await Promise.all([stage1.turnAfter(event, paseo, timed), stage2.turnAfter(event, paseo, timed)]);
    } catch (error) {
      log(stage1Text.unexpected(String(event?.agent?.id), error));
    }
  }

  // Each of the part's hook handlers has its own bound and its share of the request budget, both from its limits
  // (`hookShares`).
  const shares = hookShares(limits);

  // The part's turn handler runs after the Claude accounts' one (registered before it in server/plugin.ts); its share
  // comes from `hookShares` (RB2 in docs/invariants.md). It never throws, so Paseo goes on with the hook whatever the
  // part meets, and soon: its reads together take at most `turnAfterMs`, and a read started after that fails closed,
  // so the handler ends within that limit and the one write that may be under way then, below its share.
  host.addHook("agent.turn.after", async (event, { paseo }) => {
    stage2.keepPaseo(paseo);
    const time = turnTime();
    try {
      await turnAfter(event, paseo, time);
    } finally {
      time.deadline.release();
    }
  }, shares.turnAfter);

  // An agent's start waits on the part only for the agent instructions, at most `instructionsMs`. The part's handler
  // runs after the vault's, so it gets the request the vault made (its session's variables) and only adds to it, but
  // for its own SWITCHBOARD_BADGE, which it replaces (SL1).
  host.addHook("agent.open.before", async ({ request }, { paseo }) => {
    stage2.keepPaseo(paseo);
    if (request.purpose === "history") return undefined;
    return stage2.openBefore(request, paseo);
  }, shares.openBefore);

  /**
   * The one time limit of an RPC, started when the RPC begins: each call it makes gets what is left
   * of it (a Paseo call no more than its own limit), so the calls together never exceed it.
   */
  const rpcTime = (paseo: PaseoCalls): RpcTime => {
    const deadline = Deadline.start(limits.rpcMs);
    return {
      deadline,
      reads: reads.on(paseo, { deadline, paseoMs: limits.paseoCallMs, cliMs: limits.rpcMs }),
      cli: () => ({ cli: deps.cli, limits: { cliMs: limitWithin(deadline, limits.rpcMs), cliMaxBufferBytes: limits.cliMaxBufferBytes } }),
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

  // Reads only, so they answer also while Switchboard does the job.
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
    return { threads: await readThreads(reads, opened.secret, counts, now()) };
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
    return instructionsAnswer(settings.values, projectId, projects.value);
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

  // A change, so only while the part does the job: before that, Switchboard's token counts (task 10 takes it over).
  rpc(setTokenRpc, "tokenNotStored", async ({ token }, { reads, applied }) => {
    // Refuses unless the settings as saved now give the part the job (`job`). Asked first, once the applies under way
    // settled, with the listen port its own (`doesTheJob`); and again when the token's write has its turn in the keys'
    // queue, right before it, where only a switch counts (`assigned`), as a port saved meanwhile is still to be bound
    // by the part, not Switchboard's: that last read decides (SL5).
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
  // What the takeover status could not read, each logged once while it lasts: the client reads the status again every
  // 2 s then, and a line per read would fill the log.
  const statusUnread = new Set<"host" | "record" | "settings">();
  const unreadOnce = (what: "host" | "record" | "settings", unread: boolean, line: () => string): void => {
    if (!unread) statusUnread.delete(what);
    else if (!statusUnread.has(what)) {
      statusUnread.add(what);
      log(line());
    }
  };

  // Like a change RPC it first waits for the applies under way, so a port still to be bound is not answered as held by
  // Switchboard.
  rpc(takeoverStatusRpc, "notAnswered", async (_input, { reads, applied }) => {
    await Promise.all([applied(), hostKnown]);
    let hostError: unknown = null;
    const [found, record, settings] = await Promise.all([
      switchboardFound(deps.env, (error) => (hostError = error)),
      readRecord(deps.data),
      reads.settings(),
    ]);
    unreadOnce("host", found === "unread", () => takeoverText.hostUnread(hostError));
    unreadOnce("record", !record.ok, () => takeoverText.recordUnread(record.ok ? null : record.error));
    unreadOnce("settings", settings.state === "unread", () => rpcText.failed(takeoverStatusRpc.name, settings.state === "unread" ? settings.error : null));
    const saved = record.ok ? record.record : null;
    // An invalid document is the owner's to fix and is logged where stage 2 applies it; it gives the part no job.
    const values = settings.state === "ready" ? settings.values : null;
    const state: TakeoverState = settings.state === "unread" ? "unread" : values === null ? "inactive" : stateOf(values);
    return {
      switchboardFound: found,
      imported: !record.ok ? { state: "unread" as const } : saved === null ? { state: "never" as const } : { state: "at" as const, at: saved.at },
      state,
      changedSinceImport: saved === null || values === null ? null : changesSince(saved, values),
    };
  });

  /**
   * Takes Switchboard's keys over, once `check` allows it right before they are written: into the keys this start
   * holds, or, when it refused them, in their place, so the part has keys again without a restart.
   */
  async function importKeys(secretHex: string, tokenHashHex: string | null, check: KeyCheck): Promise<void> {
    const held = await keys;
    if (held !== null) return held.importFrom(secretHex, tokenHashHex, check);
    const replaced = await SwitchboardKeys.replace(keyFolder, secretHex, tokenHashHex, check);
    opened = replaced;
    keys = Promise.resolve(replaced);
    threads = threadsOf(keys);
  }

  // One takeover at a time, so two never interleave their keys and records.
  const takeovers = createSerialQueue();

  // A change, so only while Switchboard does the job: it stores Switchboard's keys and the takeover record and answers
  // Switchboard's values, which the client writes; it reads Switchboard's files and changes none of them.
  rpc(takeoverImportRpc, "takeoverFailed", (_input, { reads }) =>
    takeovers.run("import", async () => {
      // Refuses unless the settings as saved now leave the job with Switchboard.
      const stillSwitchboards: KeyCheck = async () => {
        await hostKnown;
        if (assigned(await savedFor(takeoverImportRpc.name, reads))) {
          log(takeoverText.refused("active"));
          throw takeoverRefusalError.active();
        }
      };
      await stillSwitchboards();
      const read = await readSwitchboard(deps.env);
      if (!read.ok) {
        log(takeoverText.refused(read.why, read.error));
        throw takeoverRefusalError[read.why]();
      }
      const { source } = read;
      // The last read decides: the keys ask it when their write has its turn in their queue, right before it, so a
      // switch saved while Switchboard's files were read, or while the write waited for a token's, refuses the
      // import, and it never replaces the keys of a part that does the job by then. Only the keys' own write follows
      // that read (the rest window, docs/invariants.md TK6).
      await importKeys(source.secretHex, source.tokenHashHex, stillSwitchboards);
      await writeRecord(deps.data, recordOf(source, now()));
      const counts = countsOf(source.values);
      log(takeoverText.imported(counts));
      return { values: source.values, counts };
    }),
  );

  return {
    async close() {
      // A first start writes the secret; it lands before the stop is over, or not at all. The listener closes when
      // the stop begins; this waits until it has.
      await Promise.all([keys, threads]);
      await takeovers.run("import", async () => undefined);
      await stage2.close();
    },
  };
}
