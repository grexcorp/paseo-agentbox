import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import { NO_BOX } from "../shared/box-actions";
import { BUILD_IMAGE_FIRST } from "../shared/setup-checklist";
import { MORE_PREVIEW_PORTS, OLDER_PREVIEW_PORTS, RECORD_FILE } from "../shared/box-record";
import { BOX_NAME_PATTERN, boxNameOf, PREVIEW_PORTS } from "../shared/boxes";
import { ACCOUNT_ENV, ACCOUNT_NAME, TOKEN_PLACEHOLDER } from "../shared/claude-settings";
import {
  BOX_COMMAND_ENV,
  BOX_HOME,
  BOX_USER,
  boxStateFolder,
  BUILT_IN_NEW_TIMEOUT_MS,
  containerName,
  CREATE_IMAGE_FAILED,
  CREATE_NOT_ALLOWED,
  CREATE_MISSING,
  CREATE_PASTA_TOO_OLD,
  CREATE_PORT_TAKEN,
  CREATING_FILE,
  JOB_FILE,
  NO_NETWORK_FILE,
  PODMAN_LIST_ARGV,
  PORT_NAMED,
  PORT_TAKEN,
  MORE_PREVIEW_PORTS_LABEL,
  openChatsWords,
  PREVIEW_PORT_LABEL,
  SESSIONS_FOLDER,
  transcriptsInBox,
  type Boxes,
  type ProjectFolder,
} from "./boxes";
import { type DataFolder, defaultDataDir, type FileWrite } from "./data-dir";
import { LOCK_READER_SOURCE } from "./lock-reader-source";
import { NET_GUARD_PATHS, type NetGuardPaths } from "./net-guard-reader.mjs";
import { NET_GUARD_READER_SOURCE } from "./net-guard-reader-source";
import { failure, logLine, outside, type LogText } from "./log-text";
import { BOX_MODE_PODMAN_ENV, type HostProfile, podmanVariablesOf } from "./host-profile";
import { RpcError } from "./stop";
import { SERVICE_FORWARD_SOURCE } from "./service-forward-source";
import { SERVICE_PORTS, servicePort } from "./service-forward.mjs";
import { START_ENV, startEnvFits, startEnvRow, type StartKind } from "./start-env.mjs";
import { START_ENV_SOURCE } from "./start-env-source";

/*
 * The own starter (spec S5, "Own starter"; ticket S5 10a): the wrap target in built-in mode, a small Node program the
 * plugin writes into its data folder (`OWN_STARTER_FILE`) and Paseo starts with the daemon's Node by absolute path.
 * The server bundle knows no folder of its own, so the program comes as text, like the seccomp profile
 * (`server/box-seccomp.ts`). It reads no setting: everything comes as arguments the plugin made (`ownStarterWrap`).
 *
 * What it does, in this order:
 * 0. In box mode (`--container-host`) it asks first whether box mode's network guard covers the host user
 *    (`netGuardRuns` of server/net-guard-reader.mjs, the one source of the setup checklist and the starter, whose text
 *    holds it as it is), where `--net-guard-*` say (the neutral start file's) or else at `NET_GUARD_PATHS`; no, or no
 *    answer, starts nothing. The setup checklist closes the starts through the hook before; this closes those without.
 * 1. It holds the box's shared lock: it writes `<state>/sessions/<pid>` (its pid and start time, `HOLDER`), then
 *    reads `<state>/job`, and both again when a *Delete* took its file away meanwhile. A job of a live process there (*Set Up Again*, *Restart*, *Stop* or *Delete* under
 *    way, `server/box-lock.ts`) refuses the start; for the swap of a *Set Up Again*, a *Restart* and the stop of an idle box it says so once on
 *    its error output and waits until that job ends, at most `SWAP_WAIT_MS`. Each side writes before it reads, so one of the two always sees the
 *    other. Each file counts only while a process with its pid and start time lives (`holds` of server/lock-reader.mjs,
 *    whose text the starter's holds as it is: `LOCK_READER_SOURCE`).
 * 1b. A box being created (`CREATING_FILE` names the daemon of the creation job, server/box-lock.ts): it says so
 *    once on its error output and waits until the job ends, at most `CREATE_WAIT_MS` from its own start and from the
 *    mark's. A creation that failed, or whose job is gone, or a wait past the limit starts nothing.
 * 2. `podman start` of the box (nothing when it runs); a box that does not start, or whose image is missing, starts
 *    nothing. Where Podman's error says that a preview port of the box is taken, the starter names it: the box keeps its
 *    port, and only *Set Up Again…* gives it another one (B314).
 * 2b. The box has a network: a route in it besides the loopback's, IPv4 or IPv6. Without one (its pasta ended, B154) it
 *    leaves `NO_NETWORK_FILE` for the box list and starts nothing; the box is not restarted, as other sessions may run
 *    in it. A check that gives no answer refuses nothing, but for an agent whose start is out of time by then (S13).
 * 2c. A service of paseo.json (`--service-port`, invariant OS12): it reads the box's preview port labels, then listens
 *    on 127.0.0.1 of the host at the service's port and forwards into this box alone (server/service-forward.mjs, whose
 *    text the starter's holds as it is: `SERVICE_FORWARD_SOURCE`); a port it cannot have, or a preview port not the
 *    box's own, starts nothing. The box's own preview ports Podman publishes already: no listener, and `HOST` is 0.0.0.0 in the box.
 *    A box without a preview gets no listener, and the starter says so.
 * 2d. An agent's process (`--ask`, invariant S13) asks the plugin for the variables the plugin sets, as they are now
 *    (server/agent-starts.ts), and takes them in place of those its environment holds, which are of the time the chat
 *    was opened. Up to that answer all its steps share one end (`AGENT_START_MS`), and it says how long each took, also when
 *    it gives up there or the box does not start. Without an answer, or refused, it starts nothing. The connection stays open while the session runs;
 *    told to end over it, the starter ends the session as for a signal, and itself with 0: for Paseo a process that
 *    ended at rest, not one that crashed.
 * 3. `podman exec -i [-t] --user --workdir --env=NAME… <box> sh -c …` runs the command (without box mode's guard
 *    before it, `HOST_GUARD_FILE`) in the box as its user, in the request's working folder, with only the named
 *    variables its environment holds in the form the table of server/start-env.mjs asks for (its text is in the
 *    starter's as it is: `START_ENV_SOURCE`; a named `TZ` it lacks: the host's zone), each taken by Podman from the
 *    starter's environment (the value never stands in an argument). `-t` only when its own input is a terminal. The
 *    shell in the box marks the session (`SESSION_MARK_ENV`), notes its pid and start time in
 *    `/tmp/agentbox-session-<id>` and then becomes the command; a program given as
 *    an absolute path the box cannot run (Paseo found it on the host) is taken by its name from the box's `PATH`.
 * 4. It stays the parent. On SIGTERM, SIGINT or SIGHUP, once its parent is gone, or once Podman's exec has ended (the
 *    command ended, or only Podman's client did), it ends every process of the session in the box: TERM (HUP for a
 *    service, HUP and TERM for any other start with a terminal), KILL after a grace. It exits with the session's code once none runs, or after a fixed limit when Podman
 *    does not answer; its session file goes only when none runs. A watcher of its own (a shell in a session of its own
 *    that ignores TERM and reads a pipe only the starter holds) does the same and removes the file when the starter
 *    ends without having done so (SIGKILL, or Podman did not answer).
 * 5. Outside box mode, while the session runs, it opens Claude's folder of all chats (that folder itself, which Claude Code
 *    closes at each start of its process), the transcripts folder of its working folder (the project
 *    folder's, or a worktree's once Claude makes it) and new transcripts in the box for reading (`openChatsWords`: `chmod
 *    o+rX` through `find -P`, in the box, never from the host), so the daemon user reads the history.
 *
 * That round alone does not do for a chat that goes on after its process has ended: Paseo reads its transcript before it
 * starts the next one, when nobody may have opened it since Claude Code closed it. So at the open of such a chat the plugin
 * runs the same beside the session (`OwnStarter.prepare`, `Boxes.openChats`), in a box that stands still after its start,
 * and once more as the last step before Paseo reads (`Launches.openAgent`).
 */

/** The starter's file in the plugin's data folder. */
export const OWN_STARTER_FILE = "own-starter.mjs";

/**
 * Box mode's guard in `box-mode/`, which its setup puts before each provider's command so a start without the hook
 * runs nothing on the host. The starter takes a first word that names a file of this name off the command.
 */
export const HOST_GUARD_FILE = "no-host-start";

/**
 * The neutral start file in the plugin's data folder, written first by box mode's setup before the daemon's first start
 * (`neutralStartFiles`, box-mode/neutral-start.sh), then by the plugin at its start in box mode
 * (`OwnStarter.writeNeutralStart`): a shell script that runs the own starter with its arguments for the neutral box
 * (`NO_BOX`), then the command it is given.
 * Box mode's guard runs it for every start Paseo makes without the hook (box-mode/no-host-start, which names the file
 * below `$PASEO_HOME/plugin-data/agentbox`, the plugin's data folder in box mode), so such a start runs in `none`,
 * which holds no project folder, never on the host.
 */
