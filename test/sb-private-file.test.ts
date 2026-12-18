// How the part reads its own files and Switchboard's (`server/switchboard/private-file.ts`): bounded by what it reads,
// not only by the size the file had when it was checked (K1, bound before work).
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPrivateFile } from "../server/switchboard/private-file";

const MAX = 64;

function scratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "sb-private-file-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("readPrivateFile reads a file up to its limit whole, and refuses one past it", async (t) => {
  const dir = scratch(t);
  const exact = join(dir, "exact");
  writeFileSync(exact, "x".repeat(MAX), { mode: 0o600 });
  assert.equal(await readPrivateFile(exact, undefined, MAX), "x".repeat(MAX));
  const over = join(dir, "over");
  writeFileSync(over, "x".repeat(MAX + 1), { mode: 0o600 });
  await assert.rejects(readPrivateFile(over, undefined, MAX), /is malformed/);
});

/**
 * Makes every file handle's stat answer the size first and then append `grow` to `path`, as another process appending
 * between the two; counts the bytes the handles' reads return. Undone after the test.
 */
async function growsAfterStat(
  t: { after(fn: () => void): void },
  path: string,
  grow: string,
): Promise<{ bytesRead: number }> {
  const probe = await open(path, "r");
  const proto = Object.getPrototypeOf(probe) as {
    stat: (...args: unknown[]) => Promise<unknown>;
    read: (...args: unknown[]) => Promise<{ bytesRead: number }>;
  };
  await probe.close();
  const { stat, read } = proto;
  const counted = { bytesRead: 0 };
  proto.stat = async function (this: unknown, ...args: unknown[]) {
    const st = await stat.apply(this, args);
    appendFileSync(path, grow);
    return st;
  };
  proto.read = async function (this: unknown, ...args: unknown[]) {
    const result = await read.apply(this, args);
    counted.bytesRead += result.bytesRead;
    return result;
  };
  t.after(() => {
    proto.stat = stat;
    proto.read = read;
  });
  return counted;
}

test("readPrivateFile refuses a file that grows past its limit after the size check, and reads no more than the limit and one byte", async (t) => {
  const path = join(scratch(t), "grows");
  writeFileSync(path, "x".repeat(MAX), { mode: 0o600 });
  const counted = await growsAfterStat(t, path, "y".repeat(1024 * 1024));
  await assert.rejects(
    readPrivateFile(path, undefined, MAX, () => new Error("too large")),
    /too large/,
  );
  assert.ok(counted.bytesRead <= MAX + 1, `read ${counted.bytesRead} bytes`);
});

test("readPrivateFile reads a file that grows after the size check but stays within its limit whole", async (t) => {
  const path = join(scratch(t), "grows");
  writeFileSync(path, "x".repeat(3), { mode: 0o600 });
  await growsAfterStat(t, path, "y".repeat(MAX - 3));
  assert.equal(await readPrivateFile(path, undefined, MAX), "x".repeat(3) + "y".repeat(MAX - 3));
});
