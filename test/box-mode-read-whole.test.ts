// BM25: a shell script that hands PASEO_HOME to the boxes' user reads nothing from its file once its first step ran
// (docs/classes/read-after-handover.md says why, which scripts are found and how the form is checked).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SKIPPED = new Set(["node_modules", ".git", "tmp"]);
const LAST = 'main "$@"; exit';

/** Every `.sh` file in the repo (outside node_modules, .git and tmp) that hands a file over by `podman unshare chown`. */
function scriptsHandingOver(): string[] {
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
function whyReadOn(text: string): string | undefined {
  const lines = text.trimEnd().split("\n");
  const last = lines.pop();
  if (last !== LAST) return `its last line is ${JSON.stringify(last)}, not ${LAST}`;
  const dir = mkdtempSync(join(tmpdir(), "read-whole-"));
  try {
    const body = join(dir, "body.sh");
    writeFileSync(body, lines.join("\n") + "\n");
    const options = {
      cwd: dir,
      env: { PATH: join(dir, "no-programs"), HOME: dir },
      encoding: "utf8",
      timeout: 10_000,
    } as const;
    const traced = spawnSync("/bin/sh", ["-x", body], options);
    const ran = `${traced.stdout}${traced.stderr}`.trim();
    if (traced.status !== 0 || ran !== "") {
      return `it runs commands before main (status ${traced.status}): ${ran.split("\n").slice(0, 3).join(" | ")}`;
    }
    const defined = spawnSync("/bin/sh", ["-c", '. "$1" && command -V main', "sh", body], options);
    if (defined.status !== 0 || !/function/.test(defined.stdout)) return "it defines no function main";
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("box mode: the scripts that hand PASEO_HOME over are found, setup.sh among them", () => {
  const found = scriptsHandingOver();
  assert.ok(found.includes("box-mode/setup.sh"), `found: ${found.join(", ")}`);
});

test("box mode: a script that hands PASEO_HOME over is read whole before its first step runs", () => {
  for (const script of scriptsHandingOver()) {
    assert.equal(whyReadOn(readFileSync(join(ROOT, script), "utf8")), undefined, script);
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
  assert.equal(whyReadOn(form), undefined);
  assert.match(whyReadOn(form.replace("main() {", "set -eu\nmain() {")) ?? "", /runs commands before main/);
  assert.match(whyReadOn(form.replace("main() {", "here=x\nmain() {")) ?? "", /runs commands before main/);
  assert.match(whyReadOn(form.replace(LAST, 'main "$@"')) ?? "", /not main/);
  assert.match(whyReadOn(form.replace(LAST, `${LAST}\necho after`)) ?? "", /not main/);
  assert.match(whyReadOn(form.replaceAll("main() {", "start() {")) ?? "", /defines no function main/);
});
