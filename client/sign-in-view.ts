import { SIGN_IN_COMMANDS, type Login, type SignIn } from "../shared/sign-in";
import { BOX_TEXTS } from "./boxes-texts";

/*
 * The step *Sign in* of a project's sheet (B294), without React: a new box holds no login, so while an agent of the box
 * lacks one the sheet says so and gives the commands. What isn't known never counts as signed in.
 */

/** A command to copy. */
export interface SignInCommand {
  of: "claude" | "codex";
  label: string;
  command: string;
  /** Typed once the command runs. */
  then: string | null;
}

export interface SignInStep {
  /** The box's home it is about, by which it is put away; null when that can't be told, so it can't be. */
  home: string | null;
  text: string;
  commands: SignInCommand[];
}

/**
 * The step, or null while nothing is left to sign in: no box or no answer yet, each agent signed in or none Paseo
 * starts, or put away for this home. `gateway`: this project's Claude gets its account from the user's gateway and needs
 * no login; null while that is not known yet, so Claude is not named too early.
 */
export function signInStep(
  signIn: SignIn | null | undefined,
  gateway: boolean | null,
  putAway: (home: string) => boolean,
): SignInStep | null {
  if (!signIn || (signIn.home !== null && putAway(signIn.home))) return null;
  const words = BOX_TEXTS.signIn;
  const open = (login: Login) => login === "missing" || login === "unknown";
  const claude = open(signIn.claude) && gateway === false;
  const codex = open(signIn.codex);
  if (!claude && !codex) return null;
  const lacking = [
    ...(claude && signIn.claude === "missing" ? [words.claude] : []),
    ...(codex && signIn.codex === "missing" ? [words.codex] : []),
  ];
  const unknown = [...(claude ? [words.claude] : []), ...(codex ? [words.codex] : [])];
  return {
    home: signIn.home,
    text: lacking.length > 0 ? words.missing(lacking) : words.unknown(unknown),
    commands: [...(claude ? [CLAUDE] : []), ...(codex ? [CODEX] : [])],
  };
}

const CLAUDE: SignInCommand = {
  of: "claude",
  label: BOX_TEXTS.signIn.claude,
  command: SIGN_IN_COMMANDS.claude,
  then: SIGN_IN_COMMANDS.claudeThen,
};
const CODEX: SignInCommand = {
  of: "codex",
  label: BOX_TEXTS.signIn.codex,
  command: SIGN_IN_COMMANDS.codex,
  then: null,
};
