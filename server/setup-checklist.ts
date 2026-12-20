import type { SetupLight, SetupLine, SetupReason } from "../shared/setup-checklist";

/*
 * The setup checklist's judge (S5, "Setup checklist"): each check a small pure function from facts read on the host to
 * a light and one fixed sentence; `setupLines` puts them together for the host's mode and says which red closes every
 * start. Reading the facts is not done here: these functions only judge, so a test gives them any facts.
 *
 * Which red closes: "Paseo can wrap" always; Podman and the image only in built-in mode; Infisical and the proxy only
 * with "block on failure" (the existing setting, no second rule); Paseo's agent tools whenever a provider is behind a
 * wrap. Admin group and Git identity are yellow at most and never close.
 */

/** How the host starts agents: the hardened starter, a box command without starter (no wrap), or built-in. */
export type HostMode = "starter" | "boxCommand" | "builtIn";

/** One provider of Paseo's snapshot: its ID, whether it is on, whether it applies a launch wrap. */
export interface ProviderFact {
  id: string;
  enabled: boolean;
  launchWrap: boolean;
}

/** `podman info --format json` as far as the checklist reads it: null when Podman gave no such answer. */
export interface PodmanInfo {
  rootless: boolean;
  version: string;
}

/** Paseo's agent tools as its settings have them: the global switch off, and the providers with their own off. */
export interface AgentToolsConfig {
  globalOff: boolean;
  providersOff: readonly string[];
}

export interface SetupFacts {
  mode: HostMode;
  /** Paseo's providers, or null when the snapshot could not be read. */
  providers: readonly ProviderFact[] | null;
  podman: { onPath: boolean; info: PodmanInfo | null };
  /** The image line of the boxes answer: present (null unknown), a build under way, and whether one could run. */
  image: { present: boolean | null; building: boolean; buildable: boolean };
  infisical: { configured: boolean; failed: boolean; answered: boolean };
  proxy: { configured: boolean; failed: boolean; caReady: boolean };
  agentTools: AgentToolsConfig | null;
  /** The daemon user's group names, or null when they could not be read. */
  groups: readonly string[] | null;
  /** Whether `user.name` and `user.email` of the daemon user are set; null when Git could not say. */
  git: { name: boolean | null; email: boolean | null };
  /** The existing setting "block on failure". */
  blockOnFailure: boolean;
}

interface Judged {
  light: SetupLight;
  reason: SetupReason;
}

const green = (reason: SetupReason): Judged => ({ light: "green", reason });
const yellow = (reason: SetupReason): Judged => ({ light: "yellow", reason });
const red = (reason: SetupReason): Judged => ({ light: "red", reason });

/** The least Podman the image build takes: `--pull=newer` came with `podman build` 4.2.0. */
export const LEAST_PODMAN = [4, 2, 0] as const;

/** Whether a version text such as `4.9.3` or `5.0.0-dev` is at least `least`; false for a text without numbers. */
export function versionAtLeast(version: string, least: readonly number[]): boolean {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (!match) return false;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  for (let i = 0; i < least.length; i++) {
    const have = parts[i] ?? 0;
    const need = least[i] ?? 0;
    if (have !== need) return have > need;
  }
  return true;
}

/** Paseo applies the wrap when every enabled provider says so; a provider that is off is not asked. */
export function judgeWrap(providers: readonly ProviderFact[] | null): Judged {
  if (providers === null) return red("wrapUnknown");
  return providers.every((p) => !p.enabled || p.launchWrap) ? green("wrapReady") : red("wrapMissing");
}

/** Podman on the daemon's PATH, rootless, and in built-in mode at least 4.2.0. */
export function judgePodman(podman: SetupFacts["podman"], builtIn: boolean): Judged {
  if (!podman.onPath) return red("podmanMissing");
  if (podman.info === null) return red("podmanUnreadable");
  if (!podman.info.rootless) return red("podmanNotRootless");
  if (builtIn && !versionAtLeast(podman.info.version, LEAST_PODMAN)) return red("podmanOld");
  return green("podmanReady");
}

