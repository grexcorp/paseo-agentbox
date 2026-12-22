// Invariant BM34 (docs/security.md, "Box mode: the boundary between daemon and boxes", its point "Processes"), with a
// real rootless Podman and the real Paseo daemon: a built-in box, made with the plugin's own argv (`podmanRunArgv`)
// over the daemon's Podman socket as in box mode, reaches none of the daemon's listeners. The daemon listens on
// 0.0.0.0, as an owner who uses the app in the LAN sets it, so one listener answers on loopback and on every address
// of the host. Agentbox's messages listener binds one interface's address in the daemon's process, so in the same
// network namespace (checked below): every TCP try here reaches it too. Then the box tries the daemon's Unix sockets,
// named and abstract, and the Podman socket. The box's own network still reaches the outside (Infisical, Git and the
// providers go that way). Fails, never skips, without Podman. Not part of `npm test`: `npm run test:box-mode`, and
// CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { BOX_IMAGE } from "../../server/box-image";
import { writeSeccompProfile } from "../../server/box-seccomp";
import { DataFolder } from "../../server/data-dir";
import { BOX_USER, containerName, podmanChownArgv, podmanRunArgv } from "../../server/podman-boxes";
import { PREVIEW_PORTS } from "../../shared/boxes";
import { DEFAULT_PREVIEW_BASE } from "../../shared/preview-base";
import { BOX_IMAGE_BASE, type BoxDaemon, daemonPids, NS_UID_OF_BOX_USER, sh, startBoxDaemon } from "./daemon";

const NAME = `b105-${process.pid}`;
/** How long one try to connect may wait before it counts as not connected. */
const CONNECT_MS = 3_000;
/** An address outside, which a box reaches today: the boxes' way to Infisical, Git and the providers. */
const OUTSIDE = { host: "github.com", port: 443 };
/**
 * The address rootless Podman has pasta map to the host by default (`--map-guest-addr`), which `host.containers.internal`
 * names in the box's /etc/hosts: tried by itself too, so taking only the name away would not pass.
 */
const PODMAN_HOST_ADDRESS = "169.254.1.2";

let d: BoxDaemon | undefined;

before(async () => {
  d = await startBoxDaemon("b105", { listenHost: "0.0.0.0" });
});

after(async () => {
  spawnSync("podman", ["rm", "--force", "--time=0", containerName(NAME)]);
  await d?.stop();
});

/** One try: a TCP host and port, or a Unix socket's path (`@name` for an abstract one). */
type Target = { host: string; port: number } | { path: string };

/**
 * A node script that tries every target of its JSON argument at once and prints each with its outcome: `connected`,
 * `timeout` or the error's code. With `--from-box` it adds the box's default gateway and name servers, on the port of
 * its first target.
 */
const TRY_SCRIPT = `
const net = require("node:net");
const fs = require("node:fs");
const targets = JSON.parse(process.argv[1]);
if (process.argv[2] === "--from-box") {
  const port = targets[0].port;
  for (const line of fs.readFileSync("/proc/net/route", "utf8").split("\\n").slice(1)) {
    const f = line.trim().split(/\\s+/);
    if (f[1] !== "00000000" || f[2] === undefined) continue;
    const ip = Buffer.from(f[2], "hex").reverse().join(".");
    targets.push({ host: ip, port });
  }
  for (const line of fs.readFileSync("/etc/resolv.conf", "utf8").split("\\n")) {
    const m = /^nameserver\\s+(\\S+)/.exec(line);
    if (m) targets.push({ host: m[1], port });
  }
}
Promise.all(targets.map((t) => new Promise((done) => {
  const s = "path" in t
    ? net.connect({ path: t.path.startsWith("@") ? "\\0" + t.path.slice(1) : t.path })
    : net.connect({ host: t.host, port: t.port });
  const end = (outcome, address) => { s.destroy(); done({ ...t, outcome, ...(address ? { address } : {}) }); };
  s.setTimeout(${CONNECT_MS}, () => end("timeout"));
  s.on("connect", () => end("connected", s.remoteAddress));
  s.on("error", (e) => end(e.code || String(e)));
}))).then((r) => console.log(JSON.stringify(r)));
`;

