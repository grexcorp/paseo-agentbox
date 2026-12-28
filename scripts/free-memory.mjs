// The memory still free to this process, measured in one place for scripts/locked.sh (whether one more run may start)
// and scripts/test-touched.mjs (how many test files run at once): the less of what the container's cgroup leaves (its
// OOM killer ends a run long before the machine runs short) and what the machine has. Run as a command
// (`node scripts/free-memory.mjs [pid:<pid> ...]`), it prints two numbers in whole MB: the free memory less what the runs
// under way with those pids may still take, and what one run may take (PER_RUN).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { freemem } from "node:os";

/** What one run may take, in bytes: the lint and a test file that builds a whole TypeScript program took up to 2.1 GB. */
export const PER_RUN = 2200 * 2 ** 20;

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
 * cache the kernel drops on demand (`inactive_file` of `memory.stat`, which `memory.current` counts as used), but no
 * more than `machine()`, by default the machine's available memory (`os.freemem()`, the `MemAvailable` of
 * /proc/meminfo on Linux). Without a limit or without the cgroup files: `machine()`.
 */
export function freeMemory(root = CGROUP, machine = freemem) {
  try {
    if (readFileSync(`${root}/memory.max`, "utf8").trim() === "max") return machine();
    const max = bytes(root, "memory.max");
    const current = bytes(root, "memory.current");
    const stat = readFileSync(`${root}/memory.stat`, "utf8").match(/^inactive_file (\d+)$/m);
    if (!stat) throw new Error(`${root}/memory.stat: no inactive_file`);
    return Math.min(machine(), Math.max(0, max - current + Number(stat[1])));
  } catch {
    // No cgroup v2 here, or not all of its files: the machine's free memory is all there is to go by.
    return machine();
  }
}

/** Each process by pid: its parent and the memory in bytes it holds now; none where `ps` cannot say. */
function processes() {
  const { stdout } = spawnSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" });
  const rows = (stdout ?? "").split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  return new Map(rows.filter((row) => row.length === 3).map(([pid, parent, kb]) => [pid, { parent, rss: kb * 1024 }]));
}

/**
 * What the runs with `pids` may still take, in bytes, when each may take `need`: `need` less what the run and
 * everything it started hold now (`all`), never less than nothing. A run whose pid is not known (0) or gone counts in
 * full.
 */
export function stillToTake(need, pids, all = processes()) {
  const held = new Map(pids.map((pid) => [pid, 0]));
  for (const [pid, { rss }] of all) {
    for (let at = pid; all.has(at); at = all.get(at).parent) {
      if (!held.has(at)) continue;
      held.set(at, held.get(at) + rss);
      break;
    }
  }
  return pids.reduce((sum, pid) => sum + Math.max(0, need - held.get(pid)), 0);
}

if (import.meta.main) {
  const pids = process.argv.slice(2).map((run) => Number(run.replace(/^pid:/, "")));
  const mb = (count) => Math.floor(count / 2 ** 20);
  console.log(`${mb(freeMemory() - stillToTake(PER_RUN, pids))} ${mb(PER_RUN)}`);
}
