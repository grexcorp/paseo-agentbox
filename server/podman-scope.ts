import type { HostProfile } from "./host-profile";
import { daemonUnit, ownCgroup } from "./daemon-unit";
import { logLine, outside, type LogText } from "./log-text";
import { checkProgram } from "./program-check";

/*
 * What a Podman command that may start a box's network runs through (B154). Rootless Podman starts pasta, the network
 * of a box, as a process of its caller, so in the caller's cgroup. In a systemd user unit a restart of the daemon ends
 * every process of that cgroup: the box stays up, without a network. There such a command runs in a scope of its own
 * (`systemd-run --user --scope`), which lives as long as pasta does. Decided here alone: `BoxCommand.podman` asks for
 * each argv that starts a network (`startsNetwork`), and the own starter gets the words in its wrap.
 */

/** The words before Podman's absolute path (none: as it is), or why a needed scope can't be had. */
export type PodmanScope =
  | { ok: true; through: readonly string[] }
  /** `missing`: no `systemd-run` on the daemon's PATH; `refused`: the program check refused it (B26). */
  | { ok: false; kind: "missing" | "refused"; reason: LogText };

const NO_SCOPE: PodmanScope = Object.freeze({ ok: true, through: Object.freeze([]) });

/**
 * The scope for Podman's `run` and `start` now. None is needed, and `systemd-run` not even looked for, where the daemon
 * runs in no systemd user unit (also a host without systemd), and in box mode, where pasta belongs to the host user's
 * Podman service (box-mode/paseo-box-podman.service). Without a scope that is needed nothing may start: the network
 * would end unseen at the next restart. The words hold no `--`, the end of the own starter's options. Never throws.
 */
export async function podmanScope(given: {
  daemonEnv: NodeJS.ProcessEnv;
  profile: HostProfile;
  /** `/proc/self/cgroup`'s text; read by default. */
  cgroup?: (() => Promise<string>) | undefined;
}): Promise<PodmanScope> {
  if (given.profile.kind !== "host") return NO_SCOPE;
  if (daemonUnit(await (given.cgroup ?? ownCgroup)()) === null) return NO_SCOPE;
  const check = await checkProgram({
    program: "systemd-run",
    pathValue: given.daemonEnv.PATH,
    uid: process.getuid?.(),
  });
  // --collect: a command that failed leaves no failed scope behind.
  if (check.ok) return { ok: true, through: [check.path, "--user", "--scope", "--quiet", "--collect"] };
  if (check.kind === "refused")
    return { ok: false, kind: "refused", reason: logLine`${outside(check.path)} ${outside(check.reason)}` };
  return {
    ok: false,
    kind: "missing",
    reason: logLine`systemd-run is not on the daemon's PATH, and the daemon runs in a systemd unit`,
  };
}
