import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import {
  BUILD_FAILED,
  BUILD_NOT_ALLOWED,
  LANGUAGES_BUILD_FAILED,
  LANGUAGES_UNREAD,
  OWN_BUILD_FAILED,
  OWN_CONTAINERFILE_INVALID,
  OWN_RULES_INVALID,
  STOPPED_WITH_PLUGIN,
  type BoxActionAnswer,
} from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS, type BoxImageLine, type ImageJob, type ImageJobFailure } from "../shared/box-image";
import { inOrder, type BoxLanguage } from "../shared/box-languages";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import { ProgramAnswer, type BoxCommand, type RunFailure, type RunLimits, type RunResult } from "./box-command";
import { BoxImageStore, type ReadFailed } from "./box-image-store";
import { adminNames, languagesContainerfile } from "./box-languages";
import { BoxWork } from "./box-work";
import { BuildConsent } from "./build-consent";
import type { DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import { logLine, outside, type LogText } from "./log-text";
import { TOOL_PACKAGES, type NewestTools } from "./newest-tools";
import type { OwnFile, OwnFiles } from "./own-files";
import { buildExit, podmanExit } from "./podman-exit";
import { podmanBuildArgv, podmanImageExistsArgv, podmanOwnBuildArgv, podmanReadyArgv } from "./podman-boxes";
import { wallMs } from "./time";

/*
 * The box image of the built-in Podman way (spec S5, "Image"): the plugin's own Containerfile, the image's name with
 * the plugin version in its tag, whether it exists, and its build as a job. The Containerfile is part of the server
 * bundle, as Paseo loads the plugin from a bundle and the server knows no folder of its own; the build writes it
 * into the plugin's data folder and has Podman build from there, through the one runner of `server/box-command.ts`
 * (no shell, the program check, the stop). No registry: the image is built on the host, never pulled whole. On this
 * image each build puts what the host wants beside it, each a layer with a name of its own (`ImageLayer`): the languages
 * chosen in the boxes' settings (`server/box-languages.ts`), then the own Containerfile the daemon names
 * (`server/own-files.ts`). Boxes start from the last one.
 */

/** The box image's Containerfile: a Node base with Git, Claude Code and Codex, run as the box user 1000:1000. */
export const CONTAINERFILE = `# The box image of the Paseo plugin "Agentbox", built by the plugin with Podman on this host.
FROM docker.io/library/node:22-bookworm-slim
RUN apt-get update \\
 && apt-get install -y --no-install-recommends ca-certificates curl git less procps ripgrep \\
 && rm -rf /var/lib/apt/lists/*
RUN npm install --global ${TOOL_PACKAGES.join(" ")} \\
 && npm cache clean --force
USER 1000:1000
WORKDIR /home/node
CMD ["sleep", "infinity"]
`;

/**
 * A plugin version as an image tag Podman takes: every character outside letters, digits, `_`, `.` and `-` becomes
 * `-`, a first character that may not start a tag becomes `_`, and the tag ends after 128 characters. Pure.
 */
export function imageTag(version: string): string {
  const tag = version.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 128);
  if (tag === "") return "_";
  return /^[A-Za-z0-9_]/.test(tag) ? tag : `_${tag.slice(1)}`;
}

/** The box image's name without its tag, the same for every version. */
export const BOX_IMAGE_REPOSITORY = "localhost/paseo-agentbox-box";

/** The image of this plugin version: the one each build makes first; without a layer on it boxes start from it. */
export const BOX_IMAGE = `${BOX_IMAGE_REPOSITORY}:${imageTag(PLUGIN_VERSION)}`;

/** The names of the images built on it, without their tags. */
const LANGUAGES_IMAGE_REPOSITORY = "localhost/paseo-agentbox-box-languages";
const OWN_IMAGE_REPOSITORY = "localhost/paseo-agentbox-box-own";
/** The names of the plugin's images without their tags: each was built on this host by the plugin (`BuildConsent`). */
export const BOX_IMAGE_REPOSITORIES: readonly string[] = [
  BOX_IMAGE_REPOSITORY,
  LANGUAGES_IMAGE_REPOSITORY,
  OWN_IMAGE_REPOSITORY,
];

/** The image `repository` with this plugin version and the first 12 characters of the sha256 of `content` as its tag. */
function contentImage(repository: string, content: string): string {
  const hash = createHash("sha256").update(content, "utf8").digest("hex").slice(0, 12);
  return `${repository}:${imageTag(PLUGIN_VERSION).slice(0, 115)}-${hash}`;
}

/** The image of the languages' Containerfile `text` on `BOX_IMAGE`: another choice or recipe is another image. Pure. */
export function languagesImageName(text: string): string {
  return contentImage(LANGUAGES_IMAGE_REPOSITORY, text);
}

/**
 * The own image of the Containerfile text `text` on the image `base`: the plugin version and the first 12 characters of
 * the text's sha256 in its tag, so a box's image name says whether it is up to date. On another base than this plugin
 * version's image the hash is over the base's name too, as the same text makes another image there. Pure.
 */
export function ownImageName(text: string, base: string = BOX_IMAGE): string {
  return contentImage(OWN_IMAGE_REPOSITORY, base === BOX_IMAGE ? text : `${base}\0${text}`);
}

