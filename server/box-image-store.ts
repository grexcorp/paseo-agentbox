import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ProgramAnswer, type BoxCommand, type RunLimits } from "./box-command";
import { BOX_IMAGE, BOX_IMAGE_REPOSITORIES } from "./box-image";
import type { DataFolder } from "./data-dir";
import type { Deadline } from "./deadline";
import { logLine, outside, type LogText } from "./log-text";
import {
  hostImages,
  podmanAllImagesArgv,
  podmanBoxImagesArgv,
  podmanRemoveImageArgv,
  podmanUsedImagesArgv,
  usedImages,
  type HostImage,
  type PodmanArgv,
} from "./podman-boxes";

/*
 * Which images on this host are the plugin's, by their ids (invariant B28): the one an image name means now, those a
 * box can start from at once, and the old ones that go. The ids are noted in the plugin's data folder, as a build
 * takes the name from the image before it. Not a label: an image somebody builds on the plugin's would inherit it.
 */

/** The note in the plugin's data folder. */
export const BOX_IMAGES_FILE = "box-images.json";
/** How long a list of images or containers may take, and the most of it that is read. */
const LIST_LIMITS: RunLimits = { timeoutMs: 30_000, maxBytes: 8 << 20, whenOver: "fail", stderr: false };
/** How long the removal of one image, some GB, may take. */
const REMOVE_LIMITS: RunLimits = { timeoutMs: 5 * 60_000, maxBytes: 64 * 1024, whenOver: "cut", stderr: false };

const idSchema = z.string().regex(/^[0-9a-f]{64}$/);
const noteSchema = z.object({ images: z.array(z.object({ id: idSchema, ready: z.boolean() })) });

/** Whether `name` is one a build of the plugin gave, of any version. */
const pluginName = (name: string): boolean =>
  BOX_IMAGE_REPOSITORIES.some((repository) => name.startsWith(`${repository}:`));

export interface BoxImageStoreOptions {
  command: Pick<BoxCommand, "podman" | "stopping">;
  data: DataFolder;
  log: (text: LogText) => void;
}

export class BoxImageStore {
  /** The plugin's images by id, and whether a box starts from each at once; read from the note once, then kept here. */
  private noted: Promise<Map<string, boolean>> | null = null;

  constructor(private readonly options: BoxImageStoreOptions) {}

  /** The image `name` means now, null when there is none, undefined when Podman gave no list. Never throws. */
  async named(name: string, left?: Deadline): Promise<HostImage | null | undefined> {
    const images = await this.images(podmanBoxImagesArgv(), left);
    return images === null ? undefined : (images.find((image) => image.names.includes(name)) ?? null);
  }

  /** Notes the images that have a name of the plugin now, before a build takes it from them. Never throws. */
  async remember(left?: Deadline): Promise<void> {
    await this.note((await this.images(podmanBoxImagesArgv(), left)) ?? []);
  }

  /** Whether a box starts from the image `id` at once (`BoxImage.ready`). Never throws. */
  async ready(id: string): Promise<boolean> {
    return (await this.known()).get(id) === true;
  }

  /** Notes that a box starts from the image `id` at once. Never throws. */
  async markReady(id: string): Promise<void> {
    const known = await this.known();
    if (known.get(id) === true) return;
    known.set(id, true);
    await this.save(known);
  }

  /**
   * Removes the noted images no container uses, but for those with a name in `keep` and those that somebody gave a name
   * of their own. Nothing goes while this version's image is not there, whose name also says that builds are allowed
   * (B38). Podman itself refuses an image a container uses or another image is built on, so one that came into use
   * meanwhile stays, for the next time. Never throws.
   */
  async tidy(keep: readonly string[]): Promise<void> {
    const { command, log } = this.options;
    const images = await this.images(podmanAllImagesArgv());
    if (images === null || !images.some(({ names }) => names.includes(BOX_IMAGE))) return;
    await this.note(images.filter(({ names }) => names.some(pluginName)));
    const used = await this.used();
    if (used === null) return;
    const known = await this.known();
    const old = images
      .filter(({ id, names }) => known.has(id) && !used.has(id) && names.every(pluginName))
      .filter(({ names }) => !names.some((name) => keep.includes(name)))
      // The newest first: an own image goes before the plugin's it was built on.
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    for (const { id } of old) {
      if (command.stopping) return;
      const run = await command.podman(podmanRemoveImageArgv(id), REMOVE_LIMITS);
      // 0 gone, 1 gone before (with the image built on it), 2 in use.
      if (run.ok && run.code <= 2) continue;
      if (!command.stopping)
        log(logLine`box image: an old image could not be removed (${run.ok ? outside(run.code) : run.reason})`);
    }
    // Forgotten once gone: by the list before, so one that just went is forgotten the next time.
    const there = new Set(images.map(({ id }) => id));
    const gone = [...known.keys()].filter((id) => !there.has(id));
    for (const id of gone) known.delete(id);
    if (gone.length > 0) await this.save(known);
  }

  private async note(images: readonly HostImage[]): Promise<void> {
    const known = await this.known();
    const fresh = images.filter(({ id }) => !known.has(id));
    for (const { id } of fresh) known.set(id, false);
    if (fresh.length > 0) await this.save(known);
  }

  /** The ids of the images any container uses, also a stopped one or one that is no box; null without an answer. */
  private used(): Promise<Set<string> | null> {
    return this.listed(podmanUsedImagesArgv(), usedImages);
  }

  private images(argv: PodmanArgv, left?: Deadline): Promise<HostImage[] | null> {
    return this.listed(argv, hostImages, left);
  }

  /** What `read` makes of the list Podman printed; null when it gave none. */
  private async listed<T>(argv: PodmanArgv, read: (stdout: string) => T | null, left?: Deadline): Promise<T | null> {
    if (left?.passed) return null;
    const timeoutMs = left?.limit(LIST_LIMITS.timeoutMs) ?? LIST_LIMITS.timeoutMs;
    const run = await this.options.command.podman(argv, { ...LIST_LIMITS, timeoutMs });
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
  private known(): Promise<Map<string, boolean>> {
    return (this.noted ??= readFile(this.path, "utf8")
      .then((text) => new Map(noteSchema.parse(JSON.parse(text)).images.map(({ id, ready }) => [id, ready])))
      .catch(() => new Map<string, boolean>()));
  }

  /** Writes the note; when that fails, what this plugin knows still holds until it ends. */
  private async save(known: ReadonlyMap<string, boolean>): Promise<void> {
    const note = { images: [...known].map(([id, ready]) => ({ id, ready })) } satisfies z.output<typeof noteSchema>;
    try {
      await this.options.data.write(this.path, `${JSON.stringify(note)}\n`, 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "error";
      this.options.log(logLine`box image: the plugin's images could not be noted (${outside(code)})`);
    }
  }
}
