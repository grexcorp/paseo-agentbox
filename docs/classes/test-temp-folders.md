# Temporary folders a test leaves behind

(Test files made folders with `mkdtemp` and removed them never, or only when the test passed; every run, locally, in
CI and in each session, left them in the system's temp folder, some several MB of installs, until the host's disk was
full; folders a test closed to its own reads, as `b95-rules-*` and `av-lw-attach-*`, could not even be removed by
hand without giving their rights back first)

**How it is handled:**

Every test file and helper in `test/` makes a temporary folder through `tempDir` in `test/temp-dir.ts`, the one home of
them; `installDir` in `test/install-dir.ts` takes its folders from it too.
`tempDir` removes each folder it made when its process ends (on `exit`, so also after a red test or an uncaught throw):
it first gives the user back the rights to every folder in it (`chmod -R u+rwx`), then removes it, and what a box's
uid owns there (box mode's tests) through `podman unshare rm -rf`; a folder that stays is named on stderr.
A process that sets up what later processes use calls `handTempDirsOver` and removes none of its folders; the later
process that takes them over removes them (`test/box-mode/moved-on.ts`, whose host `test/box-mode/moved-off.ts`
removes in any case).
A process killed by a signal removes nothing; `npm test` runs each test file in a process of its own that ends by
itself.
No file in `test/` but `test/temp-dir.ts` names `mkdtemp`, `mkdtempSync` or `tmpdir` in its code, read as the compiler
parses it ([pattern-source-checks](pattern-source-checks.md)), so a folder of the system's temp folder is made only
there; a test that needs a path that does not exist names one inside a folder of `tempDir`.
The scripts in `scripts/` remove their own temporary folders and are not covered.

**Covered by:**

- "a temp folder is gone once its process ends: after a red test, an uncaught throw and a clean end, with closed
  folders in it" in `test/temp-dir.test.ts`
- "no file in test/ makes a temporary folder or names the system's temp folder past test/temp-dir.ts" and "the temp
  folder check finds mkdtemp, mkdtempSync and tmpdir however reached, and no name in a comment or a string" in
  `test/temp-dir.tree.test.ts`
- "after handTempDirsOver its process removes none of its temp folders, made before or after, for a later process to
  take over" in `test/temp-dir.test.ts`; CI's job `box-mode-moved` runs the tests after `moved-on.ts` with its host
