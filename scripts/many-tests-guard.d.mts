// Types for scripts/many-tests-guard.mjs, so the TypeScript tests can import it.
export const MANY_TESTS_BYTES: number;
export const REFUSED: number;
export function refusal(available: number, env: Record<string, string | undefined>): string | null;
export function refuseOnLowMemory(): void;
