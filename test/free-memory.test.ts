// scripts/free-memory.mjs, the one measurement of free memory for scripts/locked.sh and scripts/test-touched.mjs:
// read from cgroup files made here, so it runs the same in any container and on any machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freeMemory, stillToTake } from "../scripts/free-memory.mjs";
import { tempDir } from "./temp-dir";

const GB = 2 ** 30;
/** The page cache of the fixture, 1.2 GB in whole bytes as the kernel writes it. */
const CACHE = Math.round(1.2 * GB);
/** The machine's available memory, where nothing else limits it. */
const FALLBACK = 123 * 2 ** 20;

/** A cgroup folder holding `files` (name to content), removed after `fn`. */
function withCgroup<T>(files: Record<string, string>, fn: (root: string) => T): T {
  const root = tempDir("free-memory-");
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
    (root) => freeMemory(root, () => 20 * GB),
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

test("the machine's available memory is the most there is, also when the cgroup's limit leaves more", () => {
  const free = withCgroup(
    { "memory.max": `${12 * GB}\n`, "memory.current": `${2 * GB}\n`, "memory.stat": stat(CACHE) },
    (root) => freeMemory(root, () => 3 * GB),
  );
  assert.equal(free, 3 * GB);
});

test("a run under way still takes the need less what it and everything it started hold, one not known the whole need", () => {
  const all = new Map([
    [1, { parent: 0, rss: 9 * GB }],
    [10, { parent: 1, rss: 0.25 * GB }],
    [11, { parent: 10, rss: 0.25 * GB }],
    [12, { parent: 11, rss: 0.5 * GB }],
    [20, { parent: 1, rss: 3 * GB }],
  ]);
  assert.equal(stillToTake(1.5 * GB, [], all), 0);
  assert.equal(stillToTake(1.5 * GB, [10], all), 0.5 * GB);
  assert.equal(stillToTake(1.5 * GB, [20], all), 0, "a run above the need gives nothing back");
  assert.equal(stillToTake(1.5 * GB, [10, 20, 0, 99], all), 0.5 * GB + 1.5 * GB + 1.5 * GB);
});

test("run as a command, it prints the free memory and what one run may take, in whole MB", () => {
  const { status, stdout } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "..", "scripts", "free-memory.mjs")],
    {
      encoding: "utf8",
    },
  );
  assert.equal(status, 0);
  assert.match(stdout, /^\d+ \d+\n$/);
});
