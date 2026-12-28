// `setup.sh on` cut off hard before, during and after each step that copies, moves, removes or changes a unit, on the
// stand-in host of test/box-mode-machine.ts: the way it then names (`on` again, or `off`) goes through, and `off` puts
// everything back as it was. One `on` runs through and what a kill would leave at each moment is kept
// (test/box-mode-cut.ts); the second test kills it for real and compares.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { BOXES_FOLDER, DATA_FOLDER, RECORD_FILE } from "../shared/box-record";
import { changing, contents, cuts, host, keptCopies, setupToCut } from "./box-mode-cut";
import {
  cliFolder,
  libDir,
  type Machine,
  OLD_UNIT,
  onArgs,
  patchedTexts,
  REFUSED,
  setup,
  unitsDir,
} from "./box-mode-machine";

const DAEMON_UNIT = "paseo-box-daemon.service";
const [OLD_BOX, LEFT_BOX] = ["a".repeat(64), "b".repeat(64)];
const boxesFile = (m: Machine) => join(m.dir, "boxes-there");
const oldUnitLink = (m: Machine) => join(unitsDir(m), OLD_UNIT);

function record(home: string, box: string, project: string): void {
  const folder = join(home, DATA_FOLDER, BOXES_FOLDER, box);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RECORD_FILE), JSON.stringify({ port: 47100, project, worktrees: null }));
}

/**
 * A host on which every step of `on` has something to do: the old unit is a link systemctl's disable takes away, a box
 * runs, a credential file lies outside PASEO_HOME, an earlier box mode left a box and a box home of the name of a box
 * from outside box mode.
 */
function fullHost(): Machine {
  const m = host(false);
  const unit = join(m.dir, OLD_UNIT);
  writeFileSync(unit, "[Service]\n");
  mkdirSync(unitsDir(m), { recursive: true });
  symlinkSync(unit, oldUnitLink(m));
  writeFileSync(join(m.dir, "old-unit-file"), oldUnitLink(m));
  const credential = join(m.dir, "client-id");
  writeFileSync(credential, "the client id\n");
  writeFileSync(
    join(m.paseoHome, "plugin-settings", "agentbox", "vault.json"),
    JSON.stringify({ version: 1, values: { clientIdFile: credential } }),
  );
  record(m.paseoHome, "shop", join(m.projects, "shop"));
  mkdirSync(join(m.boxHomes, "shop"));
  writeFileSync(boxesFile(m), `${OLD_BOX} paseo-agentbox-shop\n`);
  assert.equal(setup(m, onArgs(m)).status, 0);
  record(m.paseoHome, "left", join(m.projects, "left"));
  assert.equal(setup(m, ["off"]).status, 0);
  writeFileSync(boxesFile(m), `${OLD_BOX} paseo-agentbox-shop\n${LEFT_BOX} paseo-agentbox-left\n`);
  writeFileSync(join(m.dir, "boxes-running"), `${OLD_BOX}\n`);
  return m;
}

/** Which units run and which start by themselves, by the calls systemctl met; the old one did both at first. */
function units(calls: string[]) {
  const [running, enabled] = [new Set([OLD_UNIT]), new Set([OLD_UNIT])];
  for (const call of calls) {
    const [program, user, what, ...rest] = call.split(" ");
    if (program !== "systemctl" || user !== "--user") continue;
    const now = rest.includes("--now");
    for (const unit of rest.filter((word) => !word.startsWith("-"))) {
      if (what === "start" || (what === "enable" && now)) running.add(unit);
      if (what === "stop" || (what === "disable" && now)) running.delete(unit);
      if (what === "enable") enabled.add(unit);
      if (what === "disable") enabled.delete(unit);
    }
  }
  return { running: [...running].sort(), enabled: [...enabled].sort() };
}

