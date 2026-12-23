/** Whether the CLI wrapper's folder comes first in a PATH, else the folder of the first other `paseo`, if any. */
export type CliFolderFirst = { ok: true } | { ok: false; before: string | null };

export function cliFolderFirst(path: string, lib: string, from?: string): CliFolderFirst;