/**
 * Whether `image` is one a box may start from, by its name: one of the plugin's, of any version, as a box takes the last
 * finished build's while the chosen languages can't be read (`BoxImage.standIn`). Pure.
 */
export function boxImageName(image: string): boolean {
  return BOX_IMAGE_REPOSITORIES.some((repository) => named(repository, image));
}

/** Whether `image` is one built on another of the plugin's (`ImageLayer`), by its name. Pure. */
export function layerImageName(image: string): boolean {
  return boxImageName(image) && !named(BOX_IMAGE_REPOSITORY, image);
}

function named(repository: string, image: string): boolean {
  const prefix = `${repository}:`;
  return image.startsWith(prefix) && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(image.slice(prefix.length));
}

/** How long the image check may take. */
export const IMAGE_CHECK_TIMEOUT_MS = 5_000;
/**
 * How long the box list and the image line wait for the chosen languages while none were read since the last change, so
 * the boxes answer stays within Paseo's time for a request, and how long the clean-up does, for which boxes' actions
 * wait. A build and a box's job wait as long as their own time lasts.
 */
const LANGUAGES_LIST_MS = 1_000;
/** How long an image's first container waits for the steps of the actions under way: as long as the shortest may take. */
const STEPS_WAIT_MS = 2 * 60_000;
/** The most kept of the build's output, for the log line of one that failed. */
const BUILD_OUTPUT_BYTES = 64 * 1024;

/** The folder in the plugin's data folder the build writes the Containerfile into and builds from. */
export const IMAGE_FOLDER = "box-image";
/** The Containerfile's name in each of these folders. */
export const OWN_CONTAINERFILE_NAME = "Containerfile";
const CONTAINERFILE_NAME = OWN_CONTAINERFILE_NAME;

/** An image built on the plugin's: `image` from the Containerfile `text` on the image `base`. */
export interface ImageLayer {
  /** What it is; also the folder in `IMAGE_FOLDER` its build writes the Containerfile into and builds from. */
  kind: "languages" | "own";
  image: string;
  base: string;
  text: string;
}

/** What the end of each layer's build says: the fixed reason, the log's word, and whether what it printed is logged. */
const LAYERS: Record<ImageLayer["kind"], { failed: ImageJobFailure; is: LogText; printed: boolean }> = {
  // The plugin's own Containerfile, public as `CONTAINERFILE` is.
  languages: { failed: LANGUAGES_BUILD_FAILED, is: outside("languages image"), printed: true },
  own: { failed: OWN_BUILD_FAILED, is: outside("own image"), printed: false },
};

/** The image boxes start from now, or why it cannot be told. */
export type ImageTarget =
  /** `layers` the images built on `BOX_IMAGE`, each on the one before; `image` is the last one's, or `BOX_IMAGE`. */
  { ok: true; image: string; layers: readonly ImageLayer[]; languages: readonly BoxLanguage[] } | NoTarget;
/**
 * `of`: what it can't be told for, the own Containerfile or what only the languages need. `unread`: that could not be
 * read just now, so which image it is is not known; else it was read, or its path is refused: not usable.
 */
export interface NoTarget {
  ok: false;
  of: "containerfile" | "languages";
  failure: ImageJobFailure;
  detail: LogText;
  unread: boolean;
}

/** The languages chosen for the boxes, or why they can't be told. */
type Choice = { ok: true; languages: readonly BoxLanguage[] } | NoTarget;

/** The settings could not be read, or not in time. */
const UNREAD: NoTarget = {
  ok: false,
  of: "languages",
  failure: LANGUAGES_UNREAD,
  detail: outside("the chosen languages could not be read"),
  unread: true,
};

/** What decides the image could not be read, so which one a box has to run from is not known (`BoxImage.currentId`). */
export const TARGET_UNREAD = Symbol("image boxes start from not known");
/** What the box list compares each box's image with (`BoxImage.currentId`). */
export type CurrentImage = string | null | undefined | typeof TARGET_UNREAD;

/** How long after its build an image is still taken instead of a new build (`BoxImage.recent`). */
export const RECENT_IMAGE_MS = 24 * 60 * 60_000;

export interface BoxImageOptions {
  /** The one runner of Podman, shared with the list and the actions; it holds the stop check. */
  command: BoxCommand;
  /** The plugin's data folder: the build's folder lives in it. */
  data: DataFolder;
  /** The host's own files; without, no own Containerfile is built. */
  own?: Pick<OwnFiles, "read" | "list" | "named" | "forgetList" | "readInImage">;
  /** The languages chosen for the boxes, as saved now; null while that can't be read. Without, none is. Never rejects. */
  languages?: (() => Promise<readonly BoxLanguage[] | null>) | undefined;
  /** Whether npm has newer tools than at a build (B42); without, npm is never asked. */
  tools?: Pick<NewestTools, "forBuild" | "newerThan"> | undefined;
  log: (text: LogText) => void;
  now?: () => number;
  /** Replaces `IMAGE_BUILD_TIMEOUT_MS`, for tests. */
  timeoutMs?: number;
}

