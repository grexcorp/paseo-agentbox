import { z } from "zod";
import { isFirstPreviewPort, isPreviewPort, NO_BOX } from "./box-record";
import { BOX_NAME_PATTERN } from "./boxes";

/*
 * The box actions: what the app may ask the daemon to do with one built-in box. One home for the
 * request's check: `boxActionPlan` is the only code that reads a request, and its plan is the only one the daemon
 * turns into an action (`server/box-actions.ts`). Nothing else from the request reaches a program: no setting, no path,
 * no further argument.
 */

/**
 * The actions behind the app's buttons; each takes a box name (`rm` also whether the data goes too). `takeBack` gives the
 * files of a project without a box back to the user (B52); its name is the one the project's box has.
 */
export const BOX_ACTIONS = ["new", "renew", "stop", "start", "restart", "rm", "takeBack"] as const;
export type BoxAction = (typeof BOX_ACTIONS)[number];
/** What a job on a box does: such an action, or an update, which only the queue of updates starts (`shared/box-updates.ts`). */
export const BOX_JOB_ACTIONS = [...BOX_ACTIONS, "update"] as const;
export type BoxJobAction = (typeof BOX_JOB_ACTIONS)[number];

export { NO_BOX };

/**
 * What *Create Box* does in box mode with a home of the box's name that no record gives to a project (B29), as the user
 * said in its dialog: hand it to this project's box, or put it aside, never deleted, and begin empty.
 */
export const HOME_CHOICES = ["takeOver", "setAside"] as const;
export type HomeChoice = (typeof HOME_CHOICES)[number];

/** The actions that may be forced: they end what runs in the box, but nothing of the box goes (B47). */
export const FORCEABLE = ["restart", "stop"] as const;
export type Forceable = (typeof FORCEABLE)[number];

const nameSchema = z.string().regex(BOX_NAME_PATTERN);

/**
 * A Paseo project id as a request may carry it (Paseo makes `prj_<hex>`; older ones may differ): 1 to 512 characters,
 * none a control character. It is only compared with Paseo's own list, never passed to a program.
 */
const projectIdSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((id) => [...id].every((char) => char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) !== 0x7f));

/**
 * What the app sends: an action and a box name; to remove a box, whether its data goes too
 * (`data`, only with `rm`); to stop or restart one, whether also while something runs in it (`force`). No other key.
 */
export const boxActionInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["renew", "start"]), name: nameSchema, data: z.literal(false).optional() }).strict(),
  /** `force`: what runs in the box is ended with it; without it the box stays as it is and the job ends `inUse`. */
  z
    .object({
      action: z.enum(FORCEABLE),
      name: nameSchema,
      data: z.literal(false).optional(),
      force: z.boolean().optional(),
    })
    .strict(),
  /**
   * `project`: the Paseo project the box is for, by its id; without it the action is refused (`noProject`). `home`:
   * what becomes of a home without a record; without it such a home ends the job (`KEPT_WITHOUT_RECORD`).
   */
  z
    .object({
      action: z.literal("new"),
      name: nameSchema,
      data: z.literal(false).optional(),
      project: projectIdSchema.optional(),
      home: z.enum(HOME_CHOICES).optional(),
    })
    .strict(),
  /** `data`: also delete the box's files and chats. `project`: also take the files of this Paseo project back after it (B52). */
  z
    .object({
      action: z.literal("rm"),
      name: nameSchema,
      data: z.boolean().optional(),
      project: projectIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("takeBack"),
      name: nameSchema,
      data: z.literal(false).optional(),
      project: projectIdSchema,
    })
    .strict(),
]);
export type BoxActionInput = z.output<typeof boxActionInputSchema>;
const INPUT_KEYS: ReadonlySet<string> = new Set(
  boxActionInputSchema.options.flatMap((option) => Object.keys(option.shape)),
);

export type BoxActionPlan =
  | {
      ok: true;
      action: BoxAction;
      name: string;
      data: boolean;
      /** Whether a `stop` or `restart` ends what runs in the box. */
      force: boolean;
      /** The Paseo project id a `new` or a `takeBack` names, or an `rm` that takes the project back too, else null; never passed to a program. */
      project: string | null;
      /** What a `new` does with a home without a record, null when it does not say. */
      home: HomeChoice | null;
    }
  | { ok: false };

