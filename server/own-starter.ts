import { isAbsolute, join } from "node:path";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import { ACCOUNT_ENV, ACCOUNT_NAME } from "../shared/claude-settings";
import { BOX_COMMAND_ENV } from "./box-command";
import type { DataFolder } from "./data-dir";
import { BOX_USER, containerName } from "./podman-boxes";

/*
 * The own starter (spec S5, "Own starter"; ticket S5 10a): the wrap target in built-in mode, a small Node program the
 * plugin writes into its data folder (`OWN_STARTER_FILE`) and Paseo starts with the daemon's Node by absolute path.
 * The server bundle knows no folder of its own, so the program comes as text, like the seccomp profile
 * (`server/box-seccomp.ts`). It reads no setting: everything comes as arguments the plugin made (`ownStarterWrap`).
 *
 * What it does, in this order:
 * 1. It holds the box's shared lock: it writes `<state>/sessions/<pid>`, then reads `<state>/job`. A job of a live
 *    process there (*Set Up Again*, *Stop* or *Delete* under way, `server/box-lock.ts`) refuses the start. Each side
 *    writes before it reads, so one of the two always sees the other.
 * 2. `podman start` of the box (nothing when it runs); a box that does not start, or whose image is missing, starts
 *    nothing.
 * 3. `podman exec -i [-t] --user --workdir --env=NAME… <box> sh -c …` runs the command in the box as its user, in the
 *    request's working folder, with only the named variables, each taken by Podman from the starter's environment (the
 *    value never stands in an argument). `-t` only when its own input is a terminal. The shell in the box notes its
 *    pid in `/tmp/agent-vault-session-<id>` and then becomes the command.
 * 4. It stays the parent. On SIGTERM, SIGINT or SIGHUP, or once its parent is gone, it ends the session in the box
 *    (TERM to its process group, KILL after a grace) and exits with the session's code. Its session file goes on
 *    every exit.
 * 5. Outside box mode, while the session runs, it opens new transcripts in the box for reading (`chmod o+rX` through
 *    `find -P`, in the box, never from the host), so the daemon user reads the history.
 */

/** The starter's file in the plugin's data folder. */
export const OWN_STARTER_FILE = "own-starter.mjs";

/** The box's state folder in the plugin's data folder: its record, its home outside box mode, its lock files. */
export function boxStateFolder(data: Pick<DataFolder, "dir">, box: string): string {
  return join(data.dir, "boxes", box);
}

/**
 * The variables a start in a built-in box gets by name, when the request's environment has them: what `grant` sets
 * (server/env.ts), the account name for the gateway (checked), and Git's numbered entries up to `GIT_CONFIG_COUNT`.
 * Never one of the daemon's own (PATH, HOME, PASEO_HOME, …): the box has its own.
 */
export const WRAP_ENV = Object.freeze([
  "AGENT_VAULT_PROXY",
  "INFISICAL_AGENT_VAULT_URL",
  "AGENT_VAULT_CA_FILE",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "https_proxy",
  "http_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "GIT_SSL_CAINFO",
  "GIT_CONFIG_COUNT",
  ACCOUNT_ENV,
] as const);

/** The most Git entries passed; more than the plugin ever sets. */
const GIT_ENTRIES_MAX = 256;

/**
 * The names of `env` a built-in start passes into the box, in a fixed order; null when the account name in it does not
 * pass the account name rule (the open then fails). Pure.
 */
export function wrapEnvNames(env: Readonly<Record<string, string>>): string[] | null {
  const account = env[ACCOUNT_ENV];
  if (account !== undefined && !ACCOUNT_NAME.test(account)) return null;
  const names: string[] = WRAP_ENV.filter((name) => env[name] !== undefined);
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
  /** The box name (of the box name pattern). */
  box: string;
  /** The box's state folder (`boxStateFolder`). */
  state: string;
  /** The request's working folder, inside the project folder (mounted on itself in the box). */
  workdir: string;
  /** The variable names (`wrapEnvNames`). */
  env: readonly string[];
  /** The box's transcripts folder inside the box, outside box mode only; null otherwise. */
  transcripts: string | null;
  /** In box mode: Podman reaches the host user's service over `CONTAINER_HOST` (`podmanOwnVariables`). */
  containerHost: boolean;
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
    "--container",
    containerName(start.box),
    "--state",
    start.state,
    "--workdir",
    start.workdir,
    ...start.env.flatMap((name) => ["--env", name]),
    ...(start.transcripts === null ? [] : ["--transcripts", start.transcripts]),
    ...(start.containerHost ? ["--container-host"] : []),
    "--",
  ];
}

/** Where the shell in the box notes its pid, before the session id. */
export const SESSION_PID_PREFIX = "/tmp/agent-vault-session-";

/** The starter's sentences, each after "Agent Vault: ". */
export const OWN_STARTER_SENTENCES = Object.freeze({
  usage: "the box starter got arguments it does not take, so nothing starts.",
  busy: "the box is being set up again, stopped or deleted, so nothing starts. Try again once that is done.",
  lock: "the box's lock could not be taken, so nothing starts.",
  start: "the box could not start (or its image is missing), so nothing starts. Open the Boxes tab to set it up again.",
  podman: "Podman could not be started, so nothing starts.",
});

