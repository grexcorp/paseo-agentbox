import { PROJECT_RULES_VARIABLE } from "./project-rules";
import { readFile, readlink, stat } from "node:fs/promises";
import { release } from "node:os";
import { isAbsolute, join } from "node:path";
import { BOX_COMMAND_ENV, type BoxCommand, type RunLimits } from "./box-command";
import { logLine, outside, type LogText } from "./log-text";
import { OWN_FILES } from "./own-files";
import { paseoHomeOf } from "./paseo-worktrees";
import { boxHomesFolder, DATA_ROOTS_VAR, PREVIEW_BASE_VAR, previewBaseIn } from "./podman-boxes";
import { checkProgram } from "./program-check";
import type { BoxModeSetupRefusal } from "../shared/rpc";
import {
  BOX_MODE_BOX_HOMES_VAR,
  BOX_MODE_ROOTS_VAR,
  BOX_MODE_SETUP_UNIT,
  BOX_MODE_STARTER_VAR,
  SERVICE_NAME,
} from "../shared/setup-checklist";
import type { BoxModeFacts, BoxModeMissing, KernelFacts, ProviderFact, SetupUnitState } from "./setup-checklist";
import { providerFacts } from "./setup-facts";
import type { PaseoCalls } from "./stop";

/*
 * Box mode set up from the app (docs/setup.md, "Box mode: set up from the app"): the setup checklist's line *Box mode*
 * reads its facts here, and its button starts `box-mode/setup.sh on` here. The arguments come only from the daemon's
 * environment, which the admin writes into the daemon's unit, and from facts of the daemon's own process: the plugin's
 * folder as Paseo loaded it, `PASEO_HOME`, `paseo` on the PATH and the daemon's unit from its cgroup. Never from the
 * plugin's settings or a request: the button's request carries nothing. The setup runs in a systemd user unit of its
 * own (`BOX_MODE_SETUP_UNIT`, through `systemd-run --user`), apart from the daemon's, so stopping the daemon's unit
 * does not end it; the fixed unit name is also the lock against a second setup and the state the line shows.
 */

/** The plugin's ID in Paseo's config (`paseo-plugin.json`). */
export const PLUGIN_ID = "agent-vault";

/** The program the setup is: `box-mode/setup.sh` in the plugin's folder, run by `/bin/sh`. */
export const SETUP_SHELL = "/bin/sh";
const SETUP_SCRIPT = join("box-mode", "setup.sh");

/** What `systemd-run` and `systemctl` get of the daemon's environment: the box command's list (PATH and the user bus). */
const SYSTEMD_ENV = BOX_COMMAND_ENV;

/**
 * Each run's limit. The button's request runs at most three in a row (the reads, `reset-failed`, `systemd-run`), which
 * stays below its bound in `server/plugin.ts` (`SETUP_READ_MS`), so the setup never starts after the app was told it
 * did not.
 */
export const BOX_MODE_RUN_MS = 5_000;
const SHORT_RUN: RunLimits = Object.freeze({
  timeoutMs: BOX_MODE_RUN_MS,
  maxBytes: 16 * 1024,
  whenOver: "fail",
  stderr: false,
});

/** The systemd user unit the daemon runs in, from `/proc/self/cgroup`'s text; null outside one. Pure. */
export function daemonUnit(cgroup: string): string | null {
  for (const line of cgroup.split("\n")) {
    // cgroup v2 (`0::<path>`), or the systemd hierarchy of v1.
    const match = /^(?:0::|\d+:name=systemd:)(\/.*)$/.exec(line.trim());
    if (!match?.[1]) continue;
    const parts = match[1].split("/");
    const manager = parts.findIndex((part) => /^user@\d+\.service$/.test(part));
    const unit = parts.at(-1) ?? "";
    // The unit's name goes into setup.sh's state file: its characters only (setup.sh, `--old-unit`).
    if (manager >= 0 && manager < parts.length - 1 && SERVICE_NAME.test(unit)) return unit;
  }
  return null;
}