/** How a build, or one step of it, ended: null for well. */
interface BuildEnd {
  failure: ImageJobFailure | null;
  detail: LogText;
}

/** The latest build: its job, when it has ended, and once it has, the image it made boxes start from or what was unread. */
interface LatestBuild {
  job: ImageJob;
  done: Promise<void>;
  image: string | null;
  unread: NoTarget | null;
}

const READY: BuildEnd = { failure: null, detail: outside("") };

/**
 * How a build that a box waits for ended: the image, or why there is none, also as the user was never asked. `unread`:
 * none was begun, as what decides the image could not be read: that is this one asker's end, not the image's.
 */
export type FreshImage =
  { ok: true; image: string } | { ok: false; failure: ImageJobFailure | typeof BUILD_NOT_ALLOWED; unread?: true };

/**
 * The image line and its build. One build at a time; the latest one is kept until the next starts. The first build of a
 * host comes only from the tab's dialog (`build`, invariant B38); a box's own (`fresh`) runs once the user agreed. The
 * dialog's is answered at once; the job runs on and shows in the boxes answer. Podman's
 * output is never read into a job or an answer: a failure is one of `IMAGE_JOB_FAILURES`, and the log line names the
 * runner's reason, or the exit code with the step and, for the plugin's own image, Podman's reason (`buildExit`).
 */
export class BoxImage {
  private latest: LatestBuild | null = null;
  private readonly now: () => number;
  /** Whether the user agreed that the image is built here; box mode's setup, whose dialog says it too, gives it. */
  readonly consent: BuildConsent;
  /** The plugin's images by id: which one a name means, and the old ones. */
  private readonly store: BoxImageStore;
  /** The boxes' actions, which wait while an image is made ready or old ones go. */
  readonly work = new BoxWork(() => this.tidyNow());
  /** The image that could not be made ready last, and why. */
  private notReady: { image: string; failure: ImageJobFailure } | null = null;
  /**
   * The languages the box list last read, null for none or not read; an object of its own from each change on
   * (`choiceChanged`), so a read that began before one says nothing after it.
   */
  private listed: { languages: readonly BoxLanguage[] | null } = { languages: null };
  /** The clean-up under way or last, and whether one is to come. */
  private tidied: Promise<void> = Promise.resolve();
  private untidy = false;

  constructor(private readonly options: BoxImageOptions) {
    this.now = options.now ?? wallMs;
    const { command, data, log } = options;
    this.consent = new BuildConsent({ data, log, now: this.now });
    this.store = new BoxImageStore({ command, data, log, now: this.now });
  }

  /**
   * The image line: null when Podman is not there; else whether the image exists (null when
   * `podman image exists` gave no plain yes or no), whether the user has to be asked before a build, and the latest
   * build. Never throws; logs nothing, as the box list
   * read alongside logs a Podman the check refuses.
   */
  async read(): Promise<BoxImageLine | null> {
    const line = await this.readLine();
    if (line === null) return null;
    const askFirst = line.present !== null && line.job?.state !== "running" && !(await this.consent.given());
    return { ...line, askFirst };
  }

  private async readLine(): Promise<Omit<BoxImageLine, "askFirst"> | null> {
    const { command } = this.options;
    const limits = {
      timeoutMs: IMAGE_CHECK_TIMEOUT_MS,
      maxBytes: BUILD_OUTPUT_BYTES,
      whenOver: "cut",
      stderr: false,
    } as const;
    const own = this.options.own?.named("containerfile") ?? false;
    const result = await command.podman(podmanImageExistsArgv(), limits);
    if (!result.ok && result.kind === "unavailable") return null;
    const present = imageThere(result);
    if (present === null && own) {
      // Not told whether it is there, so neither what the own one lacks of the languages.
      const choice = await this.listChoice();
      const missing = choice.ok && choice.languages.length === 0 ? {} : { languagesMissing: null };
      return { present, own, job: this.job(), ...missing };
    }
    if (present !== true) return { present, own, job: this.job() };
    const target = await this.target(true);
    if (!target.ok) {
      const there = await this.presentWithout(target);
      // Which languages it lacks can't be told either.
      const missing = target.of === "languages" ? { languagesMissing: null } : {};
      return { present: there, own, job: this.job(), ...missing };
    }
    if (target.layers.length === 0) return { present, own, job: this.job() };
    // Boxes start from the last layer: the line says whether that one is built.
    const last = await command.podman(podmanImageExistsArgv(target.image), limits);
    const there = imageThere(last);
    const languagesMissing = there === false ? [] : await this.languagesMissing(target, there);
    const missing = languagesMissing?.length === 0 ? {} : { languagesMissing };
    return { present: there, own, job: this.job(), ...missing };
  }

  /**
   * The chosen languages the finished image of `target` lacks, by its label: an own Containerfile whose last stage is
   * built on another base than `BOX_IMAGE` leaves them all out. Null when Podman does not say, also not whether that image
   * is `there`, or while the plugin's own
   * work on its image holds it (B319). Never throws.
   */
  private async languagesMissing(
    { image, layers, languages }: ImageTarget & { ok: true },
    there: true | null,
  ): Promise<BoxLanguage[] | null> {
    // The languages' own image has what its name says.
    if (languages.length === 0 || layers.at(-1)?.kind !== "own") return [];
    if (there === null || this.holdsPodman()) return null;
    const left = this.options.command.deadline(IMAGE_CHECK_TIMEOUT_MS);
    try {
      const has = (await this.store.named(image, left))?.languages ?? null;
      return has === null ? null : languages.filter((language) => !has.includes(language));
    } finally {
      left.release();
    }
  }

