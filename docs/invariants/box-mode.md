# Box mode

Code: `box-mode/paseo-daemon.sh`, `box-mode/paseo-daemon-ns.sh`

In box mode the plugin's starter runs the Paseo daemon as the box's uid inside the user's rootless user namespace,
with each data root (projects, worktrees) mounted again on itself with `nosymfollow`
(docs/limits.md, its section on what the kernel must offer for box mode).
The daemon itself, in a real rootless Podman box and spoken to with Paseo's own client (`@getpaseo/client`), in
`test/box-mode/files.test.ts`: it runs in CI's job `box-mode` and with `npm run test:box-mode`, not in `npm test`.
The starter's checks before anything starts, with stand-ins for `setpriv`, `podman` and the kernel's files, in
`test/box-mode-starter.test.ts`.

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
- "starter: user namespaces turned off refuse the start with their sentence, nothing started" in
  `test/box-mode-starter.test.ts`
- "starter: an argument it does not know refuses the start, nothing started" in `test/box-mode-starter.test.ts`

### BM4

PASEO_HOME lies in no data root: a box could change the daemon's config for its next start.
The starter refuses such a home with one sentence and exit 78, as it does a home not of the box's uid.

**Test:**

- "box mode: a PASEO_HOME inside a data root refuses the start, as the box could change the daemon's config" in
  `test/box-mode/files.test.ts`
