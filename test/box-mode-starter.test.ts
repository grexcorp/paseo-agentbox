// box-mode/paseo-daemon.sh, the starter of the daemon in box mode: its checks before anything starts. Run with stand-ins
// for setpriv and podman first in PATH and a stand-in for the kernel's files (BOX_MODE_SYS_ROOT is read only by these
// checks and set only here: it redirects what they read and frees nothing), so it runs on any machine, also without Podman. The daemon itself, in a real box: test/box-mode/files.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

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

/** A unix socket at `path`, left behind by a node that listened on it and exited. */
function makeSocket(path: string): string {
  const r = spawnSync(process.execPath, [
    "-e",
    "require('net').createServer().listen(process.argv[1], () => process.exit(0))",
    path,
  ]);
  assert.equal(r.status, 0, String(r.stderr));
  return path;
}

/** What `--podman-socket` names: a socket by default, or what the test makes at the path it is given. */
type SocketAt = (dir: string) => string;
const A_SOCKET: SocketAt = (dir) => makeSocket(join(dir, "podman.sock"));

/** Runs the starter on a stand-in machine; podman only records that it was called. */
function start(
  machine: Machine,
  socketAt: SocketAt | null = A_SOCKET,
): { status: number | null; stderr: string; podmanCalled: boolean } {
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
  const socket = socketAt === null ? [] : ["--podman-socket", socketAt(dir)];
  const r = spawnSync(
    STARTER,
    ["--home", join(dir, "home"), "--root", join(dir, "projects"), "--paseo", "/bin/false", ...socket],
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

test("starter: without --podman-socket it refuses the start, nothing started", () => {
  const r = start(GOOD, null);
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode needs --home, --paseo, --podman-socket and at least one --root; nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: a Podman socket that is missing, a plain file, a link or a relative path refuses the start, nothing started", () => {
  const cases: { name: string; at: SocketAt; sentence: RegExp }[] = [
    {
      name: "missing",
      at: (dir) => join(dir, "podman.sock"),
      sentence: /^Box mode: .*podman\.sock is no Podman socket/m,
    },
    {
      name: "a plain file",
      at: (dir) => {
        writeFileSync(join(dir, "podman.sock"), "");
        return join(dir, "podman.sock");
      },
      sentence: /^Box mode: .*podman\.sock is no Podman socket/m,
    },
    {
      name: "a link to a socket",
      at: (dir) => {
        symlinkSync(makeSocket(join(dir, "real.sock")), join(dir, "podman.sock"));
        return join(dir, "podman.sock");
      },
      sentence: /^Box mode: .*podman\.sock is no Podman socket/m,
    },
    {
      name: "a relative path",
      at: () => "podman.sock",
      sentence: /^Box mode: the Podman socket podman\.sock is not an absolute path; nothing was started\.$/m,
    },
  ];
  for (const { name, at, sentence } of cases) {
    const r = start(GOOD, at);
    assert.equal(r.status, REFUSED, name);
    assert.match(r.stderr, sentence, name);
    assert.equal(r.podmanCalled, false, name);
  }
});

test("starter: a CONTAINER_HOST of the unit does not reach podman unshare, which runs only locally", () => {
  assert.ok(existsSync(STARTER), `the starter ${STARTER} is missing`);
  const dir = mkdtempSync(join(tmpdir(), "pn03-starter-"));
  const bin = join(dir, "bin");
  const sys = join(dir, "sys");
  mkdirSync(bin);
  mkdirSync(join(sys, "sys/kernel/security"), { recursive: true });
  mkdirSync(join(sys, "proc/sys/user"), { recursive: true });
  writeFileSync(join(sys, "sys/kernel/security/lsm"), GOOD.lsm ?? "");
  writeFileSync(join(sys, "proc/sys/user/max_user_namespaces"), "63000\n");
  const seen = join(dir, "podman-env");
  writeFileSync(join(bin, "setpriv"), `#!/bin/sh\necho "setpriv from util-linux ${GOOD.setprivVersion}"\n`);
  writeFileSync(join(bin, "podman"), `#!/bin/sh\necho "\${CONTAINER_HOST-unset} $1" > '${seen}'\n`);
  chmodSync(join(bin, "setpriv"), 0o755);
  chmodSync(join(bin, "podman"), 0o755);
  const socket = makeSocket(join(dir, "podman.sock"));
  const r = spawnSync(
    STARTER,
    ["--home", join(dir, "home"), "--root", join(dir, "projects"), "--paseo", "/bin/false", "--podman-socket", socket],
    {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        BOX_MODE_SYS_ROOT: sys,
        CONTAINER_HOST: `unix://${socket}`,
      },
    },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(seen, "utf8"), "unset unshare\n");
});