  /** What the image line says of the image while `target` can't be told, with the plugin's there; null for not known. */
  private async presentWithout(target: NoTarget): Promise<boolean | null> {
    if (target.of === "containerfile") return false;
    // Not usable is said by the build and by each box; the image itself is not what is missing.
    if (!target.unread) return true;
    const left = this.options.command.deadline(IMAGE_CHECK_TIMEOUT_MS);
    try {
      const image = await this.lastFinished(left, true);
      return image === undefined ? null : image !== null;
    } finally {
      left.release();
    }
  }

  /**
   * The image boxes start from now: this plugin version's (`BOX_IMAGE`), with the languages chosen now the one with them
   * on it (`languagesImageName`), and with an own Containerfile the own image of its text as read now on that
   * (`ownImageName`). The languages leave to the admin what their own Claude settings name (`adminNames`). For the box
   * list (`forList`) the files are read at most as often as `OwnFiles.list` does, and the choice by `listChoice`; else
   * all are read now, for as long as `left` lasts. Never throws.
   */
  async target(forList = false, left?: Deadline): Promise<ImageTarget> {
    const target = await this.targetOf(await (forList ? this.listChoice() : this.choice(left)), forList, left);
    if (target.ok) await this.store.chose(target.image);
    return target;
  }

  /** The languages chosen now, in their fixed order. Never throws. */
  private async choice(left?: Deadline): Promise<Choice> {
    const { languages, command } = this.options;
    if (languages === undefined) return { ok: true, languages: [] };
    const read = languages().catch(() => null);
    const chosen = await (left === undefined ? read : left.wait(read, { resolve: null }));
    if (chosen !== null) return { ok: true, languages: inOrder(chosen) };
    return command.stopping ? { ...UNREAD, failure: STOPPED_WITH_PLUGIN } : UNREAD;
  }

  /**
   * `choice` for a build, or what else already says that it can't make the languages' image: the admin's Claude settings,
   * but not in box mode, where the image the build makes first reads them. Never throws.
   */
  private async choiceToBuild(left: Deadline): Promise<Choice> {
    const choice = await this.choice(left);
    if (!choice.ok || choice.languages.length === 0 || this.options.own?.readInImage !== false) return choice;
    const target = await this.targetOf(choice, false, left);
    return target.ok || target.of === "containerfile" ? choice : target;
  }

  /**
   * The choice for the box list: the one read last, while the settings were not changed since, so the list waits for no
   * read that hangs (B246); each time it is read anew for the next list. Without one it is waited for, for
   * `LANGUAGES_LIST_MS`. Never throws.
   */
  private async listChoice(): Promise<Choice> {
    const { languages, command } = this.options;
    if (languages === undefined) return { ok: true, languages: [] };
    const { listed } = this;
    const read = command.deadline(LANGUAGES_LIST_MS).waitOnce(
      languages().then(
        (chosen) => (listed.languages = chosen),
        () => (listed.languages = null),
      ),
      { resolve: null },
    );
    const known = listed.languages ?? (await read);
    return known === null ? UNREAD : { ok: true, languages: inOrder(known) };
  }

  /** The boxes' settings were changed: what the list read of them before counts no more. */
  choiceChanged(): void {
    this.listed = { languages: null };
  }

  /**
   * `target` with the languages of `choice`; an own Containerfile that can't be used comes first, as without languages.
   * Without a language nothing else of the host's is read.
   */
  private async targetOf(choice: Choice, forList: boolean, left?: Deadline): Promise<ImageTarget> {
    const { own } = this.options;
    const file = (name: OwnFile) =>
      own === undefined || !own.named(name) ? null : forList ? own.list(name) : own.read(name, left);
    const withLanguages = choice.ok && choice.languages.length > 0;
    // Side by side: in box mode a helper container reads each, and the box list waits no longer for two than for one.
    const [read, admin] = await Promise.all([file("containerfile"), withLanguages ? file("claudeSettings") : null]);
    if (read?.ok === false) {
      const failure = read.run === null ? OWN_CONTAINERFILE_INVALID : FAILURES[read.run.kind];
      const detail = logLine`own Containerfile ${outside(read.path)} ${read.detail}`;
      return { ok: false, of: "containerfile", failure, detail, unread: read.unread };
    }
    if (!choice.ok) return choice;
    if (admin?.ok === false) {
      const failure = admin.run === null ? OWN_RULES_INVALID : FAILURES[admin.run.kind];
      const detail = logLine`Claude's managed settings ${outside(admin.path)} ${admin.detail}`;
      return { ok: false, of: "languages", failure, detail, unread: admin.unread };
    }
    const { languages } = choice;
    const layers: ImageLayer[] = [];
    let base = BOX_IMAGE;
    const add = (kind: ImageLayer["kind"], image: string, text: string) => {
      layers.push({ kind, image, base, text });
      base = image;
    };
    if (languages.length > 0) {
      const text = languagesContainerfile(languages, admin === null ? undefined : adminNames(admin.text));
      add("languages", languagesImageName(text), text);
    }
    if (read !== null) add("own", ownImageName(read.text, base), read.text);
    return { ok: true, image: base, layers, languages };
  }

