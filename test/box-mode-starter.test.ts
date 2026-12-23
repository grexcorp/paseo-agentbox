// box-mode/paseo-daemon.sh, the starter of the daemon in box mode: its checks before anything starts. Run with stand-ins
// for setpriv and podman first in PATH and a stand-in for the kernel's files (BOX_MODE_SYS_ROOT is read only by these
// checks and set only here: it redirects what they read and frees nothing), so it runs on any machine, also without Podman. The daemon itself, in a real box: test/box-mode/files.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { paseoInstall, serverFiles } from "./box-mode-install";
import { installDir } from "./install-dir";
import { tempDir } from "./temp-dir";

const ROOT = join(import.meta.dirname, "..");
const STARTER = join(ROOT, "box-mode", "paseo-daemon.sh");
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

/**
 * `more` with a box homes' folder (`<dir>/box-homes`, a data root of its own) and a folder of the terminal worker's
 * copies (`<dir>/terminal-worker`, the host user's, 755) unless it names them: box mode refuses to start without them.
 */
function withBoxHomes(dir: string, more: string[]): string[] {
  const boxHomes = more.includes("--box-homes")
    ? []
    : ["--root", join(dir, "box-homes"), "--box-homes", join(dir, "box-homes")];
  if (more.includes("--worker-copies")) return [...more, ...boxHomes];
  mkdirSync(join(dir, "terminal-worker"), { recursive: true, mode: 0o755 });
  chmodSync(join(dir, "terminal-worker"), 0o755);
  return [...more, ...boxHomes, "--worker-copies", join(dir, "terminal-worker")];
}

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

/**
 * Runs the starter on a stand-in machine; podman only records that it was called. With `hostUid`, a stand-in `id`
 * makes the starter run as that host user, so the folders the test makes are another host user's.
 */
