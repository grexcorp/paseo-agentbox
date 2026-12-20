import { isAbsolute, join } from "node:path";
import { BUILD_FAILED, STOPPED_WITH_PLUGIN, type BoxActionAnswer } from "../shared/box-actions";
import { IMAGE_BUILD_TIMEOUT_MS, type BoxImageLine, type ImageJob, type ImageJobFailure } from "../shared/box-image";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import type { BoxCommand, RunFailure, RunResult } from "./box-command";
import type { DataFolder } from "./data-dir";
import { logLine, outside, type LogText } from "./log-text";
import { wallMs } from "./time";

/*
 * The box image of the built-in Podman way (spec S5, "Image"): the plugin's own Containerfile, the image's name with
 * the plugin version in its tag, whether it exists, and its build as a job. The Containerfile is part of the server
 * bundle, as Paseo loads the plugin from a bundle and the server knows no folder of its own; the build writes it
 * into the plugin's data folder and has Podman build from there, through the one runner of `server/box-command.ts`
 * (no shell, the program check, the stop). No registry: the image is built on the host, never pulled whole. With a
 * box command the image is the host's and this module runs nothing.
 */

/** The box image's Containerfile: a Node base with Git, Claude Code and Codex, run as the box user 1000:1000. */
export const CONTAINERFILE = `# The box image of the Paseo plugin "Agent Vault for Infisical", built by the plugin with Podman on this host.
FROM docker.io/library/node:22-bookworm-slim
RUN apt-get update \\
 && apt-get install -y --no-install-recommends ca-certificates curl git less procps ripgrep \\
 && rm -rf /var/lib/apt/lists/*
RUN npm install --global @anthropic-ai/claude-code @openai/codex \\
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

/** The image of this plugin version: the one the build makes and a box is up to date with (`imageCurrent`). */
export const BOX_IMAGE = `localhost/paseo-agent-vault-box:${imageTag(PLUGIN_VERSION)}`;

/** The box command's argv for the image check; only the built-in way answers it (`server/podman-boxes.ts`). */
export const IMAGE_EXISTS_ARGV = Object.freeze(["image-exists"] as const);

declare const builtHere: unique symbol;
/** The box command's argv for the build from `folder`; only `imageBuildArgv` makes one. */
export type ImageBuildArgv = readonly ["image-build", string] & { readonly [builtHere]: true };

/** The build's argv for the absolute folder `folder`, frozen; null for a folder that is not absolute. Pure. */
export function imageBuildArgv(folder: string): ImageBuildArgv | null {
  return isAbsolute(folder) ? (Object.freeze(["image-build", folder]) as unknown as ImageBuildArgv) : null;
}

/** Podman's argv for the image check and the build (`podman image exists`, `podman build`). Pure. */
export function podmanImageArgv(argv: typeof IMAGE_EXISTS_ARGV | ImageBuildArgv): readonly string[] {
  if (argv[0] === "image-exists") return Object.freeze(["image", "exists", BOX_IMAGE]);
  const folder = argv[1];
  // Fresh layers and a fresh base, so a build again brings current tools; the folder holds only the Containerfile.
  return Object.freeze([
    "build",
    "--no-cache",
    "--pull=newer",
    `--file=${join(folder, CONTAINERFILE_NAME)}`,
    `--tag=${BOX_IMAGE}`,
    folder,
  ]);
}

/** How long the image check may take. */
export const IMAGE_CHECK_TIMEOUT_MS = 5_000;
/** The most read of the build's output, only to drain it; it is never kept. */
const BUILD_OUTPUT_BYTES = 64 * 1024;

/** The folder in the plugin's data folder the build writes the Containerfile into and builds from. */
export const IMAGE_FOLDER = "box-image";
/** The Containerfile's name in that folder. */
const CONTAINERFILE_NAME = "Containerfile";

export interface BoxImageOptions {
  /** The one runner of Podman, shared with the list and the actions; it holds the stop check. */
  command: BoxCommand;
  /** The plugin's data folder: the build's folder lives in it. */
  data: DataFolder;
  log: (text: LogText) => void;
  now?: () => number;
  /** Replaces `IMAGE_BUILD_TIMEOUT_MS`, for tests. */
  timeoutMs?: number;
}

/**
 * The image line and its build. One build at a time; the latest one is kept until the next starts. A build is asked
 * for only after the tab's dialog, and answered at once; the job runs on and shows in the boxes answer. Podman's
 * output is never read into a job, an answer or the log: a failure is one of `IMAGE_JOB_FAILURES`, and the log line
 * names the exit code or the runner's reason.
 */
export class BoxImage {
  private latest: { job: ImageJob; done: Promise<void> } | null = null;
  private readonly now: () => number;

  constructor(private readonly options: BoxImageOptions) {
    this.now = options.now ?? wallMs;
  }

  /**
   * The image line: null with a box command, or when Podman is not there; else whether the image exists (null when
   * `podman image exists` gave no plain yes or no) and the latest build. Never throws; logs nothing, as the box list
   * read alongside logs a Podman the check refuses.
   */
  async read(): Promise<BoxImageLine | null> {
    const { command } = this.options;
    const program = command.program();
    if (!program.ok || program.way !== "builtIn") return null;
    const result = await command.run(IMAGE_EXISTS_ARGV, {
      timeoutMs: IMAGE_CHECK_TIMEOUT_MS,
      maxBytes: BUILD_OUTPUT_BYTES,
      whenOver: "cut",
      stderr: false,
    });
    if (!result.ok && (result.kind === "unavailable" || result.kind === "notOffered")) return null;
    const present = !result.ok ? null : result.code === 0 ? true : result.code === 1 ? false : null;
    return { present, job: this.job() };
  }

  /** The latest build as a copy, or null before the first. */
  job(): ImageJob | null {
    return this.latest === null ? null : { ...this.latest.job };
  }

  /** Starts a build, or says why not: the stop has begun, a box command is set, or a build runs. Never throws. */
  build(): BoxActionAnswer {
    const { command } = this.options;
    if (command.stopping) return { ok: false, reason: "stopping" };
    const program = command.program();
    if (!program.ok || program.way !== "builtIn") return { ok: false, reason: "unavailable" };
    if (this.latest?.job.state === "running") return { ok: false, reason: "busy" };
    this.begin(this.options.timeoutMs ?? IMAGE_BUILD_TIMEOUT_MS);
    return { ok: true };
  }

  /**
   * The image built anew for *Set Up Again* (B30), as the image line's job: a build under way is joined, never a second
   * one started beside it; else one starts with at most `timeoutMs` (and never more than a build's own limit). Null
   * once it is done, else its fixed reason. Never throws.
   */
  async fresh(timeoutMs: number): Promise<ImageJobFailure | null> {
    const running = this.latest?.job.state === "running" ? this.latest : null;
    const { job, done } = running ?? this.begin(Math.min(timeoutMs, this.options.timeoutMs ?? IMAGE_BUILD_TIMEOUT_MS));
    await done;
    return job.reason;
  }

  /** Starts a build of at most `timeoutMs` as the latest job; the job and when it has ended. */
  private begin(timeoutMs: number): { job: ImageJob; done: Promise<void> } {
    const job: ImageJob = {
      state: "running",
      reason: null,
      startedAt: new Date(this.now()).toISOString(),
      endedAt: null,
    };
    const done = this.run(timeoutMs).then(({ failure, detail }) => {
      Object.assign(job, {
        state: failure === null ? "done" : "failed",
        reason: failure,
        endedAt: new Date(this.now()).toISOString(),
      });
      this.options.log(
        failure === null ? logLine`box image: build: done` : logLine`box image: build: failed (${detail})`,
      );
    });
    this.latest = { job, done };
    return this.latest;
  }

  /** Resolves once no build is under way. */
  async settled(): Promise<void> {
    await this.latest?.done;
  }

  /** Writes the Containerfile and runs the build; how it ended. Never throws. */
  private async run(timeoutMs: number): Promise<{ failure: ImageJob["reason"]; detail: LogText }> {
    const { command, data } = this.options;
    const folder = join(data.dir, IMAGE_FOLDER);
    // An absolute folder, so the last argument can never read as an option.
    const argv = imageBuildArgv(folder);
    if (argv === null) return { failure: "could not start", detail: outside("the data folder is not absolute") };
    const file = join(folder, CONTAINERFILE_NAME);
    try {
      await data.write(file, CONTAINERFILE, 0o644);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "error";
      return { failure: "could not start", detail: logLine`cannot write the Containerfile (${outside(code)})` };
    }
    const result: RunResult = await command.run(argv, {
      timeoutMs,
      maxBytes: BUILD_OUTPUT_BYTES,
      whenOver: "cut",
      stderr: false,
    });
    if (!result.ok) return { failure: FAILURES[result.kind], detail: result.reason };
    if (result.code !== 0) return { failure: BUILD_FAILED, detail: logLine`exit ${outside(result.code)}` };
    return { failure: null, detail: outside("") };
  }
}

/** The text of a failed run's kind, as the build keeps it. */
const FAILURES: Record<RunFailure, ImageJobFailure> = {
  unavailable: "could not start",
  notOffered: "could not start",
  noProjectFolder: "could not start",
  imageBuildFailed: BUILD_FAILED,
  cannotStart: "could not start",
  refused: "could not start",
  timeout: "timed out",
  signal: "ended by a signal",
  // The build's output is cut, never over: a run that still says so failed as a build.
  tooMuchOutput: BUILD_FAILED,
  stopped: STOPPED_WITH_PLUGIN,
};
