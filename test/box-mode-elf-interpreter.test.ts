// box-mode/elf-interpreter.mjs, which names the loader of the real git for the git wrapper (paseo-daemon-ns.sh): the
// interpreter of a program of the runner's own system, of small ELF files made here (64 and 32 bits, both byte
// orders, linked statically), and the refusal of broken ones, without Podman.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", "box-mode", "elf-interpreter.mjs");
const PT_LOAD = 1;
const PT_INTERP = 3;

const dir = mkdtempSync(join(tmpdir(), "box-mode-elf-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function interpreterOf(path: string) {
  const r = spawnSync(process.execPath, [SCRIPT, path], { encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Writes `bytes` into a file of the temporary folder and asks the script for its interpreter. */
function interpreterOfBytes(name: string, bytes: Buffer) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return { path, ...interpreterOf(path) };
}

/**
 * A small ELF file: its header, then one program header per entry of `headers` (type, and for PT_INTERP the name it
 * points at, placed after the headers and ended with a NUL), as a 64- or 32-bit file in either byte order.
 */
function elf(options: { wide: boolean; little: boolean; headers: Array<{ type: number; name?: string }> }): Buffer {
  const { wide, little, headers } = options;
  const ehsize = wide ? 0x40 : 0x34;
  const phentsize = wide ? 0x38 : 0x20;
  const namesAt = ehsize + headers.length * phentsize;
  const names = headers.map((h) => Buffer.from(`${h.name ?? ""}\0`));
  const out = Buffer.alloc(namesAt + names.reduce((sum, n) => sum + n.length, 0));
  out.writeUInt32BE(0x7f454c46, 0);
  out[4] = wide ? 2 : 1;
  out[5] = little ? 1 : 2;
  out[6] = 1;
  const u16 = (value: number, at: number) => (little ? out.writeUInt16LE(value, at) : out.writeUInt16BE(value, at));
  const u32 = (value: number, at: number) => (little ? out.writeUInt32LE(value, at) : out.writeUInt32BE(value, at));
  const word = (value: number, at: number) =>
    wide
      ? little
        ? out.writeBigUInt64LE(BigInt(value), at)
        : out.writeBigUInt64BE(BigInt(value), at)
      : u32(value, at);
  word(ehsize, wide ? 0x20 : 0x1c);
  u16(phentsize, wide ? 0x36 : 0x2a);
  u16(headers.length, wide ? 0x38 : 0x2c);
  let nameAt = namesAt;
  headers.forEach((h, i) => {
    const at = ehsize + i * phentsize;
    u32(h.type, at);
    const name = names[i]!;
    if (h.type === PT_INTERP) {
      word(nameAt, at + (wide ? 0x08 : 0x04));
      word(name.length, at + (wide ? 0x20 : 0x10));
    }
    name.copy(out, nameAt);
    nameAt += name.length;
  });
  return out;
}

test("elf-interpreter.mjs: names the loader of a program of the runner's system", () => {
  const program = realpathSync("/bin/sh");
  const r = interpreterOf(program);
  assert.equal(r.code, 0, r.stderr);
  const name = r.stdout.replace(/\n$/, "");
  assert.match(name, /^\/\S+$/);
  assert.match(basename(name), /^ld-/, name);
  assert.ok(existsSync(name), `${name} is there`);
  assert.ok(readFileSync(program).includes(Buffer.from(`${name}\0`)), "the name stands in the program");
});

test("elf-interpreter.mjs: reads the interpreter in 64 and 32 bits, in both byte orders, past other headers", () => {
  for (const wide of [true, false]) {
    for (const little of [true, false]) {
      const bytes = elf({
        wide,
        little,
        headers: [{ type: PT_LOAD }, { type: PT_INTERP, name: "/lib/ld-test.so.1" }, { type: PT_LOAD }],
      });
      const r = interpreterOfBytes(`elf-${wide}-${little}`, bytes);
      assert.deepEqual([r.code, r.stdout, r.stderr], [0, "/lib/ld-test.so.1\n", ""], `wide ${wide}, little ${little}`);
    }
  }
});

test("elf-interpreter.mjs: prints nothing for a program linked statically", () => {
  for (const headers of [[], [{ type: PT_LOAD }]]) {
    const r = interpreterOfBytes(`static-${headers.length}`, elf({ wide: true, little: true, headers }));
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  }
});

test("elf-interpreter.mjs: refuses a file that is no ELF program, or one cut short, with one line and 1", () => {
  const whole = elf({ wide: true, little: true, headers: [{ type: PT_INTERP, name: "/lib/ld-test.so.1" }] });
  const refused = (name: string, bytes: Buffer, why: RegExp) => {
    const r = interpreterOfBytes(name, bytes);
    assert.equal(r.code, 1, `${name}: ${r.stdout}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, why);
    assert.equal(r.stderr.split("\n").length, 2, r.stderr);
  };
  refused("script", Buffer.from("#!/bin/sh\necho hi\n"), /is no ELF program$/m);
  refused("empty", Buffer.alloc(0), /is no ELF program$/m);
  refused("cut-header", whole.subarray(0, 0x30), /has a cut ELF header$/m);
  refused("cut-program-header", whole.subarray(0, 0x40 + 0x20), /has a cut program header$/m);
  refused("cut-name", whole.subarray(0, whole.length - 4), /has a cut interpreter name$/m);
  const short = Buffer.from(whole);
  short.writeUInt16LE(0x10, 0x36);
  refused("short-headers", short, /has program headers too short$/m);
  refused(
    "relative",
    elf({ wide: true, little: true, headers: [{ type: PT_INTERP, name: "lib/ld.so" }] }),
    /names no absolute interpreter$/m,
  );
  refused(
    "line-break",
    elf({ wide: true, little: true, headers: [{ type: PT_INTERP, name: "/lib/ld\n.so" }] }),
    /names no absolute interpreter$/m,
  );
  const usage = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.deepEqual([usage.status, usage.stderr], [1, "usage: elf-interpreter.mjs <program>\n"]);
});
