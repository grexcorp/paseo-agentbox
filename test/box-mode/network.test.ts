// Invariant BM36 (docs/security.md, "Box mode: the boundary between daemon and boxes", its point "Processes"), with a
// real rootless Podman and the real Paseo daemon: a built-in box, made with the plugin's own argv (`podmanRunArgv`)
// over the daemon's Podman socket as in box mode, reaches none of the daemon's listeners. The daemon listens on
// 0.0.0.0, as an owner who uses the app in the LAN sets it, so one listener answers on loopback and on every address
// of the host. Agentbox's messages listener binds one interface's address in the daemon's process, so in the same
// network namespace (checked below): every TCP try here reaches it too. The box tries every local address of the host,
// also those of an interface that is down (as `docker0` on CI's runner, where Podman points `host.containers.internal`
// when it maps no address of its own): pasta relays a box's connection from the host's network, so only box mode's
// network guard on the host (box-mode/net-guard.sh, loaded with sudo in CI's job before the tests) closes them. Then the
// box tries the daemon's Unix sockets, named and abstract, and the Podman socket. The box's own network still reaches
// the outside (Infisical, Git and the providers go that way), the host user's own `paseo` still reaches the daemon under
// the guard, and the daemon (with Paseo's relay in it) runs as another uid than the one the guard matches. Tailscale's
// service addresses, which a host with Tailscale answers itself though they are no local address of it, stand in a
// network namespace of the test's own, made with sudo: only DNS answers there. Fails, never skips, without Podman,
// without the guard or without sudo. Not part of `npm test`:
// `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { BOX_USER, containerName } from "../../server/podman-boxes";
import { BOX_IMAGE_BASE, type BoxDaemon, daemonPids, hostPaseo, makeBuiltInBox, sh, startBoxDaemon } from "./daemon";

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

/** Tailscale's service addresses, the same on every device: MagicDNS, the web client and Taildrive answer there. */
const TAILSCALE_IPV4 = "100.100.100.100";
const TAILSCALE_IPV6 = "fd7a:115c:a1e0::53";

let d: BoxDaemon | undefined;

before(async () => {
  d = await startBoxDaemon("b105", { listenHost: "0.0.0.0" });
  await makeBox(d);
});

after(async () => {
  spawnSync("podman", ["rm", "--force", "--time=0", containerName(NAME)]);
  await d?.stop();
});

/** One try: a TCP host and port (UDP with `udp`), or a Unix socket's path (`@name` for an abstract one). */
type Target = { host: string; port: number; udp?: true } | { path: string };

/**
 * A node script that tries every target of its JSON argument at once and prints each with its outcome: `connected`
 * (over UDP: an answer came), `timeout` or the error's code. With `--from-box` it adds the box's default gateway and name servers, on the port of
 * its first target.
 */
const TRY_SCRIPT = `
const net = require("node:net");
const dgram = require("node:dgram");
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
const askUdp = (t) => new Promise((done) => {
  const s = dgram.createSocket(net.isIPv6(t.host) ? "udp6" : "udp4");
  const end = (outcome) => { clearTimeout(timer); s.close(); done({ ...t, outcome }); };
  const timer = setTimeout(() => end("timeout"), ${CONNECT_MS});
  s.once("message", () => end("connected"));
  s.once("error", (e) => end(e.code || String(e)));
  s.connect(t.port, t.host, () => s.send("ask"));
});
Promise.all(targets.map((t) => t.udp ? askUdp(t) : new Promise((done) => {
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

/**
 * The targets tried from the host, in the daemon's network namespace: as this test's user, the host user, whose uid
 * the guard matches, or as root, whom it does not.
 */
function tryOnHost(targets: Target[], as: "host user" | "root" = "host user"): Outcome[] {
  const node = [process.execPath, "-e", TRY_SCRIPT, JSON.stringify(targets)];
  const [program = "", ...args] = as === "root" ? ["sudo", "-n", ...node] : node;
  const r = spawnSync(program, args, { encoding: "utf8" });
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

/**
 * Every local IPv4 address of the host outside loopback, from the kernel's local routing table (`/proc/net/fib_trie`,
 * each `/32 host LOCAL` entry): also those of an interface that is down, which `os.networkInterfaces()` leaves out and
 * which the host still delivers to its own listeners.
 */
function localAddresses(fibTrie: string): string[] {
  const found = new Set<string>();
  let last: string | undefined;
  for (const line of fibTrie.split("\n")) {
    const leaf = /\|--\s+(\d+\.\d+\.\d+\.\d+)\s*$/.exec(line);
    if (leaf) last = leaf[1];
    else if (/\/32 host LOCAL/.test(line) && last !== undefined && !last.startsWith("127.")) found.add(last);
  }
  return [...found];
}

/** Whether a socket in this network namespace listens on 0.0.0.0:`port` (`/proc/net/tcp`, state 0A). */
function listensOnEveryAddress(port: number): boolean {
  const local = `00000000:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  return readFileSync("/proc/net/tcp", "utf8")
    .split("\n")
    .some((line) => {
      const f = line.trim().split(/\s+/);
      return f[1] === local && f[3] === "0A";
    });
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

