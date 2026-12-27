// What the git wrapper (bin/git) has done about worktrees, whose folders lie elsewhere than their repository:
//   git-worktrees.mjs name <repository root>              prints the name of the folder Paseo keeps its worktrees in
//   git-worktrees.mjs fields|lines|refs <git folder>      passes a git command's answer that names worktrees on, from
//                                                         its input: the answer, a NUL byte and git's exit code
// The name is of the repository the wrapper found itself: Paseo asks git, whose answer a box can change.
// Which worktrees there are git reads from the repository, so a box can name another project's folder there, and Paseo
// would run its next commands in it (a merge into the branch that is "checked out" there). Paseo gets no such folder,
// and none that it could read as another one than was looked at here: `fields` (`worktree list --porcelain -z`), `lines`
// (without `-z`) and `refs` (`for-each-ref` with `%(refname)%00%(worktreepath)%00`) are read as Paseo reads them. An
// answer Paseo would cut (at 20 MiB), so in the middle of a path maybe, is none: nothing over MOST bytes is passed on.
import { lstatSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { worktreesHash } from "../shared/worktrees-hash.mjs";

const MOST = 1024 * 1024;

/** The input, or null for one longer than MOST. */
function readInput() {
  const input = Buffer.alloc(MOST + 1);
  let length = 0;
  while (length <= MOST) {
    const read = readSync(0, input, length, input.length - length, null);
    if (read === 0) return input.subarray(0, length);
    length += read;
  }
  return null;
}

const isFolder = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The git folder of the repository `folder` lies in: the nearest `.git` at or above it; null for none or one unread. */
function gitFolderOf(folder) {
  for (let at = folder; ; at = dirname(at)) {
    const git = join(at, ".git");
    if (statSync(git, { throwIfNoEntry: false }) !== undefined) {
      if (isFolder(git)) return realpathSync(git);
      const named = /^gitdir: (.*)/.exec(readFileSync(git, "utf8"))?.[1];
      return named === undefined ? null : realpathSync(resolve(at, named));
    }
    if (dirname(at) === at) return null;
  }
}

/**
 * Whether Paseo may get `folder` as a worktree of the repository of the git folder `common`: not when git run there, or
 * in one made there later, would work in another repository, and not when that can't be told.
 */
function isOurs(folder, common) {
  // Written another way (relative, with `..`, blanks or a line break around or in it), it could lead elsewhere later on
  // or be read as another folder.
  if (resolve(folder) !== folder || folder.trim() !== folder || folder.includes("\n")) return false;
  if (folder === common || join(folder, ".git") === common) return true;
  try {
    // Through a link, which a box can lead elsewhere at any time, it is no folder of its own.
    let there = folder;
    while (lstatSync(there, { throwIfNoEntry: false }) === undefined) there = dirname(there);
    if (realpathSync(there) !== there) return false;
    const git = gitFolderOf(folder);
    // Without a repository, only one that is gone: Paseo still tells its workspace by it.
    return git === null ? there !== folder : git === common || dirname(git) === join(common, "worktrees");
  } catch {
    return false;
  }
}

/** What git writes of a worktree besides its folder. */
const ABOUT_IT = /^(?:$|HEAD |branch |detached$|bare$|locked(?: |$)|prunable(?: |$))/;

/** The answer of `worktree list --porcelain` without the worktrees `keeps` refuses; `end` ends each field. */
function withoutOthers(answer, end, keeps) {
  let kept = "";
  let worktree = null;
  const close = () => {
    if (worktree?.ours) kept += [...worktree.fields, "", ""].join(end);
  };
  for (const field of answer.split(end)) {
    if (field.startsWith("worktree ")) {
      close();
      worktree = { ours: keeps(field.slice("worktree ".length)), fields: [field] };
    } else if (worktree !== null && field !== "") {
      // Anything else is the rest of a path with a line break in it.
      if (!ABOUT_IT.test(field)) worktree.ours = false;
      worktree.fields.push(field);
    }
  }
  close();
  return kept;
}

/** The answer of `for-each-ref`, each branch with its worktree or, where `keeps` refuses it, with none. */
function withoutOthersAt(answer, keeps) {
  const fields = answer.split("\0");
  return fields.map((field, at) => (at % 2 === 1 && field !== "" && !keeps(field) ? "" : field)).join("\0");
}

const [mode, repository] = process.argv.slice(2);
if (mode === "name") process.stdout.write(worktreesHash(repository));
else {
  const input = readInput();
  const end = input === null ? -1 : input.lastIndexOf(0);
  const code = end < 0 ? "" : input.subarray(end + 1).toString("utf8");
  if (!/^[0-9]{1,3}$/.test(code)) {
    process.stderr.write(
      `git (box mode): git's answer ${input === null ? "is too long" : "broke off"}; it was not used.\n`,
    );
    process.exitCode = 126;
  } else {
    const answer = input.subarray(0, end).toString("utf8");
    const keeps = (folder) => {
      const ours = isOurs(folder, repository);
      if (!ours)
        process.stderr.write(
          `git (box mode): ${repository} names the worktree ${JSON.stringify(folder)}, which is no folder of its own; it was left out.\n`,
        );
      return ours;
    };
    process.stdout.write(
      mode === "refs" ? withoutOthersAt(answer, keeps) : withoutOthers(answer, mode === "fields" ? "\0" : "\n", keeps),
    );
    process.exitCode = Number(code);
  }
}
