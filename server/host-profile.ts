import { posix } from "node:path";
import { compareExact, exactVersion } from "../shared/exact-version.mjs";
import { DEFAULT_PREVIEW_BASE, type PreviewBase, previewBase } from "../shared/preview-base";
import { BOX_MODE_BOX_HOMES_VAR, BOX_MODE_ROOTS_VAR } from "../shared/setup-checklist";
import { mountable } from "./podman-boxes";

/*
 * The host profile: what the daemon's environment says about box mode and the built-in boxes' settings, read once at
 * the plugin's start (`hostProfile`) into one typed value every module takes (docs/setup.md, "Box mode: built-in
 * boxes"). The one reader of box mode's variables and of the boxes' settings in the daemon's environment: no other
 * file of `server/` names them or decides "box mode on" (test/host-profile-source.tree.test.ts). The daemon's
 * environment stays elsewhere only for what a child process gets (`server/env.ts`, `server/child-run.ts`, ...) and the
 * daemon's own facts (`PATH`, `HOME`, `PASEO_HOME`).
 */

/** The daemon variable box mode's starter names the box homes' folder in. */
export const BOX_HOMES_VAR = "AGENTBOX_BOX_HOMES";
/**
 * The daemon variable box mode's starter names its data roots in, one per line, but the box homes' folder (also read
 * by `box-mode/bin/git`); set, even empty, the daemon runs in box mode.
 */
export const DATA_ROOTS_VAR = "BOX_MODE_GIT_ROOTS";
/**
 * The daemon variable that names the base of built-in boxes' preview addresses (`shared/preview-base.ts`): box mode's
 * starter sets it from `--preview-base`, another daemon from its own environment; never a setting of the app.
 */
export const PREVIEW_BASE_VAR = "AGENTBOX_PREVIEW_BASE";
/** The daemon variables of the host's own Containerfile and agent rules for every box (`server/own-files.ts`). */
export const OWN_FILE_VARIABLES = Object.freeze({
  containerfile: "AGENTBOX_BOX_CONTAINERFILE",
  claudeSettings: "AGENTBOX_BOX_CLAUDE_SETTINGS",
  codexRequirements: "AGENTBOX_BOX_CODEX_REQUIREMENTS",
} as const);
/** The own files, by their key. */
export type OwnFile = keyof typeof OWN_FILE_VARIABLES;
/** The daemon variable that names the admin's folder of rules per box (`server/project-rules.ts`). */
export const PROJECT_RULES_VARIABLE = "AGENTBOX_BOX_PROJECT_RULES";
/** The daemon variable box mode's starter names the socket of the app's git commands in (`server/app-git.ts`). */
export const GIT_SOCKET_VAR = "BOX_MODE_GIT_SOCKET";
/**
 * The daemon variable box mode's starter names the version of the host's files in, as `setup.sh` noted it as the host
 * user (box-mode/paseo-daemon.sh); not set by a starter from before it, or without the note.
 */
export const FILES_VERSION_VAR = "BOX_MODE_FILES_VERSION";
/** The daemon variable that names the Podman socket in box mode, `unix://` and its path. */
const CONTAINER_HOST = "CONTAINER_HOST";

/**
 * What Podman gets in box mode beside `BOX_COMMAND_ENV`: the socket, and `HOME` (Paseo's home there), below
 * which rootless Podman looks for its configuration; without `HOME` or `XDG_CONFIG_HOME` it fails at once, and box
 * mode's daemon has no `XDG_RUNTIME_DIR` to fall back on. So also `TMPDIR`, the daemon's own folder: without both
 * Podman's client takes `/tmp/storage-run-<uid>`, and fails at once when another user of the host made that first.
 * The built-in way and the own starter both pass these.
 */
export const BOX_MODE_PODMAN_ENV = Object.freeze([CONTAINER_HOST, "HOME", "TMPDIR"] as const);

/**
 * What the git wrapper (`box-mode/bin/git`, `git` on box mode's PATH) runs Git by, as its starter sets it: without
 * them it runs nothing.
 */
const BOX_MODE_GIT_ENV = Object.freeze([
  "BOX_MODE_SETPRIV",
  "BOX_MODE_GIT",
  "BOX_MODE_GIT_SELF",
  "BOX_MODE_GIT_LOADER",
  "BOX_MODE_GIT_LIBS",
  "BOX_MODE_GIT_FILTER",
  DATA_ROOTS_VAR,
] as const);

/** A path the daemon names in `variable`, or null when it names none; the name only for the log and the app. */
export interface NamedPath {
  readonly variable: string;
  readonly path: string | null;
}

