# Agent Vault for Infisical

> Community plugin, not affiliated with or endorsed by Infisical or Paseo.
>
> **Note:** This plugin was developed with the help of AI coding agents, carefully and to the best of my
> knowledge. It has not had an independent review or security audit. Read the code and the
> [security notes](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md) before you rely on it.

A [Paseo](https://paseo.sh) plugin that gives coding agents short-lived
[Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) sessions,
chosen per project.

Agent Vault is a proxy that adds credentials to requests on their way out. An agent never holds a key; it
holds a *session*: a proxy address with a token. Without this plugin you create sessions by hand in the
Infisical dashboard and put them on the host. With it, you pick the access bundles (or single services) each
Paseo project may use, and every agent, terminal and setup command started in that project gets a fresh session
for exactly those services. Sessions are renewed in the background and revoked when the assignment changes, from
the workspace panel and when the plugin stops.

**Per-project separation is a security boundary only when agents run isolated**, in separate containers or as
separate users. On a shared user every agent can read the others' environment and the plugin's credential files;
the assignment then keeps projects tidy, nothing more. See [Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md).

## Set up

You need Paseo 0.21.0 or later with plugins switched on, and an Infisical Agent Vault project with a running
proxy and access bundles that hold the services you want to hand out.

1. Install *Agent Vault for Infisical* from the plugin store in Paseo, or run
   `paseo plugin install mygrexit/infisical-agent-vault` on the daemon host.
2. In Infisical, add a machine identity with Universal Auth to the Agent Vault project as **Member**, create a
   client secret and grant it the access bundles.
3. In Paseo, open *Settings → Plugins → Agent Vault* (the *Agent Vault* tab), enter the Infisical URL, project ID and proxy URL, save,
   then store the client ID and secret. The plugin tests the connection step by step.
4. Under *Projects*, switch on bundles or single services per project. The next agent or terminal started in
   that project gets them.

[Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md) has every click in Infisical and Paseo and what to do when the connection test fails.

## Claude accounts

If your agents reach Claude through a gateway that holds several Claude accounts, the plugin can also choose
the account each agent uses. On the *Claude accounts* tab you list the accounts, choose the active one (or one
per project) and see how much of each account's 5-hour and weekly limit is used (and a model's own limit, for
the models your agents use), checked every 10 minutes and also shown in Paseo's usage list. A failed check says what went wrong and what to do. The tab recommends the
account that lasts longest; *Automatic switching* (off by default) moves an agent that stopped at its limit to
an account with room for its model and lets it go on, and when every account is full, lets it go on once one has room again. The plugin holds no token and keeps only shares, reset times and account names.

[Claude accounts](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/claude-accounts.md) has
what the gateway must provide, every error and its next step, and what is not reliable.

![Settings, Overview tab: one tile each for sessions, Claude accounts and automatic switching](https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/screenshot-overview.png)

![Settings, Claude accounts tab: each account with its 5-hour and weekly limit, one at its limit](https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/screenshot-claude.png)

