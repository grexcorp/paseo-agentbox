#!/bin/bash
# The stress job's rounds: the whole suite, or the part of it the arguments name, once per round, each with a new seed
# from `randomSeed` (test/property.ts), through the shared lock. Prints each round's seed and its failing tests, so
# all the failures new seeds find show in one run. Locally the full output goes to tmp/seed-sweep-<seed>.txt; in CI
# (CI set) to the log, with a notice naming the seed, and the round goes to each failing test's annotation
# (scripts/gh-annotations.mjs, through SEED_SWEEP_ROUND). Usage: scripts/seed-sweep.sh [rounds, default 3] [arguments
# for `npm test`, such as --half=others --part=1/3]. SEED_SWEEP_ROUND, when set, is the first round's number. The
# default is for a local run; each of CI's stress jobs runs one part of one round (.github/workflows/ci.yml, job
# `stress`).
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p tmp
status=0
rounds=${1:-3}
[ $# = 0 ] || shift
if ! [[ "$rounds" =~ ^[1-9][0-9]*$ ]]; then
  echo "usage: scripts/seed-sweep.sh [rounds] [arguments for npm test] (got \"$rounds\" as the rounds)" >&2
  exit 2
fi
first=${SEED_SWEEP_ROUND:-1}
for round in $(seq "$first" $((first + rounds - 1))); do
  seed=$(node --import tsx --input-type=module -e 'import { randomSeed } from "./test/property.ts"; console.log(randomSeed())')
  [[ "$seed" =~ ^-?[0-9]+$ ]] || { echo "seed-sweep: cannot draw a seed (got \"$seed\")" >&2; exit 1; }
  if [ -n "${CI:-}" ]; then
    echo "::notice title=Round $round::FC_SEED=$seed"
    echo "Round $round: FC_SEED=$seed"
    FC_SEED=$seed SEED_SWEEP_ROUND=$round npm test -- "$@" || status=1
  else
    out="tmp/seed-sweep-$seed.txt"
    FC_SEED=$seed scripts/locked.sh --alone npm test -- "$@" >"$out" 2>&1
    code=$?
    if [ "$code" = 0 ]; then
      echo "Round $round: FC_SEED=$seed passes"
    elif [ "$code" = 75 ]; then
      # Too little memory (REFUSED in scripts/many-tests-guard.mjs): no test ran, and the next round would not either.
      grep '^Not run: ' "$out" >&2
      exit 75
    else
      status=1
      echo "Round $round: FC_SEED=$seed fails ($out):"
      sed -n '/failing tests:/,$p' "$out" | grep -A1 '^test at' | grep '^✖' | sed 's/^/  /'
    fi
  fi
done
exit $status
