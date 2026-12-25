import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { DataFolder } from "./data-dir";
import { logLine, outside, type LogText } from "./log-text";

/*
 * Whether the user of this host agreed that the plugin builds the box image, which downloads software (invariant B38):
 * the confirmed dialog of *Build Image…* or of *Set Up Box Mode…*, noted in the plugin's data folder. Until then only
 * that dialog's build runs, also while an image is there already; afterwards the plugin also builds by itself, the image
 * of a new version too.
 */

/** The note in the plugin's data folder. */
export const BUILD_CONSENT_FILE = "image-build-allowed.json";

const noteSchema = z.object({ agreedAt: z.string().min(1) });

export interface BuildConsentOptions {
  data: DataFolder;
  log: (text: LogText) => void;
  now: () => number;
}

export class BuildConsent {
  constructor(private readonly options: BuildConsentOptions) {}

  /** Whether the user agreed: the note says so. One that cannot be read or says something else is none. Never throws. */
  async given(): Promise<boolean> {
    try {
      return noteSchema.safeParse(JSON.parse(await readFile(this.path, "utf8"))).success;
    } catch {
      return false;
    }
  }

  /** Notes that the user agreed; one that cannot be written is logged, and the user is asked again. Never throws. */
  async give(): Promise<void> {
    const { data, log, now } = this.options;
    if (await this.given()) return;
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
}
