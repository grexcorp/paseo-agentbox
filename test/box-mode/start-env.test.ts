// What Paseo and its Agent SDK set for a start, measured (invariant OS11): the real daemon makes each kind of start the
// plugin wraps, a test plugin's wrap stands where the own starter would, and notes the variables it finds there. Each
// name the daemon does not have must have a row in the plugin's table (server/start-env.mjs), and a value the box gets
// must have the row's form. So a name a new Paseo or Agent SDK sets shows here, with the kind of start that has it, and
// never as a failure in a box without a message. Claude and Codex are stand-ins: what is measured is there before they run.
// It needs no Podman and no box: the daemon runs as it is, on a home of its own. Part of `npm run test:box-mode`, with
// Paseo patched for box mode (scripts/box-mode-dev-paseo.mjs), so that a port script comes to the hook; and every night
// against Paseo's newest releases as they are (START_ENV_PASEO, .github/workflows/ci.yml, `paseo-upstream`), so that a
// patch that does not fit a new Paseo hides nothing here.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomInt } from "node:crypto";
import { isServiceStart, startEnvFits, startEnvRow, type StartKind } from "../../server/start-env.mjs";
import { PASEO_PROVIDERS } from "../../box-mode/providers.mjs";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { BOX_MODE, PASEO, sh } from "./daemon";
import { connect, giveServerId, type Client } from "./ports";

/** The unpatched Paseo to measure, or none for the patched one, whose port scripts reach the hook in any version. */
const UNPATCHED = process.env.START_ENV_PASEO;
const PROGRAM = UNPATCHED === undefined ? PASEO : resolve(UNPATCHED);

/** One start as the wrap saw it. */
interface Start {
  /** What a failure calls it. */
  what: string;
  kind: StartKind;
  cwd: string;
  env: Record<string, string>;
}

let daemon: ChildProcess | undefined;
let client: Client | undefined;
let output = "";
let starts: Start[] = [];
let project = "";
let worktree = "";
/** The daemon's own variables: what a start has beyond them, Paseo set. */
let daemonEnv: Record<string, string> = {};

/** Each way `start` differs from the table: by name and start only, never with a value. */
function misfits(start: Start): string[] {
  return Object.entries(start.env).flatMap(([name, value]) => {
    if (daemonEnv[name] === value) return [];
    const row = startEnvRow(name);
    if (row === null) return Object.hasOwn(daemonEnv, name) ? [] : [`${start.what}: ${name} has no row in the table`];
    if (!row.starts.includes(start.kind) || startEnvFits(row, value)) return [];
    return [`${start.what}: the value of ${name} has not the form of its row`];
  });
}

/** The test plugin: notes each start of the three hooks behind its wrap, with what the hook says it is. */
const plugin = (record: string, folder: string) => `
const isServiceStart = ${isServiceStart.toString()};
const wrap = (kind: string, what: string) => [${JSON.stringify(process.execPath)}, ${JSON.stringify(record)}, ${JSON.stringify(folder)}, kind, what, "--"];
export default function contribute(server: any) {
  server.addHook("agent.open.before", async ({ request }: any) => ({
    ...request,
    wrap: wrap(request.provider === "claude" ? "claude" : "agent", "agent " + request.provider),
  }));
  server.addHook("terminal.create.before", async ({ request }: any) => ({
    ...request,
    wrap: wrap(isServiceStart(request.source, request.env) ? "service" : "terminal", "terminal " + request.source),
  }));
  server.addHook("command.run.before", async ({ request }: any) => ({
    ...request,
    wrap: wrap("command", request.command.includes("port.sh") ? "port script" : request.purpose),
  }));
  return () => {};
}
`;

/** The wrap's program: writes what it finds in its own environment, then runs the command. */
const RECORD = `import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
const [folder, kind, what, , command, ...args] = process.argv.slice(2);
const file = folder + "/" + process.pid;
writeFileSync(file + ".part", JSON.stringify({ kind, what, cwd: process.cwd(), env: process.env }));
renameSync(file + ".part", file + ".json");
const child = spawn(command, args, { stdio: "inherit" });
child.on("error", () => process.exit(127));
child.on("exit", (code) => process.exit(code ?? 1));
`;

