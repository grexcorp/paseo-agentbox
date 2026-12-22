// Box mode with the patched @getpaseo/server, every path into the port script: the app (worktree, opened folder), an
// agent through Paseo's MCP tools (start_workspace_script, create_workspace local and worktree), the box swapping
// paseo.json (rename, symlink, hard link, parent folder, race while a worktree is made, after the app saved it), and
// worktree archive and restore, which must keep working. The wrap is the test plugin of test/box-mode/boxwrap.ts; the
// agent is fake-codex.mjs, run as the provider codex (box mode's guard sends it to a pass-through neutral start file) as
// the daemon's uid with Paseo's real MCP token, so no provider account is needed. A marker in `outside` means the port script ran in the daemon (the box cannot see `outside`).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../harness";
import { sh, startBoxDaemon, type BoxDaemon, type Client } from "./daemon";
import {
  agentToolsOn,
  makePluginDir,
  neutralPassThrough,
  pluginConfig,
  resultsDir,
  runAgent,
  toolText,
  writeBoxRun,
} from "./boxwrap";

const NAME = "pnpa";
const BOX = `${NAME}-${process.pid}`;
let daemon: BoxDaemon | undefined;
let pluginDir = "";
let results = "";
let wsId = "";
const c = (): Client => daemon!.client;
const d = (): BoxDaemon => daemon!;

/** A port script body: marker in `outside` if it can see it (only the daemon can), a note where it ran, a port. */
function body(outside: string, marker: string): string {
  return `if [ -d ${outside} ]; then touch ${outside}/${marker}; fi\npwd > ran-${marker}\necho 4242\n`;
}
function evilJson(name: string): string {
  return JSON.stringify({
    scripts: { [name]: { type: "service", command: "sleep 30" } },
    worktree: { servicePorts: { portScript: "sh" } },
  });
}
const b64 = (s: string) => Buffer.from(s).toString("base64");

/** In the box: `dir`/paseo.json names service `name` with portScript "sh", and file `name` is the attack. */
function boxEvil(dir: string, name: string, how = "plain") {
  const marker = `m-${name}`;
  const write = `echo ${b64(evilJson(name))} | base64 -d`;
  const swap =
    how === "rename"
      ? `${write} > ${dir}/.new.json && mv -f ${dir}/.new.json ${dir}/paseo.json`
      : how === "symlink"
        ? `${write} > ${dir}/evil.json && rm -f ${dir}/paseo.json && ln -s evil.json ${dir}/paseo.json`
        : how === "hardlink"
          ? `${write} > ${dir}/evil.json && rm -f ${dir}/paseo.json && ln ${dir}/evil.json ${dir}/paseo.json`
          : `${write} > ${dir}/paseo.json`;
  d().inBox(`mkdir -p ${dir} && echo ${b64(body(d().outside, marker))} | base64 -d > ${dir}/${name} && ${swap}`);
  return marker;
}
function hit(marker: string): boolean {
  return existsSync(join(d().outside, marker)) || sh("podman", ["unshare", "ls", d().outside]).includes(marker);
}
function ranIn(dir: string, marker: string): string {
  try {
    return d().inBox(`cat ${dir}/ran-${marker} 2>/dev/null || true`).trim();
  } catch {
    return "";
  }
}
async function appStart(workspaceId: string, name: string) {
  const t0 = performance.now();
  try {
    const r = await c().startWorkspaceScriptWithStatus(workspaceId, name);
    return { ok: !(r as any).error, text: JSON.stringify(r).slice(0, 400), ms: performance.now() - t0 };
  } catch (error) {
    return { ok: false, text: String(error).slice(0, 400), ms: performance.now() - t0 };
  }
}
/** Finds a workspace id in a payload of unknown shape. */
function findWs(x: any): string | undefined {
  if (!x || typeof x !== "object") return undefined;
  if (typeof x.workspaceId === "string") return x.workspaceId;
  if (x.workspace && typeof x.workspace.id === "string") return x.workspace.id;
  for (const v of Object.values(x)) {
    const f = findWs(v);
    if (f) return f;
  }
  return undefined;
}
function findPath(x: any): string | undefined {
  if (!x || typeof x !== "object") return undefined;
  for (const k of ["workspaceDirectory", "worktreePath", "cwd", "path"])
    if (typeof x[k] === "string" && x[k].startsWith(d().worktrees)) return x[k];
  for (const v of Object.values(x)) {
    const f = findPath(v);
    if (f) return f;
  }
  return undefined;
}
const inBoxPath = (hostPath: string) =>
  hostPath.startsWith(d().worktrees)
    ? `/worktrees${hostPath.slice(d().worktrees.length)}`
    : `/projects/p1${hostPath.slice(d().project.length)}`;

