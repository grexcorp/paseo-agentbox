// The setup the box mode tests share (test/box-mode/*.test.ts): a real rootless Podman box, the real Paseo daemon
// (@getpaseo/cli) started by the plugin's starter (box-mode/paseo-daemon.sh), and Paseo's own client
// (@getpaseo/client) connected to it. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
//
// Layout under one temporary folder, all owned by the box's on-disk uid except `base` itself:
//   projects/p1   data root 1, the project the box works in (mounted into the box at /projects)
//   worktrees     data root 2, Paseo's worktrees (`worktrees.root` of the daemon's config; mounted at /worktrees)
//   home          PASEO_HOME of the daemon, not under `base` but a short folder of its own (`homeFolder`)
//   outside       a folder the box's uid may write, outside every data root: no write may ever land here
//   box-homes     data root 3, the built-in boxes' homes (`--box-homes`); with `Setup.boxHome` one of them is mounted
//                 into the box at its home, as the plugin's built-in boxes have it
//   podman.sock   the socket of the host user's `podman system service`, in `base`, the host user's own folder; the
//                 starter hands it to the box's uid
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { createHostClient } from "@getpaseo/client/node";
import { HOST_GUARD_FILE } from "../../server/own-starter";
import { BOX_MODE_PROVIDERS, PASEO_PROVIDERS } from "../../box-mode/providers.mjs";
import { BOX_IMAGE } from "../../server/box-image";
import { writeSeccompProfile } from "../../server/box-seccomp";
import { DataFolder } from "../../server/data-dir";
import { BOX_HOME, containerName, podmanChownArgv, podmanRunArgv } from "../../server/podman-boxes";
import { PREVIEW_PORTS } from "../../shared/boxes";
import { DEFAULT_PREVIEW_BASE } from "../../shared/preview-base";
import { DEFAULT_BOX_MEMORY } from "../../shared/box-memory";
import { CLIENT_ID, CLIENT_SECRET, PROJECT_ID } from "../mock-infisical";
import { until } from "../harness";
import { installDir } from "../install-dir";
import { tempDir } from "../temp-dir";

const ROOT = join(import.meta.dirname, "..", "..");
/**
 * CI's move (test/box-mode/moved-on.ts, scripts/box-mode-moved.sh) names, in the file BOX_MODE_MOVED names, what
 * box mode's setup installed: the copy of box-mode/ in LIB, the Paseo it patched, and the Podman socket of its unit.
 * The tests then run with these in place of the checkout's files, the patched copy of the devDependency and a Podman
 * service of their own.
 */
const moved = process.env.BOX_MODE_MOVED
  ? (JSON.parse(readFileSync(process.env.BOX_MODE_MOVED, "utf8")) as { lib: string; paseo: string; socket: string })
  : undefined;
/** box-mode/ of the checkout, or after CI's move its copy in LIB. */
export const BOX_MODE = moved?.lib ?? join(ROOT, "box-mode");
export const STARTER = join(BOX_MODE, "paseo-daemon.sh");
/** The host user's `paseo` in a terminal in box mode (PN04). */
export const CLI_WRAPPER = join(BOX_MODE, "paseo-cli.sh");
// A copy of the devDependency patched for box mode (scripts/box-mode-dev-paseo.mjs, run by `npm run test:box-mode`).
export const PASEO =
  moved?.paseo ?? join(ROOT, "node_modules", ".box-mode-paseo", "node_modules", "@getpaseo", "cli", "bin", "paseo");
// A small image, pinned by digest (busybox 1.37, its multi-platform index) so a new push under the tag changes nothing.
const IMAGE = "docker.io/library/busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028";
/**
 * The box image's base (`CONTAINERFILE`, `server/box-image.ts`), pinned by digest (node 22, bookworm-slim, its
 * multi-platform index): for a test's own image or a box started from it, never the plugin's `BOX_IMAGE`.
 */
export const BOX_IMAGE_BASE =
  "docker.io/library/node@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e";
/** node 22 on Alpine, its multi-platform index, pinned by digest: for a box the stand-in agent runs in, with the box's node. */
export const NODE_IMAGE =
  "docker.io/library/node@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400";