/** A stand-in for Claude Code: answers its version, and otherwise reads its input until it ends. */
const CLAUDE = `if (process.argv.includes("--version")) console.log("2.1.354 (Claude Code)");
else process.stdin.resume();
`;

const git = (cwd: string, ...args: string[]) => {
  const out = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr);
};

function c(): Client {
  assert.ok(client);
  return client;
}

before(async () => {
  const base = tempDir("start-env-");
  const folder = join(base, "starts");
  const home = tempDir("h");
  const pluginDir = join(base, "plugin");
  project = join(base, "p1");
  for (const dir of [folder, pluginDir, project]) mkdirSync(dir);
  writeFileSync(join(base, "record.mjs"), RECORD);
  writeFileSync(join(base, "claude.mjs"), CLAUDE);
  writeFileSync(
    join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "start-env", name: "Start env (test)", requirements: { paseo: ">=0.19.0" } }),
  );
  writeFileSync(
    join(pluginDir, "package.json"),
    JSON.stringify({ name: "start-env", version: "0.0.1", type: "module" }),
  );
  writeFileSync(join(pluginDir, "index.server.ts"), plugin(join(base, "record.mjs"), folder));
  writeFileSync(
    join(project, "paseo.json"),
    JSON.stringify({
      scripts: { web: { type: "service", command: "sleep 30" } },
      worktree: { setup: ["true"], teardown: ["true"], servicePorts: { portScript: "./port.sh" } },
    }),
  );
  writeFileSync(join(project, "port.sh"), `#!/bin/sh\necho ${randomInt(41_000, 60_000)}\n`, { mode: 0o755 });
  git(project, "init", "--quiet");
  git(project, "add", ".");
  git(project, "commit", "--quiet", "--message", "start");
  const port = randomInt(20_000, 40_000);
  const serverId = giveServerId(home);
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } },
      features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
      worktrees: { root: join(base, "worktrees") },
      pluginsEnabled: true,
      plugins: { "start-env": { source: "directory", path: pluginDir, required: true } },
      agents: {
        providers: {
          ...Object.fromEntries(PASEO_PROVIDERS.map((id) => [id, { enabled: false }])),
          claude: { command: [process.execPath, join(base, "claude.mjs")] },
          codex: { command: [process.execPath, join(import.meta.dirname, "fake-codex.mjs")] },
        },
      },
    }),
  );
  daemonEnv = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    PASEO_HOME: home,
    SHELL: "/bin/sh",
    // Paseo's own sockets go here, never to the `/tmp/paseo-<uid>` that terminal-socket.test.ts makes and removes: from
    // 0.22.4 on Paseo makes one there (`owner-<hash>.sock`) for a daemon with neither TMPDIR nor XDG_RUNTIME_DIR.
    TMPDIR: tempDir("t"),
  };
  // The patched Paseo starts its terminal worker only from a copy box mode's starter made (box-mode/worker-copy.mjs).
  const copies = join(base, "copies");
  mkdirSync(copies, { mode: 0o755 });
  const server = join(dirname(PROGRAM), "..", "..", "server");
  sh(process.execPath, [join(BOX_MODE, "worker-copy.mjs"), "copy", server, copies]);
  daemonEnv.BOX_MODE_TERMINAL_WORKER_COPIES = copies;
  daemon = spawn(PROGRAM, ["daemon", "run", "--home", home], { env: daemonEnv, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [daemon.stdout, daemon.stderr]) stream?.on("data", (chunk: Buffer) => (output += String(chunk)));
  client = await connect(port, daemon, () => output, serverId);

  const opened = await c().openProject(project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  const workspaceId = opened.workspace.id;
  const terminal = async (cwd: string, id: string) => {
    const created = await c().createTerminal(cwd, "t", undefined, { workspaceId: id, command: "true", args: [] });
    assert.equal(created.error, null, JSON.stringify(created));
  };
  const seen = (what: string, cwd?: string) =>
    until(
      () => {
        starts = readdirSync(folder)
          .filter((name) => name.endsWith(".json"))
          .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as Start);
        return starts.some((start) => start.what === what && (cwd === undefined || start.cwd === cwd));
      },
      `the start "${what}"`,
      { timeoutMs: 30_000, everyMs: 100 },
    ).catch((error: unknown) => {
      throw new Error(`${String(error)}\n${output.slice(-3000)}`);
    });
  const agent = (provider: "claude" | "codex") =>
    c()
      .createAgent({ provider: provider as never, cwd: project, workspaceId, initialPrompt: "{}" })
      // The stand-ins may end the session: its start is what counts.
      .catch(() => undefined);
  void agent("claude");
  await seen("agent claude");
  void agent("codex");
  await seen("agent codex");
  await terminal(project, workspaceId);
  await seen("terminal client", project);
  await c().startWorkspaceScriptWithStatus(workspaceId, "web");
  await seen("terminal script");
  if (UNPATCHED === undefined) await seen("port script");
  const made = await c().createPaseoWorktree({ cwd: project, worktreeSlug: "wt" });
  assert.ok(made.workspace, JSON.stringify(made));
  worktree = made.workspace.workspaceDirectory;
  await seen("setup");
  await terminal(worktree, made.workspace.id);
  await seen("terminal client", worktree);
  await c().archivePaseoWorktree({ worktreePath: worktree, repoRoot: project, force: true });
  await seen("teardown");
});

