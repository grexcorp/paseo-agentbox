#!/bin/sh
# The second half of the box mode starter, called only by paseo-daemon.sh: it runs as root of the user's rootless user
# namespace (`podman unshare`), in a private mount namespace of its own. It mounts each data root again on itself with
# `nosymfollow` and `noexec`, so no link the box made leads the daemon's reads and writes out of it and no program
# the box wrote runs in the daemon's view, derives the box's uid from the owner of the data roots on disk (as
# `podman unshare` maps it, never written down), hands the host user's Podman socket to that uid alone, fixes what the
# git wrapper (bin/git) may run, and starts the daemon as that uid with no new privileges, a clean environment, the
# wrapper first in its PATH and `CONTAINER_HOST` naming the socket. Of the hardened starter it hands on only what
# paseo-daemon.sh found out outside the namespace: the starter, and the path it found hardened there.
#
# Usage: paseo-daemon-ns.sh --home <PASEO_HOME> --root <data root> [--root ...] --paseo <paseo>
#          --podman-socket <socket> --node <node> --path <the daemon's PATH>
#          [--box-starter <starter> [--box-starter-hardened <path>]]
# Every refusal prints one sentence on stderr, exits 78 (EX_CONFIG) and starts nothing.
set -eu

refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

# A path as /proc/self/mountinfo writes it: space, tab and backslash as octal escapes (a newline is refused before).
mountinfo_path() {
  printf '%s' "$1" | sed -e 's/\\/\\134/g' -e 's/ /\\040/g' -e 's/\t/\\011/g'
}

