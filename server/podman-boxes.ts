import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { posix } from "node:path";
import { z } from "zod";
import {
  fileChangedSchema,
  fileWrittenSchema,
  fileEachSchema,
  fileListSchema,
  filePartSchema,
  fileThereSchema,
  fileTreeSchema,
  fileRefusedSchema,
} from "../shared/box-files";
import { BOX_LANGUAGES, type BoxLanguage } from "../shared/box-languages";
import { BOX_MEMORY, type BoxMemory } from "../shared/box-memory";
import { BOX_USER_IN_NAMESPACE } from "../shared/box-mode-commands";
import { CONTAINER_PREFIX, isFirstPreviewPort, PREVIEWS_MAX, previewPorts } from "../shared/box-record";
import { SNAPSHOT_REFUSALS, snapshotChangesSchema, snapshotId, snapshotSchema } from "../shared/box-snapshots";
import { BOX_NAME_PATTERN, boxSchemaFor, MAX_BOXES, previewAddress, type Box } from "../shared/boxes";
import type { PreviewBase } from "../shared/preview-base";
import { BOX_FILES_SOURCE } from "./box-files-source";
import { BOX_SNAPSHOTS_SOURCE } from "./box-snapshots-source";
import type { SnapshotAsk, SnapshotBounds, SnapshotPlace, SnapshotRequest } from "./box-snapshots.mjs";
import { BOX_IMAGE, BOX_IMAGE_REPOSITORY, boxImageName, layerImageName, OWN_CONTAINERFILE_NAME } from "./box-image";
import type { SeccompProfilePath } from "./box-seccomp";
import { BOX_CA_FILE, PROXY_CA_FILE } from "./ca-file";

/*
 * The built-in boxes in Podman: every argv Podman gets, and Podman's answer in the plugin's own typed form. One home for
 * how the plugin knows its boxes in Podman: a container carries the label `BOX_LABEL` with the box name and is named
 * `containerName(box)`; only a container with both is a box. `server/box-command.ts` runs `podman` from the daemon's
 * PATH through the one process runner and the program check, without a shell, with an argv only this module makes.
 */

/** The label every built-in box carries, its value the box name. */
export const BOX_LABEL = "paseo-agentbox.box";
/** The label with a built-in box's preview port, in decimal, which the box list reports as its preview. */
export const PREVIEW_PORT_LABEL = "paseo-agentbox.preview-port";
/** The label with a box's further preview ports, in decimal with a comma between; only on a box that has some. */
export const MORE_PREVIEW_PORTS_LABEL = "paseo-agentbox.more-preview-ports";

/** The label with the one `podman run` that made a box's container, so a refused run removes only what it made itself. */
export const RUN_LABEL = "paseo-agentbox.run";
/**
 * The label of an image with the languages the owner chose, their names in the fixed order with a comma between
 * (`server/box-languages.ts`). It says what is in the image, never whose the image is: another one built on it, or by
 * hand, carries it too (docs/classes/recognised-by-resemblance.md).
 */
export const LANGUAGES_LABEL = "paseo-agentbox.languages";
/** The label of the plugin's throwaway containers (`hostHelper`, `podmanReadyArgv`), so one never started is found again. */
export const HELPER_LABEL = "paseo-agentbox.helper";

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

/** Where `podman` would lie in each entry of `pathValue`, read from `/`. */
function podmanCandidates(pathValue: string | undefined): string[] {
  return pathValue === undefined ? [] : pathValue.split(":").map((entry) => posix.resolve("/", entry, PODMAN));
}

/** The container name of the box `box` (a name of the box name pattern, so never an option). */
export function containerName(box: string): string {
  return CONTAINER_PREFIX + box;
}

/**
 * The name the old container of the box `box` has while *Set Up Again* starts the new one (B30). With a dot, which no box
 * name holds, so it is never another box's container.
 */
export function asideName(box: string): string {
  return `${containerName(box)}.old`;
}

declare const builtHere: unique symbol;
/** An argv for Podman; only this module makes one, so no other code hands Podman arguments of its own. */
export type PodmanArgv = readonly string[] & { readonly [builtHere]: true };

/** `args`, frozen, as a Podman argv. */
const podman = (args: readonly string[]): PodmanArgv => Object.freeze([...args]) as unknown as PodmanArgv;

/**
 * Whether Podman may start pasta for `argv`, a network that has to outlive the daemon (server/podman-scope.ts): `start`,
 * `restart`, and a `run` with a network. An image build's network ends with the build, which ends with the daemon. Pure.
 */
export function startsNetwork(argv: PodmanArgv): boolean {
  return argv[0] === "start" || argv[0] === "restart" || (argv[0] === "run" && !argv.includes("--network=none"));
}

/** Podman's argv for the box list: every container with the label, also stopped ones, as JSON. */
export const PODMAN_LIST_ARGV: PodmanArgv = podman([
  "ps",
  "--all",
  "--filter",
  `label=${BOX_LABEL}`,
  "--format",
  "json",
]);

/** Stops or starts the box's container (*Stop*, *Start*; *Restart* is both). Pure. */
export function podmanStateArgv(action: "stop" | "start", name: string): PodmanArgv {
  return podman([action, containerName(name)]);
}

/** Asks where the control groups of the running boxes `names` stand, a line each (`boxCgroupsFromPodman`). Pure. */
export function podmanCgroupsArgv(names: readonly string[]): PodmanArgv {
  return podman(["container", "inspect", "--format={{.Name}} {{.State.CgroupPath}}", ...names.map(containerName)]);
}

/** A path below the kernel's folder of control groups that ends at the group Podman made for one container. */
const CGROUP_PATH = /^(?:\/[A-Za-z0-9_][A-Za-z0-9_.@:\\-]*)*\/libpod-(?:payload-)?[0-9a-f]{64}(?:\.scope)?$/;

/**
 * The control group of each box in the output of `podmanCgroupsArgv`, by box name. A box without a group of its own is
 * left out: one that does not run has none, and where Podman can make none, the path is of the group Podman runs in. Pure.
 */
export function boxCgroupsFromPodman(stdout: string): Map<string, string> {
  const groups = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const [container = "", path = "", ...more] = line.trim().split(" ");
    const name = container.startsWith(CONTAINER_PREFIX) ? container.slice(CONTAINER_PREFIX.length) : "";
    if (more.length === 0 && BOX_NAME_PATTERN.test(name) && CGROUP_PATH.test(path)) groups.set(name, path);
  }
  return groups;
}

/** How long the programs in a box have to end by themselves before a forced *Stop* or *Restart* ends them. */
export const PROGRAMS_END_MS = 5_000;

/**
 * Asks every program in a container to end (SIGTERM) and waits until none is left, at most `PROGRAMS_END_MS`. All but
 * the first process and the second, which that one was given to run (`--init`), with all that one started: once the
 * second ends, the container does, and the kernel then kills the others at once, in the middle of what they do. An own
 * image's command may stay and run another (`tini -- sleep infinity`), whose end is its own.
 */
export const END_PROGRAMS_SCRIPT = `const { readdirSync, readFileSync } = require("node:fs");
/** The parent of a process: the second value after its name, which may hold any character. 0 once it is gone. */
const parent = (pid) => {
  try {
    const stat = readFileSync("/proc/" + pid + "/stat", "latin1");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    return 0;
  }
};
const others = () => readdirSync("/proc").map(Number).filter((pid) => {
  if (!(pid > 2) || pid === process.pid) return false;
  let above = parent(pid);
  while (above > 2) above = parent(above);
  return above !== 2;
});
for (const pid of others()) {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Gone meanwhile, or not the box user's.
  }
}
const until = Date.now() + ${PROGRAMS_END_MS};
(function look() {
  if (others().length > 0 && Date.now() < until) setTimeout(look, 50);
})();`;

/** `END_PROGRAMS_SCRIPT` in the box as its user, before a forced *Stop* or *Restart* (B47). Pure. */
export function podmanEndProgramsArgv(name: string): PodmanArgv {
  return podman([
    "exec",
    `--user=${BOX_USER}`,
    "--workdir=/",
    containerName(name),
    "node",
    "--input-type=commonjs",
    "-e",
    END_PROGRAMS_SCRIPT,
  ]);
}

/** Lets the box's paused container go on, as Podman stops none that is paused. Pure. */
export function podmanUnpauseArgv(name: string): PodmanArgv {
  return podman(["unpause", containerName(name)]);
}

