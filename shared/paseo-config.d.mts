// Types for shared/paseo-config.mjs, so the TypeScript code can import it.
export type PaseoConfig = Record<string, unknown>;
export interface ProviderCommand {
  argv: unknown[];
}
export interface AgentToolsConfig {
  /** Paseo's agent tools are off for every agent. */
  globalOff: boolean;
  /** The providers whose entry turns Paseo's agent tools off. */
  providersOff: readonly string[];
}
export function parseConfig(source: unknown): PaseoConfig | null;
export function fitsOverride(entry: unknown): boolean;
export function providerOff(entry: unknown): boolean;
export function providerEntries(config: unknown): Record<string, unknown>;
export const BUILT_IN_PROVIDERS: readonly string[];
export const DEFAULT_COMMANDS: Readonly<Record<string, readonly string[]>>;
export function isOldForm(entry: unknown): boolean;
export function providerCommand(providers: unknown, id: string): ProviderCommand | null | undefined;
export function builtInProviderOf(providers: unknown, id: string): string | null;
export function withGuard(argv: readonly string[], guard: string): string[];
export function hasGuard(argv: unknown, guard: string): boolean;
export function providerToolsOff(entry: unknown): boolean;
export function agentToolsConfig(daemonConfig: unknown): AgentToolsConfig | null;
export const AGENT_TOOLS_OFF: { readonly tools: { readonly enabled: false } };
export function worktreesRoot(
  config: unknown,
  paths: { paseoHome: string; home: string; resolve: (...paths: string[]) => string },
): string | undefined;
export function providersToChange(config: PaseoConfig): Record<string, unknown>;
export function guardedEntry(
  entry: unknown,
  argv: readonly string[],
  guard: string,
  disabledTools: readonly string[],
): Record<string, unknown>;
export function offEntry(entry: unknown): Record<string, unknown>;
