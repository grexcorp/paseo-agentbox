#!/bin/sh
# Starts the Paseo daemon in box mode, as the host user (from the user unit). It checks the kernel features box mode
# needs, then enters the user's own rootless user namespace (`podman unshare`) and a private mount namespace, where
# paseo-daemon-ns.sh mounts each data root with `nosymfollow` and `noexec`, hands the host user's Podman socket to the
# box's uid and starts the daemon as that uid, with `CONTAINER_HOST` naming the socket.
# docs/limits.md, "Box mode: what the kernel must offer", lists the features and the sentence each missing one prints.
#
# Usage: paseo-daemon.sh --home <PASEO_HOME> --root <data root> [--root <data root> ...] --paseo <paseo program>
#          --podman-socket <socket of the host user's `podman system service`>
# Takes nothing from the plugin's settings. Every refusal prints one sentence on stderr, exits 78 (EX_CONFIG) and
# starts nothing.
#
# BOX_MODE_SYS_ROOT is set only by the starter's tests (test/box-mode-starter.test.ts): it is put in front of /sys and
# /proc for the checks below and redirects only what they read. It frees nothing: the mounts still fail without the
# kernel's support, and paseo-daemon-ns.sh checks `nosymfollow` in the real /proc/self/mountinfo after mounting.
set -eu

refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

# The arguments: only these four, each with a value. They are passed on unchanged once known.
home=
paseo=
socket=
roots=0
n=$#
while [ "$n" -gt 0 ]; do
  case "$1" in
    --home | --root | --paseo | --podman-socket) ;;
    *) refuse "Box mode: unknown argument $1; nothing was started." ;;
  esac
  [ "$n" -ge 2 ] || refuse "Box mode: $1 needs a value; nothing was started."
  case "$1" in
    --home) home=$2 ;;
    --paseo) paseo=$2 ;;
    --podman-socket) socket=$2 ;;
    --root) roots=$((roots + 1)) ;;
  esac
  set -- "$@" "$1" "$2"
  shift 2
  n=$((n - 2))
done
if [ -z "$home" ] || [ -z "$paseo" ] || [ -z "$socket" ] || [ "$roots" -eq 0 ]; then
  refuse "Box mode needs --home, --paseo, --podman-socket and at least one --root; nothing was started."
fi

# The kernel features, before podman is called.
sys=${BOX_MODE_SYS_ROOT:-}

found=$(setpriv --version 2>/dev/null | sed -n 's/^setpriv from util-linux \([0-9][0-9.]*\).*$/\1/p') || found=
major=${found%%.*}
rest=${found#*.}
minor=${rest%%[!0-9]*}
case "$major.$minor" in
  [0-9]*.[0-9]*) ;;
  *) major=0 minor=0 ;;
esac
if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 40 ]; }; then
  refuse "Box mode needs setpriv from util-linux 2.40 or later (found ${found:-none}); nothing was started."
fi

lsm=$(cat "$sys/sys/kernel/security/lsm" 2>/dev/null) || lsm=
case ",$lsm," in
  *,landlock,*) ;;
  *) refuse "Box mode needs Landlock in the kernel (not in /sys/kernel/security/lsm); nothing was started." ;;
esac

# Landlock ABI 2 (Linux 5.19): the git wrapper (bin/git) handles `refer`, without which git cannot rename a file into
# another folder (`branch -m` fails). setpriv fails to set up a ruleset the kernel does not know.
setpriv --landlock-access fs:refer true >/dev/null 2>&1 ||
  refuse "Box mode needs Landlock ABI 2 or later (Linux 5.19); nothing was started."

userns=$(cat "$sys/proc/sys/user/max_user_namespaces" 2>/dev/null) || userns=0
case "$userns" in
  '' | *[!0-9]*) userns=0 ;;
esac
if [ "$userns" -eq 0 ]; then
  refuse "Box mode needs user namespaces (user.max_user_namespaces is 0); nothing was started."
fi

# The daemon and what it starts reach Podman only over this socket (docs/setup.md, "Box mode: Podman over its socket").
# paseo-daemon-ns.sh checks who owns it and hands it to the box's uid.
case "$socket" in
  /*) ;;
  *) refuse "Box mode: the Podman socket $socket is not an absolute path; nothing was started." ;;
esac
if [ ! -S "$socket" ] || [ -L "$socket" ]; then
  refuse "Box mode: $socket is no Podman socket (start the host user's podman system service first); nothing was started."
fi

# node from the unit's PATH: paseo starts with `#!/usr/bin/env node`, and the daemon's PATH is cleared.
node=$(command -v node) || refuse "Box mode needs node in PATH; nothing was started."
here=$(dirname "$(readlink -f "$0")")
# `podman unshare` runs only locally: a CONTAINER_HOST from the unit would send it to the service, which refuses it.
exec env -u CONTAINER_HOST podman unshare unshare --mount --propagation private "$here/paseo-daemon-ns.sh" "$@" --node "$node"