  /**
   * The image of the languages last read as chosen, or while that is not there the one of the last finished build, for a
   * box while the chosen languages can't be read: null when neither is there, also as the first build with languages
   * never ended: the plugin's image alone would lack them; undefined when Podman did not say. On a host that never
   * built any it is the one boxes start from without them. Never throws.
   */
  private async lastFinished(left: Deadline, forList = false): Promise<string | null | undefined> {
    let last = await this.store.last();
    if (last === undefined) {
      const plain = await this.targetOf({ ok: true, languages: [] }, forList, left);
      last = plain.ok ? plain.image : null;
    }
    for (const image of new Set([(await this.store.lastChosen()) ?? null, last])) {
      const there = image === null ? null : await this.store.named(image, left);
      if (there === undefined) return undefined;
      if (there !== null) return image;
    }
    return null;
  }

  /**
   * `lastFinished` for the box about to take it, which `why` the present one can't be told is logged for; null for none.
   * Nothing is built for it, and nobody has to agree to anything. Never throws.
   */
  async standIn(why: LogText, left: Deadline): Promise<string | null> {
    const image = (await this.lastFinished(left)) ?? null;
    if (image !== null) this.options.log(logLine`box image: ${why}; the image of the last build is taken`);
    return image;
  }

  /** The name of the image boxes start from now, for the box list, or null when it cannot be told. Never throws. */
  async listImage(): Promise<string | null> {
    const target = await this.target(true);
    return target.ok ? target.image : null;
  }

  /**
   * The id of the image a box has to run from to be up to date, for the box list: the one boxes start from now. Null
   * when no box is: that image is not there, its Containerfile is not usable, or npm has newer tools than at its build
   * (B42). Undefined when Podman did not say, `TARGET_UNREAD` when the chosen languages could not be read, or a file of
   * the host's that decides the image though the plugin's image, which reads it, is there (`failed` gets why, and
   * whether Podman's time ran out). Never throws.
   */
  async currentId(failed?: ReadFailed): Promise<CurrentImage> {
    const target = await this.target(true);
    if (!target.ok && !target.unread) return null;
    // Whatever image is there: a box can't get a newer one before the choice is read.
    if (!target.ok && target.failure === LANGUAGES_UNREAD) {
      failed?.(target.detail, false);
      return TARGET_UNREAD;
    }
    const left = this.options.command.deadline(IMAGE_CHECK_TIMEOUT_MS);
    try {
      const image = await this.store.named(target.ok ? target.image : BOX_IMAGE, left, failed);
      if (image === undefined) return undefined;
      if (image !== null && !target.ok) {
        failed?.(target.detail, false);
        return TARGET_UNREAD;
      }
      return image === null || (await this.outdated(image.id)) ? null : image.id;
    } finally {
      left.release();
    }
  }

  /** Whether npm named a newer tool since the image `id` was built; not when either is not known. */
  private async outdated(id: string): Promise<boolean> {
    const { tools } = this.options;
    const built = tools === undefined ? null : await this.store.newestAtBuild(id);
    return built !== null && (await tools!.newerThan(built));
  }

  /**
   * Whether npm may be asked for newer tools (B42): there is an image to compare them with, whose build noted what npm
   * named then, and the user agreed to builds, which load from the same address (B38). Never throws.
   */
  async comparable(): Promise<boolean> {
    if (!(await this.store.anyNewestAtBuild())) return false;
    const name = await this.listImage();
    const left = this.options.command.deadline(IMAGE_CHECK_TIMEOUT_MS);
    try {
      const id = name === null ? undefined : (await this.store.named(name, left))?.id;
      if (id === undefined || (await this.store.newestAtBuild(id)) === null) return false;
    } finally {
      left.release();
    }
    return this.consent.given();
  }

  /**
   * Whether the image boxes start from now is there, was built within `RECENT_IMAGE_MS` and has the newest tools npm
   * named (B42). Never throws.
   */
  async recent(left: Deadline): Promise<boolean> {
    const target = await this.target(false, left);
    const image = target.ok ? await this.store.named(target.image, left) : null;
    if (!image || image.createdAt === null) return false;
    const age = this.now() - image.createdAt;
    return age >= 0 && age < RECENT_IMAGE_MS && !(await this.outdated(image.id));
  }

  /** Why the last try to have the image `image` ready for boxes failed (`ready`), or null when none did since. */
  missed(image: string): ImageJobFailure | null {
    return this.notReady?.image === image ? this.notReady.failure : null;
  }

  /**
   * Has the image `image`, which is there, ready for boxes: a throwaway container of it makes Podman rewrite the owners
   * of its files, once for each image (`podmanReadyArgv`). That takes minutes, in which Podman answers no other call,
   * so it is a build's last step, before the build counts as done; else it runs only for an image that a build left
   * without it. The boxes' actions wait meanwhile, and it waits for the steps of those under way (`BoxWork.alone`).
   * Null once it is ready, else why not. Never throws.
   */
  async ready(image: string, left: Deadline): Promise<ImageJobFailure | null> {
    const { failure } = await this.prepare(image, left);
    if (failure === null) await this.store.madeFrom(image);
    return failure;
  }

