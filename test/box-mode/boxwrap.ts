// What the patch tests share (not a test file): a test plugin that stands in for box mode's launch wrap (its
// `command.run.before` and `terminal.create.before` answer with a wrap that runs the command in the box with podman
// exec), and a stand-in agent (fake-codex.mjs) that Paseo runs as the provider codex without any account: box mode runs
// only Claude and Codex (BM33).
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultDataDir } from "../../server/data-dir";
import { HOST_GUARD_FILE, NEUTRAL_START_FILE } from "../../server/own-starter";
import { BOX_MODE, BOX_USER, NS_UID_OF_BOX_USER, sh, type BoxDaemon, type Client, type Layout } from "./daemon";
import { tempDir } from "../temp-dir";

/** The provider the stand-in agent runs as. */
export const AGENT_PROVIDER = "codex";

/** The wrap of a trusted plugin that starts the command as it is, in the daemon: for a test of the daemon itself. */
export const PASS_THROUGH = ["/usr/bin/env"];

/**
 * A folder the box's uid can read, with the test plugin and the stand-in agent. The plugin's wrap is `wrap`, or else
 * the folder's `box-run` (writeBoxRun).
 */
export function makePluginDir(wrap?: string[]): string {
  const dir = tempDir("boxwrap-");
  chmodSync(dir, 0o755);
  writeFileSync(
    join(dir, "paseo-plugin.json"),
    JSON.stringify({ id: "box-wrap", name: "Box wrap (test)", requirements: { paseo: ">=0.19.0" } }),
  );
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "box-wrap", version: "0.0.1", type: "module" }));
  const run = JSON.stringify(wrap ?? [join(dir, "box-run")]);
  writeFileSync(
    join(dir, "index.server.ts"),
    `export default function contribute(server: any) {
  server.addHook("command.run.before", async ({ request }: any) => ({ ...request, wrap: ${run} }));
  server.addHook("terminal.create.before", async ({ request }: any) => ({ ...request, wrap: ${run} }));
  return () => {};
}
`,
  );
  copyFileSync(join(import.meta.dirname, "fake-codex.mjs"), join(dir, "fake-codex.mjs"));
  chmodSync(join(dir, "fake-codex.mjs"), 0o644);
  return dir;
}

/**
 * The daemon config for the plugin and the stand-in agent: codex with box mode's guard before its command and Paseo's
 * agent tools off, as setup writes it (the starter refuses it otherwise), every other provider off (startBoxDaemon).
 * A test whose agent needs the tools turns them on once the daemon runs (`agentToolsOn`).
 */
export function pluginConfig(dir: string) {
  return {
    pluginsEnabled: true,
    plugins: { "box-wrap": { source: "directory", path: dir, required: true } },
    agents: {
      providers: {
        [AGENT_PROVIDER]: {
          command: [join(BOX_MODE, HOST_GUARD_FILE), process.execPath, join(dir, "fake-codex.mjs")],
          paseoTools: { enabled: false },
        },
      },
    },
  };
}

/**
 * Turns Paseo's agent tools on for the stand-in agent's provider while the daemon runs, as the app's settings would:
 * Paseo takes a provider's settings changed while it runs, and the starter checks only at the start (docs/limits.md).
 * For the tests of what an agent with the tools still cannot do.
 */
export async function agentToolsOn(client: Client): Promise<void> {
  await client.patchDaemonConfig({ providers: { [AGENT_PROVIDER]: { paseoTools: { enabled: true } } } });
}

/**
 * A stand-in for the plugin's neutral start file in the daemon's PASEO_HOME (the agentbox plugin does not run with the
 * test plugin): box mode's guard runs it for each start of the provider, and it runs the command as it is, in the
 * daemon, as the daemon's uid. For `Setup.files`.
 */
export function neutralPassThrough(layout: Layout): void {
  const data = defaultDataDir({ PASEO_HOME: layout.home });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, NEUTRAL_START_FILE), 'exec "$@"\n', { mode: 0o600 });
}

/** The wrap: maps the daemon's cwd to the box's path and runs the command there, as the box's user. */
export function writeBoxRun(dir: string, layout: Layout, box: string) {
  const file = join(dir, "box-run");
  writeFileSync(
    file,
    `#!/bin/sh
here=$(pwd -P)
case "$here" in
  ${layout.project}|${layout.project}/*) d="/projects/p1\${here#${layout.project}}" ;;
  ${layout.worktrees}|${layout.worktrees}/*) d="/worktrees\${here#${layout.worktrees}}" ;;
  *) echo "box-run: $here is outside the data roots" >&2; exit 126 ;;
esac
exec /usr/bin/podman exec -i --user ${BOX_USER} -w "$d" --env PASEO_SCRIPTNAME --env PASEO_WORKSPACE_ID --env PASEO_BRANCH_NAME --env PASEO_WORKTREE_PATH ${box} "$@"
`,
  );
  chmodSync(file, 0o755);
}

/** A folder for the agent's results that the daemon's uid may write. */
export function resultsDir(base: string): string {
  const dir = join(base, "results");
  sh("mkdir", ["-p", dir]);
  sh("podman", ["unshare", "chown", `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`, dir]);
  return dir;
}

let runs = 0;
export interface AgentStep {
  tool: string;
  args?: Record<string, unknown>;
}
/** Starts the stand-in agent in `cwd`, lets it run `steps` and returns what each step gave. */
export async function runAgent(
  daemon: BoxDaemon,
  results: string,
  cwd: string,
  workspaceId: string | undefined,
  steps: AgentStep[],
): Promise<{ uid: number; results: any[] }> {
  const out = join(results, `run-${++runs}.json`);
  const agent = (await daemon.client.createAgent({
    provider: AGENT_PROVIDER as any,
    cwd,
    ...(workspaceId ? { workspaceId } : {}),
    initialPrompt: JSON.stringify({ out, steps }),
  })) as any;
  const agentId = agent.id ?? agent.agentId;
  assert.ok(agentId, `no agent id in ${JSON.stringify(agent).slice(0, 300)}`);
  await daemon.client.waitForFinish(agentId, 120_000);
  const text = sh("podman", ["unshare", "cat", out]);
  await daemon.client.archiveAgent(agentId).catch(() => {});
  return JSON.parse(text);
}

/** The text of a Paseo MCP tool result (structuredContent if any, else the content), or its error. */
export function toolText(r: any): string {
  return JSON.stringify(r?.result?.structuredContent ?? r?.result ?? r?.error ?? r).slice(0, 600);
}