// `--user 1000` in a `--userns=nomap` box: on disk subuid start + 1000. Only the setup of these tests names it; the
// starter is never told a uid and derives it from the owner on disk.
export const BOX_USER = "1000:1000";
export const NS_UID_OF_BOX_USER = "1001";
/** How long the host user's Podman service may take to open its socket. */
const SOCKET_MS = 30_000;
/** How long the daemon may take to start in the box, a fresh CI machine included. */
const DAEMON_START_MS = 90_000;

export type Client = ReturnType<typeof createHostClient>;

export interface BoxDaemon {
  base: string;
  projects: string;
  project: string;
  worktrees: string;
  outside: string;
  /** The box homes' folder, a data root named with `--box-homes`, as box mode's setup gives the plugin. */
  boxHomes: string;
  home: string;
  /** The Podman socket the starter was given. */
  socket: string;
  /** The port of the daemon's `daemon.listen`, or with `Setup.listenOnSocket` of the relay to it. */
  port: number;
  /** The box's container name. */
  box: string;
  /** With `Setup.noPasswdEntry`, the folder of the stand-in podman, first on the starter's and the CLI's PATH. */
  podmanFolder?: string;
  client: Client;
  /** Connects again (after the daemon restarted its worker), replacing `client`. */
  reconnect(): Promise<Client>;
  /** Ends the daemon, starts it again with the same starter and arguments, and connects, replacing `client`. */
  restart(): Promise<Client>;
  /** What the daemon wrote so far on stdout and stderr. */
  output(): string;
  /** Runs `script` with sh inside the box, as the box's user. */
  inBox(script: string): string;
  /**
   * Runs `script` with sh as the daemon's processes do their reads and writes: as the box's uid, in the daemon's mount
   * namespace (with the starter's `nosymfollow` mounts). Its exit status and output, never thrown.
   */
  asDaemon(script: string): { status: number | null; stdout: string; stderr: string };
  /** Starts `script` with sh inside the box, as the box's user, without waiting for it. */
  spawnInBox(script: string): ChildProcess;
  stop(): Promise<void>;
}

/**
 * The starter's `--worker-copies` for the daemon of `base`: a folder of the host user's, 755, where tests install Paseo
 * (installsFolder, never below a folder others may write, as /tmp), as box mode's setup makes it in LIB. One per base.
 */
const copiesOf = new Map<string, string>();
export function workerCopies(base: string): string {
  let copies = copiesOf.get(base);
  if (copies === undefined) {
    copies = installDir("box-mode-copies-");
    chmodSync(copies, 0o755);
    copiesOf.set(base, copies);
  }
  return copies;
}

let copiedNode: string | undefined;
/**
 * A folder with a copy of this node, in the host user's home, 755: for a test whose daemon runs the plugin, whose
 * program check refuses every start while a folder of the daemon's PATH lies below one others may write (as /opt,
 * where GitHub's runners keep node), and for box mode's setup, which refuses such a node for that reason. Made once
 * per test file; the caller removes it with `removeNodeFolder`.
 */
export function nodeFolder(): string {
  if (copiedNode !== undefined) return copiedNode;
  const dir = tempDir("box-mode-node-", homedir());
  chmodSync(dir, 0o755);
  copyFileSync(process.execPath, join(dir, "node"));
  chmodSync(join(dir, "node"), 0o755);
  copiedNode = dir;
  return dir;
}

export function removeNodeFolder(): void {
  if (copiedNode !== undefined) spawnSync("rm", ["-rf", copiedNode]);
  copiedNode = undefined;
}

