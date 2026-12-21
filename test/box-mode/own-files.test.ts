// B76 with a real rootless Podman, in box mode's way: over the host user's Podman socket (`CONTAINER_HOST`), a helper
// container reads the host's own Containerfile and Claude Code's managed settings as the host user
// (`server/own-files.ts`), the own image is built with the plugin's argv on the image of this plugin version
// (`podmanOwnBuildArgv`, `--pull=missing` on a `localhost/` base), the settings' copy is written beside the socket and
// a box made with the plugin's argv mounts it read-only. The box has the package the own Containerfile installs, and
// cannot write its managed settings. The image of this plugin version is a small stand-in under a tag of this test's
// own, put in place of `BOX_IMAGE` in each argv the plugin makes (as seccomp.test.ts does), so the plugin's own build
// does not run and the tests beside it that borrow `BOX_IMAGE` (own-starter.test.ts) keep theirs. Fails, never
// skips, without Podman. Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BOX_IMAGE, ownImageName } from "../../server/box-image";
import { writeSeccompProfile } from "../../server/box-seccomp";
import { DataFolder } from "../../server/data-dir";
import { Lifetime } from "../../server/lifetime";
import { OwnFiles } from "../../server/own-files";
import {
  BOX_USER,
  caCopyFolder,
  containerName,
  podmanChownArgv,
  podmanCopyArgv,
  podmanOwnBuildArgv,
  podmanRunArgv,
  RULES_COPY_FILES,
} from "../../server/podman-boxes";
import { PREVIEW_PORTS } from "../../shared/boxes";
import { until } from "../harness";
import { sh } from "./daemon";
import { DEFAULT_PREVIEW_BASE } from "../../shared/preview-base";

/** The box image's base (`CONTAINERFILE`, `server/box-image.ts`), pinned by digest as in seccomp.test.ts. */
const BASE = "docker.io/library/node@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e";
const NAME = `b76-${process.pid}`;
/** The stand-in for the image of this plugin version, a tag of this test's own. */
const IMAGE = `localhost/paseo-agent-vault-box:b76-test-${process.pid}`;
const OWN = `# Our tools\nARG BOX_IMAGE\nFROM \${BOX_IMAGE}\nUSER 0:0\nRUN apt-get update && apt-get install -y --no-install-recommends jq && rm -rf /var/lib/apt/lists/*\nUSER 1000:1000\n`;
const CLAUDE = '{"permissions":{"deny":["Bash(curl:*)"]}}\n';
const LIMITS = { timeoutMs: 15 * 60_000, maxBytes: 64 * 1024, whenOver: "cut", stderr: false } as const;

let base = "";
let service: ChildProcess | undefined;

before(async () => {
  sh("podman", ["--version"]);
  base = mkdtempSync(join(tmpdir(), "b76-"));
  chmodSync(base, 0o755);
  const build = join(base, "build");
  mkdirSync(build);
  writeFileSync(
    join(build, "Containerfile"),
    `FROM ${BASE}\nUSER 1000:1000\nWORKDIR /home/node\nCMD ["sleep", "infinity"]\n`,
  );
  sh("podman", ["build", "--quiet", `--tag=${IMAGE}`, build]);
  const sockets = join(base, "sockets");
  mkdirSync(sockets);
  const socket = join(sockets, "podman.sock");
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
});

