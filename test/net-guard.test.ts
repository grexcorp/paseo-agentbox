// Box mode's network guard (box-mode/net-guard.sh, docs/setup.md "Box mode: the network guard"): the script names the
// unit the setup checklist asks systemd about, and refuses without root before it changes anything. Loading the rule
// needs root and nftables: CI's job `box-mode-tests` runs `on`, `check` and `off` with sudo, and
// test/box-mode/network.test.ts shows a box reaching no address of the host under it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NET_GUARD_RULES } from "../server/box-mode-setup";
import { NET_GUARD_UNIT } from "../shared/setup-checklist";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "net-guard.sh");

test("B105: net-guard.sh names the unit the setup checklist asks systemd about, and the rules file it reads", () => {
  const text = readFileSync(SCRIPT, "utf8");
  assert.equal(`${/^ {2}name=([a-z-]+)$/m.exec(text)?.[1]}.service`, NET_GUARD_UNIT);
  assert.equal(/^ {2}rules=(\S+)$/m.exec(text)?.[1], NET_GUARD_RULES);
});

test("B105: net-guard.sh on and off refuse without root, with one sentence and 78, and a wrong call says how to call it", (t) => {
  // A stand-in `id` says uid 1000 whoever runs the test, so a run as root never changes the host.
  const bin = mkdtempSync(join(tmpdir(), "av-net-guard-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, "id"), '#!/bin/sh\n[ "$1" = -u ] && [ $# -eq 1 ] && { echo 1000; exit 0; }\nexit 1\n');
  chmodSync(join(bin, "id"), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` };
  for (const args of [["on", "--user", "nobody"], ["off"]]) {
    const r = spawnSync("/bin/sh", [SCRIPT, ...args], { encoding: "utf8", env });
    assert.equal(r.status, 78, r.stderr);
    assert.match(r.stderr, /^Box mode network guard: run it as root \(sudo\); nothing was changed\.\n$/);
  }
  const r = spawnSync("/bin/sh", [SCRIPT, "start"], { encoding: "utf8", env });
  assert.equal(r.status, 78);
  assert.match(r.stderr, /Use: net-guard\.sh on --user <name> \| off \| check/);
});
