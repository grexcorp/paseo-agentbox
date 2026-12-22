// Box mode (box-mode/paseo-daemon-ns.sh): the starter starts the daemon only while every provider behind the wrap has
// Paseo's agent tools off, which reach every agent on the host, and only while no provider but claude and codex is on,
// each with box mode's guard before its command (BM33). The real daemon and a real rootless Podman box (setup in
// test/box-mode/daemon.ts). Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOST_GUARD_FILE } from "../../server/own-starter";
import { BOX_MODE, setUpConfig, startBoxDaemon } from "./daemon";

const GUARD = join(BOX_MODE, HOST_GUARD_FILE);

test("B108: box mode: claude as setup leaves it, with Paseo's agent tools on again, starts nothing", async () => {
  await assert.rejects(
    startBoxDaemon("b108-paseo-tools-on", {
      files: (layout) => {
        setUpConfig(layout);
        const path = join(layout.home, "config.json");
        const config = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
        config.agents.providers.claude.paseoTools.enabled = true;
        writeFileSync(path, JSON.stringify(config));
      },
    }),
    /the starter exited 78 before the daemon answered:\nBox mode: the provider claude runs behind the wrap with Paseo's agent tools on \(set agents\.providers\.claude\.paseoTools\.enabled to false in \S+\/config\.json\); nothing was started\./,
  );
});

test("box mode: claude with box mode's guard before its command and Paseo's agent tools off starts the daemon", async () => {
  const daemon = await startBoxDaemon("b80-paseo-tools-off", {
    config: { agents: { providers: { claude: { command: [GUARD, "claude"], paseoTools: { enabled: false } } } } },
  });
  await daemon.stop();
});

test("BM33: box mode: a provider on without box mode's guard starts nothing, named with how to turn it off", async () => {
  for (const [name, providers, id] of [
    ["bm33-opencode", { opencode: { enabled: true } }, "opencode"],
    ["bm33-claude", { claude: { command: ["claude"], paseoTools: { enabled: false } } }, "claude"],
  ] as const) {
    await assert.rejects(
      startBoxDaemon(name, { config: { agents: { providers } } }),
      new RegExp(
        `the starter exited 78 before the daemon answered:\\nBox mode runs only Claude and Codex, each with box mode's guard before its command, and the provider ${id} is on without it \\(turn it off: set agents\\.providers\\.${id}\\.enabled to false in \\S+\\/config\\.json\\); nothing was started\\.`,
      ),
      name,
    );
  }
});
