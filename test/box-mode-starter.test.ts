// box-mode/paseo-daemon.sh, the starter of the daemon in box mode: its checks before anything starts. Run with stand-ins
// for setpriv and podman first in PATH and a stand-in for the kernel's files (BOX_MODE_SYS_ROOT is read only by these
// checks and set only here: it redirects what they read and frees nothing), so it runs on any machine, also without Podman. The daemon itself, in a real box: test/box-mode/files.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const STARTER = join(import.meta.dirname, "..", "box-mode", "paseo-daemon.sh");
/** The exit code of every refused start (EX_CONFIG). */
const REFUSED = 78;

interface Machine {
  setprivVersion: string;
  lsm: string | undefined;
  /** Landlock ABI 2 or later (`refer`): an older kernel makes setpriv fail to set up a ruleset that handles it. */
  landlockRefer: boolean;
  userNamespaces: boolean;
}

const GOOD: Machine = {
  setprivVersion: "2.41.5",
  lsm: "lockdown,capability,landlock,yama,apparmor",
  landlockRefer: true,
  userNamespaces: true,
};

/** Runs the starter on a stand-in machine; podman only records that it was called. */
function start(machine: Machine): { status: number | null; stderr: string; podmanCalled: boolean } {
  assert.ok(existsSync(STARTER), `the starter ${STARTER} is missing`);
  const dir = mkdtempSync(join(tmpdir(), "pn01-starter-"));
  const bin = join(dir, "bin");
  const sys = join(dir, "sys");
  mkdirSync(bin);
  mkdirSync(join(sys, "sys/kernel/security"), { recursive: true });
  mkdirSync(join(sys, "proc/sys/user"), { recursive: true });
  if (machine.lsm !== undefined) writeFileSync(join(sys, "sys/kernel/security/lsm"), machine.lsm);
  writeFileSync(join(sys, "proc/sys/user/max_user_namespaces"), machine.userNamespaces ? "63000\n" : "0\n");
  const marker = join(dir, "podman-called");
  const refer = machine.landlockRefer
    ? ""
    : `case "$*" in *refer*) echo 'setpriv: landlock_create_ruleset failed: Invalid argument' >&2; exit 1 ;; esac\n`;
  writeFileSync(join(bin, "setpriv"), `#!/bin/sh\n${refer}echo "setpriv from util-linux ${machine.setprivVersion}"\n`);
  writeFileSync(join(bin, "podman"), `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(join(bin, "setpriv"), 0o755);
  chmodSync(join(bin, "podman"), 0o755);
  const r = spawnSync(
    STARTER,
    ["--home", join(dir, "home"), "--root", join(dir, "projects"), "--paseo", "/bin/false"],
    {
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, BOX_MODE_SYS_ROOT: sys },
    },
  );
  return { status: r.status, stderr: r.stderr, podmanCalled: existsSync(marker) };
}

test("starter: setpriv older than 2.40 refuses the start with its sentence, nothing started", () => {
  const r = start({ ...GOOD, setprivVersion: "2.39.3" });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode needs setpriv from util-linux 2\.40 or later \(found 2\.39\.3\); nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: a kernel without Landlock refuses the start with its sentence, nothing started", () => {
  const r = start({ ...GOOD, lsm: "lockdown,capability,yama,apparmor" });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode needs Landlock in the kernel \(not in \/sys\/kernel\/security\/lsm\); nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: an unreadable list of security modules refuses the start, nothing started", () => {
  const r = start({ ...GOOD, lsm: undefined });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode needs Landlock in the kernel \(not in \/sys\/kernel\/security\/lsm\); nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: a kernel with Landlock older than ABI 2 refuses the start with its sentence, nothing started", () => {
  const r = start({ ...GOOD, landlockRefer: false });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^Box mode needs Landlock ABI 2 or later \(Linux 5\.19\); nothing was started\.$/m);
  assert.equal(r.podmanCalled, false);
});

test("starter: user namespaces turned off refuse the start with their sentence, nothing started", () => {
  const r = start({ ...GOOD, userNamespaces: false });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^Box mode needs user namespaces \(user\.max_user_namespaces is 0\); nothing was started\.$/m);
  assert.equal(r.podmanCalled, false);
});

test("starter: an argument it does not know refuses the start, nothing started", () => {
  assert.ok(existsSync(STARTER), `the starter ${STARTER} is missing`);
  const r = spawnSync(STARTER, ["--root", "/tmp", "--shell", "/bin/sh"], { encoding: "utf8" });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^Box mode: unknown argument --shell; nothing was started\.$/m);
});
