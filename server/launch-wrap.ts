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
 * The host's mode as far as the wrap goes: no starter (nothing wrapped), a starter that passed the check (`hardened`
 * when every part it judged belongs to root), or a starter the check refused, with the log line's reason.
 */
export type StarterMode =
  { kind: "none" } | { kind: "starter"; path: string; hardened: boolean } | { kind: "refused"; reason: LogText };

/**
 * The mode from the variable's value and the program check's answer for it (`check`, asked only for an absolute
 * value; null otherwise). Pure: the environment and the check's answer in, the mode out.
 */
export function starterMode(value: string | undefined, check: ProgramCheck | null): StarterMode {
  if (value === undefined || value === "") return { kind: "none" };
  if (!isAbsolute(value) || check === null)
    return { kind: "refused", reason: logLine`${outside(BOX_STARTER_VAR)} is not an absolute path` };
  if (check.ok) return { kind: "starter", path: check.path, hardened: check.allRoot };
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
    if (value === undefined || value === "" || !isAbsolute(value)) return starterMode(value, null);
    const uid = "uid" in this.options ? this.options.uid : process.getuid?.();
    const pathValue = this.options.daemonEnv.PATH;
    const check = await checkProgram(
      { program: value, uid, ...(pathValue === undefined ? {} : { pathValue }) },
      ...(this.options.facts ? [this.options.facts] : []),
    );
    return starterMode(value, check);
  }

  /** Whether the daemon's environment names a starter at all; without one no start waits for the wrap. */
  get named(): boolean {
    const value = this.options.daemonEnv[BOX_STARTER_VAR];
    return value !== undefined && value !== "";
  }

  /**
   * The wrap for one start of `hook`: the starter's, or undefined without a starter. Throws the one refusal sentence
   * when the check refuses the starter, and the same when anything else fails while the wrap is built, so Paseo opens
   * nothing; the log names the hook and why.
   */
  async wrapFor(hook: string): Promise<PluginLaunchWrap | undefined> {
    let mode: StarterMode;
    try {
      mode = await this.mode();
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
