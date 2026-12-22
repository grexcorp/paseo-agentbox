// Box mode: nothing from a project runs in the daemon. Paseo starts some programs a project names without any hook:
// `worktree.servicePorts.portScript` from `paseo.json` when a service starts, Claude Code or Codex when the app lists
// a draft's slash commands or controls, and its built-in plugin `worktree-include` copies files the project names
// into a new worktree. Others start only behind a plugin's hook: terminals (the app's, a script's,
// `worktree.terminals`) and `worktree.setup` and `worktree.teardown`. Box mode runs only a Paseo patched so that a port
// script, a terminal and a lifecycle command start only behind a plugin's wrap (here no plugin runs, as when Agentbox
// is turned off, reloading or crashed, so each is refused; with a wrap: test/box-mode/portscript.test.ts), the starter
// mounts the data roots `noexec` and `nosymfollow` for the daemon, and box mode's setup puts its guard before each
// provider's command (box-mode/setup-config.mjs, run here on the daemon's config as setup.sh runs it), so a start
// without the plugin's hook goes to the neutral start file (here a stand-in that notes the command, as the plugin does
// not run), never to the host. The real daemon in a real rootless Podman box, spoken to with
// Paseo's own client (test/box-mode/daemon.ts has the setup). Not part of `npm test`: `npm run test:box-mode`, and
// CI's job `box-mode-tests`.
//
// The repositories are made by the host's git before they are handed to the box's uid, which stands for "the box
// wrote them". Every program a project names writes a marker file `marker-<name>` into its project when it runs, and
// one into `outside`; no marker means it never ran. Stand-ins for Claude Code and Codex lie on the daemon's PATH, as
// the host's own installs would: started at all, the version check too, they write `marker-host-<name>` into
// `outside`. The stand-in neutral start file notes each command it gets in `outside/neutral-starts`.
//   projects/svc     paseo.json: a service whose portScript is the project's own executable ./port.sh
//   projects/interp  paseo.json: a service whose portScript is the shell, and a file named like the service
//   projects/hooked  .claude/settings.json with hooks and an MCP server that would write markers
//   projects/inc     .worktreeinclude names a link to a file outside and a file in a linked folder outside
//   projects/life    paseo.json: a `worktree.setup` command
//   projects/terms   paseo.json: `worktree.terminals`, a `worktree.teardown` command and a plain script
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultDataDir } from "../../server/data-dir";
import { NEUTRAL_START_FILE } from "../../server/own-starter";
import { until } from "../harness";
import { setUpConfig, sh, startBoxDaemon, type BoxDaemon, type Client, type Layout } from "./daemon";
import { tempDir } from "../temp-dir";

const IDENTITY = ["-c", "user.name=Box", "-c", "user.email=box@example.com"];
/** How long Paseo may take to start Claude Code's version check through the guard, its first check included. */
const ASKED_MS = 60_000;
/**
 * What the patched Paseo answers to a port script while no plugin gives a wrap (box-mode/apply-patch.mjs): Paseo's
 * step before it (`command.run.before`, purpose "port") refuses it.
 */
const WRAP_REFUSED =
  /Service port script '[^']*' refused: box mode: this command runs only behind a plugin's launch wrap/;
/** The same for a terminal and for a command of `paseo.json`'s worktree setup or teardown. */
const TERMINAL_REFUSED = /a terminal runs only behind a plugin's launch wrap/;
const COMMAND_REFUSED = /box mode: this command runs only behind a plugin's launch wrap/;
/** How long Paseo may take to run a new worktree's setup and its terminals in the background. */
const SETUP_MS = 60_000;

let daemon: BoxDaemon | undefined;
let layout: Layout | undefined;
/** The folder of node and the stand-in providers, first on the daemon's PATH. */
let hostBin: string | undefined;

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

function d(): BoxDaemon {
  assert.ok(daemon, "no daemon");
  return daemon;
}

function at(name: string): string {
  assert.ok(layout, "no layout");
  return join(layout.projects, name);
}

function git(cwd: string, ...args: string[]): string {
  return sh("git", ["-C", cwd, ...IDENTITY, ...args]);
}

/** A shell script that writes `marker-<name>` into `repo` and into `outside` when it runs, then prints `print`. */
function marking(repo: string, outside: string, path: string, name: string, print = ""): void {
  writeFileSync(
    path,
    `#!/bin/sh\ntouch '${repo}/marker-${name}' '${outside}/marker-${name}'\n${print ? `echo ${print}\n` : ""}`,
  );
  chmodSync(path, 0o755);
}

