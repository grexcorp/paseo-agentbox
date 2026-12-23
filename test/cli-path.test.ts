// The one rule for the CLI wrapper's folder in a PATH (server/cli-path.mjs): the setup checklist asks it directly,
// box-mode/setup.sh through box-mode/check-cli-path.mjs, and both judge alike in every case.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliFolderFirst } from "../server/cli-path.mjs";
import { cliFolder, executable, libDir, machine, onArgs, REFUSED, setup, type Machine } from "./box-mode-machine";

/** A folder in `m` with `paseo` in it, made by `make`. */
function folder(m: Machine, name: string, make: (file: string) => void): string {
  const dir = join(m.dir, name);
  mkdirSync(dir);
  make(join(dir, "paseo"));
  return dir;
}
const program = (file: string) => executable(file, "#!/bin/sh\nexit 0\n");

const CASES: ReadonlyArray<[what: string, path: (m: Machine) => string, before: string | null | "first"]> = [
  ["the folder first", (m) => `${cliFolder(m)}:/usr/bin`, "first"],
  ["the folder after folders without a paseo", (m) => `/usr/bin:/nowhere:${cliFolder(m)}`, "first"],
  ["another paseo before it", (m) => `${folder(m, "own", program)}:${cliFolder(m)}`, "own"],
  ["another paseo and no folder", (m) => `/usr/bin:${folder(m, "own", program)}`, "own"],
  ["neither", () => "/usr/bin:/bin", null],
  [
    "an older setup's link to the wrapper before it",
    (m) =>
      `${folder(m, "old", (file) => {
        mkdirSync(join(libDir(m), "box-mode"), { recursive: true });
        program(join(libDir(m), "box-mode", "paseo-cli.sh"));
        symlinkSync(join(libDir(m), "box-mode", "paseo-cli.sh"), file);
      })}:${cliFolder(m)}`,
    "first",
  ],
  [
    "a link to another program before it",
    (m) => `${folder(m, "link", (file) => symlinkSync("/bin/true", file))}:${cliFolder(m)}`,
    "link",
  ],
  [
    "a paseo that can't be run before it",
    (m) => `${folder(m, "text", (file) => writeFileSync(file, "x"))}:${cliFolder(m)}`,
    "first",
  ],
  ["a folder named paseo before it", (m) => `${folder(m, "dir", (file) => mkdirSync(file))}:${cliFolder(m)}`, "first"],
  ["the folder with a slash at its end", (m) => `${cliFolder(m)}/`, null],
  ["empty entries before it", (m) => `::${cliFolder(m)}:`, "first"],
  ["a folder with a space and a dollar sign", (m) => `${folder(m, "a $HOME b", program)}:${cliFolder(m)}`, "a $HOME b"],
];

for (const [what, pathOf, expected] of CASES) {
  test(`B175: the checklist's rule and setup.sh judge a PATH alike: ${what}`, () => {
    const m = machine();
    const path = pathOf(m);
    const before = expected === null || expected === "first" ? null : join(m.dir, expected);
    assert.deepEqual(cliFolderFirst(path, libDir(m)), expected === "first" ? { ok: true } : { ok: false, before });

    // setup's own PATH stays as it is: only --cli-path is judged.
    const r = setup(m, [...onArgs(m), "--cli-path", path]);
    if (expected === "first") return assert.equal(r.status, 0, r.stderr);
    assert.equal(r.status, REFUSED, r.stdout + r.stderr);
    const where = before === null ? "into" : `before ${before} in`;
    assert.ok(r.stderr.includes(`Box mode setup: put ${cliFolder(m)} ${where} your PATH, `), r.stderr);
  });
}

test("B175: a relative entry is looked up from the folder given", () => {
  const m = machine();
  folder(m, "own", program);
  assert.deepEqual(cliFolderFirst(`own:${cliFolder(m)}`, libDir(m), m.dir), { ok: false, before: "own" });
  assert.deepEqual(cliFolderFirst(`own:${cliFolder(m)}`, libDir(m), "/nowhere"), { ok: true });
});

test("B175: --cli-path stands in no unit and not in what update reads again, and no program is looked up on it", () => {
  const m = machine();
  const own = folder(m, "tools", program);
  for (const tool of ["node", "podman", "systemctl"])
    executable(join(own, tool), `#!/bin/sh\ntouch '${m.dir}/looked-up'\nexit 1\n`);
  const r = setup(m, [...onArgs(m), "--cli-path", `${cliFolder(m)}:${own}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.throws(() => readFileSync(join(m.dir, "looked-up")));
  const args = readFileSync(join(libDir(m), "state", "args"), "utf8");
  assert.equal(args, `${onArgs(m).slice(1).join("\n")}\n`);
  assert.ok(!readFileSync(join(libDir(m), "state", "setup.env"), "utf8").includes(own));
  assert.ok(
    !readFileSync(join(m.user, ".config", "systemd", "user", "paseo-box-daemon.service"), "utf8").includes(own),
  );
});
