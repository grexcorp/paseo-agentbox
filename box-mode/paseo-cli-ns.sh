#!/bin/sh
# The second half of Paseo's CLI for the host user in box mode, called only by paseo-cli.sh: it runs as root of the
# user's rootless user namespace (`podman unshare`), derives the box's uid from the owner of PASEO_HOME (as
# `podman unshare` maps it, never written down) and starts `paseo` as that uid with no new privileges and a clean
# environment.
#
# Usage: paseo-cli-ns.sh <PASEO_HOME> <paseo> <node> <paseo's arguments>
# The first three are positional, so every argument after them reaches `paseo` unchanged. Every refusal prints one
# sentence on stderr, exits 78 (EX_CONFIG) and runs nothing.
set -eu

# refuse, folder_without_links and owner_of, shared with paseo-daemon-ns.sh.
. "$(dirname -- "$0")/checks.sh"

[ $# -ge 3 ] || refuse "paseo (box mode): paseo-cli-ns.sh needs PASEO_HOME, paseo and node; nothing was run."
home=$1
paseo=$2
node=$3
shift 3

folder_without_links "$home" ||
  refuse "paseo (box mode): PASEO_HOME $home is not a folder reached without links; nothing was run."
owner_of "$home"
uid=$owner_uid
gid=$owner_gid
# The host user's own PASEO_HOME is no box mode home.
case "$owner_kind" in
  host) refuse "paseo (box mode): PASEO_HOME $home belongs to you, not to a box's user: run paseo itself; nothing was run." ;;
  outside) refuse "paseo (box mode): PASEO_HOME $home belongs to no user of your namespace; nothing was run." ;;
esac
setpriv=$(command -v setpriv) || refuse "paseo (box mode): no setpriv on PATH; nothing was run."

# paseo runs as the box's uid, whose processes (the daemon among them) may read its environment: it gets PASEO_HOME,
# PATH, and of the caller's variables only those for the terminal's look and language, never a token the host user
# has exported. HOME is /nonexistent and NODE_DISABLE_COMPILE_CACHE is set (BOX_MODE_ENV in server/paseo-cli.ts has the reasons). They go in front of paseo's arguments:
# the assignments, then paseo, then the arguments as given.
n=$#
[ -z "${TERM+x}" ] || set -- "$@" "TERM=$TERM"
[ -z "${COLORTERM+x}" ] || set -- "$@" "COLORTERM=$COLORTERM"
[ -z "${NO_COLOR+x}" ] || set -- "$@" "NO_COLOR=$NO_COLOR"
[ -z "${LANG+x}" ] || set -- "$@" "LANG=$LANG"
[ -z "${LC_ALL+x}" ] || set -- "$@" "LC_ALL=$LC_ALL"
[ -z "${TZ+x}" ] || set -- "$@" "TZ=$TZ"
set -- "$@" "$paseo"
while [ "$n" -gt 0 ]; do
  set -- "$@" "$1"
  shift
  n=$((n - 1))
done
exec "$setpriv" --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs \
  /usr/bin/env -i HOME=/nonexistent NODE_DISABLE_COMPILE_CACHE=1 PASEO_HOME="$home" PATH="$(dirname "$node"):/usr/bin:/bin" "$@"
