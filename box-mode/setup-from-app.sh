#!/bin/sh
# Runs box mode's setup for the app (server/box-mode-setup.ts starts it in a systemd user unit of its own) and leaves
# why it did not finish where the setup checklist reads it: the file `result` in the unit's runtime folder
# (RUNTIME_DIRECTORY, the host user's alone, kept after the unit ended; never in PASEO_HOME, which goes to the boxes'
# user). Its first line is one of
#   refused  setup.sh changed nothing (exit 78); the second line is its sentence
#   back     a step failed and everything was put back; the second line is the step (setup.sh writes both)
#   left     as `back`, but putting it back failed too
# No file: the setup went through, or ended without saying why. What setup.sh says on stderr goes to the journal once it
# ended, so nothing it leaves running can hold this script on.
#
# Usage: setup-from-app.sh <setup.sh's arguments>
# The whole body stands in main, called by the last line (docs/classes/read-after-handover.md).
main() {
  set -u
  here=$(dirname "$(readlink -f "$0")")
  dir=${RUNTIME_DIRECTORY:?}
  rm -f -- "$dir/result" "$dir/ended" "$dir/stderr"
  # A signal to the unit reaches setup.sh too, which puts everything back; this shell goes on once it ended. A command
  # and not an empty text, which setup.sh would inherit as a signal it can never hear.
  trap : HUP INT TERM QUIT PIPE
  BOX_MODE_SETUP_RESULT=$dir/ended /bin/sh "$here/setup.sh" "$@" 2>"$dir/stderr"
  code=$?
  cat -- "$dir/stderr" >&2
  if [ -s "$dir/ended" ]; then
    mv -- "$dir/ended" "$dir/result"
  elif [ "$code" -eq 78 ]; then
    { echo refused && tail -n 1 -- "$dir/stderr"; } >"$dir/ended" && mv -- "$dir/ended" "$dir/result"
  fi
  rm -f -- "$dir/stderr"
  exit "$code"
}

main "$@"; exit
