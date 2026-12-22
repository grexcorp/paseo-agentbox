import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { BOX_NAME_PATTERN } from "../shared/boxes";
import type { BoxCommand, RunResult } from "./box-command";
import type { Deadline } from "./deadline";
import { errorCode, logLine, outside, type LogText } from "./log-text";
import { closedProblem, jsonObject, OWN_FILE_MAX_BYTES } from "./own-files";
import type { HostProfile } from "./host-profile";
import {
  mountable,
  podmanProjectRulesCopyArgv,
  podmanProjectRulesPruneArgv,
  podmanProjectRulesReadArgv,
  projectRulesCopyName,
  PROJECT_RULES_COPY_FOLDER,
  type ReadOnlyMount,
} from "./podman-boxes";
import { checkFolder, checkProgram } from "./program-check";

/*
 * The admin's rules per project for built-in boxes (docs/setup.md, "Built-in boxes: rules per box"; invariant B35):
 * a folder the daemon's environment alone names (the host profile's `projectRules`; in box mode the starter's argument
 * `--box-project-rules`), never a setting of the app, which any connected app may change. In it a subfolder per box,
 * named as the box. The box of that name, and no other, gets the parts of its subfolder read-only where its agents read
 * their admin's rules (`PROJECT_RULES_PARTS`), as an addition to the rules for every box (`server/own-files.ts`), which
 * stay mounted. A box without a subfolder gets nothing of it. One home for the parts, where they go, and the rules the
 * folder and what lies in it keep: the folder by the program check's folder rule (`checkFolder`), each file by its file
 * rule, only files and folders, within `PROJECT_RULES_MAX_ENTRIES` and `PROJECT_RULES_MAX_BYTES`. In box mode the
 * daemon, the boxes' user, may not read the folder: helper containers as the host user check, list and copy it
 * (`podmanProjectRulesReadArgv`, `podmanProjectRulesCopyArgv`), and the starter has checked the folder at start.
 */

/** The most entries (files and folders, the subfolder itself counted) of one box's subfolder. */
export const PROJECT_RULES_MAX_ENTRIES = 256;
/** The most bytes of all files of one box's subfolder. */
export const PROJECT_RULES_MAX_BYTES = 1024 * 1024;

/** The file in a box's subfolder that makes the box without preview: no port published, no `PREVIEW_URL`, no link. */
export const NO_PREVIEW_FILE = "no-preview";

/**
 * The parts a box's subfolder may hold, each a file or a folder, and where the box gets it read-only. Claude Code
 * merges every `*.json` in `managed-settings.d/` after `managed-settings.json` (the rules for every box) in name order,
 * and reads its admin's `CLAUDE.md`, skills and subagents (`.claude/`) under `/etc/claude-code`; `hooks/` and `bin/`
 * lie there for the settings to name. Codex reads skills of its system layer from `/etc/codex/skills`.
 * `NO_PREVIEW_FILE` is mounted nowhere.
 */
export const PROJECT_RULES_PARTS = Object.freeze({
  "managed-settings.json": {
    kind: "file",
    target: (box: string) => `/etc/claude-code/managed-settings.d/50-${box}.json`,
  },
  "CLAUDE.md": { kind: "file", target: () => "/etc/claude-code/CLAUDE.md" },
  ".claude": { kind: "folder", target: () => "/etc/claude-code/.claude" },
  hooks: { kind: "folder", target: () => "/etc/claude-code/hooks" },
  bin: { kind: "folder", target: () => "/etc/claude-code/bin" },
  "codex-skills": { kind: "folder", target: () => "/etc/codex/skills" },
  [NO_PREVIEW_FILE]: { kind: "file", target: () => null },
} as const satisfies Record<string, { kind: "file" | "folder"; target: (box: string) => string | null }>);
type Part = keyof typeof PROJECT_RULES_PARTS;
const isPart = (name: string): name is Part => Object.hasOwn(PROJECT_RULES_PARTS, name);

/** The subfolder of the box `box` in the admin's folder `root`, or null for a name a box cannot have. Pure. */
export function projectRulesFolder(root: string, box: string): string | null {
  if (!BOX_NAME_PATTERN.test(box)) return null;
  return join(root, box);
}

