# A time written for the reader on the daemon, whose time zone is not the reader's

**How it is handled:**

Clock times are made only in the app: `clock` lives in `client/clock.ts`, which the daemon never loads.
Texts made on the daemon say how long (`inTime` in `shared/claude-texts.ts`); a usage card leaves the time to the
reset Paseo writes beside it.
The lint rule `invariant/c9-clock-time` ([lint-rules/c9-clock-time.mjs](../../lint-rules/c9-clock-time.mjs)) reports
when `server/` or `shared/` format a clock time.

**Covered by:**

- C9 (`test/claude.plugin.test.ts`), and the lint rule `invariant/c9-clock-time`
  ([lint-rules/c9-clock-time.mjs](../../lint-rules/c9-clock-time.mjs)), run by `npm run lint`
