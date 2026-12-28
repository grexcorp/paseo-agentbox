// Writes the seccomp filters of box mode's git wrapper (box-mode/bin/git), one file for each kind of computer:
// box-mode/git-seccomp.x86_64.bpf and box-mode/git-seccomp.aarch64.bpf, classic BPF as `setpriv --seccomp-filter` loads
// it (`struct sock_filter`, 8 bytes each). Run after a change of the table and commit both files;
// test/box-mode-git-seccomp.test.ts fails while they differ.
//
// It lies beside the two files, so whoever has only the npm package can make them again: in the package's folder,
// `node box-mode/git-seccomp.mjs --check` (Node alone, no other package) compares them and writes nothing.
//
// A box writes a repository's settings, by which git can be brought to start the loader on a file of the repository, so
// the filter takes from git, and from all it starts, what git does not need and what reaches past its files: Landlock
// holds the files, but no socket, no signal, no file's owner or mode, and no way to open a file without reading or writing
// it. What is not named here stays allowed.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Each call that is refused (EPERM), with its number on x86_64 and on aarch64; null where there is none. */
export const REFUSED = {
  // Sockets, also the Podman socket and the daemon's own; io_uring can make and use one without these calls.
  ...{ socket: [41, 198], socketpair: [53, 199], connect: [42, 203], bind: [49, 200], listen: [50, 201] },
  ...{ accept: [43, 202], accept4: [288, 242], sendto: [44, 206], sendmsg: [46, 211], sendmmsg: [307, 269] },
  ...{ recvfrom: [45, 207], recvmsg: [47, 212], recvmmsg: [299, 243] },
  ...{ io_uring_setup: [425, 425], io_uring_enter: [426, 426], io_uring_register: [427, 427] },
  // Signals to the daemon, which has the same user.
  ...{ kill: [62, 129], tkill: [200, 130], tgkill: [234, 131] },
  ...{ rt_sigqueueinfo: [129, 138], rt_tgsigqueueinfo: [297, 240] },
  ...{ pidfd_send_signal: [424, 424], pidfd_open: [434, 434], pidfd_getfd: [438, 438] },
  // Another process's memory, limits and place on the processors.
  ...{ ptrace: [101, 117], process_vm_readv: [310, 270], process_vm_writev: [311, 271], kcmp: [312, 272] },
  ...{ process_madvise: [440, 440], process_mrelease: [448, 448] },
  ...{ migrate_pages: [256, 238], move_pages: [279, 239], setpriority: [141, 140], ioprio_set: [251, 30] },
  ...{ sched_setparam: [142, 118], sched_setscheduler: [144, 119], sched_setaffinity: [203, 122] },
  sched_setattr: [314, 274],
  // Namespaces and mounts.
  ...{ unshare: [272, 97], setns: [308, 268], mount: [165, 40], umount2: [166, 39], pivot_root: [155, 41] },
  ...{ chroot: [161, 51], open_tree: [428, 428], move_mount: [429, 429], fsopen: [430, 430], fsconfig: [431, 431] },
  ...{ fsmount: [432, 432], fspick: [433, 433], mount_setattr: [442, 442] },
  // Memory, queues and keys shared by user, not by file.
  ...{ shmget: [29, 194], shmat: [30, 196], shmctl: [31, 195], semget: [64, 190], semop: [65, 193] },
  ...{ semctl: [66, 191], semtimedop: [220, 192], msgget: [68, 186], msgsnd: [69, 189], msgrcv: [70, 188] },
  ...{ msgctl: [71, 187], mq_open: [240, 180], mq_unlink: [241, 181] },
  ...{ add_key: [248, 217], request_key: [249, 218], keyctl: [250, 219] },
  // What Landlock lets through on files outside the repository, and git does not use.
  ...{ truncate: [76, 45], chown: [92, null], fchown: [93, 55], lchown: [94, null], fchownat: [260, 54] },
  ...{ setxattr: [188, 5], lsetxattr: [189, 6], fsetxattr: [190, 7] },
  ...{ removexattr: [197, 14], lremovexattr: [198, 15], fremovexattr: [199, 16] },
  // The names of files another project makes, which Landlock lets through too.
  ...{ inotify_init: [253, null], inotify_init1: [294, 26], inotify_add_watch: [254, 27] },
  // Parts of the kernel git has no use for.
  ...{ bpf: [321, 280], perf_event_open: [298, 241], userfaultfd: [323, 282], fanotify_init: [300, 262] },
  personality: [135, 92],
};

/**
 * The calls refused by an argument. `clone3` and `openat2` hide their flags from a filter: glibc and musl take `clone`
 * without the first, and git does not use the second.
 */
export const LOOKED_AT = {
  clone: [56, 220],
  clone3: [435, 435],
  open: [2, null],
  openat: [257, 56],
  openat2: [437, 437],
  chmod: [90, null],
  fchmod: [91, 52],
  fchmodat: [268, 53],
  fchmodat2: [452, 452],
  fcntl: [72, 25],
  ioctl: [16, 29],
  prlimit64: [302, 261],
};

/** The last call this table was written for; a later one is answered as by a kernel that does not have it. */
export const LAST_KNOWN = 462;

/** The kinds of computer, by the kernel's name (`uname -m`), with the number a filter knows them by and their column. */
export const MACHINES = { x86_64: { arch: 0xc000003e, column: 0 }, aarch64: { arch: 0xc00000b7, column: 1 } };

