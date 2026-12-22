// Box mode with the real plugin (a copy of its package files, as npm publishes them) as the daemon's plugin, instead
// of the stand-in wrap of test/box-mode/boxwrap.ts: the Infisical connection works against the fake Infisical
// (test/mock-infisical.ts) with credential files in PASEO_HOME, and the Switchboard part reads Paseo's schedules through
// Paseo's CLI. The box's uid has no entry in /etc/passwd here, as on a host without a user of that number: what runs as
// that uid without HOME and asks Node for the home folder fails, as Paseo's CLI does for a daemon on a Unix socket, so
// the daemon listens on one (B159). Starts in the project's box through the plugin's own starter: test/box-mode/own-starter.test.ts. Not
// part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packageCopy } from "../../scripts/package-copy.mjs";
import { containerName } from "../../server/podman-boxes";
import { NO_BOX } from "../../shared/box-actions";
import { CLIENT_ID, CLIENT_SECRET, MockInfisical, PROJECT_ID } from "../mock-infisical";
import {
  hostPaseo,
  nodeFolder,
  NS_UID_OF_BOX_USER,
  removeNodeFolder,
  sh,
  startBoxDaemon,
  workerCopies,
  type BoxDaemon,
  type Client,
} from "./daemon";

const NAME = "pnplug";
/** Finished copies of Paseo's terminal worker from before the start: a worker record names the first, none the second. */
const USED_COPY = "0.0.0-000000000001";
const OLD_COPY = "0.0.0-000000000002";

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
    noPasswdEntry: true,
    listenOnSocket: true,
    config: () => ({
      pluginsEnabled: true,
      plugins: { agentbox: { source: "directory", path: plugin } },
    }),
    files: (layout) => {
      for (const name of [USED_COPY, OLD_COPY]) {
        mkdirSync(join(workerCopies(layout.base), name));
        writeFileSync(join(workerCopies(layout.base), name, "paseo-terminal-worker-runtime.json"), "{}");
      }
      mkdirSync(join(layout.home, "terminal-worker"));
      writeFileSync(
        join(layout.home, "terminal-worker", "4000000.json"),
        JSON.stringify({
          recordId: "b159",
          pid: 4_000_000,
          bootId: null,
          createdAt: "2026-12-22T00:00:00.000Z",
          protocolVersion: 1,
          paseoVersion: "0.0.0",
          socketPath: join(layout.home, "tw-b159.sock"),
          secret: "s",
          runtime: USED_COPY,
          terminals: [],
        }),
      );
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

test("B159 box mode: without a passwd entry for the box's uid, the host user's paseo ls and the plugin's schedule list reach the daemon", async () => {
  // The case itself: the daemon's uid has no entry where the daemon runs (getent exits 2 for a key not found).
  const entry = daemon!.asDaemon(`getent passwd ${NS_UID_OF_BOX_USER}`);
  assert.equal(entry.status, 2, `${entry.stdout}${entry.stderr}`);
  const r = hostPaseo(daemon!, ["ls", "--json"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(Array.isArray(JSON.parse(r.stdout)), r.stdout);
  const result = (await c().invokePluginRpc("agentbox", "agentbox.sb.agent-schedules", {})) as { listed: boolean };
  assert.equal(result.listed, true, `${JSON.stringify(result)}\n${pluginLog()}`);
});

test("B159 box mode: without a passwd entry for the box's uid, the starter reads the worker records: the copy one names stays, an old one goes", () => {
  const copies = workerCopies(daemon!.base);
  assert.deepEqual(
    [USED_COPY, OLD_COPY].map((name) => existsSync(join(copies, name))),
    [true, false],
    daemon!.output(),
  );
});

test("B105 box mode with the plugin: the setup checklist's box mode line is green with the network guard on, read by the real daemon from the guard's folder and rules", async () => {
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
