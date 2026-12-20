import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/*
 * Where Paseo puts the worktrees of a project (S5 16): `<base>/<hash>`, as `getPaseoWorktreesRoot` in
 * `@getpaseo/server` 0.21.6 makes it (`dist/server/utils/worktree.js`, `resolvePaseoWorktreesBaseRoot` and
 * `deriveWorktreeProjectHash`). The base is `worktrees.root` of Paseo's `config.json` in its home, `~` taken as the
 * daemon's `HOME` and a relative one taken from Paseo's home (`resolveWorktreesRoot`, `dist/server/server/config.js`),
 * else `<PASEO_HOME>/worktrees`. The hash is of the repository's root, the folder that holds its `.git`; the plugin
 * takes the project folder for it, as a built-in box's project folder is (its `.git` is in it). A project whose
 * repository root lies above it gets its worktrees from Paseo in another folder, which its box does not mount.
 */

/**
 * Paseo's home as Paseo resolves it (`resolvePaseoHome`, `dist/server/server/paseo-home.js`): `PASEO_HOME` (also when
 * empty), else `~/.paseo`, `~` taken as the daemon's `HOME`, then resolved. Pure but for the working folder.
 */
export function paseoHomeOf(daemonEnv: NodeJS.ProcessEnv): string {
  return resolve(expandHome(daemonEnv, daemonEnv.PASEO_HOME ?? "~/.paseo"));
}

/** `path` with a leading `~` or `~/` as the daemon's `HOME`, as Paseo expands it. Pure. */
function expandHome(daemonEnv: NodeJS.ProcessEnv, path: string): string {
  const home = daemonEnv.HOME || homedir();
  return path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/**
 * Paseo's base folder of all worktrees, from the text of its `config.json` (null when there is none); null when the
 * text is not a JSON object, as Paseo would not start with it. Pure.
 */
export function worktreesBase(daemonEnv: NodeJS.ProcessEnv, configText: string | null): string | null {
  const paseoHome = resolve(paseoHomeOf(daemonEnv));
  let configured: unknown;
  if (configText !== null) {
    let config: unknown;
    try {
      // Paseo drops a leading byte order mark before it parses (`persisted-config.js`).
      config = JSON.parse(configText.replace(/^\uFEFF/, ""));
    } catch {
      return null;
    }
    if (config === null || typeof config !== "object" || Array.isArray(config)) return null;
    const worktrees = (config as { worktrees?: unknown }).worktrees;
    if (worktrees !== null && typeof worktrees === "object") configured = (worktrees as { root?: unknown }).root;
  }
  const root = typeof configured === "string" ? configured.trim() : "";
  if (root === "") return join(paseoHome, "worktrees");
  const expanded = expandHome(daemonEnv, root);
  return isAbsolute(expanded) ? resolve(expanded) : resolve(paseoHome, expanded);
}

/** Paseo's folder name for the worktrees of the repository root `repoRoot` (`deriveShortAlphanumericHash`). Pure. */
export function worktreesHash(repoRoot: string): string {
  const digest = createHash("sha256").update(repoRoot).digest();
  let value = 0n;
  for (let i = 0; i < 8; i++) value = (value << 8n) | BigInt(digest[i] ?? 0);
  return value.toString(36).padStart(13, "0").slice(0, 8);
}

/**
 * The folder Paseo puts the worktrees of the project folder `project` in (links resolved already); null when Paseo's
 * `config.json` is there but cannot be read or is not an object. Never throws.
 */
export async function projectWorktrees(daemonEnv: NodeJS.ProcessEnv, project: string): Promise<string | null> {
  let text: string | null;
  try {
    text = await readFile(join(paseoHomeOf(daemonEnv), "config.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") return null;
    text = null;
  }
  const base = worktreesBase(daemonEnv, text);
  return base === null ? null : join(base, worktreesHash(project));
}
