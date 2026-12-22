// scripts/paseo-patch-check.mjs, the nightly check of a new Paseo (CI's job paseo-upstream): box mode's patch fits a
// given @getpaseo/server and its patched allocator is one box-mode/allocator-sha256.txt allows. A red check names the
// version and the cause (the file and anchor, the second file naming `portScript`, or the hash) in an annotation.
// Runs on the devDependency's Paseo and on copies of the files the patch changes and reads, each changed the way a new
// version could.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PATCHED_FILES, READ_FILES } from "./box-mode-install";

const ROOT = join(import.meta.dirname, "..");
const CHECK = join(ROOT, "scripts", "paseo-patch-check.mjs");
const PASEO = join(ROOT, "node_modules", "@getpaseo", "server");
const ALLOCATOR = PATCHED_FILES[0]!;

/** A made-up @getpaseo/server 9.9.9 of the pinned version's files the patch changes and reads; `change` edits a file's text (by its path below dist/server), `extra` adds files below dist. */
function server(change: Record<string, (text: string) => string> = {}, extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "paseo-patch-check-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@getpaseo/server", version: "9.9.9" }));
  for (const file of [...PATCHED_FILES, ...READ_FILES]) {
    const to = join(dir, "dist", "server", file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(PASEO, "dist", "server", file), to);
    if (change[file]) writeFileSync(to, change[file](readFileSync(to, "utf8")));
  }
  for (const [file, text] of Object.entries(extra)) {
    const to = join(dir, "dist", file);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
  return dir;
}

/** The check of `dir` as under GitHub Actions: its status and its error annotations. */
function check(dir: string): { status: number | null; out: string; errors: string[] } {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const r = spawnSync(process.execPath, [CHECK, dir], { encoding: "utf8", env: { ...env, GITHUB_ACTIONS: "true" } });
  const out = r.stdout + r.stderr;
  return { status: r.status, out, errors: out.split("\n").filter((line) => line.startsWith("::error ")) };
}

test("paseo-patch-check: the pinned Paseo is green, its files untouched", () => {
  const allocator = join(PASEO, "dist", "server", ALLOCATOR);
  const before = readFileSync(allocator, "utf8");
  const r = check(PASEO);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.errors, []);
  assert.equal(readFileSync(allocator, "utf8"), before, "the check patched the Paseo it was given");
});

test("paseo-patch-check: a moved anchor is red, its annotation names the version, the file and the anchor", () => {
  const r = check(
    server({
      "server/session/workspace-scripts/workspace-scripts-service.js": (text) =>
        text.replace('purpose: "port",', 'purpose: "setup",'),
    }),
  );
  assert.equal(r.status, 1, r.out);
  assert.equal(r.errors.length, 1, r.out);
  assert.match(
    r.errors[0] ?? "",
    /^::error title=Paseo 9\.9\.9%3A the box-mode patch does not fit::server\/session\/workspace-scripts\/workspace-scripts-service\.js: expected once: .*purpose: \\"port\\"/,
  );
});

test("paseo-patch-check: a second file naming portScript is red, its annotation names the version and that file", () => {
  const r = check(server({}, { "server/utils/run-port.js": "export const run = (o) => exec(o.portScript);\n" }));
  assert.equal(r.status, 1, r.out);
  assert.equal(r.errors.length, 1, r.out);
  assert.match(
    r.errors[0] ?? "",
    /^::error title=Paseo 9\.9\.9%3A the box-mode patch does not fit::portScript: only server\/workspace-service-port-allocator\.js may name it, found utils\/run-port\.js 1x/,
  );
});

test("paseo-patch-check: an allocator with another hash after the patch is red, its annotation names the version and the hash", () => {
  const r = check(server({ [ALLOCATOR]: (text) => `${text}// a new line\n` }));
  assert.equal(r.status, 1, r.out);
  assert.equal(r.errors.length, 1, r.out);
  assert.match(
    r.errors[0] ?? "",
    /^::error title=Paseo 9\.9\.9%3A the patched allocator is not allowed::workspace-service-port-allocator\.js patched has sha256 [0-9a-f]{64}, which box-mode\/allocator-sha256\.txt does not list/,
  );
});

test("paseo-patch-check: a patched file that moved away is red, its annotation names the version and that file", () => {
  const dir = server();
  rmSync(join(dir, "dist", "server", "server", "bootstrap.js"));
  const r = check(dir);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.errors.length, 1, r.out);
  assert.match(
    r.errors[0] ?? "",
    /^::error title=Paseo 9\.9\.9%3A the box-mode patch check failed::.*ENOENT.*dist\/server\/server\/bootstrap\.js/,
  );
});
