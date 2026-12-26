// Invariant B44 with a real rootless Podman, the host user's and over its socket as in box mode: what a box may use of the
// memory is read from its control group (`podmanCgroupsArgv`, `readBoxUse`) and changed while it runs (`podmanMemoryArgv`),
// nothing in the box ends, and its other limits stay. The box is made with `podmanRunArgv`, a small image in place of
// `BOX_IMAGE`. Fails, never skips, without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job
// `box-mode-tests`.
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { BOX_IMAGE } from "../../server/box-image";
import { readBoxUse } from "../../server/box-cgroup";
import { writeSeccompProfile } from "../../server/box-seccomp";
import { DataFolder } from "../../server/data-dir";
import {
  boxCgroupsFromPodman,
  containerName,
  podmanCgroupsArgv,
  podmanMemoryArgv,
  podmanRunArgv,
  podmanStateArgv,
} from "../../server/podman-boxes";
import { GB } from "../../shared/box-memory";
import { DEFAULT_PREVIEW_BASE } from "../../shared/preview-base";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { NODE_IMAGE, sh, testPreviewPort } from "./daemon";

const NAMES = [`b246-local-${process.pid}`, `b246-socket-${process.pid}`];
const MB = 1024 ** 2;
/** What the box's one program holds, which the kernel can't take back: memory of its own, and some it shares. */
const [OWN, SHARED] = [200 * MB, 50 * MB];
const HOLDS = OWN + SHARED;
const PROGRAM = `const held = Buffer.alloc(${OWN}, 1);
require("fs").writeFileSync("/dev/shm/shared", Buffer.alloc(${SHARED}, 1)); setInterval(() => held.length, 1000);`;
let base = "";
let socket = "";
let service: ChildProcess | undefined;

before(async () => {
  sh("podman", ["pull", "--quiet", NODE_IMAGE]);
  base = tempDir("b246-");
  socket = join(base, "podman.sock");
  service = spawn("podman", ["system", "service", "--time=0", `unix://${socket}`], { stdio: "ignore" });
  await until(() => existsSync(socket), "the Podman service's socket", { timeoutMs: 30_000, everyMs: 100 });
});

after(() => {
  service?.kill("SIGTERM");
  spawnSync("podman", ["rm", "--force", "--time=0", ...NAMES.map(containerName)]);
});

test("B246 with a real Podman, the host user's and its socket: a running box's memory is read and its limit changed up and down, its programs and other limits stay", async () => {
  for (const [i, name] of NAMES.entries()) {
    const env = i === 0 ? process.env : { ...process.env, CONTAINER_HOST: `unix://${socket}` };
    const podman = (argv: readonly string[]): string => {
      const ran = spawnSync("podman", argv, { encoding: "utf8", env, timeout: 120_000 });
      assert.equal(ran.status, 0, `${name}: podman ${argv[0]}: ${ran.stderr}`);
      return ran.stdout;
    };
    const home = join(base, name);
    mkdirSync(home);
    const seccomp = await writeSeccompProfile(new DataFolder(join(base, `${name}-data`), { land: (write) => write() }));
    assert.ok(seccomp);
    const argv = podmanRunArgv({
      name,
      run: randomUUID(),
      project: null,
      worktrees: null,
      home,
      previewBase: DEFAULT_PREVIEW_BASE,
      readOnly: [],
      image: BOX_IMAGE,
      port: await testPreviewPort(),
      memory: 2,
      previews: 1,
      seccomp,
    });
    assert.equal(argv.at(-1), BOX_IMAGE);
    podman([...argv.slice(0, -1), NODE_IMAGE, "node", "-e", PROGRAM]);

    const use = async () => {
      const group = boxCgroupsFromPodman(podman(podmanCgroupsArgv([name]))).get(name);
      return group === undefined ? null : await readBoxUse(group);
    };
    /** What the kernel holds the box to, as the box itself reads it: the memory, the swap beside it, the processes. */
    const limits = () =>
      podman([
        "exec",
        containerName(name),
        "sh",
        "-c",
        "cd /sys/fs/cgroup; cat memory.max pids.max; cat memory.swap.max 2>/dev/null || echo none",
      ])
        .trim()
        .split("\n");
    const started = () =>
      podman(["container", "inspect", "--format={{.State.StartedAt}} {{.State.Pid}}", containerName(name)]);

    await until(async () => ((await use())?.uses ?? 0) >= HOLDS, "the box's program holds its memory", {
      timeoutMs: 30_000,
    });
    assert.equal((await use())!.limit, 2 * GB);
    assert.ok((await use())!.uses < 2 * HOLDS);
    const [, pids, swap] = limits();
    const before = started();
    for (const memory of [4, 2] as const) {
      podman(podmanMemoryArgv(name, memory));
      assert.equal((await use())!.limit, memory * GB);
      const [now, pidsNow, swapNow] = limits();
      assert.equal(now, String(memory * GB));
      assert.equal(pidsNow, pids);
      if (swap !== "none") assert.equal(swapNow, String(memory * GB));
    }
    assert.equal(pids, "4096");
    assert.equal(started(), before);
    assert.ok((await use())!.uses >= HOLDS);

    // Stopped, it has no control group; started again, whatever limit Podman gives it then, it gets the one chosen.
    podman(podmanMemoryArgv(name, 4));
    podman(["stop", "--time=0", containerName(name)]);
    assert.equal(await use(), null);
    podman(podmanStateArgv("start", name));
    podman(podmanMemoryArgv(name, 4));
    assert.equal((await use())!.limit, 4 * GB);
  }
});
