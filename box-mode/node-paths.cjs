"use strict";
// Node's module search without HOME and NODE_PATH, for the daemon in box mode and every Node process it starts with its
// environment: box mode's starter (paseo-daemon-ns.sh) names this file in the daemon's NODE_OPTIONS, which Paseo hands
// on to its supervisor, its worker and its terminal worker. At its start Node adds `$HOME/.node_modules`,
// `$HOME/.node_libraries` and each folder of NODE_PATH to the folders `require()` searches last. In box mode HOME is
// PASEO_HOME, which the boxes' user can write, and a module Paseo asks for but does not have (`ws` tries `bufferutil`,
// and `utf-8-validate` on a Node without `buffer.isUtf8`) would be loaded from there, in the daemon. Here the search is built again with neither
// variable set; HOME and NODE_PATH stay as they were for everything else (Paseo and the plugin find their files in HOME,
// docs/setup.md, "Box mode: built-in boxes"). Node runs this before the program's first module, after it built the
// search. A Node without the builder, or a search that still names HOME or NODE_PATH, ends the process before the
// program runs (docs/security.md, "Box mode: the daemon's module search").
const Module = require("node:module");

const saved = { HOME: process.env.HOME, NODE_PATH: process.env.NODE_PATH };
if (typeof Module._initPaths !== "function") {
  throw new Error("box mode: this Node cannot build its module search again (node-paths.cjs); nothing was started");
}
delete process.env.HOME;
delete process.env.NODE_PATH;
try {
  Module._initPaths();
} finally {
  for (const [name, value] of Object.entries(saved)) {
    if (value !== undefined) process.env[name] = value;
  }
}
// The folders Node adds from the two variables, as it adds them.
const { delimiter, resolve } = require("node:path");
const fromVariables = [
  ...(saved.HOME ? [resolve(saved.HOME, ".node_modules"), resolve(saved.HOME, ".node_libraries")] : []),
  ...(saved.NODE_PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((folder) => resolve(folder)),
];
const left = (require.resolve.paths("bufferutil") ?? []).filter((path) => fromVariables.includes(path));
if (left.length > 0) {
  throw new Error(
    `box mode: Node's module search still names ${left.join(", ")} (node-paths.cjs); nothing was started`,
  );
}
