#!/bin/bash
# Gives a session that works beside others its own worktree (AGENTS.md, "Parallel sessions"): fetches origin, points
# origin/HEAD at origin/main (reviews diff origin/HEAD...HEAD), makes tmp/wt-<name> in the project folder on a new
# branch <name> from origin/main, puts the dependencies there and prints the path as the last line. The dependencies
# are copied from the project folder, without waiting for the lock, when npm last installed there what the lock file
# asks for (scripts/installed-as-locked.mjs), else installed through scripts/locked.sh. The project folder's own branch
# is not touched. A name already taken is refused with nothing changed; a failed step takes back the worktree and the
# branch it made, so write nothing there before this ends. Usage: scripts/worktree.sh <name>
set -euo pipefail
name=${1:-}
if ! [[ "$name" =~ ^[a-z0-9][a-z0-9._-]*$ ]] || [[ "$name" == *..* ]] || [[ "$name" == *.lock ]]; then
  echo "usage: scripts/worktree.sh <name> (the branch name: lower case letters, digits, '.', '_' and '-')" >&2
  exit 2
fi
script_dir=$(dirname "$(readlink -f "$0")")
git_dir=$(git -C "$script_dir" rev-parse --path-format=absolute --git-common-dir)
folder=$(dirname "$git_dir")
path="$folder/tmp/wt-$name"
cd "$folder"

if [ -e "$path" ]; then
  echo "worktree.sh: $path already exists; work there, or pick another name" >&2
  exit 1
fi
if git show-ref --verify --quiet "refs/heads/$name"; then
  echo "worktree.sh: branch $name already exists; pick another name, or delete the branch if it is yours and done" >&2
  exit 1
fi

git fetch --quiet origin
git remote set-head origin main >/dev/null

made=
undo() {
  [ -n "$made" ] || return 0
  echo "worktree.sh: failed; removing $path and branch $name again" >&2
  git worktree remove --force "$path" 2>/dev/null || rm -rf "$path"
  git worktree prune
  git branch -D "$name" >/dev/null 2>&1 || true
}
trap undo EXIT
# Marked as made only once the add succeeded: an add that fails (another session took the name meanwhile) undoes nothing.
git worktree add --quiet --no-track -b "$name" "$path" origin/main
made=1
if node "$script_dir/installed-as-locked.mjs" "$folder" "$path/package-lock.json" &&
  cp -a --reflink=auto "$folder/node_modules" "$path/node_modules"; then
  :
else
  # Also when the copy failed, as when another session installs into the project folder meanwhile.
  rm -rf "$path/node_modules"
  (cd "$path" && scripts/locked.sh npm run setup) >&2
fi
made=
echo "$path"