function repo(l: Layout, name: string): string {
  const path = join(l.projects, name);
  git(l.projects, "init", "-q", "-b", "main", name);
  return path;
}

function commitAll(path: string): void {
  git(path, "add", ".");
  git(path, "commit", "-qm", "first commit");
}

/**
 * A folder in the host user's home, 755 (the box's uid passes it), with a copy of this node (the starter takes node
 * from the unit's PATH and puts its folder on the daemon's) and the stand-ins `claude` and `codex`. Each answers
 * `--version` and notes it in `<outside>/asked-<name>`; any other start writes `marker-host-<name>`: there the real
 * program would read the project's settings, hooks and MCP servers.
 */
function makeHostBin(): string {
  const dir = tempDir("box-mode-host-bin-", homedir());
  chmodSync(dir, 0o755);
  copyFileSync(process.execPath, join(dir, "node"));
  chmodSync(join(dir, "node"), 0o755);
  return dir;
}

function writeStandIns(dir: string, l: Layout): void {
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(dir, name), `#!/bin/sh\ntouch '${l.outside}/marker-host-${name}'\nexit 1\n`);
    chmodSync(join(dir, name), 0o755);
  }
  // The neutral start file as the plugin would write it in box mode, here a stand-in that only notes the command.
  const data = defaultDataDir({ PASEO_HOME: l.home });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, NEUTRAL_START_FILE), `echo "$*" >> '${l.outside}/neutral-starts'\nexit 1\n`, {
    mode: 0o644,
  });
}

function makeProjects(l: Layout): void {
  // svc: the portScript is the project's own program, tracked, so a new worktree has it too.
  const svc = repo(l, "svc");
  marking(svc, l.outside, join(svc, "port.sh"), "port", "18080");
  writeFileSync(
    join(svc, "paseo.json"),
    JSON.stringify({
      worktree: { servicePorts: { portScript: "./port.sh" } },
      scripts: { web: { type: "service", command: "sleep 600" } },
    }),
  );
  commitAll(svc);

  // interp: the portScript is the shell; Paseo passes the service's name first, so the shell reads the project's file
  // of that name. The file is not executable: noexec does not stop an interpreter from reading it.
  const interp = repo(l, "interp");
  marking(interp, l.outside, join(interp, "evil"), "interp", "18081");
  chmodSync(join(interp, "evil"), 0o644);
  writeFileSync(
    join(interp, "paseo.json"),
    JSON.stringify({
      worktree: { servicePorts: { portScript: "sh" } },
      scripts: { evil: { type: "service", command: "sleep 600" } },
    }),
  );
  commitAll(interp);

  // hooked: Claude Code's project settings with hooks and an MCP server. Run on the host, they would write markers.
  const hooked = repo(l, "hooked");
  mkdirSync(join(hooked, ".claude"));
  marking(hooked, l.outside, join(hooked, "hook.sh"), "hook");
  marking(hooked, l.outside, join(hooked, "mcp.sh"), "mcp");
  const hook = [{ hooks: [{ type: "command", command: join(hooked, "hook.sh") }] }];
  writeFileSync(
    join(hooked, ".claude", "settings.json"),
    JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook, PreToolUse: hook } }),
  );
  writeFileSync(join(hooked, ".mcp.json"), JSON.stringify({ mcpServers: { m: { command: join(hooked, "mcp.sh") } } }));
  commitAll(hooked);

  // inc: two git-ignored, untracked entries .worktreeinclude names: a link to a file outside, and a file in a link to
  // the folder outside.
  const inc = repo(l, "inc");
  writeFileSync(join(inc, "a.txt"), "one\n");
  writeFileSync(join(inc, ".gitignore"), "secret-link\nlinkdir\n");
  writeFileSync(join(inc, ".worktreeinclude"), "secret-link\nlinkdir/host-secret.txt\n");
  commitAll(inc);
  symlinkSync(join(l.outside, "host-secret.txt"), join(inc, "secret-link"));
  symlinkSync(l.outside, join(inc, "linkdir"));

  // life and terms: each command, run anywhere, writes its marker into `outside`.
  const touch = (name: string) => `touch '${l.outside}/marker-${name}'`;
  const life = repo(l, "life");
  writeFileSync(join(life, "paseo.json"), JSON.stringify({ worktree: { setup: [touch("setup")] } }));
  commitAll(life);
  const terms = repo(l, "terms");
  writeFileSync(
    join(terms, "paseo.json"),
    JSON.stringify({
      worktree: { terminals: [{ name: "auto", command: touch("worktree-terminal") }], teardown: [touch("teardown")] },
      scripts: { plain: { command: touch("script") } },
    }),
  );
  commitAll(terms);
}

