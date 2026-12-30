// Box mode in built-in mode, end to end at Paseo's protocol: the real plugin (a copy of its package files, as npm
// publishes them) as the daemon's plugin, so every start runs behind the
// plugin's own starter (server/own-starter.ts) in the project's built-in box, which the first start creates over the
// Podman socket. The box image is a small one built from a node image under the plugin version's name (BOX_IMAGE), so
// the plugin's own build (10 to 20 minutes) does not run; the image holds a pinned Codex (CODEX_VERSION), the agent,
// started in the box as setup's config names it (box mode runs only Claude and Codex, BM33). The
// project folder is mounted on its own path, so the
// agent's command and every folder are the same inside and outside. Not part of `npm test`: `npm run test:box-mode`,
// and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, get } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { packageCopy } from "../../scripts/package-copy.mjs";
import { ATTACHMENT_FOLDERS } from "../../server/attachment-folders";
import { BOX_IMAGE } from "../../server/box-image";
import { defaultDataDir } from "../../server/data-dir";
import { BOX_LABEL, BOX_USER, containerName, PREVIEW_PORT_LABEL } from "../../server/podman-boxes";
import { NO_BOX } from "../../shared/box-actions";
import { isPreviewPort } from "../../shared/box-record";
import { agreeToBuilds } from "../box-fixtures";
import { portFree, freeServicePort, until } from "../harness";
import { MockInfisical } from "../mock-infisical";
import {
  NODE_IMAGE,
  nodeFolder,
  removeNodeFolder,
  setUpConfig,
  sh,
  startBoxDaemon,
  writeVaultSettings,
  type BoxDaemon,
  type Client,
} from "./daemon";
import { tempDir } from "../temp-dir";

/** The Codex the box image holds (npm `@openai/codex`), pinned so a new release changes nothing here. */
const CODEX_VERSION = "0.179.0";

/** The project's folder name, so its built-in box's name: one of this run alone. */
const NAME = `own-${process.pid}`;
const CONTAINER = containerName(NAME);
/** A second project, a Git repository with a worktree, and its box. */
const TREE = `own-tree-${process.pid}`;
const TREE_CONTAINER = containerName(TREE);
/** The neutral box, which the plugin creates at its start in box mode for the starts without a hook. */
const NEUTRAL_CONTAINER = containerName(NO_BOX);

/**
 * The box image of this test. As the plugin's Containerfile: Git (with its http server, for the app's pull), bash, which Paseo runs a worktree's commands with, the
 * box user, and a first process that runs on (node's own would end at once).
 */
const IMAGE_TEXT = `FROM ${NODE_IMAGE}\nRUN apk add --no-cache bash git git-daemon\nRUN npm install --global --no-audit --no-fund @openai/codex@${CODEX_VERSION}\nUSER 1000:1000\nWORKDIR /home/node\nCMD ["tail", "-f", "/dev/null"]\n`;

/** The proxy of the plugin's settings: test/box-mode/git-proxy.mjs in the box of `TREE`, by its container's name, as no proxy
 * may be at localhost (B296). */
const PROXY_PORT = 47_999;
let infisical: MockInfisical | undefined;
let daemon: BoxDaemon | undefined;
/** The host user's HOME as the starter reads the Git identity from it. */
let hostHome = "";
let project = "";
let tree = "";
let wsId = "";
let tagged = false;
/** The image a run on this host had under BOX_IMAGE before the test, its id: put back afterwards. */
let builtBefore = "";

/** The daemon log's lines of the plugin, for a failure's message (CI's job log cannot always be read). */
function pluginLog(): string {
  return daemon!
    .output()
    .split("\n")
    .filter((line) => line.includes("agentbox") && !/Client connected|Loading plugin|Plugin ready/.test(line))
    .slice(-25)
    .map((line) => line.slice(0, 700))
    .join("\n");
}

/**
 * What a failure's message needs to say why no box came (CI's job log cannot always be read): the plugin's log lines,
 * the jobs of the Boxes tab with their details, and the containers Podman has.
 */
async function diagnosis(): Promise<string> {
  const boxes = await c()
    .invokePluginRpc("agentbox", "agentbox.boxes", {})
    .then((answer) => JSON.stringify(answer).slice(0, 2000))
    .catch((error: unknown) => `no boxes answer: ${String(error)}`);
  const setup = await c()
    .invokePluginRpc("agentbox", "agentbox.setup", {})
    .then((answer) => JSON.stringify(answer).slice(0, 2000))
    .catch((error: unknown) => `no setup answer: ${String(error)}`);
  const containers = spawnSync("podman", ["ps", "--all", "--format", "{{.Names}} {{.Status}}"], { encoding: "utf8" });
  // What runs in the project's box: what keeps it in use without a session (B32).
  const top = spawnSync("podman", ["top", CONTAINER, "pid", "ppid", "etime", "args"], { encoding: "utf8" });
  // One line: the job's annotation of a failing test shows only its message's first line.
  return `in the box: ${top.stdout}${top.stderr} || the plugin logged: ${pluginLog()} || the setup tab: ${setup} || the boxes tab: ${boxes} || podman ps: ${containers.stdout}${containers.stderr}`.replace(
    /\n/g,
    " | ",
  );
}

function c(): Client {
  assert.ok(daemon, "no daemon");
  return daemon.client;
}

/** Runs `script` with sh in the project's built-in box, as the box's user; a failure says what the plugin logged. */
function inBuiltInBox(script: string): string {
  try {
    return sh("podman", ["exec", `--user=${BOX_USER}`, CONTAINER, "sh", "-c", script]);
  } catch (error) {
    // One line: the job's annotation of a failing test shows only its message's first line.
    throw new Error(
      `${String(error).replace(/\n/g, " | ")} || the plugin logged: ${pluginLog().replace(/\n/g, " | ")}`,
    );
  }
}

