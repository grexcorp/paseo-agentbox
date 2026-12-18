// scripts/free-memory.mjs, the one measurement of free memory for scripts/locked.sh and scripts/test-touched.mjs:
// read from cgroup files made here, so it runs the same in any container and on any machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freeMemory } from "../scripts/free-memory.mjs";

const GB = 2 ** 30;
/** The page cache of the fixture, 1.2 GB in whole bytes as the kernel writes it. */
const CACHE = Math.round(1.2 * GB);
const FALLBACK = 123 * 2 ** 20;

/** A cgroup folder holding `files` (name to content), removed after `fn`. */
function withCgroup<T>(files: Record<string, string>, fn: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), "free-memory-"));
  try {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const stat = (inactiveFile: number) => `anon 1000\nactive_file 2000\ninactive_file ${inactiveFile}\nshmem 0\n`;

test("with a cgroup limit, the free memory is the limit less the use plus the page cache the kernel can drop", () => {
  const free = withCgroup(
    {
      "memory.max": `${6 * GB}\n`,
      "memory.current": `${2.5 * GB}\n`,
      "memory.stat": stat(CACHE),
    },
    (root) => freeMemory(root, () => FALLBACK),
  );
  assert.equal(free, 6 * GB - 2.5 * GB + CACHE);
});

test("without a cgroup limit, or without the cgroup files, the free memory is the fallback's", () => {
  const unlimited = withCgroup(
    { "memory.max": "max\n", "memory.current": `${2.5 * GB}\n`, "memory.stat": stat(CACHE) },
    (root) => freeMemory(root, () => FALLBACK),
  );
  assert.equal(unlimited, FALLBACK);
  assert.equal(
    withCgroup({}, (root) => freeMemory(root, () => FALLBACK)),
    FALLBACK,
  );
  assert.equal(
    withCgroup({ "memory.max": `${6 * GB}\n`, "memory.current": `${2.5 * GB}\n` }, (root) =>
      freeMemory(root, () => FALLBACK),
    ),
    FALLBACK,
  );
});

test("run as a command, it prints the free memory in whole MB", () => {
  const { status, stdout } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "..", "scripts", "free-memory.mjs")],
    {
      encoding: "utf8",
    },
  );
  assert.equal(status, 0);
  assert.match(stdout, /^\d+\n$/);
});
