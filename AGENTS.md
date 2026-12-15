# paseo-agent-vault

Paseo plugin "Agent Vault for Infisical".

## Read first

- [CONTRIBUTING.md](CONTRIBUTING.md): the commands (top of the file), upstream watch, releasing, and the table of
  known bug classes; read it before every bug fix.
- [docs/invariants.md](docs/invariants.md): each invariant with its test; random tests with other seeds.
- [docs/review.md](docs/review.md): the review of every change (one round), the outside-review prompt with its
  counter-check, and which findings are fixed before a release.
- [docs/infisical-api.md](docs/infisical-api.md) and [docs/limits.md](docs/limits.md): the Infisical behavior the
  plugin relies on.

## Exceptions and pitfalls

- The smoke test is not part of done: `npm run smoke` calls the real Infisical with credentials from the owner's
  config folder. Run it only when the owner asks.
- Publishing runs only through the tag workflow (CONTRIBUTING.md, "Releasing"); `npm login` and `npm publish` are
  never run in the agent's box.
- Run heavy local commands (a test file, the typecheck, `npm ci`, the build check) through `scripts/locked.sh`: a
  lock shared by every session on this repository, so two test runs never share the machine. What runs locally:
  CONTRIBUTING.md.
- The `.git/hooks/commit-msg` hook stays local; it is never committed.
