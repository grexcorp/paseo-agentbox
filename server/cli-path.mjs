// Whether box mode's CLI wrapper comes first in a PATH: the one rule for the setup checklist, which imports this file
// (server/box-mode-setup.ts), and for box-mode/setup.sh, which asks it through box-mode/check-cli-path.mjs. So it is
// plain JavaScript with one import of node:fs, and setup copies it into the host user's folder with box-mode/.
import { accessSync, constants, readlinkSync, statSync } from "node:fs";

/** Whether `file` is a file its caller may run, links followed (the shell's `[ -f ] && [ -x ]`). */
function runnable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function linkOf(file) {
  try {
    return readlinkSync(file);
  } catch {
    return null;
  }
}

/**
 * Whether the CLI wrapper's own folder, `<lib>/cli`, comes before every other `paseo` in `path` (a PATH's text): else
 * the folder of the first other one (`before`), null when no other is there either. The folder need not be there yet
 * (setup makes it), and a link to the wrapper from an older setup, which the setup removes, does not count. A relative
 * entry is looked up from `from`; an empty one is `/`, the last one left out, as sh splits a PATH.
 */
export function cliFolderFirst(path, lib, from = process.cwd()) {
  const entries = path.split(":");
  if (entries.at(-1) === "") entries.pop();
  for (const entry of entries) {
    if (entry === `${lib}/cli`) return { ok: true };
    const file = entry === "" || entry.startsWith("/") ? `${entry}/paseo` : `${from}/${entry}/paseo`;
    if (runnable(file) && linkOf(file) !== `${lib}/box-mode/paseo-cli.sh`) return { ok: false, before: entry };
  }
  return { ok: false, before: null };
}