/**
 * The plan for a request, or a refusal. Accepts only a plain object of one of the shapes of
 * `boxActionInputSchema` (no other key), with a name of the box name pattern; never `rm` or `takeBack` of `none`. Only the object's own properties count, each read once: an object with another prototype
 * is refused, so nothing inherited (a `data` on the prototype) is read. `data` is true only for `rm`, `force` only for
 * a `stop` or `restart` that says so. Pure; never throws.
 */
export function boxActionPlan(input: unknown): BoxActionPlan {
  if (typeof input !== "object" || input === null) return { ok: false };
  let fields: Record<string, unknown>;
  // A proxy can throw at any of these steps (revoked, or a trap that throws): that is a refusal.
  try {
    const proto: unknown = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) return { ok: false };
    const entries = Object.entries(input);
    // Checked here as well as by the schema, which passes over an own key named `__proto__`.
    if (entries.some(([key]) => !INPUT_KEYS.has(key))) return { ok: false };
    fields = Object.fromEntries(entries);
  } catch {
    return { ok: false };
  }
  const parsed = boxActionInputSchema.safeParse(fields);
  if (!parsed.success) return { ok: false };
  const request = parsed.data;
  const { action, name } = request;
  if (name === NO_BOX && (action === "rm" || action === "takeBack")) return { ok: false };
  const data = request.action === "rm" && request.data === true;
  const force = "force" in request && request.force === true;
  const project = "project" in request ? (request.project ?? null) : null;
  const home = request.action === "new" ? (request.home ?? null) : null;
  return { ok: true, action, name, data, force, project, home };
}

/** Why an action was not started; the call answers at once either way. */
export const BOX_ACTION_REFUSALS = [
  /** The request is not one `boxActionPlan` accepts. */
  "invalid",
  /** A box is made only for a Paseo project: a `new` without `project`. */
  "noProject",
  /** The box has a job under way. */
  "busy",
  /** As many jobs as may run at once are under way, for other boxes. */
  "full",
  /**
   * The plugin's stop has begun. Defensive: through the RPC it is not seen, since the stop rejects
   * every call before its handler runs (`PluginStop.host`).
   */
  "stopping",
] as const;

/** The answer to an action request: the job started, or why not. */
export const boxActionAnswerSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.enum(BOX_ACTION_REFUSALS) }),
]);
export type BoxActionAnswer = z.output<typeof boxActionAnswerSchema>;

/**
 * Where a job is: under way, done (exit 0), refused because a chat, a terminal or another program runs in the box, refused otherwise
 * (another exit), or failed (see `BOX_JOB_FAILURES`).
 */
export const BOX_JOB_STATES = ["running", "done", "inUse", "refused", "failed"] as const;

/** A run the plugin's stop ended, or that was asked for after it began; also the runner's reason. */
export const STOPPED_WITH_PLUGIN = "stopped with the plugin";
/** The user of this host never agreed to the image build (invariant B38), so nothing was built. */
export const BUILD_NOT_ALLOWED = "image build not allowed yet";
/** Podman's image build ended with an exit code other than 0: of the image build, and of *Set Up Again*'s first step. */
export const BUILD_FAILED = "build failed";
/** Built-in way: the host's own Containerfile (`AGENTBOX_BOX_CONTAINERFILE`) cannot be used; nothing of it built. */
export const OWN_CONTAINERFILE_INVALID = "own Containerfile not usable";
/** Built-in way: Podman's build of the own image from the host's Containerfile ended with an exit code other than 0. */
export const OWN_BUILD_FAILED = "own build failed";
/** Built-in way: Podman's build of the image with the languages chosen for the boxes ended with an exit code other than 0. */
export const LANGUAGES_BUILD_FAILED = "languages build failed";
/** Built-in way: the boxes' settings could not be read, so which languages the image gets is not known; nothing built. */
export const LANGUAGES_UNREAD = "chosen languages not read";
/** Built-in way: an agent rules file of the host (`AGENTBOX_BOX_CLAUDE_SETTINGS`, ..._CODEX_REQUIREMENTS) cannot be used. */
export const OWN_RULES_INVALID = "agent rules not usable";

