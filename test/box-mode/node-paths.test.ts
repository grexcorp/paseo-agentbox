// Box mode (box-mode/paseo-daemon-ns.sh, box-mode/node-paths.cjs): the daemon's HOME is PASEO_HOME, which the boxes'
// user can write, and Node searches `$HOME/.node_modules` and `$HOME/.node_libraries` last. Paseo's `ws` tries
// `bufferutil` (and `utf-8-validate` only on a Node without `buffer.isUtf8`), which Paseo's tree does not hold: planted
// there, the daemon would load it. The starter's NODE_OPTIONS builds every daemon process's search without HOME, so
// neither is loaded while the daemon serves a client.
// Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { daemonPids, sh, startBoxDaemon, type BoxDaemon } from "./daemon";

const PLANTED = ["bufferutil", "utf-8-validate"] as const;
const FOLDERS = [".node_modules", ".node_libraries"] as const;

let daemon: BoxDaemon | undefined;

/** The mark a planted module leaves in PASEO_HOME when it is loaded. */
const mark = (home: string, folder: string, name: string) => join(home, `loaded${folder}-${name}`);

before(async () => {
  daemon = await startBoxDaemon("b135", {
    files: ({ home }) => {
      for (const folder of FOLDERS) {
        for (const name of PLANTED) {
          mkdirSync(join(home, folder, name), { recursive: true });
          writeFileSync(
            join(home, folder, name, "index.js"),
            `require("node:fs").writeFileSync(${JSON.stringify(mark(home, folder, name))}, "");\n`,
          );
        }
      }
    },
  });
});

after(async () => {
  await daemon?.stop();
});

test("box mode: the daemon loads no module the boxes' user put into PASEO_HOME's .node_modules or .node_libraries", async () => {
  const d = daemon!;
  // The worker serves the client over ws, which has asked for both modules by now.
  const opened = await d.client.openProject(d.project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  // PASEO_HOME belongs to the box's uid now: its list is read as the daemon reads it.
  const listed = d.asDaemon(`ls -A -- '${d.home}'`);
  assert.equal(listed.status, 0, listed.stderr);
  const names = listed.stdout.split("\n");
  assert.ok(names.includes("config.json"), listed.stdout);
  for (const folder of FOLDERS) {
    for (const name of PLANTED) {
      const loaded = basename(mark(d.home, folder, name));
      assert.ok(!names.includes(loaded), `the daemon loaded ${folder}/${name}:\n${d.output()}`);
    }
  }
});

test("box mode: the daemon neither runs nor keeps compiled code in PASEO_HOME, where the boxes' user could change it", () => {
  const d = daemon!;
  const environ = sh("podman", ["unshare", "cat", `/proc/${daemonPids(d.home)[0]!}/environ`]).split("\0");
  assert.ok(environ.includes("NODE_DISABLE_COMPILE_CACHE=1"), "the starter leaves Node's compile cache on");
  // Paseo turns its cache on at each process's start, so a daemon that serves has made the folder by now.
  assert.equal(d.asDaemon(`test ! -e '${d.home}/cache/compile'`).status, 0, "PASEO_HOME/cache/compile is there");
});