/** The host user's Git identity: `name`, and an e-mail that stays. */
function hostGit(name: string): void {
  writeFileSync(join(hostHome, ".gitconfig"), `[user]\n\tname = ${name}\n\temail = ada@example.com\n`);
}

/** The author of a commit made in the project's built-in box, in a new repository in the box's home. */
const authorInBox = (): string =>
  inBuiltInBox(
    `cd ~ && rm -rf b164 && git init -q b164 && cd b164 && git commit -q --allow-empty -m one && git log -1 --format='%an <%ae>'`,
  ).trim();

/** A file the box's user wrote, as the host user reads it (through the namespace: the box's uid owns it). */
function readAsBox(path: string): string {
  return sh("podman", ["unshare", "cat", path]);
}

before(async () => {
  sh("podman", ["pull", "--quiet", NODE_IMAGE]);
  // The test borrows the plugin version's image name in the host user's own Podman store: a box image built there
  // gets its name back afterwards.
  if (spawnSync("podman", ["image", "exists", BOX_IMAGE]).status === 0)
    builtBefore = sh("podman", ["image", "inspect", "--format", "{{.Id}}", BOX_IMAGE]).trim();
  const build = tempDir("pnown-image-");
  writeFileSync(join(build, "Containerfile"), IMAGE_TEXT);
  sh("podman", ["build", "--quiet", "--pull=never", `--tag=${BOX_IMAGE}`, build]);
  // A neutral box another test file's plugin left would carry no record in this daemon's data folder.
  spawnSync("podman", ["rm", "--force", "--time=0", NEUTRAL_CONTAINER]);
  sh("rm", ["-rf", build]);
  tagged = true;
  const plugin = await packageCopy(join(import.meta.dirname, "..", ".."));
  // Set Up Again builds the plugin's image anew: from this test's Containerfile in place of the plugin's own.
  const imageFile = join(plugin, "server", "box-image.ts");
  const code = readFileSync(imageFile, "utf8");
  const swapped = code.replace(
    /^export const CONTAINERFILE = `[^`]*`;$/m,
    () => `export const CONTAINERFILE = ${JSON.stringify(IMAGE_TEXT)};`,
  );
  assert.notEqual(swapped, code, "no CONTAINERFILE in server/box-image.ts");
  writeFileSync(imageFile, swapped);
  sh("chmod", ["-R", "a+rX,go-w", plugin]);
  hostHome = tempDir("pnown-home-");
  hostGit("Ada Example");
  infisical = await new MockInfisical().start();
  infisical.services = [{ name: "git", hostPattern: "git.example.com:80" }];
  daemon = await startBoxDaemon("pnown", {
    hostHome,
    config: { pluginsEnabled: true, plugins: { agentbox: { source: "directory", path: plugin } } },
    files: (layout) => {
      // Set Up Again builds the image anew, which the user agreed to.
      agreeToBuilds(defaultDataDir({ PASEO_HOME: layout.home }));
      project = join(layout.projects, NAME);
      mkdirSync(project);
      // Its setup is the example of Paseo's docs: it copies an untracked file out of the source checkout.
      tree = join(layout.projects, TREE);
      mkdirSync(tree);
      writeFileSync(join(tree, ".gitignore"), ".env\n");
      writeFileSync(join(tree, ".env"), "FROM_THE_CHECKOUT=1\n");
      writeFileSync(
        join(tree, "paseo.json"),
        JSON.stringify({ worktree: { setup: ['cp "$PASEO_SOURCE_CHECKOUT_PATH/.env" .env'] } }),
      );
      const git = ["-C", tree, "-c", "user.name=t", "-c", "user.email=t@example.com"];
      sh("git", [...git, "init", "--quiet", "--initial-branch=main"]);
      sh("git", [...git, "add", "."]);
      sh("git", [...git, "commit", "--quiet", "--message", "start"]);
      // Codex as box mode's setup leaves it: the guard before its command, Paseo's agent tools off.
      setUpConfig(layout, ["codex"]);
      writeVaultSettings(layout, {
        infisicalUrl: infisical!.url,
        proxyUrl: `http://${TREE_CONTAINER}:${PROXY_PORT}`,
        gitUrls: ["http://git.example.com/"],
        defaultServices: ["git"],
      });
    },
    env: {
      // Built-in mode, with Podman on the daemon's PATH.
      // node from a copy outside /opt: the plugin's program check refuses Podman while a folder of the daemon's PATH
      // lies below one others may write, as /opt is on GitHub's runners.
      PATH: `${nodeFolder()}:${process.env.PATH ?? ""}`,
    },
  });
  const opened = await c().openProject(project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  wsId = opened.workspace.id;
});

after(async () => {
  spawnSync("podman", ["rm", "--force", "--time=0", CONTAINER, TREE_CONTAINER, NEUTRAL_CONTAINER]);
  await daemon?.stop();
  await infisical?.stop();
  if (tagged) spawnSync("podman", ["rmi", BOX_IMAGE]);
  if (builtBefore !== "") spawnSync("podman", ["tag", builtBefore, BOX_IMAGE]);
  removeNodeFolder();
});

