# The upstream watch's throwaway install ignores what the newest SDK requires of the packages around it

So it fails for a reason of the copy, not of the plugin, and the typecheck, tests and build check against that SDK
never run (an SDK that pins another `zod` than the plugin: `ERESOLVE`)

**How it is handled:**

What the copy installs is decided in one place, `install-specs.mjs` in the skill's folder, which `collect.sh` asks:
the newest `@getpaseo/plugin` and each peer it pins to one version that the plugin names too, at the SDK's version.
A peer with a range keeps the plugin's own version; when that is outside the range, `RED install` is the finding (the
plugin's version has to move).
Versions from npm are passed on only when they are plain versions.

**Covered by:**

- "the watch installs the newest SDK with each exact peer the plugin pins, so an SDK on another zod builds" and the
  other tests in `test/upstream-watch.test.ts`, with the source check "collect.sh installs into the copy only what
  install-specs.mjs gives, with no package of its own"
