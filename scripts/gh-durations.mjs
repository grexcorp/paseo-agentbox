// A test reporter that names, at the end of a run, the time of each test file and of each of its top-level tests in
// one GitHub Actions notice annotation, which the checks API returns even where the job log cannot be read (a step
// may carry only ten notices, so it is one). Writes nothing outside GitHub Actions. Used beside `spec` by
// `npm run test:box-mode`, whose job is the slowest. A file's time is the sum of its top-level tests; the first of
// them holds the file's `before` hooks, as Node counts them; `after` hooks count nowhere.
import { relative } from "node:path";
import { escape } from "./gh-annotations.mjs";

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

export default async function* githubDurations(source) {
  if (!process.env.GITHUB_ACTIONS) {
    for await (const _event of source);
    return;
  }
  /** Per file, its top-level tests in the order they ended, each with its time in milliseconds. */
  const files = new Map();
  for await (const event of source) {
    if ((event.type !== "test:pass" && event.type !== "test:fail") || event.data.nesting !== 0) continue;
    const file = event.data.file ? relative(process.cwd(), event.data.file) : "(no file)";
    if (!files.has(file)) files.set(file, []);
    files.get(file).push({ name: event.data.name, ms: event.data.details?.duration_ms ?? 0 });
  }
  if (files.size === 0) return;
  const sum = (tests) => tests.reduce((total, { ms }) => total + ms, 0);
  const lines = [...files]
    .sort(([, a], [, b]) => sum(b) - sum(a))
    .flatMap(([file, tests]) => [
      `${seconds(sum(tests))} ${file}`,
      ...tests.map(({ name, ms }) => `  ${seconds(ms)} ${name}`),
    ]);
  yield `::notice title=Test durations::${escape(lines.join("\n"), false)}\n`;
}
