# `setup.sh update`: brings box mode's files of the host user's (LIB, the units, Paseo's patch) and the plugin to a new
# version while box mode stays on (docs/setup.md, "Box mode: update"; invariant BM40). Functions only, read by setup.sh
# at its start, whose variables and functions they use.
#
# Two halves. The old one (update_from, of the version in LIB) picks the version (the same one when only Paseo lost its
# patch), fetches it from npm into LIB/update and hands over with exec to `setup.sh apply-update` of the new one, which
# alone knows its files (update_to).
# The interface between the two versions, which a later one must go on understanding:
#   - the call: `setup.sh apply-update`, without arguments, from LIB/update/fresh/package/box-mode
#   - LIB/state: setup.env, args (on's arguments, one word a line), version, units.sha256, patch-backup, patched.sha256
#   - LIB/update: old/ (everything as it was), stage (the path of the folder beside Paseo), and changing, the journal:
#     there from right before the first change until the last one is done. An update or off that finds it puts old/ back
#     first (put_back), with the setup.sh that lies in LIB then, of either version.

work=$lib/update
journal=$work/changing
START_UNITS="paseo-box-podman.socket paseo-box-updater.socket $DAEMON_UNIT"
# The way for what update refuses, with its loss.
OLD_WAY="run setup.sh off, install the new version and run setup.sh on; the chats and settings made in box mode then stay behind in a folder beside PASEO_HOME (docs/setup.md, \"Box mode: update\")"

say() {
  printf '%s\n' "$1"
}

# plugin-version.mjs with the arguments given.
versions() {
  "$node" "$here/plugin-version.mjs" "$@"
}

# Swaps the folders $1 and $2 in one step, so each path is there at every moment.
exchange() {
  mv -T --exchange -- "$1" "$2"
}

# Writes to disk what lies in LIB, the units' folder and beside Paseo, before the journal says it is there or done.
flush() {
  sync -f "$work" "$units"
  # Paseo may have been moved or removed since an update was cut off.
  [ ! -e "${paseo_live:-}" ] || sync -f "$paseo_live"
}

# Removes what an update made beside the files in use.
clear_update() {
  [ ! -f "$work/stage" ] || rm -rf -- "$(cat -- "$work/stage")"
  rm -rf -- "$work"
}

# Paseo's CLI as the boxes' user (paseo-cli.sh) with the arguments after the time limit $1. Its answer goes to
# $work/answer and its errors to $work/errors: text of the boxes' user, read only by plugin-version.mjs.
paseo_cli() {
  limit=$1
  shift
  (
    unset PASEO_HOST
    export PATH="$(dirname -- "$paseo"):$PATH" PASEO_HOME="$home"
    # What it writes stays below 10 MB.
    ulimit -f 20480
    exec timeout --foreground -k 5 "$limit" sh "$lib/box-mode/paseo-cli.sh" "$@"
  ) </dev/null >"$work/answer" 2>"$work/errors" 9<&-
}

