// box-mode/no-host-start, the guard box mode's setup puts before each provider's command (setup-config.mjs): Paseo
// runs that command without any plugin hook to list a draft agent's slash commands or controls, and then it must
// start nothing on the host. Only Paseo's check of the installed version passes. Behind the hook the own starter takes
// the guard off (test/own-starter.test.ts, OS3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_GUARD_FILE } from "../server/own-starter";

const GUARD = join(import.meta.dirname, "..", "box-mode", HOST_GUARD_FILE);

/** A stand-in provider that notes its arguments in `ran` and prints a version. */
function provider(): { program: string; ran: string } {
  const dir = mkdtempSync(join(tmpdir(), "host-guard-"));
  const program = join(dir, "claude");
  const ran = join(dir, "ran");
  writeFileSync(program, `#!/bin/sh\necho "$*" >> '${ran}'\necho '2.1.0 (Claude Code)'\n`);
  chmodSync(program, 0o755);
  return { program, ran };
}

test("host guard: every start but the version check prints its sentence, exits 78 and starts nothing", () => {
  const { program, ran } = provider();
  for (const args of [
    [program],
    [program, "--output-format", "stream-json"],
    [program, "--version", "--settings", "x"],
    ["--version"],
    [program, "app-server"],
    [],
  ]) {
    const r = spawnSync(GUARD, args, { encoding: "utf8", timeout: 10_000 });
    assert.equal(r.status, 78, args.join(" "));
    assert.equal(r.stdout, "");
    assert.match(
      r.stderr,
      /^Agentbox: in box mode a provider starts only in a project's box, behind the plugin's hook; nothing was started on the host\.\n$/,
    );
  }
  assert.equal(existsSync(ran), false, "the provider never ran");
});

test("host guard: a command with `--version` as its last word runs as it is and hands on its answer, also with the command's own arguments before it", () => {
  const { program, ran } = provider();
  for (const args of [
    [program, "--version"],
    [program, "--profile", "work", "--version"],
  ]) {
    const r = spawnSync(GUARD, args, { encoding: "utf8", timeout: 10_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "2.1.0 (Claude Code)\n");
  }
  assert.equal(readFileSync(ran, "utf8"), "--version\n--profile work --version\n");
});
