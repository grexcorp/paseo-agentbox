import { z } from "zod";
import { REPO_URL } from "./plugin-version";

/*
 * The setup checklist (S5, "Setup checklist"): one line per check, each a light, one fixed sentence and one topic
 * anchor of the page "Recommended hardening" (docs/hardening.md). The daemon judges the lines
 * (`server/setup-checklist.ts`); this module holds what the app shows of them and the copyable report. A line carries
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
export const HARDENING_PAGE_URL = `${REPO_URL}/blob/main/docs/hardening.md`;

/** The link of a check: the page "Recommended hardening" at its one anchor. */
export function setupLink(check: SetupCheck): string {
  return `${HARDENING_PAGE_URL}#${SETUP_ANCHORS[check]}`;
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
/** The least util-linux whose `setpriv` sets up Landlock (box-mode/checks.sh, `kernel_ready`). */
export const LEAST_SETPRIV = Object.freeze([2, 40] as const);
/** The least Linux with `nosymfollow` mounts. */
export const LEAST_NOSYMFOLLOW = Object.freeze([5, 10] as const);

/** "a, b or c". */
const orList = (words: readonly string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}` : words.join("");

/** The one fixed sentence of each outcome of a check. */
export const SETUP_SENTENCES = Object.freeze({
  wrapReady: "Every enabled provider of Paseo applies the plugin's wrap.",
  wrapMissing: "A provider of Paseo cannot apply a launch wrap: update Paseo, or turn that provider off.",
  wrapNoProvider:
    "Paseo found no provider it can start: install Claude Code or Codex on the host, on the daemon's PATH, or turn it on in Paseo, then refresh Paseo's providers. The host needs it also when your agents run in boxes.",
  wrapUnknown: "Paseo's provider list could not be read.",
  wrapOtherProvider: "Box mode runs only Claude and Codex: turn the other providers off in Paseo's config.json.",
  podmanReady: "Podman runs rootless in a version that builds the box image.",
  podmanMissing: "Podman is not on the daemon's PATH.",
  podmanUnreadable: "Podman did not say how it runs (podman info).",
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
  imageMissing: "The box image is not built yet: build it here, or the first box builds it.",
  imageNotBuildable: "The box image is missing and cannot be built.",
  /**
   * The Podman and image lines while the box list has no overview: the app says it from the box list, which the box
   * card says too, never the daemon (client/setup-view.ts).
   */
  noBoxOverview: "Podman is not on the daemon's PATH, or it did not answer; the daemon log says which.",
  infisicalReady: "The plugin reads its services from Infisical.",
  infisicalNotSetUp: "The connection to Infisical is not set up.",
  infisicalFailed: "Infisical did not answer the last read of the services.",
  infisicalUnchecked: "Infisical has not answered yet.",
  proxyReady: "The Agent Vault proxy and its CA are known.",
  proxyNotSetUp: "The Agent Vault proxy is not set up.",
  proxyFailed: "The Agent Vault proxy's CA could not be fetched.",
  proxyUnchecked: "The proxy's CA has not been fetched yet.",
  agentToolsOff: "No provider behind the wrap gets Paseo's agent tools.",
  agentToolsOn: "A provider behind the wrap gets Paseo's agent tools: turn them off in Paseo's config.json.",
  agentToolsUnknown: "Paseo's settings could not be read.",
  agentToolsLoading:
    "Paseo is still looking for a provider that would get its agent tools: turn them off in Paseo's config.json, or wait.",
  adminGroupNone: "The daemon user is in no admin group.",
  adminGroupMember: `The daemon user is in an admin group (${orList(ADMIN_GROUPS)}).`,
  adminGroupUnknown: "The daemon user's groups could not be read.",
  gitIdentityReady: "The daemon user has a Git name and e-mail for the boxes.",
  gitIdentityMissing: "The daemon user has no Git name or e-mail: commits in boxes carry none.",
  boxModeOn: "Paseo runs in box mode. Learn More says how to go back.",
  boxModeRefusedNoBoxHomes:
    "Paseo runs in box mode without a box homes' folder, so nothing starts in a built-in box: start the daemon with --box-homes.",
  boxModeRefusedBadBoxHomes:
    "Paseo runs in box mode with a box homes' folder it can't use (no absolute path a box can mount, or a data root, inside one or above one), so nothing starts in a built-in box: start the daemon with another --box-homes.",
  boxModeNoNetGuard:
    "Paseo runs in box mode, but its network guard is off, so a box can reach the daemon over an address of the host: run net-guard.sh on with sudo, as Learn More says.",
  boxModeNetGuardUnknown:
    "Paseo runs in box mode, but whether its network guard is on could not be read, so a box may reach the daemon over an address of the host.",
  boxModeOff:
    "Paseo does not run in box mode. Set it up here: the daemon restarts once. Box mode runs only Claude and Codex: the setup turns every other provider off in Paseo's config.",
  boxModeSettingUp: "Box mode is being set up: the daemon restarts, then the app connects again.",
  boxModeFailed: `The last box mode setup did not finish, and Paseo runs as before; journalctl --user -u ${BOX_MODE_SETUP_UNIT} says why.`,
  boxModeSetpriv: `Box mode needs setpriv from util-linux ${LEAST_SETPRIV.join(".")} or later.`,
  boxModeLandlock: "Box mode needs Landlock in the kernel.",
  boxModeLandlockAbi: "Box mode needs Landlock ABI 2 or later (Linux 5.19).",
  boxModeUserNamespaces: "Box mode needs user namespaces (user.max_user_namespaces is 0).",
  boxModeNosymfollow: `Box mode needs nosymfollow mounts (Linux ${LEAST_NOSYMFOLLOW.join(".")} or later).`,
  boxModeNoPlugin: "Paseo's config names no folder of this plugin with its box mode setup, so it can't start here.",
  boxModeNoUnit:
    "The plugin can't tell which systemd user service runs the daemon, so box mode setup can't start here.",
  boxModeNoRuntimeDir: "XDG_RUNTIME_DIR is not set for the daemon, so box mode setup can't start here.",
  boxModeNoSystemdRun: "systemd-run is not on the daemon's PATH, so box mode setup can't start here.",
  boxModeNoPaseo: "paseo is not on the daemon's PATH, so box mode setup can't start here.",
  boxModeNoRoots: `Set ${BOX_MODE_ROOTS_VAR} (the data roots) in the daemon's unit to set up box mode here.`,
  boxModeNoBoxHomes: `Set ${BOX_MODE_BOX_HOMES_VAR} (the box homes' folder) in the daemon's unit to set up box mode here.`,
  boxModeOwnFileRefused:
    "The daemon's unit names an own file or a rules folder for the boxes that is not an absolute path a box can mount: fix it or remove it there to set up box mode here.",
  boxModePreviewBaseRefused:
    "The daemon's unit names a preview base box mode does not take: fix it or remove it there to set up box mode here.",
});
export type SetupReason = keyof typeof SETUP_SENTENCES;

/**
 * The reasons of the box mode line that come with its button *Set Up Box Mode…*: off with everything there, or the
 * last setup failed. The tab shows the button by them, and the daemon starts the setup only on them.
 */
export const BOX_MODE_OFFERED: readonly SetupReason[] = Object.freeze(["boxModeOff", "boxModeFailed"]);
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
});
export type SetupLine = z.output<typeof setupLineSchema>;

/** Whether any line closes every start: the gate's, the tab's and the report's one rule. */
export function setupCloses(lines: readonly SetupLine[]): boolean {
  return lines.some((line) => line.closes);
}

/** What a start hears while a line closes starts. */
export const SETUP_NOT_COMPLETE = "Agentbox: setup is not complete. Open Setup to see what is missing.";

/** Each light's word, in the tab's pill and the report, for a line that does not close starts. */
export const SETUP_LIGHT_WORDS = Object.freeze({
  green: "OK",
  yellow: "Check",
  red: "Problem",
} as const satisfies Record<SetupLight, string>);

/** The word of a line that closes starts, the one the card's sentence names. */
export const SETUP_CLOSES_WORD = "Not ready" as const;

/** A line's word, the same in its pill and in the report: `SETUP_CLOSES_WORD` where it closes starts, else its light's. */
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
