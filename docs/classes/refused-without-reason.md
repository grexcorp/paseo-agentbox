# A box action that ends refused without saying which step and why

(*Create Box* on a host without the box image ended `refused` with no reason: the app said only that it could not
create the box, the log only `refused` (B150). Every step of Podman a built-in box action runs could end so.)

**How it is handled:**

The type holds it: `BoxOutcome` in `server/built-in-boxes.ts` has no `refused` without the step of Podman
(`PodmanStep`) and its exit code, and `step` and `runStep` there, the one place that runs a box action's Podman steps,
take the step by name.
`jobEnd` in `server/box-actions.ts` turns it into the job's reason, the step's fixed text of `PODMAN_STEP_REFUSED`
(`shared/box-actions.ts`), and the log line's detail, that text and the exit code; nothing Podman printed.

**Covered by:**

- The typecheck: a `refused` outcome without its step and code does not compile.
- B27, B29 and B30 (`test/built-in-boxes.test.ts`, `test/boxes-interface.test.ts`): each refused job's reason and log
  line, and B19 (`test/boxes.view.test.ts`) the step behind *Details*.