/** Freezes the box's container again, one `podmanUnpauseArgv` let go on. Pure. */
export function podmanPauseArgv(name: string): PodmanArgv {
  return podman(["pause", containerName(name)]);
}

/** Lists the processes in the box's running container, each with its pid there and its words (`onlyIdles`). Pure. */
export function podmanProcessesArgv(name: string): PodmanArgv {
  return podman(["top", containerName(name), "pid", "args"]);
}

/**
 * Lists them too, each with its pid there and how long it runs. Nothing in it is a word of the box's, so each line is one
 * program: the words and the names of the other lists may hold line breaks, which Podman prints as they are (`runsBesides`).
 * Pure.
 */
export function podmanTimesArgv(name: string): PodmanArgv {
  return podman(["top", containerName(name), "pid", "etime"]);
}

/**
 * Lists them too, each with its pid there and the name the kernel has of it, but without its words, which may hold secrets
 * (`holdsFrom` in `server/box-programs.ts`). Pure.
 */
export function podmanProgramsArgv(name: string): PodmanArgv {
  return podman(["top", containerName(name), "pid", "comm"]);
}

/**
 * The program that reads what listens in a box, with its words. None holds a space: Podman's list of a box's programs
 * joins the words with spaces, in box mode with one where there were several (`onlyIdles`).
 */
const PORTS_LOOK = [
  "grep",
  "-hs",
  "-e",
  "local_address",
  "-e",
  "[[:space:]]0A[[:space:]]",
  "/proc/net/tcp",
  "/proc/net/tcp6",
];

/**
 * Reads what listens in the box from the kernel's lists of its sockets, as the box's user (`portsFrom` in
 * `server/box-ports.ts`): the lines of those that listen (state `0A`), and each list's head, which tells an empty list
 * from none. Pure.
 */
export function podmanPortsArgv(name: string): PodmanArgv {
  return podman(["exec", `--user=${BOX_USER}`, "--workdir=/", containerName(name), ...PORTS_LOOK]);
}

/** The words of a program the box runs by itself, by those of its first process, `first` (`onlyIdles`). */
function idleBy(first: string): (words: string) => boolean {
  // From its " -- " on, so only whole words given to it count.
  const from = first.indexOf(" -- ");
  const given = from === -1 ? "" : first.slice(from + 3);
  return (words) => words === "sleep infinity" || words === PORTS_LOOK.join(" ") || given.endsWith(` ${words}`);
}

/**
 * Whether the output of `podmanProcessesArgv` names nothing but what a box runs by itself: its first process, the
 * command that one names as given to it (`--init`: `<init> -- <entrypoint> <command>`, of which the node image's
 * entrypoint becomes the command; an own Containerfile may set another), and `sleep infinity`, the image's
 * (`BOX_CONTAINERFILE`). The plugin's own look at what listens there (`podmanPortsArgv`) is nothing either: it ends at
 * once, and an open row in the app starts one every few seconds. False for anything else, also a list that is none or a line
 * of a program's words. Pure.
 */
export function onlyIdles(stdout: string): boolean {
  const [, ...lines] = stdout.trimEnd().split("\n");
  // The words begin with no white space, else a long run of it is read again from each of its characters.
  const entries = lines.map((line) => /^([0-9]+)\s+(\S.*)$/.exec(line.trim()));
  const idle = idleBy(entries.find((entry) => entry?.[1] === "1")?.[2] ?? "");
  return entries.length > 0 && entries.every((entry) => entry !== null && (entry[1] === "1" || idle(entry[2] ?? "")));
}

/**
 * Which of `pids`, those of `podmanTimesArgv`'s list read just before, the output of `podmanProcessesArgv` names as more
 * than what `onlyIdles` takes for the box's own, each once. A program's words may hold line breaks and lines that look like
 * another program's: a line begins one only with a pid of `pids`, and any other belongs to the program before it. Of
 * several beginnings with one pid the harshest counts, so no program hides another. The box's own first two, its first
 * process and that one's command, are the exception: nothing of the box's stands before them, so their first line is
 * theirs. Linear in the output: a program's words may name each pid as often as they have room for. Pure.
 */
export function runsBesides(stdout: string, pids: readonly string[]): string[] {
  if (onlyIdles(stdout)) return [];
  const known = new Map<string, string[][]>(pids.map((pid) => [pid, []]));
  let last: string[] | undefined;
  for (const line of stdout.trimEnd().split("\n").slice(1)) {
    const [, pid = "", words = ""] = /^([0-9]+)(?:\s+([^]*))?$/.exec(line.trim()) ?? [];
    const begun = known.get(pid);
    if (begun === undefined) last?.push(line);
    else begun.push((last = [words]));
  }
  const idle = idleBy(known.get("1")?.[0]?.[0] ?? "");
  return [...known].flatMap(([pid, own], i) => {
    if (pid === "1" || own.length === 0) return [];
    const more = i === 1 ? !idle(own[0]![0]!) : own.some((words) => !idle(words.join("\n")));
    return more ? [pid] : [];
  });
}

/** Whether Podman has a container of the box `name`, or one put aside, also a stopped one: exit 0 yes, 1 no. Pure. */
export function podmanContainerExistsArgv(name: string, which: "box" | "aside" | "snapshots" = "box"): PodmanArgv {
  const container = { box: containerName, aside: asideName, snapshots: snapshotsName }[which];
  return podman(["container", "exists", container(name)]);
}

/**
 * Renames the box's container: `aside` puts it under `asideName`, `back` gives that one the box's own name again. Pure.
 */
export function podmanRenameArgv(name: string, to: "aside" | "back"): PodmanArgv {
  const names = [containerName(name), asideName(name)];
  return podman(["rename", ...(to === "aside" ? names : names.reverse())]);
}

/** Lists the containers with the label of the box `name`, also stopped ones, as JSON (`boxContainers`). Pure. */
export function podmanBoxContainersArgv(name: string): PodmanArgv {
  return podman(["ps", "--all", "--filter", `label=${BOX_LABEL}=${name}`, "--format", "json"]);
}

/**
 * Prints what the box's container mounts, or the one put aside, also a stopped one's, as JSON (`mountsCa`,
 * `mountSources`). Pure.
 */
export function podmanMountsArgv(name: string, which: "box" | "aside" = "box"): PodmanArgv {
  const container = which === "box" ? containerName(name) : asideName(name);
  return podman(["container", "inspect", "--format={{json .Mounts}}", container]);
}

/** Each folder of the host in the output of `podmanMountsArgv`, by its path in the box; null when it is no such list. Pure. */
export function mountSources(stdout: string): Map<string, string> | null {
  const sources = new Map<string, string>();
  const list = jsonArray(stdout);
  for (const mount of list ?? []) {
    const { Source, Destination } = (mount ?? {}) as { Source?: unknown; Destination?: unknown };
    if (typeof Source === "string" && typeof Destination === "string") sources.set(Destination, Source);
  }
  return list === null ? null : sources;
}

/** Prints the working folder of the box's container, also a stopped one's, as JSON (`workdirOf`). Pure. */
export function podmanWorkdirArgv(name: string): PodmanArgv {
  return podman(["container", "inspect", "--format={{json .Config.WorkingDir}}", containerName(name)]);
}

/** The folder in the output of `podmanWorkdirArgv`: the box's project folder (`podmanRunArgv`); null when it is none. Pure. */
export function workdirOf(stdout: string): string | null {
  try {
    const folder: unknown = JSON.parse(stdout);
    return typeof folder === "string" && posix.isAbsolute(folder) ? folder : null;
  } catch {
    return null;
  }
}

/**
 * Whether the output of `podmanMountsArgv` names the proxy's CA: a mount of the file the plugin fetched, or of a copy it
 * made (`CA_FILES`), wherever the box has it. Null when it is no such list. Pure.
 */
export function mountsCa(stdout: string): boolean | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const sources = parsed.map((mount) => (mount as { Source?: unknown } | null)?.Source);
  return sources.some((source) => typeof source === "string" && CA_FILES.has(posix.basename(source)));
}

/** Podman's state (`running`, `exited`, ...) of the box's own container and of the one put aside; null where none is. */
export interface BoxContainers {
  box: string | null;
  aside: string | null;
}