/** What the setup's argv is made of, besides the daemon's environment. */
export interface PlanFacts {
  daemonEnv: NodeJS.ProcessEnv;
  /** The plugin's folder as Paseo loaded it, with `box-mode/setup.sh` in it; null when not. */
  pluginFolder: string | null;
  /** `paseo` as found on the daemon's PATH; null when not. */
  paseo: string | null;
  /** The daemon's systemd user unit; null outside one. */
  unit: string | null;
  /** Whether `systemd-run` is on the daemon's PATH. */
  systemdRun: boolean;
  /** The box command the daemon names as the program check accepts it (`BoxCommand.program`), or null. */
  boxCommand: string | null;
  /** The box command the daemon names and the program check refuses (`BoxProgram`'s `named`), or null. */
  refusedBoxCommand: string | null;
  /** Paseo's providers as the setup checklist reads them (`providerFacts`), or null when unread. */
  providers: readonly ProviderFact[] | null;
}

/** A provider ID `setup.sh` takes for `--provider` (its own check of the ID's characters). */
const SETUP_PROVIDER_ID = /^[A-Za-z0-9._-]+$/;

/** An absolute path from the daemon's variable `name`, or null when it is not set or not absolute. */
function absolute(daemonEnv: NodeJS.ProcessEnv, name: string): string | null {
  const value = daemonEnv[name];
  return value && isAbsolute(value) ? value : null;
}

/**
 * `systemd-run`'s argv for `setup.sh on` on this host, or the first value that is missing. Pure. The data roots are
 * `BOX_MODE_ROOTS_VAR`'s, `:`-separated, with the box homes' folder among them; the box starter, the box command, the
 * own files and the preview base are passed on when the daemon names them, as box mode's starter takes them.
 */
export function setupPlan(
  facts: PlanFacts,
):
  | { ok: true; argv: string[]; unit: string }
  | { ok: false; missing: BoxModeMissing; provider?: string; boxCommand?: string } {
  const env = facts.daemonEnv;
  if (facts.pluginFolder === null) return { ok: false, missing: "plugin" };
  if (facts.unit === null) return { ok: false, missing: "unit" };
  if (!absolute(env, "XDG_RUNTIME_DIR")) return { ok: false, missing: "runtimeDir" };
  if (!facts.systemdRun) return { ok: false, missing: "systemdRun" };
  if (facts.paseo === null) return { ok: false, missing: "paseo" };
  // A box command the daemon names but the program check refuses is refused here too, never left out: without
  // --box-command box mode would run built-in boxes instead of the box command the admin set.
  if (facts.refusedBoxCommand !== null)
    return { ok: false, missing: "boxCommand", boxCommand: facts.refusedBoxCommand };
  // Without a box starter the plugin's own starter wraps the starts of built-in boxes (setup.sh on without
  // --box-starter); a box command needs one, as nothing else wraps its starts, and a starter named must be absolute.
  const starterSet = (env[BOX_MODE_STARTER_VAR] ?? "") !== "";
  const starter = absolute(env, BOX_MODE_STARTER_VAR);
  if (starter === null && (starterSet || facts.boxCommand !== null)) {
    return { ok: false, missing: "starter" };
  }
  const roots = (env[BOX_MODE_ROOTS_VAR] ?? "").split(":").filter((root) => root !== "");
  if (roots.length === 0 || !roots.every((root) => isAbsolute(root))) return { ok: false, missing: "roots" };
  const boxHomes = absolute(env, BOX_MODE_BOX_HOMES_VAR);
  if (boxHomes === null) return { ok: false, missing: "boxHomes" };
  // Every provider Paseo can start goes behind the wrap: one without it would run as the boxes' user in the daemon's
  // view, PASEO_HOME with every project's chats included.
  if (facts.providers === null) return { ok: false, missing: "providers" };
  const providers = [...new Set(facts.providers.filter((p) => p.enabled).map((p) => p.id))];
  const unknown = providers.find((id) => !SETUP_PROVIDER_ID.test(id));
  if (unknown !== undefined) return { ok: false, missing: "provider", provider: unknown };

  const setup = ["on", "--home", paseoHomeOf(env)];
  for (const root of roots.includes(boxHomes) ? roots : [...roots, boxHomes]) setup.push("--root", root);
  setup.push("--box-homes", boxHomes, "--paseo", facts.paseo, "--old-unit", facts.unit);
  if (starter !== null) setup.push("--box-starter", starter);
  if (facts.boxCommand !== null) setup.push("--box-command", facts.boxCommand);
  // The base the daemon's boxes use now (`previewBaseIn`); one it refuses the daemon does not use either.
  const base = env[PREVIEW_BASE_VAR];
  if (base && !previewBaseIn(env).refused) setup.push("--preview-base", base);
  const ownArgs = {
    containerfile: "--box-containerfile",
    claudeSettings: "--box-claude-settings",
    codexRequirements: "--box-codex-requirements",
  } as const;
  for (const [file, arg] of Object.entries(ownArgs) as [keyof typeof ownArgs, string][]) {
    const path = absolute(env, OWN_FILES[file].variable);
    if (path !== null) setup.push(arg, path);
  }
  // The admin's folder of rules per box (`server/project-rules.ts`), as the own files.
  const rules = absolute(env, PROJECT_RULES_VARIABLE);
  if (rules !== null) setup.push("--box-project-rules", rules);
  for (const id of providers) setup.push("--provider", id);
  // No --collect: a failed setup's unit stays, so the line can say so until the next start resets it.
  const argv = ["--user", `--unit=${BOX_MODE_SETUP_UNIT}`, "--quiet"];
  // setup.sh looks for podman, node, systemctl and paseo on its PATH: the daemon's, not the user manager's.
  if (env.PATH) argv.push(`--setenv=PATH=${env.PATH}`);
  argv.push("--", SETUP_SHELL, join(facts.pluginFolder, SETUP_SCRIPT), ...setup);
  return { ok: true, argv, unit: facts.unit };
}

