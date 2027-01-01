#!/usr/bin/env node
// A stand-in for Podman for the own starter (server/own-starter.ts, test/own-starter.test.ts), where the box is this
// machine. Every start is noted as one JSON line in $XDG_RUNTIME_DIR/podman-runs (arguments, and the environment's
// names and values). `start` ends 125 when $XDG_RUNTIME_DIR/podman-fail has the line `start`, or with the text of
// $XDG_RUNTIME_DIR/podman-start-error as its error, else 0, and waits first
// while $XDG_RUNTIME_DIR/podman-start-hold exists; with $XDG_RUNTIME_DIR/podman-start-stubborn it takes no SIGTERM, as Podman
// while it brings a box up. `exec [options]
// CONTAINER COMMAND…` runs COMMAND here, without a shell of its own, with only PATH and the variables of its
// `--env=NAME` options, taken from its own environment; an `-i` exec runs it in a process group of its own, as the
// session in a box is, and ends as it ends. `find` is only noted, but with the folder $XDG_RUNTIME_DIR/box-home, which
// then stands for the box's /home/node, it runs there. An argument beginning with the starter's pid file
// prefix in the box (`/tmp/agentbox-session-`) is moved into $XDG_RUNTIME_DIR, so the tests touch no shared /tmp.
// The starter's look at the box's routes is not noted: it answers $XDG_RUNTIME_DIR/podman-routes, else ends 125.
// `ps` answers $XDG_RUNTIME_DIR/podman-ps, else ends 125. The helper of a service's port (server/service-forward.mjs)
// connects to the port in $XDG_RUNTIME_DIR/podman-port in place of its own, which here is the starter's listener: a
// box has a loopback of its own.
// With $XDG_RUNTIME_DIR/podman-node that helper runs the program there in place of its own, in this process, whose pid
// it notes beside it: a box whose `node` does what it wants.
// An `-i` exec waits first while $XDG_RUNTIME_DIR/podman-exec-hold exists, as a session whose shell in the box has not
// yet noted its pid, and notes the pid of what it runs in $XDG_RUNTIME_DIR/podman-exec-pid. Any other exec does not
// answer, and ignores TERM, when $XDG_RUNTIME_DIR/podman-silent exists.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = process.env.XDG_RUNTIME_DIR;
if (args[0] === "exec" && args.some((a) => a.includes("/proc/net/route"))) {
  const routes = join(dir, "podman-routes");
  if (existsSync(routes)) process.stdout.write(readFileSync(routes, "utf8"));
  process.exit(existsSync(routes) ? 0 : 125);
}
const PID_PREFIX = "/tmp/agentbox-session-";
appendFileSync(join(dir, "podman-runs"), JSON.stringify({ argv: args, env: process.env }) + "\n");
const failing = existsSync(join(dir, "podman-fail")) ? readFileSync(join(dir, "podman-fail"), "utf8").split("\n") : [];

if (args[0] === "ps") {
  const list = join(dir, "podman-ps");
  if (existsSync(list)) process.stdout.write(readFileSync(list, "utf8"));
  process.exitCode = existsSync(list) ? 0 : 125;
} else if (args[0] === "start") {
  if (existsSync(join(dir, "podman-start-stubborn"))) process.on("SIGTERM", () => {});
  while (existsSync(join(dir, "podman-start-hold"))) await new Promise((resolve) => setTimeout(resolve, 20));
  const error = join(dir, "podman-start-error");
  if (existsSync(error)) process.stderr.write(readFileSync(error, "utf8"));
  process.exitCode = existsSync(error) || failing.includes("start") ? 125 : 0;
} else if (args[0] === "exec") {
  let i = 1;
  while (i < args.length && args[i].startsWith("-")) i++;
  const options = args.slice(1, i);
  if (!options.includes("-i") && existsSync(join(dir, "podman-silent"))) {
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  const [program, ...rest] = args
    .slice(i + 1)
    .map((a) => (a.startsWith(PID_PREFIX) ? join(dir, a.slice("/tmp/".length)) : a))
    .map((a) =>
      a.replace(/(?<=\nserviceRelayInBox\()\d+(?=, process, setInterval\);$)/, () =>
        readFileSync(join(dir, "podman-port"), "utf8"),
      ),
    );
  if (program === "find") {
    const home = join(dir, "box-home");
    if (!existsSync(home)) process.exit(0);
    const words = rest.map((a) => a.replace(/^\/home\/node(?=\/|$)/, home));
    process.exit(spawnSync("/usr/bin/find", words, { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } }).status ?? 1);
  }
  const stubborn = join(dir, "podman-node");
  if (rest.at(-1)?.includes("\nserviceRelayInBox(") && existsSync(stubborn)) {
    writeFileSync(`${stubborn}-pid`, String(process.pid));
    await import(`data:text/javascript,${encodeURIComponent(readFileSync(stubborn, "utf8"))}`);
    await new Promise(() => {});
  }
  const env = { PATH: process.env.PATH };
  for (const option of options)
    if (option.startsWith("--env=")) {
      const name = option.slice("--env=".length);
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
  const workdir = options.find((o) => o.startsWith("--workdir="))?.slice("--workdir=".length);
  if (options.includes("-i"))
    while (existsSync(join(dir, "podman-exec-hold"))) await new Promise((resolve) => setTimeout(resolve, 20));
  const child = spawn(program, rest, {
    stdio: "inherit",
    env,
    detached: options.includes("-i"),
    ...(workdir && existsSync(workdir) ? { cwd: workdir } : {}),
  });
  if (options.includes("-i")) writeFileSync(join(dir, "podman-exec-pid"), `${child.pid}\n`);
  child.on("exit", (code, signal) => process.exit(code ?? (signal === "SIGKILL" ? 137 : 143)));
} else {
  process.exitCode = 0;
}
