import { withoutTrailing } from "./outside-text";
import { BOX_MODE_BOX_HOMES_VAR, BOX_MODE_LIB, BOX_MODE_ROOTS_VAR, SERVICE_NAME } from "./setup-checklist";

/*
 * The commands of box mode's guide (docs/setup.md, "Box mode: set up from the app"), which the user copies and runs in a
 * terminal of their own: the app never runs them. In box mode they are fixed words alone, as the daemon runs as the
 * boxes' user then. Outside it they also hold folders and the name of Paseo's service, only of characters that mean
 * nothing to a shell (`plainFolder`, `SERVICE_NAME`): the rule box-mode/setup.sh has for them. A command is never made
 * of anything else; each maker throws then (invariant BM44).
 */

/**
 * The box user as the host user's rootless namespace has it (`--userns=nomap` leaves out the host user, uid 0 there):
 * who owns the folders the boxes mount.
 */
export const BOX_USER_IN_NAMESPACE = "1001:1001";

/** The drop-in of Paseo's service that names the folders, read after the one `systemctl edit` writes (`override.conf`). */
export const BOX_MODE_DROP_IN = "zz-agentbox-box-mode.conf";

/** `path` without a slash at its end. */
export const folderOf = (path: string) => (path === "/" ? path : withoutTrailing(path, "/"));

/** Whether box-mode/setup.sh takes `path` as a folder, written in its shortest form: so it needs no quotes in a shell. */
export function plainFolder(path: string): boolean {
  if (!/^(?:\/[A-Za-z0-9._@+-]+)+$/.test(path)) return false;
  return !path.split("/").some((part) => part === "." || part === "..");
}

/** Whether `path` is `folder` or lies in it. */
export const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** The folders that are never a box's: the user's home and Paseo's own, each reached without links. */
export interface OwnFolders {
  home: string;
  paseoHome: string;
  /** The home as the system writes it, where a link leads to it (`/home/you` for `/var/home/you`). */
  linkedHome: string | null;
}

/** `path` reached without the link the home lies behind, as box mode takes it. */
export const unlinked = (path: string, { home, linkedHome }: OwnFolders) =>
  linkedHome !== null && within(path, linkedHome) ? `${home}${path.slice(linkedHome.length)}` : path;

/**
 * What a folder is now: the user's own (`yours`), the boxes' user's as box-mode/setup.sh takes it (`boxes`), reached
 * through a link or no folder (`link`), another's, not there, or null where that can't be told.
 */
export const FOLDER_STATES = ["yours", "boxes", "link", "others", "missing"] as const;
export type FolderState = (typeof FOLDER_STATES)[number];

/** The most folders the daemon names to the guide. */
export const MAX_PLACE_ROOTS = 50;

/** What the daemon knows of the guide's folders and service, each null where it has none a command can name. */
export interface BoxModePlace {
  /** The systemd user service that runs Paseo. */
  unit: string | null;
  home: string | null;
  linkedHome: string | null;
  paseoHome: string | null;
  /** The folders Paseo's service names, and the worktrees folder of Paseo's config. */
  roots: string[];
  boxHomes: string | null;
  worktrees: string | null;
  /** What each of `roots` and `boxHomes` is now. */
  states: { path: string; state: FolderState | null }[];
  /** What is left to take back while box mode is not set up. */
  left: {
    /** The network guard's program, which ends it. */
    guard: boolean;
    /** The guide's own file in the service. */
    service: boolean;
  };
}

/** What is wrong with a folder for box mode. */
export type FolderProblem = "path" | "home" | "hidden" | "paseo" | "nested" | "missing";

/**
 * Why `written` is never given to the boxes: no plain path, the home folder or one above it, a hidden folder of the home
 * (its keys, its services, its programs), or one of Paseo's own. Box-mode/setup.sh can't tell, since a folder given away
 * looks like any other to it. By the path alone: another way to the same folder is seen by the command itself (`CHECK`).
 */
