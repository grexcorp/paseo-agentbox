# Agentbox

> Community plugin, not affiliated with or endorsed by Infisical or Paseo.
>
> **Note:** This plugin was developed with the help of AI coding agents, carefully and to the best of my
> knowledge. It has not had an independent review or security audit. Read the code and the
> [security notes](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md) before you rely on it.

A [Paseo](https://paseo.sh) plugin that gives every project its own box for its coding agents, and lets the agents
use services without ever holding a token.

## The idea

- **One box per project.** Each project runs in its own container, with its own file system and its own network. An
  agent can install what it needs without changing the host or another project.
- **No real tokens in a box.** An egress proxy,
  [Infisical Agent Vault](https://infisical.com/docs/documentation/platform/agent-vault/overview), adds them to
  requests on their way out. An agent only gets a short-lived session for the services its project may use, and the
  session can be revoked per project. This matters most for tokens that can write.
- **Rootless Podman, not a microVM.** No KVM needed, a fast start, and nothing extra to maintain. The shared kernel is
  a deliberate trade: since no token lies in a box, a box that breaks out finds little to take.
- **No root, no command line.** Everything is set up by clicking through Paseo's settings, also for people without
  infrastructure of their own.
- **Messages between agents are off by default.** They travel only along routes you allow, each message carries the
  sender's badge, arrives framed as data rather than as an instruction, and is rate limited. For a personal
  assistant, for example: one box reads mail and writes drafts, and only another box may send them, after you
  approve.
- **Paseo's agent tools are off in boxes.** They use one token for all agents and know no project boundary.

```mermaid
flowchart LR
  subgraph host["Host (Paseo daemon with Agentbox)"]
    A["Box: project A"]
    B["Box: project B"]
  end
  P["Agent Vault proxy<br/>holds the tokens"]
  S["Services<br/>(Git, APIs, ...)"]
  A -- "session, no token" --> P
  B -- "session, no token" --> P
  P -- "request with token" --> S
  A -. "message, only on an allowed route" .-> B
```

## Get started

You need Paseo 0.21.0 or later with plugins switched on. Install *Agentbox* from the plugin store in Paseo, then
follow [Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md).

## Documentation

- [Setup](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md): installation, Infisical, boxes, box
  mode, the setup checklist
- [Security](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/security.md): when the separation holds, and
  what each part may do
- [Recommended hardening](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/hardening.md): what the plugin
  does on its own, and what to add
- [Reference](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/reference.md): settings, what a launch gets,
  files, the *Boxes* and *Connections* tabs
- [Claude accounts](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/claude-accounts.md): choose the account
  each agent uses, see its limits, switch automatically
- [Messages and scheduled runs](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/messages.md): messages
  between projects, scheduled runs, schedules set by agents
- [Limits](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/limits.md): what Infisical, Paseo and the host do
  not allow
- [Support](https://github.com/grexcorp/paseo-agentbox/blob/main/docs/setup.md#support): as is, issues for bugs only
- [CHANGELOG](CHANGELOG.md) and [CONTRIBUTING](CONTRIBUTING.md)
- License: [MIT](LICENSE)
