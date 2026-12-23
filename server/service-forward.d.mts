// Types for server/service-forward.mjs, so the TypeScript code can import it.
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
export const SERVICE_CONNECTIONS_MAX: number;
export function servicePort(value: unknown): number | null;
export function serviceRelayInBox(port: number): void;
export function forwardService(
  port: number,
  start: () => ChildProcessByStdio<Writable, Readable, null>,
): Promise<{ close(): void } | null>;