/** The box `name`'s containers in the output of `podmanBoxContainersArgv`; null when it is no such list. Pure. */
export function boxContainers(stdout: string, name: string): BoxContainers | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const state = (called: string): string | null => {
    const found = (parsed as unknown[]).find((container) => namedOnly(container, called)) as { State?: unknown };
    return found === undefined ? null : String(found.State);
  };
  return { box: state(containerName(name)), aside: state(asideName(name)) };
}

/**
 * The first preview port each of those two containers was made with, in the same output, by its label; null where none is, or
 * it has none. Pure.
 */
export function boxPorts(stdout: string, name: string): Record<keyof BoxContainers, number | null> {
  const port = (called: string) => {
    const found = jsonArray(stdout)?.find((container) => namedOnly(container, called));
    return firstPort((found as { Labels?: Record<string, unknown> | null } | undefined)?.Labels?.[PREVIEW_PORT_LABEL]);
  };
  return { box: port(containerName(name)), aside: port(asideName(name)) };
}

/**
 * The id of the image the box `name`'s own container runs from, in the output of `podmanBoxContainersArgv`; null when the
 * box has no container, undefined when it is no such list. Pure.
 */
export function boxImageId(stdout: string, name: string): string | null | undefined {
  const box = jsonArray(stdout)?.find((container) => namedOnly(container, containerName(name)));
  if (box === undefined) return jsonArray(stdout) === null ? undefined : null;
  const id = (box as { ImageID?: unknown }).ImageID;
  return typeof id === "string" && CONTAINER_ID.test(id) ? id : undefined;
}

/** Whether `name` is the one name of `container`, an entry of Podman's list. */
function namedOnly(container: unknown, name: string): boolean {
  const names = (container as { Names?: unknown } | null)?.Names;
  return Array.isArray(names) && names.length === 1 && names[0] === name;
}

/**
 * Builds this plugin version's image (`BOX_IMAGE`) from the Containerfile in the absolute folder `folder`, with fresh
 * layers and a fresh base, so a build again brings current tools; the folder holds only the Containerfile. Without
 * `--layers=false` (`podmanOwnBuildArgv`): with it Podman no longer removes the old base system along with the old image. Pure.
 */
export function podmanBuildArgv(folder: string): PodmanArgv {
  if (!posix.isAbsolute(folder)) throw new Error("not an absolute folder");
  return podman([
    "build",
    "--no-cache",
    "--pull=newer",
    `--file=${posix.join(folder, OWN_CONTAINERFILE_NAME)}`,
    `--tag=${BOX_IMAGE}`,
    folder,
  ]);
}

/*
 * Creating and removing a built-in box (spec S5, "What `agentbox` sets up when creating a box"), as the steps
 * `server/built-in-boxes.ts` runs. Every option is fixed here; from outside come only the box name (of the box name
 * pattern), the folders the plugin chose and checked (`mountable`), and a box's first preview port (`isFirstPreviewPort`).
 */

/** The box user inside the box, and the box's home there (the image's user 1000 is `node`). */
export const BOX_USER = "1000:1000";
export const BOX_HOME = "/home/node";
/** Claude's folder of all its chats in the box, with a folder in it for each working folder (`transcriptsInBox`). */
export const CHATS_FOLDER = `${BOX_HOME}/.claude/projects`;

/**
 * The built-in boxes' network: rootless Podman's pasta, which reaches the outside (Infisical, Git, the providers), with
 * no address of the box mapped to the host. Podman otherwise has pasta map 169.254.1.2 (`host.containers.internal`)
 * to the host's address, where a daemon listening on every address answers (docs/security.md, "Box mode: the boundary
 * between daemon and boxes"); `--map-host-loopback none` also keeps the gateway from mapping to the host's loopback.
 * pasta takes the last value of each, so `containers.conf`'s `pasta_options` does not undo these two (its other
 * options, such as `-T`, still apply). pasta relays every connection from the host's own network, so the host's other
 * addresses stay reachable through it: box mode's network guard on the host closes those (box-mode/net-guard.sh).
 */
export const BOX_NETWORK = "--network=pasta:--map-guest-addr,none,--map-host-loopback,none";

/**
 * Whether Podman's error output of a box's `run` says its pasta refused `BOX_NETWORK` as too old: pasta before the
 * release after 9 April 2025 says "Invalid address to remap to host: none", an older one does not know the option at
 * all: its getopt names the option, in glibc's words, musl's ("unrecognized option: map-guest-addr") or translated,
 * so the option's name is what is searched for (Podman's error holds pasta's output, not its arguments). Only
 * searched, never passed on. Pure.
 */
export function pastaTooOld(stderr: string): boolean {
  return (
    /\bpasta\b/.test(stderr) &&
    /Invalid address to remap to host: none|\bmap-(?:guest-addr|host-loopback)\b/.test(stderr)
  );
}

/**
 * Why Podman refused a box's `run`, where its error output says one of the reasons the plugin knows; else null.
 * `pastaTooOld`: see there. `nameTaken`: a container of the name is there already ("the container name "..." is already
 * in use by ..."). `portTaken`: pasta could not bind the published port ("Failed to bind port 47100 (Address already in
 * use) for option (...)"). The words are Podman 5's and pasta's own (5.4.2), checked with a real Podman in
 * test/box-mode/run-refusal.test.ts. Only searched, never passed on. Pure.
 */
export function runRefusal(stderr: string): "pastaTooOld" | "nameTaken" | "portTaken" | null {
  if (pastaTooOld(stderr)) return "pastaTooOld";
  if (/\bcontainer name "[^"\n]*" is already in use\b/.test(stderr)) return "nameTaken";
  return PORT_TAKEN.test(stderr) ? "portTaken" : null;
}

/** Podman's and pasta's words for a published port that is taken, at a `run` and a `start`; the starter's too (server/own-starter.ts). */
export const PORT_TAKEN = /\bFailed to bind (?:any )?port\b|\baddress already in use\b/i;
/** Where they name a port. It finds each one: `exec` goes on from its last find, so the starter, which wants the first, asks once. */
export const PORT_NAMED = /\bFailed to bind port (\d{1,5})\b/gi;

/**
 * Which of the box's own `ports` pasta says it could not bind, in a `run`'s or `start`'s error output with `runRefusal` "portTaken";
 * the first where it names none of them. Pure.
 */
export function takenPort(stderr: string, ports: readonly number[]): number {
  const named = [...stderr.matchAll(PORT_NAMED)].map((match) => Number(match[1]));
  return named.find((port) => ports.includes(port)) ?? ports[0]!;
}

/** The user namespace of every built-in box, which also decides whose files Podman makes the image's (`podmanReadyArgv`). */
const BOX_USERNS = "--userns=nomap";

/** How many processes a box may have. */
const BOX_PIDS = "4096";

/** The fixed options of every built-in box; nothing from a setting or a name. */
export const BOX_OPTIONS = Object.freeze([
  "--init",
  BOX_NETWORK,
  "--pull=never",
  "--http-proxy=false",
  BOX_USERNS,
  "--user",
  BOX_USER,
  "--cap-drop=all",
  "--security-opt",
  "no-new-privileges",
  "--pids-limit",
  BOX_PIDS,
] as const);

/** A box's memory limit as Podman's option: only one of the numbers that can be chosen (`BOX_MEMORY`). */
function memoryOption(memory: BoxMemory): string[] {
  if (!BOX_MEMORY.includes(memory)) throw new Error("not a memory limit");
  return ["--memory", `${memory}g`];
}

/**
 * Changes the memory limit of the box's running container (invariant B44), without a restart. The swap goes with it, twice
 * the memory with the memory itself in it, as Podman sets it at `run`; and so does the limit of the processes, as Podman
 * before 5.4 otherwise puts back its own. From Podman 4.4 on; an older one refuses it. Pure.
 */