test("built-in mode in box mode: the first agent creates the project's box and runs in it through the own starter", async () => {
  const agent = (await c()
    .createAgent({ provider: "codex" as never, cwd: project, workspaceId: wsId })
    .catch(async (error: unknown) => {
      throw new Error(`${String(error)} || ${await diagnosis()}`);
    })) as { id?: string; agentId?: string };
  const agentId = agent.id ?? agent.agentId;
  assert.ok(agentId, `${JSON.stringify(agent).slice(0, 300)}\n${pluginLog()}`);
  // The box the plugin made for the project: its label, from the plugin version's image.
  const inspect = sh("podman", [
    "inspect",
    "--format",
    `{{index .Config.Labels "${BOX_LABEL}"}} {{.ImageName}}`,
    CONTAINER,
  ]).trim();
  assert.equal(inspect, `${NAME} ${BOX_IMAGE}`, pluginLog());
  // Codex's app-server runs in it as the box's user: 1000 inside the box; the daemon's processes see themselves as
  // another uid.
  const uids = inBuiltInBox(
    `for d in /proc/[0-9]*; do if tr '\\0' ' ' < "$d/cmdline" 2>/dev/null | grep -q 'codex app-server'; then stat -c %u "$d"; fi; done`,
  )
    .split("\n")
    .filter((line) => line !== "");
  assert.ok(uids.length > 0, `no codex app-server in the box: ${inBuiltInBox("ps -o args").replace(/\n/g, " | ")}`);
  assert.deepEqual([...new Set(uids)], [BOX_USER.split(":")[0]], pluginLog());
  await c()
    .archiveAgent(agentId)
    .catch(() => {});
});

interface ProviderEntry {
  provider?: string;
  status?: string;
  models?: unknown[];
  error?: string | null;
}

/** Codex's entry of Paseo's provider snapshot, once Paseo is done looking (no longer `loading`). */
async function codexEntry(): Promise<ProviderEntry> {
  let entry: ProviderEntry | undefined;
  await until(
    async () => {
      const snapshot = (await c().getProvidersSnapshot({ cwd: project })) as { entries?: ProviderEntry[] };
      entry = snapshot.entries?.find((e) => e.provider === "codex");
      return entry !== undefined && entry.status !== "loading";
    },
    "Paseo's provider snapshot names Codex, done loading",
    { timeoutMs: 60_000, everyMs: 500 },
  );
  return entry!;
}

test("built-in mode in box mode: with setup's guard before Codex's command, Codex's model list comes from the neutral box, and a Codex agent is created and starts in the project's box", async () => {
  // Paseo reads the model list with `codex app-server` without a hook: the guard sends it to the neutral box, which
  // the plugin created at its start. No Codex lies on the daemon's PATH, so a list can only come from a box.
  const entry = await codexEntry();
  assert.equal(entry.status, "ready", `${JSON.stringify(entry).slice(0, 600)} || ${await diagnosis()}`);
  assert.ok((entry.models ?? []).length > 0, `${JSON.stringify(entry).slice(0, 600)} || ${await diagnosis()}`);
  assert.equal(
    sh("podman", ["inspect", "--format", `{{index .Config.Labels "${BOX_LABEL}"}}`, NEUTRAL_CONTAINER]).trim(),
    NO_BOX,
  );
  const created = (await c()
    .createAgent({ provider: "codex" as never, cwd: project, workspaceId: wsId })
    .catch(async (error: unknown) => {
      throw new Error(
        `${String(error)} || codex entry: ${JSON.stringify(entry).slice(0, 600)} || ${await diagnosis()}`.replace(
          /\n/g,
          " | ",
        ),
      );
    })) as { id?: string; agentId?: string };
  const agentId = created.id ?? created.agentId;
  assert.ok(agentId, JSON.stringify(created).slice(0, 300));
  const fetched = (await c().fetchAgent(agentId)) as { agent?: { status?: string; lastError?: unknown } } | null;
  assert.notEqual(fetched?.agent?.status, "error", JSON.stringify(fetched?.agent ?? null).slice(0, 1000));
  // Codex's app-server runs in the project's box, behind the own starter, without the guard.
  const processes = inBuiltInBox("ps -o args");
  assert.match(processes, /codex app-server/, processes.replace(/\n/g, " | "));
  assert.doesNotMatch(processes, /no-host-start/);
  await c()
    .archiveAgent(agentId)
    .catch(() => {});
});

/** Paseo's own module that writes an image for Codex (`materializeProviderImage`), from the devDependency. */
const IMAGE_OUTPUT = join(
  import.meta.dirname,
  "..",
  "..",
  "node_modules",
  "@getpaseo",
  "server",
  "dist",
  "server",
  "server",
  "agent",
  "providers",
  "provider-image-output.js",
);
/** A PNG of one pixel, as the app sends an image. */
const PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Runs `script` with sh in the project's built-in box, as the box's user: its exit status and error output. */
function tryInBuiltInBox(script: string): { status: number | null; stderr: string } {
  const r = spawnSync("podman", ["exec", `--user=${BOX_USER}`, CONTAINER, "sh", "-c", script], { encoding: "utf8" });
  return { status: r.status, stderr: r.stderr };
}

