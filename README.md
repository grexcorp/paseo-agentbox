# Agentbox

> Community plugin, not affiliated with or endorsed by Infisical or Paseo.
>
> **Note:** This plugin was developed with the help of AI coding agents, carefully and to the best of my
> knowledge. It has not had an independent review or security audit. Read the code and the
> [security notes](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md) before you rely on it.

A [Paseo](https://paseo.sh) plugin that gives every project its own box for its coding agents, and lets the agents
use services without ever holding a token.

## The idea

- **One box per project.** Each project runs in its own container, with its own file system and its own network
  namespace. An agent can install what it needs without changing the host or another project. Unless each project runs
  in its own box or as its own user, agents of different projects can read each other, and the per-project assignment
  is no boundary
  ([Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md#separation)).
- **No real tokens in a box.** An egress proxy,
  [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview), adds them to
  requests on their way out. An agent only gets a short-lived session for the services its project may use, and the
  session can be revoked per project. This matters most for tokens that can write.
- **Rootless Podman, not a microVM.** No KVM needed, a fast start, and nothing extra to maintain. The shared kernel is
  accepted on purpose, because no token lies in a box.
- **No root, few commands.** The plugin needs no root; only box mode asks once for a command with `sudo`, for its network
  guard. Boxes, services, accounts and routes are set up by clicking
  through Paseo's settings rather than on a command line, also by people without infrastructure of their own.
- **Messages between agents are off by default.** They travel only along routes you allow, each message carries the
  sender's badge, arrives framed as data rather than as an instruction, and is rate limited. For a personal
  assistant, for example: one box reads mail and writes drafts, and only another box may send them, after you
  approve.
- **Paseo's agent tools off.** They use one token for all agents and know no project boundary. Box mode turns them
  off; otherwise the setup checklist shows them red and refuses every box start while they are on.

```mermaid
flowchart LR
  subgraph host["Host (Paseo daemon with Agentbox)"]
    A["Box: project A"]
    B["Box: project B"]
  end
  P["Agent Vault proxy<br/>holds the tokens"]
  S["Services<br/>(Git, APIs, ...)"]
  L["Agentbox message listener"]
  A -- "session, no token" --> P
  B -- "session, no token" --> P
  P -- "request with token" --> S
  P -. "message from A" .-> L
  L -. "only on an allowed route,<br/>starts an agent in B" .-> B
```

## Get started

You need Paseo 0.21.0 or later with plugins switched on, rootless Podman on the host, and for services without tokens in a
box an Infisical Agent Vault project with a running proxy. Install *Agentbox* from the plugin store in Paseo, then follow
[Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md), which names the versions.

## Documentation

- [Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md): installation, Infisical, boxes, box
  mode, the setup checklist
- [Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md): when the separation holds, and
  what each part may do
- [Recommended hardening](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/hardening.md): what the plugin
  does on its own, and what to add
- [Reference](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/reference.md): settings, what a launch gets,
  files, the *Boxes* tab and the *Connections* page
- [Claude accounts](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/claude-accounts.md): choose the account
  each agent uses, see its limits, switch automatically
- [Messages and scheduled runs](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/messages.md): messages
  between projects, scheduled runs, schedules set by agents
- [Limits](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/limits.md): what Infisical, Paseo and the host do
  not allow
- [Support](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#support): as is, issues for bugs only
- [CHANGELOG](https://github.com/grexcorp/paseo-agentbox/blob/main/CHANGELOG.md) and
  [CONTRIBUTING](https://github.com/grexcorp/paseo-agentbox/blob/main/CONTRIBUTING.md)
- License: [MIT](https://github.com/grexcorp/paseo-agentbox/blob/main/LICENSE)
