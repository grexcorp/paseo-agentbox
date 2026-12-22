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
# Every file the build read (the metafile's inputs) and its folder, also with links resolved, must be root's or yours
# alone to change (a sticky folder may be open to others), as setup holds the files it reads itself: what esbuild finds
# beside or above the plugin's folder before the server's node_modules runs as you too. It prints the first other one
# and ends 2.
# shellcheck disable=SC2016
bad=$("$node" -e 'const [server, entry, out] = process.argv.slice(1);
const { realpathSync, statSync } = require("node:fs");
const { dirname } = require("node:path");
const found = require("node:module").createRequire(`${server}/package.json`);
const uid = process.getuid();
const alone = (path) =>
  [path, dirname(path)].every((at) => {
    const s = statSync(at);
    const open = (s.mode & 0o022) !== 0 && !(s.isDirectory() && (s.mode & 0o1000) !== 0);
    return (s.uid === 0 || s.uid === uid) && !open;
  });
found("esbuild")
  .build({
    entryPoints: [entry],
    absWorkingDir: "/",
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    nodePaths: found.resolve.paths("esbuild") ?? [],
    outfile: out,
    metafile: true,
    logLevel: "silent",
  })
  .then(
    (built) => {
      for (const input of Object.keys(built.metafile.inputs)) {
        const path = `/${input}`;
        if (!alone(path) || !alone(realpathSync(path))) {
          process.stdout.write(path);
          process.exit(2);
        }
      }
    },
    () => process.exit(1),
  );' "$server" "$here/neutral-start.mjs" "$dir/neutral-start.mjs" 2>/dev/null)
case $? in
  0) ;;
  2) refuse "the build of the plugin's neutral start file reads $bad, which is not root's or yours alone to change" ;;
  *) refuse "the plugin's neutral start file could not be built with the esbuild of Paseo's server $server" ;;
esac
"$node" "$dir/neutral-start.mjs" "$@"
