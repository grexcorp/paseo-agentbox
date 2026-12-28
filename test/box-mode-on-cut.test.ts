// `setup.sh on` cut off hard before, during and after each step that copies, moves, removes or changes a unit, on the
// stand-in host of test/box-mode-machine.ts: the way it then names (`on` again, or `off`) goes through, and `off` puts
// everything back as it was. One `on` runs through and what a kill would leave at each moment is kept
// (test/box-mode-cut.ts); the second test kills it for real and compares.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { BOXES_FOLDER, CREATING_FILE, DATA_FOLDER, NO_BOX, RECORD_FILE } from "../shared/box-record";
import { changing, contents, cuts, host, keptCopies, pathsIn, setupToCut } from "./box-mode-cut";
import { PATCHED_FILES } from "./box-mode-install";
import {
  cliFolder,
  libDir,
  type Machine,
  OLD_UNIT,
  onArgs,
  patchedTexts,
  REFUSED,
  ROOT,
  setup,
  unitsDir,
} from "./box-mode-machine";

const DAEMON_UNIT = "paseo-box-daemon.service";
const [OLD_BOX, LEFT_BOX] = ["a".repeat(64), "b".repeat(64)];
const boxesFile = (m: Machine) => join(m.dir, "boxes-there");
const oldUnitLink = (m: Machine) => join(unitsDir(m), OLD_UNIT);