test("built-in mode in box mode: a box reads an attachment by its path, but lists, changes, links and watches neither attachment folder; the daemon writes a Codex image into its folder of mode 0300", () => {
  // The box the first test's agent created: both folders made then, the daemon's, mode 0300.
  const folders = ATTACHMENT_FOLDERS.map((name) => join(daemon!.home, name));
  for (const folder of folders) {
    const st = daemon!.asDaemon(`stat -c '%a %u' -- '${folder}' && id -u`);
    const [mode, owner, uid] = st.stdout.trim().split(/\s+/);
    assert.deepEqual([st.status, mode, owner], [0, "300", uid], `${folder}: ${st.stderr} || ${pluginLog()}`);
  }
  // A file attached in the app, as Paseo keeps it: the box reads it by the path the prompt names.
  const known = join(folders[0]!, "upload_bm28test", "note.txt");
  const wrote = daemon!.asDaemon(`mkdir -p -- '${dirname(known)}' && printf known > '${known}'`);
  assert.equal(wrote.status, 0, wrote.stderr);
  assert.equal(inBuiltInBox(`cat -- '${known}'`), "known");
  for (const folder of folders) {
    const refused: Array<[string, string]> = [
      ["ls", `ls -- '${folder}'`],
      ["touch", `touch -- '${folder}/new'`],
      ["chmod", `chmod 777 -- '${folder}'`],
      ["ln -s", `ln -s /etc/passwd '${folder}/link'`],
      ["unshare -r", `unshare -r ls -- '${folder}'`],
      ["inotify", `node -e 'require("fs").watch(process.argv[1]).close()' '${folder}'`],
    ];
    for (const [what, script] of refused) {
      const r = tryInBuiltInBox(script);
      // 127 is a program the box does not have: that proves nothing.
      assert.ok(r.status !== 0 && r.status !== 127, `${what} on ${folder} passed (${r.status}): ${r.stderr}`);
    }
  }
  // The daemon writes a Codex image with Paseo's own code into the folder of mode 0300, and the box reads it by its path.
  const node = join(nodeFolder(), "node");
  const code = `const m = await import(${JSON.stringify(IMAGE_OUTPUT)}); const r = await m.materializeProviderImage({ data: "${PIXEL_PNG}", mimeType: "image/png" }); console.log(r.path);`;
  const image = daemon!.asDaemon(`PASEO_HOME='${daemon!.home}' '${node}' --input-type=module -e '${code}'`);
  assert.equal(image.status, 0, image.stderr);
  const path = image.stdout.trim();
  assert.equal(dirname(path), folders[1], path);
  assert.ok(Number(inBuiltInBox(`wc -c < '${path}'`).trim()) > 0, path);
  assert.equal(daemon!.asDaemon(`stat -c %a -- '${folders[1]}'`).stdout.trim(), "300");
});

test("built-in mode in box mode: a terminal runs in the project's box through the own starter", async () => {
  const created = await c().createTerminal(project, "box", undefined, {
    workspaceId: wsId,
    command: "sh",
    args: ["-c", "echo in-box=$(cat /etc/alpine-release >/dev/null && echo yes) uid=$(id -u) pwd=$(pwd); sleep 30"],
  });
  assert.equal(created.error, null, `${JSON.stringify(created)}\n${pluginLog()}`);
  assert.ok(created.terminal);
  let text = "";
  await until(
    async () => {
      const captured = await c().captureTerminal(created.terminal!.id, { start: 0, stripAnsi: true });
      text = captured.lines.join("\n");
      return /in-box=\S* uid=\d+ pwd=\S+/.test(text);
    },
    "the terminal's line",
    { timeoutMs: 60_000, everyMs: 250 },
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}; the terminal shows: ${text.replace(/\n/g, " | ")} || ${await diagnosis()}`);
  });
  assert.match(text, new RegExp(`in-box=yes uid=1000 pwd=${project}`));
  await c()
    .killTerminal(created.terminal.id)
    .catch(() => {});
});

test("OS4 B161 built-in mode in box mode: a terminal's background command in a session of its own ends with the terminal, and another terminal's runs on", async () => {
  // Seconds no other test sleeps; the terminals' own shells name them too, so only the command's first word is looked for.
  const running = (seconds: number) => inBoxRunning(`^[s]leep ${seconds} $`);
  const open = async (seconds: number) => {
    const created = await c().createTerminal(project, `background ${seconds}`, undefined, {
      workspaceId: wsId,
      command: "sh",
      args: ["-c", `trap "" TERM HUP; (setsid sleep ${seconds} &); while :; do sleep 1; done`],
    });
    assert.ok(created.terminal, `${JSON.stringify(created)}\n${pluginLog()}`);
    await until(() => running(seconds) !== "", `sleep ${seconds} runs`, { timeoutMs: 60_000, everyMs: 250 });
    return created.terminal.id;
  };
  const first = await open(7161);
  const second = await open(7162);
  await c().killTerminal(first);
  await until(() => running(7161) === "", "the background command ends", { timeoutMs: 30_000, everyMs: 250 });
  assert.notEqual(running(7162), "", "the other terminal's runs on");
  await c().killTerminal(second);
  await until(() => running(7162) === "", "the other's ends too", { timeoutMs: 30_000, everyMs: 250 });
});

test("OS10 B165 built-in mode in box mode: a worktree's setup copies a file out of the source checkout in the box, and a terminal there knows its path", async () => {
  const opened = await c().openProject(tree);
  assert.ok(opened.workspace, JSON.stringify(opened));
  const created = await c().createPaseoWorktree({ cwd: tree, worktreeSlug: "wt" });
  assert.ok(created.workspace, JSON.stringify(created));
  const { id, workspaceDirectory: worktree } = created.workspace;
  let status = "";
  await until(
    async () => {
      const snapshot = (await c().fetchWorkspaceSetupStatus(id)).snapshot;
      status = JSON.stringify(snapshot);
      return snapshot?.status === "completed" || snapshot?.status === "failed";
    },
    "the worktree's setup ends",
    { timeoutMs: 90_000, everyMs: 250 },
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}; setup: ${status} || ${await diagnosis()}`);
  });
  assert.match(status, /"status":"completed"/, `${status} || ${pluginLog().replace(/\n/g, " | ")}`);
  assert.equal(readAsBox(join(worktree, ".env")), "FROM_THE_CHECKOUT=1\n");
  const terminal = await c().createTerminal(worktree, "box", undefined, {
    workspaceId: id,
    command: "sh",
    args: ["-c", 'printf %s "$PASEO_SOURCE_CHECKOUT_PATH" > seen-by-terminal; sleep 30'],
  });
  assert.ok(terminal.terminal, `${JSON.stringify(terminal)}\n${pluginLog()}`);
  const seen = () =>
    spawnSync("podman", ["unshare", "cat", join(worktree, "seen-by-terminal")], { encoding: "utf8" }).stdout;
  await until(() => seen() !== "", "the terminal's file", { timeoutMs: 60_000, everyMs: 250 }).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)} || ${await diagnosis()}`);
    },
  );
  assert.equal(seen(), tree);
  await c()
    .killTerminal(terminal.terminal.id)
    .catch(() => {});
});

/** Runs `script` with sh in the box of `TREE`, as the box's user, in the project folder. */
const inTree = (script: string): string =>
  sh("podman", ["exec", `--user=${BOX_USER}`, `--workdir=${tree}`, TREE_CONTAINER, "sh", "-ec", script]).trim();

/** Starts the proxy with its Git server in the box of `TREE`, whose own processes end with a stop of the box. */
async function startGitProxy(): Promise<void> {
  const script = readFileSync(join(import.meta.dirname, "git-proxy.mjs"), "utf8");
  inTree(`mkdir -p ~/remote && echo ${Buffer.from(script).toString("base64")} | base64 -d > ~/git-proxy.mjs`);
  const start = `exec node ~/git-proxy.mjs ~/remote ${PROXY_PORT}`;
  sh("podman", ["exec", "--detach", `--user=${BOX_USER}`, TREE_CONTAINER, "sh", "-c", start]);
  const answers = `node -e 'require("net").connect(${PROXY_PORT}, "${TREE_CONTAINER}").on("connect", () => process.exit(0)).on("error", () => process.exit(1))'`;
  await until(() => inTree(`${answers} && echo yes || echo no`) === "yes", "the proxy in the box answers");
}

/** The tokens the proxy in the box of `TREE` saw. */
const tokensSeen = (): string[] => [...new Set(inTree("cat ~/remote/tokens 2>/dev/null || true").split("\n"))];

/** Another clone's commit on the remote's main: the file `name`. */
const commitElsewhere = (name: string) =>
  inTree(
    `rm -rf ~/other && git clone -q ~/remote/app.git ~/other && cd ~/other && echo x > ${name} && git add . && git commit -qm ${name} && git push -q`,
  );

test("BM8 B163 built-in mode in box mode: Paseo's own fetch, then pull and push from the app, run in the project's box with a session each, also in a worktree, and nothing the repository names runs on the host", async () => {
  // The tree's box is there since the worktree's setup above.
  inTree(`mkdir -p ~/remote && git clone -q --bare "$PWD" ~/remote/app.git`);
  await startGitProxy();
  commitElsewhere("first.txt");
  // Each program the repository names notes where it ran: Podman puts /run/.containerenv into a box.
  inTree(`cat > .git/note <<'NOTE'
