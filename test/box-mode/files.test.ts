// Box mode (box-mode/paseo-daemon.sh): the real Paseo daemon (@getpaseo/cli), started by the plugin's starter,
// spoken to with Paseo's own client (@getpaseo/client), against a real rootless Podman box; and the host user's
// `paseo` through box-mode/paseo-cli.sh against that daemon. Not part of `npm test`
// (it needs Podman, user namespaces, `nosymfollow`, Landlock and setpriv >= 2.40): `npm run test:box-mode`, and CI's
// job `box-mode` on every pull request. A missing kernel feature fails the run, it never skips it.
//
// Layout under one temporary folder, all owned by the box's on-disk uid except `base` itself:
//   projects/p1   data root 1, the project the box works in (mounted into the box at /projects)
//   worktrees     data root 2 (empty, only to show the starter takes several roots)
//   home          PASEO_HOME of the daemon
//   outside       a folder the box's uid may write, outside every data root: no write may ever land here
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHostClient } from "@getpaseo/client/node";
import { until } from "../harness";

const ROOT = join(import.meta.dirname, "..", "..");
const STARTER = join(ROOT, "box-mode", "paseo-daemon.sh");
const PASEO = join(ROOT, "node_modules", ".bin", "paseo");
const CLI_WRAPPER = join(ROOT, "box-mode", "paseo-cli.sh");
// A small image, pinned by digest (busybox 1.37, its multi-platform index) so a new push under the tag changes nothing.
const IMAGE = "docker.io/library/busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028";
// `--user 1000` in a `--userns=nomap` box: on disk subuid start + 1000. Only the setup of this test names it; the
// starter is never told a uid and derives it from the owner on disk.
const BOX_USER = "1000:1000";
const NS_UID_OF_BOX_USER = "1001";
const RACE_SAVES = 3000;
/** How long the daemon may take to start in the box, a fresh CI machine included. */
const DAEMON_START_MS = 90_000;

type Client = ReturnType<typeof createHostClient>;

let base = "";
let projects = "";
let project = "";
let outside = "";
let home = "";
let box = "";
let daemon: ChildProcess | undefined;
let daemonOutput = "";
let client: Client | undefined;

function sh(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.error) throw new Error(`${cmd} ${args.join(" ")}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

/** Runs `script` with sh inside the box, as the box's user. */
function inBox(script: string): string {
  return sh("podman", ["exec", "--user", BOX_USER, box, "sh", "-c", script]);
}

/** The names under `dir` as the box's uid sees them, through `podman unshare` (the host user may not list them). */
function listAsBox(dir: string): string[] {
  return sh("podman", ["unshare", "find", dir, "-mindepth", "1"])
    .split("\n")
    .filter((line) => line !== "");
}

/** The daemon answers only once its worker is ready (`/ws` says 503 until then): tries until it does, or the starter ends. */
async function connect(port: number): Promise<Client> {
  let connected: Client | undefined;
  let last: unknown;
  const answers = until(
    async () => {
      if (daemon?.exitCode !== null && daemon?.exitCode !== undefined) {
        throw new Error(`the starter exited ${daemon.exitCode} before the daemon answered:\n${daemonOutput}`);
      }
      const attempt = createHostClient(`127.0.0.1:${port}`, {
        clientId: "cid_boxmodetest",
        clientType: "cli",
        reconnect: { enabled: false },
      });
      try {
        await attempt.connect();
        connected = attempt;
        return true;
      } catch (error) {
        last = error;
        await attempt.close().catch(() => {});
        return false;
      }
    },
    "the daemon answers",
    { timeoutMs: DAEMON_START_MS, everyMs: 500 },
  );
  await answers.catch((error: unknown) => {
    throw new Error(`${String(error)}; last error: ${String(last)}\n${daemonOutput}`);
  });
  assert.ok(connected);
  return connected;
}

before(async () => {
  // The starter is what this ticket builds: without it nothing below can run.
  assert.ok(existsSync(STARTER), `the starter ${STARTER} is missing`);
  assert.ok(existsSync(PASEO), `the daemon ${PASEO} is missing (devDependency @getpaseo/cli)`);
  sh("podman", ["--version"]);

  base = mkdtempSync(join(tmpdir(), "pn01-"));
  chmodSync(base, 0o755); // the box's uid must pass through it
  projects = join(base, "projects");
  project = join(projects, "p1");
  outside = join(base, "outside");
  home = join(base, "home");
  for (const dir of [project, join(base, "worktrees"), outside, home]) mkdirSync(dir, { recursive: true });
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } },
      features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
    }),
  );
  writeFileSync(join(outside, "host-secret.txt"), "outside\n");
  sh("podman", [
    "unshare",
    "chown",
    "-R",
    `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`,
    projects,
    join(base, "worktrees"),
    outside,
    home,
  ]);

  box = `pn01-${process.pid}`;
  sh("podman", ["pull", "--quiet", IMAGE]);
  sh("podman", [
    "run",
    "-d",
    "--name",
    box,
    "--userns=nomap",
    "--user",
    BOX_USER,
    "--network=none",
    "--cap-drop=all",
    "-v",
    `${projects}:/projects`,
    IMAGE,
    "sleep",
    "86400",
  ]);
  // What the box wrote before the daemon starts: a private file, a link inside the project, a link out of it.
  inBox(
    [
      "cd /projects/p1",
      "umask 077",
      "printf 'secret\\n' > secret.txt",
      "mkdir sub && printf 'inside\\n' > sub/target.txt",
      "ln -s sub/target.txt link-in",
      `ln -s ${outside}/host-secret.txt link-out`,
      "mkdir race && printf 'race\\n' > race/f.txt",
    ].join(" && "),
  );

  daemon = spawn(STARTER, ["--home", home, "--root", projects, "--root", join(base, "worktrees"), "--paseo", PASEO], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemon.stdout?.on("data", (chunk: Buffer) => (daemonOutput += chunk.toString()));
  daemon.stderr?.on("data", (chunk: Buffer) => (daemonOutput += chunk.toString()));
  client = await connect(port);
});

after(async () => {
  await client?.close().catch(() => {});
  daemon?.kill("SIGTERM");
  if (box) spawnSync("podman", ["rm", "-f", "-t", "0", box]);
  if (base) spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

function c(): Client {
  assert.ok(client, "no client");
  return client;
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
  const r = spawnSync(STARTER, ["--home", inside, "--root", projects, "--paseo", PASEO], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 78, r.stderr);
  assert.match(r.stderr, /^Box mode: PASEO_HOME .* lies in the data root .*; nothing was started\.$/m);
  inBox("rmdir /projects/p1/.paseo");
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
  const swapper = spawn("podman", [
    "exec",
    "--user",
    BOX_USER,
    box,
    "sh",
    "-c",
    `cd /projects/p1 && while [ ! -e /projects/stop ]; do ` +
      `mv race race.d && ln -s ${outside} race; rm race && mv race.d race; done`,
  ]);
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
    cwd: base,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${join(ROOT, "node_modules", ".bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
      PASEO_HOME: home,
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
