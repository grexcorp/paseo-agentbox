import { readFile } from "node:fs/promises";
import { SERVICE_NAME } from "../shared/setup-checklist";

/** `/proc/self/cgroup`'s text; "" when it cannot be read. Never throws. */
export function ownCgroup(): Promise<string> {
  return readFile("/proc/self/cgroup", "utf8").catch(() => "");
}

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
