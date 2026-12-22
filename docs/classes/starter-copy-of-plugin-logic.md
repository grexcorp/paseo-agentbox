# Plugin logic copied into the starter's text

Logic the plugin and its own starter both need, written twice: once in TypeScript, once in the starter's program text.

**How it is handled:**

The own starter is program text the plugin writes into its data folder (`OWN_STARTER_SOURCE`,
`server/own-starter.ts`), so a function of the plugin cannot simply be called there.
Logic both need stands once, as a plain JavaScript module in `server/`: the plugin imports it, and the starter text
holds that file's text as it is.
Today that is how a lock file is read: `server/lock-reader.mjs` (`HOLDER`, `START_TIME_FIELD`, `startTimeIn`,
`holderOf`, `holds`); and whether box mode's network guard covers the host user: `server/net-guard-reader.mjs`
(`NET_GUARD_PATHS`, `netGuardCovers`, `netGuardRuns`).
The texts reach the starter through `LOCK_READER_SOURCE` in `server/lock-reader-source.ts` and
`NET_GUARD_READER_SOURCE` in `server/net-guard-reader-source.ts`, made by `node scripts/starter-sources.mjs` and
checked in, so a user runs no build step.
`fn.toString()` of a bundle function is no way: Paseo compiles the server bundle with esbuild, whose target, minifying
and helpers the plugin does not set; a string reaches the bundle unchanged.
Running the text in the plugin (`new Function`) is no way either: the shipped code runs no code made from a text
(invariant LG3).
Its first two instances: the pid check of the lock files (`alive`) and later the check by pid and start time, each
once in `server/box-lock.ts` and once in the starter text.

**Covered by:**

- "OS2: the own starter holds server/lock-reader.mjs as it is: LOCK_READER_SOURCE is that file's text, the starter text
  holds it once and defines none of its names again" (`test/own-starter.test.ts`)
- "OS2: a lock file names a live process only by the pid and start time of one that runs, read by the one source of
  plugin and starter" (`test/own-starter.test.ts`)
- "B129: the own starter holds server/net-guard-reader.mjs as it is: NET_GUARD_READER_SOURCE is that file's text, the
  starter text holds it once and defines none of its names again" (`test/own-starter.test.ts`)
