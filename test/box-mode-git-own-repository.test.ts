// BM43: the git wrapper of box mode (box-mode/bin/git) keeps Paseo's git in the repository of the folder it runs in. With
// a real git and a stand-in for setpriv that notes the rules and runs git without them, so it runs on any machine: what
// leads git nowhere else here holds before Landlock, whose rules are looked at. What only those keep git from (a
// `commondir` or an `alternates` written after the wrapper's look) is no test of this file. Under a real Landlock, with the real daemon
// in a real box: test/box-mode/git.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { worktreesHash } from "../server/worktrees-hash.mjs";
import { tempDir } from "./temp-dir";

const WRAPPER = join(import.meta.dirname, "..", "box-mode", "bin", "git");
const PASEO = join(import.meta.dirname, "..", "node_modules", "@getpaseo", "server", "dist", "server");
/** The pairs Paseo puts before each command. */
const PAIRS = ["core.quotepath=false", "core.fsmonitor=false", "safe.bareRepository=explicit"].flatMap((p) => [
  "-c",
  p,
]);

/** What one git command of Paseo gave, and the folders below the world its rules let it read and write. */
interface Ran {
  status: number | null;
  out: string;
  err: string;
  /** Null when git was not started. */
  reads: string[] | null;
  writes: string[];
}

/** Two data roots, the daemon's home and its TMPDIR, with nothing in them but the daemon user's Git identity. */
function world() {
  const base = tempDir("bm43-");
  const [projects, worktrees, home, tmp] = ["projects", "worktrees", "home", "tmp"].map((name) => join(base, name)) as [
    string,
    string,
    string,
    string,
  ];
  for (const folder of [projects, worktrees, join(home, "credentials"), tmp]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Ada Example\n\temail = ada@example.com\n");
  writeFileSync(join(home, "credentials", "client-secret"), "secret\n");
  const [rules, config] = [join(base, "rules"), join(base, "rules-config")];
  const setpriv = join(base, "setpriv");
  // The wrapper's own reading of a repository's config is none of Paseo's commands: its rules stand apart.
  writeFileSync(
    setpriv,
    `#!/bin/sh
case " $* " in *' config --file '*) to='${config}' ;; *) to='${rules}' ;; esac
: > "$to"
while [ "$1" != -- ]; do printf '%s\\n' "$1" >> "$to"; shift; done
shift
exec "$@"
`,
  );
  chmodSync(setpriv, 0o755);
  /** The host's git, as a box could run it in its project: it keeps to nothing. */
  const box = (cwd: string, ...args: string[]): string => {
    const identity = ["-c", "user.name=Box", "-c", "user.email=box@example.com", "-c", "protocol.file.allow=always"];
    const r = spawnSync("/usr/bin/git", [...identity, ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: base },
    });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const repository = (name: string): string => {
    const folder = join(projects, name);
    box(base, "init", "-q", "-b", "main", folder);
    writeFileSync(join(folder, "a.txt"), `${name}\n`);
    box(folder, "add", ".");
    box(folder, "commit", "-qm", `first of ${name}`);
    return folder;
  };
  const daemonEnv = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    TMPDIR: tmp,
    BOX_MODE_SETPRIV: setpriv,
    BOX_MODE_GIT: "/usr/bin/git",
    BOX_MODE_GIT_SELF: "/usr/lib/git-core/git",
    BOX_MODE_GIT_LOADER: "",
    BOX_MODE_GIT_FILTER: "/box-mode/git-seccomp.bpf",
    BOX_MODE_GIT_ROOTS: `${projects}\n${worktrees}\n`,
  };
  /** One git command as Paseo runs it: the wrapper as `git`, in `cwd`. */
  const paseo = (cwd: string, args: string[], env: Record<string, string> = {}): Ran => {
    rmSync(rules, { force: true });
    const r = spawnSync(WRAPPER, [...PAIRS, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...daemonEnv, ...env },
    });
    const allowed = existsSync(rules) ? readFileSync(rules, "utf8").split("\n") : null;
    if (existsSync(config))
      for (const rule of readFileSync(config, "utf8")
        .split("\n")
        .filter((line) => line.includes(`:${base}/`)))
        assert.match(
          rule,
          /^path-beneath:(read-file:.*\/(\.gitconfig|config|config\.worktree)|execute,read-file:.*\/bin\/git)$/,
        );
    const having = (right: string) =>
      (allowed ?? [])
        .map((rule) => /^path-beneath:([^:]*):(.*)$/.exec(rule))
        .filter((rule) => rule !== null && rule[1]!.split(",").includes(right) && rule[2]!.startsWith(`${base}/`))
        .map((rule) => rule![2]!.slice(base.length + 1))
        .sort();
    return {
      status: r.status,
      out: r.stdout,
      err: r.stderr,
      reads: allowed === null ? null : having("read-file").filter((path) => path !== "home/.gitconfig"),
      writes: having("write-file"),
    };
  };
  /** The folder Paseo makes the worktrees of the repository `folder` in. */
  const kept = (folder: string): string => {
    const at = join(worktrees, worktreesHash(folder));
    mkdirSync(at, { recursive: true });
    return at;
  };
  return { base, projects, worktrees, home, tmp, daemonEnv, box, repository, paseo, kept };
}
type World = ReturnType<typeof world>;

