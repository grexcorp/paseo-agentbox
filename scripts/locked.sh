#!/bin/bash
# Runs one heavy local command (npm ci, typecheck, a test file, build:check, a stress run) under a lock shared by
# every session on this repository, its worktrees included, once enough memory is free (scripts/free-memory.mjs), so
# two test runs never share the machine. A command run under the lock that starts locked.sh again (`scripts/locked.sh
# npm run test:touched`, whose npm script locks too) runs at once: it already holds the lock. While another session
# holds it, says so once and waits. Usage: scripts/locked.sh <command> [args...]
set -euo pipefail
[ "$#" -gt 0 ] || { echo "usage: scripts/locked.sh <command> [args...]" >&2; exit 2; }
[ -n "${AGENT_VAULT_LOCK_HELD:-}" ] && exec "$@"
script_dir=$(dirname "$(readlink -f "$0")")
git_dir=$(git -C "$script_dir" rev-parse --path-format=absolute --git-common-dir)
lock_dir="$(dirname "$git_dir")/tmp"
mkdir -p "$lock_dir"
exec 9>"$lock_dir/test.lock"
flock -n 9 || { echo "locked.sh: another session holds the lock, waiting" >&2; flock 9; }
min_mb=1500
while :; do
  avail=$(node "$script_dir/free-memory.mjs") || avail=""
  [[ "$avail" =~ ^[0-9]+$ ]] || { echo "locked.sh: cannot read free memory from scripts/free-memory.mjs" >&2; exit 1; }
  [ "$avail" -ge "$min_mb" ] && break
  echo "locked.sh: only ${avail} MB available, waiting 60 s" >&2
  sleep 60 9>&-
done
AGENT_VAULT_LOCK_HELD=1 "$@" 9>&-
