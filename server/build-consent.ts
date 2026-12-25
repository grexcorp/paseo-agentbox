import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { BOX_IMAGE_REPOSITORIES } from "./box-image";
import { ProgramAnswer, type BoxCommand } from "./box-command";
import type { BuildAsk } from "../shared/box-image";
import type { DataFolder } from "./data-dir";
import { logLine, outside, type LogText } from "./log-text";
import { podmanPluginImagesArgv } from "./podman-boxes";

/*
 * Whether the user of this host agreed that the plugin builds the box image, which downloads software (invariant B38):
 * the confirmed dialog of *Build Image…* or of *Set Up Box Mode…*, noted in the plugin's data folder. Until then only
 * that dialog's build runs; afterwards the plugin also builds by itself, the image of a new version too. Nothing else
 * is an agreement: not an image that is there, nor the note of 1.0.0, which it also wrote for such an image.
 */

/** The note in the plugin's data folder. */
export const BUILD_CONSENT_FILE = "image-build-allowed.json";
/** How long Podman may take to list the plugin's images. */
const IMAGES_TIMEOUT_MS = 5_000;

const noteSchema = z.object({ agreedAt: z.string().min(1), by: z.literal("dialog") });
/** The note of 1.0.0, which does not say whether a dialog was confirmed. */
const earlierNoteSchema = z.object({ agreedAt: z.string().min(1) });

export interface BuildConsentOptions {
  command: Pick<BoxCommand, "podman" | "stopping">;
  data: DataFolder;
  log: (text: LogText) => void;
  now: () => number;
}

export class BuildConsent {
  constructor(private readonly options: BuildConsentOptions) {}

  /** Whether the log said that Podman gives no list; again only after it gave one. */
  private unlisted = false;

  /** Whether the user agreed in a dialog. A note that cannot be read or says something else is none. Never throws. */
  async given(): Promise<boolean> {
    return noteSchema.safeParse(await this.note()).success;
  }

  /**
   * Whether the user has to be asked before the plugin builds by itself: `first` on a host where it never built,
   * `again` where an earlier version did (its note, or a box image of any version). `again` also while Podman gives no
   * list of its images: the user is not taken for one who never had an image, which closes every start. Never throws.
   */
  async ask(): Promise<BuildAsk> {
    const note = await this.note();
    if (noteSchema.safeParse(note).success) return false;
    if (earlierNoteSchema.safeParse(note).success) return "again";
    const { command, log } = this.options;
    const run = await command.podman(podmanPluginImagesArgv(), {
      timeoutMs: IMAGES_TIMEOUT_MS,
      maxBytes: 64 * 1024,
      whenOver: "cut",
      stderr: false,
    });
    const no = (why: LogText) => ({ ok: false, why }) as const;
    const listed = ProgramAnswer.ofRun(run).read({
      refused: no,
      failed: no,
      answer: ({ code, stdout }) =>
        code === 0 ? ({ ok: true, names: stdout.split("\n") } as const) : no(logLine`exit ${outside(code)}`),
    });
    if (!listed.ok) {
      if (!this.unlisted && !command.stopping)
        log(
          logLine`box image: Podman did not list its images (${listed.why}), so whether one was built here before is not known`,
        );
      this.unlisted = true;
      return "again";
    }
    this.unlisted = false;
    return listed.names.some((name) => BOX_IMAGE_REPOSITORIES.includes(name)) ? "again" : "first";
  }

  /** Notes that the user agreed; one that cannot be written is logged, and the user is asked again. Never throws. */
  async give(): Promise<void> {
    const { data, log, now } = this.options;
    if (await this.given()) return;
    const note = { agreedAt: new Date(now()).toISOString(), by: "dialog" } satisfies z.output<typeof noteSchema>;
    try {
      await data.write(this.path, `${JSON.stringify(note)}\n`, 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "error";
      log(logLine`box image: that the build is allowed could not be noted (${outside(code)})`);
    }
  }

  private get path(): string {
    return join(this.options.data.dir, BUILD_CONSENT_FILE);
  }

  /** What the note holds, or null when there is none to read. */
  private async note(): Promise<unknown> {
    try {
      return JSON.parse(await readFile(this.path, "utf8"));
    } catch {
      return null;
    }
  }
}