/** The starter's program text, as written to `OWN_STARTER_FILE`. */
export const OWN_STARTER_SOURCE = `// The own starter of the Paseo plugin "Agent Vault for Infisical", written by the plugin (server/own-starter.ts).
// Changes here are lost: the plugin writes this file anew before each start.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { isAbsolute, join } from "node:path";

const BOX_USER = ${JSON.stringify(BOX_USER)};
const PODMAN_ENV = ${JSON.stringify(BOX_COMMAND_ENV)};
const SESSION_PID_PREFIX = ${JSON.stringify(SESSION_PID_PREFIX)};
const SAY = ${JSON.stringify(OWN_STARTER_SENTENCES)};
const GRACE_MS = 5000;
const PARENT_POLL_MS = 1000;
const TRANSCRIPTS_MS = 3000;
const STEP_MS = 120000;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

let leave = () => {};
function fail(key, code = 1) {
  leave();
  process.stderr.write("Agent Vault: " + SAY[key] + "\\n");
  process.exit(code);
}

function parse(argv) {
  const options = { env: [], transcripts: null, containerHost: false };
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
    else if (arg === "--container") options.container = value;
    else if (arg === "--state") options.state = value;
    else if (arg === "--workdir") options.workdir = value;
    else if (arg === "--transcripts") options.transcripts = value;
    else if (arg === "--env" && NAME.test(value)) options.env.push(value);
    else return null;
  }
  options.command = argv.slice(i + 1);
  const { podman, container, state, workdir, transcripts, command } = options;
  if (i >= argv.length || command.length === 0) return null;
  if (!podman || !state || !workdir || !container || !/^agent-vault-[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(container))
    return null;
  for (const path of [podman, state, workdir, ...(transcripts === null ? [] : [transcripts])])
    if (!isAbsolute(path)) return null;
  return options;
}

const options = parse(process.argv.slice(2));
if (options === null) fail("usage", 2);
const { podman, container, state, workdir, transcripts, command } = options;

/** Podman's own environment: only the variables the box command gets, and CONTAINER_HOST in box mode. */
const podmanEnv = {};
for (const name of [...PODMAN_ENV, ...(options.containerHost ? ["CONTAINER_HOST"] : [])])
  if (process.env[name] !== undefined) podmanEnv[name] = process.env[name];
/** The session's: Podman's, and the named variables, which \`--env=NAME\` takes from it into the box. */
const sessionEnv = { ...podmanEnv };
for (const name of options.env) if (process.env[name] !== undefined) sessionEnv[name] = process.env[name];

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// 1. The shared lock: the own file first, then the job.
const mine = join(state, "sessions", String(process.pid));
try {
  mkdirSync(join(state, "sessions"), { recursive: true, mode: 0o700 });
  writeFileSync(mine, "", { mode: 0o600 });
} catch {
  fail("lock");
}
leave = () => rmSync(mine, { force: true });
process.on("exit", () => leave());
let job = null;
try {
  job = readFileSync(join(state, "job"), "utf8");
} catch (error) {
  if (error.code !== "ENOENT") fail("lock");
}
if (job !== null && alive(Number(job.trim()))) fail("busy");

// 2. The box runs, or is started; a box that does not start starts nothing.
const started = spawnSync(podman, ["start", container], { env: podmanEnv, stdio: "ignore", timeout: STEP_MS });
if (started.error !== undefined && started.error.code === "ENOENT") fail("podman");
if (started.status !== 0) fail("start");

// 3. The session in the box.
const pidFile = SESSION_PID_PREFIX + randomBytes(8).toString("hex");
const child = spawn(
  podman,
  [
    "exec",
    "-i",
    ...(process.stdin.isTTY === true ? ["-t"] : []),
    "--user=" + BOX_USER,
    "--workdir=" + workdir,
    ...options.env.map((name) => "--env=" + name),
    container,
    "sh",
    "-c",
    'echo $$ > "$1"; shift; exec "$@"',
    "sh",
    pidFile,
    ...command,
  ],
  { env: sessionEnv, stdio: "inherit" },
);
child.on("error", () => fail("podman"));

// 4. Ends the session in the box on any end of its own: a signal, or its parent gone.
const KILL_SCRIPT = 'p=$(cat -- "$1" 2>/dev/null) || exit 0; kill -"$2" -- -"$p" 2>/dev/null || kill -"$2" "$p" 2>/dev/null; exit 0';
function killInBox(signal) {
  spawnSync(podman, ["exec", "--user=" + BOX_USER, container, "sh", "-c", KILL_SCRIPT, "sh", pidFile, signal], {
    env: podmanEnv,
    stdio: "ignore",
    timeout: STEP_MS,
  });
}
let ending = false;
function end() {
  if (ending) return;
  ending = true;
  killInBox("TERM");
  setTimeout(() => {
    killInBox("KILL");
    child.kill("SIGKILL");
  }, GRACE_MS);
}
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, end);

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
setInterval(() => {
  const now = parentNow();
  if ((now !== null && now !== parent) || !alive(parent)) end();
}, PARENT_POLL_MS);

// 5. New transcripts readable for the daemon user, inside the box (outside box mode only).
if (transcripts !== null) {
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    const find = spawn(
      podman,
      ["exec", "--user=" + BOX_USER, container, "find", "-P", transcripts, "-mindepth", "1",
        "(", "!", "-perm", "-o=r", "-o", "-type", "d", "!", "-perm", "-o=x", ")",
        "-exec", "chmod", "o+rX", "{}", "+"],
      { env: podmanEnv, stdio: "ignore" },
    );
    find.on("error", () => (busy = false));
    find.on("exit", () => (busy = false));
  }, TRANSCRIPTS_MS);
}

child.on("exit", (code, signal) => {
  leave();
  process.exit(code ?? 128 + (constants.signals[signal] ?? 0));
});
`;
