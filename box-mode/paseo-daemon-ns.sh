#!/bin/sh
# The second half of the box mode starter, called only by paseo-daemon.sh: it runs as root of the user's rootless user
# namespace (`podman unshare`), in a private mount namespace of its own. It mounts each data root again on itself with
# `nosymfollow` and `noexec`, so no link the box made leads the daemon's reads and writes out of it and no program
# the box wrote runs in the daemon's view, derives the box's uid from the owner of the data roots on disk (as
# `podman unshare` maps it, never written down), hands the host user's Podman socket to that uid alone, fixes what the
# git wrapper (bin/git) may run, makes the copy of Paseo's terminal worker the daemon runs (worker-copy.mjs), gives the
# daemon's user the host user's Git name and e-mail (checks.sh, hand_git_identity), and starts the daemon as that uid
# with no new privileges, a clean environment, the wrapper first in its PATH and `CONTAINER_HOST` naming the socket.
#
# Usage: paseo-daemon-ns.sh --home <PASEO_HOME> --root <data root> [--root ...] --paseo <paseo>
#          --podman-socket <socket> [--update-socket <socket>] --node <node> --path <the daemon's PATH>
#          --server <@getpaseo/server> --worker-copies <folder for the terminal worker's copy>
#          --box-homes <data root> [--box-containerfile <file>] [--box-claude-settings <file>]
#          [--box-codex-requirements <file>] [--box-project-rules <folder>] [--preview-base <base>]
#          [--files-version <the version of box mode's files>]
# Every refusal prints one sentence on stderr, exits 78 (EX_CONFIG) and starts nothing.
set -eu