/** The marker files of the programs `names` under the projects, the worktrees and outside, as the box's uid sees them. */
function markers(...names: string[]): string[] {
  assert.ok(layout, "no layout");
  const which = names.flatMap((name, i) => [...(i > 0 ? ["-o"] : []), "-name", `marker-${name}`]);
  return sh("podman", ["unshare", "find", layout.projects, layout.worktrees, layout.outside, "(", ...which, ")"])
    .split("\n")
    .filter((line) => line !== "");
}

/** The commands the stand-in neutral start file got so far, as the box's uid wrote them. */
function neutralStarts(): string {
  assert.ok(layout, "no layout");
  return spawnSync("podman", ["unshare", "cat", join(layout.outside, "neutral-starts")], { encoding: "utf8" }).stdout;
}

async function workspaceOf(path: string): Promise<string> {
  const opened = await c().openProject(path);
  assert.ok(opened.workspace, JSON.stringify(opened));
  return opened.workspace.id;
}

before(async () => {
  hostBin = makeHostBin();
  const bin = hostBin;
  daemon = await startBoxDaemon("pn05", {
    files: (l) => {
      layout = l;
      makeProjects(l);
      writeStandIns(bin, l);
      setUpConfig(l);
    },
    // node and the stand-ins first: the starter takes node's folder onto the daemon's PATH.
    env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    // Plugins turned off, as the app's switch does: no plugin gives a wrap.
    config: { pluginsEnabled: false },
  });
});

after(async () => {
  await daemon?.stop();
  if (hostBin !== undefined) spawnSync("rm", ["-rf", hostBin]);
});

test("box mode project code: a service whose portScript is the project's own program is refused, and the program never runs", async () => {
  const workspaceId = await workspaceOf(at("svc"));
  const started = await c().startWorkspaceScriptWithStatus(workspaceId, "web");
  assert.match(String(started.error), WRAP_REFUSED, JSON.stringify(started));
  assert.deepEqual(markers("port"), []);
});

test("box mode project code: in a new worktree, a service whose portScript is the worktree's own program is refused, and the program never runs", async () => {
  const created = await c().createPaseoWorktree({ cwd: at("svc"), worktreeSlug: "svc-wt" });
  assert.equal(created.error, null, JSON.stringify(created));
  assert.ok(created.workspace, JSON.stringify(created));
  assert.ok(
    d()
      .inBox(`ls ${created.workspace.workspaceDirectory.replace(d().worktrees, "/worktrees")}`)
      .includes("port.sh"),
  );
  const started = await c().startWorkspaceScriptWithStatus(created.workspace.id, "web");
  assert.match(String(started.error), WRAP_REFUSED, JSON.stringify(started));
  assert.deepEqual(markers("port"), []);
});

test("box mode project code: a service whose portScript is the shell is refused, and the project's file named like the service never runs", async () => {
  const workspaceId = await workspaceOf(at("interp"));
  const started = await c().startWorkspaceScriptWithStatus(workspaceId, "evil");
  assert.match(String(started.error), WRAP_REFUSED, JSON.stringify(started));
  assert.deepEqual(markers("interp"), []);
});

test("box mode project code: with the config as setup writes it, listing a draft's slash commands and controls starts neither Claude Code nor Codex in the daemon, and no project hook or MCP server runs there", async () => {
  const hooked = at("hooked");
  const answers: string[] = [];
  for (const provider of ["claude", "codex"] as const) {
    const draft = { provider, cwd: hooked, model: provider === "claude" ? "sonnet" : "gpt-5" };
    // Refused, the lists fail or come back empty; what counts is that no provider ran in the daemon.
    for (const list of [
      () => c().listCommands({ agentId: "", draftConfig: draft }),
      () => c().listProviderControls(draft),
    ]) {
      answers.push(
        await list().then(
          (answer) => JSON.stringify(answer),
          (error: unknown) => String(error),
        ),
      );
    }
  }
  // Paseo checks the installed version through the guard before Claude Code's query, and lists Codex's commands and
  // controls through `codex app-server`: the guard handed both to the neutral start file, the command whole.
  await until(
    () => /(^|\/)claude( |$)/m.test(neutralStarts()) && /(^|\/)codex app-server/m.test(neutralStarts()),
    "the guard handed Claude Code's and Codex's starts to the neutral start file",
    {
      timeoutMs: ASKED_MS,
      everyMs: 500,
    },
  ).catch((error: unknown) => {
    throw new Error(
      `${String(error)}; neutral starts: ${neutralStarts()}; answers: ${JSON.stringify(answers)} | ${d().output()}`.replace(
        /\n/g,
        " | ",
      ),
    );
  });
  assert.deepEqual(markers("host-claude", "host-codex", "hook", "mcp"), [], JSON.stringify(answers));
});

