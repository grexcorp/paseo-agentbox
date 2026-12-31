<p align="center">
  <img alt="The Agentbox logo" src="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/icon.png" width="160">
</p>

<h1 align="center">Agentbox</h1>

<p align="center">
  <b>A room of its own for every project your coding agents work on, and services without handing out the keys.</b><br>
  A plugin for <a href="https://paseo.sh">Paseo</a>.
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="https://github.com/grexcorp/paseo-agentbox/blob/main/docs/guide/README.md">Guide</a> ·
  <a href="https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md">Setup</a> ·
  <a href="https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md">Security</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/docs/images/screenshot-connections-dark.png">
  <img alt="The Connections page: the project project-a in the middle with its box and its Claude account, lines to the four services it can use and to the two projects it can message" src="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/screenshot-connections.png">
</picture>

Coding agents are most useful when they may do things: install packages, run code, push a branch, ask an API. On your
own computer that means they also reach your other projects, your files and your logins.

Agentbox puts each project into a box, a container of its own. And when an agent needs a service, it gets a short-lived
session instead of your token.

> **Early days:** This is a very young project, and 1.0.0 is its first release. Expect bugs and rough edges. If something
> breaks or is unclear, please [open an issue](https://github.com/grexcorp/paseo-agentbox/issues/new), every report helps.
> Found a security hole? Please [report it privately](https://github.com/grexcorp/paseo-agentbox/security/advisories/new), not in
> an issue.

> **Before you rely on it:** this plugin was developed with the help of AI coding agents, carefully and to the best of my
> knowledge. It has not had an independent review or security audit. Read the code and the
> [security notes](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md). It is a community plugin, not
> affiliated with or endorsed by Infisical or Paseo. It is also not affiliated with [Agentbox](https://agentbox.ac)
> ([savannahfeder/agentbox](https://github.com/savannahfeder/agentbox)), a separate project with the same name.

## What you get

| Part | What it does |
| --- | --- |
| **A box per project** | Each project's agents, terminals and setup commands run in a container of their own. An agent installs npm packages and tools there without changing your computer or another project. You upload, download, rename, move, compress and delete a box's files in Paseo. |
| **Services without tokens** | A proxy outside the box, [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview), adds the real token on the way out. You choose per project which services its agents may use. |
| **Messages between projects** | Off until you turn them on. An agent asks an agent of another project, only along routes you allow. |
| **Scheduled runs that tidy up** | For the schedules you switch on and those agents set up: a run with nothing new is archived, a run with news sends you a push. |
| **Several Claude accounts** | See how much of each account's limits is used, choose an account per project, and let agents move on when one is at its limit. Needs a gateway, a small server of yours that holds the logins. |
| **A queue of tasks** | Write down the tasks of a project once. Each gets a chat of its own as soon as there is room. Needs *box mode* and a gateway for Claude accounts. |
| **Clicks, not config files** | Boxes, services, accounts and routes are set by clicking in Paseo. The plugin needs no root. Only *box mode*, an optional step up that also shuts Paseo itself off from what your projects bring along, asks for more: the folders of your projects, worktrees and box homes handed to the boxes, two lines in Paseo's service and one command with `sudo`. |

You can start with boxes alone and add the rest when you need it:
[which setup fits you](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/guide/which-setup.md).

## How it works

<img alt="Three projects, each in its own box, send requests with a session to the Agent Vault proxy. The proxy adds the real token and passes them on to the services." src="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/docs/images/how-it-works.svg">

- **The boxes keep the projects apart, and the choice of services per project holds only as far as they do.** Without
  box mode an agent can leave something in its project that Paseo then runs on your computer, outside the box. Where an
  agent must not get out, use box mode
  ([Separation](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md#separation)).
- **Containers share your computer's kernel.** That is a choice, with its price: [why no virtual
  machine](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/guide/why.md).

## A look inside

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/docs/images/screenshot-boxes-dark.png">
  <img alt="The Boxes tab: five projects with their boxes, four running and one stopped, and the shared box" src="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/screenshot-boxes.png">
</picture>

<p align="center"><i>Boxes: one per project, started and stopped with a press.</i></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/docs/images/screenshot-vault-dark.png">
  <img alt="The Agent Vault tab: connected, and for each project the services its agents can use" src="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/screenshot-vault.png">
</picture>

<p align="center"><i>Agent Vault: which project may use which service.</i></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/docs/images/screenshot-claude-dark.png">
  <img alt="The Claude accounts tab: three accounts, each with the used share of its 5-hour and weekly limit" src="https://raw.githubusercontent.com/grexcorp/paseo-agentbox/main/assets/screenshot-claude.png">
</picture>

<p align="center"><i>Claude accounts: how much of each limit is used, and which project uses which account.</i></p>

## Get started

You need Paseo 0.23.0 or later with plugins switched on, Claude Code or Codex installed, and rootless Podman on Linux;
other systems are untested ([all
requirements](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#before-you-start-and-install)).
Then:

1. **Install** *Agentbox*: run this on the computer Paseo runs on, or take it from the plugin store in Paseo once it is
   listed there:

   ```bash
   paseo plugin install npm:paseo-agentbox
   ```

2. **Open** *Settings → Plugins → Agentbox* and the tab *Boxes*. Its *Setup* names what is still missing, one step at a
   time.
3. **Build the box image:** press *Build Image…* once, or set up box mode there. The build downloads a Node base system
   from Docker Hub, Git and other packages from Debian, and Claude Code and Codex from npm; it takes a few GB and some
   minutes. If you like, tick languages there: the boxes then also get the tools and language servers for TypeScript,
   Python, Go, Rust or C#, from the servers the dialog names. Nothing is downloaded before you confirm; later versions of
   the plugin build their image without asking again.
4. **Turn off Paseo's agent tools:** press *Turn Off…* in that *Setup*. They use one token for all agents
   and know no project boundary, so nothing starts while they are on.
5. **Press** *Create Box* next to a project, or just start an agent there: the first start creates the box. The
   project's files then belong to the box: you no longer write them yourself, and files only their owner may read, such
   as an `.env`, are closed to you. *Take Project Back…* makes them yours again ([how to take a project
   back](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#take-a-project-back)).
6. **Sign in once per box:** open a terminal of the project in Paseo, it runs in the box, and sign in to Claude Code or
   Codex ([how](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#sign-in-in-a-box)). From
   then on you work as always.

You used *Agent Vault for Infisical* before? [Coming from the old
plugin](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#coming-from-the-old-plugin).

Exact versions, Infisical and everything after the first box:
[Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md).

## Read on

| You want to | Read |
| --- | --- |
| understand the parts, with pictures | [Guide](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/guide/README.md) |
| install, connect, set up boxes and box mode | [Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md) |
| know what separates projects, and what does not | [Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md), [Limits](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/limits.md) |
| make your computer harder to break into | [Recommended hardening](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/hardening.md) |
| look up a setting, a file or a screen | [Reference](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/reference.md) |
| let projects message each other, or run on a schedule | [Messages and scheduled runs](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/messages.md) |
| use several Claude accounts | [Claude accounts](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/claude-accounts.md) |
| see what changed, or work on the plugin | [Changelog](https://github.com/grexcorp/paseo-agentbox/blob/main/CHANGELOG.md), [Contributing](https://github.com/grexcorp/paseo-agentbox/blob/main/CONTRIBUTING.md) |

The plugin comes as it is; issues are for bugs
([Support](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#support)). License:
[MITNC-1.0](https://github.com/grexcorp/paseo-agentbox/blob/main/LICENSE), which has terms like MIT's for
everyone except Anthropic: the source is open to read, but it is not an open source license as the OSI defines it.
