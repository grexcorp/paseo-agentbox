// The test reporter of `npm run test:touched`: one line per file (pass or FAIL, with its count of top-level tests),
// then only the failing tests, each with its file and message. A test that fails only because a subtest failed is
// left out, so the list names the tests that broke. A file that fails as a whole (it cannot load, or its process
// ends early) has no message of its own, so its output to stderr stands under it. Writes once the run ends.
import { relative } from "node:path";

/** The message of a failing test's error, as Node gives it, indented under the test's line. */
function message(details) {
  const error = details?.error;
  const cause = error?.cause ?? error;
  const text = cause instanceof Error ? cause.message : String(cause ?? "failed");
  const end = error?.signal ? ` (signal ${error.signal})` : error?.exitCode ? ` (exit code ${error.exitCode})` : "";
  return `${text}${end}`.replace(/^/gm, "  ");
}

export default async function* fileLines(source) {
  const files = new Map();
  const failures = [];
  const stderr = new Map();
  for await (const { type, data } of source) {
    if (!data?.file) continue;
    // Node names the file of a test's output relative to the run's folder, of a test absolute.
    const file = relative(process.cwd(), data.file);
    if (type === "test:stderr") stderr.set(file, (stderr.get(file) ?? "") + data.message);
    if (type !== "test:pass" && type !== "test:fail") continue;
    const count = files.get(file) ?? { tests: 0, failed: 0 };
    files.set(file, count);
    if (data.nesting === 0) {
      count.tests++;
      if (type === "test:fail") count.failed++;
    }
    if (type === "test:fail" && data.details?.error?.failureType !== "subtestsFailed")
      failures.push(
        `✖ ${file}: ${data.name}\n${message(data.details)}\n` +
          (data.nesting === 0 && data.name === file && stderr.has(file)
            ? `${stderr.get(file).trimEnd().replace(/^/gm, "  ")}\n`
            : ""),
      );
  }
  for (const [file, { tests, failed }] of [...files].sort(([a], [b]) => (a < b ? -1 : 1)))
    yield failed > 0 ? `FAIL ${file} (${tests} tests, ${failed} failed)\n` : `pass ${file} (${tests} tests)\n`;
  if (failures.length > 0) yield `\n${failures.join("")}`;
}
