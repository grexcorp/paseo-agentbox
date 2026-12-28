#!/bin/bash
# Runs one heavy local command (npm ci, typecheck, a test file, build:check, a stress run) under the lock shared by
# every session on this repository, its worktrees included. Up to SLOTS runs go side by side: one starts once a slot
# is free and the memory not yet spoken for (scripts/free-memory.mjs: what is free less what the runs under way may
# still take) holds one more. The others wait in line, first come, first served, and say so. `--alone` is for a run
# that takes the machine for itself (many test files at once): it waits until no other run is under way, and none
# starts beside it. A run that takes longer than its time limit (AGENTBOX_LOCK_SECONDS, 20 minutes unless set, 90
# with `--alone`; the wait does not count) is ended with everything it started, and exits 124; only a program whose
# parent has ended and that does not carry the run's environment is not found. A signal to this script ends the run
# the same way. A command run under the lock that starts locked.sh again (an npm script that locks too) runs at once:
# it already holds its slot. Usage: scripts/locked.sh [--alone] <command> [args...]
set -euo pipefail
SLOTS=4
how=shared
[ "${1:-}" = --alone ] && { how=alone; shift; }
[ "$#" -gt 0 ] || { echo "usage: scripts/locked.sh [--alone] <command> [args...]" >&2; exit 2; }
if [ -n "${AGENTBOX_LOCK_HELD:-}" ]; then
  if [ "$how" = alone ] && [ "$AGENTBOX_LOCK_HELD" != alone ]; then
    echo "locked.sh: this command locks for itself and runs alone; start it without scripts/locked.sh before it" >&2
    exit 2
  fi
  exec "$@"
fi
limit=1200
[ "$how" = alone ] && limit=5400
limit=${AGENTBOX_LOCK_SECONDS:-$limit}
[[ "$limit" =~ ^[1-9][0-9]*$ ]] || { echo "locked.sh: AGENTBOX_LOCK_SECONDS must be whole seconds, not \"$limit\"" >&2; exit 2; }
script_dir=$(dirname "$(readlink -f "$0")")
git_dir=$(git -C "$script_dir" rev-parse --path-format=absolute --git-common-dir)
lock_dir="$(dirname "$git_dir")/tmp"
mkdir -p "$lock_dir"

# One lock file per slot, each holding the pid of its run. The first is also the one lock of the version of this
# script before the slots, which a worktree made earlier still runs: the two share it, so neither overlooks the other.
slot_files=("$lock_dir/test.lock")
for ((n = 2; n <= SLOTS; n++)); do slot_files+=("$lock_dir/test-$n.lock"); done
# Descriptor 3 is the door, held only by the run whose turn it is; the slots are 4 and up.
DOOR=3
FIRST_SLOT=4
close_slot() { eval "exec $((FIRST_SLOT + $1))>&-"; }
# Runs a command that gets none of the lock's descriptors, in the place of the (sub)shell that calls it: whatever
# outlives this script must hold neither the door nor a slot.
exec_without_lock() {
  local i
  eval "exec $DOOR>&-"
  for i in "${!slot_files[@]}"; do close_slot "$i"; done
  exec "$@"
}
pause() { (exec_without_lock sleep "$1"); }
# Says why it waits, once a minute.
said_at=-60
say() {
  [ $((SECONDS - said_at)) -ge 60 ] || return 0
  said_at=$SECONDS
  echo "locked.sh: $1" >&2
}

# Takes the first free slot, or with --alone every slot; `beside` are the pids the taken ones name.
take_slots() {
  local i fd
  mine=()
  beside=()
  for i in "${!slot_files[@]}"; do
    fd=$((FIRST_SLOT + i))
    eval "exec $fd<>\"\${slot_files[i]}\""
    if [ "$how" = alone ]; then
      # Asks again and again: a waiting `flock` would outlive this script and keep the door shut.
      until flock -n "$fd"; do
        say "waiting for the runs under way to end"
        pause 1
      done
      mine+=("$i")
    elif ! flock -n "$fd"; then
      beside+=("$(head -c 20 "${slot_files[i]}" | tr -cd 0-9)")
      close_slot "$i"
    elif [ "${#mine[@]}" = 0 ]; then
      mine+=("$i")
    else
      close_slot "$i"
    fi
  done
}

exec 3<>"$lock_dir/door.lock"
flock -n "$DOOR" || { echo "locked.sh: other runs are ahead, waiting" >&2; flock "$DOOR"; }
while :; do
  take_slots
  if [ "${#mine[@]}" = 0 ]; then
    say "$SLOTS runs are under way, waiting"
  else
    # An empty pid (a run of the earlier version) counts as one that may still take all one run may.
    read -r avail need < <(node "$script_dir/free-memory.mjs" "${beside[@]/#/pid:}") || true
    [[ "${avail:-} ${need:-}" =~ ^-?[0-9]+\ [0-9]+$ ]] ||
      { echo "locked.sh: cannot read free memory from scripts/free-memory.mjs" >&2; exit 1; }
    [ "$avail" -ge "$need" ] && break
    say "only ${avail} MB of memory not spoken for, waiting"
    for i in "${mine[@]}"; do close_slot "$i"; done
  fi
  pause 2
