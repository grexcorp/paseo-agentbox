#!/bin/sh
# The second half of Paseo's CLI for the host user in box mode, called only by paseo-cli.sh: it runs as root of the
# user's rootless user namespace (`podman unshare`), derives the box's uid from the owner of PASEO_HOME (as
# `podman unshare` maps it, never written down) and starts `paseo` as that uid with no new privileges.
#
# Usage: paseo-cli-ns.sh <PASEO_HOME> <paseo> <node> <paseo's arguments>
# The first three are positional, so every argument after them reaches `paseo` unchanged. Every refusal prints one
# sentence on stderr, exits 78 (EX_CONFIG) and runs nothing.
set -eu

refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

[ $# -ge 3 ] || refuse "paseo (box mode): paseo-cli-ns.sh needs PASEO_HOME, paseo and node; nothing was run."
home=$1
paseo=$2
node=$3
shift 3

if [ ! -d "$home" ] || [ -L "$home" ] || [ "$(realpath -e -- "$home")" != "$home" ]; then
  refuse "paseo (box mode): PASEO_HOME $home is not a folder reached without links; nothing was run."
fi
owner=$(stat -c %u:%g -- "$home")
uid=${owner%%:*}
gid=${owner#*:}
# 0 is the host user itself: its PASEO_HOME is no box mode home. The overflow uid is an owner outside the namespace.
overflow=$(cat /proc/sys/kernel/overflowuid)
if [ "$uid" -eq 0 ] || [ "$gid" -eq 0 ]; then
  refuse "paseo (box mode): PASEO_HOME $home belongs to you, not to a box's user: run paseo itself; nothing was run."
fi
if [ "$uid" -eq "$overflow" ]; then
  refuse "paseo (box mode): PASEO_HOME $home belongs to no user of your namespace; nothing was run."
fi

# setpriv is looked up on the caller's PATH before PATH is set for paseo. PASEO_HOME and PATH are set by assignment,
# not by env(1): env would take a paseo path with `=` in it for a variable.
setpriv=$(command -v setpriv) || refuse "paseo (box mode): no setpriv on PATH; nothing was run."
PASEO_HOME=$home
PATH="$(dirname "$node"):/usr/bin:/bin"
export PASEO_HOME PATH
exec "$setpriv" --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs "$paseo" "$@"