export function podmanMemoryArgv(name: string, memory: BoxMemory): PodmanArgv {
  return podman([
    "update",
    ...memoryOption(memory),
    "--memory-swap",
    `${2 * memory}g`,
    "--pids-limit",
    BOX_PIDS,
    containerName(name),
  ]);
}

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
  /** This one run (`RUN_LABEL`): a UUID no other run has. */
  run: string;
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
   * mode the CA from its copy, the host profile's `caCopyFolder`).
   */
  readOnly: readonly ReadOnlyMount[];
  port: number;
  /** How much memory the box may use, in GB. */
  memory: BoxMemory;
  /** How many preview addresses the box gets, 1 to `PREVIEWS_MAX`: `port`, and what follows from it (`previewPorts`). */
  previews: number;
  /**
   * Whether the box gets its previews: the ports published, `PREVIEW_URL` (with more than one also `PREVIEW_URLS`, all
   * of them with a space between) and the labels the list shows the links by. False
   * for a box whose project rules ask for none (`server/project-rules.ts`); its record keeps the port all the same.
   * Unset: true.
   */
  preview?: boolean;
  /**
   * The base of the box's `PREVIEW_URL` (the host profile's `preview`): an address at which the host itself forwards
   * the port, published only on 127.0.0.1 whatever the base.
   */
  previewBase: PreviewBase;
  /** The box's seccomp profile as `server/box-seccomp.ts` wrote it; every box runs with it (B31). */
  seccomp: SeccompProfilePath;
  /** The image the box starts from: `BOX_IMAGE`, or the own image built on it (`ownImageName`). */
  image: string;
}

/** Podman's argv that creates and starts the box `setup` names, from its image. Pure. */
export function podmanRunArgv(setup: BoxSetup): PodmanArgv {
  const {
    name,
    run,
    project,
    worktrees,
    home,
    readOnly,
    port,
    memory,
    previews,
    preview = true,
    previewBase: base,
    seccomp,
    image,
  } = setup;
  if (!boxImageName(image)) throw new Error("not a box image");
  if (!RUN_ID.test(run)) throw new Error("not a run's id");
  const paths = [
    ...(project === null ? [] : [project]),
    ...(worktrees === null ? [] : [worktrees]),
    home,
    seccomp,
    ...readOnly.flatMap(({ source, target }) => [source, target]),
  ];
  for (const path of paths) if (!mountable(path)) throw new Error("not a mountable path");
  // Throws for a port or a number that is none, also for a box without a preview.
  const ports = previewPorts(port, previews);
  const urls = ports.map((p) => `${base}:${p}`);
  const several = preview && previews > 1;
  return podman([
    "run",
    "--detach",
    `--name=${containerName(name)}`,
    `--label=${BOX_LABEL}=${name}`,
    `--label=${RUN_LABEL}=${run}`,
    ...(preview ? [`--label=${PREVIEW_PORT_LABEL}=${port}`] : []),
    ...(several ? [`--label=${MORE_PREVIEW_PORTS_LABEL}=${ports.slice(1).join(",")}`] : []),
    ...BOX_OPTIONS,
    ...memoryOption(memory),
    "--security-opt",
    `seccomp=${seccomp}`,
    ...(preview ? [...ports.map((p) => `--publish=127.0.0.1:${p}:${p}`), `--env=PREVIEW_URL=${urls[0]}`] : []),
    ...(several ? [`--env=PREVIEW_URLS=${urls.join(" ")}`] : []),
    `--env=HOME=${BOX_HOME}`,
    ...(project === null ? [] : [`--volume=${project}:${project}`]),
    ...(worktrees === null ? [] : [`--volume=${worktrees}:${worktrees}`]),
    `--volume=${home}:${BOX_HOME}`,
    ...readOnly.map(({ source, target }) => `--volume=${source}:${target}:ro`),
    `--workdir=${project ?? BOX_HOME}`,
    image,
  ]);
}

/**
 * The box's own setup, once at creation, inside the box as its user: the rights the daemon user reads the history
 * through (home and `~/.claude` 711, `~/.claude/projects` and the project's transcripts folder 755). The folder comes
 * as an argument, never as part of the script. Claude Code closes `~/.claude/projects` again (mode 700) at each start of
 * its process, since 2.1.327 or 2.1.328, so it does not stay: `podmanOpenChatsArgv` opens it from then on. Pure.
 */
export function podmanRightsArgv(name: string, transcripts: string): PodmanArgv {
  return podman([
    "exec",
    `--user=${BOX_USER}`,
    containerName(name),
    "sh",
    "-c",
    `set -e; mkdir -p -- "$1"; chmod 711 -- ${BOX_HOME} ${BOX_HOME}/.claude; chmod 755 -- ${CHATS_FOLDER} "$1"`,
    "sh",
    transcripts,
  ]);
}

/**
 * Podman's words that open the transcripts folder `transcripts` of the box's `container` for the daemon user's reading:
 * `chmod o+rX` on Claude's folder of all chats (itself only, never what else is in it), on `transcripts` and on all in
 * it, where others may not read it yet. In the box as its user and with `find -P`, never from the host: the box may have
 * put a link anywhere there. The one text of it for the plugin and the own starter, which fills in its own two words. Pure.
 */
export function openChatsWords(container: string, transcripts: string): string[] {
  const closed = ["(", "!", "-perm", "-o=r", "-o", "-type", "d", "!", "-perm", "-o=x", ")"];
  return [
    ...["exec", `--user=${BOX_USER}`, container, "find", "-P", CHATS_FOLDER, transcripts],
    ...["(", "!", "-path", CHATS_FOLDER, "-o", "-prune", ")", ...closed],
    ...["-exec", "chmod", "o+rX", "{}", "+"],
  ];
}

/** `openChatsWords` for the box `name`. Pure. */
export function podmanOpenChatsArgv(name: string, transcripts: string): PodmanArgv {
  return podman(openChatsWords(containerName(name), transcripts));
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

/** The program of `podmanFilesArgv`, which ends by itself `limitMs` after its start: nothing on the host ends it. Pure. */
export const filesProgram = (limitMs: number): string => `${BOX_FILES_SOURCE}
import { spawn } from "node:child_process";
filesInBox({
  limitMs: ${limitMs},
  input: process.stdin,
  end: (line) => process.stdout.write(line, () => process.exit(0)),
  after: setTimeout,
  now: Date.now,
  start: spawn,
  umask: process.umask(),
});`;

/**
 * The Files screen's one command (B43): runs the program `server/box-files.mjs` in the box as its user, never as root,
 * and from `/`, so nothing in the box's folders joins it. Always the same words: what is asked for, with every name in
 * it, goes in on the program's input. Pure.
 */
export function podmanFilesArgv(name: string, limitMs: number): PodmanArgv {
  return podman([
    "exec",
    "--interactive",
    `--user=${BOX_USER}`,
    "--workdir=/",
    containerName(name),
    "node",
    "--input-type=module",
    "-e",
    filesProgram(limitMs),
  ]);
}

/** What that program may answer to each request; `refused` to every one. */
const FILE_ANSWERS = {
  list: fileListSchema,
  part: filePartSchema,
  written: fileWrittenSchema,
  changed: fileChangedSchema,
  each: fileEachSchema,
  tree: fileTreeSchema,
  there: fileThereSchema,
} as const;
export type FileAnswer<K extends keyof typeof FILE_ANSWERS> =
  z.output<(typeof FILE_ANSWERS)[K]> | z.output<typeof fileRefusedSchema>;

/** The answer of the program behind `podmanFilesArgv`, or null when the box printed something else. Pure. */
export function fileAnswer<K extends keyof typeof FILE_ANSWERS>(stdout: string, kind: K): FileAnswer<K> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  const refused = fileRefusedSchema.safeParse(parsed);
  if (refused.success) return refused.data;
  const answer = FILE_ANSWERS[kind].safeParse(parsed);
  return answer.success ? (answer.data as FileAnswer<K>) : null;
}

/**
 * Gives `paths` to the box user, once, at creation: `podman unshare chown` in the host user's namespace, recursive
 * and never through a link (`-R -P`: no link is followed, a link itself is changed). Pure.
 */
export function podmanChownArgv(paths: readonly string[]): PodmanArgv {
  for (const path of paths) if (!mountable(path)) throw new Error("not a mountable path");
  return podman(["unshare", "chown", "-R", "-P", "-h", BOX_USER_IN_NAMESPACE, "--", ...paths]);
}

/**
 * Gives what the box user owns in the project folder `project` back to the host user, who is `0:0` in his namespace, as
 * `podmanChownArgv` gave it. Only that (`--from`): what another user owns there stays theirs, such as the data of a
 * rootless database made since. A `chown` without `--from` refuses it all before it changes anything. Pure.
 */
export function podmanTakeBackArgv(project: string): PodmanArgv {
  if (!mountable(project)) throw new Error("not a mountable path");
  const from = `--from=${BOX_USER_IN_NAMESPACE.split(":")[0]}`;
  return podman(["unshare", "chown", "-R", "-P", "-h", from, "0:0", "--", project]);
}

