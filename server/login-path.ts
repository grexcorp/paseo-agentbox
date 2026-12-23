import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import { BOX_COMMAND_ENV, ProgramAnswer, type BoxCommand, type RunLimits } from "./box-command";
import { logLine, outside, type LogText } from "./log-text";
import { checkProgram, checkStartFile } from "./program-check";
import type { ProfileFile } from "../shared/setup-checklist";

/*
 * The PATH of the host user's login shell, for one question of box mode's setup: whether the CLI wrapper's folder comes
 * first in it (server/cli-path.mjs), as `paseo` typed in a terminal has to run the wrapper. No program is ever looked
 * up on it. Only the setup checklist reads it (server/box-mode-setup.ts), outside box mode, once nothing else is
 * missing, never at a start of an agent.
 *
 * The shell runs the user's own profile, as every login does. So first every file it reads at its start is checked link
 * by link (`checkStartFile`): one that anyone else, or a box, may change starts no shell. It then runs in a systemd user
 * unit of its own, which ends after `RUN_S` seconds with everything the profile started.
 */

/** The host user as the system's user list has them. */
export interface HostUser {
  shell: string | null;
  home: string;
}

/** The user the daemon runs as; without an entry in the user list only the daemon's `HOME`, and no shell. */
export function hostUser(daemonEnv: NodeJS.ProcessEnv): HostUser {
  try {
    const { shell, homedir } = userInfo();
    return { shell, home: homedir };
  } catch {
    return { shell: null, home: daemonEnv.HOME ?? "" };
  }
}

/** The PATH read, with the profile a line for it goes into; or why it could not be read, for the daemon log. */
export type LoginPath = { ok: true; path: string; profile: ProfileFile } | { ok: false; reason: LogText };

/** How long the shell may run, in seconds, until systemd kills it and everything it started. */
const RUN_S = 3;
/** The shell's run with systemd's own part, the third of the four runs in a row at the button (`BOX_MODE_RUN_MS`). */
export const LOGIN_RUN_MS = 4_000;
const LOGIN_RUN: RunLimits = Object.freeze({
  timeoutMs: LOGIN_RUN_MS,
  maxBytes: 64 * 1024,
  whenOver: "fail",
  stderr: false,
});

const ZSH_FILES = ["zshenv", "zprofile", "zlogin", "zlogout"].flatMap((name) => [name, `${name}.zwc`]);
/** The profiles bash looks for in the home folder, of which it reads the first that is there. */
const BASH_PROFILES = [".bash_profile", ".bash_login", ".profile"] as const;

/** The files a login shell of this kind reads at its start and end; null for a shell the plugin does not know. */
function startFiles(shell: string, home: string): readonly string[] | null {
  switch (shell) {
    case "bash":
      return ["/etc/profile", ...BASH_PROFILES.map((name) => join(home, name))];
    case "sh":
    case "dash":
      return ["/etc/profile", join(home, ".profile")];
    case "zsh":
      return ZSH_FILES.flatMap((name) => [`/etc/${name}`, `/etc/zsh/${name}`, join(home, `.${name}`)]);
    default:
      return null;
  }
}

/** The PATH between the two marks of the shell's output, or null: once each, and no control character in it. Pure. */
export function pathBetween(output: string, mark: string): string | null {
  const parts = output.split(mark);
  if (parts.length !== 3) return null;
  const path = /^\r?\n(.+)\n$/.exec(parts[1]!)?.[1];
  return path === undefined || /\p{Cc}/u.test(path) ? null : path;
}

/**
 * Reads it, anew each time; never throws. `closed` are the folders boxes write: no start file may lie in one.
 */
export async function readLoginPath(
  { shell, home }: HostUser,
  closed: readonly string[],
  command: Pick<BoxCommand, "runHost">,
): Promise<LoginPath> {
  const kind = shell === null ? "" : basename(shell);
  const files = startFiles(kind, home);
  if (shell === null || files === null)
    return { ok: false, reason: logLine`the login shell ${outside(shell ?? "")} is none of bash, zsh, sh and dash` };
  const uid = process.getuid?.();
  const program = ProgramAnswer.ofCheck(await checkProgram({ program: shell, uid })).read({
    refused: (reason) => ({ ok: false as const, reason }),
    failed: (reason) => ({ ok: false as const, reason }),
    answer: (found) => ({ ok: true as const, found }),
  });
  if (!program.ok) return program;
  const there = new Set<string>();
  for (const file of files) {
    const check = await checkStartFile({ file, uid, closed });
    if (!check.ok) return { ok: false, reason: logLine`${outside(check.path)} ${outside(check.reason)}` };
    if (check.there) there.add(file);
  }

  const mark = `agentbox-${randomUUID()}`;
  // No dollar sign: systemd puts variables of its own into a command line.
  const script = `echo ${mark}; command -p printenv PATH; echo ${mark}`;
  const argv = ["--user", "--pipe", "--wait", "--collect", "--quiet", "--service-type=exec"];
  argv.push(`--property=RuntimeMaxSec=${RUN_S}`, "--property=KillSignal=SIGKILL");
  argv.push("--property=UnsetEnvironment=BASH_ENV ENV ZDOTDIR", `--setenv=HOME=${home}`);
  argv.push("--", program.found);
  if (kind !== "zsh") argv.push("-l", "-c", script);
  else {
    // A zshenv may name another folder for zsh's other start files (ZDOTDIR), which were not checked above and are not
    // the ones the app's command writes to: a zsh that reads its zshenv alone looks, before the login shell starts.
    if (!/^[\w./+-]+$/.test(program.found)) return { ok: false, reason: logLine`the path of zsh is no plain one` };
    // Set only by a later file, or only in a login shell, it is seen afterwards: such a PATH does not count either.
    const look = `if [[ -v ZDOTDIR ]]; then echo ${mark}; fi`;
    argv.push(
      "-c",
      `if [[ -v ZDOTDIR ]]; then echo ${mark}; else exec ${program.found} -l -c '${script}; ${look}'; fi`,
    );
  }
  const run = await command.runHost("systemd-run", argv, BOX_COMMAND_ENV, LOGIN_RUN);
  return run.read<LoginPath, LoginPath, LoginPath>({
    refused: (reason) => ({ ok: false, reason }),
    failed: (reason) => ({ ok: false, reason }),
    answer: ({ code, stdout }) => {
      if (code !== 0) return { ok: false, reason: logLine`exit ${outside(code)}` };
      // The mark alone, or once more after the PATH.
      if (kind === "zsh" && [2, 4].includes(stdout.split(mark).length))
        return { ok: false, reason: logLine`a start file of zsh sets ZDOTDIR` };
      const path = pathBetween(stdout, mark);
      if (path === null) return { ok: false, reason: logLine`the login shell printed no PATH` };
      const bash = BASH_PROFILES.find((name) => there.has(join(home, name))) ?? ".profile";
      return { ok: true, path, profile: kind === "zsh" ? ".zprofile" : kind === "bash" ? bash : ".profile" };
    },
  });
}