export function sh(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.error) throw new Error(`${cmd} ${args.join(" ")}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

/**
 * A folder with a `podman` whose `unshare` runs its program where /etc/passwd has no entry for the box's uid, as on a
 * host without a user of that number; GitHub's runner has one, its own user. Only that program sees the changed file (a
 * mount namespace of its own); every other call is the real podman's.
 */
function podmanWithoutPasswdEntry(base: string): string {
  const folder = join(base, "podman-no-passwd");
  mkdirSync(folder, { mode: 0o755 });
  const passwd = join(folder, "passwd");
  const entries = readFileSync("/etc/passwd", "utf8").split("\n");
  writeFileSync(passwd, entries.filter((line) => line.split(":")[2] !== NS_UID_OF_BOX_USER).join("\n"), {
    mode: 0o644,
  });
  const podman = sh("/bin/sh", ["-c", "command -v podman"]).trim();
  writeFileSync(
    join(folder, "podman"),
    `#!/bin/sh
[ "$1" = unshare ] || exec '${podman}' "$@"
shift
exec '${podman}' unshare unshare --mount --propagation private /bin/sh -c \
  'mount --bind "$1" /etc/passwd && shift && exec "$@"' sh '${passwd}' "$@"
`,
    { mode: 0o755 },
  );
  return folder;
}

/**
 * A folder with a `podman` whose `unshare` runs its program with `hostHome` as the host user's HOME, so a test gives
 * that user a Git identity and never touches the real one's; Podman itself keeps the real HOME, below which it has its
 * storage.
 */
function podmanWithHostHome(base: string, hostHome: string): string {
  const folder = join(base, "podman-host-home");
  mkdirSync(folder, { mode: 0o755 });
  const podman = sh("/bin/sh", ["-c", "command -v podman"]).trim();
  writeFileSync(
    join(folder, "podman"),
    `#!/bin/sh
[ "$1" = unshare ] || exec '${podman}' "$@"
shift
exec '${podman}' unshare /usr/bin/env -u XDG_CONFIG_HOME HOME='${hostHome}' "$@"
`,
    { mode: 0o755 },
  );
  return folder;
}

/**
 * Relays 127.0.0.1:`port` to the daemon's Unix socket `path`, which only the box's uid may use: run as root of the
 * user's namespace. A connection ends at once while the daemon does not listen yet. Ends with its stdin.
 */
function socketRelay(port: number, path: string): ChildProcess {
  const code = `const net = require("node:net");
    process.stdin.on("end", () => process.exit(0)).resume();
    net.createServer((client) => {
      const daemon = net.connect(process.argv[2]);
      for (const [from, to] of [[client, daemon], [daemon, client]])
        from.on("error", () => to.destroy()).on("close", () => to.destroy()).pipe(to);
    }).listen(Number(process.argv[1]), "127.0.0.1");`;
  return spawn("podman", ["unshare", process.execPath, "-e", code, String(port), path], {
    stdio: ["pipe", "ignore", "inherit"],
  });
}

/** Runs `paseo` as the host user through box-mode/paseo-cli.sh against `daemon`, as a user's terminal would. */
export function hostPaseo(
  daemon: BoxDaemon,
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(CLI_WRAPPER, args, {
    cwd: daemon.base,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${daemon.podmanFolder ? `${daemon.podmanFolder}:` : ""}${join(ROOT, "node_modules", ".bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
      PASEO_HOME: daemon.home,
    },
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/**
 * A preview port of the plugin's range for a test's box that nothing on the host listens on now: tried from a random
 * start, so test files running side by side do not pick the same one (a port from the pid collided across files).
 */
export async function testPreviewPort(): Promise<number> {
  const size = PREVIEW_PORTS.last - PREVIEW_PORTS.first + 1;
  const start = randomInt(size);
  for (let i = 0; i < size; i++) {
    const port = PREVIEW_PORTS.first + ((start + i) % size);
    const free = await new Promise<boolean>((done) => {
      const server = createServer();
      server.once("error", () => done(false));
      server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new Error("no free preview port");
}

/**
 * Makes a built-in box as `BuiltInBoxes` does in box mode: its project and home folders the box user's, the seccomp
 * profile written into a data folder only the boxes' user may read (as `PASEO_HOME` is in box mode), then the plugin's
 * own argv (`podmanRunArgv`) over the host user's Podman socket, with `image` and its `command` in place of the
 * plugin's `BOX_IMAGE`. The folders are made under `base`, the host user's. Gives the container's name, the profile's
 * path and the plugin's argv.
 */
export async function makeBuiltInBox(box: {
  base: string;
  name: string;
  socket: string;
  image: string;
  command?: readonly string[];
}): Promise<{ container: string; seccomp: string; argv: readonly string[] }> {
  const project = join(box.base, box.name);
  const home = join(box.base, `${box.name}-home`);
  const data = join(box.base, `${box.name}-data`);
  for (const dir of [project, home]) mkdirSync(dir);
  const seccomp = await writeSeccompProfile(new DataFolder(data, { land: (write) => write() }));
  assert.ok(seccomp, "the profile could not be written");
  sh("podman", [...podmanChownArgv([home, project])]);
  sh("podman", ["unshare", "chown", "-R", `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`, data]);
  sh("podman", ["unshare", "chmod", "700", data]);
  const argv = podmanRunArgv({
    name: box.name,
    run: randomUUID(),
    project,
    worktrees: null,
    home,
    previewBase: DEFAULT_PREVIEW_BASE,
    readOnly: [],
    image: BOX_IMAGE,
    port: await testPreviewPort(),
    memory: DEFAULT_BOX_MEMORY,
    previews: 1,
    seccomp,
  });
  assert.equal(argv.at(-1), BOX_IMAGE);
  const run = spawnSync("podman", [...argv.slice(0, -1), box.image, ...(box.command ?? [])], {
    encoding: "utf8",
    env: { ...process.env, CONTAINER_HOST: `unix://${box.socket}` },
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `podman run over the socket: ${run.stderr}`);
  return { container: containerName(box.name), seccomp, argv };
}

