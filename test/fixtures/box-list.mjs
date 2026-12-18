#!/usr/bin/env node
// A box command that lists two boxes and one invalid entry, and two profiles and one invalid entry.
const lists = {
  ls: [
    {
      name: "web",
      state: "running",
      imageCurrent: true,
      preview: "https://web.example.com/",
      role: "frontend",
      profile: "lean",
      memory: "8g",
    },
    {
      name: "db",
      state: "exited",
      imageCurrent: false,
      preview: null,
      role: null,
      ports: [5432],
      profile: "Bad",
      memory: "6g",
    },
    { name: "Bad Name", state: "running", imageCurrent: true, preview: null, role: null },
  ],
  profiles: [
    { name: "lean", title: "Lean", about: "Fewer tools, faster start." },
    { name: "web", title: "Web", about: "", default: true },
    { name: "--json", title: "Options", about: "" },
  ],
};
process.stdout.write(JSON.stringify(lists[process.argv[2]] ?? null));
