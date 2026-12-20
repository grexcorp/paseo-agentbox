# A script that reads its own file after handing it over

dash reads a script in blocks (8 KB) from the open file as it runs. A script that hands `PASEO_HOME` to the boxes'
user may run from the plugin's folder, which then lies in `PASEO_HOME`: a block read after the handover comes from a
file the boxes' user may write, and runs as the host user. `box-mode/setup.sh` read nothing more after its handover
only because of where its last block began.

**How it is handled:**

The whole body of such a script stands in functions, and its last line is `main "$@"; exit`: the shell has read the
whole file before the first step runs, and the `exit` on that line ends it before it reads on (a line added during the
run would otherwise be read after `main` returns). A script hands `PASEO_HOME` over when a line of it (not a comment)
runs `chown` through `podman unshare`, the host user's one way to give a file to a uid of its namespace; a chown
reached another way (a helper, a variable holding the command) is not found. The form is checked by the shell itself:
the file without its last line, run with xtrace and no `PATH`, traces no command and leaves `main` defined.

**Covered by:**

- BM25 (`test/box-mode-read-whole.test.ts`)
