// Box mode (box-mode/paseo-daemon-ns.sh): the starter starts the daemon only while every provider behind the wrap has
// Paseo's agent tools off, which reach every agent on the host. The real daemon and a real rootless Podman box (setup in
// test/box-mode/daemon.ts). Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startBoxDaemon } from "./daemon";

const WRAP = ["/usr/local/bin/box-enter", "--wrap", "--", "claude"];

test("box mode: a provider behind the wrap with Paseo's agent tools on starts nothing", async () => {
  await assert.rejects(
    startBoxDaemon("b80-paseo-tools-on", {
      config: {
        agents: { providers: { claude: { command: WRAP, paseoTools: { disabledTools: ["create_workspace"] } } } },
      },
    }),
    /the starter exited 78 before the daemon answered:\nBox mode: the provider claude runs behind the wrap with Paseo's agent tools on \(set agents\.providers\.claude\.paseoTools\.enabled to false in \S+\/config\.json\); nothing was started\./,
  );
});

test("box mode: a provider behind the wrap with Paseo's agent tools off starts the daemon", async () => {
  const daemon = await startBoxDaemon("b80-paseo-tools-off", {
    config: { agents: { providers: { claude: { command: WRAP, paseoTools: { enabled: false } } } } },
  });
  await daemon.stop();
});
