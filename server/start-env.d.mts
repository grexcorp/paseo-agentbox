// Types for server/start-env.mjs, so the TypeScript code can import it.
export type StartKind = "claude" | "agent" | "terminal" | "service" | "command" | "neutral";
export interface StartEnvRow {
  readonly name: string;
  readonly by: "plugin" | "paseo" | "request";
  readonly starts: readonly StartKind[];
  readonly why: string;
  readonly form?: RegExp;
  readonly workspace?: true;
}
export const BOX_NO_PROXY: string;
export const START_ENV: readonly StartEnvRow[];
export function startEnvRow(name: string): StartEnvRow | null;
export function isServiceStart(source: string, env: Readonly<Record<string, string | undefined>>): boolean;
export function startEnvFits(row: StartEnvRow, value: string): boolean;
