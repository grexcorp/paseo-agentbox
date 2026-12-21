// Invariant B31 with a real rootless Podman: a box made with the plugin's own argv (`podmanRunArgv`, the options of
// S5 07) and the seccomp profile as the plugin writes it (`writeSeccompProfile`) can make no new namespace, while
// processes, threads and npm work in it; `podman exec` into it runs under the same profile. The box is made as in box
// mode: over the host user's Podman socket (`CONTAINER_HOST`), with the profile in a data folder only the boxes' user
// may read, so the Podman service reads it where the plugin writes it. A box of the same image
// without the profile shows that the runner itself allows user namespaces in a box, so the profile is what blocks
// them. Fails, never skips, without Podman or user namespaces. Not part of `npm test`: `npm run test:box-mode`, and
// CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOX_IMAGE } from "../../server/box-image";
import { writeSeccompProfile } from "../../server/box-seccomp";
import { DataFolder } from "../../server/data-dir";
import { BOX_USER, containerName, podmanChownArgv, podmanRunArgv } from "../../server/podman-boxes";
import { PREVIEW_PORTS } from "../../shared/boxes";
import { until } from "../harness";
import { NS_UID_OF_BOX_USER, sh } from "./daemon";
import { DEFAULT_PREVIEW_BASE } from "../../shared/preview-base";

/**
 * The box image's base (`CONTAINERFILE`, `server/box-image.ts`), pinned by digest (node 22, bookworm-slim, its
 * multi-platform index), with Python for the thread check; a tag of its own, never the plugin's `BOX_IMAGE`.
 */
const BASE = "docker.io/library/node@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e";
const IMAGE = `localhost/paseo-agent-vault-seccomp-test:${process.pid}`;
const NAME = `b54-${process.pid}`;
const PLAIN = `b54-plain-${process.pid}`;

/** The syscall number of `clone` on the runner's architecture. */
const SYS_CLONE: Record<string, number> = { x64: 56, arm64: 220 };
const CLONE_NEWUSER = 0x10000000;
const SIGCHLD = 17;

let base = "";
let service: ChildProcess | undefined;

