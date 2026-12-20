import { accessSync, constants, statSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { posix } from "node:path";
import { previewAddress } from "../shared/boxes";
import type { BoxCommandArgv } from "./box-command";
import { BOX_IMAGE, IMAGE_EXISTS_ARGV, podmanImageArgv } from "./box-image";
import type { SeccompProfilePath } from "./box-seccomp";

/*
 * The built-in Podman way: what the box command's argv means when the daemon names no box command, as Podman's argv,
 * and Podman's answer as the box command would give it. One home for how the plugin knows its boxes in Podman: a container carries the label `BOX_LABEL` with the box name and is named `containerName(box)`; only
 * a container with both is a box. `server/box-command.ts` runs `podman` from the daemon's PATH through the one process
 * runner and the program check, without a shell; the list (`server/box-source.ts`) and the actions
 * (`server/box-actions.ts`) do not see which way answered. No profile and memory: the built-in way offers none.
 */

/** The label every built-in box carries, its value the box name. */
export const BOX_LABEL = "paseo-agent-vault.box";
/** The label with a built-in box's preview port, in decimal, which the box list reports as its preview. */
export const PREVIEW_PORT_LABEL = "paseo-agent-vault.preview-port";

/** The prefix of a built-in box's container name, so a box never acts on a container of the user's own name. */
const CONTAINER_PREFIX = "agent-vault-";

/** The program the built-in way runs: a bare name, looked up on the daemon's PATH and checked before each start. */
export const PODMAN = "podman";

/**
 * Whether any entry of `pathValue` holds an executable regular file `podman`, entries read from `/`, the folder Podman
 * runs in. Without one the built-in way is off (no box list, no log line), whatever the program check would say of
 * the PATH's folders; with one, the program check judges it before each start. Never throws.
 */
export async function podmanOnPath(pathValue: string | undefined): Promise<boolean> {
  for (const candidate of podmanCandidates(pathValue)) {
    try {
      if ((await stat(candidate)).isFile()) {
        await access(candidate, constants.X_OK);
        return true;
      }
    } catch {
      // Not there, or not executable: the next entry.
    }
  }
  return false;
}

/** `podmanOnPath`, answered at once; only where no wait is possible (the launch hooks' answer at the stop). */
export function podmanOnPathNow(pathValue: string | undefined): boolean {
  for (const candidate of podmanCandidates(pathValue)) {
    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);
        return true;
      }
    } catch {
      // Not there, or not executable: the next entry.
    }
  }
  return false;
}

/** Where `podman` would lie in each entry of `pathValue`, read from `/`. */
function podmanCandidates(pathValue: string | undefined): string[] {
  return pathValue === undefined ? [] : pathValue.split(":").map((entry) => posix.resolve("/", entry, PODMAN));
}

/*
 * Box mode (docs/setup.md, "Box mode: built-in boxes"): the daemon runs as the boxes' user and reaches Podman only over
 * the socket `CONTAINER_HOST` names. Box mode's starter tells the plugin so by naming the box homes' folder in
 * `BOX_HOMES_VAR`, one of its data roots (all of them in `DATA_ROOTS_VAR`, one per line).
 */

/** The daemon variable box mode's starter names the box homes' folder in; set, the daemon runs in box mode. */
export const BOX_HOMES_VAR = "AGENT_VAULT_BOX_HOMES";
/** The daemon variable box mode's starter names its data roots in, one per line (also read by `box-mode/bin/git`). */
export const DATA_ROOTS_VAR = "BOX_MODE_GIT_ROOTS";

/** The box homes' folder as box mode's starter names it, or null outside box mode. Pure. */
export function boxHomesFolder(daemonEnv: NodeJS.ProcessEnv): string | null {
  return daemonEnv[BOX_HOMES_VAR] || null;
}

/** Box mode's data roots, as its starter names them; none outside box mode. Pure. */
export function dataRoots(daemonEnv: NodeJS.ProcessEnv): string[] {
  return (daemonEnv[DATA_ROOTS_VAR] ?? "").split("\n").filter((root) => root !== "");
}

/**
 * What Podman gets in box mode beside the box command's variables: the socket, and `HOME` (Paseo's home there), below
 * which rootless Podman looks for its configuration; without `HOME` or `XDG_CONFIG_HOME` it fails at once, and box
 * mode's daemon has no `XDG_RUNTIME_DIR` to fall back on. The built-in way and the own starter both pass these.
 */
export const BOX_MODE_PODMAN_ENV = Object.freeze(["CONTAINER_HOST", "HOME"] as const);

/**
 * The variables of the daemon's environment the built-in way passes to Podman beside the box command's: in box mode
 * `BOX_MODE_PODMAN_ENV`, when `CONTAINER_HOST` is `unix://` with an absolute path; else none, so Podman never talks
 * to another service. Pure.
 */
