#!/bin/sh
# Starts the Paseo daemon in box mode, as the host user (from the user unit). It checks the kernel features box mode
# needs, then enters the user's own rootless user namespace (`podman unshare`) and a private mount namespace, where
# paseo-daemon-ns.sh mounts each data root with `nosymfollow` and `noexec`, hands the host user's Podman socket to the
# box's uid and starts the daemon as that uid, with `CONTAINER_HOST` naming the socket.
# docs/limits.md, "Box mode: what the kernel must offer", lists the features and the sentence each missing one prints.
#
# Usage: paseo-daemon.sh --home <PASEO_HOME> --root <data root> [--root <data root> ...] --paseo <paseo program>
#          --podman-socket <socket of the host user's `podman system service`>
#          [--update-socket <socket of the host user's updater, paseo-box-updater.socket>]
#          [--box-homes <the data root the plugin makes its built-in boxes' homes in>]
#          [--box-command <the box command, AGENT_VAULT_BOX_COMMAND of the daemon>]
# Takes nothing from the plugin's settings. Starts only a Paseo patched for box mode (apply-patch.mjs) that no one but
# root and the host user can change. Every refusal prints one sentence on stderr, exits 78 (EX_CONFIG) and starts
# nothing.
#
# AGENT_VAULT_BOX_STARTER, from the unit's environment, names the hardened starter (docs/setup.md, "Hardened starter"):
# set, it has to be an absolute path, and it reaches the daemon, which wraps every start in it. Before the daemon enters
# the namespace this script checks it here, as the host user, with the plugin's own rule (check-starter.mjs), and tells
# the daemon the starter it found hardened: inside, root of the host looks like any other user of it.
#
# BOX_MODE_SYS_ROOT is set only by the starter's tests (test/box-mode-starter.test.ts): it is put in front of /sys and
# /proc for the checks below and redirects only what they read. It frees nothing: the mounts still fail without the
# kernel's support, and paseo-daemon-ns.sh checks `nosymfollow` in the real /proc/self/mountinfo after mounting.
set -eu

refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

# Whether only root and the host user can change the file or folder $1: it is real root's (0) or the host user's, and
# group and others cannot write it, unless it is a sticky folder (as /tmp), where they cannot replace what is not
# theirs.
me=$(id -u)
alone_to_change() {
  read -r alone_uid alone_mode <<STAT
$(stat -c '%u %a' -- "$1")
STAT
  alone_mode=$((0$alone_mode))
  { [ "$alone_uid" = 0 ] || [ "$alone_uid" = "$me" ]; } &&
    { [ $((alone_mode & 022)) -eq 0 ] || { [ -d "$1" ] && [ ! -L "$1" ] && [ $((alone_mode & 01000)) -ne 0 ]; }; }
}

# The arguments: only these seven, each with a value. They are passed on unchanged once known.
home=
paseo=
socket=
update_socket=
box_homes=
box_homes_given=0
box_command=
box_command_given=0
roots=0
root_list=
n=$#
while [ "$n" -gt 0 ]; do
  case "$1" in
    --home | --root | --paseo | --podman-socket | --update-socket | --box-homes | --box-command) ;;
    *) refuse "Box mode: unknown argument $1; nothing was started." ;;
  esac
  [ "$n" -ge 2 ] || refuse "Box mode: $1 needs a value; nothing was started."
  case "$1" in
    --home) home=$2 ;;
    --paseo) paseo=$2 ;;
    --podman-socket) socket=$2 ;;
    --update-socket) update_socket=$2 ;;
    --box-homes)
      box_homes=$2
      box_homes_given=$((box_homes_given + 1))
      ;;
    --box-command)
      box_command=$2
      box_command_given=$((box_command_given + 1))
      ;;
    --root)
      roots=$((roots + 1))
      root_list="$root_list$2
"
      ;;
  esac
  set -- "$@" "$1" "$2"
  shift 2
  n=$((n - 2))
done
if [ -z "$home" ] || [ -z "$paseo" ] || [ -z "$socket" ] || [ "$roots" -eq 0 ]; then
  refuse "Box mode needs --home, --paseo, --podman-socket and at least one --root; nothing was started."
fi

# The box homes' folder (docs/setup.md, "Box mode: built-in boxes"): the plugin makes each built-in box's home there,
# and the box mounts it. So it is one of the data roots, which paseo-daemon-ns.sh mounts without following links, and
# lies neither in nor above PASEO_HOME, which no box mounts (the daemon's HOME is PASEO_HOME).
if [ "$box_homes_given" -gt 1 ]; then
  refuse "Box mode: --box-homes $box_homes is given more than once; nothing was started."
