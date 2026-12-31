import { lstat, open, readFile, readlink, realpath, rm, stat } from "node:fs/promises";
import { release } from "node:os";
import { isAbsolute, join } from "node:path";
import { BOX_COMMAND_ENV, ProgramAnswer, type BoxCommand, type RunLimits } from "./box-command";
import { daemonUnit, ownCgroup } from "./daemon-unit";
import { logLine, outside, type LogText } from "./log-text";
import { boxHomesRefusal, hostFilesOld, type HostProfile, type NamedPath } from "./host-profile";
import { boxModeWorktrees, paseoHomeOf } from "./paseo-worktrees";
import { mountable, type BoxImage } from "./boxes";
import { checkProgram } from "./program-check";
import { cliFolderFirst } from "./cli-path.mjs";
import { hostUser, readLoginPath, type HostUser } from "./login-path";
import { NET_GUARD_PATHS, netGuardRuns, type NetGuardPaths } from "./net-guard-reader.mjs";
import { PLUGIN_VERSION } from "../shared/plugin-version";
import {
  BOX_MODE_DROP_IN,
  dropInsOf,
  folderOf,
  MAX_PLACE_ROOTS,
  plainFolder,
  type BoxModePlace,
  type FolderState,
} from "../shared/box-mode-commands";
import type { BoxModeSetupRefusal } from "../shared/rpc";
import {
  BOX_MODE_LIB,
  BOX_MODE_PROVIDERS,
  BOX_MODE_SETUP_UNIT,
  SERVICE_NAME,
  SETUP_SAID,
} from "../shared/setup-checklist";
import type {
  BoxModeFacts,
  BoxModeMissing,
  CliPathFact,
  KernelFacts,
  Refused,
  SetupEnd,
  SetupUnitState,
} from "./setup-checklist";
import type { PaseoCalls } from "./stop";

/*
 * Box mode set up from the app (docs/setup.md, "Box mode: set up from the app"): the setup checklist's line *Box mode*
 * reads its facts here, and its button starts `box-mode/setup.sh on` here, through `box-mode/setup-from-app.sh`, which
 * leaves why a setup did not finish for the line. The arguments come only from the daemon's environment, which the admin writes into the daemon's unit, and from facts of the daemon's own process: the plugin's
 * folder as Paseo loaded it, `PASEO_HOME`, `paseo` on the PATH and the daemon's unit from its cgroup. Never from the
 * plugin's settings or a request: the button's request carries nothing. The setup runs in a systemd user unit of its
 * own (`BOX_MODE_SETUP_UNIT`, through `systemd-run --user`), apart from the daemon's, so stopping the daemon's unit
 * does not end it; the fixed unit name is also the lock against a second setup and the state the line shows.
 */

/** The plugin's ID in Paseo's config (`paseo-plugin.json`). */
export const PLUGIN_ID = "agentbox";

/** The program the setup is: `box-mode/setup-from-app.sh` in the plugin's folder, which runs setup.sh, by `/bin/sh`. */
export const SETUP_SHELL = "/bin/sh";
const SETUP_SCRIPT = join("box-mode", "setup-from-app.sh");

/** The setup unit's folder in `XDG_RUNTIME_DIR`, where setup-from-app.sh leaves `result`; it outlives the unit. */
const SETUP_RUNTIME_FOLDER = BOX_MODE_SETUP_UNIT.replace(/\.service$/, "");

/** The folder of box mode's files in the host user's home, as box-mode/setup.sh makes it (its LIB). */
const setupLib = (home: string) => join(home, BOX_MODE_LIB);

const isThere = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** What setup.sh's notes in LIB say; it begins anew itself while it had changed nothing but them (box-mode/setup.sh). */
async function setUpBefore(lib: string): Promise<"done" | "halfway" | null> {
  const [noted, halfway, files] = await Promise.all(
    ["state/setup.env", "state/halfway", "box-mode/setup.sh"].map((path) => isThere(join(lib, path))),
  );
  if (!noted) return null;
  if (!halfway) return "done";
  return files ? "halfway" : null;
}

