// Types for server/start-env.mjs, so the TypeScript code can import it.
export type StartKind = "claude" | "agent" | "terminal" | "command" | "neutral";
export interface StartEnvRow {
  readonly name: string;
  readonly by: "plugin" | "paseo";
  readonly starts: readonly StartKind[];
  readonly why: string;
  readonly form?: RegExp;
  readonly workspace?: true;
}
export const BOX_NO_PROXY: string;
export const START_ENV: readonly StartEnvRow[];
export function startEnvRow(name: string): StartEnvRow | null;
export function startEnvFits(row: StartEnvRow, value: string): boolean;