  private async prepare(image: string, left: Deadline): Promise<BuildEnd> {
    if (await this.isReady(image, left)) return READY;
    const { command } = this.options;
    const end = await this.work.alone(
      // Asked again: another one may have made it ready meanwhile.
      async () => ((await this.isReady(image, left)) ? READY : this.firstContainer(image, left)),
      async (idle) => {
        const wait = command.deadline(STEPS_WAIT_MS);
        await wait.wait(() => idle, { resolve: undefined });
        wait.release();
      },
    );
    this.notReady = end.failure === null ? null : { image, failure: end.failure };
    return end;
  }

  private async isReady(image: string, left: Deadline): Promise<boolean> {
    const id = (await this.store.named(image, left))?.id;
    return id !== undefined && (await this.store.ready(id));
  }

  private async firstContainer(image: string, left: Deadline): Promise<BuildEnd> {
    const id = (await this.store.named(image, left))?.id;
    if (left.passed) return { failure: "timed out", detail: logLine`timeout` };
    const limits: RunLimits = {
      timeoutMs: left.limit(left.ms),
      maxBytes: BUILD_OUTPUT_BYTES,
      whenOver: "cut",
      stderr: true,
    };
    const run = await this.options.command.podman(podmanReadyArgv(image), limits);
    if (!run.ok) return { failure: FAILURES[run.kind], detail: logLine`first container: ${run.reason}` };
    if (run.code !== 0) return { failure: BUILD_FAILED, detail: logLine`first container: ${podmanExit(run)}` };
    if (id !== undefined) await this.store.markReady(id);
    return READY;
  }

  /**
   * Removes the plugin's old images no container uses any more (`BoxImageStore.tidy`), after a build and after each
   * box that was replaced or deleted. In the background, and only while no action and no build is under way: one of
   * them may be about to start a box from an image no container uses yet. Never throws.
   */
  tidy(): void {
    this.untidy = true;
    this.tidyNow();
  }

  private tidyNow(): void {
    if (!this.untidy || !this.work.none || this.latest?.job.state === "running" || this.options.command.stopping)
      return;
    this.untidy = false;
    this.tidied = this.tidied.then(() =>
      this.work.alone(
        async () => {
          // One began since: the last to end calls again.
          if (!this.work.none || this.latest?.job.state === "running") {
            this.untidy = true;
            return;
          }
          // The choice as it is now, not the list's: what goes is gone.
          const left = this.options.command.deadline(LANGUAGES_LIST_MS);
          const choice = await this.choice(left);
          left.release();
          const target = await this.targetOf(choice, true);
          // Else it is not known which image boxes start from now, so none is known to be old.
          if (target.ok) await this.store.tidy([BOX_IMAGE, ...target.layers.map(({ image }) => image)]);
        },
        () => Promise.resolve(),
      ),
    );
  }

  /**
   * Whether a build could make the image boxes start from: no own Containerfile, or one that is usable (trouble with the
   * languages closes no start, and the build itself says what is wrong with them); also one that only the plugin's image
   * can read (box mode) while that is not built yet, as the build makes that image first and then reads it (B150).
   * `late` when that is not known only because Podman did not answer in time (B238). Never throws.
   */
  async buildable(): Promise<boolean | "late"> {
    const target = await this.target(true);
    if (target.ok || target.of === "languages") return true;
    if (this.options.own?.readInImage !== true) return false;
    const limits: RunLimits = {
      timeoutMs: IMAGE_CHECK_TIMEOUT_MS,
      maxBytes: BUILD_OUTPUT_BYTES,
      whenOver: "cut",
      stderr: false,
    };
    const plugin = await this.options.command.podman(podmanImageExistsArgv(), limits);
    const there = imageThere(plugin);
    if (there === false) return true;
    const pluginLate = !plugin.ok && plugin.kind === "timeout";
    return target.failure === FAILURES.timeout && (there === true || pluginLate) ? "late" : false;
  }

  /**
   * Whether the plugin's own work on its image holds Podman now, so nobody gets an answer of it in time (B319): a build,
   * the first container of a new image, or the clean-up of old ones.
   */
  holdsPodman(): boolean {
    return this.latest?.job.state === "running" || this.work.opened() !== null;
  }

  /** The latest build as a copy, or null before the first. */
  job(): ImageJob | null {
    return this.latest === null ? null : { ...this.latest.job };
  }

  /**
   * Why the latest build failed; null when it did not, and when it ended as what decides the languages' image could not
   * be read: that says nothing of the next one.
   */
  failedBuild(): ImageJobFailure | null {
    return this.latest === null || this.latest.unread !== null ? null : this.latest.job.reason;
  }

