import type { ChosenGit, GitKey } from "../shared/git-identity";
import { ProgramAnswer, type BoxCommand } from "./box-command";

/**
 * The Git identity's `key` a box gets: the one chosen in the plugin's settings (`chosen`, null while they can't be read),
 * else the daemon user's own, asked of Git, which is never asked for one that is chosen (B298). The one way to it for a
 * new box, *Set Up Again* and the setup checklist, so none of them says another than the others.
 */
export function gitIdentityOf(
  key: GitKey,
  chosen: ChosenGit | null,
  command: Pick<BoxCommand, "gitGlobal">,
): Promise<ProgramAnswer<string | null>> {
  const own = chosen?.[key] ?? "";
  return own === ""
    ? command.gitGlobal(`user.${key}`)
    : Promise.resolve(new ProgramAnswer<string | null>({ kind: "answer", answer: own }));
}