/** What `systemd-run` and `systemctl` get of the daemon's environment: Podman's list (PATH and the user bus). */
const SYSTEMD_ENV = BOX_COMMAND_ENV;

/**
 * Each run's limit. The button's request runs at most four in a row (the reads, the login shell with a limit of its
 * own, `LOGIN_RUN_MS`, `reset-failed`, `systemd-run`), which stays below its bound in `server/plugin.ts`
 * (`SETUP_READ_MS`), so the setup never starts after the app was told it did not.
 */
export const BOX_MODE_RUN_MS = 5_000;
const SHORT_RUN: RunLimits = Object.freeze({
  timeoutMs: BOX_MODE_RUN_MS,
  maxBytes: 16 * 1024,
  whenOver: "fail",
  stderr: false,
});

/** What the setup's argv is made of, besides the daemon's environment. */
export interface PlanFacts {
  /** The daemon's environment, for its PATH, `XDG_RUNTIME_DIR` and Paseo's home. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile, with what the admin wrote for box mode and the boxes' settings. */
  profile: HostProfile;
  /** The plugin's folder as Paseo loaded it, with `box-mode/setup-from-app.sh` in it; null when not. */
  pluginFolder: string | null;
  /** `paseo` as found on the daemon's PATH; null when not, `refused` when the program check refused it. */
  paseo: string | Refused | null;
  /** The daemon's systemd user unit; null outside one, `refused` when the program check refused `systemctl`. */
  unit: string | Refused | null;
  /** Whether `systemd-run` is on the daemon's PATH; `refused` when the program check refused it. */
  systemdRun: boolean | Refused;
  /** Whether the host has `nft`, which the network guard is made with (`nftThere`). */
  nft: boolean;
  /** Whether a link leads to the user's home or to Paseo's own folder, which box-mode/setup.sh takes neither with. */
  homeLinked: boolean;
  /** Paseo's worktrees folder as box mode takes it (`boxModeWorktrees`). */
  worktrees: Awaited<ReturnType<typeof boxModeWorktrees>>;
  /** The PATH of the host user's login shell, for setup.sh's check of it alone; none when it could not be read. */
  cliPath?: string | null;
}

/** The data roots the admin named in the daemon's unit. */
const rootsNamed = (profile: HostProfile): string[] =>
  (profile.settings.setup.roots ?? "").split(":").filter((root) => root !== "");

/** `value` when it is an absolute path, else null. */
function absolute(value: string | null | undefined): string | null {
  return value && isAbsolute(value) ? value : null;
}

/** Whether the setup takes `path` as a data root or the box homes' folder, by its characters and as a box mounts it. */
const setupTakes = (path: string) => /^[A-Za-z0-9._/@+-]+$/.test(path) && mountable(path);

/** The setup's own-file arguments, each with the setting of the host profile that names its path. */
function fileArgs(profile: HostProfile): readonly (readonly [setting: NamedPath, arg: string])[] {
  const { ownFiles, projectRules } = profile.settings;
  return [
    [ownFiles.containerfile, "--box-containerfile"],
    [ownFiles.claudeSettings, "--box-claude-settings"],
    [ownFiles.codexRequirements, "--box-codex-requirements"],
    // The admin's folder of rules per box (`server/project-rules.ts`), as the own files.
    [projectRules, "--box-project-rules"],
  ];
}

/**
 * `systemd-run`'s argv for `setup.sh on` on this host, or the first value that is missing; `refused` before any of them
 * when the program check refused a program it needs. Pure. The data roots are the
 * host profile's `setup.roots`, `:`-separated, with the box homes' folder among them; the own files, the rules per box
 * and the preview base are passed on when the daemon names them, and one named with a value box mode does not take is
 * missing.
 */
