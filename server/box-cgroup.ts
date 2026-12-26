import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BoxCommand, RunLimits } from "./box-command";
import type { LogText } from "./log-text";
import { boxCgroupsFromPodman, podmanCgroupsArgv } from "./podman-boxes";
import { podmanExit } from "./podman-exit";

/*
 * What a running box uses, as the kernel counts it for the box's control group (cgroup v2): Podman says where that group
 * stands, and the plugin reads its files, which hold numbers only. `podman stats` gives less: its memory leaves out what
 * programs share, such as a database's buffers, which the kernel can't take back either.
 */

const LIMITS: RunLimits = { timeoutMs: 5_000, maxBytes: 1 << 20, whenOver: "fail", stderr: true };

/** Where the kernel shows the control groups. */
export const CGROUP_ROOT = "/sys/fs/cgroup";

/** What a running box uses. */
export interface BoxUse {
  /**
   * The bytes its programs hold: their own memory and what they share, files in a memory file system (`/dev/shm`) among it.
   * Without the files the kernel keeps in memory to read them faster, which it drops by itself.
   */
  uses: number;
  /** The most it may use, in bytes; null without a limit. */
  limit: number | null;
}

/** The control group of each of the running boxes `names`, by box name; or why Podman gave none. */
export async function boxCgroups(
  command: Pick<BoxCommand, "podman">,
  names: readonly string[],
): Promise<Map<string, string> | { failed: LogText }> {
  if (names.length === 0) return new Map();
  const result = await command.podman(podmanCgroupsArgv(names), LIMITS);
  if (!result.ok) return { failed: result.reason };
  if (result.code !== 0) return { failed: podmanExit(result) };
  return boxCgroupsFromPodman(result.stdout);
}

/** What the box with the control group `group` uses now; null when that can't be read, as the box stopped meanwhile. */
export async function readBoxUse(group: string, root: string = CGROUP_ROOT): Promise<BoxUse | null> {
  const text = (file: string) => readFile(join(root, group, file), "utf8");
  try {
    return boxUseOf(await text("memory.stat"), await text("memory.max"));
  } catch {
    return null;
  }
}

/** `BoxUse` from the texts of the group's `memory.stat` and `memory.max`; null when one lacks its number. Pure. */
export function boxUseOf(stat: string, max: string): BoxUse | null {
  const [own, shared] = [numberAt(stat, "anon"), numberAt(stat, "shmem")];
  const limit = max.trim() === "max" ? null : numberOf(max.trim());
  return own === undefined || shared === undefined || limit === undefined ? null : { uses: own + shared, limit };
}

/** The number of the line `<key> <number>`. */
function numberAt(text: string, key: string): number | undefined {
  const line = text.split("\n").find((at) => at.startsWith(`${key} `));
  return line === undefined ? undefined : numberOf(line.slice(key.length + 1));
}

/** A whole number a double holds exactly; undefined for anything else. */
function numberOf(text: string): number | undefined {
  return /^[0-9]{1,16}$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
}
