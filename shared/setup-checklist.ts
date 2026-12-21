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

/** "a, b or c". */
const orList = (words: readonly string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}` : words.join("");

/** The one fixed sentence of each outcome of a check. */
export const SETUP_SENTENCES = Object.freeze({
  wrapReady: "Every enabled provider of Paseo applies the plugin's wrap.",
  wrapMissing: "A provider of Paseo cannot apply a launch wrap: update Paseo, or turn that provider off.",
  wrapUnknown: "Paseo's provider list could not be read.",
  podmanReady: "Podman runs rootless in a version that builds the box image.",
  podmanMissing: "Podman is not on the daemon's PATH.",
  podmanUnreadable: "Podman did not say how it runs (podman info).",
  podmanNotRootless: "Podman runs as root: boxes need rootless Podman.",
  podmanOld: `Podman is older than ${LEAST_PODMAN.join(".")}, which the image build needs.`,
  imageReady: "The box image of this plugin version is there.",
  imageBuilding: "The box image is being built.",
  imageMissing: "The box image is not built yet: build it here, or the first box builds it.",
  imageNotBuildable: "The box image is missing and cannot be built.",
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
});
export type SetupReason = keyof typeof SETUP_SENTENCES;
const SETUP_REASONS = Object.keys(SETUP_SENTENCES) as [SetupReason, ...SetupReason[]];

/** One line as the daemon answers it: `closes` when its red closes every start. */
export const setupLineSchema = z.object({
  check: z.enum(SETUP_CHECKS),
  light: z.enum(SETUP_LIGHTS),
  reason: z.enum(SETUP_REASONS),
  closes: z.boolean(),
});
export type SetupLine = z.output<typeof setupLineSchema>;

/** Whether any line closes every start: the gate's, the tab's and the report's one rule. */
export function setupCloses(lines: readonly SetupLine[]): boolean {
  return lines.some((line) => line.closes);
}

/** What a start hears while a line closes starts. */
export const SETUP_NOT_COMPLETE = "Agent Vault: setup is not complete. Open Setup to see what is missing.";

/** Each light's word, in the tab's pill and the report. */
export const SETUP_LIGHT_WORDS: Readonly<Record<SetupLight, string>> = Object.freeze({
  green: "OK",
  yellow: "Check",
  red: "Not ready",
});

/**
 * The copyable report: one line per check, of the fixed title, light and sentence only, plus whether starts are
 * closed and the plugin version. Made only of the fixed words above, so it holds no token, path or host name.
 */
export function setupReport(lines: readonly SetupLine[], pluginVersion: string): string {
  const closed = setupCloses(lines);
  return [
    `Agent Vault setup report (plugin ${pluginVersion})`,
    `Starts: ${closed ? "closed" : "open"}`,
    ...lines.map(
      (line) =>
        `- ${SETUP_TITLES[line.check]}: ${SETUP_LIGHT_WORDS[line.light]}${line.closes ? " (closes starts)" : ""}. ${SETUP_SENTENCES[line.reason]}`,
    ),
  ].join("\n");
}