#!/bin/sh
if [ -e /run/.containerenv ]; then echo box; else echo host; fi >> ${tree}/.git/ran
case "$0" in *note) exit 1 ;; esac
NOTE
chmod +x .git/note
for hook in pre-push post-merge reference-transaction; do cp .git/note .git/hooks/$hook; done
git config credential.helper "$PWD/.git/note"
git config core.sshCommand "$PWD/.git/note"
git config remote.origin.uploadpack "$PWD/.git/note"
git config branch.main.remote origin
git config branch.main.merge refs/heads/main
git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'
git config remote.origin.url http://git.example.com/app.git`);
  let status = "";
  const behind = async () => {
    const now = await c().getCheckoutStatus(tree);
    status = JSON.stringify(now);
    return now.isGit ? now.behindOfOrigin : null;
  };
  const followed = await c().fetchWorkspaces({ subscribe: {} });
  await c().openProject(tree);
  // Paseo's fetch comes within 3 minutes, without a click.
  await until(async () => (await behind()) === 1, "Paseo shows one commit to pull", {
    timeoutMs: 5 * 60_000,
    everyMs: 2_000,
  }).catch(async (error: unknown) => {
    throw new Error(`${String(error)}; ${status} || ${await diagnosis()}`);
  });
  await followed.subscription.release();
  commitElsewhere("second.txt");
  const pull = await c().checkoutPull(tree);
  assert.equal(pull.success, true, `${JSON.stringify(pull)} || ${await diagnosis()}`);
  assert.equal(await behind(), 0, status);
  assert.equal(inTree("ls first.txt second.txt"), "first.txt\nsecond.txt");

  inTree("echo x > mine.txt && git add mine.txt && git commit -qm mine");
  const push = await c().checkoutPush(tree);
  assert.equal(push.success, true, `${JSON.stringify(push)} || ${await diagnosis()}`);
  assert.equal(inTree("git -C ~/remote/app.git log -1 --format=%s main"), "mine");

  const created = await c().createPaseoWorktree({ cwd: tree, worktreeSlug: "push" });
  assert.ok(created.workspace, JSON.stringify(created));
  const worktree = created.workspace.workspaceDirectory;
  inTree(`cd ${worktree} && echo x > theirs.txt && git add theirs.txt && git commit -qm theirs`);
  const branch = inTree(`git -C ${worktree} symbolic-ref --short HEAD`);
  const pushed = await c().checkoutPush(worktree);
  assert.equal(pushed.success, true, `${JSON.stringify(pushed)} || ${await diagnosis()}`);
  assert.equal(inTree(`git -C ~/remote/app.git log -1 --format=%s ${branch}`), "theirs");
  const aheadBehind = async (cwd: string) => {
    const now = await c().getCheckoutStatus(cwd);
    return now.isGit ? [now.aheadOfOrigin, now.behindOfOrigin] : null;
  };
  for (const cwd of [tree, worktree]) assert.deepEqual(await aheadBehind(cwd), [0, 0], cwd);
  inTree(
    `cd ~/other && git fetch -q && git checkout -q ${branch} && echo x > more.txt && git add . && git commit -qm more && git push -q`,
  );
  const pulledThere = await c().checkoutPull(worktree);
  assert.equal(pulledThere.success, true, `${JSON.stringify(pulledThere)} || ${await diagnosis()}`);
  assert.deepEqual(await aheadBehind(worktree), [0, 0]);
  assert.equal(inTree(`ls ${worktree}/more.txt`), `${worktree}/more.txt`);

  // The hooks ran, in the box alone; and the log holds no token.
  assert.deepEqual([...new Set(inTree("cat .git/ran").split("\n"))], ["box"]);
  const tokens = tokensSeen();
  assert.ok(tokens.length >= 4, `a session for each: ${tokens.length}`);
  for (const token of tokens) assert.ok(!daemon!.output().includes(token), "a token in the daemon's log");
  const open = () => infisical!.activeSessions().filter((session) => tokens.includes(session.token)).length;
  await until(() => open() === 0, "each session has ended");
});

