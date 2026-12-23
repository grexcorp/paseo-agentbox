# Why it is built this way

[Guide](README.md) · [What is what](what-is-what.md) · [Which setup fits you](which-setup.md) · **Why it is built this
way**

Every protection costs something: comfort, speed, upkeep. These are the choices of this plugin, with their price, and
when something else fits better.

## Why boxes at all

An agent asks before it does something, until you are tired of saying yes. A box turns this around: inside, the agent
may do nearly everything, and the limit is the wall of the room, not your attention.

## Why containers without root

The boxes run with [Podman](https://podman.io) in *rootless* mode: neither Podman nor a box has root rights on your
computer. What runs in a box has no root rights in there either. If something breaks out through Podman, it lands as the
user Podman runs as, not as root. That is still you, which is why [an own user or an own machine for
Paseo](../hardening.md#an-own-user-or-an-own-vm-for-paseo) is a good idea.

## Why no virtual machine

<img alt="Containers share the kernel of the computer. Each microVM has a kernel of its own on top of a hypervisor." src="../images/kernel.svg">

The kernel is the core of the operating system. Containers share the computer's own; a virtual machine brings one of its
own. That is a stronger wall: a hole in the kernel can open a container, while out of a virtual machine it takes one
more step.

Agentbox shares the kernel on purpose:

- It then runs where virtualization is missing, such as in a rented server that is itself a virtual machine.
- There is no second operating system per project to start, to feed with memory and to keep up to date.
- The most valuable prey is not in the box: with Agent Vault the tokens of your services lie outside.

The price: whoever breaks out through the kernel has the computer. If that worries you, put Paseo with all its
boxes into [a virtual machine of its own](../hardening.md#an-own-vm-in-an-own-network). You then have both walls.

### Docker Sandboxes, side by side

[Docker Sandboxes](https://docs.docker.com/sandboxes/) (`sbx`) solves a related task with microVMs, very small virtual
machines. As of 23 December 2026, from Docker's own documentation:

| | Agentbox | Docker Sandboxes |
| --- | --- | --- |
| What it is | a plugin for Paseo: boxes, services, messages and accounts per project | a tool that runs an agent in a sandbox, on your computer or in Docker's cloud |
| Wall | a container; the kernel is shared | a microVM with [its own Linux kernel and Docker Engine](https://docs.docker.com/sandboxes/security/isolation/) |
| Tokens | stay outside with Agent Vault | stay outside too: [a proxy on the host adds them](https://docs.docker.com/sandboxes/credentials/injection/) |
| Containers inside | not possible | [yes, with a Docker Engine per sandbox](https://docs.docker.com/sandboxes/architecture/) |
| Runs on | Linux with rootless Podman; no virtualization needed | [macOS 14 or later on Apple silicon, Windows 11, Ubuntu 24.04 or later](https://docs.docker.com/sandboxes-cli/install/), with virtualization for local sandboxes |
| Sign-in | none for the plugin; an Infisical account for Agent Vault | [a Docker account](https://docs.docker.com/sandboxes-cli/install/) |
| Upkeep | one box image, built on your computer | [each sandbox has its own image cache and packages](https://docs.docker.com/sandboxes/architecture/), images are not shared |

**Docker Sandboxes fits better** when you want a kernel per agent, work on a Mac or on Windows, need to build and run
containers inside, or want sandboxes in the cloud.

**Agentbox fits better** when you work with Paseo and several projects that stay, on Linux or a rented server, and want
to set services, messages and accounts per project in one place.

## Why a proxy instead of tokens in the box

A token in a box is a copy you lose sight of: it can end up in a log, a commit or an answer, and works from anywhere
until somebody notices. A session works only at the proxy, only for the services of this project, and only for a while.
If one gets out, you revoke it and the token stays as it is.

Why Infisical Agent Vault and not a proxy of our own: keeping tokens is a job for a product that does only that. The
plugin never sees them ([Tokens stay in the Agent Vault proxy](../hardening.md#tokens-stay-in-the-agent-vault-proxy)).

**Tokens in the box fit better** when a service cannot be reached through the proxy, or when a token can do so little
that its loss would not matter. Nothing stops you from putting such a one into a box yourself.

## Why messages are off and each route is allowed by hand

A message from another project is text that somebody else wrote, perhaps after reading a web page that wants something
from your agent. So nothing flows until you allow a route, and each direction is a route of its own.

Paseo has [tools of its own](../limits.md#boxes-what-paseo-runs-on-the-host) with which agents reach each other. They
are handier when all your projects trust one another. They know no boundary between projects, so they stay off here.

## Why box mode is a choice

Box mode closes more, but asks more of your computer and allows only two kinds of agents. On a computer that does
nothing but run Paseo, [an own user or an own machine](../hardening.md#an-own-user-or-an-own-vm-for-paseo) gets you far
with less effort. So the plugin offers it and does not insist.

## What nobody has checked yet

This plugin has had no independent security audit. What is known about its boundaries, also where they end, stands in
[Security](../security.md) and [Limits](../limits.md).
