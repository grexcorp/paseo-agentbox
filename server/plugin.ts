import { anySignal, Lifetime, type Registration } from "./lifetime";
import type { Deadline } from "./deadline";
import { REAL_CLOCK, type Clock } from "./time";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { hostname } from "node:os";
import type { PluginLaunchWrap, PluginServerContext } from "@getpaseo/plugin/server";
import {
  boxActionRpc,
  boxesRpc,
  boxImageBuildRpc,
  boxModeSetupRpc,
  setupRpc,
  catalogRpc,
  credentialsRpc,
  deleteCredentialsRpc,
  proxyCaRpc,
  saveCredentialsRpc,
  restartRpc,
  revokeRpc,
  statusRpc,
  testConnectionRpc,
  trustRpc,
  type ConnectionTestAnswer,
} from "../shared/rpc";
import {
  assignedServices,
  gitUrlProblem,
  infisicalUrlProblem,
  missingConnectionSettings,
  proxyUrlProblem,
  settingsDefinition,
  type Settings,
} from "../shared/settings";
import { UNTRUSTED_KEY } from "../shared/settings";
import { LOG_LINE_MAX, messageOf } from "../shared/one-line";
import { boxGroupsDefinition } from "../shared/box-groups";
import { paseoHomeOf } from "./paseo-worktrees";
import { hostProfile } from "./host-profile";
import { DEFAULT_PREVIEW_BASE } from "../shared/preview-base";
import { Catalog } from "./catalog";
import { connectionKey, makeConnection, type Connection, type Vault } from "./connection";
import { runConnectionTest, type ConnectionTestDeps } from "./connection-test";
import { CredentialStore } from "./credential-store";
import { DataFolder, defaultDataDir } from "./data-dir";
import { agentInstructions, instructionFacts } from "./agent-instructions";
import { buildEnv } from "./env";
import { InfisicalClient } from "./infisical";
import { LeftoverChecks } from "./leftovers";
import { failure, logLine, outside, type LogText } from "./log-text";
import { HostLock, SerialQueue } from "./host-lock";
import { fetchProxyCa, ProxyCaStore, type FetchedCa } from "./proxy-ca";
import { sameList, SessionManager, VaultUnavailableError, type LiveSession, type VaultApi } from "./sessions";
import { UntrustedStore } from "./untrusted-store";
import { ACCOUNT_ENV, createClaudeAccounts, OPEN_ACCOUNT_MS } from "./claude-accounts";
import { BoxActions } from "./box-actions";
import { boxStateFolder, BuiltInBoxes, type ProjectFolder } from "./built-in-boxes";
import { BoxCommand } from "./box-command";
import { BoxImage } from "./box-image";
import { OwnFiles } from "./own-files";
import { BoxSource } from "./box-source";
import { LaunchWrap, starterLine, WRAP_CONFLICT_REASON, WrapConflictError, type StarterMode } from "./launch-wrap";
import { SETUP_NOT_COMPLETE, setupCloses } from "../shared/setup-checklist";
import { boxModeOffered, setupLines, startLines, type KernelFacts, type SetupFacts } from "./setup-checklist";
import { BoxModeSetup } from "./box-mode-setup";
import { PROVIDERS_LOADING_MS, PROVIDERS_POLL_MS, SetupReader } from "./setup-facts";
import { OwnStarter } from "./own-starter";
import { PaseoCli } from "./paseo-cli";
import { PluginStoppedError, errorText, RpcError, type PaseoCalls } from "./stop";
import { createSwitchboard } from "./switchboard/index";
import type { CheckAnswer } from "../shared/claude-model";

const HOOK_BUDGET_MS = 10_000;
/**
 * The shares of the request budget (`HookShare`) of the vault's hooks. A launch's hook waits at most
 * `HOOK_BUDGET_MS` for its session and, for an agent, side by side with it, `OPEN_ACCOUNT_MS` for the
 * Claude account (its settings read, workspace lookup, model lookup and checks); its share leaves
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
const SETUP_READ_MS = 20_000;
/** How long a launch waits for a CA fetch that is under way. */
const CA_WAIT_MS = 2_000;
/** How often the check for sessions an earlier run left behind is tried again after it failed. */
const LEFTOVER_RETRY_MS = 5 * 60_000;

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
  /**
   * For tests: a signal that ends the time limit of a start, a stop or the stop's read of the settings instead of its
   * `ms` (the model of `test/session-model.ts` ends one start's limit alone this way), or undefined to keep its `ms`.
   * Each limit is a deadline of the plugin's lifetime on `time` either way.
   */
  timeLimit?: (ms: number, purpose: TimeLimitPurpose) => AbortSignal | undefined;
  /** Replaces the request of the Claude account usage check, for tests. */
  claudeProbe?: (url: string, signal?: AbortSignal) => Promise<CheckAnswer>;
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
  /** Replaces the box mode line's read of the kernel, for tests. */
  boxModeKernel?: () => Promise<KernelFacts>;
  /** Replaces the read of `/proc/self/cgroup` (the daemon's unit for box mode's setup), for tests. */
  daemonCgroup?: () => Promise<string>;
  /** Replaces where box mode's network guard's folder, rules and the uid map are read (`NET_GUARD_PATHS`), for tests. */
  netGuardPaths?: Readonly<Record<"running" | "rules" | "uidMap", string>>;
}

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

