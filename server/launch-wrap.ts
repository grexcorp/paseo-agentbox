import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import type { StarterLine } from "../shared/rpc";
import { failure, logLine, outside, type LogText } from "./log-text";
import { BUILT_IN_REFUSED, type BuiltInStart, type FinishWrap, type OwnStarter } from "./own-starter";
import { podmanOnPath, podmanOnPathNow } from "./podman-boxes";
import { RpcError } from "./stop";

/*
 * The launch wrap (S5, "Launch wrap"): the one module that decides what Paseo starts the agents, terminals and commands
 * of the three launch hooks behind. Built-in mode (`podman` on the daemon's PATH): every start runs behind the plugin's
 * own starter in the box of its project (`server/own-starter.ts`). Otherwise nothing is wrapped; on a host whose Podman
 * is not on the PATH, the setup checklist closes every start before the wrap is asked (`setupGate` in
 * server/plugin.ts, S5 11).
 */

/**
 * Why a start that came with another plugin's wrap starts nothing (S5, "Wrap conflict"): shown under the project's row
 * as its last problem. Paseo lets the first plugin that sets a wrap own it, so the vault cannot put its own in front.
 */
export const WRAP_CONFLICT_REASON: LogText = logLine`another plugin starts agents in its own wrapper, so the box can't be used. Turn that plugin off or ask whoever set up this computer.`;

/** What Paseo hears for such a start. */
export const WRAP_CONFLICT: LogText = logLine`Agentbox: ${WRAP_CONFLICT_REASON}`;

const BUILT_IN_FAILED = BUILT_IN_REFUSED.failed;

/** The refusal of a start that came with another plugin's wrap; the hooks record it for the project. */
export class WrapConflictError extends RpcError {
  constructor() {
    super(WRAP_CONFLICT);
    this.name = "WrapConflictError";
  }
}

/** The host's mode as far as the wrap goes: built-in (Podman on the PATH, the own starter there), or nothing wrapped. */
export type StarterMode = { kind: "none" } | { kind: "builtIn" };

/**
 * The line the Boxes tab shows for a mode: null when nothing is wrapped. Built-in mode shows the Stage 1 boundary: its
 * own starter is the plugin's, the daemon user's, never hardened.
 */
export function starterLine(mode: StarterMode): StarterLine | null {
  return mode.kind === "builtIn" ? "boundary" : null;
}

export interface LaunchWrapOptions {
  daemonEnv: NodeJS.ProcessEnv;
  log: (line: LogText) => void;
  /** The own starter of built-in mode; without it nothing is wrapped. */
  ownStarter?: Pick<OwnStarter, "prepare">;
}

/** Decides the wrap of every start of the three launch hooks. */
export class LaunchWrap {
  constructor(private readonly options: LaunchWrapOptions) {}

  /** The mode now: built-in when the own starter is there and Podman is on the daemon's PATH, read anew each time. */
  async mode(): Promise<StarterMode> {
    if (this.options.ownStarter === undefined) return { kind: "none" };
    return (await podmanOnPath(this.options.daemonEnv.PATH)) ? { kind: "builtIn" } : { kind: "none" };
  }

  /**
   * Whether a start waits for the wrap, answered at once: in built-in mode. Otherwise a start awaits nothing more than
   * before, and one that comes once the stop has begun goes through as before.
   */
  wraps(): boolean {
    return this.options.ownStarter !== undefined && podmanOnPathNow(this.options.daemonEnv.PATH);
  }

  /**
   * The wrap for one start of `hook`, as a function of the start's final variables: the own starter's in built-in
   * mode, or undefined outside it. It throws the own starter's sentences (`BUILT_IN_REFUSED`), from here or from the
   * function, so Paseo opens nothing; the log names the hook and why. `bound` holds the preparation to the hook's time
   * limit: one it ends counts as a failure too. `given` is the wrap the request came with: one an earlier plugin set. In
   * built-in mode such a start is refused (`WrapConflictError`): Paseo keeps the first wrap, so the box would not be
   * used. `start` is what built-in mode needs of the start; without it a start there goes into the neutral box, as one
   * without a project.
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
    const own = this.options.ownStarter;
    if (own === undefined) return undefined;
    let mode: StarterMode;
    try {
      mode = await bound(this.mode());
    } catch {
      this.options.log(logLine`${outside(hook)}: nothing starts in a built-in box: the check could not run`);
      throw new RpcError(BUILT_IN_FAILED);
    }
    if (mode.kind === "none") return undefined;
    if (given !== undefined) throw conflict();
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
