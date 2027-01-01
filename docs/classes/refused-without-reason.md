# A refusal that reaches the user without its reason: a box action's, or the program check's

(*Create Box* on a host without the box image ended `refused` with no reason: the app said only that it could not
create the box, the log only `refused` (B150). Every step of Podman a built-in box action runs could end so.
A program the program check (B26) refused was read as one that gave no answer, so *Box mode* said that `paseo` is not on
the `PATH`, and the log of *Create Box* that the Git identity is not set (B149, B153).
A setup of box mode started from the app that setup.sh refused said only that it did not finish: its sentence stood in
the journal alone (B175).)

**How it is handled:**

The type holds it: `BoxOutcome` in `server/built-in-boxes.ts` has no `refused` without the step of Podman
(`PodmanStep`) and why for the log, and `step` and `runStep` there, the one place that runs a box action's Podman steps,
take the step by name.
`jobEnd` in `server/box-actions.ts` turns it into the job's reason, the step's fixed text of `PODMAN_STEP_REFUSED`
(`shared/box-actions.ts`), and the log line's detail, that text, the exit code and Podman's own reason (LG4).

For the program check, the type holds it too: `BoxCommand.runHost` and `gitGlobal` in `server/box-command.ts`, and the
lookup of `paseo` and `systemd-run` in `server/box-mode-setup.ts`, give a `ProgramAnswer`.
Its content is private, and its one way out, `read`, takes `refused`, `failed` and `answer` as three cases.
A Podman run gives a `RunResult`, whose failures carry their reason to the log; a reader that makes a fact of it for the
setup checklist goes through `ProgramAnswer.ofRun` (`server/setup-facts.ts`, `server/box-image.ts`).

For box mode's setup, `box-mode/setup-from-app.sh` runs setup.sh and takes the reason from setup.sh itself: the last
line it printed when it exits 78, or the step it names when one failed. No refusal is listed by hand, so a new one in
setup.sh, `checks.sh` or a program they run comes through as it is. An end without either is said as not known.

**Covered by:**

- The typecheck: a `refused` outcome without its step and why does not compile.
- B27, B29 and B30 (`test/built-in-boxes*.test.ts`, `test/boxes-interface.test.ts`): each refused job's reason and log
  line, and B19 (`test/boxes.view.test.ts`) the step at *Last error* in the opened row.
- The typecheck: a `ProgramAnswer` read without the case `refused` does not compile (B153,
  `test/setup-checklist.test.ts`).
- B26 (`test/setup-checklist.test.ts`, `test/box-mode-from-app.test.ts`, `test/built-in-boxes-ports.test.ts`): each program of
  box mode's line refused alone, and Git refused at *Create Box* and *Set Up Again*.
- B175 (`test/box-mode-setup-from-app.test.ts`): a refusal of each script the setup runs, a step put back and one that
  could not be; with a real systemd in `test/box-mode/setup.test.ts`.
