import { z } from "zod";
import { IMAGE_BUILD_USUALLY } from "./box-image";
import { DOCS_URL } from "./plugin-version";

/*
 * The setup checklist (S5, "Setup checklist"): one line per check, each a light, one fixed sentence and one topic
 * anchor of the page "Recommended hardening" (docs/hardening.md). The daemon judges the lines
 * (`server/setup-checklist.ts`); this module holds what the app says of them, both ways: short, as the step the tab
 * asks for (`setupStep`), and in full, as the copyable report has it (`setupReport`). A line carries
 * only names from the fixed lists below, never a value read from the host, so neither the tab nor the report can
 * show a token, a path or a host name.
 */

/** The checks, in the order the tab shows them. */
export const SETUP_CHECKS = [
  "wrap",
  "podman",
  "image",
  "infisical",
  "proxy",
  "agentTools",
  "adminGroup",
  "gitIdentity",
  "boxMode",
] as const;
export type SetupCheck = (typeof SETUP_CHECKS)[number];

/** A line's light: green ready, yellow worth a look, red not ready. */
export const SETUP_LIGHTS = ["green", "yellow", "red"] as const;
export type SetupLight = (typeof SETUP_LIGHTS)[number];

/** Each check's title in the tab and the report. */
export const SETUP_TITLES: Readonly<Record<SetupCheck, string>> = Object.freeze({
  wrap: "Paseo can wrap starts",
  podman: "Podman rootless",
  image: "Box image",
  infisical: "Infisical",
  proxy: "Agent Vault proxy",
  agentTools: "Paseo's agent tools off",
  adminGroup: "Daemon user without admin group",
  gitIdentity: "Git identity",
  boxMode: "Box mode",
});

/** Each check's one topic of "Recommended hardening" (docs/hardening.md): the anchor, without `#`. */
export const SETUP_ANCHORS: Readonly<Record<SetupCheck, string>> = Object.freeze({
  wrap: "standard-paseo-wrap",
  podman: "standard-rootless-podman",
  image: "standard-box-image",
  infisical: "standard-infisical-connection",
  proxy: "standard-token-proxy",
  agentTools: "simple-agent-tools-off",
  adminGroup: "simple-own-user-or-vm",
  gitIdentity: "standard-git-identity",
  boxMode: "simple-box-mode",
});

/** Where the page lies; the tab links each line to its anchor there. */
export const HARDENING_PAGE_URL = `${DOCS_URL}hardening.md`;

/** What makes a host at Stage 1 harder to break into, the least effort first: where the tab leads from the stage. */
export const HARDENING_NEXT_URL = `${HARDENING_PAGE_URL}#simple`;

/** The topic on the check of every program before it starts, where a program it refused (`programRefused`) is put right. */
export const PROGRAM_CHECK_ANCHOR = "standard-program-check";

/**
 * The link of a line: the page "Recommended hardening" at its check's one anchor, or at the program check's where that
 * refused the check's program.
 */
export function setupLink({ check, reason }: Pick<SetupLine, "check" | "reason">): string {
  return `${HARDENING_PAGE_URL}#${reason === "programRefused" ? PROGRAM_CHECK_ANCHOR : SETUP_ANCHORS[check]}`;
}

/** The least Podman the image build takes: `--pull=newer` came with `podman build` 4.2.0. */
export const LEAST_PODMAN = Object.freeze([4, 2, 0] as const);

/** The groups that give the daemon user root on most systems. */
export const ADMIN_GROUPS = Object.freeze(["sudo", "wheel", "admin"] as const);

/*
 * Box mode (docs/setup.md, "Box mode: set up from the app"): the line's button starts `box-mode/setup.sh on` with
 * arguments only from the daemon's environment, which the admin writes into the daemon's unit, and from facts of the
 * daemon's own process (`server/box-mode-setup.ts`); never from settings.
 */

/** The daemon variable naming box mode's data roots for the setup, separated by `:`. */
export const BOX_MODE_ROOTS_VAR = "AGENTBOX_BOX_MODE_ROOTS";
/** The daemon variable naming the box homes' folder for the setup, one of the data roots or beside them. */
export const BOX_MODE_BOX_HOMES_VAR = "AGENTBOX_BOX_MODE_BOX_HOMES";
/**
 * The providers box mode runs (invariant BM33), for the plugin: Paseo's compiler takes no module from box-mode/, whose
 * own list (`BOX_MODE_PROVIDERS` in box-mode/providers.mjs) setup and the starter read; a test compares the two.
 */
