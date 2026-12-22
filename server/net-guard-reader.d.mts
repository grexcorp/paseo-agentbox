// Types for server/net-guard-reader.mjs, so the TypeScript code can import it.
export interface NetGuardPaths {
  readonly running: string;
  readonly rules: string;
  readonly uidMap: string;
}
export const NET_GUARD_PATHS: Readonly<NetGuardPaths>;
export function netGuardCovers(rules: string, uidMap: string): boolean;
export function netGuardRuns(paths: NetGuardPaths): boolean | null;
