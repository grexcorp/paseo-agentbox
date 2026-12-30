# Agent instructions

Code: `server/agent-instructions.ts`, appended in the `agent.open.before` hook of `server/plugin.ts`.
The text from the facts of one open as a pure function, and the open through the plugin and the fake Paseo host with a
test script as the starter, in `test/agent-instructions.test.ts`.

### AI1

The text of one open holds only the parts that apply to it.
With a session: the proxy (`AGENT_VAULT_PROXY`), its CA when `AGENT_VAULT_CA_FILE` is set, the session's services by name and the variable that names them once they change (`AGENTBOX_SERVICES`), and either the general proxy variables when they are set or the proxy on one process only.
The Git part only when Git sends an address through the proxy; without a session, a line that no service is reachable instead of these, and that `AGENTBOX_SERVICES` names what the project got since.
With SSH services in the session, their names and how Infisical's CLI reaches them and how no output gets lost ([why](../limits.md#ssh-services)), or that they can't be reached while the proxy's address for SSH or its CA is missing.
Without them there, which variable says that a later start of the chat reaches them.
The preview part with the port inside the box, or, behind a starter, with the host's port and only when `PREVIEW_URL` is set (the plugin cannot see whether the host gives the box a preview, so the part says so); `PREVIEW_URLS` is named alike, for a box with several addresses.
Always the part on attached files (from Paseo's upload folder, read-only in the box, copied to `tmp/uploads/` with a suffix instead of overwriting, work from the copy) and what does not work in a box.
A service name stays one name: no line break, backtick, bidi control or invisible format character of its own.
A count of Git entries in the variables costs no more work than the entries there are.

**Test:**

- "AI1: an open with a session gets the parts proxy and CA, Git, the services by name, preview, uploads and what does
  not work", "AI1: the part uploads says where an attached file comes from, that it is read-only, and to work from a
  copy in tmp/uploads/ with a suffix instead of overwriting", "AI1: without a session there is no proxy, CA or Git
  part, and the text says no service is reachable", "AI1: only the parts that apply: no CA without one, no Git without
  Git entries, the general proxy only when set", "AI1: the preview with its port, with the host's port, or none", "AI1:
  SSH services by name with how to reach them, or that they can't be reached without the proxy's address for SSH", "AI1:
  a service name stays one name: no line break, backtick or bidi control of its own in the text", "AI1: a service name
  keeps no invisible format character (zero width, tag characters)", "AI1: a Git entry count far beyond the entries
  there is read in no time" (`test/agent-instructions.test.ts`)

### AI2

The text names variables, never their values: its facts hold whether a variable is set, never what it holds, so no
token, proxy address, CA path or Git address reaches it.

**Test:**

- "AI2: for any session, CA path, Git addresses and service names, no value of the variables lands in the text"
  (`test/agent-instructions.test.ts`)

### AI3

Only an interactive open behind the wrap, whose provider applies appended texts, gets the instructions: after the
texts it came with, before the Switchboard part's, with or without a session.
None for a provider that does not apply appended texts, or to read the history.

**Test:**

- "AI3: an interactive open gets the instructions after the texts it came with, and the Switchboard part's after
  them", "AI3: an open without a session or outside a workspace still gets the instructions, without the proxy", "AI3:
  no instructions for a provider that does not apply appended texts, or to read the history"
  (`test/agent-instructions.test.ts`)
