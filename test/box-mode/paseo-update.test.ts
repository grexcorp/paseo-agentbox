// Box mode with Paseo's own update button: Paseo installed as a global npm install of the host user (the test's
// user), patched for box mode, read-only for the daemon's uid; the updater (box-mode/paseo-updater.mjs) runs as the
// host user's systemd user unit from box-mode/paseo-box-updater.{socket,service}, not as a process of this test; the
// starter hands its socket to the boxes' uid (`--update-socket`); the daemon's npm is the shim box-mode/bin/npm.
//
// Needs the npm registry (it installs Paseo FROM, then the button updates it) and a systemd user manager
// (`systemctl --user`); without either the test fails with a sentence saying which, it is never skipped. The button
// asks npm for `latest`; a small stand-in registry in front of the real one names TO as `latest` and passes everything
// else through, so a new Paseo release does not change this test (the nightly job paseo-upstream watches those).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { NS_UID_OF_BOX_USER, sh, startBoxDaemon, type BoxDaemon } from "./daemon";
import { until } from "../harness";
import { installsFolder } from "../install-dir";
import { FLOOR } from "../../box-mode/paseo-updater.mjs";
import { tempDir } from "../temp-dir";

const ROOT = join(import.meta.dirname, "..", "..");
/** The Paseo installed first, and the one the stand-in registry names as `latest`; both patch to a listed allocator. */
const FROM_CODE = "0.22.4-nightly.20261222.4";
/**
 * The number FROM_CODE gets once installed (`renumber`): Paseo's button asks npm for the channel of the installed
 * version, from a nightly for `nightly`, which the updater never takes, and no release before TO has the port hook. So
 * the first Paseo is the nightly's real code under the number of the release before TO. TO comes from npm as it is.
 */
const FROM = "0.22.3";
const TO = "0.22.4";
const NAME = "pnup";
const REGISTRY = "https://registry.npmjs.org/";
const npm = join(dirname(process.execPath), "npm");
/** The unit's name, this run's own. */
const UNIT = `paseo-box-updater-pn09-${process.pid}`;
const unitDir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user");
/** How long Paseo may take to come back with the new version after the update. */
const RESTART_MS = 90_000;

let prefix = "";
let lib = "";
let sockDir = "";
let copies = "";
let registry: Server | undefined;
let registryUrl = "";
let daemon: BoxDaemon | undefined;

const sock = () => join(sockDir, "update.sock");
const cliDir = () => join(prefix, "lib", "node_modules", "@getpaseo", "cli");
const serverDir = () => join(cliDir(), "node_modules", "@getpaseo", "server");
const allocator = () => join(serverDir(), "dist", "server", "server", "workspace-service-port-allocator.js");
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const installed = () =>
  (JSON.parse(readFileSync(join(cliDir(), "package.json"), "utf8")) as { version: string }).version;
const stages = () => readdirSync(prefix).filter((name) => name.startsWith(".paseo-update-"));
const systemctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
const serverVersion = () => daemon?.client.getLastServerInfoMessage()?.version ?? null;

/**
 * One line to the updater's socket as `uid` of the user namespace (the box's uid: NS_UID_OF_BOX_USER). Not blocking:
 * the updater may ask the stand-in registry, which answers from this process.
 */
function askAs(uid: string, line: string): Promise<{ status: number | null; out: string }> {
  const script = `const c = require("node:net").connect(process.argv[1]); let b = "";
c.on("data", (d) => (b += d)); c.on("end", () => process.stdout.write(b));
c.on("error", (e) => { process.stdout.write(JSON.stringify({ error: e.code })); });
c.end(process.argv[2]);`;
  const child = spawn(
    "podman",
    [
      "unshare",
      "setpriv",
      "--reuid",
      uid,
      "--regid",
      uid,
      "--clear-groups",
      process.execPath,
      "-e",
      script,
      sock(),
      `${line}\n`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, out }));
  });
}