![Paseo's usage list with one card per Claude account](https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/screenshot-usage.png)

## Boxes

If each project runs in a box (a container named like the project's folder), the *Boxes* tab lists every
project with its box's state and one button for the next step: *Start*, *Stop*, or *Create Box* when the box is
missing. *More* shows the details (role, version, preview address, services, Claude account) and the rarer
actions, *Set Up Again* and *Delete Box*. It also changes a box's profile (*Standard* or one the box command offers)
and its memory (4, 6, 8 or 10 GB); either change sets the box up again: its files and chats stay, programs
installed inside it are removed. *New Box* makes a box for a folder still to come. Own groups sort the list into
sections, like folders, that can be folded away; they change only the list, never a box. A program the daemon's
environment names lists and manages the boxes
([Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#box-overview-optional) has the
contract); without one, the plugin lists its own rootless Podman boxes and builds their image from its own
Containerfile after asking
([Built-in boxes](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#built-in-boxes-no-box-command),
also which agents are tested in it). Built-in boxes are tested on Linux with rootless Podman only; other systems are
untested.

The tab opens with the checklist *Setup*: one line per check (Paseo can wrap starts, Podman, the box image, Infisical,
the proxy, Paseo's agent tools, the admin group, the Git identity), each with a light, one sentence and a link to its
topic of [Recommended hardening](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/hardening.md). While a
line that closes starts is red, no agent or terminal starts
([Setup checklist](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#setup-checklist)).

## Box mode

In box mode the Paseo daemon runs as the boxes' user, so it reads and saves a box's files (0600 ones too) and runs
nothing a box wrote; it needs no root. `box-mode/setup.sh on` moves a host into box mode in one call, as you, and
`~/.local/lib/paseo-box/box-mode/setup.sh off` (the copy `on` makes) brings the old daemon back with
`PASEO_HOME` as it was before `on`, and puts the one of box mode aside
([Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#box-mode-set-up-and-back)). The setup
checklist's line *Box mode* starts `on` from the app with *Set Up Box Mode…*, its arguments taken from the daemon's
unit
([Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#box-mode-set-up-from-the-app)). Your own
`paseo` in a terminal keeps working through a wrapper setup links ahead of Paseo's
([Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#in-your-terminal-in-box-mode)).

## Connections

The *Connections* tab shows on one page what each project uses: its box, its Claude account and its Agent Vault
services, and which projects may message each other. Four big numbers (projects, Claude accounts, services, routes)
also choose how the list is sorted: by project, by account, by service or by route; a search finds a project by its
title. *More* opens a project in place, and each of its lines jumps to the tab where that is changed. On a wide
screen, *List | Map* switches to a map: Claude accounts, projects and services in three columns with lines between
them; pressing one shows what belongs to it. Once this plugin sends the messages, *Change…* opens a project's sheet:
which projects it may message, its schedules set by agents, and the messages service it needs. Everything else is
changed in its own tab; the tab shows names only, never an address, a token or a path.

## Messages and scheduled runs

The plugin does three jobs. **Scheduled runs**: a run of a Paseo schedule
you switch on (or one set by an agent) that has nothing to say (its answer is `silent`) is archived (with its
workspace, when no other agent works there), and a run with news stays open and sends you one push, on the
*Scheduled runs* tab. **Messages between projects**: an agent asks an agent in another project for help and gets
replies, only between projects you allow; agents reach the plugin's listener through Agent Vault, set up on the
*Messages* tab, and a threads screen shows what runs. **Schedules set by agents**: an agent sets up a schedule for
its own project when you ask, within limits you set per project in the *Connections* tab. Messages and schedules set
by agents are off until you set them up. The plugin does these jobs from the start; *Turn Off* on the *Messages* tab
gives them up.

[Messages and scheduled runs](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/messages.md) has
each step and what agents can send; before you install, see its
[Limits](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/limits.md#messages-and-scheduled-runs).

## Documentation

- [Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md): installation, Infisical click paths, connection test messages, the box overview and actions
- [Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md): when the per-project separation holds, and what each part may do
- [Recommended hardening](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/hardening.md): what the plugin
  does on its own, what is simple to add (the host identity among it), and what a hardened host looks like
- [Reference](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/reference.md): what the plugin does, settings, the variables a launch gets, the files it
  keeps, sessions in Infisical
- [Claude accounts](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/claude-accounts.md): the
  gateway it needs, the usage checks, automatic switching and their limits
- [Messages and scheduled runs](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/messages.md):
  the three jobs, their tabs, what agents can send
- [Limits](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/limits.md): what Infisical, Paseo and
  the host do not allow, and what the plugin cannot do
- [CHANGELOG](CHANGELOG.md) and [CONTRIBUTING](CONTRIBUTING.md)

## Support

The plugin is provided as is, without support. Issues are for bugs only: add the report that *Copy Report* in the
checklist *Setup* (the *Boxes* tab) copies; it holds no keys, paths or host names. It is tested on Linux with
rootless Podman, and with Claude Code and Codex; other systems and other agents are untested.

## License

[MIT](LICENSE)
