import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import type { StarterLine } from "../shared/rpc";
import { logLine, outside, type LogText } from "./log-text";
import { checkProgram, type FileFacts, type ProgramCheck } from "./program-check";
import { RpcError } from "./stop";

/*
 * The launch wrap (S5, "Launch wrap"): the one module that decides what Paseo starts the agents, terminals and commands
 * of the three launch hooks behind. With `AGENT_VAULT_BOX_STARTER` set in the daemon's environment (never in a
 * setting), every start runs as `[starter, "--wrap", "--", command, …args]`, whatever the box command; the starter
 * goes through the program check first, at each start, and a starter the check refuses starts nothing (closed). Without
 * a starter nothing is wrapped, as before. The plugin passes the starter no variable names and no project: it has its
 * own list and takes the project from the working folder.
 */

/** The daemon variable naming the hardened starter; read from the daemon's environment only. */
export const BOX_STARTER_VAR = "AGENT_VAULT_BOX_STARTER";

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
  { kind: "none" } | { kind: "starter"; path: string; hardened: boolean } | { kind: "refused"; reason: LogText };

/** What decides "hardened" besides the check's answer for the starter itself. */
export interface HardenedFacts {
  /** The daemon runs as root: then a part of root is one the daemon's user can change, so nothing is hardened. */
  daemonRoot: boolean;
  /**
   * The interpreters the kernel runs for the starter (its `#!` line, and theirs in turn) passed the same check with
   * every part root's; true for a starter that is no script.
   */
  interpretersRoot: boolean;
}

/**
 * The mode from the variable's value, the program check's answer for it (`check`, asked only for an absolute value;
 * null otherwise) and the other facts "hardened" needs. Pure: the environment and the answers in, the mode out.
 */
export function starterMode(value: string | undefined, check: ProgramCheck | null, facts: HardenedFacts): StarterMode {
  if (value === undefined || value === "") return { kind: "none" };
  if (!isAbsolute(value) || check === null)
    return { kind: "refused", reason: logLine`${outside(BOX_STARTER_VAR)} is not an absolute path` };
  if (check.ok)
    return {
      kind: "starter",
      path: check.path,
      hardened: check.allRoot && !facts.daemonRoot && facts.interpretersRoot,
    };
  if (check.kind === "refused")
    return { kind: "refused", reason: logLine`${outside(check.path)} ${outside(check.reason)}` };
  return { kind: "refused", reason: logLine`${outside(value)} cannot start (${outside(check.code)})` };
}

/** The line the Boxes tab shows for a mode: null without a starter. */
export function starterLine(mode: StarterMode): StarterLine | null {
  if (mode.kind === "none") return null;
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
}

/** How many interpreters deep a `#!` line is followed; Linux follows at most 4 more (BINPRM_MAX_RECURSION). */
const MAX_INTERPRETERS = 5;

/** The interpreter a `#!` line names (its first word), null for a file that is no script. */
export function interpreterOf(head: string): string | null {
  if (!head.startsWith("#!")) return null;
  const line = head.slice(2).split("\n", 1)[0]!;
  const word = line.trim().split(/[ \t]/, 1)[0];
  return word === undefined || word === "" ? "" : word;
}

/** The first 256 bytes of `path`, as text. */
async function diskHead(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(256);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("latin1");
  } finally {
    await file.close();
  }
}

/** Decides the wrap of every start of the three launch hooks. */
export class LaunchWrap {
  constructor(private readonly options: LaunchWrapOptions) {}

  /**
   * The mode now: the variable read and the starter checked anew, so a starter swapped since the last start is judged
   * as it is. The starter gets the daemon's whole environment from Paseo, so the check takes in the daemon's PATH.
   */
  async mode(): Promise<StarterMode> {
    const value = this.options.daemonEnv[BOX_STARTER_VAR];
    const uid = "uid" in this.options ? this.options.uid : process.getuid?.();
    const facts: HardenedFacts = { daemonRoot: uid === 0, interpretersRoot: true };
    if (value === undefined || value === "" || !isAbsolute(value)) return starterMode(value, null, facts);
    const check = await this.check(value, uid);
    if (check.ok && check.allRoot && !facts.daemonRoot)
      facts.interpretersRoot = await this.interpretersRoot(check.path, uid);
    return starterMode(value, check, facts);
  }

  /** The program check for `program`, with the daemon's PATH, which the starter gets. */
  private check(program: string, uid: number | undefined): Promise<ProgramCheck> {
    const pathValue = this.options.daemonEnv.PATH;
    return checkProgram(
      { program, uid, ...(pathValue === undefined ? {} : { pathValue }) },
      ...(this.options.facts ? [this.options.facts] : []),
    );
  }

  /**
   * Whether every interpreter the kernel runs for the checked file `path` (its `#!` line, and theirs in turn) passes
   * the same check with every part root's. Only "hardened" hangs on it: the program check judges the file started, as
   * for every program the plugin starts (B26). An interpreter that is no absolute path, a chain deeper than Linux
   * follows, or a file that cannot be read counts as not root's.
   */
  private async interpretersRoot(path: string, uid: number | undefined): Promise<boolean> {
    const readHead = this.options.readHead ?? diskHead;
    let file = path;
    for (let depth = 0; depth < MAX_INTERPRETERS; depth++) {
      let head: string;
      try {
        head = await readHead(file);
      } catch {
        return false;
      }
      const interpreter = interpreterOf(head);
      if (interpreter === null) return true;
      if (!isAbsolute(interpreter)) return false;
      const check = await this.check(interpreter, uid);
      if (!check.ok || !check.allRoot) return false;
      file = check.path;
    }
    return false;
  }

  /** Whether the daemon's environment names a starter at all; without one no start waits for the wrap. */
  get named(): boolean {
    const value = this.options.daemonEnv[BOX_STARTER_VAR];
    return value !== undefined && value !== "";
  }

  /**
   * The wrap for one start of `hook`: the starter's, or undefined without a starter. Throws the one refusal sentence
   * when the check refuses the starter, and the same when anything else fails while the wrap is built, so Paseo opens
   * nothing; the log names the hook and why. `bound` holds the check to the hook's time limit: a check it ends counts
   * as a failure too. `given` is the wrap the request came with: one an earlier plugin set. With a starter named such a
   * start is refused (`WrapConflictError`): Paseo keeps the first wrap, so the box would not be used.
   */
  async wrapFor(
    hook: string,
    bound: (work: Promise<StarterMode>) => Promise<StarterMode> = (work) => work,
    given?: PluginLaunchWrap,
  ): Promise<PluginLaunchWrap | undefined> {
    if (given !== undefined && this.named) {
      this.options.log(logLine`${outside(hook)}: another plugin set a wrap, nothing starts`);
      throw new WrapConflictError();
    }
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
    return [mode.path, ...STARTER_ARGS];
  }
}
