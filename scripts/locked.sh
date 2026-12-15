#!/bin/bash
# Runs one heavy local command (npm ci, typecheck, a test file, build:check, a stress run) under a lock shared by
# every session on this checkout, once enough memory is free, so two test runs never share the machine.
# Usage: scripts/locked.sh <command> [args...]
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$root/tmp"
exec 9>"$root/tmp/test.lock"
flock 9
min_mb=${LOCKED_MIN_FREE_MB:-3000}
while :; do
  avail=$(free -m | awk '/^Mem:/ {print $7}')
  [ "$avail" -ge "$min_mb" ] && break
  echo "locked.sh: only ${avail} MB available, waiting 60 s" >&2
  sleep 60
done
"$@"