# refuse, folder_without_links and owner_of, shared with paseo-cli-ns.sh, and hand_git_identity.
here=$(dirname "$(readlink -f "$0")")
. "$here/checks.sh"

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
  folder_without_links "$root" ||
    refuse "Box mode: the data root $root is not a folder reached without links; nothing was started."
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
update_socket=
node=
daemon_path=
server=
worker_copies=
box_homes=
preview_base=
files_version=
own_vars=
owner=
owner_kind=
roots=
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || refuse "Box mode: $1 needs a value; nothing was started."
  case "$1" in
    --home) home=$2 ;;
    --paseo) paseo=$2 ;;
    --node) node=$2 ;;
    --podman-socket) socket=$2 ;;
    --update-socket) update_socket=$2 ;;
    --path) daemon_path=$2 ;;
    --server) server=$2 ;;
    --worker-copies) worker_copies=$2 ;;
    --box-homes) box_homes=$2 ;;
    --preview-base) preview_base=$2 ;;
    --files-version) files_version=$2 ;;
    --box-containerfile | --box-claude-settings | --box-codex-requirements | --box-project-rules)
      case "$2" in
        /*) ;;
        *) refuse "Box mode: $1 $2 is not an absolute path; nothing was started." ;;
      esac
      case "$2" in
        *'
'*) refuse "Box mode: $1 has a line break in its path; nothing was started." ;;
      esac
      case "$1" in
        --box-containerfile) own_vars="${own_vars}AGENTBOX_BOX_CONTAINERFILE=$2
" ;;
        --box-claude-settings) own_vars="${own_vars}AGENTBOX_BOX_CLAUDE_SETTINGS=$2
" ;;
        --box-project-rules) own_vars="${own_vars}AGENTBOX_BOX_PROJECT_RULES=$2
" ;;
        *) own_vars="${own_vars}AGENTBOX_BOX_CODEX_REQUIREMENTS=$2
" ;;
      esac
      ;;
    --root)
      mount_root "$2"
      first=$owner
      owner_of "$2"
      [ -z "$first" ] || [ "$owner" = "$first" ] ||
        refuse "Box mode: the data roots belong to different owners ($first and $owner); nothing was started."
      roots="$roots$2
"
      ;;
    *) refuse "Box mode: unknown argument $1; nothing was started." ;;
  esac
  shift 2
done
if [ -z "$home" ] || [ -z "$paseo" ] || [ -z "$socket" ] || [ -z "$node" ] || [ -z "$daemon_path" ] || [ -z "$owner" ] ||
  [ -z "$server" ] || [ -z "$worker_copies" ]; then
  refuse "Box mode needs --home, --paseo, --podman-socket, --node, --path, --server, --worker-copies and at least one --root; nothing was started."
fi
[ -n "$box_homes" ] || refuse "Box mode needs --box-homes, one of the data roots (--root); nothing was started."

uid=$owner_uid
gid=$owner_gid
# A data root of the host user or of an owner outside the namespace is no box's.
[ "$owner_kind" = box ] ||
  refuse "Box mode: the data roots belong to $owner in the namespace, not to a box's user; nothing was started."
overflow=$(cat /proc/sys/kernel/overflowuid)
if ! folder_without_links "$home" || [ "$(stat -c %u:%g -- "$home")" != "$owner" ]; then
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

# A socket of the host user goes to the box's uid alone (hand_socket <socket> <its name>): mode 600, then owned by that
# uid (docs/setup.md, "Box mode: Podman over its socket"). paseo-daemon.sh has refused a socket in a data root already,
# which every box would get. Its folder must be the host user's (0 here) and closed to group and others, and every
# folder above it root's (the overflow uid here, as every other host user is: paseo-daemon.sh tells them apart before
# the namespace) or the host user's and closed to group and others unless sticky: so no one else swaps the socket or a
# folder on its way for a link between these checks and chmod and chown. The socket itself is the host user's, or the
# box's uid's from an earlier start of the daemon. Every check runs before chmod and chown.
hand_socket() {
  case "$1" in
    *'
'*) refuse "Box mode: the $2 has a line break in its path; nothing was started." ;;
  esac
  if [ ! -S "$1" ] || [ "$(realpath -e -- "$1")" != "$1" ]; then
    refuse "Box mode: the $2 $1 is no socket reached without links; nothing was started."
  fi
  folder=$(dirname -- "$1")
  folder_mode=$(stat -c %a -- "$folder")
  if [ "$(stat -c %u -- "$folder")" != 0 ] || [ $((0$folder_mode & 022)) -ne 0 ]; then
    refuse "Box mode: the folder of the $2 $1 is not the host user's alone to write; nothing was started."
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
      refuse "Box mode: the folder $above above the $2 $1 is not root's or the host user's alone to write; nothing was started."
    fi
  done
  socket_uid=$(stat -c %u -- "$1")
  if [ "$socket_uid" != 0 ] && [ "$socket_uid" != "$uid" ]; then
    refuse "Box mode: the $2 $1 belongs to neither the host user nor the box's user; nothing was started."
  fi
  # A folder on the way the box's uid cannot pass would leave the daemon without the socket: refused now, before the
  # socket changes hands, not at its first use.
  setpriv --reuid "$uid" --regid "$gid" --clear-groups /bin/sh -c 'test -x "$1"' sh "$folder" ||
    refuse "Box mode: the box's user cannot reach the $2 $1; nothing was started."
}
hand_socket "$socket" "Podman socket"
# The updater's socket (paseo-box-updater.socket), when given: the npm shim (bin/npm) finds it in
# BOX_MODE_UPDATE_SOCKET. Both are checked before either changes hands.
[ -z "$update_socket" ] || hand_socket "$update_socket" "update socket"
chmod 600 -- "$socket"
chown -h -- "$uid:$gid" "$socket"
if [ -n "$update_socket" ]; then
  chmod 600 -- "$update_socket"
  chown -h -- "$uid:$gid" "$update_socket"
fi

case "$node" in
  /*) ;;
  *) refuse "Box mode: node $node is not an absolute path; nothing was started." ;;
esac
case "$paseo" in
  /*) ;;
  *) refuse "Box mode: paseo $paseo is not an absolute path; nothing was started." ;;
esac

# Paseo's agent tools reach every agent on the host: a provider behind the wrap must have them off, as box mode's
# setup writes it (paseo-tools.mjs). Box mode runs only Claude and Codex, each with the guard before its command: any
# other provider on, named in the config or turned on by Paseo itself, Paseo would ask without a hook (BM33). Checked
# here before each start, since the config lies in PASEO_HOME.
tools_status=0
tools_on=$("$node" "$here/paseo-tools.mjs" "$home/config.json" "$here/no-host-start" 2>/dev/null) || tools_status=$?
case "$tools_status" in
  0) ;;
  3) refuse "Box mode runs only Claude and Codex, each with box mode's guard before its command, and the provider $tools_on is on without it (turn it off: set agents.providers.$tools_on.enabled to false in $home/config.json); nothing was started." ;;
  1) refuse "Box mode: the provider $tools_on runs behind the wrap with Paseo's agent tools on (set agents.providers.$tools_on.paseoTools.enabled to false in $home/config.json); nothing was started." ;;
  *) refuse "Box mode could not check Paseo's agent tools in $home/config.json; nothing was started." ;;
esac

# The git wrapper (bin/git) goes first in the daemon's PATH. What it lets Landlock execute is fixed here, once: the
# real git as /usr/local/bin, /usr/bin or /bin has it, git's own copy in its exec path, and the loader git names; and
# the libraries it may read.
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
# The libraries both load, one per line, as the loader itself finds them; not with their links resolved, so an update of
# one goes on. The wrapper lets git read these and no program of the system.
libs=
if [ -n "$loader" ]; then
  for program in "$git" "$self"; do
    listed=$(/usr/bin/env -i "$loader" --list "$program") ||
      refuse "Box mode could not read which libraries $program needs; nothing was started."
    libs="$libs
$listed"
  done
  libs=$(printf '%s\n' "$libs" | sed -n 's/^[[:space:]]*\(.* => \)\{0,1\}\(\/.*\) (0x[0-9a-f]*)$/\2/p' | sort -u)
  [ -n "$libs" ] || refuse "Box mode could not read which libraries $git needs; nothing was started."
fi
# The seccomp filter the wrapper runs git under, which paseo-daemon.sh tried (kernel_ready in checks.sh).
filter=$(git_filter)
setpriv --reuid "$uid" --regid "$gid" --clear-groups /bin/sh -c 'test -r "$1"' sh "$filter" ||
  refuse "Box mode: the box's user cannot read the git wrapper's filter $filter; nothing was started."
# A wrapper the box's uid cannot run would be skipped in the PATH lookup, and the git after it run without a sandbox.
setpriv --reuid "$uid" --regid "$gid" --clear-groups /bin/sh -c 'test -r "$1" && test -x "$1"' sh "$here/bin/git" ||
  refuse "Box mode: the box's user cannot run the git wrapper $here/bin/git; nothing was started."

# Paseo's terminal worker, as the host user (0 here): its copy in the folder paseo-daemon.sh checked, never one in
# PASEO_HOME (worker-copy.mjs; the patched Paseo starts the worker only from BOX_MODE_TERMINAL_WORKER_COPIES).
# The copies the worker records in PASEO_HOME name are kept: read as the box's uid, the daemon's, with its rights and a
# time limit, so a link or a pipe the boxes' user put there holds or shows the host user nothing. A record that cannot
# be read, a name unlike Paseo's, more names than worker-copy.mjs hands on (MAX_IN_USE), or a read that fails, keeps
# every copy. It never asks for the home folder, so it needs no HOME. One run at a time, also against the updater's
# (flock).
prune=
in_use=$(timeout 30 setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs /usr/bin/env -i \
  "$node" "$here/worker-copy.mjs" records "$server" "$home" 2>/dev/null) && prune=--prune
# shellcheck disable=SC2086 # the names, one per line, are the arguments after --prune (records prints only Paseo's)
worker=$(IFS='
'
  set -f
  flock "$worker_copies" "$node" "$here/worker-copy.mjs" copy "$server" "$worker_copies" $prune ${prune:+$in_use}) ||
  refuse "Box mode could not copy Paseo's terminal worker into $worker_copies; nothing was started."
# A copy the box's uid cannot read would fail at the first terminal: refused now.
setpriv --reuid "$uid" --regid "$gid" --clear-groups /bin/sh -c 'test -r "$1"' sh "$worker" ||
  refuse "Box mode: the box's user cannot read Paseo's terminal worker $worker; nothing was started."

# The git wrapper lets git write only a repository in one of these: the data roots but the box homes' folder. The
# plugin reads the same list as the data roots a project folder may lie in.
git_roots=$(printf '%s' "$roots" | grep -Fxv -- "$box_homes" || true)
[ -z "$git_roots" ] || git_roots="$git_roots
"

# The daemon's TMPDIR, the box's uid's own, made by it with mode 700 and named after the host user, that uid and
# PASEO_HOME, so two daemons of one host user share neither it nor the plugin's git socket in it. Paseo's
# terminal worker puts its socket in PASEO_HOME, else, when the path is too long for a socket, in
# `$TMPDIR/paseo-<uid>`, and only then in `/tmp/paseo-<uid>`: with the uid the daemon sees here, which a Paseo of a host
# user with the same uid may have made first (uid 0 here), and the worker refuses a folder not its own. No Paseo of the
# host makes this name. Its 20 bytes leave room for the socket (`$tmp/paseo-<uid>/tw-<16 hex>-<pid, up to 7
# digits>-<uuid>.sock` within 107 bytes) with a uid of any length. A folder of that name the box's uid does not own with
# mode 700 is left as it is: the daemon gets a new folder of the box's uid from mktemp instead, whose name no one can
# take first.
host_uid=$(awk '$1 == 0 { print $2 }' /proc/self/uid_map)
name=$(printf '%s:%s:%s' "$host_uid" "$uid" "$home" | sha256sum | cut -c1-12)
[ ${#name} -eq 12 ] || refuse "Box mode could not name the daemon's temporary folder; nothing was started."
tmp=/tmp/pb-$name
setpriv --reuid "$uid" --regid "$gid" --clear-groups mkdir -m 700 -- "$tmp" 2>/dev/null || true
if [ -L "$tmp" ] || [ ! -d "$tmp" ] || [ "$(stat -c %u:%a -- "$tmp")" != "$uid:700" ]; then
  stable=$tmp
  tmp=$(setpriv --reuid "$uid" --regid "$gid" --clear-groups mktemp -d /tmp/pb-XXXXXX) ||
    refuse "Box mode could not make the daemon's temporary folder in /tmp; nothing was started."
  echo "Box mode: $stable is not a folder of the box's user with mode 700; the daemon's temporary folder is $tmp." >&2
fi

# CONTAINER_HOST reaches the daemon and every child it starts: their podman talks to the host user's service over the
# socket (podman runs remote when it is set). HOME is PASEO_HOME, the box's uid's own, which no box mounts (box mode's
# setup copies the credential files the plugin's settings name there).
# BOX_MODE_UPDATE_SOCKET names the updater's socket to the npm shim (bin/npm), empty without --update-socket.
# BOX_MODE_GIT_SOCKET is where the plugin listens for the git wrapper's fetch, pull and push, in the daemon's TMPDIR
# (mode 700, mounted by no box; within the 107 bytes as the terminal worker's longer name is).
# BOX_MODE_TERMINAL_WORKER_COPIES names the folder the patched Paseo starts its terminal worker from (above).
# NODE_OPTIONS loads node-paths.cjs first in the daemon and every Node process it starts with its environment: their
# module search then holds neither HOME's `.node_modules` and `.node_libraries` (PASEO_HOME's, which the boxes' user can
# write) nor NODE_PATH (docs/security.md, "Box mode: the daemon's module search"). Inside its double quotes Node reads
# a backslash as escaping the next character.
# NODE_DISABLE_COMPILE_CACHE: a newer Paseo keeps its compiled code in PASEO_HOME/cache/compile and runs it from there
# at the next start, in the daemon and in its CLI; Node then neither reads nor writes any.
preload=$(printf '%s' "$here/node-paths.cjs" | sed -e 's/[\\"]/\\&/g')
set -- PATH="$daemon_path" HOME="$home" PASEO_HOME="$home" TMPDIR="$tmp" SHELL=/bin/sh CONTAINER_HOST="unix://$socket" \
  NODE_OPTIONS="--require \"$preload\"" NODE_DISABLE_COMPILE_CACHE=1 BOX_MODE_UPDATE_SOCKET="$update_socket" \
  BOX_MODE_TERMINAL_WORKER_COPIES="$worker_copies" \
  BOX_MODE_SETPRIV="$setpriv" BOX_MODE_GIT="$git" BOX_MODE_GIT_SELF="$self" BOX_MODE_GIT_LOADER="$loader" \
  BOX_MODE_GIT_LIBS="$libs" BOX_MODE_GIT_FILTER="$filter" \
  BOX_MODE_GIT_ROOTS="$git_roots" BOX_MODE_GIT_SOCKET="$tmp/agentbox-git.sock"
# The box homes' folder, a data root paseo-daemon.sh checked: the plugin finds box mode by it and makes the built-in
# boxes' homes there (docs/setup.md, "Box mode: built-in boxes").
printf '%s' "$roots" | grep -Fxq -- "$box_homes" ||
  refuse "Box mode: --box-homes $box_homes is not one of the data roots (--root); nothing was started."
set -- "$@" AGENTBOX_BOX_HOMES="$box_homes"
# The base of the built-in boxes' preview addresses paseo-daemon.sh checked, as the plugin reads it
# (server/host-profile.ts, `PREVIEW_BASE_VAR`).
[ -z "$preview_base" ] || set -- "$@" AGENTBOX_PREVIEW_BASE="$preview_base"
# The version of box mode's files, which the plugin compares with its own (server/host-profile.ts, `FILES_VERSION_VAR`).
[ -z "$files_version" ] || set -- "$@" BOX_MODE_FILES_VERSION="$files_version"
# The host's own Containerfile and agent rules paseo-daemon.sh checked, as the plugin reads them (server/own-files.ts).
while IFS= read -r own_var; do
  [ -z "$own_var" ] || set -- "$@" "$own_var"
done <<OWN
$own_vars
OWN
# The daemon's Git identity, for its own commits and the built-in boxes: the host user's as it is at this start.
hand_git_identity "$git" "$uid" "$gid" "$home"
exec setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs /usr/bin/env -i "$@" \
  "$paseo" daemon run --home "$home"
