// Types for scripts/package-copy.mjs, so the TypeScript tests can import it.
export function packageCopy(root: string): Promise<string>;
export function withPackageCopy<T>(root: string, fn: (copy: string) => Promise<T>): Promise<T>;
