import { AGENT_TOOLS_OFF, agentToolsConfig } from "../shared/paseo-config.mjs";
import type { BoxModePlace } from "../shared/box-mode-commands";
import type { AgentToolsOffRefusal, BoxModeSetupRefusal } from "../shared/rpc";
import {
  ADMIN_GROUPS,
  BOX_MODE_OFFERED,
  BOX_MODE_PROVIDERS,
  LEAST_NOSYMFOLLOW,
  LEAST_PODMAN,
  LEAST_SETPRIV,
  SETUP_VARIABLE,
  SETUP_CHECKS,
  BUILD_IMAGE_FIRST,
  PODMAN_LATE,
  SETUP_NOT_COMPLETE,
  closedStartBy,
  setupCloses,
  type SetupLight,
  type SetupLine,
  type PodmanSource,
  type ProfileFile,
  type SetupReason,
} from "../shared/setup-checklist";
import type { BoxImageLine } from "../shared/box-image";
import type { VaultUse } from "../shared/settings";
import { BoxModeSetup, type BoxModeSetupOptions } from "./box-mode-setup";
import type { Deadline } from "./deadline";
import type { Lifetime } from "./lifetime";
import { failure, logLine, outside, type LogText } from "./log-text";
import { readProviders, SetupReader, type SetupReaderOptions } from "./setup-facts";
import { VaultUnavailableError } from "./sessions";
import { RpcError, type PaseoCalls } from "./stop";
import type { AgentToolsConfig } from "../shared/paseo-config.mjs";

/*
 * The setup checklist (S5, "Setup checklist"): the one module that reads, judges and caches the host's setup, with
 * three ways in: `lines` for the tab, `gate` for each start of the launch hooks (`server/launches.ts`), and
 * `setUpBoxMode` for the box mode line's button, which applies the line's own offer rule. The readers
 * (`server/setup-facts.ts`, `server/box-mode-setup.ts`) and the judges below sit behind it; no other server module
 * imports them (lint rule `invariant/setup-readers`, invariant LW6).
 *
 * Each judge is a small pure function from facts read on the host to a light and one fixed sentence; `setupLines` puts
 * them together and says which red closes every start. Which red closes: "Paseo can wrap" (but not while no
 * provider is on), Podman and the image always; Infisical and the proxy only with "block on failure" (the existing setting, no second rule), and only where
 * it refuses a start (a failed read of Infisical; a proxy URL missing while Infisical is set up); Paseo's agent tools
 * whenever a provider is behind a wrap. Admin group and Git identity never close and are yellow at most (the Git identity red only while the program check
 * refuses Git); box mode
 * closes only while it runs without its network guard (or its state could not be read), else never (off, its red says
 * which kernel feature the setup would refuse without).
 */

/**
 * How long a start waits, within its hook's budget, while a provider that would close it is still loading in Paseo's
 * snapshot (Paseo has not looked for its program yet, as right after the daemon starts); how often it reads again
 * meanwhile. Still loading after that, the start is refused.
 */
export const PROVIDERS_LOADING_MS = 5_000;
export const PROVIDERS_POLL_MS = 250;

/** How long turning Paseo's agent tools off waits for Paseo: below its 30 s for a plugin call. */
export const AGENT_TOOLS_OFF_MS = 20_000;

/**
 * One provider of Paseo's snapshot: its ID, whether it is on (enabled and its program there, so Paseo may start it),
 * whether it applies a launch wrap.
 */
export interface ProviderFact {
  id: string;
  enabled: boolean;
  launchWrap: boolean;
  /** Paseo has not yet looked for its program (status `loading`): it may still turn out not to be there. */
  loading: boolean;
}

/**
 * A fact read by a program the program check (B26) refused to start, so the line says that rather than "no answer"
 * (server/child-run.ts, `refused`).
 */
export type Refused = "refused";

/** A fact Podman did not give in time (B238): it closes starts, but nothing is known to be wrong. */
export type Late = "late";

/** `podman info --format json` as far as the checklist reads it: null when Podman gave no such answer. */
export interface PodmanInfo {
  rootless: boolean;
  version: string;
}

/** Paseo's agent tools as its settings have them: the global switch off, and the providers with their own off. */
export type { AgentToolsConfig };

