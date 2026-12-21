import { isAbsolute } from "node:path";
import { BOX_MODE_STARTER_VAR } from "../shared/setup-checklist";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import type { StarterLine } from "../shared/rpc";
import { boxCommandNamed } from "./box-command";
import { failure, logLine, outside, type LogText } from "./log-text";
import { BUILT_IN_REFUSED, type BuiltInStart, type FinishWrap, type OwnStarter } from "./own-starter";
import { podmanOnPath, podmanOnPathNow } from "./podman-boxes";
import { checkStarter, hardenedHere, type FileFacts, type HardenedFacts, type ProgramCheck } from "./program-check";
import { RpcError } from "./stop";

/*
 * The launch wrap (S5, "Launch wrap"): the one module that decides what Paseo starts the agents, terminals and commands
 * of the three launch hooks behind. With `AGENT_VAULT_BOX_STARTER` set in the daemon's environment (never in a
 * setting), every start runs as `[starter, "--wrap", "--", command, …args]`, whatever the box command; the starter
 * goes through the program check first, at each start, and a starter the check refuses starts nothing (closed). The
 * plugin passes the starter no variable names and no project: it has its own list and takes the project from the
 * working folder. Built-in mode (no starter, no box command, `podman` on the daemon's PATH): every start runs behind
 * the plugin's own starter in the box of its project (`server/own-starter.ts`). Otherwise nothing is wrapped, as
 * before; on a host without starter and box command whose Podman is not on the PATH, the setup checklist closes every
 * start before the wrap is asked (`setupGate` in server/plugin.ts, S5 11).
 */

/** The daemon variable naming the hardened starter; read from the daemon's environment only. */
export const BOX_STARTER_VAR = BOX_MODE_STARTER_VAR;

/**
 * In box mode, the daemon variable naming the starter the daemon's starter found hardened outside the user namespace,
 * as host user, before the daemon entered it (`box-mode/paseo-daemon.sh`, PN07): the resolved path, set only then.
 * Inside the namespace root of the host and its other users look alike, so only that check can say "hardened".
 */
export const BOX_STARTER_HARDENED_VAR = "AGENT_VAULT_BOX_STARTER_HARDENED";

/** The arguments between the starter and the command, always these (the contract in docs/setup.md). */
export const STARTER_ARGS = Object.freeze(["--wrap", "--"] as const);

/** What Paseo hears when a start is refused: the one sentence, whatever the reason; the log says which. */
export const STARTER_REFUSED: LogText = logLine`Agent Vault: the box starter set up on this computer did not pass the check, so nothing starts. The daemon log says why.`;

/**
 * Why a start that came with another plugin's wrap starts nothing (S5, "Wrap conflict"): shown under the project's row
 * as its last problem. Paseo lets the first plugin that sets a wrap own it, so the vault cannot put its own in front.
 */
export const WRAP_CONFLICT_REASON: LogText = logLine`another plugin starts agents in its own wrapper, so the box can't be used. Turn that plugin off or ask whoever set up this computer.`;

/** What Paseo hears for such a start. */
export const WRAP_CONFLICT: LogText = logLine`Agent Vault: ${WRAP_CONFLICT_REASON}`;

const BUILT_IN_FAILED = BUILT_IN_REFUSED.failed;

/** The refusal of a start that came with another plugin's wrap; the hooks record it for the project. */
export class WrapConflictError extends RpcError {
  constructor() {
    super(WRAP_CONFLICT);
    this.name = "WrapConflictError";
  }
}

/**
 * The host's mode as far as the wrap goes: no starter (nothing wrapped), a starter that passed the check (`hardened`
 * when every part it judged belongs to root), or a starter the check refused, with the log line's reason.
 */
export type StarterMode =
  | { kind: "none" }
  | { kind: "builtIn" }
  | { kind: "starter"; path: string; hardened: boolean }
  | { kind: "refused"; reason: LogText };

/** What decides "hardened" in the daemon: the facts of `checkStarter`, and in box mode the check outside. */
export interface DaemonHardenedFacts extends HardenedFacts {
  /** `BOX_STARTER_HARDENED_VAR`'s value: counts only for a check made in a user namespace. */
  checkedOutside?: string | undefined;
}

/**
 * The mode from the variable's value, the program check's answer for it (`check`, asked only for an absolute value;
 * null otherwise) and the other facts "hardened" needs. Pure: the environment and the answers in, the mode out. Judged
 * in a user namespace, "hardened" is the check outside it: the starter it found hardened is the one checked here.
 */
export function starterMode(
  value: string | undefined,
  check: ProgramCheck | null,
  facts: DaemonHardenedFacts,
): StarterMode {
  if (value === undefined || value === "") return { kind: "none" };
  if (!isAbsolute(value) || check === null)
    return { kind: "refused", reason: logLine`${outside(BOX_STARTER_VAR)} is not an absolute path` };
  if (check.ok)
    return {
      kind: "starter",
      path: check.path,
      hardened: check.namespace
        ? !facts.daemonRoot && facts.checkedOutside !== undefined && facts.checkedOutside === check.path
        : hardenedHere(check, facts),
    };
  if (check.kind === "refused")
    return { kind: "refused", reason: logLine`${outside(check.path)} ${outside(check.reason)}` };
  return { kind: "refused", reason: logLine`${outside(value)} cannot start (${outside(check.code)})` };
}

/**
 * The line the Boxes tab shows for a mode: null without a starter. Built-in mode shows the Stage 1 boundary: its own
 * starter is the plugin's, the daemon user's, never hardened.
 */
