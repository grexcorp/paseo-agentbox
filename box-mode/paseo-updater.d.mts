// Types for box-mode/paseo-updater.mjs, so the TypeScript tests can import it.
import type { Server } from "node:net";

export const FLOOR: string;
export const REGISTRY: string;
export interface Limits {
  lineBytes: number;
  readMs: number;
  requestMs: number;
  perMinute: number;
  connections: number;
}
export const LIMITS: Readonly<Limits>;
export function compareVersions(a: string, b: string): number;
export function aloneToChange(path: string): boolean;
export interface UpdaterOptions {
  prefix: string;
  registry?: string;
  allowNightly?: boolean;
  npm?: string;
  patch?: string;
  allowlist?: string;
  workerCopy?: string;
  copies?: string;
  limits?: Partial<Limits>;
  log?: (text: string) => void;
}
export function createUpdater(options: UpdaterOptions): Server;
