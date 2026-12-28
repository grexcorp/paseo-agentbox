// The seccomp filter box mode's git wrapper runs git under (box-mode/git-seccomp.mjs, box-mode/git-seccomp.*.bpf): what
// it answers for a call, worked out from the file's own instructions, for both kinds of computer. That the kernel loads
// it and the daemon's git runs under it: test/box-mode/git.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitFilter, LAST_KNOWN, LOOKED_AT, MACHINES, REFUSED } from "../box-mode/git-seccomp.mjs";
import { withPackageCopy } from "../scripts/package-copy.mjs";
import { ROOT } from "./sources";

const NAMES = ["x86_64", "aarch64"] as const;
const [ALLOW, EPERM, ENOSYS, NOTHING_DONE] = [0x7fff0000, 0x00050001, 0x00050026, 0x00050000];
const file = (machine: string): Buffer =>
  readFileSync(join(import.meta.dirname, "..", "box-mode", `git-seccomp.${machine}.bpf`));

/** What the filter `code` answers for the call `number` with `args`, made on a computer of the kind `arch`. */
function answerOf(code: Buffer, arch: number, number: number, args: readonly number[] = []): number {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(number, 0);
  data.writeUInt32LE(arch, 4);
  args.forEach((value, i) => data.writeBigUInt64LE(BigInt(value), 16 + 8 * i));
  let loaded = 0;
  for (let at = 0; at < code.length; at += 8) {
    const [op, yes, no] = [code.readUInt16LE(at), code.readUInt8(at + 2), code.readUInt8(at + 3)];
    const value = code.readUInt32LE(at + 4);
    const jump = (is: boolean): void => void (at += 8 * (is ? yes : no));
    if (op === 0x20) loaded = data.readUInt32LE(value);
    else if (op === 0x54) loaded &= value;
    else if (op === 0x15) jump(loaded === value);
    else if (op === 0x35) jump(loaded >= value);
    else if (op === 0x45) jump((loaded & value) !== 0);
    else if (op === 0x06) return value;
    else assert.fail(`an instruction this test does not know: ${op}`);
  }
  return assert.fail("the filter ends without an answer");
}

test("git seccomp: the filter files are what box-mode/git-seccomp.mjs writes, one for each kind of computer", () => {
  assert.deepEqual(Object.keys(MACHINES), [...NAMES]);
  for (const machine of NAMES)
    assert.ok(file(machine).equals(gitFilter(machine)), `${machine}: made again with node box-mode/git-seccomp.mjs`);
});

test("git seccomp: whoever has only the npm package can make the filters again: --check compares, writes nothing and fails on another byte", async () => {
  await withPackageCopy(ROOT, async (copy) => {
    /** Runs the package's own script, called in `folder`, and gives its exit code. */
    const runIn = (folder: string, ...args: string[]): Promise<number> =>
      new Promise((resolve) => {
        execFile(process.execPath, [join(copy, folder, "git-seccomp.mjs"), ...args], (error) =>
          resolve(error === null ? 0 : Number(error.code)),
        );
      });
    const run = (...args: string[]): Promise<number> => runIn("box-mode", ...args);
    symlinkSync(join(copy, "box-mode"), join(copy, "linked"));
    const path = (machine: string) => join(copy, "box-mode", `git-seccomp.${machine}.bpf`);
    assert.equal(await run("--check"), 0);
    for (const machine of NAMES) {
      const other = Buffer.from(file(machine));
      other[other.length - 1]! ^= 1;
      writeFileSync(path(machine), other);
      assert.equal(await run("--check"), 1, machine);
      assert.equal(await runIn("linked", "--check"), 1, `${machine}: called through a link`);
      assert.ok(readFileSync(path(machine)).equals(other), `${machine}: --check wrote the file`);
      rmSync(path(machine));
      assert.equal(await run("--check"), 1, `${machine}: no file`);
      // A slip in the word writes nothing either.
      assert.equal(await run("--chek"), 2);
      assert.throws(() => readFileSync(path(machine)), machine);
      assert.equal(await run(), 0);
      assert.ok(readFileSync(path(machine)).equals(file(machine)), machine);
    }
  });
});

test("git seccomp: no socket, no signal, no other process, no namespace; what git needs goes on", () => {
  // Written down a second time, by the kernel's own tables, so a slip in the script's table shows.
  const refused = {
    x86_64: { socket: 41, socketpair: 53, connect: 42, sendmsg: 46, kill: 62, tgkill: 234, ptrace: 101, unshare: 272 },
    aarch64: {
      socket: 198,
      socketpair: 199,
      connect: 203,
      sendmsg: 211,
      kill: 129,
      tgkill: 131,
      ptrace: 117,
      unshare: 97,
    },
  };
  const allowed = {
    x86_64: { read: 0, write: 1, close: 3, mmap: 9, mprotect: 10, pipe2: 293, execve: 59, wait4: 61, rename: 82 },
    aarch64: {
      read: 63,
      write: 64,
      close: 57,
      mmap: 222,
      mprotect: 226,
      pipe2: 59,
      execve: 221,
      wait4: 260,
      renameat: 38,
    },
  };
  for (const machine of NAMES) {
    const { arch, column } = MACHINES[machine];
    const code = file(machine);
    for (const [name, number] of Object.entries(refused[machine]))
      assert.equal(answerOf(code, arch, number), EPERM, `${machine}: ${name}`);
    for (const [name, number] of Object.entries(allowed[machine]))
      assert.equal(answerOf(code, arch, number), ALLOW, `${machine}: ${name}`);
    for (const [name, numbers] of Object.entries(REFUSED)) {
      const number = numbers[column];
      if (typeof number === "number") assert.equal(answerOf(code, arch, number), EPERM, `${machine}: ${name}`);
    }
    // io_uring makes sockets without the calls above.
    for (const number of [425, 426, 427]) assert.equal(answerOf(code, arch, number), EPERM, `${machine}: ${number}`);
  }
});

