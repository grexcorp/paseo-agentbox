// Box mode with the real plugin (a copy of its package files, as npm publishes them) as the daemon's plugin, instead
// of the stand-in wrap of test/box-mode/boxwrap.ts: the hardened starter named in the starter's environment
// (AGENT_VAULT_BOX_STARTER) wraps an agent, a terminal and a port script into the project's box through the plugin's
// launch hooks; the Infisical connection works against the fake Infisical (test/mock-infisical.ts) with credential
// files in PASEO_HOME, and the Switchboard part reads Paseo's schedules through Paseo's CLI. The box runs a node image,
// so the stand-in agent (fake-acp-agent.mjs) runs in it. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { packageCopy } from "../../scripts/package-copy.mjs";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "../mock-infisical";
import { until } from "../harness";
import { AGENT_PROVIDER } from "./boxwrap";
import {
  BOX_USER,
  NODE_IMAGE,
  nodeFolder,
  removeNodeFolder,
  sh,
  startBoxDaemon,
  type BoxDaemon,
  type Client,
} from "./daemon";

const NAME = "pnplug";
const BOX = `${NAME}-${process.pid}`; // the name startBoxDaemon gives the box
const IN_BOX = "/projects/p1";

let daemon: BoxDaemon | undefined;
let infisical: MockInfisical | undefined;
let wsId = "";
let starterDir = "";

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

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

/**
 * The hardened starter's stand-in, in a folder of the host user's: `--wrap -- <command> <args>` runs the command in the
 * project's box as the box's user, in the box's path of the working folder, each argument in the project mapped to
 * the box's path and the host's node to the box's. A nested wrap (the provider's command is the starter too) is
 * taken once. Outside the project it refuses.
 */
function writeStarter(project: string): string {
  // Not below the system's temp folder: in the namespace /tmp is no user's of it and others may write it, so the
  // plugin's program check refuses a starter there, as it should (a real one lies in /usr/local/bin).
  starterDir = mkdtempSync(join(homedir(), "pnplug-starter-"));
  chmodSync(starterDir, 0o755);
  const starter = join(starterDir, "box-enter");
  writeFileSync(
    starter,
    `#!/bin/sh
[ "$1" = --wrap ] && [ "$2" = -- ] || exit 64
shift 2
if [ "$1" = "$0" ]; then shift; [ "$1" = --wrap ] && shift 2; fi
here=$(pwd -P)
case "$here" in
  ${project}|${project}/*) dir="${IN_BOX}\${here#${project}}" ;;
  *) echo "box-enter: $here is outside the project" >&2; exit 126 ;;
esac
n=$#
first=1
while [ "$n" -gt 0 ]; do
  arg=$1
  shift
  n=$((n - 1))
  case "$arg" in
    ${project}/*) arg="${IN_BOX}\${arg#${project}}" ;;
  esac
  if [ "$first" = 1 ]; then
    case "$arg" in */node) arg=node ;; esac
    first=0
  fi
  set -- "$@" "$arg"
done
exec podman exec -i --user ${BOX_USER} -w "$dir" --env PASEO_SCRIPTNAME --env PASEO_WORKSPACE_ID --env PASEO_BRANCH_NAME ${BOX} "$@"
`,
    { mode: 0o755 },
  );
  return starter;
}