/** The setup unit's state from `systemctl show --property=ActiveState --value`'s output. Pure. */
export function setupUnitState(activeState: string): SetupUnitState {
  const state = activeState.trim();
  if (state === "failed") return "failed";
  return ["active", "activating", "deactivating", "reloading", "refreshing"].includes(state) ? "running" : null;
}

/** `setpriv --version`'s version number, or null. Pure. */
export function setprivVersion(output: string): string | null {
  return /^setpriv from util-linux (\d+\.\d+(?:\.\d+)?)/m.exec(output)?.[1] ?? null;
}

export interface BoxModeSetupOptions {
  daemonEnv: NodeJS.ProcessEnv;
  command: Pick<BoxCommand, "runHost" | "program">;
  log: (line: LogText) => void;
  /** The kernel's facts; read from the host by default. */
  kernel?: () => Promise<KernelFacts>;
  /** `/proc/self/cgroup`'s text; read by default. */
  cgroup?: () => Promise<string>;
}

/** The line's facts and the button's one action; never throws. */
export class BoxModeSetup {
  constructor(private readonly options: BoxModeSetupOptions) {}

  /**
   * In box mode: box mode's starter always sets the git wrapper's roots (empty when the box homes' folder is the only
   * data root) and names the box homes' folder when it has one (`box-mode/paseo-daemon-ns.sh`).
   */
  get on(): boolean {
    const env = this.options.daemonEnv;
    return env[DATA_ROOTS_VAR] !== undefined || boxHomesFolder(env) !== null;
  }

  /** The line's facts: in box mode nothing more; else the kernel, what the setup would miss, and its unit's state. */
  async facts(paseo: PaseoCalls): Promise<BoxModeFacts> {
    return (await this.read(paseo)).facts;
  }

