// The tests' one way to a thread record in an agent's metadata: the key, a sealed record and the part's state, all from
// `server/switchboard/thread-state.ts`. No other test file names the key or imports the record's seal or check
// (`test/thread-record-owner.test.ts`).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataFolder } from "../../server/data-dir";
import {
  THREAD_KEY,
  ThreadState,
  sealThread,
  type ThreadFields,
  type ThreadRecord,
} from "../../server/switchboard/thread-state";

/** The record `holder` holds with `fields`, sealed with `secret` as the part seals it. */
export function sealedRecord(secret: Buffer, holder: string, fields: ThreadFields): ThreadRecord {
  return sealThread(secret, holder, fields);
}

/** Metadata that holds `record` (any value: an edited or a forged one too) as the thread record. */
export function withRecord<T>(record: T): Record<string, T> {
  return { [THREAD_KEY]: record };
}

/** What `metadata` holds as the thread record, as it stands; undefined when none. */
export function recordIn(metadata: Readonly<Record<string, unknown>> | null | undefined): unknown {
  return metadata?.[THREAD_KEY];
}

/** Sets `value` as the thread record in `metadata`, as an agent that writes its own metadata would. */
export function putRecord(metadata: Record<string, unknown>, value: unknown): void {
  metadata[THREAD_KEY] = value;
}

/** Removes the thread record from `metadata`, key and all. */
export function dropRecord(metadata: Record<string, unknown>): void {
  delete metadata[THREAD_KEY];
}

/** Whether a metadata patch writes a thread record (not null), and whether it removes it (null). */
export function writesRecord(patch: unknown): boolean {
  return recordIn(patch as Record<string, unknown> | undefined) != null;
}
export function removesRecord(patch: unknown): boolean {
  return (patch as Record<string, unknown> | undefined)?.[THREAD_KEY] === null;
}

/** The metadata patch that removes the thread record, as the part sends it. */
export const RECORD_REMOVAL: Readonly<Record<string, null>> = { [THREAD_KEY]: null };

/** The keys of a metadata patch that only writes a thread record. */
export const RECORD_PATCH_KEYS: readonly string[] = [THREAD_KEY];

/** The part's records and counts with `secret`, opened in a data folder of its own with nothing counted yet. */
export function emptyThreadState(secret: Buffer): Promise<ThreadState> {
  const data = new DataFolder(join(mkdtempSync(join(tmpdir(), "av-sb-threads-")), "data"), {
    land: (write) => write(),
  });
  return ThreadState.open(data, { secret });
}
