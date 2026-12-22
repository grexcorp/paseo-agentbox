// Whether box mode's network guard (box-mode/net-guard.sh) covers the host user. The one source for the plugin (the
// setup checklist's line *Box mode*, server/box-mode-setup.ts), which imports this file, and for the own starter,
// which asks it before a start without the plugin's hook (box-mode/no-host-start, the neutral start file); the
// starter's text holds this file as it is (`NET_GUARD_READER_SOURCE`, server/net-guard-reader-source.ts, made from it
// by scripts/starter-sources.mjs). So it is plain JavaScript: one import of node:fs under a name the starter does not
// use, and none of its names defined again in the starter.
import * as netGuardFs from "node:fs";

/**
 * What box mode's network guard leaves on the host, each readable by every user: its unit's runtime folder, which
 * systemd keeps exactly while the unit is active (the daemon cannot ask systemd over the system bus from its user
 * namespace), and its rules; and the daemon's own uid map, naming the host user. box-mode/net-guard.sh names the first
 * two (test/net-guard.test.ts compares them).
 */
export const NET_GUARD_PATHS = Object.freeze({
  running: "/run/paseo-box-net-guard",
  rules: "/etc/paseo-box/net-guard.nft",
  uidMap: "/proc/self/uid_map",
});

/**
 * Whether the guard's rules (the text of `NET_GUARD_PATHS.rules`) match the host user, who runs box mode's Podman and
 * so pasta: the uid the daemon's user namespace maps its 0 to (`/proc/self/uid_map`'s text). Every `meta skuid` must
 * name it, and there must be one; outside a user namespace (0 mapped to 0) no host user is known. Pure.
 */
export function netGuardCovers(rules, uidMap) {
  const hostUid = /^\s*0\s+(\d+)\s+\d+\s*$/m.exec(uidMap)?.[1];
  if (hostUid === undefined || hostUid === "0") return false;
  const uids = [...rules.matchAll(/\bmeta skuid (\d+)\b/g)].map((m) => m[1]);
  return uids.length > 0 && uids.every((uid) => uid === hostUid);
}

/**
 * Whether the guard runs for the host user, read at `paths` (`NET_GUARD_PATHS`): its unit's runtime folder there and
 * its rules naming the uid the daemon's namespace maps its 0 to (`netGuardCovers`); null when a file could not be
 * read for another reason than missing. The daemon cannot read the loaded nftables rules (that takes CAP_NET_ADMIN),
 * so the unit and its file stand for them; the unit loads them again whenever nftables.service loads its own.
 */
export function netGuardRuns(paths) {
  try {
    if (!netGuardFs.statSync(paths.running).isDirectory()) return false;
    const rules = netGuardFs.readFileSync(paths.rules, "utf8");
    const uidMap = netGuardFs.readFileSync(paths.uidMap, "utf8");
    return netGuardCovers(rules, uidMap);
  } catch (error) {
    const code = error?.code;
    return code === "ENOENT" || code === "ENOTDIR" ? false : null;
  }
}
