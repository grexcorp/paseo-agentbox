// scripts/worktree.sh, the command that gives a parallel session its own worktree (AGENTS.md, "Parallel sessions"):
// run in a copy of this repository whose origin is a local bare repository, with a stand-in for the lock and for
// `npm run setup`, so it runs without network and without installing anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "worktree.sh");

/** This process's environment without git's own variables (a hook or a worktree could set them) and with an author. */
function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return {
    ...env,
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}

function run(cmd: string, args: string[], cwd: string): SpawnSyncReturns<string> {
  return spawnSync(cmd, args, { cwd, encoding: "utf8", env: gitEnv() });
}

function git(cwd: string, ...args: string[]): string {
  const result = run("git", args, cwd);
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A project folder cloned from a bare origin whose main holds the script, a lock that only runs its command, and
 * a `setup` script `setup` (shell); the folder is on main. Returns the project folder. */
function project(setup: string): string {
  const root = mkdtempSync(join(tmpdir(), "worktree-script-"));
  const seed = join(root, "seed");
  mkdirSync(join(seed, "scripts"), { recursive: true });
  copyFileSync(SCRIPT, join(seed, "scripts", "worktree.sh"));
  writeFileSync(join(seed, "scripts", "locked.sh"), '#!/bin/bash\nexec "$@"\n', { mode: 0o755 });
  writeFileSync(join(seed, "package.json"), JSON.stringify({ name: "fixture", scripts: { setup } }));
  writeFileSync(join(seed, ".gitignore"), "tmp/\n");
  git(seed, "init", "-q", "-b", "main");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "seed");
  git(root, "clone", "-q", "--bare", seed, "origin.git");
  git(root, "clone", "-q", join(root, "origin.git"), "project");
  const folder = join(root, "project");
  // A clone sets origin/HEAD; the project folder of this repository has none, so the fixture has none either.
  git(folder, "remote", "set-head", "origin", "--delete");
  return folder;
}

function worktree(folder: string, name: string): SpawnSyncReturns<string> {
  return run(join(folder, "scripts", "worktree.sh"), [name], folder);
}

function branches(folder: string): string[] {
  return git(folder, "branch", "--format=%(refname:short)").split("\n");
}

test("the command makes tmp/wt-<name> on a new branch <name> from origin/main, installs there, sets origin/HEAD and prints the path", () => {
  const folder = project("touch installed");
  const result = worktree(folder, "r01-try");
  assert.equal(result.status, 0, result.stderr);
  const path = join(folder, "tmp", "wt-r01-try");
  assert.equal(result.stdout.trim().split("\n").at(-1), path);
  assert.equal(git(path, "branch", "--show-current"), "r01-try");
  assert.equal(git(path, "rev-parse", "HEAD"), git(folder, "rev-parse", "origin/main"));
  assert.ok(existsSync(join(path, "installed")), "setup ran in the new worktree");
  assert.equal(git(folder, "symbolic-ref", "refs/remotes/origin/HEAD"), "refs/remotes/origin/main");
  assert.equal(git(folder, "branch", "--show-current"), "main", "the project folder stays on main");
  rmSync(join(folder, ".."), { recursive: true, force: true });
});

test("a second run with the same name says so and leaves the first worktree and its branch as they were", () => {
  const folder = project("touch installed");
  assert.equal(worktree(folder, "same").status, 0);
  const path = join(folder, "tmp", "wt-same");
  writeFileSync(join(path, "work"), "unsaved");
  const again = worktree(folder, "same");
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /already exists/);
  assert.ok(existsSync(join(path, "work")));
  assert.equal(git(path, "branch", "--show-current"), "same");
  rmSync(join(folder, ".."), { recursive: true, force: true });
});

test("a name whose branch exists without a worktree is refused with nothing changed", () => {
  const folder = project("touch installed");
  git(folder, "branch", "taken");
  const result = worktree(folder, "taken");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /branch taken already exists/);
  assert.equal(existsSync(join(folder, "tmp", "wt-taken")), false);
  rmSync(join(folder, ".."), { recursive: true, force: true });
});

test("when another session takes the same name during the fetch, its worktree and branch are left alone", () => {
  const folder = project("touch installed");
  // The fetch runs this upload-pack, which first makes the other session's worktree under the same name.
  const racer = `git -C '${folder}' worktree add -q -b racer '${join(folder, "tmp", "wt-racer")}' main`;
  git(folder, "config", "remote.origin.uploadpack", `${racer} && git-upload-pack`);
  const result = worktree(folder, "racer");
  assert.notEqual(result.status, 0);
  assert.equal(git(join(folder, "tmp", "wt-racer"), "branch", "--show-current"), "racer");
  rmSync(join(folder, ".."), { recursive: true, force: true });
});

test("a failed install takes the worktree and its branch back", () => {
  const folder = project("exit 7");
  const result = worktree(folder, "broken");
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(join(folder, "tmp", "wt-broken")), false);
  assert.deepEqual(branches(folder), ["main"]);
  assert.equal(git(folder, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
  rmSync(join(folder, ".."), { recursive: true, force: true });
});

test("a name that is not a plain branch name is refused before anything is made", () => {
  const folder = project("touch installed");
  for (const name of ["", "../escape", "a/b", "-x", "Upper"]) {
    const result = worktree(folder, name);
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, /usage|name/, name);
  }
  assert.deepEqual(branches(folder), ["main"]);
  assert.equal(existsSync(join(folder, "tmp")), false);
  rmSync(join(folder, ".."), { recursive: true, force: true });
});
