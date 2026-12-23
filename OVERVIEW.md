Agentbox gives every project on your computer a container of its own, its box. The project's agents, terminals and setup
commands run in there. When an agent needs a service, such as Git hosting or an API, it gets a short-lived session
instead of your token. Both are set per project, by clicking in Paseo's settings.

## What it does

- **A box per project.** An agent installs and changes what it needs without touching your computer or another project.
- **Services without tokens in the box.** With [Infisical Agent
  Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview), a proxy outside the box adds the real
  token to a request on its way out. You choose which services a project may use.
- **Messages between projects.** Off until you turn them on. An agent asks an agent of another project, only along the
  routes you allow.
- **Scheduled runs.** A run with nothing new is archived, a run with news sends you a push. Agents can set schedules for
  their own project, within your limits.
- **Several Claude accounts.** See how much of each account's limits is used, choose an account per project, and let an
  agent move on when one is at its limit.

The boxes work alone. Everything else is optional and can be added later.

## How it works

The boxes are containers of rootless [Podman](https://podman.io): neither Podman nor a box has root rights on your
computer. The plugin puts each start of an agent, terminal or setup command into the project's box, and refuses it when
that is not possible, rather than running it outside.

With Agent Vault connected, each start gets the proxy's address and a session for exactly the services of its project.
Sessions are renewed while they are in use, and revoked when you change what the project may use.

*Box mode* is an optional step up on Linux: what a project brings along, such as a port script or a program in its Git
configuration, then runs only in a box too, and the boxes no longer reach your computer's own network addresses.

[The guide](https://github.com/grexcorp/paseo-agentbox/blob/b190-docs-guide/docs/guide/README.md) explains the parts with pictures
and says which of them fit you.

## Setup

You need Paseo 0.21.0 or later and rootless Podman 4.2.0 or later on Linux; other systems are untested. Without Podman
no agent, terminal or command starts.

1. Open *Settings → Plugins → Agentbox* and the tab *Boxes*. Its *Setup* names what is still missing.
2. Press *Build Image…* once, or set up box mode there. Nothing is downloaded before you confirm.
3. Press *Create Box* next to a project, then start an agent as always. It signs in in its box once.

What the image build downloads: a Node base system from Docker Hub, Git and other packages from Debian's servers, and
Claude Code and Codex from the npm registry. It takes a few GB and usually 10 to 20 minutes. The image of a later
version of the plugin is built from the same sources without asking again.

For services you also need an Infisical Agent Vault project with a running proxy; for several Claude accounts, a gateway
of your own that holds their logins. Every step:
[Setup](https://github.com/grexcorp/paseo-agentbox/blob/b190-docs-guide/docs/setup.md).

## Access and data

- **On your computer.** The plugin runs as the user Paseo runs as, starts Podman, and reads Paseo's list of projects.
  When it creates a project's box, it gives the project's files to the box's user: you no longer write them yourself,
  and files only their owner may read are closed to you.
- **What it keeps.** Settings lie in Paseo; the Infisical client ID and secret and the plugin's records lie in its own
  data folder, readable only by that user. The boxes' homes, with logins and chats, lie there too, in box mode in a
  folder you name ([every
  file](https://github.com/grexcorp/paseo-agentbox/blob/b190-docs-guide/docs/reference.md#files-the-plugin-keeps)).
- **Where data goes.** To Infisical, when you connect it: the login of the machine identity, and sessions, whose names
  can hold the project's name. To your proxy and, when you use one, your Claude gateway: checks of theirs. There is no
  usage reporting. What an agent sends to its model or to a service is between the agent and that service.

## Limits

- Containers share your computer's kernel. Whoever breaks out through a hole in it has the computer.
- A session keeps a token from being taken, not from being used wrongly. Give the token itself few rights.
- The login of Claude or Codex lies in the box, unless Claude runs through a gateway.
- Without box mode some of Paseo's own helpers and a project's port scripts can run outside the boxes
  ([which ones](https://github.com/grexcorp/paseo-agentbox/blob/b190-docs-guide/docs/limits.md#boxes-what-paseo-runs-on-the-host)).
- The choice of services per project is a boundary only because the boxes keep the agents apart
  ([Security](https://github.com/grexcorp/paseo-agentbox/blob/b190-docs-guide/docs/security.md#separation)).

This plugin was developed with the help of AI coding agents and has had no independent review or security audit. It is a
community plugin, not affiliated with or endorsed by Infisical or Paseo.
