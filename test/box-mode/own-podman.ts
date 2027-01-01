// The plugin's image builds and boxes on a real Podman with a storage of the test's own, as other test files use the
// plugin's image name at the same time: for test/box-mode/image-build.test.ts, test/box-mode/languages.test.ts and the
// nightly test/box-mode/all-languages.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BoxImage } from "../../server/box-image";
import { boxStateFolder, BuiltInBoxes } from "../../server/built-in-boxes";
import { DataFolder } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import { OwnFiles } from "../../server/own-files";
import { BOX_USER, containerName } from "../../server/podman-boxes";
import type { BoxLanguage } from "../../shared/box-languages";
import { NO_UNIT } from "../box-fixtures";
import { testPreviewPort } from "./daemon";

/** What the latest build of `ownPodman(base)` printed, kept as it runs: a build ended at its limit tells the plugin nothing. */
const printedFile = (base: string) => join(base, "build-printed");

/** The last step that build began, as `6/12 RUN`; empty when it began none. */
export function lastStep(base: string): string {
  const steps = readFileSync(printedFile(base), "utf8").matchAll(/^STEP (\d+\/\d+): ([A-Z]+)/gm);
  return [...steps].at(-1)?.slice(1).join(" ") ?? "";
}

/**
 * Writes `bin/podman` below `base` and returns its path: the real one on a storage in `base`, for the plugin's own
 * calls. With `standIn`, the text of a small Containerfile, the plugin's image is built from that in place of its own
 * (it lies in `Containerfile` below `base`), and a base that is here is not asked for again.
 */
export function ownPodman(base: string, standIn?: string): string {
  const bin = join(base, "bin");
  mkdirSync(bin);
  const podman = join(bin, "podman");
  const file = join(base, "Containerfile");
  if (standIn !== undefined) writeFileSync(file, standIn);
  const replaced = `for a do
  shift
  case "$a" in --file=*/box-image/Containerfile) a="--file=${file}" ;; --pull=newer) a="--pull=missing" ;; esac
  set -- "$@" "$a"
done
`;
  const code = join(base, "build-code");
  writeFileSync(
    podman,
    `#!/bin/sh
${standIn === undefined ? "" : replaced}command=$1
set -- --root "${join(base, "storage")}" --runroot "${join(base, "run")}" "$@"
[ "$command" = build ] || exec /usr/bin/podman "$@"
{ /usr/bin/podman "$@"; echo $? > "${code}"; } | tee "${printedFile(base)}"
exit "$(cat "${code}")"
`,
    { mode: 0o755 },
  );
  return podman;
}

/** Removes the boxes `names` of `podman` (`ownPodman`; empty when it was never made) and `base` with the storage. */
export function removeOwnPodman(base: string, podman: string, names: readonly string[]): void {
  if (podman !== "") spawnSync(podman, ["rm", "--force", "--time=0", "--ignore", ...names.map(containerName)]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
}

/**
 * A plugin on the Podman `podman` (`ownPodman(base)`) with its box `name`, whose project folder is there and empty: with
 * the languages `languages` gives at each build, the daemon's variables `env` and, for its builds and its box each,
 * `limitMs`.
 */
export function pluginOn(
  base: string,
  podman: string,
  name: string,
  limitMs: number,
  languages: () => readonly BoxLanguage[],
  env: NodeJS.ProcessEnv = {},
) {
  const home = join(base, "home");
  const project = join(base, "code", name);
  for (const folder of [home, project]) mkdirSync(folder, { recursive: true, mode: 0o755 });
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${join(base, "bin")}:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: join(base, "paseo"),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    ...env,
  };
  const profile = hostProfile(daemonEnv);
  const command = new BoxCommand({ daemonEnv, profile, lifetime: new Lifetime(), cgroup: async () => NO_UNIT });
  const data = new DataFolder(join(base, "data"), { land: (write) => write() });
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  const said = () => logs.join("\n");
  const own = new OwnFiles({ command, daemonEnv, profile, dataDir: data.dir });
  const image = new BoxImage({ command, data, log, own, languages: async () => languages(), timeoutMs: limitMs });
  const boxes = new BuiltInBoxes({ command, data, image, daemonEnv, profile, caFile: async () => null, log, own });
  /** Builds the images, as the dialog does, and waits for the end; `image.job()` and `said` tell how it went. */
  const build = async () => {
    assert.deepEqual(image.build(), { ok: true });
    await image.settled();
  };
  /** Makes the box. */
  const create = async () => {
    const state = boxStateFolder(data, name);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "box.json"), JSON.stringify({ port: await testPreviewPort(), project, worktrees: null }));
    const made = await boxes.create(name, name, async () => [{ id: name, rootPath: project }], limitMs);
    assert.equal(made.kind, "done", `making the box: ${JSON.stringify(made)}\n${said()}`);
  };
  /** The call that runs `argv` in `folder` of the box as its user, with its stdin. */
  const execIn = (folder: string, argv: readonly string[]) => [
    podman,
    "exec",
    "--interactive",
    `--user=${BOX_USER}`,
    `--workdir=${folder}`,
    containerName(name),
    ...argv,
  ];
  return { project, command, image, boxes, logs, said, build, create, execIn };
}
