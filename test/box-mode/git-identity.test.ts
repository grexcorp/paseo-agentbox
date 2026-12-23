// B164: the Git identity of the daemon in box mode (box-mode/paseo-daemon-ns.sh, checks.sh `hand_git_identity`): a
// commit from the app has the host user's name and e-mail as they were at the daemon's last start, and nothing else of
// the host user's Git configuration comes with them. The host user's HOME is a folder of the test's. In a built-in
// box: test/box-mode/own-starter.test.ts. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../temp-dir";
import { sh, startBoxDaemon, type BoxDaemon } from "./daemon";

let daemon: BoxDaemon | undefined;
let hostHome = "";
/** A repository without an identity of its own, and one with. */
let plain = "";
let own = "";

function d(): BoxDaemon {
  assert.ok(daemon, "no daemon");
  return daemon;
}

/** The host user's Git configuration: the identity's lines, and an alias that must stay the host user's. */
function hostGit(...user: string[]): void {
  writeFileSync(join(hostHome, ".gitconfig"), `[user]\n${user.join("\n")}\n[alias]\n\thost = status\n`);
}

/** Runs `script` as the daemon's user; its output. */
function asDaemon(script: string): string {
  const r = d().asDaemon(script);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout;
}

/** The daemon's global Git value of `key`, empty when not set. */
const daemonGit = (key: string): string =>
  asDaemon(`HOME='${d().home}' /usr/bin/git config --global --get ${key} || [ $? = 1 ]`).trim();

let commits = 0;
/** Changes `repo` and commits it from the app; the commit's author and committer. */
async function commitFromApp(repo: string): Promise<string> {
  const message = `commit ${++commits} from the app`;
  asDaemon(`echo ${commits} > '${repo}/a.txt'`);
  const commit = await d().client.checkoutCommit(repo, { message, addAll: true });
  assert.equal(commit.success, true, `${JSON.stringify(commit)}\n${d().output()}`);
  return asDaemon(`/usr/bin/git -C '${repo}' log -1 --format='%s|%an <%ae>|%cn <%ce>'`)
    .trim()
    .replace(`${message}|`, "");
}

before(async () => {
  hostHome = tempDir("b164-home-");
  hostGit("\tname = Ada Example", "\temail = ada@example.com");
  daemon = await startBoxDaemon("b164", {
    hostHome,
    files: (layout) => {
      plain = join(layout.projects, "plain");
      own = join(layout.projects, "own");
      for (const repo of [plain, own]) {
        mkdirSync(repo);
        sh("git", ["init", "--quiet", "-b", "main", repo]);
      }
      sh("git", ["-C", own, "config", "user.name", "Project"]);
      sh("git", ["-C", own, "config", "user.email", "project@example.com"]);
      writeFileSync(join(layout.home, ".gitconfig"), "[core]\n\tabbrev = 12\n");
    },
  });
});

after(async () => {
  await daemon?.stop();
});

test("B164 box mode: a commit from the app has the host user's Git name and e-mail, and no other setting of theirs reaches the daemon", async () => {
  assert.equal(await commitFromApp(plain), "Ada Example <ada@example.com>|Ada Example <ada@example.com>");
  assert.equal(daemonGit("alias.host"), "");
  assert.equal(daemonGit("core.abbrev"), "12");
});

test("B164 box mode: an identity in the project's own Git configuration wins", async () => {
  assert.equal(await commitFromApp(own), "Project <project@example.com>|Project <project@example.com>");
});

test("B164 box mode: a value changed on the host holds after the daemon's restart, one no longer set there stays, and the daemon's other settings stay", async () => {
  hostGit("\tname = Ada Changed");
  await d().restart();
  assert.equal(await commitFromApp(plain), "Ada Changed <ada@example.com>|Ada Changed <ada@example.com>");
  assert.equal(daemonGit("core.abbrev"), "12");
});

test("B164 box mode: a .gitconfig in PASEO_HOME that links to a file of the host user's leaves that file as it is, and the daemon starts", async () => {
  const file = join(hostHome, "linked");
  const text = "[user]\n\tname = Untouched\n";
  writeFileSync(file, text, { mode: 0o644 });
  // The boxes' user may pass through the folder and read the file, but the file is the host user's.
  sh("chmod", ["755", hostHome]);
  asDaemon(`rm '${d().home}/.gitconfig' && ln -s '${file}' '${d().home}/.gitconfig'`);
  await d().restart();
  assert.equal(readFileSync(file, "utf8"), text);
  assert.match(
    d().output(),
    /^Box mode could not write the Git user\.name for the daemon; the daemon keeps its own\.$/m,
  );
});
