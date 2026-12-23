// Types for server/service-forward.mjs, so the TypeScript code can import it.
/** The helper's child process, as `forwardService` uses it. */
export interface RelayChild {
  readonly stdin: NodeJS.WritableStream | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stdio: readonly unknown[];
}
export const SERVICE_PORTS: Readonly<{ first: number; last: number }>;
export const SERVICE_CONNECTIONS_MAX: number;
export function servicePort(value: unknown): number | null;
export function serviceRelayInBox(port: number, own: NodeJS.Process): void;
export function forwardService(port: number, start: () => RelayChild): Promise<{ close(): void } | null>;
