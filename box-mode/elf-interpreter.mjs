// Prints the program interpreter (the dynamic loader) an ELF program names in its PT_INTERP header, or nothing for a
// program linked statically. Called only by paseo-daemon-ns.sh, once at the start, for the real git: the loader is the
// one file besides git that the git wrapper (box-mode/bin/git) lets Landlock execute.
// Usage: node elf-interpreter.mjs <program>. Exits 1 with one line on stderr when the file is no ELF program.
import { readFileSync } from "node:fs";

const PT_INTERP = 3;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const path = process.argv[2];
if (!path) fail("usage: elf-interpreter.mjs <program>");
const elf = readFileSync(path);
if (elf.length < 6 || elf.readUInt32BE(0) !== 0x7f454c46) fail(`${path} is no ELF program`);
const wide = elf[4] === 2; // ELFCLASS64
if (elf.length < (wide ? 0x40 : 0x34)) fail(`${path} has a cut ELF header`);
const little = elf[5] === 1; // ELFDATA2LSB
const u16 = (at) => (little ? elf.readUInt16LE(at) : elf.readUInt16BE(at));
const u32 = (at) => (little ? elf.readUInt32LE(at) : elf.readUInt32BE(at));
const word = (at) => (wide ? Number(little ? elf.readBigUInt64LE(at) : elf.readBigUInt64BE(at)) : u32(at));

const phoff = word(wide ? 0x20 : 0x1c);
const phentsize = u16(wide ? 0x36 : 0x2a);
const phnum = u16(wide ? 0x38 : 0x2c);
if (phnum > 0 && phentsize < (wide ? 0x38 : 0x20)) fail(`${path} has program headers too short`);
for (let i = 0; i < phnum; i++) {
  const header = phoff + i * phentsize;
  if (header + phentsize > elf.length) fail(`${path} has a cut program header`);
  if (u32(header) !== PT_INTERP) continue;
  const offset = word(header + (wide ? 0x08 : 0x04));
  const size = word(header + (wide ? 0x20 : 0x10));
  if (offset + size > elf.length) fail(`${path} has a cut interpreter name`);
  const field = elf.subarray(offset, offset + size);
  const end = field.indexOf(0);
  const name = field.subarray(0, end === -1 ? field.length : end).toString("utf8");
  if (!name.startsWith("/") || name.includes("\n")) fail(`${path} names no absolute interpreter`);
  process.stdout.write(`${name}\n`);
  break;
}