/** The kernel and util-linux as box mode needs them (box-mode/checks.sh, `kernel_ready`). */
export interface KernelFacts {
  /** `setpriv`'s util-linux version, null when it gave none, `refused` when the program check refused it. */
  setpriv: string | Refused | null;
  /** Landlock among the kernel's security modules (`/sys/kernel/security/lsm`). */
  landlock: boolean;
  /** `setpriv --landlock-access fs:refer` works: Landlock ABI 2 or later; `refused` as for `setpriv`. */
  landlockRefer: boolean | Refused;
  /** `user.max_user_namespaces` is above 0. */
  userNamespaces: boolean;
  /** The kernel's release (`uname -r`), for `nosymfollow`. */
  release: string;
  /** The git wrapper's seccomp filter loads; null when it was not tried, which `setup.sh` does again anyway. */
  seccomp: boolean | Refused | null;
}

/** The first value box mode's setup lacks on this host (`server/box-mode-setup.ts`, `setupPlan`). */
export type BoxModeMissing =
  | "plugin"
  | "unit"
  | "runtimeDir"
  | "systemdRun"
  | "paseo"
  | "home"
  | "nft"
  | "roots"
  | "boxHomes"
  | "worktreesRoot"
  | "ownFile"
  | "previewBase";

/** The setup's own unit: running, failed (and not yet reset), or neither. */
export type SetupUnitState = "running" | "failed" | null;

/**
 * Why the last setup from the app did not finish, as `box-mode/setup-from-app.sh` left it: `refused` before it changed
 * anything, or a step that failed with everything put back (`back`) or not (`left`); with what the setup said, its
 * sentence or the step's name (text from outside, cut and cleaned), null when it said nothing.
 */
export interface SetupEnd {
  kind: "refused" | "back" | "left";
  said: string | null;
}

/**
 * Whether the CLI wrapper's folder comes first in the PATH of the host user's login shell, or in the daemon's while
 * that shell's could not be read: then `profile` is null, else the file of the home folder a line for it goes into.
 */
export type CliPathFact = { ok: true } | { ok: false; profile: ProfileFile | null };

/**
 * Why the plugin refuses box mode for its box homes' folder (`server/host-profile.ts`): none named, or one it cannot
 * use.
 */
export type BoxHomesRefusal = "noBoxHomes" | "badBoxHomes";

/**
 * Box mode: on (`refused` with why when the plugin refuses it for its box homes' folder, else null), with whether its
 * network guard runs (null when its state could not be read) and whether its files on the host are older than the
 * plugin, or off with the kernel, what the setup lacks, and the
 * state of its unit.
 */
export type BoxModeFacts =
  | { on: true; refused: BoxHomesRefusal | null; netGuard: boolean | null; hostFilesOld: boolean }
  | {
      on: false;
      kernel: KernelFacts;
      /** What the setup lacks; `refused` when the program check refused a program it needs. */
      missing: BoxModeMissing | Refused | null;
      /** With `missing` "ownFile" or "previewBase": the daemon variable whose value box mode does not take. */
      variable: string | null;
      /** The setup's unit; `refused` when the program check refused `systemctl`, which tells it. */
      unit: SetupUnitState | Refused;
      /** Why the setup of a failed unit did not finish; null when it left nothing to read. */
      end: SetupEnd | null;
      /**
       * What the setup's own notes on this host say, though this daemon runs outside box mode: it is set up (`done`), or
       * a setup stopped before its end and only `setup.sh off` puts back what it did (`halfway`); null without either.
       */
      setUp: "done" | "halfway" | null;
      /**
       * With nothing missing, why the setup's folders are not the boxes' user's yet, as `setup.sh` wants them: one that
       * can't be given (`others`: another user's, or a link leads to it), one not there or still the host user's
       * (`yours`), or one that can't be told (`unknown`); null once all are.
       */
      folders: "others" | "yours" | "unknown" | null;
      /** Read only when nothing else keeps the setup from being offered; null otherwise. */
      cliPath: CliPathFact | null;
      /** The daemon's systemd user unit the setup would stop and turn off (`--old-unit`), null without a plan. */
      daemonUnit: string | null;
    };

