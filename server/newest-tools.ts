import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { DataFolder } from "./data-dir";
import { anySignal, type Registrar, type Registration } from "./lifetime";
import { readLimited } from "./limited-body";
import { errorCode, logLine, outside, type LogText } from "./log-text";
import { wallMs } from "./time";

/*
 * Whether npm has a newer Claude Code or Codex than it had at an image's build (invariant B42). The plugin asks npm's
 * registry for the newest version of both packages at each build, before it, and by itself at most once a day. It
 * sends their names and nothing of this host. No answer is not known: it never says that a tool is up to date.
 */

/** The npm packages of the tools in the box image. */
export const TOOL_PACKAGES = ["@anthropic-ai/claude-code", "@openai/codex"] as const;
/** The registry both the build and the plugin ask. */
const REGISTRY = "https://registry.npmjs.org";
/** What npm named last and when it was asked, in the plugin's data folder. */
export const NEWEST_TOOLS_FILE = "newest-tools.json";
/** The least time between two questions the plugin asks by itself. */
export const TOOLS_ASK_MS = 24 * 60 * 60_000;
/** How often it is looked at whether that time is over, and how soon after the plugin's start first. */
const TOOLS_LOOK_MS = 60 * 60_000;
const TOOLS_FIRST_LOOK_MS = 60_000;
/** How long npm may take, and the most of an answer that is read. */
export const TOOLS_ANSWER_MS = 10_000;
const ANSWER_BYTES = 64 * 1024;

const versionSchema = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/);
/** The newest version npm named of each package, without those it named none for. */
export const toolVersionsSchema = z.partialRecord(z.enum(TOOL_PACKAGES), versionSchema);
export type ToolVersions = z.output<typeof toolVersionsSchema>;

const answerSchema = z.object({ version: versionSchema });
const fileSchema = z.object({ askedAt: z.number(), newest: toolVersionsSchema });
type State = z.output<typeof fileSchema>;

/** Whether the version `a` is a later one than `b`. Pure. */
function later(a: string, b: string): boolean {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  const at = x!.findIndex((part, i) => part !== y![i]);
  return at !== -1 && x![at]! > y![at]!;
}

export interface NewestToolsOptions {
  fetch: typeof fetch;
  data: DataFolder;
  lifetime: Registrar;
  log: (text: LogText) => void;
  now?: () => number;
}

export class NewestTools {
  private state: Promise<State> | null = null;
  /** The question under way: a second one joins it. */
  private asking: Promise<ToolVersions> | null = null;
  private looking: Promise<void> = Promise.resolve();
  private readonly registration: Registration;
  private readonly now: () => number;

  constructor(private readonly options: NewestToolsOptions) {
    this.now = options.now ?? wallMs;
    this.registration = options.lifetime.own("begin", () => undefined);
  }

  /** From now on asks npm once a day, on the days `wanted` says that there is something to compare with. */
  begin(wanted: () => Promise<boolean>): void {
    const look = () => {
      const before = this.looking;
      this.registration.background(() => (this.looking = before.then(() => this.look(wanted))));
    };
    this.registration.later(TOOLS_FIRST_LOOK_MS, look);
    this.registration.every(TOOLS_LOOK_MS, look);
  }

  /** What npm names as newest now, for a build about to begin; its own question, whenever the last one was. Never throws. */
  forBuild(): Promise<ToolVersions> {
    return this.ask(true);
  }

  /** Whether npm last named a later version of a tool than `built`, what it named at a build. Never throws. */
  async newerThan(built: ToolVersions): Promise<boolean> {
    const { newest } = await this.read();
    return TOOL_PACKAGES.some((tool) => {
      const [now, then] = [newest[tool], built[tool]];
      return now !== undefined && then !== undefined && later(now, then);
    });
  }

  /** Resolves once nothing is asked any more. */
  async settled(): Promise<void> {
    await this.looking;
    await this.asking;
  }

  private async look(wanted: () => Promise<boolean>): Promise<void> {
    const since = this.now() - (await this.read()).askedAt;
    // A time to come is a clock that was set back.
    if ((since >= 0 && since < TOOLS_ASK_MS) || !(await wanted()) || this.registration.begun) return;
    await this.ask(false);
  }

  private ask(always: boolean): Promise<ToolVersions> {
    return (this.asking ??= this.askNow(always).finally(() => (this.asking = null)));
  }

  /** Asks for both packages; the time is noted first, and only a build (`always`) asks when that fails. */
  private async askNow(always: boolean): Promise<ToolVersions> {
    const asked: State = { ...(await this.read()), askedAt: this.now() };
    if (!(await this.write(asked)) && !always) return {};
    const { signal, release } = anySignal([this.registration.signal, this.registration.timeoutSignal(TOOLS_ANSWER_MS)]);
    const named: ToolVersions = {};
    try {
      await Promise.all(
        TOOL_PACKAGES.map(async (tool) => {
          const version = await this.newest(tool, signal);
          if (version !== null) named[tool] = version;
        }),
      );
    } finally {
      release();
    }
    const missing = TOOL_PACKAGES.filter((tool) => named[tool] === undefined);
    if (missing.length > 0 && !this.registration.begun)
      this.options.log(logLine`box image: npm named no newest version of ${outside(missing.join(" and "))}`);
    // What it named before stands where it named none now.
    await this.write({ ...asked, newest: { ...asked.newest, ...named } });
    return named;
  }

  private async newest(tool: string, signal: AbortSignal): Promise<string | null> {
    try {
      const response = await this.options.fetch(`${REGISTRY}/${tool}/latest`, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const text = await readLimited(response, ANSWER_BYTES);
      return text === null ? null : answerSchema.parse(JSON.parse(text)).version;
    } catch {
      return null;
    }
  }

  /** A file that is not there or is none counts as never asked, with nothing named. */
  private read(): Promise<State> {
    return (this.state ??= readFile(this.path, "utf8")
      .then((text) => fileSchema.parse(JSON.parse(text)))
      .catch((): State => ({ askedAt: 0, newest: {} })));
  }

  /** Keeps `state`, here also when the file can't be written; whether it could. */
  private async write(state: State): Promise<boolean> {
    this.state = Promise.resolve(state);
    try {
      await this.options.data.write(this.path, `${JSON.stringify(state)}\n`, 0o600);
      return true;
    } catch (error) {
      if (!this.registration.begun)
        this.options.log(
          logLine`box image: the newest versions could not be noted (${outside(errorCode(error) ?? "error")})`,
        );
      return false;
    }
  }

  private get path(): string {
    return join(this.options.data.dir, NEWEST_TOOLS_FILE);
  }
}
