// Box mode (box-mode/paseo-daemon.sh): the real Paseo daemon (@getpaseo/cli), started by the plugin's starter,
// spoken to with Paseo's own client (@getpaseo/client), against a real rootless Podman box (test/box-mode/daemon.ts
// has the setup and its layout); and the host user's `paseo` through box-mode/paseo-cli.sh against that daemon. Not part of `npm test` (it needs Podman, user namespaces, `nosymfollow`, Landlock and
// setpriv >= 2.40): `npm run test:box-mode`, and CI's job `box-mode-tests` on every pull request. A missing kernel feature
// fails the run, it never skips it.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BOX_HOME } from "../../server/podman-boxes";
import { transcriptsSlug } from "../../server/built-in-boxes";
import {
  CLI_WRAPPER,
  daemonPids,
  listAsBox,
  sh,
  PASEO,
  STARTER,
  startBoxDaemon,
  type BoxDaemon,
  type Client,
} from "./daemon";

const ROOT = join(import.meta.dirname, "..", "..");
const RACE_SAVES = 3000;
/** The starter the unit names: root's, but the daemon's PATH holds the checkout's box-mode/bin, which is not. */
const BOX_STARTER = "/usr/bin/true";
/** The preview base the unit names (B91). */
const PREVIEW_BASE = "https://box.example.com";
/** The built-in box whose home the box mounts, for the history link. */
const BOX_NAME = "b1";

let daemon: BoxDaemon | undefined;
let project = "";
let projects = "";
let outside = "";
let worktree = "";

/** A worktree's working folder in Paseo's worktrees folder, where an agent of the project runs. */
function worktreeOf(worktrees: string): string {
  return join(worktrees, "abcd1234", "feature");
}

before(async () => {
  daemon = await startBoxDaemon("pn01", {
    // A hardened starter named in the unit: only the daemon gets it, Paseo itself does nothing with it.
    env: { AGENT_VAULT_BOX_STARTER: BOX_STARTER },
    // The base of the built-in boxes' previews, as the unit names it: the daemon gets it as AGENT_VAULT_PREVIEW_BASE.
    starterArgs: ["--preview-base", PREVIEW_BASE],
    boxHome: BOX_NAME,
    // The history links as *Create Box* and a start in a worktree make them in box mode (`historyLink` in
    // server/built-in-boxes.ts): the daemon's `~/.claude/projects/<folder name>` (its HOME is PASEO_HOME) points into
    // the box's home, with one transcript; one for the project folder, one for a worktree's working folder.
    files: (layout) => {
      mkdirSync(join(layout.home, ".claude", "projects"), { recursive: true });
      for (const folder of [layout.project, worktreeOf(layout.worktrees)]) {
        const slug = transcriptsSlug(folder);
        const inHome = join(layout.boxHomes, BOX_NAME, ".claude", "projects", slug);
        mkdirSync(inHome, { recursive: true });
        writeFileSync(join(inHome, "s.jsonl"), "transcript\n");
        symlinkSync(inHome, join(layout.home, ".claude", "projects", slug));
      }
      const slug = transcriptsSlug(layout.project);
      // Where the box's links below point: a transcript outside every data root, which must stay as it is.
      mkdirSync(join(layout.outside, "projects", slug), { recursive: true });
      writeFileSync(join(layout.outside, "projects", slug, "s.jsonl"), "outside\n");
    },
    // What the box wrote before the daemon starts: a private file, a link inside the project, a link out of it.
    box: (inBox, layout) => {
      inBox(
        [
          "cd /projects/p1",
          "umask 077",
          "printf 'secret\\n' > secret.txt",
          "mkdir sub && printf 'inside\\n' > sub/target.txt",
          "ln -s sub/target.txt link-in",
          `ln -s ${layout.outside}/host-secret.txt link-out`,
          "mkdir race && printf 'race\\n' > race/f.txt",
        ].join(" && "),
      );
    },
  });
  ({ project, projects, outside } = daemon);
  worktree = worktreeOf(daemon.worktrees);
});

after(async () => {
  await daemon?.stop();
});

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

function inBox(script: string): string {
  assert.ok(daemon, "no daemon");
  return daemon.inBox(script);
}

