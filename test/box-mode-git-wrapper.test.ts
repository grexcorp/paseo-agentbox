// box-mode/bin/git, the git wrapper of box mode, with stand-ins for setpriv and git, so it runs on any machine. What it
// closes under a real Landlock, with the real daemon in a real box: test/box-mode/git.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WRAPPER = join(import.meta.dirname, "..", "box-mode", "bin", "git");

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** The arguments setpriv was called with, one per line; undefined when it was not called. */
  setpriv: string[] | undefined;
  gitRan: boolean;
  /** GIT_ALLOW_PROTOCOL as setpriv got it ("unset" when it was not set). */
  allowProtocol: string | undefined;
}

/**
 * Runs the wrapper with `args`. The stand-in setpriv records its arguments and, like setpriv on a kernel without
 * Landlock, fails without running anything when `landlock` is false; with it, it runs the stand-in git.
 */
function run(args: string[], { landlock = true, env = {} as Record<string, string | undefined> } = {}): Run {
  const dir = mkdtempSync(join(tmpdir(), "pn02-wrapper-"));
  const setprivArgs = join(dir, "setpriv-args");
  const gitMarker = join(dir, "git-ran");
  const allowProtocol = join(dir, "allow-protocol");
  const setpriv = join(dir, "setpriv");
  const git = join(dir, "git");
  writeFileSync(
    setpriv,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${setprivArgs}'\n` +
      `printf '%s' "\${GIT_ALLOW_PROTOCOL-unset}" > '${allowProtocol}'\n` +
      (landlock
        ? `while [ "$1" != -- ]; do shift; done; shift; exec "$@"\n`
        : `echo 'setpriv: landlock_create_ruleset failed: Function not implemented' >&2; exit 1\n`),
  );
  writeFileSync(git, `#!/bin/sh\ntouch '${gitMarker}'\n`);
  chmodSync(setpriv, 0o755);
  chmodSync(git, 0o755);
  const base: Record<string, string | undefined> = {
    PATH: "/usr/bin:/bin",
    BOX_MODE_SETPRIV: setpriv,
    BOX_MODE_GIT: git,
    BOX_MODE_GIT_SELF: "/usr/lib/git-core/git",
    BOX_MODE_GIT_LOADER: "/lib64/ld-linux-x86-64.so.2",
    BOX_MODE_GIT_ROOTS: "/data/projects\n/data/worktrees\n",
  };
  const merged = { ...base, ...env };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  const r = spawnSync(WRAPPER, args, { encoding: "utf8", env: merged as NodeJS.ProcessEnv });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    setpriv: existsSync(setprivArgs) ? readFileSync(setprivArgs, "utf8").split("\n").slice(0, -1) : undefined,
    gitRan: existsSync(gitMarker),
    allowProtocol: existsSync(allowProtocol) ? readFileSync(allowProtocol, "utf8") : undefined,
  };
}

test("git wrapper: git runs only under setpriv, with execute and write fixed by the starter, hooks off and no transport", () => {
  const r = run(["-c", "core.quotepath=false", "status", "--porcelain"], { env: { GIT_ALLOW_PROTOCOL: "git:https" } });
  // Empty: git allows no transport at all, whatever the repository's config says (protocol.<name>.allow).
  assert.equal(r.allowProtocol, "");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.gitRan, true);
  assert.ok(r.setpriv);
  const write =
    "write-file,remove-dir,remove-file,make-char,make-dir,make-reg,make-sock,make-fifo,make-block,make-sym,refer";
  const git = r.setpriv[r.setpriv.indexOf("--") + 1];
  assert.deepEqual(r.setpriv, [
    "--no-new-privs",
    "--landlock-access",
    `fs:execute,${write}`,
    "--landlock-rule",
    `path-beneath:execute:${git}`,
    "--landlock-rule",
    "path-beneath:execute:/usr/lib/git-core/git",
    "--landlock-rule",
    "path-beneath:write-file:/dev/null",
    "--landlock-rule",
    "path-beneath:execute:/lib64/ld-linux-x86-64.so.2",
    "--landlock-rule",
    `path-beneath:${write}:/data/worktrees`,
    "--landlock-rule",
    `path-beneath:${write}:/data/projects`,
    "--",
    git,
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.quotepath=false",
    "status",
    "--porcelain",
  ]);
});

test("git wrapper: without Landlock at run time setpriv fails and git does not run", () => {
  const r = run(["status"], { landlock: false });
  assert.notEqual(r.status, 0);
  assert.equal(r.gitRan, false);
  assert.match(r.stderr, /landlock/);
});

test("git wrapper: without what the starter sets it runs nothing", () => {
  for (const key of ["BOX_MODE_SETPRIV", "BOX_MODE_GIT", "BOX_MODE_GIT_SELF", "BOX_MODE_GIT_ROOTS"]) {
    const r = run(["status"], { env: { [key]: undefined } });
    assert.equal(r.status, 126, key);
    assert.match(r.stderr, /^git \(box mode\): the starter did not set the sandbox up; nothing was run\.$/m);
    assert.equal(r.setpriv, undefined, key);
    assert.equal(r.gitRan, false, key);
  }
  const relative = run(["status"], { env: { BOX_MODE_GIT_ROOTS: "/data/projects\nrelative\n" } });
  assert.equal(relative.status, 126);
  assert.equal(relative.gitRan, false);
});

test("git wrapper: Paseo's background fetch is answered as nothing new without running git", () => {
  const r = run([
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
    "-c",
    "fetch.writeCommitGraph=false",
    "fetch",
    "--dry-run",
    "--porcelain",
    "--prune",
    "--no-recurse-submodules",
    "origin",
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.setpriv, undefined);
  assert.equal(r.gitRan, false);
});

test("git wrapper: any other fetch, pull or push goes to git under the sandbox", () => {
  for (const args of [
    ["fetch", "origin"],
    ["fetch", "--dry-run", "origin"],
    ["fetch", "origin", "--dry-run", "--porcelain"],
    ["-C", "/data/projects/p", "fetch", "--dry-run", "--porcelain", "origin"],
    ["pull"],
    ["push", "origin", "main"],
  ]) {
    const r = run(args);
    assert.ok(r.setpriv, args.join(" "));
    assert.equal(r.gitRan, true, args.join(" "));
  }
});