/** A stand-in for the registry in front of the real one: names TO as `latest` of @getpaseo/cli, passes the rest. */
async function startRegistry(): Promise<void> {
  registry = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", REGISTRY);
      const upstream = await fetch(url, { headers: { accept: req.headers.accept ?? "application/json" } });
      const body = Buffer.from(await upstream.arrayBuffer());
      const type = upstream.headers.get("content-type") ?? "application/octet-stream";
      if (upstream.ok && decodeURIComponent(url.pathname) === "/@getpaseo/cli") {
        const packument = JSON.parse(body.toString("utf8")) as { "dist-tags": Record<string, string> };
        packument["dist-tags"].latest = TO;
        res.writeHead(200, { "content-type": type });
        res.end(JSON.stringify(packument));
        return;
      }
      res.writeHead(upstream.status, { "content-type": type });
      res.end(body);
    })().catch((error: unknown) => {
      res.writeHead(502);
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve) => registry?.listen(0, "127.0.0.1", resolve));
  const address = registry.address();
  assert.ok(address && typeof address === "object");
  registryUrl = `http://127.0.0.1:${address.port}/`;
}

/** Writes the shipped units with this run's paths under this run's name, and starts the socket. */
function startUnit(): void {
  mkdirSync(unitDir, { recursive: true });
  const fill = (text: string) =>
    text
      .replaceAll("@SOCKET@", sock())
      .replaceAll("@NODE@", process.execPath)
      .replaceAll("@LIB@", lib)
      .replaceAll("@COPIES@", copies)
      // The stand-in registry that names TO as latest; the shipped unit uses the real one.
      .replaceAll("@PREFIX@", `${prefix} --registry ${registryUrl}`);
  for (const kind of ["socket", "service"]) {
    const shipped = readFileSync(join(ROOT, "box-mode", `paseo-box-updater.${kind}`), "utf8");
    assert.ok(shipped.includes(kind === "socket" ? "@SOCKET@" : "@PREFIX@"), `paseo-box-updater.${kind} changed`);
    writeFileSync(join(unitDir, `${UNIT}.${kind}`), fill(shipped));
  }
  const reload = systemctl("daemon-reload");
  assert.equal(reload.status, 0, reload.stderr);
  const started = systemctl("start", `${UNIT}.socket`);
  assert.equal(started.status, 0, `the updater's socket unit did not start: ${started.stderr}`);
  assert.ok(existsSync(sock()), "the socket unit made no socket");
}

function stopUnit(): void {
  systemctl("stop", `${UNIT}.socket`, `${UNIT}.service`);
  for (const kind of ["socket", "service"]) rmSync(join(unitDir, `${UNIT}.${kind}`), { force: true });
  systemctl("daemon-reload");
  systemctl("reset-failed", `${UNIT}.service`);
}

/** Gives the installed FROM_CODE the number FROM, in each of Paseo's own packages and where they name each other. */
function renumber(): void {
  const own = join(cliDir(), "node_modules", "@getpaseo");
  const packages = [cliDir(), ...readdirSync(own).map((name) => join(own, name))];
  for (const folder of packages) {
    const file = join(folder, "package.json");
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes(`"version": "${FROM_CODE}"`), `${file} is not of ${FROM_CODE}`);
    writeFileSync(file, text.replaceAll(`"${FROM_CODE}"`, `"${FROM}"`));
  }
}

async function startDaemon(): Promise<void> {
  daemon = await startBoxDaemon(NAME, {
    paseo: join(prefix, "bin", "paseo"),
    starterArgs: ["--update-socket", sock(), "--worker-copies", copies],
  });
}

