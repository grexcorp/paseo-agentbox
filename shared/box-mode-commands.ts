import { withoutTrailing } from "./outside-text";
import { BOX_MODE_BOX_HOMES_VAR, BOX_MODE_LIB, BOX_MODE_ROOTS_VAR, SERVICE_NAME } from "./setup-checklist";

/*
 * The commands of box mode's guide (docs/setup.md, "Box mode: set up from the app"), which the user copies and runs in a
 * terminal of their own: the app never runs them. In box mode they are fixed words alone, as the daemon runs as the
 * boxes' user then. Outside it they also hold folders and the name of Paseo's service, only of characters that mean
 * nothing to a shell (`plainFolder`, `SERVICE_NAME`): the rule box-mode/setup.sh has for them. A command is never made
 * of anything else; each maker throws then (invariant BM44).
 */

/** The boxes' user in the host user's namespace, who owns the folders box mode's boxes mount. */
const BOXES_USER = "1001:1001";

/** The drop-in of Paseo's service that names the folders. */
export const BOX_MODE_DROP_IN = "agentbox-box-mode.conf";

/** `path` without a slash at its end. */
export const folderOf = (path: string) => (path === "/" ? path : withoutTrailing(path, "/"));

/** Whether box-mode/setup.sh takes `path` as a folder, written in its shortest form: so it needs no quotes in a shell. */
export function plainFolder(path: string): boolean {
  if (!/^(?:\/[A-Za-z0-9._@+-]+)+$/.test(path)) return false;
  return !path.split("/").some((part) => part === "." || part === "..");
}

/** Whether `path` is `folder` or lies in it. */
export const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** The folders that are never a box's: the user's home and Paseo's own. */
export interface OwnFolders {
  home: string;
  paseoHome: string;
}

/** The most folders the daemon names to the guide. */
export const MAX_PLACE_ROOTS = 50;

/** What the daemon knows of the guide's folders and service, each null where it has none a command can name. */
export interface BoxModePlace {
  /** The systemd user service that runs Paseo. */
  unit: string | null;
  home: string | null;
  paseoHome: string | null;
  /** The folders Paseo's service names, and the worktrees folder of Paseo's config. */
  roots: string[];
  boxHomes: string | null;
  worktrees: string | null;
  /** What is left to take back while box mode is not set up. */
  left: {
    /** The network guard's program, which ends it. */
    guard: boolean;
    /** A named folder that is there and not the user's. */
    folders: boolean;
    /** The guide's own file in the service. */
    service: boolean;
  };
}

/** What is wrong with a folder for box mode. */
export type FolderProblem = "path" | "home" | "hidden" | "paseo" | "nested" | "missing";

/**
 * Why `path` is never given to the boxes: no plain path, the home folder or one above it, a hidden folder of the home
 * (its keys, its services, its programs), or one of Paseo's own. Box-mode/setup.sh can't tell, since a folder given away
 * looks like any other to it.
 */
export function folderProblem(path: string, { home, paseoHome }: OwnFolders): FolderProblem | null {
  if (!plainFolder(path)) return "path";
  if (within(paseoHome, path) || within(path, paseoHome)) return within(home, path) ? "home" : "paseo";
  if (within(home, path)) return "home";
  return within(path, home) && path.slice(home.length).startsWith("/.") ? "hidden" : null;
}

/** The folders for box mode as the user types them. */
export interface TypedFolders {
  /** One or more, with commas. */
  projects: string;
  worktrees: string;
  boxHomes: string;
}

/** The folders for box mode, each in its shortest form. */
export interface BoxModeFolders {
  projects: readonly string[];
  worktrees: string;
  boxHomes: string;
}

const typedOnes = (typed: string) =>
  typed
    .split(",")
    .map((one) => folderOf(one.trim()))
    .filter((one) => one !== "");

/** The folders `typed` names, or what is wrong with each field. */
export function readFolders(
  typed: TypedFolders,
  own: OwnFolders,
): { folders: BoxModeFolders } | { problems: Partial<Record<keyof TypedFolders, FolderProblem>> } {
  const projects = typedOnes(typed.projects);
  const [worktrees, boxHomes] = [folderOf(typed.worktrees.trim()), folderOf(typed.boxHomes.trim())];
  const of = (path: string) => (path === "" ? "missing" : folderProblem(path, own));
  const wrong = projects.length === 0 ? "missing" : (projects.map(of).find((problem) => problem !== null) ?? null);
  // Box mode refuses box homes inside or above another of its folders: a project there could be a box's home.
  const beside = [...projects, worktrees].every((path) => !within(path, boxHomes) && !within(boxHomes, path));
  const problems = {
    projects: wrong,
    worktrees: of(worktrees),
    boxHomes: of(boxHomes) ?? (beside ? null : "nested"),
  };
  const open = Object.entries(problems).flatMap(([field, problem]) => (problem === null ? [] : [[field, problem]]));
  if (open.length > 0)
    return { problems: Object.fromEntries(open) as Partial<Record<keyof TypedFolders, FolderProblem>> };
  return { folders: { projects: [...new Set(projects)], worktrees, boxHomes } };
}

