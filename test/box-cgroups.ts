import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A box's control group in a test: bytes of its programs' own memory, of what they share and of what Linux swapped out of
 * both (null for a kernel that doesn't count it, `unread` for a file that can't be read), how much of that was read back
 * and stands in memory too, its limit, `max` for none, how long its programs ran, in ms, and how many the kernel ended as
 * memory ran out, null for a kernel that doesn't say.
 */
export interface GroupFixture {
  own: number;
  shared?: number;
  swapped?: number | null | "unread";
  readBack?: number;
  limit: number | "max";
  ran?: number;
  ended?: number | null;
}

/** How many groups `putCgroup` took away. */
let gone = 0;

/** Where Podman says the control group of `container` stands, as with a systemd user manager. */
export const cgroupOf = (container: string): string =>
  `/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-${createHash("sha256").update(container).digest("hex")}.scope`;

/**
 * Writes the kernel's files of the control group of `container` below `root`; null takes the group away, so the next one
 * is another, as after a stop of the box.
 */
export function putCgroup(root: string, container: string, group: GroupFixture | null): void {
  const folder = join(root, cgroupOf(container));
  if (group === null) {
    // Moved aside, not removed: a disk may give the number of a folder that is gone to the next one, the kernel does not.
    if (existsSync(folder)) renameSync(folder, join(root, `gone-${gone++}`));
    return;
  }
  mkdirSync(folder, { recursive: true });
  const { own, shared = 0, swapped = 0, readBack = 0, limit, ran = 0, ended = 0 } = group;
  // The files the kernel keeps in memory to read them faster (`file`) hold what is shared, too.
  writeFileSync(
    join(folder, "memory.stat"),
    `anon ${own}\nfile ${shared + 7_000_000}\nkernel 1000\nshmem ${shared}\nfile_mapped 5\nswapcached ${readBack}\n`,
  );
  writeFileSync(join(folder, "memory.max"), `${limit}\n`);
  const swap = join(folder, "memory.swap.current");
  rmSync(swap, { recursive: true, force: true });
  if (swapped === "unread") mkdirSync(swap);
  else if (swapped !== null) writeFileSync(swap, `${swapped}\n`);
  writeFileSync(join(folder, "cpu.stat"), `usage_usec ${ran * 1000}\nuser_usec 5\nsystem_usec 7\n`);
  // `oom` counts the times the box was at its limit, `oom_kill` the programs ended, also when the host had none left.
  if (ended === null) rmSync(join(folder, "memory.events"), { force: true });
  else writeFileSync(join(folder, "memory.events"), `low 0\nhigh 0\nmax 90\noom 0\noom_kill ${ended}\n`);
}

/** The limit the group of `container` has now, as `podman update` left it. */
export const limitIn = (root: string, container: string): string =>
  readFileSync(join(root, cgroupOf(container), "memory.max"), "utf8").trim();

/** Gives the group of `container` another limit, as `podman update` does. */
export const setLimit = (root: string, container: string, limit: number): void =>
  writeFileSync(join(root, cgroupOf(container), "memory.max"), `${limit}\n`);
