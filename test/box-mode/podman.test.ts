// Box mode (box-mode/paseo-daemon.sh): Podman over the host user's API socket. The starter hands the socket to the
// box's uid alone and names it in CONTAINER_HOST for the daemon and its children, so a terminal of the app enters the
// project's box: the real daemon, Paseo's own client and a real rootless Podman box (setup in test/box-mode/daemon.ts).
// The patched Paseo starts a terminal only behind a plugin's wrap; a test plugin's wrap starts it as it is, in the
// daemon, as the terminal's `podman` must run there.
// Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { until } from "../harness";
import { makePluginDir, PASS_THROUGH, pluginConfig } from "./boxwrap";
import {
  BOX_USER,
  NS_UID_OF_BOX_USER,
  PASEO,
  sh,
  STARTER,
  startBoxDaemon,
  type BoxDaemon,
  type Client,
  workerCopies,
} from "./daemon";

/** How long a terminal may take to show what the test waits for: podman's first call through the socket included. */
const TERMINAL_MS = 60_000;

let daemon: BoxDaemon | undefined;
let workspaceId = "";
let pluginDir = "";

before(async () => {
  pluginDir = makePluginDir(PASS_THROUGH);
  daemon = await startBoxDaemon("pn03", { config: pluginConfig(pluginDir) });
  const opened = await c().openProject(daemon.project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  workspaceId = opened.workspace.id;
});

after(async () => {
  await daemon?.stop();
  spawnSync("rm", ["-rf", pluginDir]);
});

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

function d(): BoxDaemon {
  assert.ok(daemon, "no daemon");
  return daemon;
}

/** Whether `uid` of the user's namespace can connect to the socket: node's code of the failure, or "connected". */
function connectAs(uid: string, socket: string): string {
  const r = spawnSync(
    "podman",
    [
      "unshare",
      "setpriv",
      "--reuid",
      uid,
      "--regid",
      uid,
      "--clear-groups",
      process.execPath,
      "-e",
      `require("net").connect(process.argv[1])
        .on("connect", () => { console.log("connected"); process.exit(0); })
        .on("error", (error) => { console.log(error.code); process.exit(0); });`,
      socket,
    ],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}

/** A terminal of the app in the project's workspace that runs `podman args`, as a box-enter command would. */
async function podmanTerminal(args: string[]): Promise<string> {
  const created = await c().createTerminal(d().project, "box", undefined, { workspaceId, command: "podman", args });
  assert.equal(created.error, null, JSON.stringify(created));
  assert.ok(created.terminal);
  return created.terminal.id;
}

/** The terminal's text so far, without colors. */
async function screen(terminalId: string): Promise<string> {
  const captured = await c().captureTerminal(terminalId, { start: 0, stripAnsi: true });
  return captured.lines.join("\n");
}

async function waitFor(terminalId: string, pattern: RegExp, what: string): Promise<string> {
  let text = "";
  await until(
    async () => {
      text = await screen(terminalId);
      return pattern.test(text);
    },
    what,
    { timeoutMs: TERMINAL_MS, everyMs: 250 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}; the terminal shows:\n${text}\nthe daemon wrote:\n${d().output()}`);
  });
  return text;
}

function boxRunning(): boolean {
  return sh("podman", ["inspect", "--format", "{{.State.Running}}", d().box]).trim() === "true";
}

test("box mode podman: the socket is the box's uid's alone, mode 600, and another user of the namespace cannot open it", () => {
  const { socket } = d();
  const owner = sh("podman", ["unshare", "stat", "-c", "%u:%g %a", socket]).trim();
  assert.equal(owner, `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER} 600`);
  assert.equal(connectAs(NS_UID_OF_BOX_USER, socket), "connected");
  assert.equal(connectAs(String(Number(NS_UID_OF_BOX_USER) + 1), socket), "EACCES");
});

test("box mode podman: a terminal of the app lands in the box, and input and a tty work there", async () => {
  const terminal = await podmanTerminal(["exec", "-it", "--user", BOX_USER, "-w", "/projects/p1", d().box, "sh"]);
  // Each answer is computed in the box, so the echo of the typed line cannot match it.
  c().sendTerminalInput(terminal, {
    type: "input",
    data: 'echo "ns-$(readlink /proc/self/ns/pid)"; tty >/dev/null && echo "tty-$((6*7))"; echo "pwd-$(pwd)"\r',
  });
  const text = await waitFor(terminal, /^pwd-\/projects\/p1\s*$/m, "the box's answers in the terminal");
  // The terminal's shell runs in the box's pid namespace, the one `podman exec` gives the box's own processes.
  const boxNs = d().inBox("readlink /proc/self/ns/pid").trim();
  assert.match(boxNs, /^pid:\[\d+\]$/);
  assert.match(text, new RegExp(`^ns-${boxNs.replace(/[[\]]/g, "\\$&")}\\s*$`, "m"));
  assert.match(text, /^tty-42\s*$/m);
  await c().killTerminal(terminal);
});

test("box mode podman: a stopped box is started from a terminal of the app", async () => {
  sh("podman", ["stop", "-t", "0", d().box]);
  assert.equal(boxRunning(), false);
  const terminal = await podmanTerminal(["start", d().box]);
  await until(boxRunning, "the box runs again", { timeoutMs: TERMINAL_MS, everyMs: 250 }).catch((error: unknown) => {
    throw new Error(`${String(error)}\nthe daemon wrote:\n${d().output()}`);
  });
  assert.equal(d().inBox("echo up").trim(), "up");
  await c()
    .killTerminal(terminal)
    .catch(() => {});
});

test("box mode podman: a socket in a folder others may write refuses the start, nothing started", async () => {
  const { base, home, projects, boxHomes } = d();
  // Sticky like /tmp: others may still put a socket of theirs there, or a link, before the starter's chown.
  const open = join(base, "open");
  sh("mkdir", ["-m", "1777", open]);
  const socket = join(open, "podman.sock");
  sh(process.execPath, ["-e", "require('net').createServer().listen(process.argv[1], () => process.exit(0))", socket]);
  // With its box homes' folder, as box mode always starts (BM34): the socket's check is what refuses.
  const boxHomesArgs = ["--root", boxHomes, "--box-homes", boxHomes];
  const r = spawnSync(
    STARTER,
    [
      "--home",
      home,
      "--root",
      projects,
      ...boxHomesArgs,
      "--paseo",
      PASEO,
      "--podman-socket",
      socket,
      "--worker-copies",
      workerCopies(d().base),
    ],
    {
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  assert.equal(r.status, 78, r.stderr);
  assert.match(
    r.stderr,
    /^Box mode: the folder of the Podman socket .*\/open\/podman\.sock is not the host user's alone to write; nothing was started\.$/m,
  );
  // Refused before chmod and chown: the socket is still the host user's (0 in the namespace), as node made it.
  assert.equal(sh("podman", ["unshare", "stat", "-c", "%u %a", socket]).trim(), "0 755");
});

test("box mode podman: a socket in a host user's folder inside a data root refuses the start, as every box would get it", async () => {
  const { home, projects, boxHomes } = d();
  // The host user's own folder (0 in the namespace, mode 755) in the data root the box mounts at /projects.
  const folder = join(projects, ".podman");
  sh("podman", ["unshare", "mkdir", "-m", "755", folder]);
  const socket = join(folder, "podman.sock");
  sh(process.execPath, ["-e", "require('net').createServer().listen(process.argv[1], () => process.exit(0))", socket]);
  // With its box homes' folder, as box mode always starts (BM34): the socket's check is what refuses.
  const boxHomesArgs = ["--root", boxHomes, "--box-homes", boxHomes];
  const r = spawnSync(
    STARTER,
    [
      "--home",
      home,
      "--root",
      projects,
      ...boxHomesArgs,
      "--paseo",
      PASEO,
      "--podman-socket",
      socket,
      "--worker-copies",
      workerCopies(d().base),
    ],
    {
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  assert.equal(r.status, 78, r.stderr);
  assert.match(
    r.stderr,
    /^Box mode: the Podman socket .*\/\.podman\/podman\.sock lies in the data root .*, which boxes mount; nothing was started\.$/m,
  );
  assert.equal(sh("podman", ["unshare", "stat", "-c", "%u %a", socket]).trim(), "0 755");
  sh("podman", ["unshare", "rm", "-rf", folder]);
});
