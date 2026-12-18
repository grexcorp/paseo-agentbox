// A test reporter that names each failing test as a GitHub Actions error annotation, which the checks API returns
// even where the job log cannot be read. Writes nothing outside GitHub Actions. Used beside `spec` by `npm test`.
// It names the file but no line: under tsx every test of a .ts file reports line 1. A test that fails only because a
// subtest failed is left out, so the job's few annotations go to the tests that broke.
import { relative } from "node:path";

/** A value for an annotation's message or property, with the characters the workflow command format reserves escaped. */
function escape(text, property) {
  const data = text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return property ? data.replaceAll(":", "%3A").replaceAll(",", "%2C") : data;
}

/** The annotation line for one failing test. */
export function annotation({ name, file, details }, cwd = process.cwd()) {
  const where = file ? `file=${escape(relative(cwd, file), true)},` : "";
  const error = details?.error;
  const cause = error?.cause instanceof Error ? error.cause : error;
  const message = (cause?.message ?? String(cause ?? "failed")).split("\n")[0];
  return `::error ${where}title=${escape(name, true)}::${escape(message, false)}\n`;
}

export default async function* githubAnnotations(source) {
  const on = Boolean(process.env.GITHUB_ACTIONS);
  for await (const event of source) {
    if (on && event.type === "test:fail" && event.data.details?.error?.failureType !== "subtestsFailed")
      yield annotation(event.data);
  }
}
