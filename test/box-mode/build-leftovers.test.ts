// Invariant B28 with a real rootless Podman: an image on the plugin's own (the languages, the own Containerfile) leaves
// no image without a name on the disk, neither when a step fails nor after a good build of several stages. By the
// plugin's call, as the daemon's user and over the Podman socket, as in box mode. Podman runs on a storage of this test's
// own, so every image in it is from here, and a small image has the plugin's name. Fails, never skips, without Podman.
// Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BOX_IMAGE, BOX_IMAGE_REPOSITORY, ownImageName } from "../../server/box-image";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import { podmanOwnBuildArgv } from "../../server/podman-boxes";
import { until } from "../harness";
import { tempDir } from "../temp-dir";
import { BOX_IMAGE_BASE, sh } from "./daemon";

const FIRST = "ARG BOX_IMAGE\nFROM ${BOX_IMAGE}\n";
const FAILS = `${FIRST}RUN echo made > /made\nRUN exit 7\n`;
const STAGES = `${FIRST}RUN echo tool > /tool\nFROM \${BOX_IMAGE}\nCOPY --from=0 /tool /tool\nRUN cat /tool\n`;
const LIMITS = { timeoutMs: 180_000, maxBytes: 64 * 1024, whenOver: "tail", stderr: true } as const;

let base = "";
let podman = "";
let service: ChildProcess | undefined;

before(() => {
  base = tempDir("b322-");
  const bin = join(base, "bin");
  mkdirSync(bin);
  podman = join(bin, "podman");
  writeFileSync(
    podman,
    `#!/bin/sh\nexec /usr/bin/podman --root "${join(base, "storage")}" --runroot "${join(base, "run")}" "$@"\n`,
    { mode: 0o755 },
  );
  sh(podman, ["pull", "--quiet", BOX_IMAGE_BASE]);
  sh(podman, ["tag", BOX_IMAGE_BASE, BOX_IMAGE]);
});

after(() => {
  service?.kill("SIGTERM");
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

test("B28 with a real Podman, also over its socket: an image on the plugin's own whose second step fails and a good own Containerfile of two stages leave no image without a name", async () => {
  const socket = join(base, "podman.sock");
  service = spawn(podman, ["system", "service", "--time=0", `unix://${socket}`], { stdio: "ignore" });
  await until(() => existsSync(socket), "the Podman service's socket", { timeoutMs: 30_000, everyMs: 100 });
  const env = { LANG: "C.UTF-8", HOME: join(base, "home"), XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  mkdirSync(env.HOME);
  /** Every image's name without its tag, `<none>` for one without a name. */
  const images = () =>
    sh(podman, ["images", "--all", "--format", "{{.Repository}}"])
      .split("\n")
      .filter((line) => line !== "");
  for (const [way, daemonEnv] of [
    ["direct", { ...env, PATH: `${join(base, "bin")}:/usr/bin:/bin` }],
    // The plugin hands Podman the socket in box mode only, which the box homes' folder tells.
    [
      "socket",
      {
        ...env,
        PATH: "/usr/bin:/bin",
        CONTAINER_HOST: `unix://${socket}`,
        AGENTBOX_BOX_HOMES: join(base, "box-homes"),
      },
    ],
  ] as const) {
    const profile = hostProfile(daemonEnv);
    assert.equal(profile.kind, way === "socket" ? "boxMode" : "host");
    const command = new BoxCommand({ daemonEnv, profile, lifetime: new Lifetime() });
    for (const [what, text, code] of [
      ["fails", FAILS, 7],
      ["stages", STAGES, 0],
    ] as const) {
      const image = ownImageName(text);
      const folder = join(base, way, what);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "Containerfile"), text);
      const run = await command.podman(podmanOwnBuildArgv(folder, image), LIMITS);
      const said = `${way}, ${what}: ${JSON.stringify(run)}`;
      assert.equal(run.ok && run.code, code, said);
      const left = images();
      assert.ok(left.includes(BOX_IMAGE_REPOSITORY), said);
      assert.ok(!left.includes("<none>"), `${said}\n${left.join("\n")}`);
      assert.equal(spawnSync(podman, ["image", "exists", image]).status, code === 0 ? 0 : 1, said);
      // The next way builds it anew, with nothing of it here.
      if (code === 0) sh(podman, ["rmi", image]);
    }
  }
});