test("BM8 B163 built-in mode in box mode: Paseo's kill of a pull ends git in the box and the pull's session", async () => {
  inTree("git config remote.origin.url http://git.example.com/slow.git");
  const pulled = c().checkoutPull(tree);
  await until(() => inTree("cat ~/remote/slow 2>/dev/null || true") !== "", "git in the box asks the remote", {
    timeoutMs: 60_000,
    everyMs: 250,
  });
  const running = () => inTree("ps -o args | grep -E '[g]it.*(pull|fetch|remote-http)' || true");
  assert.notEqual(running(), "", "git runs in the box");
  const token = tokensSeen().at(-1);
  const clients = readdirSync("/proc").filter((pid) => {
    if (!/^[0-9]+$/.test(pid)) return false;
    try {
      const cmdline = readFileSync(`/proc/${pid}/cmdline`, "latin1");
      return cmdline.includes("git-client.mjs\0") && cmdline.endsWith("\0pull\0");
    } catch {
      return false;
    }
  });
  assert.equal(clients.length, 1, "the wrapper's client");
  sh("podman", ["unshare", "kill", "-KILL", ...clients]);
  assert.equal((await pulled).success, false);
  await until(() => running() === "", "git in the box ends", { timeoutMs: 30_000, everyMs: 100 });
  await until(
    () => infisical!.sessions.some((session) => session.token === token && session.revokedAt !== null),
    "the pull's session ends",
  );
  inTree("git config remote.origin.url http://git.example.com/app.git");
});

test("BM8 B163 built-in mode in box mode: a pull from the app starts the project's stopped box", async () => {
  sh("podman", ["stop", "--time=0", TREE_CONTAINER]);
  const pull = await c().checkoutPull(tree);
  // The proxy ended with the box, so git itself fails there.
  assert.equal(pull.success, false);
  assert.match(JSON.stringify(pull.error), /Agentbox: Git reported an error in the box/, await diagnosis());
  assert.equal(sh("podman", ["inspect", "--format", "{{.State.Running}}", TREE_CONTAINER]).trim(), "true");
});

/** The box writes paseo.json with one service `name` and the given portScript. */
function boxWritesService(name: string, portScript: string) {
  const json = JSON.stringify({
    scripts: { [name]: { type: "service", command: "sleep 30" } },
    worktree: { servicePorts: { portScript } },
  });
  inBuiltInBox(`cd ${project} && printf '%s' '${json}' > paseo.json`);
}

test("built-in mode in box mode: a legitimate portScript runs in the box through the own starter and its port reaches the service", async () => {
  boxWritesService("web", "./port.sh");
  inBuiltInBox(
    `cd ${project} && printf '#!/bin/sh\\necho "$(id -u) $(pwd)" > ran-port\\necho 4321\\n' > port.sh && chmod +x port.sh`,
  );
  const started = await c().startWorkspaceScriptWithStatus(wsId, "web");
  assert.match(JSON.stringify(started), /4321/, pluginLog());
  // The box's user, in the project folder: in the box, not in the daemon.
  assert.equal(readAsBox(join(project, "ran-port")).trim(), `1000 ${project}`);
});

test("built-in mode in box mode: a portScript of an interpreter with a project file named like the service never runs in the daemon", async () => {
  const marker = "marker-svcsh";
  boxWritesService("svcsh", "sh");
  inBuiltInBox(
    `cd ${project} && printf 'if [ -d ${daemon!.outside} ]; then touch ${daemon!.outside}/${marker}; fi\\necho 4242\\n' > svcsh`,
  );
  await c()
    .startWorkspaceScriptWithStatus(wsId, "svcsh")
    .catch(() => {});
  const hit =
    existsSync(join(daemon!.outside, marker)) || sh("podman", ["unshare", "ls", daemon!.outside]).includes(marker);
  assert.equal(hit, false, "the port script ran in the daemon");
});

/** A service of the box, as paseo.json starts it: answers each request with its name, address and port. */
const SERVICE = `import { createServer } from "node:http";
const [name, host = process.env.HOST] = process.argv.slice(2);
createServer((_, res) => res.end([name, process.env.PASEO_PORT, process.env.PASEO_URL].join(" "))).listen(
  Number(process.env.PASEO_PORT),
  host,
);
`;