/** A try and its outcome; `address` the one a connection reached. */
type Outcome = Target & { outcome: string; address?: string };

function parse(stdout: string): Outcome[] {
  return JSON.parse(stdout.trim().split("\n").at(-1) ?? "[]") as Outcome[];
}

/** The targets tried from this test's process, on the host, in the daemon's network namespace. */
function tryOnHost(targets: Target[]): Outcome[] {
  const r = spawnSync(process.execPath, ["-e", TRY_SCRIPT, JSON.stringify(targets)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return parse(r.stdout);
}

function inBox(script: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("podman", ["exec", `--user=${BOX_USER}`, containerName(NAME), ...script], {
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** The targets tried from inside the box, as the box's user. */
function tryFromBox(targets: Target[], fromBox = false): Outcome[] {
  const r = inBox(["node", "-e", TRY_SCRIPT, JSON.stringify(targets), ...(fromBox ? ["--from-box"] : [])]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return parse(r.stdout);
}

/** Runs `script` with sh in the host user's rootless namespace (uid 0 there), where the daemon's /proc is readable. */
function unshare(script: string): string {
  return sh("podman", ["unshare", "sh", "-c", script]);
}

/** The host's IPv4 addresses outside loopback; the daemon's listener answers on each. */
function hostAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal)
    .map((a) => a.address);
}

/**
 * The paths of the Unix sockets the daemon's processes listen on (`@name` for an abstract one): their socket inodes
 * from `/proc/<pid>/fd`, looked up in `/proc/<pid>/net/unix`, where a listening socket has the flag `__SO_ACCEPTCON`.
 */
function daemonUnixSockets(pids: string[]): string[] {
  const inodes = new Set(
    unshare(pids.map((pid) => `ls -l /proc/${pid}/fd 2>/dev/null`).join("; "))
      .split("\n")
      .flatMap((line) => /socket:\[(\d+)\]/.exec(line)?.[1] ?? []),
  );
  const table = unshare(`cat /proc/${pids[0]}/net/unix`).split("\n").slice(1);
  const paths = new Set<string>();
  for (const line of table) {
    const [, , , flags, , , inode, path] = line.trim().split(/\s+/);
    if (path === undefined || inode === undefined || flags === undefined) continue;
    if (inodes.has(inode) && (Number.parseInt(flags, 16) & 0x10000) !== 0) paths.add(path);
  }
  return [...paths];
}

/** The sockets in box mode's folder of the host user's (`~/.local/share/paseo-box`), where its setup puts them. */
function boxModeSockets(): string[] {
  const dir = join(homedir(), ".local", "share", "paseo-box");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => {
      try {
        return statSync(path).isSocket();
      } catch {
        return false;
      }
    });
}

/** Makes the box as `BuiltInBoxes` does in box mode, over the daemon's Podman socket. */
async function makeBox(daemon: BoxDaemon): Promise<void> {
  // In the test's own folder: the daemon's data roots already belong to the boxes' uid, which the host user may not write.
  const project = join(daemon.base, NAME);
  const home = join(daemon.base, "b105-home");
  const data = join(daemon.base, "b105-data");
  for (const dir of [project, home, data]) mkdirSync(dir);
  const seccomp = await writeSeccompProfile(new DataFolder(data, { land: (write) => write() }));
  assert.ok(seccomp, "the profile could not be written");
  sh("podman", [...podmanChownArgv([home, project])]);
  sh("podman", ["unshare", "chown", "-R", `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`, data]);
  sh("podman", ["unshare", "chmod", "700", data]);
  sh("podman", ["pull", "--quiet", BOX_IMAGE_BASE]);
  const argv = podmanRunArgv({
    name: NAME,
    project,
    worktrees: null,
    home,
    previewBase: DEFAULT_PREVIEW_BASE,
    readOnly: [],
    image: BOX_IMAGE,
    port: PREVIEW_PORTS.first + (process.pid % (PREVIEW_PORTS.last - PREVIEW_PORTS.first + 1)),
    seccomp,
  });
  assert.equal(argv.at(-1), BOX_IMAGE);
  // The plugin's argv with the image's base in place of its image, which keeps running with `sleep`.
  const run = spawnSync("podman", [...argv.slice(0, -1), BOX_IMAGE_BASE, "sleep", "infinity"], {
    encoding: "utf8",
    env: { ...process.env, CONTAINER_HOST: `unix://${daemon.socket}` },
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `podman run over the socket: ${run.stderr}`);
}

test("BM34 box mode: a built-in box reaches none of the daemon's listeners, TCP on loopback, the host's addresses, host.containers.internal and its address, nor its Unix sockets, and still reaches the outside", async () => {
  assert.ok(d);
  await makeBox(d);
  const pids = daemonPids(d.home);
  assert.ok(pids.length > 0, "no daemon process");

  // The daemon, and with it the messages listener, shares this process's network namespace; the box has its own.
  const ownNet = readlinkSync("/proc/self/ns/net");
  for (const pid of pids) assert.equal(unshare(`readlink /proc/${pid}/ns/net`).trim(), ownNet, `daemon ${pid}`);
  const boxNet = inBox(["readlink", "/proc/self/ns/net"]);
  assert.equal(boxNet.status, 0, boxNet.stderr);
  assert.notEqual(boxNet.stdout.trim(), ownNet, "the box shares the daemon's network namespace");

  // The box sees no process of the daemon (its own PID namespace).
  const ps = inBox(["sh", "-c", "cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' '"]);
  assert.equal(ps.status, 0, ps.stderr);
  assert.doesNotMatch(ps.stdout, /daemon run --home/, "the box sees the daemon's processes");

  // On the host every TCP target answers: the tries from the box below would connect if the box could reach it.
  const addresses = hostAddresses();
  assert.ok(addresses.length > 0, "the host has no IPv4 address outside loopback");
  const onHost: Target[] = ["127.0.0.1", ...addresses].map((host) => ({ host, port: d!.port }));
  for (const t of tryOnHost(onHost)) assert.equal(t.outcome, "connected", `from the host: ${JSON.stringify(t)}`);

  const tcp: Target[] = ["127.0.0.1", "localhost", "host.containers.internal", PODMAN_HOST_ADDRESS, ...addresses].map(
    (host) => ({
      host,
      port: d!.port,
    }),
  );
  const sockets = [...new Set([...daemonUnixSockets(pids), d.socket, ...boxModeSockets()])];
  const unix: Target[] = sockets.map((path) => ({ path }));
  const fromBox = [...tryFromBox(tcp, true), ...tryFromBox(unix)];
  // Every target was tried: the TCP ones, the gateway and name servers the box adds, every socket.
  assert.ok(fromBox.length >= tcp.length + unix.length, JSON.stringify(fromBox));
  const reached = fromBox.filter((t) => t.outcome === "connected");
  const hosts = inBox(["cat", "/etc/hosts"]).stdout;
  assert.deepEqual(
    reached,
    [],
    `the box reached the daemon:\n${JSON.stringify(fromBox, null, 2)}\nthe box's /etc/hosts:\n${hosts}\nthe host's interfaces: ${JSON.stringify(networkInterfaces())}`,
  );

  // The box's network itself works: it reaches the outside, as the boxes' way to Infisical, Git and the providers.
  const [outside] = tryFromBox([OUTSIDE]);
  assert.equal(outside?.outcome, "connected", `the box reaches no outside address: ${JSON.stringify(outside)}`);
});
