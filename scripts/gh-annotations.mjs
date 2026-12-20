// A test reporter that names each failing test as a GitHub Actions error annotation, which the checks API returns
// even where the job log cannot be read. Writes nothing outside GitHub Actions. Used beside `spec` by `npm test`.
// It names the file but no line: under tsx every test of a .ts file reports line 1. A test that fails only because a
// subtest failed is left out, so the job's few annotations go to the tests that broke. A red random test (fast-check)
// names its seed, the stress job's round (`SEED_SWEEP_ROUND`, set by scripts/seed-sweep.sh) and the first violation.
import { relative } from "node:path";

/** A value for an annotation's message or property, with the characters the workflow command format reserves escaped. */
export function escape(text, property) {
  const data = text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return property ? data.replaceAll(":", "%3A").replaceAll(",", "%2C") : data;
}

/** The longest message of a red random test's annotation, in characters. */
const PROPERTY_MESSAGE_MAX = 200;

/**
 * For fast-check's error (`Property failed after N tests`, then `{ seed: S, path: ... }`): the first line with the
 * seed, the round and the failing run's first violation (the line under `Violations:`, else the run's first line),
 * cut to `PROPERTY_MESSAGE_MAX`. Any other error: undefined.
 */
function propertyMessage(error, round) {
  const [first, second] = String(error?.message ?? "").split("\n");
  const seed = /^\{ seed: (-?\d+),/.exec(second ?? "")?.[1];
  if (!/^Property failed after \d+ tests$/.test(first) || seed === undefined) return undefined;
  const lines = String(error.cause instanceof Error ? error.cause.message : (error.cause ?? "")).split("\n");
  const below = lines.indexOf("Violations:");
  const violation = (below >= 0 ? lines[below + 1] : lines[0])?.trim();
  const message = `${first}, seed ${seed}${round ? `, round ${round}` : ""}${violation ? `: ${violation}` : ""}`;
  return message.length > PROPERTY_MESSAGE_MAX ? `${message.slice(0, PROPERTY_MESSAGE_MAX - 1)}…` : message;
}

/** The annotation line for one failing test. */
export function annotation({ name, file, details }, cwd = process.cwd(), round = process.env.SEED_SWEEP_ROUND) {
  const where = file ? `file=${escape(relative(cwd, file), true)},` : "";
  const error = details?.error;
  const cause = error?.cause instanceof Error ? error.cause : error;
  const message = propertyMessage(cause, round) ?? (cause?.message ?? String(cause ?? "failed")).split("\n")[0];
  return `::error ${where}title=${escape(name, true)}::${escape(message, false)}\n`;
}

export default async function* githubAnnotations(source) {
  const on = Boolean(process.env.GITHUB_ACTIONS);
  for await (const event of source) {
    if (on && event.type === "test:fail" && event.data.details?.error?.failureType !== "subtestsFailed")
      yield annotation(event.data);
  }
}
