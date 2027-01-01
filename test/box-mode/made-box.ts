// A box of the plugin's own on the real Podman, made by `BuiltInBoxes` from a small stand-in for the plugin's image, for
// the tests of what the plugin does with a box that runs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BoxWork } from "../../server/box-work";
import { boxStateFolder, BuiltInBoxes, type BuiltInBoxesOptions } from "../../server/built-in-boxes";
import type { CaFileNow } from "../../server/ca-file";
import { DataFolder } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import { asideName, containerName } from "../../server/podman-boxes";
import { NO_UNIT } from "../box-fixtures";
import { BOX_IMAGE_BASE, sh, testPreviewPort } from "./daemon";

/** How long one job of a box may take in these tests. */
export const LIMIT_MS = 180_000;

/** Builds the stand-in as `image` (`ownImageName`, one of the test run's own), with its files below `base`. */
export function buildStandIn(base: string, image: string): void {
  const build = join(base, "build");
  mkdirSync(build);
  writeFileSync(
    join(build, "Containerfile"),
    `FROM ${BOX_IMAGE_BASE}\nRUN mkdir -p /home/node/.claude/projects\nUSER 1000:1000\nWORKDIR /home/node\nCMD ["sleep", "infinity"]\n`,
  );
  sh("podman", ["build", "--quiet", `--tag=${image}`, build]);
}

/** Removes the boxes `names`, also one put aside, the image and `base`, whose files are partly the boxes' users'. */
export function removeAll(base: string, image: string, names: readonly string[]): void {
  const containers = names.flatMap((name) => [containerName(name), asideName(name)]);
  spawnSync("podman", ["rm", "--force", "--time=0", "--ignore", ...containers]);
  spawnSync("podman", ["rmi", "--force", image]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
}

/** The boxes of a plugin with a folder of its own below `base`, and the box `name` made in it for a project folder of that name. */
export async function madeBox(base: string, name: string, image: string) {
  const root = join(base, name);
  const home = join(root, "home");
  const project = join(root, "code", name);
  for (const dir of [home, project]) mkdirSync(dir, { recursive: true });
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: join(root, "paseo"),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  };
  const profile = hostProfile(daemonEnv);
  const command = new BoxCommand({ daemonEnv, profile, lifetime: new Lifetime(), cgroup: async () => NO_UNIT });
  const data = new DataFolder(join(root, "data"), { land: (write) => write() });
  const source: BuiltInBoxesOptions["image"] = {
    fresh: async () => ({ ok: true, image }),
    failedBuild: () => null,
    target: async () => ({ ok: true, image, layers: [], languages: [] }),
    standIn: async () => null,
    recent: async () => true,
    ready: async () => null,
    missed: () => null,
    work: new BoxWork(),
    tidy: () => undefined,
  };
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  /** What the plugin finds when it asks; a test changes it. */
  const now: { previews: number; caFile: CaFileNow } = { previews: 1, caFile: null };
  const boxes = new BuiltInBoxes({
    command,
    data,
    image: source,
    daemonEnv,
    profile,
    caFile: async () => now.caFile,
    previews: async () => now.previews,
    log,
  });
  const state = boxStateFolder(data, name);
  const port = await testPreviewPort();
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "box.json"), JSON.stringify({ port, project, worktrees: null }));
  const said = () => logs.join("\n");
  const made = await boxes.create(name, "prj", async () => [{ id: "prj", rootPath: project }], LIMIT_MS);
  assert.equal(made.kind, "done", `${JSON.stringify(made)}\n${said()}`);
  /** What `script` prints in the box, run as its user. */
  const inBox = (script: string) =>
    sh("podman", ["exec", "--user=1000:1000", containerName(name), "sh", "-c", script]).trim();
  return { boxes, command, data, daemonEnv, profile, project, state, port, log, said, now, inBox };
}
