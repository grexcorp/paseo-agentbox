// scripts/box-mode-moved.sh, the frame of CI's job box-mode-moved (npm run test:box-mode:moved): run with a stand-in
// for node on PATH, which plays test/box-mode/moved-on.ts, the tests and test/box-mode/moved-off.ts, so it runs without
// Podman, systemd or the npm registry. What it checks is the state file BOX_MODE_MOVE_STATE names: no run reads one an
// earlier run left, and none leaves one behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./temp-dir";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "box-mode-moved.sh");

/** A stand-in for node: by its last argument it plays moved-on.ts (writes the state file when FAKE_ON is `write`,
 * else fails before writing, as a failed prepareHost does), the tests (pass) or moved-off.ts (logs the state file it
 * finds, or `none`). Each step logs a line to FAKE_LOG. */
const FAKE_NODE = `#!/bin/sh
for a; do last=$a; done
case $last in
  *moved-on.ts)
    echo on >>"$FAKE_LOG"
    [ "$FAKE_ON" = write ] || exit 1
    echo '{"host":"this run"}' >"$BOX_MODE_MOVE_STATE";;
  *moved-off.ts)
    if [ -e "$BOX_MODE_MOVE_STATE" ]; then echo "off $(cat "$BOX_MODE_MOVE_STATE")" >>"$FAKE_LOG"; else echo "off none" >>"$FAKE_LOG"; fi;;
  *) echo tests >>"$FAKE_LOG";;
esac
`;

/** Runs the script with the stand-in for node; `stale` is a state file an earlier run left, if given. */
function moved(
  on: "write" | "fail",
  stale?: string,
): { result: SpawnSyncReturns<string>; log: string[]; state: string } {
  const dir = tempDir("box-mode-moved-script-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "node"), FAKE_NODE, { mode: 0o755 });
  const state = join(dir, "box-mode-moved.json");
  if (stale !== undefined) writeFileSync(state, stale);
  const log = join(dir, "log");
  const result = spawnSync("sh", [SCRIPT], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BOX_MODE_MOVE_STATE: state, FAKE_ON: on, FAKE_LOG: log },
  });
  return { result, log: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [], state };
}

test("box mode moved: a run whose moved-on fails before writing takes back no host an earlier run left in the state file", () => {
  const { result, log, state } = moved("fail", '{"host":"earlier run"}');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.deepEqual(log, ["on", "off none"]);
  assert.equal(existsSync(state), false, "the state file stays after a red run");
});

test("box mode moved: a green run hands moved-off the state file moved-on wrote and leaves none behind", () => {
  const { result, log, state } = moved("write");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(log, ["on", "tests", 'off {"host":"this run"}']);
  assert.equal(existsSync(state), false, "the state file stays after a green run");
});