export function podmanOwnVariables(daemonEnv: NodeJS.ProcessEnv): readonly string[] {
  if (boxHomesFolder(daemonEnv) === null) return [];
  const host = daemonEnv.CONTAINER_HOST ?? "";
  return host.startsWith("unix://") && mountable(host.slice("unix://".length)) ? BOX_MODE_PODMAN_ENV : [];
}

/** The container name of the box `box` (a name of the box name pattern, so never an option). */
export function containerName(box: string): string {
  return CONTAINER_PREFIX + box;
}

/** Podman's argv for the box list: every container with the label, also stopped ones, as JSON. */
export const PODMAN_LIST_ARGV = Object.freeze([
  "ps",
  "--all",
  "--filter",
  `label=${BOX_LABEL}`,
  "--format",
  "json",
] as const);

declare const builtHere: unique symbol;
/** An argv for Podman; only this module makes one, so no other code hands Podman arguments of its own. */
export type PodmanArgv = readonly string[] & { readonly [builtHere]: true };

/** `args`, frozen, as a Podman argv. */
const podman = (args: readonly string[]): PodmanArgv => Object.freeze([...args]) as unknown as PodmanArgv;

/**
 * Podman's argv for one of the box command's: the list, `stop` or `start` of a box, the image check and the build
 * (`server/box-image.ts`); null for what the built-in way does not offer through one call (the profile list; `new`,
 * `renew` and `rm` run as steps, `server/built-in-boxes.ts`). Pure.
 */
export function podmanArgv(argv: BoxCommandArgv): PodmanArgv | null {
  if (argv[0] === "image-exists" || argv[0] === "image-build") return podman(podmanImageArgv(argv));
  const [action, name] = argv;
  if (action === "ls") return podman(PODMAN_LIST_ARGV);
  if (argv.length === 2 && (action === "stop" || action === "start")) return podman([action, containerName(name)]);
  return null;
}

/*
 * Creating and removing a built-in box (spec S5, "What `agentbox` sets up when creating a box"), as the steps
 * `server/built-in-boxes.ts` runs. Every option is fixed here; from outside come only the box name (of the box name
 * pattern), the folders the plugin chose and checked (`mountable`), and a port of `PREVIEW_PORTS`.
 */

/** The box user inside the box, and the box's home there (the image's user 1000 is `node`). */
export const BOX_USER = "1000:1000";
export const BOX_HOME = "/home/node";
/** The box user as the host user's rootless namespace has it (`--userns=nomap` leaves out the host user, uid 0 there). */
export const BOX_USER_IN_NAMESPACE = "1001:1001";

/** The fixed options of every built-in box; nothing from a setting or a name. */
export const BOX_OPTIONS = Object.freeze([
  "--init",
  "--pull=never",
  "--http-proxy=false",
  "--userns=nomap",
  "--user",
  BOX_USER,
  "--cap-drop=all",
  "--security-opt",
  "no-new-privileges",
  "--memory",
  "6g",
  "--pids-limit",
  "4096",
] as const);

/**
 * Whether `path` may be a mount's source or target: absolute and normalized, with no `:` or `,` (which `--volume`
 * reads as separators) and no control character. Pure.
 */
