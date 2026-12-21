# Content of Claude answers or of agents kept or shown

**How it is handled:**

A check keeps only the status and the headers of Anthropic and the proxy (`request-id`, `retry-after`, `anthropic-*`,
`x-agent-vault-*`) and drops the answer unread (`server/claude-probe.ts`); a reading is numbers and an error kind
(`classify` in `shared/claude-model.ts`), and the record's schema takes nothing else (`server/claude-store.ts`).
A limit is told by a fresh check, never by an agent's error text; the switch log holds IDs, account names and the
project name.
The texts that notifications, usage cards and the page share come from `shared/claude-texts.ts`.

**Covered by:**

- C1, C2 (`test/claude.model.test.ts`, `test/claude.plugin.test.ts`)