export function folderProblem(written: string, own: OwnFolders): FolderProblem | null {
  if (!plainFolder(written)) return "path";
  const { home, paseoHome, linkedHome } = own;
  const path = unlinked(written, own);
  if (linkedHome !== null && within(linkedHome, path)) return "home";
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

/** The folders `typed` names, or what is wrong with each field. */
export function readFolders(
  typed: TypedFolders,
  own: OwnFolders,
): { folders: BoxModeFolders } | { problems: Partial<Record<keyof TypedFolders, FolderProblem>> } {
  const read = (one: string) => unlinked(folderOf(one.trim()), own);
  const projects = typed.projects
    .split(",")
    .map(read)
    .filter((one) => one !== "");
  const [worktrees, boxHomes] = [read(typed.worktrees), read(typed.boxHomes)];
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
/** The guide's own drop-in of `unit`, as a shell reads it. */
const dropIn = (unit: string) => `${dropIns(unit)}/${BOX_MODE_DROP_IN}`;
const restart = (unit: string) => `systemctl --user daemon-reload && systemctl --user restart ${service(unit)}`;

/**
 * What a folder has to be before a command names it to the boxes or gives it to them, judged on the computer itself: the
 * first of its arguments is Paseo's own folder, the others are looked at. Each is a folder reached without links, not the
 * home, Paseo's or one above them, also not by a second path to it (`-ef`: a bind mount), in no hidden folder of the home,
 * and the user's own or one of the user's namespace, so nothing is given half. Its words need no quote inside.
 */
const CHECK = [
  'no() { echo "$1; no folder was named or given away" >&2; exit 1; }',
  "p=$1; shift; o=$(cat /proc/sys/kernel/overflowuid) || exit 1",
  'for f; do [ -d "$f" ] && [ "$(realpath -e -- "$f")" = "$f" ] || no "$f is no folder, or a link leads to it: name the folder itself"',
  'for h in "$HOME" "$p"; do d=$(realpath -- "$h") || exit 1; while :; do ! [ "$d" -ef "$f" ] || no "$f holds your home folder or the one of Paseo"; [ "$d" != / ] || break; d=$(dirname -- "$d"); done; done',
  'd=$f; while [ "$d" != / ]; do u=$(dirname -- "$d"); ! [ "$d" -ef "$p" ] || no "$f lies in the folder of Paseo"; case ${d##*/} in .*) ! [ "$u" -ef "$HOME" ] || no "$f lies in a hidden folder of your home" ;; esac; d=$u; done',
  '[ -O "$f" ] || { u=$(podman unshare stat -c %u -- "$f") && [ "$u" != "$o" ]; } || no "$f belongs to another user"',
  "done",
].join("; ");
const check = (paseoHome: string, folders: readonly string[]) =>
  `sh -c '${CHECK}' sh ${plain([paseoHome])} ${plain(folders)}`;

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
    check(paseoHome, [...new Set([...projects, worktrees, boxHomes])]),
    `paseo daemon config set worktrees.root ${plain([worktrees])} --string --home ${plain([paseoHome])}`,
    `printf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")} > ${dropIn(unit)}`,
    restart(unit),
  ].join(" && ");
}

/**
 * A copy of its own for each file with another hard link, under a new name each (`mktemp`): under a fixed one an agent
 * could have left a link that leads the copy into another file. Nor does one put there meanwhile lead anywhere: `find`
 * stands in the file's own folder (`-execdir`), and `cp` follows no link, neither the file nor the copy's place. In the
 * user's namespace, so it goes on over the files that are the boxes' user's already.
 */
const OWN_COPIES =
  'find "$@" -type f -links +1 -execdir sh -c "for f; do t=\\$(mktemp -- \\"\\$f.XXXXXX\\") && ' +
  '{ cp -P --preserve=all --remove-destination -- \\"\\$f\\" \\"\\$t\\" && mv -fT -- \\"\\$t\\" \\"\\$f\\" ' +
  '|| { rm -f -- \\"\\$t\\"; exit 1; }; } || exit 1; done" sh {} +';

/**
 * Gives `folders`, with all that is in them, to the boxes' user, once each was looked at (`CHECK`). `chown` changes a
 * folder after what is in it, so a run that was cut off leaves the folder itself the user's, and running it again goes on.
 */
export const handOverCommand = (folders: readonly string[], paseoHome: string) =>
  `mkdir -p ${plain(folders)} && ${check(paseoHome, folders)} && ` +
  `podman unshare sh -c '${OWN_COPIES} && chown -R -P -h ${BOX_USER_IN_NAMESPACE} "$@"' sh ${plain(folders)}`;

/** Gives them back to the user. */
export const takeBackCommand = (folders: readonly string[]) => `podman unshare chown -R -P -h 0:0 ${plain(folders)}`;

/** Takes the folders out of Paseo's service. */
export const forgetFoldersCommand = (unit: string) => `rm ${dropIn(unit)} && ${restart(unit)}`;

const NET_GUARD = `sudo ~/${BOX_MODE_LIB}/box-mode/net-guard.sh`;

/** Turns on box mode's network guard for whoever runs the command. */
export const GUARD_ON_COMMAND = `${NET_GUARD} on --user "$(id -un)"`;

/** Ends the network guard and removes the last of box mode's files: only after a finished `setup.sh off`, which needs them. */
export const GUARD_OFF_COMMAND = `${NET_GUARD} off && rm -r ~/${BOX_MODE_LIB}/box-mode`;