/** Everything that tells the state of the repository `folder`: its commits, branches, stash, index and files. */
const stateOf = (w: World, folder: string) =>
  [
    ["rev-parse", "--all", "HEAD"],
    ["status", "--porcelain", "--branch"],
    ["stash", "list"],
    ["ls-files", "-s"],
    ["worktree", "list"],
  ].map((args) => w.box(folder, ...args));

test("BM43: git reads and writes the repository of the folder it runs in and nothing else of the data roots, and of the daemon's home only the Git settings", () => {
  const w = world();
  const web = w.repository("web");
  w.repository("api");
  mkdirSync(join(web, "src"));
  writeFileSync(join(web, "src", "b.txt"), "b\n");
  const own = ["projects/web", "projects/web/.git"];
  for (const cwd of [web, join(web, "src")]) {
    const at = w.paseo(cwd, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"]);
    assert.deepEqual([at.status, at.out], [0, `${web}\n${web}/.git\n${web}/.git\n`], at.err);
    assert.deepEqual([at.reads, at.writes], [own, own]);
  }
  assert.equal(w.paseo(web, ["add", "-A"]).status, 0);
  assert.equal(w.paseo(web, ["commit", "-qm", "from the app"]).status, 0);
  assert.equal(w.paseo(web, ["log", "-1", "--format=%an %s"]).out, "Ada Example from the app\n");

  // As Paseo asks for the commits it watches, in the git folder itself.
  const head = w.paseo(join(web, ".git"), ["rev-parse", "--verify", "HEAD"], { GIT_DIR: "." });
  assert.deepEqual([head.status, head.out.trim()], [0, w.box(web, "rev-parse", "HEAD")], head.err);

  // The copy of an index Paseo compares with, and no other folder there.
  const copy = join(w.tmp, "paseo-comparison-index-abc123");
  mkdirSync(copy);
  writeFileSync(join(copy, "index"), readFileSync(join(web, ".git", "index")));
  const tree = w.paseo(web, ["write-tree"], { GIT_INDEX_FILE: join(copy, "index") });
  assert.equal(tree.status, 0, tree.err);
  assert.ok(tree.writes.includes("tmp/paseo-comparison-index-abc123"));
  assert.ok(
    !w
      .paseo(web, ["write-tree"], { GIT_INDEX_FILE: join(w.tmp, "index") })
      .reads!.some((path) => path.startsWith("tmp")),
  );

  // A git of the daemon user's own, installed in its home: git reads that program, not all of the folder it lies in.
  mkdirSync(join(w.home, "bin"));
  writeFileSync(join(w.home, "bin", "git"), '#!/bin/sh\nexec /usr/bin/git "$@"\n', { mode: 0o755 });
  const mine = w.paseo(web, ["rev-parse", "HEAD"], { BOX_MODE_GIT: join(w.home, "bin", "git") });
  assert.deepEqual([mine.status, mine.reads], [0, ["home/bin/git", ...own]], mine.err);

  // No repository: git finds none, also not above a data root, and gets no folder of the box's.
  mkdirSync(join(w.projects, "none"));
  w.box(w.base, "init", "-q");
  for (const cwd of [join(w.projects, "none"), w.projects]) {
    const none = w.paseo(cwd, ["status"]);
    assert.deepEqual([none.status, none.reads, none.writes], [128, [], []], none.err);
    assert.match(none.err, /not a git repository/);
  }
});

test("BM43: a worktree, a submodule, a bare repository and a repository above the folder work, each with its own folders", () => {
  const w = world();
  const web = w.repository("web");
  const lib = w.repository("lib");
  const kept = w.kept(web);
  const add = w.paseo(web, ["worktree", "add", join(kept, "one"), "-b", "one", "--no-track", "main"]);
  assert.equal(add.status, 0, add.err);
  assert.ok(add.writes.includes(`worktrees/${worktreesHash(web)}`));
  const one = join(kept, "one");
  writeFileSync(join(one, "b.txt"), "b\n");
  assert.equal(w.paseo(one, ["add", "-A"]).status, 0);
  const commit = w.paseo(one, ["commit", "-qm", "in the worktree"]);
  assert.equal(commit.status, 0, commit.err);
  assert.deepEqual(commit.writes, ["projects/web/.git", `worktrees/${worktreesHash(web)}/one`]);
  assert.equal(w.box(one, "log", "-1", "--format=%s"), "in the worktree");
  const list = w.paseo(web, ["worktree", "list", "--porcelain", "-z"]);
  assert.deepEqual(
    [list.status, list.out.match(/worktree [^\0]*/g)],
    [0, [`worktree ${web}`, `worktree ${one}`]],
    list.err,
  );
  const at = w.paseo(web, ["for-each-ref", "--format=%(refname)%00%(worktreepath)%00", "refs/heads/one"]);
  assert.deepEqual([at.status, at.out], [0, `refs/heads/one\0${one}\0\n`], at.err);
  // One made from the worktree, as for a workspace's own workspace; and one the user made beside the project.
  assert.equal(w.paseo(one, ["worktree", "add", join(kept, "two"), "-b", "two", "--no-track", "one"]).status, 0);
  w.box(web, "worktree", "add", "-q", join(w.projects, "beside"), "-b", "beside");
  assert.equal(w.paseo(join(w.projects, "beside"), ["status", "--porcelain"]).status, 0);
  for (const gone of [one, join(kept, "two")]) {
    const removed = w.paseo(web, ["worktree", "remove", gone, "--force"]);
    assert.equal(removed.status, 0, removed.err);
    assert.ok(!existsSync(gone));
  }
  // Of one elsewhere git may only take what is in it: Paseo removes the folder itself.
  const beside = w.paseo(web, ["worktree", "remove", join(w.projects, "beside"), "--force"]);
  assert.deepEqual(
    beside.writes,
    ["projects/beside", "projects/web", "projects/web/.git", `worktrees/${worktreesHash(web)}`],
    beside.err,
  );

  w.box(web, "submodule", "--quiet", "add", lib, "lib");
  w.box(web, "commit", "-qm", "with lib");
  const sub = w.paseo(join(web, "lib"), ["status", "--porcelain=v2", "--branch"], { GIT_DIR: ".git" });
  assert.deepEqual([sub.status, sub.writes], [0, ["projects/web/.git/modules/lib", "projects/web/lib"]], sub.err);
  assert.equal(w.paseo(web, ["status", "--porcelain"]).out, "");
  // Git keeps the folder it names in its second config from then on.
  w.box(join(web, "lib"), "sparse-checkout", "set", "--no-cone", "/*");
  assert.ok(existsSync(join(web, ".git", "modules", "lib", "config.worktree")));
  const sparse = w.paseo(join(web, "lib"), ["rev-parse", "--show-toplevel"]);
  assert.deepEqual([sparse.status, sparse.out], [0, `${join(web, "lib")}\n`], sparse.err);

  const bare = join(w.projects, "bare.git");
  w.box(w.base, "clone", "-q", "--bare", lib, bare);
  const env = { GIT_DIR: bare };
  assert.equal(w.paseo(bare, ["log", "--format=%s"], env).out, "first of lib\n");
  assert.equal(w.paseo(bare, ["worktree", "add", join(w.kept(bare), "x"), "-b", "x"], env).status, 0);
  assert.equal(w.paseo(join(w.kept(bare), "x"), ["log", "--format=%s"]).out, "first of lib\n");
  assert.equal(w.paseo(bare, ["rev-parse", "--show-toplevel"], env).status, 128);
  // What Paseo asks before it makes a worktree of a new branch.
  const name = w.paseo(bare, ["check-ref-format", "--branch", "feature"], env);
  assert.deepEqual([name.status, name.out], [0, "feature\n"], name.err);
  // The git folder within the project's folder, bare, with the worktrees beside it.
  const hub = join(w.projects, "hub");
  mkdirSync(hub);
  w.box(w.base, "clone", "-q", "--bare", lib, join(hub, ".bare"));
  writeFileSync(join(hub, ".git"), "gitdir: ./.bare\n");
  w.box(hub, "worktree", "add", "-q", "work");
  assert.equal(w.paseo(hub, ["rev-parse", "--is-bare-repository"]).out, "true\n");
  assert.equal(w.paseo(join(hub, "work"), ["rev-parse", "--show-toplevel"]).out, `${join(hub, "work")}\n`);
  assert.equal(w.paseo(hub, ["worktree", "list", "--porcelain"]).status, 0);
  w.box(join(hub, "work"), "sparse-checkout", "set", "--no-cone", "/*");
  assert.ok(existsSync(join(hub, ".bare", "config.worktree")));
  assert.equal(w.paseo(hub, ["rev-parse", "--is-bare-repository"]).out, "true\n");
  assert.equal(w.paseo(hub, ["rev-parse", "--show-toplevel"]).status, 128);

  // A config of another system's line ends, and a `.git` folder with nothing in it, which git goes past.
  const settings = join(web, ".git", "config");
  writeFileSync(settings, readFileSync(settings, "utf8").replaceAll("\n", "\r\n"));
  mkdirSync(join(web, "src", ".git"), { recursive: true });
  const within = w.paseo(join(web, "src"), ["rev-parse", "--show-toplevel"]);
  assert.deepEqual([within.status, within.out], [0, `${web}\n`], within.err);
});

/** What a box can write into its own project `a` to lead git to `to`, a folder that is not its own. */
const LEADS: [string, (w: World, a: string, to: string) => void][] = [
  ["core.worktree", (w, a, to) => void w.box(a, "config", "core.worktree", to)],
  [
    "core.worktree in quotes",
    (_, a, to) => writeFileSync(join(a, ".git", "config"), `[Core] WorkTree = "${to}" ; x\n`),
  ],
  [
    "a .git file",
    (_, a, to) => {
      rmSync(join(a, ".git"), { recursive: true });
      writeFileSync(join(a, ".git"), `gitdir: ${join(to, ".git")}\n`);
    },
  ],
  [
    "a .git file for a worktree of it",
    (w, a, to) => {
      const other = join(w.worktrees, `tree-${to.length}`);
      if (existsSync(join(to, ".git"))) w.box(to, "worktree", "add", "-q", "--detach", other);
      rmSync(join(a, ".git"), { recursive: true });
      writeFileSync(join(a, ".git"), `gitdir: ${join(to, ".git", "worktrees", `tree-${to.length}`)}\n`);
    },
  ],
  [
    "a .git file for a bare repository of its own with another folder",
    (w, a, to) => {
      renameSync(join(a, ".git"), join(a, "git"));
      w.box(join(a, "git"), "config", "core.worktree", to);
      writeFileSync(join(a, ".git"), "gitdir: git\n");
    },
  ],
];

test("BM43: no git command of the app leaves the project a box set up to lead it elsewhere: commit, stash and status fail, and the other folder stays as it was", () => {
  for (const [what, lead] of LEADS) {
    const w = world();
    const b = w.repository("b");
    writeFileSync(join(b, "a.txt"), "work not committed\n");
    writeFileSync(join(b, ".env"), "private\n");
    for (const to of [b, w.home]) {
      const a = w.repository("a");
      writeFileSync(join(a, "planted.txt"), "planted\n");
      lead(w, a, to);
      const [before, credentials] = [stateOf(w, b), readFileSync(join(w.home, "credentials", "client-secret"), "utf8")];
      for (const args of [
        ["add", "-A"],
        ["commit", "-qm", "from the app"],
        ["stash", "push", "--include-untracked"],
        ["status", "--porcelain"],
        ["clean", "-fd"],
        ["rev-parse", "--show-toplevel"],
      ]) {
        const r = w.paseo(a, args);
        const said = `${what} to ${to}: git ${args.join(" ")}`;
        assert.deepEqual([r.status, r.out, r.reads], [126, "", null], `${said}: ${r.err}`);
        assert.match(r.err, /^git \(box mode\): .*nothing was run\.$/m, said);
      }
      assert.deepEqual(stateOf(w, b), before, what);
      assert.equal(readFileSync(join(w.home, "credentials", "client-secret"), "utf8"), credentials);
      rmSync(a, { recursive: true });
    }
  }
});

test("BM6: a commit is not signed, so no program a repository names for the key runs", () => {
  const w = world();
  const web = w.repository("web");
  const ran = join(web, ".git", "ran");
  // Git splits it into words and starts it without a shell; the stand-in for setpriv would let it run.
  w.box(web, "config", "gpg.format", "ssh");
  w.box(web, "config", "gpg.ssh.defaultKeyCommand", `/usr/bin/touch ${ran}`);
  w.box(web, "config", "commit.gpgSign", "true");
  w.box(web, "config", "tag.gpgSign", "true");
  writeFileSync(join(web, "a.txt"), "changed\n");
  const commit = w.paseo(web, ["commit", "-qam", "from the app"]);
  assert.deepEqual([commit.status, existsSync(ran)], [0, false], commit.err);
  assert.equal(w.box(web, "log", "-1", "--format=%s"), "from the app");
  // A command that signs whatever the config says takes its key from no program either.
  w.paseo(web, ["tag", "-m", "x", "v1"]);
  w.paseo(web, ["commit", "-S", "--allow-empty", "-m", "signed"]);
  assert.equal(existsSync(ran), false);
});

test("BM6: a diff shows a changed submodule by its commits, so git runs no diff in it by the submodule's own settings", () => {
  const w = world();
  const web = w.repository("web");
  w.box(web, "submodule", "--quiet", "add", w.repository("lib"), "lib");
  w.box(web, "commit", "-qm", "with lib");
  writeFileSync(join(web, "lib", "a.txt"), "changed\n");
  // Paseo's --no-ext-diff would not reach the diff git runs there.
  const ran = join(web, "ran");
  writeFileSync(join(web, "run.sh"), `#!/bin/sh\ntouch '${ran}'\n`);
  chmodSync(join(web, "run.sh"), 0o755);
  w.box(web, "config", "diff.submodule", "diff");
  w.box(join(web, "lib"), "config", "diff.external", join(web, "run.sh"));
  const diff = w.paseo(web, ["diff", "--no-ext-diff", "--no-textconv", "HEAD"]);
  assert.deepEqual([diff.status, existsSync(ran)], [0, false], diff.err);
  assert.match(diff.out, /^\+Subproject commit [0-9a-f]+-dirty$/m);
});

test("BM43: in a bare repository no command runs that reads or writes a folder's files, so a core.worktree set after the wrapper's look puts no foreign file into it", () => {
  const w = world();
  const lib = w.repository("lib");
  const bare = join(w.projects, "bare.git");
  w.box(w.base, "clone", "-q", "--bare", lib, bare);
  const env = { GIT_DIR: bare };
  for (const args of [
    ["add", "-A"],
    ["commit", "-qm", "x"],
    ["stash", "push"],
    ["status", "--porcelain"],
    ["diff", "HEAD"],
    ["checkout", "-q", "main"],
    ["hash-object", "-w", "--stdin-paths"],
    ["update-index", "--add", "a.txt"],
    ["--literal-pathspecs", "rm", "--cached", "a.txt"],
    ["no-such-command"],
  ]) {
    const run = w.paseo(bare, args, env);
    assert.deepEqual([run.status, run.out, run.reads], [128, "", null], `${args.join(" ")}: ${run.err}`);
    assert.match(run.err, /^fatal: this operation must be run in a work tree$/m, "what git says there itself");
  }
  for (const args of [["log", "-1"], ["rev-parse", "--git-dir"], ["show-ref"], ["branch"], ["config", "--list"]])
    assert.equal(w.paseo(bare, args, env).status, 0, args.join(" "));
  // The same where Paseo watches the folder's commits, which the wrapper takes for a git folder without a look.
  assert.equal(w.paseo(bare, ["add", "-A"], { GIT_DIR: "." }).status, 128);
  assert.equal(w.paseo(bare, ["rev-parse", "HEAD"], { GIT_DIR: "." }).status, 0);
});

test("BM43: a git folder a box shapes like a worktree's, a submodule's or a repository's opens no folder above it", () => {
  const w = world();
  const a = w.repository("a");
  rmSync(join(a, ".git"), { recursive: true });
  // The folder boxes mount below a data root named `worktrees`: taken for `<git folder>/worktrees/<name>`.
  const own = join(w.worktrees, "own");
  mkdirSync(own);
  writeFileSync(join(own, "gitdir"), `${join(a, ".git")}\n`);
  writeFileSync(join(a, ".git"), `gitdir: ${own}\n`);
  const r = w.paseo(a, ["status"]);
  assert.deepEqual([r.status, r.reads], [126, null], r.err);
  const b = w.repository("b");
  const refused = (cwd: string, args: string[], env: Record<string, string>, why: RegExp) => {
    const run = w.paseo(cwd, args, env);
    assert.deepEqual([run.status, run.out, run.reads], [126, "", null], run.err);
    assert.match(run.err, why);
  };
  // Refs of its own choosing, which git takes from where `commondir` says whatever else it is told; the same in a
  // worktree's git folder, which has that file.
  const c = w.repository("c");
  const tree = join(w.kept(c), "tree");
  w.box(c, "worktree", "add", "-q", "--detach", tree);
  assert.equal(w.paseo(tree, ["status"]).status, 0);
  writeFileSync(join(c, ".git", "worktrees", "tree", "commondir"), `${join(b, ".git")}\n`);
  refused(tree, ["commit", "--allow-empty", "-qm", "x"], {}, /commondir/);
  writeFileSync(join(c, ".git", "commondir"), `${join(b, ".git")}\n`);
  refused(c, ["commit", "--allow-empty", "-qm", "x"], {}, /commondir/);
  refused(join(c, ".git"), ["rev-parse", "HEAD"], { GIT_DIR: "." }, /commondir/);
  // One line that is right does not cover what git would read of the rest of the file.
  const beside = join(c, ".git", "worktrees", "..\n");
  mkdirSync(beside);
  for (const text of ["../..\n/../../../../b/.git\n", `${join(b, ".git")}\0/../../c/.git\n`]) {
    writeFileSync(join(c, ".git", "worktrees", "tree", "commondir"), text);
    refused(tree, ["log"], {}, /commondir/);
  }
  // Objects of its own choosing, on whichever line.
  const f = w.repository("f");
  for (const before of ["", "\n", "# none\n"]) {
    writeFileSync(join(f, ".git", "objects", "info", "alternates"), `${before}${join(b, ".git", "objects")}\n`);
    refused(f, ["add", "-A"], {}, /objects\/info\/alternates/);
  }
  // A bare repository that says so and names a folder all the same, also where only git reads its config right.
  const bare = join(w.projects, "d");
  w.box(w.base, "clone", "-q", "--bare", b, bare);
  const settings = readFileSync(join(bare, "config"), "utf8");
  const evil = join(w.projects, "evil\ncore.bare true");
  mkdirSync(evil);
  for (const more of [
    `[core]\n\tworktree = ${b}\n`,
    `[x][core] bare = false\n[x][core] worktree = ${b}\n`,
    `[core]\n\tbare = false\n\tworktree = "${evil.replace("\n", "\\n")}/../b"\n`,
    "[core]\n\tbare = false\n",
    "[core]\n\tbare = maybe\n",
  ]) {
    writeFileSync(join(bare, "config"), settings + more);
    refused(bare, ["rev-parse", "--show-cdup"], { GIT_DIR: bare }, /bare/);
  }
  writeFileSync(join(bare, "config"), `${settings}[extensions]\n\tworktreeConfig\n`);
  writeFileSync(join(bare, "config.worktree"), `[core]\n\tbare = no\n\tworktree = ${b}\n`);
  refused(bare, ["rev-parse", "--show-cdup"], { GIT_DIR: bare }, /bare/);
  rmSync(join(bare, "config.worktree"));
  writeFileSync(join(bare, "config"), settings);
  assert.equal(w.paseo(bare, ["log"], { GIT_DIR: bare }).status, 0);
  // A second config that is no plain file: git would open a FIFO, and a box could answer each reader differently.
  writeFileSync(join(bare, "config"), `${settings}[extensions]\n\tworktreeConfig\n`);
  execFileSync("mkfifo", [join(bare, "config.worktree")]);
  refused(bare, ["rev-parse", "--git-dir"], { GIT_DIR: bare }, /config\.worktree is no plain file/);
  rmSync(join(bare, "config.worktree"));
  writeFileSync(join(bare, "config"), settings);
  // Paseo names only the folder it runs in.
  assert.equal(w.paseo(c, ["log"], { GIT_DIR: join(b, ".git") }).status, 126);
  // A link in its place leads nowhere, also not to another repository (box mode's mounts let the daemon follow none).
  const e = join(w.projects, "e");
  mkdirSync(e);
  for (const to of [join(w.base, "nowhere"), join(b, ".git"), "../b/.git"]) {
    symlinkSync(to, join(e, ".git"));
    refused(e, ["commit", "--allow-empty", "-qm", "x"], {}, /nothing was run/);
    rmSync(join(e, ".git"));
  }
});

test("BM43: a worktree a box lists in its repository never names another repository's folder to Paseo, and none is removed or made there", () => {
  const w = world();
  const [a, b] = [w.repository("a"), w.repository("b")];
  mkdirSync(join(b, "sub"));
  const one = join(w.kept(a), "one");
  assert.equal(w.paseo(a, ["worktree", "add", one, "-b", "one"]).status, 0);
  const head = w.box(a, "rev-parse", "HEAD");
  const entry = join(a, ".git", "worktrees", "x");
  mkdirSync(entry, { recursive: true });
  writeFileSync(join(entry, "HEAD"), "ref: refs/heads/release\n");
  writeFileSync(join(entry, "commondir"), "../..\n");
  w.box(a, "branch", "release");
  const theirs = join(w.kept(b), "tree");
  w.box(b, "worktree", "add", "-q", "--detach", theirs);
  const before = stateOf(w, b);
  const own = [a, "main", one, "one"];
  const listed = (end: string) =>
    [own.slice(0, 2), own.slice(2)]
      .map(([folder, branch]) =>
        [`worktree ${folder}`, `HEAD ${head}`, `branch refs/heads/${branch}`, "", ""].join(end),
      )
      .join("");
  const forms: [string[], string][] = [
    [["worktree", "list", "--porcelain", "-z"], listed("\0")],
    [["worktree", "list", "--porcelain"], listed("\n")],
    [["for-each-ref", "--format=%(refname)%00%(worktreepath)%00", "refs/heads/release"], "refs/heads/release\0\0\n"],
  ];
  // Every way to write it that Paseo or git could take for b's folder: as it is, from the folder git runs in, by a folder
  // that is there (its name ends with a line break) or that a box makes later, through a link, and with blanks or lines
  // Paseo cuts at. And a folder that is there and belongs to no repository, such as the daemon's home.
  mkdirSync(join(a, "n\n"));
  symlinkSync("../b/sub", join(a, "link"));
  mkdirSync(join(w.projects, "plain", "sub"), { recursive: true });
  const up = "../".repeat(20);
  for (const named of [
    b,
    join(b, "sub"),
    join(b, "gone"),
    theirs,
    w.home,
    w.projects,
    join(w.projects, "plain"),
    join(w.projects, "plain", "sub"),
    join(a, "link"),
    join(a, "link", "later"),
    `${up}${b.slice(1)}`,
    `${a}/n\n/../../b`,
    `${a}/nope/../../b`,
    ` ${b}`,
    `${b}/ `,
    `${a}/x\nworktree ${b}\nbranch refs/heads/release\ny`,
    `${a}/x\n\nworktree ${b}`,
  ]) {
    writeFileSync(join(entry, "gitdir"), `${named}/.git\n`);
    for (const [args, expected] of forms) {
      const r = w.paseo(a, args);
      // In this form a path with a line break ends at it: what is left of it is a folder of a's own. So is one that does
      // not begin with a slash: Git from 2.48 on reads it from the worktree's folder in a's git folder.
      const ownFolder = `${entry}/${named}`;
      const end = args.includes("-z") ? "\0" : "\n";
      const out = r.out
        .replace(`worktree ${a}/x\n\n`, "")
        .split(end + end)
        .filter((one) => !one.startsWith(`worktree ${ownFolder}${end}`))
        .join(end + end)
        .replace(`\0${ownFolder}\0`, "\0\0");
      assert.deepEqual([r.status, out], [0, expected], `${JSON.stringify(named)}: ${args.join(" ")}: ${r.err}`);
    }
  }
  for (const folder of [b, join(b, "sub"), theirs]) {
    writeFileSync(join(entry, "gitdir"), `${join(folder, ".git")}\n`);
    const removed = w.paseo(a, ["worktree", "remove", "--force", folder]);
    assert.ok(removed.status !== 0 && !removed.writes.some((path) => join(w.base, path).startsWith(b)), removed.err);
  }
  // A folder that is gone is nobody's: Paseo still tells its workspace by it.
  for (const folder of [join(w.projects, "gone"), join(w.kept(a), "gone")]) {
    writeFileSync(join(entry, "gitdir"), `${join(folder, ".git")}\n`);
    const r = w.paseo(a, forms[0]![0]);
    assert.ok(r.status === 0 && r.out.includes(`worktree ${folder}\0`), r.err);
  }
  // Only the forms Paseo reads, as each is read in its own way.
  for (const args of [
    ["worktree", "list"],
    ["for-each-ref", "--format=%(worktreepath)"],
    ["for-each-ref", "--format=%(refname)%00%(worktreepath)%00%(worktreepath)", "refs/heads/release"],
    ["for-each-ref", "--format=%(refname)%00%(worktreepath)%00 %(worktreepath)", "refs/heads/release"],
    [...forms[2]![0], "--format=%(worktreepath)"],
  ])
    assert.equal(w.paseo(a, args).status, 126, args.join(" "));
  // What git gave before it was killed is no answer, and one so long that Paseo would cut it is none either: cut in the
  // middle of a path, it names another folder.
  const long = `worktree ${a}\0locked ${"x".repeat(1024 * 1024)}\0\0worktree ${b}-and-more\0\0\0` + "0";
  for (const cut of ["", `worktree ${a}\0HEAD`, `worktree ${a}\0\0`, long]) {
    const worktrees = join(dirname(WRAPPER), "..", "git-worktrees.mjs");
    const r = spawnSync(process.execPath, [worktrees, "fields", join(a, ".git")], { encoding: "utf8", input: cut });
    assert.deepEqual([r.status, r.stdout], [126, ""], JSON.stringify(cut.slice(0, 200)));
  }
  // Paseo takes the folder for a new worktree from what git says of the repository; the rule goes by the repository itself.
  const made = w.paseo(a, ["worktree", "add", join(w.kept(b), "planted"), "-b", "planted"]);
  assert.ok(!made.writes.some((path) => path.startsWith(`worktrees/${worktreesHash(b)}`)), made.writes.join(" "));
  w.box(a, "worktree", "prune");
  assert.deepEqual(stateOf(w, b), before);
});

test("BM43: Paseo counts the unpushed commits of a worktree's submodules, also of one whose folder is gone, before it removes the worktree", () => {
  const w = world();
  const [a, lib] = [w.repository("a"), w.repository("lib")];
  w.box(a, "submodule", "add", "-q", lib, "lib");
  w.box(a, "commit", "-qm", "add lib");
  const tree = join(w.kept(a), "tree");
  w.box(a, "worktree", "add", "-q", tree, "-b", "work");
  w.box(tree, "submodule", "update", "-q", "--init");
  const script = `const { readWorktreeRisks } = await import(process.argv[1]);
const { statuses, unpushedSubmoduleCommits } = await readWorktreeRisks(process.argv[2], { includeNestedWorktrees: true });
console.log(JSON.stringify([statuses.map((s) => s.status), unpushedSubmoduleCommits]));`;
  /** What Paseo's own look before a removal finds, with the wrapper as its git. */
  const risks = () => {
    const module = pathToFileURL(join(PASEO, "utils", "worktree.js")).href;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script, module, tree], {
      encoding: "utf8",
      env: { ...w.daemonEnv, PATH: `${dirname(WRAPPER)}:${w.daemonEnv.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout) as unknown;
  };
  assert.deepEqual(risks(), [[""], 0]);
  w.box(join(tree, "lib"), "commit", "-q", "--allow-empty", "-m", "made here");
  w.box(tree, "commit", "-qam", "take it");
  assert.deepEqual(risks(), [[""], 1]);
  w.box(tree, "rm", "-q", "lib");
  w.box(tree, "commit", "-qm", "drop lib");
  assert.deepEqual(risks(), [[""], 1]);
  // One added in place keeps its git folder in its own.
  w.box(tree, "clone", "-q", lib, "inside");
  w.box(join(tree, "inside"), "commit", "-q", "--allow-empty", "-m", "made here too");
  w.box(tree, "add", "inside");
  w.box(tree, "commit", "-qm", "add inside");
  assert.deepEqual(risks(), [[""], 2]);
});