after(() => {
  service?.kill("SIGTERM");
  spawnSync("podman", ["rm", "--force", "--time=0", containerName(NAME)]);
  spawnSync("podman", ["rmi", "--force", ownImageName(OWN)]);
  spawnSync("podman", ["rmi", "--force", IMAGE]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

test("B76 box mode: the own Containerfile builds on the plugin's image; the box has its package and cannot write its managed settings", async () => {
  // The host's own files, in a folder of the host user's that the boxes' user may not even read.
  const etc = join(base, "etc");
  mkdirSync(etc, { mode: 0o700 });
  writeFileSync(join(etc, "Containerfile"), OWN, { mode: 0o644 });
  writeFileSync(join(etc, "managed-settings.json"), CLAUDE, { mode: 0o644 });
  const homes = join(base, "box-homes");
  mkdirSync(homes);
  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    HOME: process.env.HOME,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    CONTAINER_HOST: `unix://${join(base, "sockets", "podman.sock")}`,
    AGENT_VAULT_BOX_HOMES: homes,
    AGENT_VAULT_BOX_CONTAINERFILE: join(etc, "Containerfile"),
    AGENT_VAULT_BOX_CLAUDE_SETTINGS: join(etc, "managed-settings.json"),
  };
  const real = new BoxCommand({ daemonEnv, lifetime: new Lifetime() });
  // The plugin's argv, with the stand-in in place of the image of this plugin version.
  const command: Pick<BoxCommand, "podman"> = {
    podman: (argv, limits) =>
      real.podman(
        argv.map((a) => a.replace(BOX_IMAGE, IMAGE)) as unknown as Parameters<BoxCommand["podman"]>[0],
        limits,
      ),
  };
  const dataDir = join(base, "data");
  const own = new OwnFiles({ command, daemonEnv, dataDir });

  // Read through the helper container, as the host user.
  const containerfile = await own.read("containerfile");
  assert.ok(containerfile?.ok, JSON.stringify(containerfile));
  assert.equal(containerfile.text, OWN);
  const settings = await own.read("claudeSettings");
  assert.ok(settings?.ok, JSON.stringify(settings));
  assert.equal(settings.text, CLAUDE);

  // The own build with the plugin's argv, over the socket.
  const image = ownImageName(containerfile.text);
  const folder = join(dataDir, "box-image", "own");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "Containerfile"), containerfile.text);
  const built = await command.podman(podmanOwnBuildArgv(folder, image), LIMITS);
  assert.deepEqual(built.ok ? built.code : built, 0, "the own build, --pull=missing on the localhost/ base");

  // The settings' copy beside the socket, then the box from the own image with the copy read-only.
  const copies = caCopyFolder(daemonEnv);
  assert.ok(copies);
  const copied = await command.podman(podmanCopyArgv(copies, RULES_COPY_FILES.claudeSettings, settings.text), LIMITS);
  assert.deepEqual(copied.ok ? copied.code : copied, 0);
  assert.equal(readFileSync(join(copies, RULES_COPY_FILES.claudeSettings), "utf8"), CLAUDE);
  const home = join(homes, NAME);
  mkdirSync(home);
  sh("podman", [...podmanChownArgv([home])]);
  const seccomp = await writeSeccompProfile(new DataFolder(dataDir, { land: (write) => write() }));
  assert.ok(seccomp);
  const run = await command.podman(
    podmanRunArgv({
      name: NAME,
      project: null,
      worktrees: null,
      home,
      previewBase: DEFAULT_PREVIEW_BASE,
      readOnly: [
        {
          source: join(copies, RULES_COPY_FILES.claudeSettings),
          target: "/etc/claude-code/managed-settings.json",
        },
      ],
      port: PREVIEW_PORTS.first + (process.pid % (PREVIEW_PORTS.last - PREVIEW_PORTS.first + 1)),
      seccomp,
      image,
    }),
    LIMITS,
  );
  assert.deepEqual(run.ok ? run.code : run, 0);

  const inBox = (script: string) =>
    spawnSync("podman", ["exec", `--user=${BOX_USER}`, containerName(NAME), "sh", "-c", script], {
      encoding: "utf8",
      timeout: 60_000,
    });
  const jq = inBox("echo '{\"a\":42}' | jq .a");
  assert.equal(jq.status, 0, jq.stderr);
  assert.equal(jq.stdout.trim(), "42");
  assert.equal(inBox("cat /etc/claude-code/managed-settings.json").stdout, CLAUDE);
  const write = inBox("echo '{}' > /etc/claude-code/managed-settings.json");
  assert.notEqual(write.status, 0, "the box wrote its managed settings");
  assert.equal(inBox("test -w /etc/claude-code/managed-settings.json").status, 1);
  assert.equal(readFileSync(join(copies, RULES_COPY_FILES.claudeSettings), "utf8"), CLAUDE);
});
