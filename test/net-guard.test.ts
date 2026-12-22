// Box mode's network guard (box-mode/net-guard.sh, docs/setup.md "Box mode: the network guard"): the script names the
// unit the setup checklist asks systemd about, and refuses without root before it changes anything. Loading the rule
// needs root and nftables: CI's job `box-mode-tests` runs `on`, `check` and `off` with sudo, and
// test/box-mode/network.test.ts shows a box reaching no address of the host under it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NET_GUARD_UNIT } from "../shared/setup-checklist";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "net-guard.sh");

test("B105: net-guard.sh names the unit the setup checklist asks systemd about", () => {
  const name = /^ {2}name=([a-z-]+)$/m.exec(readFileSync(SCRIPT, "utf8"))?.[1];
  assert.equal(`${name}.service`, NET_GUARD_UNIT);
});

test("B105: net-guard.sh on and off refuse without root, with one sentence and 78, and a wrong call says how to call it", () => {
  for (const args of [["on", "--user", "nobody"], ["off"]]) {
    const r = spawnSync("/bin/sh", [SCRIPT, ...args], { encoding: "utf8" });
    assert.equal(r.status, 78, r.stderr);
    assert.match(r.stderr, /^Box mode network guard: run it as root \(sudo\); nothing was changed\.\n$/);
  }
  const r = spawnSync("/bin/sh", [SCRIPT, "start"], { encoding: "utf8" });
  assert.equal(r.status, 78);
  assert.match(r.stderr, /Use: net-guard\.sh on --user <name> \| off \| check/);
});
