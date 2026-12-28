#!/bin/sh
# Box mode's setup: moves a host into box mode and back, as the host user, without root (docs/setup.md, "Box mode: set
# up and back").
#
#   setup.sh on --home <PASEO_HOME> --root <data root> [--root ...] --box-homes <data root> --paseo <paseo>
#     --old-unit <the user unit that runs the daemon now> [--box-containerfile <file>] [--box-claude-settings <file>]
#     [--box-codex-requirements <file>] [--box-project-rules <folder>] [--preview-base <base>] [--provider claude|codex]...
#     [--cli-path <a PATH>]
#   setup.sh update [--version <x.y.z>]
#   setup.sh off
#
# on checks everything first and changes nothing when a check fails. Then it copies box-mode/ and the program check
# into a folder of the host user's (LIB, ~/.local/lib/paseo-box), links the CLI wrapper as `paseo` in a folder of its
# own (BIN, LIB/cli, first in the user's PATH), patches Paseo (apply-patch.mjs, keeping the files as they were),
# writes the user units (the daemon's starter, the Podman service and the updater, each on its socket in SOCKETS,
# ~/.local/share/paseo-box), stops the old unit and the running built-in boxes, copies PASEO_HOME with every owner for
# `off`, changes Paseo's config and the plugin's settings (setup-config.mjs), hands PASEO_HOME to the boxes' user and
# starts box mode. The plugin's own starter wraps every start in its project's built-in box. Box mode runs only Claude
# and Codex (both, or those --provider names): their commands get box mode's guard before them (no-host-start in LIB),
# so a start Paseo makes without the plugin's hook runs in the neutral box, never on the host, and every other
# provider is turned off in Paseo's config. Run again, it says so and changes nothing. A step that fails runs `off`,
# and the old unit runs again.
# --cli-path is the PATH of your login shell, in which the CLI wrapper's folder must come first; without it, setup's own
# PATH. It is only checked: no program is looked up on it, and neither a unit nor LIB/state holds it.
# With BOX_MODE_SETUP_RESULT set to a file (setup-from-app.sh), an `on` that fails at a step writes there `back` or
# `left` (everything put back, or not) and the step.
# The box homes an earlier box mode left stay, and it names them: no box gets one, as their project is not known, until
# the user says in the app whose it is (Create Box).
# off undoes every step `on` took, as far as it got: the new units go, the running boxes stop, those made in box mode
# go (their homes in --box-homes stay), the copy of PASEO_HOME
# comes back with every owner as before (yours, and the box's user's in the homes of boxes made outside box mode),
# config and settings with it, Paseo's files are as before the patch, the CLI link and the copies go, and the old unit
# starts. Run again, it says so and changes nothing.
# update brings the host's files and the plugin to a new version while box mode stays on; nothing in PASEO_HOME but the
# plugin's own version changes (setup-update.sh). It calls `apply-update` of the new version's setup.sh, which runs
# on's checks and steps for what it changes. One of on, off and update runs at a time (the lock on the home folder).
# What it keeps between them lies in LIB/state, the host user's. Every refusal prints one sentence on stderr and
# exits 78.
# The whole body stands in main, called by the last line, so nothing is read from this file once a step ran
# (docs/classes/read-after-handover.md).
main() {
  set -eu
  # What it makes (LIB, the units, the sockets' folder) is the host user's and closed to group and others to write.
  umask 022

  here=$(dirname "$(readlink -f "$0")")
  plugin=$(dirname "$here")
  # What goes into LIB: box-mode/ whole and these files of the plugin's (paths in it). setup runs and reads from
  # there too (checks.sh, setup-config.mjs, apply-patch.mjs, the unit templates and every other file), as the host user,
  # and the starter trusts the copies later: every file and folder of them, the plugin's folder and the folders the
  # files lie in must be no one's but root's or the host user's to change, and none a link (a copy would lead out of
  # LIB), before setup reads one. The copy step below copies this same set, so nothing is checked by a list by hand.
  # After `on` the plugin's own folder lies in PASEO_HOME, which the boxes' user owns: `off` runs from the copy in LIB.
  lib_files="server/program-check.ts shared/preview-base.ts shared/paseo-config.mjs server/worktrees-hash.mjs shared/exact-version.mjs shared/box-record.ts server/cli-path.mjs"
  open=$(find "$here" \( -type l -o \( ! -uid 0 ! -uid "$(id -u)" \) -o -perm /022 \) -print -quit 2>/dev/null) || open=
  [ -n "$open" ] || find "$here" >/dev/null 2>&1 || {
    printf '%s\n' "Box mode setup: cannot read all of $here; nothing was changed." >&2
    exit 78
  }
  for file in $lib_files; do
    [ -z "$open" ] || break
    # An update that was cut off may have left files of two versions here: it is put back below, before one is read.
    [ -e "$plugin/$file" ] || [ ! -f "$HOME/.local/lib/paseo-box/update/changing" ] || continue
    [ -e "$plugin/$file" ] || [ -L "$plugin/$file" ] || {
      printf '%s\n' "Box mode setup: $plugin/$file of the plugin is missing; nothing was changed." >&2
      exit 78
    }
    open=$(find "$plugin" "$(dirname -- "$plugin/$file")" "$plugin/$file" -maxdepth 0 \
      \( -type l -o \( ! -uid 0 ! -uid "$(id -u)" \) -o -perm /022 \) -print -quit)
  done
  if [ -n "$open" ]; then
    if [ -f "${HOME:?}/.local/lib/paseo-box/box-mode/setup.sh" ]; then
      todo="run the copy in ~/.local/lib/paseo-box/box-mode"
    else
      todo="install the plugin as your own user and run chmod -R go-w $plugin"
    fi
    printf '%s\n' "Box mode setup: $open is a link or not root's or yours alone to change, and setup runs as you; $todo; nothing was changed." >&2
    exit 78
  fi
  lib=${HOME:?}/.local/lib/paseo-box
  # What `off` keeps for good: every folder of the PASEO_HOME it moved aside, which the boxes' user had (handed).
  handed=$lib/handed
  # The folder of the copies of Paseo's terminal worker the starter and the updater make (worker-copy.mjs), both named
  # it in their units.
  copies=$lib/terminal-worker

  # A folder the boxes' user had may hold anything it wrote, also after `off` moved it aside: setup never runs from
  # one. PASEO_HOME after `off` is the copy `on` made, and a plugin installed anew lies in a folder no one handed over.
  # A folder above the plugin the boxes' user had must be yours and closed to group and others, so no one swaps what
  # setup reads.
  if [ -f "$handed" ]; then
    if grep -qxF -e "$here" -e "$plugin/server" -e "$plugin/shared" -- "$handed"; then
      printf '%s\n' "Box mode setup: $plugin lay in PASEO_HOME while box mode was on; install the plugin anew and run the setup.sh of that install; nothing was changed." >&2
      exit 78
    fi
    path=$plugin
    while :; do
      if grep -qxF -- "$path" "$handed"; then
        read -r path_uid path_mode <<STAT
$(stat -c '%u %a' -- "$path")
STAT
        if [ "$path_uid" != "$(id -u)" ] || [ $((0$path_mode & 022)) -ne 0 ]; then
          printf '%s\n' "Box mode setup: the folder $path above the plugin was the boxes' user's and is not yours alone to change now; make it yours and run chmod go-w on it; nothing was changed." >&2
          exit 78
        fi
      fi
      [ "$path" != / ] || break
      path=$(dirname -- "$path")
    done
  fi
  . "$here/checks.sh"

  # The CLI wrapper's own folder: ~/.local/bin/paseo is npm's link to Paseo itself where npm's prefix is ~/.local.
  bin=$lib/cli
  sockets=$HOME/.local/share/paseo-box
  units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
  state=$lib/state
  # The units box mode adds; the daemon's starts both sockets' services on its first use.
  DAEMON_UNIT=paseo-box-daemon.service
  NEW_UNITS="paseo-box-podman.socket paseo-box-podman.service paseo-box-updater.socket paseo-box-updater.service $DAEMON_UNIT"
  # How long the daemon's unit must stay up after its start to count as started (BOX_MODE_SETUP_WAIT, in seconds).
  wait_s=${BOX_MODE_SETUP_WAIT:-10}

  no() {
    refuse "Box mode setup: $1; nothing was changed."
  }

  # The server node loads for the CLI of the paseo $1, into `server`; empty without one.
  server_of() {
    server=$(cd "$(dirname "$(dirname "$(readlink -f -- "$1")")")/dist/chunks" 2>/dev/null &&
      "$node" --input-type=module -e 'import { fileURLToPath } from "node:url"; console.log(fileURLToPath(import.meta.resolve("@getpaseo/server")))' 2>/dev/null) ||
      server=
    case "$server" in
      /*/dist/server/server/exports.js) server=${server%/dist/server/server/exports.js} ;;
      *) server= ;;
    esac
  }

  # Whether the port allocator of the server $1 is one box mode's patch makes; of the version in the folder $2, else of
  # this one.
  allocator_allowed() {
    sum=$(sha256sum <"$1/dist/server/server/workspace-service-port-allocator.js" | cut -d' ' -f1)
    grep -qx -- "$sum" "${2:-$here}/allocator-sha256.txt"
  }

  # shellcheck disable=SC1091
  . "$here/setup-update.sh"

  # A signal ends the script through its EXIT trap, which puts back what `on` or `update` did so far.
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 131' QUIT
  trap 'exit 141' PIPE

  [ $# -ge 1 ] || no "say on, update or off"
  how=$1
  shift

  # One setup at a time: a lock on the home folder, held until this process ends. What Podman leaves running (its pause
  # process) must not hold it on.
  exec 9<"$HOME"
  flock -n 9 || no "another setup.sh runs"
  podman() { command podman "$@" 9<&-; }

  # ---------------------------------------------------------------------------------------------------------- off ---

  # The files of Paseo as box mode's patch makes them, in sha256sum's form, for `off` to tell a Paseo updated since. There
  # before patch-backup is, and that before the first file is patched (apply-patch.mjs).
  patched_sums=$state/patched.sha256
  # The boxes there were before box mode, as `on` listed them (`all_boxes`).
  listed=$state/boxes
  # What `off` notes for a run after it that finds it cut off (a kill, a power cut), each before the step it names: the
  # folders PASEO_HOME goes aside to, one per line; the folder beside PASEO_HOME the copy of `on` is copied to first;
  # which folder that is (`which_folder`); that the boxes of box mode went.
  went_aside=$state/aside
  beside=$state/beside
  back=$state/back
  boxes_went=$state/boxes-went
  # Where the old unit's file led to, when that was a link: its `disable` takes the link away.
  old_link=$state/old-unit-link
  # What $state is called once `off` is through, until it is removed.
  state_went=$lib/state.went
  # The copies of PASEO_HOME a run after an `off` cut off leaves to you.
  kept_copies=$lib/kept

  # Says $1 on the way back, which a line the terminal does not take any more must not end (`set -e` holds there).
  tell() {
    printf '%s\n' "$1" || :
  }

  # Everything on the way into box mode and back goes through your systemd, which not every shell of yours reaches.
  systemd_answers() {
    systemctl --user show-environment >/dev/null 2>&1 ||
      no "this shell does not reach your user's systemd (systemctl --user), as one opened with sudo or su does not; log in as $(id -un) and run $how again there"
  }

  # Whether the old unit is there to start again, or the file the link its `disable` took away led to.
  old_unit_there() {
    ! systemctl --user cat "$old_unit" >/dev/null 2>&1 || return 0
    [ -f "$old_link" ] || return 1
    target=$(cat -- "$old_link")
    case "$target" in /*) ;; *) target=$units/$target ;; esac
    [ -f "$target" ]
  }

  # PASEO_HOME as box mode left it, moved aside whole into $aside: notes each of its folders as handed (setup refuses
  # to run from one), and drops the notes of folders in PASEO_HOME, which is the copy `on` made now.
  note_handed() {
    # Each folder is noted first, then opened to its owner (the boxes' user may have closed one), before find reads it.
    # A line outside the folder comes from a folder name with a line break, and is dropped.
    find "$aside" -type d -print \( -perm -u=rwx -o -exec chmod u+rwx -- {} \; \) |
      awk -v top="$aside" '$0 == top || index($0, top "/") == 1' >"$handed.new"
    [ ! -f "$handed" ] ||
      awk -v home="$home" '!($0 == home || index($0, home "/") == 1)' "$handed" >>"$handed.new"
    sort -u -o "$handed.new" -- "$handed.new"
    mv -- "$handed.new" "$handed"
    chmod 700 -- "$aside"
  }

  # Stops the running built-in boxes (the plugin's label, BOX_LABEL in server/podman-boxes.ts): each holds the folders of
  # PASEO_HOME it mounted at its start, so one that ran on would write into a home while it is copied, and after `off`
  # into the folder aside. The next start in a box starts it again, with the folders that lie there then.
  stop_boxes() {
    running=$(podman ps -q --filter label=paseo-agentbox.box) || return 1
    # shellcheck disable=SC2086
    [ -z "$running" ] || podman stop $running >/dev/null
  }

  # box-records.mjs with the arguments given. From a copy laid out
  # as in the plugin, as node strips no types below a node_modules folder; the plugin's files were checked above.
  box_records() {
    records=$(mktemp -d) || return 1
    if mkdir -- "$records/box-mode" "$records/shared" &&
      cp -- "$here/box-records.mjs" "$records/box-mode/" && cp -- "$plugin/shared/box-record.ts" "$records/shared/" &&
      "${node:-node}" --experimental-strip-types --disable-warning=ExperimentalWarning \
        "$records/box-mode/box-records.mjs" "$@"; then
      records_code=0
    else
      records_code=1
    fi
    rm -rf -- "$records"
    return "$records_code"
  }

  # Every built-in box there is, also a stopped one: `<id> <container name>` per line.
  all_boxes() {
    podman ps -a --no-trunc --filter label=paseo-agentbox.box --format '{{.ID}} {{.Names}}'
  }

  # The way out of a container that keeps its box's name. The tab neither deletes nor creates the shared box, and Set Up
  # Again needs its record, which a start writes also when it then meets the container.
  FREE_NAME="on the Boxes tab without its chats, then choose Create Box; for the shared box none choose Set Up Again, and where that fails, start an agent without a project once and choose it again."
  REMOVE_FAILED="Box mode setup: could not remove every box made in box mode; it keeps its name, so where a box of that name cannot be made, delete it $FREE_NAME"

  # Removes the containers of the ids $1; the box homes stay.
  remove_boxes() {
    # shellcheck disable=SC2086
    [ -z "$1" ] || podman rm --force -- $1 >/dev/null
  }

  # Removes every box box mode made, by what its container shows: the folder it mounts as its home (BOX_HOME in
  # server/podman-boxes.ts) lies in the box homes' folder. Not by $listed: the old daemon, started by hand after an `on`
  # cut off, makes boxes too, with their homes in PASEO_HOME. One of those whose home went aside with it is named.
  remove_new_boxes() {
    box_homes=$(awk 'last == "--box-homes" { found = $0 } { last = $0 } END { print found }' "$state/args") &&
      [ -n "$box_homes" ] || return 1
    there=$(all_boxes) || return 1
    made=
    lost=
    untold=0
    while read -r id name; do
      [ -n "$id" ] || continue
      box_home=$(podman container inspect \
        --format '{{range .Mounts}}{{if eq .Destination "/home/node"}}{{.Source}}{{end}}{{end}}' "$id" </dev/null) || {
        untold=1
        continue
      }
      case "$box_home" in
        "$box_homes"/*) made="$made $id" ;;
        "$home"/*) [ -d "$box_home" ] || lost="$lost ${name#paseo-agentbox-}" ;;
      esac
    done <<BOXES
$there
BOXES
    [ -z "$lost" ] ||
      tell "Box mode setup: these boxes stay, but their homes went aside with PASEO_HOME:$lost. Delete each $FREE_NAME"
    remove_boxes "${made# }" && [ "$untold" = 0 ]
  }

  # Without that list (box mode set up by an older version, or its `off` ran): removes every box recorded only in a
  # folder `off` moved aside, not in PASEO_HOME. The others stay and are named.
  remove_left_boxes() {
    there=$(all_boxes) || return 1
    told=$(printf '%s\n' "$there" | box_records left "$home" "$handed") || return 1
    kept=$(printf '%s\n' "$told" | sed -n 's/^keep //p' | tr '\n' ' ')
    [ -z "$kept" ] ||
      tell "Box mode setup: these boxes stay, as setup cannot tell that box mode made them: ${kept% }. Where one cannot be used, delete it $FREE_NAME"
    remove_boxes "$(printf '%s\n' "$told" | sed -n 's/^remove //p')"
  }

  # Marks each box PASEO_HOME records that has no container (box mode's went, or it was deleted in box mode) as missing,
  # so its next start makes it on its home.
  mark_missing_boxes() {
    there=$(all_boxes) || return 1
    printf '%s\n' "$there" | box_records mark "$home"
  }

  # Removes `paseo` in the folder $1 when it is the CLI wrapper's link, and nothing else. An `on` of an older version put
  # the link into ~/.local/bin; every other paseo there is yours.
  remove_wrapper_link() {
    [ "$(readlink -- "$1/paseo")" != "$lib/box-mode/paseo-cli.sh" ] || rm -f -- "$1/paseo"
  }

  # Whether PASEO_HOME's folder and $state are one mount, so the copy `on` made goes back by a rename. A hard link tells:
  # it needs one too, and is never made by copying, as mv does where it cannot rename.
  one_mount() {
    # Noted before it is made, so a run after one cut off here takes it away.
    [ ! -f "$state/probe" ] || rm -f -- "$(cat -- "$state/probe")"
    probe=$(mktemp -u -- "$home-box-mode-probe-XXXXXX")
    printf '%s\n' "$probe" >"$state/probe"
    ln -- "$state/setup.env" "$probe" 2>/dev/null || return 1
    rm -f -- "$probe"
  }

  # Removes what a setup cut off in `linked_folders` left in the folder $1: empty files of yours with the names given there.
  drop_probes() {
    find "$1/" -mindepth 1 -maxdepth 1 -type f -size 0 -user "$(id -u)" \
      \( -name 'box-mode-probe-??????' -o -name 'box-mode-probe-??????-link' \) -delete 2>/dev/null || :
  }

  # Whether the folders $1 and $2 are one mount, as `one_mount` tells it, before there is a $state.
  linked_folders() {
    drop_probes "$1"
    drop_probes "$2"
    from=$(mktemp -- "$1/box-mode-probe-XXXXXX" 2>/dev/null) || return 1
    # Another name, as $1 and $2 may be the same folder.
    probe=$2/${from##*/}-link
    linked=0
    ln -- "$from" "$probe" 2>/dev/null || linked=1
    rm -f -- "$from" "$probe"
    return "$linked"
  }

  # Which folder $1 is, by its number and its birth: both stay when it is renamed.
  which_folder() {
    stat -c '%i %.9W' -- "$1"
  }

  # Whether PASEO_HOME is the folder an `off` made from the copy in $state, noted before it went to its place.
  is_back() {
    [ -f "$back" ] && [ -d "$home" ] && [ "$(which_folder "$home")" = "$(cat -- "$back")" ]
  }

  # Before `off` changes anything: whether PASEO_HOME can come back.
  can_go_back() {
    ! is_back || return 0
    # An `off` had put PASEO_HOME back and was cut off while it removed the copy, which may not be whole any more.
    [ ! -d "$state/home.went" ] ||
      no "PASEO_HOME ($home) is not the folder an earlier off put back; connect the disk it lies on, or move $state/home.went (what is left of the copy it came from) to another place, then run off again"
    [ -d "$state/home" ] || return 0
    path=$(dirname -- "$home")
    [ -d "$path" ] || no "the folder PASEO_HOME lies in ($path) is not there; connect its disk, then run off again"
    ! one_mount || return 0
    # The room for the copy beside PASEO_HOME, where the one `on` made cannot be renamed. What an `off` cut off copied
    # there is made anew.
    drop_beside
    size=$(podman unshare du -s -B1 -- "$state/home" 2>/dev/null) || :
    size=${size%%[!0-9]*}
    [ -n "$size" ] || no "cannot measure the copy of PASEO_HOME in $state/home"
    free=$(df -P -B1 -- "$path" | awk 'NR == 2 { print $4 }')
    [ "$size" -lt "$free" ] || no "there is no room to put PASEO_HOME back ($size bytes) in $path ($free bytes free)"
  }

  drop_beside() {
    [ ! -f "$beside" ] || podman unshare rm -rf -- "$(cat -- "$beside")"
    rm -f -- "$beside"
  }

  # Moves PASEO_HOME aside and puts the copy `on` made in its place, by renames alone. $state/home stays whole until
  # PASEO_HOME is there, so a run after one cut off anywhere begins anew from it, unless `is_back` knows PASEO_HOME.
  # Each `sync` holds that through a power cut: a note and a copy are on the disk before the step that relies on them.
  put_home_back() {
    # Started by hand after an `off` cut off, the old daemon would write into the PASEO_HOME put back.
    [ ! -f "$went_aside" ] || systemctl --user stop "$old_unit" || :
    drop_beside
    copy=$state/home
    if ! one_mount; then
      copy=$(mktemp -u -- "$home-box-mode-back-XXXXXX")
      printf '%s\n' "$copy" >"$beside"
      sync -f "$state"
      # In the namespace, whose root alone reads files of other owners and keeps those.
      podman unshare cp -a -- "$state/home" "$copy"
      which_folder "$copy" >"$back"
      sync -f "$(dirname -- "$home")" "$state"
    fi
    if [ -d "$home" ]; then
      # PASEO_HOME and what the daemon made there are the host user's again (0 in the namespace).
      podman unshare chown -R -h 0:0 "$home"
      aside=$(mktemp -u -- "$home-box-mode-$(date +%Y-%m-%d-%H%M%S)-XXXXXX")
      printf '%s\n' "$aside" >>"$went_aside"
      sync -f "$state"
      mv -T -- "$home" "$aside"
    fi
    podman unshare mv -T -- "$copy" "$home"
    sync -f "$(dirname -- "$home")" "$state"
    put_back_now=1
  }

  # Removes the copy PASEO_HOME came from, but only in the run that put PASEO_HOME back from it. A later one cannot be
  # sure of that: it keeps what there is, out of $state, which goes, and names it.
  remove_copy() {
    if [ "$put_back_now" = 1 ] && [ -d "$state/home" ]; then
      # A name of its own first: a removal cut off would leave a part under the name of the whole.
      podman unshare mv -T -- "$state/home" "$state/home.went"
      podman unshare rm -rf -- "$state/home.went"
    fi
    for rest in "$state/home" "$state/home.went"; do
      [ -d "$rest" ] || continue
      # Closed: the boxes' user passes LIB.
      mkdir -p -- "$kept_copies"
      chmod 700 -- "$kept_copies"
      podman unshare mv -T -- "$rest" "$(mktemp -u -- "$kept_copies/paseo-home-XXXXXX")"
    done
    for rest in "$kept_copies"/*; do
      [ ! -d "$rest" ] ||
        tell "A copy of PASEO_HOME from before box mode stays in $rest: an off was cut off before it had removed it, and parts of it may be gone. Delete it once you see that PASEO_HOME is complete."
    done
  }

  # The folders PASEO_HOME went aside to, those of an `off` cut off too.
  folders_aside() {
    [ ! -f "$went_aside" ] || while IFS= read -r folder; do [ ! -d "$folder" ] || printf '%s\n' "$folder"; done <"$went_aside"
  }

  # Whether each of Paseo's files is as the patch makes it or as it was before it: `on` was cut off while it patched them,
  # or `off` while it put them back.
  half_put_back() {
    while read -r sum file; do
      [ "$({ sha256sum <"$server/dist/server/$file"; } 2>/dev/null | cut -d' ' -f1)" = "$sum" ] ||
        cmp -s -- "$state/patch-backup/$file" "$server/dist/server/$file" || return 1
    done <"$patched_sums"
  }

  # Paseo's files as before the patch, each in one step, so a run cut off leaves none in part.
  put_paseo_back() {
    (cd "$state/patch-backup" && find . -type f) | while IFS= read -r file; do
      cp -- "$state/patch-backup/$file" "$server/dist/server/$file.box-mode-new" &&
        mv -T -- "$server/dist/server/$file.box-mode-new" "$server/dist/server/$file" || exit 1
    done
  }

  # Leaves nothing in LIB/box-mode but the script that ends the network guard.
  only_guard_script() {
    [ ! -d "$lib/box-mode" ] || find "$lib/box-mode" -mindepth 1 -maxdepth 1 ! -name net-guard.sh -exec rm -rf -- {} +
  }

  # Whether Paseo's files are still as the patch left them.
  patched_as_noted() {
    (cd "$server/dist/server" && sha256sum --quiet --status -c "$patched_sums")
  }

  do_off() {
    # shellcheck disable=SC1091
    . "$state/setup.env"
    # Paseo's files from before the patch fit only the Paseo `on` patched. One of them changed since: Paseo was updated
    # (and patched anew) or installed anew. Installed anew, it is not patched and keeps its files; updated, it stays
    # patched, and off changes nothing.
    restore=1
    if [ -d "$state/patch-backup" ] && [ -f "$patched_sums" ] &&
      ! patched_as_noted && ! half_put_back; then
      sum=$(sha256sum <"$server/dist/server/server/workspace-service-port-allocator.js" | cut -d' ' -f1)
      if [ ! -f "$lib/box-mode/allocator-sha256.txt" ] || grep -qx -- "$sum" "$lib/box-mode/allocator-sha256.txt"; then
        no "Paseo was updated since box mode patched it, and its files from before the patch do not fit it; install Paseo anew (npm install -g @getpaseo/cli), then run off again"
      fi
      restore=0
    fi
    # What is left of a copy `on` ran out of room for takes the room every step below may need. One that does not go
    # away is no reason to stop here.
    [ ! -d "$state/home.new" ] || podman unshare rm -rf -- "$state/home.new" || :
    # From here on `off` alone ends it, which `on`, `update` and the setup checklist read here.
    touch -- "$state/halfway" || :
    sync -f "$state"
    # The network guard is root's to end, by its script here.
    guard_on=0
    ! systemctl is-active --quiet paseo-box-net-guard.service 2>/dev/null || guard_on=1
    systemctl --user disable --now $NEW_UNITS >/dev/null 2>&1 || true
    for unit in $NEW_UNITS; do rm -f -- "$units/$unit"; done
    systemctl --user daemon-reload || true
    systemctl --user reset-failed $NEW_UNITS >/dev/null 2>&1 || true
    # PASEO_HOME comes back whole as `on` copied it, before it changed anything: the old daemon runs as you, and the
    # boxes' user could have written anything there (a provider's command, a plugin's code, an agent's MCP servers).
    # PASEO_HOME as box mode left it goes aside whole, beside it, with the date in its name, closed to everyone but
    # you; nothing in it runs, and only box-records.mjs reads its records (`left`). Without the copy (`on` stopped before it, or an `off` before this one put it back)
    # PASEO_HOME is as it was, also the homes of boxes made outside box mode, which are the box's user's: no owner
    # changes there.
    put_back_now=0
    if [ -d "$state/home" ] && ! is_back; then
      stop_boxes ||
        tell "Box mode setup: could not stop every running box; stop each on the Boxes tab before you use it again." >&2
      put_home_back
    fi
    gone=$(folders_aside)
    while IFS= read -r aside; do
      [ -z "$aside" ] || note_handed
    done <<ASIDE
$gone
ASIDE
    # The boxes box mode made go, `none` too, so they keep no name and no preview port; their homes stay. Before the old
    # daemon starts, and the list goes with them: a box made after this is never taken for one of box mode's.
    if [ ! -f "$boxes_went" ] && { [ -f "$listed" ] || [ -n "$gone" ]; }; then
      if [ -f "$listed" ]; then
        remove_new_boxes || tell "$REMOVE_FAILED" >&2
      else
        remove_left_boxes || tell "$REMOVE_FAILED" >&2
      fi
      mark_missing_boxes ||
        tell "Box mode setup: could not mark the boxes that are gone; where a box does not start, choose Create Box on the Boxes tab." >&2
      : >"$boxes_went"
      sync -f "$state"
    fi
    if [ -d "$state/patch-backup" ]; then
      if [ "$restore" != 0 ]; then
        put_paseo_back
        sync -f "$server/dist/server"
      fi
      rm -rf -- "$state/patch-backup" "$patched_sums"
    fi
    remove_wrapper_link "$bin"
    # Anything of yours put there since stays.
    [ ! -d "$bin" ] || rmdir -- "$bin" 2>/dev/null || true
    remove_wrapper_link "$HOME/.local/bin"
    # The old unit as it was: enabled again only if it was, started in any case.
    [ ! -f "$old_link" ] || [ -e "$units/$old_unit" ] || ln -s -- "$(cat -- "$old_link")" "$units/$old_unit"
    [ "${old_enabled:-0}" != 1 ] || systemctl --user enable "$old_unit" ||
      tell "systemctl could not enable $old_unit again, so it does not start by itself after a reboot; enable it by hand."
    systemctl --user start "$old_unit"
    while IFS= read -r aside; do
      [ -n "$aside" ] || continue
      tell "PASEO_HOME is as before box mode; PASEO_HOME as box mode left it lies in $aside, the chats of box mode only there; the boxes' user could have changed anything in it, so copy nothing of it back unchecked."
      # The credential files setup-config.mjs copied into PASEO_HOME, in clear text, go aside with it.
      [ ! -d "$aside/box-mode-credentials" ] ||
        tell "$aside holds clear-text copies of the credentials ($aside/box-mode-credentials); delete it once nothing in it is needed."
    done <<ASIDE
$gone
ASIDE
    # A copy that stopped halfway holds files of other owners. Only now, as the old daemon runs again also when this fails.
    [ ! -d "$state/home.new" ] || podman unshare rm -rf -- "$state/home.new"
    remove_copy
    # An `on` cut off while it replaced LIB/box-mode may have left the guard on without its script, which alone ends it.
    # Whole under its name, and before $state goes: a run after that finds box mode not set up and puts nothing back.
    if [ "$guard_on" = 1 ] && [ ! -f "$lib/box-mode/net-guard.sh" ]; then
      mkdir -p -- "$lib/box-mode"
      cp -- "$here/net-guard.sh" "$lib/box-mode/net-guard.sh.new"
      mv -- "$lib/box-mode/net-guard.sh.new" "$lib/box-mode/net-guard.sh"
    fi
    # Out of the way in one step: a part of it would have the next run take boxes made since for box mode's.
    rm -rf -- "$state_went"
    mv -T -- "$state" "$state_went"
    # The copies last, also when they are the ones running: sh keeps reading this script from the file it opened.
    rm -rf -- "$state_went" "$lib/server" "$lib/shared" "$lib/new" "$copies"
    if [ "$guard_on" = 0 ]; then
      rm -rf -- "$lib/box-mode"
    else
      only_guard_script
      tell "Box mode's network guard is still on: end it with sudo $lib/box-mode/net-guard.sh off, then remove $lib/box-mode."
    fi
  }

  if [ "$how" = off ]; then
    [ $# -eq 0 ] || no "off takes no arguments"
    if [ ! -f "$state/setup.env" ]; then
      printf '%s\n' "Box mode is not set up by this setup ($state); nothing was changed."
      exit 0
    fi
    systemd_answers
    after_cut_off
    # shellcheck disable=SC1091
    . "$state/setup.env"
    can_go_back
    old_unit_there ||
      no "the user unit $old_unit, which ran the daemon before, is not there any more; put its file back, then run off again"
    do_off
    printf '%s\n' "Box mode is off; the daemon runs as $old_unit again."
    exit 0
  fi
  if [ "$how" = update ]; then
    [ ! -d "$state" ] || systemd_answers
    after_cut_off "$@"
    update_from "$@"
  fi
  case $how in
    on) ;;
    apply-update)
      # Called by `update` alone, from the folder it unpacked this version into, with the arguments `on` had.
      [ "$here" = "$(readlink -f -- "$work")/fresh/package/box-mode" ] && [ $# -eq 0 ] || no "run setup.sh update instead"
      trap on_update_exit EXIT
      # shellcheck disable=SC1091
      . "$state/setup.env"
      [ ! -x "$node" ] || PATH=$(dirname -- "$node"):$PATH
      set -f
      # shellcheck disable=SC2046
      set -- $(cat -- "$state/args")
      set +f
      ;;
    *) no "say on, update or off, not $how" ;;
  esac

  # ----------------------------------------------------------------------------------------------- on and apply-update: the checks ---

  home=
  roots=
  box_homes=
  paseo=
  old_unit=
  preview_base=
  own_args=
  own_paths=
  providers=
  cli_path=
  # on's arguments as `update` reads them again (LIB/state/args), one word a line, without --cli-path.
  given=
  while [ $# -gt 0 ]; do
    [ $# -ge 2 ] && [ -n "$2" ] || no "$1 needs a value"
    # These are read word for word, here and by `update`: two values in one would count as two, or as an argument.
    case "$1" in
      --root | --provider | --box-containerfile | --box-claude-settings | --box-codex-requirements | --box-project-rules)
        case "$2" in
          *[[:space:]]*) no "the value of $1 holds a space, a tab or a line break, which setup cannot take; give several values each their own $1" ;;
        esac
        ;;
    esac
    [ "$1" = --cli-path ] || given="$given$1
$2
"
    case "$1" in
      --home) home=$2 ;;
      --root) roots="$roots $2" ;;
      --box-homes) box_homes=$2 ;;
      --paseo) paseo=$2 ;;
      --old-unit) old_unit=$2 ;;
      --preview-base) preview_base=$2 ;;
      --box-containerfile | --box-claude-settings | --box-codex-requirements | --box-project-rules)
        own_args="$own_args $1 $2"
        own_paths="$own_paths $2"
        ;;
      --provider) providers="$providers $2" ;;
      --cli-path) cli_path=$2 ;;
      *) no "unknown argument $1" ;;
    esac
    shift 2
  done
  [ -n "$home" ] && [ -n "$roots" ] && [ -n "$box_homes" ] && [ -n "$paseo" ] && [ -n "$old_unit" ] ||
    no "on needs --home, --root, --box-homes, --paseo and --old-unit"

  # A setup that ended hard (a kill, a power cut) leaves LIB/state/halfway. Before it had its files in LIB it had changed
  # nothing but its own state, and `on` begins anew; after that only `off` puts back what it did.
  if [ "$how" = on ] && [ -f "$state/setup.env" ] && [ -e "$state/halfway" ]; then
    [ ! -e "$lib/box-mode/setup.sh" ] || no "an earlier setup stopped halfway; run $lib/box-mode/setup.sh off first"
  elif [ "$how" = on ] && [ -f "$state/setup.env" ]; then
    printf '%s\n' "Box mode is set up already ($state); nothing was changed."
    # shellcheck disable=SC1091
    . "$state/setup.env"
    server_of "$paseo"
    [ -z "$server" ] || allocator_allowed "$server" "$lib/box-mode" ||
      printf '%s\n' "Paseo was installed anew since and is not patched for box mode; run $lib/box-mode/setup.sh update."
    exit 0
  elif [ "$how" = on ] && [ "$here" = "$(readlink -f -- "$lib/box-mode")" ]; then
    # Its files go before the first step (below).
    no "$here is what an earlier off left; run the plugin's own box-mode/setup.sh on"
  fi

  # Every path goes into a unit's ExecStart and the state file as it is: only plain characters, absolute.
  for path in "$home" $roots "$box_homes" "$paseo" $own_paths "$lib" "$bin" "$sockets" "$units"; do
    [ -n "$path" ] || continue
    case "$path" in
      /*) ;;
      *) no "$path is not an absolute path" ;;
    esac
    case "$path" in
      *[!A-Za-z0-9._/@+-]*) no "the path $path holds a character other than letters, digits and . _ / @ + -" ;;
    esac
  done
  for id in $providers; do
    case "$id" in
      *[!A-Za-z0-9._-]*) no "the provider $id holds a character other than letters, digits and . _ -" ;;
    esac
  done
  # The old unit's name goes into systemctl calls and the state file, which `off` reads as sh.
  case "$old_unit" in
    *[!A-Za-z0-9@._:-]*) no "the unit name $old_unit holds a character other than letters, digits and @ . _ : -" ;;
  esac
  case " $roots " in
    *" $box_homes "*) ;;
    *) no "--box-homes $box_homes is not one of the data roots (--root)" ;;
  esac

  kernel_ready "nothing was changed"
  for tool in systemctl podman node; do
    (unset -f podman; command -v "$tool") >/dev/null 2>&1 || no "$tool is not on PATH"
  done
  node=$(readlink -f -- "$(command -v node)")
  podman=$(readlink -f -- "$(unset -f podman; command -v podman)")
  # The PATH of the daemon's unit, where paseo-daemon.sh looks up the node whose folder goes on the daemon's PATH.
  unit_path=$(dirname "$node"):$(dirname "$podman"):/usr/local/bin:/usr/bin:/bin
  # The paths found here go into the units and the state file as well: the same plain characters.
  for path in "$node" "$podman"; do
    case "$path" in
      *[!A-Za-z0-9._/@+-]*) no "the path $path holds a character other than letters, digits and . _ / @ + -" ;;
    esac
  done
  [ "$how" != on ] || systemd_answers
  [ "$how" != on ] || systemctl --user cat "$old_unit" >/dev/null 2>&1 || no "the user unit $old_unit, which runs the daemon now, is not there"

  # Paseo: a global npm install of the host user's (<prefix>/lib/node_modules/@getpaseo/cli), which only the host user
  # or root can change, up to / (the starter checks the same at each start), and the server node loads for it.
  entry=$(readlink -f -- "$paseo") || no "there is no paseo at $paseo"
  cli=$(dirname "$(dirname "$entry")")
  case "$cli" in
    */lib/node_modules/@getpaseo/cli) prefix=${cli%/lib/node_modules/@getpaseo/cli} ;;
    *) no "the paseo at $paseo is not a global npm install (<prefix>/lib/node_modules/@getpaseo/cli)" ;;
  esac
  server_of "$paseo"
  [ -n "$server" ] || no "found no @getpaseo/server for $paseo"
  for path in "$prefix" "$server"; do
    case "$path" in
      *[!A-Za-z0-9._/@+-]*) no "the path $path holds a character other than letters, digits and . _ / @ + -" ;;
    esac
  done
  for path in "$cli" "$server"; do
    [ "$(stat -c %u -- "$path")" = "$(id -u)" ] || no "Paseo at $path is not installed as you; install it as your own user"
  done
  # Every package node loads for Paseo's CLI and server, whole, as the starter checks them.
  if ! paseo_packages_held "$here" "$node" "$cli" "$server"; then
    case $paseo_held_why in
      plugin) no "found no @getpaseo/plugin for $paseo" ;;
      unread) no "Paseo at $paseo cannot be read whole by you ($paseo_held)" ;;
      kind) no "$paseo_held of Paseo is no file or folder (a link or another kind)" ;;
      *) no "$paseo_held of Paseo is not root's or yours alone to change" ;;
    esac
  fi

  # For on: the old unit runs the daemon alone: on stops it and turns it off, off starts it again as the daemon's, so a unit that
  # runs other programs too (a process manager such as pm2 with apps of its own) is refused. A process in its cgroup
  # counts as the daemon's when it, or a process above it in the cgroup, runs a file of Paseo's CLI or server, is a
  # terminal worker its record in PASEO_HOME names (terminal_worker below), or is the supervisor PASEO_HOME/paseo.pid
  # names, while that one lies in the cgroup too (Paseo's supervisor and daemon worker run under titles of their own,
  # without a path; a paseo.pid of an earlier run may name anything).
  # A process that left the daemon (a tmux server started in a terminal) is refused too: on would stop it.
  # BOX_MODE_SYS_ROOT (the tests') goes in front of /proc and /sys, as in checks.sh.
  proc=${BOX_MODE_SYS_ROOT:-}/proc
  [ "$how" = on ] && group=$(systemctl --user show "$old_unit" --property=ControlGroup --value 2>/dev/null) || group=
  if [ -n "$group" ]; then
    supervisor=$("$node" -e 'const { pid } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      if (Number.isSafeInteger(pid) && pid > 1) process.stdout.write(String(pid));' "$home/paseo.pid" 2>/dev/null) ||
      supervisor=
    # cgroup v2, else the systemd hierarchy of v1.
    cgroup=${BOX_MODE_SYS_ROOT:-}/sys/fs/cgroup$group
    [ -d "$cgroup" ] || cgroup=${BOX_MODE_SYS_ROOT:-}/sys/fs/cgroup/systemd$group
    [ -d "$cgroup" ] || no "cannot read which processes run in the user unit $old_unit ($group)"
    procs=$(find "$cgroup" -name cgroup.procs -exec cat -- {} +) ||
      no "cannot read which processes run in the user unit $old_unit ($group)"
    # The PIDs as one line between spaces, to look one up.
    members=" $(printf '%s ' $procs)"
    case "$members" in *" $supervisor "*) ;; *) supervisor='' ;; esac
    # The parent of process $1 into `parent`, its name into `comm`, from /proc/<pid>/stat (the name may hold spaces and
    # parentheses: the fields after it follow the last ") ").
    parent_of() {
      parent='' comm=''
      [ -r "$proc/$1/stat" ] && IFS= read -r stat_line <"$proc/$1/stat" || return 1
      comm=${stat_line#*(}
      comm=${comm%)*}
      parent=${stat_line##*) }
      parent=${parent#* }
      parent=${parent%% *}
      case "$parent" in '' | *[!0-9]*) return 1 ;; esac
    }
    # Whether process $1 runs a file of Paseo's: an absolute argument that leads into Paseo's CLI or server.
    paseo_file() {
      [ -r "$proc/$1/cmdline" ] || return 1
      tr '\0' '\n' <"$proc/$1/cmdline" | {
        while IFS= read -r arg; do
          case "$arg" in
            /*) resolved=$(readlink -f -- "$arg") || continue ;;
            *) continue ;;
          esac
          case "$resolved" in "$cli"/* | "$server"/*) exit 0 ;; esac
        done
        exit 1
      }
    }
    # Whether process $1 is a terminal worker of this PASEO_HOME's daemon. Paseo starts it detached from the daemon (so
    # neither below the supervisor nor running a file of the CLI or server) from its copy in
    # PASEO_HOME/terminal-worker/<runtime>/terminal-worker.mjs, with `--paseo-terminal-worker <record id>` right after
    # that file, and the worker writes its record PASEO_HOME/terminal-worker/<pid>.json (with its pid, record id and
    # runtime) before its launcher, a child of the daemon, ends. The record must name this process, and its command line
    # the record's id and copy: the command line alone vouches for nothing.
    terminal_worker() {
      [ -f "$home/terminal-worker/$1.json" ] && [ -r "$proc/$1/cmdline" ] || return 1
      "$node" -e 'const fs = require("node:fs"), path = require("node:path");
        const [record, pid, home, cmdline] = process.argv.slice(1);
        const r = JSON.parse(fs.readFileSync(record, "utf8"));
        const argv = fs.readFileSync(cmdline, "utf8").split("\0");
        const ok = r !== null && r.pid === Number(pid) && typeof r.recordId === "string" && r.recordId !== "" &&
          typeof r.runtime === "string" && /^[A-Za-z0-9._-]+$/.test(r.runtime) && !/^\.\.?$/.test(r.runtime) &&
          argv.some((arg, i) => i > 0 && arg === "--paseo-terminal-worker" && argv[i + 1] === r.recordId &&
            path.isAbsolute(argv[i - 1]) && fs.realpathSync(argv[i - 1]) ===
              fs.realpathSync(path.join(home, "terminal-worker", r.runtime, "terminal-worker.mjs")));
        process.exit(ok ? 0 : 1);' "$home/terminal-worker/$1.json" "$1" "$home" "$proc/$1/cmdline" 2>/dev/null
    }
    # Whether process $1 is the daemon's: the supervisor or below it (first, by /proc/<pid>/stat alone), else running
    # a file of Paseo's, or being its terminal worker, or below one, each walk up only as far as the cgroup goes. A
    # process that ended during the read is not looked at.
    daemons_own() {
      [ -e "$proc/$1" ] || return 0
      for way in supervisor file; do
        own=$1 steps=0
        while [ "$steps" -lt 64 ]; do
          case "$way" in
            supervisor) [ "$own" != "$supervisor" ] || return 0 ;;
            file) ! paseo_file "$own" && ! terminal_worker "$own" || return 0 ;;
          esac
          parent_of "$own" || break
          case "$members" in *" $parent "*) ;; *) break ;; esac
          own=$parent steps=$((steps + 1))
        done
      done
      return 1
    }
    for pid in $procs; do
      daemons_own "$pid" || {
        parent_of "$pid" || comm='?'
        no "the user unit $old_unit runs more than Paseo's daemon (process $pid, $comm), and on would stop that process with the daemon; end it, or run Paseo's daemon in a user unit of its own"
      }
    done
  fi
  # The folders of node and paseo go on the daemon's PATH (paseo-daemon.sh), and the plugin's program check refuses every
  # start while a folder of that PATH, or one above it, is anyone's but root's or the host user's to write
  # (invariant B26).
  for program in node:"$node" paseo:"$paseo"; do
    path=$(dirname -- "${program#*:}")
    # The PATH entry itself: no sticky bit lets group or others write it (they could add a program of that name).
    [ $((0$(stat -c %a -- "$path") & 022)) -eq 0 ] ||
      no "the folder $path on the way to ${program%%:*} is not root's or yours alone to write, and the plugin's program check would refuse every start with it on the daemon's PATH"
    while :; do
      alone_to_change "$path" ||
        no "the folder $path on the way to ${program%%:*} is not root's or yours alone to write, and the plugin's program check would refuse every start with it on the daemon's PATH"
      [ "$path" != / ] || break
      path=$(dirname -- "$path")
    done
  done
  # The plugin wraps the starts in built-in boxes only when the daemon's PATH holds podman (server/podman-boxes.ts),
  # else the setup checklist refuses every start until `off`: refused here, as every other check that would leave box
  # mode starting nothing. The podman found is the one the boxes' user must read below.
  daemon_podman=
  daemon_path=$(box_daemon_path "$lib/box-mode" "$(PATH=$unit_path command -v node)" "$paseo")
  set -f
  old_ifs=$IFS
  IFS=:
  for dir in $daemon_path; do
    if [ -z "$daemon_podman" ] && [ -f "$dir/podman" ] && [ -x "$dir/podman" ]; then daemon_podman=$dir/podman; fi
  done
  IFS=$old_ifs
  set +f
  [ -n "$daemon_podman" ] ||
    no "podman is not on the PATH the daemon gets in box mode ($daemon_path), only at $podman, and the setup checklist would refuse every start; put podman into one of those folders"
  # neutral-start.sh builds the plugin's server/own-starter.ts with what it imports from server/ and shared/, and runs
  # it as you: the plugin's folder, those two and everything in them must be root's or yours alone to change, no link.
  for path in "$plugin" "$plugin/server" "$plugin/shared"; do
    alone_to_change "$path" || no "the folder $path of the plugin is not root's or yours alone to change"
  done
  unsafe=$(find "$plugin/server" "$plugin/shared" \( -type l -o \( ! -uid 0 ! -uid "$(id -u)" \) -o -perm /022 \) -print -quit) ||
    no "cannot read all of the plugin's server/ and shared/"
  [ -z "$unsafe" ] || no "$unsafe of the plugin is a link or not root's or yours alone to change"
  # The version of these files, which `update` compares with.
  [ -f "$plugin/package.json" ] && [ ! -L "$plugin/package.json" ] && alone_to_change "$plugin/package.json" ||
    no "$plugin/package.json of the plugin is missing, a link or not root's or yours alone to change"
  version=$("$node" "$here/plugin-version.mjs" package <"$plugin/package.json") ||
    no "$plugin/package.json does not name the plugin's version"
  # The base of the built-in boxes' preview addresses goes into the unit's ExecStart as it is: only one the plugin's own
  # rule takes, which the starter checks again at each start. The sentence leaves the value out: it may hold a line break.
  if [ -n "$preview_base" ]; then
    case "$(preview_base_answer "$here" "$node" "$preview_base")" in
      taken) ;;
      refused) no "$PREVIEW_BASE_REFUSED" ;;
      *) no "could not check --preview-base" ;;
    esac
  fi

  # The data roots: folders reached without links, all of the boxes' user (as the namespace shows it).
  box_owner=
  for root in $roots; do
    folder_without_links "$root" || no "the data root $root is not a folder reached without links"
    this=$(podman unshare stat -c %u:%g -- "$root") || no "podman unshare cannot look at the data root $root"
    case "$this" in
      0:* | *:0) no "the data root $root is yours, not the boxes' user's" ;;
    esac
    [ "$this" != "$(podman unshare cat /proc/sys/kernel/overflowuid):$(podman unshare cat /proc/sys/kernel/overflowgid)" ] ||
      no "the data root $root belongs to no user of your namespace"
    [ -z "$box_owner" ] || [ "$this" = "$box_owner" ] || no "the data roots belong to different owners ($box_owner and $this)"
    box_owner=$this
  done
  box_uid=${box_owner%%:*}
  box_gid=${box_owner#*:}

  # Runs the sh script $1 as the boxes' user with the paths after it; its output is the first path it fails on.
  as_box() {
    script=$1
    shift
    podman unshare setpriv --reuid "$box_uid" --regid "$box_gid" --clear-groups /bin/sh -c "$script" sh "$@"
  }
  # A box mounts its data root and runs as the boxes' user: could it rename the root or a folder on the way to it, it
  # could put a link in its place, and the daemon's own nosymfollow mount would no longer be the root the starter
  # checked. It can rename an entry of a folder it may write, in a sticky folder (as /tmp) only an entry of its own.
  failed=$(as_box 'for root; do c=$root; while [ "$c" != / ]; do d=$(dirname "$c"); if [ -w "$d" ] && { [ ! -k "$d" ] || [ -O "$c" ] || [ -O "$d" ]; }; then echo "$d"; exit 1; fi; c=$d; done; done' $roots) ||
    no "the boxes' user can write the folder $failed above a data root, so a box could swap the data root for a link"
  # What the daemon runs and reads as the boxes' user: paseo, node and Paseo's server, the podman the daemon finds, and
  # every folder on the way.
  failed=$(as_box 'for p; do if ! [ -r "$p" ]; then echo "$p"; exit 1; fi; d=$p; while [ "$d" != / ]; do d=$(dirname "$d"); if ! [ -x "$d" ]; then echo "$d"; exit 1; fi; done; done' \
    "$entry" "$node" "$server/dist/server/server/exports.js" "$daemon_podman") ||
    no "the boxes' user cannot read $failed or pass a folder on the way (chmod o+rx on that file, o+x on the folders)"
  # The sockets' folder and LIB: yours, closed to others, and the boxes' user passes every folder above them (the
  # starter checks the sockets at each start, and the daemon runs the git wrapper in LIB). They are made below, so the
  # folders above them that exist are checked.
  for made in "$sockets" "$lib"; do
    path=$made
    while [ ! -e "$path" ]; do path=$(dirname -- "$path"); done
    failed=$(as_box 'd=$1; while :; do if ! [ -x "$d" ]; then echo "$d"; exit 1; fi; [ "$d" != / ] || break; d=$(dirname "$d"); done' "$path") ||
      no "the boxes' user cannot pass the folder $failed on the way to $made (chmod o+x $failed)"
    while :; do
      alone_to_change "$path" || no "the folder $path above $made is not root's or yours alone to write"
      [ "$path" != / ] || break
      path=$(dirname -- "$path")
    done
  done
  # An update changes nothing in PASEO_HOME, which is the boxes' user's by then, nor the CLI wrapper's link.
  if [ "$how" = on ]; then
    # PASEO_HOME: a folder of yours, reached without links, in no data root, also not through a second path to one (a bind
    # mount): the starter compares paths, so device and inode are compared here.
    folder_without_links "$home" || no "PASEO_HOME $home is not a folder reached without links"
    [ "$(stat -c %u -- "$home")" = "$(id -u)" ] || no "PASEO_HOME $home is not yours"
    # `off` moves PASEO_HOME as box mode left it aside, beside it, and puts the copy `on` makes in LIB in its place: the
    # folder above it is yours to write, PASEO_HOME is no mount point, and LIB's file system has room for the copy.
    [ -w "$(dirname -- "$home")" ] || no "you cannot write the folder $(dirname -- "$home") above PASEO_HOME, where off moves it aside"
    [ "$(stat -c %d -- "$home")" = "$(stat -c %d -- "$(dirname -- "$home")")" ] ||
      no "PASEO_HOME $home is a mount point, which off cannot move aside"
    # `on` copies PASEO_HOME whole (cp -a) only after the old unit stopped, as root of your namespace (podman unshare): the
    # homes of boxes made outside box mode are the box's user's there and closed to you. So every file and folder in it
    # must be readable to that root now (and each folder to pass), and its owner and group known to the namespace: the
    # copy could not keep another, nor could `on` hand it over. Links, pipes and sockets cp makes anew without reading.
    no_uid=$(podman unshare cat /proc/sys/kernel/overflowuid) && no_gid=$(podman unshare cat /proc/sys/kernel/overflowgid) ||
      no "podman unshare does not run"
    unreadable=$(podman unshare find "$home" \( -uid "$no_uid" -o -gid "$no_gid" -o -type f ! -readable -o \
      -type d ! \( -readable -a -executable \) \) -print -quit 2>/dev/null) || :
    [ -z "$unreadable" ] ||
      no "cannot copy $unreadable in PASEO_HOME with its owner: your user namespace (podman unshare) cannot read it or does not know its owner or group; its owner or root has to give it to you (chown) or take it out of PASEO_HOME"
    # The old daemon and the boxes still run: a file that goes away meanwhile fails du, which names the size all the same.
    size=$(podman unshare du -s -B1 -- "$home" 2>/dev/null) || :
    size=${size%%[!0-9]*}
    [ -n "$size" ] || no "cannot measure PASEO_HOME $home to copy it"
    path=$lib
    while [ ! -e "$path" ]; do path=$(dirname -- "$path"); done
    above=$(dirname -- "$home")
    # Both asked for at once, as the daemon goes on writing: where as much is free, it is the same disk.
    free=$(df -P -B1 -- "$path" "$above" | awk 'NR > 1 { print $4 }')
    beside_free=${free##*[!0-9]}
    free=${free%%[!0-9]*}
    # What `on` writes after the copy, and the way back, need some room too.
    spare=$((32 * 1024 * 1024))
    [ $((size + spare)) -lt "$free" ] ||
      no "there is no room for a copy of PASEO_HOME $home ($size bytes, and 32 MiB to spare) in $lib ($free bytes free)"
    # `off` puts that copy back by a rename only within one mount. Else it copies it beside PASEO_HOME first, and refuses
    # without the room: said now, while there is no box mode to go back from.
    if ! linked_folders "$path" "$above"; then
      # Some file systems have no id and say 0.
      disk=$(stat -f -c %i -- "$path")
      if [ "$beside_free" = "$free" ] || { [ "$disk" != 0 ] && [ "$disk" = "$(stat -f -c %i -- "$above")" ]; }; then
        [ $((size * 2 + spare)) -lt "$free" ] ||
          no "there is no room for two copies of PASEO_HOME $home ($size bytes each, and 32 MiB to spare; $free bytes free), one in $lib and the one off puts back beside it"
      else
        [ $((size + spare)) -lt "$beside_free" ] ||
          no "there is no room beside PASEO_HOME $home for a copy of it ($size bytes, and 32 MiB to spare; $beside_free bytes free), which off needs to put it back, as it lies on another file system than $lib"
      fi
    fi
    # Nor a data root in PASEO_HOME: `off` hands PASEO_HOME back to you, all of it, and would take that root from the boxes.
    home_id=$(stat -c %d:%i -- "$home")
    for root in $roots; do
      path=$root
      while :; do
        [ "$(stat -c %d:%i -- "$path")" != "$home_id" ] || no "the data root $root lies in PASEO_HOME $home"
        [ "$path" != / ] || break
        path=$(dirname -- "$path")
      done
    done
    for root in $roots; do
      root_id=$(stat -c %d:%i -- "$root")
      path=$home
      while :; do
        [ "$(stat -c %d:%i -- "$path")" != "$root_id" ] ||
          no "PASEO_HOME $home lies in the data root $root (the folder $path is the same folder on disk)"
        [ "$path" != / ] || break
        path=$(dirname -- "$path")
      done
    done
    # The own starter and the neutral start file `on` writes, built as `on` builds them, with the podman the program check
    # starts (links resolved).
    neutral_podman=$(readlink -f -- "$daemon_podman")
    sh "$here/neutral-start.sh" "$node" "$server" check --home "$home" --node "$node" --podman "$neutral_podman"
    # Paseo's config and the plugin's settings as `on` will read them, and the folder Paseo makes worktrees in.
    # shellcheck disable=SC2086
    worktrees=$("$node" "$here/setup-config.mjs" check --home "$home" \
      $(for id in $providers; do printf ' --provider %s' "$id"; done))
    # Without worktrees.root Paseo makes worktrees in PASEO_HOME, which `off` moves aside: the worktrees, also those made
    # in box mode, must lie outside it, also not through a second path: the path with every link resolved (a link on the
    # way may lead into a folder in PASEO_HOME), then device and inode (a bind mount) from the folder, or the first one
    # above it that exists, up to /.
    [ -n "$worktrees" ] ||
      no "Paseo's config sets no worktrees.root, so Paseo makes worktrees in PASEO_HOME $home, which off moves aside; set worktrees.root to a folder outside it"
    path=$(realpath -m -- "$worktrees")
    while [ ! -e "$path" ]; do path=$(dirname -- "$path"); done
    while :; do
      [ "$(stat -L -c %d:%i -- "$path")" != "$home_id" ] ||
        no "the worktrees root $worktrees (worktrees.root in Paseo's config) lies in PASEO_HOME $home, which off moves aside; set worktrees.root to a folder outside it"
      [ "$path" != / ] || break
      path=$(dirname -- "$path")
    done
    # The CLI wrapper's link takes the place of nothing of yours.
    if [ -e "$bin/paseo" ] || [ -L "$bin/paseo" ]; then
      [ "$(readlink -- "$bin/paseo")" = "$lib/box-mode/paseo-cli.sh" ] ||
        no "$bin/paseo is there and is not box mode's CLI wrapper; move it out of that folder, which is box mode's own"
    fi
    # Its folder must come before every other paseo in your PATH, Paseo's own or a script of yours. A link to the wrapper
    # from an older `on` does not count: the link step removes it.
    # The rule is the setup checklist's too (server/cli-path.mjs).
    first=$("$node" "$here/check-cli-path.mjs" "${cli_path:-$PATH}" "$lib") || first=
    case "$first" in
      first) where= ;;
      missing) where=into ;;
      "before "*) where="$first in" ;;
      *) no "could not check whether $bin comes first in your PATH" ;;
    esac
    [ -z "$where" ] ||
      no "put $bin $where your PATH, so paseo runs the CLI wrapper (in your shell's profile: export PATH=\"$bin:\$PATH\"; for the setup from the app while it can't read your login shell's PATH, in the PATH of the daemon's unit)"
  fi

  # ------------------------------------------------------------------------------------------------ on: the steps ---

  # Copies box mode's files into the new folder $1, laid out as in LIB.
  copy_files() {
    rm -rf -- "$1" && mkdir -p -- "$1/server" "$1/shared" && cp -R -- "$here" "$1/box-mode" || return 1
    for file in $lib_files; do
      cp -- "$plugin/$file" "$1/$(dirname -- "$file")/" || return 1
    done
    chmod -R go-w,a+rX -- "$1"
  }

  # Patches the server $1; the files as they were and the sums of the patched ones ($patched_sums) go into the folder $2.
  patch_server() {
    "$node" "$here/apply-patch.mjs" --backup "$2/patch-backup" "$1" >/dev/null
  }

  # Writes what `off` and `update` read; the file that says box mode is set up is there whole or not at all.
  write_state() {
    printf '%s\n' "$version" >"$state/version"
    {
      printf 'home=%s\n' "$home"
      printf 'server=%s\n' "$server"
      printf 'node=%s\n' "$node"
      printf 'old_unit=%s\n' "$old_unit"
      printf 'old_enabled=%s\n' "$old_enabled"
    } >"$state/setup.env.new"
    mv -- "$state/setup.env.new" "$state/setup.env"
  }

  # Writes box mode's units and notes them as written, for `update` to see a change by hand.
  write_units() {
    mkdir -p -- "$units" "$sockets"
    chmod 755 -- "$sockets"
    sed -e "s|@NODE@|$node|g" -e "s|@LIB@|$lib/box-mode|g" -e "s|@PREFIX@|$prefix|g" -e "s|@COPIES@|$copies|g" \
      "$here/paseo-box-updater.service" >"$units/paseo-box-updater.service"
    sed -e "s|@SOCKET@|$sockets/update.sock|g" "$here/paseo-box-updater.socket" >"$units/paseo-box-updater.socket"
    sed -e "s|@SOCKET@|$sockets/podman.sock|g" "$here/paseo-box-podman.socket" >"$units/paseo-box-podman.socket"
    sed -e "s|@PODMAN@|$podman|g" "$here/paseo-box-podman.service" >"$units/paseo-box-podman.service"
    args="--home $home"
    for root in $roots; do args="$args --root $root"; done
    args="$args --box-homes $box_homes --paseo $paseo --podman-socket $sockets/podman.sock --update-socket $sockets/update.sock"
    args="$args --worker-copies $copies"
    [ -z "$preview_base" ] || args="$args --preview-base $preview_base"
    # The starter checks the own Containerfile and agent rules at each start (paseo-daemon.sh).
    args="$args$own_args"
    sed -e "s|@ARGS@|$args|g" -e "s|@LIB@|$lib/box-mode|g" \
      -e "s|@PATH@|$unit_path|g" \
      "$here/paseo-box-daemon.service" >"$units/$DAEMON_UNIT"
    # shellcheck disable=SC2086
    (cd "$units" && sha256sum -- $NEW_UNITS) >"$state/units.sha256"
    systemctl --user daemon-reload
  }

  # Whether the daemon's unit stays up for the time to wait.
  stay_up() {
    waited=0
    while :; do
      systemctl --user is-active --quiet "$DAEMON_UNIT" || return 1
      [ "$waited" -lt "$wait_s" ] || return 0
      sleep 1
      waited=$((waited + 1))
    done
  }

  start_box_mode() {
    # shellcheck disable=SC2086
    systemctl --user enable --now $START_UNITS
    stay_up
  }

  # The one step that needs root, which setup leaves to the owner: box mode's network guard (net-guard.sh).
  net_guard_hint() {
    printf '%s\n' "$1: run sudo $lib/box-mode/net-guard.sh on --user $(id -un) (docs/setup.md, \"Box mode: the network guard\")."
  }

  if [ "$how" = apply-update ]; then
    update_to
    guard_changed=0
    cmp -s -- "$work/old/box-mode/net-guard.sh" "$lib/box-mode/net-guard.sh" || guard_changed=1
    if [ "$have" = "$to" ]; then
      say "Paseo is patched for box mode again: the daemon runs, and your chats, settings and boxes are as they were."
    else
      say "Box mode is updated from $have to $to: the daemon runs, and your chats, settings and boxes are as they were. Where the Boxes tab offers Set Up Again, there is a new image for a box."
    fi
    [ "$guard_changed" = 0 ] || net_guard_hint "The network guard changed in this version"
    exit 0
  fi

  step=
  # A step that fails puts everything back and starts the old unit again.
  on_exit() {
    code=$?
    [ "$code" -ne 0 ] || return 0
    # Nothing ends the way back: no further signal, and no line the terminal does not take any more.
    trap '' HUP INT TERM QUIT PIPE
    set +e
    trap - EXIT
    printf '%s\n' "Box mode setup failed at: $step. Putting everything back." >&2
    # In a subshell of its own, not as a condition: there `set -e` holds, and the first step of `off` that fails ends it.
    (
      set -e
      do_off
    ) >&2
    undone=$?
    if [ -n "${BOX_MODE_SETUP_RESULT:-}" ]; then
      if [ "$undone" -eq 0 ]; then ended=back; else ended=left; fi
      printf '%s\n' "$ended" "$step" >"$BOX_MODE_SETUP_RESULT"
    fi
    if [ "$undone" -eq 0 ]; then
      printf '%s\n' "Box mode setup: everything is back; the daemon runs as $old_unit again." >&2
    else
      printf '%s\n' "Box mode setup: putting it back failed too; run setup.sh off." >&2
    fi
    exit "$code"
  }

  step="write the state"
  old_enabled=0
  ! systemctl --user is-enabled --quiet "$old_unit" || old_enabled=1
  # What an `off` cut off at its end left there: once there is a state, a setup.sh in LIB is the one `on` put there, and
  # every file it needs is too.
  only_guard_script
  mkdir -p -- "$state"
  chmod 755 -- "$lib"
  chmod 700 -- "$state"
  # The rest of an `off` cut off while it removed the folder.
  rm -rf -- "$state_went"
  # There until every step went through, for the next `on` and the setup checklist (server/box-mode-setup.ts).
  : >"$state/halfway"
  printf '%s' "$given" >"$state/args"
  write_state
  trap on_exit EXIT

  step="copy box mode's files into $lib"
  copy_files "$lib/new"
  # As in `put_home_back`, each `sync` holds the way back through a power cut: here the state and the files `off` runs.
  sync -f "$state"
  for folder in server shared box-mode; do
    rm -rf -- "${lib:?}/$folder"
    mv -- "$lib/new/$folder" "$lib/$folder"
  done
  rmdir -- "$lib/new"
  mkdir -p -- "$copies"
  chmod 755 -- "$copies"

  step="link the CLI wrapper as $bin/paseo"
  mkdir -p -- "$bin"
  chmod 755 -- "$bin"
  ln -sfn -- "$lib/box-mode/paseo-cli.sh" "$bin/paseo"
  remove_wrapper_link "$HOME/.local/bin"

  step="patch Paseo"
  allocator_allowed "$server" || patch_server "$server" "$state"

  step="write the units"
  write_units

  step="stop $old_unit"
  systemctl --user stop "$old_unit"
  if [ "$old_enabled" = 1 ]; then
    if [ -L "$units/$old_unit" ]; then
      readlink -- "$units/$old_unit" >"$old_link"
      sync -f "$state"
    fi
    systemctl --user disable "$old_unit"
  fi

  step="stop the running boxes"
  stop_boxes

  # An `off` of an older version left the boxes of box mode, and PASEO_HOME knows nothing of them: their names would
  # refuse every new box. Without a folder aside there was no box mode before, and nothing is asked.
  if [ -f "$handed" ]; then
    step="remove the boxes an earlier box mode left"
    remove_left_boxes || printf '%s\n' "$REMOVE_FAILED" >&2
  fi

  step="list the boxes there are"
  all_boxes >"$listed.new"
  # On the disk before it has its name: an empty list would have every box PASEO_HOME records marked missing.
  sync -f "$state"
  mv -- "$listed.new" "$listed"

  step="copy PASEO_HOME into $state/home"
  # As it is now, with the old daemon and the boxes stopped: `off` puts it back whole. As root of the namespace, which
  # reads the homes of boxes made outside box mode and keeps each file's owner.
  podman unshare rm -rf -- "$state/home.new"
  podman unshare cp -a -- "$home" "$state/home.new"
  # The name of the whole one only once it is on the disk, and PASEO_HOME changes only once the name is.
  sync -f "$state"
  mv -T -- "$state/home.new" "$state/home"
  sync -f "$state"

  step="change Paseo's config and the plugin's settings"
  # The guard's path as the starter names it (its own folder, links resolved): it refuses a provider whose command does
  # not start with exactly that (paseo-tools.mjs), and a HOME behind a link would differ.
  guard="$(readlink -f -- "$lib/box-mode")/no-host-start"
  # shellcheck disable=SC2086
  "$node" "$here/setup-config.mjs" on --home "$home" --state "$state/config.json" \
    --creds "$home/box-mode-credentials" --guard "$guard" \
    $(for id in $providers; do printf ' --provider %s' "$id"; done)

  step="write the plugin's own starter and neutral start file"
  # Before the daemon's first start: box mode's guard runs every start without the plugin's hook through the neutral
  # start file (no-host-start), and Paseo reads its first model list before the plugin writes the file itself.
  sh "$here/neutral-start.sh" "$node" "$server" on --home "$home" --node "$node" --podman "$neutral_podman"

  step="look for box homes an earlier box mode left"
  # After the copy for `off`: PASEO_HOME outside box mode never speaks of these homes.
  kept_homes=$(podman unshare find "$box_homes" -mindepth 1 -maxdepth 1 -printf '%f\n')
  no_owner=$(printf '%s\n' "$kept_homes" | box_records unowned "$home")
  box_records mark "$home" <"$listed"

  step="hand PASEO_HOME to the boxes' user"
  podman unshare chown -R -h "$box_uid:$box_gid" "$home"

  step="start box mode"
  start_box_mode
  rm -f -- "$state/halfway"

  trap - EXIT
  printf '%s\n' "Box mode is on: the daemon runs as $DAEMON_UNIT; setup.sh off goes back to $old_unit."
  [ -z "$no_owner" ] ||
    printf '%s\n' "These box homes stay in $box_homes, but setup does not know their project, so no box gets them: $(printf '%s\n' "$no_owner" | tr '\n' ' ' | sed 's/ $//'). Create Box in a project of such a name asks whether that home is the project's."
  if ! sh "$lib/box-mode/net-guard.sh" check > /dev/null 2>&1; then
    net_guard_hint "Its network guard is off, so a box can reach the daemon over an address of the host"
  fi
}

main "$@"; exit