export function setupPlan(
  facts: PlanFacts,
): { ok: true; argv: string[]; unit: string } | { ok: false; missing: BoxModeMissing | Refused; variable?: string } {
  const env = facts.daemonEnv;
  const { setup, preview } = facts.profile.settings;
  if (facts.paseo === "refused" || facts.unit === "refused" || facts.systemdRun === "refused")
    return { ok: false, missing: "refused" };
  if (facts.pluginFolder === null) return { ok: false, missing: "plugin" };
  if (facts.unit === null) return { ok: false, missing: "unit" };
  if (!absolute(env.XDG_RUNTIME_DIR)) return { ok: false, missing: "runtimeDir" };
  if (!facts.systemdRun) return { ok: false, missing: "systemdRun" };
  if (facts.paseo === null) return { ok: false, missing: "paseo" };
  if (facts.homeLinked) return { ok: false, missing: "home" };
  if (!facts.nft) return { ok: false, missing: "nft" };
  // A value the daemon names but box mode does not take stops the setup instead of being left out: box mode would run
  // without the admin's file or base, and nothing would say so any more. Before the folders, which are given away.
  if (preview.refused) return { ok: false, missing: "previewBase", variable: preview.variable };
  const files: string[] = [];
  for (const [{ variable, path }, arg] of fileArgs(facts.profile)) {
    if (path === null) continue;
    // The check the plugin makes of the same variable outside box mode (`server/own-files.ts`, `server/project-rules.ts`).
    if (!mountable(path)) return { ok: false, missing: "ownFile", variable };
    files.push(arg, path);
  }
  const roots = rootsNamed(facts.profile);
  // A root or box homes' folder the setup or a box does not take is missing as such: setup.sh would refuse it only later.
  if (roots.length === 0 || !roots.every(setupTakes)) return { ok: false, missing: "roots" };
  const boxHomes = setup.boxHomes;
  if (boxHomes === null || !setupTakes(boxHomes)) return { ok: false, missing: "boxHomes" };
  // A config that can't be read is left to setup.sh, which says so.
  if (facts.worktrees === "none") return { ok: false, missing: "worktreesRoot" };

  const args = ["on", "--home", paseoHomeOf(env)];
  for (const root of roots.includes(boxHomes) ? roots : [...roots, boxHomes]) args.push("--root", root);
  args.push("--box-homes", boxHomes, "--paseo", facts.paseo, "--old-unit", facts.unit);
  // The base the daemon's boxes use now (the host profile's).
  if (preview.named !== null) args.push("--preview-base", preview.named);
  args.push(...files);
  // Box mode runs only Claude and Codex (BM33): the setup puts the guard before theirs and turns every other provider
  // off, which the setup checklist says before (`boxModeOff`).
  for (const id of BOX_MODE_PROVIDERS) args.push("--provider", id);
  // systemd puts variables into a command line: `$$` is one dollar sign.
  if (facts.cliPath) args.push("--cli-path", facts.cliPath.replaceAll("$", "$$$$"));
  // No --collect: a failed setup's unit stays, so the line can say so until the next start resets it.
  const argv = ["--user", `--unit=${BOX_MODE_SETUP_UNIT}`, "--quiet"];
  // Where setup-from-app.sh leaves why the setup did not finish: it stays once the unit ended, until the next one.
  argv.push(`--property=RuntimeDirectory=${SETUP_RUNTIME_FOLDER}`, "--property=RuntimeDirectoryMode=0700");
  argv.push("--property=RuntimeDirectoryPreserve=yes");
  // setup.sh looks for podman, node, systemctl and paseo on its PATH: the daemon's, not the user manager's.
  if (env.PATH) argv.push(`--setenv=PATH=${env.PATH}`);
  argv.push("--", SETUP_SHELL, join(facts.pluginFolder, SETUP_SCRIPT), ...args);
  return { ok: true, argv, unit: facts.unit };
}

/** The setup unit's state from `systemctl show --property=ActiveState --value`'s output. Pure. */
export function setupUnitState(activeState: string): SetupUnitState {
  const state = activeState.trim();
  if (state === "failed") return "failed";
  return ["active", "activating", "deactivating", "reloading", "refreshing"].includes(state) ? "running" : null;
}