  /** The line's facts with the setup's plan, both from one read. */
  private async read(paseo: PaseoCalls): Promise<{ facts: BoxModeFacts; plan: ReturnType<typeof setupPlan> | null }> {
    if (this.on) return { facts: { on: true }, plan: null };
    const [kernel, plan, unit] = await Promise.all([
      (this.options.kernel ?? (() => this.kernel()))().catch(() => NO_KERNEL),
      this.plan(paseo),
      this.unitState(),
    ]);
    const missing = plan.ok ? null : plan.missing;
    const provider = plan.ok ? null : (plan.provider ?? null);
    const boxCommand = plan.ok ? null : (plan.boxCommand ?? null);
    const daemonUnit = plan.ok ? plan.unit : null;
    return { facts: { on: false, kernel, missing, provider, boxCommand, unit, daemonUnit }, plan };
  }

  /**
   * The button: starts the setup when the line offers it (`offered`, the line's own rule on facts read now), else
   * refuses. A failed setup's unit is reset first, so its name is free again.
   */
  async start(paseo: PaseoCalls, offered: (facts: BoxModeFacts) => boolean): Promise<BoxModeSetupRefusal | null> {
    const { facts, plan } = await this.read(paseo);
    if (!offered(facts) || plan === null || !plan.ok) return "notOffered";
    const { command, log } = this.options;
    if (!facts.on && facts.unit === "failed") {
      await command.runHost("systemctl", ["--user", "reset-failed", BOX_MODE_SETUP_UNIT], SYSTEMD_ENV, SHORT_RUN);
    }
    const run = await command.runHost("systemd-run", plan.argv, SYSTEMD_ENV, SHORT_RUN);
    if (!run.ok || run.code !== 0) {
      log(logLine`box mode setup: could not start (${run.ok ? logLine`exit ${outside(run.code)}` : run.reason})`);
      return "failed";
    }
    log(logLine`box mode setup: started in ${outside(BOX_MODE_SETUP_UNIT)}`);
    return null;
  }

  private async plan(paseo: PaseoCalls) {
    const { daemonEnv } = this.options;
    const [pluginFolder, paseoPath, unit, systemdRun, providers] = await Promise.all([
      this.pluginFolder(paseo),
      onPath("paseo", daemonEnv),
      this.ownUnit(),
      onPath("systemd-run", daemonEnv).then((found) => found !== null),
      paseo.providers.snapshot().then(
        (snapshot) => providerFacts(snapshot.entries),
        () => null,
      ),
    ]);
    const program = this.options.command.program();
    const boxCommand = program.ok && program.way === "command" ? program.path : null;
    const refusedBoxCommand = program.ok ? null : program.named;
    return setupPlan({
      daemonEnv,
      pluginFolder,
      paseo: paseoPath,
      unit,
      systemdRun,
      boxCommand,
      refusedBoxCommand,
      providers,
    });
  }

  /** The folder Paseo loaded this plugin from (its config's `plugins`), when it holds the setup; else null. */
  private async pluginFolder(paseo: PaseoCalls): Promise<string | null> {
    try {
      const config = (await paseo.config.get()).config as { plugins?: Record<string, { path?: unknown } | null> };
      const folder = config.plugins?.[PLUGIN_ID]?.path;
      if (typeof folder !== "string" || !isAbsolute(folder)) return null;
      return (await stat(join(folder, SETUP_SCRIPT))).isFile() ? folder : null;
    } catch {
      return null;
    }
  }

  /**
   * The daemon's unit from its cgroup, only when that unit runs the daemon (`unitRunsDaemon`): the daemon started from
   * a shell in another service (a terminal multiplexer's) lies in that service's cgroup, and the setup would stop that
   * service as the daemon's.
   */
  private async ownUnit(): Promise<string | null> {
    const cgroup = await (this.options.cgroup ?? (() => readFile("/proc/self/cgroup", "utf8")))().catch(() => "");
    const unit = daemonUnit(cgroup);
    if (unit === null) return null;
    const argv = ["--user", "show", unit, "--property=MainPID", "--value"];
    const [run, ancestors] = await Promise.all([
      this.options.command.runHost("systemctl", argv, SYSTEMD_ENV, SHORT_RUN),
      ownAncestors(),
    ]);
    const main = run.ok && run.code === 0 ? Number(run.stdout.trim()) : 0;
    return main > 0 && unitRunsDaemon(main, ancestors) ? unit : null;
  }

