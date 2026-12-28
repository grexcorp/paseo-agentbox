// What the end of the process leaves on the disk in the middle of a write: the tests of what a next start makes of it
// (B270, B278) take their data folders from here.
import { chmodSync, cpSync, existsSync, statSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { tempDir } from "./temp-dir";

/**
 * Runs `work`, which writes in the folder `name` of the data folder `live`, and gives the data folder as it was before
 * each of its calls on the disk, and at its end: what the end of the process at that moment leaves.
 */
export async function cutsOf(
  live: string,
  name: string,
  work: () => Promise<unknown>,
): Promise<{ at: string; dataDir: string }[]> {
  const cuts: { at: string; dataDir: string }[] = [];
  const keep = (at: string) => {
    if (!existsSync(join(live, name))) return;
    const dataDir = tempDir("agentbox-cut-");
    cpSync(live, dataDir, { recursive: true });
    chmodSync(join(dataDir, name), statSync(join(live, name)).mode);
    cuts.push({ at: `${cuts.length}: ${at}`, dataDir });
  };
  const real = { open: fsp.open, rename: fsp.rename, rm: fsp.rm, readdir: fsp.readdir, stat: fsp.stat };
  const calls = fsp as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const [call, run] of Object.entries(real))
    calls[call] = async (...args: unknown[]) => {
      keep(`before ${call}`);
      const done: unknown = await (run as (...args: unknown[]) => unknown)(...args);
      if (call === "open") keep("an empty file");
      return done;
    };
  syncBuiltinESMExports();
  try {
    await work();
  } finally {
    Object.assign(fsp, real);
    syncBuiltinESMExports();
  }
  keep("its end");
  return cuts;
}
