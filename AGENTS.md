# paseo-agent-vault

Paseo plugin "Agent Vault for Infisical": runtime id `agent-vault`, npm package `paseo-infisical-agent-vault`,
store id `mygrexit/infisical-agent-vault`.

## Read first

- [CONTRIBUTING.md](CONTRIBUTING.md): the commands (top of the file), upstream watch, releasing, and the table of
  known bug classes; read it before every bug fix.
- [docs/invariants.md](docs/invariants.md): each invariant with its test; random tests with other seeds.
- [docs/review.md](docs/review.md): the outside-review prompt and which findings are fixed before a release.
- [docs/infisical-api.md](docs/infisical-api.md) and README "Limits": the Infisical behavior the plugin relies on.

## Exceptions and pitfalls

- The smoke test is not part of done: `npm run smoke` calls the real Infisical with credentials from the owner's
  config folder. Run it only when the owner asks.
- A PR that changes what the plugin uses from Paseo or Infisical (API calls, hooks, CLI calls, settings, security
  assumptions, facts in `docs/`) updates the upstream watch in the same PR (CONTRIBUTING.md, "Upstream watch").
- Publishing runs only through the tag workflow (CONTRIBUTING.md, "Releasing"); `npm login` and `npm publish` are
  never run in the agent's box.
- Pull request texts speak about the change, never to the owner.
