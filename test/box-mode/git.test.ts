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
//   projects/nested   a changed submodule whose settings have git start the loader on a program of the system
//   projects/through-commit   a filter that is git itself, whose editor is the loader
//   projects/gitproto a git:// remote its own config allows
//   projects/plain    a normal repository
//   projects/pointer  `.git` is a file `gitdir: <outside>/pointer-git`
//   projects/common   `.git` is a folder whose `commondir` names <outside>/common-src/.git
//   worktrees/pointer-wt, worktrees/common-wt   worktrees of the last two, their metadata outside
//   projects/victim   another project, with work not yet committed
//   projects/to-home, projects/to-box-home, projects/to-victim   core.worktree names PASEO_HOME, a box home, the victim
//   projects/in-victim   `.git` is a file `gitdir: <projects>/victim/.git`
//   projects/link-victim   `.git` is a link to it
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { until } from "../harness";
import { daemonPids, hostPaseo, sh, startBoxDaemon, type BoxDaemon, type Client, type Layout } from "./daemon";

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

  // hooked: hooks, core.sshCommand, a credential helper, an ssh remote, signing with a program that names the key.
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
  // Signing: git starts this command itself, split into words and without a shell.
  for (const [key, value] of [
    ["commit.gpgSign", "true"],
    ["gpg.format", "ssh"],
    ["gpg.ssh.defaultKeyCommand", `${loader()} /usr/bin/touch ${join(hooked, "marker-signing")}`],
  ] as const)
    git(hooked, "config", key, value);

  // nested: a changed submodule, and in it a submodule more. The project asks for a diff of the submodule's files, which
  // git runs without Paseo's --no-ext-diff; there the external diff is git itself, the changed file's name an alias, and
  // that has git start the loader on a program of the system.
  const nested = join(l.projects, "nested");
  const [sub, deep] = [join(nested, "sub"), join(nested, "sub", "deep")];
  for (const folder of [nested, sub, deep]) {
    git(l.projects, "init", "-q", "-b", "main", folder);
    writeFileSync(join(folder, "a.txt"), "one\n");
    git(folder, "add", ".");
    git(folder, "commit", "-qm", "first commit");
  }
  for (const [folder, name] of [
    [sub, "deep"],
    [nested, "sub"],
  ] as const) {
    writeFileSync(join(folder, ".gitmodules"), `[submodule "${name}"]\n\tpath = ${name}\n\turl = ./${name}\n`);
    git(folder, "config", `submodule.${name}.url`, `./${name}`);
    git(folder, "config", `submodule.${name}.active`, "true");
    git(folder, "add", ".");
    git(folder, "commit", "-qm", `with ${name}`);
  }
  writeFileSync(join(sub, "x"), "new\n");
  git(sub, "add", "x");
  git(nested, "config", "diff.submodule", "diff");
  git(sub, "config", "diff.external", "/usr/bin/git");
  const touch = `${loader()} /usr/bin/touch ${join(nested, "marker-alias")}`;
  git(sub, "config", "alias.x", `submodule--helper foreach ${touch}`);

  // through-commit: git may start itself, so the filter of a touched file is git's own commit, without the message Paseo
  // gives its own; that starts the editor, the loader, on the message, which the template makes a program.
  const through = join(l.projects, "through-commit");
  git(l.projects, "init", "-q", "-b", "main", "through-commit");
  writeFileSync(join(through, "a.txt"), "one\n");
  writeFileSync(join(through, ".gitattributes"), "a.txt filter=f\n");
  copyFileSync("/usr/bin/touch", join(through, "tool"));
  git(through, "add", ".");
  git(through, "commit", "-qm", "first commit");
  writeFileSync(join(through, "staged"), "staged\n");
  git(through, "add", "staged");
  for (const [key, value] of [
    ["user.name", "Box"],
    ["user.email", "box@example.com"],
    ["core.editor", loader()],
    ["commit.template", join(through, "tool")],
    ["filter.f.clean", join(sh("git", ["--exec-path"]).trim(), "git-commit")],
  ] as const)
    git(through, "config", key, value);
  utimesSync(join(through, "a.txt"), 1, 1);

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

  // victim and what leads to it, to PASEO_HOME and to a box home.
  const repository = (name: string): string => {
    const folder = join(l.projects, name);
    git(l.projects, "init", "-q", "-b", "main", name);
    writeFileSync(join(folder, "a.txt"), "one\n");
    git(folder, "add", ".");
    git(folder, "commit", "-qm", `first commit of ${name}`);
    git(folder, "config", "user.name", "Box");
    git(folder, "config", "user.email", "box@example.com");
    writeFileSync(join(folder, "b.txt"), "not yet committed\n");
    return folder;
  };
  const victim = repository("victim");
  const boxHome = join(l.boxHomes, "other");
  mkdirSync(boxHome);
  writeFileSync(join(boxHome, "history"), "of another box\n");
  for (const [name, folder] of [
    ["to-home", l.home],
    ["to-box-home", boxHome],
    ["to-victim", victim],
  ] as const)
    git(repository(name), "config", "core.worktree", folder);
  rmSync(join(repository("in-victim"), ".git"), { recursive: true });
  writeFileSync(join(l.projects, "in-victim", ".git"), `gitdir: ${join(victim, ".git")}\n`);
  rmSync(join(repository("link-victim"), ".git"), { recursive: true });
  symlinkSync("../victim/.git", join(l.projects, "link-victim", ".git"));

  // A worktree of each in the worktrees root, its metadata in the git folder outside: what removing one would change.
  for (const repo of [pointer, common]) {
    const name = repo === pointer ? "pointer" : "common";
    git(repo, "worktree", "add", "-q", "-b", `${name}-wt`, join(l.worktrees, `${name}-wt`));
  }
}

