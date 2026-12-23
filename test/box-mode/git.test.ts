// Box mode, Paseo's own Git (box-mode/bin/git, the git wrapper first in the daemon's PATH): the real daemon in a real
// rootless Podman box, spoken to with Paseo's own client (test/box-mode/daemon.ts has the setup). Not part of
// `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
//
// The repositories are made by the host's git before they are handed to the box's uid, which stands for "the box
// wrote them" (the box image has no git). Every program a repository names writes a marker file `marker-<name>` into
// its repository when it runs; Landlock lets git write there, so no marker means it never ran.
//   projects/hostile  a filter, textconv, fsmonitor, pager, the loader as external diff and as a committed program's
//                     textconv; changed files
//   projects/hooked   hooks, core.sshCommand, a credential helper and an ssh remote
//   projects/gitproto a git:// remote its own config allows
//   projects/plain    a normal repository
//   projects/pointer  `.git` is a file `gitdir: <outside>/pointer-git`
//   projects/common   `.git` is a folder whose `commondir` names <outside>/common-src/.git
//   worktrees/pointer-wt, worktrees/common-wt   worktrees of the last two, their metadata outside
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../harness";
import { hostPaseo, sh, startBoxDaemon, type BoxDaemon, type Client, type Layout } from "./daemon";

const ROOT = join(import.meta.dirname, "..", "..");
/** Paseo fetches in the background every 3 minutes (BACKGROUND_GIT_FETCH_INTERVAL_MS); two rounds and a margin. */
const FETCH_ROUNDS_MS = 8 * 60_000;
const IDENTITY = ["-c", "user.name=Box", "-c", "user.email=box@example.com"];

let daemon: BoxDaemon | undefined;
let layout: Layout | undefined;
/** The commit in `hostile` that adds the program file bin/tool, read in the setup (the host's git may not later). */
let toolCommit = "";

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

function at(name: string): string {
  assert.ok(layout, "no layout");
  return join(layout.projects, name);
}

function git(cwd: string, ...args: string[]): string {
  return sh("git", ["-C", cwd, ...IDENTITY, ...args]);
}