/** Runs `script` with sh inside `box` as the box's user: exit code and both outputs. */
function inBox(box: string, script: string): { code: number | null; out: string } {
  const r = spawnSync("podman", ["exec", `--user=${BOX_USER}`, box, "sh", "-c", script], {
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function ok(box: string, script: string): string {
  const r = inBox(box, script);
  assert.equal(r.code, 0, `${script}\n${r.out}`);
  return r.out;
}

before(() => {
  sh("podman", ["--version"]);
  base = mkdtempSync(join(tmpdir(), "b54-"));
  chmodSync(base, 0o755);
  const build = join(base, "build");
  mkdirSync(build);
  writeFileSync(
    join(build, "Containerfile"),
    `FROM ${BASE}\nRUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*\nUSER 1000:1000\nCMD ["sleep", "infinity"]\n`,
  );
  sh("podman", ["build", "--quiet", `--tag=${IMAGE}`, build]);
});

/** The host user's Podman service on a socket in `base`, as box mode's user unit runs it; its socket's path. */
async function podmanService(): Promise<string> {
  const socket = join(base, "podman.sock");
  let output = "";
  service = spawn("podman", ["system", "service", "--time=0", `unix://${socket}`], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  service.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  await until(
    () => {
      if (service?.exitCode !== null) throw new Error(`podman system service exited: ${output}`);
      return existsSync(socket);
    },
    "the Podman service's socket",
    { timeoutMs: 30_000, everyMs: 100 },
  );
  return socket;
}

after(() => {
  service?.kill("SIGTERM");
  spawnSync("podman", ["rm", "--force", "--time=0", containerName(NAME), PLAIN]);
  spawnSync("podman", ["rmi", "--force", IMAGE]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

/**
 * Makes the box as `BuiltInBoxes` does in box mode: its folders the box user's, the profile written into a data folder
 * that only the boxes' user may read (as `PASEO_HOME` is in box mode), then the plugin's argv with the test image, over
 * the socket.
 */
async function makeBox(): Promise<string> {
  const project = join(base, NAME);
  const home = join(base, "home");
  const data = join(base, "data");
  for (const dir of [project, home]) mkdirSync(dir);
  const seccomp = await writeSeccompProfile(new DataFolder(data, { land: (write) => write() }));
  assert.ok(seccomp, "the profile could not be written");
  sh("podman", [...podmanChownArgv([home, project])]);
  sh("podman", ["unshare", "chown", "-R", `${NS_UID_OF_BOX_USER}:${NS_UID_OF_BOX_USER}`, data]);
  sh("podman", ["unshare", "chmod", "700", data]);
  const socket = await podmanService();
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
  assert.ok(argv.includes(`seccomp=${seccomp}`));
  const run = spawnSync("podman", [...argv.slice(0, -1), IMAGE], {
    encoding: "utf8",
    env: { ...process.env, CONTAINER_HOST: `unix://${socket}` },
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `podman run over the socket: ${run.stderr}`);
  return containerName(NAME);
}

/** A Python one-liner that calls `clone` with `CLONE_NEWUSER` directly and prints its errno, 0 when it succeeded. */
function cloneNewUser(): string {
  const nr = SYS_CLONE[process.arch];
  assert.ok(nr !== undefined, `no clone syscall number for ${process.arch}`);
  return (
    `python3 -c 'import ctypes, os; libc = ctypes.CDLL(None, use_errno=True); ` +
    `pid = libc.syscall(${nr}, ${CLONE_NEWUSER | SIGCHLD}, 0, 0, 0, 0); ` +
    `os._exit(0) if pid == 0 else None; os.waitpid(pid, 0) if pid > 0 else None; ` +
    `print("errno", 0 if pid > 0 else ctypes.get_errno())'`
  );
}

test("B31: a box without the profile may make a user namespace, so the runner allows it and the profile is what blocks it", () => {
  sh("podman", ["run", "--detach", `--name=${PLAIN}`, "--userns=nomap", `--user=${BOX_USER}`, "--cap-drop=all", IMAGE]);
  ok(PLAIN, "unshare -Ur true");
  assert.match(ok(PLAIN, cloneNewUser()), /^errno 0$/m);
});

test("B31: in a box with the plugin's profile and options no new namespace can be made, processes, threads and npm work, and podman exec runs under the same profile", async () => {
  const box = await makeBox();
  // The box's own first process (`--init`'s child) runs under a filter, as does every `podman exec`.
  assert.match(ok(box, "grep '^Seccomp:' /proc/1/status"), /^Seccomp:\s*2$/m);
  assert.match(ok(box, "grep '^Seccomp:' /proc/self/status"), /^Seccomp:\s*2$/m);

  for (const command of [
    "unshare -U true",
    "unshare -Ur true",
    "unshare -m true",
    "unshare -n true",
    "unshare -p -f true",
  ]) {
    const r = inBox(box, command);
    assert.notEqual(r.code, 0, `${command} ran:\n${r.out}`);
    assert.match(r.out, /Operation not permitted/, command);
  }
  // `clone` with a namespace flag falls to the profile's default answer, ENOSYS (38), as in Podman's own profile.
  assert.match(ok(box, cloneNewUser()), /^errno 38$/m);

  // Plain processes and threads still work: fork, Python threads, a Node worker.
  assert.match(ok(box, "sh -c 'echo forked' & wait"), /^forked$/m);
  assert.match(
    ok(box, `python3 -c 'import threading; t = threading.Thread(target=print, args=("thread",)); t.start(); t.join()'`),
    /^thread$/m,
  );
  assert.match(
    ok(
      box,
      `node -e 'const { Worker } = require("node:worker_threads"); new Worker("require(\\"node:worker_threads\\").parentPort.postMessage(6 * 7)", { eval: true }).on("message", (m) => { console.log("worker", m); process.exit(0); })'`,
    ),
    /^worker 42$/m,
  );
  // npm installs a package from a local tarball, offline.
  assert.match(
    ok(
      box,
      [
        "set -e",
        "mkdir -p /tmp/pkg /tmp/app",
        "cd /tmp/pkg",
        `printf '{"name":"b54-pkg","version":"1.0.0","main":"index.js"}' > package.json`,
        `echo 'module.exports = "from the package";' > index.js`,
        "npm pack --silent --pack-destination /tmp >/dev/null",
        "cd /tmp/app",
        `printf '{"name":"b54-app","version":"1.0.0"}' > package.json`,
        "npm install --offline --no-audit --no-fund --silent /tmp/b54-pkg-1.0.0.tgz",
        `node -e 'console.log(require("b54-pkg"))'`,
      ].join("; "),
    ),
    /^from the package$/m,
  );
});
