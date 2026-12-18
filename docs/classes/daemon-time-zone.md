# A time written for the reader on the daemon, whose time zone is not the reader's

**How it is handled:**

Clock times are made only in the app: `clock` lives in `client/clock.ts`, which the daemon never loads.
Texts made on the daemon say how long (`inTime` in `shared/claude-texts.ts`); a usage card leaves the time to the
reset Paseo writes beside it.
A test fails when `server/` or `shared/` format a clock time.

**Covered by:**

- C9 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`)