/** The built-in boxes' settings from the daemon's environment, in box mode and outside it alike. */
export interface BoxSettings {
  /**
   * The base of the boxes' preview addresses: `PREVIEW_BASE_VAR`'s when `previewBase` takes it, else
   * `DEFAULT_PREVIEW_BASE`. `named` is the variable's text when it names one, `refused` when it names one
   * `previewBase` does not take (the plugin logs that once at its start).
   */
  readonly preview: {
    readonly variable: string;
    readonly base: PreviewBase;
    readonly named: string | null;
    readonly refused: boolean;
  };
  /** The host's own Containerfile and agent rules. */
  readonly ownFiles: Readonly<Record<OwnFile, NamedPath>>;
  /** The admin's folder of rules per box. */
  readonly projectRules: NamedPath;
  /**
   * Outside box mode, what box mode's setup from the app takes (`server/box-mode-setup.ts`): the data roots as the
   * admin wrote them (`:`-separated) and the box homes' folder, each null when not set.
   */
  readonly setup: { readonly roots: string | null; readonly boxHomes: string | null };
}

/** Box mode with its box homes' folder and what the plugin reads of its starter. */
export interface BoxMode {
  readonly kind: "boxMode";
  /** The box homes' folder, a data root of its own. */
  readonly boxHomes: string;
  /** The data roots but the box homes' folder, as its starter names them. */
  readonly dataRoots: readonly string[];
  /**
   * The variables of the daemon's environment the plugin passes to Podman beside `BOX_COMMAND_ENV`:
   * `BOX_MODE_PODMAN_ENV` when `CONTAINER_HOST` is `unix://` with an absolute path; else none, so Podman never talks
   * to another service.
   */
  readonly podmanVariables: readonly string[];
  /**
   * The folder of the host user's copies (the proxy's CA, the agent rules; `server/podman-boxes.ts`, "The CA in box
   * mode"): `proxy-ca` in the folder of the Podman socket, unless that folder is `/`; null without a socket Podman
   * gets.
   */
  readonly caCopyFolder: string | null;
  /** Where the plugin listens for the git wrapper's fetch, pull and push; null when its starter names no place. */
  readonly gitSocket: string | null;
  /** The version of box mode's files on the host; null when its starter names no exact one. */
  readonly filesVersion: string | null;
  readonly settings: BoxSettings;
}

/**
 * The host profile: the host (no box mode), box mode, or box mode the plugin refuses, with the sentence it logs once
 * and every built-in box start and creation refuses with.
 */
export type HostProfile =
  | { readonly kind: "host"; readonly settings: BoxSettings }
  | BoxMode
  | {
      readonly kind: "refused";
      readonly reason: string;
      /** As in box mode: Podman still reaches the host user's service, so the boxes there can be listed and removed. */
      readonly podmanVariables: readonly string[];
      readonly settings: BoxSettings;
    };

/** The sentence of box mode without a box homes' folder. */
export const NO_BOX_HOMES = `Box mode runs without a box homes' folder (${BOX_HOMES_VAR}), so nothing starts in a built-in box: start it with --box-homes (docs/setup.md, "Box mode: built-in boxes").`;
/** The sentence of a box homes' folder the plugin cannot take. */
export const BAD_BOX_HOMES = `Box mode's box homes' folder (${BOX_HOMES_VAR}) is no absolute path of its own beside the data roots, so nothing starts in a built-in box (docs/setup.md, "Box mode: built-in boxes").`;

/** Why box mode's box homes' folder holds no homes now, as a box's creation finds it (`server/built-in-boxes.ts`). */
export const BOX_HOMES_NOT_USABLE = `${BOX_HOMES_VAR} names no folder for the box homes: see docs/setup.md, "Box mode: built-in boxes"`;

