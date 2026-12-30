import { gitProblem, type ChosenGit, type GitKey } from "../shared/git-identity";
import type { BoxSettings } from "../shared/box-settings";
import { BOX_TEXTS } from "./boxes-texts";

/*
 * The dialog that takes the Git name and e-mail of commits in the boxes (B298), worked out without React. Opened from the
 * setup's step and from the boxes' settings.
 */

export const GIT_KEYS: readonly GitKey[] = ["name", "email"];

/** What the settings hold; nothing while they are not read. */
export const chosenGit = (saved: Pick<BoxSettings, "gitName" | "gitEmail"> | null): ChosenGit => ({
  name: saved?.gitName ?? "",
  email: saved?.gitEmail ?? "",
});

/**
 * What a press on *Save* does with what is typed: the values to save, without the blanks around them, or what is wrong
 * at each field. Both left empty go back to this computer's own, which only one who chose some (`chosen`) can mean.
 */
export function gitEntry(
  typed: ChosenGit,
  chosen: boolean,
): { save: ChosenGit } | { wrong: Readonly<Record<GitKey, string | null>> } {
  const values = { name: typed.name.trim(), email: typed.email.trim() };
  if (chosen && values.name === "" && values.email === "") return { save: values };
  const wrong = (key: GitKey) => {
    const problem = gitProblem(key, values[key]);
    return problem === null ? null : BOX_TEXTS.git.problems[key][problem];
  };
  const found = { name: wrong("name"), email: wrong("email") };
  return found.name === null && found.email === null ? { save: values } : { wrong: found };
}

/** The quiet line of the settings' row: what is chosen, else whose the boxes get. */
export function gitHint(saved: ChosenGit): string {
  const chosen = GIT_KEYS.map((key) => saved[key]).filter((value) => value !== "");
  return chosen.length === 0 ? BOX_TEXTS.git.own : chosen.join(", ");
}
