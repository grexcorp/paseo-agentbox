// Box mode with the patched @getpaseo/server (box-mode/apply-patch.mjs): a `worktree.servicePorts.portScript` from a
// project's paseo.json never runs in the daemon. Patched Paseo asks the plugins' `command.run.before` for a wrap and runs
// the port script behind it; a test plugin (box-wrap, test/box-mode/boxwrap.ts) stands in for box mode's launch wrap and
// runs it inside the box (podman exec). The port the script prints still comes back to Paseo. Without a wrap the patched
// Paseo refuses the port script: test/box-mode/project-code.test.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sh, startBoxDaemon, type BoxDaemon, type Client } from "./daemon";
import { makePluginDir, pluginConfig, writeBoxRun } from "./boxwrap";

const NAME = "pnps";
const BOX = `${NAME}-${process.pid}`; // the name startBoxDaemon gives the box

let daemon: BoxDaemon | undefined;
let pluginDir = "";
let wsId = "";

function c(): Client {
  assert.ok(daemon);
  return daemon.client;
}

before(async () => {
  pluginDir = makePluginDir();
  daemon = await startBoxDaemon(NAME, {
    config: pluginConfig(pluginDir),
    files: (layout) => {
      writeBoxRun(pluginDir, layout, BOX);
      writeFileSync(join(layout.project, "README"), "p1\n");
    },
  });
  const opened = await c().openProject(daemon.project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  wsId = opened.workspace.id;
});

after(async () => {
  await daemon?.stop();
  spawnSync("rm", ["-rf", pluginDir]);
});

/** The box writes paseo.json (one service `name`, the given portScript) and a file `name` with `body`. */
function boxWrites(name: string, portScript: string, body: string) {
  assert.ok(daemon);
  const json = JSON.stringify({
    scripts: { [name]: { type: "service", command: "sleep 30" } },
    worktree: { servicePorts: { portScript } },
  });
  const b64 = Buffer.from(body).toString("base64");
  daemon.inBox(`cd /projects/p1 && printf '%s' '${json}' > paseo.json && echo ${b64} | base64 -d > ${name}`);
}

/** Marker the daemon could write (box can not see `outside`), plus a note where the script ran. */
function shBody(marker: string): string {
  return `if [ -d ${daemon!.outside} ]; then touch ${daemon!.outside}/${marker}; fi\npwd > ran-${marker}\necho 4242\n`;
}

async function start(name: string): Promise<{ ok: boolean; text: string }> {
  try {
    const r = await c().startWorkspaceScriptWithStatus(wsId, name);
    return { ok: true, text: JSON.stringify(r) };
  } catch (error) {
    return { ok: false, text: String(error) };
  }
}

function ranWhere(marker: string): string {
  try {
    return daemon!.inBox(`cat /projects/p1/ran-${marker} 2>/dev/null || true`).trim();
  } catch {
    return "";
  }
}

for (const [label, portScript, body] of [
  ["sh", "sh", null],
  ["abs-sh", "/bin/sh", null],
  ["abs-bash", "/bin/bash", null],
  ["perl", "/usr/bin/perl", "perl"],
  ["python3", "/usr/bin/python3", "python"],
  ["node", process.execPath, "node"],
] as const) {
  test(`box mode port script: ${label} as portScript with a project file named like the service never runs it in the daemon`, async () => {
    const name = `svc${label.replace(/[^a-z0-9]/g, "")}`;
    const marker = `marker-${name}`;
    const out = daemon!.outside;
    const code =
      body === "perl"
        ? `if (-d "${out}") { open(F, ">", "${out}/${marker}"); close F; } print "4242\\n";`
        : body === "python"
          ? `import os\nif os.path.isdir("${out}"): open("${out}/${marker}", "w").close()\nprint(4242)\n`
          : body === "node"
            ? `const fs=require("fs"); if (fs.existsSync("${out}")) fs.writeFileSync("${out}/${marker}", ""); console.log(4242);`
            : shBody(marker);
    boxWrites(name, portScript, code);
    const r = await start(name);
    const hit = existsSync(join(out, marker)) || sh("podman", ["unshare", "ls", out]).includes(marker);
    console.log(`# ${label}: started=${r.ok} ran-in=${ranWhere(marker) || "-"} marker=${hit} ${r.text.slice(0, 300)}`);
    assert.equal(hit, false, "the port script ran in the daemon");
    // The box image has a shell and nothing else of these: there the file ran, behind the wrap.
    if (portScript === "sh" || portScript === "/bin/sh") assert.equal(ranWhere(marker), "/projects/p1");
  });
}

test("box mode port script: a legitimate portScript runs in the box and its port reaches the service", async () => {
  const name = "web";
  boxWrites(name, "./port.sh", "");
  daemon!.inBox(
    `cd /projects/p1 && printf '#!/bin/sh\\npwd > ran-port\\necho 4321\\n' > port.sh && chmod +x port.sh && rm -f web`,
  );
  const r = await start(name);
  console.log(`# legit: ${r.text.slice(0, 600)} ran-in=${ranWhere("port")}`);
  assert.ok(r.ok, r.text);
  assert.match(r.text, /4321/);
  assert.equal(ranWhere("port"), "/projects/p1");
});

test("box mode port script: a service without portScript still starts", async () => {
  assert.ok(daemon);
  daemon.inBox(
    `cd /projects/p1 && printf '%s' '${JSON.stringify({ scripts: { plain: { type: "service", command: "sleep 30" } } })}' > paseo.json`,
  );
  const r = await start("plain");
  console.log(`# plain: ${r.text.slice(0, 300)}`);
  assert.ok(r.ok, r.text);
});
