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
- Run heavy local commands (a test file, the typecheck, `npm run setup`, the build check, `npm run check`) through
  `scripts/locked.sh`: a lock shared by every session on this repository, so two test runs never share the machine.
  What runs locally: CONTRIBUTING.md.
- The `.git/hooks/commit-msg` hook stays local; it is never committed.
- The root holds more than the usual files: `paseo-plugin.json`, `index.client.tsx`, `index.server.ts` and
  `OVERVIEW.md` because Paseo's plugin format wants them there (`OVERVIEW.md` beside `paseo-plugin.json` is the
  registry page), and `CHANGELOG.md` where releases and readers expect it.
- Tests live in `test/`, the folder Node's test runner looks in by default, not `tests/`.
- `npm run check` runs everything CI runs except the stress job, which stays out on purpose: its repeats and random
  seeds look for rare failures and take long (CONTRIBUTING.md, top).
- No `GLOSSARY.md` and no `docs/adr/`: terms and decisions with their reason stand in the doc of their topic.

## Agent skills

### Issue tracker

Specs and tickets are local markdown files under `.scratch/` (gitignored, the repo is public). See
[docs/agents/issue-tracker.md](docs/agents/issue-tracker.md).

### Triage labels

The five default role strings, written as a `Status:` line in each ticket file. See
[docs/agents/triage-labels.md](docs/agents/triage-labels.md).

### Domain docs

Single context, without `GLOSSARY.md` or `docs/adr/`: terms and decisions stand in the doc of their topic. See
[docs/agents/domain.md](docs/agents/domain.md).