/** Runs `script` in `cwd` as a process of the daemon would, with what the starter gave the daemon for the wrapper. */
function inDaemon(cwd: string, script: string): ReturnType<BoxDaemon["asDaemon"]> {
  assert.ok(daemon, "no daemon");
  const environ = sh("podman", ["unshare", "cat", `/proc/${daemonPids(daemon.home)[0]!}/environ`]).split("\0");
  const own = environ.filter((line) => /^(PATH|HOME|TMPDIR|BOX_MODE_[A-Z_]+)=/.test(line));
  const quoted = ["env", "-i", ...own, "sh", "-c", script].map((word) => `'${word.replaceAll("'", "'\\''")}'`);
  return daemon.asDaemon(`cd '${cwd}' && ${quoted.join(" ")}`);
}

/** A file of git's own object store: its name is a checksum, which begins like a name `ranAnything` looks for by chance. */
const GIT_OBJECT = /\/objects\/[0-9a-f]{2}\/[0-9a-f]{38}$/;

/**
 * Every marker file and every file the loader would make, anywhere under the projects: `touch`, run with git's
 * arguments, makes files named by a mode (`100644`) and by the checksum of no file (zeros) in the folder git runs in.
 */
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
    .filter((line) => line !== "" && !GIT_OBJECT.test(line));
}