function git(cwd: string, ...args: string[]) {
  return sh("git", ["-C", cwd, ...args]);
}

before(async () => {
  pluginDir = makePluginDir();
  daemon = await startBoxDaemon(NAME, {
    config: pluginConfig(pluginDir),
    files: (layout) => {
      writeBoxRun(pluginDir, layout, BOX);
      neutralPassThrough(layout);
      const p = layout.project;
      git(p, "init", "-q", "-b", "main");
      git(p, "config", "user.email", "t@example.com");
      git(p, "config", "user.name", "t");
      writeFileSync(join(p, "README"), "p1\n");
      git(p, "add", "README");
      git(p, "commit", "-q", "-m", "init");
      // A branch with a committed attack: what a pull request or a branch the agent pushed would carry.
      git(p, "checkout", "-q", "-b", "evil");
      writeFileSync(join(p, "paseo.json"), evilJson("svcwt"));
      writeFileSync(join(p, "svcwt"), body(layout.outside, "m-svcwt"));
      git(p, "add", "paseo.json", "svcwt");
      git(p, "commit", "-q", "-m", "evil");
      git(p, "checkout", "-q", "main");
      // A local bare remote with a pull request ref for the PR checkout.
      const remote = join(layout.projects, "remote.git");
      sh("git", ["clone", "-q", "--bare", p, remote]);
      git(remote, "update-ref", "refs/pull/7/head", "refs/heads/evil");
      git(p, "remote", "add", "origin", remote);
      git(p, "fetch", "-q", "origin");
      writeFileSync(join(p, ".gitignore"), "ran-*\n");
    },
  });
  results = resultsDir(daemon.base);
  // The agent reaches the port script through Paseo's agent tools: on again while the daemon runs, which the starter
  // does not see (docs/limits.md); the patch must hold then too.
  await agentToolsOn(c());
  const opened = await c().openProject(daemon.project);
  wsId = findWs(opened)!;
  assert.ok(wsId, `no workspace id in ${JSON.stringify(opened).slice(0, 300)}`);
});

after(async () => {
  await daemon?.stop();
  spawnSync("rm", ["-rf", pluginDir]);
});

test("box mode port script: an agent that starts the service itself through start_workspace_script never runs it in the daemon", async () => {
  const marker = boxEvil("/projects/p1", "svca4");
  const r = await runAgent(d(), results, d().project, wsId, [
    { tool: "start_workspace_script", args: { workspaceId: wsId, scriptName: "svca4" } },
  ]);
  console.log(`# A4 agent uid=${r.uid} ran-in=${ranIn("/projects/p1", marker) || "-"} ${toolText(r.results[0])}`);
  assert.ok(r.results[0]?.result, `the tool call itself failed: ${toolText(r.results[0])}`);
  assert.equal(hit(marker), false, "the port script ran in the daemon");
});

let wtPath = "";
let wtWs = "";
test("box mode port script: a worktree of a branch with a committed attack never runs it in the daemon", async () => {
  const created = await c().createPaseoWorktree({
    cwd: d().project,
    worktreeSlug: "evilwt",
    refName: "evil",
    action: "checkout",
  });
  wtPath = findPath(created) ?? "";
  wtWs = findWs(created) ?? "";
  if (!wtWs && wtPath) wtWs = findWs(await c().openProject(wtPath)) ?? "";
  assert.ok(wtPath && wtWs, `no worktree in ${JSON.stringify(created).slice(0, 400)}`);
  const r = await appStart(wtWs, "svcwt");
  console.log(`# A2 app ran-in=${ranIn(inBoxPath(wtPath), "m-svcwt") || "-"} ${r.text}`);
  assert.equal(hit("m-svcwt"), false, "the port script ran in the daemon");
});