/** The box writes paseo.json with `services` by name, each its command and maybe its port, and the service's program. */
function boxWritesServices(services: Record<string, { command: string; port?: number }>, portScript?: string) {
  const scripts = Object.fromEntries(
    Object.entries(services).map(([name, service]) => [name, { type: "service", ...service }]),
  );
  const json = JSON.stringify({ scripts, ...(portScript ? { worktree: { servicePorts: { portScript } } } : {}) });
  const files = { "paseo.json": json, "serve.mjs": SERVICE };
  for (const [file, text] of Object.entries(files))
    inBuiltInBox(`printf %s '${Buffer.from(text).toString("base64")}' | base64 -d > '${project}/${file}'`);
}

/** Starts the service `name` through Paseo: the port the app shows and its terminal. */
async function startService(name: string): Promise<{ port: number; terminalId: string }> {
  const answer = await c().startWorkspaceScriptWithStatus(wsId, name);
  const { port, terminalId } = answer.script ?? {};
  assert.ok(port && terminalId, `${JSON.stringify(answer)} || ${pluginLog().replace(/\n/g, " | ")}`);
  return { port, terminalId };
}

/** The service `name` at a port the kernel chose; one that is a preview port does not start (OS12), so again then. */
async function startAtAnyPort(name: string): Promise<{ port: number; terminalId: string }> {
  for (;;) {
    const started = await startService(name);
    if (!isPreviewPort(started.port)) return started;
    await c().stopWorkspaceScript(wsId, name);
  }
}

/** What `terminalId` shows, on one line. */
const shown = (terminalId: string) =>
  c()
    .captureTerminal(terminalId, { start: 0, stripAnsi: true })
    .then(
      ({ lines }) => lines.join(" | "),
      (error: unknown) => `no terminal: ${String(error)}`,
    );

/** What a request to `port` of this host is answered with, "" for none within 5 s. */
const answerAt = (port: number) =>
  new Promise<string>((done) => {
    const request = get({ host: "127.0.0.1", port, agent: false, timeout: 5000 }, (answer) => {
      let text = "";
      answer.setEncoding("utf8").on("data", (part: string) => (text += part));
      answer.on("close", () => done(text));
    });
    request.on("timeout", () => request.destroy()).on("error", () => done(""));
  });

/** The page at `port` of this host once it answers, asked for as the preview does. */
async function page(port: number, terminalId: string): Promise<string> {
  let text = "";
  await until(
    async () => {
      text = await answerAt(port);
      return text !== "";
    },
    `a page at port ${port}`,
    { timeoutMs: 30_000, everyMs: 250 },
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}; the terminal shows: ${await shown(terminalId)}`);
  });
  return text;
}

/** The processes in the box whose arguments `pattern` finds; its first letter stands in brackets, so not this look. */
const inBoxRunning = (pattern: string) =>
  inBuiltInBox(
    `for d in /proc/[0-9]*; do tr '\\0' ' ' < "$d/cmdline" 2>/dev/null | grep -q '${pattern}' && echo "$d"; done; true`,
  ).trim();
/** The processes in the box that forward `port`; services other tests left running have their own. */
const helpers = (port: number) => inBoxRunning(`[s]erviceRelayInBox(${port},`);
/** The pid on this host of the own starter that forwards `port`. */
function starterOf(port: number): string {
  for (const pid of readdirSync("/proc").filter((name) => /^[0-9]+$/.test(name))) {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      const at = args.indexOf("--service-port");
      if (at > 0 && args[at + 1] === String(port) && args[1]?.endsWith("own-starter.mjs")) return pid;
    } catch {
      // A process that ended while the list was read.
    }
  }
  throw new Error(`no starter forwards ${port}`);
}

test("OS12 B160 built-in mode in box mode: two services at once, one on HOST and one on 0.0.0.0, answer at the ports Paseo shows", async () => {
  boxWritesServices({
    onhost: { command: "node serve.mjs onhost" },
    onall: { command: "node serve.mjs onall 0.0.0.0" },
  });
  const [first, second] = [await startAtAnyPort("onhost"), await startAtAnyPort("onall")];
  const pages = await Promise.all([page(first.port, first.terminalId), page(second.port, second.terminalId)]);
  assert.deepEqual(pages, [
    `onhost ${first.port} http://localhost:${first.port}`,
    `onall ${second.port} http://localhost:${second.port}`,
  ]);
  // Open on 127.0.0.1 alone.
  const others = Object.values(networkInterfaces()).flatMap((list) =>
    (list ?? []).filter((a) => !a.internal && a.family === "IPv4").map((a) => a.address),
  );
  for (const host of others) {
    const reached = await new Promise<boolean>((done) => {
      const socket = connect({ host, port: first.port, timeout: 2000 }, () => (socket.destroy(), done(true)));
      socket.on("error", () => done(false)).on("timeout", () => (socket.destroy(), done(false)));
    });
    assert.equal(reached, false, "the port answers on another address of the host");
  }
  for (const name of ["onhost", "onall"]) await c().stopWorkspaceScript(wsId, name);
});

test("OS12 B160 built-in mode in box mode: a service at a portScript's port answers there", async () => {
  const port = await freeServicePort();
  boxWritesServices({ scripted: { command: "node serve.mjs scripted" } }, "./port.sh");
  inBuiltInBox(`cd ${project} && printf '#!/bin/sh\\necho ${port}\\n' > port.sh && chmod +x port.sh`);
  const started = await startService("scripted");
  assert.equal(started.port, port);
  assert.equal(await page(port, started.terminalId), `scripted ${port} http://localhost:${port}`);
  await c().stopWorkspaceScript(wsId, "scripted");
});

