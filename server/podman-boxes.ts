import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { posix } from "node:path";
import type { BoxCommandArgv } from "./box-command";

/*
 * The built-in Podman way: what the box command's argv means when the daemon names no box command, as Podman's argv,
 * and Podman's answer as the box command would give it. One home for how the plugin knows its boxes in Podman: a container carries the label `BOX_LABEL` with the box name and is named `containerName(box)`; only
 * a container with both is a box. `server/box-command.ts` runs `podman` from the daemon's PATH through the one process
 * runner and the program check, without a shell; the list (`server/box-source.ts`) and the actions
 * (`server/box-actions.ts`) do not see which way answered. No profile and memory: the built-in way offers none.
 */

/** The label every built-in box carries, its value the box name. */
export const BOX_LABEL = "paseo-agent-vault.box";

/** The prefix of a built-in box's container name, so a box never acts on a container of the user's own name. */
const CONTAINER_PREFIX = "agent-vault-";

/**
 * The image a built-in box is up to date with. Ticket S5 06 builds it from the plugin's Containerfile and puts the
 * plugin version in its tag; until then no box is up to date.
 */
export const BOX_IMAGE = "localhost/paseo-agent-vault-box:unbuilt";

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

/**
 * Podman's argv for one of the box command's: the list, `stop` or `start` of a box; null for what the built-in way
 * does not offer (the profile list, and the other actions until their tickets build them). Pure.
 */
export function podmanArgv(argv: BoxCommandArgv): readonly string[] | null {
  const [action, name] = argv;
  if (action === "ls") return PODMAN_LIST_ARGV;
  if (argv.length === 2 && (action === "stop" || action === "start")) {
    return Object.freeze([action, containerName(name)]);
  }
  return null;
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
  const name = typeof Labels === "object" && Labels !== null ? (Labels as Record<string, unknown>)[BOX_LABEL] : null;
  if (typeof name !== "string") return null;
  if (!Array.isArray(Names) || Names.length !== 1 || Names[0] !== containerName(name)) return null;
  return {
    name,
    // Podman writes its states in lower case (`running`, `exited`, `created`); the list's check holds them to its rule.
    state: State,
    imageCurrent: Image === BOX_IMAGE,
    // A built-in box's preview port is S5 07's; there is none yet.
    preview: null,
    role: null,
    profile: null,
    memory: null,
  };
}
