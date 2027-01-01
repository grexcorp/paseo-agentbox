// Types for scripts/test-parts.mjs, so the TypeScript tests can import it.
export function partOf(files: string[], index: number, total: number, sizeOf?: (file: string) => number): string[];
export function chosenPart(files: readonly string[], arg: string): string[] | null;
