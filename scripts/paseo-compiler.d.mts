// Types for scripts/paseo-compiler.mjs, so the TypeScript scripts can import it.
export function compilePackage(): Promise<{ clientBundle: string; serverBundle: string; problem: string | null }>;
export function bundleLoader(): Promise<(bundle: string) => unknown>;