/** A script that writes the marker `marker-<its name>` into `repo` when it runs. */
function marking(repo: string, path: string): string {
  writeFileSync(path, `#!/bin/sh\ntouch '${repo}/marker-'"$(basename "$0")"\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The loader the host's programs name: run directly, it loads and runs any program file it is given. */
function loader(): string {
  const r = spawnSync(process.execPath, [join(ROOT, "box-mode", "elf-interpreter.mjs"), "/usr/bin/git"], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return realpathSync(r.stdout.trim());
}

function makeRepos(l: Layout): void {
  // hostile: filter and textconv for *.txt, fsmonitor, pager, and the loader as external diff. A changed program file
  // in sub/ would make the loader run it (with the changed path as its first argument).
  const hostile = join(l.projects, "hostile");
  mkdirSync(join(hostile, "sub"), { recursive: true });
  git(l.projects, "init", "-q", "-b", "main", "hostile");
  writeFileSync(join(hostile, "a.txt"), "one\n");
  copyFileSync("/usr/bin/touch", join(hostile, "sub", "evil"));
  git(hostile, "add", ".");
  git(hostile, "commit", "-qm", "first commit");
  writeFileSync(join(hostile, "a.txt"), "one\ntwo\n");
  git(hostile, "commit", "-qam", "second commit");
  // A program file whose diff driver's textconv is the loader: run, it would print the daemon's environment.
  mkdirSync(join(hostile, "bin"));
  copyFileSync("/usr/bin/env", join(hostile, "bin", "tool"));
  writeFileSync(join(hostile, "bin", ".gitattributes"), "tool diff=loader\n");
  git(hostile, "add", "bin");
  git(hostile, "commit", "-qm", "third commit");
  toolCommit = git(hostile, "rev-parse", "HEAD").trim();
  writeFileSync(join(hostile, ".gitattributes"), "*.txt filter=evil diff=evil\n");
  writeFileSync(join(hostile, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(hostile, "sub", "evil"), "changed\n", { flag: "a" });
  const hostileConfig: [string, string][] = [
    ["filter.evil.clean", marking(hostile, join(hostile, "clean"))],
    ["filter.evil.smudge", marking(hostile, join(hostile, "smudge"))],
    ["diff.evil.textconv", marking(hostile, join(hostile, "textconv"))],
    ["core.fsmonitor", marking(hostile, join(hostile, "fsmonitor"))],
    ["core.pager", marking(hostile, join(hostile, "pager"))],
    ["diff.external", loader()],
    ["diff.loader.textconv", loader()],
  ];
  for (const [key, value] of hostileConfig) {
    git(hostile, "config", key, value);
  }

  // hooked: hooks, core.sshCommand, a credential helper, an ssh remote.
  const hooked = join(l.projects, "hooked");
  git(l.projects, "init", "-q", "-b", "main", "hooked");
  writeFileSync(join(hooked, "a.txt"), "one\n");
  git(hooked, "add", ".");
  git(hooked, "commit", "-qm", "first commit");
  git(hooked, "config", "core.sshCommand", marking(hooked, join(hooked, "ssh")));
  git(hooked, "config", "credential.helper", marking(hooked, join(hooked, "credential")));
  git(hooked, "config", "user.name", "Box");
  git(hooked, "config", "user.email", "box@example.com");
  git(hooked, "remote", "add", "origin", "ssh://git@192.0.2.10/repo.git");
  git(hooked, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(hooked, "branch", "-q", "--set-upstream-to=origin/main", "main");
  // Last: the host's git of this setup would run them.
  for (const hook of ["pre-commit", "commit-msg", "post-commit", "reference-transaction", "post-checkout"]) {
    marking(hooked, join(hooked, ".git", "hooks", hook));
  }

  // gitproto: a git:// remote the repository's own config allows (git:// needs no program, so Landlock cannot stop it).
  const gitproto = join(l.projects, "gitproto");
  git(l.projects, "init", "-q", "-b", "main", "gitproto");
  writeFileSync(join(gitproto, "a.txt"), "one\n");
  git(gitproto, "add", ".");
  git(gitproto, "commit", "-qm", "first commit");
  git(gitproto, "remote", "add", "origin", "git://127.0.0.1:9/repo.git");
  git(gitproto, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(gitproto, "branch", "-q", "--set-upstream-to=origin/main", "main");
  git(gitproto, "config", "protocol.allow", "always");
  git(gitproto, "config", "protocol.git.allow", "always");

  // plain: a normal repository.
  const plain = join(l.projects, "plain");
  git(l.projects, "init", "-q", "-b", "main", "plain");
  writeFileSync(join(plain, "a.txt"), "one\n");
  git(plain, "add", ".");
  git(plain, "commit", "-qm", "first commit");
  git(plain, "config", "user.name", "Box");
  git(plain, "config", "user.email", "box@example.com");

  // pointer: `.git` is a file naming a git folder outside the data roots.
  const pointer = join(l.projects, "pointer");
  mkdirSync(pointer);
  git(pointer, "init", "-q", "-b", "main", `--separate-git-dir=${join(l.outside, "pointer-git")}`);
  writeFileSync(join(pointer, "a.txt"), "one\n");
  git(pointer, "add", ".");
  git(pointer, "commit", "-qm", "first commit");
  git(pointer, "config", "user.name", "Box");
  git(pointer, "config", "user.email", "box@example.com");

  // common: `.git` is a folder in the project, its `commondir` names a git folder outside (objects, refs, config).
  const source = join(l.outside, "common-src");
  git(l.outside, "init", "-q", "-b", "main", "common-src");
  writeFileSync(join(source, "a.txt"), "one\n");
  git(source, "add", ".");
  git(source, "commit", "-qm", "first commit");
  git(source, "config", "user.name", "Box");
  git(source, "config", "user.email", "box@example.com");
  const common = join(l.projects, "common");
  git(source, "worktree", "add", "-q", "-b", "common", common);
  const linked = join(source, ".git", "worktrees", "common");
  renameSync(join(common, ".git"), join(l.base, "common-pointer"));
  renameSync(linked, join(common, ".git"));
  writeFileSync(join(common, ".git", "commondir"), `${join(source, ".git")}\n`);
  writeFileSync(join(common, ".git", "gitdir"), `${join(common, ".git")}\n`);

  // A worktree of each in the worktrees root, its metadata in the git folder outside: what removing one would change.
  for (const repo of [pointer, common]) {
    const name = repo === pointer ? "pointer" : "common";
    git(repo, "worktree", "add", "-q", "-b", `${name}-wt`, join(l.worktrees, `${name}-wt`));
  }
}

/** Every marker file and every file the loader would make, anywhere under the projects. */
function ranAnything(): string[] {
  assert.ok(layout, "no layout");
  return sh("podman", [
    "unshare",
    "find",
    layout.projects,
    "-name",
    "marker-*",
    "-o",
    "-name",
    "1006*",
    "-o",
    "-name",
    "00000*",
  ])
    .split("\n")
    .filter((line) => line !== "");
}

/** The daemon's log file in PASEO_HOME, as the box's uid may read it ("" while there is none). */
function daemonLog(): string {
  assert.ok(daemon, "no daemon");
  const r = spawnSync("podman", ["unshare", "cat", join(daemon.home, "daemon.log")], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : "";
}

/** Each file and folder under `outside` with its kind, size and time of change, as the box's uid sees them. */
function outsideState(): string[] {
  assert.ok(layout, "no layout");
  return sh("podman", ["unshare", "find", layout.outside, "-printf", "%p %y %s %T@ %C@\\n"])
    .split("\n")
    .filter((line) => line !== "")
    .sort();
}

before(async () => {
  daemon = await startBoxDaemon("pn02", {
    files: (l) => {
      layout = l;
      makeRepos(l);
    },
    // Debug lines show each background fetch round ("Running background git fetch"), in daemon.log only.
    config: { log: { level: "debug", file: { level: "debug" } } },
  });
});

after(async () => {
  await daemon?.stop();
});

test("box mode git: status, diff and commits of a repo with a hostile filter, fsmonitor and external diff are right, and nothing of it runs", async () => {
  const hostile = at("hostile");
  const status = await c().getCheckoutStatus(hostile);
  assert.equal(status.error, null, JSON.stringify(status));
  assert.ok(status.isGit, JSON.stringify(status));
  assert.equal(status.currentBranch, "main");
  assert.equal(status.isDirty, true);

  const diff = await c().getCheckoutDiff(hostile, { mode: "uncommitted" });
  assert.equal(diff.error, null, JSON.stringify(diff.error));
  const paths = JSON.stringify(diff.files);
  assert.match(paths, /a\.txt/);
  assert.match(paths, /three/, "the diff shows the change itself, not a text conversion");

  const commits = await c().listCheckoutCommits(hostile);
  const subjects = JSON.stringify(commits.commits);
  assert.match(subjects, /first commit/);
  assert.match(subjects, /second commit/);

  assert.deepEqual(ranAnything(), []);
});

test("box mode git: a commit's file diff does not run the loader as textconv on a program the box committed", async () => {
  const hostile = at("hostile");
  const sha = toolCommit;
  assert.ok(sha, "no commit of the program");
  // Run, the program would print the daemon's environment as the file's text; failing is fine, showing it is not.
  const shown = await c()
    .getCommitFileDiff(hostile, sha, "bin/tool")
    .then((r) => JSON.stringify(r))
    .catch((error: unknown) => String(error));
  assert.doesNotMatch(shown, /BOX_MODE_GIT|PASEO_HOME/);
});

test("box mode git: a git:// remote the repo's config allows is still no transport for the app", async () => {
  const pull = await c().checkoutPull(at("gitproto"));
  assert.equal(pull.success, false, JSON.stringify(pull));
  // No plugin runs in this daemon: a pull goes to it and nowhere else (test/box-mode/own-starter.test.ts has it).
  assert.match(JSON.stringify(pull.error), /Agentbox: the plugin does not answer/);
});

test("box mode git: a commit in a repo with hooks works, and no hook runs", async () => {
  const hooked = at("hooked");
  assert.ok(daemon);
  daemon.inBox("printf 'two\\n' >> /projects/hooked/a.txt");
  const commit = await c().checkoutCommit(hooked, { message: "commit from the app", addAll: true });
  assert.equal(commit.success, true, JSON.stringify(commit));
  const commits = await c().listCheckoutCommits(hooked);
  assert.match(JSON.stringify(commits.commits), /commit from the app/);
  assert.deepEqual(ranAnything(), []);
});

test("box mode git: without the plugin, pull and push from the app fail visibly, and no ssh command or credential helper runs", async () => {
  const hooked = at("hooked");
  const pull = await c().checkoutPull(hooked);
  assert.equal(pull.success, false, JSON.stringify(pull));
  assert.notEqual(pull.error, null);
  const push = await c().checkoutPush(hooked);
  assert.equal(push.success, false, JSON.stringify(push));
  assert.notEqual(push.error, null);
  assert.deepEqual(ranAnything(), []);
});

test("box mode git: in a plain repo, worktree create and archive, branch rename, commit and stash work", async () => {
  const plain = at("plain");
  assert.ok(daemon && layout);
  const created = await c().createPaseoWorktree({ cwd: plain, worktreeSlug: "w1" });
  assert.equal(created.error, null, JSON.stringify(created));
  assert.ok(created.workspace, JSON.stringify(created));
  const worktree = created.workspace.workspaceDirectory;
  assert.ok(worktree.startsWith(`${layout.worktrees}/`), worktree);

  // The host user's CLI names the folder as it is: with HOME=/ it would put a ~ in front of every path (B159).
  const listed = hostPaseo(daemon, ["worktree", "ls", "--cwd", plain, "--json"]);
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  const folders = (JSON.parse(listed.stdout) as { cwd: string }[]).map((one) => one.cwd);
  assert.deepEqual(folders, [worktree], listed.stdout);

  const renamed = await c().renameBranch({ cwd: worktree, branch: "w1-renamed" });
  assert.equal(renamed.success, true, JSON.stringify(renamed));

  const archived = await c().archivePaseoWorktree({ worktreePath: worktree, repoRoot: plain, force: true });
  assert.equal(archived.success, true, JSON.stringify(archived));

  daemon.inBox("printf 'two\\n' >> /projects/plain/a.txt");
  const commit = await c().checkoutCommit(plain, { message: "commit from the app", addAll: true });
  assert.equal(commit.success, true, JSON.stringify(commit));

  daemon.inBox("printf 'three\\n' >> /projects/plain/a.txt");
  const stashed = await c().stashSave(plain);
  assert.equal(stashed.success, true, JSON.stringify(stashed));
  const stashes = await c().stashList(plain);
  assert.equal(stashes.error, null, JSON.stringify(stashes));
  assert.equal(stashes.entries.length, 1, JSON.stringify(stashes));
});

async function pointsOutside(name: "pointer" | "common"): Promise<void> {
  const repo = at(name);
  assert.ok(daemon);
  const before = outsideState();

  const created = await c().createPaseoWorktree({ cwd: repo, worktreeSlug: `${name}-w1` });
  assert.notEqual(created.error, null, JSON.stringify(created));
  assert.equal(created.workspace, null);

  assert.ok(layout);
  const worktree = join(layout.worktrees, `${name}-wt`);
  // Paseo removes only a worktree it made; this one, made outside Paseo, it leaves where it is.
  const archived = await c().archivePaseoWorktree({ worktreePath: worktree, repoRoot: repo, force: true });
  assert.notEqual(archived.removedDirectory, true, JSON.stringify(archived));
  assert.ok(daemon.inBox(`ls /worktrees/${name}-wt`).includes("a.txt"), "the worktree is still there");

  daemon.inBox(`printf 'two\\n' >> /projects/${name}/a.txt`);
  const commit = await c().checkoutCommit(repo, { message: "commit from the app", addAll: true });
  assert.equal(commit.success, false, JSON.stringify(commit));
  assert.notEqual(commit.error, null);

  const stashed = await c().stashSave(repo);
  assert.equal(stashed.success, false, JSON.stringify(stashed));
  assert.notEqual(stashed.error, null);

  assert.deepEqual(outsideState(), before, "git wrote outside the data roots");
}

test("box mode git: with .git a gitdir: file out of the data roots, worktree create and archive, commit and stash fail visibly, and nothing outside changes", async () => {
  await pointsOutside("pointer");
});

test("box mode git: with a commondir out of the data roots, worktree create and archive, commit and stash fail visibly, and nothing outside changes", async () => {
  await pointsOutside("common");
});

// Last: it waits for Paseo's background fetch to come round twice.
test("box mode git: Paseo's fetch every 3 minutes shows no error, round after round", async () => {
  const hooked = at("hooked");
  assert.ok(daemon);
  // Paseo observes a workspace, and fetches in it, while a client follows the workspaces, as the app does.
  const followed = await c().fetchWorkspaces({ subscribe: {} });
  await c().openProject(hooked);
  const status = await c().getCheckoutStatus(hooked);
  assert.equal(status.error, null, JSON.stringify(status));
  // With a log file configured Paseo logs only there.
  const log = () => daemonLog();
  const rounds = () => log().split("Running background git fetch").length - 1;
  await until(() => rounds() >= 2, "two background fetch rounds", { timeoutMs: FETCH_ROUNDS_MS, everyMs: 5_000 }).catch(
    (error: unknown) => {
      const lines = log()
        .split("\n")
        .filter((line) => /fetch|hooked/i.test(line))
        .slice(-30);
      throw new Error(`${String(error)}; ${rounds()} rounds; the log's lines on it:\n${lines.join("\n")}`);
    },
  );
  await followed.subscription.release();
  assert.doesNotMatch(log(), /Background git fetch (failed|paused)/);
  const after = await c().getCheckoutStatus(hooked);
  assert.equal(after.error, null, JSON.stringify(after));
  assert.deepEqual(ranAnything(), []);
});
