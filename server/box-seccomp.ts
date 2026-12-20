import { join } from "node:path";
import type { DataFolder } from "./data-dir";
import PROFILE from "./box-seccomp.json";

/*
 * The seccomp profile every built-in box runs with (invariant B54; docs/security.md, "Seccomp profile of the boxes"):
 * Podman's default profile with new namespaces blocked. The profile is `server/box-seccomp.json` of the package; it
 * comes into the server bundle, as Paseo loads the plugin from a bundle and the server knows no folder of its own
 * (like the Containerfile, `server/box-image.ts`). Before each `podman run` of a box this module writes it into the
 * plugin's data folder and names that file; Podman reads it there (also through the socket in box mode, where the
 * Podman service reads the path, as it reads the volumes of the data folder). The path comes from the data folder alone, never
 * from a setting, a name or a request. Without the file no box is made.
 */

/** The profile's file in the plugin's data folder. */
export const SECCOMP_FILE = "box-seccomp.json";

/** The fixed sentence of a box not made because the profile could not be written. */
export const SECCOMP_MISSING = "the box's seccomp profile could not be written, so no box was made without it";

declare const builtHere: unique symbol;
/** The path of the written profile; only `writeSeccompProfile` makes one. */
export type SeccompProfilePath = string & { readonly [builtHere]: true };

/** The profile as written: the package's JSON, one file per plugin version. */
export const SECCOMP_PROFILE_TEXT = `${JSON.stringify(PROFILE, null, 2)}\n`;

/**
 * Writes the profile into the data folder `data` (mode 0644, through a temporary file and a rename, so Podman never
 * reads half of it) and returns its path; null when it cannot be written. Never throws.
 */
export async function writeSeccompProfile(data: DataFolder): Promise<SeccompProfilePath | null> {
  const path = join(data.dir, SECCOMP_FILE);
  try {
    await data.write(path, SECCOMP_PROFILE_TEXT, 0o644);
  } catch {
    return null;
  }
  return path as SeccompProfilePath;
}
