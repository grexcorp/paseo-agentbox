#!/bin/sh
# Paseo's CLI for the host user in box mode. There PASEO_HOME belongs to the box's uid (box-mode/paseo-daemon.sh), so
# the host user's own `paseo` reaches neither the socket the daemon opens for its user nor the file that names it. This
# wrapper runs the real `paseo` as that uid instead: it enters the user's own rootless user namespace (`podman
# unshare`), where paseo-cli-ns.sh derives the uid from the owner of PASEO_HOME and starts `paseo` as it.
#
# Usage: paseo-cli.sh <paseo's arguments>, or linked or copied as `paseo` first in PATH (paseo-cli-ns.sh and checks.sh
# beside it).
# What it passes on and when it refuses: docs/setup.md, "In your terminal, in box mode", and invariant BM5.
# Every refusal prints one sentence on stderr, exits 78 (EX_CONFIG) and runs nothing.
set -eu

refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

# This file by its real path, also when it is linked or copied as `paseo`; paseo-cli-ns.sh lies beside it.
self=$(readlink -f "$0")
here=$(dirname "$self")
second=$here/paseo-cli-ns.sh

# The second half and the checks it reads (checks.sh) run as root of the namespace, that is as the host user: they and
# their folder must be the caller's and writable by no one else, so that no box's user (who owns PASEO_HOME and the
# plugin installed there) can change them.
me=$(id -u)
for file in "$here" "$second" "$here/checks.sh"; do
  [ -e "$file" ] || refuse "paseo (box mode): $file is missing; nothing was run."
  mode=$(stat -L -c %u:%a -- "$file")
  owner=${mode%%:*}
  perm=${mode#*:}
  # The last two octal digits: group and others (`%a` leaves out leading zeros, so pad first).
  perm=00$perm
  group_other=${perm#"${perm%??}"}
  if [ "$owner" != "$me" ] || [ $((0$group_other & 022)) -ne 0 ]; then
    refuse "paseo (box mode): $file must be yours and writable by no one else; nothing was run."
  fi
done

# Next to PASEO_HOME, Paseo's CLI refuses PASEO_HOST; the wrapper always sets PASEO_HOME.
[ -z "${PASEO_HOST:-}" ] ||
  refuse "paseo (box mode): PASEO_HOST is set, and the wrapper is only for the local daemon: run paseo by its own path, with NODE_DISABLE_COMPILE_CACHE=1; nothing was run."

# PASEO_HOME as Paseo's CLI reads it: unset or empty means ~/.paseo, a leading ~/ is the home folder; then without
# `.`, `..`, doubled or trailing slashes, as Paseo's path.resolve gives it (links are not resolved here).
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
home=$(realpath -m -s -- "$home")

# A daemon started through this wrapper would run as the box's user without the starter's nosymfollow mounts
# (invariant BM1): starting the daemon is the box mode user unit's job. Paseo's CLI runs onboard, which starts one,
# for no arguments and for a first --relay or --no-relay. Otherwise the command is the first word that is no option
# and no value of the options that take one (--home, --host, -o, --format). Short options may stand in one word: -qo
# takes the next word, as -q -o does, while whatever follows the first o in its word is that one's value (-ojson).
starts_daemon="paseo (box mode): the daemon starts only through box mode's own service, not through this wrapper; nothing was run."
[ $# -gt 0 ] || refuse "$starts_daemon"
case "$1" in
  --relay | --no-relay) refuse "$starts_daemon" ;;
esac
first=
second_word=
skip=
for arg in "$@"; do
  if [ -n "$skip" ]; then
    skip=
    continue
  fi
  case "$arg" in
    --home | --host | --format) skip=1 ;;
    --* | -*o?*) ;;
    -*o) skip=1 ;;
    -*) ;;
    *)
      if [ -z "$first" ]; then
        first=$arg
      else
        second_word=$arg
        break
      fi
      ;;
  esac
done
case "$first $second_word" in
  'start '* | 'onboard '* | 'daemon start' | 'daemon run')
    refuse "$starts_daemon"
    ;;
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
# env(1) in paseo-cli-ns.sh would read a program path with `=` in it as a variable.
case "$paseo" in
  *=*) refuse "paseo (box mode): the path of paseo, $paseo, holds a '='; nothing was run." ;;
esac

exec podman unshare "$second" "$home" "$paseo" "$node" "$@"
