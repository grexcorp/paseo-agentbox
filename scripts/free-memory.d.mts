// Types for scripts/free-memory.mjs, so the TypeScript tests can import it.
export const PER_RUN: number;
export function freeMemory(root?: string, machine?: () => number): number;
export function stillToTake(need: number, pids: number[], all?: Map<number, { parent: number; rss: number }>): number;
