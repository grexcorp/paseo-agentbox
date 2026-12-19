#!/bin/sh
# Paseo's CLI for the host user in box mode. There PASEO_HOME belongs to the box's uid (box-mode/paseo-daemon.sh), so
# the host user's own `paseo` cannot read the local credential the daemon writes there. This wrapper runs the real
# `paseo` as that uid instead: it enters the user's own rootless user namespace (`podman unshare`), where
# paseo-cli-ns.sh derives the uid from the owner of PASEO_HOME and starts `paseo` as it.
#
# Usage: paseo-cli.sh <paseo's arguments>, or linked as `paseo` first in PATH. Every argument reaches `paseo`
# unchanged, read by no shell. Of the environment it sets only PASEO_HOME (as the host user had it, else Paseo's
# default ~/.paseo) and PATH (the folder of node, /usr/bin, /bin); everything else is passed on as it is.
# `paseo` is the first one on PATH that is not this wrapper. Every refusal prints one sentence on stderr, exits 78
# (EX_CONFIG) and runs nothing.
set -eu

refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

# This file by its real path, also when it is linked or copied as `paseo`; paseo-cli-ns.sh lies beside it.
self=$(readlink -f "$0")
here=$(dirname "$self")

# PASEO_HOME as Paseo's CLI reads it: unset or empty means ~/.paseo, a leading ~/ is the home folder.
home=${PASEO_HOME:-}
case "$home" in
  '') home=${HOME:-}/.paseo ;;
  '~') home=${HOME:-} ;;
  '~/'*) home=${HOME:-}/${home#'~/'} ;;
esac
case "$home" in
  /*) ;;
  *) refuse "paseo (box mode): PASEO_HOME $home is not an absolute path; nothing was run." ;;
esac

# The real paseo: the first executable file of that name on PATH that is not this wrapper. Relative and empty PATH
# entries are skipped. The word splitting below reads PATH only, with globbing off.
paseo=
set -f
old_ifs=$IFS
IFS=:
for dir in ${PATH:-}; do
  case "$dir" in
    /*) ;;
    *) continue ;;
  esac
  [ -f "$dir/paseo" ] && [ -x "$dir/paseo" ] || continue
  found=$(readlink -f "$dir/paseo") || continue
  [ "$found" != "$self" ] || continue
  paseo=$found
  break
done
IFS=$old_ifs
set +f
[ -n "$paseo" ] || refuse "paseo (box mode): no paseo on PATH besides this wrapper; nothing was run."

# node from the user's PATH: paseo starts with `#!/usr/bin/env node`, and its PATH is set anew.
node=$(command -v node) || refuse "paseo (box mode): no node on PATH; nothing was run."
case "$node" in
  /*) ;;
  *) refuse "paseo (box mode): node $node is not an absolute path; nothing was run." ;;
esac

exec podman unshare "$here/paseo-cli-ns.sh" "$home" "$paseo" "$node" "$@"