/** Runs `script` with sh as root on the host. */
function asRoot(script: string): string {
  return sh("sudo", ["-n", "sh", "-euc", script]);
}

/** The ports a stand-in for Tailscale's service addresses answers at: DNS, and what no box may reach. */
const TAILSCALE_PORTS = { dns: 53, closed: { tcp: [80, 8080], udp: [80] } };

/** A node script that answers at every address of its arguments, on `TAILSCALE_PORTS`, until its stdin ends. */
const ANSWER_SCRIPT = `
const net = require("node:net");
const dgram = require("node:dgram");
const up = [];
for (const host of process.argv.slice(1)) {
  for (const port of ${JSON.stringify([TAILSCALE_PORTS.dns, ...TAILSCALE_PORTS.closed.tcp])}) {
    up.push(new Promise((done) => net.createServer((s) => s.on("error", () => {}).end()).listen(port, host, done)));
  }
  for (const port of ${JSON.stringify([TAILSCALE_PORTS.dns, ...TAILSCALE_PORTS.closed.udp])}) {
    const s = dgram.createSocket(net.isIPv6(host) ? "udp6" : "udp4");
    s.on("message", (_, from) => s.send("answer", from.port, from.address));
    up.push(new Promise((done) => s.bind(port, host, done)));
  }
}
Promise.all(up).then(() => console.log("ready"));
process.stdin.resume().on("end", () => process.exit(0));
`;

/**
 * Tailscale's service addresses as a host with Tailscale has them: reached by a route, no local address of the host (as
 * one the guard's rule for those would cover them, and the test would show nothing). They lie in a network namespace of
 * their own behind a veth pair, with a listener in it. Returns what takes it all away again.
 */