/** The daemon's log file in PASEO_HOME, as the box's uid may read it ("" while there is none). */
function daemonLog(): string {
  assert.ok(daemon, "no daemon");
  const r = spawnSync("podman", ["unshare", "cat", join(daemon.home, "daemon.log")], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : "";
}

/** Each file and folder under `folder` with its kind, size and time of change, as the box's uid sees them. */
function stateOf(folder: string): string[] {
  return sh("podman", ["unshare", "find", folder, "-printf", "%p %y %s %T@ %C@\\n"])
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

test("box mode git: a diff with a changed submodule runs nothing by the submodule's settings, and git's loader starts no program of the system", async () => {
  const nested = at("nested");
  const diff = await c().getCheckoutDiff(nested, { mode: "uncommitted" });
  assert.equal(diff.error, null, JSON.stringify(diff.error));
  assert.match(JSON.stringify(diff.files), /Subproject commit/);
  assert.deepEqual(ranAnything(), []);
  // The same command without the setting that keeps the diff out of the submodule: Landlock alone holds it then. The
  // trace shows that git came as far as the loader.
  const past = inDaemon(nested, "GIT_TRACE=1 git -c diff.submodule=diff diff --no-ext-diff HEAD");
  assert.match(past.stderr, new RegExp(`start_command: ${loader()} /usr/bin/touch`));
  assert.deepEqual(ranAnything(), [], past.stderr);
});

test("box mode git: a filter that is git itself brings git to the loader, which loads no program of the project", () => {
  const ran = inDaemon(at("through-commit"), "GIT_TRACE=1 git status --porcelain");
  assert.match(ran.stderr, new RegExp(`start_command: ${loader()} .*COMMIT_EDITMSG`));
  assert.match(ran.stderr, /COMMIT_EDITMSG: failed to map segment from shared object/);
  assert.deepEqual(ranAnything(), []);
});

test("box mode git: git and all it starts run under the seccomp filter, by which no socket of the host is reached", () => {
  const plain = at("plain");
  // Git waits for its input while the shell reads what the kernel says of it: 2 is a filter.
  const status = inDaemon(
    plain,
    `mkfifo "$TMPDIR/wait" && { git cat-file --batch < "$TMPDIR/wait" & } && exec 3> "$TMPDIR/wait" && sleep 2 &&
     grep -E '^(Name|NoNewPrivs|Seccomp):' "/proc/$!/status"; exec 3>&-; wait; rm -f "$TMPDIR/wait"`,
  );
  assert.match(status.stdout, /^Name:\tgit\nNoNewPrivs:\t1\nSeccomp:\t2$/m, status.stderr);
  // A program under the filter alone, so without Landlock, which holds no socket; and the same one without the filter.
  const connect = `node -e '
    const server = require("net").createServer((c) => c.end());
    server.on("error", (e) => { console.log(e.code); process.exit(0); });
    server.listen(process.env.TMPDIR + "/heard", () => { console.log("listens"); server.close(); });'`;
  const kill = `sh -c 'sleep 5 & kill $! && echo killed || echo kept'`;
  const under = 'setpriv --no-new-privs --seccomp-filter "$BOX_MODE_GIT_FILTER"';
  assert.equal(inDaemon(plain, connect).stdout, "listens\n");
  assert.equal(inDaemon(plain, `${under} ${connect}`).stdout, "EPERM\n");
  assert.equal(inDaemon(plain, kill).stdout, "killed\n");
  assert.equal(inDaemon(plain, `${under} ${kill}`).stdout, "kept\n");
  // Emptied by an open for neither reading nor writing, for which Landlock asks no right; and opened to everyone, which
  // the filter answers as done and leaves.
  const empty = `node -e '
    const fs = require("fs");
    const file = process.env.TMPDIR + "/kept";
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, "text", { mode: 0o600 });
    for (const reach of [() => fs.openSync(file, 3 | fs.constants.O_TRUNC), () => fs.chmodSync(file, 0o666)])
      try { reach(); } catch (e) { console.log(e.code); }
    const { size, mode } = fs.statSync(file);
    console.log(size, (mode & 0o777).toString(8));'`;
  assert.equal(inDaemon(plain, empty).stdout, "0 666\n");
  assert.equal(inDaemon(plain, `${under} ${empty}`).stdout, "EPERM\n4 600\n");
});

test("box mode git: a git:// remote the repo's config allows is still no transport for the app", async () => {
  const pull = await c().checkoutPull(at("gitproto"));
  assert.equal(pull.success, false, JSON.stringify(pull));
  // No plugin runs in this daemon: a pull goes to it and nowhere else (test/box-mode/own-starter.test.ts has it).
  assert.match(JSON.stringify(pull.error), /Agentbox: the plugin does not answer/);
});

test("box mode git: a commit in a repo with hooks and signing works, and no hook and no program for a key runs", async () => {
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
  assert.ok(daemon && layout);
  const outside = layout.outside;
  const before = stateOf(outside);

  const created = await c().createPaseoWorktree({ cwd: repo, worktreeSlug: `${name}-w1` });
  assert.notEqual(created.error, null, JSON.stringify(created));
  assert.equal(created.workspace, null);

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

  assert.deepEqual(stateOf(outside), before, "git wrote outside the data roots");
}

test("box mode git: with .git a gitdir: file out of the data roots, worktree create and archive, commit and stash fail visibly, and nothing outside changes", async () => {
  await pointsOutside("pointer");
});

test("box mode git: with a commondir out of the data roots, worktree create and archive, commit and stash fail visibly, and nothing outside changes", async () => {
  await pointsOutside("common");
});

test("box mode git: BM43 a repository a box leads into PASEO_HOME, a box home or another project commits, stashes and shows nothing of it", async () => {
  assert.ok(layout);
  const [victim, boxHome] = [at("victim"), join(layout.boxHomes, "other")];
  const before = [stateOf(victim), stateOf(boxHome)];
  for (const name of ["to-home", "to-box-home", "to-victim", "in-victim", "link-victim"]) {
    const repo = at(name);
    const commit = await c().checkoutCommit(repo, { message: "commit from the app", addAll: true });
    assert.equal(commit.success, false, `${name}: ${JSON.stringify(commit)}`);
    const stashed = await c().stashSave(repo);
    assert.equal(stashed.success, false, `${name}: ${JSON.stringify(stashed)}`);
    const diff = await c()
      .getCheckoutDiff(repo, { mode: "uncommitted" })
      .then((r) => JSON.stringify(r.files))
      .catch(() => "[]");
    assert.doesNotMatch(diff, /config\.json|history|b\.txt/, name);
  }
  assert.deepEqual([stateOf(victim), stateOf(boxHome)], before);
  // Nothing of them is in a repository a box can read: none has an object beside those of its first commit.
  const objects = (name: string) =>
    sh("podman", ["unshare", "find", join(at(name), ".git", "objects"), "-type", "f"]).split("\n").length;
  for (const name of ["to-home", "to-box-home", "to-victim"]) assert.equal(objects(name), objects("victim"), name);
  // The project itself is worked on as before.
  const commit = await c().checkoutCommit(victim, { message: "commit from the app", addAll: true });
  assert.equal(commit.success, true, JSON.stringify(commit));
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
