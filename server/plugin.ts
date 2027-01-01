import { ApplyRetries, SETTINGS_RETRY_MS } from "./apply-retries";
import { anySignal, Lifetime, type Registration } from "./lifetime";
import type { Deadline } from "./deadline";
import { REAL_CLOCK, type Clock } from "./time";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { hostname } from "node:os";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  boxActionRpc,
  boxesRpc,
  boxImageBuildRpc,
  boxPortsRpc,
  boxProgramsRpc,
  boxUpdateRpc,
  agentToolsOffRpc,
  boxModePlaceRpc,
  boxModeSetupRpc,
  setupRpc,
  catalogRpc,
  connectedSubscription,
  credentialsRpc,
  deleteCredentialsRpc,
  deleteUnusedCredentialsRpc,
  resourcesRpc,
  proxyCaRpc,
  saveCredentialsRpc,
  renewRpc,
  restartRpc,
  revokeRpc,
  statusRpc,
  testConnectionRpc,
  trustRpc,
  type ConnectionTestAnswer,
} from "../shared/rpc";
import { queueChangeRpc, queueRpc, queueSettingsRpc, queueTextRpc } from "../shared/queue-rpc";
import {
  assignedServices,
  connectionProblems,
  infisicalUrlProblem,
  missingConnectionSettings,
  proxyUrlProblem,
  settingsDefinition,
  testedSettings,
  vaultUse,
  type Settings,
} from "../shared/settings";
import { UNTRUSTED_KEY } from "../shared/settings";
import { signInRpc, type SignIn } from "../shared/sign-in";
import { LOG_LINE_MAX } from "../shared/one-line";
import {
  fileChangeRpc,
  fileEntriesRpc,
  fileListRpc,
  filePlacesRpc,
  fileReadRpc,
  filePutRpc,
  fileThereRpc,
  fileWriteRpc,
} from "../shared/box-files";
import { boxGroupsDefinition } from "../shared/box-groups";
import type { FolderState } from "../shared/box-mode-commands";
import type { ChosenGit } from "../shared/git-identity";
import { boxSettingsDefinition, DEFAULT_BOX_SETTINGS, type BoxSettings } from "../shared/box-settings";
import { snapshotsDoRpc, snapshotsRpc } from "../shared/box-snapshots";
import { paseoHomeOf } from "./paseo-worktrees";
import { hostProfile } from "./host-profile";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import type { CaFileNow } from "./ca-file";
import { Catalog } from "./catalog";
import { connectionKey, makeConnection, type Connection, type Vault } from "./connection";
import { EnteredValueError, runConnectionTest, type ConnectionTestDeps, withEntered } from "./connection-test";
import { CredentialStore } from "./credential-store";
import { DataFolder, defaultDataDir } from "./data-dir";
import { InfisicalClient } from "./infisical";
import { LeftoverChecks } from "./leftovers";
import { failure, logLine, outside, type LogText } from "./log-text";
import { AgentReopener, goneFromPaseo } from "./agent-reopen";
import { listTerminals } from "./open-terminals";
import { TICKET_ENV } from "./own-starter";
import { AgentStarts } from "./agent-starts";
import { HostLock, SerialQueue, type Lease } from "./host-lock";
import { askProxy } from "./proxy-session";
import { fetchProxyCa, ProxyCaStore, type FetchedCa } from "./proxy-ca";
import { sameList, SessionManager, VaultUnavailableError, type VaultApi } from "./sessions";
import { UntrustedStore } from "./untrusted-store";
import { createClaudeAccounts, OPEN_ACCOUNT_MS } from "./claude-accounts";
import { Boxes, type ProjectFolder, type SnapshotSettings, type WrappedRunner } from "./boxes";
import { Launches } from "./launches";
import { SetupChecklist, type KernelFacts, type SetupFacts } from "./setup-checklist";
import { PaseoCli } from "./paseo-cli";
import { PluginStoppedError, RpcError, type PaseoCalls, errorText } from "./stop";
import { workingAgents } from "./working-agents";
import { AppGit } from "./app-git";
import { QueueCalls } from "./queue/calls";
import { QueuePlanner, type PlannerDeps } from "./queue/planner";
import { QueueSettingsStore } from "./queue/settings";
import type { NetGuardPaths } from "./net-guard-reader.mjs";
import type { HostUser } from "./login-path";
import { createSwitchboard } from "./switchboard/index";
import type { CheckAnswer } from "../shared/claude-model";

/** Whether a box is signed in, while nothing says it: never "there", and never "missing" either. */
const SIGN_IN_UNKNOWN: SignIn = { home: null, claude: "unknown", codex: "unknown" };
const HOOK_BUDGET_MS = 10_000;
/**
 * How long a refresh of the service list waits for a settings change under way and its own read: past the read's own
 * time limit (`Catalog`), so what became of the read is known by then, and within `PASEO_REQUEST_BUDGET_MS`.
 */
const REFRESH_MS = 20_000;
/**
 * How long the error of a failed read of the services answers a tab's own read: past the few seconds after which a tab
 * that was told the read goes on asks again (`askAgainMs` in client/service-list.ts).
 */
const FAILED_READ_STANDS_MS = 5_000;
/**
 * The shares of the request budget (`HookShare`) of the vault's hooks. A launch's hook waits at most
 * `HOOK_BUDGET_MS` for its session and, for an agent, side by side with it, `OPEN_ACCOUNT_MS` for the
 * Claude account (its settings read, workspace lookup, model lookup and checks), and within the first for the opening of
 * a closed chat (invariant LW7); its share leaves
 * room beyond both, so the launch's own failure (`onFailure`) and the account decided with what is
 * known still decide. The others only note or forget what they are told; the one that writes a file
 * and Paseo's metadata answers within `NOTE_BOUND_MS` and leaves the writes to run on, counted by the stop.
 */
const LAUNCH_SHARE_MS = 15_000;
const NOTE_SHARE_MS = 5_000;
const NOTE_BOUND_MS = 3_000;
const STOP_BUDGET_MS = 1_800;
/**
 * The share of the stop's time its read of the settings may take (reads take a few tens of
 * milliseconds), counted from when the read begins; the stop's time ends the read too, so a slow
 * one leaves the rest to the revocations. A stop's turn that launches held up past the stop's time
 * reads within this share alone.
 */
const STOP_READ_MS = 300;
/** How long the setup checklist's read may take: below Paseo's 30 s for a plugin call, past the 10 s of `podman info`. */
export const SETUP_READ_MS = 20_000;
/** How long a launch waits for a CA fetch that is under way. */
export const CA_WAIT_MS = 2_000;
/** How often the check for sessions an earlier run left behind is tried again after it failed. */
const LEFTOVER_RETRY_MS = 5 * 60_000;
/**
 * How long a credential change, or the first read of the settings after an update, looks whether the files the settings
 * name lead to the stored ones: a few calls on the disk, but it holds up every start, and files of the user's own may lie
 * on a mount that never answers.
 */
export const CREDENTIALS_LOOK_MS = 3_000;

export interface PluginDeps {
  /** Replaces the Infisical client, for tests. */
  createApi?: (settings: Settings) => VaultApi & Pick<InfisicalClient, "listServices">;
  hostId?: string;
  /**
   * The one clock the plugin runs on (`server/time.ts`): the real one by default, the manual one in tests. Its lifetime
   * (`server/lifetime.ts`) and every part of the plugin run on it; it is the plugin's only time dependency.
   */
  time?: Clock;
  daemonEnv?: NodeJS.ProcessEnv;
  /** Where the log lines go, each already on one line (see `logSink`); the console by default. */
  log?: (message: LogText) => void;
  pruneIntervalMs?: number;
  hookBudgetMs?: number;
  /** Replaces parts of the connection test, for tests. */
  connectionTest?: Partial<ConnectionTestDeps>;
  /** The plugin's own folder; defaults to `$PASEO_HOME/plugin-data/agentbox`. */
  dataDir?: string;
  fetchCa?: (proxyUrl: string, signal?: AbortSignal) => Promise<FetchedCa>;
  /** Replaces the question to the proxy whether it accepts a session, for tests. */
  askProxy?: typeof askProxy;
  /**
   * For tests: a signal that ends the time limit of a start, a stop or the stop's read of the settings instead of its
   * `ms` (the model of `test/session-model.ts` ends one start's limit alone this way), or undefined to keep its `ms`.
   * Each limit is a deadline of the plugin's lifetime on `time` either way.
   */
  timeLimit?: (ms: number, purpose: TimeLimitPurpose) => AbortSignal | undefined;
  /** Replaces the request of the Claude account usage check, for tests. */
  claudeProbe?: (url: string, signal?: AbortSignal, model?: string) => Promise<CheckAnswer>;
  /** Called after each await of a Claude account decision about an agent (`ClaudeDeps.awaited`), for tests. */
  claudeAwaited?: (step: string) => void | Promise<void>;
  /** Replaces the Switchboard part, for tests. */
  switchboard?: typeof createSwitchboard;
  /**
   * For tests: gets the registration the plugin's upkeep runs under (its `own` with the stop) and answers what sets the
   * upkeep's timer (`every`), so a test runs the upkeep by hand (the model of `test/session-model.ts` does, on its
   * `time` events); the registration's own `every` by default.
   */
  upkeep?: (registration: Registration) => Pick<Registration, "every">;
  /** Replaces the read of `/etc/os-release` (the Podman line's command), for tests. */
  osRelease?: () => Promise<string>;
  /** Replaces the box mode line's read of the kernel, for tests. */
  boxModeKernel?: () => Promise<KernelFacts>;
  /** Replaces the look at whose a folder for box mode is, for tests. */
  boxModeFolder?: (path: string) => Promise<FolderState | null>;
  /** Replaces the read of `/proc/self/cgroup` (the daemon's unit for box mode's setup), for tests. */
  daemonCgroup?: () => Promise<string>;
  /** Where the kernel shows the boxes' control groups (`server/box-cgroup.ts`), for tests. */
  boxCgroups?: string;
  /** The host user's login shell and home folder, for box mode's setup; from the system's user list by default. */
  hostUser?: () => HostUser;
  /** Replaces what starts the app's git commands (`BoxCommand.wrapped`), for tests. */
  appGitRunner?: WrappedRunner;
  /** Replaces the read of the host's memory for the queue, for tests. */
  hostMemory?: PlannerDeps["memory"];
  /** Replaces where box mode's network guard's folder, rules and the uid map are read (`NET_GUARD_PATHS`), for tests. */
  netGuardPaths?: NetGuardPaths;
}