export function mountable(path: string): boolean {
  if (!posix.isAbsolute(path) || posix.normalize(path) !== path || path === "/") return false;
  for (const char of path) {
    const code = char.charCodeAt(0);
    if (char === ":" || char === "," || code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** A read-only mount: `source` on the host at `target` in the box. */
export interface ReadOnlyMount {
  source: string;
  target: string;
}

/** What a new box mounts and publishes; every path passed `mountable`. */
export interface BoxSetup {
  name: string;
  /**
   * The project folder, mounted on itself: the box's mount point is the folder, never one above it. Null for the
   * neutral box (`NO_BOX`), which has no project folder: its working folder is the box home.
   */
  project: string | null;
  /**
   * Paseo's worktrees folder of the project, mounted on itself like the project folder (never one above it), so
   * worktree starts run in the box (S5 16); null for none.
   */
  worktrees: string | null;
  /** The box's home on the host, mounted as `BOX_HOME`. */
  home: string;
  /**
   * Read-only: Paseo's uploads folder and the proxy's CA, those there are, each on the path the launches name (in box
   * mode the CA from its copy, `caCopyFolder`).
   */
  readOnly: readonly ReadOnlyMount[];
  port: number;
  /** The box's seccomp profile as `server/box-seccomp.ts` wrote it; every box runs with it (B31). */
  seccomp: SeccompProfilePath;
}

/** Podman's argv that creates and starts the box `setup` names, from `BOX_IMAGE`. Pure. */
export function podmanRunArgv(setup: BoxSetup): PodmanArgv {
  const { name, project, worktrees, home, readOnly, port, seccomp } = setup;
  const paths = [
    ...(project === null ? [] : [project]),
    ...(worktrees === null ? [] : [worktrees]),
    home,
    seccomp,
    ...readOnly.flatMap(({ source, target }) => [source, target]),
  ];
  for (const path of paths) if (!mountable(path)) throw new Error("not a mountable path");
  if (previewAddress(port) === null) throw new Error("not a preview port");
  return podman([
    "run",
    "--detach",
    `--name=${containerName(name)}`,
    `--label=${BOX_LABEL}=${name}`,
    `--label=${PREVIEW_PORT_LABEL}=${port}`,
    ...BOX_OPTIONS,
    "--security-opt",
    `seccomp=${seccomp}`,
    `--publish=127.0.0.1:${port}:${port}`,
    `--env=PREVIEW_URL=http://127.0.0.1:${port}`,
    `--env=HOME=${BOX_HOME}`,
    ...(project === null ? [] : [`--volume=${project}:${project}`]),
    ...(worktrees === null ? [] : [`--volume=${worktrees}:${worktrees}`]),
    `--volume=${home}:${BOX_HOME}`,
    ...readOnly.map(({ source, target }) => `--volume=${source}:${target}:ro`),
    `--workdir=${project ?? BOX_HOME}`,
    BOX_IMAGE,
  ]);
}

/**
 * The box's own setup, once at creation, inside the box as its user: the rights the daemon user reads the history
 * through (home and `~/.claude` 711, `~/.claude/projects` and the project's transcripts folder 755). The folder comes
 * as an argument, never as part of the script. Pure.
 */
export function podmanRightsArgv(name: string, transcripts: string): PodmanArgv {
  return podman([
    "exec",
    `--user=${BOX_USER}`,
    containerName(name),
    "sh",
    "-c",
    `set -e; mkdir -p -- "$1"; chmod 711 -- ${BOX_HOME} ${BOX_HOME}/.claude; chmod 755 -- ${BOX_HOME}/.claude/projects "$1"`,
    "sh",
    transcripts,
  ]);
}

/**
 * The script of *Set Up Again*'s Git identity: for each pair of arguments, a key (`name` or `email`) and a value, it
 * sets `user.<key>` with `git config --global` of the box home, or removes it for the value "" (an unset key also ends
 * 0). Values come only as arguments, after `--`, so none is part of the script or reads as an option.
 */
export const GIT_IDENTITY_SCRIPT =
  'set -e; while [ "$#" -ge 2 ]; do if [ -n "$2" ]; then git config --global -- "user.$1" "$2"; else git config --global --unset-all -- "user.$1" || [ "$?" -eq 5 ]; fi; shift 2; done';

/**
 * *Set Up Again*'s Git identity, inside the box as its user (B30): each of `changes` sets its key to its value, or
 * removes it for null (no value, as at creation: no entry); a key not in `changes` and the rest of the box's Git
 * configuration stay. The plugin never writes into the home itself once the box has had it. Pure.
 */
export function podmanGitIdentityArgv(
  name: string,
  changes: readonly { key: "name" | "email"; value: string | null }[],
): PodmanArgv {
  return podman([
    "exec",
    `--user=${BOX_USER}`,
    containerName(name),
    "sh",
    "-c",
    GIT_IDENTITY_SCRIPT,
    "sh",
    ...changes.flatMap(({ key, value }) => [key, value ?? ""]),
  ]);
}

/**
 * Gives `paths` to the box user, once, at creation: `podman unshare chown` in the host user's namespace, recursive
 * and never through a link (`-R -P`: no link is followed, a link itself is changed). Pure.
 */
export function podmanChownArgv(paths: readonly string[]): PodmanArgv {
  for (const path of paths) if (!mountable(path)) throw new Error("not a mountable path");
  return podman(["unshare", "chown", "-R", "-P", "-h", BOX_USER_IN_NAMESPACE, "--", ...paths]);
}

/** Removes the box home `home` the box user owns, inside the host user's namespace; `rm` follows no link. Pure. */
export function podmanRemoveHomeArgv(home: string): PodmanArgv {
  if (!mountable(home)) throw new Error("not a mountable path");
  return podman(["unshare", "rm", "-rf", "--", home]);
}

/*
 * Box mode's copy of the proxy's CA (docs/setup.md, "Box mode: built-in boxes"): no box mounts anything in Paseo's
 * home, where the plugin keeps the CA it fetched, and the daemon, the boxes' user, may change all it owns. So a short
 * helper container over the socket, as the host user (uid 0 in it), copies the CA into `proxy-ca/` beside the Podman
 * socket: a folder of the host user's that the box mode starter checks (no data root, group and others may not write
 * it, nor any folder above it). The copy is the host user's, 0644 in a folder 0755, and boxes mount it read-only.
 */

/** The file name of the CA's copy in `caCopyFolder`. */
export const CA_COPY_FILE = "proxy-ca.pem";

/**
 * In box mode, the folder of the CA's copy: `proxy-ca` in the folder of the Podman socket `CONTAINER_HOST` names (as
 * `podmanOwnVariables` takes it), unless that folder is `/`; else null. Pure.
 */
export function caCopyFolder(daemonEnv: NodeJS.ProcessEnv): string | null {
  if (podmanOwnVariables(daemonEnv).length === 0) return null;
  const socketFolder = posix.dirname((daemonEnv.CONTAINER_HOST ?? "").slice("unix://".length));
  return mountable(socketFolder) ? posix.join(socketFolder, "proxy-ca") : null;
}

/**
 * The helper's script: makes the folder `$1` (0755), writes the text `$2` into a file of its own there (`mktemp`: two
 * helpers at once never share one, as `$$` is 1 in every container), 0644, and renames it to the copy, so a box being
 * made never mounts a half-written copy. The text and the folder come only as
 * arguments, never as part of the script.
 */
export const CA_COPY_SCRIPT = `set -e; umask 022; mkdir -p -- "$1"; chmod 755 -- "$1"; t=$(mktemp -- "$1/.${CA_COPY_FILE}.XXXXXX"); printf '%s' "$2" > "$t"; chmod 644 -- "$t"; mv -f -- "$t" "$1/${CA_COPY_FILE}"`;

/**
 * The helper container that writes the CA text `pem` as the copy into `folder` (`caCopyFolder`): removed when done,
 * from the plugin's image, never pulled, without network, as uid 0 (the host user), with only the folder above
 * `folder` mounted, on its own path: the socket's folder, as `proxy-ca/` may not be there yet, so the helper could
 * reach the socket too; it runs only the fixed script. Pure.
 */
export function podmanCaCopyArgv(folder: string, pem: string): PodmanArgv {
  const parent = posix.dirname(folder);
  if (!mountable(folder) || !mountable(parent)) throw new Error("not a mountable path");
  return podman([
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    "--user=0:0",
    "--entrypoint=/bin/sh",
    `--volume=${parent}:${parent}`,
    BOX_IMAGE,
    "-c",
    CA_COPY_SCRIPT,
    "sh",
    folder,
    pem,
  ]);
}

/** Whether the image of this plugin version is there: exit 0 yes, 1 no. Pure. */
export function podmanImageExistsArgv(): PodmanArgv {
  return podman(podmanImageArgv(IMAGE_EXISTS_ARGV));
}

/** Removes the box's container, also a running one. Pure. */
export function podmanRmArgv(name: string): PodmanArgv {
  return podman(["rm", "--force", "--ignore", containerName(name)]);
}

/**
 * The box command's list from Podman's `ps --format json` output: one entry per container, in the box command's form
 * (`docs/setup.md`, "What it prints"), or null for a container that is not a box (no label, or a name that is not
 * `containerName` of it), which the list's check then counts as skipped. Output that is not a JSON array is passed on
 * as it is, so the check refuses it as it would the box command's. Never throws; names no part of the output itself.
 */
export function boxListFromPodman(stdout: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return stdout;
  }
  if (!Array.isArray(parsed)) return stdout;
  return JSON.stringify(parsed.map(boxFromContainer));
}

/** One container as a box entry, or null when it is not a built-in box. */
function boxFromContainer(container: unknown): unknown {
  if (typeof container !== "object" || container === null) return null;
  const { Labels, Names, State, Image } = container as Record<string, unknown>;
  const labels = typeof Labels === "object" && Labels !== null ? (Labels as Record<string, unknown>) : {};
  const name = labels[BOX_LABEL];
  if (typeof name !== "string") return null;
  if (!Array.isArray(Names) || Names.length !== 1 || Names[0] !== containerName(name)) return null;
  return {
    name,
    // Podman writes its states in lower case (`running`, `exited`, `created`); the list's check holds them to its rule.
    state: State,
    imageCurrent: Image === BOX_IMAGE,
    preview: previewOf(labels[PREVIEW_PORT_LABEL]),
    role: null,
    profile: null,
    memory: null,
  };
}

/** The preview of a preview port label: only a port of `PREVIEW_PORTS` written as `podmanRunArgv` writes it, else null. */
function previewOf(label: unknown): string | null {
  if (typeof label !== "string" || !/^[1-9][0-9]{0,4}$/.test(label)) return null;
  return previewAddress(Number(label));
}
