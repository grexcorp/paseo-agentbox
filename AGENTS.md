# paseo-agent-vault

Paseo plugin "Agent Vault for Infisical".

## Read first

- [CONTRIBUTING.md](CONTRIBUTING.md): the commands (top of the file), upstream watch, releasing, and the known bug
  classes (a section per class). Before a bug fix, `grep -n '^### ' CONTRIBUTING.md` lists the classes; read the one
  that matches.
- [docs/invariants.md](docs/invariants.md): each invariant with its test; random tests with other seeds.
- [docs/review.md](docs/review.md): before a release, the outside-review prompt with its counter-check and which
  findings are fixed.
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
- The extra files in the root (`paseo-plugin.json`, `index.client.tsx`, `index.server.ts`, `OVERVIEW.md`) stay
  there: Paseo's plugin format wants them there.
- Tests live in `test/`, the folder Node's test runner looks in by default, not `tests/`.
- Review leftovers are not parked: what a review does not fix (smells, style, maybes) is named once in the final
  message and written nowhere, an exception to the global rule that sends it to `.scratch/parked.md`. An open point
  that needs a decision becomes a backlog ticket ([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)).
  `.scratch/parked.md` takes only what the owner asks to park. Weights of findings: [docs/review.md](docs/review.md).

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