/**
 * Gives what the host user owns in `paths` his own group. `podmanChownArgv` is refused at a file with a group the
 * namespace doesn't have, as `docker` or a team's, though it is the host user's; its owner may change that. Pure.
 */
export function podmanOwnGroupArgv(paths: readonly string[]): PodmanArgv {
  for (const path of paths) if (!mountable(path)) throw new Error("not a mountable path");
  return podman(["unshare", "chgrp", "-R", "-P", "-h", "0", "--", ...paths]);
}

/**
 * Looks whether anything in the project folder `project` still belongs to the box user: `find` prints the first such
 * entry and ends. Told so and not by the exit of `podmanTakeBackArgv`, which is the same for one that left another
 * user's folder alone and one that changed nothing. Follows no link. Pure.
 */
export function podmanStillOfBoxArgv(project: string): PodmanArgv {
  if (!mountable(project)) throw new Error("not a mountable path");
  return podman(["unshare", "find", "-P", project, "-user", BOX_USER_IN_NAMESPACE.split(":")[0]!, "-print", "-quit"]);
}

/**
 * Whose each of `folders` is as the host user's namespace shows it, a line `uid:gid` each in their order: 0 is the host
 * user, the overflow uid an owner outside the namespace. Fails when it can't look at one. Pure.
 */
export function podmanOwnersArgv(folders: readonly string[]): PodmanArgv {
  for (const folder of folders) if (!mountable(folder)) throw new Error("not a mountable path");
  return podman(["unshare", "stat", "-c", "%u:%g", "--", ...folders]);
}

/** Removes the box home `home` the box user owns, inside the host user's namespace; `rm` follows no link. Pure. */
export function podmanRemoveHomeArgv(home: string): PodmanArgv {
  if (!mountable(home)) throw new Error("not a mountable path");
  return podman(["unshare", "rm", "-rf", "--", home]);
}

/*
 * Box mode's copies of the proxy's CA and of the host's agent rules (docs/setup.md, "Box mode: built-in boxes"): no box
 * mounts anything in Paseo's home, where the plugin keeps the CA it fetched, the daemon, the boxes' user, may change
 * all it owns, and it may not even read the host user's own files. So a short helper container over the socket, as the
 * host user (uid 0 in it), reads a rules file (`podmanOwnReadArgv`) and copies each text into `proxy-ca/` beside the
 * Podman socket: a folder of the host user's that the box mode starter checks (no data root, group and others may not
 * write it, nor any folder above it). Each copy is the host user's, 0644 in a folder 0755, and boxes mount it
 * read-only.
 */

/** The file name of the CA's copy in the host profile's `caCopyFolder`. */
export const CA_COPY_FILE = "proxy-ca.pem";
/** The names of the files a box's CA is mounted from. */
const CA_FILES: ReadonlySet<string> = new Set([PROXY_CA_FILE, CA_COPY_FILE, BOX_CA_FILE]);
/** The file names of the agent rules' copies there (`server/own-files.ts`). */
export const RULES_COPY_FILES = Object.freeze({
  claudeSettings: "claude-managed-settings.json",
  codexRequirements: "codex-requirements.toml",
} as const);
/** A copy's file name: only these, so a copy never lands under a name of its own choosing. */
export type CopyFile = typeof CA_COPY_FILE | (typeof RULES_COPY_FILES)[keyof typeof RULES_COPY_FILES];

/**
 * The helper's script: makes the folder `$1` (0755), writes the text `$2` into a file of its own there (`mktemp`: two
 * helpers at once never share one, as `$$` is 1 in every container), 0644, and renames it to the copy `$3`, so a box
 * being made never mounts a half-written copy. The text, the folder and the name come only as arguments, never as part
 * of the script.
 */
export const COPY_SCRIPT = `set -e; umask 022; mkdir -p -- "$1"; chmod 755 -- "$1"; t=$(mktemp -- "$1/.$3.XXXXXX"); printf '%s' "$2" > "$t"; chmod 644 -- "$t"; mv -f -- "$t" "$1/$3"`;

/**
 * The helper container that writes the text `text` as the copy `file` into `folder` (the host profile's
 * `caCopyFolder`): removed when done, from the plugin's image, never pulled, without network, as uid 0 (the host user),
 * with only the folder above `folder` mounted, on its own path: the socket's folder, as `proxy-ca/` may not be there
 * yet, so the helper could reach the socket too; it runs only the fixed script. Pure.
 */
export function podmanCopyArgv(folder: string, file: CopyFile, text: string): PodmanArgv {
  const parent = posix.dirname(folder);
  if (!mountable(folder) || !mountable(parent)) throw new Error("not a mountable path");
  return hostHelper([`${parent}:${parent}`], COPY_SCRIPT, [folder, text, file]);
}

/** The helper container that writes the CA text `pem` as its copy into `folder` (`podmanCopyArgv`). Pure. */
export function podmanCaCopyArgv(folder: string, pem: string): PodmanArgv {
  return podmanCopyArgv(folder, CA_COPY_FILE, pem);
}

/**
 * The helper container that prints the host user's file `file` (box mode: the daemon may not read it), at most
 * `maxBytes` and one byte more, so a larger file shows as one: removed when done, from the plugin's image, never
 * pulled, without network, as uid 0 (the host user), with only that one file mounted, read-only, on its own path; it
 * runs only the fixed script, the path an argument. Pure.
 */
export function podmanOwnReadArgv(file: string, maxBytes: number): PodmanArgv {
  if (!mountable(file)) throw new Error("not a mountable path");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("not a size");
  return hostHelper([`${file}:${file}:ro`], `head -c ${maxBytes + 1} -- "$1"`, [file]);
}

/**
 * Podman's build of the layer `image` (`ownImageName`, `languagesImageName`) from the Containerfile in `folder`, on the image `base`
 * (`--build-arg=BOX_IMAGE`; this plugin version's unless said), with the options of the plugin's own build
 * (`podmanBuildArgv`) but for the pull, which takes an image that is here as it is, and `--layers=false`, so that
 * neither a build that fails nor one of several stages leaves images without a name. Pure.
 */
export function podmanOwnBuildArgv(folder: string, image: string, base: string = BOX_IMAGE): PodmanArgv {
  if (!mountable(folder)) throw new Error("not a mountable path");
  if (!layerImageName(image)) throw new Error("not an own image");
  if (base === image || !boxImageName(base)) throw new Error("not a base");
  // `--pull=missing`: the base is an image of the plugin's, which lies only here; no registry is asked for it.
  return podman([
    "build",
    "--no-cache",
    "--layers=false",
    "--pull=missing",
    `--file=${posix.join(folder, OWN_CONTAINERFILE_NAME)}`,
    `--build-arg=BOX_IMAGE=${base}`,
    `--tag=${image}`,
    folder,
  ]);
}

/*
 * Box mode's copy of a box's project rules (`server/project-rules.ts`): the daemon may not read the admin's folder, so
 * one helper container as the host user checks the box's subfolder and lists it (`PROJECT_RULES_READ_SCRIPT`); once
 * the plugin has taken the list, another copies it into a fresh folder of its own beside the CA's copy
 * (`PROJECT_RULES_COPY_SCRIPT`), which the box mounts read-only. Each copy has a name of its own, so a running box
 * keeps the copy it mounted; once a box runs on its new copy, a third helper removes the box's other copies
 * (`PROJECT_RULES_PRUNE_SCRIPT`).
 */

/** The folder of the project rules' copies in the host profile's `caCopyFolder`. */
export const PROJECT_RULES_COPY_FOLDER = "project-rules";

/**
 * The read helper's script: `$1/$2` is the box's subfolder, `$3` the most entries, `$4` the most bytes of its files,
 * `$5` the most bytes of its settings. Exit 17 when the host user cannot read the folder, the subfolder or anything in
 * it whole (it would hide a box's rules), 10 when there is no subfolder; 11 to 16 when it is no folder reached without
 * a link, holds something that is neither a file nor a folder, something of an owner other than the host user and root
 * (the box's user is neither), something group or others may write, more entries or more bytes. Else it prints one line
 * per entry in the subfolder (`file <name>` or `folder <name>`), a line `.`, and the text of `managed-settings.json`
 * when that is a file (one byte over `$5` at most). The paths and the bounds come only as arguments.
 */