export interface SetupFacts {
  /** Paseo's providers, or null when the snapshot could not be read. */
  providers: readonly ProviderFact[] | null;
  /** Whether Paseo runs in box mode (`BoxModeSetup.on`): then only Claude and Codex may be on (BM33). */
  inBoxMode: boolean;
  /** `info` is `refused` when the program check refused Podman, `late` when it did not answer in time. */
  podman: { onPath: boolean; info: PodmanInfo | Refused | Late | null };
  /** The distribution a missing Podman can be installed from by a known command; null for any other. */
  podmanFrom: PodmanSource | null;
  /** The image line of the boxes answer: present (null unknown), a build under way, whether the user is to be asked first, and whether one could run (`late` when Podman did not say in time). */
  image: Pick<BoxImageLine, "present" | "askFirst"> & { building: boolean; buildable: boolean | Late };
  /** What this computer does with Agent Vault, by the saved settings. */
  vault: VaultUse;
  infisical: { configured: boolean; failed: boolean; answered: boolean };
  proxy: { configured: boolean; failed: boolean; caReady: boolean };
  agentTools: AgentToolsConfig | null;
  /** The daemon user's group names, or null when they could not be read. */
  groups: readonly string[] | null;
  /**
   * Whether boxes get a Git name and e-mail: chosen in the settings, else the daemon user's `user.name` and `user.email`; null when Git could not say, `refused` when the
   * program check refused Git.
   */
  git: { name: boolean | Refused | null; email: boolean | Refused | null };
  /** The existing setting "block on failure". */
  blockOnFailure: boolean;
  boxMode: BoxModeFacts;
}

interface Judged {
  light: SetupLight;
  reason: SetupReason;
}

const green = (reason: SetupReason): Judged => ({ light: "green", reason });
const yellow = (reason: SetupReason): Judged => ({ light: "yellow", reason });
const red = (reason: SetupReason): Judged => ({ light: "red", reason });