# The data root $1 as the daemon will see it: an absolute path to a folder with no link in it, mounted again on
# itself with nosymfollow and noexec. noexec also keeps the loader, which git may run, from mapping a program file the
# box wrote (docs/security.md, "Box mode: Paseo's own Git").
mount_root() {
  root=$1
  case "$root" in
    /*) ;;
    *) refuse "Box mode: the data root $root is not an absolute path; nothing was started." ;;
  esac
  case "$root" in
    *'
'*) refuse "Box mode: a data root has a line break in its path; nothing was started." ;;
  esac
  if [ ! -d "$root" ] || [ -L "$root" ] || [ "$(realpath -e -- "$root")" != "$root" ]; then
    refuse "Box mode: the data root $root is not a folder reached without links; nothing was started."
  fi
  mount --bind "$root" "$root" || refuse "Box mode could not mount the data root $root; nothing was started."
  mount -o remount,bind,nosymfollow,noexec "$root" || true
  # The last line for this mount point is the mount just made; its own options must hold nosymfollow and noexec.
  options=$(MOUNT_POINT=$(mountinfo_path "$root") awk '$5 == ENVIRON["MOUNT_POINT"] { options = $6 } END { print options }' /proc/self/mountinfo)
  case ",$options," in
    *,nosymfollow,*) ;;
    *) refuse "Box mode needs nosymfollow mounts (Linux 5.10 or later); nothing was started." ;;
  esac
  case ",$options," in
    *,noexec,*) ;;
    *) refuse "Box mode could not mount the data root $root with noexec; nothing was started." ;;
  esac
}

home=
paseo=
socket=
node=
daemon_path=
starter=
starter_hardened=
owner=
roots=
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || refuse "Box mode: $1 needs a value; nothing was started."
  case "$1" in
    --home) home=$2 ;;
    --paseo) paseo=$2 ;;
    --node) node=$2 ;;
    --podman-socket) socket=$2 ;;
    --path) daemon_path=$2 ;;
    --box-starter) starter=$2 ;;
    --box-starter-hardened) starter_hardened=$2 ;;
    --root)
      mount_root "$2"
      this=$(stat -c %u:%g -- "$2")
      [ -z "$owner" ] || [ "$this" = "$owner" ] ||
        refuse "Box mode: the data roots belong to different owners ($owner and $this); nothing was started."
      owner=$this
      roots="$roots$2
"
      ;;
    *) refuse "Box mode: unknown argument $1; nothing was started." ;;
  esac
  shift 2
done
if [ -z "$home" ] || [ -z "$paseo" ] || [ -z "$socket" ] || [ -z "$node" ] || [ -z "$daemon_path" ] || [ -z "$owner" ]; then
  refuse "Box mode needs --home, --paseo, --podman-socket, --node, --path and at least one --root; nothing was started."
fi

uid=${owner%%:*}
gid=${owner#*:}
# 0 is the host user itself: a data root it owns is no box's. The overflow uid is an owner outside the namespace.
overflow=$(cat /proc/sys/kernel/overflowuid)
if [ "$uid" -eq 0 ] || [ "$gid" -eq 0 ] || [ "$uid" -eq "$overflow" ]; then
  refuse "Box mode: the data roots belong to $owner in the namespace, not to a box's user; nothing was started."
fi
if [ ! -d "$home" ] || [ "$(realpath -e -- "$home")" != "$home" ] || [ "$(stat -c %u:%g -- "$home")" != "$owner" ]; then
  refuse "Box mode: PASEO_HOME $home is not a folder of the box's user $owner reached without links; nothing was started."
fi
# Boxes never mount PASEO_HOME: in a data root, a box could change the daemon's config for its next start.
while IFS= read -r root; do
  [ -n "$root" ] || continue
  case "$home/" in
    "${root%/}"/*) refuse "Box mode: PASEO_HOME $home lies in the data root $root; nothing was started." ;;
  esac
done <<ROOTS
$roots
ROOTS

# The host user's Podman socket goes to the box's uid alone: mode 600, then owned by that uid (docs/setup.md, "Box mode:
# Podman over its socket"). Every box runs as that uid on disk, so the socket must lie in no data root, which a box
# mounts. Its folder must be the host user's (0 here) and closed to group and others, and every folder above it root's
# (the overflow uid here) or the host user's and closed to group and others unless sticky: so no one else swaps the
# socket or a folder on its way for a link between these checks and chmod and chown. The socket itself is the host
# user's, or the box's uid's from an earlier start of the daemon. Every check runs before chmod and chown.
case "$socket" in
  *'
'*) refuse "Box mode: the Podman socket has a line break in its path; nothing was started." ;;
esac
if [ ! -S "$socket" ] || [ "$(realpath -e -- "$socket")" != "$socket" ]; then
  refuse "Box mode: the Podman socket $socket is no socket reached without links; nothing was started."
fi
while IFS= read -r root; do
  [ -n "$root" ] || continue
  case "$socket" in
    "${root%/}"/*) refuse "Box mode: the Podman socket $socket lies in the data root $root, which boxes mount; nothing was started." ;;
  esac
done <<ROOTS
$roots
ROOTS
folder=$(dirname -- "$socket")
folder_mode=$(stat -c %a -- "$folder")
if [ "$(stat -c %u -- "$folder")" != 0 ] || [ $((0$folder_mode & 022)) -ne 0 ]; then
  refuse "Box mode: the folder of the Podman socket $socket is not the host user's alone to write; nothing was started."
fi
above=$folder
while [ "$above" != / ]; do
  above=$(dirname -- "$above")
  read -r above_uid above_mode <<STAT
$(stat -c '%u %a' -- "$above")
STAT
  above_mode=$((0$above_mode))
  if { [ "$above_uid" != 0 ] && [ "$above_uid" != "$overflow" ]; } ||
    { [ $((above_mode & 022)) -ne 0 ] && [ $((above_mode & 01000)) -eq 0 ]; }; then
    refuse "Box mode: the folder $above above the Podman socket $socket is not root's or the host user's alone to write; nothing was started."
  fi
done
socket_uid=$(stat -c %u -- "$socket")
if [ "$socket_uid" != 0 ] && [ "$socket_uid" != "$uid" ]; then
  refuse "Box mode: the Podman socket $socket belongs to neither the host user nor the box's user; nothing was started."
fi
# A folder on the way the box's uid cannot pass would leave the daemon without Podman: refused now, before the socket
# changes hands, not at the first terminal.
setpriv --reuid "$uid" --regid "$gid" --clear-groups /bin/sh -c 'test -x "$1"' sh "$folder" ||
  refuse "Box mode: the box's user cannot reach the Podman socket $socket; nothing was started."
chmod 600 -- "$socket"
chown -h -- "$uid:$gid" "$socket"

case "$node" in
  /*) ;;
  *) refuse "Box mode: node $node is not an absolute path; nothing was started." ;;
esac
case "$paseo" in
  /*) ;;
  *) refuse "Box mode: paseo $paseo is not an absolute path; nothing was started." ;;
esac

# The git wrapper (bin/git) goes first in the daemon's PATH. What it lets Landlock execute is fixed here, once: the
# real git as /usr/local/bin, /usr/bin or /bin has it, git's own copy in its exec path, and the loader git names.
here=$(dirname "$(readlink -f "$0")")
setpriv=$(command -v setpriv) || refuse "Box mode needs setpriv in PATH; nothing was started."
setpriv=$(readlink -f -- "$setpriv")
git=$(PATH=/usr/local/bin:/usr/bin:/bin command -v git) || refuse "Box mode needs git in /usr/local/bin, /usr/bin or /bin; nothing was started."
git=$(readlink -f -- "$git")
exec_path=$(/usr/bin/env -i "$git" --exec-path) || refuse "Box mode could not ask git for its exec path; nothing was started."
self=$(readlink -e -- "$exec_path/git") || refuse "Box mode found no git in git's exec path $exec_path; nothing was started."
version=$("$git" --version) || refuse "Box mode could not ask git for its version; nothing was started."
major=$(printf '%s\n' "$version" | sed -n 's/^git version \([0-9]*\)\.\([0-9]*\).*$/\1/p')
minor=$(printf '%s\n' "$version" | sed -n 's/^git version \([0-9]*\)\.\([0-9]*\).*$/\2/p')
# Paseo's background fetch, which the wrapper answers, has the form of Git 2.41 and later; older, it fails each round.
if [ -z "$major" ] || [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 41 ]; }; then
  refuse "Box mode needs git 2.41 or later ($version); nothing was started."
fi
# The loader a program names, links resolved; empty for a program linked statically.
loader_of() {
  named=$("$node" "$here/elf-interpreter.mjs" "$1") || refuse "Box mode could not read which loader $1 needs; nothing was started."
  [ -z "$named" ] || readlink -e -- "$named" || refuse "Box mode found no loader for $1; nothing was started."
}
# In $(…) a refusal ends only the subshell: its exit code 78 is passed on.
loader=$(loader_of "$git") || exit 78
self_loader=$(loader_of "$self") || exit 78
[ "$self_loader" = "$loader" ] ||
  refuse "Box mode: git and its copy in $exec_path need different loaders; nothing was started."
# A wrapper the box's uid cannot run would be skipped in the PATH lookup, and the git after it run without a sandbox.
setpriv --reuid "$uid" --regid "$gid" --clear-groups /bin/sh -c 'test -r "$1" && test -x "$1"' sh "$here/bin/git" ||
  refuse "Box mode: the box's user cannot run the git wrapper $here/bin/git; nothing was started."

# CONTAINER_HOST reaches the daemon and every child it starts: their podman talks to the host user's service over the
# socket (podman runs remote when it is set). An own HOME for the box's uid comes with the user unit, in its own step.
# The hardened starter reaches it only as an absolute path, and the path paseo-daemon.sh found hardened only with it.
set -- PATH="$daemon_path" HOME="$home" PASEO_HOME="$home" SHELL=/bin/sh CONTAINER_HOST="unix://$socket" \
  BOX_MODE_SETPRIV="$setpriv" BOX_MODE_GIT="$git" BOX_MODE_GIT_SELF="$self" BOX_MODE_GIT_LOADER="$loader" \
  BOX_MODE_GIT_ROOTS="$roots"
if [ -n "$starter" ]; then
  case "$starter" in
    /*) set -- "$@" AGENT_VAULT_BOX_STARTER="$starter" ;;
    *) refuse "Box mode: the box starter $starter is not an absolute path; nothing was started." ;;
  esac
  case "$starter_hardened" in
    /*) set -- "$@" AGENT_VAULT_BOX_STARTER_HARDENED="$starter_hardened" ;;
  esac
fi
exec setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs /usr/bin/env -i "$@" \
  "$paseo" daemon run --home "$home"
