# The checks box mode's shell scripts share (paseo-daemon.sh, paseo-daemon-ns.sh, paseo-cli-ns.sh, setup.sh): read
# with `.`, never run. It lies beside them, and whoever copies them copies it too. It defines functions and one
# sentence only and runs nothing.

# Prints the one sentence $1 on stderr and ends the script with 78 (EX_CONFIG): every refusal of box mode.
refuse() {
  printf '%s\n' "$1" >&2
  exit 78
}

# Whether $1 is a folder reached without links: no link itself, and none on the way (`realpath -e` gives it back as
# it is).
folder_without_links() {
  [ -d "$1" ] && [ ! -L "$1" ] && [ "$(realpath -e -- "$1")" = "$1" ]
}

# The owner of $1 as the namespace (`podman unshare`) sees it: sets owner (uid:gid), owner_uid and owner_gid, and
# owner_kind: `host` for 0 in uid or gid (the host user itself, whose file is no box's), `outside` for the overflow
# uid (an owner outside the namespace, as root and every other host user show there), else `box`.
owner_of() {
  owner=$(stat -c %u:%g -- "$1")
  owner_uid=${owner%%:*}
  owner_gid=${owner#*:}
  if [ "$owner_uid" -eq 0 ] || [ "$owner_gid" -eq 0 ]; then
    owner_kind=host
  elif [ "$owner_uid" -eq "$(cat /proc/sys/kernel/overflowuid)" ]; then
    owner_kind=outside
  else
    owner_kind=box
  fi
}

# Whether only root and the host user can change the file or folder $1: it is real root's (0) or the host user's, and
# group and others cannot write it, unless it is a sticky folder (as /tmp), where they cannot replace what is not
# theirs.
alone_to_change() {
  read -r alone_uid alone_mode <<STAT
$(stat -c '%u %a' -- "$1")
STAT
  alone_mode=$((0$alone_mode))
  { [ "$alone_uid" = 0 ] || [ "$alone_uid" = "$(id -u)" ]; } &&
    { [ $((alone_mode & 022)) -eq 0 ] || { [ -d "$1" ] && [ ! -L "$1" ] && [ $((alone_mode & 01000)) -ne 0 ]; }; }
}

# Refuses unless the kernel and util-linux offer what box mode needs (docs/limits.md, "Box mode: what the kernel must
# offer"); each sentence ends with $1, what was (not) done. BOX_MODE_SYS_ROOT is set only by the tests
# (test/box-mode-starter.test.ts, test/box-mode-setup.test.ts): it is put in front of /sys and /proc for these reads.
kernel_ready() {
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
    refuse "Box mode needs setpriv from util-linux 2.40 or later (found ${found:-none}); $1."
  fi

  lsm=$(cat "$sys/sys/kernel/security/lsm" 2>/dev/null) || lsm=
  case ",$lsm," in
    *,landlock,*) ;;
    *) refuse "Box mode needs Landlock in the kernel (not in /sys/kernel/security/lsm); $1." ;;
  esac

  # Landlock ABI 2 (Linux 5.19): the git wrapper (bin/git) handles `refer`, without which git cannot rename a file into
  # another folder (`branch -m` fails). setpriv fails to set up a ruleset the kernel does not know.
  setpriv --landlock-access fs:refer true >/dev/null 2>&1 ||
    refuse "Box mode needs Landlock ABI 2 or later (Linux 5.19); $1."

  userns=$(cat "$sys/proc/sys/user/max_user_namespaces" 2>/dev/null) || userns=0
  case "$userns" in
    '' | *[!0-9]*) userns=0 ;;
  esac
  if [ "$userns" -eq 0 ]; then
    refuse "Box mode needs user namespaces (user.max_user_namespaces is 0); $1."
  fi
}

# Why preview_base_answer refused a base, for the refusals of paseo-daemon.sh and setup.sh. It leaves the value out: it
# may hold a line break.
PREVIEW_BASE_REFUSED="--preview-base is no http or https address of a host alone (no port, path, user or upper case)"

# Prints `taken` when the plugin's own rule (shared/preview-base.ts) takes $3 as the base of the built-in boxes' preview
# addresses, `refused` when not, nothing when the check could not run. $1 is a box-mode/ folder with the plugin's
# shared/ beside it (the plugin's or LIB's copy), $2 the node to run. The check runs from a copy laid out as in the
# plugin, as node strips no types below a node_modules folder.
preview_base_answer() {
  pb_answer=
  pb_copy=$(mktemp -d) || pb_copy=
  if [ -n "$pb_copy" ] && mkdir -- "$pb_copy/box-mode" "$pb_copy/shared" &&
    cp -- "$1/check-preview-base.mjs" "$pb_copy/box-mode/" && cp -- "$1/../shared/preview-base.ts" "$pb_copy/shared/"; then
    pb_answer=$("$2" --experimental-strip-types --disable-warning=ExperimentalWarning \
      "$pb_copy/box-mode/check-preview-base.mjs" "$3" 2>/dev/null) || pb_answer=
  fi
  [ -z "$pb_copy" ] || rm -rf -- "$pb_copy"
  case "$pb_answer" in
    taken | refused) printf '%s\n' "$pb_answer" ;;
  esac
}

# The PATH the daemon and everything it starts get in box mode (paseo-daemon.sh), printed: box mode's bin/ in the box
# mode folder $1 first (the git wrapper, paseo-daemon-ns.sh), the folder of node $2 for paseo's `#!`, the folder of
# paseo $3, where the plugin's calls of Paseo's CLI look for it (a global npm install puts it beside node only when
# npm's prefix is node's), then the system's fixed folders. setup.sh looks for podman on it (built-in boxes).
box_daemon_path() {
  printf '%s\n' "$1/bin:$(dirname -- "$2"):$(dirname -- "$3"):/usr/bin:/bin"
}
