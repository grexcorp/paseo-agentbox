import { readFile } from "node:fs/promises";
import { SERVICE_NAME } from "../shared/setup-checklist";

/** `/proc/self/cgroup`'s text; "" when it cannot be read. Never throws. */
export function ownCgroup(): Promise<string> {
  return readFile("/proc/self/cgroup", "utf8").catch(() => "");
}

/** The parts of the daemon's cgroup below its user's service manager, from `/proc/self/cgroup`'s text; none outside it. */
function belowManager(cgroup: string): string[] {
  for (const line of cgroup.split("\n")) {
    // cgroup v2 (`0::<path>`), or the systemd hierarchy of v1.
    const match = /^(?:0::|\d+:name=systemd:)(\/.*)$/.exec(line.trim());
    if (!match?.[1]) continue;
    const parts = match[1].split("/");
    const manager = parts.findIndex((part) => /^user@\d+\.service$/.test(part));
    if (manager >= 0 && manager < parts.length - 1) return parts.slice(manager + 1);
  }
  return [];
}

/**
 * The systemd user unit the daemon runs in, for setup.sh (`--old-unit`), from `/proc/self/cgroup`'s text; null outside
 * one, and for a unit whose name setup.sh does not take. Pure.
 */
export function daemonUnit(cgroup: string): string | null {
  const unit = belowManager(cgroup).at(-1) ?? "";
  // The unit's name goes into setup.sh's state file: its characters only.
  return SERVICE_NAME.test(unit) ? unit : null;
}

/**
 * Whether the daemon runs in a systemd user service, whatever its name (systemd escapes a `-` as `\x2d`) and also in a
 * cgroup of its own below it: a restart of the service ends all it holds. Pure.
 */
export function inUserService(cgroup: string): boolean {
  return belowManager(cgroup).some((part) => part.endsWith(".service"));
}