export const BOX_MODE_PROVIDERS: readonly string[] = Object.freeze(["claude", "codex"]);
/** The systemd user unit the setup runs in, apart from the daemon's own, so stopping the daemon does not end it. */
export const BOX_MODE_SETUP_UNIT = "agentbox-box-mode-setup.service";
/** The least util-linux whose `setpriv` sets up Landlock and a seccomp filter (box-mode/checks.sh, `kernel_ready`). */
export const LEAST_SETPRIV = Object.freeze([2, 41] as const);
/** The least Linux with `nosymfollow` mounts. */
export const LEAST_NOSYMFOLLOW = Object.freeze([5, 10] as const);

/**
 * The files of the home folder a login shell reads that a line for its PATH may go into: the daemon names one of them,
 * and the app makes the command from it (`cliPathCommand`), so no text of the host reaches a command.
 */
export const PROFILE_FILES = [".bash_profile", ".bash_login", ".profile", ".zprofile"] as const;
export type ProfileFile = (typeof PROFILE_FILES)[number];

/**
 * The distributions whose packages have Podman and a pasta of the release the boxes need (docs/setup.md, "Built-in
 * boxes"), each from its version `least` on, and the command that installs both. The daemon names one of them and the app
 * makes the command, so no text of the host reaches a command.
 */
export const PODMAN_SOURCES = ["debian", "ubuntu", "fedora", "arch"] as const;
export type PodmanSource = (typeof PODMAN_SOURCES)[number];
export const PODMAN_FROM: Readonly<Record<PodmanSource, { least: number | null; command: string }>> = Object.freeze({
  debian: { least: 13, command: "sudo apt install podman passt" },
  ubuntu: { least: 26.04, command: "sudo apt install podman passt" },
  fedora: { least: 42, command: "sudo dnf install podman passt" },
  arch: { least: null, command: "sudo pacman -S podman passt" },
});

/** The folder of box mode's files below the home folder (LIB in box-mode/setup.sh). */
export const BOX_MODE_LIB = ".local/lib/paseo-box";

/**
 * The command that puts the folder of box mode's `paseo` first in the login shell's PATH, by a line at the end of its
 * profile; an empty line first, as the profile's last one may have no end. A profile it makes is no one else's to
 * write, whatever the user's umask: the daemon runs no login shell on one that is (`checkStartFile`).
 */
export const cliPathCommand = (profile: ProfileFile) =>
  `(umask go-w; { echo; echo 'export PATH="$HOME/${BOX_MODE_LIB}/cli:$PATH"'; } >> ~/${profile})`;

/** The command that puts back what a failed setup could not. */
export const BOX_MODE_OFF_COMMAND = `~/${BOX_MODE_LIB}/box-mode/setup.sh off`;

/** The command that brings box mode's files on the host to the plugin's version (docs/setup.md, "Box mode: update"). */
export const BOX_MODE_UPDATE_COMMAND = `~/${BOX_MODE_LIB}/box-mode/setup.sh update`;

/** The most characters of what the setup said that the line brings (`said`). */
export const SETUP_SAID = 400;

