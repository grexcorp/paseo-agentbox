#!/bin/sh
# The second half of the box mode starter, called only by paseo-daemon.sh: it runs as root of the user's rootless user
# namespace (`podman unshare`), in a private mount namespace of its own. It mounts each data root again on itself with
# `nosymfollow`, so no link the box made leads the daemon's reads and writes out of it, derives the box's uid from the
# owner of the data roots on disk (as `podman unshare` maps it, never written down), and starts the daemon as that uid
# with no new privileges and a clean environment.
#
# Usage: paseo-daemon-ns.sh --home <PASEO_HOME> --root <data root> [--root ...] --paseo <paseo> --node <node>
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
# itself with nosymfollow.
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
  mount -o remount,bind,nosymfollow "$root" || true
  # The last line for this mount point is the mount just made; its own options must hold nosymfollow.
  options=$(MOUNT_POINT=$(mountinfo_path "$root") awk '$5 == ENVIRON["MOUNT_POINT"] { options = $6 } END { print options }' /proc/self/mountinfo)
  case ",$options," in
    *,nosymfollow,*) ;;
    *) refuse "Box mode needs nosymfollow mounts (Linux 5.10 or later); nothing was started." ;;
  esac
}

home=
paseo=
node=
owner=
roots=
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || refuse "Box mode: $1 needs a value; nothing was started."
  case "$1" in
    --home) home=$2 ;;
    --paseo) paseo=$2 ;;
    --node) node=$2 ;;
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
if [ -z "$home" ] || [ -z "$paseo" ] || [ -z "$node" ] || [ -z "$owner" ]; then
  refuse "Box mode needs --home, --paseo, --node and at least one --root; nothing was started."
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
case "$node" in
  /*) ;;
  *) refuse "Box mode: node $node is not an absolute path; nothing was started." ;;
esac
case "$paseo" in
  /*) ;;
  *) refuse "Box mode: paseo $paseo is not an absolute path; nothing was started." ;;
esac

# CONTAINER_HOST comes with the Podman socket, an own HOME for the box's uid with the user unit, noexec on the data
# roots with the git wrapper: each in its own step of box mode.
exec setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs \
  /usr/bin/env -i PATH="$(dirname "$node"):/usr/bin:/bin" HOME="$home" PASEO_HOME="$home" SHELL=/bin/sh \
  "$paseo" daemon run --home "$home"
