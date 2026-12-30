/*
 * The Git name and e-mail the commits in the boxes carry (B298): the ones chosen in the plugin's settings
 * (shared/box-settings.ts), each else the daemon user's own (server/git-identity.ts). The one rule for what is taken
 * stands here, for the form, the settings' schema and the server.
 */

/** The longest value a box takes. */
export const GIT_VALUE_MAX = 256;

/** One value as it may go into a box's Git configuration, or null: none, too long, or with control characters. */
export function gitValue(value: string | null): string | null {
  if (value === null || value === "" || value.length > GIT_VALUE_MAX) return null;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return value;
}

export type GitKey = "name" | "email";

/** The name and e-mail chosen for the boxes; an empty one is not chosen. */
export type ChosenGit = Readonly<Record<GitKey, string>>;

/** At least one character Git keeps: it drops these around a name, and refuses one that has no other at each commit. */
const KEPT_IN_NAME = /[^\s.,:;<>"\\']/u;
const EMAIL = /^[^\s<>@]+@[^\s<>@]+$/u;

/** What is wrong with a value typed for `key`, without the blanks around it; null when it is right. */
export type GitProblem = "missing" | "long";
export function gitProblem(key: GitKey, typed: string): GitProblem | null {
  const value = typed.trim();
  if (!(key === "name" ? KEPT_IN_NAME : EMAIL).test(value)) return "missing";
  return gitValue(value) === null ? "long" : null;
}
