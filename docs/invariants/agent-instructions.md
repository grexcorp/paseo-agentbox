# Agent instructions

Code: `server/agent-instructions.ts`, appended in the `agent.open.before` hook of `server/plugin.ts`.
The one text by itself, and the open through the plugin and the fake Paseo host with a test script as the starter, in
`test/agent-instructions.test.ts`.

### AI1

The text holds everything an agent needs in its box, each part with the variable that says whether it applies.
The proxy (`AGENT_VAULT_PROXY`) and its CA (`AGENT_VAULT_CA_FILE`), the session's services (`AGENTBOX_SERVICES`), and what it
means when the proxy's variable is empty or missing: no service is reachable, the agent says so and looks neither for
credentials nor for another way.
The general proxy only where `HTTPS_PROXY` holds the session's proxy, else the proxy on one process only.
Git without credentials for the addresses its entries name.
How Infisical's CLI reaches the SSH servers and how no output gets lost ([why](../limits.md#ssh-services)), and that they
can't be reached while `INFISICAL_AGENT_VAULT_SESSION_TOKEN` is missing.
The preview only when `PREVIEW_URL` is set (the plugin cannot see whether the host gives the box a preview);
`PREVIEW_URLS` is named alike, for a box with several addresses.
The part on attached files (from Paseo's upload folder, read-only in the box, copied to `tmp/uploads/` with a suffix
instead of overwriting, work from the copy) and what does not work in a box.
`AGENTBOX_SERVICES` marks the SSH servers with `(SSH)`; a service name in it stays one name: no line break, backtick, bidi
control or invisible format character of its own.

**Test:**

- "AI1: with a session: the proxy and its CA by their variables, the services by AGENTBOX_SERVICES, and no other way",
  "AI1: without a session the text says how to see it, to say so, and not to look for credentials or another way", "AI1:
  the general proxy only where the variables hold the session's, else the proxy on one process", "AI1: Git without
  credentials, for the addresses its entries name", "AI1: SSH services: how to reach them and lose no output, and what it
  means when they can't be reached", "AI1: the preview by its variables, one address or several, or none", "AI1: the part
  uploads says where an attached file comes from, that it is read-only, and to work from a copy in tmp/uploads/ with a
  suffix instead of overwriting", "AI1: what does not work in a box: root, containers, and anything reachable from
  outside but the preview", "AI1: AGENTBOX_SERVICES names each service once and marks the SSH servers, none as an empty
  value", "AI1: a service name in AGENTBOX_SERVICES stays one name: no line break, backtick or bidi control of its own",
  "AI1: a service name in AGENTBOX_SERVICES keeps no invisible format character (zero width, tag characters)"
  (`test/agent-instructions.test.ts`)

### AI2

The text is one constant, the same to the byte at every open: Paseo keeps a chat's cached prompt and the model's earlier
thinking only while it is.
So it names no service, and variables but never their values: no token, proxy address, CA path or Git address reaches it.

**Test:**

- "AI2: the text is the same to the byte without a session, with one, with other services, with an SSH service, with the
  general proxy and with Git, and holds no service's name and no value of a variable"
  (`test/agent-instructions.test.ts`)

### AI3

Only an interactive open behind the wrap, whose provider applies appended texts, gets the instructions: after the
texts it came with, before the Switchboard part's, with or without a session.
None for a provider that does not apply appended texts, or to read the history.

**Test:**

- "AI3: an interactive open gets the instructions after the texts it came with, and the Switchboard part's after
  them", "AI3: an open without a session or outside a workspace still gets the same instructions", "AI3:
  no instructions for a provider that does not apply appended texts, or to read the history"
  (`test/agent-instructions.test.ts`)