/** "a, b or c". */
const orList = (words: readonly string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}` : words.join("");

/** Where the reason stands when box mode's setup did not finish: the log of the unit it runs in. */
const BOX_MODE_SETUP_LOG = `journalctl --user -u ${BOX_MODE_SETUP_UNIT} says why`;

/** The one fixed sentence of each outcome of a check. */
export const SETUP_SENTENCES = Object.freeze({
  wrapReady: "Every enabled provider of Paseo applies the plugin's wrap.",
  wrapMissing: "A provider of Paseo can't apply a launch wrap: update Paseo, or turn that provider off.",
  wrapNoProvider:
    "Paseo found no provider it can start: install Claude Code or Codex on the host, on the daemon's PATH, or turn it on in Paseo, then refresh Paseo's providers. The host needs it also when your agents run in boxes.",
  wrapUnknown: "Paseo's provider list couldn't be read.",
  wrapOtherProvider: "Box mode runs only Claude and Codex: turn the other providers off in Paseo's config.json.",
  podmanReady: "Podman runs rootless in a version that builds the box image.",
  podmanMissing: "Podman isn't on the daemon's PATH.",
  podmanUnreadable: "Podman didn't say how it runs (podman info).",
  /** The Podman or image line while Podman did not answer in time (B238): it closes starts, but nothing is known to be wrong. */
  podmanLate: "Podman isn't answering right now, most often because this computer is busy.",
  podmanNotRootless: "Podman runs as root: boxes need rootless Podman.",
  podmanOld: `Podman is older than ${LEAST_PODMAN.join(".")}, which the image build needs.`,
  /**
   * The program check (B26) refused the line's program: most often a folder of the daemon's PATH that group or others
   * can write (umask 002, docs/setup.md). The daemon log names the folder; the line never does.
   */
  programRefused:
    "The plugin refused to start a program of this check, most often because a folder on the daemon's PATH can be written by group or others: run chmod go-w on that folder; the daemon log names it and why.",
  imageReady: "The box image of this plugin version is there.",
  imageBuilding: "The box image is being built.",
  imageMissing: "The box image isn't built yet: build it here, or the first box builds it.",
  /** The first build of a host waits for the user (invariant B38); the build dialog says what it downloads. */
  imageNotAllowed:
    "The box image isn't built yet, and no agent starts without it: build it here. That downloads software, so the plugin asks you first.",
  imageNotBuildable: "The box image is missing and can't be built.",
  /**
   * The Podman and image lines while Podman did not answer the box list: the app says it from the box list, never the
   * daemon (client/setup-view.ts).
   */
  noBoxOverview: "Podman isn't on the daemon's PATH, or it didn't answer; the daemon log says which.",
  vaultUnset: "Agent Vault isn't connected. It is optional: boxes and Claude accounts work without it.",
  vaultNotNeeded: "Not needed on this computer, as you said. The Agent Vault tab connects it any time.",
  infisicalReady: "The plugin reads its services from Infisical.",
  infisicalNotSetUp: "The connection to Infisical isn't set up.",
  infisicalFailed: "Infisical didn't answer the last read of the services.",
  infisicalUnchecked: "Infisical hasn't answered yet.",
  proxyReady: "The Agent Vault proxy and its CA are known.",
  proxyNotSetUp: "The Agent Vault proxy isn't set up.",
  proxyFailed: "The Agent Vault proxy's CA couldn't be fetched.",
  proxyUnchecked: "The proxy's CA hasn't been fetched yet.",
  agentToolsOff: "No provider behind the wrap gets Paseo's agent tools.",
  agentToolsOn: "A provider behind the wrap gets Paseo's agent tools: turn them off here.",
  agentToolsOnInBoxMode: "A provider behind the wrap gets Paseo's agent tools: turn them off in Paseo's config.json.",
  agentToolsUnknown: "Paseo's settings couldn't be read.",
  agentToolsLoading:
    "Paseo is still looking for a provider that would get its agent tools: turn them off in Paseo's config.json, or wait.",
  adminGroupNone: "The daemon user is in no admin group.",
  adminGroupMember: `The daemon user is in an admin group (${orList(ADMIN_GROUPS)}).`,
  adminGroupUnknown: "The daemon user's groups couldn't be read.",
  gitIdentityReady: "Boxes get a Git name and e-mail.",
  gitIdentityMissing: "Boxes get no Git name or e-mail: commits in them carry none.",
  boxModeOn: "Paseo runs in box mode.",
  boxModeHostFilesOld:
    "Paseo runs in box mode, but box mode's files on this computer are older than the plugin: run setup.sh update on this computer.",
  boxModeRefusedNoBoxHomes:
    "Paseo runs in box mode without a box homes' folder, so nothing starts in a built-in box: start the daemon with --box-homes.",
  boxModeRefusedBadBoxHomes:
    "Paseo runs in box mode with a box homes' folder it can't use (no absolute path a box can mount, or a data root, inside one or above one), so nothing starts in a built-in box: start the daemon with another --box-homes.",
  boxModeNoNetGuard:
    "Paseo runs in box mode, but its network guard is off, so a box can reach the daemon over an address of the host: run net-guard.sh on with sudo, as the setup guide says.",
  boxModeNetGuardUnknown:
    "Paseo runs in box mode, but whether its network guard is on couldn't be read, so a box may reach the daemon over an address of the host.",
  boxModeOff:
    "Paseo doesn't run in box mode. Set it up here: the daemon restarts once. Box mode runs only Claude and Codex: the setup turns every other provider off in Paseo's config.",
  boxModeSettingUp: "Box mode is being set up: the daemon restarts, then the app connects again.",
  boxModeFailed: `The last box mode setup didn't finish; ${BOX_MODE_SETUP_LOG}.`,
  boxModeSetupRefused: "The last box mode setup was refused, and nothing was changed.",
  boxModeSetupPutBack: "A step of the last box mode setup failed. Everything was put back, and Paseo runs as before.",
  boxModeSetupStuck:
    "The last box mode setup stopped halfway, and what it did is still there: run setup.sh off on this computer.",
  boxModeSetUpAlready: "Box mode is set up on this computer, but this Paseo daemon doesn't run in it.",
  boxModeNoCliPath:
    "The folder of box mode's paseo command isn't first in your login shell's PATH, so box mode setup can't start here.",
  boxModeNoCliPathUnit:
    "The folder of box mode's paseo command isn't first in the daemon's PATH, which counts as your login shell's couldn't be read; so box mode setup can't start here.",
  boxModeSetpriv: `Can't run here: it needs setpriv from util-linux ${LEAST_SETPRIV.join(".")} or later.`,
  boxModeLandlock: "Can't run here: it needs Landlock in the kernel.",
  boxModeLandlockAbi: "Can't run here: it needs Landlock ABI 2 or later (Linux 5.19).",
  boxModeUserNamespaces: "Can't run here: it needs user namespaces (user.max_user_namespaces is 0).",
  boxModeNosymfollow: `Can't run here: it needs nosymfollow mounts (Linux ${LEAST_NOSYMFOLLOW.join(".")} or later).`,
  boxModeSeccomp: "Can't run here: box mode's seccomp filter doesn't load; it has one for x86_64 and arm64.",
  boxModeNoPlugin: "Paseo's config names no folder of this plugin with its box mode setup, so it can't start here.",
  boxModeNoUnit:
    "The plugin can't tell which systemd user service runs the daemon, so box mode setup can't start here.",
  boxModeNoRuntimeDir: "XDG_RUNTIME_DIR isn't set for the daemon, so box mode setup can't start here.",
  boxModeNoSystemdRun: "systemd-run isn't on the daemon's PATH, so box mode setup can't start here.",
  boxModeNoPaseo: "paseo isn't on the daemon's PATH, so box mode setup can't start here.",
  boxModeHomeLinked:
    "A link leads to your home folder or to Paseo's, which box mode's setup doesn't take, so it can't start here.",
  boxModeNoNft: "nft isn't on this computer, which box mode's network guard needs: install the nftables package.",
  boxModeNoRoots: `Set ${BOX_MODE_ROOTS_VAR} (the data roots) in the daemon's unit to set up box mode here.`,
  boxModeNoBoxHomes: `Set ${BOX_MODE_BOX_HOMES_VAR} (the box homes' folder) in the daemon's unit to set up box mode here.`,
  boxModeNoWorktreesRoot:
    "Paseo's config names no folder for worktrees outside Paseo's own, so box mode setup can't start here.",
  boxModeFoldersYours:
    "The folders for box mode aren't there or aren't the boxes' user's yet, so box mode setup can't start here.",
  boxModeFoldersOthers:
    "A folder for box mode belongs to another user, or a link leads to it, so box mode setup can't start here.",
  boxModeFoldersUnknown: "Whose the folders for box mode are couldn't be read, so box mode setup can't start here.",
  boxModeOwnFileRefused:
    "The daemon's unit names an own file or a rules folder for the boxes that isn't an absolute path a box can mount: fix it or remove it there to set up box mode here.",
  boxModePreviewBaseRefused:
    "The daemon's unit names a preview base box mode doesn't take: fix it or remove it there to set up box mode here.",
});
export type SetupReason = keyof typeof SETUP_SENTENCES;

