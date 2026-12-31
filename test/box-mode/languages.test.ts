// B53 with a real rootless Podman: the languages' own Containerfile builds, here with TypeScript alone; the
// label it leaves stands in Podman's list of images and goes where the last stage of an own Containerfile goes, so the
// image line names what is missing; in a box made by the plugin, under its seccomp profile, the language server answers
// and Claude Code's settings and plugin for it are root's, the settings beside the admin's and the box's own; and the
// images of the languages go once no box uses them. Podman runs on a storage of this test's own, as in
// image-build.test.ts, with a small stand-in for the plugin's Containerfile. The admin's settings name an enforcement kit
// of their own, so the build loads nothing from github.com: only Debian's packages and npm's. Not seen here: the other
// four languages, the kit, Claude Code itself. Fails, never skips, without Podman. Not part of `npm test`:
// `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoxCommand } from "../../server/box-command";
import { BOX_IMAGE, BoxImage } from "../../server/box-image";
import { boxStateFolder, BuiltInBoxes } from "../../server/built-in-boxes";
import { DataFolder } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import { OwnFiles } from "../../server/own-files";
import { BOX_USER, containerName, podmanOwnBuildArgv } from "../../server/podman-boxes";
import type { BoxLanguage } from "../../shared/box-languages";
import { NO_UNIT } from "../box-fixtures";
import { tempDir } from "../temp-dir";
import { BOX_IMAGE_BASE, sh, testPreviewPort } from "./daemon";

const NAME = `b313-${process.pid}`;
const LIMIT_MS = 10 * 60_000;
const SETTINGS = "/etc/claude-code/managed-settings.d";
const FOLDER = "/usr/local/share/paseo-agentbox";
const FIRST = "ARG BOX_IMAGE\nFROM ${BOX_IMAGE}\n";

/** Asks the TypeScript server over stdio where `greet` in main.ts comes from, again until it knows or its time is up. */
const ASK = `
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const uri = pathToFileURL(root + "/main.ts").href;
const text = readFileSync("main.ts", "utf8");
const server = spawn("typescript-language-server", ["--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
server.on("error", (error) => { console.error(error); process.exit(1); });
server.on("exit", (code) => { console.error("the server ended", code); process.exit(1); });
let id = 0;
let read = Buffer.alloc(0);
const open = new Map();
const send = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  server.stdin.write("Content-Length: " + body.length + "\\r\\n\\r\\n");
  server.stdin.write(body);
};
const ask = (method, params) => new Promise((resolve) => { open.set(++id, resolve); send({ id, method, params }); });
server.stdout.on("data", (chunk) => {
  read = Buffer.concat([read, chunk]);
  for (;;) {
    const end = read.indexOf("\\r\\n\\r\\n");
    if (end < 0) return;
    const length = Number(/Content-Length: *(\\d+)/i.exec(read.subarray(0, end).toString())[1]);
    if (read.length < end + 4 + length) return;
    const message = JSON.parse(read.subarray(end + 4, end + 4 + length).toString());
    read = read.subarray(end + 4 + length);
    if (message.method !== undefined && message.id !== undefined) send({ id: message.id, result: null });
    else if (message.id !== undefined) { open.get(message.id)?.(message); open.delete(message.id); }
  }
});
const rootUri = pathToFileURL(root).href;
await ask("initialize", { processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: "p" }], capabilities: {} });
send({ method: "initialized", params: {} });
send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "typescript", version: 1, text } } });
const line = text.split("\\n").findIndex((one) => one.startsWith("console.log"));
const position = { line, character: "console.log(".length };
const until = Date.now() + 60_000;
for (;;) {
  const { result } = await ask("textDocument/definition", { textDocument: { uri }, position });
  const found = [result ?? []].flat().map((place) => place.uri ?? place.targetUri);
  if (found.some((place) => place.endsWith("/greet.ts"))) { console.log("ANSWER " + process.getuid()); process.exit(0); }
  if (Date.now() > until) { console.error("no answer", JSON.stringify(result)); process.exit(1); }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
`;

let base = "";
let podman = "";

before(() => {
  base = tempDir("b313-");
  const bin = join(base, "bin");
  mkdirSync(bin);
  podman = join(bin, "podman");
  const standIn = join(base, "Containerfile");
  writeFileSync(
    standIn,
    `FROM ${BOX_IMAGE_BASE}\nRUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*\nRUN mkdir -p /home/node/.claude/projects && chown -R 1000:1000 /home/node\nUSER 1000:1000\nWORKDIR /home/node\nCMD ["sleep", "infinity"]\n`,
  );
  // The plugin's own calls, on the storage here; only the Containerfile of the plugin's image is the stand-in's.
  writeFileSync(
    podman,
    `#!/bin/sh
for a do
  shift
  case "$a" in --file=*/box-image/Containerfile) a="--file=${standIn}" ;; --pull=newer) a="--pull=missing" ;; esac
  set -- "$@" "$a"
done
exec /usr/bin/podman --root "${join(base, "storage")}" --runroot "${join(base, "run")}" "$@"
`,
    { mode: 0o755 },
  );
});

