// Invariant B27 with a real rootless Podman: the words `runRefusal` finds a taken name and a taken preview port by are
// the ones Podman and pasta print, over the host user's Podman and over its socket as in box mode, and the plugin's
// steps after a refused run (`podmanMadeByArgv`, `podmanRmMadeArgv`) remove what that run made and nothing else. The
// box is made with the plugin's own argv (`podmanRunArgv`), a small image in place of `BOX_IMAGE`. Fails, never skips,
// without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { BOX_IMAGE } from "../../server/box-image";
import { writeSeccompProfile } from "../../server/box-seccomp";
import { DataFolder } from "../../server/data-dir";
import {
  containerName,
  podmanMadeByArgv,
  podmanRmMadeArgv,
  podmanRunArgv,
  runRefusal,
} from "../../server/podman-boxes";
import { DEFAULT_PREVIEW_BASE } from "../../shared/preview-base";
import { DEFAULT_BOX_MEMORY } from "../../shared/box-memory";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { NODE_IMAGE, sh, testPreviewPort } from "./daemon";

const NAMES = [`b168-local-${process.pid}`, `b168-socket-${process.pid}`];
let base = "";
let socket = "";
let service: ChildProcess | undefined;

before(async () => {
  sh("podman", ["pull", "--quiet", NODE_IMAGE]);
  base = tempDir("b168-");
  socket = join(base, "podman.sock");
  service = spawn("podman", ["system", "service", "--time=0", `unix://${socket}`], { stdio: "ignore" });
  await until(() => existsSync(socket), "the Podman service's socket", { timeoutMs: 30_000, everyMs: 100 });
});

after(() => {
  service?.kill("SIGTERM");
  spawnSync("podman", ["rm", "--force", "--time=0", ...NAMES.map(containerName)]);
});

test("B27 with a real Podman, the host user's and its socket: a taken name and a taken preview port are known by its words, and only what the refused run made goes", async () => {
  for (const [i, name] of NAMES.entries()) {
    const env = i === 0 ? process.env : { ...process.env, CONTAINER_HOST: `unix://${socket}` };
    const podman = (argv: readonly string[]) => spawnSync("podman", argv, { encoding: "utf8", env, timeout: 120_000 });
    const home = join(base, name);
    mkdirSync(home);
    const seccomp = await writeSeccompProfile(new DataFolder(join(base, `${name}-data`), { land: (write) => write() }));
    assert.ok(seccomp);
    const port = await testPreviewPort();
    const run = (id: string) => {
      const argv = podmanRunArgv({
        name,
        run: id,
        project: null,
        worktrees: null,
        home,
        previewBase: DEFAULT_PREVIEW_BASE,
        readOnly: [],
        image: BOX_IMAGE,
        port,
        memory: DEFAULT_BOX_MEMORY,
        previews: 1,
        seccomp,
      });
      assert.equal(argv.at(-1), BOX_IMAGE);
      return podman([...argv.slice(0, -1), NODE_IMAGE, "tail", "-f", "/dev/null"]);
    };
    /** The ids of the containers the run `id` made, as Podman prints them. */
    const madeBy = (id: string) => {
      const found = podman(podmanMadeByArgv(id));
      assert.equal(found.status, 0, found.stderr);
      return found.stdout;
    };

    const taken = createServer();
    await new Promise<void>((done, fail) => {
      taken.once("error", fail);
      taken.listen(port, "127.0.0.1", done);
    });
    const refused = randomUUID();
    let r;
    try {
      r = run(refused);
    } finally {
      await new Promise((done) => taken.close(done));
    }
    assert.notEqual(r.status, 0);
    assert.equal(runRefusal(r.stderr), "portTaken", `${name}: exit ${r.status}: ${r.stderr.replace(/\n/g, " | ")}`);
    // Podman leaves the container it could not start, which would hold the name.
    const rm = podmanRmMadeArgv(madeBy(refused));
    assert.ok(rm, "the refused run left its container");
    assert.equal(podman(rm).status, 0);
    assert.equal(madeBy(refused), "");

    // The port is free again: the next try works.
    const first = randomUUID();
    const made = run(first);
    assert.equal(made.status, 0, made.stderr);
    const id = madeBy(first);

    const second = randomUUID();
    const again = run(second);
    assert.notEqual(again.status, 0);
    assert.equal(
      runRefusal(again.stderr),
      "nameTaken",
      `${name}: exit ${again.status}: ${again.stderr.replace(/\n/g, " | ")}`,
    );
    assert.equal(podmanRmMadeArgv(madeBy(second)), null, "the refused run made no container");
    assert.equal(madeBy(first), id, "the box there stays");
  }
});