/** The data roots of `folders`: none that lies in another. */
export function rootsOf({ projects, worktrees }: Pick<BoxModeFolders, "projects" | "worktrees">): readonly string[] {
  const all = [...new Set([...projects, worktrees])];
  return all.filter((path) => !all.some((other) => other !== path && within(path, other)));
}

/** `paths`, each checked to need no quotes. */
function plain(paths: readonly string[]): string {
  if (paths.length === 0 || !paths.every(plainFolder)) throw new Error("not a plain folder");
  return paths.join(" ");
}
function service(unit: string): string {
  if (!SERVICE_NAME.test(unit)) throw new Error("not a service's name");
  return unit;
}
/** The folder of the drop-ins of `unit`, from the user's home. */
export const dropInsOf = (unit: string) => `.config/systemd/user/${service(unit)}.d`;
const dropIns = (unit: string) => `~/${dropInsOf(unit)}`;
const restart = (unit: string) => `systemctl --user daemon-reload && systemctl --user restart ${service(unit)}`;

/**
 * Makes the folders, names them in Paseo's config and in its service, and starts Paseo anew. It stops at the first
 * thing that fails, the folders first, so nothing is named that is not there; run again it writes the same.
 */
export function foldersCommand(
  { projects, worktrees, boxHomes }: BoxModeFolders,
  { unit, paseoHome }: { unit: string; paseoHome: string },
): string {
  const roots = rootsOf({ projects, worktrees });
  plain([...roots, boxHomes]);
  const lines = [
    "[Service]",
    `Environment=${BOX_MODE_ROOTS_VAR}=${roots.join(":")}`,
    `Environment=${BOX_MODE_BOX_HOMES_VAR}=${boxHomes}`,
  ];
  return [
    `mkdir -p ${plain([...projects, worktrees, boxHomes])} ${dropIns(unit)}`,
    `paseo daemon config set worktrees.root ${plain([worktrees])} --string --home ${plain([paseoHome])}`,
    `printf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")} > ${dropIns(unit)}/${BOX_MODE_DROP_IN}`,
    restart(unit),
  ].join(" && ");
}

/**
 * A copy of its own for each file with another hard link, under a new name each (`mktemp`): under a fixed one an agent
 * could have left a link that leads the copy into another file. In the user's namespace, so it goes on over the files
 * that are the boxes' user's already.
 */
const OWN_COPIES =
  'find "$@" -type f -links +1 -exec sh -c "for f; do t=\\$(mktemp -- \\"\\$f.XXXXXX\\") && ' +
  '{ cp --preserve=all -- \\"\\$f\\" \\"\\$t\\" && mv -fT -- \\"\\$t\\" \\"\\$f\\" || { rm -f -- \\"\\$t\\"; exit 1; }; } ' +
  '|| exit 1; done" sh {} +';

/**
 * Gives `folders`, with all that is in them, to the boxes' user. `chown` changes a folder after what is in it, so a run
 * that was cut off leaves the folder itself the user's, and running it again goes on.
 */
export const handOverCommand = (folders: readonly string[]) =>
  `mkdir -p ${plain(folders)} && podman unshare sh -c '${OWN_COPIES} && chown -R -P -h ${BOXES_USER} "$@"' sh ${plain(folders)}`;

/** Gives them back to the user. */
export const takeBackCommand = (folders: readonly string[]) => `podman unshare chown -R -P -h 0:0 ${plain(folders)}`;

/** Takes the folders out of Paseo's service. */
export const forgetFoldersCommand = (unit: string) => `rm ${dropIns(unit)}/${BOX_MODE_DROP_IN} && ${restart(unit)}`;

const NET_GUARD = `sudo ~/${BOX_MODE_LIB}/box-mode/net-guard.sh`;

/** Turns on box mode's network guard for whoever runs the command. */
export const GUARD_ON_COMMAND = `${NET_GUARD} on --user "$(id -un)"`;

/** Ends the network guard and removes the last of box mode's files: only after a finished `setup.sh off`, which needs them. */
export const GUARD_OFF_COMMAND = `${NET_GUARD} off && rm -r ~/${BOX_MODE_LIB}/box-mode`;
