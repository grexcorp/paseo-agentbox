// box-mode/bin/git, the git wrapper of box mode, with stand-ins for setpriv and git, so it runs on any machine. What it
// closes under a real Landlock, with the real daemon in a real box: test/box-mode/git.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { BoxCommand } from "../server/box-command";
import { hostProfile } from "../server/host-profile";
import { Lifetime } from "../server/lifetime";
import { installDir } from "./install-dir";
import { tempDir } from "./temp-dir";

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

/** The C library of this machine's git, as its loader finds it. */
const LIBC = /=> (\/\S*\/libc\.so\.6) /.exec(execFileSync("ldd", ["/usr/bin/git"], { encoding: "utf8" }))![1]!;

/**
 * Runs the wrapper with `args`. The stand-in setpriv records its arguments and, like setpriv on a kernel without
 * Landlock, fails without running anything when `landlock` is false; with it, it runs the stand-in git.
 */
function run(
  args: string[],
  { landlock = true, env = {} as Record<string, string | undefined>, cwd = undefined as string | undefined } = {},
): Run {
  const dir = tempDir("pn02-wrapper-");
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
    BOX_MODE_GIT_LIBS: `${LIBC}\n/gone/libz.so.1\n`,
    BOX_MODE_GIT_FILTER: "/box-mode/git-seccomp.bpf",
    BOX_MODE_GIT_ROOTS: "/data/projects\n/data/worktrees\n",
  };
  const merged = { ...base, ...env };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  // Its folder lies in no repository; what the wrapper makes of one: test/box-mode-git-own-repository.test.ts.
  const r = spawnSync(WRAPPER, args, { cwd: cwd ?? dir, encoding: "utf8", env: merged as NodeJS.ProcessEnv });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    setpriv: existsSync(setprivArgs) ? readFileSync(setprivArgs, "utf8").split("\n").slice(0, -1) : undefined,
    gitRan: existsSync(gitMarker),
    allowProtocol: existsSync(allowProtocol) ? readFileSync(allowProtocol, "utf8") : undefined,
  };
}

test("git wrapper: git runs only under setpriv, with execute, read and write fixed, hooks and signing off and no transport", () => {
  const r = run(["-c", "core.quotepath=false", "status", "--porcelain"], { env: { GIT_ALLOW_PROTOCOL: "git:https" } });
  // Empty: git allows no transport at all, whatever the repository's config says (protocol.<name>.allow).
  assert.equal(r.allowProtocol, "");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.gitRan, true);
  assert.ok(r.setpriv);
  const write =
    "write-file,remove-dir,remove-file,make-char,make-dir,make-reg,make-sock,make-fifo,make-block,make-sym,refer";
  const end = r.setpriv.indexOf("--");
  const git = r.setpriv[end + 1]!;
  assert.deepEqual(r.setpriv.slice(end), [
    ...["--", git, "-c", "core.hooksPath=/dev/null"],
    ...["-c", "commit.gpgSign=false", "-c", "gpg.format=openpgp", "-c", "diff.submodule=short"],
    ...["-c", "core.quotepath=false", "status", "--porcelain"],
  ]);
  assert.deepEqual(r.setpriv.slice(0, 5), [
    "--no-new-privs",
    "--seccomp-filter",
    "/box-mode/git-seccomp.bpf",
    "--landlock-access",
    `fs:execute,read-file,read-dir,${write}`,
  ]);
  const options = r.setpriv.slice(5, end);
  const rules = options.filter((_, i) => i % 2 === 1);
  assert.deepEqual(
    options.filter((_, i) => i % 2 === 0),
    rules.map(() => "--landlock-rule"),
  );
  // Beside git's own programs only the system's settings and data, which are read, never a folder with its programs or
  // all its libraries: the loader could start one. Outside a repository nothing is written.
  const system =
    /^path-beneath:read-file(,read-dir:\/(etc|usr\/share|usr\/local\/(share|etc)|usr\/lib\/locale|sys\/devices\/system\/cpu)|:\/etc\/(gitconfig|localtime))$/;
  // What the C library loads by itself lies beside it.
  const beside = new RegExp(
    `^path-beneath:read-file(,read-dir)?:${dirname(LIBC)}/(gconv|libgcc_s\\.so\\.1|libnss_[a-z]+\\.so\\.2)$`,
  );
  assert.deepEqual(
    rules.filter((rule) => !system.test(rule) && !beside.test(rule)).sort(),
    [
      "path-beneath:execute,read-file:/lib64/ld-linux-x86-64.so.2",
      "path-beneath:execute,read-file:/usr/lib/git-core/git",
      `path-beneath:execute,read-file:${git}`,
      `path-beneath:read-file:${LIBC}`,
      "path-beneath:read-file:/dev/urandom",
      "path-beneath:write-file,read-file:/dev/null",
    ].sort(),
  );
  assert.ok(rules.includes("path-beneath:read-file,read-dir:/usr/share"));
});

