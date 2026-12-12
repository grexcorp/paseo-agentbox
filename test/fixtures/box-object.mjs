#!/usr/bin/env node
// A box command that prints a JSON object, not a list.
const MARKER = "BOX-OUTPUT-MARKER-5c1e";
process.stderr.write(MARKER);
process.stdout.write(JSON.stringify({ name: MARKER }));
