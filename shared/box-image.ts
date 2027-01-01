import { z } from "zod";
import {
  BUILD_FAILED,
  LANGUAGES_BUILD_FAILED,
  LANGUAGES_UNREAD,
  OWN_BUILD_FAILED,
  OWN_CONTAINERFILE_INVALID,
  OWN_RULES_INVALID,
  STOPPED_WITH_PLUGIN,
} from "./box-actions";
import { BOX_LANGUAGES } from "./box-languages";

/*
 * The box image of the built-in Podman way, as the boxes answer shows it: whether the image of this plugin version
 * exists and how its latest build went. The build itself: `server/box-image.ts`.
 */

/** How long a build may take; then its process group is killed. The tab's texts say it from here. */
export const IMAGE_BUILD_TIMEOUT_MS = 30 * 60_000;
/** How long a build usually takes, as the tab's texts say it. */
export const IMAGE_BUILD_USUALLY = "1 to 20 minutes";

/** Where the image build is: under way, done (Podman ended 0) or failed (see `IMAGE_JOB_FAILURES`). */
export const IMAGE_JOB_STATES = ["running", "done", "failed"] as const;

/** Why an image build failed: a fixed text, never anything Podman printed. */
export const IMAGE_JOB_FAILURES = [
  BUILD_FAILED,
  "timed out",
  "ended by a signal",
  "could not start",
  STOPPED_WITH_PLUGIN,
  OWN_CONTAINERFILE_INVALID,
  OWN_BUILD_FAILED,
  LANGUAGES_BUILD_FAILED,
  LANGUAGES_UNREAD,
  OWN_RULES_INVALID,
] as const;
export type ImageJobFailure = (typeof IMAGE_JOB_FAILURES)[number];

/** The latest image build. Holds nothing Podman printed. */
export const imageJobSchema = z.object({
  state: z.enum(IMAGE_JOB_STATES),
  /** Only for `failed`. */
  reason: z.enum(IMAGE_JOB_FAILURES).nullable(),
  startedAt: z.string(),
  /** Null while it runs. */
  endedAt: z.string().nullable(),
});
export type ImageJob = z.output<typeof imageJobSchema>;

/**
 * The image line of the boxes answer, only in built-in mode with Podman on the PATH: `present` whether the image boxes
 * start from exists (null when Podman could not say), `own` whether that is the image of the host's own Containerfile
 * built on the plugin's, `askFirst` whether the user has yet to agree to builds on this host, so only the build dialog
 * builds, whether or not the image is there (false while `present` is null, invariant B38), `job` the latest build since
 * the plugin started, `languagesMissing` the chosen languages the finished image lacks, by its label: null when that, or
 * what decides which image it is, could not be read; left out when it lacks none, when none is chosen, and while the
 * image is not built.
 */
export const boxImageSchema = z.object({
  present: z.boolean().nullable(),
  own: z.boolean(),
  askFirst: z.boolean(),
  job: imageJobSchema.nullable(),
  languagesMissing: z.array(z.enum(BOX_LANGUAGES)).max(BOX_LANGUAGES.length).nullable().optional(),
});
export type BoxImageLine = z.output<typeof boxImageSchema>;