test("git wrapper: without Landlock at run time setpriv fails and git does not run", () => {
  const r = run(["status"], { landlock: false });
  assert.notEqual(r.status, 0);
  assert.equal(r.gitRan, false);
  assert.match(r.stderr, /landlock/);
});

test("git wrapper: without what the starter sets it runs nothing", () => {
  for (const key of [
    "BOX_MODE_SETPRIV",
    "BOX_MODE_GIT",
    "BOX_MODE_GIT_SELF",
    "BOX_MODE_GIT_FILTER",
    "BOX_MODE_GIT_ROOTS",
  ]) {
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

const BACKGROUND = [
  ...["-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "fetch.writeCommitGraph=false"],
  ...["fetch", "--dry-run", "--porcelain", "--prune", "--no-recurse-submodules", "origin"],
];

/** Runs the wrapper against a stand-in plugin on a socket that answers `answer` (null: ends without one). */
async function runWithPlugin(
  args: string[],
  answer: object | null,
): Promise<{ status: number | null; stdout: string; stderr: string; asked: unknown[] }> {
  const dir = tempDir("b163-wrapper-");
  const socket = join(dir, "git.sock");
  const asked: unknown[] = [];
  const server = createServer({ allowHalfOpen: true }, (client) => {
    client.setEncoding("utf8").once("data", (line: string) => {
      asked.push(JSON.parse(line));
      client.end(answer === null ? "" : JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  try {
    const none = "/nonexistent";
    const child = spawn(WRAPPER, args, {
      cwd: dir,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        BOX_MODE_SETPRIV: none,
        BOX_MODE_GIT: none,
        BOX_MODE_GIT_SELF: none,
        BOX_MODE_GIT_FILTER: none,
        BOX_MODE_GIT_ROOTS: none,
        BOX_MODE_GIT_SOCKET: socket,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
    assert.deepEqual(asked, [{ cwd: realpathSync(dir), args }]);
    return { status, stdout, stderr, asked };
  } finally {
    server.close();
  }
}

test("git wrapper: a fetch, pull or push goes to the plugin with its folder and arguments, whose answer is the wrapper's", async () => {
  for (const args of [
    ["pull"],
    ["-c", "core.quotepath=false", "push", "origin", "HEAD:refs/heads/a b"],
    ["fetch", "x"],
  ]) {
    const r = await runWithPlugin(args, { code: 3, stdout: "out\n", stderr: "err\n" });
    assert.deepEqual([r.status, r.stdout, r.stderr], [3, "out\n", "err\n"], args.join(" "));
  }
});

test("git wrapper: a fetch, pull or push never runs git here, and without the plugin it fails with one sentence", async () => {
  for (const args of [["pull"], ["fetch", "origin"], ["push", "origin", "main"]]) {
    const r = run(args, { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
    assert.equal(r.setpriv, undefined, args.join(" "));
    assert.equal(r.status, 128, r.stderr);
    assert.match(r.stderr, /^Agentbox: the plugin does not answer, .*\n$/);
  }
  const ended = await runWithPlugin(["pull"], null);
  assert.equal(ended.status, 128);
  assert.match(ended.stderr, /^Agentbox: the plugin does not answer, .*\n$/);
});

test("git wrapper: Paseo's background fetch reaches the plugin and is always nothing new, also without the plugin", async () => {
  for (const answer of [{ code: 1, stdout: "* a b refs/x\n", stderr: "Agentbox: no\n" }, null]) {
    const r = await runWithPlugin(BACKGROUND, answer);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  }
  const alone = run(BACKGROUND);
  assert.deepEqual([alone.status, alone.stdout, alone.stderr, alone.setpriv], [0, "", "", undefined]);
});

test("git wrapper: a fetch behind another option than -c goes to git under the sandbox", () => {
  const r = run(["-C", "/data/projects/p", "fetch", "--dry-run", "--porcelain", "origin"]);
  assert.ok(r.setpriv);
  assert.equal(r.gitRan, true);
});

/** What the wrapper says to a plugin from a Git source, after its own prefix. */
const NO_GIT_PLUGINS =
  "Box mode does not install or update plugins from a Git source; use the plugin's npm package if it has one " +
  '(Agentbox, docs/setup.md, "Box mode: plugins from a Git source").';

test("git wrapper: each call Paseo makes over the network for a plugin from a Git source ends with one sentence, and what reads an installed one runs", () => {
  const home = realpathSync(tempDir("b236-home-"));
  const [plugins, staging, installed] = ["plugins", "plugins/.staging/id", "plugins/a-plugin/id/checkout"].map((at) =>
    join(home, at),
  ) as [string, string, string];
  // A project of the same shape is none of Paseo's plugins.
  const project = join(realpathSync(tempDir("b236-project-")), "plugins/.staging/id");
  for (const folder of [staging, installed, project]) mkdirSync(folder, { recursive: true });
  const own = ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false"];
  const remote = "https://paseo.invalid/plugin.git";
  for (const [cwd, args] of [
    [staging, ["clone", "--no-checkout", "--filter=blob:none", "--", remote, join(staging, "checkout")]],
    [staging, ["checkout", "--detach", "0".repeat(40)]],
    [staging, ["submodule", "update", "--init", "--recursive"]],
    [plugins, ["ls-remote", "--symref", "--", remote, "HEAD"]],
  ] as const) {
    const here = run([...own, ...args], { cwd, env: { PASEO_HOME: home } });
    assert.deepEqual(
      [here.status, here.stdout, here.stderr],
      [126, "", `git (box mode): ${NO_GIT_PLUGINS}\n`],
      args[0],
    );
    assert.equal(here.setpriv, undefined, args[0]);
    for (const [at, PASEO_HOME] of [
      [project, home],
      [cwd, undefined],
    ] as const) {
      const elsewhere = run([...own, ...args], { cwd: at, env: { PASEO_HOME } });
      assert.equal(elsewhere.gitRan, true, `${args[0]} in ${at}`);
      assert.equal(elsewhere.allowProtocol, "", args[0]);
    }
  }
  for (const args of [
    ["rev-parse", "--verify", "HEAD"],
    ["merge-base", "--is-ancestor", "--", "a", "b"],
  ])
    assert.equal(run([...own, ...args], { cwd: installed, env: { PASEO_HOME: home } }).gitRan, true, args[0]);
});

test("git wrapper: Paseo's own install of a plugin from a Git source fails with that sentence and without the address's credentials", () => {
  const env = daemonWithIdentity();
  const paseoHome = realpathSync(tempDir("b236-paseo-"));
  const sources = join(
    import.meta.dirname,
    "../node_modules/@getpaseo/server/dist/server/server/plugins/managed-source.js",
  );
  const install = `const { ManagedPluginSources } = await import(${JSON.stringify(sources)});
    await new ManagedPluginSources(process.env.PASEO_HOME)
      .prepareInstall({ source: "https://ada:hunter2@127.0.0.1:1/plugin.git" })
      .then(() => console.log("installed"), (error) => console.log(error.message));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", install], {
    encoding: "utf8",
    env: { ...env, PASEO_HOME: paseoHome },
  });
  assert.match(r.stdout, /^Git command failed: /, r.stderr);
  assert.ok(r.stdout.includes(NO_GIT_PLUGINS), r.stdout);
  assert.doesNotMatch(r.stdout + r.stderr, /hunter2|Permission denied/);
});

/** The daemon's environment with the real wrapper first in its PATH, a real git and a setpriv that runs it. */
function daemonWithIdentity(): NodeJS.ProcessEnv {
  const dir = installDir("b164-wrapper-");
  // A copy of the wrapper where no one else may write: the program check refuses one below a folder others may.
  const bin = join(dir, "bin");
  mkdirSync(bin, { mode: 0o755 });
  copyFileSync(WRAPPER, join(bin, "git"));
  chmodSync(join(bin, "git"), 0o755);
  const setpriv = join(dir, "setpriv");
  writeFileSync(setpriv, `#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done; shift; exec "$@"\n`);
  chmodSync(setpriv, 0o755);
  writeFileSync(join(dir, ".gitconfig"), "[user]\n\tname = Ada Example\n");
  return {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: dir,
    BOX_MODE_SETPRIV: setpriv,
    BOX_MODE_GIT: "/usr/bin/git",
    BOX_MODE_GIT_SELF: "/usr/lib/git-core/git",
    BOX_MODE_GIT_LOADER: "",
    BOX_MODE_GIT_FILTER: "/box-mode/git-seccomp.bpf",
    BOX_MODE_GIT_ROOTS: "/data/projects\n",
    AGENTBOX_BOX_HOMES: "/data/box-homes",
  };
}

/** What `gitGlobal` answers for `key` with the daemon's environment `daemonEnv`. */
async function gitGlobal(daemonEnv: NodeJS.ProcessEnv, key: "user.name" | "user.email"): Promise<string> {
  const command = new BoxCommand({ daemonEnv, profile: hostProfile(daemonEnv), lifetime: new Lifetime() });
  return (await command.gitGlobal(key)).read({
    refused: (reason) => `refused: ${String(reason)}`,
    failed: (reason) => `failed: ${String(reason)}`,
    answer: (value) => `answer: ${value}`,
  });
}

test("B164: in box mode the plugin reads the daemon user's Git identity through the real wrapper, also in box mode it refuses", async () => {
  const daemonEnv = daemonWithIdentity();
  assert.equal(await gitGlobal(daemonEnv, "user.name"), "answer: Ada Example");
  assert.equal(await gitGlobal(daemonEnv, "user.email"), "answer: null");
  const refused = { ...daemonEnv };
  delete refused.AGENTBOX_BOX_HOMES;
  assert.equal(hostProfile(refused).kind, "refused");
  assert.equal(await gitGlobal(refused, "user.name"), "answer: Ada Example");
});

test("BM8: the plugin's look for a repository's remote before a background fetch runs in the folder, so the wrapper lets git read it", async () => {
  const daemonEnv = daemonWithIdentity();
  const root = realpathSync(tempDir("bm8-look-"));
  const project = join(root, "web");
  const plain = { env: { PATH: "/usr/bin:/bin", HOME: root } };
  assert.equal(spawnSync("/usr/bin/git", ["init", "-q", project], plain).status, 0);
  const url = ["-C", project, "remote", "add", "origin", "https://git.example.com/web.git"];
  assert.equal(spawnSync("/usr/bin/git", url, plain).status, 0);
  // As Landlock has it: git runs only where a rule lets it read the project.
  const setpriv = join(daemonEnv.HOME!, "setpriv-holding");
  writeFileSync(
    setpriv,
    `#!/bin/sh\ncase "$*" in *"path-beneath:read-file,"*":${project} "* | *":${project}/.git/config "*) ;; *) exit 1 ;; esac\n` +
      `while [ "$1" != -- ]; do shift; done; shift; exec "$@"\n`,
  );
  chmodSync(setpriv, 0o755);
  const env = { ...daemonEnv, BOX_MODE_SETPRIV: setpriv, BOX_MODE_GIT_ROOTS: `${root}\n` };
  const command = new BoxCommand({ daemonEnv: env, profile: hostProfile(env), lifetime: new Lifetime() });
  assert.equal(await command.repoWithRemote(project, "origin"), join(project, ".git"));
  assert.equal(await command.repoWithRemote(root, "origin"), null);
  assert.equal(await command.repoWithRemote(join(root, "gone"), "origin"), null);
});

test("B164: outside box mode the Git the plugin asks gets none of the wrapper's variables", async () => {
  const dir = installDir("b164-host-");
  writeFileSync(join(dir, "git"), "#!/bin/sh\nenv | grep -c '^BOX_MODE_' || true\n");
  chmodSync(join(dir, "git"), 0o755);
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${dir}:/usr/bin:/bin`,
    HOME: dir,
    BOX_MODE_SETPRIV: "/usr/bin/setpriv",
    BOX_MODE_GIT: "/usr/bin/git",
    BOX_MODE_GIT_SELF: "/usr/lib/git-core/git",
    BOX_MODE_GIT_LOADER: "/lib64/ld-linux-x86-64.so.2",
    BOX_MODE_GIT_FILTER: "/box-mode/git-seccomp.bpf",
  };
  assert.equal(hostProfile(daemonEnv).kind, "host");
  assert.equal(await gitGlobal(daemonEnv, "user.name"), "answer: 0");
});