  /**
   * Starts the build the user confirmed in the tab's dialog, which is noted as their agreement; or says why not: the
   * stop has begun, or a build runs. Never throws.
   */
  build(): BoxActionAnswer {
    const { command } = this.options;
    if (command.stopping) return { ok: false, reason: "stopping" };
    if (this.latest?.job.state === "running") return { ok: false, reason: "busy" };
    this.begin(this.options.timeoutMs ?? IMAGE_BUILD_TIMEOUT_MS, this.consent.give());
    return { ok: true };
  }

  /**
   * The image built anew for *Set Up Again* (B30) or a new box, as the image line's job: a build under way is joined,
   * never a second one started beside it; else, once the user agreed to builds on this host (B38), one starts with at
   * most `timeoutMs` (and never more than a build's own limit). The image it made, else its fixed reason. While what
   * decides the languages' image can't be read, the box gets the image of the last finished build (`standIn`). Never
   * throws.
   */
  async fresh(timeoutMs: number): Promise<FreshImage> {
    const { command } = this.options;
    const underWay = () => (this.latest?.job.state === "running" ? this.latest : null);
    const left = command.deadline(timeoutMs);
    try {
      const choice = underWay() === null ? await this.choiceToBuild(left) : null;
      if (choice?.ok === false && choice.unread && underWay() === null) {
        const image = await this.madeReady(choice, left);
        if (image !== null) return image;
      }
      const agreed = underWay() !== null || (await this.consent.given());
      // Asked again each time: the dialog's build may have begun meanwhile.
      if (!agreed && underWay() === null)
        return { ok: false, failure: command.stopping ? STOPPED_WITH_PLUGIN : BUILD_NOT_ALLOWED };
      const running = underWay();
      if (running === null && choice?.ok === false && choice.unread)
        return { ok: false, failure: choice.failure, unread: true };
      // What the wait for the choice left; the build takes the choice that was read.
      const ms = Math.min(Math.ceil(left.left()), this.options.timeoutMs ?? IMAGE_BUILD_TIMEOUT_MS);
      const latest = running ?? this.begin(ms, undefined, choice ?? undefined);
      await latest.done;
      const { reason } = latest.job;
      // The dialog's build, or one in box mode, found that it can't be read: that is no build that failed.
      if (reason !== null && latest.unread !== null)
        return (await this.madeReady(latest.unread, left)) ?? { ok: false, failure: reason, unread: true };
      if (reason !== null) return { ok: false, failure: reason };
      return latest.image === null ? { ok: false, failure: "could not start" } : { ok: true, image: latest.image };
    } finally {
      left.release();
    }
  }

  /** The image of the last finished build, ready for boxes, as `target` can't be told (`standIn`); null for none. */
  private async madeReady(target: NoTarget, left: Deadline): Promise<FreshImage | null> {
    const image = await this.standIn(target.detail, left);
    if (image === null) return null;
    const failure = await this.ready(image, left);
    return failure === null ? { ok: true, image } : { ok: false, failure };
  }

  /**
   * Starts a build of at most `timeoutMs` as the latest job, once `noted` is over, with the languages of `choice`, or as
   * it reads them; the job and when it has ended.
   */
  private begin(timeoutMs: number, noted: Promise<void> = Promise.resolve(), choice?: Choice): LatestBuild {
    const job: ImageJob = {
      state: "running",
      reason: null,
      startedAt: new Date(this.now()).toISOString(),
      endedAt: null,
    };
    const done = noted
      .then(() => this.run(timeoutMs, choice))
      .then(({ failure, detail, image, unread }) => {
        latest.image = image;
        latest.unread = unread ?? null;
        this.options.own?.forgetList();
        Object.assign(job, {
          state: failure === null ? "done" : "failed",
          reason: failure,
          endedAt: new Date(this.now()).toISOString(),
        });
        this.options.log(
          failure === null ? logLine`box image: build: done` : logLine`box image: build: failed (${detail})`,
        );
        this.tidy();
      });
    const latest: LatestBuild = { job, done, image: null, unread: null };
    this.latest = latest;
    return latest;
  }

  /** Resolves once no build and no clean-up after one is under way. */
  async settled(): Promise<void> {
    await this.latest?.done;
    await this.tidied;
  }