function start(
  machine: Machine,
  socketAt: SocketAt | null = A_SOCKET,
  paseoAt: (dir: string) => string = () => "/bin/false",
  hostUid?: number,
  more: (dir: string) => string[] = () => [],
): { status: number | null; stderr: string; podmanCalled: boolean } {
  assert.ok(existsSync(STARTER), `the starter ${STARTER} is missing`);
  const dir = installDir("pn01-starter-");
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
  if (hostUid !== undefined) {
    writeFileSync(join(bin, "id"), `#!/bin/sh\necho ${hostUid}\n`);
    chmodSync(join(bin, "id"), 0o755);
  }
  const socket = socketAt === null ? [] : ["--podman-socket", socketAt(dir)];
  const r = spawnSync(
    STARTER,
    [
      "--home",
      join(dir, "home"),
      "--root",
      join(dir, "projects"),
      "--paseo",
      paseoAt(dir),
      ...socket,
      ...withBoxHomes(dir, more(dir)),
    ],
    {
      encoding: "utf8",
      env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, BOX_MODE_SYS_ROOT: sys },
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
    /^Box mode needs --home, --paseo, --podman-socket, --worker-copies and at least one --root; nothing was started\.$/m,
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

test("starter: a Podman socket below a folder of another host user refuses the start, the socket unchanged, nothing started", () => {
  // The folders the test makes are its own user's: a starter running as another host user sees them as someone
  // else's. Inside the namespace they would show as the overflow uid, like root's.
  const me = process.getuid?.();
  assert.ok(me !== undefined && me !== 0, "this test needs a user other than root, whose folders are always allowed");
  let socket = "";
  const r = start(
    GOOD,
    (dir) => {
      socket = A_SOCKET(dir);
      chmodSync(socket, 0o755);
      return socket;
    },
    () => "/bin/false",
    me + 1,
  );
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: the folder \S+ above the Podman socket \S+podman\.sock is not root's or the host user's alone to write; nothing was started\.\n$/,
  );
  assert.equal(r.podmanCalled, false);
  assert.equal(statSync(socket).mode & 0o777, 0o755);
});

test("starter: a Podman socket in a data root refuses the start with its sentence, before the owners of its folders, nothing started", () => {
  const me = process.getuid?.();
  assert.ok(me !== undefined && me !== 0, "this test needs a user other than root, whose folders are always allowed");
  // As another host user, as the boxes' uid is outside the namespace: the folders on the way are not the starter's.
  const r = start(
    GOOD,
    (dir) => {
      mkdirSync(join(dir, "projects", ".podman"), { recursive: true });
      return makeSocket(join(dir, "projects", ".podman", "podman.sock"));
    },
    () => "/bin/false",
    me + 1,
  );
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: the Podman socket \S+\/projects\/\.podman\/podman\.sock lies in the data root \S+\/projects, which boxes mount; nothing was started\.\n$/,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: an update socket that is missing, a plain file, a link, a relative path or in a data root refuses the start, nothing started", () => {
  const cases: { name: string; at: SocketAt; sentence: RegExp }[] = [
    {
      name: "missing",
      at: (dir) => join(dir, "update.sock"),
      sentence:
        /^Box mode: \S+update\.sock is no update socket \(start the host user's paseo-box-updater\.socket first\); nothing was started\.\n$/,
    },
    {
      name: "a plain file",
      at: (dir) => {
        writeFileSync(join(dir, "update.sock"), "");
        return join(dir, "update.sock");
      },
      sentence: /^Box mode: \S+update\.sock is no update socket/,
    },
    {
      name: "a link to a socket",
      at: (dir) => {
        symlinkSync(makeSocket(join(dir, "real.sock")), join(dir, "update.sock"));
        return join(dir, "update.sock");
      },
      sentence: /^Box mode: \S+update\.sock is no update socket/,
    },
    {
      name: "a relative path",
      at: () => "update.sock",
      sentence: /^Box mode: the update socket update\.sock is not an absolute path; nothing was started\.\n$/,
    },
    {
      name: "in a data root",
      at: (dir) => {
        mkdirSync(join(dir, "projects"), { recursive: true });
        return makeSocket(join(dir, "projects", "update.sock"));
      },
      sentence:
        /^Box mode: the update socket \S+\/projects\/update\.sock lies in the data root \S+\/projects, which boxes mount; nothing was started\.\n$/,
    },
  ];
  for (const { name, at, sentence } of cases) {
    const r = start(GOOD, A_SOCKET, paseoInstall, undefined, (dir) => ["--update-socket", at(dir)]);
    assert.equal(r.status, REFUSED, name);
    assert.match(r.stderr, sentence, name);
    assert.equal(r.podmanCalled, false, name);
  }
});

test("starter: an update socket in a folder others may write refuses the start, the socket unchanged, nothing started", () => {
  let socket = "";
  const r = start(GOOD, A_SOCKET, paseoInstall, undefined, (dir) => {
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    socket = makeSocket(join(open, "update.sock"));
    chmodSync(socket, 0o755);
    return ["--update-socket", socket];
  });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: the folder \S+\/open above the update socket \S+\/open\/update\.sock is not root's or the host user's alone to write; nothing was started\.\n$/,
  );
  assert.equal(r.podmanCalled, false);
  assert.equal(statSync(socket).mode & 0o777, 0o755);
});

test("starter: a good update socket passes its checks and the daemon's start goes on", () => {
  const r = start(GOOD, A_SOCKET, paseoInstall, undefined, (dir) => [
    "--update-socket",
    makeSocket(join(dir, "update.sock")),
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.podmanCalled, true);
});

test("starter: a CONTAINER_HOST of the unit does not reach podman unshare, which runs only locally", () => {
  assert.ok(existsSync(STARTER), `the starter ${STARTER} is missing`);
  const dir = installDir("pn03-starter-");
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
    [
      "--home",
      join(dir, "home"),
      "--root",
      join(dir, "projects"),
      "--paseo",
      paseoInstall(dir),
      "--podman-socket",
      socket,
      ...withBoxHomes(dir, []),
    ],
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

test("starter: a Paseo whose port allocator is not patched for box mode refuses the start with its sentence, nothing started", () => {
  const r = start(GOOD, A_SOCKET, (dir) => paseoInstall(dir, false));
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: the Paseo at \S+ is not patched for box mode \(its port allocator [0-9a-f]{64} is not in allocator-sha256\.txt\); nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: a paseo with no @getpaseo/server beside it refuses the start, nothing started", () => {
  const r = start(GOOD);
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^Box mode found no @getpaseo\/server for \/bin\/false; nothing was started\.$/m);
  assert.equal(r.podmanCalled, false);
});

test("starter: an unpatched server node finds before a patched one refuses the start, as node would load it, nothing started", () => {
  const r = start(GOOD, A_SOCKET, (dir) => {
    const paseo = paseoInstall(dir);
    // Node looks in node_modules beside the CLI's code first: a server left there is the one the daemon would run.
    serverFiles(
      join(dir, "lib", "node_modules", "@getpaseo", "cli", "dist", "node_modules", "@getpaseo", "server"),
      false,
    );
    return paseo;
  });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^Box mode: the Paseo at \S+ is not patched for box mode \(its port allocator [0-9a-f]{64} /m);
  assert.equal(r.podmanCalled, false);
});

test("starter: a Paseo whose server has no port allocator refuses the start with its sentence alone, nothing started", () => {
  const r = start(GOOD, A_SOCKET, (dir) => {
    const paseo = paseoInstall(dir);
    rmSync(
      join(
        dir,
        "lib",
        "node_modules",
        "@getpaseo",
        "server",
        "dist",
        "server",
        "server",
        "workspace-service-port-allocator.js",
      ),
    );
    return paseo;
  });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^Box mode: the Paseo at \S+ has no port allocator; nothing was started\.\n$/);
  assert.equal(r.podmanCalled, false);
});

for (const [what, at] of [
  ["the port allocator", "dist/server/server/workspace-service-port-allocator.js"],
  ["its folder", "dist/server/server"],
  ["the patched terminal hook", "dist/server/terminal/terminal-create-hook.js"],
  ["the patched worktree commands' folder", "dist/server/utils"],
  ["the folder of the package", "."],
  ["the folder the packages lie in", ".."],
  ["the CLI's program", "../cli/bin/paseo"],
  ["a file of the server the patch neither changes nor reads", "dist/server/server/command-run-hook.js"],
  ["a folder of the server the patch never names", "dist"],
  ["the server's node_modules folder", "node_modules"],
  ["a file of @getpaseo/plugin", "node_modules/@getpaseo/plugin/dist/server/index.js"],
  ["the folder of @getpaseo/plugin", "node_modules/@getpaseo/plugin"],
  ["a file of @getpaseo/protocol", "../protocol/dist/terminal-input-mode.js"],
  ["a file of a package in @getpaseo/protocol's node_modules", "../protocol/node_modules/semver/index.js"],
  ["the folder of a package in @getpaseo/protocol's node_modules", "../protocol/node_modules/semver"],
  ["a chunk of the CLI", "../cli/dist/chunks/index.js"],
  ["the CLI's package.json", "../cli/package.json"],
] as const) {
  test(`starter: a patched Paseo where others may change ${what} refuses the start, as Paseo's update would undo the patch, nothing started`, () => {
    const r = start(GOOD, A_SOCKET, (dir) => {
      const paseo = paseoInstall(dir);
      const path = join(dir, "lib", "node_modules", "@getpaseo", "server", at);
      chmodSync(path, 0o757);
      return paseo;
    });
    assert.equal(r.status, REFUSED);
    assert.match(
      r.stderr,
      /^Box mode: \S+ of the Paseo at \S+ is not root's or the host user's alone to change; nothing was started\.$/m,
    );
    assert.equal(r.podmanCalled, false);
  });
}

test("starter: a sticky folder in Paseo's server or plugin package others may write refuses the start, as others could add a module there, nothing started", () => {
  for (const at of ["server/node_modules", "server/dist/server/server", "server/node_modules/@getpaseo/plugin/dist"]) {
    const r = start(GOOD, A_SOCKET, (dir) => {
      const paseo = paseoInstall(dir);
      chmodSync(join(dir, "lib", "node_modules", "@getpaseo", at), 0o1777);
      return paseo;
    });
    assert.equal(r.status, REFUSED, at);
    assert.match(
      r.stderr,
      /^Box mode: \S+ of the Paseo at \S+ is not root's or the host user's alone to change; nothing was started\.$/m,
    );
    assert.equal(r.podmanCalled, false);
  }
});

test("starter: a sticky node_modules folder above Paseo's packages others may write refuses the start, as others could add a package node loads there, nothing started", () => {
  const r = start(GOOD, A_SOCKET, (dir) => {
    const paseo = paseoInstall(dir);
    chmodSync(join(dir, "lib", "node_modules"), 0o1777);
    return paseo;
  });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: \S+\/lib\/node_modules of the Paseo at \S+ is not root's or the host user's alone to change; nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: a sticky folder others may write where node looks for a missing node_modules folder refuses the start, as others could add one there, nothing started", () => {
  // The CLI names bufferutil, installed nowhere: node looks for it in a node_modules folder in each folder up to /.
  const r = start(GOOD, A_SOCKET, (dir) => {
    const paseo = paseoInstall(dir);
    chmodSync(dir, 0o1777);
    return paseo;
  });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: \S+\/pn01-starter-\w+ of the Paseo at \S+ is not root's or the host user's alone to change; nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: a link that leads nowhere where node looks for a node_modules folder or a package refuses the start, as others could make where it leads, nothing started", () => {
  for (const [at, name] of [
    [".", "node_modules"],
    ["lib/node_modules/@getpaseo/cli", "node_modules"],
    ["lib/node_modules", "bufferutil"],
  ] as const) {
    const r = start(GOOD, A_SOCKET, (dir) => {
      const paseo = paseoInstall(dir);
      symlinkSync(join(dir, "gone"), join(dir, at, name));
      return paseo;
    });
    assert.equal(r.status, REFUSED, `${at}/${name}`);
    assert.match(
      r.stderr,
      new RegExp(
        `^Box mode: \\S+/${name} of the Paseo at \\S+ is no file or folder \\(a link or another kind\\); nothing was started\\.$`,
        "m",
      ),
    );
    assert.equal(r.podmanCalled, false);
  }
});

test("starter: a link in Paseo's server or plugin package refuses the start, wherever it leads, nothing started", () => {
  for (const at of ["server/dist/server/utils/extra.js", "server/node_modules/@getpaseo/plugin/dist/extra.js"]) {
    const r = start(GOOD, A_SOCKET, (dir) => {
      const paseo = paseoInstall(dir);
      const scope = join(dir, "lib", "node_modules", "@getpaseo");
      symlinkSync(join(scope, "server", "package.json"), join(scope, at));
      return paseo;
    });
    assert.equal(r.status, REFUSED, at);
    assert.match(
      r.stderr,
      /^Box mode: \S+\/extra\.js of the Paseo at \S+ is no file or folder \(a link or another kind\); nothing was started\.$/m,
    );
    assert.equal(r.podmanCalled, false);
  }
});

test("starter: a folder of Paseo's server the host user cannot read refuses the start, nothing started", () => {
  let hidden = "";
  const r = start(GOOD, A_SOCKET, (dir) => {
    const paseo = paseoInstall(dir);
    hidden = join(dir, "lib", "node_modules", "@getpaseo", "server", "dist", "hidden");
    mkdirSync(hidden);
    chmodSync(hidden, 0o311);
    return paseo;
  });
  chmodSync(hidden, 0o755);
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: the Paseo at \S+ cannot be read whole by the host user \(\S+\/server\); nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

test("starter: a Paseo whose server finds no @getpaseo/plugin refuses the start, nothing started", () => {
  const r = start(GOOD, A_SOCKET, (dir) => {
    const paseo = paseoInstall(dir);
    rmSync(join(dir, "lib", "node_modules", "@getpaseo", "server", "node_modules", "@getpaseo", "plugin"), {
      recursive: true,
    });
    return paseo;
  });
  assert.equal(r.status, REFUSED);
  assert.match(r.stderr, /^Box mode found no @getpaseo\/plugin for \S+; nothing was started\.$/m);
  assert.equal(r.podmanCalled, false);
});

test("starter: a paseo named from a folder others may write refuses the start, as that folder goes on the daemon's PATH, nothing started", () => {
  const r = start(GOOD, A_SOCKET, (dir) => {
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o1777);
    symlinkSync(paseoInstall(dir), join(open, "paseo"));
    return join(open, "paseo");
  });
  assert.equal(r.status, REFUSED);
  assert.match(
    r.stderr,
    /^Box mode: the folder \S+\/open of the paseo at \S+ goes on the daemon's PATH and is not root's or the host user's alone to write; nothing was started\.$/m,
  );
  assert.equal(r.podmanCalled, false);
});

/**
 * Runs the starter with a patched Paseo on a stand-in machine and `env` added to its environment, from `here` (a copy
 * of box-mode/ in a test, the real one by default), with `more` arguments after the usual ones (`--home <dir>/home`,
 * `--root <dir>/projects`). podman records its arguments, one per line; null when not called.
 */
function startWithEnv(
  env: NodeJS.ProcessEnv,
  here = join(ROOT, "box-mode"),
  more: (dir: string) => string[] = () => [],
): { status: number | null; stderr: string; podmanArgs: string[] | null } {
  const dir = installDir("pn07-starter-");
  const bin = join(dir, "bin");
  const sys = join(dir, "sys");
  mkdirSync(bin);
  mkdirSync(join(sys, "sys/kernel/security"), { recursive: true });
  mkdirSync(join(sys, "proc/sys/user"), { recursive: true });
  writeFileSync(join(sys, "sys/kernel/security/lsm"), GOOD.lsm ?? "");
  writeFileSync(join(sys, "proc/sys/user/max_user_namespaces"), "63000\n");
  const seen = join(dir, "podman-args");
  writeFileSync(join(bin, "setpriv"), `#!/bin/sh\necho "setpriv from util-linux ${GOOD.setprivVersion}"\n`);
  writeFileSync(join(bin, "podman"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${seen}'\n`);
  chmodSync(join(bin, "setpriv"), 0o755);
  chmodSync(join(bin, "podman"), 0o755);
  const socket = makeSocket(join(dir, "podman.sock"));
  const r = spawnSync(
    join(here, "paseo-daemon.sh"),
    [
      "--home",
      join(dir, "home"),
      "--root",
      join(dir, "projects"),
      "--paseo",
      paseoInstall(dir),
      "--podman-socket",
      socket,
      ...withBoxHomes(dir, more(dir)),
    ],
    {
      encoding: "utf8",
      env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, BOX_MODE_SYS_ROOT: sys, ...env },
    },
  );
  const podmanArgs = existsSync(seen) ? readFileSync(seen, "utf8").split("\n").slice(0, -1) : null;
  return { status: r.status, stderr: r.stderr, podmanArgs };
}

/** The value after `flag` in `args`, or undefined. */
const after = (args: string[], flag: string) => {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
};

test("starter B91: --preview-base, a base the plugin's rule takes, reaches the daemon's half in the namespace", () => {
  for (const base of ["https://box.example.com", "http://192.0.2.10", "http://server-a"]) {
    const r = startWithEnv({}, undefined, () => ["--preview-base", base]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
    assert.ok(r.podmanArgs);
    assert.equal(after(r.podmanArgs, "--preview-base"), base);
  }
});

test("starter B91: without --preview-base no base reaches the daemon's half", () => {
  const r = startWithEnv({});
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.podmanArgs);
  assert.equal(r.podmanArgs.includes("--preview-base"), false);
});

test("starter B91: a --preview-base the plugin's rule does not take refuses the start with its sentence, nothing started", () => {
  for (const base of [
    "",
    "box.example.com",
    "ftp://box.example.com",
    "https://box.example.com/preview",
    "https://box.example.com:8443",
    "https://u:p@box.example.com",
    "https://Box.example.com",
    "http://0x7f.1",
    "https://box.example.com\nhttp://other",
  ]) {
    const r = startWithEnv({}, undefined, () => ["--preview-base", base]);
    assert.equal(r.status, REFUSED, base);
    assert.equal(
      r.stderr,
      "Box mode: --preview-base is no http or https address of a host alone (no port, path, user or upper case); nothing was started.\n",
      base,
    );
    assert.equal(r.podmanArgs, null, base);
  }
  const twice = startWithEnv({}, undefined, () => [
    "--preview-base",
    "https://box.example.com",
    "--preview-base",
    "https://box.example.com",
  ]);
  assert.equal(twice.status, REFUSED);
  assert.equal(twice.stderr, "Box mode: --preview-base is given more than once; nothing was started.\n");
  assert.equal(twice.podmanArgs, null);
});

test("starter B91: the base is checked also where the plugin lies in a node_modules folder, and a check that cannot run refuses", () => {
  const dir = tempDir("b91-installed-");
  const pkg = join(dir, "node_modules", "paseo-agentbox");
  cpSync(join(ROOT, "box-mode"), join(pkg, "box-mode"), { recursive: true });
  cpSync(join(ROOT, "shared"), join(pkg, "shared"), { recursive: true });
  const ok = startWithEnv({}, join(pkg, "box-mode"), () => ["--preview-base", "https://box.example.com"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stderr, "");
  assert.equal(after(ok.podmanArgs ?? [], "--preview-base"), "https://box.example.com");
  writeFileSync(join(pkg, "box-mode", "check-preview-base.mjs"), "throw new Error('a stack trace\\nover lines');\n");
  const broken = startWithEnv({}, join(pkg, "box-mode"), () => ["--preview-base", "https://box.example.com"]);
  assert.equal(broken.status, REFUSED);
  assert.equal(broken.stderr, "Box mode could not check --preview-base; nothing was started.\n");
  assert.equal(broken.podmanArgs, null);
});

test("starter B171: the version setup.sh noted beside box mode's files reaches the daemon's half; without the note none does, and the start goes on", () => {
  const lib = tempDir("b171-lib-");
  for (const folder of ["box-mode", "shared"]) cpSync(join(ROOT, folder), join(lib, folder), { recursive: true });
  const start = () => startWithEnv({}, join(lib, "box-mode"));
  const without = start();
  assert.deepEqual([without.status, without.stderr], [0, ""]);
  assert.equal(without.podmanArgs?.includes("--files-version"), false);
  mkdirSync(join(lib, "state"), { mode: 0o700 });
  writeFileSync(join(lib, "state", "version"), "1.2.3-rc.1\n");
  const noted = start();
  assert.deepEqual([noted.status, noted.stderr], [0, ""]);
  assert.equal(after(noted.podmanArgs ?? [], "--files-version"), "1.2.3-rc.1");
  // A caller cannot name it: only the note counts.
  const named = startWithEnv({}, join(lib, "box-mode"), () => ["--files-version", "9.9.9"]);
  assert.deepEqual([named.status, named.podmanArgs], [REFUSED, null]);
});

test("starter B140: --worker-copies, a folder only the host user can change outside PASEO_HOME and the data roots, reaches the daemon's half", () => {
  const ok = startWithEnv({});
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(after(ok.podmanArgs ?? [], "--worker-copies") ?? "", /\/terminal-worker$/);
  assert.match(after(ok.podmanArgs ?? [], "--server") ?? "", /\/@getpaseo\/server$/);
  const cases: [string, (dir: string) => string][] = [
    ["missing", (dir) => join(dir, "none")],
    [
      "open to others, sticky",
      (dir) => {
        mkdirSync(join(dir, "open"), { mode: 0o755 });
        chmodSync(join(dir, "open"), 0o1777);
        return join(dir, "open");
      },
    ],
    [
      "a link",
      (dir) => {
        mkdirSync(join(dir, "elsewhere"), { mode: 0o755 });
        symlinkSync(join(dir, "elsewhere"), join(dir, "linked"));
        return join(dir, "linked");
      },
    ],
    [
      "below an open folder",
      (dir) => {
        mkdirSync(join(dir, "loose"), { mode: 0o755 });
        chmodSync(join(dir, "loose"), 0o777);
        mkdirSync(join(dir, "loose", "copies"), { mode: 0o755 });
        return join(dir, "loose", "copies");
      },
    ],
    [
      "in PASEO_HOME",
      (dir) => {
        mkdirSync(join(dir, "home", "copies"), { recursive: true, mode: 0o755 });
        return join(dir, "home", "copies");
      },
    ],
    [
      "in a data root",
      (dir) => {
        mkdirSync(join(dir, "projects", "copies"), { recursive: true, mode: 0o755 });
        return join(dir, "projects", "copies");
      },
    ],
  ];
  for (const [what, make] of cases) {
    let copies = "";
    const r = startWithEnv({}, undefined, (dir) => {
      copies = make(dir);
      return ["--worker-copies", copies];
    });
    assert.equal(r.status, REFUSED, what);
    assert.equal(
      r.stderr,
      `Box mode: --worker-copies ${copies} is no folder of the host user's alone to change, outside PASEO_HOME and the data roots; nothing was started.\n`,
      what,
    );
    assert.equal(r.podmanArgs, null, what);
  }
});

test("starter: --box-homes, one of its data roots, reaches the daemon's half in the namespace", () => {
  const r = startWithEnv({}, undefined, (dir) => [
    "--root",
    join(dir, "box-homes"),
    "--box-homes",
    join(dir, "box-homes"),
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.podmanArgs);
  assert.match(after(r.podmanArgs, "--box-homes") ?? "", /\/box-homes$/);
  assert.equal(r.stderr, "");
});

test("starter: without --box-homes it refuses the start with its sentence, nothing started", () => {
  const dir = installDir("b109-starter-");
  const bin = join(dir, "bin");
  const sys = join(dir, "sys");
  mkdirSync(bin);
  mkdirSync(join(sys, "sys/kernel/security"), { recursive: true });
  mkdirSync(join(sys, "proc/sys/user"), { recursive: true });
  writeFileSync(join(sys, "sys/kernel/security/lsm"), GOOD.lsm ?? "");
  writeFileSync(join(sys, "proc/sys/user/max_user_namespaces"), "63000\n");
  const marker = join(dir, "podman-called");
  writeFileSync(join(bin, "setpriv"), `#!/bin/sh\necho "setpriv from util-linux ${GOOD.setprivVersion}"\n`);
  writeFileSync(join(bin, "podman"), `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(join(bin, "setpriv"), 0o755);
  chmodSync(join(bin, "podman"), 0o755);
  const r = spawnSync(
    STARTER,
    [
      "--home",
      join(dir, "home"),
      "--root",
      join(dir, "projects"),
      "--paseo",
      paseoInstall(dir),
      "--podman-socket",
      makeSocket(join(dir, "podman.sock")),
      "--worker-copies",
      join(dir, "terminal-worker"),
    ],
    { encoding: "utf8", env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, BOX_MODE_SYS_ROOT: sys } },
  );
  assert.equal(r.status, REFUSED, r.stderr);
  assert.equal(r.stderr, "Box mode needs --box-homes, one of the data roots (--root); nothing was started.\n");
  assert.equal(existsSync(marker), false);
});

for (const [what, args] of [
  ["that is no data root", (dir: string) => ["--box-homes", join(dir, "box-homes")]],
  [
    "that is the parent of a data root",
    (dir: string) => ["--root", join(dir, "a", "b"), "--box-homes", join(dir, "a")],
  ],
  [
    "given twice",
    (dir: string) => ["--root", join(dir, "x"), "--box-homes", join(dir, "x"), "--box-homes", join(dir, "x")],
  ],
] as const) {
  test(`starter: a --box-homes ${what} refuses the start with its sentence, nothing started`, () => {
    const r = startWithEnv({}, undefined, args);
    assert.equal(r.status, REFUSED);
    assert.match(
      r.stderr,
      /^Box mode: --box-homes \S+ (is not one of the data roots \(--root\)|is given more than once); nothing was started\.\n$/,
    );
    assert.equal(r.podmanArgs, null);
  });
}

for (const [what, args] of [
  ["Paseo's home itself", (dir: string) => ["--root", join(dir, "home"), "--box-homes", join(dir, "home")]],
  [
    "in Paseo's home",
    (dir: string) => ["--root", join(dir, "home", "boxes"), "--box-homes", join(dir, "home", "boxes")],
  ],
  ["above Paseo's home", (dir: string) => ["--root", dir, "--box-homes", dir]],
] as const) {
  test(`starter: a --box-homes that is ${what} refuses the start with its sentence, nothing started`, () => {
    const r = startWithEnv({}, undefined, args);
    assert.equal(r.status, REFUSED);
    assert.match(
      r.stderr,
      /^Box mode: --box-homes \S+ lies in or above PASEO_HOME \S+, which boxes never mount; nothing was started\.\n$/,
    );
    assert.equal(r.podmanArgs, null);
  });
}

for (const [what, args] of [
  [
    "holds another data root",
    (dir: string) => ["--root", join(dir, "h"), "--root", join(dir, "h", "p"), "--box-homes", join(dir, "h")],
  ],
  [
    "lies in another data root",
    (dir: string) => ["--root", join(dir, "projects", "h"), "--box-homes", join(dir, "projects", "h")],
  ],
] as const) {
  test(`starter: a --box-homes that ${what} refuses the start with its sentence, as a box home could be a project, nothing started`, () => {
    const r = startWithEnv({}, undefined, args);
    assert.equal(r.status, REFUSED);
    assert.match(r.stderr, /^Box mode: --box-homes \S+ lies in or above the data root \S+; nothing was started\.\n$/);
    assert.equal(r.podmanArgs, null);
  });
}

/** An own file (B76) in a fresh folder of the test user's: a file `own` with `mode`, its folder with `folderMode`. */
function ownFile(mode = 0o644, folderMode = 0o755): string {
  const dir = tempDir("b76-own-file-");
  chmodSync(dir, folderMode);
  const file = join(dir, "own");
  writeFileSync(file, "{}\n");
  chmodSync(file, mode);
  return file;
}

const OWN_OPTIONS = ["--box-containerfile", "--box-claude-settings", "--box-codex-requirements"] as const;

test("starter B76: the own Containerfile and agent rules, files no one but the host user can change, reach the daemon's half", () => {
  const files = OWN_OPTIONS.map(() => ownFile());
  const r = startWithEnv({}, undefined, () => OWN_OPTIONS.flatMap((option, i) => [option, files[i]!]));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.podmanArgs);
  OWN_OPTIONS.forEach((option, i) => assert.equal(after(r.podmanArgs!, option), files[i]));
  assert.equal(r.stderr, "");
});

for (const option of OWN_OPTIONS) {
  for (const [what, args, sentence] of [
    ["no absolute path", () => [option, "own"], "own is not an absolute path"],
    [
      "a link",
      () => {
        const file = ownFile();
        const link = join(dirname(file), "link");
        symlinkSync(file, link);
        return [option, link];
      },
      "\\S+/link is no file reached without links",
    ],
    ["missing", () => [option, join(dirname(ownFile()), "missing")], "\\S+/missing is no file reached without links"],
    [
      "writable by the group",
      () => [option, ownFile(0o664)],
      "\\S+/own is not root's or the host user's alone to change",
    ],
    [
      "in a folder others may write",
      () => [option, ownFile(0o644, 0o757)],
      "\\S+/own is not root's or the host user's alone to change",
    ],
    [
      "in PASEO_HOME",
      (dir: string) => {
        mkdirSync(join(dir, "home"), { recursive: true });
        writeFileSync(join(dir, "home", "own"), "{}\n");
        return [option, join(dir, "home", "own")];
      },
      "\\S+/home/own lies in PASEO_HOME or a data root, where boxes write",
    ],
    [
      "in a data root",
      (dir: string) => {
        mkdirSync(join(dir, "projects"), { recursive: true });
        writeFileSync(join(dir, "projects", "own"), "{}\n");
        return [option, join(dir, "projects", "own")];
      },
      "\\S+/projects/own lies in PASEO_HOME or a data root, where boxes write",
    ],
    [
      "in the box homes' folder",
      (dir: string) => {
        mkdirSync(join(dir, "box-homes"), { recursive: true });
        writeFileSync(join(dir, "box-homes", "own"), "{}\n");
        return [
          "--root",
          join(dir, "box-homes"),
          "--box-homes",
          join(dir, "box-homes"),
          option,
          join(dir, "box-homes", "own"),
        ];
      },
      "\\S+/box-homes/own lies in PASEO_HOME or a data root, where boxes write",
    ],
  ] as const) {
    test(`starter B76: a ${option} that is ${what} refuses the start with exit 78 and its sentence, nothing started`, () => {
      const r = startWithEnv({}, undefined, args as (dir: string) => string[]);
      assert.equal(r.status, REFUSED);
      assert.match(r.stderr, new RegExp(`^Box mode: ${option} ${sentence}; nothing was started\\.$`, "m"));
      assert.equal(r.podmanArgs, null);
    });
  }
  test(`starter B76: ${option} given twice refuses the start, nothing started`, () => {
    const r = startWithEnv({}, undefined, () => [option, ownFile(), option, ownFile()]);
    assert.equal(r.status, REFUSED);
    assert.match(r.stderr, new RegExp(`^Box mode: ${option} is given more than once; nothing was started\\.$`, "m"));
    assert.equal(r.podmanArgs, null);
  });
}

/** The admin's folder of rules per box (B95) in a fresh folder of the test user's, with a subfolder `web`. */
function rulesFolder(mode = 0o755, folderMode = 0o755): string {
  const dir = tempDir("b95-rules-");
  chmodSync(dir, folderMode);
  const rules = join(dir, "rules");
  mkdirSync(join(rules, "web", "hooks"), { recursive: true });
  writeFileSync(join(rules, "web", "CLAUDE.md"), "# Role\n", { mode: 0o644 });
  chmodSync(rules, mode);
  return rules;
}

test("starter B95: --box-project-rules, a folder no one but the host user can change, reaches the daemon's half", () => {
  const rules = rulesFolder();
  const r = startWithEnv({}, undefined, () => ["--box-project-rules", rules]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(after(r.podmanArgs!, "--box-project-rules"), rules);
  assert.equal(r.stderr, "");
});

for (const [what, args, sentence] of [
  ["no absolute path", () => ["rules"], "rules is not an absolute path"],
  [
    "a link",
    () => {
      const rules = rulesFolder();
      symlinkSync(rules, join(dirname(rules), "link"));
      return [join(dirname(rules), "link")];
    },
    "\\S+/link is no folder reached without links",
  ],
  ["writable by the group", () => [rulesFolder(0o775)], "\\S+/rules is not root's or the host user's alone to change"],
  [
    "holding a folder the host user cannot read",
    () => {
      const rules = rulesFolder();
      chmodSync(join(rules, "web"), 0o311);
      return [rules];
    },
    "\\S+/rules cannot be read whole by the host user",
  ],
  [
    "sticky and writable by others",
    () => [rulesFolder(0o1777)],
    "\\S+/rules is not root's or the host user's alone to change",
  ],
  [
    "in a folder others may write",
    () => [rulesFolder(0o755, 0o757)],
    "\\S+/rules is not root's or the host user's alone to change",
  ],
  [
    "holding a file the group may write",
    () => {
      const rules = rulesFolder();
      chmodSync(join(rules, "web", "CLAUDE.md"), 0o664);
      return [rules];
    },
    "\\S+/rules holds what is no file or folder, or what is not root's or the host user's alone to change",
  ],
  [
    "holding a link",
    () => {
      const rules = rulesFolder();
      symlinkSync("/etc/passwd", join(rules, "web", "hooks", "passwd"));
      return [rules];
    },
    "\\S+/rules holds what is no file or folder, or what is not root's or the host user's alone to change",
  ],
  [
    "in PASEO_HOME",
    (dir: string) => {
      mkdirSync(join(dir, "home", "rules"), { recursive: true });
      return [join(dir, "home", "rules")];
    },
    "\\S+/home/rules lies in PASEO_HOME or a data root, where boxes write",
  ],
  [
    "a data root",
    (dir: string) => {
      mkdirSync(join(dir, "projects"), { recursive: true });
      return [join(dir, "projects")];
    },
    "\\S+/projects lies in PASEO_HOME or a data root, where boxes write",
  ],
  [
    "in the box homes' folder",
    (dir: string) => {
      mkdirSync(join(dir, "box-homes", "rules"), { recursive: true });
      return [join(dir, "box-homes", "rules"), "--root", join(dir, "box-homes"), "--box-homes", join(dir, "box-homes")];
    },
    "\\S+/box-homes/rules lies in PASEO_HOME or a data root, where boxes write",
  ],
] as const) {
  test(`starter B95: a --box-project-rules that is ${what} refuses the start with exit 78 and its sentence, nothing started`, () => {
    const r = startWithEnv({}, undefined, (dir: string) => {
      const [path, ...rest] = (args as (dir: string) => string[])(dir);
      return ["--box-project-rules", path!, ...rest];
    });
    assert.equal(r.status, REFUSED);
    assert.match(r.stderr, new RegExp(`^Box mode: --box-project-rules ${sentence}; nothing was started\\.$`, "m"));
    assert.equal(r.podmanArgs, null);
  });
}