export function starterLine(mode: StarterMode): StarterLine | null {
  if (mode.kind === "none") return null;
  if (mode.kind === "builtIn") return "boundary";
  if (mode.kind === "refused") return "refused";
  return mode.hardened ? "hardened" : "boundary";
}

export interface LaunchWrapOptions {
  daemonEnv: NodeJS.ProcessEnv;
  log: (line: LogText) => void;
  /** The daemon's user ID; by default `process.getuid()`. */
  uid?: number | undefined;
  /** Where the program check reads its facts; the disk by default. */
  facts?: FileFacts;
  /** The first bytes of a file, to find a script's `#!` line; the disk by default. */
  readHead?: (path: string) => Promise<string>;
  /** The own starter of built-in mode; without it built-in mode wraps nothing. */
  ownStarter?: Pick<OwnStarter, "prepare">;
}

/** Decides the wrap of every start of the three launch hooks. */
export class LaunchWrap {
  constructor(private readonly options: LaunchWrapOptions) {}

  /**
   * The mode now: the variable read and the starter checked anew, so a starter swapped since the last start is judged
   * as it is. The starter gets the daemon's whole environment from Paseo, so the check takes in the daemon's PATH.
   */
  async mode(): Promise<StarterMode> {
    const env = this.options.daemonEnv;
    const value = env[BOX_STARTER_VAR];
    if (this.builtInCandidate) return (await podmanOnPath(env.PATH)) ? { kind: "builtIn" } : { kind: "none" };
    const uid = "uid" in this.options ? this.options.uid : process.getuid?.();
    if (value === undefined || value === "" || !isAbsolute(value))
      return starterMode(value, null, { daemonRoot: uid === 0, interpretersRoot: true });
    const pathValue = env.PATH;
    const { check, facts } = await checkStarter(
      { program: value, uid, ...(pathValue === undefined ? {} : { pathValue }) },
      this.options.facts,
      this.options.readHead,
    );
    return starterMode(value, check, { ...facts, checkedOutside: env[BOX_STARTER_HARDENED_VAR] });
  }

  /** Whether the daemon's environment names a starter at all. */
  get named(): boolean {
    const value = this.options.daemonEnv[BOX_STARTER_VAR];
    return value !== undefined && value !== "";
  }

  /** Neither a starter nor a box command named, and the own starter there: built-in mode when Podman is on the PATH. */
  private get builtInCandidate(): boolean {
    const env = this.options.daemonEnv;
    return !this.named && !boxCommandNamed(env) && this.options.ownStarter !== undefined;
  }

  /**
   * Whether a start waits for the wrap, answered at once: with a starter named, or in built-in mode. Without either a
   * start awaits nothing more than before, and one that comes once the stop has begun goes through as before.
   */
  wraps(): boolean {
    return this.named || (this.builtInCandidate && podmanOnPathNow(this.options.daemonEnv.PATH));
  }

  /**
   * The wrap for one start of `hook`, as a function of the start's final variables: the starter's, the own starter's
   * in built-in mode, or undefined with neither. Throws the one refusal sentence when the check refuses the starter,
   * and the same when anything else fails while the wrap is built, so Paseo opens nothing; the log names the hook and
   * why. In built-in mode it throws the own starter's sentences (`BUILT_IN_REFUSED`), from here or from the function.
   * `bound` holds the check to the hook's time limit: a check it ends counts as a failure too. `given` is the wrap the
   * request came with: one an earlier plugin set. With a starter named or in built-in mode such a start is refused
   * (`WrapConflictError`): Paseo keeps the first wrap, so the box would not be used. `start` is what built-in mode
   * needs of the start; without it a start there goes into the neutral box, as one without a project.
   */
  async wrapFor(
    hook: string,
    bound: <T>(work: Promise<T>) => Promise<T> = (work) => work,
    given?: PluginLaunchWrap,
    start?: BuiltInStart,
  ): Promise<FinishWrap | undefined> {
    const conflict = () => {
      this.options.log(logLine`${outside(hook)}: another plugin set a wrap, nothing starts`);
      return new WrapConflictError();
    };
    if (given !== undefined && this.named) throw conflict();
    let mode: StarterMode;
    try {
      mode = await bound(this.mode());
    } catch {
      mode = { kind: "refused", reason: logLine`the check could not run` };
    }
    if (mode.kind === "none") return undefined;
    if (mode.kind === "refused") {
      this.options.log(logLine`${outside(hook)}: box starter refused, nothing starts: ${mode.reason}`);
      throw new RpcError(STARTER_REFUSED);
    }
    if (mode.kind === "starter") {
      const wrap: PluginLaunchWrap = [mode.path, ...STARTER_ARGS];
      return Object.assign(() => wrap, { inBox: false });
    }
    if (given !== undefined) throw conflict();
    const own = this.options.ownStarter;
    if (own === undefined) return undefined;
    const prepared = own.prepare(
      hook,
      start ?? { cwd: "/", project: () => Promise.resolve(null), projects: () => Promise.resolve([]) },
    );
    // Past the bound the start is refused; what the preparation ends with then is no one's to hear.
    prepared.catch(() => undefined);
    try {
      return await bound(prepared);
    } catch (error) {
      if (error instanceof RpcError) throw error;
      this.options.log(logLine`${outside(hook)}: nothing starts in a built-in box: ${failure(error)}`);
      throw new RpcError(BUILT_IN_FAILED);
    }
  }
}