fi
if [ "$box_homes_given" -eq 1 ]; then
  if ! printf '%s' "$root_list" | grep -Fxq -- "$box_homes"; then
    refuse "Box mode: --box-homes $box_homes is not one of the data roots (--root); nothing was started."
  fi
  case "${home%/}/" in
    "${box_homes%/}"/*) refuse "Box mode: --box-homes $box_homes lies in or above PASEO_HOME $home, which boxes never mount; nothing was started." ;;
  esac
  case "${box_homes%/}/" in
    "${home%/}"/*) refuse "Box mode: --box-homes $box_homes lies in or above PASEO_HOME $home, which boxes never mount; nothing was started." ;;
  esac
  # Another data root in or above it would be a box's home, or hold one: a box would mount projects as its home.
  while IFS= read -r root; do
    [ -n "$root" ] && [ "$root" != "$box_homes" ] || continue
    case "${root%/}/" in
      "${box_homes%/}"/*) refuse "Box mode: --box-homes $box_homes lies in or above the data root $root; nothing was started." ;;
    esac
    case "${box_homes%/}/" in
      "${root%/}"/*) refuse "Box mode: --box-homes $box_homes lies in or above the data root $root; nothing was started." ;;
    esac
  done <<ROOTS
$root_list
ROOTS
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

# A socket the starter hands to the box's uid (check_socket <socket> <its name> <how to start its service>): an
# absolute path to a socket, no link, in no data root (every box runs as the boxes' uid on disk and mounts its data
# root, so a socket there would be every box's), and every folder above it root's or the host user's, closed to group
# and others unless sticky. paseo-daemon-ns.sh checks the folders again inside the namespace, but there every host user
# but this one shows as the overflow uid, as root does: only here is another host user's folder told apart from
# root's. Such a user could swap a folder on the way for a link between the checks and the chmod there.
check_socket() {
  case "$1" in
    /*) ;;
    *) refuse "Box mode: the $2 $1 is not an absolute path; nothing was started." ;;
  esac
  if [ ! -S "$1" ] || [ -L "$1" ]; then
    refuse "Box mode: $1 is no $2 ($3 first); nothing was started."
  fi
  while IFS= read -r root; do
    [ -n "$root" ] || continue
    case "$1" in
      "${root%/}"/*) refuse "Box mode: the $2 $1 lies in the data root $root, which boxes mount; nothing was started." ;;
    esac
  done <<ROOTS
$root_list
ROOTS
  folder=$1
  while [ "$folder" != / ]; do
    folder=$(dirname -- "$folder")
    alone_to_change "$folder" ||
      refuse "Box mode: the folder $folder above the $2 $1 is not root's or the host user's alone to write; nothing was started."
  done
}

# The daemon and what it starts reach Podman only over this socket (docs/setup.md, "Box mode: Podman over its socket").
# paseo-daemon-ns.sh checks who owns it and hands it to the box's uid.
check_socket "$socket" "Podman socket" "start the host user's podman system service"
# Paseo's update button reaches the host user's updater only over this one (docs/setup.md, "Box mode: Paseo's update
# button"); without it, Paseo's own npm runs and fails, as the daemon cannot change the install.
[ -z "$update_socket" ] || check_socket "$update_socket" "update socket" "start the host user's paseo-box-updater.socket"

here=$(dirname "$(readlink -f "$0")")

# The box command (docs/setup.md, "Box mode: the box command"): the daemon gets it only from this argument, as
# AGENT_VAULT_BOX_COMMAND, since its environment is set anew. It runs as the boxes' user and drives every box, so it
# is checked as the program it is: an absolute path to a file reached without links that no one but root and the host
# user can change, nor any folder above it. paseo-daemon-ns.sh checks that the boxes' user can run it.
if [ "$box_command_given" -gt 1 ]; then
  refuse "Box mode: --box-command is given more than once; nothing was started."
fi
if [ "$box_command_given" -eq 1 ]; then
  case "$box_command" in
    /*) ;;
    *) refuse "Box mode: the box command $box_command is not an absolute path; nothing was started." ;;
  esac
  if [ ! -f "$box_command" ] || [ -L "$box_command" ] || [ "$(realpath -e -- "$box_command")" != "$box_command" ]; then
    refuse "Box mode: the box command $box_command is no file reached without links; nothing was started."
  fi
  path=$box_command
  while :; do
    alone_to_change "$path" ||
      refuse "Box mode: the box command $box_command is not root's or the host user's alone to change; nothing was started."
    [ "$path" != / ] || break
    path=$(dirname -- "$path")
  done
fi

# node from the unit's PATH: paseo starts with `#!/usr/bin/env node`, and the daemon's PATH is cleared.
node=$(command -v node) || refuse "Box mode needs node in PATH; nothing was started."

# The Paseo the daemon runs must be patched for box mode (box-mode/apply-patch.mjs): its port allocator is the only
# place that runs a `portScript` from paseo.json, and patched it runs one only behind a plugin's wrap, never in the
# daemon. allocator-sha256.txt lists the patched allocator's sha256, one per line. The server is the one node loads for
# the CLI: resolved from the CLI's own code, as its import does.
entry=$(readlink -f -- "$paseo")
cli=$(dirname "$(dirname "$entry")")
exports=$(cd "$cli/dist/chunks" 2>/dev/null &&
  "$node" --input-type=module -e 'import { fileURLToPath } from "node:url"; console.log(fileURLToPath(import.meta.resolve("@getpaseo/server")))' 2>/dev/null) ||
  exports=
case "$exports" in
  /*/dist/server/server/exports.js) server=${exports%/dist/server/server/exports.js} ;;
  *) refuse "Box mode found no @getpaseo/server for $paseo; nothing was started." ;;