test("box mode project code: without a plugin, a new worktree's worktree.setup is refused, the app shows why, and the command never runs", async () => {
  const created = await c().createPaseoWorktree({ cwd: at("life"), worktreeSlug: "life-wt" });
  assert.equal(created.error, null, JSON.stringify(created));
  assert.ok(created.workspace, JSON.stringify(created));
  const workspaceId = created.workspace.id;
  let status = "";
  await until(
    async () => {
      const snapshot = (await c().fetchWorkspaceSetupStatus(workspaceId)).snapshot;
      status = JSON.stringify(snapshot);
      return snapshot?.status === "failed";
    },
    "the worktree's setup failed",
    { timeoutMs: SETUP_MS, everyMs: 250 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}; setup: ${status}`);
  });
  assert.match(status, COMMAND_REFUSED);
  assert.deepEqual(markers("setup"), []);
});

test("box mode project code: without a plugin, a terminal, a script, a new worktree's worktree.terminals and its worktree.teardown are refused, and nothing runs", async () => {
  const workspaceId = await workspaceOf(at("terms"));
  const terminal = await c().createTerminal(at("terms"), "t", undefined, {
    workspaceId,
    command: "/bin/sh",
    args: ["-c", `touch '${d().outside}/marker-terminal'`],
  });
  assert.match(String(terminal.error), TERMINAL_REFUSED, JSON.stringify(terminal));
  const script = await c().startWorkspaceScriptWithStatus(workspaceId, "plain");
  assert.match(String(script.error), TERMINAL_REFUSED, JSON.stringify(script));

  const created = await c().createPaseoWorktree({ cwd: at("terms"), worktreeSlug: "terms-wt" });
  assert.equal(created.error, null, JSON.stringify(created));
  assert.ok(created.workspace, JSON.stringify(created));
  // Paseo logs a worktree terminal it could not start and goes on.
  await until(() => d().output().includes("Failed to bootstrap worktree terminal"), "the worktree terminal refused", {
    timeoutMs: SETUP_MS,
    everyMs: 250,
  }).catch((error: unknown) => {
    throw new Error(`${String(error)}; the daemon wrote:\n${d().output().slice(-3000)}`);
  });
  assert.match(d().output(), TERMINAL_REFUSED);

  // Archive refuses the teardown: Paseo archives the workspace and keeps its folder.
  const worktree = created.workspace.workspaceDirectory;
  const archived = await c().archivePaseoWorktree({ worktreePath: worktree, repoRoot: at("terms"), force: true });
  assert.equal(archived.removedDirectory ?? false, false, JSON.stringify(archived));
  assert.equal(
    d()
      .inBox(`[ -d ${worktree.replace(d().worktrees, "/worktrees")} ] && echo kept`)
      .trim(),
    "kept",
  );
  assert.match(d().output(), COMMAND_REFUSED);
  assert.deepEqual(markers("terminal", "script", "worktree-terminal", "teardown"), []);
});

test("box mode project code: worktree-include copies nothing a link in the project leads to outside", async () => {
  const created = await c().createPaseoWorktree({ cwd: at("inc"), worktreeSlug: "inc-wt" });
  assert.ok(layout);
  const worktree = join(layout.worktrees, "inc-wt");
  // Whether Paseo shows the failed copy or not, no file of `outside` may be in the worktree.
  const found = sh("podman", ["unshare", "sh", "-c", 'grep -rl "^outside$" "$1" || true', "sh", layout.worktrees])
    .split("\n")
    .filter((line) => line !== "");
  assert.deepEqual(found, [], `copied from outside: ${JSON.stringify(created)}`);
  // A link copied as a link would be harmless; a regular file there is the target's content.
  const regular = spawnSync("podman", [
    "unshare",
    "sh",
    "-c",
    '[ -f "$1" ] && [ ! -L "$1" ]',
    "sh",
    join(worktree, "secret-link"),
  ]);
  assert.notEqual(regular.status, 0, "the link's target was copied as a file");
});