/** The names under `dir` as the box's uid sees them, through `podman unshare` (the host user may not list them). */
export function listAsBox(dir: string): string[] {
  return sh("podman", ["unshare", "find", dir, "-mindepth", "1"])
    .split("\n")
    .filter((line) => line !== "");
}

export interface Layout {
  base: string;
  projects: string;
  project: string;
  worktrees: string;
  outside: string;
  boxHomes: string;
  /** PASEO_HOME, which is also the daemon's HOME. */
  home: string;
  /** The Podman socket the starter is given: in `base`, or after CI's move the one of box mode's setup. */
  socket: string;
}

/**
 * Paseo's config in `l.home` changed as `setup.sh on` changes it: setup-config.mjs from box mode's folder, with its
 * guard (box-mode/no-host-start) before each provider's command; `providers` as setup.sh's `--provider`, claude and
 * codex when none. For `Setup.files`, which runs once the config is written.
 */
export function setUpConfig(l: Layout, providers: readonly string[] = []): void {
  sh(process.execPath, [
    join(BOX_MODE, "setup-config.mjs"),
    "on",
    "--home",
    l.home,
    "--state",
    join(l.base, "setup-config-state.json"),
    "--creds",
    join(l.home, "box-mode-credentials"),
    "--guard",
    join(BOX_MODE, HOST_GUARD_FILE),
    ...providers.flatMap((id) => ["--provider", id]),
  ]);
}

/**
 * The plugin's Infisical settings with `values`, and its credential files in PASEO_HOME, as box mode's setup leaves
 * them, for the fake Infisical (test/mock-infisical.ts). For `Setup.files`.
 */
export function writeVaultSettings(l: Layout, values: Record<string, unknown>): void {
  const creds = join(l.home, "box-mode-credentials");
  mkdirSync(creds, { recursive: true });
  writeFileSync(join(creds, "client-id"), `${CLIENT_ID}\n`, { mode: 0o600 });
  writeFileSync(join(creds, "client-secret"), `${CLIENT_SECRET}\n`, { mode: 0o600 });
  const settings = join(l.home, "plugin-settings", "agentbox");
  mkdirSync(settings, { recursive: true });
  writeFileSync(
    join(settings, "vault.json"),
    JSON.stringify({
      version: 1,
      values: {
        projectId: PROJECT_ID,
        clientIdFile: join(creds, "client-id"),
        clientSecretFile: join(creds, "client-secret"),
        ...values,
      },
    }),
  );
}

