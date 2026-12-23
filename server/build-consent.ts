import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { BOX_IMAGE_REPOSITORIES } from "./box-image";
import { ProgramAnswer, type BoxCommand } from "./box-command";
import type { DataFolder } from "./data-dir";
import { logLine, outside, type LogText } from "./log-text";
import { podmanPluginImagesArgv } from "./podman-boxes";

/*
 * Whether the user of this host agreed that the plugin builds the box image, which downloads software (invariant B38):
 * the confirmed dialog of *Build Image…* or of *Set Up Box Mode…*, noted in the plugin's data folder. Until then only
 * that dialog's build runs; afterwards the plugin also builds by itself, the image of a new version too.
 */

/** The note in the plugin's data folder. */
export const BUILD_CONSENT_FILE = "image-build-allowed.json";
/** How long Podman may take to list the plugin's images. */
const IMAGES_TIMEOUT_MS = 5_000;

const noteSchema = z.object({ agreedAt: z.string().min(1) });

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

  /**
   * Whether the user agreed: the note says so, or a box image of any version of the plugin is there (one that had it
   * built before there was a note), which is then noted, so it holds once that image is gone. A note that cannot be
   * read or says something else is no agreement. Null while Podman gives no list of its images: not known, so nothing
   * is built, but the user is not taken for one who never agreed either. Never throws.
   */
  async given(): Promise<boolean | null> {
    if (await this.noted()) return true;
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
          logLine`box image: Podman did not list its images (${listed.why}), so whether a build is allowed is not known`,
        );
      this.unlisted = true;
      return null;
    }
    this.unlisted = false;
    const built = listed.names.some((name) => BOX_IMAGE_REPOSITORIES.includes(name));
    if (built) await this.give();
    return built;
  }

  /** Notes that the user agreed; one that cannot be written is logged, and the user is asked again. Never throws. */
  async give(): Promise<void> {
    const { data, log, now } = this.options;
    if (await this.noted()) return;
    const note = { agreedAt: new Date(now()).toISOString() } satisfies z.output<typeof noteSchema>;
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

  private async noted(): Promise<boolean> {
    try {
      return noteSchema.safeParse(JSON.parse(await readFile(this.path, "utf8"))).success;
    } catch {
      return false;
    }
  }
}
