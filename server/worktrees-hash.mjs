import { createHash } from "node:crypto";

/*
 * Paseo's folder name for a repository's worktrees: the one place for the plugin (server/paseo-worktrees.ts) and box
 * mode's git wrapper (box-mode/git-worktrees.mjs). Plain JavaScript that imports only Node: setup.sh copies it into LIB
 * beside box mode's files, so node runs it as it is.
 */

/** Paseo's folder name for the worktrees of the repository root `repoRoot` (`deriveShortAlphanumericHash`). Pure. */
export function worktreesHash(repoRoot) {
  const digest = createHash("sha256").update(repoRoot).digest();
  let value = 0n;
  for (let i = 0; i < 8; i++) value = (value << 8n) | BigInt(digest[i] ?? 0);
  return value.toString(36).padStart(13, "0").slice(0, 8);
}