before(async () => {
  const reach = spawnSync(npm, ["view", `@getpaseo/cli@${FROM_CODE}`, "version", `--registry=${REGISTRY}`], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(
    reach.status,
    0,
    `This test needs the npm registry (${REGISTRY}) to install Paseo and to update it; it cannot reach it: ${reach.stderr}`,
  );
  const manager = systemctl("show-environment");
  assert.equal(
    manager.status,
    0,
    `This test needs a systemd user manager (systemctl --user) to run the updater as a unit; it found none: ${manager.stderr}`,
  );

  prefix = tempDir("pn09-paseo-", installsFolder());
  chmodSync(prefix, 0o755);
  sh(npm, [
    "install",
    "-g",
    "--prefix",
    prefix,
    "--no-audit",
    "--no-fund",
    `--registry=${REGISTRY}`,
    `@getpaseo/cli@${FROM_CODE}`,
  ]);
  renumber();
  sh(process.execPath, [join(ROOT, "box-mode", "apply-patch.mjs"), serverDir()]);
  sh("chmod", ["-R", "go-w", prefix]);

  // The updater's copy, in a folder of the host user's, as setup makes it.
  lib = tempDir("pn09-lib-");
  chmodSync(lib, 0o755);
  for (const file of ["paseo-updater.mjs", "apply-patch.mjs", "allocator-sha256.txt", "worker-copy.mjs"]) {
    copyFileSync(join(ROOT, "box-mode", file), join(lib, file));
  }
  // The folder of the terminal worker's copies the starter and the updater share, as setup makes it.
  copies = tempDir("pn09-copies-", installsFolder());
  chmodSync(copies, 0o755);
  sockDir = tempDir("pn09-sock-");
  chmodSync(sockDir, 0o755);
  await startRegistry();
  startUnit();
  await startDaemon();
});

after(async () => {
  await daemon?.stop();
  stopUnit();
  registry?.close();
  for (const dir of [prefix, lib, sockDir, copies]) if (dir) rmSync(dir, { recursive: true, force: true });
});

test("box mode update: the updater runs as a unit with memory and task limits, its socket only the boxes' uid reaches", async () => {
  const limits = systemctl("show", "-p", "MemoryMax", "-p", "TasksMax", `${UNIT}.service`);
  assert.match(limits.stdout, /^MemoryMax=1610612736$/m);
  assert.match(limits.stdout, /^TasksMax=256$/m);

  const host = spawnSync(
    process.execPath,
    [
      "-e",
      `require("node:net").connect(process.argv[1]).on("error", (e) => { console.log(e.code); }).on("connect", () => console.log("open"))`,
      sock(),
    ],
    { encoding: "utf8" },
  );
  assert.equal(host.stdout.trim(), "EACCES", "the host user, outside the namespace, may open the handed socket");
  const other = await askAs(String(Number(NS_UID_OF_BOX_USER) + 1), "ls");
  assert.match(other.out, /"error":"EACCES"/, `another uid of the namespace may open the socket: ${other.out}`);
  const box = await askAs(NS_UID_OF_BOX_USER, "ls");
  const reply = JSON.parse(box.out) as { code: number; stdout: string };
  assert.equal(reply.code, 0, box.out);
  assert.match(reply.stdout, new RegExp(`"version":"${FROM.replaceAll(".", "\\.")}"`));
  assert.equal(systemctl("is-active", `${UNIT}.service`).stdout.trim(), "active", "the socket did not start the unit");
});

test("box mode update: the updater takes nothing but a version from the boxes' uid, refuses each for its own reason, nothing changes, no stage left", async () => {
  const before = sha(allocator());
  const notASpec = 'the updater installs only "latest" or a release x.y.z';
  const notARequest = 'the updater takes only "ls" or "install <version>"';
  // Each line with the reason it is refused for; one refused for another reason (a timeout) fails the test.
  const lines: [string, string][] = [
    ["install ../../evil", notASpec],
    ["install file:/tmp/evil.tgz", notASpec],
    ["install https://example.com/evil.tgz", notASpec],
    ["install 1.2.3;touch /tmp/pwn", notARequest],
    ["install latest --prefix /tmp", notARequest],
    ["install @getpaseo/cli@1.0.0", notASpec],
    [
      "install 0.22.2-nightly.20261219.1",
      "Paseo 0.22.2-nightly.20261219.1 is a nightly, which this updater does not take",
    ],
    ["install 0.18.0", `Paseo 0.18.0 is older than ${FLOOR}, the oldest box mode fits`],
    // The newest release without the port hook. No release lies between FLOOR and TO, so none meets the refusal of a
    // downgrade here: test/box-mode-updater.test.ts holds it.
    ["install 0.22.3", `Paseo 0.22.3 is older than ${FLOOR}, the oldest box mode fits`],
    ["install 99.0.0", "the registry names no Paseo 99.0.0 ("],
    [`install ${"9".repeat(200)}`, "a request is longer than 64 bytes"],
    ["rm -rf /", notARequest],
  ];
  for (const [line, reason] of lines) {
    const r = await askAs(NS_UID_OF_BOX_USER, line);
    const reply = JSON.parse(r.out) as { code: number; stderr: string };
    assert.equal(reply.code, 1, `${line}: ${r.out}`);
    assert.match(reply.stderr, /^Box mode: .*; nothing was changed\.\n$/, line);
    assert.ok(reply.stderr.startsWith(`Box mode: ${reason}`), `${line}: ${reply.stderr}`);
  }
  assert.equal(installed(), FROM);
  assert.equal(sha(allocator()), before);
  assert.deepEqual(stages(), []);
});

test("box mode update: the button with a patched allocator off the allowlist shows the refusal in one sentence, nothing changes", async () => {
  const listed = join(lib, "allocator-sha256.txt");
  const before = sha(allocator());
  writeFileSync(listed, `${"0".repeat(64)}\n`);
  try {
    const r = await daemon!.client.updateDaemon();
    assert.equal(r.success, false);
    assert.match(
      String(r.error),
      new RegExp(
        `^Box mode: the patched port allocator of Paseo ${TO.replaceAll(".", "\\.")} \\([0-9a-f]{12}\\) is not on box mode's allowlist; nothing was changed\\.$`,
      ),
    );
  } finally {
    copyFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), listed);
  }
  assert.equal(installed(), FROM);
  assert.equal(sha(allocator()), before);
  assert.deepEqual(stages(), []);
});

