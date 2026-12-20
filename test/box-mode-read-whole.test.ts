// A shell script that hands PASEO_HOME to the boxes' user reads nothing from its file afterwards. dash reads a script
// in blocks (8 KB) from the open file as it runs, and such a script may run from the plugin's folder, which then lies
// in PASEO_HOME and belongs to the boxes' user: a block read after the handover would be theirs to write, run as the
// host user. So its whole body stands in functions and its last line is `main "$@"; exit`: the shell has read the
// whole file before the first step runs, and the `exit` on the same line ends it before it reads on.
// Which scripts hand PASEO_HOME over: every `.sh` file in the repo with a line (not a comment) that runs `chown`
// through `podman unshare`, the host user's one way to give a file to a uid of its namespace. A chown reached another
// way (a helper, a variable holding the command) is not found.
// The form is checked by the shell itself: the file without its last line, run with xtrace and no PATH, traces no
// command (a function definition is none) and leaves `main` defined.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SKIPPED = new Set(["node_modules", ".git", "tmp"]);
const LAST = 'main "$@"; exit';

/** Every `.sh` file in the repo (outside node_modules, .git and tmp) that hands a file over by `podman unshare chown`. */
function handingOver(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) walk(path);
      } else if (entry.name.endsWith(".sh")) {
        const code = readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => !line.trimStart().startsWith("#"));
        if (code.some((line) => /\bpodman\s+unshare\b.*\bchown\b/.test(line))) found.push(relative(ROOT, path));
      }
    }
  };
  walk(ROOT);
  return found.sort();
}

/** Why the shell would read from `text`'s file after its first step ran, or undefined when it would not. */
function readsOn(text: string): string | undefined {
  const lines = text.trimEnd().split("\n");
  const last = lines.pop();
  if (last !== LAST) return `its last line is ${JSON.stringify(last)}, not ${LAST}`;
  const dir = mkdtempSync(join(tmpdir(), "read-whole-"));
  const body = join(dir, "body.sh");
  writeFileSync(body, lines.join("\n") + "\n");
  const env = { PATH: join(dir, "no-programs"), HOME: dir };
  const traced = spawnSync("/bin/sh", ["-x", body], { cwd: dir, env, encoding: "utf8", timeout: 10_000 });
  const ran = `${traced.stdout}${traced.stderr}`.trim();
  if (traced.status !== 0 || ran !== "") {
    return `it runs commands before main (status ${traced.status}): ${ran.split("\n").slice(0, 3).join(" | ")}`;
  }
  const defined = spawnSync("/bin/sh", ["-c", '. "$1" && command -V main', "sh", body], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
  if (defined.status !== 0 || !/function/.test(defined.stdout)) return "it defines no function main";
  return undefined;
}

test("box mode: the scripts that hand PASEO_HOME over are found, setup.sh among them", () => {
  assert.ok(handingOver().includes("box-mode/setup.sh"), `found: ${handingOver().join(", ")}`);
});

test("box mode: a script that hands PASEO_HOME over is read whole before its first step runs", () => {
  for (const script of handingOver()) {
    assert.equal(readsOn(readFileSync(join(ROOT, script), "utf8")), undefined, script);
  }
});

test("the read-whole check refuses a step at the top level, a last line without exit, and no main; passes the form", () => {
  const form = [
    "#!/bin/sh",
    "# a comment",
    "helper() {",
    "  cat <<END",
    "$1",
    "END",
    "}",
    "main() {",
    "  set -eu",
    '  helper "$@"',
    "}",
    LAST,
    "",
  ].join("\n");
  assert.equal(readsOn(form), undefined);
  assert.match(readsOn(form.replace("main() {", "set -eu\nmain() {")) ?? "", /runs commands before main/);
  assert.match(readsOn(form.replace("main() {", "here=x\nmain() {")) ?? "", /runs commands before main/);
  assert.match(readsOn(form.replace(LAST, 'main "$@"')) ?? "", /not main/);
  assert.match(readsOn(form.replace(LAST, `${LAST}\necho after`)) ?? "", /not main/);
  assert.match(readsOn(form.replaceAll("main() {", "start() {")) ?? "", /defines no function main/);
});
