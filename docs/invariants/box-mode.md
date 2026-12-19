# Box mode

Code: `box-mode/paseo-daemon.sh`, `box-mode/paseo-daemon-ns.sh`, `box-mode/bin/git`, `box-mode/elf-interpreter.mjs`

In box mode the plugin's starter runs the Paseo daemon as the box's uid inside the user's rootless user namespace,
with each data root (projects, worktrees) mounted again on itself with `nosymfollow` and `noexec`
(docs/limits.md, its section on what the kernel must offer for box mode).
Every `git` the daemon starts runs through the git wrapper under Landlock (docs/security.md, its section on Paseo's
own Git in box mode).
The daemon itself, in a real rootless Podman box and spoken to with Paseo's own client (`@getpaseo/client`), in
`test/box-mode/files.test.ts` and `test/box-mode/git.test.ts` (setup in `test/box-mode/daemon.ts`): they run in CI's
job `box-mode` and with `npm run test:box-mode`, not in `npm test`.
The starter's checks before anything starts, with stand-ins for `setpriv`, `podman` and the kernel's files, in
`test/box-mode-starter.test.ts`; the wrapper with stand-ins for `setpriv` and git in
`test/box-mode-git-wrapper.test.ts`.

### BM1

No save or create of Paseo's file explorer lands outside the data roots, also while the box swaps a folder in the
project for a link to outside between Paseo's check of the path and its write.
The kernel holds it, not Paseo: no link on a data root is followed.

**Test:**

- "box mode: while the box swaps a folder and a link to outside, no save lands outside the data roots" in
  `test/box-mode/files.test.ts`

### BM2

The explorer reads, saves and creates every file of a box project, a 0600 file too, and the box keeps writing them
afterwards: the files stay the box's.

**Test:**

- "box mode: the explorer lists a box project, without the link out of it", "box mode: the explorer reads a 0600 file
  the box wrote", "box mode: the explorer reads a link that stays in the project" in `test/box-mode/files.test.ts`
- "box mode: the explorer does not read a link out of the project" in `test/box-mode/files.test.ts` (Paseo's own
  check by real path holds it, box mode or not)
- "box mode: a save with the current revision is written, a stale one is refused" in `test/box-mode/files.test.ts`
- "box mode: the explorer creates a file, and the box writes it and the saved file afterwards" in
  `test/box-mode/files.test.ts`

### BM3

Without a kernel feature box mode needs, or with an argument it does not know, the starter prints one fixed sentence,
exits 78 and starts nothing (podman is not called).

**Test:**

- "starter: setpriv older than 2.40 refuses the start with its sentence, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: a kernel without Landlock refuses the start with its sentence, nothing started", "starter: an unreadable
  list of security modules refuses the start, nothing started" in `test/box-mode-starter.test.ts`
- "starter: a kernel with Landlock older than ABI 2 refuses the start with its sentence, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: user namespaces turned off refuse the start with their sentence, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: an argument it does not know refuses the start, nothing started" in `test/box-mode-starter.test.ts`

### BM4

PASEO_HOME lies in no data root: a box could change the daemon's config for its next start.
The starter refuses such a home with one sentence and exit 78, as it does a home not of the box's uid.

**Test:**

- "box mode: a PASEO_HOME inside a data root refuses the start, as the box could change the daemon's config" in
  `test/box-mode/files.test.ts`

### BM5

Nothing a box writes into a repository's configuration runs when Paseo uses Git: no filter, `fsmonitor`, textconv,
pager, external diff, hook, `core.sshCommand` or credential helper, and no program the box wrote, also not through
the loader named as textconv or external diff. Status, diff, commits and a commit from the app still work.
Landlock holds it: the git wrapper lets git execute only git and its loader, and without Landlock git does not run;
`noexec` on the data roots keeps the loader from mapping a program the box wrote.

**Test:**

- "box mode git: status, diff and commits of a repo with a hostile filter, fsmonitor and external diff are right, and
  nothing of it runs", "box mode git: a commit's file diff does not run the loader as textconv on a program the box
  committed", "box mode git: a commit in a repo with hooks works, and no hook runs", "box mode git: pull and
  push from the app fail visibly, and no ssh command or credential helper runs" in `test/box-mode/git.test.ts`
- "git wrapper: git runs only under setpriv, with execute and write fixed by the starter, hooks off and no transport", "git
  wrapper: without Landlock at run time setpriv fails and git does not run", "git wrapper: without what the starter
  sets it runs nothing" in `test/box-mode-git-wrapper.test.ts`

### BM6

Paseo's Git writes only below the data roots (and to `/dev/null`): a `.git` file `gitdir:` or a `commondir` that
points outside makes the worktree, commit and stash actions fail visibly, and no file outside changes. In a normal
repository the same actions, and a branch rename, work.

**Test:**

- "box mode git: with .git a gitdir: file out of the data roots, worktree create and archive, commit and stash fail
  visibly, and nothing outside changes", "box mode git: with a commondir out of the data roots, worktree create and
  archive, commit and stash fail visibly, and nothing outside changes", "box mode git: in a plain repo, worktree
  create and archive, branch rename, commit and stash work" in `test/box-mode/git.test.ts`

### BM7

Paseo's background fetch every 3 minutes shows no error, round after round: the wrapper answers it as "nothing new"
without running git. Every other fetch, pull and push runs git in the sandbox with no transport allowed, also one the
repository's config allows, so it fails.

**Test:**

- "box mode git: Paseo's fetch every 3 minutes shows no error, round after round", "box mode git: a git:// remote the
  repo's config allows is still no transport for the app" in `test/box-mode/git.test.ts`
- "git wrapper: Paseo's background fetch is answered as nothing new without running git", "git wrapper: any other
  fetch, pull or push goes to git under the sandbox" in `test/box-mode-git-wrapper.test.ts`
