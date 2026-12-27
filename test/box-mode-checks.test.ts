// box-mode/checks.sh, the checks box mode's shell scripts read with `.`: each function setup.sh and the starters take
// from it, run alone in a temporary folder with stand-ins (setpriv, stat) first on PATH, without Podman. The scripts
// that use them: test/box-mode-setup.test.ts, test/box-mode-starter.test.ts, test/box-mode-cli.test.ts.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "./temp-dir";

const BOX_MODE = join(import.meta.dirname, "..", "box-mode");
const CHECKS = join(BOX_MODE, "checks.sh");

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = tempDir("box-mode-checks-");
  dirs.push(dir);
  return dir;
}

/** Writes an executable stand-in `name` into `dir` that runs `body` (sh). */
function standIn(dir: string, name: string, body: string): void {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

/** Runs `script` in sh after reading checks.sh, with `args` as $1...; `bin` (stand-ins) goes first on PATH. */
function run(script: string, args: string[] = [], options: { bin?: string; env?: Record<string, string> } = {}) {
  const PATH = options.bin ? `${options.bin}:${process.env.PATH}` : process.env.PATH!;
  const r = spawnSync("sh", ["-c", `. '${CHECKS}'\n${script}`, "sh", ...args], {
    encoding: "utf8",
    env: { PATH, ...options.env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("checks.sh: refuse prints its one sentence on stderr and ends the script with 78", () => {
  const r = run('refuse "Box mode needs this; nothing was done."\necho after');
  assert.deepEqual(r, { code: 78, stdout: "", stderr: "Box mode needs this; nothing was done.\n" });
});

test("checks.sh: folder_without_links takes a real folder only, no link to one, none below a link, no file", () => {
  const dir = folder();
  mkdirSync(join(dir, "real", "inner"), { recursive: true });
  symlinkSync(join(dir, "real"), join(dir, "link"));
  writeFileSync(join(dir, "file"), "");
  const holds = (path: string) => run('folder_without_links "$1"', [path]).code === 0;
  assert.equal(holds(join(dir, "real")), true);
  assert.equal(holds(join(dir, "real", "inner")), true);
  assert.equal(holds(join(dir, "link")), false, "a link to a folder");
  assert.equal(holds(join(dir, "link", "inner")), false, "a folder reached through a link");
  assert.equal(holds(join(dir, "file")), false, "a file");
  assert.equal(holds(join(dir, "missing")), false, "nothing");
  assert.equal(holds(`${dir}/real/../real`), false, "a path that is not the folder's own");
});

test("checks.sh: owner_of names the owner and whether it is the host user, one outside the namespace, or a box", () => {
  const dir = folder();
  const owner = (bin?: string) =>
    run('owner_of "$1"; echo "$owner $owner_uid $owner_gid $owner_kind"', [dir], { bin }).stdout.trim();
  const uid = process.getuid!();
  const gid = process.getgid!();
  // The tests run as an ordinary user, never root: their own folder is a box's as the namespace sees it.
  assert.equal(owner(), `${uid}:${gid} ${uid} ${gid} ${uid === 0 || gid === 0 ? "host" : "box"}`);
  const asStat = (answer: string) => {
    const bin = folder();
    standIn(bin, "stat", `echo '${answer}'`);
    return owner(bin);
  };
  assert.equal(asStat("0:1000"), "0:1000 0 1000 host");
  assert.equal(asStat("1000:0"), "1000:0 1000 0 host");
  const overflow = spawnSync("cat", ["/proc/sys/kernel/overflowuid"], { encoding: "utf8" }).stdout.trim();
  assert.equal(asStat(`${overflow}:${overflow}`), `${overflow}:${overflow} ${overflow} ${overflow} outside`);
  assert.equal(asStat("100999:100999"), "100999:100999 100999 100999 box");
});

test("checks.sh: alone_to_change holds for a file or folder only root and the host user can change, or a sticky folder", () => {
  const dir = folder();
  const at = (name: string, mode: number, isFolder = false) => {
    const path = join(dir, name);
    if (isFolder) mkdirSync(path);
    else writeFileSync(path, "");
    chmodSync(path, mode);
    return run('alone_to_change "$1"', [path]).code === 0;
  };
  assert.equal(at("own", 0o644), true);
  assert.equal(at("group-writes", 0o664), false);
  assert.equal(at("others-write", 0o646), false);
  assert.equal(at("own-folder", 0o755, true), true);
  assert.equal(at("open-folder", 0o777, true), false);
  assert.equal(at("sticky-folder", 0o1777, true), true);
  assert.equal(at("sticky-file", 0o1666), false, "a sticky bit counts only on a folder");
  assert.equal(run('alone_to_change "$1"', ["/"]).code, 0, "root's own folder");
  const other = folder();
  standIn(other, "stat", "echo '4242 644'");
  assert.equal(run('alone_to_change "$1"', [join(dir, "own")], { bin: other }).code, 1, "another user's file");
});

/** A /sys and /proc for kernel_ready (BOX_MODE_SYS_ROOT) and a setpriv stand-in with `version`, `refer` and `filter` (0: has). */
function kernel(options: { version?: string; lsm?: string; userns?: string; refer?: number; filter?: number } = {}) {
  const root = folder();
  mkdirSync(join(root, "sys", "kernel", "security"), { recursive: true });
  mkdirSync(join(root, "proc", "sys", "user"), { recursive: true });
  writeFileSync(join(root, "sys", "kernel", "security", "lsm"), options.lsm ?? "capability,landlock,yama");
  writeFileSync(join(root, "proc", "sys", "user", "max_user_namespaces"), options.userns ?? "63000");
  const bin = folder();
  standIn(
    bin,
    "setpriv",
    `case "$1" in
  --version) echo 'setpriv from util-linux ${options.version ?? "2.41.1"}' ;;
  --landlock-access) exit ${options.refer ?? 0} ;;
  --no-new-privs) [ -f "$3" ] || exit 9; exit ${options.filter ?? 0} ;;
esac`,
  );
  return run(`here='${dirname(CHECKS)}'; kernel_ready "nothing was done"`, [], {
    bin,
    env: { BOX_MODE_SYS_ROOT: root },
  });
}

test("checks.sh: kernel_ready passes when setpriv, Landlock with refer, the seccomp filter and user namespaces are there, and names what is missing otherwise", () => {
  assert.deepEqual(kernel(), { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(kernel({ version: "2.41" }), { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(kernel({ version: "3.0" }), { code: 0, stdout: "", stderr: "" });
  const refused = (r: ReturnType<typeof kernel>) => {
    assert.equal(r.code, 78, r.stderr);
    return r.stderr;
  };
  assert.equal(
    refused(kernel({ version: "2.40.4" })),
    "Box mode needs setpriv from util-linux 2.41 or later (found 2.40.4); nothing was done.\n",
  );
  assert.equal(
    refused(kernel({ filter: 1 })),
    "Box mode needs a kernel and a setpriv (util-linux 2.41 or later) that load a seccomp filter, on x86_64 or arm64; nothing was done.\n",
  );
  assert.match(refused(kernel({ version: "unknown" })), /\(found none\); nothing was done\.\n$/);
  assert.equal(
    refused(kernel({ lsm: "capability,yama" })),
    "Box mode needs Landlock in the kernel (not in /sys/kernel/security/lsm); nothing was done.\n",
  );
  assert.equal(
    refused(kernel({ lsm: "landlocked" })),
    "Box mode needs Landlock in the kernel (not in /sys/kernel/security/lsm); nothing was done.\n",
  );
  assert.equal(
    refused(kernel({ refer: 1 })),
    "Box mode needs Landlock ABI 2 or later (Linux 5.19); nothing was done.\n",
  );
  for (const userns of ["0", "", "x1"]) {
    assert.equal(
      refused(kernel({ userns })),
      "Box mode needs user namespaces (user.max_user_namespaces is 0); nothing was done.\n",
    );
  }
});

test("checks.sh: preview_base_answer asks the plugin's rule for a base, and says nothing when the check cannot run", () => {
  const answer = (base: string, node = process.execPath) =>
    run('preview_base_answer "$1" "$2" "$3"', [BOX_MODE, node, base]);
  assert.deepEqual(answer("https://preview.example.com"), { code: 0, stdout: "taken\n", stderr: "" });
  assert.deepEqual(answer("https://preview.example.com:8443"), { code: 0, stdout: "refused\n", stderr: "" });
  assert.equal(answer("https://preview.example.com", "/bin/false").stdout, "");
  assert.equal(run('preview_base_answer "$1" "$2" "$3"', [folder(), process.execPath, "https://a.example"]).stdout, "");
  assert.match(run('printf "%s" "$PREVIEW_BASE_REFUSED"').stdout, /^--preview-base is no http or https address/);
});

test("checks.sh: box_daemon_path puts box mode's bin/ first, then node's and paseo's folders, then the system's", () => {
  const r = run('box_daemon_path "$1" "$2" "$3"', ["/opt/box mode", "/opt/node/bin/node", "/opt/npm/bin/paseo"]);
  assert.deepEqual(r, { code: 0, stdout: "/opt/box mode/bin:/opt/node/bin:/opt/npm/bin:/usr/bin:/bin\n", stderr: "" });
});

/** Two homes with a Git configuration each, and a setpriv that notes its options in `calls` and runs the rest. */
function twoHomes(options: { host?: string; daemon?: string; setpriv?: string } = {}) {
  const dir = folder();
  const bin = join(dir, "bin");
  const host = join(dir, "host");
  const paseoHome = join(dir, "paseo");
  for (const each of [bin, host, paseoHome]) mkdirSync(each);
  const calls = join(dir, "calls");
  standIn(
    bin,
    "setpriv",
    options.setpriv ??
      `while [ "$1" != /usr/bin/env ]; do printf '%s ' "$1" >> '${calls}'; shift; done; echo >> '${calls}'; exec "$@"`,
  );
  if (options.host !== undefined) writeFileSync(join(host, ".gitconfig"), options.host);
  if (options.daemon !== undefined) writeFileSync(join(paseoHome, ".gitconfig"), options.daemon);
  const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  return {
    calls,
    paseoHome,
    hostFile: join(host, ".gitconfig"),
    file: join(paseoHome, ".gitconfig"),
    hand: () =>
      run('set -eu\nhand_git_identity "$@"\necho on', [git, "1001", "1001", paseoHome], { bin, env: { HOME: host } }),
    daemonHas: (key: string) =>
      spawnSync(git, ["config", "--global", "--get-all", key], {
        encoding: "utf8",
        env: { HOME: paseoHome, PATH: process.env.PATH },
      }).stdout,
  };
}

test("checks.sh B164: hand_git_identity gives the daemon's user the host user's Git name and e-mail, written as that user, and nothing else of either file changes", () => {
  const w = twoHomes({
    host: '[user]\n\tname = Jörg \\"the\\" Exämple\n\temail = -a@example.com\n\tsigningkey = K\n[alias]\n\tx = !true\n',
    daemon: "[user]\n\tname = Old\n\tname = Older\n[core]\n\teditor = vi\n",
  });
  assert.deepEqual(w.hand(), { code: 0, stdout: "on\n", stderr: "" });
  assert.equal(w.daemonHas("user.name"), 'Jörg "the" Exämple\n');
  assert.equal(w.daemonHas("user.email"), "-a@example.com\n");
  assert.equal(w.daemonHas("core.editor"), "vi\n");
  assert.equal(w.daemonHas("user.signingkey") + w.daemonHas("alias.x"), "");
  const asBoxUser = "--reuid 1001 --regid 1001 --clear-groups --no-new-privs \n";
  assert.equal(readFileSync(w.calls, "utf8"), asBoxUser + asBoxUser);
});

test("checks.sh B164: a host value that is not set, empty or holds a control character leaves the daemon's as it is", () => {
  const daemon = "[user]\n\tname = Kept\n\temail = kept@example.com\n";
  for (const host of [
    undefined,
    "",
    '[user]\n\tname =\n\temail = ""\n',
    '[user]\n\tname = "a\\nb"\n\temail = "a\\tb"\n',
    '[user]\n\tname = "a\\n"\n\temail = "a@example.com\\n\\n"\n',
  ]) {
    const w = twoHomes({ daemon, ...(host === undefined ? {} : { host }) });
    assert.deepEqual(w.hand(), { code: 0, stdout: "on\n", stderr: "" }, host);
    assert.equal(readFileSync(w.file, "utf8"), daemon, host);
  }
});

test("checks.sh B164: a Git identity that cannot be read or written is one sentence a key, without the value, and the start goes on", () => {
  const unread = twoHomes({ host: "[user\n" });
  assert.deepEqual(unread.hand(), {
    code: 0,
    stdout: "on\n",
    stderr:
      "Box mode could not read the host user's Git user.name; the daemon keeps its own.\n" +
      "Box mode could not read the host user's Git user.email; the daemon keeps its own.\n",
  });
  const unwritten = twoHomes({ host: "[user]\n\tname = Secret Name\n", setpriv: "echo Secret Name >&2; exit 1" });
  assert.deepEqual(unwritten.hand(), {
    code: 0,
    stdout: "on\n",
    stderr: "Box mode could not write the Git user.name for the daemon; the daemon keeps its own.\n",
  });
});