/**
 * Built-in way: *Create Box* found the home a deleted box of this name kept, and its record names another project
 * folder or cannot be read (B29); nothing of it is handed to this project, and nothing is removed.
 */
export const OTHER_PROJECTS_DATA = "another project's box data";

/**
 * Box mode: *Create Box* found the home a box of this name kept, no record says whose it is (B29), as after box mode was
 * off and on again (invariant BM39), and the request did not say what becomes of it (`HomeChoice`); nothing is removed.
 */
export const KEPT_WITHOUT_RECORD = "kept box data without a record of its project";

/**
 * Built-in way: Podman refused to run the box because a container of its name is there already (`runRefusal`). It
 * stays: this run did not make it.
 */
export const BOX_NAME_TAKEN = "a container of the box's name is already there";

/** Built-in way: another program or box of this computer holds the box's preview port (`runRefusal`); the job names it. */
export const PREVIEW_PORT_TAKEN = "the box's preview port is taken";

/**
 * Built-in way: *Create Box* for a project folder Claude names as it names another box's (`/code/a-b` and `/code/a/b`,
 * both `-code-a-b`): the two would share one chat history (B29); nothing is run or made.
 */
export const SHARED_HISTORY_NAME = "chat history name of another box's project";

/**
 * Built-in way: *Create Box* met a file in the project folder, or in box mode in its worktrees folder, that is a hard
 * link and could not get a copy of its own, or one it could not check (B188); no box was made. The box could else change the file's other links.
 */
export const LINKED_FILES = "hard links in the project folder could not be checked or replaced";
/**
 * Built-in way: the box mounts a worktrees folder in its project folder, which an earlier version did. The box could have
 * put another folder in its place, so it is not started again before *Set Up Again* (B29).
 */
export const WORKTREES_IN_PROJECT = "worktrees folder in the project folder";

/** *Take Project Back* found a container that mounts the project's folder (B52); no owner was changed. */
export const BOX_STILL_THERE = "the box is still there";
/**
 * *Take Project Back* or *Create Box* found that the files are still being changed: by a `chown` that went on alone when
 * the daemon was killed, or by a snapshot that is brought back (B52); no owner was changed.
 */
export const FILES_IN_CHANGE = "the project's files are still being changed";
/** *Take Project Back* found the project folder another user's, and no box's: there is nothing to give back (B52). */
export const FILES_OF_OTHERS = "the project's files are another user's";

/**
 * Built-in way: Podman's pasta refused the box's network as too old (`--map-guest-addr none`, B105): the least release
 * of pasta that takes it.
 */
export const PASTA_TOO_OLD =
  "pasta too old: built-in boxes need pasta (the package passt) of a release after 9 April 2025";

/** The daemon runs in a systemd user unit without `systemd-run`: the box would lose its network at its restart (B154). */
export const NO_SYSTEMD_RUN =
  "systemd-run is not on the daemon's PATH: without it the box would lose its network when Paseo restarts";

/**
 * Built-in way: a step of Podman ended with an exit code other than 0 (B150), so the job ended refused: the step as a
 * fixed text, the job's reason. The log line adds the exit code and Podman's own reason (`server/podman-exit.ts`).
 */
export const PODMAN_STEP_REFUSED = {
  imageCheck: "Podman refused the image check",
  chown: "Podman refused to give the folders to the box's user",
  takeBack: "Podman refused to give the project's files back",
  rights: "Podman refused to set the rights in the box",
  rm: "Podman refused to remove the box",
  gitIdentity: "Podman refused to write the Git identity in the box",
  stop: "Podman refused to stop the box",
  start: "Podman refused to start the box",
  look: "Podman refused to look for the box",
  setAside: "Podman refused to set the old box aside",
  bringBack: "Podman refused to bring the old box back",
  removeHome: "Podman refused to remove the box home",
  removeSnapshots: "Podman refused to remove the snapshots",
  run: "Podman refused to run the box",
  caCopy: "Podman refused to copy the proxy's CA",
  rulesCopy: "Podman refused to copy the agent rules",
} as const;
/** A step of Podman a built-in box action runs (`PODMAN_STEP_REFUSED`). */
export type PodmanStep = keyof typeof PODMAN_STEP_REFUSED;

