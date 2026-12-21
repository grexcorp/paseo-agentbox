// Box mode (box-mode/paseo-daemon.sh): the box command reaches the daemon only as the starter's argument
// `--box-command`, checked by the starter, since the daemon's environment is set anew. The real daemon and a real
// rootless Podman box (setup in test/box-mode/daemon.ts). Not part of `npm test`: `npm run test:box-mode`, and CI's
// job `box-mode-tests`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOX_COMMAND_VAR } from "../../server/box-command";
import { daemonPids, sh, startBoxDaemon } from "./daemon";

/** A box command in a fresh folder of the host user's that the box's uid may pass, the folder with `folderMode`. */
function boxCommand(folderMode: number): string {
  const dir = mkdtempSync(join(tmpdir(), "pn06-box-command-"));
  chmodSync(dir, folderMode);
  const command = join(dir, "box");
  writeFileSync(command, "#!/bin/sh\necho '{\"boxes\":[]}'\n");
  chmodSync(command, 0o755);
  return command;
}

test("box mode: the box command given to the starter reaches the daemon, and the unit's variable alone does not", async () => {
  const command = boxCommand(0o755);
  const other = boxCommand(0o755);
  const daemon = await startBoxDaemon("pn06-box-command", {
    starterArgs: ["--box-command", command],
    env: { [BOX_COMMAND_VAR]: other },
  });
  try {
    const [pid] = daemonPids(daemon.home);
    assert.ok(pid !== undefined, "no daemon process");
    const environ = sh("podman", ["unshare", "cat", `/proc/${pid}/environ`]).split("\0");
    assert.deepEqual(
      environ.filter((entry) => entry.startsWith(`${BOX_COMMAND_VAR}=`)),
      [`${BOX_COMMAND_VAR}=${command}`],
    );
  } finally {
    await daemon.stop();
  }
});

test("box mode: a box command in a folder others may write starts nothing", async () => {
  const command = boxCommand(0o777);
  await assert.rejects(
    startBoxDaemon("pn06-box-command-bad", { starterArgs: ["--box-command", command] }),
    /the starter exited 78 before the daemon answered:\nBox mode: the box command \S+ is not root's or the host user's alone to change; nothing was started\./,
  );
});
