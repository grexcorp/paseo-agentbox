// box-mode/apply-patch.mjs, the patch of @getpaseo/server box mode runs: it fits the devDependency's Paseo and gives
// the allocator a sha256 the starter allows, and it writes nothing when an anchor does not fit or a second file of the
// server's code names `portScript`. Runs on a copy of the five files it changes; the patched daemon itself:
// test/box-mode/portscript*.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const APPLY_PATCH = join(ROOT, "box-mode", "apply-patch.mjs");
const FILES = [
  "workspace-service-port-allocator.js",
  "worktree-bootstrap.js",
  "session/workspace-scripts/workspace-scripts-service.js",
  "session.js",
  "bootstrap.js",
];

/** A copy of the five files under a fresh @getpaseo/server folder; `extra` adds files below dist. */
function server(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "apply-patch-"));
  for (const file of FILES) {
    const to = join(dir, "dist", "server", "server", file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(ROOT, "node_modules", "@getpaseo", "server", "dist", "server", "server", file), to);
  }
  for (const [file, text] of Object.entries(extra)) {
    const to = join(dir, "dist", file);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
  return dir;
}

function patch(dir: string): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [APPLY_PATCH, dir], { encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** Each of the five files' text, to see that a refused patch wrote nothing. */
function texts(dir: string): string[] {
  return FILES.map((file) => readFileSync(join(dir, "dist", "server", "server", file), "utf8"));
}

function allocatorSum(dir: string): string {
  const allocator = join(dir, "dist", "server", "server", "workspace-service-port-allocator.js");
  return createHash("sha256").update(readFileSync(allocator)).digest("hex");
}

test("apply-patch: it fits the devDependency's Paseo, and the patched allocator is the one the starter allows", () => {
  const dir = server({
    "server/web-ui/bundle.js": "const s = { portScript: 1 };\n",
    "server/server/types.d.ts": "portScript: string;\n",
  });
  const r = patch(dir);
  assert.equal(r.status, 0, r.out);
  const allowed = readFileSync(join(ROOT, "box-mode", "allocator-sha256.txt"), "utf8").split("\n");
  assert.ok(allowed.includes(allocatorSum(dir)), `${allocatorSum(dir)} is not in allocator-sha256.txt`);
});

test("apply-patch: a second file of the server's code that names portScript refuses the patch, nothing written", () => {
  for (const file of [
    "server/utils/run-port.js",
    "server/builtin-plugins/x/index.server.ts",
    "server/server/other.mjs",
    "scripts/supervisor.js",
    "src/server/run-port.ts",
  ]) {
    const dir = server({ [file]: "export const run = (o) => exec(o.portScript);\n" });
    const before = texts(dir);
    const r = patch(dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /MISFIT portScript: only workspace-service-port-allocator\.js may name it/);
    assert.deepEqual(texts(dir), before, `${file}: the patch wrote although it was refused`);
  }
});

test("apply-patch: a Paseo patched already, or one whose anchors do not fit, is refused, nothing written", () => {
  const dir = server();
  assert.equal(patch(dir).status, 0);
  const patched = texts(dir);
  const again = patch(dir);
  assert.equal(again.status, 1, again.out);
  assert.match(again.out, /already patched/);
  assert.deepEqual(texts(dir), patched);

  const other = server();
  const session = join(other, "dist", "server", "server", "session.js");
  writeFileSync(session, readFileSync(session, "utf8").replace("spawnWorkspaceScript,", "spawnScript,"));
  const before = texts(other);
  const r = patch(other);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /MISFIT session\.js/);
  assert.deepEqual(texts(other), before);
});

test("apply-patch: --backup keeps each file as it was, so copying them back undoes the patch", () => {
  const dir = server();
  const before = texts(dir);
  const backup = join(mkdtempSync(join(tmpdir(), "apply-patch-backup-")), "files");
  const r = spawnSync(process.execPath, [APPLY_PATCH, "--backup", backup, dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.notDeepEqual(texts(dir), before);
  assert.deepEqual(
    FILES.map((file) => readFileSync(join(backup, file), "utf8")),
    before,
  );
});