export const PROJECT_RULES_READ_SCRIPT = [
  `[ -r "$1" ] && [ -x "$1" ] || exit 17`,
  `s="$1/$2"`,
  `if [ ! -e "$s" ] && [ ! -L "$s" ]; then exit 10; fi`,
  `if [ -L "$s" ] || [ ! -d "$s" ]; then exit 11; fi`,
  `u=$(find "$s" \\( ! -readable -o \\( -type d ! -executable \\) \\) -print -quit 2>/dev/null) && [ -z "$u" ] || exit 17`,
  `f=$(find "$s" ! -type f ! -type d -print -quit) || exit 17`,
  `[ -z "$f" ] || exit 12`,
  `o=$(cat /proc/sys/kernel/overflowuid 2>/dev/null || echo 65534)`,
  `f=$(find "$s" ! -uid "$(id -u)" ! -uid "$o" -print -quit) || exit 17`,
  `[ -z "$f" ] || exit 13`,
  `f=$(find "$s" -perm /022 -print -quit) || exit 17`,
  `[ -z "$f" ] || exit 14`,
  `[ "$(find "$s" | wc -l)" -le "$3" ] || exit 15`,
  `[ "$(find "$s" -type f -printf '%s\\n' | awk '{t+=$1} END {print t+0}')" -le "$4" ] || exit 16`,
  `for e in "$s"/* "$s"/.[!.]* "$s"/..?*; do if [ -d "$e" ]; then echo "folder \${e##*/}"; elif [ -e "$e" ]; then echo "file \${e##*/}"; fi; done`,
  `echo .`,
  `if [ -f "$s/managed-settings.json" ]; then head -c "$((\$5 + 1))" -- "$s/managed-settings.json"; fi`,
].join("\n");

/**
 * The copy helper's script: copies the subfolder `$1/$2` into a fresh folder `$3/$2.XXXXXX` (folders 755, files
 * readable by all and executable as they were, nobody but the host user may write) and prints the fresh folder's
 * name.
 */
export const PROJECT_RULES_COPY_SCRIPT = [
  `set -e`,
  `umask 022`,
  `mkdir -p -- "$3"`,
  `chmod 755 -- "$3"`,
  `t=$(mktemp -d -- "$3/$2.XXXXXX")`,
  `cp -R -- "$1/$2/." "$t/"`,
  `chmod -R a+rX,go-w -- "$t"`,
  `printf '%s' "\${t##*/}"`,
].join("\n");

/** The prune helper's script: removes every copy `$1/$2.*` of the box `$2` but `$1/$3` (with `$3` empty, every one). */
export const PROJECT_RULES_PRUNE_SCRIPT = `for o in "$1/$2".*; do [ "$o" = "$1/$3" ] || [ ! -e "$o" ] || rm -rf -- "$o"; done`;

/** A helper container as the host user, from the plugin's image, without network, running `script` with `args`. */
function hostHelper(volumes: readonly string[], script: string, args: readonly string[]): PodmanArgv {
  return podman([
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    `--label=${HELPER_LABEL}`,
    "--user=0:0",
    "--entrypoint=/bin/sh",
    ...volumes.map((volume) => `--volume=${volume}`),
    BOX_IMAGE,
    "-c",
    script,
    "sh",
    ...args,
  ]);
}

/** The read helper for the box `box`'s subfolder of the admin's folder `root`, mounted read-only. Pure. */
export function podmanProjectRulesReadArgv(
  root: string,
  box: string,
  bounds: { entries: number; bytes: number; settingsBytes: number },
): PodmanArgv {
  if (!mountable(root)) throw new Error("not a mountable path");
  if (!BOX_NAME_PATTERN.test(box)) throw new Error("not a box name");
  return hostHelper([`${root}:${root}:ro`], PROJECT_RULES_READ_SCRIPT, [
    root,
    box,
    String(bounds.entries),
    String(bounds.bytes),
    String(bounds.settingsBytes),
  ]);
}

/**
 * The copy helper for the box `box`'s subfolder of `root` into `PROJECT_RULES_COPY_FOLDER` in `folder` (the host
 * profile's `caCopyFolder`): `root` read-only, and the folder above `folder` as `podmanCopyArgv` mounts it. Pure.
 */
export function podmanProjectRulesCopyArgv(root: string, box: string, folder: string): PodmanArgv {
  const parent = posix.dirname(folder);
  if (!mountable(root) || !mountable(folder) || !mountable(parent)) throw new Error("not a mountable path");
  if (!BOX_NAME_PATTERN.test(box)) throw new Error("not a box name");
  return hostHelper([`${root}:${root}:ro`, `${parent}:${parent}`], PROJECT_RULES_COPY_SCRIPT, [
    root,
    box,
    posix.join(folder, PROJECT_RULES_COPY_FOLDER),
  ]);
}

/**
 * The prune helper for the box `box`'s copies in `PROJECT_RULES_COPY_FOLDER` in `folder`, keeping only `keep` (a name
 * the copy helper printed), or none for null; the folder above `folder` mounted as `podmanCopyArgv` mounts it. Pure.
 */
export function podmanProjectRulesPruneArgv(box: string, folder: string, keep: string | null): PodmanArgv {
  const parent = posix.dirname(folder);
  if (!mountable(folder) || !mountable(parent)) throw new Error("not a mountable path");
  if (!BOX_NAME_PATTERN.test(box)) throw new Error("not a box name");
  if (keep !== null && !projectRulesCopyName(box, keep)) throw new Error("not a copy of the box");
  return hostHelper([`${parent}:${parent}`], PROJECT_RULES_PRUNE_SCRIPT, [
    posix.join(folder, PROJECT_RULES_COPY_FOLDER),
    box,
    keep ?? "",
  ]);
}

/** Whether `name` is a copy's name of the box `box` as the copy helper makes it: `<box>.` and six letters or digits. */
export function projectRulesCopyName(box: string, name: string): boolean {
  return name.startsWith(`${box}.`) && /^[A-Za-z0-9]{6}$/.test(name.slice(box.length + 1));
}

/** Whether the image `image` (this plugin version's, else an own one) is there: exit 0 yes, 1 no. Pure. */
export function podmanImageExistsArgv(image: string = BOX_IMAGE): PodmanArgv {
  if (!boxImageName(image)) throw new Error("not a box image");
  return podman(["image", "exists", image]);
}

/** Lists the images with a name of the plugin's, of any version, as JSON: ids, names and when each was built. Pure. */
export function podmanBoxImagesArgv(): PodmanArgv {
  return podman(["images", `--filter=reference=${BOX_IMAGE_REPOSITORY}*:*`, "--format=json"]);
}

/** Lists every image, also those without a name and those others are built on, as JSON. Pure. */
export function podmanAllImagesArgv(): PodmanArgv {
  return podman(["images", "--all", "--format=json"]);
}

/** Lists every container, also a stopped one or one that is no box, as JSON: each entry names its image's id. Pure. */
export function podmanUsedImagesArgv(): PodmanArgv {
  return podman(["ps", "--all", "--format=json"]);
}

/** Lists the plugin's throwaway containers (`HELPER_LABEL`), also those that do not run, as JSON. Pure. */
export function podmanHelpersArgv(): PodmanArgv {
  return podman(["ps", "--all", "--filter", `label=${HELPER_LABEL}`, "--format=json"]);
}

/**
 * The ids of the containers in the output of `podmanHelpersArgv` that do not run and were made before `before` (ms since
 * 1970); one whose entry does not say so is left out. Pure.
 */
export function leftHelpers(stdout: string, before: number): string[] {
  return (jsonArray(stdout) ?? []).flatMap((entry) => {
    const { Id, State, Created } = (entry ?? {}) as Record<string, unknown>;
    const idle = State === "created" || State === "initialized" || State === "exited";
    const old = typeof Created === "number" && Created * 1000 < before;
    return typeof Id === "string" && CONTAINER_ID.test(Id) && idle && old ? [Id] : [];
  });
}

/** Removes the container `id`. Without `--force`, so Podman refuses while it runs. Pure. */
export function podmanRemoveHelperArgv(id: string): PodmanArgv {
  if (!CONTAINER_ID.test(id)) throw new Error("not a container's id");
  return podman(["rm", id]);
}

/** An image as Podman lists it. */
export interface HostImage {
  id: string;
  names: readonly string[];
  /** When it was built, in ms since 1970; null when Podman does not say. */
  createdAt: number | null;
  /**
   * The languages in it by its label (`LANGUAGES_LABEL`), in the fixed order: none without that label, also without any;
   * null when Podman does not say which labels it has.
   */
  languages: readonly BoxLanguage[] | null;
}

