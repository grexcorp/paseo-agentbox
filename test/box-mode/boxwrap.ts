// What the patch tests share (not a test file): a test plugin that stands in for box mode's launch wrap (its
// `command.run.before` and `terminal.create.before` answer with a wrap that runs the command in the box with podman
// exec), and a stand-in agent (fake-acp-agent.mjs) that Paseo runs as a custom ACP provider without any account.
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOX_USER, NS_UID_OF_BOX_USER, sh, type BoxDaemon, type Layout } from "./daemon";

export const AGENT_PROVIDER = "fakeacp";

/** The wrap of a trusted plugin that starts the command as it is, in the daemon: for a test of the daemon itself. */
export const PASS_THROUGH = ["/usr/bin/env"];

/**
 * A folder the box's uid can read, with the test plugin and the stand-in agent. The plugin's wrap is `wrap`, or else
 * the folder's `box-run` (writeBoxRun).
 */
export function makePluginDir(wrap?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "boxwrap-"));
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
  copyFileSync(join(import.meta.dirname, "fake-acp-agent.mjs"), join(dir, "fake-acp-agent.mjs"));
  chmodSync(join(dir, "fake-acp-agent.mjs"), 0o644);
  return dir;
}

/** The daemon config for the plugin and the stand-in agent. */
export function pluginConfig(dir: string) {
  return {
    pluginsEnabled: true,
    plugins: { "box-wrap": { source: "directory", path: dir, required: true } },
    agents: {
      providers: {
        [AGENT_PROVIDER]: {
          extends: "acp",
          label: "Fake ACP (test)",
          command: [process.execPath, join(dir, "fake-acp-agent.mjs")],
        },
      },
    },
  };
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
