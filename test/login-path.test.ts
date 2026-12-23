// The PATH of the host user's login shell (server/login-path.ts), with each kind of shell started directly instead of in
// its systemd unit; the unit itself: test/box-mode/setup.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProgramAnswer } from "../server/box-command";
import { readLoginPath } from "../server/login-path";
import { cliPathCommand } from "../shared/setup-checklist";
import { executable } from "./box-mode-machine";
import { tempDir } from "./temp-dir";

/** Runs what systemd-run would, as the user manager does: with the unit's HOME and a PATH of its own. */
const direct = {
  runHost: async (_program: string, argv: readonly string[]) => {
    const [program, ...args] = argv.slice(argv.indexOf("--") + 1);
    const HOME = argv.find((arg) => arg.startsWith("--setenv=HOME="))!.slice("--setenv=HOME=".length);
    const r = spawnSync(program!, args, { encoding: "utf8", env: { HOME, PATH: "/usr/bin:/bin" } });
    return new ProgramAnswer({ kind: "answer", answer: { code: r.status ?? 1, stdout: r.stdout } });
  },
};
const FIRST = "export PATH=/first:$PATH\n";

test("B175: the profile named is the first bash reads, `.profile` with none there and for sh; any other shell is not read", async () => {
  for (const [shell, files, profile] of [
    ["bash", [".bash_profile", ".bash_login", ".profile"], ".bash_profile"],
    ["bash", [".bash_login", ".profile"], ".bash_login"],
    ["bash", [".profile"], ".profile"],
    ["bash", [], ".profile"],
    ["sh", [".bash_profile", ".profile"], ".profile"],
  ] as const) {
    const home = tempDir("av-login-");
    for (const file of files) writeFileSync(join(home, file), FIRST, { mode: 0o644 });
    const read = await readLoginPath({ shell: `/bin/${shell}`, home }, [], direct);
    assert.ok(read.ok, JSON.stringify(read));
    assert.equal(read.profile, profile);
    assert.equal(read.path.startsWith("/first:"), files.length > 0, read.path);
  }
  for (const shell of ["/usr/bin/fish", null])
    assert.equal((await readLoginPath({ shell, home: "/" }, [], direct)).ok, false);
});

/**
 * zsh's start as far as it counts here, by bash, as CI has no zsh: `.zshenv` always from the home folder, then for a
 * login shell `.zprofile` from ZDOTDIR, else the home folder; then the command.
 */
const ZSH = `#!/bin/bash
[ ! -f "$HOME/.zshenv" ] || . "$HOME/.zshenv"
if [ "$1" = -l ]; then shift; f="\${ZDOTDIR:-$HOME}/.zprofile"; [ ! -f "$f" ] || . "$f"; fi
[ "$1" = -c ] && eval "$2"
`;

test("B175: zsh is read with `.zprofile`; one whose zshenv names another folder for its start files (ZDOTDIR) runs none of them and is not read, nor one where a later file does", async () => {
  const zsh = process.env.AGENTBOX_TEST_ZSH ?? join(tempDir("av-zsh-"), "zsh");
  if (process.env.AGENTBOX_TEST_ZSH === undefined) executable(zsh, ZSH);
  const home = tempDir("av-login-");
  writeFileSync(join(home, ".zprofile"), FIRST, { mode: 0o644 });
  const plain = await readLoginPath({ shell: zsh, home }, [], direct);
  assert.ok(plain.ok, JSON.stringify(plain));
  assert.equal(plain.profile, ".zprofile");
  assert.ok(plain.path.startsWith("/first:"), plain.path);

  for (const how of ["export ZDOTDIR=$HOME/z", "ZDOTDIR=$HOME/z"]) {
    mkdirSync(join(home, "z"), { recursive: true });
    writeFileSync(join(home, "z", ".zprofile"), 'echo ran >> "$HOME/ran"\n', { mode: 0o644 });
    writeFileSync(join(home, ".zshenv"), `${how}\n`, { mode: 0o644 });
    const elsewhere = await readLoginPath({ shell: zsh, home }, [], direct);
    assert.ok(!elsewhere.ok, how);
    assert.match(String(elsewhere.reason), /ZDOTDIR/);
    assert.throws(() => readFileSync(join(home, "ran")), /ENOENT/, how);
  }
  // Set by a later start file: the PATH does not count, as the files of that folder were not checked.
  writeFileSync(join(home, ".zshenv"), "");
  writeFileSync(join(home, ".zprofile"), `${FIRST}ZDOTDIR=$HOME/z\n`);
  const later = await readLoginPath({ shell: zsh, home }, [], direct);
  assert.ok(!later.ok);
  assert.match(String(later.reason), /ZDOTDIR/);
});

test("B175: the profile the copied command makes is one the plugin reads, also with a umask that lets the group write", async () => {
  const home = tempDir("av-login-");
  spawnSync("/bin/sh", ["-c", `umask 002; ${cliPathCommand(".profile")}`], {
    env: { HOME: home, PATH: "/usr/bin:/bin" },
  });
  assert.equal(statSync(join(home, ".profile")).mode & 0o022, 0);
  const read = await readLoginPath({ shell: "/bin/sh", home }, [], direct);
  assert.ok(read.ok, JSON.stringify(read));
  assert.equal(read.path.split(":")[0], join(home, ".local/lib/paseo-box/cli"));
});