# Reads which plugin Paseo has into plugin_kind and plugin_version; 1, with the reason in `why`, when it does not say.
plugin_now() {
  if paseo_cli 60 plugin ls agentbox --json && now=$(versions installed <"$work/answer"); then
    plugin_kind=${now%% *} plugin_version=${now#* }
    return 0
  fi
  why="Paseo does not say which version of the plugin it has ($(versions line <"$work/errors"))"
  return 1
}

# ------------------------------------------------------------------------------------------------ the old version ---

update_from() {
  want=
  if [ $# -gt 0 ]; then
    [ $# -eq 2 ] && [ "$1" = --version ] || no "update takes only --version <x.y.z>"
    want=$2
  fi
  [ -f "$state/setup.env" ] || no "box mode is not set up by this setup ($state), so there is nothing to update"
  [ ! -e "$state/halfway" ] || no "an earlier setup stopped halfway; run $lib/box-mode/setup.sh off first"
  for file in args version units.sha256; do
    [ -f "$state/$file" ] ||
      no "box mode was set up by a version that did not note what update needs ($state/$file); this once $OLD_WAY"
  done
  # shellcheck disable=SC1091
  . "$state/setup.env"
  have=$(cat -- "$state/version")
  paseo=$(awk 'last == "--paseo" { print; exit } { last = $0 }' "$state/args")
  [ ! -x "$node" ] || PATH=$(dirname -- "$node"):$PATH
  node=$(command -v node) || no "node is not on PATH"
  node=$(readlink -f -- "$node")
  npm=$(dirname -- "$node")/npm
  [ -x "$npm" ] || no "there is no npm beside $node"
  [ -z "$want" ] || versions compare "$want" "$have" >/dev/null || no "the version after --version is not one like 1.2.3 or 1.2.3-rc.1"
  # Paseo installed anew by hand (npm install -g) while box mode is on has lost box mode's patch, and the daemon does not
  # start with it. Patched is what update_to puts in its place, also where nothing else is new.
  server_of "$paseo"
  [ -n "$server" ] || no "found no @getpaseo/server for $paseo"
  unpatched=0
  allocator_allowed "$server" || unpatched=1
  runs=1
  systemctl --user is-active --quiet "$DAEMON_UNIT" || runs=0
  if [ "$runs" = 0 ]; then
    [ "$unpatched" = 1 ] || no "$DAEMON_UNIT does not run, and update asks the daemon for its plugin; start it first"
    [ -z "$want" ] || [ "$(versions compare "$want" "$have")" != older ] || no_older "$want"
  fi

  trap clear_update EXIT
  clear_update
  mkdir -p -- "$work/fresh" && chmod 700 -- "$work" || no "cannot make the folder $work"

  # There is no daemon to ask which plugin it has; Paseo is patched first, with the version named or the one there is.
  [ "$runs" = 1 ] || fetch_version "${want:-$have}"

  # The version: from npm, or for a plugin from Paseo's plugin directory the one the directory offers, as Paseo takes
  # no other there. The daemon's word for that must be an exact version, no older one, and only names what npm gives.
  plugin_now || cannot "$why"
  case $plugin_kind in
    npm)
      to=$(cd -- "$work" && "$npm" view "paseo-agentbox@${want:-latest}" version --json 2>"$work/errors" 9<&- | versions exact) ||
        cannot "npm names no version ${want:-latest} of paseo-agentbox ($(versions line <"$work/errors"))"
      set -- --version "$to"
      from=npm
      ;;
    registry)
      [ -z "$want" ] ||
        no "the plugin was installed from Paseo's plugin directory, where Paseo takes only the version the directory offers; run update without --version"
      to=
      set --
      from="Paseo's plugin directory"
      ;;
    *) cannot "the plugin was not installed from npm or Paseo's plugin directory (a Git source or a folder), so Paseo cannot bring it to a version of npm's; $OLD_WAY" ;;
  esac
  # Paseo's own preview of the step that comes last.
  paseo_cli 120 plugin update agentbox --check --json "$@" || :
  offer=$(versions offer <"$work/answer") || offer="error -"
  [ "${offer%% *}" != error ] && [ "${to:=${offer#* }}" = "${offer#* }" ] ||
    cannot "Paseo cannot update the plugin ${to:+to $to }($(cat -- "$work/errors" "$work/answer" | versions error))"
  [ -n "$want" ] || [ "$plugin_version" = - ] || [ "$(versions compare "$plugin_version" "$to")" != newer ] ||
    cannot "the plugin has version $plugin_version, newer than the $to $from offers"

  case $(versions compare "$to" "$have") in
    older) no_older "$to" ;;
    same)
      [ "$unpatched" = 0 ] || fetch_version "$to"
      if [ "$plugin_version" = "$to" ]; then
        say "Box mode is up to date: the host's files and the plugin have version $have; nothing was changed."
        exit 0
      fi
      say "Updating the plugin from $plugin_version to $to; the host's files have that version already."
      update_plugin || refuse "Box mode setup: $why; the host's files stay at $have, and the daemon runs on."
      say "Box mode is up to date: the host's files and the plugin have version $to."
      exit 0
      ;;
    newer) ;;
    *) no "cannot compare version $to with $have" ;;
  esac
  fetch_version "$to"
}

# Refuses the older version $1.
no_older() {
  cannot "version $1 is older than the $have of the host's files, and update never goes back"
}

# Ends update_from without a newer version, as $1 says: a Paseo without box mode's patch gets that of the version there
# is all the same, whatever the plugin is, unless a version was asked for.
cannot() {
  [ "$unpatched" = 0 ] || [ -n "$want" ] || fetch_version "$have"
  no "$1"
}

