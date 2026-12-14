@AGENTS.md

- Run local tests through `tmp/aio/bin/locked.sh` (shared test lock): `npm run typecheck` and the touched test
  files once; the full suite and `npm run build:check` run in the pull request's CI.
- A local `.git/hooks/commit-msg` checks commit messages for attribution; the hook stays local.
