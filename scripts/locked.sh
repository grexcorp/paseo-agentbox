#!/bin/bash
# Runs one heavy local command (npm ci, typecheck, a test file, build:check, a stress run) under the lock shared by
# every session on this repository, its worktrees included. Up to SLOTS runs go side by side: one starts once a slot
# is free and the memory not yet spoken for (scripts/free-memory.mjs: what is free less what the runs under way may
# still take) holds NEED_MB. The others wait in line, first come, first served, and say so. `--alone` is for a run
# that takes the machine for itself (many test files at once): it waits until no other run is under way, and none
# starts beside it. A run that takes longer than its time limit (AGENTBOX_LOCK_SECONDS, 20 minutes unless set, 90
# with `--alone`; the wait does not count) is ended with everything it started and exits 124. A command run under the
# lock that starts locked.sh again (an npm script that locks too) runs at once: it already holds its slot.
# Usage: scripts/locked.sh [--alone] <command> [args...]
set -euo pipefail
SLOTS=4
# What one run may take: the lint and a test file that builds a whole TypeScript program came to 2.1 GB at most.
NEED_MB=2200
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
exec 3<>"$lock_dir/door.lock"
flock -n 3 || { echo "locked.sh: other runs are ahead, waiting" >&2; flock 3; }

# Takes the first free slot, or with --alone every slot; `beside` are the pids the taken ones name.
take_slots() {
  local i fd
  mine=()
  beside=()
  for i in "${!slot_files[@]}"; do
    fd=$((4 + i))
    eval "exec $fd<>\"\${slot_files[i]}\""
    if [ "$how" = alone ]; then
      flock -n "$fd" || { say "waiting for the runs under way to end"; flock "$fd"; }
      mine+=("$i")
    elif ! flock -n "$fd"; then
      beside+=("$(head -c 20 "${slot_files[i]}" | tr -cd 0-9)")
      eval "exec $fd>&-"
    elif [ "${#mine[@]}" = 0 ]; then
      mine+=("$i")
    else
      eval "exec $fd>&-"
    fi
  done
}
give_back() {
  local i
  for i in "${mine[@]}"; do eval "exec $((4 + i))>&-"; done
}
# Says why it waits, once a minute.
said_at=-60
say() {
  [ $((SECONDS - said_at)) -ge 60 ] || return 0
  said_at=$SECONDS
  echo "locked.sh: $1" >&2
}

while :; do
  take_slots
  if [ "${#mine[@]}" = 0 ]; then
    say "$SLOTS runs are under way, waiting"
  else
    # An empty pid (a run of the earlier version) counts as one that may still take all of NEED_MB.
    avail=$(node "$script_dir/free-memory.mjs" "$NEED_MB" "${beside[@]/#/pid:}") || avail=""
    [[ "$avail" =~ ^-?[0-9]+$ ]] || { echo "locked.sh: cannot read free memory from scripts/free-memory.mjs" >&2; exit 1; }
    [ "$avail" -ge "$NEED_MB" ] && break
    say "only ${avail} MB of memory not spoken for, waiting"
    give_back
  fi
  sleep 2 3>&-
done

# `timeout` keeps the slot (the command itself gets none of the descriptors), so the slot stays taken as long as the
# run goes on, also when this script is killed; its limit and a signal to this script reach the command's whole group.
started=$SECONDS
AGENTBOX_LOCK_HELD=$how timeout --kill-after=10 "$limit" \
  bash -c 'exec "$@" 4>&- 5>&- 6>&- 7>&-' locked.sh "$@" <&0 3>&- &
run=$!
trap 'kill -TERM "$run" 2>/dev/null || true' TERM INT HUP
for i in "${mine[@]}"; do echo "$run" >"${slot_files[i]}"; done
exec 3>&-
code=0
wait "$run" || code=$?
# A signal ends the wait before the run: wait on until it is gone.
while kill -0 "$run" 2>/dev/null; do
  code=0
  wait "$run" || code=$?
done
if [ "$code" = 124 ] || { [ "$code" = 137 ] && [ $((SECONDS - started)) -ge "$limit" ]; }; then
  echo "locked.sh: ended after its time limit of $limit s (AGENTBOX_LOCK_SECONDS sets another): $*" >&2
  exit 124
fi
exit "$code"
