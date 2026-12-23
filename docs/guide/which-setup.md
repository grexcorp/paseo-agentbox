# Which setup fits you

[Guide](README.md) · [What is what](what-is-what.md) · **Which setup fits you** · [Why it is built this way](why.md)

Boxes are the base: without rootless Podman nothing starts. Everything else is added on top, in any order that suits
you, with one exception: messages need Agent Vault.

| You want | Take | Extra work |
| --- | --- | --- |
| agents that leave your other projects and files alone | [Boxes](#only-boxes) | little |
| agents that use services without holding your tokens | [Boxes and Agent Vault](#boxes-and-agent-vault) | an Infisical project and a proxy |
| the same on a computer you also use yourself, or that is always on | [and box mode](#with-box-mode) | one command with `sudo`; Claude and Codex only |
| projects that ask each other | [and messages](#with-messages) | a protected path from the proxy to Paseo's computer |
| to use several Claude subscriptions | [and accounts](#with-several-claude-accounts) | a gateway of your own |

[Scheduled runs that tidy up](../messages.md#scheduled-runs) need nothing besides Paseo and work with each of them.

## Only boxes

**For whom:** you try it out, or your agents mostly write and test code.

**What you get:** each project's agents, terminals and setup commands run in a container of their own. They do not see
your home, your keys or the other projects.

**What you set up:** Podman, then once *Build Image…*, then *Create Box* per project ([Boxes](../setup.md#boxes)). The
build says what it downloads from where and starts only when you confirm; later versions of the plugin build their image
without asking again. In each box the agent signs in once.

**What it does not protect:**

- That login, and every token you put into a box yourself, lies in the box. The agent can read it.
- A box reaches the internet and your network, also this computer's own network addresses
  ([who reaches what](../security.md#box-mode-the-boundary-between-daemon-and-boxes)).
- Paseo itself runs as you, and some of its helpers run outside the boxes
  ([which ones](../limits.md#boxes-what-paseo-runs-on-the-host)).
- An agent can still damage its own project. Keep it in Git, with a copy elsewhere.

## Boxes and Agent Vault

**For whom:** your agents push, open issues, ask APIs, read mail. This matters most for tokens that can write.

**What you get in addition:** the services work, and no token of theirs lies in a box. You choose per project what it
may use, and see it in one place.

**What you set up:** an Agent Vault project at Infisical with your services in bundles, a running proxy, and the
connection in Agentbox ([In Infisical and Paseo](../setup.md#in-infisical-and-paseo)).

**What it does not protect:**

- An agent can use a service wrongly, within what the token behind it allows. Give that token few rights.
- The login of Claude or Codex itself stays in the box, unless Claude runs [through a
  gateway](#with-several-claude-accounts).
- Without boxes, or a user of its own per project, the choice per project is no boundary
  ([Separation](../security.md#separation)).

## With box mode

**For whom:** Paseo runs on a computer you also use yourself, or on one that is always on and matters to you.

**What you get in addition:** what a project names, such as a port script or a program in its Git configuration, no
longer runs as you outside a box, and the boxes do not reach the network addresses of this computer.

**What you set up:** *Set Up Box Mode…* in the *Boxes* tab when your computer has all it needs, then one command with
`sudo` for the network guard ([Box mode: set up from the app](../setup.md#box-mode-set-up-from-the-app)).

**What it costs:**

- Only Claude and Codex run in it, and it needs a recent Linux
  ([what the kernel must offer](../limits.md#box-mode-what-the-kernel-must-offer)).
- The boxes lose services on this computer's own network addresses too. Run the Agent Vault proxy or a gateway on
  another machine ([what the network guard costs](../limits.md#box-mode-what-the-network-guard-costs)).
- The way back does not keep everything ([Box mode: set up and back](../setup.md#box-mode-set-up-and-back)).

**What it does not protect:**

- Paseo still has your rights through Podman, since it starts the boxes. So whoever can sign in to Paseo, or takes it
  over, can do what you can ([Podman socket](../security.md#box-mode-podman-socket)).
- All boxes share one user and one kernel. Whoever breaks out of a box through a hole in the kernel has the computer.
  For more, give Paseo [a machine of its own](../hardening.md#an-own-vm-in-an-own-network).

## With messages

**For whom:** your projects depend on each other, and today you carry the questions back and forth. Or you want to
split a job: one project reads, another may act.

**What you get in addition:** agents ask agents of other projects, only along the routes you allow on the *Connections*
page. You can also let an agent set up scheduled runs for its own project.

**What you set up:** a service in Agent Vault that leads to the plugin's listener, and a protected path between the two
([Set it up](../messages.md#set-it-up)). With box mode the proxy is on another machine, so the path is an encrypted
tunnel ([The path to the listener](../messages.md#the-path-to-the-listener)).

**What it does not protect:** a message is marked as data, but a model reads it, and a cleverly written text can still
mislead it. So give the receiving project only the rights you would want such a text to have, and let it ask you before
it acts.

## With several Claude accounts

**For whom:** you have more than one Claude subscription, for example one for work and one of your own.

**What you get in addition:** the used share of each account's limits, an account per project, and on request agents
that move on by themselves when an account is at its limit. No Claude login has to lie in a box.

**What you set up:** a gateway of your own that holds the logins and gives each account an address
([What the gateway provides](../claude-accounts.md#what-the-gateway-provides)). Agentbox does not bring one.

**What it does not protect:** the account is a choice, not a boundary. Whoever reaches the gateway reaches every account
on it ([Security](../security.md#claude-accounts)). Whether your subscription allows this use is between you and
Anthropic.

Next: [Why it is built this way](why.md)
