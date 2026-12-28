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

# Whether only root and the host user can change what node loads for Paseo's CLI and server (paseo-daemon.sh,
# setup.sh): $1 is the folder of box mode's files, $2 the node to run, $3 the CLI's package folder, $4 the server's
# (resolved from the CLI's code); @getpaseo/plugin is resolved from the server, as its import does. The set comes from
# the packages themselves (paseo-packages.mjs): these three and every package they name in package.json, and so on, each
# where node finds it, with no list by hand. Every file and folder in each package (a package one holds in a
# node_modules folder is not walked, each counts as its own; the node_modules folder itself is) is root's or the host
# user's and closed to group and others (no sticky exception inside: others could add a module there), and so is each
# node_modules folder node looks in for a name, and each folder where node looks for one that is missing (others could
# add it there); every folder above them up to / is as alone_to_change wants it. Nothing
# in a package but files and folders: a link is refused wherever it leads. Returns 0 when so; else 1, with paseo_held
# the first path found and paseo_held_why one of `open` (someone else may change it), `kind` (no file or folder),
# `unread` (find could not read all of the package paseo_held, or paseo-packages.mjs could not list the packages from
# it), `plugin` (no @getpaseo/plugin found from the server).
paseo_packages_held() {
  paseo_held=
  paseo_held_why=plugin
  held_plugin=$(cd "$4/dist/server/server" 2>/dev/null &&
    "$2" --input-type=module -e 'import { fileURLToPath } from "node:url"; console.log(fileURLToPath(import.meta.resolve("@getpaseo/plugin/server")))' 2>/dev/null) ||
    held_plugin=
  case "$held_plugin" in
    /*/dist/server/index.js) held_plugin=${held_plugin%/dist/server/index.js} ;;
    *) return 1 ;;
  esac
  held_list=$("$2" "$1/paseo-packages.mjs" "$3" "$4" "$held_plugin" 2>/dev/null) || {
    paseo_held=$3
    paseo_held_why=unread
    return 1
  }
  held_uid=$(id -u)
  # The packages in one find (one per package takes seconds for Paseo's hundreds): the first entry that is no file or
  # folder, not root's or the host user's, or open to group or others (a sticky folder too); node_modules folders in a
  # package are checked, their content is not walked.
  set --
  while IFS= read -r held_line; do
    case $held_line in "package "*) set -- "$@" "${held_line#package }" ;; esac
  done <<EOF
$held_list
EOF
  paseo_held=$(find "$@" \( \( ! -type f ! -type d \) -o \( ! -user 0 ! -user "$held_uid" \) -o -perm /022 \) \
    -print -quit -o -name node_modules -type d -prune 2>/dev/null) || {
    # The package find could not read whole, named.
    for paseo_held; do
      find "$paseo_held" -name node_modules -type d -prune -o -false >/dev/null 2>&1 || break
    done
    paseo_held_why=unread
    return 1
  }
  if [ -n "$paseo_held" ]; then
    if [ -L "$paseo_held" ] || { [ ! -f "$paseo_held" ] && [ ! -d "$paseo_held" ]; }; then
      paseo_held_why=kind
    else
      paseo_held_why=open
    fi
    return 1
  fi
  while IFS= read -r held_line; do
    paseo_held=${held_line#* }
    case $held_line in
      "modules "* | "closed "*)
        # A folder node looks in for a package, or for a node_modules folder: no link, and no one else may add a package
        # or a node_modules folder there, sticky or not.
        { [ -d "$paseo_held" ] && [ ! -L "$paseo_held" ]; } || {
          paseo_held_why=kind
          return 1
        }
        [ -z "$(find "$paseo_held" -maxdepth 0 \( \( ! -user 0 ! -user "$held_uid" \) -o -perm /022 \) -print)" ] || {
          paseo_held_why=open
          return 1
        }
        ;;
      "above "*)
        alone_to_change "$paseo_held" || {
          paseo_held_why=open
          return 1
        }
        ;;
    esac
  done <<EOF
$held_list
EOF
  paseo_held=
  paseo_held_why=
}

# The git wrapper's seccomp filter for this computer, in the box-mode/ folder $here (box-mode/git-seccomp.mjs makes it).
git_filter() {
  printf '%s' "$here/git-seccomp.$(uname -m).bpf"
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
  if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 41 ]; }; then
    refuse "Box mode needs setpriv from util-linux 2.41 or later (found ${found:-none}); $1."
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

  # The seccomp filter the git wrapper runs git under, tried here as it is loaded there.
  setpriv --no-new-privs --seccomp-filter "$(git_filter)" true >/dev/null 2>&1 ||
    refuse "Box mode needs a kernel and a setpriv (util-linux 2.41 or later) that load a seccomp filter, on x86_64 or arm64; $1."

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

# Gives the daemon's user the host user's Git identity (paseo-daemon-ns.sh, docs/setup.md, "Git identity"): with the
# real git $1, `user.name` and `user.email` of the host user, who runs this with its own HOME, go into the global Git
# configuration of PASEO_HOME $4, the daemon's HOME; nothing else of either file. Written as the box's uid $2 and gid
# $3, never as the host user: PASEO_HOME is that user's, and a link it put there must lead no write of the host user's.
# A value that is not set, empty or holds a control character leaves the daemon's as it is. Never refuses: a key that
# cannot be read or written is one sentence on stderr, without the value, and the daemon starts.
hand_git_identity() {
  for identity_key in user.name user.email; do
    identity_status=0
    # The x keeps line ends of the value itself, which $(...) would drop; git ends its answer with one of its own.
    identity=$(cd / && timeout 10 "$1" config --global --get "$identity_key" 2>/dev/null </dev/null && printf x) ||
      identity_status=$?
    case "$identity_status" in
      0) ;;
      1) continue ;;
      *)
        printf "Box mode could not read the host user's Git %s; the daemon keeps its own.\n" "$identity_key" >&2
        continue
        ;;
    esac
    identity=${identity%?x}
    case "$identity" in
      '' | *[[:cntrl:]]*) continue ;;
    esac
    (cd / && timeout 10 setpriv --reuid "$2" --regid "$3" --clear-groups --no-new-privs /usr/bin/env -i HOME="$4" \
      "$1" config --global --replace-all -- "$identity_key" "$identity") >/dev/null 2>&1 </dev/null ||
      printf 'Box mode could not write the Git %s for the daemon; the daemon keeps its own.\n' "$identity_key" >&2
  done
}
