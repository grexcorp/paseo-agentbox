import { constants } from "node:fs";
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
  if (pathValue === undefined) return false;
  for (const entry of pathValue.split(":")) {
    const candidate = posix.resolve("/", entry, PODMAN);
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
 * The variables of the daemon's environment the built-in way passes to Podman beside the box command's: in box mode
 * `CONTAINER_HOST`, when it is `unix://` with an absolute path; else none, so Podman never talks to another service.
 * Pure.
 */
export function podmanOwnVariables(daemonEnv: NodeJS.ProcessEnv): readonly string[] {
  if (boxHomesFolder(daemonEnv) === null) return [];
  const host = daemonEnv.CONTAINER_HOST ?? "";
  return host.startsWith("unix://") && mountable(host.slice("unix://".length)) ? ["CONTAINER_HOST"] : [];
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

/** What a new box mounts and publishes; every path passed `mountable`. */
export interface BoxSetup {
  name: string;
  /** The project folder, mounted on itself: the box's mount point is the folder, never one above it. */
  project: string;
  /** The box's home on the host, mounted as `BOX_HOME`. */
  home: string;
  /** Read-only on the same path: Paseo's uploads folder and the proxy's CA, those there are. */
  readOnly: readonly string[];
  port: number;
  /** The box's seccomp profile as `server/box-seccomp.ts` wrote it; every box runs with it (B31). */
  seccomp: SeccompProfilePath;
}

/** Podman's argv that creates and starts the box `setup` names, from `BOX_IMAGE`. Pure. */
export function podmanRunArgv(setup: BoxSetup): PodmanArgv {
  const { name, project, home, readOnly, port, seccomp } = setup;
  for (const path of [project, home, seccomp, ...readOnly])
    if (!mountable(path)) throw new Error("not a mountable path");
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
    `--volume=${project}:${project}`,
    `--volume=${home}:${BOX_HOME}`,
    ...readOnly.map((path) => `--volume=${path}:${path}:ro`),
    `--workdir=${project}`,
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