  /**
   * Writes the Containerfile and runs the build, then the build of each layer on the image just made (`ImageLayer`),
   * and last the first container of the image boxes start from (`ready`), all within `timeoutMs`; how it ended, and the
   * image boxes start from once it is done. Without the languages, read here unless `known`, nothing is built. Never throws.
   */
  private async run(
    timeoutMs: number,
    known?: Choice,
  ): Promise<BuildEnd & Pick<LatestBuild, "image"> & Partial<Pick<LatestBuild, "unread">>> {
    const left = this.options.command.deadline(timeoutMs);
    try {
      const choice = known ?? (await this.choiceToBuild(left));
      const without = (target: NoTarget) => ({
        failure: target.failure,
        detail: target.detail,
        image: null,
        unread: target.of === "languages" && target.unread ? target : null,
      });
      if (!choice.ok) return without(choice);
      // Before the plugin's image is there without them.
      if (choice.languages.length > 0) await this.store.beginsWithLanguages();
      // The images there now, before this build takes their names.
      await this.store.remember(left);
      // Before the build, so a version that comes out while it runs counts as newer than it.
      const newest = (await this.options.tools?.forBuild()) ?? {};
      // Without a version there is nothing to compare the image with, so nothing is noted.
      const noteBuilt = async (image: string) =>
        Object.keys(newest).length === 0 || (await this.store.built(image, newest, left));
      const plugin = await this.build1(null, left);
      if (plugin.failure !== null) return { ...plugin, image: null };
      // In box mode the image just made is the one the box list reads the own Containerfile with.
      this.options.own?.forgetList();
      let noted = await noteBuilt(BOX_IMAGE);
      const target = await this.targetOf(choice, false, left);
      // Not read as the build's own time was over: that is a build that took too long, not one the next read ends.
      if (!target.ok) return { ...without(target), ...(left.passed ? { unread: null } : {}) };
      for (const layer of target.layers) {
        const built = await this.build1(layer, left);
        if (built.failure !== null) return { ...built, image: null };
        noted = await noteBuilt(layer.image);
      }
      const ready = await this.prepare(target.image, left);
      if (ready.failure === null) await this.store.finished(target.image);
      // Once more where Podman did not say before which image it is.
      if (!noted && !(await noteBuilt(target.image)) && !this.options.command.stopping)
        this.options.log(logLine`box image: the tools' versions at the build could not be noted`);
      return { ...ready, image: ready.failure === null ? target.image : null };
    } finally {
      left.release();
    }
  }

  /**
   * Writes the Containerfile of `layer` into its folder and builds it on its base; for null the plugin's own image.
   * Never throws.
   */
  private async build1(layer: ImageLayer | null, left: Deadline): Promise<BuildEnd> {
    const { command, data } = this.options;
    const kind = layer === null ? null : LAYERS[layer.kind];
    const failed = kind?.failed ?? BUILD_FAILED;
    const folder = join(data.dir, IMAGE_FOLDER, ...(layer === null ? [] : [layer.kind]));
    const text = layer === null ? CONTAINERFILE : layer.text;
    // An absolute folder, so the last argument can never read as an option.
    if (!isAbsolute(folder)) return { failure: "could not start", detail: outside("the data folder is not absolute") };
    const file = join(folder, CONTAINERFILE_NAME);
    try {
      await data.write(file, text, 0o644);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "error";
      return { failure: "could not start", detail: logLine`cannot write the Containerfile (${outside(code)})` };
    }
    if (left.passed) return { failure: "timed out", detail: logLine`timeout` };
    // The plugin's build first, with the whole limit the deadline started with; each layer's with what is left.
    const timeoutMs = layer === null ? left.ms : left.limit(left.ms);
    const limits = { timeoutMs, maxBytes: BUILD_OUTPUT_BYTES, whenOver: "tail", stderr: true } as const;
    const result = await command.podman(
      layer === null ? podmanBuildArgv(folder) : podmanOwnBuildArgv(folder, layer.image, layer.base),
      limits,
    );
    const detail = (text: LogText) => (kind === null ? text : logLine`${kind.is}: ${text}`);
    if (!result.ok) {
      // The build's output is cut, never over: a run that still says so failed as a build.
      const failure = result.kind === "tooMuchOutput" ? failed : FAILURES[result.kind];
      return { failure, detail: detail(result.reason) };
    }
    if (result.code !== 0)
      return { failure: failed, detail: detail(buildExit(result, { printed: kind?.printed ?? true })) };
    return { failure: null, detail: outside("") };
  }
}

/** Whether the image is there by `podman image exists`; null when it gave no plain yes or no. */
function imageThere(run: RunResult): boolean | null {
  return ProgramAnswer.ofRun(run).read({
    // Not known, never missing: the checklist's image line then says Podman's refusal (`hostLines`).
    refused: () => null,
    failed: () => null,
    answer: ({ code }) => (code === 0 ? true : code === 1 ? false : null),
  });
}

/** The text of a failed run's kind, as the build keeps it. */
const FAILURES: Record<RunFailure, ImageJobFailure> = {
  unavailable: "could not start",
  noProjectFolder: "could not start",
  noContainer: "could not start",
  noCa: "could not start",
  otherProjectData: "could not start",
  keptWithoutRecord: "could not start",
  nameTaken: "could not start",
  portTaken: "could not start",
  sharedHistoryName: "could not start",
  linkedFiles: "could not start",
  worktreesInProject: "could not start",
  boxStillThere: "could not start",
  filesInChange: "could not start",
  filesOfOthers: "could not start",
  imageBuildFailed: BUILD_FAILED,
  buildNotAllowed: "could not start",
  ownContainerfile: OWN_CONTAINERFILE_INVALID,
  ownBuildFailed: OWN_BUILD_FAILED,
  languagesBuildFailed: LANGUAGES_BUILD_FAILED,
  languagesUnread: LANGUAGES_UNREAD,
  ownRules: OWN_RULES_INVALID,
  // A build starts no box: pasta never runs in it.
  pastaTooOld: "could not start",
  noSystemdRun: "could not start",
  cannotStart: "could not start",
  refused: "could not start",
  timeout: "timed out",
  signal: "ended by a signal",
  // The build's output is cut, never over: a run that still says so failed as a build.
  tooMuchOutput: BUILD_FAILED,
  stopped: STOPPED_WITH_PLUGIN,
};