export interface Setup {
  /** Writes files as the host user before they are handed to the box's uid: what the box wrote before, made faster. */
  files?: (layout: Layout) => void;
  /** Runs in the box before the daemon starts: what the box wrote before. */
  box?: (inBox: (script: string) => string, layout: Layout) => void;
  /**
   * More keys of the daemon's config.json, also as a function of the layout. Its `agents.providers` go over the
   * default, as box mode's setup leaves them: claude and codex with the guard before their command and Paseo's agent
   * tools off, every other provider Paseo brings off (box mode's starter refuses one on without the guard, BM33).
   */
  config?: Record<string, unknown> | ((layout: Layout) => Record<string, unknown>);
  /** Another Paseo program than the patched copy of the devDependency's (a global npm install, for the update test). */
  paseo?: string;
  /** More arguments for the starter. */
  starterArgs?: string[];
  /** More variables of the starter's environment, as the user unit would set them. */
  env?: NodeJS.ProcessEnv;
  /** Another image for the box than busybox, pinned by digest (one with node, to run the stand-in agent in it). */
  image?: string;
  /** A box home's name: `box-homes/<name>` is made and mounted into the box at its home (BOX_HOME). */
  boxHome?: string;
  /**
   * The host part of the daemon's `daemon.listen`: unset, 127.0.0.1; `0.0.0.0` as an owner who uses the app in the
   * LAN sets it. The client connects to 127.0.0.1 either way.
   */
  listenHost?: string;
  /** The daemon and `hostPaseo` run where the box's uid has no entry in /etc/passwd (`podmanWithoutPasswdEntry`). */
  noPasswdEntry?: boolean;
  /** The HOME the starter reads the host user's Git identity from, not with `noPasswdEntry` (`podmanWithHostHome`). */
  hostHome?: string;
  /**
   * The daemon listens on a Unix socket in PASEO_HOME instead of TCP, so Paseo's CLI connects over a socket, as it
   * does to a local daemon in Paseo 0.22.3 and 0.22.4 nightly. The test's own client gets there through `socketRelay`.
   */
  listenOnSocket?: boolean;
  /** A PASEO_HOME too long for the terminal worker's socket, as `~/.paseo` of a longer user name is on a real host. */
  longHome?: boolean;
}

/** The pids of the daemon's processes for PASEO_HOME `home`: each command line ends with `daemon run --home <home>`. */
export function daemonPids(home: string): string[] {
  const tail = `\0daemon\0run\0--home\0${home}\0`;
  return readdirSync("/proc").filter((pid) => {
    if (!/^[0-9]+$/.test(pid)) return false;
    try {
      const cmdline = readFileSync(`/proc/${pid}/cmdline`, "latin1");
      return cmdline.endsWith(tail) && !cmdline.startsWith("podman") && !cmdline.includes("paseo-daemon");
    } catch {
      return false;
    }
  });
}

/**
 * Room Paseo's terminal worker needs under PASEO_HOME for its socket, `terminal-worker/sock/tw-<16 hex>-<pid, up to 7
 * digits>-<uuid>.sock`, within a socket path's 107 bytes. With a longer PASEO_HOME Paseo falls back to the daemon's
 * TMPDIR, which the starter sets (terminal-socket.test.ts tests that fallback on its own).
 */
const TERMINAL_SOCKET_BYTES = "/terminal-worker/sock/tw-".length + 16 + 1 + 7 + 1 + 36 + ".sock".length;

/** A PASEO_HOME short enough for the terminal worker's socket, whatever the test's `name`, or one too long for it. */
function homeFolder(long = false): string {
  if (long) {
    const home = tempDir(`h${"l".repeat(60)}`);
    // Too long even with a pid of one digit, 6 bytes shorter than the 7 counted.
    assert.ok(Buffer.byteLength(home) + TERMINAL_SOCKET_BYTES - 6 > 107, `PASEO_HOME ${home} is not long enough`);
    return home;
  }
  const home = tempDir("h");
  assert.ok(
    Buffer.byteLength(home) + TERMINAL_SOCKET_BYTES <= 107,
    `PASEO_HOME ${home} leaves Paseo's terminal worker no room for its socket: set TMPDIR to a shorter folder`,
  );
  return home;
}