const [LOAD, EQUAL, AT_LEAST, ANY_OF, RETURN, KEEP] = [0x20, 0x15, 0x35, 0x45, 0x06, 0x54];
const [ALLOW, EPERM, ENOSYS] = [0x7fff0000, 0x00050001, 0x00050026];
/** The call is not run and answered as if it had been. */
const NOTHING_DONE = 0x00050000;
/** Where `struct seccomp_data` has the call's number, the kind of computer and the low half of an argument. */
const [NUMBER, ARCH, argument] = [0, 4, (n) => 16 + 8 * n];
/** The flags of `clone` that make a namespace. */
const NEW_NAMESPACE = 0x7e020000;
/**
 * What fcntl does by a file that was only opened to read: a signal to any process (F_SETOWN, F_SETSIG, F_SETOWN_EX), and
 * a lease, which makes every other program wait that opens it (F_SETLEASE).
 */
const REFUSED_FCNTL = [8, 10, 15, 1024];
/** And ioctl: such a signal (FIOSETOWN, SIOCSPGRP), and the file made read-only for good (FS_IOC_ENABLE_VERITY). */
const REFUSED_IOCTL = [0x8901, 0x8902, 0x40806685];

/**
 * How a file is opened (3: for neither reading nor writing) and emptied at that. Landlock asks for no right on a file
 * opened by 3, and below ABI 3 for none to empty one: a file opened to be read is emptied too.
 */
const [NO_ACCESS, EMPTIED] = [3, 0x200];
/**
 * The bit of a mode that lets every account of the computer write, also to the Podman socket. Answered as done: git sets it
 * where `core.sharedRepository` or the old file's mode says so, and gives up on an error.
 */
const OTHERS_WRITE = 0o002;

/** The filter for `machine`, a key of `MACHINES`. */
export function gitFilter(machine) {
  const { arch, column } = MACHINES[machine];
  const steps = [];
  const step = (code, value, yes = 0, no = 0) => steps.push([code, yes, no, value]);
  /** Ends with `answer` when the value loaded last is `value` (by `test`). */
  const answer = (value, how, test = EQUAL) => {
    step(test, value, 0, 1);
    step(RETURN, how);
  };
  /** For `call`, where this computer has it: loads its argument `n`, runs `look`, and allows what that let through. */
  const lookAt = (call, n, look) => {
    if (LOOKED_AT[call][column] === null) return;
    const from = steps.length;
    step(EQUAL, LOOKED_AT[call][column]);
    step(LOAD, argument(n));
    look();
    step(RETURN, ALLOW);
    steps[from][2] = steps.length - from - 1;
  };
  step(LOAD, ARCH);
  step(EQUAL, arch, 1, 0);
  step(RETURN, EPERM);
  step(LOAD, NUMBER);
  // x86_64's second set of numbers (x32), which no table here names.
  answer(0x40000000, EPERM, AT_LEAST);
  answer(LAST_KNOWN + 1, ENOSYS, AT_LEAST);
  answer(LOOKED_AT.clone3[column], ENOSYS);
  lookAt("clone", 0, () => answer(NEW_NAMESPACE, EPERM, ANY_OF));
  answer(LOOKED_AT.openat2[column], ENOSYS);
  const opens = () => {
    step(KEEP, NO_ACCESS | EMPTIED);
    for (const flags of [NO_ACCESS, NO_ACCESS | EMPTIED, EMPTIED]) answer(flags, EPERM);
  };
  lookAt("open", 1, opens);
  lookAt("openat", 2, opens);
  const opensToOthers = () => answer(OTHERS_WRITE, NOTHING_DONE, ANY_OF);
  lookAt("chmod", 1, opensToOthers);
  lookAt("fchmod", 1, opensToOthers);
  lookAt("fchmodat", 2, opensToOthers);
  lookAt("fchmodat2", 2, opensToOthers);
  lookAt("prlimit64", 0, () => {
    step(EQUAL, 0, 1, 0);
    step(RETURN, EPERM);
  });
  lookAt("fcntl", 1, () => REFUSED_FCNTL.forEach((command) => answer(command, EPERM)));
  lookAt("ioctl", 1, () => REFUSED_IOCTL.forEach((command) => answer(command, EPERM)));
  for (const numbers of Object.values(REFUSED)) if (numbers[column] !== null) answer(numbers[column], EPERM);
  step(RETURN, ALLOW);
  const bytes = Buffer.alloc(8 * steps.length);
  steps.forEach(([code, yes, no, value], i) => {
    bytes.writeUInt16LE(code, 8 * i);
    bytes.writeUInt8(yes, 8 * i + 2);
    bytes.writeUInt8(no, 8 * i + 3);
    bytes.writeUInt32LE(value, 8 * i + 4);
  });
  return bytes;
}

/** Whether the file at `path` is `filter`, byte for byte; one that can't be read is not. */
function isFilter(path, filter) {
  try {
    return readFileSync(path).equals(filter);
  } catch {
    return false;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === "--check";
  if (args.length > 0 && !check) {
    console.error("usage: node box-mode/git-seccomp.mjs [--check]");
    process.exit(2);
  }
  for (const machine of Object.keys(MACHINES)) {
    const name = `box-mode/git-seccomp.${machine}.bpf`;
    const path = join(import.meta.dirname, `git-seccomp.${machine}.bpf`);
    const filter = gitFilter(machine);
    if (!check) writeFileSync(path, filter);
    else if (isFilter(path, filter)) console.log(`${name}: the same, byte for byte`);
    else {
      console.log(`${name}: not what this script makes`);
      process.exitCode = 1;
    }
  }
}