after(async () => {
  await client?.close().catch(() => {});
  if (daemon !== undefined && daemon.exitCode === null) {
    const gone = new Promise((resolve) => daemon!.once("exit", resolve));
    daemon.kill("SIGTERM");
    await gone;
  }
});

test("OS11 B165: each variable Paseo and its Agent SDK set for a start has a row in the table, and its value the row's form", () => {
  assert.deepEqual([...new Set(starts.flatMap(misfits))], []);
});

test("OS11 B165: the measurement sees what the table is for: Claude's file checkpoints, a worktree's paths, a port script's names", () => {
  const env = (what: string, cwd?: string) =>
    starts.find((start) => start.what === what && (cwd === undefined || start.cwd === cwd))!.env;
  assert.equal(env("agent claude").CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING, "true");
  assert.ok(env("agent claude").CLAUDE_AGENT_SDK_VERSION);
  for (const what of ["agent claude", "agent codex"]) assert.ok(env(what).PASEO_AGENT_ID, what);
  assert.equal(env("setup").PASEO_SOURCE_CHECKOUT_PATH, project);
  assert.equal(env("teardown").PASEO_SOURCE_CHECKOUT_PATH, project);
  assert.equal(env("terminal client", worktree).PASEO_SOURCE_CHECKOUT_PATH, project);
  if (UNPATCHED === undefined) assert.equal(env("port script").PASEO_SCRIPTNAME, "web");
  const service = starts.find((start) => start.what === "terminal script")!;
  assert.equal(service.kind, "service");
  for (const name of ["HOST", "PASEO_PORT", "PASEO_URL", "PASEO_SERVICE_WEB_PORT", "PASEO_SERVICE_WEB_URL"])
    assert.ok(service.env[name] && startEnvRow(name)?.starts.includes("service"), name);
});

test("OS11 B165: an invented name, and a value the form does not take, are found and named without the value", () => {
  const start = starts.find(({ what }) => what === "agent claude")!;
  const odd = { INVENTED_BY_PASEO: "secret-1", CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "secret-2" };
  assert.deepEqual(misfits({ ...start, env: { ...start.env, ...odd } }).sort(), [
    "agent claude: INVENTED_BY_PASEO has no row in the table",
    "agent claude: the value of CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING has not the form of its row",
  ]);
});