/** `HostImage.languages` by an entry's `Labels`: Podman writes null for an image without any, and that is an answer. */
function languagesOf(labels: unknown): readonly BoxLanguage[] | null {
  if (labels === null) return [];
  if (typeof labels !== "object" || Array.isArray(labels)) return null;
  const said = (labels as Record<string, unknown>)[LANGUAGES_LABEL];
  const names = typeof said === "string" ? said.split(",") : [];
  return BOX_LANGUAGES.filter((language) => names.includes(language));
}

/** The images in the output of `podmanBoxImagesArgv` or `podmanAllImagesArgv`; null when it is no such list. Pure. */
export function hostImages(stdout: string): HostImage[] | null {
  const entries = jsonArray(stdout);
  if (entries === null) return null;
  const images: HostImage[] = [];
  for (const entry of entries) {
    const { Id, Names, Created, Labels } = (entry ?? {}) as Record<string, unknown>;
    const names = Names ?? [];
    if (typeof Id !== "string" || !CONTAINER_ID.test(Id) || !Array.isArray(names)) return null;
    images.push({
      id: Id,
      names: names.map(String),
      createdAt: typeof Created === "number" ? Created * 1000 : null,
      languages: languagesOf(Labels),
    });
  }
  return images;
}

/** The ids of the images in the output of `podmanUsedImagesArgv`; null when it is no such list. Pure. */
export function usedImages(stdout: string): Set<string> | null {
  const ids = jsonArray(stdout)?.map((entry) => (entry as { ImageID?: unknown } | null)?.ImageID) ?? null;
  // One that is not told may be any image: then none is known to be unused.
  return ids === null || !ids.every((id) => typeof id === "string") ? null : new Set(ids);
}

function jsonArray(stdout: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? (parsed as unknown[]) : null;
  } catch {
    return null;
  }
}

/**
 * Removes the image `id`, and the ones without a name it alone was built on. Without `--force`, so Podman refuses while
 * a container uses it. Pure.
 */
export function podmanRemoveImageArgv(id: string): PodmanArgv {
  if (!CONTAINER_ID.test(id)) throw new Error("not an image's id");
  return podman(["rmi", id]);
}

/**
 * A throwaway container of `image` in a box's user namespace that only ends: the first one of an image has Podman
 * rewrite the owners of all its files (`storage-chown-by-maps`, some GB), which it keeps for every box after it. With
 * the helpers' label, so one that Podman made after its call had ended goes with them. Pure.
 */
export function podmanReadyArgv(image: string): PodmanArgv {
  if (!boxImageName(image)) throw new Error("not a box image");
  return podman([
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    "--http-proxy=false",
    `--label=${HELPER_LABEL}`,
    BOX_USERNS,
    `--user=${BOX_USER}`,
    "--cap-drop=all",
    "--entrypoint=/bin/true",
    image,
  ]);
}

/**
 * The snapshots of a box (B46): a Podman volume of the box's own holds them, and a throwaway container of the box's own
 * image, with that volume and the box's folders and nothing else, takes them and brings them back
 * (server/box-snapshots.mjs). Both have this name, with a dot, which no box name holds; so Podman itself lets only one
 * such container of a box run at a time, also over the daemon's restarts.
 */
export function snapshotsName(box: string): string {
  return `${containerName(box)}.snapshots`;
}

/** The folders a box's snapshots are of, as the plugin checked them for a mount (`BuiltInBoxes.snapshotFolders`). */
export interface SnapshotFolders {
  project: string;
  /** Null while there is none the box may mount. */
  worktrees: string | null;
  home: string;
}
/** Where they are in the container; the chats are Claude's and Codex's folders in the home. */
const SNAPSHOT_PLACES = { project: "/box/project", worktrees: "/box/worktrees", home: "/box/home" } as const;
const SNAPSHOT_CHATS = [".claude/projects", ".codex/sessions"] as const;

/** The program of `podmanSnapshotsArgv`: one request, its argument, and one answer. */
export const SNAPSHOTS_PROGRAM = `${BOX_SNAPSHOTS_SOURCE}
import { spawnSync } from "node:child_process";
import { statfsSync } from "node:fs";
import { setPriority } from "node:os";
// Agents at work come first.
setPriority(19);
const store = "/snapshots";
const free = () => {
  const { bavail, bsize } = statfsSync(store);
  return bavail * bsize;
};
const sync = () => void spawnSync("sync", ["-f", store]);
process.stdout.write(JSON.stringify(boxSnapshots(JSON.parse(process.argv[1]), { store, now: Date.now, free, sync })));
`;

/**
 * The throwaway container that does `ask` within `bounds` with the snapshots of the box `box`: from the image id `image`,
 * the box's own, as the box's user in the box's user namespace, without network, rights or a writable file system. The
 * folders are mounted as the box mounts them, and read-only for all but bringing one back. Its output, which holds
 * names of the box's files, stays out of the host's journal. Pure.
 */
export function podmanSnapshotsArgv(
  box: string,
  image: string,
  folders: SnapshotFolders,
  ask: SnapshotAsk,
  bounds: SnapshotBounds,
): PodmanArgv {
  if (!BOX_NAME_PATTERN.test(box)) throw new Error("not a box name");
  if (!CONTAINER_ID.test(image)) throw new Error("not an image's id");
  const { project, worktrees, home } = folders;
  const mounts = [
    [project, SNAPSHOT_PLACES.project],
    ...(worktrees === null ? [] : [[worktrees, SNAPSHOT_PLACES.worktrees] as const]),
    [home, SNAPSHOT_PLACES.home],
  ] as const;
  for (const [source] of mounts) if (!mountable(source)) throw new Error("not a mountable path");
  const places: SnapshotPlace[] = [
    { place: "project", at: SNAPSHOT_PLACES.project },
    ...(worktrees === null ? [] : [{ place: "worktrees" as const, at: SNAPSHOT_PLACES.worktrees }]),
    { place: "chats", at: SNAPSHOT_PLACES.home, only: SNAPSHOT_CHATS },
  ];
  // What only looks into the store gets no folder at all.
  const mounted = ask.does === "read" || ask.does === "remove" ? [] : mounts;
  return podman([
    "run",
    "--rm",
    `--name=${snapshotsName(box)}`,
    `--label=${HELPER_LABEL}`,
    "--pull=never",
    "--network=none",
    "--http-proxy=false",
    BOX_USERNS,
    `--user=${BOX_USER}`,
    "--cap-drop=all",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--log-driver=none",
    "--memory=1g",
    "--pids-limit=64",
    "--env=NODE_OPTIONS=",
    `--volume=${snapshotsName(box)}:/snapshots`,
    ...mounted.map(([source, target]) => `--volume=${source}:${target}${ask.does === "restore" ? "" : ":ro"}`),
    "--workdir=/",
    "--entrypoint=node",
    image,
    "--max-old-space-size=768",
    "--input-type=module",
    "-e",
    SNAPSHOTS_PROGRAM,
    JSON.stringify({ ...ask, ...bounds, of: ofProject(project), places } satisfies SnapshotRequest),
  ]);
}

/** The project folder `path` as the snapshots name it, which no program in the box has to read. */
const ofProject = (path: string): string => createHash("sha256").update(path).digest("hex");

/** Removes that container when it does not run: one Podman could not remove at its end. Pure. */
export function podmanRmSnapshotsArgv(box: string, force = false): PodmanArgv {
  return podman(["rm", ...(force ? ["--force", "--ignore"] : []), snapshotsName(box)]);
}

/** Removes the box's snapshots, all of them; Podman refuses while a container is at them. Pure. */
export function podmanDropSnapshotsArgv(box: string): PodmanArgv {
  return podman(["volume", "rm", snapshotsName(box)]);
}
/** How `podman volume rm` ends when there is no such volume. */
export const NO_SUCH_VOLUME = 1;

