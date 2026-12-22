# A boundary of the box that stands only in the docs

(A way a box could not reach the host or the daemon, written in docs/security.md, with no test from inside a real
box that tries it.)

**How it is handled:**

Each boundary docs/security.md names for a box is tried from inside a built-in box, made with the plugin's own argv
(`podmanRunArgv`) against a real rootless Podman, and the sentence names its test.
A boundary that rests on a default of Podman or of the network it picks is set in the box's own options
(`BOX_OPTIONS` in `server/podman-boxes.ts`), not left to the host's `containers.conf`.
A boundary that a box's options cannot hold, because the network relays from the host's side, is held on the host
(box mode's network guard), and the setup checklist is red while it is missing.
Found once: rootless Podman's pasta mapped `host.containers.internal` to the host, and relayed every other connection
from the host's own network, where the daemon on `0.0.0.0` answered (BM36).

**Covered by:**

- BM36 (`test/box-mode/network.test.ts`, `test/built-in-boxes.test.ts`, `test/net-guard.test.ts`)
- B31, the seccomp profile (`test/box-mode/seccomp.test.ts`)
