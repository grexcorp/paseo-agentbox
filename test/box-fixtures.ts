import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostProfile } from "../server/host-profile";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BoxCommand } from "../server/box-command";
import { createHash } from "node:crypto";
import { BoxImage } from "../server/box-image";
import { BUILD_CONSENT_FILE } from "../server/build-consent";
import { BuiltInBoxes } from "../server/built-in-boxes";
import { DataFolder } from "../server/data-dir";
import { tempDir } from "./temp-dir";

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
    const made = tempDir("av-node-");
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
    const made = tempDir("av-podman-");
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

/** `/proc/self/cgroup` of a daemon in a systemd user unit, and of one outside any (also a host without systemd). */
export const IN_UNIT = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/paseo.service\n";
export const NO_UNIT = "0::/\n";

/** The options `systemd-run` gets for a scope of its own (server/podman-scope.ts). */
export const SCOPE_OPTIONS = ["--user", "--scope", "--quiet", "--collect"];

/**
 * A folder with a stand-in `systemd-run`: it notes its arguments as one line of $XDG_RUNTIME_DIR/systemd-runs, then
 * becomes the command after its options, as `systemd-run --scope` does.
 */
export function systemdRunFolder(): string {
  const folder = tempDir("av-systemd-run-");
  const path = join(folder, "systemd-run");
  writeFileSync(
    path,
    '#!/bin/sh\necho "$*" >> "$XDG_RUNTIME_DIR/systemd-runs"\nwhile :; do case "$1" in -*) shift ;; *) break ;; esac; done\nexec "$@"\n',
  );
  chmodSync(path, 0o755);
  return folder;
}

/** The lines a stand-in noted in `file`, none without it. It may be writing the last one: only a line that ended counts. */
function notedLines(file: string): string[] {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean);
}

/** What a stand-in noted in `file`, one JSON value per line that ended; none without the file. */
export function notes<T>(file: string): T[] {
  return notedLines(file).map((line) => JSON.parse(line) as T);
}

/** What the stand-in `systemd-run` was started with, one line per run. */
export function systemdRuns(runtimeDir: string): string[] {
  return notedLines(join(runtimeDir, "systemd-runs"));
}

/** Notes in the plugin's data folder that the user agreed to the image build in its dialog (B38), as the plugin does. */
export function agreeToBuilds(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const note = { agreedAt: "2026-12-25T00:00:00.000Z" };
  writeFileSync(join(dataDir, BUILD_CONSENT_FILE), `${JSON.stringify(note)}\n`, { mode: 0o600 });
}

/** Who the stand-in's `unshare chown` gave a folder to last, in the user namespace (`1001` or `0`); null for none. */
export function givenTo(runtimeDir: string, folder: string): string | null {
  const last = notedLines(join(runtimeDir, "podman-owners")).findLast(
    (line) => line.slice(line.indexOf(" ") + 1) === folder,
  );
  return last?.split(" ")[0] ?? null;
}

/** `BuiltInBoxesOptions.ownerOf` for the stand-in, which changes no owner: the box's user is another than the tests'. */
export function ownerIn(runtimeDir: string): (folder: string) => Promise<number> {
  return async (folder) => {
    const { uid } = lstatSync(folder);
    return givenTo(runtimeDir, folder) === "1001" ? uid + 100_000 : uid;
  };
}

/**
 * The built-in steps (New, Set Up Again, Delete) on `command`, with a data folder of their own, no CA and no log: for
 * jobs whose tests look only at Stop and Start, which run Podman directly.
 */
export function builtInBoxesFor(command: BoxCommand, daemonEnv: NodeJS.ProcessEnv): BuiltInBoxes {
  const data = new DataFolder(tempDir("av-box-data-"), { land: (write) => write() });
  agreeToBuilds(data.dir);
  const image = new BoxImage({ command, data, log: () => undefined });
  return new BuiltInBoxes({
    command,
    data,
    image,
    daemonEnv,
    profile: hostProfile(daemonEnv),
    caFile: async () => null,
    log: () => undefined,
  });
}

/** The id test/fixtures/podman.mjs gives the image `name` built as the `line`th of `podman-images`, from 0. */
export const fixtureImageId = (name: string, line = 0): string =>
  createHash("sha256").update(`${line} ${name}`).digest("hex");
