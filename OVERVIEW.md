Agentbox gives every project on your computer a container of its own, its box. The project's agents, terminals and setup
commands run in there. When an agent needs a service, such as Git hosting or an API, it gets a short-lived session
instead of your token. Both are set per project, by clicking in Paseo's settings.

## What it does

- **A box per project.** An agent installs npm packages and tools there without changing your computer or another
  project.
- **Services without tokens in the box.** With [Infisical Agent
  Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview), a proxy outside the box adds the real
  token to a request on its way out. You choose which services a project may use.
- **Messages between projects.** Off until you turn them on. An agent asks an agent of another project, only along the
  routes you allow.
- **Scheduled runs.** For the schedules you switch on and those agents set up, a run with nothing new is archived and a
  run with news sends you a push. With messages on, agents can set schedules for their own project, within your limits.
- **Several Claude accounts.** See how much of each account's limits is used, choose an account per project, and let an
  agent move on when one is at its limit.
- **A queue of tasks.** Each task you write down for a project gets a chat of its own as soon as there is room. It needs
  box mode and a gateway for Claude accounts.


The boxes work alone. Everything else is optional and can be added later.

## How it works

The boxes are containers of rootless [Podman](https://podman.io): neither Podman nor a box has root rights on your
computer. While the plugin runs, it puts each start of an agent, terminal or setup command into the project's box, and
refuses it when that is not possible. While the plugin is turned off, Paseo starts agents on your computer as before.
Not so in box mode: an agent then starts at most in a shared box without your projects, and terminals, the setup
commands of worktrees and port scripts are refused.

With Agent Vault connected, each start gets the proxy's address and a session for exactly the services of its project.
Sessions are renewed while they are in use, and revoked when you take away a service they hold.

*Box mode* is an optional step up. Without it an agent can leave something in its project, such as a program in its Git
configuration, that Paseo then runs on your computer, outside the box. With it such a program is refused or runs only in
a box, and the boxes no longer reach your computer's own network addresses. For that it changes files of Paseo itself
(*What box mode changes in Paseo* below).

[The guide](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/guide/README.md) explains the parts with pictures
and says which of them fit you.

## Setup

You need Paseo 0.23.0 or later, Claude Code or Codex installed, and rootless Podman 4.2.0 or later on Linux; other
systems are untested. Without Podman no agent, terminal or command starts.

1. Open *Settings → Plugins → Agentbox* and the tab *Boxes*. Its *Setup* names what is still missing.
2. Press *Build Image…* once, or set up box mode there. Nothing is downloaded before you confirm.
3. Turn off Paseo's agent tools with *Turn Off…* there. They know no boundary between projects, so
   nothing starts while they are on.
4. Press *Create Box* next to a project, or start an agent there: the first start creates the box. Sign in to Claude
   Code or Codex once per box, in a terminal of the project.

The image build downloads a Node base system from Docker Hub, Git and other packages from Debian's servers, and Claude
Code and Codex from the npm registry. It takes a few GB and usually 1 to 20 minutes.

*Languages* (none unless you tick one, in the same dialog or later in the *Boxes* tab) give the boxes the tools and
language servers for TypeScript and JavaScript, Python, Go, Rust or C#. For those you tick, each image build also downloads
from Debian, npm, Google's Go servers, `static.rust-lang.org`, Microsoft's .NET server and `nuget.org`, and from GitHub the
[LSP Enforcement Kit](https://github.com/nesaminua/claude-code-lsp-enforcement-kit), whose hooks have Claude Code ask the
language server before it searches the text. In a box, Claude Code then loads its language plugins from GitHub. The dialog
names the servers of each choice; they are listed in
[Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md#box-languages) too.

Your confirmation is saved: from then on the plugin builds a missing image by itself, also a later version's, from the
same sources. Without it the plugin builds nothing by itself, also when an image is there already. After the
confirmation the plugin also asks the npm registry (`registry.npmjs.org`) at most once a day, and before each build,
which version of Claude Code and Codex is the newest, so the tab can say *Update available*. It sends only the names of
the two packages.

*Update boxes automatically* in the *Boxes* tab, off by default, downloads and builds a new image every week and updates
your boxes from it.

For services you also need an Infisical Agent Vault project with a running proxy; for several Claude accounts, a gateway
of your own that holds their logins. Every step:
[Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md).

## What box mode changes in Paseo

Box mode runs only a patched Paseo. Its setup, which you start in the *Boxes* tab or in a terminal, edits six files of
the installed `@getpaseo/server`, on your computer only: terminals, the setup and teardown commands of worktrees and
port scripts then start only when a plugin puts them into a box, and are refused otherwise. Paseo's terminal worker then
runs only from a copy the boxes can't change. Without box mode Paseo's files stay as they are.

- The patch ships with the plugin as readable code
  ([`apply-patch.mjs`](https://github.com/grexcorp/paseo-agentbox/blob/main/box-mode/apply-patch.mjs)). It writes
  nothing when it doesn't fit the installed Paseo exactly, and box mode starts no Paseo without it.
- The setup keeps the files as they were, and `setup.sh off` puts them back. Once Paseo was updated they no longer fit:
  `off` then changes nothing and asks you to install Paseo anew first.

## Updates from npm

The plugin never updates itself or Paseo on its own. These actions load them from npm:

- **The plugin's update in Paseo** loads the new `paseo-agentbox`. It changes none of box mode's files on your computer.
- **`setup.sh update`**, box mode's update in a terminal, loads `paseo-agentbox` from npm, replaces box mode's files on
  your computer and has Paseo's CLI update the plugin, which loads it once more. When the new version has another patch
  and the saved files don't fit the installed Paseo, it also loads that same version of `@getpaseo/cli` with its
  packages and patches it.
- **Paseo's own update button** goes, in box mode, to a small updater the setup installs, as Paseo can't change its own
  files there. It loads the new `@getpaseo/cli` with its packages from npm, whose install scripts run as you, patches it
  and only then puts it in place of the old one. When the patch doesn't fit, nothing changes. Without box mode the
  button is Paseo's alone.

What is loaded for the box image, and when, stands under *Setup* above.

## Access and data

- **On your computer.** The plugin runs as the user Paseo runs as, starts Podman, and reads Paseo's list of projects.
  When it creates a project's box, it gives the project's files to the box's user: you no longer write them yourself,
  and files only their owner may read are closed to you ([how to take a project
  back](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#take-a-project-back)). *Files* in the *Boxes*
  tab, and the *Box files* tab of a workspace, show, upload, download, rename, move, compress and delete files of a running
  box, from inside that box.
- **What it keeps.** Settings lie in Paseo; the Infisical client ID and secret and the plugin's records lie in its own
  data folder, readable only by that user. The boxes' homes, with logins and chats, lie there too, in box mode in a
  folder you name. A box's snapshots, when you take or turn them on, are copies of its project folder and chats in a Podman
  volume of that user ([every
  file](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/reference.md#files-the-plugin-keeps)).
- **Where data goes.** To Infisical, when you connect it: the login of the machine identity, and sessions, whose names
  can hold the project's name. Your proxy is asked for its certificate, and your Claude gateway, when you use one, gets
  a very small test question per account. A push goes the way of all of Paseo's pushes and names the project. There is
  no usage reporting. What an agent sends to its model or to a service is between the agent and that service.

## Limits

- Containers share your computer's kernel. Whoever breaks out through a hole in it has the computer.
- A session keeps a token from being taken, not from being used wrongly. Give the token itself few rights.
- The login of Claude or Codex lies in the box, unless Claude runs through a gateway.
- Without box mode an agent can get past its box through what Paseo runs in the project's folder ([what that
  is](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/limits.md#boxes-what-paseo-runs-on-the-host)).
- A box can't list the files attached in Paseo for other projects, but it can read one whose path it knows.
- The choice of services per project is a boundary only because the boxes keep the agents apart
  ([Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md#separation)).

**Early days:** this is a very young project, and 1.0.0 is its first release. Expect bugs and rough edges, and please
[open an issue](https://github.com/grexcorp/paseo-agentbox/issues/new) if something breaks or is unclear.
Please [report a security hole privately](https://github.com/grexcorp/paseo-agentbox/security/advisories/new), not in an issue.

This plugin was developed with the help of AI coding agents and has had no independent review or security audit. It is a
community plugin, not affiliated with or endorsed by Infisical or Paseo. It is also not affiliated with
[Agentbox](https://agentbox.ac) ([savannahfeder/agentbox](https://github.com/savannahfeder/agentbox)), a separate project
with the same name.
