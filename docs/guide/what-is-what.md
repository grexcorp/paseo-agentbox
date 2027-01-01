# What is what

[Guide](README.md) · **What is what** · [Which setup fits you](which-setup.md) · [Why it is built this way](why.md)

Think of a workshop with several clients. Every client's work has a room of its own, a porter keeps the keys, and notes
between the rooms go only where you allow it.

| Part | In the workshop | What it really is |
| --- | --- | --- |
| Paseo | the reception | the app you start and follow your agents in |
| Agentbox | the house rules | this plugin: it gives each project its room and its rights |
| Box | a room per client | a container per project |
| Agent Vault | the porter with the keys | a proxy that adds the real token to a request |
| Bundle | a key ring | a named group of services in Agent Vault |
| Box mode | a reception that takes no orders from the rooms | nothing an agent leaves in a project runs as you |
| Messages | internal mail | notes from an agent to an agent of another project |
| Claude accounts | several prepaid cards | several subscriptions, one chosen per agent |
| Queue | a list of jobs by the door | tasks for one project, each given a chat of its own once there is room |

## Paseo and Agentbox

[Paseo](https://paseo.sh) runs coding agents such as Claude Code and Codex on your computer or server, and you follow
them in its app. Agentbox is a plugin inside Paseo. It decides where an agent runs and what it can use; you go on
working in Paseo as before.

## Box

<img alt="Without boxes all agents share one room with your files and keys. With boxes each project has a room of its own." src="../images/a-box.svg">

A box is a container: a closed room with its own files, its own programs and its own network. The agents, the terminals
and the setup commands of a project run in its box. An agent can install npm packages or break a tool in there, and your
computer and the other projects stay as they are. It has no root rights there; system packages come from [a build file
of your own](../setup.md#built-in-boxes-own-containerfile-and-agent-rules), a Containerfile.

All boxes are furnished from one *box image*, which is built on your computer, and again for each new version of the
plugin. What an agent finds in its box: the project, a home of its own for logins and chats, the tools of the box image
([with those of the languages you tick](../setup.md#box-languages)), and the files you attach in Paseo. Your own home is not in there. A
start that belongs to no project uses the *shared box*, which holds none of your projects.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/screenshot-boxes-dark.png">
  <img alt="The Boxes tab: five projects with their boxes, four running and one stopped, and the shared box" src="../../assets/screenshot-boxes.png">
</picture>

More: [Boxes](../setup.md#boxes), [what still runs outside](../limits.md#boxes-what-paseo-runs-on-the-host).

## Agent Vault

<img alt="The agent asks with a session, the proxy checks it and adds the real token, the service answers." src="../images/a-request.svg">

An agent that pushes a branch or asks an API needs a token. A token that lies in the box can be read there, by the agent
and by everything it installs. So it does not lie there.

[Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview) is a product of its own:
Infisical keeps the tokens, and a proxy that you run outside the boxes adds them to the requests. The agent gets a
**session**, a pass that ends by itself and is good only at the proxy. Agentbox fetches the session, hands it to the
project's agents, renews it, and has it revoked when you take away a service it holds.

What stays true: within its session an agent can **use** a service, with all that the token behind it allows. A session
keeps the token from being taken away, not from being used wrongly. So give the token itself only the rights it needs.

More: [In Infisical and Paseo](../setup.md#in-infisical-and-paseo), [Sessions](../reference.md#sessions-in-infisical).

## Bundle

A bundle is a named group of services in Agent Vault, such as *dev* with Git hosting, the package registry and the error
tracker. You make bundles in Infisical and switch them on per project in Agentbox. Single services work too.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/screenshot-vault-dark.png">
  <img alt="The Agent Vault tab: connected, and for each project the services its agents can use" src="../../assets/screenshot-vault.png">
</picture>

## Box mode

<img alt="Without box mode Paseo runs as you, and what an agent leaves in a project can run outside its box. With box mode Paseo runs as the boxes' user, what an agent leaves runs fenced off, and a network guard closes this computer's network addresses to the boxes." src="../images/box-mode.svg">

The agents sit in boxes, but Paseo itself does not. It runs Git in the project's folder and starts helpers and scripts
the project names, all as you. Since an agent can write such a script, that is a way around the box. Box mode closes it:
Paseo runs under the same restricted account as the boxes, and what a project brings along is refused, runs fenced off
or runs in a box. In addition, a network guard keeps the boxes away from the network addresses of this computer.

Box mode does not lock up Paseo itself: Paseo still starts the boxes through your Podman, and
[that is a lot of power](../security.md#box-mode-podman-socket).

More: [Box mode in Recommended hardening](../hardening.md#simple-box-mode),
[the boundary between Paseo and the boxes](../security.md#box-mode-the-boundary-between-daemon-and-boxes).

## Messages

<img alt="inbox-helper may write to mail-sender, which asks you before it sends. A project without a route cannot write at all." src="../images/messages.svg">

Rooms with closed doors have a drawback: an agent cannot ask the agent next door. Messages give that back, along
**routes** you allow, one direction at a time. A message carries its sender, reaches the other agent marked as data and
not as an order from you, and the number of replies is limited.

An example: *inbox-helper* reads mail and writes drafts, but has no right to send. It passes a draft to *mail-sender*,
which may send and which you set up to ask you first.

A **scheduled run** is the other half: an agent that looks at something regularly. Switch on *Tidy up* for it: when it
finds nothing, its chat is put away; when it does, you get a push.

More: [Messages and scheduled runs](../messages.md).

## Connections

The page *Connections*, in Paseo's sidebar, shows it all together: which box a project has, which account it uses, which
services it can reach and which projects it can write to.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/screenshot-connections-dark.png">
  <img alt="The Connections page: the project project-a in the middle with its box and its Claude account, lines to the four services it can use and to the two projects it can message" src="../../assets/screenshot-connections.png">
</picture>

More: [The Connections page](../reference.md#the-connections-page).

## Claude accounts

If you have more than one Claude subscription, Agentbox shows how much of each account's limits is used, lets you choose
the account per project, and can move an agent on when its account is at the limit. The logins lie in a **gateway** that
you run yourself; the plugin holds none of them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/screenshot-claude-dark.png">
  <img alt="The Claude accounts tab: three accounts, each with the used share of its 5-hour and weekly limit" src="../../assets/screenshot-claude.png">
</picture>

More: [Claude accounts](../claude-accounts.md).

## Queue

Ten tasks started at once share one account and one computer's memory, and some stop halfway. With the *Queue* you write
them down once: each gets a chat of its own, in the order you gave them, as soon as there is room. When a chat is done
you look at its work and press *Merged* or *Done*; only then does the task that waited for it start. It is off until you
turn it on. It needs box mode and a gateway for [Claude accounts](#claude-accounts), and starts Claude chats only. You
choose the project, the model and the mode its chats run in.

More: [The Queue tab](../reference.md#the-queue-tab).

Next: [Which setup fits you](which-setup.md)