function record(home: string, box: string, project: string | null): void {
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

test("setup B271: a box the old daemon made after on was cut off stays with its home when off runs, which removes only a box whose home lies in the box homes' folder, and names one whose home went aside with PASEO_HOME", () => {
  const { m, cut, left } = shared();
  const state = join(libDir(m), "state");
  const seen = new Set<string>();
  const met = { kept: 0, aside: 0 };
  for (const cutOff of left) {
    const at = `${cutOff.point}: ${cutOff.call}`;
    // From the list of the boxes on: before it `off` looks at none.
    if (!existsSync(join(cutOff.folder, relative(m.user, state), "boxes"))) continue;
    const same = JSON.stringify([filesOf(m, cutOff.folder), cutOff.boxes]);
    if (seen.has(same)) continue;
    seen.add(same);
    cut.restore(cutOff);
    record(m.paseoHome, "mine", join(m.projects, "mine"));
    const home = join(m.paseoHome, DATA_FOLDER, BOXES_FOLDER, "mine", "home");
    mkdirSync(home);
    writeFileSync(join(home, "chat"), "a chat since\n");
    // The shared box, which a start without a project made.
    record(m.paseoHome, NO_BOX, null);
    const sharedHome = join(m.paseoHome, DATA_FOLDER, BOXES_FOLDER, NO_BOX, "home");
    mkdirSync(sharedHome, { recursive: true });
    const [mine, boxModes, sharedBox] = ["c".repeat(64), "d".repeat(64), "e".repeat(64)];
    appendFileSync(
      boxesFile(m),
      `${mine} paseo-agentbox-mine ${home}\n${boxModes} paseo-agentbox-other ${m.boxHomes}/other\n${sharedBox} paseo-agentbox-${NO_BOX} ${sharedHome}\n`,
    );
    const copied = existsSync(join(state, "home"));
    const off = setup(m, ["off"]);
    assert.equal(off.status, 0, `${at}: ${off.stderr}`);
    const there = readFileSync(boxesFile(m), "utf8");
    assert.ok(there.includes(mine), `${at}: the box made since stays`);
    assert.ok(there.includes(sharedBox), `${at}: the shared box made since stays`);
    assert.ok(there.includes(OLD_BOX), `${at}: the box from before stays`);
    assert.ok(!there.includes(boxModes), `${at}: the box of box mode goes`);
    // PASEO_HOME comes back as `on` copied it: what was written there since lies in the folder aside.
    const names = off.stdout.includes("these boxes stay, but their homes went aside with PASEO_HOME: mine none. ");
    assert.equal(names, copied, `${at}: ${off.stdout}`);
    // The tab offers neither Delete Box nor Create Box for the shared one.
    assert.equal(off.stdout.includes("for the shared box none choose Set Up Again"), copied, `${at}: ${off.stdout}`);
    if (copied) met.aside++;
    else {
      met.kept++;
      assert.equal(readFileSync(join(home, "chat"), "utf8"), "a chat since\n", at);
      assert.ok(!existsSync(join(dirname(home), CREATING_FILE)), `${at}: not marked missing`);
    }
  }
  for (const [way, times] of Object.entries(met)) assert.ok(times > 0, way);
});

test("setup B271: the files on tells one mount from two by are gone after the next on, also those of one cut off, and nothing else goes with them", () => {
  // Before the link is made, then with it, before and after the look at it.
  for (const point of ["1 before", "1 after", "2 before"]) {
    const m = host(false);
    const probes = () => pathsIn(m.user, "-name", "box-mode-probe-*");
    let first = libDir(m);
    while (!existsSync(first)) first = dirname(first);
    // What bears such a name, but is not what setup leaves: a file that holds something, a longer name, a link, a folder.
    for (const folder of [first, dirname(m.paseoHome)]) {
      writeFileSync(join(folder, "box-mode-probe-abc123"), "mine\n");
      writeFileSync(join(folder, "box-mode-probe-abc1234"), "");
      symlinkSync("nowhere", join(folder, "box-mode-probe-abc124"));
      mkdirSync(join(folder, "box-mode-probe-abc125"));
    }
    const before = probes();
    const cut = cuts(m, { ln: "*/box-mode-probe-*", rm: "*/box-mode-probe-*" });
    cut.at(point);
    assert.notEqual(setupToCut(m, onArgs(m)).status, 0, `${point}: cut off`);
    cut.at(null);
    assert.ok(probes().length > before.length, `${point}: leaves a file`);
    const on = setup(m, onArgs(m));
    assert.equal(on.status, 0, `${point}: ${on.stderr}`);
    assert.deepEqual(probes(), before, point);
  }
});

/** `setup.sh` of LIB, as a refusal names it. */
const setupInLib = (m: Machine, args: string[]) =>
  spawnSync(join(libDir(m), "box-mode", "setup.sh"), args, { encoding: "utf8", env: m.env, timeout: 60_000 });

test("setup B264: box mode's files an off cut off at its end left never stand for those of an on cut off after it: the off it names runs", () => {
  const m = host(false);
  const lib = libDir(m);
  const home = contents(m.paseoHome);
  const cut = cuts(m);
  const on = () => {
    const r = setup(m, onArgs(m));
    assert.equal(r.status, 0, r.stderr);
  };
  on();
  cut.at("0 never");
  assert.equal(setup(m, ["off"]).status, 0);
  const last = 1 + cut.calls().findIndex((call) => call.startsWith("rm ") && call.includes(` ${lib}/server `));
  assert.ok(last > 0, cut.calls().join("\n"));
  /** Ends `off` at its removal of LIB's files, once LIB/state is gone. */
  const offCut = (moment: "before" | "after") => {
    on();
    cut.at(`${last} ${moment}`);
    assert.notEqual(setupToCut(m, ["off"]).status, 0);
    cut.at(null);
    assert.ok(!existsSync(join(lib, "state")) && existsSync(join(lib, "box-mode", "setup.sh")), moment);
    assert.equal(existsSync(join(lib, "server")), moment === "before", moment);
  };
  offCut("before");
  // That copy is whole, but the files `on` would copy are those it removes first.
  const left = filesOf(m, m.user);
  const own = setupInLib(m, onArgs(m));
  assert.equal(own.status, REFUSED, own.stderr);
  assert.match(
    own.stderr,
    /box-mode is what an earlier off left; run the plugin's own box-mode\/setup\.sh on; nothing/,
  );
  assert.deepEqual(filesOf(m, m.user), left);
  offCut("after");
  const moments = cut.keep(on);
  const placed = moments.findIndex(({ call }) => call.endsWith(` ${lib}/new/box-mode ${lib}/box-mode`));
  assert.ok(placed > 0);
  const seen = new Set<string>();
  // From the state's first file to box mode's new files in their place.
  for (const cutOff of moments.slice(1, placed + 2)) {
    const same = JSON.stringify(filesOf(m, cutOff.folder));
    if (seen.has(same)) continue;
    seen.add(same);
    const at = `${cutOff.point}: ${cutOff.call}`;
    cut.restore(cutOff);
    const again = setup(m, onArgs(m));
    if (again.status !== 0) {
      assert.equal(again.status, REFUSED, `${at}: ${again.stderr}`);
      assert.ok(again.stderr.includes(`run ${lib}/box-mode/setup.sh off first`), `${at}: ${again.stderr}`);
    }
    const off = setupInLib(m, ["off"]);
    assert.equal(off.status, 0, `${at}: ${off.stderr}`);
    assert.deepEqual(contents(m.paseoHome), home, at);
  }
  assert.ok(seen.size > 5, `${seen.size} states of the host`);
});

test("setup B264: the network guard's script on cut off had removed is back before off forgets box mode", () => {
  const { m, cut, left } = shared();
  const script = join(libDir(m), "box-mode", "net-guard.sh");
  const gone = left.find(({ point, call }) => point.endsWith(" after") && call === `rm -rf -- ${dirname(script)}`);
  assert.ok(gone);
  cut.restore(gone);
  assert.ok(!existsSync(script));
  cut.at("0 never");
  assert.equal(setup(m, ["off"]).status, 0);
  const calls = cut.calls();
  const forgets = calls.findIndex((call) => call.endsWith("/state.went") && call.startsWith("mv "));
  assert.ok(forgets >= 0, calls.join("\n"));
  const text = readFileSync(join(ROOT, "box-mode", "net-guard.sh"), "utf8");
  for (const [i, call] of calls.entries())
    for (const moment of ["before", "during", "after"]) {
      // From the step before that one on; a rename has no middle, and rm alone has one here.
      if (i < forgets - 1 || (moment === "during" && !/^(rm|cp) /.test(call))) continue;
      cut.restore(gone);
      cut.at(`${i + 1} ${moment}`);
      assert.notEqual(setupToCut(m, ["off"]).status, 0, `${moment} ${call}: cut off`);
      cut.at(null);
      const again = setup(m, ["off"]);
      assert.equal(again.status, 0, `${moment} ${call}: ${again.stderr}`);
      assert.ok(existsSync(script), `${moment} ${call}: the script is there`);
      assert.equal(readFileSync(script, "utf8"), text, `${moment} ${call}`);
    }
});

test("setup B264: a Paseo installed by hand after on was cut off in the patch keeps its files when off runs", () => {
  const { m, cut, left } = shared();
  const newer = shared().before.paseo.map((text) => `${text}\n// a newer Paseo\n`);
  let met = 0;
  for (const cutOff of left) {
    if (!cutOff.call.includes("/apply-patch.mjs ")) continue;
    cut.restore(cutOff);
    if (!existsSync(join(libDir(m), "state", "patch-backup"))) continue;
    met++;
    for (const [i, file] of PATCHED_FILES.entries()) writeFileSync(join(m.server, "dist", "server", file), newer[i]!);
    const off = setup(m, ["off"]);
    assert.equal(off.status, 0, `${cutOff.point}: ${off.stderr}`);
    assert.deepEqual(patchedTexts(m), newer, cutOff.point);
  }
  assert.ok(met > PATCHED_FILES.length, `${met} moments with a backup of Paseo`);
});