/** How long a large file's first part, a new box's Git name and the setup wait for the boxes' settings. */
const SETTINGS_READ_MS = 1_000;

/** What a time limit is for: a launch, a stop, or the stop's read of the settings. */
export type TimeLimitPurpose = "start" | "stop" | "stop read";

/** A stable name for this daemon: machine name plus a short hash of its Paseo home (as Paseo resolves it). */
export function computeHostId(env: NodeJS.ProcessEnv = process.env): string {
  const home = paseoHomeOf(env);
  let resolved = home;
  try {
    resolved = realpathSync(home);
  } catch {
    // Keep the configured path.
  }
  const hash = createHash("sha256").update(resolved).digest("hex").slice(0, 8);
  const name =
    hostname()
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .slice(0, 60) || "host";
  return `${name}-${hash}`;
}

/** What the stop leaves to the next start (see `nextStart` in `createPlugin`). */
interface NextStart {
  next: Vault | null;
  replaced: boolean;
}

/**
 * Nothing is left to the next start, and no client is retired: when there is no connection, when the
 * settings cannot be read in time (see `STOP_READ_MS`), and in the report after the stop's time is up
 * when the stop's turn has not decided yet.
 */
const NOTHING_FOR_NEXT_START: NextStart = Object.freeze({ next: null, replaced: false });

/**
 * The plugin's one log sink: every line the plugin and its modules log goes through it, on one line
 * (`oneLine`) and cut to `LOG_LINE_MAX`, before it reaches `write` or the console. A value with a line
 * break in it (a workspace ID, a name, an error's message) so cannot start a line of its own. The sink is
 * the guarantee; a builder of server/log-text.ts around each value in a log text keeps the values short and the line
 * readable.
 * It takes only a `LogText` (server/log-text.ts), so a string handed to it fails the typecheck.
 */
export function logSink(write: ((message: LogText) => void) | undefined): (message: LogText) => void {
  const out = write ?? ((line: LogText) => console.log(`[agentbox] ${line}`));
  return (message) => out(outside(message, LOG_LINE_MAX));
}

interface WorkspaceInfo {
  /** Null for a workspace without a project, which Paseo 0.22 has. */
  projectId: string | null;
  projectName: string | null;
  untrusted: boolean;
  at: number;
}

/** The settings document could not be read to be applied (`cause`); a retry is set. */
class SettingsUnreadError extends Error {
  constructor(cause: unknown) {
    super("the settings could not be read", { cause });
  }
}

/** A change was saved after a retry's read began: its answer does not count, and that change has a turn of its own. */
class RetryOvertakenError extends Error {
  constructor() {
    super("the settings changed while a retry read them");
  }
}

