// Types for server/service-forward.mjs, so the TypeScript code can import it.
/** The helper's child process, as `forwardService` uses it. */
export interface RelayChild {
  readonly stdin: NodeJS.WritableStream | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stdio: readonly unknown[];
}
/** `setInterval`, handed in: the module keeps no time of its own. */
type Every = (work: () => void, ms: number) => { close(): unknown };
export const SERVICE_PORTS: Readonly<{ first: number; last: number }>;
export const SERVICE_CONNECTIONS_MAX: number;
export function servicePort(value: unknown): number | null;
export function serviceRelayInBox(port: number, own: NodeJS.Process, every: Every): void;
export function forwardService(port: number, start: () => RelayChild, every: Every): Promise<{ close(): void } | null>;
