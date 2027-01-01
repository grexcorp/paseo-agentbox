# Plugin logic copied into the starter's text

Logic the plugin and its own starter both need, written twice: once in TypeScript, once in the starter's program text.

**How it is handled:**

The own starter is program text the plugin writes into its data folder (`OWN_STARTER_SOURCE`,
`server/own-starter.ts`), so a function of the plugin cannot simply be called there.
Logic both need stands once, as a plain JavaScript module in `server/`: the plugin imports it, and the starter text
holds that file's text as it is.
Today that is how a lock file is read: `server/lock-reader.mjs` (`HOLDER`, `START_TIME_FIELD`, `startTimeIn`,
`holderOf`, `holds`, and for the job file `SWAP_WORD`, `jobIn`), and which box is not started again by its record
(`worktreesInProject`, there too); and whether box mode's network guard covers the host user: `server/net-guard-reader.mjs`
(`NET_GUARD_PATHS`, `netGuardCovers`, `netGuardRuns`); and which variables a start may bring into the box:
`server/start-env.mjs` (`START_ENV`, `startEnvRow`, `startEnvFits`); and which port of a service is forwarded, and how:
`server/service-forward.mjs` (`servicePort`, `forwardService`, `serviceRelayInBox`), whose text is also the helper's
program in the box.
Fixed words for Podman need no module: the starter's text holds them as JSON, made by the plugin's own function
(`PODMAN_LIST_ARGV`, and `openChatsWords` in server/podman-boxes.ts, which opens the chats for Paseo, with the starter's own
container and folder filled in).
The texts reach the starter through `LOCK_READER_SOURCE` in `server/lock-reader-source.ts`,
`NET_GUARD_READER_SOURCE` in `server/net-guard-reader-source.ts`, `START_ENV_SOURCE` in `server/start-env-source.ts` and
`SERVICE_FORWARD_SOURCE` in `server/service-forward-source.ts`, made by `node scripts/starter-sources.mjs` and
checked in, so a user runs no build step.
`fn.toString()` of a bundle function is no way: Paseo compiles the server bundle with esbuild, whose target, minifying
and helpers the plugin does not set; a string reaches the bundle unchanged.
Running the text in the plugin (`new Function`) is no way either: the shipped code runs no code made from a text
(invariant LG3).
The plugin knows a sentence of the starter's again with `saidByStarter` beside the sentences (`server/own-starter.ts`),
which knows that a port stands in one: compared with the bare template, one with a port was once taken for Git's error.
The same holds for box mode's scripts, which run beside the plugin and read what it reads: how Paseo's `config.json`
is read (a provider's command, `extends`, the old form, box mode's guard, the agent tools, `worktrees.root`) stands
once in `shared/paseo-config.mjs`; the plugin's server imports it, and box mode's scripts import LIB's copy, which
`box-mode/setup.sh` copies there with the files the starter runs.
Its first two instances: the pid check of the lock files (`alive`) and later the check by pid and start time, each
once in `server/box-lock.ts` and once in the starter text. A third: the starter's agent tools check looked for
`<program> --wrap` long after the setup stopped writing it, so it passed every config the setup wrote (B108).

**Covered by:**

- "OS2: the own starter holds server/lock-reader.mjs as it is: LOCK_READER_SOURCE is that file's text, the starter text
  holds it once and defines none of its names again" (`test/own-starter.test.ts`)
- "OS2: a lock file names a live process only by the pid and start time of one that runs, read by the one source of
  plugin and starter" (`test/own-starter.test.ts`)
- "B129: the own starter holds server/net-guard-reader.mjs as it is: NET_GUARD_READER_SOURCE is that file's text, the
  starter text holds it once and defines none of its names again" (`test/own-starter.test.ts`)
- "OS10 B165: the own starter holds server/start-env.mjs as it is, and every row says what it is for"
  (`test/own-starter.test.ts`)
- "the app's git: a click that cannot run says why, and nothing starts" (`test/app-git.test.ts`), for a sentence with a port
- "OS12 B160: the own starter holds server/service-forward.mjs as it is, and defines none of its names again"
  (`test/own-starter.test.ts`)
- "OS5: outside box mode the starter opens Claude's chats folder, the start's own folder in it and new transcripts in the
  box for reading while the session runs, and no other project's" (`test/own-starter.test.ts`): the words are the plugin's
- "B108: no file of the plugin or of box mode reads a field of Paseo's config but its one reader", "B108: only the
  named users import Paseo's config reader" (`test/paseo-config-one-home.tree.test.ts`), with the reader's table against
  Paseo's own reading (`test/paseo-config.test.ts`)