test("git seccomp: a call by another table of numbers, or one newer than the table, gets no further", () => {
  for (const machine of NAMES) {
    const { arch } = MACHINES[machine];
    const code = file(machine);
    const other = MACHINES[machine === "x86_64" ? "aarch64" : "x86_64"].arch;
    // 0x40000003: 32-bit programs on x86_64; there 1 is exit.
    for (const kind of [other, 0x40000003]) assert.equal(answerOf(code, kind, 1), EPERM, `${machine}: ${kind}`);
    assert.equal(answerOf(code, arch, 0x40000000 + 41), EPERM, `${machine}: x32`);
    assert.equal(answerOf(code, arch, LAST_KNOWN), ALLOW, machine);
    assert.equal(answerOf(code, arch, LAST_KNOWN + 1), ENOSYS, machine);
  }
});

test("git seccomp: a call refused for what it is asked: a namespace, a signal by a file, another process's limits, a file emptied or opened to others", () => {
  for (const machine of NAMES) {
    const { arch, column } = MACHINES[machine];
    const code = file(machine);
    const ask = (call: keyof typeof LOOKED_AT, ...args: number[]): number =>
      answerOf(code, arch, LOOKED_AT[call][column]!, args);
    // SIGCHLD alone is a fork; CLONE_VM and the like a thread.
    assert.equal(ask("clone", 17), ALLOW);
    assert.equal(ask("clone", 0x3d0f00), ALLOW);
    for (const namespace of [0x20000, 0x2000000, 0x4000000, 0x8000000, 0x10000000, 0x20000000, 0x40000000])
      assert.equal(ask("clone", 17 | namespace), EPERM, `${machine}: ${namespace.toString(16)}`);
    assert.equal(ask("clone3", 0, 88), ENOSYS);
    // F_GETFD, F_SETFD, F_GETFL and F_SETFL; F_SETOWN, F_SETSIG and F_SETOWN_EX; F_SETLEASE, which makes others wait.
    for (const command of [1, 2, 3, 4]) assert.equal(ask("fcntl", 3, command), ALLOW);
    for (const command of [8, 10, 15, 1024]) assert.equal(ask("fcntl", 3, command), EPERM);
    // TCGETS; FIOSETOWN and SIOCSPGRP; FS_IOC_ENABLE_VERITY, which makes a file read-only for good.
    assert.equal(ask("ioctl", 3, 0x5401), ALLOW);
    for (const command of [0x8901, 0x8902, 0x40806685]) assert.equal(ask("ioctl", 3, command), EPERM);
    // What Landlock asks no right for: opening for neither reading nor writing (3), and emptying a file (O_TRUNC, 0x200)
    // it is not opened to write to. openat2 hides its flags in memory.
    for (const [call, n] of [["open", 1] as const, ["openat", 2] as const]) {
      if (LOOKED_AT[call][column] === null) continue;
      const open = (flags: number): number => ask(call, ...Array<number>(n).fill(5), flags);
      for (const flags of [0, 1, 2, 0x80000, 0x241, 0x242, 0xc1]) assert.equal(open(flags), ALLOW, `${call} ${flags}`);
      for (const flags of [3, 0x203, 0x200, 0x80200, 0x80003]) assert.equal(open(flags), EPERM, `${call} ${flags}`);
    }
    assert.equal(ask("openat2", 5, 5, 5, 24), ENOSYS);
    // A file others may write: git, which wants that where core.sharedRepository says so, goes on without it.
    for (const [call, n] of [
      ["chmod", 1],
      ["fchmod", 1],
      ["fchmodat", 2],
      ["fchmodat2", 2],
    ] as const) {
      if (LOOKED_AT[call][column] === null) continue;
      const change = (mode: number): number => ask(call, ...Array<number>(n).fill(5), mode);
      for (const mode of [0o444, 0o600, 0o644, 0o664, 0o755, 0o2775])
        assert.equal(change(mode), ALLOW, `${call} ${mode}`);
      for (const mode of [0o666, 0o777, 0o4777, 0o002]) assert.equal(change(mode), NOTHING_DONE, `${call} ${mode}`);
    }
    assert.equal(ask("prlimit64", 0, 7), ALLOW);
    assert.equal(ask("prlimit64", 4711, 7), EPERM);
  }
});
