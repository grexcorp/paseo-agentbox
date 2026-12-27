// The one refusal of a run of many test files on a machine short of memory, for scripts/test.mjs (`npm test`, and with
// it scripts/seed-sweep.sh and upstream-watch's collect.sh) and scripts/test-touched.mjs: such a run beside other
// sessions' work has taken a shared machine down. scripts/locked.sh only waits for the little one command needs.
import { freemem } from "node:os";

/** The available memory below which no run of many test files starts outside CI. */
export const MANY_TESTS_BYTES = 8 * 2 ** 30;

/** The exit code of a refused run (sysexits' EX_TEMPFAIL), so its callers tell it from failing tests. */
export const REFUSED = 75;

/**
 * Why a run of many test files must not start with `available` bytes of memory, as one sentence with what to do
 * instead; null when it may: enough memory, in CI (`CI` set), or `TESTS_DESPITE_LOW_MEMORY=1` in `env`.
 */
export function refusal(available, env) {
  if (env.CI || env.TESTS_DESPITE_LOW_MEMORY === "1" || available >= MANY_TESTS_BYTES) return null;
  const gb = (bytes) => (Math.floor((bytes / 2 ** 30) * 10) / 10).toFixed(1);
  return (
    `Not run: many test files at once need ${gb(MANY_TESTS_BYTES)} GB of available memory, there are ${gb(available)} GB; ` +
    "run only the test file you changed (scripts/locked.sh node --import tsx --test test/<file>.test.ts), before a " +
    "push npm run test:before-push, and leave the rest to CI (CONTRIBUTING.md says how to run them anyway)."
  );
}

/**
 * Ends this process with `REFUSED` and the sentence when `refusal` gives one. Goes by the machine's available memory
 * (`os.freemem()`, `MemAvailable` on Linux), not by a container's limit: what runs short is the machine all share.
 */
export function refuseOnLowMemory() {
  const why = refusal(freemem(), process.env);
  if (why === null) return;
  console.error(why);
  process.exit(REFUSED);
}
