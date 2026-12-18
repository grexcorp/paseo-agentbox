// The memory still free to this process, measured in one place for scripts/locked.sh (its wait before a heavy run)
// and scripts/test-touched.mjs (how many test files run at once). In a container the machine's free memory says
// little: the container's cgroup sets the limit, and its OOM killer ends a run long before the machine runs short.
// Run as a command (`node scripts/free-memory.mjs`), it prints the free memory in whole MB.
import { readFileSync } from "node:fs";
import { freemem } from "node:os";

/** Where cgroup v2 shows this process's own cgroup. */
const CGROUP = "/sys/fs/cgroup";

/** A file of the cgroup at `root` as a whole number of bytes. */
function bytes(root, name) {
  const text = readFileSync(`${root}/${name}`, "utf8").trim();
  if (!/^\d+$/.test(text)) throw new Error(`${root}/${name}: not a number: ${text}`);
  return Number(text);
}

/**
 * The free memory in bytes. With a cgroup v2 limit (`memory.max` not `max`): the limit less the use, plus the page
 * cache the kernel drops on demand (`inactive_file` of `memory.stat`, which `memory.current` counts as used). Without
 * a limit or without the cgroup files: `fallback()`, by default the machine's available memory (`os.freemem()`, the
 * `MemAvailable` of /proc/meminfo on Linux).
 */
export function freeMemory(root = CGROUP, fallback = freemem) {
  try {
    if (readFileSync(`${root}/memory.max`, "utf8").trim() === "max") return fallback();
    const max = bytes(root, "memory.max");
    const current = bytes(root, "memory.current");
    const stat = readFileSync(`${root}/memory.stat`, "utf8").match(/^inactive_file (\d+)$/m);
    if (!stat) throw new Error(`${root}/memory.stat: no inactive_file`);
    return Math.max(0, max - current + Number(stat[1]));
  } catch {
    // No cgroup v2 here, or not all of its files: the machine's free memory is all there is to go by.
    return fallback();
  }
}

if (import.meta.main) console.log(Math.floor(freeMemory() / 2 ** 20));
