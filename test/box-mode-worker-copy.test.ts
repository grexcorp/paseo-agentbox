// box-mode/worker-copy.mjs, its `records` mode, run with this node against the installed Paseo: the names of the
// terminal worker's copies the worker records in PASEO_HOME name. The starter (box-mode/paseo-daemon-ns.sh) hands each
// name it prints to `copy --prune` as an argument, and the boxes' user can write PASEO_HOME: only names as Paseo gives
// them, and no more than a fixed number of them, may come out; anything else keeps every copy (exit 3, no prune).
// The starter with such records in a real box: test/box-mode/terminal-worker.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./temp-dir";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "box-mode", "worker-copy.mjs");
const SERVER = join(ROOT, "node_modules", "@getpaseo", "server");

/** A worker record as Paseo writes it, naming the copy `runtime`. */
function record(pid: number, runtime: string | null) {
  return {
    recordId: `r${pid}`,
    pid,
    bootId: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    protocolVersion: 1,
    paseoVersion: "0.21.6",
    socketPath: `/tmp/tw-${pid}.sock`,
    secret: "s",
    runtime,
    terminals: [],
  };
}

/** Runs `records` on a PASEO_HOME with one worker record per name in `runtimes`. */
function records(runtimes: (string | null)[]) {
  const home = tempDir("worker-records-");
  mkdirSync(join(home, "terminal-worker"));
  runtimes.forEach((runtime, i) =>
    writeFileSync(join(home, "terminal-worker", `${i + 1}.json`), JSON.stringify(record(i + 1, runtime))),
  );
  const r = spawnSync(process.execPath, [SCRIPT, "records", SERVER, home], { encoding: "utf8" });
  return { status: r.status, names: r.stdout.split("\n").filter(Boolean), stderr: r.stderr };
}

test("worker copy B143: records prints each name of a copy Paseo gives once, and none for a worker run from source (no name or an empty one, as Paseo reads it)", () => {
  const r = records(["0.21.6-0123456789ab", null, "", "0.21.6-0123456789ab", "1.0.0-beta.1_x-ba9876543210"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.names, ["0.21.6-0123456789ab", "1.0.0-beta.1_x-ba9876543210"]);
});

test("worker copy B143: a record that names a copy unlike Paseo's names (too long, a blank, a slash, . or ..) keeps every copy: exit 3, no name", () => {
  for (const odd of ["a".repeat(65), "x".repeat(100_000), "a b", "a/b", "../x", ".", "..", "a\nb"]) {
    const r = records(["0.21.6-0123456789ab", odd]);
    assert.equal(r.status, 3, `${JSON.stringify(odd.slice(0, 80))}: ${r.stderr}`);
    assert.deepEqual(r.names, [], JSON.stringify(odd.slice(0, 80)));
  }
});

test("worker copy B143: up to 64 names of copies come out; one more keeps every copy: exit 3, no name", () => {
  const names = (count: number) =>
    Array.from({ length: count }, (_, i) => `0.21.6-${i.toString(16).padStart(12, "0")}`);
  const most = records(names(64));
  assert.equal(most.status, 0, most.stderr);
  assert.deepEqual(most.names.toSorted(), names(64));
  const over = records(names(65));
  assert.equal(over.status, 3, over.stderr);
  assert.deepEqual(over.names, []);
});
