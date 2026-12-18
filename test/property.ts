// Seed and number of runs for every random test, the one module that reads `FC_SEED` and `FC_RUNS` (the lint rule
// invariant/seed-range, lint-rules/seed-range.mjs, holds every other file to it). Each file names its default seed and runs, fixed so that
// `npm test` repeats exactly; `FC_SEED` and `FC_RUNS` set seed and runs for one call, for example
// `FC_SEED=7 FC_RUNS=1000 npm test`, and a value out of range fails the test.
import { randomInt } from "node:crypto";

/** The seeds `FC_SEED` takes: fast-check's 32 bits with sign. CI draws its seed here (`randomSeed`). */
export const SEED_MIN = -(2 ** 31);
export const SEED_MAX = 2 ** 31 - 1;

export interface PropertyOptions {
  seed: number;
  numRuns: number;
}

/** Seed and runs from `FC_SEED` and `FC_RUNS`, each the file's default (`defaults`) when unset or empty. */
export function propertyOptions(defaults: PropertyOptions, env: NodeJS.ProcessEnv = process.env): PropertyOptions {
  return {
    seed: integer(env, "FC_SEED", defaults.seed, SEED_MIN, SEED_MAX),
    numRuns: integer(env, "FC_RUNS", defaults.numRuns, 1, 1_000_000),
  };
}

/** A new seed from the range `FC_SEED` takes, for CI's run of every random test. */
export function randomSeed(): number {
  return randomInt(SEED_MIN, SEED_MAX + 1);
}

/** The variable as a whole number within the bounds, the default when it is unset or empty; else the test fails. */
function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = /^-?[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(raw)}`);
  }
  return value;
}