# Fetches version $1 from npm and hands over to its setup.sh.
fetch_version() {
  to=$1
  if [ "$to" = "$have" ]; then
    say "Paseo was installed anew and is not patched for box mode. Patching it again; checking first."
  elif [ "$runs" = 1 ]; then
    say "Updating box mode from $have to $to. Checking first; the daemon runs on."
  else
    say "Updating box mode from $have to $to. Checking first; $DAEMON_UNIT does not run."
  fi
  # Not npm install: node reads no TypeScript below a node_modules folder. npm checks the download's integrity.
  (cd -- "$work" && "$npm" pack --ignore-scripts --pack-destination "$work/fresh" "paseo-agentbox@$to") \
    >/dev/null 2>"$work/errors" 9<&- ||
    no "npm could not download paseo-agentbox $to ($(versions line <"$work/errors"))"
  tar -xzf "$work"/fresh/*.tgz -C "$work/fresh" --no-same-owner --no-same-permissions 2>"$work/errors" ||
    no "cannot unpack paseo-agentbox $to ($(versions line <"$work/errors"))"
  [ "$(versions package <"$work/fresh/package/package.json")" = "$to" ] && [ -f "$work/fresh/package/box-mode/setup.sh" ] ||
    no "npm's paseo-agentbox $to is not laid out as it should be"
  chmod -R go-w -- "$work/fresh"
  trap - EXIT
  exec sh "$work/fresh/package/box-mode/setup.sh" apply-update
}

# ------------------------------------------------------------------------------------------------ the new version ---

# Makes the patched Paseo beside the one in use when the one in use does not carry this version's patch: a copy of its
# server with the files from before the old patch put back, or, where those do not fit (Paseo came through its update
# button), the same version fresh from npm. Sets paseo_live, what is swapped, and paseo_staged, for what.
stage_paseo() {
  paseo_live='' paseo_staged=''
  ! allocator_allowed "$server" || return 0
  say "Patching a copy of Paseo anew."
  stage=$prefix/.box-mode-update
  printf '%s\n' "$stage" >"$work/stage"
  rm -rf -- "$stage"
  mkdir -- "$stage" "$work/patch" || no "cannot make a folder in $prefix and $work"
  if [ -d "$state/patch-backup" ] && [ -f "$patched_sums" ] && patched_as_noted; then
    cp -a -- "$server" "$stage/server" && cp -R -- "$state/patch-backup/." "$stage/server/dist/server/" ||
      no "cannot copy Paseo's server into $stage"
    patch_server "$stage/server" "$work/patch" || no "the box mode patch of $version does not fit the installed Paseo"
    paseo_live=$server paseo_staged=$stage/server staged_server=$stage/server
  else
    installed=$("$node" -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$cli/package.json") ||
      no "cannot read the version of Paseo"
    # Its refusal is a whole sentence already.
    "$node" "$here/paseo-updater.mjs" --stage "$stage" --version "$installed" --backup "$work/patch/patch-backup" \
      --npm "$(dirname -- "$node")/npm" 2>"$work/errors" 9<&- || {
      cat -- "$work/errors" >&2
      [ "$version" != "$have" ] || ! grep -q "patch does not fit" "$work/errors" ||
        printf '%s\n' "Box mode setup: a newer version of paseo-agentbox may fit this Paseo: run $lib/box-mode/setup.sh update --version <x.y.z> with that version. A plugin from a Git source or a folder takes none that way: $OLD_WAY." >&2
      exit 78
    }
    cat -- "$work/errors" >&2
    paseo_live=$cli paseo_staged=$stage/lib/node_modules/@getpaseo/cli
    staged_server=$paseo_staged/node_modules/@getpaseo/server
    note_patched "$staged_server" "$work/patch" || no "cannot note the files the patch changed"
    server=$cli/node_modules/@getpaseo/server
  fi
  allocator_allowed "$staged_server" ||
    no "Paseo patched anew has a port allocator this version does not know"
  chmod -R go-w -- "$stage"
}

# The daemon answers only a while after its start: asks for as long as six times the wait for the start.
plugin_answers() {
  asked=0
  while ! plugin_now; do
    [ "$asked" -lt $((wait_s * 6)) ] || return 1
    sleep 1
    asked=$((asked + 1))
  done
}

# Has Paseo bring the plugin to version $to, and takes only Paseo's word afterwards that it has exactly that one.
update_plugin() {
  plugin_answers || return 1
  [ "$plugin_version" != "$to" ] || return 0
  if [ "$plugin_kind" = registry ]; then
    paseo_cli 600 plugin update agentbox --yes --json || :
  else
    paseo_cli 600 plugin update agentbox --version "$to" --json || :
  fi
  told=$(cat -- "$work/errors" "$work/answer" | versions error) || told=
  plugin_answers || return 1
  [ "$plugin_version" = "$to" ] || {
    why="after its update the plugin has version $plugin_version, not $to${told:+ ($told)}"
    return 1
  }
}

# The checks on's do not cover, and everything the change needs, made beside the files in use.
update_prepare() {
  changed=$(cd -- "$units" && LC_ALL=C sha256sum -c "$state/units.sha256" 2>/dev/null | sed -n 's/: FAILED.*//p' | head -n 1) || :
  [ -z "$changed" ] ||
    no "the unit $units/$changed was changed by hand, and update writes it anew; put your change into a drop-in (systemctl --user edit $changed), which stays, and take it out of the unit"
  # Before anything of Paseo is read or fetched: its update button works on until the daemon stops.
  cli_id=$(stat -c %d:%i -- "$cli")
  # What makes the new or the old version refuse to run is found while the daemon still does.
  needs=$(versions requires "$("$node" -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$server/package.json")" \
    <"$plugin/paseo-plugin.json") || no "cannot read which Paseo version $version of the plugin needs"
  [ -z "$needs" ] || no "version $version of the plugin needs Paseo $needs; update Paseo first"
  # The starter's check of Paseo's config, here as the boxes' user, whose file it is.
  provider=$(podman unshare setpriv --reuid "$box_uid" --regid "$box_gid" --clear-groups "$node" "$lib/box-mode/paseo-tools.mjs" \
    "$home/config.json" "$(readlink -f -- "$lib/box-mode")/no-host-start" 2>&1) ||
    no "box mode would not start again with Paseo's config as it is now: a provider is on without box mode's guard or with Paseo's agent tools ($(printf '%s\n' "$provider" | versions line)); turn it off in Paseo's settings"
  mkdir -p -- "$work/a" "$work/b" || no "cannot make a folder in $work"
  exchange "$work/a" "$work/b" 2>/dev/null ||
    no "mv cannot swap two folders in $lib (mv --exchange, in GNU coreutils since 9.5)"
  have=$(cat -- "$state/version")
  to=$version
  copy_files "$work/new" || no "cannot copy the new files into $work"
  stage_paseo
  # Everything as it is, for put_back.
  mkdir -p -- "$work/old/units" && mkdir -m 700 -- "$work/old/state" &&
    cp -a -- "$lib/box-mode" "$lib/server" "$lib/shared" "$work/old/" || no "cannot copy the files in $lib"
  for unit in $NEW_UNITS; do
    [ ! -f "$units/$unit" ] || cp -a -- "$units/$unit" "$work/old/units/" || no "cannot copy the unit $unit"
  done
  for file in setup.env args version units.sha256 patch-backup patched.sha256; do
    [ ! -e "$state/$file" ] || cp -a -- "$state/$file" "$work/old/state/" || no "cannot copy $state/$file"
  done
  # Everything large lies there already; what is left to write is small, but going back copies old/ once more.
  room=$(($(du -s -B1 -- "$work/old" | cut -f1) * 2))
  [ "$room" -lt "$(df -P -B1 -- "$work" | awk 'NR == 2 { print $4 }')" ] ||
    no "there is no room left in $lib to go back if a step fails ($room bytes)"
}

