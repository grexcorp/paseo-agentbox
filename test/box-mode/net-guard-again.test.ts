// Invariant BM36, its point on a second `net-guard.sh on` (box-mode/net-guard.sh), against the host's real systemd and
// nftables, with sudo: while the guard is on, `on` replaces its table in one step, never by the unit's stop and start,
// and an `on` whose load fails leaves the old rules in force. The guard must be on for the user who runs the tests, as
// test/box-mode/network.test.ts needs it too, and it is on for that user afterwards: that test runs beside this one.
// Fails, never skips, without sudo or without the guard. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { NET_GUARD_PATHS } from "../../server/net-guard-reader.mjs";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { BOX_MODE, sh } from "./daemon";

const SCRIPT = join(BOX_MODE, "net-guard.sh");
const UNIT = "paseo-box-net-guard.service";
const TABLE = "inet paseo_box_net_guard";

const root = (...args: string[]) => sh("sudo", ["-n", ...args]);
const guardOn = () => root("sh", SCRIPT, "on", "--user", userInfo().username);
/** systemd gives a unit a new one at each start, so the same one means: neither stopped nor started since. */
const invocation = () => sh("systemctl", ["show", "--property=InvocationID", "--value", UNIT]).trim();

/** The table in the kernel; a table made anew, even with the same rules, has another handle. */
const loaded = () => root("nft", "--handle", "list", "table", TABLE);

/** What `nft monitor` prints of the changes to nftables made while `act` runs. */
async function changesDuring(t: TestContext, act: () => void): Promise<string[]> {
  // Root's process, which this one may not signal: it ends when its stdin does.
  const monitor = spawn("sudo", ["-n", "sh", "-c", "stdbuf -oL nft monitor & cat > /dev/null; kill $!"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const ended = new Promise((done) => monitor.once("exit", done));
  t.after(async () => {
    monitor.stdin.end();
    await ended;
  });
  let output = "";
  monitor.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  // A table of the test's own, made and deleted, marks a moment in the output.
  const mark = (name: string) => root("sh", "-ec", `nft add table inet ${name}; nft delete table inet ${name}`);
  const before = `pbng_before_${process.pid}`;
  const after = `pbng_after_${process.pid}`;
  await until(() => {
    mark(before);
    return output.includes(before);
  }, "nft monitor shows a change");
  act();
  mark(after);
  await until(() => output.includes(after), "nft monitor shows the change after the guard's");
  const lines = output.split("\n");
  return lines.slice(
    lines.findLastIndex((line) => line.includes(before)) + 1,
    lines.findIndex((line) => line.includes(after)),
  );
}

test("BM36 box mode: net-guard.sh on, run again while the guard is on, replaces the table in one step and neither stops nor starts the unit", async (t) => {
  assert.notEqual(invocation(), "", `the guard is off: ${UNIT} never started`);
  const started = invocation();
  const changes = await changesDuring(t, guardOn);

  // One transaction ends with one "new generation" line: the table must be there at each.
  let there = true;
  const missing: string[] = [];
  for (const line of changes) {
    if (line.startsWith(`delete table ${TABLE}`)) there = false;
    else if (line.startsWith(`add table ${TABLE}`)) there = true;
    else if (line.startsWith("# new generation") && !there) missing.push(line);
  }
  const shown = changes.join("\n");
  assert.match(shown, new RegExp(`^delete table ${TABLE}`, "m"), "on did not replace the table");
  assert.match(shown, /^# new generation/m);
  assert.deepEqual(missing, [], `the host had no guard for a while:\n${shown}`);
  assert.equal(invocation(), started, "on stopped and started the unit");
});

test("BM36 box mode: net-guard.sh on, run again with a load that fails, says so and leaves the old rules in force", (t) => {
  const dir = tempDir("av-net-guard-again-");
  t.after(guardOn);
  // An nft that takes the ruleset at the check and refuses to load it: the kernel's answer may change in between.
  const nft = root("sh", "-c", "command -v nft").trim();
  writeFileSync(join(dir, "nft"), `#!/bin/sh\n[ "$1" = -f ] && { echo "no load" >&2; exit 1; }\nexec ${nft} "$@"\n`);
  chmodSync(join(dir, "nft"), 0o755);
  const table = loaded();
  const rules = readFileSync(NET_GUARD_PATHS.rules, "utf8");
  const started = invocation();

  // For another user, so that rules or a file of the failed run would differ from the old ones.
  const path = `PATH=${dir}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`;
  const r = spawnSync("sudo", ["-n", "env", path, "sh", SCRIPT, "on", "--user", "nobody"], { encoding: "utf8" });

  assert.equal(r.status, 78, r.stderr);
  assert.match(r.stderr, /^Box mode network guard: nft did not load the rules .*nothing was changed\.$/m);
  assert.equal(loaded(), table);
  // The daemon reads here whom the guard is for: the user of the rules in force.
  assert.equal(readFileSync(NET_GUARD_PATHS.rules, "utf8"), rules);
  assert.equal(invocation(), started);
  assert.match(root("sh", SCRIPT, "check"), /: on\.$/m);
});

test("BM36 box mode: net-guard.sh on, run again when a file of it cannot be written, fails before it touches the rules in force", (t) => {
  // A folder in the place where the script writes the unit's new text: root's write fails there too.
  const blocked = `/etc/systemd/system/${UNIT}.new`;
  root("mkdir", blocked);
  t.after(() => {
    root("rmdir", blocked);
    guardOn();
  });
  const table = loaded();
  const rules = readFileSync(NET_GUARD_PATHS.rules, "utf8");

  const r = spawnSync("sudo", ["-n", "sh", SCRIPT, "on", "--user", "nobody"], { encoding: "utf8" });

  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`${UNIT}\\.new`));
  assert.equal(loaded(), table);
  assert.equal(readFileSync(NET_GUARD_PATHS.rules, "utf8"), rules);
});
