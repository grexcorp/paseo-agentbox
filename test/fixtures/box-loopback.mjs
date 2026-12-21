#!/usr/bin/env node
// A box command that lists one box whose preview is on this machine's loopback, as box commands may print it (B91).
const lists = {
  ls: [{ name: "web", state: "running", imageCurrent: true, preview: "http://127.0.0.1:47100/", role: null }],
  profiles: [],
};
process.stdout.write(JSON.stringify(lists[process.argv[2]] ?? []));
