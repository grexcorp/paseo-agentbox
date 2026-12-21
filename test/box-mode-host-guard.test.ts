// box-mode/no-host-start, the guard box mode's setup puts before each provider's command (setup-config.mjs): Paseo
// runs that command without any plugin hook (a draft agent's slash commands or controls, the model list, the version
// check, an ACP probe), and then it starts the command in the neutral box `none` through the plugin's neutral start
// file (`NEUTRAL_START_FILE`, which the plugin writes in box mode), never on the host. Without that file it starts
// nothing. Behind the hook the own starter takes the guard off (test/own-starter.test.ts, OS3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_GUARD_FILE, NEUTRAL_START_FILE } from "../server/own-starter";
import { defaultDataDir } from "../server/data-dir";

const GUARD = join(import.meta.dirname, "..", "box-mode", HOST_GUARD_FILE);

const REFUSED =
  /^Agentbox: in box mode a provider starts without the plugin's hook only in the neutral box, and the plugin has not set that up yet; nothing was started\.\n$/;

/**
 * A PASEO_HOME whose plugin data folder holds a stand-in neutral start file (with `neutral`) that notes each argument
 * on its own line in `ran`, and a stand-in provider that would note its arguments in `onHost`.
 */
function home(neutral = true): { paseoHome: string; program: string; ran: string; onHost: string } {
  const paseoHome = mkdtempSync(join(tmpdir(), "host-guard-"));
  const data = defaultDataDir({ PASEO_HOME: paseoHome });
  mkdirSync(data, { recursive: true });
  const ran = join(paseoHome, "ran");
  const onHost = join(paseoHome, "on-host");
  if (neutral)
    writeFileSync(
      join(data, NEUTRAL_START_FILE),
      `for word in "$@"; do printf '%s\\n' "$word" >> '${ran}'; done\necho '2.1.0 (Claude Code)'\n`,
      { mode: 0o600 },
    );
  const program = join(paseoHome, "claude");
  writeFileSync(program, `#!/bin/sh\necho "$*" >> '${onHost}'\n`);
  chmodSync(program, 0o755);
  return { paseoHome, program, ran, onHost };
}

const guard = (args: string[], env: NodeJS.ProcessEnv) =>
  spawnSync(GUARD, args, { encoding: "utf8", timeout: 10_000, env: { PATH: process.env.PATH, ...env } });

test("host guard: every start, the version check too, goes to the neutral start file with the whole command and hands on its answer; nothing runs on the host", () => {
  const { paseoHome, program, ran, onHost } = home();
  const commands = [
    [program],
    [program, "--output-format", "stream-json"],
    [program, "--version"],
    [program, "app-server", "it's a word with spaces"],
  ];
  for (const args of commands) {
    const r = guard(args, { PASEO_HOME: paseoHome });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "2.1.0 (Claude Code)\n");
  }
  assert.equal(readFileSync(ran, "utf8"), `${commands.flat().join("\n")}\n`);
  assert.equal(existsSync(onHost), false, "the provider never ran on the host");
});

test("host guard: without the neutral start file, without PASEO_HOME or without a command it prints its sentence, exits 78 and starts nothing", () => {
  const without = home(false);
  const withFile = home();
  for (const [args, env] of [
    [[without.program], { PASEO_HOME: without.paseoHome }],
    [[without.program, "--version"], { PASEO_HOME: without.paseoHome }],
    [[withFile.program], {}],
    [[withFile.program], { PASEO_HOME: "" }],
    [[], { PASEO_HOME: withFile.paseoHome }],
  ] as const) {
    const r = guard([...args], env);
    assert.equal(r.status, 78, `${args.join(" ")} ${JSON.stringify(env)}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, REFUSED);
  }
  assert.equal(existsSync(without.onHost) || existsSync(withFile.onHost), false, "the provider never ran on the host");
  assert.equal(existsSync(withFile.ran), false, "the neutral start file ran for no refused start");
});