/**
 * What a step comes with: a button that opens the docs at the step's topic, the Agent Vault tab (`connect`, where it is
 * connected), the build dialog, that copies a command to run on this computer (`copyUpdate`; `copyPodman`, the docs where the daemon names no distribution), that opens the dialog which
 * turns off Paseo's agent tools or takes the boxes' Git name, or that reads the checks again (Infisical too, the setup's call
 * asks it anew); or no button and a row that leads to the Agent Vault tab (`look`), which says why a connection does
 * not answer, or to the screen that leads through box mode's setup (`guide`), whose button is there
 * (`client/box-mode-view.ts`).
 */
export type SetupStepAct =
  | "copyUpdate"
  | "copyPodman"
  | "docs"
  | "connect"
  | "look"
  | "build"
  | "guide"
  | "agentTools"
  | "gitIdentity"
  | "again";

/** What an open check asks for, as the tab says it: short, in plain words, what is exact in its sentence and the docs. */
export interface SetupStep {
  /** What to do, a verb and a thing, also where only reading again helps: what is wrong stands in `why`. */
  title: string;
  /** The quiet line, one sentence: never only where to read why or what else would do. */
  why?: string;
  /** What it means as long as it is open; not said where the line closes every start (`SETUP_CLOSED` is, there). */
  means?: string;
  /** Where to look further, for whoever set this computer up: what the opened row says. */
  more?: string;
  /** What stands between `more` and what the setup itself said (`said`), when it said something. */
  saidBy?: string;
  /** The word of what is under way, with a spinner; then nothing is left to do here. */
  busy?: string;
  /** Null where there is nothing to press. */
  act: SetupStepAct | null;
  /** Nothing needs it, so the user can put it away for this computer (*Not Needed*). */
  putAway?: true;
}

