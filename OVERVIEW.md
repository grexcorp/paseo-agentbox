Gives every project a box of its own: its agents, terminals and setup commands start in a container of rootless Podman,
which the host has to have (4.2.0 or later; without it nothing starts).

Into the box go short-lived Infisical Agent Vault sessions, chosen per project.
Agent Vault is a proxy that adds credentials on the way out, so agents get a proxy address with a session
token and never a key.

In the plugin settings, or in a workspace's Agent Vault panel, you switch on the access bundles each project
may use, or pick single services from them. At every launch the plugin fetches or reuses a session for exactly
those services and passes it as `AGENT_VAULT_PROXY`,
`INFISICAL_AGENT_VAULT_URL` and `AGENT_VAULT_CA_FILE`, plus Git settings for the addresses you configure.
Sessions are renewed after half their lifetime and revoked when the assignment changes, from the panel, when
the plugin stops and, for leftovers of a killed daemon, at start.
*Also set as general proxy* (off by default) additionally sets `HTTPS_PROXY`, `HTTP_PROXY` and their
lowercase forms, and with a CA also `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `GIT_SSL_CAINFO`, so all
traffic of the launch goes through the proxy. Leave it off unless the proxy lets all traffic through; a proxy
that only passes service hosts would also cut agents off from their model.

Setup: an Infisical machine identity with Universal Auth, added to the Agent Vault project with the role
Member and the wanted access bundles granted to it. Enter its client ID and secret in the plugin settings
(stored as files only the daemon user can read, never in the settings) or name files you manage. *Connect*
tests login, project, services and proxy, and saves only when all of them work. The proxy CA is fetched from the proxy
unless you set a path.

Per-project separation is a security boundary only when agents run isolated, as in the plugin's boxes. Otherwise agents
can read each other's environment. What still runs on the host, and what box mode closes:
[Limits](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/limits.md#boxes-what-paseo-runs-on-the-host).
Requires Paseo 0.21.0 or later.

Optionally it also chooses the Claude account each agent uses, when agents reach Claude through a gateway
that holds several accounts: it sets `CLAUDE_GATEWAY_ACCOUNT` at every open, shows each account's 5-hour and
weekly limits on its own tab and in Paseo's usage list, recommends the account that lasts longest and, when
switched on, moves an agent that stopped at its limit to another account, or lets it go on once an account has
room again. It holds no token.

It also tidies up scheduled runs and carries messages: a scheduled run with nothing to say is archived with its
workspace and one with news sends a push; agents in projects you allow message each other through a listener they
reach through Agent Vault; and agents set schedules for their own project within your limits.

Agents, terminals and commands run in boxes: rootless Podman containers, one per project, from an image the plugin
builds on your computer. The build downloads software: a Node base system from Docker Hub, Git and small tools from
Debian, and Claude Code and Codex from npm. The plugin asks before the first build, in the dialog of *Build Image* or of
*Set Up Box Mode*, and starts no agent until you agree. From then on it builds the image by itself whenever it is
missing, also a new version's after an update.

Community plugin, not affiliated with or endorsed by Infisical.
