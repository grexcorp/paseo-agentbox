// Whether Switchboard is on this host: its settings document, which Paseo keeps in
// `$PASEO_HOME/plugin-settings/switchboard/switchboard.json`, or its private folder `$PASEO_HOME/plugin-data/switchboard/`.
// Only looked at, never read or written.
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { SwitchboardFound } from "../../shared/switchboard/rpc";

/** Paseo's home: `PASEO_HOME`, else `~/.paseo`, with `~` expanded, as Paseo resolves it (Switchboard's `paseoHome`). */
export function paseoHome(env: NodeJS.ProcessEnv): string {
  // An empty PASEO_HOME counts as unset, so the folder never lands in the working directory.
  const raw = env.PASEO_HOME || "~/.paseo";
  if (raw === "~") return homedir();
  return resolve(raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw);
}

/** Where Paseo keeps Switchboard's settings document and where Switchboard keeps its keys. */
function switchboardPaths(env: NodeJS.ProcessEnv) {
  const home = paseoHome(env);
  const settingsDir = join(home, "plugin-settings", "switchboard");
  const dataDir = join(home, "plugin-data", "switchboard");
  return { settingsFile: join(settingsDir, "switchboard.json"), dataDir };
}

/** Whether something is at `path` (a symlink counts): `unread` for an error other than its absence, handed to `unread`. */
async function present(path: string, unread: (error: unknown) => void): Promise<SwitchboardFound> {
  try {
    await lstat(path);
    return "yes";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "no";
    unread(error);
    return "unread";
  }
}

/**
 * Whether Switchboard's settings file or private folder exists on this host: `yes` when one does, `no` when neither
 * does, else `unread` (a path that can't be looked at), and `unread` gets why, once.
 */
export async function switchboardFound(env: NodeJS.ProcessEnv, unread: (error: unknown) => void): Promise<SwitchboardFound> {
  const paths = switchboardPaths(env);
  let told = false;
  const once = (error: unknown) => (told ? undefined : ((told = true), unread(error)));
  const found = await Promise.all([present(paths.settingsFile, once), present(paths.dataDir, once)]);
  return found.includes("yes") ? "yes" : found.includes("unread") ? "unread" : "no";
}