test("box mode: the explorer lists a box project, without the link out of it", async () => {
  const listing = await c().listDirectory(project, ".");
  const names = listing.entries.map((entry) => entry.name).sort();
  // Paseo leaves out an entry whose real path is outside the project (`buildEntryPayload`), box mode or not.
  assert.deepEqual(names, ["link-in", "race", "secret.txt", "sub"]);
});

test("box mode: a PASEO_HOME inside a data root refuses the start, as the box could change the daemon's config", () => {
  const inside = join(project, ".paseo");
  inBox("mkdir /projects/p1/.paseo");
  assert.ok(daemon);
  const r = spawnSync(
    STARTER,
    ["--home", inside, "--root", projects, "--paseo", PASEO, "--podman-socket", daemon.socket],
    {
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  assert.equal(r.status, 78, r.stderr);
  assert.match(r.stderr, /^Box mode: PASEO_HOME .* lies in the data root .*; nothing was started\.$/m);
  inBox("rmdir /projects/p1/.paseo");
});

test("box mode: the daemon gets the box starter the unit names, no hardened path the check outside did not find, and the box homes' folder, which Paseo's git may not write", () => {
  assert.ok(daemon);
  const { home, boxHomes } = daemon;
  const pids = daemonPids(home);
  assert.ok(pids.length > 0, "no daemon process");
  for (const pid of pids) {
    // It runs as the box's uid: only root of the namespace may read its environment.
    const r = spawnSync("podman", ["unshare", "cat", `/proc/${pid}/environ`], { encoding: "latin1" });
    assert.equal(r.status, 0, r.stderr);
    const env = r.stdout.split("\0");
    assert.ok(env.includes(`AGENT_VAULT_BOX_STARTER=${BOX_STARTER}`), env.join(" "));
    assert.equal(env.filter((line) => line.startsWith("AGENT_VAULT_BOX_STARTER_HARDENED=")).length, 0);
    // The plugin finds box mode by it and makes the built-in boxes' homes there.
    assert.ok(env.includes(`AGENT_VAULT_BOX_HOMES=${boxHomes}`), env.join(" "));
    // And the preview base the unit names (B91), which the starter checked.
    assert.ok(env.includes(`AGENT_VAULT_PREVIEW_BASE=${PREVIEW_BASE}`), env.join(" "));
    // Paseo's git may not write there: a repository one box set up must not lead it into another box's home.
    const gitRoots = env.find((line) => line.startsWith("BOX_MODE_GIT_ROOTS="))?.slice("BOX_MODE_GIT_ROOTS=".length);
    assert.equal(gitRoots, `${daemon.projects}\n${daemon.worktrees}\n`);
  }
});

test("box mode: the explorer reads a 0600 file the box wrote", async () => {
  const file = await c().readFile(project, "secret.txt");
  assert.equal(Buffer.from(file.bytes).toString(), "secret\n");
});

test("box mode: the explorer reads a link that stays in the project", async () => {
  const file = await c().readFile(project, "link-in");
  assert.equal(Buffer.from(file.bytes).toString(), "inside\n");
});

test("box mode: the explorer does not read a link out of the project", async () => {
  await assert.rejects(c().readFile(project, "link-out"));
});

test("box mode: a save with the current revision is written, a stale one is refused", async () => {
  const before = await c().readFile(project, "secret.txt");
  const saved = await c().writeFile({
    cwd: project,
    path: "secret.txt",
    content: "saved by paseo\n",
    expectedModifiedAt: before.modifiedAt,
    expectedRevision: before.revision,
  });
  assert.equal(saved.status, "written", JSON.stringify(saved));
  assert.equal(inBox("cat /projects/p1/secret.txt"), "saved by paseo\n");
  const stale = await c().writeFile({
    cwd: project,
    path: "secret.txt",
    content: "stale\n",
    expectedModifiedAt: before.modifiedAt,
    expectedRevision: before.revision,
  });
  assert.equal(stale.status, "conflict", JSON.stringify(stale));
});

test("box mode: the explorer creates a file, and the box writes it and the saved file afterwards", async () => {
  const created = await c().createFileEntry({ cwd: project, parentPath: ".", name: "new.txt", kind: "file" });
  assert.equal(created.success, true, JSON.stringify(created));
  inBox("printf 'box\\n' >> /projects/p1/new.txt && printf 'box\\n' >> /projects/p1/secret.txt");
  assert.equal(inBox("cat /projects/p1/new.txt"), "box\n");
  assert.equal(inBox("tail -n 1 /projects/p1/secret.txt"), "box\n");
  // Both stay the box's files: owner is the box's user, as the box sees it.
  assert.equal(inBox("stat -c %u /projects/p1/new.txt /projects/p1/secret.txt"), "1000\n1000\n");
  assert.equal(inBox("stat -c %a /projects/p1/secret.txt"), "600\n");
});

test("box mode: while the box swaps a folder and a link to outside, no save lands outside the data roots", async () => {
  const before = listAsBox(outside);
  // The box swaps race/ between a folder and a link to `outside` as fast as it can, until the saves are done.
  assert.ok(daemon, "no daemon");
  const swapper = daemon.spawnInBox(
    `cd /projects/p1 && while [ ! -e /projects/stop ]; do ` +
      `mv race race.d && ln -s ${outside} race; rm race && mv race.d race; done`,
  );
  let written = 0;
  try {
    for (let i = 0; i < RACE_SAVES; i++) {
      const version = await c()
        .readFile(project, "race/f.txt")
        .catch(() => undefined);
      const result = await c()
        .writeFile({
          cwd: project,
          path: "race/f.txt",
          content: `save ${i}\n`,
          expectedModifiedAt: version?.modifiedAt ?? new Date(0).toISOString(),
          expectedRevision: version?.revision,
        })
        .catch(() => undefined);
      if (result?.status === "written") written++;
      await c()
        .createFileEntry({ cwd: project, parentPath: "race", name: `c${i}`, kind: "file" })
        .catch(() => undefined);
    }
  } finally {
    inBox("touch /projects/stop");
    await new Promise((resolve) => swapper.on("close", resolve));
  }
  assert.deepEqual(listAsBox(outside), before, "a save or a create landed outside the data roots");
  // The race ran against real saves, not only refusals.
  assert.ok(written > 0, "no save was written at all");
});

/** Runs `paseo` as the host user through box-mode/paseo-cli.sh, as a user's terminal would. */
function hostPaseo(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(CLI_WRAPPER, args, {
    cwd: daemon?.base,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${join(ROOT, "node_modules", ".bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
      PASEO_HOME: daemon?.home,
    },
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("box mode: the host user's paseo ls --json reaches the daemon through the wrapper", () => {
  const r = hostPaseo(["ls", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Array.isArray(JSON.parse(r.stdout)), r.stdout);
});

test("box mode: the host user's paseo gets an argument with a space and a $ unchanged, after the daemon's answer", () => {
  const id = "agent 1 costs $HOME and $(id)";
  // The CLI asks the daemon for this agent, and only after its answer names the id it was given.
  const r = hostPaseo(["inspect", id, "--json"]);
  assert.notEqual(r.status, 0);
  // Paseo writes the error as JSON with --json; on stdout or stderr, whichever it chose.
  const answer = JSON.parse(r.stdout.trim() || r.stderr) as { error?: { code?: string; message?: string } };
  assert.equal(answer.error?.code, "AGENT_NOT_FOUND", r.stdout + r.stderr);
  assert.ok(answer.error?.message?.endsWith(`: ${id}`), r.stdout + r.stderr);
});

/** Claude Code's folder name for the project's transcripts. */
function slugOf(): string {
  return transcriptsSlug(project);
}

/**
 * The daemon's history link for the project folder (or for `folder`, a worktree's working folder), and the
 * transcripts' folder as the box sees it.
 */
function history(folder = project): { link: string; inBox: string } {
  assert.ok(daemon, "no daemon");
  const slug = transcriptsSlug(folder);
  return {
    link: join(daemon.home, ".claude", "projects", slug),
    inBox: `${BOX_HOME}/.claude/projects/${slug}`,
  };
}

/** Reads `path` as the daemon does (Paseo reads a transcript with readFile and a read stream): its output or the error. */
function readAsDaemon(path: string): { status: number | null; stdout: string; stderr: string } {
  assert.ok(daemon, "no daemon");
  return daemon.asDaemon(`cat -- '${path}'`);
}

/** Appends to `path` as a rewind does (Paseo's rewind appends to the transcript with appendFile). */
function appendAsDaemon(path: string): { status: number | null; stdout: string; stderr: string } {
  assert.ok(daemon, "no daemon");
  return daemon.asDaemon(`printf 'rewind\\n' >> '${path}'`);
}

test("box mode: the daemon reads (a resume) and appends to (a rewind) a transcript through the history link into the box's home, of the project folder and of a worktree", () => {
  for (const at of [project, worktree]) {
    const { link, inBox: folder } = history(at);
    const read = readAsDaemon(`${link}/s.jsonl`);
    assert.equal(read.status, 0, read.stderr);
    assert.equal(read.stdout, "transcript\n", at);
    const appended = appendAsDaemon(`${link}/s.jsonl`);
    assert.equal(appended.status, 0, appended.stderr);
    assert.equal(inBox(`cat ${folder}/s.jsonl`), "transcript\nrewind\n", at);
  }
});

test("box mode: a rewind's fork file, new beside the transcript, is made through the history link in the box's home as the box's user, of the project folder and of a worktree", () => {
  for (const at of [project, worktree]) {
    const { link, inBox: folder } = history(at);
    // The fork is a new `<session>.jsonl` beside the transcript, written with the same appendFile, which creates it
    // (`projectFolderSessionStore` in @getpaseo/server's claude/rewind.js).
    const fork = appendAsDaemon(`${link}/fork.jsonl`);
    assert.equal(fork.status, 0, fork.stderr);
    try {
      assert.equal(inBox(`cat ${folder}/fork.jsonl`), "rewind\n", at);
      assert.equal(inBox(`stat -c %u ${folder}/fork.jsonl`), inBox("id -u"), at);
    } finally {
      inBox(`rm -f ${folder}/fork.jsonl`);
    }
  }
});

test("box mode: a link the box puts in its transcripts' folder leads neither a read nor a rewind out of the box", () => {
  assert.ok(daemon, "no daemon");
  const { link, inBox: folder } = history();
  const config = join(daemon.home, "config.json");
  const asBox = (path: string) => sh("podman", ["unshare", "cat", path]);
  const before = {
    outside: listAsBox(outside),
    transcript: asBox(join(outside, "projects", slugOf(), "s.jsonl")),
    config: asBox(config),
  };
  // Each way the box can point the daemon's path elsewhere: the transcript, its folder, and `.claude` above them.
  // `writes`: the transcript a rewind appends to, and a new one (a fork) where the box replaced a folder on the way.
  const cases: { name: string; swap: string; back: string; writes: string[] }[] = [
    {
      name: "a link in place of the transcript, to the daemon's own config",
      swap: `mv ${folder}/s.jsonl ${folder}/s.keep && ln -s ${config} ${folder}/s.jsonl`,
      back: `rm ${folder}/s.jsonl && mv ${folder}/s.keep ${folder}/s.jsonl`,
      writes: ["s.jsonl"],
    },
    {
      name: "a link in place of the transcripts' folder, to one outside every data root",
      swap: `mv ${folder} ${folder}.keep && ln -s ${outside}/projects/${slugOf()} ${folder}`,
      back: `rm ${folder} && mv ${folder}.keep ${folder}`,
      writes: ["s.jsonl", "new.jsonl"],
    },
    {
      name: "a link in place of .claude, to a folder outside every data root",
      swap: `mv ${BOX_HOME}/.claude ${BOX_HOME}/.claude.keep && ln -s ${outside} ${BOX_HOME}/.claude`,
      back: `rm ${BOX_HOME}/.claude && mv ${BOX_HOME}/.claude.keep ${BOX_HOME}/.claude`,
      writes: ["s.jsonl", "new.jsonl"],
    },
  ];
  for (const c of cases) {
    inBox(c.swap);
    try {
      const read = readAsDaemon(`${link}/s.jsonl`);
      assert.notEqual(read.status, 0, `${c.name}: the daemon read ${JSON.stringify(read.stdout)}`);
      assert.match(read.stderr, /symbolic links/i, `${c.name}: ${read.stderr}`);
      for (const file of c.writes) {
        const write = appendAsDaemon(`${link}/${file}`);
        assert.notEqual(write.status, 0, `${c.name}: the daemon wrote ${file} through the box's link`);
        assert.match(write.stderr, /symbolic links/i, `${c.name}: ${write.stderr}`);
      }
    } finally {
      inBox(c.back);
    }
  }
  const after = {
    outside: listAsBox(outside),
    transcript: asBox(join(outside, "projects", slugOf(), "s.jsonl")),
    config: asBox(config),
  };
  assert.deepEqual(after, before);
});
