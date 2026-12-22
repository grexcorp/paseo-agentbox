import { chmodSync, copyFileSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { hostProfile } from "../server/host-profile";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BoxCommand } from "../server/box-command";
import { BoxImage } from "../server/box-image";
import { BuiltInBoxes } from "../server/built-in-boxes";
import { DataFolder } from "../server/data-dir";

/*
 * The stand-ins the tests start (Podman's, Paseo's CLI) lie in fresh folders of their own (mkdtemp makes them 0700,
 * under the temp folder), each 0755. The check before each start (B26, server/program-check.ts) refuses a program in a
 * folder group or others may write; a checkout can lie in one, so the tests start these, with rights they know, and
 * never loosen the rule.
 */

let nodeFolderPath: string | undefined;

/**
 * A fresh folder of its own (0700, under the temp folder) holding `node`, a symlink to the Node that runs the tests,
 * for the PATH a started fixture gets so its `#!/usr/bin/env node` finds it. B26's check takes in every folder of that
 * PATH, and the folder Node is installed in may be one group or others may write (on a CI runner, its tool cache), so
 * the tests never put that one on it.
 */
export function nodeFolder(): string {
  if (nodeFolderPath === undefined) {
    const made = mkdtempSync(join(tmpdir(), "av-node-"));
    symlinkSync(process.execPath, join(made, "node"));
    nodeFolderPath = made;
  }
  return nodeFolderPath;
}

let podmanFolderPath: string | undefined;

/**
 * A fresh folder of its own (0700, under the temp folder) holding `podman`, a copy of `test/fixtures/podman.mjs`
 * (0755), and `git`, one of `test/fixtures/git.mjs`, for the PATH of the built-in Podman way
 * (`server/podman-boxes.ts`), safe by B26's rule.
 */
export function podmanFolder(): string {
  if (podmanFolderPath === undefined) {
    const made = mkdtempSync(join(tmpdir(), "av-podman-"));
    copyFileSync(join(import.meta.dirname, "fixtures", "podman.mjs"), join(made, "podman"));
    chmodSync(join(made, "podman"), 0o755);
    copyFileSync(join(import.meta.dirname, "fixtures", "git.mjs"), join(made, "git"));
    chmodSync(join(made, "git"), 0o755);
    podmanFolderPath = made;
  }
  return podmanFolderPath;
}

/**
 * Writes `paseo` into `folder` with `mode`: a program that runs test/fixtures/paseo-cli.mjs, the stand-in for Paseo's
 * CLI, where it lies (it imports a module next to it, so it is not copied). Only this file is started and checked
 * (B26, PC8); the checkout around the fixture may be a folder group or others may write. Answers its path.
 */
export function paseoFixture(folder: string, mode = 0o755): string {
  const path = join(folder, "paseo");
  const fixture = pathToFileURL(join(import.meta.dirname, "fixtures", "paseo-cli.mjs")).href;
  writeFileSync(path, `#!/usr/bin/env node\nimport(${JSON.stringify(fixture)});\n`);
  chmodSync(path, mode);
  return path;
}

/**
 * The built-in steps (New, Set Up Again, Delete) on `command`, with a data folder of their own, no CA and no log: for
 * jobs whose tests look only at Stop and Start, which run Podman directly.
 */
export function builtInBoxesFor(command: BoxCommand, daemonEnv: NodeJS.ProcessEnv): BuiltInBoxes {
  const data = new DataFolder(mkdtempSync(join(tmpdir(), "av-box-data-")), { land: (write) => write() });
  const image = new BoxImage({ command, data, log: () => undefined });
  return new BuiltInBoxes({
    command,
    data,
    image,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    caFile: async () => "",
    log: () => undefined,
  });
}
