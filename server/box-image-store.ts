import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ProgramAnswer, type BoxCommand, type RunLimits } from "./box-command";
import { BOX_IMAGE, BOX_IMAGE_REPOSITORIES } from "./box-image";
import type { DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import { logLine, outside, type LogText } from "./log-text";
import { toolVersionsSchema, type ToolVersions } from "./newest-tools";
import { podmanExit } from "./podman-exit";
import {
  hostImages,
  leftHelpers,
  podmanAllImagesArgv,
  podmanBoxImagesArgv,
  podmanHelpersArgv,
  podmanRemoveHelperArgv,
  podmanRemoveImageArgv,
  podmanUsedImagesArgv,
  usedImages,
  type HostImage,
  type PodmanArgv,
} from "./podman-boxes";
import { wallMs } from "./time";

/*
 * Which images on this host are the plugin's, by their ids (invariant B28): the one an image name means now, those a
 * box can start from at once, and the old ones that go. The ids are noted in the plugin's data folder, as a build
 * takes the name from the image before it. Not a label: an image somebody builds on the plugin's would inherit it.
 */

/** The note in the plugin's data folder. */
export const BOX_IMAGES_FILE = "box-images.json";
/** How long a list of images or containers may take, and the most of it that is read. */
const LIST_LIMITS: RunLimits = { timeoutMs: 30_000, maxBytes: 8 << 20, whenOver: "fail", stderr: true };
/** How long the removal of one image, some GB, may take. */
const REMOVE_LIMITS: RunLimits = { timeoutMs: 5 * 60_000, maxBytes: 64 * 1024, whenOver: "cut", stderr: false };
/**
 * How old a helper container has to be to count as left behind: well past the longest limit of one, the half hour and
 * some minutes of a *Set Up Again*, so none that is about to start is taken.
 */
const HELPER_LEFT_MS = 60 * 60_000;

const idSchema = z.string().regex(/^[0-9a-f]{64}$/);
const notedSchema = z.object({
  /** Whether a box starts from the image at once. */
  ready: z.boolean(),
  /** What npm named as the tools' newest versions right before the image was built; none for one that isn't known of. */
  newest: toolVersionsSchema.optional(),
});
type Noted = z.output<typeof notedSchema>;

/** Whether `name` is one a build of the plugin gave, of any version. */
const pluginName = (name: string): boolean =>
  BOX_IMAGE_REPOSITORIES.some((repository) => name.startsWith(`${repository}:`));

const noteSchema = z.object({
  images: z.array(notedSchema.extend({ id: idSchema })),
  /** What `last` answers; left out for undefined. */
  last: z.string().refine(pluginName).nullable().optional(),
  /** What `lastChosen` answers; left out for undefined. */
  chosen: z.string().refine(pluginName).optional(),
});

/** Gets why Podman gave no list, and whether it was that its time ran out. */
export type ReadFailed = (why: LogText, late: boolean) => void;

export interface BoxImageStoreOptions {
  command: Pick<BoxCommand, "podman" | "stopping">;
  data: DataFolder;
  log: (text: LogText) => void;
  now?: () => number;
}

export class BoxImageStore {
  /** The plugin's images by id; read from the note once, then kept here. */
  private noted: Promise<Map<string, Noted>> | null = null;
  /** What `last` answers, once the note is read. */
  private finishedLast: string | null | undefined;
  /** What `lastChosen` answers, once the note is read. */
  private chosen: string | undefined;
  /** The latest write of the note: the next one waits for it, so an older state never lands after a newer one. */
  private saved: Promise<void> = Promise.resolve();

  constructor(private readonly options: BoxImageStoreOptions) {}

  /** The image `name` means now, null when there is none, undefined when Podman gave no list (`failed` gets why, and whether its time ran out). Never throws. */
  async named(name: string, left?: Deadline, failed?: ReadFailed): Promise<HostImage | null | undefined> {
    const images = await this.images(podmanBoxImagesArgv(), left, failed);
    return images === null ? undefined : (images.find((image) => image.names.includes(name)) ?? null);
  }

  /** Notes the images that have a name of the plugin now, before a build takes it from them. Never throws. */
  async remember(left?: Deadline): Promise<void> {
    await this.note((await this.images(podmanBoxImagesArgv(), left)) ?? []);
  }

  /** Whether a box starts from the image `id` at once (`BoxImage.ready`). Never throws. */
  async ready(id: string): Promise<boolean> {
    return (await this.known()).get(id)?.ready === true;
  }

  /** Notes that a box starts from the image `id` at once. Never throws. */
  async markReady(id: string): Promise<void> {
    const known = await this.known();
    const noted = known.get(id);
    if (noted?.ready === true) return;
    known.set(id, { ...noted, ready: true });
    await this.save(known);
  }

  /**
   * The name of the image boxes start from by the last build that finished, or while none did by a box made: what a box
   * gets while the chosen languages can't be read (`BoxImage.standIn`). Undefined when none was noted and no build with
   * languages ever began, null when one began and none has finished, or the note can't be read. Never throws.
   */
  async last(): Promise<string | null | undefined> {
    await this.known();
    return this.finishedLast;
  }

  /**
   * The name of the image of the languages last read as chosen, whether or not it is there: it goes before `last`, which
   * a build for another choice made since. Undefined for none. Never throws.
   */
  async lastChosen(): Promise<string | undefined> {
    await this.known();
    return this.chosen;
  }

  /** Notes `name` as `lastChosen`; not on a host without a `last`, which has only the one image. Never throws. */
  async chose(name: string): Promise<void> {
    const known = await this.known();
    if (this.finishedLast === undefined || this.chosen === name) return;
    this.chosen = name;
    await this.save(known);
  }

  /** Notes `name` as `last`, and as `lastChosen`: boxes start from it at once. Never throws. */
  async finished(name: string): Promise<void> {
    const known = await this.known();
    if (this.finishedLast === name && this.chosen === name) return;
    this.finishedLast = this.chosen = name;
    await this.save(known);
  }

  /** Notes that a box was made from `name`: as `finished`, but only while no build has. Never throws. */
  async madeFrom(name: string): Promise<void> {
    if (((await this.last()) ?? null) === null) await this.finished(name);
  }

  /** Notes that a build with languages begins: from now on the plugin's image alone may lack them. Never throws. */
  async beginsWithLanguages(): Promise<void> {
    const known = await this.known();
    if (this.finishedLast !== undefined) return;
    this.finishedLast = null;
    await this.save(known);
  }

  /** Whether any image's versions at its build are noted; asks Podman nothing. Never throws. */
  async anyNewestAtBuild(): Promise<boolean> {
    return [...(await this.known()).values()].some(({ newest }) => newest !== undefined);
  }

  /** What npm named as newest when the image `id` was built, null when that was not noted. Never throws. */
  async newestAtBuild(id: string): Promise<ToolVersions | null> {
    return (await this.known()).get(id)?.newest ?? null;
  }

  /**
   * Notes that the image `name` was just built, with what npm named as newest before that; false when Podman did not
   * say which image that is. Never throws.
   */
  async built(name: string, newest: ToolVersions, left?: Deadline): Promise<boolean> {
    const id = (await this.named(name, left))?.id;
    if (id === undefined) return false;
    const known = await this.known();
    known.set(id, { ready: false, ...known.get(id), newest });
    await this.save(known);
    return true;
  }

  /**
   * Removes the noted images no container uses, but for those with a name in `keep`, whose last is the one boxes start
   * from now, and those that somebody gave a name of their own; first the helper containers left behind, which would keep theirs. Nothing goes while this version's image is not there, whose name also says that builds are allowed
   * (B38). Podman itself refuses an image a container uses or another image is built on, so one that came into use
   * meanwhile stays, for the next time. Never throws.
   */
  async tidy(keep: readonly string[]): Promise<void> {
    const { command, log } = this.options;
    const before = [...(await this.known()).keys()];
    const images = await this.images(podmanAllImagesArgv());
    if (images === null || !images.some(({ names }) => names.includes(BOX_IMAGE))) return;
    await this.note(images.filter(({ names }) => names.some(pluginName)));
    await this.removeLeftHelpers();
    const used = await this.used();
    if (used === null) return;
    const known = await this.known();
    const old = images
      .filter(({ id, names }) => known.has(id) && !used.has(id) && names.every(pluginName))
      .filter(({ names }) => !names.some((name) => keep.includes(name)))
      // The newest first: an own image goes before the plugin's it was built on.
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    for (const { id, names } of old) {
      if (command.stopping) return;
      const run = await command.podman(podmanRemoveImageArgv(id), REMOVE_LIMITS);
      // Gone, and no box can take it any more.
      if (run.ok && run.code <= 1 && names.some((name) => name === this.finishedLast))
        await this.finished(keep.at(-1)!);
      // 0 gone, 1 gone before (with the image built on it), 2 in use.
      if (run.ok && run.code <= 2) continue;
      if (!command.stopping)
        log(logLine`box image: an old image could not be removed (${run.ok ? outside(run.code) : run.reason})`);
    }
    // Forgotten once gone: by the list before, so one that just went is forgotten the next time, and one a build made
    // since is not taken for gone.
    const there = new Set(images.map(({ id }) => id));
    const gone = before.filter((id) => !there.has(id));
    for (const id of gone) known.delete(id);
    if (gone.length > 0) await this.save(known);
  }

  /** Removes the plugin's helper containers Podman made after their call had ended, so never started nor removed. */
  private async removeLeftHelpers(): Promise<void> {
    const { command, log, now = wallMs } = this.options;
    const before = now() - HELPER_LEFT_MS;
    const left = await this.listed(podmanHelpersArgv(), (stdout) => leftHelpers(stdout, before));
    for (const id of left ?? []) {
      if (command.stopping) return;
      const run = await command.podman(podmanRemoveHelperArgv(id), LIST_LIMITS);
      // 0 gone, 1 gone before, 2 runs by now.
      if (run.ok && run.code <= 2) continue;
      if (!command.stopping)
        log(
          logLine`box image: a helper container left behind could not be removed (${run.ok ? outside(run.code) : run.reason})`,
        );
      // When Podman gives no answer, no further one is asked for: box actions wait for each.
      if (!run.ok) return;
    }
  }

  private async note(images: readonly HostImage[]): Promise<void> {
    const known = await this.known();
    const fresh = images.filter(({ id }) => !known.has(id));
    for (const { id } of fresh) known.set(id, { ready: false });
    if (fresh.length > 0) await this.save(known);
  }

  /** The ids of the images any container uses, also a stopped one or one that is no box; null without an answer. */
  private used(): Promise<Set<string> | null> {
    return this.listed(podmanUsedImagesArgv(), usedImages);
  }

  private images(argv: PodmanArgv, left?: Deadline, failed?: ReadFailed): Promise<HostImage[] | null> {
    return this.listed(argv, hostImages, left, failed);
  }

  /** What `read` makes of the list Podman printed; null when it gave none, and `failed` gets why. */
  private async listed<T>(
    argv: PodmanArgv,
    read: (stdout: string) => T | null,
    left?: Deadline,
    failed?: ReadFailed,
  ): Promise<T | null> {
    if (left?.passed) return null;
    const timeoutMs = left?.limit(LIST_LIMITS.timeoutMs) ?? LIST_LIMITS.timeoutMs;
    const run = await this.options.command.podman(argv, { ...LIST_LIMITS, timeoutMs });
    if (!run.ok) failed?.(run.reason, run.kind === "timeout");
    else if (run.code !== 0) failed?.(podmanExit(run), false);
    return ProgramAnswer.ofRun(run).read({
      refused: () => null,
      failed: () => null,
      answer: ({ code, stdout }) => (code === 0 ? read(stdout) : null),
    });
  }

  private get path(): string {
    return join(this.options.data.dir, BOX_IMAGES_FILE);
  }

  /** A note that is not there or cannot be read names no image: its old images then stay. */
  private known(): Promise<Map<string, Noted>> {
    return (this.noted ??= readFile(this.path, "utf8")
      .then((text) => {
        const { images, last, chosen } = noteSchema.parse(JSON.parse(text));
        this.finishedLast = last;
        this.chosen = chosen;
        return new Map(images.map(({ id, ...noted }) => [id, noted]));
      })
      .catch((error: unknown) => {
        // Not there: no build was ever noted. Not readable: which one was the last is not known.
        this.finishedLast = (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? undefined : null;
        return new Map<string, Noted>();
      }));
  }

  /** Writes the note; when that fails, what this plugin knows still holds until it ends. */
  private save(known: ReadonlyMap<string, Noted>): Promise<void> {
    return (this.saved = this.saved.then(() => this.write(known)));
  }

  private async write(known: ReadonlyMap<string, Noted>): Promise<void> {
    const images = [...known].map(([id, noted]) => ({ id, ...noted }));
    const { finishedLast: last, chosen } = this;
    const note = {
      images,
      ...(last === undefined ? {} : { last }),
      ...(chosen === undefined ? {} : { chosen }),
    } satisfies z.output<typeof noteSchema>;
    try {
      await this.options.data.write(this.path, `${JSON.stringify(note)}\n`, 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "error";
      this.options.log(logLine`box image: the plugin's images could not be noted (${outside(code)})`);
    }
  }
}
