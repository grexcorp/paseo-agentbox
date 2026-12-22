#!/bin/sh
# Box mode's setup step that writes the plugin's own starter and its neutral start file before the daemon's first start
# (box-mode/setup.sh, `check` with its other checks, `on` before it hands PASEO_HOME to the boxes' user). It builds
# neutral-start.mjs beside it, with server/own-starter.ts and what that imports, into one file in a fresh temporary
# folder, with the esbuild of Paseo's server (the daemon builds the plugin with it too), and runs that file with node.
# esbuild and the modules Paseo hands the plugin at run time (@getpaseo/plugin, zod), which the plugin's folder need
# not hold, are looked up in the server's node_modules folders, as Node looks them up there.
#
# Usage: neutral-start.sh <node> <@getpaseo/server folder> check|on --home <PASEO_HOME> --node <node> --podman <podman>
# A build that fails prints one sentence on stderr and exits 78, before anything changed; else it ends as
# neutral-start.mjs ends.
set -u
node=$1
server=$2
shift 2
here=$(dirname "$(readlink -f "$0")")
refuse() {
  printf '%s\n' "Box mode setup: $1; nothing was changed." >&2
  exit 78
}
dir=$(mktemp -d) || refuse "no temporary folder to build the plugin's neutral start file in"
trap 'rm -rf -- "$dir"' EXIT
trap 'exit 1' HUP INT TERM
# shellcheck disable=SC2016
"$node" -e 'const [server, entry, out] = process.argv.slice(1);
const found = require("node:module").createRequire(`${server}/package.json`);
found("esbuild")
  .build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    nodePaths: found.resolve.paths("esbuild") ?? [],
    outfile: out,
    logLevel: "silent",
  })
  .catch(() => process.exit(1));' "$server" "$here/neutral-start.mjs" "$dir/neutral-start.mjs" 2>/dev/null ||
  refuse "the plugin's neutral start file could not be built with the esbuild of Paseo's server $server"
"$node" "$dir/neutral-start.mjs" "$@"
