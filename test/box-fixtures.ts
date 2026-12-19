import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * The box command fixtures (test/fixtures/box-*.mjs) as the tests start them: copied once per test process into a
 * fresh folder of its own (mkdtemp makes it 0700, under the temp folder), each 0755. The check before each start
 * (B26, server/program-check.ts) refuses a program in a folder group or others may write; a checkout can lie in one,
 * so the tests start these copies, with rights they know, and never loosen the rule.
 */

let folder: string | undefined;

/** The path of a copy of `test/fixtures/<name>`, safe by B26's rule. */
export function boxFixture(name: string): string {
  folder ??= mkdtempSync(join(tmpdir(), "av-box-fixtures-"));
  const path = join(folder, name);
  if (!existsSync(path)) {
    copyFileSync(join(import.meta.dirname, "fixtures", name), path);
    chmodSync(path, 0o755);
  }
  return path;
}

/** A box command laid out so that B26's check refuses it, and how to make it safe again. */
export interface UnsafeLayout {
  /** What is wrong, for the assert messages. */
  what: string;
  /** The path the daemon's variable names. */
  program: string;
  /** The log line's part after the runner's name: the part the check names and why. */
  refusal: string;
  /** Fixes the rights (or puts the file in place of a folder), so the next run starts it. */
  repair(): void;
}

/**
 * The layouts a test user can make on disk that B26's check refuses, each around a copy of `test/fixtures/<name>` in
 * a fresh folder of its own: a file group or others may write, a folder others may write without the sticky bit, a
 * symlink in such a folder, a folder instead of a file.
 */
export function unsafeLayouts(name: string): UnsafeLayout[] {
  const fresh = () => mkdtempSync(join(tmpdir(), "av-box-unsafe-"));
  const copy = (to: string, mode: number) => {
    copyFileSync(join(import.meta.dirname, "fixtures", name), to);
    chmodSync(to, mode);
  };
  const layouts: UnsafeLayout[] = [];
  for (const [what, mode] of [
    ["a file group may write", 0o775],
    ["a file others may write", 0o757],
  ] as const) {
    const program = join(fresh(), "box");
    copy(program, mode);
    layouts.push({
      what,
      program,
      refusal: `${program} is writable by group or others`,
      repair: () => chmodSync(program, 0o755),
    });
  }
  {
    const open = join(fresh(), "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const program = join(open, "box");
    copy(program, 0o755);
    layouts.push({
      what: "a folder others may write, without the sticky bit",
      program,
      refusal: `${open} is writable by group or others`,
      repair: () => chmodSync(open, 0o755),
    });
  }
  {
    const dir = fresh();
    const real = join(dir, "real");
    copy(real, 0o755);
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const program = join(open, "box");
    symlinkSync(real, program);
    layouts.push({
      what: "a symlink in a folder others may write",
      program,
      refusal: `${open} is writable by group or others`,
      repair: () => chmodSync(open, 0o755),
    });
  }
  {
    const program = join(fresh(), "box");
    mkdirSync(program);
    layouts.push({
      what: "a folder instead of a file",
      program,
      refusal: `${program} is not a regular file`,
      repair: () => {
        rmdirSync(program);
        copy(program, 0o755);
      },
    });
  }
  return layouts;
}
