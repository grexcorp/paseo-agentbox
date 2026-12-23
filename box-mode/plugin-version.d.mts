// Types for box-mode/plugin-version.mjs, so the TypeScript tests can import it.
export function exactVersion(value: unknown): string | undefined;
export function compareExact(a: string, b: string): number;
export function plainLine(text: string): string;
export function answer(command: string, input: string, a?: string, b?: string): string | undefined;