/** Said in the step of a line that closes every start. */
export const SETUP_CLOSED = "Agents can't start until then";

/** The `why` of a step whose reason stands in the daemon log: what is wrong, then that place. */
const logSaysWhy = (wrong: string) => `${wrong}, the daemon log says why`;
/** Why to connect Agent Vault while nothing asks for it, in the setup and on the Overview. */
export const VAULT_OPTIONAL = "Optional: agents get no services until then";
const VAULT_SAYS_WHY = "It doesn't answer, the Agent Vault tab says why";
const CONNECT: SetupStep = { title: "Connect Agent Vault", means: "Agents get no services yet", act: "connect" };
/** Connecting while nothing of it is entered: the one step the user can put away for this computer. */
const CONNECT_OPTIONAL: SetupStep = {
  ...CONNECT,
  means: VAULT_OPTIONAL,
  more: "It gives agents your services without showing them a key. Boxes and Claude accounts work without it.",
  putAway: true,
};
const noAnswer = (more: string): SetupStep => ({
  title: "Check Podman",
  why: logSaysWhy("It doesn't answer"),
  more,
  act: "again",
});
const AGENT_TOOLS = { title: "Turn off Paseo's agent tools", why: "They let agents reach other projects" };
/** Nothing to do: the check is fine, or it only hardens this computer further, which the tab says apart (LW4). */
const NO_STEP = null;

/**
 * The step of each outcome of a check, beside its sentence. Two checks with one step (the same title) are one line in
 * the tab: Infisical and the proxy not set up, Podman and the image without an answer.
 */