/** Whether a version text such as `4.9.3` or `5.0.0-dev` is at least `least`; false for a text without numbers. */
function versionAtLeast(version: string, least: readonly number[]): boolean {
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

/**
 * Paseo applies the wrap when every enabled provider says so; a provider that is off is not asked. In box mode only
 * Claude and Codex may be on besides (BM33): Paseo asks every other provider without a hook, and box mode's starter
 * refuses while config.json leaves one on. With none on (Paseo found no provider's program, or each is turned off) no
 * agent starts, so the line is red, but it closes nothing (`startLines`).
 */
function judgeWrap(providers: readonly ProviderFact[] | null, inBoxMode: boolean): Judged {
  if (providers === null) return red("wrapUnknown");
  const on = providers.filter((p) => p.enabled);
  if (inBoxMode && on.some((p) => !BOX_MODE_PROVIDERS.includes(p.id))) return red("wrapOtherProvider");
  if (on.length === 0) return red("wrapNoProvider");
  return on.every((p) => p.launchWrap) ? green("wrapReady") : red("wrapMissing");
}

/** Podman on the daemon's PATH, rootless, and at least 4.2.0. */
function judgePodman(podman: SetupFacts["podman"]): Judged {
  if (!podman.onPath) return red("podmanMissing");
  if (podman.info === "refused") return red("programRefused");
  if (podman.info === "late") return red("podmanLate");
  if (podman.info === null) return red("podmanUnreadable");
  if (!podman.info.rootless) return red("podmanNotRootless");
  if (!versionAtLeast(podman.info.version, LEAST_PODMAN)) return red("podmanOld");
  return green("podmanReady");
}

/**
 * The box image: there, being built, missing but buildable (with the build button: yellow, or red while the user has to
 * be asked first, B38), not known as Podman did not say in time (red, B238), or neither (red).
 */
function judgeImage(image: SetupFacts["image"]): Judged {
  if (image.present === true) return green("imageReady");
  if (image.building) return yellow("imageBuilding");
  if (image.buildable === "late") return red("podmanLate");
  if (!image.buildable) return red("imageNotBuildable");
  return image.askFirst ? red("imageNotAllowed") : yellow("imageMissing");
}

/** Agent Vault is optional (B293): with nothing of it entered both its lines are yellow, or fine once it was put away. */
function judgeVaultUse(vault: VaultUse): Judged | null {
  if (vault === "begun") return null;
  return vault === "notNeeded" ? green("vaultNotNeeded") : yellow("vaultUnset");
}

/** The connection to Infisical as the service list last went. */
function judgeInfisical(infisical: SetupFacts["infisical"]): Judged {
  if (!infisical.configured) return red("infisicalNotSetUp");
  if (infisical.failed) return red("infisicalFailed");
  return infisical.answered ? green("infisicalReady") : yellow("infisicalUnchecked");
}

/** The Agent Vault proxy as its CA fetch last went. */
function judgeProxy(proxy: SetupFacts["proxy"]): Judged {
  if (!proxy.configured) return red("proxyNotSetUp");
  if (proxy.failed) return red("proxyFailed");
  return proxy.caReady ? green("proxyReady") : yellow("proxyUnchecked");
}

/**
 * Paseo's agent tools for the providers behind the wrap (every enabled one): off when the global switch is off
 * (`daemon.tools.enabled: false` turns them off for every provider, docs/limits.md) or each such provider has its own
 * `paseoTools.enabled: false`. In box mode the red line has no button, as its starter takes only the provider's own
 * (box-mode/paseo-tools.mjs).
 */
function judgeAgentTools(
  config: AgentToolsConfig | null,
  providers: readonly ProviderFact[] | null,
  inBoxMode: boolean,
): Judged {
  if (config === null || providers === null) return red("agentToolsUnknown");
  if (config.globalOff) return green("agentToolsOff");
  const off = new Set(config.providersOff);
  const on = providers.filter((p) => p.enabled && !off.has(p.id));
  if (on.length === 0) return green("agentToolsOff");
  // Only providers still loading: Paseo may yet find them not installed, so the start waits for it (`SetupChecklist.gate`).
  return on.every((p) => p.loading)
    ? red("agentToolsLoading")
    : red(inBoxMode ? "agentToolsOnInBoxMode" : "agentToolsOn");
}

/** The daemon user's groups: yellow at most. */
function judgeAdminGroup(groups: readonly string[] | null): Judged {
  if (groups === null) return yellow("adminGroupUnknown");
  return groups.some((g) => (ADMIN_GROUPS as readonly string[]).includes(g))
    ? yellow("adminGroupMember")
    : green("adminGroupNone");
}

/** The Git identity a built-in box gets: yellow at most, red only while the program check refuses Git. */
function judgeGitIdentity(git: SetupFacts["git"]): Judged {
  if (git.name === "refused" || git.email === "refused") return red("programRefused");
  return git.name === true && git.email === true ? green("gitIdentityReady") : yellow("gitIdentityMissing");
}

const MISSING_REASONS: Readonly<Record<BoxModeMissing, SetupReason>> = Object.freeze({
  plugin: "boxModeNoPlugin",
  unit: "boxModeNoUnit",
  runtimeDir: "boxModeNoRuntimeDir",
  systemdRun: "boxModeNoSystemdRun",
  paseo: "boxModeNoPaseo",
  home: "boxModeHomeLinked",
  nft: "boxModeNoNft",
  roots: "boxModeNoRoots",
  boxHomes: "boxModeNoBoxHomes",
  worktreesRoot: "boxModeNoWorktreesRoot",
  ownFile: "boxModeOwnFileRefused",
  previewBase: "boxModePreviewBaseRefused",
});

const FOLDER_REASONS = Object.freeze({
  others: "boxModeFoldersOthers",
  yours: "boxModeFoldersYours",
  unknown: "boxModeFoldersUnknown",
} as const satisfies Record<string, SetupReason>);

/** The reasons whose line names the daemon variable box mode does not take. */
const VARIABLE_REASONS: readonly SetupReason[] = Object.freeze([MISSING_REASONS.ownFile, MISSING_REASONS.previewBase]);

/**
 * Box mode: green while on with its network guard, yellow then while its files on the host are older than the plugin; red while on but refused for its box homes' folder, without the
 * guard, or when its state could not be read; a setup under way yellow; one that stopped halfway red, and one that is
 * there without this daemon in box mode yellow, as neither can be set up again; a program the program check refused
 * red, before anything missing, as what it would tell is not known; a kernel feature missing red, naming it; else
 * yellow, naming the first value the setup lacks, then folders that are not the boxes' user's yet, then a PATH without the CLI wrapper's folder first, then how the last
 * setup ended, or that it can be set up here. Its red closes every start only for the network guard (`startLines`).
 */
function judgeBoxMode(boxMode: BoxModeFacts): Judged {
  if (boxMode.on) {
    if (boxMode.refused !== null) {
      return red(boxMode.refused === "noBoxHomes" ? "boxModeRefusedNoBoxHomes" : "boxModeRefusedBadBoxHomes");
    }
    if (boxMode.netGuard === null) return red("boxModeNetGuardUnknown");
    if (!boxMode.netGuard) return red("boxModeNoNetGuard");
    return boxMode.hostFilesOld ? yellow("boxModeHostFilesOld") : green("boxModeOn");
  }
  if (boxMode.unit === "running") return yellow("boxModeSettingUp");
  const { kernel, missing, end, cliPath } = boxMode;
  const failed = boxMode.unit === "failed";
  // By the setup's notes on the disk, not its unit's end: they outlast a restart and a setup that was killed, and
  // `setup.sh off` by hand, which the line asks for, takes them away.
  if (boxMode.setUp === "halfway") return red("boxModeSetupStuck");
  if (boxMode.setUp === "done") return yellow("boxModeSetUpAlready");
  if (
    kernel.setpriv === "refused" ||
    kernel.landlockRefer === "refused" ||
    kernel.seccomp === "refused" ||
    missing === "refused" ||
    boxMode.unit === "refused"
  )
    return red("programRefused");
  if (kernel.setpriv === null || !versionAtLeast(kernel.setpriv, LEAST_SETPRIV)) return red("boxModeSetpriv");
  if (!kernel.landlock) return red("boxModeLandlock");
  if (!kernel.landlockRefer) return red("boxModeLandlockAbi");
  if (!kernel.userNamespaces) return red("boxModeUserNamespaces");
  if (!versionAtLeast(kernel.release, LEAST_NOSYMFOLLOW)) return red("boxModeNosymfollow");
  if (kernel.seccomp === false) return red("boxModeSeccomp");
  if (missing !== null) return yellow(MISSING_REASONS[missing]);
  if (boxMode.folders !== null) return yellow(FOLDER_REASONS[boxMode.folders]);
  if (cliPath?.ok === false) return yellow(cliPath.profile === null ? "boxModeNoCliPathUnit" : "boxModeNoCliPath");
  if (!failed || end?.kind === "left") return yellow("boxModeOff");
  if (end === null) return yellow("boxModeFailed");
  return yellow(end.kind === "refused" ? "boxModeSetupRefused" : "boxModeSetupPutBack");
}

/** The reasons whose line brings what the setup itself said. */
const SETUP_SAYS: readonly SetupReason[] = Object.freeze([
  "boxModeSetupRefused",
  "boxModeSetupPutBack",
  "boxModeSetupStuck",
]);

/** Whether the box mode line offers its button: the one rule of the tab and of the button's request. */
function boxModeOffered(boxMode: BoxModeFacts): boolean {
  return BOX_MODE_OFFERED.includes(judgeBoxMode(boxMode).reason);
}

/**
 * The facts of the lines that may close every start: read at each start, so the rest is not read then. Box mode's
 * facts only while it is on (its line closes starts then, without its network guard); null off, where it never closes.
 */
export type StartFacts = Pick<SetupFacts, "providers" | "inBoxMode" | "podman" | "image" | "agentTools"> & {
  boxMode: BoxModeFacts | null;
};

/** The box mode line's reasons that close every start: box mode on without its network guard, or with it unknown. */
const BOX_MODE_CLOSES: readonly SetupReason[] = Object.freeze(["boxModeNoNetGuard", "boxModeNetGuardUnknown"]);

function setupLine(check: SetupLine["check"], judged: Judged, mayClose: boolean): SetupLine {
  return { check, light: judged.light, reason: judged.reason, closes: mayClose && judged.light === "red" };
}

/**
 * The host's Podman and image lines; the image counts as buildable only while Podman is green, or
 * only late, which closes starts by itself, so the image says what is known of it. While the program check refuses
 * Podman, an image not known to be there says the same refusal, as nothing can read or build it.
 */
function hostLines(facts: Pick<SetupFacts, "podman" | "image">): SetupLine[] {
  const podman = judgePodman(facts.podman);
  const late = podman.reason === "podmanLate";
  const usable = podman.light === "green" || late;
  // Beside a late Podman an image it did not tell of is not known either, never one to build.
  const buildable = late && facts.image.present === null && facts.image.buildable ? "late" : facts.image.buildable;
  const image =
    podman.reason === "programRefused" && facts.image.present !== true
      ? podman
      : judgeImage({ ...facts.image, buildable: usable && buildable });
  return [setupLine("podman", podman, true), setupLine("image", image, true)];
}

/**
 * The lines a start is refused by while one closes (`setupCloses`), in the tab's order: Paseo can wrap, Podman and the
 * image, Paseo's agent tools. Infisical and the proxy are not
 * among them: they close starts through the existing "block on failure" at each start, no second rule.
 */
function startLines(facts: StartFacts): SetupLine[] {
  const wrap = judgeWrap(facts.providers, facts.inBoxMode);
  const lines = [
    // No provider on is no gap in the boundary: terminals and commands still start behind the wrap.
    setupLine("wrap", wrap, wrap.reason !== "wrapNoProvider"),
    ...hostLines(facts),
    setupLine("agentTools", judgeAgentTools(facts.agentTools, facts.providers, facts.inBoxMode), true),
  ];
  if (facts.boxMode?.on) {
    const judged = judgeBoxMode(facts.boxMode);
    lines.push(setupLine("boxMode", judged, BOX_MODE_CLOSES.includes(judged.reason)));
  }
  return lines;
}

/**
 * The checklist for the host's facts, in the tab's order: `startLines` (box mode's line among them while it is on),
 * and the lines that never close a start by themselves, box mode's while off. Infisical and the proxy say "closes
 * starts" with "block on failure" only where `grant` then refuses a start that needs a session: Infisical's read
 * failed, or the proxy URL is missing while Infisical is set up. Not set up at all, or a CA not fetched, starts go on
 * without a session or without the CA.
 */
function setupLines(facts: SetupFacts): SetupLine[] {
  const { podmanFrom } = facts;
  const lines = startLines(facts).map((line) =>
    line.reason === "podmanMissing" && podmanFrom !== null ? { ...line, podmanFrom } : line,
  );
  const unused = judgeVaultUse(facts.vault);
  const infisical = unused ?? judgeInfisical(facts.infisical);
  const proxy = unused ?? judgeProxy(facts.proxy);
  lines.push(
    setupLine("infisical", infisical, facts.blockOnFailure && infisical.reason === "infisicalFailed"),
    setupLine("proxy", proxy, facts.blockOnFailure && facts.infisical.configured && proxy.reason === "proxyNotSetUp"),
    setupLine("adminGroup", judgeAdminGroup(facts.groups), false),
  );
  lines.push(setupLine("gitIdentity", judgeGitIdentity(facts.git), false));
  // On, the line is among the start's lines above; off, it closes nothing and may carry the setup's extras.
  if (facts.boxMode.on) return lines.sort((a, b) => SETUP_CHECKS.indexOf(a.check) - SETUP_CHECKS.indexOf(b.check));
  const boxMode = setupLine("boxMode", judgeBoxMode(facts.boxMode), false);
  // The variable is named only on its own reason, and only when its name fits the line's field.
  const variable = VARIABLE_REASONS.includes(boxMode.reason) ? facts.boxMode.variable : null;
  const nameable = variable !== null && SETUP_VARIABLE.test(variable);
  // The unit the setup stops goes with the button, for its dialog.
  const stops = BOX_MODE_OFFERED.includes(boxMode.reason) ? facts.boxMode.daemonUnit : null;
  const { end, cliPath } = facts.boxMode;
  // A setup that stopped halfway may be a later one than the unit's, started by hand: only its own words count.
  const own = boxMode.reason !== "boxModeSetupStuck" || end?.kind === "left";
  const said = SETUP_SAYS.includes(boxMode.reason) && own ? (end?.said ?? null) : null;
  const profile = boxMode.reason === "boxModeNoCliPath" && cliPath?.ok === false ? cliPath.profile : null;
  lines.push({
    ...boxMode,
    ...(said === null ? {} : { said }),
    ...(profile === null ? {} : { profile }),
    ...(nameable ? { variable } : {}),
    ...(stops === null ? {} : { daemonUnit: stops }),
  });
  return lines.sort((a, b) => SETUP_CHECKS.indexOf(a.check) - SETUP_CHECKS.indexOf(b.check));
}

/** One read of the facts a start asks. */
export interface StartRead {
  facts: Promise<StartFacts>;
  /**
   * The facts as far as they came by now, what Podman has not answered as `late`; null while anything but Podman's
   * answers is still to come. For a start whose time is up: it never goes on with these.
   */
  soFar: () => StartFacts | null;
}

/** What the checklist reads its facts with: `server/setup-facts.ts` on the host, a stand-in in tests. */
export interface SetupFactsReader {
  /** Reads the facts of the lines that may close every start. */
  startRead(paseo: PaseoCalls): StartRead;
  /** Every fact of the checklist. */
  facts(paseo: PaseoCalls): Promise<SetupFacts>;
}

export interface SetupChecklistParts {
  reader: SetupFactsReader;
  /** Whether box mode is on, and its setup, the button's one action. */
  boxMode: Pick<BoxModeSetup, "on" | "start" | "place">;
  /** The waits of the gate and of turning off the agent tools, and their deadlines. */
  lifetime: Pick<Lifetime, "wait" | "deadline" | "within">;
  log: (line: LogText) => void;
}

/** What the checklist reads on the host: the readers' options without the parts the checklist itself gives them. */
export type SetupChecklistHost = Omit<SetupReaderOptions, "inBoxMode" | "boxMode" | "boxModeOn" | "hostCloses"> &
  Omit<BoxModeSetupOptions, "command"> & {
    command: SetupReaderOptions["command"] & BoxModeSetupOptions["command"];
    lifetime: SetupChecklistParts["lifetime"];
  };

const isLate = (line: SetupLine): boolean => line.reason === "podmanLate";

/**
 * Whether setup lets chats start, by its `lines`: `unknown` while all that closes starts is that Podman did not answer in
 * time or a provider still loads, as neither says that something is wrong.
 */
export function setupRoom(lines: readonly SetupLine[]): "room" | "none" | "unknown" {
  if (!setupCloses(lines)) return "room";
  return lines.every((line) => !line.closes || isLate(line) || line.reason === "agentToolsLoading")
    ? "unknown"
    : "none";
}

/** The setup checklist: the tab's lines, the gate of each start, and box mode's setup. */
export class SetupChecklist {
  /** The checklist on the host: its readers of the host, Paseo and the plugin's state, and box mode's setup. */
  static onHost(host: SetupChecklistHost): SetupChecklist {
    const boxMode = new BoxModeSetup(host);
    const reader = new SetupReader({
      ...host,
      inBoxMode: () => boxMode.on,
      boxMode: (paseo) => boxMode.facts(paseo, boxModeOffered),
      boxModeOn: () => boxMode.onFacts(),
      hostCloses: (facts) => setupCloses(hostLines(facts)),
    });
    return new SetupChecklist({ reader, boxMode, lifetime: host.lifetime, log: host.log });
  }

  constructor(private readonly parts: SetupChecklistParts) {}

  /** The checklist's lines for the tab, every fact read anew. */
  async lines(paseo: PaseoCalls): Promise<SetupLine[]> {
    return setupLines(await this.parts.reader.facts(paseo));
  }

  /** Whether Paseo may start the agents of the provider `id` here; also where its list can't be read. Never throws. */
  async startsHere(paseo: PaseoCalls): Promise<(id: string) => boolean> {
    const providers = await readProviders(paseo);
    return (id) => providers === null || providers.some((p) => p.id === id && p.enabled);
  }

  /**
   * The gate of one start of `hook`: while a line that closes starts is red (`startLines`), nothing starts and Paseo
   * hears where to look, and the step where only one closes starts (`closedStartBy`), or `BUILD_IMAGE_FIRST` while the image's
   * first build is all that closes; `SETUP_NOT_COMPLETE` when the lines cannot be read within `deadline`. Infisical and
   * the proxy close through "block on failure" in the session's grant, not here. While the only reason is a provider still loading in
   * Paseo's snapshot (`agentToolsLoading`, as right after the daemon starts), it reads again every
   * `PROVIDERS_POLL_MS` for up to `PROVIDERS_LOADING_MS` of the deadline, then refuses. While all that closes is that
   * Podman did not answer in time, also by `deadline` and also beside a provider still loading, Paseo hears
   * `PODMAN_LATE` (B238).
   */
  async gate(hook: string, deadline: Deadline, paseo: PaseoCalls): Promise<void> {
    const { lifetime, log, reader } = this.parts;
    // The lines that close, each as its check and reason (fixed words), so the log says which; the check that failed.
    let closing: string;
    let sentence = SETUP_NOT_COMPLETE;
    let why = "setup is not complete";
    try {
      const read = async () => {
        const { facts, soFar } = reader.startRead(paseo);
        const ended = await lifetime.wait(facts, deadline, { resolve: null });
        if (ended !== null) return startLines(ended);
        // The time is up: the start is refused, by the lines that close where only Podman's answers are missing.
        const arrived = soFar();
        const lines = arrived === null ? [] : startLines(arrived);
        if (!setupCloses(lines)) throw new VaultUnavailableError(logLine`the setup check did not end in time`);
        return lines;
      };
      let lines = await read();
      // Only while a provider still loading is all that closes: with another line closing, the refusal stands.
      const loading = () => {
        const closing = lines.filter((line) => line.closes);
        return closing.length > 0 && closing.every((line) => line.reason === "agentToolsLoading");
      };
      if (loading()) {
        const settle = lifetime.deadline(PROVIDERS_LOADING_MS, deadline.signal(Infinity));
        try {
          while (loading() && !settle.passed) {
            const pause = lifetime.deadline(PROVIDERS_POLL_MS, settle.signal(Infinity));
            await lifetime.wait(new Promise<never>(() => undefined), pause, { resolve: undefined });
            pause.release();
            if (settle.passed) break;
            lines = await read();
          }
        } finally {
          settle.release();
        }
      }
      if (!setupCloses(lines)) return;
      const closes = lines.filter((line) => line.closes);
      sentence = closes.every((line) => line.reason === "imageNotAllowed") ? BUILD_IMAGE_FIRST : closedStartBy(closes);
      // What is known to be wrong goes before what is only late; a provider still loading is not known to be wrong.
      if (closes.some(isLate) && setupRoom(lines) === "unknown")
        [sentence, why] = [PODMAN_LATE, "Podman did not answer in time"];
      closing = closes.map((line) => `${line.check} (${line.reason})`).join(", ");
    } catch (error) {
      log(logLine`${outside(hook)}: the setup check failed: ${failure(error)}`);
      closing = "the setup check";
    }
    log(logLine`${outside(hook)}: ${outside(why)}, nothing starts: ${outside(closing)}`);
    throw new RpcError(outside(sentence));
  }

  /** What box mode's guide makes its commands of (`BoxModeSetup.place`). */
  boxModePlace(): Promise<BoxModePlace | null> {
    return this.parts.boxMode.place();
  }

  /** *Set Up Box Mode…*: starts box mode's setup only while its line offers it, by the line's rule on facts read now. */
  setUpBoxMode(paseo: PaseoCalls): Promise<BoxModeSetupRefusal | null> {
    return this.parts.boxMode.start(paseo, boxModeOffered);
  }

  /**
   * *Turn Off…*: turns Paseo's agent tools off for every agent, and changes nothing else (B297). Null once Paseo's
   * answer says they are off. Only an answer of Paseo's is a refusal: any other end leaves open whether it took them.
   */
  async turnOffAgentTools(paseo: PaseoCalls): Promise<AgentToolsOffRefusal | null> {
    const { boxMode, lifetime, log } = this.parts;
    if (boxMode.on) return "unavailable";
    try {
      const answer = await lifetime.within(AGENT_TOOLS_OFF_MS, paseo.config.patch(AGENT_TOOLS_OFF), { resolve: null });
      if (answer !== null) return agentToolsConfig(answer.config)?.globalOff === true ? null : "refused";
      log(logLine`turning off Paseo's agent tools: Paseo didn't answer in time`);
      return "unanswered";
    } catch (error) {
      log(logLine`turning off Paseo's agent tools failed: ${failure(error)}`);
      // By its name: the class of Paseo's own copy of its client, not of the plugin's.
      return error instanceof Error && error.name === "DaemonRpcError" ? "refused" : "unanswered";
    }
  }
}
