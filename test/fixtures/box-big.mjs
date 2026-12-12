#!/usr/bin/env node
// A box command that prints more than 1 MiB, a marker over and over, then waits.
const MARKER = "BOX-OUTPUT-MARKER-5c1e";
process.stderr.write(MARKER);
process.stdout.write(MARKER.repeat(Math.ceil((2 << 20) / MARKER.length)));
setInterval(() => undefined, 60_000);