const SETUP_STEPS: Readonly<Record<SetupReason, SetupStep | null>> = Object.freeze({
  wrapReady: NO_STEP,
  wrapMissing: { title: "Update Paseo", why: "One of its providers can't run in a box", act: "docs" },
  wrapNoProvider: {
    title: "Install Claude Code or Codex",
    why: "Paseo needs one here, also for agents in boxes",
    act: "docs",
  },
  wrapUnknown: { title: "Read Paseo's providers again", why: "They couldn't be read", act: "again" },
  wrapOtherProvider: {
    title: "Turn off Paseo's other providers",
    why: "Box mode runs only Claude and Codex",
    act: "docs",
  },
  podmanReady: NO_STEP,
  podmanMissing: {
    title: "Install Podman",
    why: "It isn't on the daemon's PATH",
    more: `Boxes need rootless Podman ${LEAST_PODMAN.join(".")} or later and a recent passt, its network helper.`,
    act: "copyPodman",
  },
  podmanUnreadable: noAnswer(SETUP_SENTENCES.podmanUnreadable),
  podmanLate: {
    title: "Try Podman again in a minute",
    why: "It is slow to answer, the computer may be busy",
    act: "again",
  },
  podmanNotRootless: { title: "Run Podman without root", why: "Boxes need rootless Podman", act: "docs" },
  podmanOld: {
    title: "Update Podman",
    why: `The box image needs version ${LEAST_PODMAN.join(".")} or later`,
    act: "docs",
  },
  programRefused: {
    title: "Make a program safe to start",
    why: "One isn't, the daemon log says which and why",
    act: "docs",
  },
  imageReady: NO_STEP,
  imageBuilding: {
    title: "Build the box image",
    why: "Boxes and agents keep running",
    busy: "Building…",
    act: "build",
  },
  imageMissing: {
    title: "Build the box image",
    why: `Takes ${IMAGE_BUILD_USUALLY}`,
    means: "Otherwise the first box builds it",
    act: "build",
  },
  imageNotAllowed: {
    title: "Build the box image",
    why: "It downloads software, so you're asked first",
    act: "build",
  },
  imageNotBuildable: { title: "Fix the box image's build", why: logSaysWhy("It can't be built"), act: "docs" },
  noBoxOverview: noAnswer(SETUP_SENTENCES.noBoxOverview),
  vaultUnset: CONNECT_OPTIONAL,
  vaultNotNeeded: NO_STEP,
  infisicalReady: NO_STEP,
  infisicalNotSetUp: CONNECT,
  infisicalFailed: {
    title: "Fix the connection to Infisical",
    why: VAULT_SAYS_WHY,
    means: "Agents may get no services",
    act: "look",
  },
  infisicalUnchecked: {
    title: "Check Infisical again",
    why: "It hasn't answered yet",
    means: "Agents may get no services",
    act: "again",
  },
  proxyReady: NO_STEP,
  proxyNotSetUp: CONNECT,
  proxyFailed: {
    title: "Fix the connection to the proxy",
    why: VAULT_SAYS_WHY,
    means: "Services may not work",
    act: "look",
  },
  proxyUnchecked: {
    title: "Check the proxy again",
    why: "It hasn't answered yet",
    means: "Services may not work",
    act: "again",
  },
  agentToolsOff: NO_STEP,
  agentToolsOn: {
    ...AGENT_TOOLS,
    more: "The switch is Enable tools in Paseo's settings for this host. Messages between projects and scheduled runs stay, where you allow them.",
    act: "agentTools",
  },
  agentToolsOnInBoxMode: { ...AGENT_TOOLS, act: "docs" },
  agentToolsUnknown: { title: "Read Paseo's settings again", why: "They couldn't be read", act: "again" },
  // Passes by itself once Paseo has looked, unless it finds a provider that gets the tools.
  agentToolsLoading: {
    title: "Wait for Paseo to find its providers",
    why: "It's still looking, or turn off its agent tools",
    act: "docs",
  },
  adminGroupNone: NO_STEP,
  adminGroupMember: NO_STEP,
  adminGroupUnknown: NO_STEP,
  gitIdentityReady: NO_STEP,
  gitIdentityMissing: {
    title: "Set a Git name and e-mail",
    means: "Commits in boxes have no author yet",
    more: "Boxes that are there get them with Set Up Again. Commits you make in Paseo itself use this computer's own Git name.",
    act: "gitIdentity",
  },
  boxModeOn: NO_STEP,
  boxModeHostFilesOld: {
    title: "Update box mode's files",
    why: "Run the command here, as the plugin is newer",
    more: "Updating the plugin in the app leaves them as they are. The command restarts Paseo: agents and terminals end, boxes keep running. A prerelease needs --version and its number. A plugin from Git or a folder it refuses: there run setup.sh off, then setup.sh on from the new version, which starts box mode's list of chats, projects and settings anew.",
    act: "copyUpdate",
  },
  boxModeRefusedNoBoxHomes: {
    title: "Name a folder for the boxes' homes",
    why: "Nothing starts in a box without it",
    act: "docs",
  },
  boxModeRefusedBadBoxHomes: {
    title: "Change the folder for the boxes' homes",
    why: "Box mode can't use it: nothing starts in a box",
    act: "docs",
  },
  boxModeNoNetGuard: {
    title: "Turn on box mode's network guard",
    why: "Boxes can reach the daemon without it",
    act: "guide",
  },
  boxModeNetGuardUnknown: {
    title: "Read the network guard again",
    why: "It couldn't be read, boxes may reach the daemon",
    act: "guide",
  },
  boxModeOff: NO_STEP,
  boxModeSettingUp: {
    title: "Set up box mode",
    why: "Paseo restarts, then the app connects again",
    busy: "Setting up…",
    act: "guide",
  },
  boxModeFailed: {
    title: "Set up box mode again",
    why: "The setup didn't finish",
    more: `On this computer, ${BOX_MODE_SETUP_LOG}.`,
    act: "guide",
  },
  boxModeSetupRefused: {
    title: "Set up box mode again",
    why: "A check failed, so nothing was changed",
    more: `On this computer, ${BOX_MODE_SETUP_LOG}.`,
    saidBy: "The setup said:",
    act: "guide",
  },
  boxModeSetupPutBack: {
    title: "Set up box mode again",
    why: "A step failed, so Paseo runs as before",
    more: `On this computer, ${BOX_MODE_SETUP_LOG}.`,
    saidBy: "The step that failed:",
    act: "guide",
  },
  boxModeSetupStuck: {
    title: "Undo box mode's setup",
    why: "It stopped halfway and left changes behind",
    more: `On this computer, ${BOX_MODE_SETUP_LOG}.`,
    saidBy: "The step that failed:",
    act: "guide",
  },
  boxModeSetUpAlready: {
    title: "Start Paseo in box mode",
    why: "Box mode is set up, but Paseo runs without it",
    act: "guide",
  },
  boxModeNoCliPath: {
    title: "Get this computer ready for box mode",
    why: "paseo in a terminal has to be box mode's own",
    more: "The command adds a line to your shell's profile. Run it on this computer, then check again.",
    act: "guide",
  },
  boxModeNoCliPathUnit: {
    title: "Get this computer ready for box mode",
    why: "The systemd unit's PATH needs one more folder",
    more: `Your login shell's PATH couldn't be read, so the one of the unit that runs Paseo counts. Put %h/${BOX_MODE_LIB}/cli first in it.`,
    act: "guide",
  },
  boxModeSetpriv: NO_STEP,
  boxModeLandlock: NO_STEP,
  boxModeLandlockAbi: NO_STEP,
  boxModeUserNamespaces: NO_STEP,
  boxModeNosymfollow: NO_STEP,
  boxModeSeccomp: NO_STEP,
  boxModeNoPlugin: NO_STEP,
  boxModeNoUnit: NO_STEP,
  boxModeNoRuntimeDir: NO_STEP,
  boxModeNoSystemdRun: NO_STEP,
  boxModeNoPaseo: NO_STEP,
  boxModeHomeLinked: NO_STEP,
  boxModeNoNft: NO_STEP,
  boxModeNoRoots: NO_STEP,
  boxModeNoBoxHomes: NO_STEP,
  boxModeNoWorktreesRoot: NO_STEP,
  boxModeFoldersYours: NO_STEP,
  boxModeFoldersOthers: NO_STEP,
  boxModeFoldersUnknown: NO_STEP,
  boxModeOwnFileRefused: NO_STEP,
  boxModePreviewBaseRefused: NO_STEP,
} satisfies Record<SetupReason, SetupStep | null>);

