// CI's move of the box mode tests (job box-mode-moved), its first half: a host (test/box-mode/host.ts) moved into box
// mode with the plugin's setup.sh on. Writes, to the file BOX_MODE_MOVE_STATE names, what setup installed: the box mode
// tests of PN01 to PN05 then run with it (test/box-mode/daemon.ts), and test/box-mode/moved-off.ts takes the host back.
// Not a `*.test.ts` file: `npm run test:box-mode` leaves it out, as `on` and `off` frame the other files' run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { daemonPids, nodeFolder } from "./daemon";
import { answering, BOX, nsOwner, onArgs, prepareHost, runSetup } from "./host";
import { handTempDirsOver } from "../temp-dir";

test("box mode moved: setup.sh on moves the host's daemon into box mode", async () => {
  const file = process.env.BOX_MODE_MOVE_STATE;
  assert.ok(file, "BOX_MODE_MOVE_STATE names no file to write what setup installed to");
  const host = prepareHost("pn06-moved");
  // Before `on`: moved-off.ts takes the host back also when `on` fails. The copy of node stays until then: the units
  // run it.
  const state = {
    lib: join(host.user, ".local", "lib", "paseo-box", "box-mode"),
    paseo: host.paseo,
    socket: join(host.user, ".local", "share", "paseo-box", "podman.sock"),
    nodeFolder: nodeFolder(),
    host,
  };
  writeFileSync(file, JSON.stringify(state));
  // From here the host and the copy of node outlive this process: the tests after it run with them, and moved-off.ts
  // removes them by what the file says. Before, a failed prepareHost leaves them to this process's own removal.
  handTempDirsOver();
  const on = runSetup(host, onArgs(host));
  assert.equal(on.status, 0, on.out);
  const client = await answering(host);
  await client.close();
  const [pid] = daemonPids(host.paseoHome);
  assert.ok(pid !== undefined, "no daemon process");
  assert.equal(nsOwner(`/proc/${pid}`), BOX);
});