/** `value` when set and not empty, else null. */
function set(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

/** Whether `inner` lies in `outer` (both normalized absolute paths). */
function within(inner: string, outer: string): boolean {
  return inner.startsWith(`${outer}/`);
}

/** The built-in boxes' settings from `env`. Pure. */
function boxSettings(env: Readonly<Record<string, string | undefined>>): BoxSettings {
  const named = set(env[PREVIEW_BASE_VAR]);
  const taken = named === null ? null : previewBase(named);
  return {
    preview: {
      variable: PREVIEW_BASE_VAR,
      base: taken ?? DEFAULT_PREVIEW_BASE,
      named,
      refused: named !== null && taken === null,
    },
    ownFiles: {
      containerfile: { variable: OWN_FILE_VARIABLES.containerfile, path: set(env[OWN_FILE_VARIABLES.containerfile]) },
      claudeSettings: {
        variable: OWN_FILE_VARIABLES.claudeSettings,
        path: set(env[OWN_FILE_VARIABLES.claudeSettings]),
      },
      codexRequirements: {
        variable: OWN_FILE_VARIABLES.codexRequirements,
        path: set(env[OWN_FILE_VARIABLES.codexRequirements]),
      },
    },
    projectRules: { variable: PROJECT_RULES_VARIABLE, path: set(env[PROJECT_RULES_VARIABLE]) },
    setup: { roots: set(env[BOX_MODE_ROOTS_VAR]), boxHomes: set(env[BOX_MODE_BOX_HOMES_VAR]) },
  };
}

/**
 * The host profile of the daemon's environment `env`. Box mode when its starter set the data roots (`DATA_ROOTS_VAR`,
 * set even when empty) or the box homes' folder (`BOX_HOMES_VAR`); refused when the box homes' folder is missing, is no
 * path a box can mount, or is, lies in or above one of the data roots, which its starter names without it. Pure.
 */
export function hostProfile(env: Readonly<Record<string, string | undefined>>): HostProfile {
  const settings = boxSettings(env);
  const boxHomes = set(env[BOX_HOMES_VAR]);
  const rootsText = env[DATA_ROOTS_VAR];
  if (rootsText === undefined && boxHomes === null) return { kind: "host", settings };
  const host = env[CONTAINER_HOST] ?? "";
  const socket = host.startsWith("unix://") ? host.slice("unix://".length) : null;
  const podmanVariables = socket !== null && mountable(socket) ? BOX_MODE_PODMAN_ENV : [];
  if (boxHomes === null) return { kind: "refused", reason: NO_BOX_HOMES, podmanVariables, settings };
  const dataRoots = (rootsText ?? "").split("\n").filter((root) => root !== "");
  if (
    !mountable(boxHomes) ||
    dataRoots.some((root) => root === boxHomes || within(root, boxHomes) || within(boxHomes, root))
  )
    return { kind: "refused", reason: BAD_BOX_HOMES, podmanVariables, settings };
  const socketFolder = socket === null ? null : posix.dirname(socket);
  const caCopyFolder =
    podmanVariables.length > 0 && socketFolder !== null && mountable(socketFolder)
      ? posix.join(socketFolder, "proxy-ca")
      : null;
  const named = set(env[GIT_SOCKET_VAR]);
  const gitSocket = named !== null && posix.isAbsolute(named) ? named : null;
  const filesVersion = exactVersion(env[FILES_VERSION_VAR]) ?? null;
  return { kind: "boxMode", boxHomes, dataRoots, podmanVariables, caCopyFolder, gitSocket, filesVersion, settings };
}

/** The box homes' folder in box mode, else null. Pure. */
export function boxHomesOf(profile: HostProfile): string | null {
  return profile.kind === "boxMode" ? profile.boxHomes : null;
}

/**
 * Whether box mode's files on the host are older than the plugin at `version`: also when their starter names no version,
 * as one from before it did. Newer ones are not. Pure.
 */
export function hostFilesOld(profile: HostProfile, version: string): boolean {
  if (profile.kind !== "boxMode") return false;
  return profile.filesVersion === null || compareExact(profile.filesVersion, version) < 0;
}

/** Why the plugin refuses box mode: no box homes' folder, or one it cannot use; null when it does not refuse. Pure. */
export function boxHomesRefusal(profile: HostProfile): "noBoxHomes" | "badBoxHomes" | null {
  if (profile.kind !== "refused") return null;
  return profile.reason === NO_BOX_HOMES ? "noBoxHomes" : "badBoxHomes";
}

/** The data roots in box mode, else none. Pure. */
export function dataRootsOf(profile: HostProfile): readonly string[] {
  return profile.kind === "boxMode" ? profile.dataRoots : [];
}

/**
 * What Podman gets of the daemon's environment beside `BOX_COMMAND_ENV`: only in box mode, also one the plugin refuses,
 * `podmanVariables`. Pure.
 */
export function podmanVariablesOf(profile: HostProfile): readonly string[] {
  return profile.kind === "host" ? [] : profile.podmanVariables;
}

/**
 * What Git gets of the daemon's environment beside what it gets on any host: only in box mode, also one the plugin
 * refuses, the git wrapper's variables. Pure.
 */
export function gitVariablesOf(profile: HostProfile): readonly string[] {
  return profile.kind === "host" ? [] : BOX_MODE_GIT_ENV;
}