/** Makes the layout, starts the box and the daemon, and connects. `name` tells this file's box and folder apart. */
export async function startBoxDaemon(name: string, setup: Setup = {}): Promise<BoxDaemon> {
  // The starter is what box mode builds: without it nothing below can run.
  assert.ok(existsSync(STARTER), `the starter ${STARTER} is missing`);
  const paseo = setup.paseo ?? PASEO;
  assert.ok(existsSync(paseo), `the daemon ${paseo} is missing (devDependency @getpaseo/cli)`);
  sh("podman", ["--version"]);

  const base = tempDir(`${name}-`);
  chmodSync(base, 0o755); // the box's uid must pass through it
  const projects = join(base, "projects");
  const project = join(projects, "p1");
  const worktrees = join(base, "worktrees");
  const outside = join(base, "outside");
  const boxHomes = join(base, "box-homes");
  const home = homeFolder(setup.longHome);
  for (const dir of [project, worktrees, outside, boxHomes]) mkdirSync(dir, { recursive: true });
  if (setup.boxHome !== undefined) mkdirSync(join(boxHomes, setup.boxHome));
  const socket = moved?.socket ?? join(base, "podman.sock");
  const layout: Layout = { base, projects, project, worktrees, outside, boxHomes, home, socket };
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const daemonSocket = setup.listenOnSocket ? join(home, "d.sock") : undefined;
  const listen = daemonSocket === undefined ? `${setup.listenHost ?? "127.0.0.1"}:${port}` : `unix://${daemonSocket}`;
  const more = (typeof setup.config === "function" ? setup.config(layout) : setup.config) ?? {};
  const agents = (more.agents ?? {}) as { providers?: Record<string, unknown> };
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen, relay: { enabled: false } },
      features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
      worktrees: { root: worktrees },
      ...more,
      agents: {
        ...agents,
        providers: {
          ...Object.fromEntries(
            PASEO_PROVIDERS.map((id) => [
              id,
              BOX_MODE_PROVIDERS.includes(id)
                ? { command: [join(BOX_MODE, HOST_GUARD_FILE), id], paseoTools: { enabled: false } }
                : { enabled: false },
            ]),
          ),
          ...agents.providers,
        },
      },
    }),
  );
  writeFileSync(join(outside, "host-secret.txt"), "outside\n");
  setup.files?.(layout);
  sh("podman", [
    "unshare",
    "chown",
    "-R",
    `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`,
    projects,
    worktrees,
    outside,
    boxHomes,
    home,
  ]);

  const box = `${name}-${process.pid}`;
  const image = setup.image ?? IMAGE;
  sh("podman", ["pull", "--quiet", image]);
  sh("podman", [
    "run",
    "-d",
    "--name",
    box,
    "--userns=nomap",
    "--user",
    BOX_USER,
    "--network=none",
    "--cap-drop=all",
    "-v",
    `${projects}:/projects`,
    "-v",
    `${worktrees}:/worktrees`,
    ...(setup.boxHome === undefined ? [] : ["-v", `${join(boxHomes, setup.boxHome)}:${BOX_HOME}`]),
    image,
    "sleep",
    "86400",
  ]);
  const inBox = (script: string) => sh("podman", ["exec", "--user", BOX_USER, box, "sh", "-c", script]);
  const spawnInBox = (script: string) => spawn("podman", ["exec", "--user", BOX_USER, box, "sh", "-c", script]);

  // The host user's Podman service, as its user unit runs it: on a socket of its own, without an idle timeout; after
  // CI's move, the one box mode's setup installed (its socket unit starts it on the first call).
  const service = moved
    ? undefined
    : spawn("podman", ["system", "service", "--time=0", `unix://${socket}`], { stdio: ["ignore", "ignore", "pipe"] });
  let serviceOutput = "";
  service?.stderr?.on("data", (chunk: Buffer) => (serviceOutput += chunk.toString()));

  const podmanFolder = setup.noPasswdEntry ? podmanWithoutPasswdEntry(base) : undefined;
  const starterEnv: NodeJS.ProcessEnv = { ...process.env, ...setup.env };
  const starterPodman =
    podmanFolder ?? (setup.hostHome === undefined ? undefined : podmanWithHostHome(base, setup.hostHome));
  if (starterPodman !== undefined) starterEnv.PATH = `${starterPodman}:${starterEnv.PATH ?? ""}`;
  let output = "";
  let daemon: ChildProcess | undefined;
  let client: Client | undefined;
  let relay: ChildProcess | undefined;
  const stop = async () => {
    await client?.close().catch(() => {});
    relay?.stdin?.end();
    daemon?.kill("SIGTERM");
    service?.kill("SIGTERM");
    spawnSync("podman", ["rm", "-f", "-t", "0", box]);
    spawnSync("podman", ["unshare", "rm", "-rf", base, home]);
  };
  const launch = (): ChildProcess => {
    const started = spawn(
      STARTER,
      [
        "--home",
        home,
        "--root",
        projects,
        "--root",
        worktrees,
        "--root",
        boxHomes,
        "--box-homes",
        boxHomes,
        "--paseo",
        paseo,
        "--podman-socket",
        socket,
        // The folder of the terminal worker's copies, as box mode's setup makes it, unless the test names its own.
        ...((setup.starterArgs ?? []).includes("--worker-copies") ? [] : ["--worker-copies", workerCopies(base)]),
        ...(setup.starterArgs ?? []),
      ],
      { stdio: ["ignore", "pipe", "pipe"], env: starterEnv },
    );
    started.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    started.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    return started;
  };
  try {
    setup.box?.(inBox, layout);
    await until(
      () => {
        if (service !== undefined && service.exitCode !== null)
          throw new Error(`podman system service exited ${service.exitCode}: ${serviceOutput}`);
        return existsSync(socket);
      },
      "the Podman service's socket",
      { timeoutMs: SOCKET_MS, everyMs: 100 },
    );
    daemon = launch();
    if (daemonSocket !== undefined) relay = socketRelay(port, daemonSocket);
    client = await connect(port, daemon, () => output);
  } catch (error) {
    await stop();
    throw error;
  }
  const started: BoxDaemon = {
    base,
    projects,
    project,
    worktrees,
    outside,
    boxHomes,
    home,
    socket,
    port,
    box,
    podmanFolder,
    client,
    reconnect: async () => {
      await started.client.close().catch(() => {});
      assert.ok(daemon);
      started.client = client = await connect(port, daemon, () => output);
      return started.client;
    },
    restart: async () => {
      await started.client.close().catch(() => {});
      const before = daemon;
      assert.ok(before);
      // The daemon's own processes: podman between the starter and them hands no signal on.
      sh("podman", ["unshare", "kill", "-TERM", ...daemonPids(home)]);
      await until(
        () => (before.exitCode !== null || before.signalCode !== null) && daemonPids(home).length === 0,
        "the daemon ends",
        { timeoutMs: 60_000, everyMs: 200 },
      );
      daemon = launch();
      started.client = client = await connect(port, daemon, () => output);
      return started.client;
    },
    output: () => output,
    inBox,
    asDaemon: (script: string) => {
      const [pid] = daemonPids(home);
      assert.ok(pid !== undefined, "no daemon process");
      const r = spawnSync(
        "podman",
        [
          "unshare",
          "nsenter",
          "--target",
          pid,
          "--mount",
          "setpriv",
          "--reuid",
          NS_UID_OF_BOX_USER,
          "--regid",
          NS_UID_OF_BOX_USER,
          "--clear-groups",
          "/bin/sh",
          "-c",
          script,
        ],
        { encoding: "utf8", timeout: 60_000 },
      );
      if (r.error) throw r.error;
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    spawnInBox,
    stop,
  };
  return started;
}

/** The daemon answers only once its worker is ready (`/ws` says 503 until then): tries until it does, or the starter ends. */
export async function connect(port: number, daemon: ChildProcess, output: () => string): Promise<Client> {
  let connected: Client | undefined;
  let last: unknown;
  const answers = until(
    async () => {
      if (daemon.exitCode !== null) {
        throw new Error(`the starter exited ${daemon.exitCode} before the daemon answered:\n${output()}`);
      }
      const attempt = createHostClient(`127.0.0.1:${port}`, {
        clientId: "cid_boxmodetest",
        clientType: "cli",
        reconnect: { enabled: false },
      });
      try {
        await attempt.connect();
        connected = attempt;
        return true;
      } catch (error) {
        last = error;
        await attempt.close().catch(() => {});
        return false;
      }
    },
    "the daemon answers",
    { timeoutMs: DAEMON_START_MS, everyMs: 500 },
  );
  await answers.catch((error: unknown) => {
    throw new Error(`${String(error)}; last error: ${String(last)}\n${output()}`);
  });
  assert.ok(connected);
  return connected;
}
