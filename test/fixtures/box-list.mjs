#!/usr/bin/env node
// A box command that lists two boxes and one invalid entry.
process.stdout.write(
  JSON.stringify([
    { name: "web", state: "running", imageCurrent: true, preview: "https://web.example.com/", role: "frontend" },
    { name: "db", state: "exited", imageCurrent: false, preview: null, role: null, ports: [5432] },
    { name: "Bad Name", state: "running", imageCurrent: true, preview: null, role: null },
  ]),
);