/** An address for a message, without any user name or password in it. */
function shownUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return "An address";
  }
}

function connectionProblems(s: Settings): string[] {
  const problems = missingConnectionSettings(s).map((m) => `Set the ${m}`);
  const checks = [
    s.infisicalUrl ? infisicalUrlProblem(s.infisicalUrl) : null,
    proxyUrlProblem(s.proxyUrl),
    ...s.gitUrls.map((u) => {
      const p = gitUrlProblem(u);
      return p ? `${shownUrl(u)}: ${p}` : null;
    }),
  ];
  for (const c of checks) if (c) problems.push(c);
  return problems;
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
  projectId: string;
  projectName: string | null;
  untrusted: boolean;
  at: number;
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
  const manager = new SessionManager(deps.hostId ?? computeHostId(daemonEnv), forLaunches, sessions, now, log);
  const settingsHandle = host.registerSettings(settingsDefinition);
  // The Boxes tab's own groups: kept by Paseo for the app, never read here; they only sort the tab.
  host.registerSettings(boxGroupsDefinition);
  const data = new DataFolder(deps.dataDir ?? defaultDataDir(daemonEnv), stop);
  const proxyCa = new ProxyCaStore(data, stop, deps.fetchCa ?? fetchProxyCa, now, log, () =>
    connection && !connection.settings.caFile ? connection.settings.proxyUrl : null,
  );
  const credentials = new CredentialStore(data, now);
  let credentialGeneration = 0;
  const untrusted = new UntrustedStore(data, stop);
  // The one runner of the built-in boxes' programs. Its runs' deadlines are the lifetime's; the stop kills its runs
  // under way and keeps new ones from starting.
  // A box is up to date when it runs from the image boxes start from now: with an own Containerfile, its own image.
  const boxCommand: BoxCommand = new BoxCommand({
    daemonEnv,
    profile,
    lifetime: stop,
    currentImage: (): Promise<string | null> => boxImage.listImage(),
  });
  const boxes = new BoxSource({ command: boxCommand, log, now });
  // The base of built-in boxes' previews: one the plugin does not take is named once, and the default stands.
  if (profile.settings.preview.refused) {
    log(
      logLine`preview base: ${outside(profile.settings.preview.variable)} is no http or https address of a host alone; previews use ${outside(DEFAULT_PREVIEW_BASE)}`,
    );
  }
  // Box mode the plugin refuses (no box homes' folder): said once here; every box start and creation refuses with it.
  if (profile.kind === "refused") log(logLine`box mode: ${outside(profile.reason)}`);
  // The host's own Containerfile and agent rules, from the daemon's environment only (server/own-files.ts).
  const ownFiles = new OwnFiles({ command: boxCommand, daemonEnv, profile, dataDir: data.dir, now });
  const boxImage: BoxImage = new BoxImage({ command: boxCommand, data, log, now, own: ownFiles });
  // Creating, setting up again and deleting a built-in box: the CA file is the one launches get now; Set Up Again
  // builds the image through the image line's build.
  const builtInBoxes = new BuiltInBoxes({
    command: boxCommand,
    data,
    image: boxImage,
    daemonEnv,
    profile,
    caFile: () => (connection ? caFileFor(connection.settings) : Promise.resolve("")),
    log,
    own: ownFiles,
  });
  const boxActions = new BoxActions({
    command: boxCommand,
    builtIn: builtInBoxes,
    stateFolder: (name) => boxStateFolder(data, name),
    log,
    now,
  });
  // The own starter of the built-in boxes, while Podman is on the daemon's PATH; decides the wrap of every start of the
  // launch hooks.
  const ownStarter = new OwnStarter({
    data,
    daemonEnv,
    profile,
    boxes: builtInBoxes,
    create: (name, projectId, projects) => boxActions.ensure(name, projectId, projects),
    log,
  });
  const launchWrap = new LaunchWrap({ daemonEnv, log, ownStarter });
  // In box mode, Paseo's starts without a hook go through box mode's guard into the neutral box (box-mode/no-host-start):
  // its start file and the box itself come now, as early as the plugin can, and again at each upkeep tick while they are
  // not there. A start without a hook that comes before them (Paseo's model lists at the daemon's start may) is refused
  // by the guard, and Paseo's provider entry shows an error until its next refresh. A write that throws logs one line per
  // failing spell; a creation of `none` that fails in its job logs as every box action does, at each tick it is tried.
  const inBoxMode = profile.kind === "boxMode";
  let neutralFailed = false;
  const keepNeutral = () =>
    void ownStarter.keepNeutral().then(
      () => {
        neutralFailed = false;
      },
      (error: unknown) => {
        if (!neutralFailed) log(logLine`the neutral start file was not written: ${failure(error)}`);
        neutralFailed = true;
      },
    );
  if (inBoxMode) keepNeutral();
  // The box mode line of the setup checklist and its one action, the setup (docs/setup.md, "Box mode: set up from the
  // app"): arguments from the daemon's environment and its own process only.
  const boxMode = new BoxModeSetup({
    daemonEnv,
    profile,
    command: boxCommand,
    log,
    ...(deps.boxModeKernel ? { kernel: deps.boxModeKernel } : {}),
    ...(deps.daemonCgroup ? { cgroup: deps.daemonCgroup } : {}),
    ...(deps.netGuardPaths ? { netGuardPaths: deps.netGuardPaths } : {}),
  });
  // The setup checklist's facts; each start of the launch hooks asks the lines that close starts (`setupGate`).
  const setup = new SetupReader({
    daemonEnv,
    command: boxCommand,
    image: boxImage,
    connection: () => setupConnection(connection),
    now,
    inBoxMode: () => boxMode.on,
    boxMode: (paseo) => boxMode.facts(paseo),
    boxModeOn: () => boxMode.onFacts(),
  });
  /** Infisical, the proxy and "block on failure" for the checklist, as `connection` and the proxy's CA have them. */
  function setupConnection(current: Connection | null): Pick<SetupFacts, "infisical" | "proxy" | "blockOnFailure"> {
    const s = current?.settings ?? null;
    const snap = current?.vault?.catalog.snapshot();
    const proxyUsable = !!s?.proxyUrl && !proxyUrlProblem(s.proxyUrl);
    const ca = s && proxyUsable ? proxyCa.status(s.caFile, s.proxyUrl) : null;
    const caReady = ca !== null && ca.mode !== "missing";
    return {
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
  async function apply(next: Settings): Promise<void> {
    refreshCaIfDue(next);
    if (connectionKey(next, credentialGeneration) === connection?.key) {
      applyOrdinary(next);
      return;
    }
    await lock.exclusive(async () => {
      const latest = await savedOr(next);
      if (connectionKey(latest, credentialGeneration) === connection?.key) applyOrdinary(latest);
      else await replaceConnection(latest);
    });
  }

  /**
   * Same vault, new settings. Sessions that no longer match are revoked in each project's turn,
   * after the decisions made with the settings before; a session fetched for the new assignment
   * in the meantime stays.
   */
  function applyOrdinary(next: Settings): void {
    const before = connection!.settings;
    connection = makeConnection(next, connection!.vault, connection!.key);
    // Projects whose entries this change rewrote; in the others, only a session holding a service
    // the assignment no longer reaches can go.
    const touched = (projectId: string) =>
      !sameList(assignedServices(before, projectId), assignedServices(next, projectId));
    void manager
      .revokeChanged("the assigned services changed", touched)
      .then((list) => {
        for (const r of list)
          log(logLine`assignment of project ${outside(r.projectId)} changed; revoked ${outside(r.revoked)} session(s)`);
      })
      .catch((error: unknown) => log(logLine`could not revoke after an assignment change: ${failure(error)}`));
  }

  /** The settings as saved, or `fallback` while the document is invalid. */
  async function savedOr(fallback: Settings): Promise<Settings> {
    const state = await settingsHandle.read();
    return state.status === "ready" ? (state.values as Settings) : fallback;
  }

  /**
   * Puts a connection with a new vault in place. Runs with the host lock held exclusively: no
   * launch runs or starts, so every session of the old vault is known here and none is added.
   * The new connection is made from the settings as saved once the old sessions are revoked, so
   * launches waiting for the lock go on with what was saved meanwhile.
   */
  async function replaceConnection(fallback: Settings): Promise<void> {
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
    const next = await savedOr(fallback);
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

  /** Applies the settings as saved, in the next turn; calls while that turn waits share it. */
  function applySaved(): Promise<void> {
    if (!applyQueued) {
      const queued: Promise<void> = changes
        .run(async () => {
          if (applyQueued === queued) applyQueued = null;
          if (stop.begun) return;
          const state = await settingsHandle.read();
          if (state.status !== "ready") {
            log(logLine`the settings document is invalid; fix it in the plugin settings`);
            return;
          }
          await apply(state.values as Settings);
        })
        .catch((error: unknown) => log(logLine`could not apply settings: ${failure(error)}`));
      applyQueued = queued;
    }
    return applyQueued;
  }

  // The first turn reads what earlier runs stored.
  void changes.run(() => Promise.all([proxyCa.load(), untrusted.load()]));
  // Paseo reruns the open hook of every live agent when the plugin starts. Hooks wait for the
  // first settings load, or they would reopen those agents without a session.
  const initialLoad: Promise<void> = applySaved();
  const unsubscribe = settingsHandle.subscribe(() => void applySaved());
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
    // (within the hook budget) rather than starting without the CA.
    if (!proxyCa.pathFor(s.proxyUrl)) {
      // Briefly: a hanging proxy must not cost the launch its session.
      await stop.within(CA_WAIT_MS, proxyCa.settled(s.proxyUrl), { resolve: undefined });
    }
    return proxyCa.pathFor(s.proxyUrl);
  }

  interface Granted {
    env: Record<string, string>;
    session: LiveSession;
    projectId: string;
  }

  /**
   * The variables a launch in `workspaceId` gets, or null to leave it unchanged. Throws only when
   * the host is set to refuse launches without a session. Everything counts toward one hook
   * budget: waiting for the first settings load and for the host lock included.
   */
  async function grant(
    paseo: PaseoCalls,
    workspaceId: string | null,
    incoming: Record<string, string>,
    sooner?: Deadline,
    inBox = false,
  ): Promise<Granted | null> {
    if (!workspaceId) return null;
    const limit = limitOf(hookBudget, "start", sooner);
    let projectId: string | null = null;
    // Set once the settings are loaded; decides what a failure does.
    let entry: Connection | null = null;
    try {
      await stop.wait(initialLoad, limit, { resolve: undefined }).catch(() => undefined);
      entry = forLaunches();
      if (!entry) return null;
      const work = (async () => {
        // Past the budget the launch gives up and its lease ends with the limit, so from then on it changes no
        // session state (see `SessionManager.acquire`); a fetch it started keeps a lease of its own.
        const lease = await lock.shared(limit.signal(Infinity));
        try {
          const ws = await resolveWorkspace(paseo, workspaceId);
          projectId = ws.projectId;
          if (ws.untrusted) return null;
          // Not configured: the plugin stays out of the way. The vault cannot change while the
          // lease is held.
          if (!forLaunches()?.vault) return null;
          const granted = await manager.acquire(ws.projectId, ws.projectName, lease);
          if (!granted) return null;
          // From here on, one connection: the one the session goes with.
          const { session, connection: used } = granted;
          const settings = used.settings;
          if (!settings.proxyUrl || proxyUrlProblem(settings.proxyUrl)) {
            throw new VaultUnavailableError(logLine`Set a valid proxy URL in the Agent Vault settings`);
          }
          const caFile = await caFileFor(settings);
          return { session, projectId: ws.projectId, settings, caFile };
        } finally {
          lease.release();
        }
      })();
      const result = await stop.wait(
        work,
        limit,
        timeout(logLine`Agent Vault did not answer within ${outside(Math.round(hookBudget / 1000))} s`),
      );
      if (!result) return null;
      const built = buildEnv(
        {
          proxyUrl: result.settings.proxyUrl,
          token: result.session.token,
          caFile: result.caFile,
          gitUrls: result.settings.gitUrls,
          generalProxy: result.settings.generalProxy,
          hostKeys: result.session.hostKeys,
        },
        incoming,
        // In a built-in box the command does not inherit the daemon's variables: nothing to build on.
        inBox ? {} : daemonEnv,
      );
      if (built.warning) manager.recordError(result.projectId, built.warning);
      return { env: built.env, session: result.session, projectId: result.projectId };
    } catch (error) {
      if (projectId) manager.recordError(projectId, errorText(error));
      log(logLine`no session for workspace ${outside(workspaceId)}: ${failure(error)}`);
      if (entry?.settings.onFailure === "block") throw new RpcError(logLine`Agentbox: ${errorText(error)}`);
      return null;
    } finally {
      limit.release();
    }
  }

  /**
   * One start of a launch hook under its start budget (`hookBudget`, within the hook's `deadline`), taken before
   * anything waits, so the setup check and the session both count toward it; released when the start ends.
   */
  function withStartLimit<T>(deadline: Deadline, start: (limit: Deadline) => Promise<T>): Promise<T> {
    const limit = limitOf(hookBudget, "start", deadline);
    return start(limit).finally(() => limit.release());
  }

  /** A start that comes once the stop has begun is refused, so none runs unwrapped. */
  const closedWhenStopped = () => true;

  /**
   * The setup checklist's gate of one start of `hook` (S5, "Setup checklist"): while a line that closes starts is red
   * (`startLines`), nothing starts and Paseo hears `SETUP_NOT_COMPLETE`; so too when the lines cannot be read within the
   * hook's bound. Infisical and the proxy close through "block on failure" in `grant`, not here. While the only
   * reason is a provider still loading in Paseo's snapshot (`agentToolsLoading`, as right after the daemon starts), it
   * reads again every `PROVIDERS_POLL_MS` for up to `PROVIDERS_LOADING_MS` of the hook's budget, then refuses.
   */
  async function setupGate(hook: string, deadline: Deadline, paseo: PaseoCalls): Promise<void> {
    // The lines that close, each as its check and reason (fixed words), so the log says which; the check that failed.
    let closing: string;
    try {
      const read = async () =>
        startLines(
          await stop.wait(setup.startFacts(paseo), deadline, {
            reject: () => new VaultUnavailableError(logLine`the setup check did not end in time`),
          }),
        );
      let lines = await read();
      // Only while a provider still loading is all that closes: with another line closing, the refusal stands.
      const loading = () => {
        const closing = lines.filter((line) => line.closes);
        return closing.length > 0 && closing.every((line) => line.reason === "agentToolsLoading");
      };
      if (loading()) {
        const settle = stop.deadline(PROVIDERS_LOADING_MS, deadline.signal(Infinity));
        try {
          while (loading() && !settle.passed) {
            const pause = stop.deadline(PROVIDERS_POLL_MS, settle.signal(Infinity));
            await stop.wait(new Promise<never>(() => undefined), pause, { resolve: undefined });
            pause.release();
            if (settle.passed) break;
            lines = await read();
          }
        } finally {
          settle.release();
        }
      }
      if (!setupCloses(lines)) return;
      closing = lines
        .filter((line) => line.closes)
        .map((line) => `${line.check} (${line.reason})`)
        .join(", ");
    } catch (error) {
      log(logLine`${outside(hook)}: the setup check failed: ${failure(error)}`);
      closing = "the setup check";
    }
    log(logLine`${outside(hook)}: setup is not complete, nothing starts: ${outside(closing)}`);
    throw new RpcError(outside(SETUP_NOT_COMPLETE));
  }

  /** Paseo's projects with their folders, as a built-in box is made for one. */
  async function projectFolders(paseo: PaseoCalls): Promise<ProjectFolder[]> {
    return (await paseo.projects.list()).projects.map((p) => ({ id: p.projectId, rootPath: p.projectRootPath }));
  }

  /**
   * The workspace's Paseo project with its folder, for a start in a built-in box: null without a workspace, for one
   * Paseo does not know, and for a project Paseo does not list.
   */
  async function projectOf(paseo: PaseoCalls, workspaceId: string | null): Promise<ProjectFolder | null> {
    if (!workspaceId) return null;
    let projectId: string;
    try {
      projectId = (await resolveWorkspace(paseo, workspaceId)).projectId;
    } catch (error) {
      if (error instanceof VaultUnavailableError) return null;
      throw error;
    }
    return (await projectFolders(paseo)).find((p) => p.id === projectId) ?? null;
  }

  /**
   * The wrap of one start of `hook` in built-in mode (`LaunchWrap.wraps`), as a function of
   * the start's final variables; the check and the preparation held to the hook's own bound (`deadline`). `grant` then
   * ends by the same bound, so the wrap and the session together stay within it. Called only then, so otherwise a
   * start awaits nothing more than before (the hook budget starts as it did).
   */
  async function wrapOf(
    hook: string,
    deadline: Deadline,
    paseo: PaseoCalls,
    request: { workspaceId: string | null; cwd: string; wrap?: PluginLaunchWrap | undefined },
  ) {
    try {
      return await launchWrap.wrapFor(
        hook,
        (work) =>
          stop.wait(work, deadline, {
            reject: () => new VaultUnavailableError(logLine`the check did not end in time`),
          }),
        request.wrap,
        {
          cwd: request.cwd,
          project: () => projectOf(paseo, request.workspaceId),
          projects: () => projectFolders(paseo),
        },
      );
    } catch (error) {
      if (error instanceof WrapConflictError && request.workspaceId)
        await recordConflict(paseo, request.workspaceId, deadline);
      throw error;
    }
  }

  /**
   * Notes another plugin's wrap as the last problem of the workspace's project, so the tab shows it under the
   * project's row; within the hook's bound, and without a project known in time nothing is noted.
   */
  async function recordConflict(paseo: PaseoCalls, workspaceId: string, deadline: Deadline) {
    const ws = await stop
      .wait(resolveWorkspace(paseo, workspaceId), deadline, { resolve: null })
      .catch((error: unknown) => {
        log(logLine`could not note the wrap conflict for workspace ${outside(workspaceId)}: ${failure(error)}`);
        return null;
      });
    if (ws) manager.recordError(ws.projectId, WRAP_CONFLICT_REASON);
  }

  host.addHook(
    "agent.open.before",
    async ({ request }, { paseo, deadline }) =>
      withStartLimit(deadline, async (limit) => {
        // Every open is wrapped, whatever its reason or purpose; a refused starter throws here, so nothing opens.
        await setupGate("agent.open.before", limit, paseo);
        const wraps = launchWrap.wraps();
        const wrap = wraps ? await wrapOf("agent.open.before", deadline, paseo, request) : undefined;
        // The wrap of the final variables (built-in mode passes their names); a refusal there opens nothing either.
        const wrapped = (env: Record<string, string>) => (wrap ? { wrap: wrap(env) } : {});
        if (request.purpose === "history") return wrap ? { ...request, ...wrapped(request.env) } : undefined;
        // The Claude account and the session are decided side by side; neither waits for the other.
        const [account, granted] = await Promise.all([
          claude.accountForOpen(paseo, request).catch((error: unknown) => {
            log(logLine`no Claude account for agent ${outside(request.agentId)}: ${failure(error)}`);
            return null;
          }),
          grant(paseo, request.workspaceId, request.env, limit, wrap?.inBox),
        ]);
        if (granted) manager.trackAgent(granted.projectId, request.agentId, granted.session.id);
        else manager.untrackAgent(request.agentId);
        // Behind the wrap the agent gets the instructions for its box, when its provider applies appended texts; Paseo
        // before 0.21 sends no capabilities and has no wrap.
        const instructions =
          wrap && request.capabilities?.appendSystemPrompt === true
            ? {
                appendSystemPrompt: [
                  ...(request.appendSystemPrompt ?? []),
                  agentInstructions(
                    instructionFacts(granted?.env ?? null, granted?.session.services ?? [], { port: null }),
                  ),
                ],
              }
            : {};
        if (!granted && !account) return wrap ? { ...request, ...wrapped(request.env), ...instructions } : undefined;
        const env = { ...(granted?.env ?? request.env), ...(account ? { [ACCOUNT_ENV]: account } : {}) };
        try {
          return { ...request, env, ...wrapped(env), ...instructions };
        } catch (error) {
          // Nothing opens: the agent holds no session.
          manager.untrackAgent(request.agentId);
          throw error;
        }
      }),
    { budgetMs: LAUNCH_SHARE_MS, boundMs: Math.max(hookBudget, OPEN_ACCOUNT_MS), closedWhenStopped },
  );
  // Every hook hands Paseo's handle to the accounts, so agents that wait across a restart can go
  // on before the next agent hook.
  host.addHook(
    "terminal.create.before",
    async ({ request }, { paseo, deadline }) =>
      withStartLimit(deadline, async (limit) => {
        claude.seen(paseo);
        // A terminal without a command too: Paseo starts the daemon's shell behind the wrap.
        await setupGate("terminal.create.before", limit, paseo);
        const wraps = launchWrap.wraps();
        const wrap = wraps ? await wrapOf("terminal.create.before", deadline, paseo, request) : undefined;
        const granted = await grant(paseo, request.workspaceId, request.env, limit, wrap?.inBox);
        if (!granted) return wrap ? { ...request, wrap: wrap(request.env) } : undefined;
        const wrapped = wrap ? { wrap: wrap(granted.env) } : {};
        manager.trackTerminal(granted.projectId, granted.session.id);
        return { ...request, env: granted.env, ...wrapped };
      }),
    { budgetMs: LAUNCH_SHARE_MS, boundMs: hookBudget, closedWhenStopped },
  );
  host.addHook(
    "command.run.before",
    async ({ request }, { paseo, deadline }) =>
      withStartLimit(deadline, async (limit) => {
        claude.seen(paseo);
        // A worktree's setup and teardown from `paseo.json`: Paseo starts the command's shell behind the wrap.
        await setupGate("command.run.before", limit, paseo);
        const wraps = launchWrap.wraps();
        const wrap = wraps ? await wrapOf("command.run.before", deadline, paseo, request) : undefined;
        const granted = await grant(paseo, request.workspaceId, request.env, limit, wrap?.inBox);
        if (!granted) return wrap ? { ...request, wrap: wrap(request.env) } : undefined;
        return { ...request, env: granted.env, ...(wrap ? { wrap: wrap(granted.env) } : {}) };
      }),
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
      claude.untrack(agent.id);
    },
    { budgetMs: NOTE_SHARE_MS, boundMs: 0 },
  );
  host.addHook(
    "agent.archive.after",
    async ({ agent }, { paseo }) => {
      claude.seen(paseo);
      manager.untrackAgent(agent.id);
      claude.forget(agent.id);
    },
    { budgetMs: NOTE_SHARE_MS, boundMs: 0 },
  );
  // The Switchboard part, after the vault's hooks: Paseo chains one plugin's handlers in the order they
  // were registered, so the part's handlers get the request the vault's made and only add to it.
  const switchboard = (deps.switchboard ?? createSwitchboard)(host, {
    data,
    stop,
    cli: new PaseoCli({ lifetime: stop, env: daemonEnv, log }),
    log,
  });

  host.handle(catalogRpc, async ({ refresh }) => {
    const vault = connection?.vault;
    if (vault) {
      try {
        await stop.within(
          hookBudget,
          refresh ? vault.catalog.refresh() : vault.catalog.get(60_000),
          timeout(logLine`Infisical did not answer within 10 s`),
        );
      } catch {
        // The snapshot carries the error.
      }
    }
    // The connection as it is now: it may have changed during the read.
    const current = connection;
    const problems = current ? connectionProblems(current.settings) : ["The settings are not loaded yet"];
    const snap = current?.vault?.catalog.snapshot();
    return {
      services: snap?.services ?? [],
      fetchedAt: snap?.fetchedAt ? new Date(snap.fetchedAt).toISOString() : null,
      error: snap?.error ?? null,
      configProblems: problems,
      hostId: manager.hostId,
    };
  });

  host.handle(statusRpc, async ({ projectId, workspaceId }, { paseo }) => {
    const vault = connection?.vault;
    if (vault) await stop.within(5_000, vault.catalog.get(60_000), timeout(logLine`timeout`)).catch(() => undefined);
    manager.prune();
    return {
      ...manager.status(projectId, connection),
      untrusted: workspaceId ? await isUntrusted(paseo, workspaceId) : false,
    };
  });

  host.handle(revokeRpc, async ({ projectId }) => {
    // In the project's turn: sessions of the project being fetched now are revoked too, and
    // launches of other projects go on.
    const r = await manager.revokeProject(projectId, "revoked from the panel");
    log(logLine`revoked ${outside(r.revoked)} session(s) of project ${outside(projectId)} on request`);
    return r;
  });

  host.handle(restartRpc, async ({ projectId }, { paseo }) => {
    const agents = manager.staleAgents(projectId);
    const failures = await Promise.all(
      agents.map(async (id) => {
        try {
          await paseo.agents.ref(id).reload();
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
      if (/not found|unknown agent|archived/i.test(messageOf(f.reason))) manager.untrackAgent(f.id);
    }
    manager.clearStaleTerminals(projectId);
    return { reloaded: agents.length - failed, failed };
  });

  host.handle(trustRpc, async ({ workspaceId }, { paseo }) => {
    await paseo.workspaces.ref(workspaceId).setMetadata({ [UNTRUSTED_KEY]: null });
    await untrusted.delete(workspaceId);
    workspaces.delete(workspaceId);
    log(logLine`workspace ${outside(workspaceId)} allowed to get sessions`);
    return { ok: true };
  });

  // A second click while a test runs gets the same result, not a second login, unless the settings
  // or the stored credentials changed since that run began.
  let testRun: { key: string; promise: Promise<ConnectionTestAnswer> } | null = null;
  host.handle(testConnectionRpc, async () => {
    // Read the saved document rather than the applied copy, so a test right after a save checks
    // what was saved.
    const state = await settingsHandle.read();
    const key = JSON.stringify([state.revision, credentialGeneration]);
    if (testRun?.key !== key) {
      const promise: Promise<ConnectionTestAnswer> = (async () => {
        if (state.status !== "ready")
          throw new RpcError(logLine`The settings document is invalid; fix or reset it first`);
        const values = state.values as Settings;
        const result = await runConnectionTest(values, {
          hostId: manager.hostId,
          lifetime: stop,
          // The CA the test fetched is as good as one fetched in the background.
          onCa: values.caFile ? undefined : (proxyUrl, ca) => proxyCa.store(proxyUrl, ca).catch(() => undefined),
          readCredentials: (settings) => credentials.read(settings),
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

  // Never an error: without a box list the answer says it is not available, and the log says why.
  // The jobs are read after the list, so an action that ended shows with the list it left.
  host.handle(boxesRpc, async () => {
    const [list, mode, image] = await Promise.all([
      boxes.read(),
      launchWrap.mode().catch((): StarterMode => ({ kind: "none" })),
      boxImage.read(),
    ]);
    // In built-in mode the Stage 1 line shows only with the box list, which runs the same Podman check as each start:
    // with a Podman the check refuses nothing starts, and the tab says there is no box overview instead.
    const starter = mode.kind === "builtIn" && !list.available ? null : starterLine(mode);
    // In box mode, the built-in boxes that mount Paseo's attachment folders as they no longer are.
    const attachmentsOld =
      mode.kind === "builtIn" && list.available ? await builtInBoxes.attachmentsOld(list.boxes.map((b) => b.name)) : [];
    return { ...list, jobs: boxActions.list(), starter, image, attachmentsOld };
  });

  // Answers at once; the job's progress comes with the boxes answer. The input goes to the argv
  // builder as it came, so the builder's check holds whether Paseo checked it or not.
  host.handle(boxActionRpc, (input, { paseo }) => boxActions.start(input, () => projectFolders(paseo)));

  // Answers at once; the build's progress comes with the boxes answer's image line.
  host.handle(boxImageBuildRpc, () => boxImage.build());

  // The setup checklist: only reads, bounded below Paseo's 30 s for a plugin call (the Podman read alone may take 10 s).
  // Infisical's line as the status tab has it: the catalog read as of the last minute, so a tab opened first is not
  // left at "has not answered yet".
  host.handle(setupRpc, async (_input, { paseo }) => {
    const vault = connection?.vault;
    if (vault) await stop.within(5_000, vault.catalog.get(60_000), timeout(logLine`timeout`)).catch(() => undefined);
    const facts = await stop.within(
      SETUP_READ_MS,
      setup.facts(paseo),
      timeout(logLine`the setup check did not end in time`),
    );
    return { lines: setupLines(facts) };
  });

  // *Set Up Box Mode…*: only while the box mode line offers it, by the same rule read anew; the request carries nothing.
  host.handle(boxModeSetupRpc, async (_input, { paseo }) => {
    const refusal = await stop.within(
      SETUP_READ_MS,
      boxMode.start(paseo, boxModeOffered),
      timeout(logLine`the box mode setup did not start in time`),
    );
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
    };
  }

  /**
   * Revokes this host's sessions while the old credentials are still on disk: once the files are
   * replaced or gone, the old client could not log in again to revoke them. Then sets that client
   * aside. Only when the settings use the stored files; other files do not change here.
   */
  async function setAsideOldCredentials(): Promise<{ unrevoked: number; setAside: boolean }> {
    const current = connection;
    if (!current?.vault || !credentials.inUse(current.settings)) return { unrevoked: 0, setAside: false };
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

  host.handle(saveCredentialsRpc, ({ clientId, clientSecret }) =>
    credentialChange(async () => {
      const state = await settingsHandle.read();
      if (state.status === "ready" && credentials.setByHand(state.values as Settings)) {
        throw new RpcError(
          logLine`The credential files are set by hand under Advanced. Clear both paths there to store the credentials here.`,
        );
      }
      // Refused values change nothing: checked before the old client is set aside.
      credentials.check(clientId, clientSecret);
      const { unrevoked, setAside } = await setAsideOldCredentials();
      let saved = false;
      try {
        const stored = await credentials.save(clientId, clientSecret);
        saved = true;
        log(logLine`stored new client credentials in ${outside(credentials.dir)}`);
        return { ...stored, unrevoked };
      } finally {
        // Also after a failed write when the old client was set aside.
        if (saved || setAside) await reconnect();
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

  const upkeepRegistration = stop.own("begin", () => stopUpkeep());
  const upkeep = deps.upkeep?.(upkeepRegistration) ?? upkeepRegistration;
  const stopUpkeep = upkeep.every(deps.pruneIntervalMs ?? 30_000, () => {
    manager.prune();
    refreshCaIfDue(connection?.settings ?? null);
    void manager.flushRevokeQueue().catch(() => undefined);
    leftovers.tick();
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