before(async () => {
  infisical = await new MockInfisical().start();
  const plugin = await packageCopy(join(import.meta.dirname, "..", ".."));
  sh("chmod", ["-R", "a+rX,go-w", plugin]);
  let starter = "";
  daemon = await startBoxDaemon(NAME, {
    image: NODE_IMAGE,
    config: (layout) => ({
      pluginsEnabled: true,
      plugins: { "agent-vault": { source: "directory", path: plugin } },
      agents: {
        providers: {
          [AGENT_PROVIDER]: {
            extends: "acp",
            label: "Fake ACP (test)",
            command: [process.execPath, join(layout.project, "fake-acp-agent.mjs")],
            // As box mode's setup writes it for a provider behind the wrap: else the setup checklist closes starts.
            paseoTools: { enabled: false },
          },
        },
      },
    }),
    files: (layout) => {
      starter = writeStarter(layout.project);
      writeFileSync(
        join(layout.project, "fake-acp-agent.mjs"),
        readFileSync(join(import.meta.dirname, "fake-acp-agent.mjs")),
      );
      // The plugin's settings, with the credential files in PASEO_HOME, as box mode's setup leaves them.
      const creds = join(layout.home, "box-mode-credentials");
      mkdirSync(creds);
      writeFileSync(join(creds, "client-id"), `${CLIENT_ID}\n`, { mode: 0o600 });
      writeFileSync(join(creds, "client-secret"), `${CLIENT_SECRET}\n`, { mode: 0o600 });
      mkdirSync(join(layout.home, "plugin-settings", "agent-vault"), { recursive: true });
      writeFileSync(
        join(layout.home, "plugin-settings", "agent-vault", "agent-vault.json"),
        JSON.stringify({
          version: 1,
          values: {
            infisicalUrl: infisical!.url,
            proxyUrl: infisical!.url,
            projectId: PROJECT_ID,
            clientIdFile: join(creds, "client-id"),
            clientSecretFile: join(creds, "client-secret"),
          },
        }),
      );
    },
    env: {
      get AGENT_VAULT_BOX_STARTER() {
        return starter;
      },
      // node from a copy outside /opt: the plugin's program check refuses every start with a folder of the daemon's
      // PATH below one others may write, as /opt is on GitHub's runners.
      PATH: `${nodeFolder()}:${process.env.PATH ?? ""}`,
    },
  });
  const opened = await c().openProject(daemon.project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  wsId = opened.workspace.id;
});

after(async () => {
  await daemon?.stop();
  await infisical?.stop();
  if (starterDir) sh("rm", ["-rf", starterDir]);
  removeNodeFolder();
});

test("box mode with the plugin: an agent starts through the hardened starter and runs in the project's box", async () => {
  const out = `${IN_BOX}/agent-run.json`;
  const agent = (await c()
    .createAgent({
      provider: AGENT_PROVIDER as never,
      cwd: daemon!.project,
      workspaceId: wsId,
      initialPrompt: JSON.stringify({ out, steps: [] }),
    })
    .catch((error: unknown) => {
      // One line: the job's annotation of a failing test shows only its message's first line.
      throw new Error(`${String(error)} || the plugin logged: ${pluginLog().replace(/\n/g, " | ")}`);
    })) as { id?: string; agentId?: string };
  const agentId = agent.id ?? agent.agentId;
  assert.ok(agentId, `${JSON.stringify(agent).slice(0, 300)}\n${pluginLog()}`);
  await c().waitForFinish(agentId, 120_000);
  const ran = JSON.parse(daemon!.inBox(`cat ${out}`)) as { uid: number };
  // 1000 is the box's user inside the box; the daemon's processes see themselves as another uid.
  assert.equal(ran.uid, Number(BOX_USER.split(":")[0]));
});

test("box mode with the plugin: a terminal runs in the project's box", async () => {
  const created = await c().createTerminal(daemon!.project, "box", undefined, {
    workspaceId: wsId,
    command: "sh",
    args: ["-c", "echo in-box=$(cat /etc/alpine-release >/dev/null && echo yes) uid=$(id -u); sleep 30"],
  });
  assert.equal(created.error, null, `${JSON.stringify(created)}\n${pluginLog()}`);
  assert.ok(created.terminal);
  let text = "";
  await until(
    async () => {
      const captured = await c().captureTerminal(created.terminal!.id, { start: 0, stripAnsi: true });
      text = captured.lines.join("\n");
      return /in-box=\S* uid=\d+/.test(text);
    },
    "the terminal's line",
    { timeoutMs: 60_000, everyMs: 250 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}; the terminal shows:\n${text}\nthe daemon wrote:\n${daemon!.output()}`);
  });
  assert.match(text, /in-box=yes uid=1000/);
});

/** The box writes paseo.json with one service `name` and the given portScript. */
function boxWritesService(name: string, portScript: string) {
  const json = JSON.stringify({
    scripts: { [name]: { type: "service", command: "sleep 30" } },
    worktree: { servicePorts: { portScript } },
  });
  daemon!.inBox(`cd ${IN_BOX} && printf '%s' '${json}' > paseo.json`);
}

test("box mode with the plugin: a legitimate portScript runs in the box and its port reaches the service", async () => {
  boxWritesService("web", "./port.sh");
  daemon!.inBox(`cd ${IN_BOX} && printf '#!/bin/sh\\npwd > ran-port\\necho 4321\\n' > port.sh && chmod +x port.sh`);
  const started = await c().startWorkspaceScriptWithStatus(wsId, "web");
  assert.match(JSON.stringify(started), /4321/, pluginLog());
  assert.equal(daemon!.inBox(`cat ${IN_BOX}/ran-port`).trim(), IN_BOX);
});

test("box mode with the plugin: a portScript of an interpreter with a project file named like the service never runs in the daemon", async () => {
  const marker = "marker-svcsh";
  boxWritesService("svcsh", "sh");
  daemon!.inBox(
    `cd ${IN_BOX} && printf 'if [ -d ${daemon!.outside} ]; then touch ${daemon!.outside}/${marker}; fi\\necho 4242\\n' > svcsh`,
  );
  await c()
    .startWorkspaceScriptWithStatus(wsId, "svcsh")
    .catch(() => {});
  const hit =
    existsSync(join(daemon!.outside, marker)) || sh("podman", ["unshare", "ls", daemon!.outside]).includes(marker);
  assert.equal(hit, false, "the port script ran in the daemon");
});

test("box mode with the plugin: the Infisical connection test logs in with the credential files in PASEO_HOME", async () => {
  const result = (await c().invokePluginRpc("agent-vault", "agent-vault.test-connection", {})) as {
    steps: { id: string; status: string; detail: unknown }[];
  };
  for (const id of ["credentials", "login", "catalog"]) {
    const step = result.steps.find((one) => one.id === id);
    assert.equal(step?.status, "ok", `${JSON.stringify(result)}\n${pluginLog()}`);
  }
});

test("box mode with the plugin: the Switchboard part reads Paseo's schedules through Paseo's CLI", async () => {
  const result = (await c().invokePluginRpc("agent-vault", "agent-vault.sb.agent-schedules", {})) as {
    listed: boolean;
  };
  assert.equal(result.listed, true, `${JSON.stringify(result)}\n${pluginLog()}`);
});
