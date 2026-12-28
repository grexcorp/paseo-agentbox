// Types for box-mode/git-seccomp.mjs, so the TypeScript tests can import it.
/** A call's number on x86_64 and on aarch64, null where there is none. */
type Numbers = readonly (number | null)[];
export type Machine = "x86_64" | "aarch64";
type LookedAt =
  | "clone"
  | "clone3"
  | "open"
  | "openat"
  | "openat2"
  | "chmod"
  | "fchmod"
  | "fchmodat"
  | "fchmodat2"
  | "fcntl"
  | "ioctl"
  | "prlimit64";
export const REFUSED: Readonly<Record<string, Numbers>>;
export const LOOKED_AT: Readonly<Record<LookedAt, Numbers>>;
export const LAST_KNOWN: number;
export const MACHINES: Readonly<Record<Machine, { arch: number; column: 0 | 1 }>>;
export function gitFilter(machine: Machine): Buffer;