esac
allocator=$server/dist/server/server/workspace-service-port-allocator.js
[ -f "$allocator" ] || refuse "Box mode: the Paseo at $paseo has no port allocator; nothing was started."
sum=$(sha256sum <"$allocator" | cut -d' ' -f1)
if ! grep -qx -- "$sum" "$here/allocator-sha256.txt"; then
  refuse "Box mode: the Paseo at $paseo is not patched for box mode (its port allocator $sum is not in allocator-sha256.txt); nothing was started."
fi
# The check holds only while the daemon cannot change that install: Paseo's own update button runs npm as the daemon
# and would put the unpatched allocator back for the next worker. So the allocator, the CLI's program, and every folder
# from them up to / are root's or the host user's, and closed to group and others unless sticky, as for the Podman
# socket's folders.
for path in "$allocator" "$entry"; do
  while :; do
    alone_to_change "$path" ||
      refuse "Box mode: $path of the Paseo at $paseo is not root's or the host user's alone to change; nothing was started."
    [ "$path" != / ] || break
    path=$(dirname -- "$path")
  done
done
# The PATH the daemon and everything it starts get: the git wrapper first (paseo-daemon-ns.sh), node for paseo's `#!`.
daemon_path="$here/bin:$(dirname "$node"):/usr/bin:/bin"

# The hardened starter, checked here as the host user (invariant BM15): only a starter this check finds hardened is
# named to the daemon as such. A check that cannot run says so and leaves the starter as one at the Stage 1 boundary.
starter=${AGENT_VAULT_BOX_STARTER:-}
if [ -n "$starter" ]; then
  case "$starter" in
    /*) ;;
    *) refuse "Box mode: AGENT_VAULT_BOX_STARTER $starter is not an absolute path; nothing was started." ;;
  esac
  # node strips no types from a .ts file below a node_modules folder, where Paseo installs the plugin: the check and
  # the rule it imports run from a copy in a fresh folder of the host user's, laid out as in the plugin. Its own
  # output on stderr (a stack trace) stays out of the unit's log; the one line below says it failed.
  copy=$(mktemp -d) || copy=
  if [ -n "$copy" ] && mkdir -- "$copy/box-mode" "$copy/server" &&
    cp -- "$here/check-starter.mjs" "$copy/box-mode/" && cp -- "$here/../server/program-check.ts" "$copy/server/" &&
    hardened=$("$node" --experimental-strip-types --disable-warning=ExperimentalWarning \
      "$copy/box-mode/check-starter.mjs" "$starter" "$daemon_path" 2>/dev/null); then
    :
  else
    printf '%s\n' "Box mode could not check the box starter $starter outside the namespace; it is not called hardened." >&2
    hardened=
  fi
  [ -z "$copy" ] || rm -rf -- "$copy"
  set -- "$@" --box-starter "$starter"
  [ -z "$hardened" ] || set -- "$@" --box-starter-hardened "$hardened"
fi

# `podman unshare` runs only locally: a CONTAINER_HOST from the unit would send it to the service, which refuses it.
exec env -u CONTAINER_HOST podman unshare unshare --mount --propagation private "$here/paseo-daemon-ns.sh" "$@" \
  --node "$node" --path "$daemon_path"
