#!/usr/bin/env node
// A box command that prints a marker and ends by a signal.
const MARKER = "BOX-OUTPUT-MARKER-5c1e";
process.stderr.write(MARKER);
process.stdout.write(MARKER, () => process.kill(process.pid, "SIGTERM"));