export function createPlugin(server: PluginServerContext, deps: PluginDeps = {}): () => Promise<void> {
  const time = deps.time ?? REAL_CLOCK;
  /** The wall clock in epoch ms, of `time`. */
  const now = () => time.wall().getTime();
  /** The plugin's own log lines and the `log` of its parts, each built in server/log-text.ts. */
  const log = logSink(deps.log);
  const daemonEnv = deps.daemonEnv ?? process.env;
  /** What the daemon's environment says about box mode and the boxes' settings, read once (server/host-profile.ts). */
  const profile = hostProfile(daemonEnv);
  const hookBudget = deps.hookBudgetMs ?? HOOK_BUDGET_MS;
  /** The settings as applied and the Infisical connection made from them; replaced, never changed. */
  let connection: Connection | null = null;
  /**
   * The plugin's lifetime with its stop. Everything goes to Paseo through `host` (RPCs, hooks, settings, the usage
   * source, notifications) and every file is written through `data`, so the stop is enforced there.
   */
  const stop = new Lifetime({ clock: time, log });
  const host = stop.host(server);
  /**
   * The time limit of `purpose`: `ms` on the lifetime's clock, or until the signal a test hands in (`timeLimit`); run
   * out sooner once `sooner`, a limit it lies within, has run out.
   */
  const limitOf = (ms: number, purpose: TimeLimitPurpose, sooner?: Deadline): Deadline => {
    const byHand = deps.timeLimit?.(ms, purpose);
    const ends = sooner ? anySignal([byHand, sooner.signal(Infinity)]).signal : byHand;
    return byHand ? stop.deadline(Infinity, ends) : stop.deadline(ms, ends);
  };
  /** What a wait under a time limit does once the limit has passed: it fails with `message`. */
  const timeout = (message: LogText) => ({ reject: () => new VaultUnavailableError(message) });
  /** The connection launches decide with: none once the plugin is stopping. */
  const forLaunches = (): Connection | null => (stop.begun ? null : connection);
  const lock = new HostLock();
  // The sessions' stop steps (`stopTurn` and the revoke and report steps below); the manager takes its time from the
  // registration of the first.
  const sessions = stop.own("read", (limit) => stopTurn(limit));
  const askSession = deps.askProxy ?? askProxy;
  const manager = new SessionManager(
    deps.hostId ?? computeHostId(daemonEnv),
    forLaunches,
    sessions,
    now,
    log,
    async ({ token }, { settings: { proxyUrl, infisicalUrl } }, signal) =>
      !proxyUrl || proxyUrlProblem(proxyUrl) ? "unknown" : askSession({ proxyUrl, infisicalUrl, token }, signal),
  );
  const settingsHandle = host.registerSettings(settingsDefinition);
  // The Boxes tab's own groups: kept by Paseo for the app, never read here; they only sort the tab.
  host.registerSettings(boxGroupsDefinition);
  const boxSettings = host.registerSettings(boxSettingsDefinition);
  /** How many previews a box made now gets: as saved; the default, with a log line, where that cannot be read. */
  const previewsNow = async (): Promise<number> => {
    const state = await boxSettings.read().catch(() => null);
    if (state?.status === "ready") return (state.values as BoxSettings).previews;
    log(
      logLine`the boxes' settings could not be read; the box gets ${outside(DEFAULT_BOX_SETTINGS.previews)} preview and ${outside(DEFAULT_BOX_SETTINGS.memory)} GB of memory`,
    );
    return DEFAULT_BOX_SETTINGS.previews;
  };
  /** Whether snapshots are taken by themselves and how much a box's may take, as saved; null where that cannot be read. */
  const snapshotsNow = async (): Promise<SnapshotSettings | null> => {
    const state = await boxSettings.read().catch(() => null);
    if (state?.status !== "ready") return null;
    const { snapshots, snapshotGb } = state.values as BoxSettings;
    return { on: snapshots === "on", gb: snapshotGb };
  };
  /** Whether the boxes are updated every week, as saved; null where that cannot be read. */
  const weeklyNow = async (): Promise<boolean | null> => {
    const state = await boxSettings.read().catch(() => null);
    return state?.status === "ready" ? (state.values as BoxSettings).updates === "weekly" : null;
  };
  /** How much memory the boxes may use and when an idle one is stopped, as saved; null where that cannot be read. */
  const choiceNow = async (): Promise<BoxSettings | null> => {
    const state = await boxSettings.read().catch(() => null);
    return state?.status === "ready" ? (state.values as BoxSettings) : null;
  };
  /** The Git name and e-mail chosen for the boxes, as saved; null where that cannot be read in time. */
  const gitNow = async (): Promise<ChosenGit | null> => {
    const choice = await stop.within(SETTINGS_READ_MS, choiceNow(), { resolve: null });
    return choice === null ? null : { name: choice.gitName, email: choice.gitEmail };
  };
  const data = new DataFolder(deps.dataDir ?? defaultDataDir(daemonEnv), stop);
  const proxyCa = new ProxyCaStore(data, stop, deps.fetchCa ?? fetchProxyCa, now, log, () =>
    connection && !connection.settings.caFile ? connection.settings.proxyUrl : null,
  );
  const credentials = new CredentialStore(data, now);
  let credentialGeneration = 0;
  const untrusted = new UntrustedStore(data, stop);
  // The built-in boxes, behind their one interface (server/boxes.ts). Its runs' deadlines are the lifetime's; the stop
  // kills its runs under way and keeps new ones from starting. A new box gets the CA file launches get now.
  let appGit: AppGit | null = null;
  const boxes = new Boxes({
    data,
    daemonEnv,
    profile,
    lifetime: stop,
    caFile: boxCaFile,
    getsServices: (projectId) => connection !== null && assignedServices(connection.settings, projectId).length > 0,
    previews: previewsNow,
    git: gitNow,
    weekly: weeklyNow,
    memory: choiceNow,
    idle: choiceNow,
    languages: async () => (await choiceNow())?.languages ?? null,
    fileLimit: async () => (await stop.within(SETTINGS_READ_MS, choiceNow(), { resolve: null }))?.fileLimitMb ?? null,
    cgroups: deps.boxCgroups,
    snapshots: snapshotsNow,
    // One that began while the image was built.
    endBackground: async (name) => appGit?.endBackground(name),
    npm: fetch,
    log,
    now,
  });
  boxSettings.subscribe(() => boxes.settingsChanged());
  // A Set Up Again the daemon's end cut off leaves one usable box: ended now, and by the box's next job at the latest.
  void boxes.settleSwaps();
  // The base of built-in boxes' previews: one the plugin does not take is named once, and the default stands.
  if (profile.settings.preview.refused) {
    log(
      logLine`preview base: ${outside(profile.settings.preview.variable)} is no http or https address of a host alone; previews use ${outside(DEFAULT_PREVIEW_BASE)}`,
    );
  }
  // Box mode the plugin refuses (no box homes' folder): said once here; every box start and creation refuses with it.
  if (profile.kind === "refused") log(logLine`box mode: ${outside(profile.reason)}`);
  // In box mode, Paseo's starts without a hook go through box mode's guard into the neutral box (box-mode/no-host-start):
  // its start file and the box itself come now, as early as the plugin can, and again at each upkeep tick while they are
  // not there. A start without a hook that comes before them (Paseo's model lists at the daemon's start may) is refused
  // by the guard, and Paseo's provider entry shows an error until its next refresh. A write that throws logs one line per
  // failing spell; a creation of `none` that fails in its job logs as every box action does, at each tick it is tried:
  // before the user agreed to the image build, and after a failed one, none until the image is there
  // (`Boxes.neutralHeld`).
  const inBoxMode = profile.kind === "boxMode";
  let neutralFailed = false;
  const keepNeutral = () =>
    void launches.keepNeutral().then(
      () => {
        neutralFailed = false;
      },
      (error: unknown) => {
        if (!neutralFailed) log(logLine`the neutral start file was not written: ${failure(error)}`);
        neutralFailed = true;
      },
    );
  // The setup checklist (server/setup-checklist.ts): the tab's lines, the gate of each start of the launch hooks, and
  // box mode's setup from the app (docs/setup.md, "Box mode: set up from the app"), with arguments from the daemon's
  // environment and its own process only.
  const checklist = SetupChecklist.onHost({
    daemonEnv,
    profile,
    command: boxes.command,
    image: boxes.image,
    consent: boxes.image.consent,
    connection: () => setupConnection(connection),
    git: gitNow,
    now,
    log,
    lifetime: stop,
    ...(deps.osRelease ? { osRelease: deps.osRelease } : {}),
    ...(deps.boxModeKernel ? { kernel: deps.boxModeKernel } : {}),
    ...(deps.boxModeFolder ? { folder: deps.boxModeFolder } : {}),
    ...(deps.daemonCgroup ? { cgroup: deps.daemonCgroup } : {}),
    ...(deps.netGuardPaths ? { netGuardPaths: deps.netGuardPaths } : {}),
    ...(deps.hostUser ? { hostUser: deps.hostUser } : {}),
  });
  /** Infisical, the proxy and "block on failure" for the checklist, as `connection` and the proxy's CA have them. */
  function setupConnection(
    current: Connection | null,
  ): Pick<SetupFacts, "vault" | "infisical" | "proxy" | "blockOnFailure"> {
    const s = current?.settings ?? null;
    const snap = current?.vault?.catalog.snapshot();
    const proxyUsable = !!s?.proxyUrl && !proxyUrlProblem(s.proxyUrl);
    const ca = s && proxyUsable ? proxyCa.status(s.caFile, s.proxyUrl) : null;
    const caReady = ca !== null && ca.mode !== "missing";
    return {
      // While the settings can't be read nothing says that nobody wants it.
      vault: s === null ? "begun" : vaultUse(s),
      infisical: {
        // As the plugin builds its connection: every setting there and an Infisical URL it takes.
        configured:
          s !== null &&
          missingConnectionSettings(s).every((m) => m === "proxy URL") &&
          !infisicalUrlProblem(s.infisicalUrl),
        failed: !!snap?.error,
        answered: !!snap?.fetchedAt,
      },
      proxy: { configured: proxyUsable, failed: !caReady && !!ca?.error, caReady },
      blockOnFailure: s?.onFailure === "block",
    };
  }
  const workspaces = new Map<string, WorkspaceInfo>();
  const claude = createClaudeAccounts(host, {
    lifetime: stop,
    // The turn an agent's reopening waited for may have been this one.
    turnEnded: () => {
      reopener.soon();
      queue.soon();
    },
    changeAccount: (paseo, agentId, change) => reopener.changeAccount(paseo, agentId, change),
    agentOf: (env) => agentStarts.agentOf(env[TICKET_ENV]),
    turnBegan: ({ id, workspaceId }) => {
      if (workspaceId) reopener.turnBegan(id, workspaceId);
    },
    log,
    data,
    probe: deps.claudeProbe,
    ...(deps.claudeAwaited ? { awaited: deps.claudeAwaited } : {}),
    // Answered the way launches answer it; a workspace that cannot be told gets no account.
    workspace: async (paseo, workspaceId) => {
      try {
        const ws = await stop.within(5_000, resolveWorkspace(paseo, workspaceId), timeout(logLine`timeout`));
        return { projectId: ws.projectId, projectName: ws.projectName, untrusted: ws.untrusted };
      } catch {
        return null;
      }
    },
  });

  // The queue (server/queue/planner.ts): starts one entry after another by itself, where box mode is on and the
  // queue is turned on; else it reads nothing and waits for nothing.
  const queueSettings = new QueueSettingsStore(data, stop);
  const queue = new QueuePlanner({
    boxMode: inBoxMode,
    host,
    lifetime: stop,
    data,
    settings: queueSettings,
    setup: (paseo) => checklist.lines(paseo),
    boxes,
    accounts: claude,
    log,
    now,
    ...(deps.hostMemory ? { memory: deps.hostMemory } : {}),
  });
  const queueCalls = new QueueCalls({
    planner: queue,
    settings: queueSettings,
    accounts: claude,
    lifetime: stop,
    log,
  });
  host.handle(queueRpc, (asked, caller) => queueCalls.read(asked, caller));
  host.handle(queueTextRpc, async ({ number }, caller) => ({ text: await queueCalls.text(number, caller) }));
  host.handle(queueChangeRpc, ({ revision, step }, caller) => queueCalls.change(revision, step, caller));
  host.handle(queueSettingsRpc, ({ revision, change }, caller) => queueCalls.set(revision, change, caller));

  // The starts of an open agent's process that Paseo makes without a hook (server/agent-starts.ts).
  const agentStarts = new AgentStarts({
    lifetime: stop,
    data,
    ended: (agentId, by) => manager.untrackAgent(agentId, by),
    log,
  });
  // Every start of the three launch hooks, prepared in one order (server/launches.ts); the own starter of the built-in
  // boxes behind it, while Podman is on the daemon's PATH.
  const afterStarts = stop.own("begin", () => undefined);
  const launches = new Launches({
    data,
    daemonEnv,
    profile,
    boxes,
    background: (work) => afterStarts.background(work),
    log,
    ...(deps.netGuardPaths ? { netGuardPaths: deps.netGuardPaths } : {}),
    lifetime: stop,
    checklist,
    startLimit: (sooner) => limitOf(hookBudget, "start", sooner),
    hookBudgetMs: hookBudget,
    vault: { loaded: () => initialLoad, current: forLaunches, lock, manager, caFileFor },
    workspace: resolveWorkspace,
    projects: projectFolders,
    claude,
    agentStarts,
  });
  // Agents whose session ended, was replaced from the panel or lacks services added since get another once they rest.
  const reopener = new AgentReopener({
    lifetime: stop.own("begin", () => undefined),
    paseo: () => stop.paseoSeen,
    waiting: () => manager.agentsToReopen(),
    forget: (agentId) => manager.untrackAgent(agentId),
    forgetOpen: (agentId) => manager.untrackAgent(agentId, null),
    noteOlder: (agentId, projectId) => manager.noteOlder(agentId, projectId),
    projectOf: async (paseo, workspaceId) => {
      const { projectId, untrusted } = await resolveWorkspace(paseo, workspaceId);
      return untrusted ? null : projectId;
    },
    starts: agentStarts,
    ready: (projectId, added) =>
      underStartLimit(async (lease) => {
        if (await manager.ready(projectId, added, lease)) await launches.proxyReady();
      }),
    there: (projectId, added) => manager.readyWith(projectId, added),
    now,
    log,
  });
  manager.onToReopen = () => reopener.soon();
  if (inBoxMode) keepNeutral();
  else
    void launches
      .renewStarter()
      .catch((error: unknown) => log(logLine`the starter of an earlier version was not renewed: ${failure(error)}`));
  // In box mode, Paseo's own fetch, pull and push run in the project's box (server/app-git.ts).
  if (profile.kind === "boxMode" && profile.gitSocket !== null) {
    appGit = new AppGit({
      socket: profile.gitSocket,
      lifetime: stop,
      boxes,
      launches,
      paseo: () => stop.paseoSeen,
      projects: projectFolders,
      workspace: resolveWorkspace,
      log,
      ...(deps.appGitRunner ? { runner: deps.appGitRunner } : {}),
    });
    appGit.listen();
  }

  const createApi =
    deps.createApi ??
    ((s: Settings) =>
      new InfisicalClient({
        baseUrl: s.infisicalUrl,
        projectId: s.projectId,
        readCredentials: () => credentials.read(s),
        now,
      }));

  /** Fetches the proxy's CA when launches need it and none is stored or the stored one is old. */
  function refreshCaIfDue(s: Settings | null): void {
    if (!s || s.caFile || !s.proxyUrl || proxyUrlProblem(s.proxyUrl) || !proxyCa.due(s.proxyUrl)) return;
    void proxyCa
      .refresh(s.proxyUrl)
      .catch((error: unknown) => log(logLine`could not fetch the proxy's CA: ${failure(error)}`));
  }

  /**
   * Applies `next`. An ordinary change (assignment, proxy) puts a new connection object with the
   * same vault in place at once and does not hold up launches. A change of the connection itself
   * takes the host lock exclusively.
   */
  async function apply(next: Settings, retry: boolean): Promise<void> {
    refreshCaIfDue(next);
    if (connectionKey(next, credentialGeneration) === connection?.key) {
      applyOrdinary(next);
      return;
    }
    await lock.exclusive(async () => {
      const latest = await savedOr(next, retry);
      if (connectionKey(latest, credentialGeneration) === connection?.key) applyOrdinary(latest);
      else await replaceConnection(latest, retry);
    });
  }

  /**
   * Same vault, new settings. Sessions that hold a service taken away are revoked in each project's turn,
   * after the decisions made with the settings before; the others stay, and the next start of a project whose
   * entries changed gets a session made for them.
   */
  function applyOrdinary(next: Settings): void {
    const before = connection!.settings;
    connection = makeConnection(next, connection!.vault, connection!.key);
    // Projects whose entries this change rewrote: their next start gets exactly what they reach now.
    const touched = (projectId: string) =>
      !sameList(assignedServices(before, projectId), assignedServices(next, projectId));
    void manager
      .revokeChanged("the assigned services changed", touched)
      .then((list) => {
        for (const r of list)
          log(logLine`assignment of project ${outside(r.projectId)} changed; revoked ${outside(r.revoked)} session(s)`);
        // Agents that started without a session may get one now.
        reopener.soon();
      })
      .catch((error: unknown) => log(logLine`could not revoke after an assignment change: ${failure(error)}`));
  }

  /** The next read of settings that could not be read. */
  const retries = new ApplyRetries(() => void applySaved(true));

  /**
   * The settings document as saved, to be applied. A read that fails is thrown and sets the next one: the settings
   * applied last go on until then (S8). So is each read of a `retry` that a change came after, as its answer may be from
   * before that change, whose own read may fail.
   */
  async function readToApply(retry: boolean): ReturnType<typeof settingsHandle.read> {
    const applying = retries.begin();
    const state = await settingsHandle.read().catch((error: unknown) => {
      retries.later(settingsPart, SETTINGS_RETRY_MS, applying);
      throw new SettingsUnreadError(error);
    });
    if (retry && applying.superseded()) throw new RetryOvertakenError();
    return state;
  }

  /** The settings as saved, or `fallback` while the document is invalid. */
  async function savedOr(fallback: Settings, retry: boolean): Promise<Settings> {
    const state = await readToApply(retry);
    return state.status === "ready" ? (state.values as Settings) : fallback;
  }

  /**
   * Puts a connection with a new vault in place. Runs with the host lock held exclusively: no
   * launch runs or starts, so every session of the old vault is known here and none is added.
   * The new connection is made from the settings as saved once the old sessions are revoked, so
   * launches waiting for the lock go on with what was saved meanwhile.
   */
  async function replaceConnection(fallback: Settings, retry = false): Promise<void> {
    // After a stop there is no connection; the stop revokes what is left.
    if (stop.begun) return;
    const old = connection?.vault;
    if (old) {
      // Retired first: the old client revokes with the access token it has and never logs in
      // again, as the credential files may hold another identity by now, meant for another
      // Infisical. Revocations that fail are retried with it later.
      old.api.retire?.();
      const r = await manager.revokeAll("the Infisical connection changed");
      if (r.revoked > 0) log(logLine`revoked ${outside(r.revoked)} session(s) after a connection change`);
      if (r.failed > 0) {
        log(
          logLine`${outside(r.failed)} session(s) of the previous connection could not be revoked; they stay valid until they expire unless a retry succeeds`,
        );
      }
    }
    const next = await savedOr(fallback, retry).catch((error: unknown) => {
      // The retired client gives no lasting connection: no settings have this key, so whatever is applied next connects
      // anew, also the settings it was made from.
      if (connection) connection = makeConnection(connection.settings, connection.vault, "");
      throw error;
    });
    // Nothing new after a stop began; the stop revokes what is left.
    if (stop.begun) return;
    refreshCaIfDue(next);
    const key = connectionKey(next, credentialGeneration);
    const complete =
      missingConnectionSettings(next).filter((m) => m !== "proxy URL").length === 0 &&
      !infisicalUrlProblem(next.infisicalUrl);
    const vault = complete ? createVault(next) : null;
    connection = makeConnection(next, vault, key);
    // Checks still pending for the old vault stay and run with its retired client.
    if (vault) leftovers.note(vault, "now");
    // Agents that started before there was a connection may get a session now.
    reopener.soon();
  }

  function createVault(s: Settings): Vault {
    const api = createApi(s);
    // After each read, sessions that hold a service the list no longer gives them are revoked.
    const vault: Vault = {
      api,
      catalog: new Catalog(
        (signal) => api.listServices(signal),
        now,
        undefined,
        () => {
          void manager.revokeWider(vault).then((list) => {
            for (const r of list)
              log(
                logLine`a service left the assignment of project ${outside(r.projectId)}; revoked ${outside(r.revoked)} session(s)`,
              );
          });
        },
      ),
    };
    return vault;
  }

  /**
   * Revokes sessions an earlier run of this host left behind, per vault. Tried again every few
   * minutes until the list was read and every leftover revoked, so a short outage at start does
   * not keep them.
   */
  const leftovers = new LeftoverChecks(
    (vault, signal) => manager.revokeLeftovers(vault.api, signal ?? stop.timeoutSignal(20_000)),
    now,
    LEFTOVER_RETRY_MS,
    log,
    (vault) => connection?.vault === vault,
  );
  // A session request without a clear answer may have created a session nobody knows the ID of;
  // a check a few minutes later revokes it, or the stop's.
  manager.onUncertainCreate = (vault) => leftovers.note(vault, "later");
  // Revocations a replaced client can no longer make: the check of the connection in use looks.
  // During a connection change that is the next connection's first check.
  manager.onHandOver = (api) => {
    const vault = connection?.vault;
    if (vault && vault.api !== api) leftovers.note(vault, "now");
  };

  /**
   * The sessions' part of the stop, registered with its three phases. Read: the stop's turn under the host lock,
   * exclusively, so sessions being fetched now are revoked too and no launch waiting for the lock gets a session
   * afterwards; it reads the settings the stop decides with (`nextStart`). Should launches hold the lock past the stop's
   * time, the turn still runs once they end. Revoke: the rest of that turn, every session and the checks for leftovers
   * still noted. Report: what the stop revoked, or what may stay active once its time ran out first. Paseo sends SIGTERM
   * 2 s after asking the plugin to stop; the stop's time (`STOP_BUDGET_MS`) is what fits in that.
   */
  let atStop: {
    /** The whole turn: the read, then the revocations; set once the turn is asked for. */
    turn?: Promise<{ revoked: number; failed: number }>;
    /** The connection in use when the turn came; until then, `connection`. */
    last: Connection | null;
    /**
     * What the report after the time is up says: the first decision made, by the turn or, when the time was up before
     * the turn decided, by the report itself (nothing for the next start). A turn that decides after the report acts on
     * its own decision.
     */
    reported: NextStart | null;
    /** What the turn revoked, once it has, within the stop's time. */
    revoked: { revoked: number; failed: number } | null;
  } | null = null;
  const stopTurn = (limit: Deadline): Promise<unknown> => {
    let decided!: () => void;
    const decision = new Promise<void>((resolve) => (decided = resolve));
    const at: NonNullable<typeof atStop> = { last: null, reported: null, revoked: null };
    atStop = at;
    const turn = lock.exclusive(async () => {
      at.last = connection;
      // The stop's time ends the read too, so the revocations begin before Paseo ends the process; a turn that
      // launches held up past it reads within the read's own share.
      const turnDecision = await nextStart(connection, limit.passed ? undefined : limit);
      at.reported ??= turnDecision;
      decided();
      const { next, replaced } = turnDecision;
      // Picked after the read: the rest of the stop's time, or a time of its own from now once that is up (launches
      // held the turn up past it, or it ran out during the read) and the process still runs, so the revocations still
      // get their chance.
      const signal = limit.passed ? stop.timeoutSignal(STOP_BUDGET_MS) : limit.signal(Infinity);
      connection = null;
      // A connection or credential change this stop overtook: as in that change, the old client never logs in again,
      // as its credential files may hold the next identity by now.
      if (replaced) at.last?.vault?.api.retire?.();
      // The checks still noted (a session request without an answer, the start's own) run now too.
      const [r] = await Promise.all([
        manager.revokeAll("the plugin stopped", signal),
        leftovers.finish(signal, next, at.last?.vault ?? null),
      ]);
      return r;
    });
    at.turn = turn;
    // The read has ended once the turn decided, or the turn failed.
    return Promise.race([decision, turn]);
  };
  stop.own("revoke", async () => {
    const at = atStop;
    if (at?.turn) at.revoked = await at.turn;
  });
  stop.own("report", () => {
    const at = atStop;
    if (!at) return;
    if (!at.revoked) {
      // The report never waits for the settings: the turn's decision if it is made, otherwise nothing for the next
      // start.
      const { next } = (at.reported ??= NOTHING_FOR_NEXT_START);
      log(
        next
          ? logLine`the stop ran out of time before every session was revoked; starts under way may still get a session, which the next start's check for leftovers revokes`
          : logLine`the stop ran out of time before every session was revoked; starts under way may still get a session, which may stay active until it expires`,
      );
      leftovers.report(next, (at.last ?? connection)?.vault ?? null);
    } else if (at.revoked.revoked > 0) {
      log(logLine`revoked ${outside(at.revoked.revoked)} session(s) on stop`);
    }
  });

  /**
   * Settings changes and credential changes, one after another. A settings change reads the
   * document as saved when its turn comes, so no change puts older settings back in place.
   */
  const changes = new SerialQueue();
  let applyQueued: Promise<void> | null = null;
  const bindPair = (settings: Settings | null) =>
    credentials
      .bindOnce(settings, (look) => stop.within(CREDENTIALS_LOOK_MS, look, { resolve: false }))
      .catch((error: unknown) => log(logLine`could not note the address of the stored credentials: ${failure(error)}`));

  /**
   * Applies the settings as saved, in the next turn; calls while that turn waits share it. The turn of a `retry` applies
   * nothing once a change was saved after its read began: that change has a turn of its own, whose read may fail.
   */
  function applySaved(retry = false): Promise<void> {
    if (!applyQueued) {
      const queued: Promise<void> = changes
        .run(async () => {
          if (applyQueued === queued) applyQueued = null;
          if (stop.begun) return;
          const state = await readToApply(retry).catch(async (error: unknown) => {
            await bindPair(null);
            throw error;
          });
          await bindPair(state.status === "ready" ? (state.values as Settings) : null);
          if (state.status === "ready") {
            await apply(state.values as Settings, retry);
            // Only from here on a box gets the CA launches get: a box that waits for an update waits for that too.
            void boxes.goOnUpdating();
          } else log(logLine`the settings document is invalid; fix it in the plugin settings`);
          // Only now every read of this turn has answered.
          retries.readEnded(false);
        })
        .catch((error: unknown) => {
          if (error instanceof RetryOvertakenError) return;
          if (!(error instanceof SettingsUnreadError)) log(logLine`could not apply settings: ${failure(error)}`);
          else if (retries.readEnded(true))
            log(logLine`could not read the settings, trying again until they can be read: ${failure(error.cause)}`);
        });
      applyQueued = queued;
    }
    return applyQueued;
  }

  // The first turn reads what earlier runs stored.
  void changes.run(() => Promise.all([proxyCa.load(), untrusted.load()]));
  // Paseo reruns the open hook of every live agent when the plugin starts. Hooks wait for the
  // first settings load, or they would reopen those agents without a session.
  const initialLoad: Promise<void> = applySaved();
  const unsubscribe = settingsHandle.subscribe(() => {
    retries.changed();
    void applySaved();
  });
  // Not waited for: the stop's revocations do not wait for it. The plugin's own hooks hand their work on through this
  // registration.
  const settingsPart = stop.own("begin", () =>
    Promise.resolve(unsubscribe()).catch((error: unknown) =>
      log(logLine`could not end the settings subscription: ${failure(error)}`),
    ),
  );

  /**
   * Whether a workspace gets no sessions, answered the way launches answer it (metadata and the
   * plugin's own record). When the workspace cannot be read within 5 s: only the plugin's own
   * record, or untrusted while that record is unreadable too.
   */
  async function isUntrusted(paseo: PaseoCalls, workspaceId: string): Promise<boolean> {
    try {
      return (await stop.within(5_000, resolveWorkspace(paseo, workspaceId), timeout(logLine`timeout`))).untrusted;
    } catch {
      return untrusted.ready().then(
        () => untrusted.has(workspaceId),
        () => true,
      );
    }
  }

  async function resolveWorkspace(paseo: PaseoCalls, workspaceId: string): Promise<WorkspaceInfo> {
    await untrusted.ready();
    const cached = workspaces.get(workspaceId);
    if (cached && now() - cached.at < 60_000) {
      return { ...cached, untrusted: cached.untrusted || untrusted.has(workspaceId) };
    }
    const ws = await paseo.workspaces.ref(workspaceId).refresh();
    if (!ws) throw new VaultUnavailableError(logLine`Workspace ${outside(workspaceId)} not found`);
    const metadata = (ws.metadata ?? {}) as Record<string, unknown>;
    const info: WorkspaceInfo = {
      projectId: ws.projectId,
      projectName: (ws as { projectDisplayName?: string }).projectDisplayName ?? null,
      untrusted: untrusted.has(workspaceId) || metadata[UNTRUSTED_KEY] === true,
      at: now(),
    };
    workspaces.set(workspaceId, info);
    return info;
  }

  /** The CA path launches get: the setting, else the CA fetched from the proxy, if any. */
  async function caFileFor(s: Settings): Promise<string> {
    if (s.caFile) return s.caFile;
    // The first fetch after a start or a proxy change may still run; a launch waits for it
    // (within the hook budget) rather than starting without the CA the proxy has now.
    if (!proxyCa.pathFor(s.proxyUrl) || proxyCa.behind) {
      // Briefly: a hanging proxy must not cost the launch its session.
      await stop.within(CA_WAIT_MS, proxyCa.settled(s.proxyUrl), { resolve: undefined });
    }
    return proxyCa.pathFor(s.proxyUrl);
  }

  /** The same for a new box, with whether the plugin fetched it itself. */
  async function boxCaFile(): Promise<CaFileNow> {
    const s = connection?.settings;
    if (!s) return "missing";
    const path = await caFileFor(s);
    if (path === "") return s.proxyUrl ? "missing" : null;
    return { path, fetched: !s.caFile };
  }

  /** A start that comes once the stop has begun is refused, so none runs unwrapped. */
  const closedWhenStopped = () => true;

  /** Paseo's projects with their folders, as a built-in box is made for one. */
  async function projectFolders(paseo: PaseoCalls): Promise<ProjectFolder[]> {
    return (await paseo.projects.list()).projects.map((p) => ({ id: p.projectId, rootPath: p.projectRootPath }));
  }

  // The three launch hooks: each start prepared in one order by `launches` (server/launches.ts).
  host.addHook(
    "agent.open.before",
    async ({ request }, { paseo, deadline }) => {
      try {
        return await launches.prepare("agent.open.before", request, paseo, deadline);
      } finally {
        // Also when it is refused: the chat then goes on with the process it has.
        if (request.reason === "refresh" && request.purpose !== "history" && request.workspaceId)
          reopener.watch(request.agentId, request.workspaceId);
      }
    },
    { budgetMs: LAUNCH_SHARE_MS, boundMs: Math.max(hookBudget, OPEN_ACCOUNT_MS), closedWhenStopped },
  );
  host.addHook(
    "terminal.create.before",
    ({ request }, { paseo, deadline }) => launches.prepare("terminal.create.before", request, paseo, deadline),
    { budgetMs: LAUNCH_SHARE_MS, boundMs: hookBudget, closedWhenStopped },
  );
  host.addHook(
    "command.run.before",
    ({ request }, { paseo, deadline }) => launches.prepare("command.run.before", request, paseo, deadline),
    { budgetMs: LAUNCH_SHARE_MS, boundMs: hookBudget, closedWhenStopped },
  );
  host.addHook(
    "workspace.create.after",
    async ({ workspace }, { paseo }) => {
      claude.seen(paseo);
      if ((workspace as { untrusted?: boolean }).untrusted !== true) return;
      await settingsPart.answerWithin(NOTE_BOUND_MS, async () => {
        // Remember it across restarts in two places; Paseo tells plugins only at creation.
        const [file, metadata] = await Promise.allSettled([
          untrusted.add(workspace.id),
          paseo.workspaces.ref(workspace.id).setMetadata({ [UNTRUSTED_KEY]: true }),
        ]);
        if (file.status === "rejected" && metadata.status === "rejected") {
          log(
            logLine`could not record workspace ${outside(workspace.id)} as untrusted; it gets no session until the plugin restarts: ${failure(file.reason)}`,
          );
        }
      });
    },
    { budgetMs: NOTE_SHARE_MS, boundMs: NOTE_BOUND_MS },
  );
  host.addHook(
    "agent.close.after",
    async ({ agent }, { paseo }) => {
      claude.seen(paseo);
      manager.untrackAgent(agent.id);
      agentStarts.forget(agent.id);
      claude.untrack(agent.id);
    },
    { budgetMs: NOTE_SHARE_MS, boundMs: 0 },
  );
  host.addHook(
    "agent.archive.after",
    async ({ agent }, { paseo }) => {
      claude.seen(paseo);
      manager.untrackAgent(agent.id);
      agentStarts.forget(agent.id);
      claude.forget(agent.id);
      queue.soon();
    },
    { budgetMs: NOTE_SHARE_MS, boundMs: 0 },
  );
  // Only where the queue can run: Paseo holds a chat's question back until each handler of this hook has answered.
  if (queue.here)
    host.addHook("agent.permission.before", async () => queue.soon(), { budgetMs: NOTE_SHARE_MS, boundMs: 0 });
  // The Switchboard part, after the vault's hooks: Paseo chains one plugin's handlers in the order they
  // were registered, so the part's handlers get the request the vault's made and only add to it.
  const switchboard = (deps.switchboard ?? createSwitchboard)(host, {
    data,
    stop,
    cli: new PaseoCli({ lifetime: stop, env: daemonEnv, profile, log }),
    log,
  });

  host.handle(catalogRpc, async ({ refresh }) => {
    const asked = connection?.vault;
    let unanswered = false;
    try {
      // Read again after a save, it is about the connection as saved: a change of it under way (its sessions are still
      // being revoked) ends first, so the answer is never the old connection's as if it were the new one's.
      if (refresh)
        await stop.within(
          REFRESH_MS,
          changes.idle().then(() => connection?.vault?.catalog.refresh()),
          timeout(logLine`Infisical did not answer in time`),
        );
      // A read that failed just after this tab was told to ask again is its answer: a new one would last as long, and have
      // the tab ask for good.
      else if (connection?.vault && !connection.vault.catalog.failedWithin(FAILED_READ_STANDS_MS))
        await stop.within(
          hookBudget,
          connection.vault.catalog.get(60_000),
          timeout(logLine`Infisical did not answer within 10 s`),
        );
    } catch {
      // The snapshot carries the error, but for a read still under way.
      unanswered = true;
    }
    // The connection as it is now: it may have changed during the read.
    const current = connection;
    const problems = current ? connectionProblems(current.settings) : ["The settings are not loaded yet"];
    const snap = current?.vault?.catalog.snapshot();
    const failed = (snap?.error ?? null) !== null;
    const first = (snap?.fetchedAt ?? null) === null;
    // Not known yet, so the app asks again by itself: neither a list nor an error so far, or a read still goes on,
    // whoever asked for it, or a change of the connection, whose list or error takes the place of this one's.
    const underWay = changes.busy || current?.vault?.catalog.busy === true;
    const waiting = problems.length === 0 && ((first && !failed) || underWay);
    // Whoever asked for the list anew is not given the one from before as if it were that.
    const late = refresh === true && unanswered && !failed && !first && current?.vault === asked;
    return {
      services: snap?.services ?? [],
      fetchedAt: snap?.fetchedAt ? new Date(snap.fetchedAt).toISOString() : null,
      error: late ? logLine`Infisical did not answer in time` : (snap?.error ?? null),
      failure: late ? { kind: "unreachable" as const, status: null } : (snap?.failure ?? null),
      waiting,
      configProblems: problems,
      readWith: current ? testedSettings(current.settings) : undefined,
      hostId: manager.hostId,
    };
  });

  host.handle(statusRpc, async ({ projectId, workspaceId, countAgents }, { paseo }) => {
    const working =
      countAgents === true
        ? stop.within(5_000, workingAgents(paseo, projectId), timeout(logLine`timeout`)).catch(() => null)
        : null;
    const vault = connection?.vault;
    if (vault) await stop.within(5_000, vault.catalog.get(60_000), timeout(logLine`timeout`)).catch(() => undefined);
    manager.prune();
    const counted = manager.status(projectId, connection);
    // Which of the terminals it counts are still open only Paseo knows; one that can't be asked changes nothing.
    if (counted.restartNeeded?.terminals || counted.behind?.terminals) {
      const { terminals } = manager;
      const look = async (id: string) => {
        const list = await listTerminals(paseo, id, terminals, stop);
        if (list) terminals.listed(id, list);
      };
      await Promise.all(terminals.workspacesOf(projectId).map(look));
    }
    return {
      ...manager.status(projectId, connection),
      untrusted: workspaceId ? await isUntrusted(paseo, workspaceId) : false,
      working: await working,
    };
  });

  // Only a hint for the project's sheet (B294): a login that can't be told is unknown, never there and never missing.
  host.handle(signInRpc, async ({ projectId }, { paseo }) => {
    const read = async (): Promise<SignIn | null> => {
      const [folders, starts] = await Promise.all([projectFolders(paseo), checklist.startsHere(paseo)]);
      const project = folders.find(({ id }) => id === projectId);
      if (project === undefined) return SIGN_IN_UNKNOWN;
      const said = await boxes.signedIn(project.rootPath);
      if (said === null) return null;
      const { home, claude, codex } = said;
      return { home, claude: starts("claude") ? claude : "off", codex: starts("codex") ? codex : "off" };
    };
    return stop.within(5_000, read(), timeout(logLine`timeout`)).catch(() => SIGN_IN_UNKNOWN);
  });

  host.handle(revokeRpc, async ({ projectId }) => {
    // In the project's turn: sessions of the project being fetched now are revoked too, and
    // launches of other projects go on.
    const r = await manager.revokeProject(projectId);
    log(logLine`revoked ${outside(r.revoked)} session(s) of project ${outside(projectId)} on request`);
    return r;
  });

  host.handle(renewRpc, async ({ projectId }) => {
    const agents = await underStartLimit((lease) => manager.replace(projectId, lease));
    log(logLine`new session for project ${outside(projectId)} on request; ${outside(agents)} agent(s) change over`);
    return { agents };
  });

  /** `work` on a project's sessions as a start does it: with a hold on the host lock, within a start's budget. */
  async function underStartLimit<T>(task: (lease: Lease) => Promise<T>): Promise<T> {
    const limit = limitOf(hookBudget, "start");
    try {
      const work = lock.shared(limit.signal(Infinity)).then(async (lease) => {
        try {
          return await task(lease);
        } finally {
          lease.release();
        }
      });
      return await stop.wait(
        work,
        limit,
        timeout(logLine`Agent Vault did not answer within ${outside(Math.round(hookBudget / 1000))} s`),
      );
    } finally {
      limit.release();
    }
  }

  host.handle(restartRpc, async ({ projectId, which }, { paseo }) => {
    const behind = which === "behind";
    const agents = behind
      ? await underStartLimit((lease) => manager.agentsBehind(projectId, lease))
      : manager.staleAgents(projectId);
    const failures = await Promise.all(
      agents.map(async (id) => {
        try {
          await reopener.changeOver(paseo, id);
          return null;
        } catch (reason) {
          return { id, reason };
        }
      }),
    );
    let failed = 0;
    for (const f of failures) {
      if (!f) continue;
      failed++;
      // Keep agents that failed for a passing reason, so the card stays.
      if (goneFromPaseo(f.reason)) manager.untrackAgent(f.id);
    }
    if (!behind) manager.clearStaleTerminals(projectId);
    return { reloaded: agents.length - failed, failed };
  });

  host.handle(trustRpc, async ({ workspaceId }, { paseo }) => {
    // While the record can't be read, nothing is changed.
    await untrusted.ready();
    // The file may not hold the workspace, as when its write failed at the creation. It does before the metadata's mark
    // goes: so when the file then can't be written, or the plugin ends in between, a restart still finds the block.
    if (untrusted.has(workspaceId)) await untrusted.rewrite();
    await paseo.workspaces.ref(workspaceId).setMetadata({ [UNTRUSTED_KEY]: null });
    await untrusted.delete(workspaceId);
    workspaces.delete(workspaceId);
    log(logLine`workspace ${outside(workspaceId)} allowed to get sessions`);
    return { ok: true };
  });

  /** The client ID and secret entered in the app, checked as a save checks them; says which of the two looks wrong. */
  function enteredPair({ clientId, clientSecret }: { clientId: string; clientSecret: string }) {
    try {
      // A secret that passes, so only the client ID can be refused here.
      credentials.check(clientId, "x");
    } catch (error) {
      throw new EnteredValueError("clientId", errorText(error));
    }
    try {
      return credentials.check(clientId, clientSecret);
    } catch (error) {
      throw new EnteredValueError("clientSecret", errorText(error));
    }
  }

  // A second click while a test runs gets the same result, not a second login, unless the settings
  // or the stored credentials changed since that run began, or it tests other values entered in the app.
  let testRun: { key: string; promise: Promise<ConnectionTestAnswer> } | null = null;
  host.handle(testConnectionRpc, async ({ entered }) => {
    // A pair of an earlier version is bound to its address with the first load.
    await initialLoad;
    // Read the saved document rather than the applied copy, so a test right after a save checks
    // what was saved.
    const state = await settingsHandle.read();
    const key = JSON.stringify([state.revision, credentialGeneration, entered ?? null]);
    if (testRun?.key !== key) {
      const promise: Promise<ConnectionTestAnswer> = (async () => {
        if (state.status !== "ready")
          throw new RpcError(logLine`The settings document is invalid; fix or reset it first`);
        const saved = state.values as Settings;
        const values = entered === undefined ? saved : withEntered(saved, entered);
        const identity = entered?.identity;
        const result = await runConnectionTest(values, {
          entered: entered !== undefined,
          boxMode: inBoxMode,
          hostId: manager.hostId,
          lifetime: stop,
          // The CA the test fetched is as good as one fetched in the background; one of an address not saved is not kept.
          onCa:
            values.caFile || entered !== undefined
              ? undefined
              : (proxyUrl, ca) => proxyCa.store(proxyUrl, ca).catch(() => undefined),
          readCredentials: async (settings) =>
            identity !== undefined && "clientId" in identity ? enteredPair(identity) : credentials.read(settings),
          ...deps.connectionTest,
        });
        const failed = result.steps.find((s) => s.status === "failed");
        log(failed ? logLine`connection test failed at: ${outside(failed.label)}` : logLine`connection test passed`);
        return result;
      })().finally(() => {
        if (testRun?.promise === promise) testRun = null;
      });
      testRun = { key, promise };
    }
    return testRun.promise;
  });

  host.seeApps(connectedSubscription);

  // Never an error: without a box list the answer says it is not available, and the log says why.
  host.handle(boxesRpc, (_input, { paseo }) => boxes.answer(() => projectFolders(paseo)));
  host.handle(resourcesRpc, () => boxes.resourcesNow());
  host.handle(boxPortsRpc, ({ name }) => boxes.portsOf(name));
  host.handle(boxProgramsRpc, ({ name }) => boxes.programsOf(name));

  // Answers at once; the job's progress comes with the boxes answer. The input goes to the plan builder as it came,
  // so the builder's check holds whether Paseo checked it or not.
  host.handle(boxActionRpc, async (input, { paseo }) => {
    // The app's background fetch holds its box as a chat does, but nobody sees one to close.
    await appGit?.endBackground(input.name);
    return boxes.act(input, () => projectFolders(paseo));
  });

  // Never waits for a build or a box; what waits comes with the boxes answer.
  host.handle(boxUpdateRpc, async (input) => {
    // As for an action: the app's background fetch is not to keep the box waiting.
    if (input.ask === "update") await appGit?.endBackground(input.name);
    return boxes.update(input);
  });

  // The files in a box (B43): each input goes to `BoxFiles` as it came, which checks it whether Paseo did or not.
  host.handle(filePlacesRpc, (input) => boxes.files.places(input));
  host.handle(fileListRpc, (input) => boxes.files.list(input));
  host.handle(fileReadRpc, (input) => boxes.files.read(input));
  host.handle(fileWriteRpc, (input) => boxes.files.write(input));
  host.handle(fileThereRpc, (input) => boxes.files.there(input));
  host.handle(filePutRpc, (input) => boxes.files.put(input));
  host.handle(fileEntriesRpc, (input) => boxes.files.entries(input));
  host.handle(fileChangeRpc, (input) => boxes.files.change(input));
  // The snapshots of a box (B46): each input goes to `BoxSnapshots` as it came, which checks it whether Paseo did or
  // not. Both answer at once; how a job goes comes with the first.
  host.handle(snapshotsRpc, (input) => boxes.snapshots.answer(input));
  host.handle(snapshotsDoRpc, (input) => boxes.snapshots.ask(input));

  // Answers at once; the build's progress comes with the boxes answer's image line.
  host.handle(boxImageBuildRpc, () => boxes.buildImage());

  // The setup checklist: only reads, bounded below Paseo's 30 s for a plugin call (the Podman read alone may take 10 s).
  // Infisical's line as the status tab has it: the catalog read as of the last minute, so a tab opened first is not
  // left at "has not answered yet".
  host.handle(setupRpc, async (_input, { paseo }) => {
    // What was saved just before the app asks counts, as the step it puts away (B293).
    await stop
      .within(
        5_000,
        changes.run(async () => undefined),
        timeout(logLine`timeout`),
      )
      .catch(() => undefined);
    const vault = connection?.vault;
    if (vault) await stop.within(5_000, vault.catalog.get(60_000), timeout(logLine`timeout`)).catch(() => undefined);
    const lines = await stop.within(
      SETUP_READ_MS,
      checklist.lines(paseo),
      timeout(logLine`the setup check did not end in time`),
    );
    return { lines };
  });

  // *Set Up Box Mode…*: only while the box mode line offers it, by the same rule read anew; the request carries nothing.
  host.handle(boxModeSetupRpc, async (_input, { paseo }) => {
    const refusal = await stop.within(
      SETUP_READ_MS,
      checklist.setUpBoxMode(paseo),
      timeout(logLine`the box mode setup did not start in time`),
    );
    return refusal === null ? { ok: true as const } : { ok: false as const, reason: refusal };
  });

  // What box mode's guide makes its commands of: only reads, and nothing in box mode.
  host.handle(boxModePlaceRpc, async () => ({
    place: await stop.within(
      SETUP_READ_MS,
      checklist.boxModePlace(),
      timeout(logLine`the folders for box mode could not be read in time`),
    ),
  }));

  // *Turn Off…* of Paseo's agent tools: the one change the plugin itself makes in Paseo's settings; the request carries nothing.
  host.handle(agentToolsOffRpc, async (_input, { paseo }) => {
    const refusal = await checklist.turnOffAgentTools(paseo);
    return refusal === null ? { ok: true as const } : { ok: false as const, reason: refusal };
  });

  host.handle(proxyCaRpc, async ({ refresh, dismissChange }) => {
    const asked = connection?.settings;
    if (!asked) throw new RpcError(logLine`The settings are not loaded yet`);
    if (dismissChange) await proxyCa.dismissChange();
    if (refresh && !asked.caFile && asked.proxyUrl && !proxyUrlProblem(asked.proxyUrl)) {
      await proxyCa.refresh(asked.proxyUrl, { fresh: true }).catch(() => undefined);
    }
    // The settings as they are now: they may have changed meanwhile.
    const current = connection?.settings ?? asked;
    return proxyCa.status(current.caFile, current.proxyUrl);
  });

  async function credentialsStatus(s: Settings | null) {
    return {
      storedAt: await credentials.storedAt(),
      dir: credentials.dir,
      clientIdFile: credentials.clientIdFile,
      clientSecretFile: credentials.clientSecretFile,
      inUse: s ? credentials.inUse(s) : false,
      setByHand: s ? credentials.setByHand(s) : false,
      unused: s ? await unusedBy(s) : false,
    };
  }

  /**
   * Whether the stored pair is one none of these settings lead to. Where that can't be known in `CREDENTIALS_LOOK_MS`
   * they may lead to it, so it is not called unused.
   */
  async function unusedBy(...all: Settings[]): Promise<boolean> {
    const looks = Promise.all(all.map((s) => credentials.unused(s)));
    return (await stop.within(CREDENTIALS_LOOK_MS, looks, { resolve: [false] })).every(Boolean);
  }

  /**
   * Revokes this host's sessions while the old credentials are still on disk: once the files are
   * replaced or gone, the old client could not log in again to revoke them. Then sets that client
   * aside. Only when the settings use the stored files, by whatever path; other files do not change here. Where that
   * can't be known in `CREDENTIALS_LOOK_MS` they may, so no session stays active unsaid.
   */
  async function setAsideOldCredentials(): Promise<{ unrevoked: number; setAside: boolean }> {
    const current = connection;
    if (!current?.vault) return { unrevoked: 0, setAside: false };
    const changing = await stop.within(CREDENTIALS_LOOK_MS, credentials.changes(current.settings), { resolve: true });
    if (!changing) return { unrevoked: 0, setAside: false };
    const r = await manager.revokeAll("the credentials changed", stop.timeoutSignal(10_000));
    if (r.revoked > 0) log(logLine`revoked ${outside(r.revoked)} session(s) before changing the credentials`);
    if (r.failed > 0)
      log(logLine`${outside(r.failed)} session(s) could not be revoked before changing the credentials`);
    current.vault.api.retire?.();
    return { unrevoked: r.failed, setAside: true };
  }

  /**
   * After new or deleted credentials: a new vault, from the settings as saved, not as applied
   * last. An invalid document leaves the settings as applied, as for any change.
   */
  async function reconnect(): Promise<void> {
    credentialGeneration++;
    if (connection) await replaceConnection(connection.settings);
  }

  /**
   * A credential change: in the turn of settings changes and with the host lock held exclusively,
   * so it runs alone, after every launch under way, and connects anew before any launch goes on.
   * One whose turn has not come when the stop begins changes nothing: the stop revokes with the
   * files as they are, and nothing would revoke the sessions of an identity replaced after that.
   * One under way, the stop waits for; what it would write after the stop is over is refused where
   * every write is (`data`).
   */
  function credentialChange<T>(work: () => Promise<T>): Promise<T> {
    return changes.run(() =>
      lock.exclusive(() => {
        if (stop.begun) throw new PluginStoppedError();
        return work();
      }),
    );
  }

  host.handle(credentialsRpc, async () => {
    const state = await settingsHandle.read();
    return credentialsStatus(state.status === "ready" ? (state.values as Settings) : null);
  });

  host.handle(saveCredentialsRpc, ({ clientId, clientSecret, infisicalUrl, besideOwnFiles }) =>
    credentialChange(async () => {
      const state = await settingsHandle.read();
      const own = state.status === "ready" && credentials.setByHand(state.values as Settings);
      if (own && besideOwnFiles !== true) {
        throw new RpcError(
          logLine`The credential files are set by hand. Clear both of their paths in the settings to store the credentials here.`,
        );
      }
      // Refused values change nothing: checked before the old client is set aside.
      credentials.check(clientId, clientSecret);
      credentials.checkAddress(infisicalUrl);
      const { unrevoked, setAside } = await setAsideOldCredentials();
      let saved = false;
      try {
        const stored = await credentials.save(clientId, clientSecret, infisicalUrl);
        saved = true;
        log(logLine`stored new client credentials in ${outside(credentials.dir)}`);
        return { ...stored, unrevoked };
      } finally {
        // Also after a failed write when the old client was set aside. Beside files of the user's own nothing changes
        // for the connection until the settings name the stored ones, which connects anew as any change of them does.
        if (setAside || (saved && !own)) await reconnect();
      }
    }),
  );

  host.handle(deleteCredentialsRpc, () =>
    credentialChange(async () => {
      const { unrevoked, setAside } = await setAsideOldCredentials();
      let removed = false;
      try {
        removed = await credentials.remove();
        if (removed) log(logLine`deleted the stored client credentials in ${outside(credentials.dir)}`);
        return { removed, unrevoked };
      } finally {
        if (removed || setAside) await reconnect();
      }
    }),
  );

  host.handle(deleteUnusedCredentialsRpc, ({ storedAt }) =>
    credentialChange(async () => {
      // Paseo reads and writes the settings one after another, so this read knows every save the app got no answer to.
      const state = await settingsHandle.read();
      const unused =
        state.status === "ready" &&
        // The connection of settings changed just now revokes its sessions with the files they named.
        (await unusedBy(state.values as Settings, ...(connection ? [connection.settings] : []))) &&
        (await credentials.storedAt()) === storedAt;
      if (!unused) return { removed: false };
      const removed = await credentials.remove();
      if (removed) log(logLine`deleted the unused client credentials in ${outside(credentials.dir)}`);
      return { removed };
    }),
  );

  /**
   * What a save cut off by the end of the process left beside the credential files goes at the start, or in the upkeep
   * once it is old enough that no other process can still be writing it.
   */
  const cutOff = { gone: false, failed: false };
  async function removeCutOffCredentials(): Promise<void> {
    if (cutOff.gone || stop.begun) return;
    try {
      const { removed, left } = await credentials.removeCutOff();
      cutOff.gone = left === 0;
      if (removed > 0) log(logLine`deleted ${outside(removed)} file(s) a cut-off save of the credentials left`);
    } catch (error) {
      // The upkeep tries again; the log says it once.
      if (!cutOff.failed && !stop.begun)
        log(logLine`could not delete what a cut-off save of the credentials left: ${failure(error)}`);
      cutOff.failed = true;
    }
  }
  void removeCutOffCredentials();

  const upkeepRegistration = stop.own("begin", () => stopUpkeep());
  const upkeep = deps.upkeep?.(upkeepRegistration) ?? upkeepRegistration;
  const stopUpkeep = upkeep.every(deps.pruneIntervalMs ?? 30_000, () => {
    manager.prune();
    refreshCaIfDue(connection?.settings ?? null);
    void manager.flushRevokeQueue().catch(() => undefined);
    void manager.confirmUsed().catch(() => undefined);
    reopener.run();
    leftovers.tick();
    void removeCutOffCredentials();
    if (inBoxMode) keepNeutral();
  });

  /**
   * What the stop leaves to the next start, decided once from the settings as saved: `next`, the
   * vault the next start's check for leftovers uses (the one of `c`, unless the saved settings make
   * another connection or cannot be read, when the next start connects otherwise or not at all and
   * its check cannot see what `c`'s identity left), and `replaced`, whether the saved settings make
   * another connection (a connection or credential change the stop overtook). The read gets
   * `STOP_READ_MS` from when it begins, and less when `stopLimit`, the stop's time, passes first
   * (`undefined` for a turn that launches held up past the stop's time); one that does not answer
   * in it counts as one that cannot be read.
   */
  async function nextStart(c: Connection | null, stopLimit: Deadline | undefined): Promise<NextStart> {
    if (!c?.vault) return NOTHING_FOR_NEXT_START;
    const readLimit = limitOf(STOP_READ_MS, "stop read", stopLimit);
    // A read that throws at once counts as one that fails.
    const reading = new Promise<Awaited<ReturnType<typeof settingsHandle.read>>>((resolve) =>
      resolve(settingsHandle.read()),
    );
    const state = await stop
      .wait(reading, readLimit, timeout(logLine`settings not read in time`))
      .catch(() => null)
      .finally(() => {
        readLimit.release();
      });
    if (state?.status !== "ready") return NOTHING_FOR_NEXT_START;
    const same = connectionKey(state.values as Settings, credentialGeneration) === c.key;
    return { next: same ? c.vault : null, replaced: !same };
  }

  /**
   * The stop function Paseo calls. From the stop's begin no RPC or hook starts and no launch decides on a session (see
   * `forLaunches`); fetches under way end in their project's turn, and changes waiting for the lock still see the
   * connection they change. Each owner registered with the lifetime ends in its phase, all within the stop's time: the
   * sessions' turn reads and revokes, then the RPCs and hooks under way end and the writes they handed in land (the
   * proxy CA, untrusted workspaces, Claude account checks) so the next start reads them, while the Switchboard part
   * closes, then the sessions' report. What is still under way when the time is up writes nothing and changes nothing in
   * Paseo once the stop is over, also when it ran out of time or failed.
   */
  return async function stopPlugin() {
    const limit = limitOf(STOP_BUDGET_MS, "stop");
    try {
      await stop.stopWithin(limit);
    } finally {
      limit.release();
    }
  };
}