after(() => {
  if (podman !== "") spawnSync(podman, ["rm", "--force", "--time=0", "--ignore", containerName(NAME)]);
  if (base !== "") spawnSync("podman", ["unshare", "rm", "-rf", base]);
});

test("B53 with a real Podman: the languages' image builds, its server answers in a box of the plugin's, the label says what an own Containerfile's last stage lacks, and the old images go with their last box", async () => {
  const [home, etc, project] = ["home", "etc", join("code", NAME)].map((folder) => join(base, folder)) as [
    string,
    string,
    string,
  ];
  for (const folder of [home, etc, project]) mkdirSync(folder, { recursive: true, mode: 0o755 });
  const containerfile = join(etc, "Containerfile");
  const claude = join(etc, "managed-settings.json");
  const saysOwn = (text: string) => writeFileSync(containerfile, text, { mode: 0o644 });
  saysOwn(`${FIRST}USER 0:0\nRUN echo own > /own\nUSER 1000:1000\n`);
  // A kit of the admin's own, so the build brings none.
  writeFileSync(claude, '{"enabledPlugins":{"lsp-enforcement-kit@admin":false}}', { mode: 0o644 });
  const rules = join(etc, "rules");
  mkdirSync(join(rules, NAME), { recursive: true, mode: 0o755 });
  writeFileSync(join(rules, NAME, "managed-settings.json"), "{}", { mode: 0o644 });
  writeFileSync(join(project, "ask.mjs"), ASK);
  writeFileSync(join(project, "greet.ts"), "export function greet(name: string): string {\n  return name;\n}\n");
  writeFileSync(join(project, "main.ts"), 'import { greet } from "./greet";\n\nconsole.log(greet("box"));\n');

  const daemonEnv: NodeJS.ProcessEnv = {
    PATH: `${join(base, "bin")}:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    HOME: home,
    PASEO_HOME: join(base, "paseo"),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    AGENTBOX_BOX_CONTAINERFILE: containerfile,
    AGENTBOX_BOX_CLAUDE_SETTINGS: claude,
    AGENTBOX_BOX_PROJECT_RULES: rules,
  };
  const profile = hostProfile(daemonEnv);
  const command = new BoxCommand({ daemonEnv, profile, lifetime: new Lifetime(), cgroup: async () => NO_UNIT });
  const data = new DataFolder(join(base, "data"), { land: (write) => write() });
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  const said = () => logs.join("\n");
  const own = new OwnFiles({ command, daemonEnv, profile, dataDir: data.dir });
  let chosen: readonly BoxLanguage[] = ["typescript"];
  const image = new BoxImage({ command, data, log, own, languages: async () => chosen });
  const boxes = new BuiltInBoxes({ command, data, image, daemonEnv, profile, caFile: async () => null, log, own });
  const build = async () => {
    assert.deepEqual(image.build(), { ok: true });
    await image.settled();
    assert.equal(image.job()?.state, "done", said());
  };
  const idOf = (name: string) => sh(podman, ["image", "inspect", "--format", "{{.Id}}", name]).trim();
  const there = (id: string) => spawnSync(podman, ["image", "exists", id]).status === 0;
  const inBox = (...argv: string[]) => {
    const run = spawnSync(
      podman,
      ["exec", `--user=${BOX_USER}`, `--workdir=${project}`, containerName(NAME), ...argv],
      {
        encoding: "utf8",
        timeout: 120_000,
      },
    );
    return { code: run.status, out: `${run.stdout}${run.stderr}` };
  };

  await build();
  const first = await image.target();
  assert.ok(first.ok);
  assert.deepEqual(
    first.layers.map(({ kind }) => kind),
    ["languages", "own"],
  );
  const languages = first.layers[0]!.image;
  const line = await image.read();
  assert.deepEqual([line?.present, "languagesMissing" in line!], [true, false], JSON.stringify(line));
  const [languagesId, firstId] = [idOf(languages), idOf(first.image)];

  const state = boxStateFolder(data, NAME);
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "box.json"), JSON.stringify({ port: await testPreviewPort(), project, worktrees: null }));
  const made = await boxes.create(NAME, NAME, async () => [{ id: NAME, rootPath: project }], LIMIT_MS);
  assert.equal(made.kind, "done", `${JSON.stringify(made)}\n${said()}`);
  const answer = inBox("node", "ask.mjs");
  assert.deepEqual([answer.code, answer.out.includes("ANSWER 1000")], [0, true], answer.out);

  // The image's file beside the two that are mounted: root's, and the box's user can change none and add none.
  const files = inBox("sh", "-c", `ls ${SETTINGS} && stat -c %u:%a ${SETTINGS} ${SETTINGS}/10-agentbox-languages.json`);
  assert.equal(files.out, `10-agentbox-languages.json\n50-${NAME}.json\n0:755\n0:644\n`);
  const json = (path: string) => JSON.parse(inBox("cat", path).out) as Record<string, unknown>;
  // Our plugin and its marketplace, also beside a kit of the admin's; that one gets the official name to go by.
  assert.deepEqual(json(`${SETTINGS}/10-agentbox-languages.json`), {
    extraKnownMarketplaces: {
      "paseo-agentbox": { source: { source: "directory", path: `${FOLDER}/marketplace` }, autoUpdate: false },
    },
    enabledPlugins: { "typescript-lsp@paseo-agentbox": true },
    env: { LSP_KIT_MANAGED_DIR: `${FOLDER}/kit-view` },
  });
  assert.deepEqual(json(`${FOLDER}/kit-view/managed-settings.json`), {
    enabledPlugins: { "typescript-lsp@claude-plugins-official": true },
  });
  const plugin = `${FOLDER}/marketplace/typescript-lsp/.claude-plugin/plugin.json`;
  assert.equal(json(plugin).name, "typescript-lsp");
  const theirs = inBox("find", FOLDER, "(", "!", "-uid", "0", "-o", "-perm", "/022", ")", "-print");
  assert.deepEqual(theirs, { code: 0, out: "" }, "all of it is root's alone to change");
  for (const change of [
    `echo x > ${SETTINGS}/10-agentbox-languages.json`,
    `rm -f ${SETTINGS}/10-agentbox-languages.json`,
    `touch ${SETTINGS}/99-mine.json`,
    `echo x > ${plugin}`,
    `mkdir ${FOLDER}/marketplace/typescript-lsp/hooks`,
    `echo x > ${FOLDER}/marketplace/.claude-plugin/marketplace.json`,
    `echo x > ${FOLDER}/kit-view/managed-settings.json`,
    `touch ${FOLDER}/kit-view/mine`,
    `mv ${FOLDER} ${FOLDER}-gone`,
  ])
    assert.notEqual(inBox("sh", "-c", change).code, 0, change);

  // Only the last layer again, by the plugin's own call on the image with the languages that is there.
  for (const [what, text, missing] of [
    ["on another base", `${FIRST}RUN true\nFROM ${BOX_IMAGE_BASE}\nRUN true\n`, ["typescript"]],
    [
      "with files of another stage",
      `${FIRST}FROM ${BOX_IMAGE_BASE} AS tools\nRUN echo tool > /tool\nFROM \${BOX_IMAGE}\nCOPY --from=tools /tool /tool\n`,
      undefined,
    ],
    ["over a named stage", `${FIRST}FROM \${BOX_IMAGE} AS tools\nRUN true\nFROM tools\nRUN true\n`, undefined],
  ] as const) {
    saysOwn(text);
    const target = await image.target();
    assert.ok(target.ok);
    const layer = target.layers.at(-1)!;
    assert.deepEqual([layer.kind, layer.base], ["own", languages]);
    const folder = join(base, "own", what.replaceAll(" ", "-"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "Containerfile"), text);
    const run = await command.podman(podmanOwnBuildArgv(folder, layer.image, layer.base), {
      timeoutMs: LIMIT_MS,
      maxBytes: 64 * 1024,
      whenOver: "tail",
      stderr: true,
    });
    assert.ok(run.ok && run.code === 0, `${what}: ${JSON.stringify(run)}`);
    const now = await image.read();
    assert.deepEqual([now?.present, now?.languagesMissing], [true, missing], what);
  }

  // No language any more: the box's image stays with the one it is built on until the box has the new one.
  chosen = [];
  saysOwn(`${FIRST}RUN true\n`);
  await build();
  assert.ok(there(firstId), "the box still runs from it");
  const renewed = await boxes.renew(NAME, LIMIT_MS, "there");
  assert.equal(renewed.kind, "done", `${JSON.stringify(renewed)}\n${said()}`);
  await image.settled();
  // Once more for one Podman kept as the one built on it went after it.
  image.tidy();
  await image.settled();
  assert.deepEqual([there(firstId), there(languagesId), there(BOX_IMAGE)], [false, false, true], said());
  assert.deepEqual(
    logs.filter((one) => one.includes("could not be removed")),
    [],
  );
  assert.equal(inBox("sh", "-c", `test ! -e ${SETTINGS}/10-agentbox-languages.json`).code, 0);
});
