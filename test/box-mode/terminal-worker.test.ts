// Box mode (box-mode/apply-patch.mjs, box-mode/worker-copy.mjs, box-mode/paseo-daemon-ns.sh): Paseo copies its
// terminal worker with node-pty into `$PASEO_HOME/terminal-worker/<version>-<hash>/` and starts it from there. In box
// mode PASEO_HOME is the boxes' user's: it could change the worker's files, or put a package into a node_modules folder
// above them, and the next worker would run it as the daemon. The starter makes the copy as the host user in LIB, and
// the patched Paseo starts the worker only from there. The patched Paseo starts a terminal only behind a plugin's wrap;
// a test plugin's wrap starts it as it is, in the daemon.
// Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { until } from "../harness";
import { makePluginDir, PASS_THROUGH, pluginConfig } from "./boxwrap";
import { startBoxDaemon, type BoxDaemon } from "./daemon";

let daemon: BoxDaemon | undefined;
let pluginDir = "";

before(async () => {
  pluginDir = makePluginDir(PASS_THROUGH);
  daemon = await startBoxDaemon("b140", { config: pluginConfig(pluginDir) });
});

after(async () => {
  await daemon?.stop();
  spawnSync("rm", ["-rf", pluginDir]);
});

/** The script each terminal worker of the daemon with PASEO_HOME `home` runs, from its command line. */
function workerScripts(home: string): string[] {
  const scripts: string[] = [];
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    let args: string[];
    try {
      args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    } catch {
      continue;
    }
    const at = args.indexOf("--paseo-home");
    if (at < 0 || args[at + 1] !== home) continue;
    const script = args.find((arg) => arg.endsWith("terminal-worker.mjs"));
    if (script) scripts.push(script);
  }
  return scripts;
}

test("box mode: the terminal worker runs from a folder of the host user outside PASEO_HOME, which the boxes' user cannot change", async () => {
  const d = daemon!;
  const opened = await d.client.openProject(d.project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  const created = await d.client.createTerminal(d.project, "worker", undefined, {
    workspaceId: opened.workspace.id,
    command: "/bin/sh",
    args: ["-c", "echo terminal-$((40 + 2)); sleep 30"],
  });
  assert.equal(created.error, null, `${JSON.stringify(created)}\nthe daemon wrote:\n${d.output()}`);
  assert.ok(created.terminal);
  let text = "";
  await until(
    async () => {
      const captured = await d.client.captureTerminal(created.terminal!.id, { start: 0, stripAnsi: true });
      text = captured.lines.join("\n");
      return /terminal-42/.test(text);
    },
    "the terminal's line",
    { timeoutMs: 60_000, everyMs: 250 },
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}; the terminal shows:\n${text}\nthe daemon wrote:\n${d.output()}`);
  });
  const scripts = workerScripts(d.home);
  assert.ok(scripts.length > 0, `no terminal worker of ${d.home} found\nthe daemon wrote:\n${d.output()}`);
  const home = realpathSync(d.home);
  for (const script of scripts) {
    assert.ok(
      !`${realpathSync(script)}/`.startsWith(`${home}/`),
      `the terminal worker runs from ${script}, in PASEO_HOME ${d.home}`,
    );
    // The worker's files, and every folder node looks in for node-pty and above, as the daemon's uid sees them.
    const folder = dirname(script);
    const writable = d.asDaemon(
      `for f in '${script}' '${join(folder, "node_modules", "node-pty", "package.json")}'; do ` +
        `test -w "$f" && echo "$f"; done; d='${folder}'; while :; do test -w "$d" && echo "$d"; ` +
        `[ "$d" = / ] && break; d=$(dirname "$d"); done; true`,
    );
    assert.equal(writable.status, 0, writable.stderr);
    assert.equal(
      writable.stdout.trim(),
      "",
      `the daemon's uid can write what the terminal worker runs from:\n${writable.stdout}`,
    );
  }
  await d.client.killTerminal(created.terminal.id);
});

test("box mode B143: worker records in PASEO_HOME that name copies by names of 100 KB do not keep the daemon from starting", async () => {
  // Together longer than the arguments of one exec may be: the starter used to hand each name to `copy --prune`.
  const started = await startBoxDaemon("b143", {
    config: pluginConfig(pluginDir),
    files: ({ home }) => {
      mkdirSync(join(home, "terminal-worker"));
      for (let i = 0; i < 40; i++) {
        const pid = 4_000_000 + i;
        const record = {
          recordId: `b143-${i}`,
          pid,
          bootId: null,
          createdAt: "2026-12-22T00:00:00.000Z",
          protocolVersion: 1,
          paseoVersion: "0.0.0",
          socketPath: join(home, `tw-${i}.sock`),
          secret: "s",
          runtime: `${i}-${"x".repeat(100_000)}`,
          terminals: [],
        };
        writeFileSync(join(home, "terminal-worker", `${pid}.json`), JSON.stringify(record));
      }
    },
  });
  try {
    const opened = await started.client.openProject(started.project);
    assert.ok(opened.workspace, `${JSON.stringify(opened)}\nthe daemon wrote:\n${started.output()}`);
  } finally {
    await started.stop();
  }
});
