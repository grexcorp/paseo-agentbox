import { readFile, stat } from "node:fs/promises";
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
  /** The kernel's number of the control group: a box started again has another one, and counts from nothing. */
  group: string;
  /**
   * The bytes its programs hold: their own memory and what they share, files in a memory file system (`/dev/shm`) among it.
   * Without the files the kernel keeps in memory to read them faster, which it drops by itself.
   */
  uses: number;
  /**
   * The bytes its programs hold besides, which Linux swapped out of memory; 0 where the kernel doesn't count them. What was
   * read back may keep its copy there (`swapcached`): it is in memory again, so it doesn't count here.
   */
  swapped: number;
  /** The most it may use, in bytes; null without a limit. */
  limit: number | null;
  /** How long its programs ran since it started, all cores together, in ms. */
  ran: number;
  /** How many of its programs the kernel ended since it started, as memory ran out; null when that can't be read. */
  ended: number | null;
}

/** How often Podman is asked at most to find the boxes it fails at: one among 1000, or a few among 40. */
export const CGROUP_CALLS = 24;

/** Where the running boxes' control groups stand. */
interface BoxCgroups {
  /** By box name, without the boxes Podman does not say it of; null when it gave no answer. */
  groups: ReadonlyMap<string, string> | null;
  /** Podman's error, where it did not say it of all. */
  failed: LogText | null;
}

/**
 * The control group of each of the running boxes `names`. Podman ends with an error when one of them is gone meanwhile,
 * and names the groups of the others all the same: those count. At a box it can't read it ends without a word about any:
 * then each half is asked about alone, down to that box.
 */
export async function boxCgroups(command: Pick<BoxCommand, "podman">, names: readonly string[]): Promise<BoxCgroups> {
  const groups = new Map<string, string>();
  const parts = names.length === 0 ? [] : [names];
  let failed: LogText | null = null;
  for (let calls = 1; ; calls++) {
    const part = parts.shift();
    if (part === undefined) return { groups, failed };
    const result = await command.podman(podmanCgroupsArgv(part), LIMITS);
    if (!result.ok) return { groups: null, failed: result.reason };
    if (result.code === 0 || result.stdout.trim() !== "") {
      for (const [name, group] of boxCgroupsFromPodman(result.stdout)) groups.set(name, group);
      continue;
    }
    const half = Math.ceil(part.length / 2);
    if (part.length > 1) parts.push(part.slice(0, half), part.slice(half));
    else failed = podmanExit(result);
    if (calls >= CGROUP_CALLS) return { groups, failed: podmanExit(result) };
  }
}

/** What the box with the control group `group` uses now; null when that can't be read, as the box stopped meanwhile. */
export async function readBoxUse(group: string, root: string = CGROUP_ROOT): Promise<BoxUse | null> {
  const folder = join(root, group);
  const text = (file: string) => readFile(join(folder, file), "utf8");
  const number = async () => String((await stat(folder, { bigint: true })).ino);
  try {
    const began = await number();
    const events = text("memory.events").catch(() => "");
    // Only a kernel that doesn't count it has no such file; one that can't be read is a number that is missing.
    const swap = text("memory.swap.current").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "0";
      throw error;
    });
    const files = [text("memory.stat"), text("memory.max"), text("cpu.stat"), events, swap] as const;
    const use = boxUseOf(await Promise.all(files));
    // Another group by now: the box was started again in between, and the numbers may be of both.
    return use === null || (await number()) !== began ? null : { group: began, ...use };
  } catch {
    return null;
  }
}

/** The numbers of a `BoxUse` from the texts of the group's files; null when one but `events` lacks its number. Pure. */
export function boxUseOf([memory, max, cpu, events, swap]: readonly [
  memory: string,
  max: string,
  cpu: string,
  events: string,
  swap: string,
]): Omit<BoxUse, "group"> | null {
  const [own, shared, ranUs] = [numberAt(memory, "anon"), numberAt(memory, "shmem"), numberAt(cpu, "usage_usec")];
  const [limit, inSwap] = [max.trim() === "max" ? null : numberOf(max.trim()), numberOf(swap.trim())];
  if (own === undefined || shared === undefined || ranUs === undefined) return null;
  if (limit === undefined || inSwap === undefined) return null;
  return {
    uses: own + shared,
    swapped: Math.max(0, inSwap - (numberAt(memory, "swapcached") ?? 0)),
    limit,
    ran: Math.floor(ranUs / 1000),
    ended: numberAt(events, "oom_kill") ?? null,
  };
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