/** What setup-from-app.sh left (`result`): its first line the kind, its second what the setup said. Pure. */
export function setupEnd(result: string): SetupEnd | null {
  const [kind, text = ""] = result.split("\n");
  if (kind !== "refused" && kind !== "back" && kind !== "left") return null;
  // Text from outside: one line of plain characters, cut between two characters.
  const said = text.replace(/[\p{C}\p{Z}]+/gu, " ").trim();
  const cut = [...said.slice(0, SETUP_SAID)].filter((char) => !/^\p{Cs}$/u.test(char)).join("");
  return { kind, said: cut === "" ? null : cut };
}

/** The most bytes of `result` read: a sentence of `SETUP_SAID` characters fits. */
const RESULT_BYTES = 4 * 1024;

async function readSetupEnd(file: string): Promise<SetupEnd | null> {
  try {
    const handle = await open(file, "r");
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(RESULT_BYTES), 0, RESULT_BYTES, 0);
      return setupEnd(buffer.subarray(0, bytesRead).toString("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** `setpriv --version`'s version number, or null. Pure. */
export function setprivVersion(output: string): string | null {
  return /^setpriv from util-linux (\d+\.\d+(?:\.\d+)?)/m.exec(output)?.[1] ?? null;
}

export interface BoxModeSetupOptions {
  /** The daemon's environment, for its PATH, `XDG_RUNTIME_DIR` and Paseo's home. */
  daemonEnv: NodeJS.ProcessEnv;
  /** The host profile: box mode on, and what the setup takes. */
  profile: HostProfile;
  command: Pick<BoxCommand, "runHost" | "folderOwners">;
  /** Notes that the user agreed to the box image's build: the setup's dialog says what that downloads (B38). */
  consent: Pick<BoxImage["consent"], "give">;
  log: (line: LogText) => void;
  /** The kernel's facts; read from the host by default. */
  kernel?: () => Promise<KernelFacts>;
  /** What a folder is now; looked at on the host by default. */
  folder?: (path: string) => Promise<FolderState | null>;
  /** `/proc/self/cgroup`'s text; read by default. */
  cgroup?: () => Promise<string>;
  /** Where the network guard's folder, its rules and the uid map lie; `NET_GUARD_PATHS` by default. */
  netGuardPaths?: NetGuardPaths;
  /** The host user's login shell and home folder; from the system's user list by default. */
  hostUser?: () => HostUser;
}

/** What the folder `path` is by itself; `another` for one that is not the daemon user's, which only its namespace tells. */
async function folderHere(path: string): Promise<FolderState | "another" | null> {
  try {
    const found = await lstat(path);
    // As box-mode/checks.sh has it (`folder_without_links`).
    if (!found.isDirectory() || (await realpath(path)) !== path) return "link";
    return found.uid === process.getuid?.() ? "yours" : "another";
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? "missing" : null;
  }
}

/**
 * Whose a folder of another user is by its `uid:gid` in the daemon user's namespace, as box-mode/setup.sh takes a data
 * root: `overflow`, the overflow uid, stands for an owner outside the namespace. Pure.
 */
export function folderInNamespace(owner: string, overflow: string): FolderState | null {
  const [uid, gid] = owner.split(":");
  if (!/^\d+:\d+$/.test(owner)) return null;
  if (uid === overflow) return "others";
  if (uid === "0" || gid === "0") return "yours";
  return "boxes";
}

const overflowUid = () =>
  readFile("/proc/sys/kernel/overflowuid", "utf8").then(
    (text) => text.trim(),
    () => null,
  );

/** Whether a link leads to `path`; one that isn't there or can't be read is left to setup.sh. */
const behindLink = (path: string) =>
  realpath(path).then(
    (real) => real !== folderOf(path),
    () => false,
  );

/** Where `nft` lies: on the daemon's PATH, or where root's has it, as the guard runs with `sudo`. */
const NFT_FOLDERS = ["/usr/sbin", "/sbin", "/usr/local/sbin", "/usr/bin", "/run/current-system/sw/bin"];
async function nftThere({ PATH = "" }: NodeJS.ProcessEnv): Promise<boolean> {
  const folders = [...PATH.split(":").filter(isAbsolute), ...NFT_FOLDERS];
  return (await Promise.all(folders.map((folder) => isThere(join(folder, "nft"))))).includes(true);
}

/** Notes in the daemon log that the program check refused `program`, with its path and why; gives the fact for it. */
type Refuse = (program: string) => (reason: LogText) => Refused;

/** The line's facts and the button's one action; never throws. */
export class BoxModeSetup {
  constructor(private readonly options: BoxModeSetupOptions) {}

  /** In box mode, also one the plugin refuses (the host profile's): the setup is done there, nothing to offer. */
  get on(): boolean {
    return this.options.profile.kind !== "host";
  }

  /**
   * The line's facts: in box mode whether its network guard runs; else the kernel, what the setup would miss, its
   * unit's state, and, only where the line would offer the setup then (`offered`), whether the PATH is right for it.
   */
  async facts(paseo: PaseoCalls, offered: (facts: BoxModeFacts) => boolean): Promise<BoxModeFacts> {
    return (await this.read(paseo, offered)).facts;
  }

  /** Box mode's facts while it is on (refused or not, its network guard, the age of its files), null off; for each start too. */
  async onFacts(): Promise<Extract<BoxModeFacts, { on: true }> | null> {
    if (!this.on) return null;
    const { profile } = this.options;
    return {
      on: true,
      refused: boxHomesRefusal(profile),
      netGuard: this.netGuard(),
      hostFilesOld: hostFilesOld(profile, PLUGIN_VERSION),
    };
  }

  /** The line's facts with the setup's plan, both from one read. */
  private async read(
    paseo: PaseoCalls,
    offered: (facts: BoxModeFacts) => boolean,
  ): Promise<{ facts: BoxModeFacts; plan: ReturnType<typeof setupPlan> | null }> {
    const on = await this.onFacts();
    if (on !== null) return { facts: on, plan: null };
    const refuse = this.refusals();
    const user = (this.options.hostUser ?? (() => hostUser(this.options.daemonEnv)))();
    const pluginFolder = this.pluginFolder(paseo);
    const [kernel, planFacts, unit, setUp, folders] = await Promise.all([
      (this.options.kernel ?? (() => this.kernel(pluginFolder, refuse)))().catch(() => NO_KERNEL),
      this.planFacts(pluginFolder, refuse, user.home),
      this.unitState(refuse),
      setUpBefore(setupLib(user.home)),
      this.folderStates(),
    ]);
    const plan = setupPlan(planFacts);
    const end = unit === "failed" ? await readSetupEnd(this.resultFile()) : null;
    const missing = plan.ok ? null : plan.missing;
    const variable = plan.ok ? null : (plan.variable ?? null);
    const daemonUnit = plan.ok ? plan.unit : null;
    const facts = {
      on: false,
      kernel,
      missing,
      variable,
      unit,
      end,
      setUp,
      folders: plan.ok ? foldersNot(folders.map(({ state }) => state)) : null,
      cliPath: null,
      daemonUnit,
    } satisfies BoxModeFacts;
    if (!offered(facts)) return { facts, plan };
    const { fact, path } = await this.cliPath(user);
    return { facts: { ...facts, cliPath: fact }, plan: setupPlan({ ...planFacts, cliPath: path }) };
  }

  /**
   * Whether the CLI wrapper's folder comes first in the PATH of the host user's login shell, by the rule setup.sh
   * refuses by, and that PATH for it; the daemon's own, which setup.sh takes without one, while that can't be read.
   */
  private async cliPath(user: HostUser): Promise<{ fact: CliPathFact; path: string | null }> {
    const { daemonEnv, profile, command, log } = this.options;
    const { roots, boxHomes } = profile.settings.setup;
    const closed = [...(roots ?? "").split(":"), boxHomes ?? ""].filter((folder) => folder !== "");
    const login = await readLoginPath(user, closed, command);
    if (!login.ok) log(logLine`box mode setup: the login shell's PATH could not be read: ${login.reason}`);
    // The setup's unit runs in the home folder, as every user unit: a relative entry is looked up from there.
    const first = cliFolderFirst(login.ok ? login.path : (daemonEnv.PATH ?? ""), setupLib(user.home), user.home);
    return {
      fact: first.ok ? first : { ok: false, profile: login.ok ? login.profile : null },
      path: login.ok ? login.path : null,
    };
  }

  /**
   * What each folder the setup would take is now, the box homes' folder last. Those of another user are all looked at in
   * one run in the namespace; when it fails none of them is told. Never throws.
   */
  private async folderStates(): Promise<{ path: string; state: FolderState | null }[]> {
    const { profile, folder, command } = this.options;
    const named = [...new Set([...rootsNamed(profile), profile.settings.setup.boxHomes ?? ""])]
      .map(folderOf)
      .filter(setupTakes);
    if (folder !== undefined) return Promise.all(named.map(async (path) => ({ path, state: await folder(path) })));
    const here = await Promise.all(named.map(async (path) => ({ path, state: await folderHere(path) })));
    const others = here.flatMap(({ path, state }) => (state === "another" ? [path] : []));
    const owners = new Map<string, FolderState | null>();
    if (others.length > 0) {
      const [found, overflow] = await Promise.all([command.folderOwners(others, SHORT_RUN), overflowUid()]);
      if (overflow !== null) found?.forEach((owner, i) => owners.set(others[i]!, folderInNamespace(owner, overflow)));
    }
    return here.map(({ path, state }) => ({
      path,
      state: state === "another" ? (owners.get(path) ?? null) : state,
    }));
  }

  /**
   * What box mode's guide makes its commands of (`BoxModePlace`), only values a command can name; null in box mode,
   * where the daemon runs as the boxes' user. What is left to take back only while no setup is noted: until then the way
   * back is `setup.sh off`. Never throws.
   */
  async place(): Promise<BoxModePlace | null> {
    if (this.on) return null;
    const { daemonEnv, profile } = this.options;
    const user = (this.options.hostUser ?? (() => hostUser(daemonEnv)))();
    const lib = setupLib(user.home);
    const [ownUnit, worktrees, setUp, guard, states] = await Promise.all([
      this.ownUnit(this.refusals()),
      boxModeWorktrees(daemonEnv),
      setUpBefore(lib),
      isThere(join(lib, "box-mode", "net-guard.sh")),
      this.folderStates(),
    ]);
    const unit = ownUnit !== null && SERVICE_NAME.test(ownUnit) ? ownUnit : null;
    const roots = rootsNamed(profile)
      .map(plain)
      .filter((root) => root !== null);
    const boxHomes = plain(profile.settings.setup.boxHomes);
    const service = unit !== null && (await isThere(join(user.home, dropInsOf(unit), BOX_MODE_DROP_IN)));
    const back = setUp === null;
    return {
      unit,
      home: plain(user.home),
      paseoHome: plain(paseoHomeOf(daemonEnv)),
      roots: roots.slice(0, MAX_PLACE_ROOTS),
      boxHomes,
      worktrees: worktrees === null || worktrees === "none" ? null : plain(worktrees.folder),
      states: states.filter(({ path }) => plainFolder(path)).slice(0, MAX_PLACE_ROOTS + 1),
      left: { guard: back && guard, service: back && service },
    };
  }

  /** Where setup-from-app.sh leaves why the setup did not finish. */
  private resultFile(): string {
    return join(this.options.daemonEnv.XDG_RUNTIME_DIR ?? "/", SETUP_RUNTIME_FOLDER, "result");
  }

  /** The refusals of one read: a program it asks more than once gets one log line. */
  private refusals(): Refuse {
    const said = new Set<LogText>();
    return (program) => (reason) => {
      const line = logLine`box mode setup: ${outside(program)}: ${reason}`;
      if (!said.has(line)) this.options.log(line);
      said.add(line);
      return "refused";
    };
  }

  /**
   * The button: starts the setup when the line offers it (`offered`, the line's own rule on facts read now), else
   * refuses. A failed setup's unit is reset first, so its name is free again.
   */
  async start(paseo: PaseoCalls, offered: (facts: BoxModeFacts) => boolean): Promise<BoxModeSetupRefusal | null> {
    const { facts, plan } = await this.read(paseo, offered);
    if (!offered(facts) || plan === null || !plan.ok) return "unavailable";
    const { command, log } = this.options;
    if (!facts.on && facts.unit === "failed") {
      await command.runHost("systemctl", ["--user", "reset-failed", BOX_MODE_SETUP_UNIT], SYSTEMD_ENV, SHORT_RUN);
    }
    // What an earlier setup left never stands for this one, also when this one cannot even begin.
    await rm(this.resultFile(), { force: true }).catch(() => undefined);
    // Before the setup copies Paseo's folder, the plugin's data folder in it.
    await this.options.consent.give();
    const run = await command.runHost("systemd-run", plan.argv, SYSTEMD_ENV, SHORT_RUN);
    const failure = run.read({
      refused: (reason) => reason,
      failed: (reason) => reason,
      answer: ({ code }) => (code === 0 ? null : logLine`exit ${outside(code)}`),
    });
    if (failure !== null) {
      log(logLine`box mode setup: could not start (${failure})`);
      return "failed";
    }
    log(logLine`box mode setup: started in ${outside(BOX_MODE_SETUP_UNIT)}`);
    return null;
  }

  private async planFacts(loadedFrom: Promise<string | null>, refuse: Refuse, home: string): Promise<PlanFacts> {
    const { daemonEnv, profile } = this.options;
    const [pluginFolder, paseoPath, unit, systemdRun, worktrees, nft, homeLinked] = await Promise.all([
      loadedFrom,
      onPath("paseo", daemonEnv).then((paseo) =>
        paseo.read({ refused: refuse("paseo"), failed: () => null, answer: (found) => found }),
      ),
      this.ownUnit(refuse),
      onPath("systemd-run", daemonEnv).then((systemdRun) =>
        systemdRun.read({ refused: refuse("systemd-run"), failed: () => false, answer: () => true }),
      ),
      boxModeWorktrees(daemonEnv),
      nftThere(daemonEnv),
      Promise.all([home, paseoHomeOf(daemonEnv)].map(behindLink)).then((linked) => linked.includes(true)),
    ]);
    return { daemonEnv, profile, pluginFolder, paseo: paseoPath, unit, systemdRun, worktrees, nft, homeLinked };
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
   * service as the daemon's. `refused` when the program check refused `systemctl`, which tells the main process.
   */
  private async ownUnit(refuse: Refuse): Promise<string | Refused | null> {
    const cgroup = await (this.options.cgroup ?? ownCgroup)().catch(() => "");
    const unit = daemonUnit(cgroup);
    if (unit === null) return null;
    const argv = ["--user", "show", unit, "--property=MainPID", "--value"];
    const [run, ancestors] = await Promise.all([
      this.options.command.runHost("systemctl", argv, SYSTEMD_ENV, SHORT_RUN),
      ownAncestors(),
    ]);
    return run.read({
      refused: refuse("systemctl"),
      failed: () => null,
      answer: ({ code, stdout }) => {
        const main = code === 0 ? Number(stdout.trim()) : 0;
        return main > 0 && unitRunsDaemon(main, ancestors) ? unit : null;
      },
    });
  }

  /** Whether box mode's network guard runs for the host user (`netGuardRuns`, server/net-guard-reader.mjs). */
  private netGuard(): boolean | null {
    return netGuardRuns(this.options.netGuardPaths ?? NET_GUARD_PATHS);
  }

  private async unitState(refuse: Refuse): Promise<SetupUnitState | Refused> {
    const argv = ["--user", "show", BOX_MODE_SETUP_UNIT, "--property=ActiveState", "--value"];
    const run = await this.options.command.runHost("systemctl", argv, SYSTEMD_ENV, SHORT_RUN);
    return run.read({
      refused: refuse("systemctl"),
      failed: () => null,
      answer: ({ code, stdout }) => (code === 0 ? setupUnitState(stdout) : null),
    });
  }

  /** The kernel's facts as box-mode/checks.sh's `kernel_ready` reads them. */
  private async kernel(loadedFrom: Promise<string | null>, refuse: Refuse): Promise<KernelFacts> {
    const { command } = this.options;
    const env = ["PATH"] as const;
    const [seccomp, version, refer, lsm, userns] = await Promise.all([
      loadedFrom.then((folder) => (folder === null ? null : this.seccomp(folder, refuse))),
      command.runHost("setpriv", ["--version"], env, SHORT_RUN),
      command.runHost("setpriv", ["--landlock-access", "fs:refer", "true"], env, SHORT_RUN),
      readFile("/sys/kernel/security/lsm", "utf8").catch(() => ""),
      readFile("/proc/sys/user/max_user_namespaces", "utf8").catch(() => "0"),
    ]);
    return {
      setpriv: version.read({
        refused: refuse("setpriv"),
        failed: () => null,
        answer: ({ code, stdout }) => (code === 0 ? setprivVersion(stdout) : null),
      }),
      landlock: lsm.trim().split(",").includes("landlock"),
      landlockRefer: refer.read({
        refused: refuse("setpriv"),
        failed: () => false,
        answer: ({ code }) => code === 0,
      }),
      userNamespaces: /^\d+$/.test(userns.trim()) && Number(userns.trim()) > 0,
      release: release(),
      seccomp,
    };
  }

  /** Whether the git wrapper's seccomp filter of the plugin's folder loads, tried as `kernel_ready` tries it. */
  private async seccomp(pluginFolder: string, refuse: Refuse): Promise<boolean | Refused> {
    const machine = SECCOMP_MACHINES[process.arch];
    if (machine === undefined) return false;
    const filter = join(pluginFolder, "box-mode", `git-seccomp.${machine}.bpf`);
    const argv = ["--no-new-privs", "--seccomp-filter", filter, "true"];
    const run = await this.options.command.runHost("setpriv", argv, ["PATH"], SHORT_RUN);
    return run.read({ refused: refuse("setpriv"), failed: () => false, answer: ({ code }) => code === 0 });
  }
}

/** The computers box mode has a seccomp filter for, as `uname -m` names them (box-mode/git-seccomp.mjs). */
const SECCOMP_MACHINES: Readonly<Partial<Record<string, string>>> = Object.freeze({ x64: "x86_64", arm64: "aarch64" });

/** `path` as a command can name it, or null. */
function plain(path: string | null): string | null {
  const folder = path === null ? null : folderOf(path);
  return folder !== null && plainFolder(folder) ? folder : null;
}

/** Why folders in these states are not all the boxes' user's (`BoxModeFacts.folders`). Pure. */
function foldersNot(states: readonly (FolderState | null)[]): "others" | "yours" | "unknown" | null {
  if (states.includes("others") || states.includes("link")) return "others";
  if (states.includes("yours") || states.includes("missing")) return "yours";
  return states.includes(null) ? "unknown" : null;
}

const NO_KERNEL: KernelFacts = Object.freeze({
  setpriv: null,
  landlock: false,
  landlockRefer: false,
  userNamespaces: false,
  release: "",
  seccomp: null,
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

/** `name` looked up on the daemon's PATH through the program check: the path as found. */
async function onPath(name: string, daemonEnv: NodeJS.ProcessEnv): Promise<ProgramAnswer<string>> {
  return ProgramAnswer.ofCheck(
    await checkProgram({ program: name, pathValue: daemonEnv.PATH, uid: process.getuid?.() }),
  );
}
