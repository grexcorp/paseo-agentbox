import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A box's control group in a test: bytes of its programs' own memory, of what they share, its limit, `max` for none, and
 * how long its programs ran, in ms.
 */
export interface GroupFixture {
  own: number;
  shared?: number;
  limit: number | "max";
  ran?: number;
}

/** Where Podman says the control group of `container` stands, as with a systemd user manager. */
export const cgroupOf = (container: string): string =>
  `/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-${createHash("sha256").update(container).digest("hex")}.scope`;

/** Writes the kernel's files of the control group of `container` below `root`; null takes the group away. */
export function putCgroup(root: string, container: string, group: GroupFixture | null): void {
  const folder = join(root, cgroupOf(container));
  if (group === null) return rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const { own, shared = 0, limit, ran = 0 } = group;
  // The files the kernel keeps in memory to read them faster (`file`) hold what is shared, too.
  writeFileSync(
    join(folder, "memory.stat"),
    `anon ${own}\nfile ${shared + 7_000_000}\nkernel 1000\nshmem ${shared}\nfile_mapped 5\n`,
  );
  writeFileSync(join(folder, "memory.max"), `${limit}\n`);
  writeFileSync(join(folder, "cpu.stat"), `usage_usec ${ran * 1000}\nuser_usec 5\nsystem_usec 7\n`);
}

/** The limit the group of `container` has now, as `podman update` left it. */
export const limitIn = (root: string, container: string): string =>
  readFileSync(join(root, cgroupOf(container), "memory.max"), "utf8").trim();

/** Gives the group of `container` another limit, as `podman update` does. */
export const setLimit = (root: string, container: string, limit: number): void =>
  writeFileSync(join(root, cgroupOf(container), "memory.max"), `${limit}\n`);