/** What setup changes below `top`, a home folder or what is kept of one: each path with its kind, rights and content. */
function filesOf(m: Machine, top: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const folder of changing(m))
    for (const entry of readdirSync(join(top, folder), { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const rights = (lstatSync(path).mode & 0o7777).toString(8);
      found[path.slice(top.length + 1)] = entry.isSymbolicLink()
        ? `link ${readlinkSync(path)}`
        : entry.isDirectory()
          ? `folder ${rights}`
          : `${rights} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    }
  return found;
}

/** A full host, what it held, and what a kill leaves of `on` at each moment; made once for both tests. */
function keptOn() {
  const m = fullHost();
  const beside = readdirSync(dirname(m.paseoHome));
  const before = { home: contents(m.paseoHome), paseo: patchedTexts(m), link: readlinkSync(oldUnitLink(m)), beside };
  const cut = cuts(m, {
    cp: "*",
    mv: "*",
    rm: "*",
    rmdir: "*",
    ln: "*",
    sync: "*",
    // The units, written from their templates.
    sed: "*'s|@'*",
    systemctl: "'--user daemon-reload'|'--user stop '*|'--user disable '*|'--user enable '*|'--user start '*",
    podman: "'stop '*|'rm '*|'unshare chown '*",
    node: "*'/apply-patch.mjs --backup '*|*'/setup-config.mjs on '*|*'/box-records.mjs '*|*'/neutral-start.mjs on '*",
  });
  const left = cut.keep(() => {
    const on = setup(m, onArgs(m));
    assert.equal(on.status, 0, on.stderr);
  });
  // Every kind of step was met: one no pattern above fits any more would go uncut.
  for (const step of [
    ...[/^cp .*\/state\/home\.new$/, /^mv .*\/state\/setup\.env$/, /^mv .*\/state\/home$/, /^rm .*\/state\/halfway$/],
    ...[/^rmdir /, /^ln /, /^sed .*paseo-box-daemon\.service$/, /^systemctl --user daemon-reload$/],
    ...[/^systemctl --user stop /, /^systemctl --user disable /, /^systemctl --user enable --now /],
    ...[/^podman stop /, /^podman rm /, /^podman unshare chown /],
    ...[/^node .*\/apply-patch\.mjs /, /^node .*\/setup-config\.mjs on /, /^node .*\/neutral-start\.mjs on /],
    ...[/^node .*\/box-records\.mjs left /, /^node .*\/box-records\.mjs unowned /, /^node .*\/box-records\.mjs mark /],
  ])
    assert.ok(
      left.some(({ call }) => step.test(call)),
      `${step} in:\n${cut.calls().join("\n")}`,
    );
  return { m, before, cut, left };
}
let made: ReturnType<typeof keptOn> | undefined;
const shared = () => (made ??= keptOn());

/** That everything is as before `on`; `calls` are all calls the host met up to now, `aside` PASEO_HOME as box mode had it. */
function assertBack(at: string, calls: string[], aside: boolean, said: string): void {
  const { m, before } = shared();
  assert.deepEqual(contents(m.paseoHome), before.home, `${at}: PASEO_HOME`);
  assert.deepEqual(patchedTexts(m), before.paseo, `${at}: Paseo's files`);
  assert.deepEqual(units(calls), { running: [OLD_UNIT], enabled: [OLD_UNIT] }, at);
  assert.deepEqual(readdirSync(unitsDir(m)), [OLD_UNIT], `${at}: the units there`);
  assert.equal(readlinkSync(oldUnitLink(m)), before.link, at);
  assert.ok(!existsSync(join(cliFolder(m), "paseo")), `${at}: the CLI wrapper's link`);
  assert.ok(readFileSync(boxesFile(m), "utf8").includes(OLD_BOX), `${at}: the box from before stays`);
  assert.deepEqual(keptCopies(m), [], at);
  // Root's network guard is on, and this script alone ends it.
  assert.ok(existsSync(join(libDir(m), "box-mode", "net-guard.sh")), `${at}: the network guard's script`);
  assert.ok(!existsSync(join(libDir(m), "state", "setup.env")), `${at}: nothing says box mode is on`);
  const beside = readdirSync(dirname(m.paseoHome)).filter((name) => !before.beside.includes(name));
  assert.equal(beside.length, aside ? 1 : 0, `${at}: beside PASEO_HOME: ${beside.join(", ")}`);
  for (const name of beside) {
    const folder = join(dirname(m.paseoHome), name);
    assert.ok(said.includes(`lies in ${folder},`), `${at}: names ${folder} in ${said}`);
    assertChats(folder, at);
  }
}

/** That every chat is in `home`, and its config and settings are whole. */
function assertChats(home: string, at: string): void {
  for (const [path, text] of Object.entries(shared().before.home))
    if (path.startsWith("agents/")) assert.equal(readFileSync(join(home, path), "utf8"), text, `${at}: ${path}`);
  for (const path of ["config.json", "plugin-settings/agentbox/vault.json"])
    assert.doesNotThrow(() => JSON.parse(readFileSync(join(home, path), "utf8")), `${at}: ${path}`);
}

test("setup B264: after on was cut off at any step, on run again goes through or names off, and off puts everything back as it was, with no chat, setting or box from before lost", () => {
  const { m, before, cut, left } = shared();
  const state = join(libDir(m), "state");
  const installed = join(libDir(m), "box-mode", "setup.sh");
  const all = m.calls();
  const seen = new Set<string>();
  const ways = { again: 0, off: 0, on: 0 };
  for (const cutOff of left) {
    const at = `${cutOff.point}: ${cutOff.call}`;
    const was = units(all.slice(0, cutOff.met));
    // The same host as at a moment before: the same way back.
    const same = JSON.stringify([filesOf(m, cutOff.folder), cutOff.boxes, was]);
    if (seen.has(same)) continue;
    seen.add(same);
    /** What setup.sh met since the cut, after what the host had met by then. */
    const after = (from: number) => [...all.slice(0, cutOff.met), ...m.calls().slice(from)];
    cut.restore(cutOff);
    assertChats(m.paseoHome, at);
    const copied = existsSync(join(state, "home"));
    assert.deepEqual(contents(copied ? join(state, "home") : m.paseoHome), before.home, `${at}: a whole PASEO_HOME`);
    let from = m.calls().length;
    const again = setup(m, onArgs(m));
    if (again.status !== 0) {
      ways.off++;
      assert.equal(again.status, REFUSED, `${at}: ${again.stderr}`);
      assert.ok(again.stderr.includes(`run ${installed} off first`), `${at}: ${again.stderr}`);
      assert.deepEqual(filesOf(m, m.user), filesOf(m, cutOff.folder), `${at}: the refused on changed nothing`);
    } else {
      assertChats(m.paseoHome, at);
      assert.ok(units(after(from)).running.includes(DAEMON_UNIT), `${at}: box mode runs`);
      assert.ok(!units(after(from)).running.includes(OLD_UNIT), `${at}: the old daemon does not`);
      if (existsSync(installed) && copied) ways.on++;
      else ways.again++;
    }
    const off = spawnSync(installed, ["off"], { encoding: "utf8", env: m.env, timeout: 60_000 });
    assert.equal(off.status, 0, `${at}: ${off.stderr}`);
    assertBack(at, after(from), copied || again.status === 0, off.stdout);
    if (again.status !== 0) continue;
    // Whoever does not want box mode any more runs off right after the cut.
    cut.restore(cutOff);
    from = m.calls().length;
    const instead = setup(m, ["off"]);
    assert.equal(instead.status, 0, `${at}: ${instead.stderr}`);
    assertBack(at, after(from), copied, instead.stdout);
  }
  // Every way was met: on anew, off alone, and box mode on already.
  for (const [way, times] of Object.entries(ways)) assert.ok(times > 0, way);
});

test("setup B264: on killed at a step leaves what was kept of that moment", () => {
  const { m, cut, left } = shared();
  const args = onArgs(m);
  for (const [moment, call] of [
    ["during", / \S+\/state\/home\.new$/],
    ["during.3", /apply-patch\.mjs/],
    ["after", /^systemctl --user disable /],
  ] as const) {
    const wanted = left.find(({ point, call: met }) => point.endsWith(` ${moment}`) && call.test(met));
    assert.ok(wanted, `${moment} ${call}`);
    cut.restore(left[0]!);
    cut.at(wanted.point);
    const killed = setupToCut(m, args);
    assert.notEqual(killed.status, 0, wanted.call);
    cut.at(null);
    assert.deepEqual(filesOf(m, m.user), filesOf(m, wanted.folder), wanted.call);
  }
});
