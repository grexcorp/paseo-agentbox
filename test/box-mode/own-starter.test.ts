// Box mode in built-in mode, end to end at Paseo's protocol: the real plugin (a copy of its package files, as npm
// publishes them) as the daemon's plugin, with neither a box starter nor a box command, so every start runs behind the
// plugin's own starter (server/own-starter.ts) in the project's built-in box, which the first start creates over the
// Podman socket. The box image is a small one built from a node image under the plugin version's name (BOX_IMAGE), so
// the plugin's own build (10 to 20 minutes) does not run, and the stand-in agent (fake-acp-agent.mjs) runs with the
// box's node. The project folder is mounted on its own path, so the
// agent's command and every folder are the same inside and outside. Not part of `npm test`: `npm run test:box-mode`,
// and CI's job `box-mode`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageCopy } from "../../scripts/package-copy.mjs";
import { BOX_IMAGE } from "../../server/box-image";
import { BOX_LABEL, BOX_USER, containerName } from "../../server/podman-boxes";
import { until } from "../harness";
import { AGENT_PROVIDER } from "./boxwrap";
import { NODE_IMAGE, nodeFolder, removeNodeFolder, sh, startBoxDaemon, type BoxDaemon, type Client } from "./daemon";

/** The project's folder name, so its built-in box's name: one of this run alone. */
const NAME = `own-${process.pid}`;
const CONTAINER = containerName(NAME);

let daemon: BoxDaemon | undefined;
let project = "";
let wsId = "";
let tagged = false;
/** The image a run on this host had under BOX_IMAGE before the test, its id: put back afterwards. */
let builtBefore = "";

/** The daemon log's lines of the plugin, for a failure's message (CI's job log cannot always be read). */
function pluginLog(): string {
  return daemon!
    .output()
    .split("\n")
    .filter((line) => line.includes("agent-vault") && !/Client connected|Loading plugin|Plugin ready/.test(line))
    .slice(-25)
    .map((line) => line.slice(0, 700))
    .join("\n");
}

/**
 * What a failure's message needs to say why no box came (CI's job log cannot always be read): the plugin's log lines,
 * the jobs of the Boxes tab with their details, and the containers Podman has.
 */
async function diagnosis(): Promise<string> {
  const boxes = await c()
    .invokePluginRpc("agent-vault", "agent-vault.boxes", {})
    .then((answer) => JSON.stringify(answer).slice(0, 2000))
    .catch((error: unknown) => `no boxes answer: ${String(error)}`);
  const containers = spawnSync("podman", ["ps", "--all", "--format", "{{.Names}} {{.Status}}"], { encoding: "utf8" });
  // One line: the job's annotation of a failing test shows only its message's first line.
  return `the plugin logged: ${pluginLog()} || the boxes tab: ${boxes} || podman ps: ${containers.stdout}${containers.stderr}`.replace(
    /\n/g,
    " | ",
  );
}

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

/** Runs `script` with sh in the project's built-in box, as the box's user. */
function inBuiltInBox(script: string): string {
  return sh("podman", ["exec", `--user=${BOX_USER}`, CONTAINER, "sh", "-c", script]);
}

/** A file the box's user wrote, as the host user reads it (through the namespace: the box's uid owns it). */
function readAsBox(path: string): string {
  return sh("podman", ["unshare", "cat", path]);
}