update_to() {
  update_prepare
  # shellcheck disable=SC2034
  step="note the change"
  {
    printf 'paseo_live=%s\n' "$paseo_live"
    printf 'paseo_staged=%s\n' "$paseo_staged"
    printf 'paseo_id=%s\n' "${paseo_staged:+$(stat -c %d:%i -- "$paseo_staged")}"
  } >"$journal.new"
  flush
  mv -- "$journal.new" "$journal"

  say "Stopping the daemon; the boxes run on."
  step="stop the daemon"
  # shellcheck disable=SC2086
  systemctl --user stop $NEW_UNITS
  step="look for a Paseo updated meanwhile"
  [ "$(stat -c %d:%i -- "$cli")" = "$cli_id" ] || {
    printf '%s\n' "Box mode setup: Paseo was updated while update checked; run update again." >&2
    false
  }

  say "Swapping the host's files."
  step="swap the files in $lib"
  for folder in server shared box-mode; do exchange "$work/new/$folder" "$lib/$folder"; done
  step="write the units"
  write_units
  step="swap Paseo"
  if [ -n "$paseo_live" ]; then
    exchange "$paseo_staged" "$paseo_live"
    rm -rf -- "$state/patch-backup" "$patched_sums"
    mv -- "$work/patch/patch-backup" "$work/patch/patched.sha256" "$state/"
  fi
  step="write the state"
  write_state

  say "Starting the daemon."
  step="start the daemon"
  start_box_mode
  # Where only Paseo lost its patch the plugin stays as it is.
  if [ "$have" != "$to" ]; then
    say "Updating the plugin."
    step="update the plugin"
    update_plugin || {
      printf '%s\n' "Box mode setup: $why." >&2
      false
    }
  fi
  flush
  rm -f -- "$journal"
}