/** One entry of a box's subfolder as listed: its name and whether it is a file or a folder. */
export interface RulesEntry {
  name: string;
  kind: "file" | "folder";
}

/** What a box gets of its subfolder: the mounts, from the folder `source` holds them in, and whether it has a preview. */
export interface RulesPlan {
  mounts: ReadOnlyMount[];
  preview: boolean;
}

/**
 * The plan for the box `box` from the list of its subfolder, whose parts lie in `source`: each part where
 * `PROJECT_RULES_PARTS` puts it; an entry it does not name, or one of the other kind, is why there is none. Pure.
 */
export function rulesPlan(box: string, source: string, entries: readonly RulesEntry[]): RulesPlan | string {
  const mounts: ReadOnlyMount[] = [];
  let preview = true;
  for (const { name, kind } of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!isPart(name)) return `holds ${name}, which is none of the parts a box gets`;
    const part = PROJECT_RULES_PARTS[name];
    if (part.kind !== kind) return `holds ${name}, which has to be a ${part.kind}`;
    const target = part.target(box);
    if (target === null) preview = false;
    else mounts.push({ source: join(source, name), target });
  }
  return { mounts, preview };
}

/** A box's rules as read: its plan, or why it cannot be used (for the log only). */
export type ProjectRulesRead =
  /** `copy`: in box mode the name of the copy the mounts come from (`projectRulesCopyName`), else null. */
  | ({ ok: true; copy: string | null } & RulesPlan)
  /** `run` is the helper's run when the runner ended it (the stop, the time), so a job ends as that run did. */
  | { ok: false; path: string; detail: LogText; run: (RunResult & { ok: false }) | null };

export interface ProjectRulesOptions {
  /** The runner of Podman, for box mode's helper containers. */
  command: Pick<BoxCommand, "podman">;
  /** The daemon's environment, for Paseo's home. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile, with the admin's folder and box mode. */
  profile: HostProfile;
  /** The plugin's data folder, where the admin's folder may not lie. */
  dataDir: string;
}

/** How long a helper may take, at most. */
const HELPER_TIMEOUT_MS = 30_000;

/** The read helper's refusals by exit code (`PROJECT_RULES_READ_SCRIPT`). */
const READ_REFUSALS: Readonly<Record<number, string>> = Object.freeze({
  17: "cannot be read whole by the host user",
  11: "is not a folder reached without links",
  12: "holds something that is neither a file nor a folder",
  13: "holds something of an owner other than root and the host user",
  14: "holds something group or others may write",
  15: `holds more than ${PROJECT_RULES_MAX_ENTRIES} entries`,
  16: `holds more than ${PROJECT_RULES_MAX_BYTES / 1024} KiB`,
});

export class ProjectRules {
  constructor(private readonly options: ProjectRulesOptions) {}

  /** The admin's folder, or null when the daemon names none. */
  root(): string | null {
    return this.options.profile.settings.projectRules.path;
  }

  /**
   * What the box `box` gets of its subfolder now: no mounts and its preview when the daemon names no folder or the
   * folder has no subfolder of that name. In box mode `copyFolder` is the folder of the copies (the host profile's
   * `caCopyFolder`, checked by the caller), null when there is none. Never throws.
   */
  async read(box: string, left: Deadline, copyFolder: string | null): Promise<ProjectRulesRead> {
    const none: ProjectRulesRead = { ok: true, mounts: [], preview: true, copy: null };
    const root = this.root();
    if (root === null) return none;
    const folder = projectRulesFolder(root, box);
    const fail = (detail: LogText, run: (RunResult & { ok: false }) | null = null): ProjectRulesRead => ({
      ok: false,
      path: folder ?? root,
      detail,
      run,
    });
    if (folder === null) return fail(outside("is no box name"));
    // Box mode the plugin refuses reads nothing: no box gets the rules.
    const { profile } = this.options;
    if (profile.kind === "refused") return fail(outside(profile.reason));
    if (!mountable(root)) return fail(outside("is not an absolute path a box can mount"));
    if (this.options.profile.kind === "host") {
      const read = await this.readHere(root, box, folder).catch(() => outside("cannot be checked"));
      return typeof read === "string" ? fail(read) : read;
    }
    return this.readInBoxMode(root, box, left, copyFolder, fail);
  }