done

# The pids of the run $1 that still run (a zombie runs no more): those named after it, those whose environment carries
# its mark, and every process below them.
running_of() {
  local mark="AGENTBOX_LOCK_RUN=$1" marked
  shift
  marked=$(grep -lsxzF -- "$mark" /proc/[0-9]*/environ | tr -cd '0-9\n' | tr '\n' ' ')
  # Not `ps`: it catches SIGTERM and SIGHUP itself, also when they are ignored here, so one to the group would end it
  # with an empty list.
  grep -hsE '^(State|Pid|PPid):' /proc/[0-9]*/status | awk -v roots="$* $marked" '
    $1 == "State:" { state = $2 }
    $1 == "Pid:" { pid = $2 }
    $1 == "PPid:" && state != "Z" { parent[pid] = $2 }
    END {
      n = split(roots, root, " ")
      for (i = 1; i <= n; i++) if (root[i] in parent) found[root[i]] = 1
      do {
        grown = 0
        for (pid in parent) if (!(pid in found) && (parent[pid] in found)) { found[pid] = 1; grown = 1 }
      } while (grown)
      for (pid in found) print pid
    }'
}
# Ends everything of the run $1 with the command's pid $2: SIGTERM first, SIGKILL 5 s later.
end_run() {
  local pids asked=" " pid stop=$((SECONDS + 5))
  # A second signal, to the whole group too, must not end this before it is done.
  trap '' TERM HUP INT QUIT
  pids=$(running_of "$1" "$2")
  while [ -n "$pids" ]; do
    for pid in $pids; do
      if [ "$SECONDS" -ge "$stop" ]; then
        kill -KILL "$pid" 2>/dev/null
      elif [[ "$asked" != *" $pid "* ]]; then
        asked+="$pid "
        kill -TERM "$pid" 2>/dev/null
      fi
    done
    pause 0.2
    # shellcheck disable=SC2086 # one argument per pid
    pids=$(running_of "$1" $pids)
  done
}
# Runs the command within its limit. Runs beside this script and holds the slots, so they stay taken for as long as
# the run goes on, also when this script is killed.
supervise() {
  local command="" timer="" stopped="" code=0 mark="$BASHPID-$RANDOM$RANDOM" started=$SECONDS left
  set +e
  # A signal ends the timer, so `wait` ends however the two fall together. SIGINT (Ctrl-C) reaches the whole group, so
  # it is seen here too: the command may be gone before the script has passed it on.
  trap 'stopped=1; [ -z "$timer" ] || kill "$timer" 2>/dev/null' TERM HUP INT
  # `env` gives the command SIGINT and SIGQUIT back, which a shell may ignore for what it starts in the background.
  (exec_without_lock env --default-signal=INT,QUIT AGENTBOX_LOCK_HELD="$how" AGENTBOX_LOCK_RUN="$mark" "$@") <&0 &
  command=$!
  while kill -0 "$command" 2>/dev/null && [ -z "$stopped" ]; do
    left=$((limit - (SECONDS - started)))
    if [ "$left" -le 0 ]; then
      end_run "$mark" "$command"
      echo "locked.sh: ended after its time limit of $limit s (AGENTBOX_LOCK_SECONDS sets another): $*" >&2
      exit 124
    fi
    (exec_without_lock sleep "$left") &
    timer=$!
    [ -z "$stopped" ] || kill "$timer" 2>/dev/null
    wait -n "$command" "$timer"
    kill "$timer" 2>/dev/null
  done
  if [ -n "$stopped" ]; then
    end_run "$mark" "$command"
    exit 143
  fi
  wait "$command"
  exit $?
}
stopped=""
run=""
trap 'stopped=1; [ -z "$run" ] || kill -TERM "$run" 2>/dev/null || true' TERM INT HUP
supervise "$@" <&0 3>&- &
run=$!
[ -z "$stopped" ] || kill -TERM "$run" 2>/dev/null || true
for i in "${mine[@]}"; do echo "$run" >"${slot_files[i]}"; done
eval "exec $DOOR>&-"
for i in "${mine[@]}"; do close_slot "$i"; done
code=0
wait "$run" || code=$?
# A signal ends the wait before the run: wait on until it is gone.
while kill -0 "$run" 2>/dev/null; do
  code=0
  wait "$run" || code=$?
done
exit "$code"