/** An update found no container of the box, deleted meanwhile (B40); the queue forgets the box, so the tab never shows it. */
export const NO_CONTAINER = "the box is gone";
/** An update would have taken the proxy's CA from the box (B40); the queue has it wait, so the tab never shows this. */
export const NO_CA = "no CA for the box";

/**
 * Why a job failed or was refused otherwise than in use: a fixed text, never anything the program printed. The file of
 * the updates holds these texts (`server/box-updates.ts`), so none changes: a file with the old one would be no queue.
 */
export const BOX_JOB_FAILURES = [
  "timed out",
  "ended by a signal",
  "could not start",
  "too much output",
  STOPPED_WITH_PLUGIN,
  /** Built-in way: the project is gone, its last folder is not the box name, or its folder is not one a box takes. */
  "no project folder",
  NO_CONTAINER,
  NO_CA,
  /** Built-in way: *Set Up Again*'s image build failed; the box is left as it was. */
  BUILD_FAILED,
  /** Built-in way: a build is needed and the user never agreed to one (B38). */
  BUILD_NOT_ALLOWED,
  OWN_CONTAINERFILE_INVALID,
  OWN_BUILD_FAILED,
  LANGUAGES_BUILD_FAILED,
  LANGUAGES_UNREAD,
  /** Built-in way: *Create Box* and *Set Up Again* start no box without the host's agent rules. */
  OWN_RULES_INVALID,
  PASTA_TOO_OLD,
  NO_SYSTEMD_RUN,
  OTHER_PROJECTS_DATA,
  KEPT_WITHOUT_RECORD,
  BOX_NAME_TAKEN,
  PREVIEW_PORT_TAKEN,
  SHARED_HISTORY_NAME,
  LINKED_FILES,
  WORKTREES_IN_PROJECT,
  BOX_STILL_THERE,
  FILES_IN_CHANGE,
  FILES_OF_OTHERS,
  ...Object.values(PODMAN_STEP_REFUSED),
] as const;

const firstPreviewPort = z.number().refine(isFirstPreviewPort);
/**
 * The first preview port a box had and the one it has since, as another program held one of its ports when someone pressed
 * *Set Up Again…* or *Create Box* (B314); its further ports follow from it (`previewPorts`).
 */
const portMoveSchema = z.object({ from: firstPreviewPort, to: firstPreviewPort });
export type PortMove = z.output<typeof portMoveSchema>;

/** One action and how it went, as the boxes answer lists it. Holds nothing the program printed. */
export const boxJobSchema = z.object({
  action: z.enum(BOX_JOB_ACTIONS),
  name: z.string().regex(BOX_NAME_PATTERN),
  data: z.boolean(),
  state: z.enum(BOX_JOB_STATES),
  /** Only for `failed`, and for `refused` the step of Podman (`PODMAN_STEP_REFUSED`). */
  reason: z.enum(BOX_JOB_FAILURES).nullable(),
  /** Only with `PREVIEW_PORT_TAKEN`: which of the box's own preview ports (`takenPort`). */
  port: z.number().refine(isPreviewPort).optional(),
  /** Only for a job after which the box has another preview address than people know. */
  moved: portMoveSchema.optional(),
  /** Only with `moved`: which of the ports at the old place was taken, where not `from`; null where nobody knows it any more. */
  taken: z.number().refine(isPreviewPort).nullable().optional(),
  startedAt: z.string(),
  /**
   * Only for a `new` that says what becomes of a home without a record (`HomeChoice`), or that gives the project's files
   * to the box (B52): its button, which asked first, keeps its word.
   */
  asked: z.literal(true).optional(),
  /**
   * Only for an `rm` that takes the project back too (B52): `box` while it runs and when the box stayed, `files` when the
   * box is gone and only the files were not all given back.
   */
  back: z.enum(["box", "files"]).optional(),
  /** Null while it runs. */
  endedAt: z.string().nullable(),
});
export type BoxJob = z.output<typeof boxJobSchema>;