# Puts everything back as it was before the update whose journal is there, as far as that one got, and starts the old
# daemon. It may stop anywhere and run again. LIB/box-mode comes last: until then the setup.sh there knows every unit.
put_back() {
  # shellcheck disable=SC1090
  . "$journal"
  # shellcheck disable=SC2086
  systemctl --user stop $NEW_UNITS || :
  for unit in $NEW_UNITS; do
    if [ -f "$work/old/units/$unit" ]; then
      cp -- "$work/old/units/$unit" "$units/$unit"
    else
      systemctl --user disable "$unit" >/dev/null 2>&1 || :
      rm -f -- "$units/$unit"
    fi
  done
  systemctl --user daemon-reload
  if [ -n "$paseo_live" ] && [ "$(stat -c %d:%i -- "$paseo_live")" = "$paseo_id" ]; then
    exchange "$paseo_staged" "$paseo_live"
  fi
  rm -rf -- "$state/patch-backup" "$patched_sums" "$state/setup.env.new"
  cp -a -- "$work/old/state/." "$state/"
  for folder in server shared box-mode; do
    rm -rf -- "$work/back"
    cp -a -- "$work/old/$folder" "$work/back"
    exchange "$work/back" "$lib/$folder"
  done
  # shellcheck disable=SC2086
  systemctl --user enable --now $START_UNITS || :
  flush
  rm -f -- "$journal"
}

# The end of apply-update, on every way out.
on_update_exit() {
  code=$?
  # Nothing ends the way back: no further signal, and no line the terminal does not take any more.
  trap '' HUP INT TERM QUIT PIPE
  set +e
  trap - EXIT
  if [ ! -f "$journal" ]; then
    clear_update
    exit "$code"
  fi
  printf '%s\n' "Box mode setup: the update failed at: $step. Putting everything back." >&2
  # As in on_exit: a subshell of its own, no condition, so set -e holds in it.
  (
    set -e
    put_back
    stay_up
  ) >&2
  undone=$?
  if [ "$undone" -eq 0 ]; then
    clear_update
    printf '%s\n' "Box mode setup: version $have of the host's files is back, and the daemon runs with it." >&2
  elif [ -f "$journal" ]; then
    printf '%s\n' "Box mode setup: putting it back failed too; run setup.sh update again, which puts it back first." >&2
  else
    printf '%s\n' "Box mode setup: version $have of the host's files is back, but the daemon does not stay up; see journalctl --user -u $DAEMON_UNIT." >&2
  fi
  [ "$step" != "update the plugin" ] ||
    printf '%s\n' "Box mode setup: Paseo may have the plugin at $to already; the next update goes on from there." >&2
  [ "$code" -ne 0 ] || code=1
  exit "$code"
}

# update and off: an update that was cut off (a power loss, kill -9) is put back first; then the setup.sh that is in LIB
# now runs with the same arguments.
after_cut_off() {
  if [ -f "$journal" ]; then
    say "An update was cut off; putting everything back as it was before it."
    # As in on_exit: no condition, so set -e holds in the subshell.
    set +e
    (
      set -e
      put_back
    )
    undone=$?
    set -e
    [ "$undone" -eq 0 ] ||
      refuse "Box mode setup: could not put everything back; remove the cause named above, then run setup.sh $how again."
    clear_update
    exec sh "$lib/box-mode/setup.sh" "$how" "$@"
  fi
  clear_update
}
