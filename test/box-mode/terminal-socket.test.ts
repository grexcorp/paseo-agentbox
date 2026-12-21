// Box mode (box-mode/paseo-daemon-ns.sh): the terminal worker's socket with a PASEO_HOME too long for it. Paseo then
// takes `$TMPDIR/paseo-<uid>`, else `/tmp/paseo-<uid>` with the uid the daemon sees in its namespace. A Paseo of the
// host user (whose uid can be that uid) may have made `/tmp/paseo-<uid>` first; in the namespace it belongs to uid 0,
// and every terminal of the daemon failed. The starter gives the daemon a TMPDIR of its own.
// Not part of `npm test`: `npm run test:box-mode`, and CI's job `box-mode-tests`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, rmdirSync } from "node:fs";
import { until } from "../harness";
import { NS_UID_OF_BOX_USER, startBoxDaemon, type BoxDaemon } from "./daemon";

/** The folder Paseo falls back to last, as a Paseo of the host user with the daemon's uid makes it. */
const SHARED = `/tmp/paseo-${NS_UID_OF_BOX_USER}`;

let daemon: BoxDaemon | undefined;
let madeShared = false;

before(async () => {
  try {
    mkdirSync(SHARED, { mode: 0o700 });
    madeShared = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const shared = lstatSync(SHARED);
  assert.ok(
    shared.isDirectory() && shared.uid === process.getuid?.(),
    `${SHARED} (uid ${shared.uid}, mode ${(shared.mode & 0o777).toString(8)}) must be the host user's folder, as a ` +
      "Paseo of the host user leaves it; remove it and run again",
  );
  daemon = await startBoxDaemon("b99", { longHome: true });
});

after(async () => {
  await daemon?.stop();
  if (madeShared) rmdirSync(SHARED);
});

test("box mode: a terminal starts with a long PASEO_HOME while the host user's /tmp/paseo-<uid> exists", async () => {
  const d = daemon!;
  const opened = await d.client.openProject(d.project);
  assert.ok(opened.workspace, JSON.stringify(opened));
  const created = await d.client.createTerminal(d.project, "socket", undefined, {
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
  await d.client.killTerminal(created.terminal.id);
  // The host user's folder is left as it was: the daemon's socket lies elsewhere.
  const shared = lstatSync(SHARED);
  assert.equal(shared.uid, process.getuid?.());
  assert.equal(shared.mode & 0o777, 0o700);
});
