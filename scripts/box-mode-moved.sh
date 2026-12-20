#!/bin/sh
# The box mode tests of PN01 to PN05 on a host box mode's setup moved (CI's job box-mode, after `npm run test:box-mode`):
# test/box-mode/moved-on.ts runs `setup.sh on`, the tests run with what it installed (test/box-mode/daemon.ts), and
# test/box-mode/moved-off.ts runs `setup.sh off` and starts the old daemon as it was. Needs Podman, a systemd user
# manager and the npm registry, as test/box-mode/setup.test.ts.
set -u
BOX_MODE_MOVED=${BOX_MODE_MOVED:-${TMPDIR:-/tmp}/box-mode-moved.json}
export BOX_MODE_MOVED
reporters="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/gh-annotations.mjs --test-reporter-destination=stdout --test-reporter=./scripts/gh-durations.mjs --test-reporter-destination=stdout"
status=0
# shellcheck disable=SC2086
if node --import tsx --test $reporters test/box-mode/moved-on.ts; then
  # shellcheck disable=SC2086
  node --import tsx --test $reporters test/box-mode/files.test.ts test/box-mode/git.test.ts \
    test/box-mode/podman.test.ts test/box-mode/portscript.test.ts test/box-mode/portscript-paths.test.ts \
    test/box-mode/project-code.test.ts || status=1
else
  status=1
fi
# Off in any case: it also takes back a host `on` left halfway.
# shellcheck disable=SC2086
node --import tsx --test $reporters test/box-mode/moved-off.ts || status=1
exit "$status"