export const NEUTRAL_START_FILE = "neutral-start.sh";

/** The neutral start file's text for `wrap` (`ownStarterWrap`): each word single-quoted, then the given command. Pure. */
export function neutralStartScript(wrap: PluginLaunchWrap): string {
  const quoted = wrap.map((word) => `'${word.replaceAll("'", `'\\''`)}'`);
  return `# Written by the Agentbox plugin (NEUTRAL_START_FILE in server/own-starter.ts); run by box mode's guard.\nexec ${quoted.join(" ")} "$@"\n`;
}

/** The variable that holds the ticket an agent's starter asks with (server/agent-starts.ts); never passed on. */
export const TICKET_ENV = "AGENTBOX_START_TICKET";

/** How long the starter waits for the plugin's answer: a little longer than the plugin takes at most (`ANSWER_MS`). */
const ASK_MS = 35_000;

/**
 * The longest an agent's start takes up to the plugin's answer. Paseo gives up on the message two minutes after it has
 * read the conversation, with an error that names no reason, while the start goes on; ended before, the chat says why. A
 * creation the start waited for comes on top: it may take many minutes, and the message then still arrives.
 */
export const AGENT_START_MS = 100_000;
/** What of it stays for the steps after the wait for a *Set Up Again* or *Restart*: the box may have to be started then. */
const AFTER_SWAP_MS = 20_000;
/** How long the starter tries to tell the plugin that it starts nothing. */
const TELL_MS = 1_000;

/** The mode of the own starter and the neutral start file, as the plugin and box mode's setup write them. */
const STARTER_MODE = 0o600;

/**
 * The own starter and the neutral start file as box mode's setup writes them into the plugin's data folder in
 * `home` (PASEO_HOME), before the daemon's first start in box mode: box-mode/neutral-start.sh builds
 * box-mode/neutral-start.mjs, which writes what this returns, with this module, with the esbuild of Paseo's server, so
 * there is no second copy of either text. The same as `OwnStarter.writeNeutralStart` writes in box mode: the neutral
 * box's wrap with the daemon's Node (`node`), the
 * Podman the daemon's PATH finds (`podman`, links resolved, as the program check starts it), the variables a start
 * without the hook may name (`NEUTRAL_START`) and Podman on the host
 * user's service (`--container-host`), and the network guard's paths (`NET_GUARD_PATHS`), which the starter checks
 * before such a start. The plugin writes both again at its start. Pure.
 */
export function neutralStartFiles(given: { home: string; node: string; podman: string }): FileWrite[] {
  const dir = defaultDataDir({ PASEO_HOME: given.home });
  const script = join(dir, OWN_STARTER_FILE);
  const wrap = ownStarterWrap({
    node: given.node,
    script,
    podman: given.podman,
    // In box mode the network belongs to the host user's Podman service.
    startThrough: [],
    box: NO_BOX,
    state: boxStateFolder({ dir }, NO_BOX),
    workdir: BOX_HOME,
    env: wrapEnvNames({}, {}, NEUTRAL_START) ?? [],
    transcripts: null,
    containerHost: true,
    netGuard: NET_GUARD_PATHS,
  });
  return [
    { path: script, content: OWN_STARTER_SOURCE, mode: STARTER_MODE },
    { path: join(dir, NEUTRAL_START_FILE), content: neutralStartScript(wrap), mode: STARTER_MODE },
  ];
}

/** Where Claude Code sends its requests, and the token it sends there; `withClaudeRoute` sets them for a box. */
const CLAUDE_URL_ENV = "ANTHROPIC_BASE_URL";
const CLAUDE_TOKEN_ENV = "ANTHROPIC_AUTH_TOKEN";
/**
 * How long the cache of a chat's conversation lasts, not that of its subagents. On a subscription Claude Code asks for an
 * hour by itself, but behind the placeholder it knows of none and asks for five minutes: after each longer pause the
 * whole conversation would count as new.
 */
const CLAUDE_CACHE_ENV = "CLAUDE_CODE_PROMPT_CACHE_TTL";

/**
 * `env` with Claude's requests on the gateway route `route` and the placeholder as the token (invariant OS8), or
 * without either for null; what `env` held of a way to Claude, a key included, is gone. Pure.
 */
export function withClaudeRoute(env: Readonly<Record<string, string>>, route: string | null): Record<string, string> {
  const { [CLAUDE_URL_ENV]: _url, [CLAUDE_TOKEN_ENV]: _token, ANTHROPIC_API_KEY: _key, ...rest } = env;
  if (route === null) return rest;
  return { [CLAUDE_CACHE_ENV]: "1h", ...rest, [CLAUDE_URL_ENV]: route, [CLAUDE_TOKEN_ENV]: TOKEN_PLACEHOLDER };
}

/** The most Git entries passed; more than the plugin ever sets. */
const GIT_ENTRIES_MAX = 512;

/** What kind of start it is (server/start-env.mjs), and whether it has a workspace. */
export interface StartOf {
  readonly kind: StartKind;
  readonly workspace: boolean;
}

/** A start without the plugin's hook, as the neutral start file makes it. */
const NEUTRAL_START: StartOf = Object.freeze({ kind: "neutral", workspace: false });

/**
 * The names `start` passes into the box, in the order of the one table (`START_ENV`, server/start-env.mjs), then Git's
 * entries up to `GIT_CONFIG_COUNT`: of the plugin's own those `env` holds in their form, of Paseo's each of this kind of start, as
 * their values come after the wrap is made (what Paseo sets in the request itself only when `env` holds it), but none without a fixed form that `daemonEnv` holds (the starter would
 * find the daemon's where Paseo set none). Claude's route and token only together, beside an account name and with the
 * placeholder as the token (invariant OS8). Null when the account name in `env` does not pass the account name rule (the
 * open then fails). Pure.
 */
export function wrapEnvNames(
  env: Readonly<Record<string, string>>,
  daemonEnv: Readonly<Record<string, string | undefined>>,
  start: StartOf,
): string[] | null {
  const account = env[ACCOUNT_ENV];
  if (account !== undefined && !ACCOUNT_NAME.test(account)) return null;
  const routed =
    account !== undefined && env[CLAUDE_URL_ENV] !== undefined && env[CLAUDE_TOKEN_ENV] === TOKEN_PLACEHOLDER;
  const given = Object.keys(env);
  const names = START_ENV.filter((row) => {
    if (!row.starts.includes(start.kind) || (row.workspace && !start.workspace)) return false;
    if (row.by === "request") return true;
    if (row.by === "paseo") return row.form !== undefined || daemonEnv[row.name] === undefined;
    const value = env[row.name];
    if (value === undefined || !startEnvFits(row, value)) return false;
    return routed || (row.name !== CLAUDE_URL_ENV && row.name !== CLAUDE_TOKEN_ENV);
  }).flatMap((row) => (row.by === "request" ? given.filter((name) => startEnvRow(name) === row) : [row.name]));
  const count = Number(env.GIT_CONFIG_COUNT);
  if (Number.isInteger(count) && count > 0) {
    for (let i = 0; i < Math.min(count, GIT_ENTRIES_MAX); i++) {
      for (const name of [`GIT_CONFIG_KEY_${i}`, `GIT_CONFIG_VALUE_${i}`])
        if (env[name] !== undefined) names.push(name);
    }
  }
  return names;
}

/** What one wrap of the own starter is made of; the plugin checked every part. */
export interface OwnStarterStart {
  /** The daemon's Node (`process.execPath`). */
  node: string;
  /** The starter's file as written (`OWN_STARTER_FILE`). */
  script: string;
  /** Podman as the program check found it on the daemon's PATH. */
  podman: string;
  /** The words `podman start` runs through, none for as it is (`podmanScope`, server/podman-scope.ts). */
  startThrough: readonly string[];
  /** The box name (of the box name pattern). */
  box: string;
  /** The box's state folder (`boxStateFolder`). */
  state: string;
  /** The request's working folder, inside the project folder or its worktrees folder (each mounted on itself). */
  workdir: string;
  /** The variable names (`wrapEnvNames`). */
  env: readonly string[];
  /**
   * The box's transcripts folder inside the box, outside box mode only (the project folder's, or the working folder's
   * in a worktree); null otherwise.
   */
  transcripts: string | null;
  /** For a service of paseo.json: the port the starter forwards into the box (`servicePort`); absent for others. */
  servicePort?: number;
  /**
   * In box mode: Podman reaches the host user's service over `CONTAINER_HOST` and gets the rest of
   * `BOX_MODE_PODMAN_ENV` (the host profile's `podmanVariables`).
   */
  containerHost: boolean;
  /**
   * In box mode, for a start without the plugin's hook (the neutral start file): where the starter reads whether box
   * mode's network guard covers the host user (`netGuardRuns`), before anything else; nothing starts unless it does.
   * Absent for a start through the hook: in box mode the starter then reads `NET_GUARD_PATHS`.
   */
  netGuard?: NetGuardPaths;
  /** For an agent: the socket its starter asks at for the variables of each start (server/agent-starts.ts). */
  ask?: string;
}

/** The wrap of a start in a built-in box: the starter's fixed arguments, then `--`; Paseo appends the command. Pure. */
export function ownStarterWrap(start: OwnStarterStart): PluginLaunchWrap {
  for (const path of [start.node, start.script, start.podman, start.state, start.workdir])
    if (!isAbsolute(path)) throw new Error("not an absolute path");
  return [
    start.node,
    start.script,
    "--podman",
    start.podman,
    ...start.startThrough.flatMap((word) => ["--start-through", word]),
    "--container",
    containerName(start.box),
    "--state",
    start.state,
    "--workdir",
    start.workdir,
    ...start.env.flatMap((name) => ["--env", name]),
    ...(start.transcripts === null ? [] : ["--transcripts", start.transcripts]),
    ...(start.servicePort === undefined ? [] : ["--service-port", String(start.servicePort)]),
    ...(start.ask === undefined ? [] : ["--ask", start.ask]),
    ...(start.containerHost ? ["--container-host"] : []),
    ...(start.netGuard === undefined
      ? []
      : [
          "--net-guard-running",
          start.netGuard.running,
          "--net-guard-rules",
          start.netGuard.rules,
          "--net-guard-uid-map",
          start.netGuard.uidMap,
        ]),
    "--",
  ];
}

/**
 * How long a start waits for its box's creation, from its own start and from the creation's: longer than a creation
 * job may run, its image build included (`BUILT_IN_NEW_TIMEOUT_MS`, B150), whose own limit ends it first.
 */
export const CREATE_WAIT_MS = BUILT_IN_NEW_TIMEOUT_MS + 60_000;

/** How long a start waits while *Set Up Again* swaps its box, from its own start: a swap takes seconds. */
export const SWAP_WAIT_MS = 2 * 60_000;

/** Where the shell in the box notes its pid, before the session id. */
export const SESSION_PID_PREFIX = "/tmp/agentbox-session-";

/**
 * The variable that marks each process of a session in the box with the session's id: what the session starts inherits
 * it, so its end finds them all, also those in a process group of their own or whose parent has ended.
 */
export const SESSION_MARK_ENV = "AGENTBOX_SESSION";

/** The starter's sentences, each after "Agentbox: "; `<port>` stands for the service's port, or the box's own that is taken. */
export const OWN_STARTER_SENTENCES = Object.freeze({
  usage: "the box starter got arguments it does not take, so nothing starts.",
  busy: "the box is being set up again, restarted, stopped or deleted, or its project taken back, so nothing starts. Try again once that is done.",
  lock: "the box's lock could not be taken, so nothing starts.",
  slow: "the start took too long, so nothing starts. The computer may be busy: try again in a moment.",
  start: "the box could not start (or its image is missing), so nothing starts. Open the Boxes tab to set it up again.",
  podman: "Podman could not be started, so nothing starts.",
  noNetwork: "the box has no network, so nothing starts. Restart it in the Boxes tab.",
  swapping: `the box is being set up again, restarted or stopped. This start waits for it, ${SWAP_WAIT_MS / 60_000} minutes at most.`,
  creating: "the box is being created. The first start waits for it, which takes a few minutes.",
  created: "the box could not be created, so nothing starts. The Boxes tab says why.",
  pasta:
    "the box could not be created: its network needs pasta (the package passt) of a release after 9 April 2025, so nothing starts.",
  imageFailed:
    "the box image could not be built, so nothing starts. The setup list in the Boxes tab says why: press Build Image there.",
  worktreesInProject:
    "this project's box still mounts its worktrees folder inside the project folder, which is not safe, so nothing starts. Open the project in the Boxes tab and choose Set Up Again… under More.",
  buildNotAllowed: BUILD_IMAGE_FIRST.replace(/^Agentbox: /, ""),
  portInUse:
    "port <port>, the box's preview port, is used by another program or box, so nothing starts. Open the box's row in the Boxes tab and choose Set Up Again…, for a project under More, to give the box another one, or stop what uses it.",
  madePortTaken:
    "port <port>, the box's preview port, is used by another program or box, so nothing starts. Open the Boxes tab and choose Create Box to give this box another one, or stop what uses it.",
  waited: "the box was not created in time, so nothing starts. The Boxes tab says why.",
  portTaken:
    'port <port> of this host is taken, so the service does not start. Set another "port" for it in paseo.json, or stop what uses it.',
  previewPort: `port <port> is kept for the boxes' previews (${MORE_PREVIEW_PORTS.first} to ${PREVIEW_PORTS.last}, and what an older box has), so the service does not start. Start it again, or set another "port" or "servicePorts" for it in paseo.json.`,
  previewUnread: "the box's preview port could not be read, so the service does not start.",
  noPreview: "this box has no preview (the host's rule no-preview), so the service cannot be reached from outside it.",
  noAnswer: "the plugin did not answer, so nothing starts. Send the message again in a moment.",
  netGuard:
    "box mode's network guard is off, set up for another user, or could not be read, so nothing starts without the plugin's hook. Turn it on with sudo ~/.local/lib/paseo-box/box-mode/net-guard.sh on --user <you> (docs/setup.md, \"Box mode: the network guard\").",
});

const SAID: ReadonlySet<string> = new Set(
  Object.values(OWN_STARTER_SENTENCES).map((sentence) => `Agentbox: ${sentence}`),
);

/** Whether `text` is one whole sentence as the starter printed it: a port stands there where `<port>` stands above. */
export const saidByStarter = (text: string) =>
  SAID.has(text.replace(/^Agentbox: port \d{1,5}\b/, "Agentbox: port <port>"));

/** The starter's program text, as written to `OWN_STARTER_FILE`. */
export const OWN_STARTER_SOURCE = `// The own starter of the Paseo plugin "Agentbox", written by the plugin (server/own-starter.ts).
// Changes here are lost: the plugin writes this file anew when it is not as it should be.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { isAbsolute, join } from "node:path";

${LOCK_READER_SOURCE}
${NET_GUARD_READER_SOURCE}
${START_ENV_SOURCE}
${SERVICE_FORWARD_SOURCE}
const BOX_USER = ${JSON.stringify(BOX_USER)};
const PODMAN_ENV = ${JSON.stringify(BOX_COMMAND_ENV)};
const CLAUDE_URL_ENV = ${JSON.stringify(CLAUDE_URL_ENV)};
const CLAUDE_TOKEN_ENV = ${JSON.stringify(CLAUDE_TOKEN_ENV)};
const TOKEN_PLACEHOLDER = ${JSON.stringify(TOKEN_PLACEHOLDER)};
const BOX_MODE_ENV = ${JSON.stringify(BOX_MODE_PODMAN_ENV)};
const SESSION_PID_PREFIX = ${JSON.stringify(SESSION_PID_PREFIX)};
const SESSION_MARK_ENV = ${JSON.stringify(SESSION_MARK_ENV)};
const SESSIONS_FOLDER = ${JSON.stringify(SESSIONS_FOLDER)};
const JOB_FILE = ${JSON.stringify(JOB_FILE)};
const CREATING_FILE = ${JSON.stringify(CREATING_FILE)};
const NO_NETWORK_FILE = ${JSON.stringify(NO_NETWORK_FILE)};
const CREATE_MISSING = ${JSON.stringify(CREATE_MISSING)};
const CREATE_PASTA_TOO_OLD = ${JSON.stringify(CREATE_PASTA_TOO_OLD)};
const CREATE_IMAGE_FAILED = ${JSON.stringify(CREATE_IMAGE_FAILED)};
const CREATE_NOT_ALLOWED = ${JSON.stringify(CREATE_NOT_ALLOWED)};
const CREATE_PORT_TAKEN = ${String(CREATE_PORT_TAKEN)};
const PORT_TAKEN = ${String(PORT_TAKEN)};
const PORT_NAMED = ${String(PORT_NAMED)};
const BOX_PORTS = ${JSON.stringify([PREVIEW_PORTS, MORE_PREVIEW_PORTS, OLDER_PREVIEW_PORTS])};
const CREATE_WAIT_MS = ${JSON.stringify(CREATE_WAIT_MS)};
const SWAP_WAIT_MS = ${JSON.stringify(SWAP_WAIT_MS)};
const RECORD_FILE = ${JSON.stringify(RECORD_FILE)};
const WAIT_POLL_MS = 250;
const CONTAINER = new RegExp(${JSON.stringify(`^${containerName("")}${BOX_NAME_PATTERN.source.slice(1)}`)});
const SAY = ${JSON.stringify(OWN_STARTER_SENTENCES)};
const GRACE_MS = 5000;
// Ending a session: one podman exec waits in the box at most twice the grace, and all of it stays far below the 90 s
// systemd gives a unit to stop.
const END_EXEC_MS = 2 * GRACE_MS + 2000;
const END_MS = 30000;
const END_TRIES = 3;
const END_PAUSE_MS = 500;
const PARENT_POLL_MS = 1000;
const TRANSCRIPTS_MS = 3000;
const OPEN_CHATS = ${JSON.stringify(openChatsWords("<container>", "<transcripts>"))};
const STEP_MS = 120000;
const LOOK_MS = 120000;
const TICKET_ENV = ${JSON.stringify(TICKET_ENV)};
const ASK_MS = ${JSON.stringify(ASK_MS)};
const AGENT_START_MS = ${JSON.stringify(AGENT_START_MS)};
const AFTER_SWAP_MS = ${JSON.stringify(AFTER_SWAP_MS)};
const TELL_MS = ${JSON.stringify(TELL_MS)};
const LIST = ${JSON.stringify(PODMAN_LIST_ARGV)};
const PREVIEW_PORT_LABEL = ${JSON.stringify(PREVIEW_PORT_LABEL)};
const MORE_PREVIEW_PORTS_LABEL = ${JSON.stringify(MORE_PREVIEW_PORTS_LABEL)};
const PREVIEW_RANGES = ${JSON.stringify([PREVIEW_PORTS, MORE_PREVIEW_PORTS])};
const RELAY_PROGRAM = ${JSON.stringify(SERVICE_FORWARD_SOURCE)};
const HOST_GUARD = ${JSON.stringify(`/${HOST_GUARD_FILE}`)};

let leave = () => {};
/** The box's own preview port that another program holds. */
let takenPort = null;
const say = (key) =>
  process.stderr.write("Agentbox: " + SAY[key].replace("<port>", String(takenPort ?? options?.servicePort)) + "\\n");
function fail(key, code = 1) {
  leave();
  say(key);
  process.exit(code);
}

function parse(argv) {
  const options = { env: [], startThrough: [], transcripts: null, containerHost: false, netGuard: null, servicePort: null, ask: null };
  const netGuard = {};
  let i = 0;
  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") break;
    if (arg === "--container-host") {
      options.containerHost = true;
      continue;
    }
    const value = argv[++i];
    if (value === undefined) return null;
    if (arg === "--podman") options.podman = value;
    else if (arg === "--start-through") options.startThrough.push(value);
    else if (arg === "--container") options.container = value;
    else if (arg === "--state") options.state = value;
    else if (arg === "--workdir") options.workdir = value;
    else if (arg === "--transcripts") options.transcripts = value;
    else if (arg === "--env" && (startEnvRow(value)?.starts.length ?? 0) > 0) options.env.push(value);
    // Only the port Paseo gave this service: the one in its variables.
    else if (arg === "--service-port" && servicePort(value) !== null && value === process.env.PASEO_PORT)
      options.servicePort = Number(value);
    else if (arg === "--ask") options.ask = value;
    else if (arg === "--net-guard-running") netGuard.running = value;
    else if (arg === "--net-guard-rules") netGuard.rules = value;
    else if (arg === "--net-guard-uid-map") netGuard.uidMap = value;
    else return null;
  }
  options.command = argv.slice(i + 1);
  const guardPaths = Object.values(netGuard);
  if (guardPaths.length > 0) {
    if (guardPaths.length !== 3 || !guardPaths.every(isAbsolute)) return null;
    options.netGuard = netGuard;
  }
  // Box mode's guard before the provider's command (box-mode/no-host-start) is for starts without the hook; here the
  // box runs the provider itself.
  if (options.command.length > 0 && options.command[0].endsWith(HOST_GUARD)) options.command.shift();
  const { podman, container, state, workdir, transcripts, command } = options;
  if (i >= argv.length || command.length === 0) return null;
  if (!podman || !state || !workdir || !container || !CONTAINER.test(container))
    return null;
  for (const path of [podman, state, workdir, options.ask ?? workdir, ...options.startThrough.slice(0, 1), ...(transcripts === null ? [] : [transcripts])])
    if (!isAbsolute(path)) return null;
  return options;
}

const options = parse(process.argv.slice(2));
if (options === null) fail("usage", 2);
// In box mode nothing starts unless the network guard covers the host user (step 0): read where the wrap says, else
// where it lies (a neutral start file written before the wrap named it).
const guardAt = options.netGuard ?? (options.containerHost ? NET_GUARD_PATHS : null);
if (guardAt !== null && netGuardRuns(guardAt) !== true) fail("netGuard", 78);
const { podman, container, state, workdir, transcripts, command } = options;

/** Podman's own environment: only the variables of BOX_COMMAND_ENV, and in box mode those of BOX_MODE_PODMAN_ENV. */
const podmanEnv = {};
for (const name of [...PODMAN_ENV, ...(options.containerHost ? BOX_MODE_ENV : [])])
  if (process.env[name] !== undefined) podmanEnv[name] = process.env[name];
/** The session's: Podman's, and the named variables, which \`--env=NAME\` takes from it into the box. */
const sessionEnv = { ...podmanEnv };
for (const name of options.env) {
  const value = process.env[name];
  // Not the form Paseo or the plugin sets: another's value, such as the daemon's own.
  if (value !== undefined && startEnvFits(startEnvRow(name), value)) sessionEnv[name] = value;
}
// A named TZ the daemon does not set: the host's zone, as Node reads it from /etc/localtime.
if (options.env.includes("TZ") && sessionEnv.TZ === undefined) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (typeof zone === "string" && zone !== "") sessionEnv.TZ = zone;
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// An agent's start has an end of its own, past which Paseo would not wait, and says how long each step took: until the
// box was free, its start, the look at its network. Any other start has nobody who gives up on it.
const isAgent = options.ask !== null;
const agentEnd = () => (isAgent ? performance.now() + AGENT_START_MS : Infinity);
let endsAt = agentEnd();
const left = () => endsAt - performance.now();
const took = { box: 0, start: 0, network: 0 };
let step = "box";
let stepAt = performance.now();
const next = (name) => {
  const now = performance.now();
  if (step !== null) took[step] = Math.round(now - stepAt);
  [step, stepAt] = [name, now];
};
/** The starter's line to the plugin (server/agent-starts.ts). */
const question = (more) => JSON.stringify({ ticket: process.env[TICKET_ENV] ?? "", took, ...more }) + "\\n";
/**
 * Calls \`over\` after \`ms\`, or at the start's end where that comes first. A timer may fire a little early, so then the
 * end has come, whatever the clock still leaves.
 */
function within(ms, over) {
  const rest = left();
  return setTimeout(() => {
    if (rest <= ms) endsAt = Math.min(endsAt, performance.now());
    over();
  }, Math.max(0, Math.min(ms, rest)));
}
/** Starts nothing; an agent's starter tells the plugin first, whose log then has what took how long. */
async function giveUp(key) {
  next(null);
  if (isAgent)
    await new Promise((resolve) => {
      const socket = connect(options.ask);
      setTimeout(resolve, TELL_MS);
      socket.on("connect", () => socket.end(question({ gaveUp: true })));
      socket.on("error", resolve);
      socket.on("close", resolve);
      socket.resume();
    });
  fail(key);
}

// 1. The shared lock: the own file first, then the job.
const mine = join(state, SESSIONS_FOLDER, String(process.pid));
const me = holderOf(process.pid);
function hold() {
  try {
    if (me === null) throw new Error("no start time");
    mkdirSync(join(state, SESSIONS_FOLDER), { recursive: true, mode: 0o700 });
    writeFileSync(mine, me, { mode: 0o600 });
  } catch {
    fail("lock");
  }
}
hold();
leave = () => rmSync(mine, { force: true });
process.on("exit", () => leave());
/** The job that holds the box now (\`jobIn\`), or null, and then the own file is there. */
function jobNow() {
  for (;;) {
    let job = null;
    try {
      job = jobIn(readFileSync(join(state, JOB_FILE), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") fail("lock");
    }
    if (job !== null || existsSync(mine)) return job;
    // *Delete* with its data removes the session files, then its job file: this one went between the write and the read.
    hold();
  }
}
let job = jobNow();
if (job === "alone") fail("busy");

/** The parent's pid as the kernel has it now (\`process.ppid\` is read once at start). */
function parentNow() {
  try {
    const stat = readFileSync("/proc/self/stat", "utf8");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    return null;
  }
}
const parent = process.ppid;
const parentGone = () => {
  const now = parentNow();
  return (now !== null && now !== parent) || !alive(parent);
};

// 1b. A box being swapped, then one being created: each said once, then waited for, within its fixed limit.
{
  const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];
  const quit = () => {
    leave();
    process.exit(1);
  };
  for (const signal of SIGNALS) process.on(signal, quit);
  const since = Date.now();
  if (job !== null) say("swapping");
  while (job !== null) {
    if (job === "alone" || Date.now() - since > SWAP_WAIT_MS || left() < AFTER_SWAP_MS) await giveUp("busy");
    if (parentGone()) quit();
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
    job = jobNow();
  }
  const mark = join(state, CREATING_FILE);
  let told = false;
  for (;;) {
    let content;
    let markedAt;
    try {
      content = readFileSync(mark, "utf8").trim();
      markedAt = statSync(mark).mtimeMs;
    } catch (error) {
      if (error.code === "ENOENT") break;
      fail("lock");
    }
    if (content === CREATE_PASTA_TOO_OLD) fail("pasta");
    if (content === CREATE_IMAGE_FAILED) fail("imageFailed");
    if (content === CREATE_NOT_ALLOWED) fail("buildNotAllowed");
    takenPort = CREATE_PORT_TAKEN.exec(content)?.[1] ?? null;
    if (takenPort !== null) fail("madePortTaken");
    if (content === CREATE_MISSING || !holds(content)) fail("created");
    if (Date.now() - since > CREATE_WAIT_MS || Date.now() - markedAt > CREATE_WAIT_MS) fail("waited");
    if (!told) {
      say("creating");
      told = true;
    }
    if (parentGone()) quit();
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
  for (const signal of SIGNALS) process.off(signal, quit);
  if (told) endsAt = agentEnd();
}

// 1c. The box's record, read only now: a swap waited for may have brought an older box back, and a chat opened before an
// update of the plugin comes here without its check (\`prepareStart\`).
let record = null;
try {
  record = JSON.parse(readFileSync(join(state, RECORD_FILE), "utf8"));
} catch {
  // Without a record the plugin knows of no mount either.
}
if (worktreesInProject(record)) fail("worktreesInProject");
next("start");

/**
 * Runs a program to its end: its status and output (none with \`stdio\` "ignore"), or its error. \`errors\`: the file its
 * error output goes to. One that takes longer
 * than \`ms\`, or than is left of the start, is \`late\`: it is told to end but not waited for, as Podman heeds that only
 * once the box is up; \`over\` is its end.
 */
function run(program, args, ms, stdio = "pipe", errors = "ignore") {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(program, args, { env: podmanEnv, stdio: ["ignore", stdio, errors] });
    } catch (error) {
      // Node throws what it has no event for, such as a want of memory.
      return void resolve({ error });
    }
    let stdout = "";
    // None too where the program could not be started for want of file descriptors.
    child.stdout?.setEncoding("utf8").on("data", (text) => (stdout = (stdout + text).slice(0, 1 << 20)));
    const limit = within(ms, () => {
      child.kill("SIGTERM");
      resolve({ late: true, over: new Promise((ended) => child.on("close", ended)) });
    });
    const ended = (how) => {
      clearTimeout(limit);
      resolve(how);
    };
    child.on("error", (error) => ended({ error }));
    child.on("close", (status) => ended({ status, stdout }));
  });
}

// 2. The box runs, or is started; a box that does not start starts nothing.
// Through the words the plugin gives, a scope of its own for the box's network where the daemon's restart would end it.
const [starter, ...startArgs] = [...options.startThrough, podman, "start", container];
if (left() <= 0) await giveUp("slow");
// Its output would only keep the starter waiting for what else holds it, so its errors go to a file, which has no name
// any more: they are only searched for a taken port.
let errors = null;
try {
  const file = join(state, "start-errors." + process.pid);
  errors = openSync(file, "w+", 0o600);
  rmSync(file, { force: true });
} catch {
  // Then the start has no reason.
}
const started = await run(starter, startArgs, STEP_MS, "ignore", errors ?? "ignore");
/** The port of the box's that Podman says another program holds, else the box's first one; null where it says nothing of it. */
function portInUse() {
  let said = "";
  try {
    const text = Buffer.alloc(1 << 16);
    said = text.toString("utf8", 0, readSync(errors, text, 0, text.length, 0));
  } catch {}
  if (!PORT_TAKEN.test(said)) return null;
  const named = Number(PORT_NAMED.exec(said)?.[1]);
  return BOX_PORTS.some(({ first, last }) => named >= first && named <= last) ? named : (record?.port ?? null);
}
if (started.late) {
  // Paseo starts a terminal's process as the leader of its session: once that ends, the kernel sends its programs
  // SIGHUP, which would end Podman in the middle of the start. An agent's is no leader.
  if (!isAgent) await started.over;
  await giveUp("slow");
}
if (started.error?.code === "ENOENT") fail("podman");
if (started.status !== 0) {
  takenPort = portInUse();
  await giveUp(takenPort === null ? "start" : "portInUse");
}
if (errors !== null) closeSync(errors);
next("network");

// 2b. The box's network, by its routes: pasta gone leaves none but the loopback's (/proc/net/route names the interface
// first, /proc/net/ipv6_route last).
const ROUTES_SCRIPT = 'cat /proc/net/route && { cat /proc/net/ipv6_route 2>/dev/null || :; }';
const routes = await run(podman, ["exec", "--user=" + BOX_USER, container, "sh", "-c", ROUTES_SCRIPT], LOOK_MS);
if (left() <= 0) await giveUp("slow");
if (routes.status === 0) {
  const lost = !routes.stdout.split("\\n").some((line) => {
    const fields = line.trim().split(/\\s+/);
    if (fields.length < 10 || fields[0] === "Iface") return false;
    return (fields.length === 10 ? fields[9] : fields[0]) !== "lo";
  });
  const mark = join(state, NO_NETWORK_FILE);
  try {
    if (lost) writeFileSync(mark, "", { mode: 0o600 });
    else rmSync(mark, { force: true });
  } catch {}
  if (lost) await giveUp("noNetwork");
}
next(null);

// 2d. An agent's process: the plugin's variables as they are now, in place of those from the open of the chat.
/** Whether the plugin asked for the session's end, and what does that once the session runs. */
let endAsked = false;
let endNow = () => {};
/** The plugin's answer, or null without one. Its connection stays open: it says that the session runs. */
function askPlugin() {
  return new Promise((resolve) => {
    const socket = connect(options.ask);
    const limit = within(ASK_MS, () => socket.destroy());
    const answered = (answer) => {
      clearTimeout(limit);
      resolve(answer);
    };
    let text = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(question()));
    socket.on("error", () => socket.destroy());
    socket.on("close", () => answered(null));
    socket.on("data", (chunk) => {
      text += chunk;
      for (let at = text.indexOf("\\n"); at >= 0; at = text.indexOf("\\n")) {
        let said = null;
        try {
          said = JSON.parse(text.slice(0, at));
        } catch {}
        text = text.slice(at + 1);
        if (said?.end === true) {
          endAsked = true;
          endNow();
        } else answered(said);
      }
    });
  });
}
if (options.ask !== null) {
  const answer = await askPlugin();
  if (typeof answer?.refused === "string") {
    leave();
    process.stderr.write(answer.refused + "\\n");
    process.exit(1);
  }
  if (typeof answer?.env !== "object" || answer.env === null) fail(left() > 0 ? "noAnswer" : "slow");
  const ofPlugin = (name) => startEnvRow(name)?.by === "plugin";
  for (const name of options.env.filter(ofPlugin)) delete sessionEnv[name];
  options.env = options.env.filter((name) => !ofPlugin(name));
  for (const [name, value] of Object.entries(answer.env)) {
    if (!ofPlugin(name) || typeof value !== "string" || !startEnvFits(startEnvRow(name), value)) continue;
    sessionEnv[name] = value;
    options.env.push(name);
  }
}
// Another plugin may change the variables after the wrap is made: no Claude token but the placeholder goes in,
// and no route without it.
if (sessionEnv[CLAUDE_TOKEN_ENV] !== TOKEN_PLACEHOLDER) {
  delete sessionEnv[CLAUDE_URL_ENV];
  delete sessionEnv[CLAUDE_TOKEN_ENV];
}

// The session's id, and where its shell in the box notes its pid and start time.
const sessionId = randomBytes(8).toString("hex");
const pidFile = SESSION_PID_PREFIX + sessionId;

// 2c. A service's port, by the labels the box's preview ports stand in: those Podman publishes already, which reaches no
// 127.0.0.1 in the box. The others of the new boxes' ranges stay free for the boxes: one is kept for a box also while it
// has no container. An older box's port lies where Linux finds one for a service without a fixed port (shared/box-record.ts),
// so only one that a box there has is refused.
let forward = null;
if (options.servicePort !== null) {
  const list = spawnSync(podman, LIST, {
    env: podmanEnv, stdio: ["ignore", "pipe", "ignore"], timeout: STEP_MS, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  let box, boxes;
  try {
    boxes = JSON.parse(list.stdout);
    box = boxes.find(({ Names }) => Names[0] === container);
  } catch {}
  if (list.status !== 0 || !box) fail("previewUnread");
  const own = box.Labels[PREVIEW_PORT_LABEL];
  const port = options.servicePort;
  if (own === undefined) say("noPreview");
  else if ([own, ...(box.Labels[MORE_PREVIEW_PORTS_LABEL] ?? "").split(",")].includes(String(port))) sessionEnv.HOST = "0.0.0.0";
  else {
    const ofBox = (entry) => entry?.Labels?.[PREVIEW_PORT_LABEL] === String(port);
    if (PREVIEW_RANGES.some(({ first, last }) => port >= first && port <= last) || boxes.some(ofBox)) fail("previewPort");
    const program = RELAY_PROGRAM + "\\nserviceRelayInBox(" + port + ", process, setInterval);";
    const NOTE_SCRIPT = 'echo $$ > "$1"; shift; exec "$@"';
    // Only while the noted pid is still the helper's.
    const KILL_HELPER_SCRIPT =
      'p=$(cat -- "$1" 2>/dev/null) || exit 0; rm -f -- "$1"; grep -q serviceRelayInBox "/proc/$p/cmdline" 2>/dev/null && kill -KILL "$p"; exit 0';
    const helperPid = pidFile + "-forward";
    const inBox = ["--user=" + BOX_USER, "--workdir=/", container, "sh", "-c"];
    const helper = ["exec", "-i", ...inBox, NOTE_SCRIPT, "sh", helperPid, "node", "--input-type=module", "-e", program];
    // Through a shell in a session of its own that reads a pipe only the starter holds (3), as the watcher does: once that
    // ends, also by the starter's SIGKILL, it gives the helper a second to end by itself, then ends it in the box and
    // Podman's exec here, whatever runs in the box then.
    const HELPER_SCRIPT = [
      'podman=$1 script=$2 file=$3 user=$4 box=$5; shift 5',
      'exec 4<&0',
      '"$podman" "$@" <&4 3<&- 4<&- &',
      'exec </dev/null >/dev/null 4<&-',
      'read -r _ <&3 || :',
      'exec 3<&-',
      'sleep 1',
      '"$podman" exec "$user" "$box" sh -c "$script" sh "$file" 2>/dev/null',
      'kill -KILL "$!" 2>/dev/null',
    ].join("\\n");
    forward = await forwardService(port, () =>
      spawn("/bin/sh", ["-c", HELPER_SCRIPT, "sh", podman, KILL_HELPER_SCRIPT, helperPid, "--user=" + BOX_USER, container, ...helper], {
        env: podmanEnv, stdio: ["pipe", "pipe", "ignore", "pipe"], detached: true,
      }),
      setInterval,
    );
    if (forward === null) fail("portTaken");
  }
}

// 3. The session in the box. Paseo looks the provider's program up on the host and hands over that absolute path; only
// the box knows what lies there, so its shell runs the program of that name on the box's PATH when it is no program.
// The first shell only sets the session's mark and becomes the second, which so has it from its start, before the pid
// is noted.
const START_TIME = 'started() { r=$(cat "/proc/$1/stat" 2>/dev/null) || return 1; r=\${r##*) }; set -- $r; echo "\${20}"; }';
const MARK_SCRIPT = 'export ' + SESSION_MARK_ENV + '="$1"; script=$2; shift 2; exec sh -c "$script" sh "$@"';
const SESSION_SCRIPT = [
  START_TIME,
  'echo "$$ $(started $$)" > "$1"; shift',
  'case "$1" in /*) if ! { [ -f "$1" ] && [ -x "$1" ]; }; then name=\${1##*/}; shift; set -- "$name" "$@"; fi ;; esac',
  'exec "$@"',
].join("\\n");
const hasTerminal = process.stdin.isTTY === true;
const child = spawn(
  podman,
  [
    "exec",
    "-i",
    ...(hasTerminal ? ["-t"] : []),
    "--user=" + BOX_USER,
    "--workdir=" + workdir,
    ...options.env.filter((name) => sessionEnv[name] !== undefined).map((name) => "--env=" + name),
    container,
    "sh",
    "-c",
    MARK_SCRIPT,
    "sh",
    sessionId,
    SESSION_SCRIPT,
    pidFile,
    ...command,
  ],
  { env: sessionEnv, stdio: "inherit" },
);
child.on("error", () => fail("podman"));

// 4. Ends the session in the box, with all it started there, on any end: a signal, its parent gone, the end of Podman's
// exec (which alone does not end the session) or of the command (whose background commands may run on). A service's
// shell gets HUP, as from a terminal that closes: an interactive shell ignores TERM, and its service would hold the port
// in the box until KILL. Any other start with a terminal gets HUP too, and TERM right after it, for what ignores HUP
// (\`nohup\`) or reads its settings again at it: KILL may never come, as Paseo ends the starter 2 s after its TERM and a
// restart the watcher in its wait.
const END_SIGNAL = options.servicePort !== null ? "HUP" : hasTerminal ? "HUP TERM" : "TERM";
// The one script that ends a session, run in the box by the starter and its watcher: LEFT_PROGRAM, file, id, seconds to wait for the
// shell to note its pid, seconds to wait for the end, signals (one after another). Exit 0: nothing of the session runs; 3: something still
// does; anything else: no answer. The session's processes are the noted one, those with the mark in their environment,
// and, for one that changed its own, the children of these and the others of their kernel sessions (0: one the box
// does not see). One whose first thread has ended while others run shows as a zombie with threads, and still runs. As a
// process may start another and end while the look runs, KILL is sent until none is left, and only several looks in a
// row that find none count as the end.
const LEFT_PROGRAM = [
  '$0 == "--" { marks = 1; next }',
  '!marks && $1 == "State:" { state = $2 }',
  '!marks && $1 == "Pid:" { pid = $2; parent[pid] = 0 }',
  '!marks && $1 == "PPid:" { parent[pid] = $2 }',
  '!marks && $1 == "NSsid:" { group[pid] = $2 }',
  '!marks && $1 == "Threads:" { dead[pid] = state ~ /^[ZX]/ && $2 <= 1 }',
  'marks && /^==> .proc.[0-9]+.environ <==$/ { split($2, path, "/"); at = path[3]; next }',
  'marks && $0 == mark { hit[at] = 1; if (!(at in parent)) parent[at] = 0 }',
  'END {',
  '  if (root != "") hit[root] = 1',
  '  do {',
  '    more = 0',
  '    for (p in parent) if (p in hit && group[p] > 0) ours[group[p]] = 1',
  '    for (p in parent) if (p + 0 > 1 && !(p in hit) && (parent[p] in hit || group[p] in ours)) { hit[p] = 1; more = 1 }',
  '  } while (more)',
  '  for (p in parent) if (p in hit && !dead[p]) printf "%s ", p',
  '}',
].join("\\n");
const END_SCRIPT = [
  'program=$1 file=$2 id=$3 note=$(($(date +%s) + $4)) patience=$5 signal=$6',
  START_TIME,
  'left() {',
  '  root=',
  '  if read -r p at 2>/dev/null < "$file" && [ -n "$at" ] && [ "$(started "$p")" = "$at" ]; then root=$p; fi',
  '  { cat /proc/[0-9]*/status; echo --; head -c 4194304 /proc/[0-9]*/environ | tr "\\\\000" "\\\\n"; } 2>/dev/null |',
  '    awk -v root="$root" -v mark="' + SESSION_MARK_ENV + '=$id" "$program"',
  '}',
  'while [ ! -s "$file" ] && [ "$(date +%s)" -lt "$note" ]; do sleep 0.1; done',
  'last=$(($(date +%s) + patience)) sent= none=0',
  'while :; do',
  '  pids=$(left) || exit 4',
  '  if [ -z "$pids" ]; then none=$((none + 1)); [ "$none" -lt 3 ] || break; sleep 0.05; continue; fi',
  '  none=0',
  '  if [ -z "$sent" ] || [ "$signal" = KILL ]; then for one in $signal; do kill -s "$one" $pids 2>/dev/null; done; sent=1; fi',
  '  [ "$(date +%s)" -lt "$last" ] || exit 3',
  '  sleep 0.1',
  'done',
  'rm -f -- "$file"',
  'exit 0',
].join("\\n");
const GRACE_S = GRACE_MS / 1000;
const endArgs = (noteS, patienceS, signal) =>
  ["exec", "--user=" + BOX_USER, container, "sh", "-c", END_SCRIPT, "sh", LEFT_PROGRAM, pidFile, sessionId, String(noteS), String(patienceS), signal];

// 4b. The watcher, for an end the starter cannot handle (SIGKILL): a shell in a session of its own, reading a pipe
// only the starter holds. It ignores the TERM systemd sends to every process of the daemon's unit. Its read ends when the starter's process does, in any way; if the session file still names
// the starter then, the starter did not end the session itself: the watcher ends it in the box (waiting up to the grace
// for the shell there to note its pid) and removes the file, only while it still names the starter.
const WATCH_SCRIPT = [
  'trap "" TERM INT HUP',
  'f=$1 me=$2; shift 2',
  'read -r _ || :',
  'mine() { [ "$(cat -- "$f" 2>/dev/null)" = "$me" ]; }',
  'mine || exit 0',
  'limit=; command -v timeout >/dev/null 2>&1 && limit="timeout -s KILL ' + END_EXEC_MS / 1000 + '"',
  'podman=$1 signal=$2; shift 2',
  '$limit "$podman" "$@" ' + GRACE_S + ' 0 "$signal" >/dev/null 2>&1',
  'sleep ' + GRACE_S,
  'for _ in ' + Array.from({ length: END_TRIES }, (_, i) => i + 1).join(" ") + '; do',
  '  $limit "$podman" "$@" 0 ' + GRACE_S + ' KILL >/dev/null 2>&1 && break',
  '  sleep ' + END_PAUSE_MS / 1000,
  'done',
  'mine && rm -f -- "$f"',
].join("\\n");
try {
  const watcher = spawn("/bin/sh", ["-c", WATCH_SCRIPT, "sh", mine, me, podman, END_SIGNAL, ...endArgs(0, 0, "").slice(0, -3)], {
    env: podmanEnv,
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
  });
  watcher.on("error", () => {});
  watcher.stdin.on("error", () => {});
  watcher.unref();
  watcher.stdin.unref?.();
} catch {}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let endBy = 0;
/**
 * One step of the end in the box; whether nothing of the session runs any more. A call Podman did not carry out is made
 * again, as systemd's TERM to the unit may meet it too.
 */
async function endStep(noteS, patienceS, signal) {
  for (let i = 0; i < END_TRIES && Date.now() < endBy; i++) {
    if (i > 0) await pause(END_PAUSE_MS);
    const code = await new Promise((resolve) => {
      const call = spawn(podman, endArgs(noteS, patienceS, signal), { env: podmanEnv, stdio: "ignore" });
      const limit = setTimeout(() => {
        call.kill("SIGKILL");
        resolve("limit");
      }, Math.max(0, Math.min(END_EXEC_MS, endBy - Date.now())));
      const done = (code) => {
        clearTimeout(limit);
        resolve(code);
      };
      call.on("error", () => done(null));
      call.on("exit", done);
    });
    if (code === 0) return true;
    if (code === 3 || code === "limit") return false;
  }
  return false;
}
const childEnded = new Promise((resolve) => {
  child.on("exit", (code, signal) => resolve(code ?? 128 + (constants.signals[signal] ?? 0)));
});
let ending = false;
/** Ends the session, then the starter, with the session's code; \`noted\`: its shell noted its pid, if it ever ran. */
async function end(noted) {
  if (ending) return;
  ending = true;
  endBy = Date.now() + END_MS;
  // First, so the port is free for the next start at once.
  forward?.close();
  const gone = (await endStep(noted ? 0 : GRACE_S, GRACE_S, END_SIGNAL)) || (await endStep(0, GRACE_S, "KILL"));
  // Podman's exec ends with the session; one that does not is ended.
  const late = setTimeout(() => child.kill("SIGKILL"), gone ? 2000 : 0);
  const code = await childEnded;
  clearTimeout(late);
  // Something may still run in the box: the session file stays, so the watcher tries once more and removes it.
  if (!gone) leave = () => {};
  process.exit(endAsked && gone ? 0 : code);
}
child.on("exit", (code) => void end(code !== null));
endNow = () => void end(false);
if (endAsked) endNow();
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => void end(false));

setInterval(() => {
  if (parentGone()) void end(false);
}, PARENT_POLL_MS);

// 5. The chats readable for the daemon user, inside the box (outside box mode only).
if (transcripts !== null) {
  const words = OPEN_CHATS.map((word) => (word === "<container>" ? container : word === "<transcripts>" ? transcripts : word));
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    const find = spawn(podman, words, { env: podmanEnv, stdio: "ignore" });
    find.on("error", () => (busy = false));
    find.on("exit", () => (busy = false));
  }, TRANSCRIPTS_MS);
}

`;

/** What Paseo hears when a start in built-in mode is refused, each after "Agentbox: "; the log says more. */
export const BUILT_IN_REFUSED = Object.freeze({
  noName: logLine`Agentbox: this project's folder name can't be a box name, so nothing starts.`,
  otherBox: logLine`Agentbox: the box of this name was made for another project folder, so nothing starts.`,
  homeLeft: logLine`Agentbox: the home of an earlier box of this name is still there without its record, so nothing starts. In box mode, Create Box… in the project's row of the Boxes tab asks what becomes of it; else move its folder in boxes/ of the plugin's data folder away.`,
  recordUnread: logLine`Agentbox: the record of this project's box can't be read, so nothing starts. It is box.json in the box's folder in boxes/ of the plugin's data folder.`,
  sharedHistory: logLine`Agentbox: Claude names this worktree's folder like another box's project folder, so their chats would mix and nothing starts.`,
  worktreesInProject: outside(`Agentbox: ${OWN_STARTER_SENTENCES.worktreesInProject}`),
  busy: logLine`Agentbox: the box is being set up again, restarted, stopped or deleted, or its project taken back, so nothing starts. Try again once that is done.`,
  notCreated: logLine`Agentbox: the box could not be created, so nothing starts. The daemon log says why.`,
  imageFailed: logLine`Agentbox: the box image could not be built, so nothing starts. The setup list in the Boxes tab says why: press Build Image there.`,
  buildNotAllowed: outside(BUILD_IMAGE_FIRST),
  outside: logLine`Agentbox: this start's folder lies outside its project and its worktrees, so it can't run in the project's box.`,
  podman: logLine`Agentbox: Podman did not pass the check, so nothing starts. The daemon log says why.`,
  systemdRun: logLine`Agentbox: systemd-run is missing or did not pass the check, so the box would lose its network when Paseo restarts and nothing starts. The daemon log says why.`,
  account: logLine`Agentbox: the Claude account name is not one the plugin takes, so nothing starts.`,
  failed: logLine`Agentbox: the box start could not be prepared, so nothing starts. The daemon log says why.`,
  boxMode: logLine`Agentbox: box mode runs without a usable box homes' folder, so nothing starts. The daemon log says why.`,
  noProject: logLine`Agentbox: this workspace belongs to no project, so in box mode nothing starts. Open it in a project.`,
});

/** The sentence for a service whose port the starter does not forward (`servicePort`). */
const portRefused = (port: string): LogText =>
  logLine`Agentbox: port ${outside(port.slice(0, 20))} is no port from ${outside(SERVICE_PORTS.first)} to ${outside(SERVICE_PORTS.last)}, so the service does not start. Set another "port" for it in paseo.json.`;

/** One start the own starter is prepared for: its working folder and how to find its project. */
export interface BuiltInStart {
  cwd: string;
  /** The start's Paseo project with its folder; null without a workspace, a project or a folder Paseo lists. */
  project: () => Promise<ProjectFolder | null>;
  /** What kind of start it is, which decides the variables it gets. */
  startOf: () => Promise<StartOf>;
  /** Paseo's projects, for the creation of a missing box (`BuiltInBoxes.create`). */
  projects: () => Promise<readonly ProjectFolder[]>;
  /**
   * The open of a chat there is already, whose transcript Paseo reads once the hook has answered: it `goesOn` in the box, or
   * is only `read`.
   */
  chat?: "goesOn" | "read" | undefined;
}

/**
 * Makes the wrap from the final variables of the start; the own starter's throws the account sentence. `inBox`: the
 * command starts in a fresh environment of the box, which has none of the daemon's own variables, so the session's
 * variables must not build on them (Git's numbered entries start at 0). `ask`: where an agent's starter asks for the
 * variables of each start (`OwnStarterStart.ask`). `chat`: the opening of a Claude chat's transcript Paseo reads next
 * (`BuiltInStart.chat`), null for every other start: `opened`, begun with the preparation as it may have to start the box,
 * ends with whether Paseo may read it; `again` runs the same once more. Neither rejects.
 */
export type FinishWrap = ((env: Readonly<Record<string, string>>, ask?: string) => PluginLaunchWrap) & {
  readonly inBox: boolean;
  readonly chat: { readonly opened: Promise<boolean>; readonly again: () => Promise<boolean> } | null;
};

export interface OwnStarterOptions {
  data: DataFolder;
  /** The daemon's environment, for its PATH and the badge a start would find there. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile: box mode, also one the plugin refuses, and what Podman gets there. */
  profile: HostProfile;
  /** The built-in boxes: whether a box is missing, and a start's preparation, which creates a missing box. */
  boxes: Pick<Boxes, "missing" | "neutralHeld" | "takeOverFailed" | "prepareStart" | "openChats">;
  log: (line: LogText) => void;
  /** The daemon's Node; `process.execPath` by default. */
  node?: string;
  /** Where the neutral start file's starter reads box mode's network guard; `NET_GUARD_PATHS` by default, for tests. */
  netGuardPaths?: NetGuardPaths;
}

/** Prepares the own starter's wrap of a start in built-in mode (`Launches`, server/launches.ts). */
export class OwnStarter {
  constructor(private readonly options: OwnStarterOptions) {}

  /** The `keepNeutral` under way, joined by the next call. */
  private neutral: Promise<void> | null = null;
  /** Whether the last `writeNeutralStart` ended written. */
  private neutralWritten = false;

  /**
   * In box mode, at the plugin's start and at each upkeep tick: `writeNeutralStart` again when the last one did not
   * end written, or the neutral box is missing now (no record, or its creation marked missing: deleted in the Boxes
   * tab, or a creation that failed), so the starts without a hook find it again; otherwise nothing, also while the box
   * is missing because the user never agreed to the image build (B38) or it failed (`Boxes.neutralHeld`, B150)
   * or its old home could not be copied (`Boxes.takeOverFailed`, B29). One at a time: a call while one runs joins it. Throws as `writeNeutralStart` does.
   */
  keepNeutral(): Promise<void> {
    this.neutral ??= (async () => {
      if (this.neutralWritten) {
        const { boxes } = this.options;
        if (!(await boxes.missing(NO_BOX)) || (await boxes.neutralHeld())) return;
        // Its old home could not be copied (B29): only a start tries again, not each tick with a copy of its own.
        if (boxes.takeOverFailed(NO_BOX)) return;
      }
      this.neutralWritten = false;
      await this.writeNeutralStart();
      this.neutralWritten = true;
    })().finally(() => {
      this.neutral = null;
    });
    return this.neutral;
  }

  /**
   * In box mode, at the plugin's start: prepares a start without a project (into the neutral box `NO_BOX`, in its home,
   * which starts its creation when it is missing, `prepare`) and writes its wrap, with the variables a start without
   * the hook may name (`NEUTRAL_START`), as the neutral start file (`NEUTRAL_START_FILE`), over the one box
   * mode's setup wrote before the daemon's first start (`neutralStartFiles`, the same text). Box mode's guard runs that
   * file for every start Paseo makes without the hook; its starter first checks the network guard (`netGuard` of
   * `OwnStarterStart`). Throws as `prepare` does; the file stays as it was then.
   */
  async writeNeutralStart(): Promise<void> {
    const { data } = this.options;
    // Today's starter first, before the neutral box is prepared: a neutral start file left from before (whose wrap
    // names no guard's paths) then runs a starter that checks the guard; one that cannot be written takes that file
    // with it, so box mode's guard starts nothing (B129), and an earlier version's starter (`renewStarter`).
    try {
      await data.write(join(data.dir, OWN_STARTER_FILE), OWN_STARTER_SOURCE, STARTER_MODE);
    } catch (error) {
      const files = [NEUTRAL_START_FILE, OWN_STARTER_FILE].map((file) => join(data.dir, file));
      await data.remove(...files).catch(() => undefined);
      throw error;
    }
    const finish = await this.prepareWith(
      "neutral start",
      {
        cwd: BOX_HOME,
        startOf: () => Promise.resolve(NEUTRAL_START),
        project: () => Promise.resolve(null),
        projects: () => Promise.resolve([]),
      },
      this.options.netGuardPaths ?? NET_GUARD_PATHS,
    );
    await data.write(join(data.dir, NEUTRAL_START_FILE), neutralStartScript(finish({})), STARTER_MODE);
  }

  /**
   * At the plugin's start: the starter an earlier version left is made today's, as the chats open since then run it
   * without a start through the hook (S13). Where there is none, none is written. One that cannot be written (a box can
   * fill the disk) takes the earlier one with it: those chats then start nothing until a start through the hook writes it.
   * In box mode `writeNeutralStart` does it.
   */
  async renewStarter(): Promise<void> {
    const { data } = this.options;
    const script = join(data.dir, OWN_STARTER_FILE);
    if (!existsSync(script)) return;
    try {
      await data.keep(script, OWN_STARTER_SOURCE, STARTER_MODE);
    } catch (error) {
      await data.remove(script).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Everything of the wrap but the variables, checked now: the start's project and its box, the starter written,
   * unless it is there as it is today, and what the boxes check of a
   * start (`Boxes.prepareStart`: its working folder, Podman, the box's project, the creation of a missing box,
   * Paseo's attachment folders). A start without a project
   * goes into the neutral box
   * (`NO_BOX`), in its home. A missing box gets the creation job of *Create Box*, and the wrap comes once its mark is
   * written: the own starter waits for the job. A Claude chat Paseo reads next (`BuiltInStart.chat`) is opened for it in the
   * box meanwhile (`FinishWrap.chat`, outside box mode). Throws
   * an `RpcError` with one of `BUILT_IN_REFUSED`'s sentences, so Paseo starts nothing; the log names the hook.
   */
  prepare(hook: string, start: BuiltInStart): Promise<FinishWrap> {
    return this.prepareWith(hook, start, undefined);
  }

  /** `prepare`, with the network guard's paths for a start without the hook (`netGuard` of `OwnStarterStart`). */
  private async prepareWith(
    hook: string,
    start: BuiltInStart,
    netGuard: NetGuardPaths | undefined,
  ): Promise<FinishWrap> {
    const { data, daemonEnv, profile, boxes, log } = this.options;
    const refuse = (sentence: LogText, why: LogText): never => {
      log(logLine`${outside(hook)}: nothing starts in a built-in box: ${why}`);
      throw new RpcError(sentence);
    };
    if (profile.kind === "refused") return refuse(BUILT_IN_REFUSED.boxMode, outside(profile.reason));
    const project = await start.project();
    const folder = project?.rootPath ?? null;
    let box: string = NO_BOX;
    let workdir: string = BOX_HOME;
    if (folder !== null) {
      const name = boxNameOf(folder);
      // The neutral box's name is never a project's box: it serves the starts without one.
      if (name === null || name === NO_BOX)
        return refuse(BUILT_IN_REFUSED.noName, logLine`${outside(folder)} names no box`);
      box = name;
      workdir = resolve(folder, start.cwd);
    }
    // Also before a start that is refused: a chat open since an earlier version goes on with the wrap it has.
    const script = join(data.dir, OWN_STARTER_FILE);
    try {
      await data.keep(script, OWN_STARTER_SOURCE, STARTER_MODE);
    } catch (error) {
      return refuse(BUILT_IN_REFUSED.failed, logLine`the starter could not be written: ${failure(error)}`);
    }
    const prepared = await boxes.prepareStart(hook, {
      box,
      folder,
      projectId: project?.id ?? null,
      cwd: start.cwd,
      workdir,
      projects: start.projects,
      forFile: netGuard !== undefined,
    });
    if (!prepared.ok)
      return refuse(
        prepared.refusal === "programRefused" ? BUILT_IN_REFUSED.podman : BUILT_IN_REFUSED[prepared.refusal],
        prepared.why,
      );
    const { inWorktree } = prepared;
    const state = boxStateFolder(data, box);
    const fixed = {
      node: this.options.node ?? process.execPath,
      script,
      podman: prepared.podman,
      startThrough: prepared.startThrough,
      box,
      state,
      workdir,
      // In box mode the daemon owns the transcripts: nothing to open for it; the neutral box keeps none for Paseo.
      transcripts: profile.kind === "host" && folder !== null ? transcriptsInBox(inWorktree ? workdir : folder) : null,
      containerHost: podmanVariablesOf(profile).length > 0,
      ...(netGuard === undefined ? {} : { netGuard }),
    };
    const startOf = await start.startOf();
    const finish = (env: Readonly<Record<string, string>>, ask?: string) => {
      const names = wrapEnvNames(env, daemonEnv, startOf);
      if (names === null) return refuse(BUILT_IN_REFUSED.account, logLine`the account name fails the rule`);
      if (startOf.kind !== "service")
        return ownStarterWrap({ ...fixed, env: names, ...(ask === undefined ? {} : { ask }) });
      const given = env.PASEO_PORT ?? "";
      const port = servicePort(given);
      if (port === null)
        return refuse(
          portRefused(given),
          logLine`the service's port ${outside(given.slice(0, 20))} is not one to forward`,
        );
      return ownStarterWrap({ ...fixed, env: names, servicePort: port });
    };
    const { transcripts } = fixed;
    if (start.chat === undefined || startOf.kind !== "claude" || transcripts === null)
      return Object.assign(finish, { inBox: true, chat: null });
    const again = () => boxes.openChats(hook, box, transcripts, start.chat === "goesOn");
    return Object.assign(finish, { inBox: true, chat: { opened: again(), again } });
  }
}
