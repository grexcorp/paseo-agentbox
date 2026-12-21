// Types for box-mode/providers.mjs, so the plugin and the TypeScript tests can import it.
export const BOX_MODE_PROVIDERS: readonly string[];
export const PASEO_PROVIDERS: readonly string[];
export function fitsOverride(entry: unknown): boolean;
export function unguardedProvider(providers: unknown, guard: string): string | undefined;
