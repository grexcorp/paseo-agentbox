#!/bin/sh
# The box mode tests of PN01 to PN05 on a host box mode's setup moved (CI's job box-mode-moved):
# test/box-mode/moved-on.ts runs `setup.sh on`, the tests run with what it installed (test/box-mode/daemon.ts), and
# test/box-mode/moved-off.ts runs `setup.sh off` and starts the old daemon as it was. Needs Podman, a systemd user
# manager and the npm registry, as test/box-mode/setup.test.ts.
set -u
# The file moved-on.ts writes what setup installed to (BOX_MODE_MOVE_STATE), which the tests then read
# (BOX_MODE_MOVED): only the tests get BOX_MODE_MOVED, which test/box-mode/daemon.ts reads as it loads.
# Removed before and after the run: moved-on.ts writes it only once prepareHost came back, so a file an earlier run
# left would hand moved-off.ts that run's host.
state=${BOX_MODE_MOVE_STATE:-${TMPDIR:-/tmp}/box-mode-moved.json}
rm -f "$state"
reporters="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/gh-annotations.mjs --test-reporter-destination=stdout --test-reporter=./scripts/gh-durations.mjs --test-reporter-destination=stdout"
status=0
# shellcheck disable=SC2086
if BOX_MODE_MOVE_STATE=$state node --import tsx --test $reporters test/box-mode/moved-on.ts; then
  # shellcheck disable=SC2086
  BOX_MODE_MOVED=$state node --import tsx --test $reporters test/box-mode/files.test.ts test/box-mode/git.test.ts \
    test/box-mode/podman.test.ts test/box-mode/portscript.test.ts test/box-mode/portscript-paths.test.ts \
    test/box-mode/project-code.test.ts || status=1
else
  status=1
fi
# Off in any case: it also takes back a host `on` left halfway.
# shellcheck disable=SC2086
BOX_MODE_MOVE_STATE=$state node --import tsx --test $reporters test/box-mode/moved-off.ts || status=1
rm -f "$state"
exit "$status"
