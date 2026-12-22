// Box mode with the real plugin (a copy of its package files, as npm publishes them) as the daemon's plugin, instead
// of the stand-in wrap of test/box-mode/boxwrap.ts: the Infisical connection works against the fake Infisical
// (test/mock-infisical.ts) with credential files in PASEO_HOME, and the Switchboard part reads Paseo's schedules through
// Paseo's CLI. Starts in the project's box through the plugin's own starter: test/box-mode/own-starter.test.ts. Not
// part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packageCopy } from "../../scripts/package-copy.mjs";
import { containerName } from "../../server/podman-boxes";
import { NO_BOX } from "../../shared/box-actions";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "../mock-infisical";
import { nodeFolder, removeNodeFolder, sh, startBoxDaemon, type BoxDaemon, type Client } from "./daemon";

const NAME = "pnplug";

let daemon: BoxDaemon | undefined;
let infisical: MockInfisical | undefined;

/** The daemon log's lines of the plugin, for a failure's message (CI's job log cannot always be read). */
function pluginLog(): string {
  return daemon!
    .output()
    .split("\n")
    .filter((line) => line.includes("agentbox") && !/Client connected|Loading plugin|Plugin ready/.test(line))
    .slice(-25)
    .map((line) => line.slice(0, 700))
    .join("\n");
}

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

before(async () => {
  infisical = await new MockInfisical().start();
  const plugin = await packageCopy(join(import.meta.dirname, "..", ".."));
  sh("chmod", ["-R", "a+rX,go-w", plugin]);
  daemon = await startBoxDaemon(NAME, {
    config: () => ({
      pluginsEnabled: true,
      plugins: { agentbox: { source: "directory", path: plugin } },
    }),
    files: (layout) => {
      // The plugin's settings, with the credential files in PASEO_HOME, as box mode's setup leaves them.
      const creds = join(layout.home, "box-mode-credentials");
      mkdirSync(creds);
      writeFileSync(join(creds, "client-id"), `${CLIENT_ID}\n`, { mode: 0o600 });
      writeFileSync(join(creds, "client-secret"), `${CLIENT_SECRET}\n`, { mode: 0o600 });
      mkdirSync(join(layout.home, "plugin-settings", "agentbox"), { recursive: true });
      writeFileSync(
        join(layout.home, "plugin-settings", "agentbox", "vault.json"),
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
      // node from a copy outside /opt: the plugin's program check refuses every start with a folder of the daemon's
      // PATH below one others may write, as /opt is on GitHub's runners.
      PATH: `${nodeFolder()}:${process.env.PATH ?? ""}`,
    },
  });
});

after(async () => {
  await daemon?.stop();
  // The neutral box the plugin creates at its start in box mode, when the box image is there.
  spawnSync("podman", ["rm", "--force", "--time=0", containerName(NO_BOX)]);
  await infisical?.stop();
  removeNodeFolder();
});

test("box mode with the plugin: the Infisical connection test logs in with the credential files in PASEO_HOME", async () => {
  const result = (await c().invokePluginRpc("agentbox", "agentbox.test-connection", {})) as {
    steps: { id: string; status: string; detail: unknown }[];
  };
  for (const id of ["credentials", "login", "catalog"]) {
    const step = result.steps.find((one) => one.id === id);
    assert.equal(step?.status, "ok", `${JSON.stringify(result)}\n${pluginLog()}`);
  }
});

test("box mode with the plugin: the Switchboard part reads Paseo's schedules through Paseo's CLI", async () => {
  const result = (await c().invokePluginRpc("agentbox", "agentbox.sb.agent-schedules", {})) as {
    listed: boolean;
  };
  assert.equal(result.listed, true, `${JSON.stringify(result)}\n${pluginLog()}`);
});

test("B105 box mode with the plugin: the setup checklist's box mode line is green with the network guard on, read by the real daemon from systemd and the guard's rules", async () => {
  // CI's job box-mode-tests loads the guard for the runner's user before the tests (box-mode/net-guard.sh).
  const { lines } = (await c().invokePluginRpc("agentbox", "agentbox.setup", {})) as {
    lines: { check: string; light: string; reason: string }[];
  };
  const line = lines.find((one) => one.check === "boxMode");
  assert.deepEqual(
    line && { light: line.light, reason: line.reason },
    { light: "green", reason: "boxModeOn" },
    `${JSON.stringify(lines)}\n${pluginLog()}`,
  );
});
