#!/bin/bash
# Runs one heavy local command (npm ci, typecheck, a test file, build:check, a stress run) under a lock shared by
# every session on this repository, its worktrees included, once enough memory is free, so two test runs never
# share the machine. Usage: scripts/locked.sh <command> [args...]
set -euo pipefail
[ "$#" -gt 0 ] || { echo "usage: scripts/locked.sh <command> [args...]" >&2; exit 2; }
script_dir=$(dirname "$(readlink -f "$0")")
git_dir=$(git -C "$script_dir" rev-parse --path-format=absolute --git-common-dir)
lock_dir="$(dirname "$git_dir")/tmp"
mkdir -p "$lock_dir"
exec 9>"$lock_dir/test.lock"
flock 9
min_mb=3000
while :; do
  avail=$(free -m | awk '/^Mem:/ {print $7}')
  [[ "$avail" =~ ^[0-9]+$ ]] || { echo "locked.sh: cannot read free memory from free -m" >&2; exit 1; }
  [ "$avail" -ge "$min_mb" ] && break
  echo "locked.sh: only ${avail} MB available, waiting 60 s" >&2
  sleep 60 9>&-
done
"$@" 9>&-
