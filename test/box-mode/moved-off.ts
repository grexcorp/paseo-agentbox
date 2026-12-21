// CI's move of the box mode tests (job box-mode-moved), its second half, after the box mode tests of PN01 to PN05 ran
// with what test/box-mode/moved-on.ts set up: `setup.sh off` from the copy in LIB, then the old daemon starts as it did
// before, as the host user, with a Paseo no longer patched. Removes the host in any case.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { daemonPids, removeNodeFolder } from "./daemon";
import { answering, type Host, libSetup, removeHost, runSetup, systemctl } from "./host";

test("box mode moved: setup.sh off brings the old daemon back as the host user, with Paseo as before the patch", async () => {
  const file = process.env.BOX_MODE_MOVE_STATE;
  assert.ok(file && existsSync(file), "BOX_MODE_MOVE_STATE names no file moved-on.ts wrote");
  const { host, nodeFolder } = JSON.parse(readFileSync(file, "utf8")) as { host: Host; nodeFolder: string };
  try {
    const off = runSetup(host, ["off"], libSetup(host));
    assert.equal(off.status, 0, off.out);
    assert.equal(systemctl("is-active", "paseo-box-daemon.service").stdout.trim(), "inactive");
    assert.equal(systemctl("is-active", host.oldUnit).stdout.trim(), "active");
    assert.equal(statSync(host.paseoHome).uid, process.getuid?.());
    assert.equal(existsSync(join(host.user, ".local", "bin", "paseo")), false);
    // No file of the npm -g install holds the patch any more.
    const patched = spawnSync("grep", ["-rl", "BOX-MODE PATCH", join(dirname(dirname(host.paseo)), "lib")], {
      encoding: "utf8",
    });
    assert.equal(patched.status, 1, patched.stdout);
    const client = await answering(host);
    try {
      const [pid] = daemonPids(host.paseoHome);
      assert.ok(pid !== undefined, "no daemon process");
      assert.equal(statSync(`/proc/${pid}`).uid, process.getuid?.());
    } finally {
      await client.close();
    }
  } finally {
    removeHost(host);
    spawnSync("rm", ["-rf", nodeFolder]);
    removeNodeFolder();
  }
});
