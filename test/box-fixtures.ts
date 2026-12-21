import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BoxCommand } from "../server/box-command";
import { BoxImage } from "../server/box-image";
import { BuiltInBoxes } from "../server/built-in-boxes";
import { DataFolder } from "../server/data-dir";

/*
 * The box command fixtures (test/fixtures/box-*.mjs) as the tests start them: copied once per test process into a
 * fresh folder of its own (mkdtemp makes it 0700, under the temp folder), each 0755. The check before each start
 * (B26, server/program-check.ts) refuses a program in a folder group or others may write; a checkout can lie in one,
 * so the tests start these copies, with rights they know, and never loosen the rule. The same holds for Paseo's CLI
 * stand-in (`paseoFixture`).
 */

let folder: string | undefined;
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

/** The path of a copy of `test/fixtures/<name>`, safe by B26's rule. */
export function boxFixture(name: string): string {
  folder ??= mkdtempSync(join(tmpdir(), "av-box-fixtures-"));
  const path = join(folder, name);
  if (!existsSync(path)) {
    copyFileSync(join(import.meta.dirname, "fixtures", name), path);
    chmodSync(path, 0o755);
  }
  return path;
}

/** A box command laid out so that B26's check refuses it, and how to make it safe again. */
export interface UnsafeLayout {
  /** What is wrong, for the assert messages. */
  what: string;
  /** The path the daemon's variable names. */
  program: string;
  /** The log line's part after the runner's name: the part the check names and why. */
  refusal: string;
  /** Fixes the rights (or puts the file in place of a folder), so the next run starts it. */
  repair(): void;
}

/**
 * The layouts a test user can make on disk that B26's check refuses, each around a copy of `test/fixtures/<name>` in
 * a fresh folder of its own: a file group or others may write, a folder others may write without the sticky bit, a
 * symlink in such a folder, a folder instead of a file.
 */
export function unsafeLayouts(name: string): UnsafeLayout[] {
  const fresh = () => mkdtempSync(join(tmpdir(), "av-box-unsafe-"));
  const copy = (to: string, mode: number) => {
    copyFileSync(join(import.meta.dirname, "fixtures", name), to);
    chmodSync(to, mode);
  };
  const layouts: UnsafeLayout[] = [];
  for (const [what, mode] of [
    ["a file group may write", 0o775],
    ["a file others may write", 0o757],
  ] as const) {
    const program = join(fresh(), "box");
    copy(program, mode);
    layouts.push({
      what,
      program,
      refusal: `${program} is writable by group or others`,
      repair: () => chmodSync(program, 0o755),
    });
  }
  {
    const open = join(fresh(), "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const program = join(open, "box");
    copy(program, 0o755);
    layouts.push({
      what: "a folder others may write, without the sticky bit",
      program,
      refusal: `${open} is writable by group or others`,
      repair: () => chmodSync(open, 0o755),
    });
  }
  {
    const dir = fresh();
    const real = join(dir, "real");
    copy(real, 0o755);
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const program = join(open, "box");
    symlinkSync(real, program);
    layouts.push({
      what: "a symlink in a folder others may write",
      program,
      refusal: `${open} is writable by group or others`,
      repair: () => chmodSync(open, 0o755),
    });
  }
  {
    const program = join(fresh(), "box");
    mkdirSync(program);
    layouts.push({
      what: "a folder instead of a file",
      program,
      refusal: `${program} is not a regular file`,
      repair: () => {
        rmdirSync(program);
        copy(program, 0o755);
      },
    });
  }
  return layouts;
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
 * A stand-in for the hardened starter (`AGENTBOX_BOX_STARTER`, server/launch-wrap.ts) in a fresh folder of its own
 * (0700, under the temp folder), 0755 and the test user's, so B26's check passes it but not as all root's. The plugin
 * never starts it, it only puts it into the wrap; it runs what follows `--wrap --` should anything start it. Answers
 * its path as written and as the check resolves it.
 */
export function starterFixture(): { path: string; real: string } {
  const path = join(mkdtempSync(join(tmpdir(), "av-starter-")), "box-enter");
  writeFileSync(path, '#!/bin/sh\n[ "$1" = --wrap ] && [ "$2" = -- ] && shift 2 && exec "$@"\nexit 64\n');
  chmodSync(path, 0o755);
  return { path, real: realpathSync(path) };
}

/**
 * The built-in steps (New, Set Up Again, Delete) on `command`, with a data folder of their own, no CA and no log: for
 * jobs whose tests look only at Stop and Start, which run Podman directly.
 */
export function builtInBoxesFor(command: BoxCommand, daemonEnv: NodeJS.ProcessEnv): BuiltInBoxes {
  const data = new DataFolder(mkdtempSync(join(tmpdir(), "av-box-data-")), { land: (write) => write() });
  const image = new BoxImage({ command, data, log: () => undefined });
  return new BuiltInBoxes({ command, data, image, daemonEnv, caFile: async () => "", log: () => undefined });
}