/** The box image: there, being built, missing but buildable (yellow, with the build button), or neither (red). */
export function judgeImage(image: SetupFacts["image"]): Judged {
  if (image.present === true) return green("imageReady");
  if (image.building) return yellow("imageBuilding");
  return image.buildable ? yellow("imageMissing") : red("imageNotBuildable");
}

/** The connection to Infisical as the service list last went. */
export function judgeInfisical(infisical: SetupFacts["infisical"]): Judged {
  if (!infisical.configured) return red("infisicalNotSetUp");
  if (infisical.failed) return red("infisicalFailed");
  return infisical.answered ? green("infisicalReady") : yellow("infisicalUnchecked");
}

/** The Agent Vault proxy as its CA fetch last went. */
export function judgeProxy(proxy: SetupFacts["proxy"]): Judged {
  if (!proxy.configured) return red("proxyNotSetUp");
  if (proxy.failed) return red("proxyFailed");
  return proxy.caReady ? green("proxyReady") : yellow("proxyUnchecked");
}

/**
 * Paseo's agent tools for the providers behind the wrap (every enabled one): off when the global switch is off
 * (`daemon.tools.enabled: false` turns them off for every provider, docs/limits.md) or each such provider has its own
 * `paseoTools.enabled: false`.
 */
export function judgeAgentTools(config: AgentToolsConfig | null, providers: readonly ProviderFact[] | null): Judged {
  if (config === null || providers === null) return red("agentToolsUnknown");
  if (config.globalOff) return green("agentToolsOff");
  const off = new Set(config.providersOff);
  return providers.every((p) => !p.enabled || off.has(p.id)) ? green("agentToolsOff") : red("agentToolsOn");
}

/** The groups that give the daemon user root on most systems. */
export const ADMIN_GROUPS = Object.freeze(["sudo", "wheel", "admin"] as const);

/** The daemon user's groups: yellow at most. */
export function judgeAdminGroup(groups: readonly string[] | null): Judged {
  if (groups === null) return yellow("adminGroupUnknown");
  return groups.some((g) => (ADMIN_GROUPS as readonly string[]).includes(g))
    ? yellow("adminGroupMember")
    : green("adminGroupNone");
}

/** The Git identity a built-in box gets: yellow at most. */
export function judgeGitIdentity(git: SetupFacts["git"]): Judged {
  return git.name === true && git.email === true ? green("gitIdentityReady") : yellow("gitIdentityMissing");
}

/**
 * The checklist for the host's facts, in the tab's order: the image and Git identity lines only in built-in mode,
 * Paseo's agent tools only where a provider is behind a wrap. Outside built-in mode Podman's line is yellow at most,
 * since it closes nothing there.
 */
export function setupLines(facts: SetupFacts): SetupLine[] {
  const builtIn = facts.mode === "builtIn";
  const wrapped = facts.mode !== "boxCommand";
  const line = (check: SetupLine["check"], judged: Judged, mayClose: boolean): SetupLine => ({
    check,
    light: judged.light,
    reason: judged.reason,
    closes: mayClose && judged.light === "red",
  });
  const podman = judgePodman(facts.podman, builtIn);
  const lines: SetupLine[] = [
    line("wrap", judgeWrap(facts.providers), true),
    line("podman", builtIn || podman.light !== "red" ? podman : { ...podman, light: "yellow" }, builtIn),
  ];
  if (builtIn) {
    const image = judgeImage({ ...facts.image, buildable: facts.image.buildable && podman.light === "green" });
    lines.push(line("image", image, true));
  }
  lines.push(
    line("infisical", judgeInfisical(facts.infisical), facts.blockOnFailure),
    line("proxy", judgeProxy(facts.proxy), facts.blockOnFailure),
  );
  if (wrapped) lines.push(line("agentTools", judgeAgentTools(facts.agentTools, facts.providers), true));
  lines.push(line("adminGroup", judgeAdminGroup(facts.groups), false));
  if (builtIn) lines.push(line("gitIdentity", judgeGitIdentity(facts.git), false));
  return lines;
}

/** Whether any line closes every start. */
export function setupCloses(lines: readonly SetupLine[]): boolean {
  return lines.some((line) => line.closes);
}