test("box mode update: the button updates through the unit, the daemon runs the patched new version, the starter starts it", async () => {
  const r = await daemon!.client.updateDaemon();
  assert.equal(r.success, true, String(r.error));
  assert.equal(r.newVersion, TO);
  assert.equal(installed(), TO);
  const allowed = readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
  assert.ok(allowed.includes(sha(allocator())), "the new install's allocator is not the patched one");
  assert.equal(statSync(allocator()).uid, process.getuid?.(), "the new install is not the host user's");
  assert.deepEqual(stages(), []);
  // The update ran in the unit: its main process lies in the unit's cgroup, not in this test's.
  const pid = systemctl("show", "-p", "MainPID", "--value", `${UNIT}.service`).stdout.trim();
  assert.notEqual(pid, "0");
  assert.match(readFileSync(`/proc/${pid}/cgroup`, "utf8"), new RegExp(`${UNIT}\\.service`));

  // Paseo restarts its worker after the update, from the files on disk: the new version.
  await until(
    async () => {
      if (serverVersion() === TO) return true;
      await daemon!.reconnect().catch(() => {});
      return serverVersion() === TO;
    },
    `the daemon runs ${TO} after the update`,
    { timeoutMs: RESTART_MS, everyMs: 2000 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}; it runs ${serverVersion()}:\n${daemon!.output().slice(-2000)}`);
  });

  // A fresh start through the starter, whose tripwire checks the new install's allocator.
  await daemon!.stop();
  daemon = undefined;
  await startDaemon();
  assert.equal(serverVersion(), TO);
});
