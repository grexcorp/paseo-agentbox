# A fact of box mode derived from the daemon's environment in several places, with different definitions

(Whether the daemon runs in box mode, and its values: the box homes' folder, the data roots, the Podman socket, the
preview base, the own files, the rules folder. Fourteen server modules took the daemon's environment and decided "box
mode on" themselves: one by the data roots or the box homes' folder, the others by the box homes' folder alone. A
daemon started without `--box-homes` was box mode to the setup checklist and the host to the rest of the plugin: no
neutral start file, no `CONTAINER_HOST` for Podman, box homes in `PASEO_HOME`, and *Create Box* failed.)

**How it is handled:**

One module reads them: `hostProfile` in `server/host-profile.ts` makes one typed value of the daemon's environment at
the plugin's start (the host, box mode with its folders and socket, or box mode the plugin refuses, each with the
boxes' settings), and every module takes that value. The daemon's environment stays elsewhere only for what a child
process gets and the daemon's own `PATH`, `HOME` and `PASEO_HOME`. Box mode without a usable box homes' folder is a
refusal with one sentence, in the profile and in box mode's starter, never half box mode. A new setting of the boxes
is a field of the profile, read there once.

**Covered by:**

- BM34 (`test/host-profile.test.ts`, `test/box-mode-starter.test.ts`, `test/launch-wrap.test.ts`)
- BM35 (`test/host-profile-source.tree.test.ts`): no file of `server/` but the profile names one of the variables, the
  constant of one, or calls a reader of them.