  /**
   * In box mode, once the box `box` runs on its copy `keep` (null: on none), removes its other copies in `copyFolder`
   * (`podmanProjectRulesPruneArgv`): a copy is removed only when no box of that name can mount it any more. Answers
   * why it could not, for the log, or null. Never throws.
   */
  async prune(box: string, keep: string | null, left: Deadline, copyFolder: string | null): Promise<LogText | null> {
    if (this.root() === null || copyFolder === null || this.options.profile.kind === "host") return null;
    if (left.passed) return logLine`timeout`;
    const run = await this.options.command
      .podman(podmanProjectRulesPruneArgv(box, copyFolder, keep), {
        timeoutMs: left.limit(HELPER_TIMEOUT_MS),
        maxBytes: 1024,
        whenOver: "cut",
        stderr: false,
      })
      .catch(() => null);
    if (run === null) return logLine`the prune helper could not start`;
    if (!run.ok) return logLine`the prune helper: ${run.reason}`;
    return run.code === 0 ? null : logLine`the prune helper ended with exit ${outside(run.code)}`;
  }

  /** Outside box mode: the plugin checks the folder and its subfolder itself; the box mounts the parts as they are. */
  private async readHere(root: string, box: string, folder: string): Promise<ProjectRulesRead | LogText> {
    const { daemonEnv, profile, dataDir } = this.options;
    if ((await realpath(root).catch(() => null)) !== root) return outside("is not a folder reached without links");
    const closed = await closedProblem(root, daemonEnv, profile, dataDir);
    if (closed !== null) return outside(closed);
    const uid = process.getuid?.();
    const top = await checkFolder({ folder: root, uid });
    if (!top.ok) return outside(top.path === root ? top.reason : `${top.path} ${top.reason}`);
    const own = await lstat(folder).catch((error: unknown) => (errorCode(error) === "ENOENT" ? null : "unreadable"));
    if (own === null) return { ok: true, mounts: [], preview: true, copy: null };
    if (own === "unreadable" || !own.isDirectory()) return outside("is not a folder reached without links");
    // Every entry by the rules, breadth first; the box reads them as another user, so others have to read them.
    let entries = 0;
    let bytes = 0;
    const queue = [folder];
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      if (++entries > PROJECT_RULES_MAX_ENTRIES) return outside(READ_REFUSALS[15]!);
      const facts = await lstat(path);
      const at = (why: string) => outside(path === folder ? why : `${path} ${why}`);
      if (facts.isDirectory()) {
        const check = await checkFolder({ folder: path, uid });
        if (!check.ok) return outside(`${check.path} ${check.reason}`);
        if ((facts.mode & 0o005) !== 0o005) return at("is not readable by others, as the box reads it");
        for (const name of await readdir(path)) queue.push(join(path, name));
      } else if (facts.isFile()) {
        const check = await checkProgram({ program: path, uid });
        if (!check.ok) return check.kind === "notFound" ? at("is not there") : outside(`${check.path} ${check.reason}`);
        if (check.path !== path) return at("is not reached without links");
        if ((facts.mode & 0o004) === 0) return at("is not readable by others, as the box reads it");
        bytes += facts.size;
        if (bytes > PROJECT_RULES_MAX_BYTES) return outside(READ_REFUSALS[16]!);
      } else {
        return at("is neither a file nor a folder");
      }
    }
    const list: RulesEntry[] = [];
    for (const name of await readdir(folder)) {
      list.push({ name, kind: (await lstat(join(folder, name))).isDirectory() ? "folder" : "file" });
    }
    const plan = rulesPlan(box, folder, list);
    if (typeof plan === "string") return outside(plan);
    if (list.some((e) => e.name === "managed-settings.json")) {
      const settings = await readSettings(join(folder, "managed-settings.json"));
      if (settings !== null) return outside(settings);
    }
    return { ok: true, ...plan, copy: null };
  }

  /** Box mode: a helper checks and lists the subfolder as the host user, another copies it beside the CA's copy. */
  private async readInBoxMode(
    root: string,
    box: string,
    left: Deadline,
    copyFolder: string | null,
    fail: (detail: LogText, run?: (RunResult & { ok: false }) | null) => ProjectRulesRead,
  ): Promise<ProjectRulesRead> {
    const { command } = this.options;
    const limits = () => ({ timeoutMs: left.limit(HELPER_TIMEOUT_MS), maxBytes: OWN_FILE_MAX_BYTES * 2 });
    if (left.passed) return fail(logLine`timeout`, { ok: false, kind: "timeout", reason: logLine`timeout` });
    const read = await command.podman(
      podmanProjectRulesReadArgv(root, box, {
        entries: PROJECT_RULES_MAX_ENTRIES,
        bytes: PROJECT_RULES_MAX_BYTES,
        settingsBytes: OWN_FILE_MAX_BYTES,
      }),
      { ...limits(), whenOver: "fail", stderr: false },
    );
    if (!read.ok && read.kind === "tooMuchOutput") return fail(outside("lists more than the helper may print"));
    if (!read.ok) return fail(logLine`the helper container: ${read.reason}`, read);
    if (read.code === 10) return { ok: true, mounts: [], preview: true, copy: null };
    if (read.code !== 0) {
      const why = READ_REFUSALS[read.code ?? -1];
      return fail(
        why === undefined ? logLine`the helper container could not read it (exit ${outside(read.code)})` : outside(why),
      );
    }
    // The list ends at the line `.`; the settings' text follows it as it is.
    const lines = read.stdout.split("\n");
    const end = lines.indexOf(".");
    if (end === -1) return fail(outside("was listed in a form the plugin does not know"));
    const text = lines.slice(end + 1).join("\n");
    const list: RulesEntry[] = [];
    for (const line of lines.slice(0, end)) {
      const match = /^(file|folder) (.+)$/.exec(line);
      if (match === null) return fail(outside("was listed in a form the plugin does not know"));
      list.push({ kind: match[1] === "folder" ? "folder" : "file", name: match[2]! });
    }
    // The plan first, with a stand-in for the copy's folder: an entry it refuses copies nothing.
    const checked = rulesPlan(box, "/", list);
    if (typeof checked === "string") return fail(outside(checked));
    if (list.some((e) => e.name === "managed-settings.json" && e.kind === "file")) {
      if (Buffer.byteLength(text) > OWN_FILE_MAX_BYTES) return fail(outside(`managed-settings.json ${TOO_LARGE}`));
      if (!jsonObject(text)) return fail(outside("managed-settings.json is not a JSON object"));
    }
    if (checked.mounts.length === 0) return { ok: true, mounts: [], preview: checked.preview, copy: null };
    if (copyFolder === null) return fail(outside("has no folder for its copy beside the Podman socket"));
    if (left.passed) return fail(logLine`timeout`, { ok: false, kind: "timeout", reason: logLine`timeout` });
    const copy = await command.podman(podmanProjectRulesCopyArgv(root, box, copyFolder), {
      ...limits(),
      whenOver: "fail",
      stderr: false,
    });
    if (!copy.ok) return fail(logLine`the copy's helper container: ${copy.reason}`, copy);
    const name = copy.stdout;
    if (copy.code !== 0 || !projectRulesCopyName(box, name))
      return fail(logLine`the copy's helper container could not copy it (exit ${outside(copy.code)})`);
    const plan = rulesPlan(box, join(copyFolder, PROJECT_RULES_COPY_FOLDER, name), list);
    return typeof plan === "string" ? fail(outside(plan)) : { ok: true, ...plan, copy: name };
  }
}

const TOO_LARGE = `is larger than ${OWN_FILE_MAX_BYTES / 1024} KiB`;

/** Why the settings file at `path` cannot be used, or null: at most `OWN_FILE_MAX_BYTES`, a JSON object. */
async function readSettings(path: string): Promise<string | null> {
  const facts = await lstat(path);
  if (facts.size > OWN_FILE_MAX_BYTES) return `managed-settings.json ${TOO_LARGE}`;
  return jsonObject(await readFile(path, "utf8")) ? null : "managed-settings.json is not a JSON object";
}