/**
 * The step a line asks for, or null for one that asks for nothing. A program refused for box mode only keeps box mode
 * from being set up, so there it asks for nothing either.
 */
export function setupStep({ check, reason }: Pick<SetupLine, "check" | "reason">): SetupStep | null {
  return check === "boxMode" && reason === "programRefused" ? NO_STEP : SETUP_STEPS[reason];
}

/** The reasons of the box mode line with which box mode runs as it should: with the network guard on. */
export const BOX_MODE_RUNS: readonly SetupReason[] = Object.freeze(["boxModeOn", "boxModeHostFilesOld"]);

/**
 * The reasons of the box mode line that come with its button *Set Up Box Mode…*: off with everything there, or the
 * last setup failed and left nothing behind. The tab shows the button by them, and the daemon starts the setup only on them.
 */
export const BOX_MODE_OFFERED: readonly SetupReason[] = Object.freeze([
  "boxModeOff",
  "boxModeFailed",
  "boxModeSetupRefused",
  "boxModeSetupPutBack",
]);
const SETUP_REASONS = Object.keys(SETUP_SENTENCES) as [SetupReason, ...SetupReason[]];

/** A daemon variable's name as the box mode line names it: the plugin's own variables only. */
export const SETUP_VARIABLE = /^AGENTBOX_[A-Z0-9_]{1,60}$/;

/** A systemd service's name as box mode's setup takes it for `--old-unit` (box-mode/setup.sh checks the same characters). */
export const SERVICE_NAME = /^[A-Za-z0-9@._:-]+\.service$/;

/** One line as the daemon answers it: `closes` when its red closes every start. */
export const setupLineSchema = z.object({
  check: z.enum(SETUP_CHECKS),
  light: z.enum(SETUP_LIGHTS),
  reason: z.enum(SETUP_REASONS),
  closes: z.boolean(),
  /**
   * The box mode line only: the daemon variable whose value box mode does not take (`boxModeOwnFileRefused`,
   * `boxModePreviewBaseRefused`). Shown in the tab after the sentence, never in the report, which keeps to the fixed
   * words.
   */
  variable: z.string().regex(SETUP_VARIABLE).optional(),
  /**
   * The box mode line only, while it offers the setup: the daemon's systemd user service the setup stops and turns
   * off. Shown in the setup's dialog, never in the report.
   */
  daemonUnit: z.string().regex(SERVICE_NAME).optional(),
  /**
   * The box mode line only, after a setup that failed: its own sentence or the step that failed. Text from outside: shown
   * as plain text in the opened row alone, never in the report.
   */
  said: z
    .string()
    .max(SETUP_SAID)
    .regex(/^[^\p{C}]+$/u)
    .optional(),
  /** The box mode line only, `boxModeNoCliPath`: the profile its command adds a line to. */
  profile: z.enum(PROFILE_FILES).optional(),
  /** The Podman line only, `podmanMissing`: the distribution whose packages have it, for the command. */
  podmanFrom: z.enum(PODMAN_SOURCES).optional(),
});
export type SetupLine = z.output<typeof setupLineSchema>;