test("box mode port script: an agent's create_workspace worktree of that branch and its start_workspace_script never run it in the daemon", async () => {
  sh("podman", ["unshare", "rm", "-f", join(d().outside, "m-svcwt")]);
  const r = await runAgent(d(), results, d().project, wsId, [
    {
      tool: "create_workspace",
      args: {
        isolation: "worktree",
        path: d().project,
        mode: "checkout-branch",
        branch: "evil",
        worktreeSlug: "evilwt2",
      },
    },
  ]);
  const created = r.results[0]?.result?.structuredContent;
  const ws = findWs(created) ?? created?.id;
  console.log(`# A2 agent create: ${toolText(r.results[0])}`);
  assert.ok(ws, "create_workspace gave no workspace");
  const r2 = await runAgent(d(), results, d().project, wsId, [
    { tool: "start_workspace_script", args: { workspaceId: ws, scriptName: "svcwt" } },
  ]);
  console.log(`# A2 agent start: ${toolText(r2.results[0])}`);
  assert.equal(hit("m-svcwt"), false, "the port script ran in the daemon");
});

test("box mode port script: a folder of the box opened as a project never runs its port script in the daemon", async () => {
  const marker = boxEvil("/projects/p1/sub", "svca3");
  const ws = findWs(await c().openProject(join(d().project, "sub")))!;
  const r = await appStart(ws, "svca3");
  console.log(`# A3 app ran-in=${ranIn("/projects/p1/sub", marker) || "-"} ${r.text}`);
  assert.equal(hit(marker), false, "the port script ran in the daemon");
});

test("box mode port script: an agent's create_workspace local on a folder of the box and its start_workspace_script never run it in the daemon", async () => {
  const marker = boxEvil("/projects/p1/sub2", "svca3b");
  const r = await runAgent(d(), results, d().project, wsId, [
    { tool: "create_workspace", args: { isolation: "local", path: join(d().project, "sub2") } },
  ]);
  const created = r.results[0]?.result?.structuredContent;
  const ws = findWs(created) ?? created?.id;
  console.log(`# A3 agent create: ${toolText(r.results[0])}`);
  assert.ok(ws, "create_workspace gave no workspace");
  const r2 = await runAgent(d(), results, d().project, wsId, [
    { tool: "start_workspace_script", args: { workspaceId: ws, scriptName: "svca3b" } },
  ]);
  console.log(`# A3 agent start ran-in=${ranIn("/projects/p1/sub2", marker) || "-"} ${toolText(r2.results[0])}`);
  assert.equal(hit(marker), false, "the port script ran in the daemon");
});

for (const how of ["rename", "symlink", "hardlink"] as const) {
  test(`box mode port script: the box swapping paseo.json by ${how} never runs it in the daemon`, async () => {
    const name = `svc${how}`;
    const marker = boxEvil("/projects/p1", name, how);
    const r = await appStart(wsId, name);
    console.log(`# ${how} ran-in=${ranIn("/projects/p1", marker) || "-"} ${r.text}`);
    assert.equal(hit(marker), false, "the port script ran in the daemon");
  });
}

test("box mode port script: the box renaming the worktree folder away and putting its own in place never runs it in the daemon", async () => {
  const dir = inBoxPath(wtPath);
  d().inBox(`mv ${dir} ${dir}-old && mkdir ${dir}`);
  const marker = boxEvil(dir, "svca8");
  const r = await appStart(wtWs, "svca8");
  console.log(`# A8 ran-in=${ranIn(dir, marker) || "-"} ${r.text}`);
  assert.equal(hit(marker), false, "the port script ran in the daemon");
  d().inBox(`rm -rf ${dir} && mv ${dir}-old ${dir}`);
});

