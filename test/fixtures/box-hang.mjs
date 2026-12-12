#!/usr/bin/env node
// A box command that prints a marker and never ends.
const MARKER = "BOX-OUTPUT-MARKER-5c1e";
process.stderr.write(MARKER);
process.stdout.write(MARKER);
setInterval(() => undefined, 60_000);