async function standInForTailscale(): Promise<() => Promise<void>> {
  const name = `pbts${process.pid}`;
  const routes = asRoot(
    `ip -4 route show table all ${TAILSCALE_IPV4}/32; ip -6 route show table all ${TAILSCALE_IPV6}/128`,
  );
  assert.equal(routes.trim(), "", "this host routes Tailscale's service addresses already: run this test without it");
  let answers: ChildProcess | undefined;
  const takeAway = async (): Promise<void> => {
    if (answers?.exitCode === null && answers.signalCode === null) {
      const gone = new Promise((done) => answers?.once("exit", done));
      answers.stdin?.end();
      await gone;
    }
    asRoot(`ip link del ${name} 2> /dev/null || true; ip netns del ${name}`);
  };
  asRoot(`ip netns add ${name}`);
  try {
    asRoot(`
      ip link add ${name} type veth peer name inside netns ${name}
      ip addr add 192.0.2.1/30 dev ${name}
      ip -6 addr add 2001:db8::1/64 dev ${name} nodad
      ip link set ${name} up
      ip -n ${name} addr add 192.0.2.2/30 dev inside
      ip -n ${name} -6 addr add 2001:db8::2/64 dev inside nodad
      ip -n ${name} addr add ${TAILSCALE_IPV4}/32 dev lo
      ip -n ${name} -6 addr add ${TAILSCALE_IPV6}/128 dev lo nodad
      ip -n ${name} link set lo up
      ip -n ${name} link set inside up
      ip route add ${TAILSCALE_IPV4}/32 via 192.0.2.2
      ip -6 route add ${TAILSCALE_IPV6}/128 via 2001:db8::2`);
    const listener = spawn(
      "sudo",
      ["-n", "ip", "netns", "exec", name, process.execPath, "-e", ANSWER_SCRIPT, TAILSCALE_IPV4, TAILSCALE_IPV6],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    answers = listener;
    await new Promise<void>((done, fail) => {
      listener.stdout.once("data", () => done());
      listener.once("error", fail);
      listener.once("exit", (code) => fail(new Error(`the stand-in for Tailscale ended with ${code}`)));
    });
  } catch (error) {
    await takeAway();
    throw error;
  }
  return takeAway;
}

/** Every try at `host`, one of Tailscale's service addresses: DNS, which stays open, and the ports a guard closes. */
function tailscaleTargets(host: string): { dns: Target[]; closed: Target[] } {
  const { dns, closed } = TAILSCALE_PORTS;
  return {
    dns: [
      { host, port: dns },
      { host, port: dns, udp: true },
    ],
    closed: [
      ...closed.tcp.map((port) => ({ host, port })),
      ...closed.udp.map((port) => ({ host, port, udp: true as const })),
    ],
  };
}

/** Makes the box as `BuiltInBoxes` does in box mode (`makeBuiltInBox`), over the daemon's Podman socket. */
async function makeBox(daemon: BoxDaemon): Promise<void> {
  // The image's base keeps running with `sleep`; the folders in the test's own one, since the daemon's data roots
  // already belong to the boxes' uid, which the host user may not write.
  sh("podman", ["pull", "--quiet", BOX_IMAGE_BASE]);
  await makeBuiltInBox({
    base: daemon.base,
    name: NAME,
    socket: daemon.socket,
    image: BOX_IMAGE_BASE,
    command: ["sleep", "infinity"],
  });
}

test("BM36 box mode: a built-in box reaches none of the daemon's listeners, TCP on loopback, the host's addresses, host.containers.internal and its address, nor its Unix sockets, and still reaches the outside", async () => {
  assert.ok(d);
  const pids = daemonPids(d.home);
  assert.ok(pids.length > 0, "no daemon process");

  // The daemon, and with it the messages listener, shares this process's network namespace; the box has its own.
  const ownNet = readlinkSync("/proc/self/ns/net");
  for (const pid of pids) assert.equal(unshare(`readlink /proc/${pid}/ns/net`).trim(), ownNet, `daemon ${pid}`);
  const boxNet = inBox(["readlink", "/proc/self/ns/net"]);
  assert.equal(boxNet.status, 0, boxNet.stderr);
  assert.notEqual(boxNet.stdout.trim(), ownNet, "the box shares the daemon's network namespace");

  // The daemon, and with it Paseo's relay, runs as the boxes' uid, not as the host user's, whose uid the guard matches.
  for (const pid of pids) {
    const uid = /^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    assert.ok(uid !== undefined && Number(uid) !== process.getuid?.(), `daemon ${pid} runs as the host user`);
  }

  // The box sees no process of the daemon (its own PID namespace).
  const ps = inBox(["sh", "-c", "cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' '"]);
  assert.equal(ps.status, 0, ps.stderr);
  assert.doesNotMatch(ps.stdout, /daemon run --home/, "the box sees the daemon's processes");

  // On the host the daemon answers on loopback and listens on 0.0.0.0, so on every local address: the tries from the
  // box below would connect if the box could reach it. (The host user's own tries to the other addresses meet the
  // guard, which matches its uid, so the listener is read from the kernel's table instead.)
  const addresses = localAddresses(readFileSync("/proc/net/fib_trie", "utf8"));
  assert.ok(addresses.length > 0, "the host has no IPv4 address outside loopback");
  const [loopback] = tryOnHost([{ host: "127.0.0.1", port: d.port }]);
  assert.equal(loopback?.outcome, "connected", `from the host: ${JSON.stringify(loopback)}`);
  assert.ok(listensOnEveryAddress(d.port), `the daemon does not listen on 0.0.0.0:${d.port}`);

  const tcp: Target[] = ["127.0.0.1", "localhost", "host.containers.internal", PODMAN_HOST_ADDRESS, ...addresses].map(
    (host) => ({ host, port: d!.port }),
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

  // The guard matches the host user's uid, which pasta runs as: the host user's own `paseo` still reaches the daemon.
  const cli = hostPaseo(d, ["ls", "--json"]);
  assert.equal(cli.status, 0, cli.stderr);
});

test("BM36 box mode: at Tailscale's service addresses, IPv4 and IPv6, a built-in box and the host user reach DNS on port 53 and nothing else", async (t) => {
  const takeAway = await standInForTailscale();
  t.after(takeAway);
  const ipv4 = tailscaleTargets(TAILSCALE_IPV4);
  const ipv6 = tailscaleTargets(TAILSCALE_IPV6);
  const every = [...ipv4.dns, ...ipv4.closed, ...ipv6.dns, ...ipv6.closed];
  const notReached = (tries: Outcome[]) => tries.filter((o) => o.outcome !== "connected");
  const reached = (tries: Outcome[]) => tries.filter((o) => o.outcome === "connected");

  // Every port answers root, whose uid the guard does not match: what is closed below, the guard closed.
  assert.deepEqual(notReached(tryOnHost(every, "root")), [], "root does not reach the stand-in for Tailscale");

  assert.deepEqual(reached(tryFromBox(ipv4.closed)), [], "the box reaches more than DNS over IPv4");
  assert.deepEqual(notReached(tryFromBox(ipv4.dns)), [], "the box does not reach DNS over IPv4");

  // The host user stands for the box too, where the box has no IPv6 (CI's runner has none outside): pasta opens the
  // box's connections as this uid, which is all the guard matches.
  assert.deepEqual(reached(tryOnHost([...ipv4.closed, ...ipv6.closed])), [], "the host user reaches more than DNS");
  assert.deepEqual(notReached(tryOnHost([...ipv4.dns, ...ipv6.dns])), [], "the host user does not reach DNS");
  const boxIpv6 = tryFromBox([...ipv6.dns, ...ipv6.closed]);
  t.diagnostic(`from the box over IPv6: ${boxIpv6.map((o) => o.outcome).join(", ")}`);
  assert.deepEqual(reached(boxIpv6.slice(ipv6.dns.length)), [], "the box reaches more than DNS over IPv6");
});
