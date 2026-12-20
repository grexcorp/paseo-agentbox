// Box mode: nothing from a project runs in the daemon. Paseo starts some programs a project names without any hook:
// `worktree.servicePorts.portScript` from `paseo.json` when a service starts, Claude Code or Codex when the app lists
// a draft's slash commands or controls, and its built-in plugin `worktree-include` copies files the project names
// into a new worktree. Box mode runs only a Paseo patched so that a port script runs only behind a plugin's wrap (here
// no plugin gives one, so every port script is refused; with a wrap: test/box-mode/portscript.test.ts), the starter
// mounts the data roots `noexec` and `nosymfollow` for the daemon, and the provider commands in Paseo's config are the
// way into the box. The real daemon in a real rootless Podman box, spoken to with
// Paseo's own client (test/box-mode/daemon.ts has the setup). Not part of `npm test`: `npm run test:box-mode`, and
// CI's job `box-mode`.
//
// The repositories are made by the host's git before they are handed to the box's uid, which stands for "the box
// wrote them". Every program a project names writes a marker file `marker-<name>` into its project when it runs, and
// one into `outside`; no marker means it never ran.
//   projects/svc     paseo.json: a service whose portScript is the project's own executable ./port.sh
//   projects/interp  paseo.json: a service whose portScript is the shell, and a file named like the service
//   projects/hooked  .claude/settings.json with hooks and an MCP server that would write markers
//   projects/inc     .worktreeinclude names a link to a file outside and a file in a linked folder outside
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../harness";
import { BOX_USER, sh, startBoxDaemon, type BoxDaemon, type Client, type Layout } from "./daemon";

const IDENTITY = ["-c", "user.name=Box", "-c", "user.email=box@example.com"];
/** How long the box entry's record may take to show up: podman's first call through the socket included. */
const ENTER_MS = 60_000;
/** What the patched Paseo answers to a port script while no plugin gives a wrap (box-mode/apply-patch.mjs). */
const WRAP_REFUSED = /a port script runs only behind a plugin's launch wrap/;

let daemon: BoxDaemon | undefined;
let layout: Layout | undefined;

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

/** The stand-in for a box entry (like agentbox's box-enter): records where it ran, in the box, then fails. */
const ENTER = "box-enter";

function makeProjects(l: Layout, box: string): void {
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

  // The box entry: host user's, outside every data root. It sets CONTAINER_HOST itself, as a box command must
  // (docs/setup.md, "Box mode: Podman over its socket"), and records its working folder, its arguments and the box's
  // hostname from inside the box.
  writeFileSync(
    join(l.base, ENTER),
    [
      "#!/bin/sh",
      `export CONTAINER_HOST='unix://${join(l.base, "podman.sock")}'`,
      `exec podman exec -i --user ${BOX_USER} ${box} sh -c 'echo "$(hostname) $0 $*" >> /projects/entered; exit 1' "$PWD" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(join(l.base, ENTER), 0o755);
}

/** The marker files of the programs `names` under the projects, the worktrees and outside, as the box's uid sees them. */
function markers(...names: string[]): string[] {
  assert.ok(layout, "no layout");
  const which = names.flatMap((name, i) => [...(i > 0 ? ["-o"] : []), "-name", `marker-${name}`]);
  return sh("podman", ["unshare", "find", layout.projects, layout.worktrees, layout.outside, "(", ...which, ")"])
    .split("\n")
    .filter((line) => line !== "");
}

/** What the box entry recorded so far, one line per start: the box's hostname, the host folder, the arguments. */
function entered(): string[] {
  const r = spawnSync("podman", ["exec", "--user", BOX_USER, d().box, "cat", "/projects/entered"], {
    encoding: "utf8",
  });
  return r.status === 0 ? r.stdout.split("\n").filter((line) => line !== "") : [];
}

async function workspaceOf(path: string): Promise<string> {
  const opened = await c().openProject(path);
  assert.ok(opened.workspace, JSON.stringify(opened));
  return opened.workspace.id;
}

before(async () => {
  const name = "pn05";
  const box = `${name}-${process.pid}`;
  daemon = await startBoxDaemon(name, {
    files: (l) => {
      layout = l;
      makeProjects(l, box);
    },
    // The provider commands are the way into the box, as setting up box mode writes them (PN06).
    config: (l) => ({
      agents: {
        providers: {
          claude: { command: [join(l.base, ENTER), "claude"] },
          codex: { command: [join(l.base, ENTER), "codex"] },
        },
      },
    }),
  });
  assert.equal(daemon.box, box, "the box entry names another box");
});

after(async () => {
  await daemon?.stop();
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

test("box mode project code: listing a draft's slash commands and controls enters the box, and no project hook or MCP server runs in the daemon", async () => {
  const hooked = at("hooked");
  const hostname = d().inBox("hostname").trim();
  for (const provider of ["claude", "codex"] as const) {
    const draft = { provider, cwd: hooked, model: provider === "claude" ? "sonnet" : "gpt-5" };
    // A box entry that fails makes the lists fail or come back empty; what counts is where the provider ran.
    await c()
      .listCommands({ agentId: "", draftConfig: draft })
      .catch(() => {});
    await c()
      .listProviderControls(draft)
      .catch(() => {});
  }
  await until(
    () => ["claude", "codex"].every((p) => entered().some((line) => line.split(" ")[2] === p)),
    "both providers entered the box",
    { timeoutMs: ENTER_MS, everyMs: 500 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}; recorded: ${JSON.stringify(entered())}\n${d().output()}`);
  });
  for (const line of entered()) {
    assert.equal(line.split(" ")[0], hostname, `not in the project's box: ${line}`);
  }
  assert.deepEqual(markers("hook", "mcp"), []);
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