  private async unitState(): Promise<SetupUnitState> {
    const argv = ["--user", "show", BOX_MODE_SETUP_UNIT, "--property=ActiveState", "--value"];
    const run = await this.options.command.runHost("systemctl", argv, SYSTEMD_ENV, SHORT_RUN);
    return run.ok && run.code === 0 ? setupUnitState(run.stdout) : null;
  }

  /** The kernel's facts as box-mode/checks.sh's `kernel_ready` reads them. */
  private async kernel(): Promise<KernelFacts> {
    const { command } = this.options;
    const env = ["PATH"] as const;
    const [version, refer, lsm, userns] = await Promise.all([
      command.runHost("setpriv", ["--version"], env, SHORT_RUN),
      command.runHost("setpriv", ["--landlock-access", "fs:refer", "true"], env, SHORT_RUN),
      readFile("/sys/kernel/security/lsm", "utf8").catch(() => ""),
      readFile("/proc/sys/user/max_user_namespaces", "utf8").catch(() => "0"),
    ]);
    return {
      setpriv: version.ok && version.code === 0 ? setprivVersion(version.stdout) : null,
      landlock: lsm.trim().split(",").includes("landlock"),
      landlockRefer: refer.ok && refer.code === 0,
      userNamespaces: /^\d+$/.test(userns.trim()) && Number(userns.trim()) > 0,
      release: release(),
    };
  }
}

const NO_KERNEL: KernelFacts = Object.freeze({
  setpriv: null,
  landlock: false,
  landlockRefer: false,
  userNamespaces: false,
  release: "",
});

/** A process: its ID and the program it runs (`/proc/<pid>/exe`), null when that cannot be read. */
export interface ProcessFact {
  pid: number;
  exe: string | null;
}

/**
 * Whether the unit whose main process is `main` runs the daemon. Pure. `chain` is the daemon's process first, then
 * each one above it. The unit's main process must be the daemon or above it with every process from it down to the
 * daemon running the daemon's own program (Paseo's CLI and supervisor are Node as the daemon is): a shell, a terminal
 * multiplexer or another service between them means the daemon was started from inside that service, whose unit is
 * not the daemon's.
 */
export function unitRunsDaemon(main: number, chain: readonly ProcessFact[]): boolean {
  const own = chain[0]?.exe ?? null;
  if (own === null) return false;
  for (const step of chain) {
    if (step.exe !== own) return false;
    if (step.pid === main) return true;
  }
  return false;
}

/** The daemon's process and every process above it, by `/proc/<pid>/stat` and `/proc/<pid>/exe`, as far as readable. */
async function ownAncestors(): Promise<ProcessFact[]> {
  const chain: ProcessFact[] = [];
  for (let pid = process.pid; pid > 0 && chain.length < 64;) {
    const [stat, exe] = await Promise.all([
      readFile(`/proc/${pid}/stat`, "utf8").catch(() => null),
      readlink(`/proc/${pid}/exe`).catch(() => null),
    ]);
    chain.push({ pid, exe });
    // The parent is the second field after the command, whose name may hold spaces and parentheses.
    const parent = stat === null ? NaN : Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    if (!Number.isSafeInteger(parent) || parent <= 0) break;
    pid = parent;
  }
  return chain;
}

/** `name` as found on the daemon's PATH through the program check, the path as found; null when not or refused. */
async function onPath(name: string, daemonEnv: NodeJS.ProcessEnv): Promise<string | null> {
  const check = await checkProgram({ program: name, pathValue: daemonEnv.PATH, uid: process.getuid?.() });
  return check.ok ? check.found : null;
}