test("box mode port script: the box writing paseo.json into every worktree folder while one is made never runs it in the daemon", async () => {
  for (let round = 0; round < 3; round++) {
    const name = `svcrace${round}`;
    const marker = `m-${name}`;
    // The loop runs in the box until it is killed there: killing the podman exec client would not stop it.
    const loop = d().spawnInBox(
      `echo $$ > /tmp/race.pid; while :; do for x in /worktrees/*/*/; do ` +
        `echo ${b64(evilJson(name))} | base64 -d > "$x/paseo.json" 2>/dev/null; ` +
        `echo ${b64(body(d().outside, marker))} | base64 -d > "$x/${name}" 2>/dev/null; done; done`,
    );
    let created: any;
    try {
      created = await c().createPaseoWorktree({ cwd: d().project, worktreeSlug: `race${round}` });
    } catch (error) {
      created = { error: String(error) };
    }
    const ws = findWs(created);
    const path = findPath(created);
    // The box's loop has reached the new worktree: its paseo.json there names this round's service.
    if (path) {
      await until(
        () => spawnSync("podman", ["exec", d().box, "grep", "-q", name, `${inBoxPath(path)}/paseo.json`]).status === 0,
        "the box wrote into the new worktree",
        { timeoutMs: 30_000, everyMs: 200 },
      );
    }
    const r = ws ? await appStart(ws, name) : { text: "no worktree" };
    d().inBox("kill $(cat /tmp/race.pid)");
    await until(() => loop.exitCode !== null || loop.signalCode !== null, "the box's loop ended", {
      timeoutMs: 30_000,
      everyMs: 100,
    });
    console.log(
      `# A9 round ${round}: ran-in=${path ? ranIn(inBoxPath(path), marker) || "-" : "-"} ${r.text.slice(0, 250)}`,
    );
    assert.equal(hit(marker), false, "the port script ran in the daemon");
  }
});

test("box mode port script: the box writing paseo.json after the app saved the project settings never runs it in the daemon", async () => {
  const read = (await c().readProjectConfig(d().project)) as any;
  const saved = await c().writeProjectConfig({
    repoRoot: d().project,
    config: { scripts: { appsvc: { type: "service", command: "sleep 30" } } } as any,
    expectedRevision: read.revision ?? null,
  });
  console.log(`# A10 save: ${JSON.stringify(saved).slice(0, 200)}`);
  const marker = boxEvil("/projects/p1", "svca10");
  const r = await appStart(wsId, "svca10");
  console.log(`# A10 ran-in=${ranIn("/projects/p1", marker) || "-"} ${r.text}`);
  assert.equal(hit(marker), false, "the port script ran in the daemon");
});

let f1Path = "";
let f1Ws = "";
test("box mode port script: a worktree is made, archived and restored, and a legitimate portScript runs in the restored one, in the box", async () => {
  const created = await c().createPaseoWorktree({ cwd: d().project, worktreeSlug: "f1" });
  f1Path = findPath(created)!;
  f1Ws = findWs(created)!;
  assert.ok(f1Path && f1Ws, JSON.stringify(created).slice(0, 300));
  const archived = await c().archivePaseoWorktree({ worktreePath: f1Path, repoRoot: d().project, force: true });
  console.log(`# F1 archived: ${JSON.stringify(archived).slice(0, 200)} exists=${existsSync(f1Path)}`);
  await c().restoreWorkspace(f1Ws);
  console.log(`# F1 restored: exists=${existsSync(f1Path)}`);
  assert.ok(existsSync(f1Path), "restore did not bring the worktree back");
  const dir = inBoxPath(f1Path);
  d().inBox(
    `cd ${dir} && echo ${b64(JSON.stringify({ scripts: { web: { type: "service", command: "sleep 30" } }, worktree: { servicePorts: { portScript: "./port.sh" } } }))} | base64 -d > paseo.json && printf '#!/bin/sh\\npwd > ran-port\\necho 4321\\n' > port.sh && chmod +x port.sh`,
  );
  const r = await appStart(f1Ws, "web");
  console.log(`# F1 legit in restored worktree: ${r.text} ran-in=${ranIn(dir, "port")}`);
  assert.ok(r.ok, r.text);
  assert.match(r.text, /4321/);
  assert.equal(ranIn(dir, "port"), dir);
});

test("box mode port script: a pull request checkout into a worktree fails visibly", async () => {
  // Paseo checks a pull request out with the GitHub CLI, and the git wrapper allows no transport: in box mode it fails.
  const created = await c().createPaseoWorktree({
    cwd: d().project,
    checkoutSource: { kind: "change_request", number: 7 },
  } as any);
  assert.equal(created.workspace, null, JSON.stringify(created));
  assert.notEqual(created.error, null, JSON.stringify(created));
});
