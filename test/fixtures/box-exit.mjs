#!/usr/bin/env node
// A box command that prints a marker and fails with exit code 2.
const MARKER = "BOX-OUTPUT-MARKER-5c1e";
process.stderr.write(MARKER);
process.stdout.write(`[{"name":"${MARKER}"}]`, () => process.exit(2));