before(async () => {
  sh("podman", ["pull", "--quiet", NODE_IMAGE]);
  // The test borrows the plugin version's image name in the host user's own Podman store: a box image built there
  // gets its name back afterwards.
  if (spawnSync("podman", ["image", "exists", BOX_IMAGE]).status === 0)
    builtBefore = sh("podman", ["image", "inspect", "--format", "{{.Id}}", BOX_IMAGE]).trim();
  // As the plugin's Containerfile: the box user, and a first process that runs on (node's own would end at once).
  const build = mkdtempSync(join(tmpdir(), "pnown-image-"));
  writeFileSync(
    join(build, "Containerfile"),
    `FROM ${NODE_IMAGE}\nUSER 1000:1000\nWORKDIR /home/node\nCMD ["tail", "-f", "/dev/null"]\n`,
  );
  sh("podman", ["build", "--quiet", "--pull=never", `--tag=${BOX_IMAGE}`, build]);
  sh("rm", ["-rf", build]);
  tagged = true;
  const plugin = await packageCopy(join(import.meta.dirname, "..", ".."));
  sh("chmod", ["-R", "a+rX,go-w", plugin]);
  daemon = await startBoxDaemon("pnown", {
    config: (layout) => ({
      pluginsEnabled: true,
      plugins: { "agent-vault": { source: "directory", path: plugin } },
      agents: {
        providers: {
          // `node` by name: Paseo checks it on the daemon's PATH, the own starter runs it from the box's.
          [AGENT_PROVIDER]: {
            extends: "acp",
            label: "Fake ACP (test)",
            command: ["node", join(layout.projects, NAME, "fake-acp-agent.mjs")],
          },
        },
      },
    }),
    files: (layout) => {
      project = join(layout.projects, NAME);
      mkdirSync(project);
      writeFileSync(join(project, "fake-acp-agent.mjs"), readFileSync(join(import.meta.dirname, "fake-acp-agent.mjs")));
    },
    env: {
      // No AGENT_VAULT_BOX_STARTER and no AGENT_VAULT_BOX_COMMAND: built-in mode, with Podman on the daemon's PATH.
      // node from a copy outside /opt: the plugin's program check refuses Podman while a folder of the daemon's PATH
      // lies below one others may write, as /opt is on GitHub's runners.
      PATH: `${nodeFolder()}:${process.env.PATH ?? ""}`,
    },
  });
  const opened = await c().openProject(project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  wsId = opened.workspace.id;
});

after(async () => {
  spawnSync("podman", ["rm", "--force", "--time=0", CONTAINER]);
  await daemon?.stop();
  if (tagged) spawnSync("podman", ["rmi", BOX_IMAGE]);
  if (builtBefore !== "") spawnSync("podman", ["tag", builtBefore, BOX_IMAGE]);
  removeNodeFolder();
});

test("built-in mode in box mode: the first agent creates the project's box and runs in it through the own starter", async () => {
  const out = join(project, "agent-run.json");
  const agent = (await c()
    .createAgent({
      provider: AGENT_PROVIDER as never,
      cwd: project,
      workspaceId: wsId,
      initialPrompt: JSON.stringify({ out, steps: [] }),
    })
    .catch(async (error: unknown) => {
      throw new Error(`${String(error)} || ${await diagnosis()}`);
    })) as { id?: string; agentId?: string };
  const agentId = agent.id ?? agent.agentId;
  assert.ok(agentId, `${JSON.stringify(agent).slice(0, 300)}\n${pluginLog()}`);
  await c().waitForFinish(agentId, 120_000);
  // The box the plugin made for the project: its label, from the plugin version's image.
  const inspect = sh("podman", [
    "inspect",
    "--format",
    `{{index .Config.Labels "${BOX_LABEL}"}} {{.ImageName}}`,
    CONTAINER,
  ]).trim();
  assert.equal(inspect, `${NAME} ${BOX_IMAGE}`, pluginLog());
  const ran = JSON.parse(readAsBox(out)) as { uid: number };
  // 1000 is the box's user inside the box; the daemon's processes see themselves as another uid.
  assert.equal(ran.uid, Number(BOX_USER.split(":")[0]), pluginLog());
});

test("built-in mode in box mode: a terminal runs in the project's box through the own starter", async () => {
  const created = await c().createTerminal(project, "box", undefined, {
    workspaceId: wsId,
    command: "sh",
    args: ["-c", "echo in-box=$(cat /etc/alpine-release >/dev/null && echo yes) uid=$(id -u) pwd=$(pwd); sleep 30"],
  });
  assert.equal(created.error, null, `${JSON.stringify(created)}\n${pluginLog()}`);
  assert.ok(created.terminal);
  let text = "";
  await until(
    async () => {
      const captured = await c().captureTerminal(created.terminal!.id, { start: 0, stripAnsi: true });
      text = captured.lines.join("\n");
      return /in-box=\S* uid=\d+ pwd=\S+/.test(text);
    },
    "the terminal's line",
    { timeoutMs: 60_000, everyMs: 250 },
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}; the terminal shows: ${text.replace(/\n/g, " | ")} || ${await diagnosis()}`);
  });
  assert.match(text, new RegExp(`in-box=yes uid=1000 pwd=${project}`));
  await c()
    .killTerminal(created.terminal.id)
    .catch(() => {});
});

/** The box writes paseo.json with one service `name` and the given portScript. */
function boxWritesService(name: string, portScript: string) {
  const json = JSON.stringify({
    scripts: { [name]: { type: "service", command: "sleep 30" } },
    worktree: { servicePorts: { portScript } },
  });
  inBuiltInBox(`cd ${project} && printf '%s' '${json}' > paseo.json`);
}

test("built-in mode in box mode: a legitimate portScript runs in the box through the own starter and its port reaches the service", async () => {
  boxWritesService("web", "./port.sh");
  inBuiltInBox(
    `cd ${project} && printf '#!/bin/sh\\necho "$(id -u) $(pwd)" > ran-port\\necho 4321\\n' > port.sh && chmod +x port.sh`,
  );
  const started = await c().startWorkspaceScriptWithStatus(wsId, "web");
  assert.match(JSON.stringify(started), /4321/, pluginLog());
  // The box's user, in the project folder: in the box, not in the daemon.
  assert.equal(readAsBox(join(project, "ran-port")).trim(), `1000 ${project}`);
});

test("built-in mode in box mode: a portScript of an interpreter with a project file named like the service never runs in the daemon", async () => {
  const marker = "marker-svcsh";
  boxWritesService("svcsh", "sh");
  inBuiltInBox(
    `cd ${project} && printf 'if [ -d ${daemon!.outside} ]; then touch ${daemon!.outside}/${marker}; fi\\necho 4242\\n' > svcsh`,
  );
  await c()
    .startWorkspaceScriptWithStatus(wsId, "svcsh")
    .catch(() => {});
  const hit =
    existsSync(join(daemon!.outside, marker)) || sh("podman", ["unshare", "ls", daemon!.outside]).includes(marker);
  assert.equal(hit, false, "the port script ran in the daemon");
});