const total = z.number().int().nonnegative();
const store = { shots: z.array(snapshotSchema), used: total };
const snapshotsAnswerSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(false), why: z.enum(SNAPSHOT_REFUSALS), code: z.string().max(40).default(""), ...store }),
  z.object({
    ok: z.literal(true),
    /** Of `take`: the new one; the one it would have been the same as; the newest, too young for another. */
    taken: snapshotId.optional(),
    same: snapshotId.optional(),
    young: snapshotId.optional(),
    /** Of `compare`. */
    groups: z.array(snapshotChangesSchema).optional(),
    /** Of `restore`: the one from right before, and what was done. */
    saved: snapshotId.optional(),
    done: snapshotChangesSchema.omit({ name: true }).optional(),
    ...store,
  }),
]);
export type SnapshotsRun = z.output<typeof snapshotsAnswerSchema>;

/** What the program behind `podmanSnapshotsArgv` answered; null when its output is no such answer. Pure. */
export function snapshotsRun(stdout: string): SnapshotsRun | null {
  try {
    return snapshotsAnswerSchema.safeParse(JSON.parse(stdout)).data ?? null;
  } catch {
    return null;
  }
}

/** Podman's own account of how it runs (the setup checklist's Podman line): rootless or not, and its version. */
export const PODMAN_INFO_ARGV: PodmanArgv = podman(["info", "--format", "json"]);

/**
 * `host.security.rootless` and `version.Version` of `podman info --format json`'s output; null when the output is not
 * such JSON. Pure.
 */
export function podmanInfo(stdout: string): { rootless: boolean; version: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  const info = parsed as { host?: { security?: { rootless?: unknown } }; version?: { Version?: unknown } } | null;
  const rootless = info?.host?.security?.rootless;
  const version = info?.version?.Version;
  return typeof rootless === "boolean" && typeof version === "string" ? { rootless, version } : null;
}

/** Removes the box's container `box`, the one put `aside`, or `both`; also a running one. Pure. */
export function podmanRmArgv(name: string, which: "box" | "aside" | "both"): PodmanArgv {
  return podman([
    "rm",
    "--force",
    "--ignore",
    ...(which === "aside" ? [] : [containerName(name)]),
    ...(which === "box" ? [] : [asideName(name)]),
  ]);
}

const RUN_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CONTAINER_ID = /^[0-9a-f]{64}$/;

/** The note of a creation's run (`RUN_FILE`): its id, and the first preview port people know of the box, null before one ran. */
export interface RunNote {
  run: string;
  port: number | null;
}

/** `note` as its file holds it. Pure. */
export function runNoteText({ run, port }: RunNote): string {
  return port === null ? run : `${run} ${port}`;
}

/** The note in the text of its file, null when it is none; one of an earlier version names no port. Pure. */
export function parseRunNote(text: string): RunNote | null {
  const [run = "", port] = text.trim().split(" ");
  return RUN_ID.test(run) ? { run, port: firstPort(port) } : null;
}

/** Podman's argv that prints the full id of the container the run `run` made, also a stopped one. Pure. */
export function podmanMadeByArgv(run: string): PodmanArgv {
  if (!RUN_ID.test(run)) throw new Error("not a run's id");
  return podman(["ps", "--all", "--quiet", "--no-trunc", "--filter", `label=${RUN_LABEL}=${run}`]);
}

/** Removes the one container `podmanMadeByArgv`'s output `ids` names; null when it names none. Pure. */
export function podmanRmMadeArgv(ids: string): PodmanArgv | null {
  const id = ids.trim();
  return CONTAINER_ID.test(id) ? podman(["rm", "--force", "--ignore", id]) : null;
}

/** Why Podman's list gives no boxes; never names any part of the output. */
export type ListRefusal = "output is not valid JSON" | "output is not a JSON array";

/** The box list as the boxes answer holds it, or why there is none. */
export type BoxList =
  { ok: true; boxes: Box[]; skipped: number; caMissing: string[] } | { ok: false; reason: ListRefusal };

/**
 * The box list from Podman's `ps --format json` output, checked by `boxSchemaFor(base)`: a container that is not a box
 * (no label, or a name that is not `containerName` of it) or whose entry the check does not take is skipped and
 * counted; so are all entries of a name that more than one valid entry claims (which of them is right is not guessed),
 * and every entry past the first `MAX_BOXES`. Kept plus skipped is the number of containers but for those *Set Up Again*
 * put aside (`asideName`), which are neither. Output that is not a JSON
 * array gives no list. Never throws; names no part of the output itself. `image` is the id of the image boxes
 * start from now (`BoxImage.currentId`), null when no box is up to date, or undefined while that is not known: then none is
 * called out of date. A box's previews are its ports' addresses at `base` (the host profile's `preview`). `caMissing`
 * names the boxes that mount nothing at `ca`, the path launches name for the proxy's CA; none without such a path.
 */
export function boxListFromPodman(
  stdout: string,
  base: PreviewBase,
  image: string | null | undefined,
  ca: string | null = null,
): BoxList {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "output is not valid JSON" };
  }
  if (!Array.isArray(parsed)) return { ok: false, reason: "output is not a JSON array" };
  const schema = boxSchemaFor(base);
  const valid: Box[] = [];
  const withoutCa = new Set<string>();
  const containers = (parsed as unknown[]).filter((container) => !putAside(container));
  for (const container of containers) {
    const entry = schema.safeParse(boxFromContainer(container, base, image));
    if (!entry.success) continue;
    valid.push(entry.data);
    if (ca !== null && !mountsAt(container, ca)) withoutCa.add(entry.data.name);
  }
  const claims = new Map<string, number>();
  for (const box of valid) claims.set(box.name, (claims.get(box.name) ?? 0) + 1);
  const boxes = valid.filter((box) => claims.get(box.name) === 1).slice(0, MAX_BOXES);
  const caMissing = boxes.map(({ name }) => name).filter((name) => withoutCa.has(name));
  return { ok: true, boxes, skipped: containers.length - boxes.length, caMissing };
}

/** Whether `container` mounts something at `path`; also where the list doesn't say what it mounts, so none is accused. */
function mountsAt(container: unknown, path: string): boolean {
  const mounts = (container as { Mounts?: unknown } | null)?.Mounts;
  return !Array.isArray(mounts) || mounts.includes(path);
}

/** Whether `container` is a box's old one, put aside by *Set Up Again* (`asideName`). */
function putAside(container: unknown): boolean {
  const name = (container as { Labels?: Record<string, unknown> | null } | null)?.Labels?.[BOX_LABEL];
  return typeof name === "string" && BOX_NAME_PATTERN.test(name) && namedOnly(container, asideName(name));
}

/**
 * One container as a box entry, or null when it is not a built-in box; up to date when it runs from the image
 * `image`, the id of the one boxes start from now, or while that is not known (undefined): the name alone would also
 * fit a box from before the last build.
 */
function boxFromContainer(container: unknown, base: PreviewBase, image: string | null | undefined): unknown {
  if (typeof container !== "object" || container === null) return null;
  const { Labels, State, ImageID } = container as Record<string, unknown>;
  const labels = typeof Labels === "object" && Labels !== null ? (Labels as Record<string, unknown>) : {};
  const name = labels[BOX_LABEL];
  if (typeof name !== "string") return null;
  if (!namedOnly(container, containerName(name))) return null;
  const previews = previewsOfLabels(labels[PREVIEW_PORT_LABEL], labels[MORE_PREVIEW_PORTS_LABEL], base);
  return {
    name,
    // Podman writes its states in lower case (`running`, `exited`, `created`); the list's check holds them to its rule.
    state: State,
    imageCurrent: image === undefined || (image !== null && ImageID === image),
    preview: previews[0] ?? null,
    ...(previews.length > 1 ? { morePreviews: previews.slice(1) } : {}),
  };
}

/**
 * The previews of a box's port labels, only as `podmanRunArgv` writes them: `port` a box's first port, else none;
 * `more` the further ones that follow from it, else only the first.
 */
function previewsOfLabels(port: unknown, more: unknown, base: PreviewBase): string[] {
  const first = firstPort(port);
  if (first === null) return [];
  const all = previewPorts(first, PREVIEWS_MAX);
  const count = typeof more === "string" ? more.split(",").length + 1 : 1;
  const ports = more === all.slice(1, count).join(",") ? all.slice(0, count) : [first];
  return ports.map((p) => previewAddress(base, p)!);
}

/** A box's first preview port in plain decimal, as a label or a note has it; null for anything else. */
function firstPort(text: unknown): number | null {
  if (typeof text !== "string" || !/^[1-9][0-9]{0,4}$/.test(text)) return null;
  return isFirstPreviewPort(Number(text)) ? Number(text) : null;
}