/** Whether any line closes every start: the gate's, the tab's and the report's one rule. */
export function setupCloses(lines: readonly SetupLine[]): boolean {
  return lines.some((line) => line.closes);
}

/** What the image says only because Podman is not ready: beside Podman's own step it asks for nothing. */
const FOR_PODMAN: ReadonlySet<SetupReason> = new Set(["imageNotBuildable", "noBoxOverview"]);

/**
 * `lines` without the image's where only Podman keeps it (`FOR_PODMAN`): what the tab makes its steps of and a closed
 * start names. A Podman that is only late keeps nothing: what the image says beside it is a reason of its own (B238).
 */
export function linesThatAsk(lines: readonly SetupLine[]): SetupLine[] {
  const podman = lines.some((l) => l.check === "podman" && l.light !== "green" && l.reason !== "podmanLate");
  return lines.filter((line) => !(podman && line.check === "image" && FOR_PODMAN.has(line.reason)));
}

/** What a start hears while setup closes starts: the one step that does by its title, or null for several, and where they stand. */
export const closedStart = (step: string | null): string =>
  step === null
    ? "Agentbox: setup is not complete, so nothing starts. Open the Boxes tab in Agentbox's settings to see what is missing."
    : `Agentbox: setup is not complete, so nothing starts. Do this first: ${step}. Open the Boxes tab in Agentbox's settings to do it.`;

/** What a start hears while several steps close starts, or the setup could not be read. */
export const SETUP_NOT_COMPLETE = closedStart(null);

/** What a start hears while `lines` close starts: the step is named where the tab shows just one that does. */
export function closedStartBy(lines: readonly SetupLine[]): string {
  const steps = new Set(
    linesThatAsk(lines.filter((line) => line.closes)).map((line) => setupStep(line)?.title ?? null),
  );
  const [step = null] = steps;
  return closedStart(steps.size === 1 ? step : null);
}

/** What a start hears while only the image's first build, which waits for the user, closes starts (invariant B38). */
export const BUILD_IMAGE_FIRST =
  "Agentbox: the box image isn't built yet, so nothing starts. Open the Boxes tab and press Build Image: it says what is downloaded and asks first.";

/** What a start hears while all that closes starts is that Podman did not answer in time (B238). */
export const PODMAN_LATE =
  "Agentbox: Podman isn't answering right now, most often because this computer is busy, so nothing starts. Try again in a minute.";

/** Each light's word in the report, for a line that does not close starts. */
export const SETUP_LIGHT_WORDS = Object.freeze({
  green: "OK",
  yellow: "Check",
  red: "Problem",
} as const satisfies Record<SetupLight, string>);

/** The report's word of a line that closes starts. */
export const SETUP_CLOSES_WORD = "Not ready" as const;

/** A line's word in the report: `SETUP_CLOSES_WORD` where it closes starts, else its light's. */
export function setupLineWord(
  line: Pick<SetupLine, "light" | "closes">,
): (typeof SETUP_LIGHT_WORDS)[SetupLight] | typeof SETUP_CLOSES_WORD {
  return line.closes ? SETUP_CLOSES_WORD : SETUP_LIGHT_WORDS[line.light];
}

/**
 * The copyable report: one line per check, of the fixed title, light and sentence only, plus whether starts are
 * closed and the plugin version. Made only of the fixed words above, so it holds no token, path or host name.
 */
export function setupReport(lines: readonly SetupLine[], pluginVersion: string): string {
  const closed = setupCloses(lines);
  return [
    `Agentbox setup report (plugin ${pluginVersion})`,
    `Starts: ${closed ? "closed" : "open"}`,
    ...lines.map(
      (line) =>
        `- ${SETUP_TITLES[line.check]}: ${setupLineWord(line)}${line.closes ? " (closes starts)" : ""}. ${SETUP_SENTENCES[line.reason]}`,
    ),
  ].join("\n");
}