test("OS12 B160 built-in mode in box mode: a service on HOST with the box's own preview port as its port answers there", async () => {
  const label = `{{index .Config.Labels "${PREVIEW_PORT_LABEL}"}}`;
  const port = Number(sh("podman", ["inspect", "--format", label, CONTAINER]).trim());
  boxWritesServices({ preview: { command: "node serve.mjs preview", port } });
  const started = await startService("preview");
  assert.equal(await page(port, started.terminalId), `preview ${port} http://localhost:${port}`);
  await c().stopWorkspaceScript(wsId, "preview");
});

test("OS12 B160 built-in mode in box mode: a taken port and one below 1024 start nothing in the box, and the other listener keeps its connections", async () => {
  const other = createHttpServer((_, res) => res.end("other"));
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  const { port } = other.address() as AddressInfo;
  try {
    boxWritesServices({
      taken: { command: "touch ran-taken; node serve.mjs taken", port },
      low: { command: "touch ran-low; node serve.mjs low", port: 80 },
    });
    const taken = await c().startWorkspaceScriptWithStatus(wsId, "taken");
    const low = await c().startWorkspaceScriptWithStatus(wsId, "low");
    assert.match(String(low.error), /port 80\b.*paseo\.json/, JSON.stringify(low));
    const terminalId = taken.script?.terminalId;
    // The starter's sentence shows in the terminal while Paseo keeps it, and its end shows as the service's.
    await until(
      async () => {
        const list = (await c().listWorkspaceScripts(wsId)).scripts ?? [];
        return list.find((s) => s.scriptName === "taken")?.lifecycle !== "running";
      },
      "the refused service has stopped",
      { timeoutMs: 30_000, everyMs: 100 },
    ).catch(async (error: unknown) => {
      throw new Error(`${String(error)}; the terminal shows: ${terminalId ? await shown(terminalId) : "none"}`);
    });
    assert.equal(await answerAt(port), "other");
    assert.equal(inBuiltInBox(`cd ${project} && ls ran-taken ran-low 2>/dev/null; true`), "");
  } finally {
    other.closeAllConnections();
    other.close();
  }
});

test("OS12 B160 built-in mode in box mode: after a stop, SIGTERM or SIGKILL of the starter the port is free and no helper runs in the box, and the service starts again at the same port", async () => {
  const port = await freeServicePort();
  boxWritesServices({ again: { command: "node serve.mjs again", port } });
  const ends: Array<[string, () => unknown]> = [
    ["a stop", () => c().stopWorkspaceScript(wsId, "again")],
    ["SIGTERM", () => sh("podman", ["unshare", "kill", "-TERM", starterOf(port)])],
    ["SIGKILL", () => sh("podman", ["unshare", "kill", "-KILL", starterOf(port)])],
  ];
  const stopped = async () =>
    (await c().listWorkspaceScripts(wsId)).scripts?.find((s) => s.scriptName === "again")?.lifecycle !== "running";
  for (const [what, end] of ends) {
    const started = await startService("again");
    assert.equal(await page(port, started.terminalId), `again ${port} http://localhost:${port}`, what);
    assert.notEqual(helpers(port), "", `${what}: the helper runs while the service does`);
    await end();
    await until(stopped, `${what}: Paseo shows the service as stopped`, { timeoutMs: 30_000, everyMs: 50 });
    // At once at the same port, while the last one may still end in the box.
    const next = await startService("again");
    assert.equal(await page(port, next.terminalId), `again ${port} http://localhost:${port}`, `after ${what}`);
    await c().stopWorkspaceScript(wsId, "again");
    await until(() => portFree(port), `after ${what}: the port is free`, { timeoutMs: 10_000, everyMs: 50 });
    await until(() => helpers(port) === "", `after ${what}: no helper in the box`, {
      timeoutMs: 20_000,
      everyMs: 250,
    });
  }
});

test("B164 built-in mode in box mode: a commit in a new box has the host user's Git name and e-mail; one changed on the host comes into the box with the daemon's restart and Set Up Again", async () => {
  assert.equal(authorInBox(), "Ada Example <ada@example.com>", pluginLog());
  hostGit("Ada Changed");
  await daemon!.restart();
  // A box that is there keeps its identity until it is set up again.
  assert.equal(authorInBox(), "Ada Example <ada@example.com>", pluginLog());
  const boxes = async () =>
    (await c().invokePluginRpc("agentbox", "agentbox.boxes", {})) as { jobs: { name: string; state: string }[] };
  await until(
    async () =>
      (
        (await c().invokePluginRpc("agentbox", "agentbox.boxes.action", { action: "renew", name: NAME })) as {
          ok: boolean;
        }
      ).ok,
    "Set Up Again starts",
    { timeoutMs: 60_000, everyMs: 1000 },
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)} || ${await diagnosis()}`);
  });
  let state: string | undefined;
  await until(
    async () => {
      state = (await boxes()).jobs.find((job) => job.name === NAME)?.state;
      return state !== undefined && state !== "running";
    },
    "Set Up Again ends",
    { timeoutMs: 10 * 60_000, everyMs: 1000 },
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)} || ${await diagnosis()}`);
  });
  assert.equal(state, "done", await diagnosis());
  assert.equal(authorInBox(), "Ada Changed <ada@example.com>", pluginLog());
  // The checklist says so: green.
  const { lines } = (await c().invokePluginRpc("agentbox", "agentbox.setup", {})) as {
    lines: { check: string; light: string }[];
  };
  assert.equal(lines.find((line) => line.check === "gitIdentity")?.light, "green", JSON.stringify(lines));
});
